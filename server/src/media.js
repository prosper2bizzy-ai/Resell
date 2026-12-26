// Image storage. Supabase bucket in production, local /uploads otherwise.
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { config, PUBLIC_DIR } from "./config.js";
import { getStore } from "./store/index.js";
import { HttpError } from "./util.js";

function extOf(contentType) {
  if (String(contentType).includes("png")) return "png";
  if (String(contentType).includes("webp")) return "webp";
  if (String(contentType).includes("gif")) return "gif";
  return "jpg";
}

export async function storeImage({ buffer, contentType, folder = "posts" }) {
  if (!buffer?.length) throw new HttpError(400, "That image is empty.");
  if (buffer.length > 5 * 1024 * 1024) throw new HttpError(400, "Images must be 5 MB or smaller.");
  const ext = extOf(contentType);
  const safeFolder = folder === "consultations" ? "consultations" : "posts";
  if (getStore().mode === "supabase") {
    const client = createClient(config.supabaseUrl, config.supabaseService, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const objectPath = `${safeFolder}/${crypto.randomUUID()}.${ext}`;
    const { error } = await client.storage.from("product-images").upload(objectPath, buffer, {
      contentType: contentType || "image/jpeg",
      upsert: false,
    });
    if (error) {
      console.error("[storage]", error.message);
      throw new HttpError(400, "Could not store that image. Check the product-images bucket.");
    }
    const { data } = client.storage.from("product-images").getPublicUrl(objectPath);
    return data.publicUrl;
  }
  const dir = path.join(PUBLIC_DIR, "uploads", safeFolder);
  fs.mkdirSync(dir, { recursive: true });
  const file = `${crypto.randomUUID()}.${ext}`;
  fs.writeFileSync(path.join(dir, file), buffer);
  return `/uploads/${safeFolder}/${file}`;
}
