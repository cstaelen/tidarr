import { Request, Response } from "express";

import { getAppInstance } from "../helpers/app-instance";
import { ProcessingItemType } from "../types";

import {
  createErrorResponse,
  createNzoId,
  createSuccessResponse,
  extractAlbumIdFromNzb,
  extractItemIdFromNzoId,
  extractQualityFromNzb,
  getQueueStatus,
  mapItemToHistorySlot,
  mapItemToQueueSlot,
  parseAlbumUrl,
  parseMultipartNzb,
  withSabnzbdFallback,
} from "./utils/nzb";
import { addAlbumToQueue } from "./utils/tidal-search-albums";

/**
 * SABnzbd-compatible API for Lidarr download client integration
 * Minimal implementation supporting: version, addurl, queue, history
 */

/**
 * GET /api/sabnzbd?mode=addurl&name=<url>&nzbname=<name>&cat=<category>&priority=<priority>
 * POST /api/sabnzbd?mode=addfile (multipart/form-data with NZB file)
 * Adds an album to the download queue
 */
export async function handleAddUrlRequest(req: Request, res: Response) {
  try {
    const { mode } = req.query;

    // mode=addfile - Lidarr uploads NZB file
    if (mode === "addfile") {
      console.log("[SABnzbd] Processing addfile request (NZB upload)");

      // Extract boundary from Content-Type header
      const contentType = req.headers["content-type"];
      if (!contentType || !contentType.includes("multipart/form-data")) {
        console.log("[SABnzbd] Invalid content type for addfile");
        return res.json(
          createErrorResponse("multipart/form-data required for addfile"),
        );
      }

      const boundaryMatch = contentType.match(/boundary=(.+)/);
      if (!boundaryMatch) {
        console.log("[SABnzbd] No boundary found in content-type");
        return res.json(createErrorResponse("No boundary in multipart data"));
      }

      const boundary = boundaryMatch[1].replace(/^-+/, ""); // Remove leading dashes

      // Get raw body content - express.raw() provides it as a Buffer in req.body
      const rawBody = req.body;
      if (!rawBody || !Buffer.isBuffer(rawBody)) {
        console.log("[SABnzbd] No body data received or invalid format");
        return res.json(createErrorResponse("No file data received"));
      }

      // Convert Buffer to string for parsing
      const bodyString = rawBody.toString("utf8");

      // Parse NZB content from multipart data
      const nzbContent = parseMultipartNzb(bodyString, boundary);

      if (!nzbContent) {
        console.log("[SABnzbd] Failed to extract NZB content from upload");
        return res.json(createErrorResponse("Failed to parse NZB file"));
      }

      const albumId = extractAlbumIdFromNzb(nzbContent);
      const quality = extractQualityFromNzb(nzbContent);

      if (!albumId) {
        console.log("[SABnzbd] Invalid NZB - album ID not found");
        return res.json(
          createErrorResponse("Invalid NZB format - album ID not found"),
        );
      }

      console.log(
        `[SABnzbd] Album ${albumId}${quality ? ` (${quality})` : ""}`,
      );

      await addAlbumToQueue(albumId, quality);

      return res.json(createSuccessResponse([createNzoId(albumId)]));
    }

    // mode=addurl - client sends the NZB link instead of the file.
    // SABnzbd accepts "name" in the query string or in a form body.
    const url = req.query.name ?? req.body?.name;
    const album = typeof url === "string" ? parseAlbumUrl(url) : null;

    if (!album) {
      console.log("[SABnzbd] Unsupported or missing URL for addurl");
      return res.json(createErrorResponse("Unsupported or missing URL"));
    }

    const { albumId, quality } = album;

    console.log(`[SABnzbd] Album ${albumId}${quality ? ` (${quality})` : ""}`);

    await addAlbumToQueue(albumId, quality);

    return res.json(createSuccessResponse([createNzoId(albumId)]));
  } catch (error) {
    console.error("[SABnzbd] Error in addurl/addfile:", error);
    return res.json(createErrorResponse(String(error)));
  }
}

/**
 * Shared delete handler for both queue and history
 * GET /api/sabnzbd?mode=queue&name=delete&value=<nzo_id>
 * GET /api/sabnzbd?mode=history&name=delete&value=<nzo_id>
 * Removes an item from the processing stack
 */
