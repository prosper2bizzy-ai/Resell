// Admin API. Every route requires an admin session.
import fs from "node:fs";
import { Router } from "express";
import multer from "multer";
import { DOCS_PATH } from "../config.js";
import { storeImage } from "../media.js";
import { announcePost } from "../notify.js";
import { emitUser } from "../realtime.js";
import { scrapeUrl } from "../scrape.js";
import { assertHttpUrl } from "../security.js";
import { requireAdmin } from "../session.js";
import { getStore } from "../store/index.js";
import { adminReply, setTicketStatus } from "../support.js";
import {
  HttpError,
  asBool,
  asyncHandler,
  cleanMultiline,
  cleanText,
  id,
  parseMoney,
  slugify,
  suggestTermsFromTitle,
  termsFromInput,
} from "../util.js";

const router = Router();
router.use(requireAdmin);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (/^image\/(png|jpeg|webp|gif)$/.test(file.mimetype)) cb(null, true);
    else cb(new HttpError(400, "Upload a PNG, JPG, WEBP, or GIF."));
  },
});

const jobs = new Map();

function cleanImage(value) {
  const url = cleanText(value, 600);
  if (!url) return null;
  if (url.startsWith("/uploads/") || url.startsWith("/media/")) return url;
  assertHttpUrl(url);
  return url;
}

function cleanDate(value) {
  if (value == null || value === "") return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new HttpError(400, "That date is not valid.");
  return date.toISOString();
}

export function buildPostInput(body, { existing = null } = {}) {
  const title = cleanText(body.title ?? existing?.title, 160);
  if (!title) throw new HttpError(400, "Add a title.");
  const affiliate = cleanText(body.affiliate_url || body.link || existing?.affiliate_url, 800);
  if (!affiliate) throw new HttpError(400, "Add the affiliate link.");
  assertHttpUrl(affiliate);
  const scheduledAt = cleanDate(body.scheduled_at === undefined ? existing?.scheduled_at : body.scheduled_at);
  let status = cleanText(body.status || existing?.status || "", 20);
  let publishedAt = existing?.published_at || null;
  if (scheduledAt && new Date(scheduledAt) > new Date()) {
    status = "scheduled";
  } else if (!status || status === "scheduled" || status === "draft") {
    status = body.publish === false ? "draft" : "published";
  }
  if (!["draft", "scheduled", "published", "unlisted", "expired"].includes(status)) {
    throw new HttpError(400, "Unknown post status.");
  }
  if (status === "published" && (!publishedAt || new Date(publishedAt) > new Date())) {
    publishedAt = new Date().toISOString();
  }
  const priceValue = body.price === undefined ? existing?.price : body.price;
  return {
    title,
    description: cleanMultiline(body.description ?? existing?.description, 1200),
    price: priceValue === "" || priceValue == null ? null : parseMoney(priceValue),
    currency: "USD",
    image_url: body.image_url === undefined ? existing?.image_url || null : cleanImage(body.image_url),
    affiliate_url: affiliate,
    category_id: body.category_id === undefined ? existing?.category_id || null : body.category_id || null,
    subcategory_id: body.subcategory_id === undefined ? existing?.subcategory_id || null : body.subcategory_id || null,
    search_terms: body.search_terms === undefined ? existing?.search_terms || [] : termsFromInput(body.search_terms),
    is_pinned: body.is_pinned === undefined ? !!existing?.is_pinned : asBool(body.is_pinned),
    is_hot: body.is_hot === undefined ? !!existing?.is_hot : asBool(body.is_hot),
    expires_at: body.expires_at === undefined ? existing?.expires_at || null : cleanDate(body.expires_at),
    scheduled_at: status === "scheduled" ? scheduledAt : null,
    published_at: status === "published" || status === "unlisted" ? publishedAt || new Date().toISOString() : null,
    status,
    created_by: existing?.created_by,
  };
}

router.post(
  "/scrape",
  asyncHandler(async (req, res) => {
    const scraped = await scrapeUrl(req.body?.url);
    res.json({ preview: scraped });
  }),
);

router.post(
  "/upload",
  upload.single("image"),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(400, "Choose an image to upload.");
    const url = await storeImage({ buffer: req.file.buffer, contentType: req.file.mimetype, folder: "posts" });
    res.json({ url });
  }),
);

router.get(
  "/posts",
  asyncHandler(async (req, res) => {
    const posts = await getStore().listAdminPosts({
      status: cleanText(req.query.status || "", 20) || undefined,
      q: cleanText(req.query.q || "", 80),
    });
    res.json({ posts });
  }),
);

router.post(
  "/posts",
  asyncHandler(async (req, res) => {
    const input = buildPostInput(req.body);
    input.created_by = req.user.id;
    const post = await getStore().createPost(input);
    if (post.status === "published") await announcePost(post);
    res.status(201).json({ post });
  }),
);

