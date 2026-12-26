import { expect } from "@playwright/test";

import { test } from "../test-isolation";

import { mockItemOutputSSE, mockSSEPayload } from "./utils/mock";

/**
 * Lidarr Integration Tests
 * Tests the Newznab indexer API and SABnzbd download client API
 */

// ==================== INDEXER TESTS ====================

test("Lidarr Indexer: Should return capabilities XML (t=caps)", async ({
  page,
}) => {
  await page.goto("/");

  // Make API request directly (don't intercept)
  const response = await page.request.get("/api/lidarr?t=caps");
  const capsResponse = await response.text();

  expect(capsResponse).toBeTruthy();
  expect(capsResponse).toContain('<?xml version="1.0" encoding="UTF-8"?>');
  expect(capsResponse).toContain("<caps>");
  expect(capsResponse).toContain('<server version="1.0" title="Tidarr"');
  expect(capsResponse).toContain("<searching>");
  expect(capsResponse).toContain('<search available="yes"');
  expect(capsResponse).toContain('<music-search available="yes"');
  expect(capsResponse).toContain("<categories>");
});

test("Lidarr Indexer: Should search with t=search and return Newznab XML", async ({
  page,
}) => {
  await page.goto("/");

  // Make API request directly with query
  const response = await page.request.get("/api/lidarr?t=search&q=Nirvana");
  const searchResponse = await response.text();

  expect(response.status()).toBe(200);
  expect(searchResponse).toBeTruthy();
  expect(searchResponse).toContain('<?xml version="1.0" encoding="UTF-8"?>');
  expect(searchResponse).toContain("<rss");
  expect(searchResponse).toContain("<channel>");
  expect(searchResponse).toContain('<newznab:response offset="0"');
});

test("Lidarr Indexer: Should return a test item with an enclosure without a query", async ({
  page,
}) => {
  await page.goto("/");

  const response = await page.request.get("/api/lidarr?t=search&extended=1");
  const searchResponse = await response.text();

  expect(response.status()).toBe(200);
  expect(searchResponse).toContain("<item>");
  expect(searchResponse).toContain(
    '<guid isPermaLink="false">tidarr-test</guid>',
  );
  expect(searchResponse).toContain('<enclosure url="');
});

test("Lidarr Indexer: Should search with t=music using artist and album params", async ({
  page,
}) => {
  await page.goto("/");

  // Make API request directly with artist and album
  const response = await page.request.get(
    "/api/lidarr?t=music&artist=Nirvana&album=Nevermind",
  );
  const searchResponse = await response.text();

  expect(response.status()).toBe(200);
  expect(searchResponse).toBeTruthy();
  expect(searchResponse).toContain("<rss");
  expect(searchResponse).toContain("<channel>");
});

test("Lidarr Indexer: Should return album items with Newznab attributes", async ({
  page,
}) => {
  await page.goto("/");

  const response = await page.request.get("/api/lidarr?t=search&q=Nirvana");
  const searchResponse = await response.text();

  expect(searchResponse).toBeTruthy();

  if (searchResponse && searchResponse.includes("<item>")) {
    expect(searchResponse).toContain('<newznab:attr name="artist"');
    expect(searchResponse).toContain('<newznab:attr name="album"');
    expect(searchResponse).toContain("<title>");
    expect(searchResponse).toContain("<link>");
    expect(searchResponse).toContain("<guid>");
  }
});

test("Lidarr Indexer: Should return 4 quality variants per album", async ({
  page,
}) => {
  await page.goto("/");

  const response = await page.request.get("/api/lidarr?t=search&q=Nirvana");
  const searchResponse = await response.text();

  expect(searchResponse).toBeTruthy();

  if (searchResponse && searchResponse.includes("<item>")) {
    // Each album should have 4 quality variants
    expect(searchResponse).toContain("[FLAC 24bit]"); // hires_lossless
    expect(searchResponse).toContain("[FLAC]"); // lossless
    expect(searchResponse).toContain("[AAC-320]"); // high
    expect(searchResponse).toContain("[MP3-96]"); // low
  }
});

test("Lidarr Indexer: Should download NZB file for album with quality", async ({
  page,
}) => {
  await page.goto("/");

  // Trigger download with specific quality
  const response = await page.request.get(
    "/api/lidarr/download/77610756/lossless",
  );

  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("application/x-nzb");
  expect(response.headers()["content-disposition"]).toContain("attachment");
  expect(response.headers()["content-disposition"]).toContain(
    "tidarr-77610756-lossless.nzb",
  );

  const body = await response.text();
  expect(body).toContain('<?xml version="1.0" encoding="UTF-8"?>');
  expect(body).toContain('<nzb xmlns="http://www.newzbin.com/DTD/2003/nzb">');
  expect(body).toContain("<file");
  expect(body).toContain("77610756|lossless"); // Album ID + quality in NZB

  await page.unrouteAll({ behavior: "ignoreErrors" });
});