async function handleDeleteRequest(
  req: Request,
  res: Response,
  source: "queue" | "history",
): Promise<Response> {
  try {
    const { value } = req.query;

    if (!value || typeof value !== "string") {
      console.log(`[SABnzbd] Delete request missing nzo_id (${source})`);
      return res.json(createErrorResponse("Missing nzo_id parameter"));
    }

    // Extract item ID from nzo_id format: tidarr_nzo_<id>
    const nzoId = value as string;
    const itemId = extractItemIdFromNzoId(nzoId);

    console.log(
      `[SABnzbd] Delete request for nzo_id: ${nzoId} (item ID: ${itemId}) from ${source}`,
    );

    const app = getAppInstance();
    const processingStack = app.locals.processingStack;

    if (!processingStack) {
      return res.json(createErrorResponse("Processing stack not available"));
    }

    // Check if item exists
    const item = processingStack.actions.getItem(itemId);
    if (!item) {
      console.log(`[SABnzbd] Item ${itemId} not found in ${source}`);
      // SABnzbd's history delete succeeds for unknown nzo_ids, and Lidarr
      // retries a failed delete on every refresh.
      if (source === "history") {
        return res.json(createSuccessResponse([]));
      }
      return res.json(createErrorResponse("Item not found"));
    }

    // Remove the item from the processing stack
    await processingStack.actions.removeItem(itemId);

    console.log(`[SABnzbd] Successfully removed item ${itemId} from ${source}`);

    return res.json(createSuccessResponse([nzoId]));
  } catch (error) {
    console.error(`[SABnzbd] Error in ${source} delete:`, error);
    return res.json(createErrorResponse(String(error)));
  }
}

/**
 * GET /api/sabnzbd?mode=queue
 * Returns current download queue status
 * Maps Tidarr processing queue to SABnzbd queue format
 */
export function handleQueueRequest(req: Request, res: Response) {
  const { name } = req.query;

  // Handle queue delete operations
  if (name === "delete") {
    return handleDeleteRequest(req, res, "queue");
  }

  const idleQueue = { queue: { status: "Idle", paused: false, slots: [] } };

  return withSabnzbdFallback(res, "queue request", idleQueue, () => {
    const app = getAppInstance();
    const processingStack = app.locals.processingStack;

    if (!processingStack) return idleQueue;

    const { data } = processingStack;
    const { isPaused } = processingStack.actions.getQueueStatus();

    // Map Tidarr items to SABnzbd queue slots
    const slots = data
      .filter(
        (item: ProcessingItemType) =>
          [
            "queue_download",
            "download",
            "queue_processing",
            "processing",
          ].includes(item.status) && item.source === "lidarr",
      )
      .map((item: ProcessingItemType) => mapItemToQueueSlot(item, isPaused));

    return {
      queue: {
        status: getQueueStatus(isPaused, slots.length),
        paused: isPaused,
        pause_int: "0",
        speedlimit: "",
        speedlimit_abs: "",
        noofslots: slots.length,
        limit: 0,
        start: 0,
        finish: 0,
        slots,
      },
    };
  });
}

/**
 * GET /api/sabnzbd?mode=history&limit=<n>
 * Returns download history
 * Maps Tidarr finished/error items to SABnzbd history format
 */
export async function handleHistoryRequest(req: Request, res: Response) {
  const { name } = req.query;

  // Handle history delete operations
  if (name === "delete") {
    return handleDeleteRequest(req, res, "history");
  }

  const emptyHistory = { history: { noofslots: 0, slots: [] } };

  return withSabnzbdFallback(res, "history request", emptyHistory, async () => {
    const app = getAppInstance();
    const processingStack = app.locals.processingStack;
    const { start = "0", limit = "60" } = req.query;
    const startNum = parseInt(start as string, 10) || 0;
    const limitNum = parseInt(limit as string, 10);

    if (!processingStack) return emptyHistory;

    const { data } = processingStack;

    // data is ordered oldest-first (new items are pushed to the end), so it
    // must be reversed before paginating - otherwise the most recently finished items.
    const allItems = data
      .filter(
        (item: ProcessingItemType) =>
          ["finished", "error"].includes(item.status) &&
          item.source === "lidarr",
      )
      .reverse();

    // Per the SABnzbd API, limit=0 means "no limit" and noofslots reports
    // the total number of available entries, not the page size.
    const page =
      limitNum > 0
        ? allItems.slice(startNum, startNum + limitNum)
        : allItems.slice(startNum);

    const slots = await Promise.all(page.map(mapItemToHistorySlot));

    return {
      history: {
        noofslots: allItems.length,
        month_size: "0 B",
        week_size: "0 B",
        day_size: "0 B",
        total_size: "0 B",
        slots,
      },
    };
  });
}
