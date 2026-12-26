// Shared helpers: hashing, validation, text cleanup, money, and HTTP errors.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { config } from "./config.js";

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const AGENT_UNAVAILABLE =
  "Agent not available at the moment, place your complaint, reply will be available as soon as an agent is available";

export function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

export function cleanText(value, max = 500) {
  return String(value ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function cleanMultiline(value, max = 4000) {
  return String(value ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .trim()
    .slice(0, max);
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function slugify(value) {
  const slug = String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || "item";
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(value) {
  const email = String(value ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) {
    throw new HttpError(400, "Enter a valid email address.");
  }
  return email;
}

export function assertName(value) {
  const name = cleanText(value, 80);
  if (name.length < 2 || !/^[\p{L}\p{M}][\p{L}\p{M} .'-]{0,78}$/u.test(name)) {
    throw new HttpError(400, "Enter your name using letters, spaces, hyphens, or apostrophes.");
  }
  return name;
}

export function assertPassword(value) {
  const password = String(value ?? "");
  if (password.length < 8 || password.length > 72) {
    throw new HttpError(400, "Use a password between 8 and 72 characters.");
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    throw new HttpError(400, "Use at least one letter and one number in your password.");
  }
  return password;
}

export function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 32).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

const DUMMY_PASSWORD = hashPassword("not-a-real-password");

export function checkPassword(password, stored) {
  const [alg, salt, hash] = String(stored || "").split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const actual = Buffer.from(hash, "hex");
  const test = scryptSync(String(password), salt, 32);
  if (actual.length !== test.length) return false;
  return timingSafeEqual(actual, test);
}

export function dummyPasswordCheck(password) {
  checkPassword(password, DUMMY_PASSWORD);
}

export function generateOtp() {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function hashOtp(code, email, purpose) {
  return createHmac("sha256", config.otpSecret)
    .update(`${purpose}:${email}:${code}`)
    .digest("hex");
}

export function hashesEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function aesKey() {
  return createHash("sha256").update(config.otpSecret).digest();
}

export function encryptJson(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", aesKey(), iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64url");
}

export function decryptJson(payload) {
  const buf = Buffer.from(payload, "base64url");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const enc = buf.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", aesKey(), iv);
  decipher.setAuthTag(tag);
  const text = Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
  return JSON.parse(text);
}

export function signValue(value) {
  const body = Buffer.from(String(value), "utf8").toString("base64url");
  const sig = createHmac("sha256", config.otpSecret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function unsignValue(token) {
  const [body, sig] = String(token || "").split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", config.otpSecret).update(body).digest("base64url");
  if (!hashesEqual(sig, expected)) return null;
  return Buffer.from(body, "base64url").toString("utf8");
}

export function signSession(payload, ttlMs) {
  const body = Buffer.from(
    JSON.stringify({ ...payload, exp: Date.now() + ttlMs }),
    "utf8",
  ).toString("base64url");
  const sig = createHmac("sha256", config.otpSecret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function readSession(token) {
  const raw = unsignValue(token);
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data.exp !== "number" || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

export function hashIp(ip) {
  return createHash("sha256").update(`${config.otpSecret}|${ip}`).digest("hex").slice(0, 40);
}

export function id() {
  return crypto.randomUUID();
}

export function nowIso() {
  return new Date().toISOString();
}

export function parseMoney(value) {
  if (value == null || value === "") return null;
  const n = Number(String(value).replace(/[^0-9.]/g, ""));
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) {
    throw new HttpError(400, "Enter a valid price.");
  }
  return Math.round(n * 100) / 100;
}

export function asBool(value) {
  return value === true || value === "true" || value === "1" || value === 1 || value === "on";
}

export function termsFromInput(value) {
  const list = Array.isArray(value) ? value : String(value ?? "").split(",");
  const out = [];
  for (const item of list) {
    const term = cleanText(item, 60).toLowerCase();
    if (term && !out.includes(term)) out.push(term);
  }
  return out.slice(0, 30);
}

const STOP = new Set("a an the and or for with from your this that into over under new hot deal best buy shop free plus pro mini max".split(" "));

export function suggestTermsFromTitle(title) {
  const words = cleanText(title, 160)
    .toLowerCase()
    .split(/[^a-z0-9+]+/)
    .filter((word) => word.length > 2 && !STOP.has(word));
  const terms = [];
  for (const word of words) {
    if (!terms.includes(word)) terms.push(word);
  }
  if (words.length >= 2) {
    const phrase = words.slice(0, 3).join(" ");
    if (!terms.includes(phrase)) terms.unshift(phrase);
  }
  return terms.slice(0, 8);
}

export function trigrams(value) {
  const text = `  ${String(value || "").toLowerCase()}  `;
  const grams = new Set();
  for (let i = 0; i < text.length - 2; i += 1) grams.add(text.slice(i, i + 3));
  return grams;
}

export function similarity(a, b) {
  const left = trigrams(a);
  const right = trigrams(b);
  if (!left.size || !right.size) return 0;
  let inter = 0;
  for (const gram of left) if (right.has(gram)) inter += 1;
  return (2 * inter) / (left.size + right.size);
}

export function scorePost(post, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return 1;
  const title = String(post.title || "").toLowerCase();
  const description = String(post.description || "").toLowerCase();
  const terms = (post.search_terms || []).map((term) => String(term).toLowerCase());
  const blob = terms.join(" ");
  let score = 0;
  if (title.includes(q)) score += 6;
  if (blob.includes(q)) score += 5;
  if (description.includes(q)) score += 2;
  for (const word of q.split(/\s+/)) {
    if (word.length < 2) continue;
    if (title.includes(word)) score += 2;
    if (blob.includes(word)) score += 2;
    if (description.includes(word)) score += 1;
  }
  score += similarity(title, q) * 4;
  for (const term of terms) {
    if (similarity(term, q) > 0.45) score += 3;
  }
  for (const word of title.split(/\s+/)) {
    if (similarity(word, q) > 0.46) score += 3;
  }
  return score;
}

export function startOfUtcDay(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export function clientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length) {
    return forwarded.split(",")[0].trim().slice(0, 80);
  }
  return (req.ip || req.socket?.remoteAddress || "0.0.0.0").slice(0, 80);
}

export function cookieBase(maxAgeMs) {
  const secure = isSecure();
  return {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: maxAgeMs,
  };
}

function isSecure() {
  return config.nodeEnv === "production" || String(config.siteUrl).startsWith("https://");
}
