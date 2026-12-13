import { spawn } from "child_process";
import type { Request, Response } from "express";

// TIDAL grants hi-res FLAC to a different client profile than the login client.
// The secret is sent in the form body. Basic auth is rejected for this profile.
// These values match the hires profile in oskvr37/tiddl pull 427.
const PLAYBACK_CLIENT_ID = "6BDSRdpK9hqEBTgU";
const PLAYBACK_CLIENT_SECRET = "xeuPmY7nbpZ9IIbLAcQ93shka1VNheUAqN6IcszjTG8=";
const TOKEN_URL = "https://auth.tidal.com/v1/oauth2/token";
const API_URL = "https://api.tidal.com/v1";
const PLAYBACK_SCOPE = "r_usr+w_usr";

type HiresPlay =
  | { mode: "proxy"; url: string }
  | { mode: "dash"; urls: string[] };

type TokenCache = {
  accessToken: string;
  expiresAt: number;
  refreshToken: string;
};
let cachedToken: TokenCache | null = null;
// Released tiddl owns auth.json. A rotated hi-res refresh token stays in
// memory so this process does not race the downloader on that file.
let rotatedFrom: string | null = null;
let currentRefreshToken: string | null = null;
let tokenExchange: Promise<string | null> | null = null;

function log(message: string) {
  console.error(`play ${message}`);
}

function unescapeXml(value: string) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

export function dashSegmentUrls(xml: string): string[] {
  const blocks = xml.match(/<Representation\b[\s\S]*?<\/Representation>/g) || [
    xml,
  ];
  const block = blocks.find((item) => /codecs="flac"/.test(item)) || blocks[0];
  const init = block.match(/initialization="([^"]+)"/);
  const media = block.match(/media="([^"]+)"/);
  if (!init || !media) return [];

  const rep = block.match(/\bid="([^"]*)"/);
  const repId = rep ? rep[1] : "";
  const startMatch = block.match(/startNumber="(\d+)"/);
  const startNumber = startMatch ? Number(startMatch[1]) : 1;
  let segments = 0;
  for (const attrs of block.match(/<S\b([^>]*)\/>/g) || []) {
    const repeat = attrs.match(/\br="(\d+)"/);
    segments += (repeat ? Number(repeat[1]) : 0) + 1;
  }
  if (segments < 1) return [];

  const expand = (url: string, number?: number) => {
    let next = unescapeXml(url).replaceAll("$RepresentationID$", repId);
    if (number !== undefined)
      next = next.replaceAll("$Number$", String(number));
    return next;
  };

  const urls = [expand(init[1])];
  for (let index = 0; index < segments; index += 1) {
    urls.push(expand(media[1], startNumber + index));
  }
  return urls;
}

function refreshTokenFor(configToken: string) {
  if (rotatedFrom === configToken && currentRefreshToken)
    return currentRefreshToken;
  if (rotatedFrom && rotatedFrom !== configToken) {
    rotatedFrom = null;
    currentRefreshToken = null;
    cachedToken = null;
  }
  return configToken;
}

async function exchangeToken(refreshToken: string): Promise<string | null> {
  const now = Date.now() / 1000;
  const body = new URLSearchParams({
    client_id: PLAYBACK_CLIENT_ID,
    client_secret: PLAYBACK_CLIENT_SECRET,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    scope: PLAYBACK_SCOPE,
  });

  let response: globalThis.Response;
  try {
    response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
  } catch {
    log("token request failed");
    return null;
  }
  if (!response.ok) {
    log(`token status ${response.status}`);
    return null;
  }

  let data: {
    access_token?: string;
    expires_in?: number;
    refresh_token?: string;
  };
  try {
    data = (await response.json()) as typeof data;
  } catch {
    log("token response was not json");
    return null;
  }
  if (!data.access_token) {
    log("token response had no access token");
    return null;
  }
  if (data.refresh_token && data.refresh_token !== refreshToken) {
    rotatedFrom = refreshToken;
    currentRefreshToken = data.refresh_token;
    log("hi-res client rotated the refresh token; keeping it in memory");
  }
  const ttl = Math.max((data.expires_in || 3600) - 300, 60);
  const usedRefresh =
    rotatedFrom === refreshToken && currentRefreshToken
      ? currentRefreshToken
      : refreshToken;
  cachedToken = {
    accessToken: data.access_token,
    expiresAt: now + ttl,
    refreshToken: usedRefresh,
  };
  return data.access_token;
}

