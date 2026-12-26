// Web Push subscription. The public VAPID key is not a secret.
import { Router } from "express";
import { config } from "../config.js";
import { pushEnabled } from "../notify.js";
import { getStore } from "../store/index.js";
import { HttpError, asyncHandler, cleanText } from "../util.js";

const router = Router();

router.get("/key", (_req, res) => {
  res.json({ publicKey: pushEnabled() ? config.vapidPublic : null });
});

router.post(
  "/subscribe",
  asyncHandler(async (req, res) => {
    if (!pushEnabled()) throw new HttpError(503, "Deal alerts are not configured on this server yet.");
    const endpoint = cleanText(req.body?.endpoint, 800);
    const p256dh = cleanText(req.body?.keys?.p256dh, 200);
    const auth = cleanText(req.body?.keys?.auth, 200);
    if (!endpoint.startsWith("https://") || !p256dh || !auth) {
      throw new HttpError(400, "That push subscription is incomplete.");
    }
    await getStore().savePush({ userId: req.user?.id || null, endpoint, p256dh, auth });
    res.json({ ok: true });
  }),
);

router.post(
  "/unsubscribe",
  asyncHandler(async (req, res) => {
    const endpoint = cleanText(req.body?.endpoint, 800);
    if (endpoint) await getStore().removePush(endpoint);
    res.json({ ok: true });
  }),
);

export default router;