router.put(
  "/posts/:id",
  asyncHandler(async (req, res) => {
    const store = getStore();
    const existing = await store.getPost(req.params.id, null, { admin: true });
    if (!existing) throw new HttpError(404, "That post is gone.");
    const wasPublished = existing.status === "published";
    const input = buildPostInput(req.body, { existing });
    const post = await store.updatePost(req.params.id, input);
    if (post.status === "published" && !wasPublished) await announcePost(post);
    res.json({ post });
  }),
);

router.delete(
  "/posts/:id",
  asyncHandler(async (req, res) => {
    await getStore().deletePost(req.params.id);
    res.json({ ok: true });
  }),
);

router.post(
  "/posts/:id/pin",
  asyncHandler(async (req, res) => {
    const store = getStore();
    const existing = await store.getPost(req.params.id, null, { admin: true });
    if (!existing) throw new HttpError(404, "That post is gone.");
    const post = await store.updatePost(req.params.id, { is_pinned: !existing.is_pinned });
    res.json({ post });
  }),
);

router.post(
  "/bulk",
  asyncHandler(async (req, res) => {
    const urls = String(req.body?.urls || "")
      .split(/\s+/)
      .map((url) => url.trim())
      .filter(Boolean)
      .slice(0, 25);
    if (!urls.length) throw new HttpError(400, "Paste at least one link.");
    const job = { id: id(), done: false, items: [] };
    jobs.set(job.id, job);
    res.status(202).json({ jobId: job.id });
    const store = getStore();
    for (const url of urls) {
      try {
        assertHttpUrl(url);
        const scraped = await scrapeUrl(url);
        const post = await store.createPost({
          ...buildPostInput({
            title: scraped.title || "Untitled draft",
            description: scraped.description,
            price: scraped.price,
            image_url: scraped.image_url,
            affiliate_url: scraped.affiliate_url || url,
            search_terms: scraped.suggested_terms,
            publish: false,
            status: "draft",
          }),
          created_by: req.user.id,
          status: "draft",
          published_at: null,
          scheduled_at: null,
        });
        job.items.push({ url, ok: true, postId: post.id, title: post.title });
      } catch (err) {
        job.items.push({ url, ok: false, error: err.message || "Could not import that link." });
      }
    }
    job.done = true;
  }),
);

router.get("/bulk/:id", (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: "That import finished or expired." });
  res.json(job);
});

router.get(
  "/analytics",
  asyncHandler(async (_req, res) => {
    res.json(await getStore().analytics());
  }),
);

router.get(
  "/tickets",
  asyncHandler(async (req, res) => {
    const status = cleanText(req.query.status || "", 20);
    const store = getStore();
    res.json({
      tickets: await store.listTickets({ status: status || undefined }),
      counts: await store.ticketCounts(),
    });
  }),
);

router.get(
  "/tickets/:id",
  asyncHandler(async (req, res) => {
    const ticket = await getStore().getTicket(req.params.id);
    if (!ticket) throw new HttpError(404, "That ticket is gone.");
    res.json({ ticket });
  }),
);

router.post(
  "/tickets/:id/reply",
  asyncHandler(async (req, res) => {
    res.json(await adminReply(req.params.id, req.body?.body, req.user));
  }),
);

router.post(
  "/tickets/:id/status",
  asyncHandler(async (req, res) => {
    res.json({ ticket: await setTicketStatus(req.params.id, req.body?.status) });
  }),
);

router.get(
  "/settings",
  asyncHandler(async (_req, res) => {
    res.json({ settings: await getStore().getSettings() });
  }),
);

router.put(
  "/settings",
  asyncHandler(async (req, res) => {
    const patch = {};
    if (req.body?.admin_online != null) patch.admin_online = asBool(req.body.admin_online);
    if (req.body?.agent_wait_seconds != null) {
      const seconds = Number(req.body.agent_wait_seconds);
      if (!Number.isFinite(seconds)) throw new HttpError(400, "Enter a wait time in seconds.");
      patch.agent_wait_seconds = Math.min(900, Math.max(15, Math.round(seconds)));
    }
    const settings = await getStore().updateSettings(patch);
    res.json({ settings });
  }),
);

router.get(
  "/consultations",
  asyncHandler(async (req, res) => {
    const status = cleanText(req.query.status || "", 20);
    res.json({ consultations: await getStore().listConsultations({ status: status || undefined }) });
  }),
);

router.get(
  "/consultations/:id",
  asyncHandler(async (req, res) => {
    const consultation = await getStore().getConsultation(req.params.id);
    if (!consultation) throw new HttpError(404, "That request is gone.");
    res.json({ consultation });
  }),
);

