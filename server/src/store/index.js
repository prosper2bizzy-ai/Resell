// Picks Supabase when it is configured, otherwise the local store (development only).
import { ensureOtpSecret, isProduction, isSupabaseConfigured } from "../config.js";
import { localStore } from "./local.js";

let active;

export async function initStore() {
  ensureOtpSecret();
  if (isSupabaseConfigured()) {
    const { supabaseStore } = await import("./supabase.js");
    active = supabaseStore;
  } else if (isProduction()) {
    throw new Error("SUPABASE_URL, SUPABASE_ANON_KEY, and SUPABASE_SERVICE_KEY are required in production.");
  } else {
    active = localStore;
    console.warn("[3vela] Supabase is not configured. Using the local database.");
  }
  await active.init();
  return active;
}

export function getStore() {
  if (!active) throw new Error("Store is not initialized");
  return active;
}
