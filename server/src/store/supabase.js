// Supabase store. Service role stays on the server. Mirrors localStore.
import { createClient } from "@supabase/supabase-js";
import { config } from "../config.js";
import { HttpError, nowIso, slugify, startOfUtcDay } from "../util.js";

let adminClient;

function db() {
  if (!adminClient) {
    adminClient = createClient(config.supabaseUrl, config.supabaseService, {
      auth: { flowType: "implicit", persistSession: false, autoRefreshToken: false },
    });
  }
  return adminClient;
}

function anon() {
  return createClient(config.supabaseUrl, config.supabaseAnon, {
    auth: { flowType: "implicit", persistSession: false, autoRefreshToken: false },
  });
}

function fail(error, fallback = "Request failed.") {
  if (!error) return;
  console.error("[db]", error.message || error);
  throw new HttpError(500, fallback);
}

function profile(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    email_confirmed: true,
    created_at: row.created_at,
  };
}

function num(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

async function categoryMap() {
  const { data, error } = await db().from("categories").select("*");
  fail(error, "Could not load categories.");
  return new Map((data || []).map((row) => [row.id, row]));
}

function decorate(post, cats, flags = {}, { admin = false } = {}) {
  const category = cats.get(post.category_id);
  const sub = cats.get(post.subcategory_id);
  const view = {
    id: post.id,
    title: post.title,
    description: post.description,
    price: num(post.price),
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
    liked: !!flags.liked,
    fired: !!flags.fired,
    saved: !!flags.saved,
  };
  if (admin) view.affiliate_url = post.affiliate_url;
  return view;
}

async function flagsFor(userId, postIds) {
  const map = new Map();
  if (!userId || !postIds.length) return map;
  const [{ data: reactions }, { data: saves }] = await Promise.all([
    db().from("post_reactions").select("post_id, reaction").eq("user_id", userId).in("post_id", postIds),
    db().from("saved_posts").select("post_id").eq("user_id", userId).in("post_id", postIds),
  ]);
  for (const id of postIds) map.set(id, { liked: false, fired: false, saved: false });
  for (const row of reactions || []) {
    const flags = map.get(row.post_id);
    if (!flags) continue;
    if (row.reaction === "like") flags.liked = true;
    if (row.reaction === "fire") flags.fired = true;
  }
  for (const row of saves || []) {
    const flags = map.get(row.post_id);
    if (flags) flags.saved = true;
  }
  return map;
}

export const supabaseStore = {
  mode: "supabase",
  async init() {
    const { error } = await db().from("site_settings").select("id").limit(1);
    if (error) throw new Error(`Supabase is not ready: ${error.message}`);
  },

  async ensureAdmin({ email, password, name }) {
    const existing = await this.findUserByEmail(email);
    if (existing) {
      if (existing.role !== "admin") await this.setUserRole(existing.id, "admin");
      return this.findUserByEmail(email);
    }
    const { data, error } = await db().auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { name },
    });
    if (error) throw new HttpError(400, "Could not create the admin account.");
    await db().from("profiles").upsert({ id: data.user.id, name, email, role: "admin" });
    return this.findUserById(data.user.id);
  },

  async createUser({ email, name, password, role = "user", confirmed = false }) {
    const { data, error } = await db().auth.admin.createUser({
      email,
      password,
      email_confirm: confirmed,
      user_metadata: { name },
    });
    if (error) {
      if (/already|registered|exists/i.test(error.message || "")) {
        const err = new Error("exists");
        err.code = "exists";
        throw err;
      }
      console.error("[auth] createUser", error.message);
      throw new HttpError(400, "Could not create the account.");
    }
    const { error: profileError } = await db()
      .from("profiles")
      .upsert({ id: data.user.id, name, email, role });
    fail(profileError, "Could not save the profile.");
    return { id: data.user.id, email, name, role, email_confirmed: confirmed, created_at: nowIso() };
  },

  async nativeLogin({ email, password }) {
    const { data, error } = await anon().auth.signInWithPassword({ email, password });
    if (error || !data?.session) throw new HttpError(401, "Invalid email or password, or email not confirmed yet.");
    return { access_token: data.session.access_token, refresh_token: data.session.refresh_token, user: await this.findUserById(data.user.id) };
  },
  async nativeSignup({ email, password, name, redirectTo }) {
    const { data, error } = await anon().auth.signUp({
      email, password, options: { data: { name }, emailRedirectTo: redirectTo },
    });
    if (error) {
      if (/already|registered|exists/i.test(error.message || "")) throw new HttpError(409, "An account already exists for this email.");
      throw new HttpError(400, error.message || "Could not create the account.");
    }
    return { user: data.user, session: data.session };
  },

  async verifyEmailLink({ tokenHash, type }) {
    const { data, error } = await anon().auth.verifyOtp({ token_hash: tokenHash, type: type || "email" });
    if (error || !data?.session) throw new HttpError(400, "That confirmation link is invalid or expired.");
    return { access_token: data.session.access_token, refresh_token: data.session.refresh_token, user: await this.findUserById(data.user.id) };
  },

  async exchangeOAuthCode({ code, verifier }) {
    const response = await fetch(`${config.supabaseUrl}/auth/v1/token?grant_type=pkce`, {
      method: "POST", headers: { apikey: config.supabaseAnon, "content-type": "application/json" },
      body: JSON.stringify({ auth_code: code, code_verifier: verifier }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) throw new HttpError(400, data.msg || data.message || "Google sign-in could not be completed.");
    const user = await this.userFromAccessToken(data.access_token);
    if (!user) throw new HttpError(400, "Your account profile is not ready yet. Try again.");
    return { access_token: data.access_token, refresh_token: data.refresh_token, user };
  },

  async saveAdminPasscode(userId, passcodeHash) {
    const { error } = await db().from("admin_passcodes").upsert({ user_id: userId, passcode_hash: passcodeHash, updated_at: nowIso() });
    fail(error, "Could not save the admin passcode.");
  },
  async getAdminPasscode(userId) {
    const { data, error } = await db().from("admin_passcodes").select("passcode_hash").eq("user_id", userId).maybeSingle();
    fail(error, "Could not check admin security settings.");
    return data?.passcode_hash || null;
  },
  async findUserByEmail(email) {
    const { data, error } = await db().from("profiles").select("*").eq("email", email).maybeSingle();
    fail(error, "Could not look up that account.");
    return profile(data);
  },

  async findUserById(userId) {
    const { data, error } = await db().from("profiles").select("*").eq("id", userId).maybeSingle();
    fail(error, "Could not load the profile.");
    return profile(data);
  },

  async isConfirmed(userId) {
    const { data, error } = await db().auth.admin.getUserById(userId);
    if (error || !data?.user) return false;
    return Boolean(data.user.email_confirmed_at || data.user.confirmed_at);
  },

  async verifyPassword(email, password) {
    const client = anon();
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error || !data?.session) return null;
    await fetch(`${config.supabaseUrl}/auth/v1/logout?scope=local`, {
      method: "POST",
      headers: {
        apikey: config.supabaseAnon,
        Authorization: `Bearer ${data.session.access_token}`,
      },
    }).catch(() => {});
    const user = await this.findUserById(data.user.id);
    return {
      user,
      confirmed: Boolean(data.user.email_confirmed_at || data.user.confirmed_at),
      session: null,
    };
  },

  async mintSession(email) {
    const { data: link, error } = await db().auth.admin.generateLink({ type: "magiclink", email });
    if (error || !link?.properties?.hashed_token) {
      console.error("[auth] generateLink", error?.message);
      throw new HttpError(500, "Could not start your session. Try again.");
    }
    const client = anon();
    const { data, error: verifyError } = await client.auth.verifyOtp({
      type: "magiclink",
      token_hash: link.properties.hashed_token,
    });
    if (verifyError || !data?.session) {
      console.error("[auth] verifyOtp", verifyError?.message);
      throw new HttpError(500, "Could not start your session. Try again.");
    }
    return {
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
    };
  },

  async setConfirmed(userId) {
    const { error } = await db().auth.admin.updateUserById(userId, { email_confirm: true });
    fail(error, "Could not confirm the account.");
  },

  async updatePassword(userId, password) {
    const { error } = await db().auth.admin.updateUserById(userId, { password });
    fail(error, "Could not update the password.");
    await db().auth.admin.signOut(userId, "global");
    return 1;
  },

  async sessionVersion() {
    return 1;
  },

  async userFromAccessToken(token) {
    const { data, error } = await db().auth.getUser(token);
    if (error || !data?.user) return null;
    return this.findUserById(data.user.id);
  },

  async refreshSession(refreshToken) {
    const client = anon();
    const { data, error } = await client.auth.refreshSession({ refresh_token: refreshToken });
    if (error || !data?.session) return null;
    return {
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
    };
  },

  async logoutAccessToken(token) {
    await fetch(`${config.supabaseUrl}/auth/v1/logout?scope=local`, {
      method: "POST",
      headers: { apikey: config.supabaseAnon, Authorization: `Bearer ${token}` },
    }).catch(() => {});
  },

  async listUsers() {
    const { data, error } = await db().from("profiles").select("*").order("created_at", { ascending: false });
    fail(error, "Could not list users.");
    return (data || []).map(profile);
  },

  async setUserRole(userId, role) {
    const { data, error } = await db().from("profiles").update({ role }).eq("id", userId).select("*").maybeSingle();
    fail(error, "Could not update that user.");
    return profile(data);
  },

  async countAdmins() {
    const { count, error } = await db().from("profiles").select("id", { count: "exact", head: true }).eq("role", "admin");
    fail(error, "Could not count admins.");
    return count || 0;
  },

  async invalidateActiveOtps(email, purpose) {
    await db()
      .from("otp_codes")
      .update({ used_at: nowIso() })
      .eq("email", email)
      .eq("purpose", purpose)
      .is("used_at", null);
  },

  async createOtp({ email, userId, purpose, codeHash, expiresAt }) {
    const { data, error } = await db()
      .from("otp_codes")
      .insert({
        email,
        user_id: userId || null,
        purpose,
        code_hash: codeHash,
        expires_at: expiresAt,
      })
      .select("*")
      .single();
    fail(error, "Could not create a code.");
    return data;
  },

  async getActiveOtp(email, purpose) {
    const { data, error } = await db()
      .from("otp_codes")
      .select("*")
      .eq("email", email)
      .eq("purpose", purpose)
      .is("used_at", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    fail(error, "Could not read the code.");
    return data;
  },

  async incrementOtpAttempts(otpId) {
    const current = await db().from("otp_codes").select("attempts").eq("id", otpId).single();
    const attempts = (current.data?.attempts || 0) + 1;
    await db().from("otp_codes").update({ attempts }).eq("id", otpId);
    return attempts;
  },

  async consumeOtp(otpId) {
    await db().from("otp_codes").update({ used_at: nowIso() }).eq("id", otpId);
  },

  async invalidateOtp(otpId) {
    await db().from("otp_codes").update({ used_at: nowIso() }).eq("id", otpId);
  },

  async putPending({ email, purpose, payload, expiresAt }) {
    await db().from("pending_sessions").delete().eq("email", email).eq("purpose", purpose);
    const { error } = await db().from("pending_sessions").insert({
      email,
      purpose,
      token_enc: payload,
      expires_at: expiresAt,
    });
    fail(error, "Could not continue sign-in.");
  },

  async takePending(email, purpose) {
    const { data } = await db()
      .from("pending_sessions")
      .select("*")
      .eq("email", email)
      .eq("purpose", purpose)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    await db().from("pending_sessions").delete().eq("email", email).eq("purpose", purpose);
    if (!data || new Date(data.expires_at) < new Date()) return null;
    return data.token_enc;
  },

  async listCategories() {
    const { data, error } = await db().from("categories").select("*").eq("is_active", true).order("sort_order");
    fail(error, "Could not load categories.");
    const { data: posts } = await db()
      .from("posts")
      .select("category_id, subcategory_id")
      .eq("status", "published");
    const counts = {};
    for (const post of posts || []) {
      if (post.category_id) counts[post.category_id] = (counts[post.category_id] || 0) + 1;
      if (post.subcategory_id) counts[post.subcategory_id] = (counts[post.subcategory_id] || 0) + 1;
    }
    return (data || []).map((category) => ({ ...category, product_count: counts[category.id] || 0 }));
  },

  async categoryBySlug(slug) {
    const { data } = await db().from("categories").select("*").eq("slug", slug).eq("is_active", true).maybeSingle();
    return data;
  },

  async createCategory(input) {
    let slug = slugify(input.slug || input.name);
    const { data: existing } = await db().from("categories").select("slug");
    const taken = new Set((existing || []).map((row) => row.slug));
    const base = slug;
    let n = 2;
    while (taken.has(slug)) slug = `${base}-${n++}`;
    const { data, error } = await db()
      .from("categories")
      .insert({
        parent_id: input.parent_id || null,
        name: input.name,
        slug,
        icon: input.icon || "tag",
        sort_order: input.sort_order ?? 0,
        is_active: input.is_active !== false,
      })
      .select("*")
      .single();
    fail(error, "Could not create the category.");
    return data;
  },

  async updateCategory(categoryId, patch) {
    const update = {};
    if (patch.name != null) update.name = patch.name;
    if (patch.icon != null) update.icon = patch.icon;
    if (patch.parent_id !== undefined) update.parent_id = patch.parent_id || null;
    if (patch.is_active != null) update.is_active = !!patch.is_active;
    if (patch.slug) update.slug = slugify(patch.slug);
    const { data, error } = await db().from("categories").update(update).eq("id", categoryId).select("*").maybeSingle();
    fail(error, "Could not update the category.");
    return data;
  },

  async deleteCategory(categoryId) {
    const { data: all } = await db().from("categories").select("id, parent_id");
    const ids = new Set([categoryId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const category of all || []) {
        if (category.parent_id && ids.has(category.parent_id) && !ids.has(category.id)) {
          ids.add(category.id);
          grew = true;
        }
      }
    }
    const list = [...ids];
    await db().from("posts").update({ category_id: null }).in("category_id", list);
    await db().from("posts").update({ subcategory_id: null }).in("subcategory_id", list);
    const { error } = await db().from("categories").delete().in("id", list);
    fail(error, "Could not delete the category.");
  },

  async moveCategory(categoryId, direction) {
    const { data: row } = await db().from("categories").select("*").eq("id", categoryId).maybeSingle();
    if (!row) return;
    let query = db().from("categories").select("*").order("sort_order");
    query = row.parent_id ? query.eq("parent_id", row.parent_id) : query.is("parent_id", null);
    const { data: siblings } = await query;
    const index = (siblings || []).findIndex((category) => category.id === categoryId);
    const swapWith = siblings?.[index + (direction === "up" ? -1 : 1)];
    if (!swapWith) return;
    await db().from("categories").update({ sort_order: swapWith.sort_order }).eq("id", row.id);
    await db().from("categories").update({ sort_order: row.sort_order }).eq("id", swapWith.id);
  },

  async listFeed(opts) {
    const { data, error } = await db().rpc("search_posts", {
      p_q: opts.q || null,
      p_category: opts.categoryId || null,
      p_subcategory: opts.subcategoryId || null,
      p_min: opts.min ?? null,
      p_max: opts.max ?? null,
      p_hot: opts.hot || false,
      p_new_today: opts.newToday || false,
      p_sort: opts.sort || "newest",
      p_limit: (opts.limit || 12) + 1,
      p_offset: opts.offset || 0,
    });
    fail(error, "Search failed.");
    const size = opts.limit || 12;
    const rows = data || [];
    const page = rows.slice(0, size);
    const cats = await categoryMap();
    const flags = await flagsFor(opts.userId, page.map((post) => post.id));
    return {
      posts: page.map((post) => decorate(post, cats, flags.get(post.id))),
      nextOffset: rows.length > size ? (opts.offset || 0) + size : null,
    };
  },

  async getPost(postId, userId, { admin = false } = {}) {
    const { data, error } = await db().from("posts").select("*").eq("id", postId).maybeSingle();
    fail(error, "Could not load the post.");
    if (!data) return null;
    if (!admin && data.status !== "published" && data.status !== "unlisted") return null;
    const cats = await categoryMap();
    const flags = await flagsFor(userId, [postId]);
    return decorate(data, cats, flags.get(postId), { admin });
  },

  async createPost(input) {
    const { data, error } = await db()
      .from("posts")
      .insert({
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
        created_by: input.created_by || null,
      })
      .select("*")
      .single();
    fail(error, "Could not save the post.");
    const cats = await categoryMap();
    return decorate(data, cats, {}, { admin: true });
  },

  async updatePost(postId, patch) {
    const allowed = [
      "title", "description", "price", "currency", "image_url", "affiliate_url",
      "category_id", "subcategory_id", "search_terms", "is_pinned", "is_hot",
      "expires_at", "scheduled_at", "published_at", "status", "notified_at",
    ];
    const update = {};
    for (const field of allowed) if (patch[field] !== undefined) update[field] = patch[field];
    const { data, error } = await db().from("posts").update(update).eq("id", postId).select("*").maybeSingle();
    fail(error, "Could not update the post.");
    if (!data) return null;
    const cats = await categoryMap();
    return decorate(data, cats, {}, { admin: true });
  },

  async deletePost(postId) {
    const { error } = await db().from("posts").delete().eq("id", postId);
    fail(error, "Could not delete the post.");
  },

  async listAdminPosts({ status, q } = {}) {
    let query = db().from("posts").select("*").order("created_at", { ascending: false }).limit(200);
    if (status) query = query.eq("status", status);
    const { data, error } = await query;
    fail(error, "Could not list posts.");
    let rows = data || [];
    if (q) {
      const needle = q.toLowerCase();
      rows = rows.filter((post) =>
        `${post.title} ${post.description} ${(post.search_terms || []).join(" ")}`.toLowerCase().includes(needle),
      );
    }
    const cats = await categoryMap();
    return rows.map((post) => decorate(post, cats, {}, { admin: true }));
  },

  async suggest(q) {
    const { data, error } = await db().rpc("suggest_terms", { p_q: q });
    if (error) return [];
    return (data || []).map((row) => row.term).filter(Boolean);
  },

  async countPosts() {
    const { count, error } = await db().from("posts").select("id", { count: "exact", head: true });
    fail(error, "Could not count posts.");
    return count || 0;
  },

  async toggleReaction(userId, postId, reaction) {
    const key = reaction === "fire" ? "fire_count" : "like_count";
    const { data: existing } = await db()
      .from("post_reactions")
      .select("reaction")
      .eq("user_id", userId)
      .eq("post_id", postId)
      .eq("reaction", reaction)
      .maybeSingle();
    const { data: post } = await db().from("posts").select(key).eq("id", postId).maybeSingle();
    if (!post) return null;
    if (existing) {
      await db().from("post_reactions").delete().eq("user_id", userId).eq("post_id", postId).eq("reaction", reaction);
      await db().from("posts").update({ [key]: Math.max(0, (post[key] || 0) - 1) }).eq("id", postId);
    } else {
      await db().from("post_reactions").insert({ user_id: userId, post_id: postId, reaction });
      await db().from("posts").update({ [key]: (post[key] || 0) + 1 }).eq("id", postId);
    }
    return this.getPost(postId, userId, { admin: false });
  },

  async toggleSave(userId, postId) {
    const { data: existing } = await db()
      .from("saved_posts")
      .select("post_id")
      .eq("user_id", userId)
      .eq("post_id", postId)
      .maybeSingle();
    const { data: post } = await db().from("posts").select("save_count").eq("id", postId).maybeSingle();
    if (!post) return null;
    if (existing) {
      await db().from("saved_posts").delete().eq("user_id", userId).eq("post_id", postId);
      await db().from("posts").update({ save_count: Math.max(0, (post.save_count || 0) - 1) }).eq("id", postId);
    } else {
      await db().from("saved_posts").insert({ user_id: userId, post_id: postId });
      await db().from("posts").update({ save_count: (post.save_count || 0) + 1 }).eq("id", postId);
    }
    return this.getPost(postId, userId);
  },

  async listSaved(userId) {
    const { data, error } = await db()
      .from("saved_posts")
      .select("post_id, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });
    fail(error, "Could not load saved posts.");
    const ids = (data || []).map((row) => row.post_id);
    if (!ids.length) return [];
    const { data: posts } = await db().from("posts").select("*").in("id", ids);
    const cats = await categoryMap();
    const flags = await flagsFor(userId, ids);
    const byId = new Map((posts || []).map((post) => [post.id, post]));
    return ids.filter((id) => byId.get(id)).map((id) => decorate(byId.get(id), cats, flags.get(id)));
  },

  async recordClick({ postId, ipHash, userId, referrer }) {
    const { data: post } = await db().from("posts").select("affiliate_url").eq("id", postId).maybeSingle();
    if (!post) return null;
    await db().from("clicks").insert({
      post_id: postId,
      ip_hash: ipHash,
      user_id: userId || null,
      referrer: referrer || null,
    });
    await db().rpc("bump_click", { p_post: postId });
    return post.affiliate_url;
  },

  async createConsultation(input) {
    const { data, error } = await db()
      .from("consultations")
      .insert({
        user_id: input.user_id,
        product_name: input.product_name,
        features: input.features || [],
        budget_min: input.budget_min,
        budget_max: input.budget_max,
        notes: input.notes || "",
        image_url: input.image_url || null,
        status: "pending",
      })
      .select("*")
      .single();
    fail(error, "Could not save the consultation.");
    return { ...data, results: [] };
  },

  async listConsultations({ userId, status } = {}) {
    let query = db().from("consultations").select("*").order("created_at", { ascending: false });
    if (userId) query = query.eq("user_id", userId);
    if (status) query = query.eq("status", status);
    const { data, error } = await query;
    fail(error, "Could not load consultations.");
    const ids = (data || []).map((row) => row.id);
    let results = [];
    if (ids.length) {
      const res = await db().from("consultation_results").select("*").in("consultation_id", ids);
      results = res.data || [];
    }
    const postIds = results.map((row) => row.post_id).filter(Boolean);
    let posts = [];
    if (postIds.length) {
      const res = await db().from("posts").select("*").in("id", postIds);
      posts = res.data || [];
    }
    const cats = await categoryMap();
    const postMap = new Map(posts.map((post) => [post.id, decorate(post, cats)]));
    return (data || []).map((row) => ({
      ...row,
      budget_min: num(row.budget_min),
      budget_max: num(row.budget_max),
      results: results
        .filter((result) => result.consultation_id === row.id)
        .map((result) => ({ ...result, post: postMap.get(result.post_id) || null })),
    }));
  },

  async getConsultation(consultationId) {
    const { data } = await db().from("consultations").select("*").eq("id", consultationId).maybeSingle();
    if (!data) return null;
    const user = await this.findUserById(data.user_id);
    const { data: results } = await db().from("consultation_results").select("*").eq("consultation_id", consultationId);
    const cats = await categoryMap();
    const full = [];
    for (const result of results || []) {
      let post = null;
      if (result.post_id) {
        const loaded = await db().from("posts").select("*").eq("id", result.post_id).maybeSingle();
        if (loaded.data) post = decorate(loaded.data, cats, {}, { admin: true });
      }
      full.push({ ...result, post });
    }
    return { ...data, user, results: full };
  },

  async setConsultationStatus(consultationId, status) {
    const { data, error } = await db()
      .from("consultations")
      .update({ status, updated_at: nowIso() })
      .eq("id", consultationId)
      .select("*")
      .maybeSingle();
    fail(error, "Could not update the consultation.");
    return data;
  },

  async addConsultationResult({ consultationId, postId, note }) {
    const { data, error } = await db()
      .from("consultation_results")
      .insert({ consultation_id: consultationId, post_id: postId, note: note || "" })
      .select("*")
      .single();
    fail(error, "Could not save the recommendation.");
    await db().from("consultations").update({ status: "found", updated_at: nowIso() }).eq("id", consultationId);
    return data;
  },

  async createConversation(input) {
    const { data, error } = await db()
      .from("support_conversations")
      .insert({
        user_id: input.user_id || null,
        guest_name: input.guest_name || null,
        guest_email: input.guest_email || null,
      })
      .select("*")
      .single();
    fail(error, "Could not start the chat.");
    return data;
  },

  async getConversation(conversationId) {
    const { data } = await db().from("support_conversations").select("*").eq("id", conversationId).maybeSingle();
    return data;
  },

  async latestConversationForUser(userId) {
    const { data } = await db()
      .from("support_conversations")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    return data;
  },

  async updateConversation(conversationId, patch) {
    const { data, error } = await db()
      .from("support_conversations")
      .update(patch)
      .eq("id", conversationId)
      .select("*")
      .maybeSingle();
    fail(error, "Could not update the chat.");
    return data;
  },

  async addMessage({ conversationId, sender, body }) {
    const { data, error } = await db()
      .from("support_messages")
      .insert({ conversation_id: conversationId, sender, body })
      .select("*")
      .single();
    fail(error, "Could not save the message.");
    return data;
  },

  async listMessages(conversationId) {
    const { data, error } = await db()
      .from("support_messages")
      .select("*")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: true });
    fail(error, "Could not load messages.");
    return data || [];
  },

  async createTicket(input) {
    const { data, error } = await db()
      .from("tickets")
      .insert({
        conversation_id: input.conversation_id,
        user_id: input.user_id || null,
        guest_name: input.guest_name || null,
        guest_email: input.guest_email || null,
        subject: input.subject || "Support request",
        status: input.status,
        live_until: input.live_until || null,
        admin_replied: false,
      })
      .select("*")
      .single();
    fail(error, "Could not create the ticket.");
    return data;
  },

  async updateTicket(ticketId, patch) {
    const { data, error } = await db()
      .from("tickets")
      .update({ ...patch, updated_at: nowIso() })
      .eq("id", ticketId)
      .select("*")
      .maybeSingle();
    fail(error, "Could not update the ticket.");
    return data;
  },

  async getTicket(ticketId) {
    const { data } = await db().from("tickets").select("*").eq("id", ticketId).maybeSingle();
    if (!data) return null;
    return { ...data, messages: await this.listMessages(data.conversation_id) };
  },

  async latestTicket(conversationId) {
    const { data } = await db()
      .from("tickets")
      .select("*")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    return data;
  },

  async listTickets({ status, userId } = {}) {
    let query = db().from("tickets").select("*").order("updated_at", { ascending: false }).limit(200);
    if (status) query = query.eq("status", status);
    if (userId) query = query.eq("user_id", userId);
    const { data, error } = await query;
    fail(error, "Could not load tickets.");
    const rows = [];
    for (const ticket of data || []) {
      const { data: messages } = await db()
        .from("support_messages")
        .select("body, sender, created_at")
        .eq("conversation_id", ticket.conversation_id)
        .order("created_at", { ascending: false })
        .limit(1);
      const last = messages?.[0];
      rows.push({ ...ticket, last_message: last?.body || "", last_sender: last?.sender || null });
    }
    return rows;
  },

  async ticketCounts() {
    const counts = { live: 0, outstanding: 0, resolved: 0 };
    for (const status of Object.keys(counts)) {
      const { count } = await db().from("tickets").select("id", { count: "exact", head: true }).eq("status", status);
      counts[status] = count || 0;
    }
    return counts;
  },

  async dueLiveTickets(now = new Date()) {
    const { data } = await db()
      .from("tickets")
      .select("*")
      .eq("status", "live")
      .eq("admin_replied", false)
      .lte("live_until", now.toISOString());
    return data || [];
  },

  async addNotification(input) {
    const { data, error } = await db()
      .from("notifications")
      .insert({
        user_id: input.user_id,
        type: input.type,
        title: input.title,
        body: input.body || "",
        link: input.link || null,
      })
      .select("*")
      .single();
    fail(error, "Could not save the notification.");
    return data;
  },

  async listNotifications(userId) {
    const { data, error } = await db()
      .from("notifications")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(50);
    fail(error, "Could not load notifications.");
    return data || [];
  },

  async markNotificationRead(notificationId, userId) {
    await db().from("notifications").update({ read_at: nowIso() }).eq("id", notificationId).eq("user_id", userId);
  },

  async markAllNotificationsRead(userId) {
    await db().from("notifications").update({ read_at: nowIso() }).eq("user_id", userId).is("read_at", null);
  },

  async unreadCount(userId) {
    const { count } = await db()
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .is("read_at", null);
    return count || 0;
  },

  async savePush({ userId, endpoint, p256dh, auth }) {
    await db().from("push_subscriptions").upsert(
      { user_id: userId || null, endpoint, p256dh, auth },
      { onConflict: "endpoint" },
    );
  },

  async removePush(endpoint) {
    await db().from("push_subscriptions").delete().eq("endpoint", endpoint);
  },

  async listPush() {
    const { data } = await db().from("push_subscriptions").select("*");
    return data || [];
  },

  async getSettings() {
    const { data } = await db().from("site_settings").select("*").eq("id", 1).maybeSingle();
    return data || { admin_online: false, agent_wait_seconds: 120 };
  },

  async updateSettings(patch) {
    const { data, error } = await db()
      .from("site_settings")
      .update({ ...patch, updated_at: nowIso() })
      .eq("id", 1)
      .select("*")
      .single();
    fail(error, "Could not save settings.");
    return data;
  },

  async logSearch(term) {
    const clean = String(term || "").trim().toLowerCase().slice(0, 80);
    if (!clean) return;
    await db().from("search_log").insert({ term: clean });
  },

  async analytics() {
    const { count: totalClicks } = await db().from("clicks").select("id", { count: "exact", head: true });
    const { data: posts } = await db()
      .from("posts")
      .select("id, title, click_count")
      .order("click_count", { ascending: false })
      .limit(8);
    const since = new Date(Date.now() - 14 * 86400000).toISOString();
    const { data: clicks } = await db().from("clicks").select("created_at").gte("created_at", since);
    const days = [];
    const today = startOfUtcDay();
    for (let i = 13; i >= 0; i -= 1) {
      const key = new Date(today.getTime() - i * 86400000).toISOString().slice(0, 10);
      days.push({ date: key, count: (clicks || []).filter((click) => click.created_at.slice(0, 10) === key).length });
    }
    const { data: searches } = await db().from("search_log").select("term").order("created_at", { ascending: false }).limit(1000);
    const termMap = new Map();
    for (const row of searches || []) termMap.set(row.term, (termMap.get(row.term) || 0) + 1);
    const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
    const { count: newUsers } = await db().from("profiles").select("id", { count: "exact", head: true }).gte("created_at", weekAgo);
    const { count: subscribers } = await db().from("push_subscriptions").select("id", { count: "exact", head: true });
    const { count: totalUsers } = await db().from("profiles").select("id", { count: "exact", head: true });
    const { count: publishedPosts } = await db().from("posts").select("id", { count: "exact", head: true }).eq("status", "published");
    const top = (posts || []).map((post) => ({ id: post.id, title: post.title, clicks: post.click_count || 0 }));
    return {
      totalClicks: totalClicks || 0,
      clicksPerPost: top,
      topPosts: top,
      clicksByDay: days,
      topSearches: [...termMap.entries()].map(([term, count]) => ({ term, count })).sort((a, b) => b.count - a.count).slice(0, 10),
      newUsers: newUsers || 0,
      subscribers: subscribers || 0,
      totalUsers: totalUsers || 0,
      publishedPosts: publishedPosts || 0,
    };
  },

  async publishDue(now = new Date()) {
    const { data } = await db()
      .from("posts")
      .select("*")
      .eq("status", "scheduled")
      .lte("scheduled_at", now.toISOString());
    const cats = await categoryMap();
    const published = [];
    for (const post of data || []) {
      const { data: updated } = await db()
        .from("posts")
        .update({ status: "published", published_at: post.scheduled_at })
        .eq("id", post.id)
        .select("*")
        .single();
      if (updated) published.push(decorate(updated, cats, {}, { admin: true }));
    }
    return published;
  },

  async expireDue(now = new Date()) {
    const { data } = await db()
      .from("posts")
      .update({ status: "expired" })
      .eq("status", "published")
      .lte("expires_at", now.toISOString())
      .select("id");
    return (data || []).length;
  },
};
