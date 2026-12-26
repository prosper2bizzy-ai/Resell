// File-backed store used when Supabase is not configured.
// Same method surface as the Supabase store so routes stay identical.
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../config.js";
import {
  checkPassword,
  dummyPasswordCheck,
  hashPassword,
  id,
  nowIso,
  scorePost,
  slugify,
  startOfUtcDay,
} from "../util.js";

const FILE = path.join(DATA_DIR, "db.json");

function blank() {
  return {
    users: [],
    otps: [],
    pending: [],
    categories: [],
    posts: [],
    reactions: [],
    saves: [],
    clicks: [],
    consultations: [],
    results: [],
    conversations: [],
    messages: [],
    tickets: [],
    push: [],
    notifications: [],
    searches: [],
    settings: { admin_online: false, agent_wait_seconds: 120, updated_at: nowIso() },
  };
}

function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(FILE)) {
    const fresh = blank();
    fs.writeFileSync(FILE, JSON.stringify(fresh));
    return fresh;
  }
  const parsed = JSON.parse(fs.readFileSync(FILE, "utf8"));
  return { ...blank(), ...parsed, settings: { ...blank().settings, ...(parsed.settings || {}) } };
}

let db = null;
function data() {
  if (!db) db = load();
  return db;
}
function save() {
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data()));
  fs.renameSync(tmp, FILE);
}

function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    email_confirmed: user.email_confirmed,
    created_at: user.created_at,
  };
}

function live(post, now = new Date()) {
  if (post.status !== "published") return false;
  if (post.expires_at && new Date(post.expires_at) <= now) return false;
  if (post.published_at && new Date(post.published_at) > now) return false;
  return true;
}

function categoryMap() {
  return new Map(data().categories.map((category) => [category.id, category]));
}

function decorate(post, userId, { admin = false } = {}) {
  const cats = categoryMap();
  const category = cats.get(post.category_id);
  const sub = cats.get(post.subcategory_id);
  const reactions = data().reactions.filter((row) => row.post_id === post.id && row.user_id === userId);
  const saved = data().saves.some((row) => row.post_id === post.id && row.user_id === userId);
  const view = {
    id: post.id,
    title: post.title,
    description: post.description,
    price: post.price,
    currency: post.currency || "USD",
    image_url: post.image_url,
    category_id: post.category_id,
    subcategory_id: post.subcategory_id,
    category_name: category?.name || null,
    category_slug: category?.slug || null,
    subcategory_name: sub?.name || null,
    subcategory_slug: sub?.slug || null,
    search_terms: post.search_terms || [],
    is_pinned: !!post.is_pinned,
    is_hot: !!post.is_hot,
    expires_at: post.expires_at,
    scheduled_at: post.scheduled_at,
    published_at: post.published_at,
    status: post.status,
    click_count: post.click_count || 0,
    like_count: post.like_count || 0,
    fire_count: post.fire_count || 0,
    save_count: post.save_count || 0,
    created_at: post.created_at,
    liked: reactions.some((row) => row.reaction === "like"),
    fired: reactions.some((row) => row.reaction === "fire"),
    saved,
  };
  if (admin) view.affiliate_url = post.affiliate_url;
  return view;
}

function withCounts(categories) {
  const counts = {};
  for (const post of data().posts) {
    if (!live(post)) continue;
    if (post.category_id) counts[post.category_id] = (counts[post.category_id] || 0) + 1;
    if (post.subcategory_id) counts[post.subcategory_id] = (counts[post.subcategory_id] || 0) + 1;
  }
  return categories
    .filter((category) => category.is_active !== false)
    .map((category) => ({ ...category, product_count: counts[category.id] || 0 }))
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
}

