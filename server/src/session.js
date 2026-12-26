// Cookie sessions. Local mode uses HMAC tokens. Supabase mode stores its access and refresh tokens.
import { getStore } from "./store/index.js";
import { config } from "./config.js";
import { cookieBase, readSession, signSession, signValue, unsignValue } from "./util.js";

export const ACCESS_COOKIE = "3vela_access";
export const REFRESH_COOKIE = "3vela_refresh";
export const CONV_COOKIE = "3vela_conv";
export const ADMIN_COOKIE = "3vela_admin";

const ACCESS_MS = 60 * 60 * 1000;
const REFRESH_MS = 30 * 24 * 60 * 60 * 1000;

export async function issueSession(res, user) {
  const store = getStore();
  if (store.mode === "local") {
    const ver = await store.sessionVersion(user.id);
    res.cookie(
      ACCESS_COOKIE,
      signSession({ uid: user.id, ver, typ: "access" }, ACCESS_MS),
      cookieBase(ACCESS_MS),
    );
    res.cookie(
      REFRESH_COOKIE,
      signSession({ uid: user.id, ver, typ: "refresh" }, REFRESH_MS),
      cookieBase(REFRESH_MS),
    );
    return;
  }
  const session = await store.mintSession(user.email);
  res.cookie(ACCESS_COOKIE, session.access_token, cookieBase(ACCESS_MS));
  res.cookie(REFRESH_COOKIE, session.refresh_token, cookieBase(REFRESH_MS));
}

export function clearSession(res) {
  const base = { ...cookieBase(0) };
  res.clearCookie(ACCESS_COOKIE, base);
  res.clearCookie(REFRESH_COOKIE, base);
  res.clearCookie(ADMIN_COOKIE, base);
}

export async function attachUser(req, res, next) {
  try {
    req.user = await resolveUser(req, res);
  } catch (err) {
    console.error("[session]", err?.message || err);
    req.user = null;
  }
  next();
}

async function resolveUser(req, res) {
  const store = getStore();
  const access = req.cookies?.[ACCESS_COOKIE];
  const refresh = req.cookies?.[REFRESH_COOKIE];
  if (!access && !refresh) return null;
  if (store.mode === "local") {
    const session = access ? readSession(access) : null;
    if (session?.typ === "access") {
      const ver = await store.sessionVersion(session.uid);
      if (ver === session.ver) return store.findUserById(session.uid);
    }
    const renewed = refresh ? readSession(refresh) : null;
    if (!renewed || renewed.typ !== "refresh") return null;
    const ver = await store.sessionVersion(renewed.uid);
    if (ver !== renewed.ver) return null;
    const user = await store.findUserById(renewed.uid);
    if (!user) return null;
    res.cookie(ACCESS_COOKIE, signSession({ uid: user.id, ver, typ: "access" }, ACCESS_MS), cookieBase(ACCESS_MS));
    return user;
  }
  if (access && store.userFromAccessToken) {
    const user = await store.userFromAccessToken(access);
    if (user) return user;
  }
  if (refresh && store.refreshSession) {
    const next = await store.refreshSession(refresh);
    if (!next) return null;
    res.cookie(ACCESS_COOKIE, next.access_token, cookieBase(ACCESS_MS));
    res.cookie(REFRESH_COOKIE, next.refresh_token, cookieBase(REFRESH_MS));
    return store.userFromAccessToken(next.access_token);
  }
  return null;
}

export function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "Sign in to continue." });
  next();
}

export function requireAdmin(req, res, next) {
  const allowed = config.adminEmails;
  const ticket = readSession(req.cookies?.[ADMIN_COOKIE]);
  if (!req.user || !allowed.includes(String(req.user.email || "").toLowerCase()) || !ticket || ticket.uid !== req.user.id) {
    return res.status(403).json({ error: "Complete admin verification to continue." });
  }
  // Refresh the six-minute idle window only on authenticated admin API activity.
  res.cookie(ADMIN_COOKIE, signSession({ uid: req.user.id }, 6 * 60 * 1000), cookieBase(6 * 60 * 1000));
  next();
}

export function setConvCookie(res, conversationId) {
  res.cookie(CONV_COOKIE, signValue(conversationId), cookieBase(30 * 24 * 60 * 60 * 1000));
}

export function readConvCookie(req) {
  return unsignValue(req.cookies?.[CONV_COOKIE] || "");
}
