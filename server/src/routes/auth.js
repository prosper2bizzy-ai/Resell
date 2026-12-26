// Sign-up, sign-in, and password reset. Every email code is a server-side OTP.
import { Router } from "express";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import rateLimit from "express-rate-limit";
import { config, devExposeOtp, publicSiteUrl } from "../config.js";
import { sendNoticeEmail, sendOtpEmail } from "../mail.js";
import { ADMIN_COOKIE, clearSession, issueSession, requireUser } from "../session.js";
import { getStore } from "../store/index.js";
import {
  HttpError,
  assertName,
  assertPassword,
  asyncHandler,
  clientIp,
  decryptJson,
  encryptJson,
  generateOtp,
  hashOtp,
  hashesEqual,
  normalizeEmail,
  signSession, cookieBase,
} from "../util.js";

const router = Router();

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts. Please wait a few minutes and try again." },
});
router.use(limiter);

const buckets = new Map();
function allow(key, limit, windowMs) {
  const now = Date.now();
  const recent = (buckets.get(key) || []).filter((stamp) => now - stamp < windowMs);
  if (recent.length >= limit) return false;
  recent.push(now);
  buckets.set(key, recent);
  return true;
}

function guard(req, email) {
  const ip = clientIp(req);
  if (!allow(`ip:${ip}`, 12, 15 * 60 * 1000) || !allow(`email:${email}`, 8, 15 * 60 * 1000)) {
    throw new HttpError(429, "Too many attempts. Please wait a few minutes and try again.");
  }
}

async function issueOtp({ email, userId, purpose }) {
  const store = getStore();
  const active = await store.getActiveOtp(email, purpose);
  if (active && Date.now() - new Date(active.created_at).getTime() < 60_000) {
    throw new HttpError(429, "Please wait a minute before requesting another code.");
  }
  await store.invalidateActiveOtps(email, purpose);
  const code = generateOtp();
  await store.createOtp({
    email,
    userId,
    purpose,
    codeHash: hashOtp(code, email, purpose),
    expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
  });
  const sent = await sendOtpEmail({ to: email, code, purpose });
  if (!sent.ok && !devExposeOtp()) {
    throw new HttpError(503, "We could not send the email. Please try again in a moment.");
  }
  return {
    ok: true,
    next: "verify",
    message: "If this email can be used, we sent a 6-digit code. It expires in 10 minutes.",
    devCode: devExposeOtp() ? code : undefined,
  };
}

const GENERIC = "If this email can be used, we sent a 6-digit code. It expires in 10 minutes.";

router.get("/config", (_req, res) => res.json({ supabaseUrl: process.env.SUPABASE_URL || "", supabaseAnonKey: process.env.SUPABASE_ANON_KEY || "" }));

router.post("/signup", asyncHandler(async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const name = assertName(req.body?.name);
  const password = assertPassword(req.body?.password);
  guard(req, email);
  const store = getStore();
  if (store.mode !== "supabase" || !store.nativeSignup) throw new HttpError(503, "Native email confirmation requires Supabase Auth configuration.");
  await store.nativeSignup({ email, name, password, redirectTo: `${publicSiteUrl()}/auth/callback.html` });
  res.json({ ok: true, message: "Check your inbox and click the Supabase confirmation link to activate your account." });
}));

router.post("/login-native", asyncHandler(async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const password = String(req.body?.password || "");
  guard(req, email);
  const session = await getStore().nativeLogin({ email, password });
  res.cookie("3vela_access", session.access_token, cookieBase(60 * 60 * 1000));
  res.cookie("3vela_refresh", session.refresh_token, cookieBase(30 * 24 * 60 * 60 * 1000));
  res.json({ ok: true, user: session.user });
}));

router.post("/session", asyncHandler(async (req, res) => {
  const store = getStore();
  const token = String(req.body?.access_token || "");
  if (!token || !store.userFromAccessToken) throw new HttpError(401, "Sign in again to continue.");
  const user = await store.userFromAccessToken(token);
  if (!user || !(await store.isConfirmed(user.id))) throw new HttpError(401, "Confirm your email before signing in.");
  res.cookie("3vela_access", token, cookieBase(60 * 60 * 1000));
  if (req.body?.refresh_token) res.cookie("3vela_refresh", String(req.body.refresh_token), cookieBase(30 * 24 * 60 * 60 * 1000));
  res.json({ ok: true, user });
}));

router.post("/callback/verify", asyncHandler(async (req, res) => {
  const store = getStore();
  if (!store.verifyEmailLink) throw new HttpError(503, "Supabase Auth is not configured.");
  const session = await store.verifyEmailLink({ tokenHash: String(req.body?.token_hash || ""), type: String(req.body?.type || "email") });
  res.cookie("3vela_access", session.access_token, cookieBase(60 * 60 * 1000));
  res.cookie("3vela_refresh", session.refresh_token, cookieBase(30 * 24 * 60 * 60 * 1000));
  res.json({ ok: true, user: session.user });
}));

