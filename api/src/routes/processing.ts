import { Request, Response, Router } from "express";

import { ensureAccessIsGranted } from "../helpers/auth";
import { handleRouteError } from "../helpers/error-handler";
import {
  validateIdMiddleware,
  validateItemMiddleware,
  validateRequestBody,
} from "../helpers/validation";
import { sanitizeProcessingData } from "../processing/core/processing-manager";

const router = Router();

/**
 * POST /api/save
 * Add an item to the download queue
 */
router.post(
  "/save",
  ensureAccessIsGranted,
  validateRequestBody(["item"]),
  validateItemMiddleware,
  async (req: Request, res: Response) => {
    try {
      const item = req.body.item;

      // Fall back to server-configured quality if the client didn't set one.
      // LOCK_QUALITY also overrides whatever the client asked for: the front
      // only disables the toggle, so the lock means nothing until here.
      if (!item.quality || process.env?.LOCK_QUALITY === "true") {
        item.quality = req.app.locals.tiddlConfig?.download?.track_quality;
      }

      // A guest queues from the UI and nothing else: the download path that
      // comes with a lidarr source, and the queue state, are not theirs to pick
      if (req.role === "guest") {
        delete item.source;
        item.status = "queue_download";
      }

      await req.app.locals.processingStack.actions.addItem(item);
      res.sendStatus(201);
    } catch (error) {
      handleRouteError(error, res, "add item to queue");
    }
  },
);

/**
 * DELETE /api/remove
 * Remove a specific item from the queue by ID
 */
router.delete(
  "/remove",
  ensureAccessIsGranted,
  validateRequestBody(["id"]),
  validateIdMiddleware,
  async (req: Request, res: Response) => {
    try {
      await req.app.locals.processingStack.actions.removeItem(req.body.id);
      res.sendStatus(204);
    } catch (error) {
      handleRouteError(error, res, "remove item from queue");
    }
  },
);

/**
 * DELETE /api/remove-all
 * Clear the entire download queue
 */
router.delete(
  "/remove-all",
  ensureAccessIsGranted,
  async (req: Request, res: Response) => {
    try {
      await req.app.locals.processingStack.actions.removeAllItems();
      res.sendStatus(204);
    } catch (error) {
      handleRouteError(error, res, "remove all items from queue");
    }
  },
);

/**
 * DELETE /api/remove-finished
 * Remove all finished items from the queue
 */
router.delete(
  "/remove-finished",
  ensureAccessIsGranted,
  async (req: Request, res: Response) => {
    try {
      await req.app.locals.processingStack.actions.removeFinishedItems();
      res.sendStatus(204);
    } catch (error) {
      handleRouteError(error, res, "remove finished items from queue");
    }
  },
);

/**
 * POST /api/retry-failed
 * Retry all items currently in "error" status
 */
router.post(
  "/retry-failed",
  ensureAccessIsGranted,
  async (req: Request, res: Response) => {
    try {
      await req.app.locals.processingStack.actions.retryFailedItems();
      res.sendStatus(204);
    } catch (error) {
      handleRouteError(error, res, "retry failed items");
    }
  },
);

/**
 * POST /api/queue/pause
 * Pause the download queue (cancels current item and sets it back to queue)
 */
router.post(
  "/queue/pause",
  ensureAccessIsGranted,
  async (req: Request, res: Response) => {
    try {
      await req.app.locals.processingStack.actions.pauseQueue();
      res.sendStatus(204);
    } catch (error) {
      handleRouteError(error, res, "pause queue");
    }
  },
);

/**
 * POST /api/queue/resume
 * Resume the download queue
 */
router.post(
  "/queue/resume",
  ensureAccessIsGranted,
  (req: Request, res: Response) => {
    try {
      req.app.locals.processingStack.actions.resumeQueue();
      res.sendStatus(204);
    } catch (error) {
      handleRouteError(error, res, "resume queue");
    }
  },
);

/**
 * POST /api/rate-limit/retry-now
 * Restart a rate limited download without waiting for the end of the delay
 */
router.post(
  "/rate-limit/retry-now",
  ensureAccessIsGranted,
  validateRequestBody(["id"]),
  validateIdMiddleware,
  (req: Request, res: Response) => {
    try {
      req.app.locals.processingStack.actions.retryRateLimitedNow(req.body.id);
      res.sendStatus(204);
    } catch (error) {
      handleRouteError(error, res, "rate limit retry now");
    }
  },
);

/**
 * POST /api/rate-limit/stop
 * Stop the rate limit retry loop, the item ends in error
 */
router.post(
  "/rate-limit/stop",
  ensureAccessIsGranted,
  validateRequestBody(["id"]),
  validateIdMiddleware,
  async (req: Request, res: Response) => {
    try {
      await req.app.locals.processingStack.actions.stopRateLimitedRetry(
        req.body.id,
      );
      res.sendStatus(204);
    } catch (error) {
      handleRouteError(error, res, "rate limit stop");
    }
  },
);

/**
 * POST /api/single-download
 * Trigger a one-off download for a no_download item, bypassing NO_DOWNLOAD mode
 */
router.post(
  "/single-download",
  ensureAccessIsGranted,
  validateRequestBody(["id"]),
  validateIdMiddleware,
  async (req: Request, res: Response) => {
    try {
      await req.app.locals.processingStack.actions.singleDownload(req.body.id);
      res.sendStatus(204);
    } catch (error) {
      handleRouteError(error, res, "single download");
    }
  },
);

/**
 * POST /api/retry-post-processing
 * Retry post-processing for an error item, without re-downloading
 */
router.post(
  "/retry-post-processing",
  ensureAccessIsGranted,
  validateRequestBody(["id"]),
  validateIdMiddleware,
  async (req: Request, res: Response) => {
    try {
      await req.app.locals.processingStack.actions.retryPostProcessing(
        req.body.id,
      );
      res.sendStatus(204);
    } catch (error) {
      handleRouteError(error, res, "retry post-processing");
    }
  },
);

/**
 * GET /api/queue/list
 * Get the current download queue
 */
router.get(
  "/queue/list",
  ensureAccessIsGranted,
  (req: Request, res: Response) => {
    try {
      const all = sanitizeProcessingData(
        req.app.locals.processingStack.data,
      ).reverse();
      const offset = Math.max(
        0,
        parseInt(String(req.query.offset ?? 0), 10) || 0,
      );
      const requestedLimit = parseInt(String(req.query.limit ?? 0), 10) || 0;
      const limit = requestedLimit > 0 ? requestedLimit : undefined;
      const queue = limit
        ? all.slice(offset, offset + limit)
        : all.slice(offset);
      res.json({ total: all.length, offset, limit: limit ?? null, queue });
    } catch (error) {
      handleRouteError(error, res, "get queue list");
    }
  },
);

/**
 * GET /api/queue/status
 * Get the current queue status (paused or not)
 */
router.get(
  "/queue/status",
  ensureAccessIsGranted,
  (req: Request, res: Response) => {
    try {
      const status = req.app.locals.processingStack.actions.getQueueStatus();
      res.json(status);
    } catch (error) {
      handleRouteError(error, res, "get queue status");
    }
  },
);

export default router;
