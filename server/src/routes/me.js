// Signed-in user: consultations, saves, notifications, uploads.
import { Router } from "express";
import multer from "multer";
import { storeImage } from "../media.js";
import { requireUser } from "../session.js";
import { getStore } from "../store/index.js";
import { HttpError, asyncHandler, cleanMultiline, cleanText, parseMoney, termsFromInput } from "../util.js";

const router = Router();
router.use(requireUser);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (/^image\/(png|jpeg|webp|gif)$/.test(file.mimetype)) cb(null, true);
    else cb(new HttpError(400, "Upload a PNG, JPG, WEBP, or GIF."));
  },
});

router.get(
  "/saved",
  asyncHandler(async (req, res) => {
    res.json({ posts: await getStore().listSaved(req.user.id) });
  }),
);

router.get(
  "/notifications",
  asyncHandler(async (req, res) => {
    const store = getStore();
    res.json({
      notifications: await store.listNotifications(req.user.id),
      unread: await store.unreadCount(req.user.id),
    });
  }),
);

router.post(
  "/notifications/read-all",
  asyncHandler(async (req, res) => {
    await getStore().markAllNotificationsRead(req.user.id);
    res.json({ ok: true });
  }),
);

router.post(
  "/notifications/:id/read",
  asyncHandler(async (req, res) => {
    await getStore().markNotificationRead(req.params.id, req.user.id);
    res.json({ ok: true });
  }),
);

router.get(
  "/consultations",
  asyncHandler(async (req, res) => {
    res.json({ consultations: await getStore().listConsultations({ userId: req.user.id }) });
  }),
);

router.post(
  "/consultations",
  asyncHandler(async (req, res) => {
    const productName = cleanText(req.body?.product_name, 140);
    if (productName.length < 2) throw new HttpError(400, "Tell us what you're looking for.");
    const features = termsFromInput(req.body?.features);
    const budgetMin = req.body?.budget_min === "" || req.body?.budget_min == null ? null : parseMoney(req.body.budget_min);
    const budgetMax = req.body?.budget_max === "" || req.body?.budget_max == null ? null : parseMoney(req.body.budget_max);
    if (budgetMin != null && budgetMax != null && budgetMax < budgetMin) {
      throw new HttpError(400, "The top of the budget should be higher than the bottom.");
    }
    const consultation = await getStore().createConsultation({
      user_id: req.user.id,
      product_name: productName,
      features,
      budget_min: budgetMin,
      budget_max: budgetMax,
      notes: cleanMultiline(req.body?.notes, 2000),
      image_url: cleanText(req.body?.image_url, 500) || null,
    });
    res.status(201).json({ consultation });
  }),
);

router.get(
  "/tickets",
  asyncHandler(async (req, res) => {
    res.json({ tickets: await getStore().listTickets({ userId: req.user.id }) });
  }),
);

router.post(
  "/upload",
  upload.single("image"),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(400, "Choose an image to upload.");
    const url = await storeImage({
      buffer: req.file.buffer,
      contentType: req.file.mimetype,
      folder: "consultations",
    });
    res.json({ url });
  }),
);

export default router;