router.post("/oauth/exchange", asyncHandler(async (req, res) => {
  const store = getStore();
  const session = await store.exchangeOAuthCode({ code: String(req.body?.code || ""), verifier: String(req.body?.verifier || "") });
  res.cookie("3vela_access", session.access_token, cookieBase(60 * 60 * 1000));
  res.cookie("3vela_refresh", session.refresh_token, cookieBase(30 * 24 * 60 * 60 * 1000));
  res.json({ ok: true, user: session.user });
}));

// Admin's second-factor setup and challenge. All identity comes from the verified app session.
function passHash(value, salt) { return scryptSync(value, salt, 64).toString("hex"); }
function passMatches(value, stored) {
  if (!stored) return false;
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const actual = Buffer.from(passHash(value, salt), "hex");
  const expected = Buffer.from(hash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
function adminAllowed(req) { return !!req.user && config.adminEmails.includes(String(req.user.email || "").toLowerCase()); }
router.get("/admin/status", requireUser, asyncHandler(async (req, res) => {
  if (!adminAllowed(req)) return res.status(403).json({ error: "Not authorized." });
  res.json({ passcodeSet: !!(await getStore().getAdminPasscode(req.user.id)) });
}));
router.post("/admin/passcode", requireUser, asyncHandler(async (req, res) => {
  if (!adminAllowed(req)) throw new HttpError(403, "Not authorized.");
  const passcode = String(req.body?.passcode || "");
  if (!/^\d{5}$/.test(passcode)) throw new HttpError(400, "Create a five-digit passcode.");
  const store = getStore();
  if (await store.getAdminPasscode(req.user.id)) throw new HttpError(409, "A passcode already exists. Enter it instead.");
  const salt = randomBytes(16).toString("hex");
  await store.saveAdminPasscode(req.user.id, `${salt}:${passHash(passcode, salt)}`);
  res.json({ ok: true });
}));
router.post("/admin/challenge", requireUser, asyncHandler(async (req, res) => {
  if (!adminAllowed(req)) throw new HttpError(403, "Not authorized.");
  const passcode = String(req.body?.passcode || "");
  if (!/^\d{5}$/.test(passcode)) throw new HttpError(400, "Enter your five-digit passcode.");
  const store = getStore();
  const stored = await store.getAdminPasscode(req.user.id);
  if (!passMatches(passcode, stored)) throw new HttpError(401, "Incorrect passcode.");
  const code = generateOtp();
  await store.invalidateActiveOtps(req.user.email, "admin_login");
  await store.createOtp({ email: req.user.email, userId: req.user.id, purpose: "admin_login", codeHash: hashOtp(code, req.user.email, "admin_login"), expiresAt: new Date(Date.now() + 60_000).toISOString() });
  const sent = await sendOtpEmail({ to: req.user.email, code, purpose: "admin_login" });
  if (!sent.ok) throw new HttpError(503, "Could not send the admin verification email. Check email configuration.");
  res.json({ ok: true, message: "A six-digit code has been sent. It expires in 60 seconds." });
}));
router.post("/admin/verify", requireUser, asyncHandler(async (req, res) => {
  if (!adminAllowed(req)) throw new HttpError(403, "Not authorized.");
  const code = String(req.body?.code || "").replace(/\D/g, "");
  const store = getStore();
  const otp = await store.getActiveOtp(req.user.email, "admin_login");
  if (!otp || code.length !== 6 || new Date(otp.expires_at) < new Date() || otp.attempts >= 5) {
    if (otp) await store.invalidateOtp(otp.id);
    throw new HttpError(400, "That code is invalid or expired. Start admin verification again.");
  }
  if (!hashesEqual(otp.code_hash, hashOtp(code, req.user.email, "admin_login"))) {
    const attempts = await store.incrementOtpAttempts(otp.id);
    if (attempts >= 5) await store.invalidateOtp(otp.id);
    throw new HttpError(400, "That code is invalid or expired. Start admin verification again.");
  }
  await store.consumeOtp(otp.id);
  res.cookie(ADMIN_COOKIE, signSession({ uid: req.user.id }, 6 * 60 * 1000), cookieBase(6 * 60 * 1000));
  res.json({ ok: true });
}));

router.post(
  "/login",
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = String(req.body?.password || "");
    guard(req, email);
    if (password.length < 8 || password.length > 72) {
      return res.status(401).json({ error: "Invalid email or password." });
    }
    const store = getStore();
    const result = await store.verifyPassword(email, password);
    if (!result?.user || !result.confirmed) {
      return res.status(401).json({ error: "Invalid email or password." });
    }
    await store.putPending({
      email,
      purpose: "login",
      payload: encryptJson({ userId: result.user.id }),
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    });
    const body = await issueOtp({ email, userId: result.user.id, purpose: "login" });
    res.json(body);
  }),
);