router.post(
  "/consultations/:id/deliver",
  asyncHandler(async (req, res) => {
    const store = getStore();
    const consultation = await store.getConsultation(req.params.id);
    if (!consultation) throw new HttpError(404, "That request is gone.");
    let title = cleanText(req.body?.title, 160);
    let description = cleanMultiline(req.body?.description, 600);
    let price = req.body?.price == null || req.body?.price === "" ? null : parseMoney(req.body.price);
    let image = cleanImage(req.body?.image_url);
    const link = cleanText(req.body?.affiliate_url || req.body?.url, 800);
    if (!link) throw new HttpError(400, "Paste the affiliate link for the match.");
    if (!title || !image) {
      try {
        const scraped = await scrapeUrl(link);
        title = title || scraped.title;
        description = description || scraped.description;
        price = price == null ? scraped.price : price;
        image = image || scraped.image_url;
      } catch (err) {
        if (!image) {
          throw new HttpError(400, `${err.message || "Could not fetch that page."} Upload an image to deliver it anyway.`);
        }
      }
    }
    if (!title) title = consultation.product_name;
    const post = await store.createPost({
      title,
      description: description || "",
      price,
      currency: "USD",
      image_url: image,
      affiliate_url: assertHttpUrl(link).href,
      search_terms: suggestTermsFromTitle(title),
      status: "unlisted",
      published_at: new Date().toISOString(),
      created_by: req.user.id,
    });
    const note = cleanMultiline(req.body?.note, 500);
    await store.addConsultationResult({ consultationId: consultation.id, postId: post.id, note });
    const notification = await store.addNotification({
      user_id: consultation.user_id,
      type: "consultation",
      title: "We found a match",
      body: title,
      link: "/dashboard",
    });
    emitUser(consultation.user_id, "notification", notification);
    res.json({ post, consultation: await store.getConsultation(consultation.id) });
  }),
);

router.post(
  "/consultations/:id/close",
  asyncHandler(async (req, res) => {
    const row = await getStore().setConsultationStatus(req.params.id, "closed");
    if (!row) throw new HttpError(404, "That request is gone.");
    res.json({ consultation: row });
  }),
);

router.get(
  "/categories",
  asyncHandler(async (_req, res) => {
    res.json({ categories: await getStore().listCategories() });
  }),
);

router.post(
  "/categories",
  asyncHandler(async (req, res) => {
    const name = cleanText(req.body?.name, 80);
    if (name.length < 2) throw new HttpError(400, "Name the category.");
    const category = await getStore().createCategory({
      name,
      slug: slugify(req.body?.slug || name),
      icon: cleanText(req.body?.icon || "tag", 40) || "tag",
      parent_id: req.body?.parent_id || null,
      is_active: req.body?.is_active !== false,
    });
    res.status(201).json({ category });
  }),
);

router.put(
  "/categories/:id",
  asyncHandler(async (req, res) => {
    const category = await getStore().updateCategory(req.params.id, {
      name: req.body?.name != null ? cleanText(req.body.name, 80) : undefined,
      slug: req.body?.slug,
      icon: req.body?.icon != null ? cleanText(req.body.icon, 40) : undefined,
      parent_id: req.body?.parent_id,
      is_active: req.body?.is_active,
    });
    if (!category) throw new HttpError(404, "That category is gone.");
    res.json({ category });
  }),
);

router.delete(
  "/categories/:id",
  asyncHandler(async (req, res) => {
    await getStore().deleteCategory(req.params.id);
    res.json({ ok: true });
  }),
);

router.post(
  "/categories/:id/move",
  asyncHandler(async (req, res) => {
    await getStore().moveCategory(req.params.id, req.body?.direction === "up" ? "up" : "down");
    res.json({ ok: true });
  }),
);

router.get(
  "/users",
  asyncHandler(async (_req, res) => {
    res.json({ users: await getStore().listUsers() });
  }),
);

router.post(
  "/users/:id/role",
  asyncHandler(async (req, res) => {
    const role = req.body?.role === "admin" ? "admin" : "user";
    const store = getStore();
    if (role !== "admin") {
      const admins = await store.countAdmins();
      const current = await store.findUserById(req.params.id);
      if (current?.role === "admin" && admins <= 1) {
        throw new HttpError(400, "Keep at least one admin account.");
      }
    }
    const user = await store.setUserRole(req.params.id, role);
    if (!user) throw new HttpError(404, "That user is gone.");
    res.json({ user });
  }),
);

router.get("/docs", (_req, res) => {
  res.json({ html: fs.readFileSync(DOCS_PATH, "utf8") });
});

router.put("/docs", (req, res) => {
  const html = String(req.body?.html || "");
  if (html.length < 20 || html.length > 200_000) {
    return res.status(400).json({ error: "The guide needs between 20 and 200,000 characters." });
  }
  if (/<script/i.test(html)) {
    return res.status(400).json({ error: "Scripts are not allowed in the guide." });
  }
  fs.writeFileSync(DOCS_PATH, html);
  res.json({ ok: true });
});

export default router;
