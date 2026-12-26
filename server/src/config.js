// Runtime configuration. Secrets stay on the server.
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
dotenv.config({ path: path.join(root, ".env") });

export const ROOT = root;
export const DATA_DIR = path.join(root, "data");
export const PUBLIC_DIR = path.join(root, "frontend", "public");
export const DOCS_PATH = path.join(root, "frontend", "docs.html");

function env(name, fallback = "") {
  const value = process.env[name];
  return value == null || value === "" ? fallback : value;
}

export const config = {
  nodeEnv: env("NODE_ENV", "development"),
  port: Number(env("PORT", "8080")),
  siteUrl: env("SITE_URL", "").replace(/\/$/, ""),
  supabaseUrl: env("SUPABASE_URL"),
  supabaseAnon: env("SUPABASE_ANON_KEY"),
  supabaseService: env("SUPABASE_SERVICE_KEY"),
  brevoKey: env("BREVO_API_KEY"),
  brevoSender: env("BREVO_SENDER_EMAIL"),
  brevoName: env("BREVO_SENDER_NAME", "3vela"),
  otpSecret: env("OTP_SECRET"),
  anthropicKey: env("ANTHROPIC_API_KEY"),
  anthropicModel: env("ANTHROPIC_MODEL", "claude-sonnet-4-5"),
  vapidPublic: env("VAPID_PUBLIC_KEY"),
  vapidPrivate: env("VAPID_PRIVATE_KEY"),
  vapidSubject: env("VAPID_SUBJECT", "mailto:admin@3vela.app"),
  telegramToken: env("TELEGRAM_BOT_TOKEN"),
  telegramChannel: env("TELEGRAM_CHANNEL_ID"),
  adminEmails: env("ADMIN_EMAILS", env("ADMIN_EMAIL")).split(",").map((email) => email.trim().toLowerCase()).filter(Boolean),
  adminEmail: env("ADMIN_EMAILS", env("ADMIN_EMAIL")).split(",").map((email) => email.trim().toLowerCase()).filter(Boolean)[0] || "",
  adminPassword: env("ADMIN_PASSWORD"),
  adminName: env("ADMIN_NAME", "3vela Admin"),
};

export function isProduction() {
  return config.nodeEnv === "production";
}

export function isSupabaseConfigured() {
  return Boolean(config.supabaseUrl && config.supabaseAnon && config.supabaseService);
}

export function devExposeOtp() {
  return !isProduction() && process.env.DEV_EXPOSE_OTP === "1";
}

/** Persist a dev-only secret so OTP hashes survive a restart. */
export function ensureOtpSecret() {
  if (config.otpSecret) return;
  if (isProduction()) {
    throw new Error("OTP_SECRET is required in production");
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const file = path.join(DATA_DIR, "otp-secret.txt");
  if (fs.existsSync(file)) {
    config.otpSecret = fs.readFileSync(file, "utf8").trim();
    return;
  }
  const secret = randomBytes(32).toString("hex");
  fs.writeFileSync(file, secret, { mode: 0o600 });
  config.otpSecret = secret;
}

export function publicSiteUrl() {
  return config.siteUrl || `http://127.0.0.1:${config.port}`;
}