export const localStore = {
  mode: "local",
  async init() {
    data();
  },

  async ensureAdmin({ email, password, name }) {
    const existing = data().users.find((user) => user.email === email);
    if (existing) {
      if (existing.role !== "admin") {
        existing.role = "admin";
        save();
      }
      return publicUser(existing);
    }
    const user = {
      id: id(),
      email,
      name,
      role: "admin",
      password_hash: hashPassword(password),
      email_confirmed: true,
      session_version: 1,
      created_at: nowIso(),
    };
    data().users.push(user);
    save();
    return publicUser(user);
  },

  async createUser({ email, name, password, role = "user", confirmed = false }) {
    if (data().users.some((user) => user.email === email)) {
      const err = new Error("exists");
      err.code = "exists";
      throw err;
    }
    const user = {
      id: id(),
      email,
      name,
      role,
      password_hash: hashPassword(password),
      email_confirmed: confirmed,
      session_version: 1,
      created_at: nowIso(),
    };
    data().users.push(user);
    save();
    return publicUser(user);
  },

  async saveAdminPasscode(userId, passcodeHash) {
    data().admin_passcodes ||= {};
    data().admin_passcodes[userId] = passcodeHash;
    save();
  },
  async getAdminPasscode(userId) {
    return data().admin_passcodes?.[userId] || null;
  },
  async findUserByEmail(email) {
    return publicUser(data().users.find((user) => user.email === email));
  },

  async findUserById(userId) {
    return publicUser(data().users.find((user) => user.id === userId));
  },

  async isConfirmed(userId) {
    return !!data().users.find((user) => user.id === userId)?.email_confirmed;
  },

  async verifyPassword(email, password) {
    const user = data().users.find((row) => row.email === email);
    if (!user) {
      dummyPasswordCheck(password);
      return null;
    }
    if (!checkPassword(password, user.password_hash)) return null;
    return { user: publicUser(user), confirmed: !!user.email_confirmed, session: null };
  },

  async setConfirmed(userId) {
    const user = data().users.find((row) => row.id === userId);
    if (!user) return;
    user.email_confirmed = true;
    save();
  },

  async updatePassword(userId, password) {
    const user = data().users.find((row) => row.id === userId);
    if (!user) return;
    user.password_hash = hashPassword(password);
    user.session_version = (user.session_version || 1) + 1;
    save();
    return user.session_version;
  },

  async sessionVersion(userId) {
    return data().users.find((row) => row.id === userId)?.session_version || 0;
  },

  async listUsers() {
    return data().users.map(publicUser).sort((a, b) => b.created_at.localeCompare(a.created_at));
  },

  async setUserRole(userId, role) {
    const user = data().users.find((row) => row.id === userId);
    if (!user) return null;
    user.role = role;
    save();
    return publicUser(user);
  },

  async countAdmins() {
    return data().users.filter((user) => user.role === "admin").length;
  },

  async invalidateActiveOtps(email, purpose) {
    const now = Date.now();
    for (const otp of data().otps) {
      if (otp.email === email && otp.purpose === purpose && !otp.used_at) {
        otp.used_at = new Date(now).toISOString();
      }
    }
    save();
  },

  async createOtp({ email, userId, purpose, codeHash, expiresAt }) {
    const row = {
      id: id(),
      email,
      user_id: userId || null,
      purpose,
      code_hash: codeHash,
      expires_at: expiresAt,
      attempts: 0,
      used_at: null,
      created_at: nowIso(),
    };
    data().otps.push(row);
    save();
    return row;
  },

  async getActiveOtp(email, purpose) {
    return (
      data()
        .otps.filter((otp) => otp.email === email && otp.purpose === purpose && !otp.used_at)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))[0] || null
    );
  },

  async incrementOtpAttempts(otpId) {
    const otp = data().otps.find((row) => row.id === otpId);
    if (!otp) return 0;
    otp.attempts += 1;
    save();
    return otp.attempts;
  },

  async consumeOtp(otpId) {
    const otp = data().otps.find((row) => row.id === otpId);
    if (!otp) return;
    otp.used_at = nowIso();
    save();
  },

  async invalidateOtp(otpId) {
    const otp = data().otps.find((row) => row.id === otpId);
    if (!otp) return;
    otp.used_at = nowIso();
    save();
  },

  async putPending({ email, purpose, payload, expiresAt }) {
    data().pending = data().pending.filter((row) => !(row.email === email && row.purpose === purpose));
    data().pending.push({ id: id(), email, purpose, payload, expires_at: expiresAt, created_at: nowIso() });
    save();
  },

  async takePending(email, purpose) {
    const row = data()
      .pending.filter((item) => item.email === email && item.purpose === purpose)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    data().pending = data().pending.filter((item) => item !== row);
    save();
    if (!row || new Date(row.expires_at) < new Date()) return null;
    return row.payload;
  },

  async listCategories() {
    return withCounts(data().categories);
  },

  async allCategories() {
    return data().categories.slice().sort((a, b) => a.sort_order - b.sort_order);
  },

  async categoryBySlug(slug) {
    return data().categories.find((category) => category.slug === slug && category.is_active !== false) || null;
  },

  async createCategory(input) {
    let slug = slugify(input.slug || input.name);
    const taken = new Set(data().categories.map((category) => category.slug));
    const base = slug;
    let n = 2;
    while (taken.has(slug)) slug = `${base}-${n++}`;
    const siblings = data().categories.filter((category) => (category.parent_id || null) === (input.parent_id || null));
    const row = {
      id: id(),
      parent_id: input.parent_id || null,
      name: input.name,
      slug,
      icon: input.icon || "tag",
      sort_order: input.sort_order ?? siblings.length,
      is_active: input.is_active !== false,
      created_at: nowIso(),
    };
    data().categories.push(row);
    save();
    return row;
  },

  async updateCategory(categoryId, patch) {
    const row = data().categories.find((category) => category.id === categoryId);
    if (!row) return null;
    if (patch.name != null) row.name = patch.name;
    if (patch.icon != null) row.icon = patch.icon;
    if (patch.parent_id !== undefined) row.parent_id = patch.parent_id || null;
    if (patch.is_active != null) row.is_active = !!patch.is_active;
    if (patch.slug) {
      const slug = slugify(patch.slug);
      if (!data().categories.some((category) => category.slug === slug && category.id !== row.id)) row.slug = slug;
    }
    save();
    return row;
  },

  async deleteCategory(categoryId) {
    const ids = new Set([categoryId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const category of data().categories) {
        if (category.parent_id && ids.has(category.parent_id) && !ids.has(category.id)) {
          ids.add(category.id);
          grew = true;
        }
      }
    }
    for (const post of data().posts) {
      if (ids.has(post.category_id)) post.category_id = null;
      if (ids.has(post.subcategory_id)) post.subcategory_id = null;
    }
    data().categories = data().categories.filter((category) => !ids.has(category.id));
    save();
  },

  async moveCategory(categoryId, direction) {
    const row = data().categories.find((category) => category.id === categoryId);
    if (!row) return;
    const siblings = data()
      .categories.filter((category) => (category.parent_id || null) === (row.parent_id || null))
      .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
    const index = siblings.findIndex((category) => category.id === categoryId);
    const swapWith = siblings[index + (direction === "up" ? -1 : 1)];
    if (!swapWith) return;
    const order = row.sort_order;
    row.sort_order = swapWith.sort_order;
    swapWith.sort_order = order;
    if (row.sort_order === swapWith.sort_order) {
      row.sort_order += direction === "up" ? -1 : 1;
    }
    save();
  },

  async listFeed({ q, categoryId, subcategoryId, min, max, hot, newToday, sort, offset, limit, userId }) {
    const now = new Date();
    let rows = data().posts.filter((post) => live(post, now));
    if (categoryId) rows = rows.filter((post) => post.category_id === categoryId);
    if (subcategoryId) rows = rows.filter((post) => post.subcategory_id === subcategoryId);
    if (min != null) rows = rows.filter((post) => post.price != null && Number(post.price) >= min);
    if (max != null) rows = rows.filter((post) => post.price != null && Number(post.price) <= max);
    if (hot) rows = rows.filter((post) => post.is_hot);
    if (newToday) {
      const start = startOfUtcDay(now).getTime();
      rows = rows.filter((post) => post.published_at && new Date(post.published_at).getTime() >= start);
    }
    if (q) {
      rows = rows
        .map((post) => ({ post, score: scorePost(post, q) }))
        .filter((item) => item.score >= 1.5)
        .sort((a, b) => b.score - a.score)
        .map((item) => item.post);
    }
    const pinned = rows.filter((post) => post.is_pinned);
    const rest = rows.filter((post) => !post.is_pinned);
    const cmp = {
      popular: (a, b) => (b.click_count || 0) - (a.click_count || 0),
      price_asc: (a, b) => (a.price ?? Infinity) - (b.price ?? Infinity),
      price_desc: (a, b) => (b.price ?? -1) - (a.price ?? -1),
      newest: (a, b) => new Date(b.published_at || 0) - new Date(a.published_at || 0),
    }[sort] || ((a, b) => new Date(b.published_at || 0) - new Date(a.published_at || 0));
    if (!q || sort !== "newest") {
      pinned.sort(cmp);
      rest.sort(cmp);
    }
    const ordered = [...pinned, ...rest];
    const start = offset || 0;
    const size = limit || 12;
    const slice = ordered.slice(start, start + size);
    return {
      posts: slice.map((post) => decorate(post, userId)),
      nextOffset: start + size < ordered.length ? start + size : null,
      total: ordered.length,
    };
  },

  async getPost(postId, userId, { admin = false } = {}) {
    const post = data().posts.find((row) => row.id === postId);
    if (!post) return null;
    if (!admin && post.status !== "published" && post.status !== "unlisted") return null;
    if (!admin && post.status === "published" && !live(post) && post.status !== "unlisted") return null;
    return decorate(post, userId, { admin });
  },

  async getRawPost(postId) {
    return data().posts.find((row) => row.id === postId) || null;
  },

  async createPost(input) {
    const post = {
      id: id(),
      title: input.title,
      description: input.description || "",
      price: input.price,
      currency: input.currency || "USD",
      image_url: input.image_url || null,
      affiliate_url: input.affiliate_url,
      category_id: input.category_id || null,
      subcategory_id: input.subcategory_id || null,
      search_terms: input.search_terms || [],
      is_pinned: !!input.is_pinned,
      is_hot: !!input.is_hot,
      expires_at: input.expires_at || null,
      scheduled_at: input.scheduled_at || null,
      published_at: input.published_at || null,
      status: input.status || "draft",
      click_count: 0,
      like_count: 0,
      fire_count: 0,
      save_count: 0,
      notified_at: null,
      created_by: input.created_by || null,
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    data().posts.push(post);
    save();
    return decorate(post, null, { admin: true });
  },

  async updatePost(postId, patch) {
    const post = data().posts.find((row) => row.id === postId);
    if (!post) return null;
    const fields = [
      "title",
      "description",
      "price",
      "currency",
      "image_url",
      "affiliate_url",
      "category_id",
      "subcategory_id",
      "search_terms",
      "is_pinned",
      "is_hot",
      "expires_at",
      "scheduled_at",
      "published_at",
      "status",
      "notified_at",
    ];
    for (const field of fields) {
      if (patch[field] !== undefined) post[field] = patch[field];
    }
    post.updated_at = nowIso();
    save();
    return decorate(post, null, { admin: true });
  },

  async deletePost(postId) {
    data().posts = data().posts.filter((post) => post.id !== postId);
    data().reactions = data().reactions.filter((row) => row.post_id !== postId);
    data().saves = data().saves.filter((row) => row.post_id !== postId);
    save();
  },

  async listAdminPosts({ status, q } = {}) {
    let rows = data().posts.slice();
    if (status) rows = rows.filter((post) => post.status === status);
    if (q) {
      const needle = q.toLowerCase();
      rows = rows.filter((post) =>
        `${post.title} ${post.description} ${(post.search_terms || []).join(" ")}`.toLowerCase().includes(needle),
      );
    }
    rows.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    return rows.map((post) => decorate(post, null, { admin: true }));
  },

  async suggest(q) {
    const needle = String(q || "").trim().toLowerCase();
    if (needle.length < 1) return [];
    const terms = new Set();
    for (const post of data().posts) {
      if (post.status !== "published") continue;
      for (const term of post.search_terms || []) {
        if (term.includes(needle) || scorePost({ title: term, description: "", search_terms: [] }, needle) >= 2) {
          terms.add(term);
        }
      }
      if (post.title.toLowerCase().includes(needle)) terms.add(post.title);
    }
    return [...terms].sort((a, b) => a.length - b.length).slice(0, 8);
  },

  async countPosts() {
    return data().posts.length;
  },

  async toggleReaction(userId, postId, reaction) {
    const post = data().posts.find((row) => row.id === postId);
    if (!post) return null;
    const existing = data().reactions.find(
      (row) => row.user_id === userId && row.post_id === postId && row.reaction === reaction,
    );
    const key = reaction === "fire" ? "fire_count" : "like_count";
    if (existing) {
      data().reactions = data().reactions.filter((row) => row !== existing);
      post[key] = Math.max(0, (post[key] || 0) - 1);
    } else {
      data().reactions.push({ user_id: userId, post_id: postId, reaction, created_at: nowIso() });
      post[key] = (post[key] || 0) + 1;
    }
    save();
    return decorate(post, userId);
  },

  async toggleSave(userId, postId) {
    const post = data().posts.find((row) => row.id === postId);
    if (!post) return null;
    const existing = data().saves.find((row) => row.user_id === userId && row.post_id === postId);
    if (existing) {
      data().saves = data().saves.filter((row) => row !== existing);
      post.save_count = Math.max(0, (post.save_count || 0) - 1);
    } else {
      data().saves.push({ user_id: userId, post_id: postId, created_at: nowIso() });
      post.save_count = (post.save_count || 0) + 1;
    }
    save();
    return decorate(post, userId);
  },

  async listSaved(userId) {
    const ids = data()
      .saves.filter((row) => row.user_id === userId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((row) => row.post_id);
    return ids
      .map((postId) => data().posts.find((post) => post.id === postId))
      .filter(Boolean)
      .map((post) => decorate(post, userId));
  },

  async recordClick({ postId, ipHash, userId, referrer }) {
    const post = data().posts.find((row) => row.id === postId);
    if (!post) return null;
    data().clicks.push({
      id: id(),
      post_id: postId,
      created_at: nowIso(),
      ip_hash: ipHash,
      user_id: userId || null,
      referrer: referrer || null,
    });
    post.click_count = (post.click_count || 0) + 1;
    save();
    return post.affiliate_url;
  },

  async createConsultation(input) {
    const row = {
      id: id(),
      user_id: input.user_id,
      product_name: input.product_name,
      features: input.features || [],
      budget_min: input.budget_min,
      budget_max: input.budget_max,
      notes: input.notes || "",
      image_url: input.image_url || null,
      status: "pending",
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    data().consultations.push(row);
    save();
    return { ...row, results: [] };
  },

  async listConsultations({ userId, status } = {}) {
    let rows = data().consultations.slice();
    if (userId) rows = rows.filter((row) => row.user_id === userId);
    if (status) rows = rows.filter((row) => row.status === status);
    rows.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return rows.map((row) => ({
      ...row,
      results: data()
        .results.filter((result) => result.consultation_id === row.id)
        .map((result) => {
          const post = data().posts.find((item) => item.id === result.post_id);
          return { ...result, post: post ? decorate(post, row.user_id) : null };
        }),
    }));
  },

  async getConsultation(consultationId) {
    const row = data().consultations.find((item) => item.id === consultationId);
    if (!row) return null;
    const user = publicUser(data().users.find((item) => item.id === row.user_id));
    return {
      ...row,
      user,
      results: data()
        .results.filter((result) => result.consultation_id === row.id)
        .map((result) => ({
          ...result,
          post: (() => {
            const post = data().posts.find((item) => item.id === result.post_id);
            return post ? decorate(post, null, { admin: true }) : null;
          })(),
        })),
    };
  },

  async setConsultationStatus(consultationId, status) {
    const row = data().consultations.find((item) => item.id === consultationId);
    if (!row) return null;
    row.status = status;
    row.updated_at = nowIso();
    save();
    return row;
  },

  async addConsultationResult({ consultationId, postId, note }) {
    const row = { id: id(), consultation_id: consultationId, post_id: postId, note: note || "", created_at: nowIso() };
    data().results.push(row);
    const consult = data().consultations.find((item) => item.id === consultationId);
    if (consult) {
      consult.status = "found";
      consult.updated_at = nowIso();
    }
    save();
    return row;
  },

  async createConversation(input) {
    const row = {
      id: id(),
      user_id: input.user_id || null,
      guest_name: input.guest_name || null,
      guest_email: input.guest_email || null,
      pending_prompt: null,
      created_at: nowIso(),
    };
    data().conversations.push(row);
    save();
    return row;
  },

  async getConversation(conversationId) {
    return data().conversations.find((row) => row.id === conversationId) || null;
  },

  async latestConversationForUser(userId) {
    return (
      data()
        .conversations.filter((row) => row.user_id === userId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))[0] || null
    );
  },

  async updateConversation(conversationId, patch) {
    const row = data().conversations.find((item) => item.id === conversationId);
    if (!row) return null;
    Object.assign(row, patch);
    save();
    return row;
  },

  async addMessage({ conversationId, sender, body }) {
    const row = { id: id(), conversation_id: conversationId, sender, body, created_at: nowIso() };
    data().messages.push(row);
    save();
    return row;
  },

  async listMessages(conversationId) {
    return data()
      .messages.filter((row) => row.conversation_id === conversationId)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  },

  async createTicket(input) {
    const row = {
      id: id(),
      conversation_id: input.conversation_id,
      user_id: input.user_id || null,
      guest_name: input.guest_name || null,
      guest_email: input.guest_email || null,
      subject: input.subject || "Support request",
      status: input.status,
      live_until: input.live_until || null,
      admin_replied: false,
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    data().tickets.push(row);
    save();
    return row;
  },

  async updateTicket(ticketId, patch) {
    const row = data().tickets.find((item) => item.id === ticketId);
    if (!row) return null;
    Object.assign(row, patch, { updated_at: nowIso() });
    save();
    return row;
  },

  async getTicket(ticketId) {
    const row = data().tickets.find((item) => item.id === ticketId);
    if (!row) return null;
    return { ...row, messages: await this.listMessages(row.conversation_id) };
  },

  async latestTicket(conversationId) {
    return (
      data()
        .tickets.filter((row) => row.conversation_id === conversationId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))[0] || null
    );
  },

  async listTickets({ status, userId } = {}) {
    let rows = data().tickets.slice();
    if (status) rows = rows.filter((row) => row.status === status);
    if (userId) rows = rows.filter((row) => row.user_id === userId);
    rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return rows.map((row) => {
      const messages = data().messages.filter((message) => message.conversation_id === row.conversation_id);
      const last = messages[messages.length - 1];
      return { ...row, last_message: last?.body || "", last_sender: last?.sender || null };
    });
  },

  async ticketCounts() {
    const counts = { live: 0, outstanding: 0, resolved: 0 };
    for (const ticket of data().tickets) {
      if (counts[ticket.status] != null) counts[ticket.status] += 1;
    }
    return counts;
  },

  async dueLiveTickets(now = new Date()) {
    return data().tickets.filter(
      (ticket) =>
        ticket.status === "live" &&
        !ticket.admin_replied &&
        ticket.live_until &&
        new Date(ticket.live_until) <= now,
    );
  },

  async addNotification(input) {
    const row = {
      id: id(),
      user_id: input.user_id,
      type: input.type,
      title: input.title,
      body: input.body || "",
      link: input.link || null,
      read_at: null,
      created_at: nowIso(),
    };
    data().notifications.push(row);
    save();
    return row;
  },

  async listNotifications(userId) {
    return data()
      .notifications.filter((row) => row.user_id === userId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, 50);
  },

  async markNotificationRead(notificationId, userId) {
    const row = data().notifications.find((item) => item.id === notificationId && item.user_id === userId);
    if (!row) return;
    row.read_at = nowIso();
    save();
  },

  async markAllNotificationsRead(userId) {
    for (const row of data().notifications) {
      if (row.user_id === userId && !row.read_at) row.read_at = nowIso();
    }
    save();
  },

  async unreadCount(userId) {
    return data().notifications.filter((row) => row.user_id === userId && !row.read_at).length;
  },

  async savePush({ userId, endpoint, p256dh, auth }) {
    const existing = data().push.find((row) => row.endpoint === endpoint);
    if (existing) {
      existing.user_id = userId || existing.user_id;
      existing.p256dh = p256dh;
      existing.auth = auth;
    } else {
      data().push.push({ id: id(), user_id: userId || null, endpoint, p256dh, auth, created_at: nowIso() });
    }
    save();
  },

  async removePush(endpoint) {
    data().push = data().push.filter((row) => row.endpoint !== endpoint);
    save();
  },

  async listPush() {
    return data().push.slice();
  },

  async getSettings() {
    return { ...data().settings };
  },

  async updateSettings(patch) {
    data().settings = { ...data().settings, ...patch, updated_at: nowIso() };
    save();
    return { ...data().settings };
  },

  async logSearch(term) {
    const clean = String(term || "").trim().toLowerCase().slice(0, 80);
    if (!clean) return;
    data().searches.push({ id: id(), term: clean, created_at: nowIso() });
    if (data().searches.length > 5000) data().searches = data().searches.slice(-4000);
    save();
  },

  async analytics() {
    const clicks = data().clicks;
    const days = [];
    const today = startOfUtcDay();
    for (let i = 13; i >= 0; i -= 1) {
      const day = new Date(today.getTime() - i * 86400000);
      const key = day.toISOString().slice(0, 10);
      const count = clicks.filter((click) => click.created_at.slice(0, 10) === key).length;
      days.push({ date: key, count });
    }
    const termMap = new Map();
    for (const row of data().searches) termMap.set(row.term, (termMap.get(row.term) || 0) + 1);
    const topSearches = [...termMap.entries()]
      .map(([term, count]) => ({ term, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);
    const weekAgo = Date.now() - 7 * 86400000;
    const posts = data()
      .posts.slice()
      .sort((a, b) => (b.click_count || 0) - (a.click_count || 0))
      .slice(0, 8)
      .map((post) => ({ id: post.id, title: post.title, clicks: post.click_count || 0 }));
    return {
      totalClicks: clicks.length,
      clicksPerPost: posts,
      topPosts: posts,
      clicksByDay: days,
      topSearches,
      newUsers: data().users.filter((user) => new Date(user.created_at).getTime() >= weekAgo).length,
      subscribers: data().push.length,
      totalUsers: data().users.length,
      publishedPosts: data().posts.filter((post) => post.status === "published").length,
    };
  },

  async publishDue(now = new Date()) {
    const due = data().posts.filter(
      (post) => post.status === "scheduled" && post.scheduled_at && new Date(post.scheduled_at) <= now,
    );
    for (const post of due) {
      post.status = "published";
      post.published_at = post.scheduled_at;
      post.updated_at = nowIso();
    }
    if (due.length) save();
    return due.map((post) => decorate(post, null, { admin: true }));
  },

  async expireDue(now = new Date()) {
    let count = 0;
    for (const post of data().posts) {
      if (post.status === "published" && post.expires_at && new Date(post.expires_at) <= now) {
        post.status = "expired";
        post.updated_at = nowIso();
        count += 1;
      }
    }
    if (count) save();
    return count;
  },
};
