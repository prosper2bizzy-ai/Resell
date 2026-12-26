// Public market feed, search, reactions, and affiliate redirects.
import { Router } from "express";
import { requireUser } from "../session.js";
import { assertHttpUrl } from "../security.js";
import { getStore } from "../store/index.js";
import { HttpError, asyncHandler, asBool, clientIp, cleanText, hashIp, parseMoney } from "../util.js";

const router = Router();

async function resolveFilters(query) {
  const store = getStore();
  let categoryId = null;
  let subcategoryId = null;
  const slug = cleanText(query.category || "", 80);
  const sub = cleanText(query.sub || "", 80);
  if (slug) {
    const category = await store.categoryBySlug(slug);
    if (category) {
      if (category.parent_id) subcategoryId = category.id;
      else categoryId = category.id;
    }
  }
  if (sub) {
    const category = await store.categoryBySlug(sub);
    if (category) subcategoryId = category.id;
  }
  const sort = ["newest", "popular", "price_asc", "price_desc"].includes(query.sort) ? query.sort : "newest";
  return {
    q: cleanText(query.q || "", 80),
    categoryId,
    subcategoryId,
    min: query.min != null && query.min !== "" ? parseMoney(query.min) : null,
    max: query.max != null && query.max !== "" ? parseMoney(query.max) : null,
    hot: asBool(query.hot),
    newToday: asBool(query.new),
    sort,
    offset: Math.max(0, Number(query.offset) || 0),
    limit: Math.min(30, Math.max(1, Number(query.limit) || 12)),
  };
}

router.get(
  "/categories",
  asyncHandler(async (_req, res) => {
    res.json({ categories: await getStore().listCategories() });
  }),
);

router.get(
  "/posts",
  asyncHandler(async (req, res) => {
    const filters = await resolveFilters(req.query);
    if (filters.q) await getStore().logSearch(filters.q);
    const result = await getStore().listFeed({ ...filters, userId: req.user?.id || null });
    res.json(result);
  }),
);

router.get(
  "/suggest",
  asyncHandler(async (req, res) => {
    const q = cleanText(req.query.q || "", 80);
    if (q.length < 2) return res.json({ terms: [] });
    res.json({ terms: await getStore().suggest(q) });
  }),
);

router.get(
  "/posts/:id",
  asyncHandler(async (req, res) => {
    const post = await getStore().getPost(req.params.id, req.user?.id || null);
    if (!post) throw new HttpError(404, "That product is no longer listed.");
    res.json({ post });
  }),
);

router.post(
  "/posts/:id/react",
  requireUser,
  asyncHandler(async (req, res) => {
    const reaction = req.body?.reaction === "fire" ? "fire" : "like";
    const post = await getStore().toggleReaction(req.user.id, req.params.id, reaction);
    if (!post) throw new HttpError(404, "That product is no longer listed.");
    res.json({ post });
  }),
);

router.post(
  "/posts/:id/save",
  requireUser,
  asyncHandler(async (req, res) => {
    const post = await getStore().toggleSave(req.user.id, req.params.id);
    if (!post) throw new HttpError(404, "That product is no longer listed.");
    res.json({ post });
  }),
);

export async function goRedirect(req, res) {
  const store = getStore();
  const post = await store.getPost(req.params.postId, null, { admin: true });
  if (!post?.affiliate_url || (post.status !== "published" && post.status !== "unlisted")) {
    return res.status(404).send("This product link is no longer available.");
  }
  let target;
  try {
    target = assertHttpUrl(post.affiliate_url);
  } catch {
    return res.status(404).send("This product link is no longer available.");
  }
  const url = await store.recordClick({
    postId: post.id,
    ipHash: hashIp(clientIp(req)),
    userId: req.user?.id || null,
    referrer: cleanText(req.get("referer") || "", 400),
  });
  if (!url) return res.status(404).send("This product link is no longer available.");
  res.redirect(302, target.href);
}

export default router;
