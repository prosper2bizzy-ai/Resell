// SSRF guards for affiliate fetches. Reject non-http(s) URLs and private networks.
import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { HttpError } from "./util.js";

const BLOCKED_HOSTS = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
]);

export function isPrivateIp(address) {
  const ip = String(address || "").replace(/^::ffff:/, "");
  if (net.isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 192 && b === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIP(ip) === 6) {
    const lower = ip.toLowerCase();
    if (lower === "::1" || lower === "::") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
    if (lower.startsWith("fe80")) return true;
    if (lower.startsWith("::ffff:")) return isPrivateIp(lower.slice(7));
    return false;
  }
  return true;
}

export function assertHttpUrl(value) {
  let url;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    throw new HttpError(400, "Enter a full http or https link.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new HttpError(400, "Only http and https links are allowed.");
  }
  if (url.username || url.password) {
    throw new HttpError(400, "Links with embedded passwords are not allowed.");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || BLOCKED_HOSTS.has(host) || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new HttpError(400, "That link cannot be used.");
  }
  if (net.isIP(host) && isPrivateIp(host)) {
    throw new HttpError(400, "That link cannot be used.");
  }
  return url;
}

export async function assertPublicUrl(value) {
  const url = assertHttpUrl(value);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let records = [];
  try {
    records = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new HttpError(400, "That link could not be resolved.");
  }
  if (!records.length || records.some((record) => isPrivateIp(record.address))) {
    throw new HttpError(400, "That link points to a private network and was blocked.");
  }
  return { url, address: records[0].address };
}

/**
 * Fetch a public page with a pinned DNS result, redirect cap, timeout, and size cap.
 * Returns { status, body, contentType, finalUrl }.
 */
export async function safeFetch(rawUrl, { maxBytes = 1_500_000, timeoutMs = 8000, redirects = 0 } = {}) {
  if (redirects > 3) throw new HttpError(400, "That page redirected too many times.");
  const { url, address } = await assertPublicUrl(rawUrl);
  const lib = url.protocol === "https:" ? https : http;
  const family = net.isIP(address) === 6 ? 6 : 4;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        servername: url.hostname,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: {
          "User-Agent": "3velaBot/1.0 (+https://3vela.app)",
          Accept: "text/html,application/xhtml+xml,application/json;q=0.9,image/*;q=0.8",
        },
        timeout: timeoutMs,
        lookup: (_hostname, _opts, cb) => cb(null, address, family),
      },
      (res) => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, url).href;
          safeFetch(next, { maxBytes, timeoutMs, redirects: redirects + 1 }).then(resolve, reject);
          return;
        }
        const chunks = [];
        let size = 0;
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > maxBytes) {
            req.destroy();
            reject(new HttpError(400, "That page is too large to import."));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          resolve({
            status,
            body: Buffer.concat(chunks),
            contentType: String(res.headers["content-type"] || ""),
            finalUrl: url.href,
          });
        });
      },
    );
    req.on("timeout", () => req.destroy(new HttpError(400, "The site took too long to respond.")));
    req.on("error", (err) => {
      if (err instanceof HttpError) reject(err);
      else reject(new HttpError(400, "Could not fetch that link."));
    });
    req.end();
  });
}