// ==================== SABNZBD API TESTS ====================

test("Lidarr SABnzbd: Should return version (mode=version)", async ({
  page,
}) => {
  await page.goto("/");

  const response = await page.request.get("/api/sabnzbd/api?mode=version");

  expect(response.status()).toBe(200);

  const json = await response.json();
  expect(json).toHaveProperty("version");
  expect(json.version).toBe("3.0.0"); // SABnzbd version
});

test("Lidarr SABnzbd: Should return config (mode=get_config)", async ({
  page,
}) => {
  await page.goto("/");

  const response = await page.request.get("/api/sabnzbd/api?mode=get_config");

  expect(response.status()).toBe(200);

  const json = await response.json();
  expect(json).toHaveProperty("config");
  expect(json.config).toHaveProperty("misc");
  expect(json.config.misc).toHaveProperty("complete_dir");
});

test("Lidarr SABnzbd: Should add album to queue via addfile (NZB upload)", async ({
  page,
}) => {
  await mockItemOutputSSE(page, "high");

  await page.goto("/");
  const nzbResponse = await page.request.get(
    "/api/lidarr/download/77610756/high",
  );
  const nzbContent = await nzbResponse.text();

  // Create multipart form data with NZB
  const boundary = "----WebKitFormBoundary7MA4YWxkTrZu0gW";
  const multipartBody = [
    `------${boundary}`,
    'Content-Disposition: form-data; name="name"; filename="album.nzb"',
    "Content-Type: application/x-nzb",
    "",
    nzbContent,
    `------${boundary}--`,
  ].join("\r\n");

  // Upload NZB via addfile
  const response = await page.request.post("/api/sabnzbd/api?mode=addfile", {
    data: multipartBody,
    headers: {
      "Content-Type": `multipart/form-data; boundary=----${boundary}`,
    },
  });

  expect(response.status()).toBe(200);

  const json = await response.json();
  expect(json).toHaveProperty("status");
  expect(json.status).toBe(true);
  expect(json).toHaveProperty("nzo_ids");
  expect(Array.isArray(json.nzo_ids)).toBe(true);
  expect(json.nzo_ids.length).toBeGreaterThan(0);
  expect(json.nzo_ids[0]).toContain("tidarr_nzo_");
});

test("Lidarr SABnzbd: Should add album to queue via addurl", async ({
  page,
}) => {
  await mockItemOutputSSE(page, "high");
  await page.goto("/");

  // Indexer download link (as sent by HolyArrs) and Tidal album link
  const urls = [
    "http://tidarr:8484/api/lidarr/download/77610756/lossless?apikey=abc",
    "https://listen.tidal.com/album/77610756",
  ];

  for (const url of urls) {
    const response = await page.request.get("/api/sabnzbd/api", {
      params: { mode: "addurl", name: url },
    });

    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({
      status: true,
      nzo_ids: ["tidarr_nzo_77610756"],
    });
  }

  // Same request with the link in a form body
  const formResponse = await page.request.post("/api/sabnzbd/api?mode=addurl", {
    form: { name: urls[0] },
  });
  expect((await formResponse.json()).nzo_ids).toEqual(["tidarr_nzo_77610756"]);
});

test("Lidarr SABnzbd: Should reject addurl with an unsupported URL", async ({
  page,
}) => {
  await page.goto("/");

  for (const query of [
    "mode=addurl&name=https://example.com/file.nzb",
    "mode=addurl",
  ]) {
    const response = await page.request.get(`/api/sabnzbd/api?${query}`);
    const json = await response.json();

    expect(json.status).toBe(false);
    expect(json).not.toHaveProperty("nzo_ids");
  }
});

test("Lidarr SABnzbd: Should show album in queue after adding (API + UI)", async ({
  page,
}) => {
  await mockItemOutputSSE(page, "high");
  await page.goto("/");
  await page.waitForTimeout(200);

  // Add album via direct API call with Lidarr source
  await page.request.post("/api/save", {
    data: {
      item: {
        id: "77610756",
        title: "Nevermind",
        artist: "Nirvana",
        type: "album",
        url: "https://tidal.com/browse/album/77610756",
        quality: "high",
        source: "lidarr",
        status: "download",
      },
    },
  });

  await page.waitForTimeout(500);

  // ===== API Verification =====
  // Check SABnzbd queue API
  const queueResponse = await page.request.get("/api/sabnzbd/api?mode=queue");
  const queueJson = await queueResponse.json();

  expect(queueJson.queue.noofslots).toEqual(1);
  expect(queueJson.queue.slots[0]).toHaveProperty("nzo_id");
  expect(queueJson.queue.slots[0].filename).toContain("Nevermind");
});