async function playbackAccessToken(
  refreshToken: string,
): Promise<string | null> {
  const refresh = refreshTokenFor(refreshToken);
  const now = Date.now() / 1000;
  if (
    cachedToken &&
    cachedToken.refreshToken === refresh &&
    cachedToken.expiresAt > now + 60
  ) {
    return cachedToken.accessToken;
  }

  if (!tokenExchange) {
    tokenExchange = exchangeToken(refresh).finally(() => {
      tokenExchange = null;
    });
  }
  return tokenExchange;
}

async function playbackInfo(trackId: string, token: string, quality: string) {
  const url = new URL(`${API_URL}/tracks/${trackId}/playbackinfopostpaywall`);
  url.searchParams.set("audioquality", quality);
  url.searchParams.set("playbackmode", "STREAM");
  url.searchParams.set("assetpresentation", "FULL");

  let response: globalThis.Response;
  try {
    response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Tidal-Token": PLAYBACK_CLIENT_ID,
        Accept: "application/json",
      },
    });
  } catch {
    log(`request ${quality} failed`);
    return null;
  }
  if (!response.ok) {
    log(`request ${quality} failed ${response.status}`);
    return null;
  }
  try {
    return (await response.json()) as {
      audioQuality?: string;
      audioMode?: string;
      manifestMimeType?: string;
      manifest?: string;
      bitDepth?: number;
      sampleRate?: number;
    };
  } catch {
    log(`request ${quality} was not json`);
    return null;
  }
}

function isHiresDash(info: {
  audioQuality?: string;
  bitDepth?: number;
  sampleRate?: number;
}) {
  return (
    info.audioQuality === "HI_RES_LOSSLESS" ||
    (info.bitDepth ?? 0) > 16 ||
    (info.sampleRate ?? 0) > 48000
  );
}

export async function resolveHires(
  trackId: string,
  refreshToken: string,
): Promise<HiresPlay | null> {
  const token = await playbackAccessToken(refreshToken);
  if (!token) return null;

  for (const quality of ["HI_RES_LOSSLESS", "LOSSLESS"]) {
    const info = await playbackInfo(trackId, token, quality);
    if (!info?.manifest || !info.manifestMimeType) continue;
    if (info.audioMode === "DOLBY_ATMOS") {
      log(`skip atmos ${quality}`);
      continue;
    }
    log(
      `${info.audioQuality || quality} depth=${info.bitDepth ?? "?"} rate=${info.sampleRate ?? "?"} mime=${info.manifestMimeType} mode=${info.audioMode || "?"}`,
    );

    let decoded = "";
    try {
      decoded = Buffer.from(info.manifest, "base64").toString("utf8");
    } catch {
      log(`manifest decode failed ${quality}`);
      continue;
    }

    if (info.manifestMimeType === "application/dash+xml") {
      // CD FLAC stays on the catalogue proxy, which can serve Range requests.
      if (!isHiresDash(info)) {
        log(`leave cd dash to the range proxy ${quality}`);
        continue;
      }
      const urls = dashSegmentUrls(decoded);
      if (urls.length > 1 && /codecs="flac"/.test(decoded)) {
        return { mode: "dash", urls };
      }
      log(`dash was not flac ${quality}`);
      continue;
    }

    if (info.manifestMimeType === "application/vnd.tidal.bts") {
      try {
        const manifest = JSON.parse(decoded) as {
          urls?: string[];
          codecs?: string;
        };
        const direct = manifest.urls?.[0];
        if (
          direct &&
          (manifest.codecs === "flac" || info.audioQuality === "LOSSLESS")
        ) {
          return { mode: "proxy", url: direct };
        }
      } catch {
        log(`bts parse failed ${quality}`);
      }
    }
  }
  return null;
}