router.post(
  "/verify",
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const purpose = req.body?.purpose;
    const code = String(req.body?.code || "").replace(/\D/g, "");
    if (!["signup", "login", "reset"].includes(purpose) || code.length !== 6) {
      return res.status(400).json({ error: "That code is invalid or expired." });
    }
    guard(req, email);
    const store = getStore();
    const otp = await store.getActiveOtp(email, purpose);
    if (!otp || new Date(otp.expires_at) < new Date() || otp.attempts >= 5) {
      if (otp) await store.invalidateOtp(otp.id);
      return res.status(400).json({ error: "That code is invalid or expired." });
    }
    if (!hashesEqual(otp.code_hash, hashOtp(code, email, purpose))) {
      const attempts = await store.incrementOtpAttempts(otp.id);
      if (attempts >= 5) await store.invalidateOtp(otp.id);
      return res.status(400).json({ error: "That code is invalid or expired." });
    }
    const user = await store.findUserByEmail(email);
    if (!user) return res.status(400).json({ error: "That code is invalid or expired." });
    await store.consumeOtp(otp.id);
    if (purpose === "login") {
      const pending = await store.takePending(email, "login");
      if (!pending) return res.status(400).json({ error: "That code is invalid or expired." });
      try {
        decryptJson(pending);
      } catch {
        return res.status(400).json({ error: "That code is invalid or expired." });
      }
    }
    if (purpose === "signup") await store.setConfirmed(user.id);
    if (purpose === "reset") {
      const password = assertPassword(req.body?.password);
      await store.updatePassword(user.id, password);
    }
    await issueSession(res, user);
    const fresh = await store.findUserById(user.id);
    res.json({ ok: true, user: fresh });
  }),
);

router.post(
  "/resend",
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const purpose = req.body?.purpose;
    if (!["signup", "login", "reset"].includes(purpose)) {
      return res.json({ ok: true, message: GENERIC });
    }
    guard(req, email);
    const store = getStore();
    const user = await store.findUserByEmail(email);
    if (!user) return res.json({ ok: true, message: GENERIC });
    if (purpose === "login") {
      const pending = await store.takePending(email, "login");
      if (!pending) return res.json({ ok: true, message: GENERIC });
      await store.putPending({
        email,
        purpose: "login",
        payload: pending,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      });
    }
    const body = await issueOtp({ email, userId: user.id, purpose });
    res.json({ ...body, message: GENERIC });
  }),
);

router.post(
  "/forgot",
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    guard(req, email);
    const store = getStore();
    const user = await store.findUserByEmail(email);
    let devCode;
    if (user && (await store.isConfirmed(user.id))) {
      try {
        const sent = await issueOtp({ email, userId: user.id, purpose: "reset" });
        devCode = sent.devCode;
      } catch (err) {
        if (err instanceof HttpError && err.status === 429) throw err;
        console.error("[auth] password reset email failed");
      }
    }
    res.json({
      ok: true,
      next: "verify",
      message: "If an account exists for that email, we sent a code.",
      devCode,
    });
  }),
);

// Dev codes for forgot are returned by issueOtp, but we swallow them above to keep
// the response identical whether or not the account exists. The verify screen in
// local preview reads devCode only from signup/login, which already authenticated identity.
router.post(
  "/change/request",
  requireUser,
  asyncHandler(async (req, res) => {
    const body = await issueOtp({ email: req.user.email, userId: req.user.id, purpose: "reset" });
    res.json(body);
  }),
);

router.post(
  "/change/confirm",
  requireUser,
  asyncHandler(async (req, res) => {
    const code = String(req.body?.code || "").replace(/\D/g, "");
    const password = assertPassword(req.body?.password);
    const store = getStore();
    const email = req.user.email;
    const otp = await store.getActiveOtp(email, "reset");
    if (!otp || code.length !== 6 || new Date(otp.expires_at) < new Date() || otp.attempts >= 5) {
      return res.status(400).json({ error: "That code is invalid or expired." });
    }
    if (!hashesEqual(otp.code_hash, hashOtp(code, email, "reset"))) {
      const attempts = await store.incrementOtpAttempts(otp.id);
      if (attempts >= 5) await store.invalidateOtp(otp.id);
      return res.status(400).json({ error: "That code is invalid or expired." });
    }
    await store.consumeOtp(otp.id);
    await store.updatePassword(req.user.id, password);
    await issueSession(res, req.user);
    res.json({ ok: true });
  }),
);

router.post("/logout", async (req, res) => {
  const store = getStore();
  const token = req.cookies?.["3vela_access"];
  if (token && store.logoutAccessToken) await store.logoutAccessToken(token);
  clearSession(res);
  res.json({ ok: true });
});

router.get("/me", (req, res) => {
  if (!req.user) return res.json({ user: null });
  res.json({
    user: {
      id: req.user.id,
      email: req.user.email,
      name: req.user.name,
      role: req.user.role,
    },
  });
});

export default router;