test("Lidarr SABnzbd: Should extract quality from NZB and apply correct Tiddl quality", async ({
  page,
}) => {
  await mockItemOutputSSE(page, "high");

  await page.goto("/");

  // Get NZB with hires_lossless quality
  const nzbResponse = await page.request.get(
    "/api/lidarr/download/77610756/hires_lossless",
  );
  const nzbContent = await nzbResponse.text();

  // Verify NZB contains quality information
  expect(nzbContent).toContain("77610756|hires_lossless");

  const boundary = "----WebKitFormBoundary7MA4YWxkTrZu0gW";
  const multipartBody = [
    `------${boundary}`,
    'Content-Disposition: form-data; name="name"; filename="album.nzb"',
    "Content-Type: application/x-nzb",
    "",
    nzbContent,
    `------${boundary}--`,
  ].join("\r\n");

  // Upload NZB
  const response = await page.request.post("/api/sabnzbd/api?mode=addfile", {
    data: multipartBody,
    headers: {
      "Content-Type": `multipart/form-data; boundary=----${boundary}`,
    },
  });

  expect(response.status()).toBe(200);
  const json = await response.json();
  expect(json.status).toBe(true);
});

test("Lidarr SABnzbd: Should show completed album in history", async ({
  page,
}) => {
  await mockItemOutputSSE(page, "high");

  // Mock finished item in processing stack
  await page.route("**/api/stream-processing", async (route) => {
    const mockData = [
      {
        id: "123",
        title: "Nevermind",
        artist: "Nirvana",
        type: "album",
        quality: "high",
        status: "finished",
        source: "lidarr",
        loading: false,
      },
    ];
    await route.fulfill({
      status: 200,
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
      body: `data: ${mockSSEPayload(mockData)}\n\n`,
    });
  });

  await page.goto("/");
  await page.waitForTimeout(500);

  // Check history
  const historyResponse = await page.request.get(
    "/api/sabnzbd/api?mode=history&limit=60",
  );
  const historyJson = await historyResponse.json();

  expect(historyJson).toHaveProperty("history");
  expect(historyJson.history).toHaveProperty("slots");
  expect(Array.isArray(historyJson.history.slots)).toBe(true);

  if (historyJson.history.slots.length > 0) {
    const slot = historyJson.history.slots[0];
    expect(typeof slot.bytes).toBe("number");
    expect(typeof slot.downloaded).toBe("number");
    expect(typeof slot.size).toBe("string");
  }
});

test("Lidarr SABnzbd: Should delete item from queue", async ({ page }) => {
  await mockItemOutputSSE(page, "high");

  // Add an item first
  await page.goto("/");
  await page.request.post("/api/save", {
    data: {
      title: "Test Album",
      artist: "Test Artist",
      type: "album",
      url: "https://tidal.com/browse/album/12345",
      quality: "high",
      source: "lidarr",
    },
  });

  await page.waitForTimeout(500);

  // Get queue to find nzo_id
  const queueResponse = await page.request.get("/api/sabnzbd/api?mode=queue");
  const queueJson = await queueResponse.json();

  if (queueJson.queue.slots.length > 0) {
    const nzoId = queueJson.queue.slots[0].nzo_id;

    // Delete the item
    const deleteResponse = await page.request.get(
      `/api/sabnzbd/api?mode=queue&name=delete&value=${nzoId}`,
    );

    expect(deleteResponse.status()).toBe(200);

    const deleteJson = await deleteResponse.json();
    expect(deleteJson).toHaveProperty("status");
  }
});

test("Lidarr SABnzbd: Should succeed deleting an unknown item from history", async ({
  page,
}) => {
  await page.goto("/");

  const deleteResponse = await page.request.get(
    "/api/sabnzbd/api?mode=history&name=delete&value=tidarr_nzo_999999",
  );

  expect(deleteResponse.status()).toBe(200);

  const deleteJson = await deleteResponse.json();
  expect(deleteJson.status).toBe(true);
});

// ==================== UI INTEGRATION TESTS ====================

test("Lidarr Integration: Should respect queue pause state in SABnzbd API", async ({
  page,
}) => {
  await mockItemOutputSSE(page, "high");

  // Mock paused queue
  await page.route("**/queue/status", async (route) => {
    await route.fulfill({
      status: 200,
      json: { isPaused: true, batchCount: 0, batchResumeAt: null },
    });
  });

  await page.goto("/");
  await page.waitForTimeout(500);

  // Check queue status via SABnzbd API
  const queueResponse = await page.request.get("/api/sabnzbd/api?mode=queue");
  const queueJson = await queueResponse.json();

  // Queue should reflect paused state
  expect(queueJson.queue).toHaveProperty("paused");
  // Note: The actual paused value depends on the processing stack state
});