function waitForStdin(ff: ReturnType<typeof spawn>) {
  return new Promise<void>((resolve) => {
    const done = () => {
      ff.stdin?.off("drain", done);
      ff.off("close", done);
      resolve();
    };
    ff.stdin?.once("drain", done);
    ff.once("close", done);
  });
}

export function streamDashFlac(urls: string[], req: Request, res: Response) {
  if (req.destroyed || res.destroyed) return;

  const ff = spawn(
    "ffmpeg",
    ["-v", "error", "-vn", "-i", "pipe:0", "-c:a", "copy", "-f", "flac", "-"],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  const abort = new AbortController();

  let started = false;
  let stopped = false;
  let failed = false;
  let settled = false;
  let ffmpegError = "";

  const stop = () => {
    if (stopped) return;
    stopped = true;
    abort.abort();
    if (!ff.killed) ff.kill("SIGTERM");
  };

  // ffmpeg exits while a write is still queued on stdin when the listener
  // skips. Without this, Node raises an unhandled EPIPE and the API exits.
  ff.stdin?.on("error", () => stop());
  ff.stderr?.on("data", (chunk: Buffer) => {
    ffmpegError = (ffmpegError + chunk.toString("utf8")).slice(-500);
  });

  const timer = setTimeout(() => {
    if (!started) {
      stop();
      if (!res.headersSent && !res.destroyed) {
        res.status(504).json({ error: "Playback timed out" });
      }
    }
  }, 45000);

  ff.stdout?.on("data", (chunk: Buffer) => {
    if (!started) {
      started = true;
      clearTimeout(timer);
      if (res.headersSent || res.writableEnded || res.destroyed) {
        stop();
        return;
      }
      res.status(200);
      res.setHeader("Content-Type", "audio/flac");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Accept-Ranges", "none");
    }
    if (!res.write(chunk)) ff.stdout?.pause();
  });
  res.on("drain", () => ff.stdout?.resume());
  res.on("close", () => {
    if (!res.writableFinished) stop();
  });

  const finish = (
    code: number | null,
    signal: NodeJS.Signals | null = null,
  ) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (!started && !res.headersSent && !res.destroyed) {
      res.status(502).json({ error: "No playable stream" });
      return;
    }
    if (res.destroyed || res.writableEnded) return;
    // SIGTERM leaves code null. Ending the response there looks like a
    // finished track, so drop the socket instead.
    if (failed || signal !== null || (typeof code === "number" && code !== 0)) {
      if (ffmpegError) log(`ffmpeg ${ffmpegError}`);
      res.destroy();
      return;
    }
    res.end();
  };

  ff.on("close", finish);
  ff.on("error", () => {
    failed = true;
    finish(1);
  });

  void (async () => {
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      for (const url of urls) {
        if (stopped) return;
        const upstream = await fetch(url, { signal: abort.signal });
        if (!upstream.ok || !upstream.body) {
          log(`segment status ${upstream.status}`);
          failed = true;
          stop();
          return;
        }
        reader = upstream.body.getReader();
        while (!stopped) {
          const { done, value } = await reader.read();
          if (done || stopped) break;
          if (!value) continue;
          if (!ff.stdin?.write(value)) await waitForStdin(ff);
        }
        await reader.cancel().catch(() => undefined);
        reader = undefined;
        if (stopped) return;
      }
      ff.stdin?.end();
    } catch {
      if (stopped) return;
      log("segment fetch failed");
      failed = true;
      stop();
    } finally {
      await reader?.cancel().catch(() => undefined);
    }
  })();
}
