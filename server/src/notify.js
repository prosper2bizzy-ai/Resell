// Fan-out when a deal is published: live feed, web push, and Telegram.
import webpush from "web-push";
import { config, publicSiteUrl } from "./config.js";
import { getStore } from "./store/index.js";
import { emit } from "./realtime.js";

let pushReady = false;

export function configurePush() {
  if (!config.vapidPublic || !config.vapidPrivate) {
    pushReady = false;
    return false;
  }
  webpush.setVapidDetails(config.vapidSubject || "mailto:admin@3vela.app", config.vapidPublic, config.vapidPrivate);
  pushReady = true;
  return true;
}

export function pushEnabled() {
  return pushReady;
}

function absolute(url) {
  if (!url) return "";
  if (/^https?:\/\//i.test(url)) return url;
  return `${publicSiteUrl()}${url.startsWith("/") ? "" : "/"}${url}`;
}

async function sendTelegram(post) {
  if (!config.telegramToken || !config.telegramChannel) return;
  const link = `${publicSiteUrl()}/p/${post.id}`;
  const price = post.price != null ? `\n${post.currency || "USD"} ${post.price}` : "";
  const caption = `${post.title}${price}\n${link}\nWe may earn a commission.`.slice(0, 1000);
  const photo = absolute(post.image_url);
  const endpoint = photo ? "sendPhoto" : "sendMessage";
  const body = photo
    ? { chat_id: config.telegramChannel, photo, caption }
    : { chat_id: config.telegramChannel, text: caption };
  const response = await fetch(`https://api.telegram.org/bot${config.telegramToken}/${endpoint}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Telegram ${response.status} ${detail.slice(0, 180)}`);
  }
}

async function sendPush(post) {
  if (!pushReady) return;
  const store = getStore();
  const subs = await store.listPush();
  const payload = JSON.stringify({
    title: post.is_hot ? `Hot deal: ${post.title}` : post.title,
    body: post.price != null ? `${post.currency || "USD"} ${post.price}` : "New on 3vela",
    url: `/p/${post.id}`,
  });
  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          payload,
        );
      } catch (err) {
        if (err?.statusCode === 404 || err?.statusCode === 410) await store.removePush(sub.endpoint);
        else console.error("[push]", err?.statusCode || err?.message);
      }
    }),
  );
}

const announced = new Set();

export async function announcePost(post) {
  if (!post || post.status !== "published" || post.notified_at || announced.has(post.id)) return;
  announced.add(post.id);
  const store = getStore();
  emit("feed", "post:new", {
    id: post.id,
    title: post.title,
    price: post.price,
    image_url: post.image_url,
    published_at: post.published_at,
  });
  try {
    await sendTelegram(post);
  } catch (err) {
    console.error("[telegram]", err?.message || err);
  }
  try {
    await sendPush(post);
  } catch (err) {
    console.error("[push]", err?.message || err);
  }
  await store.updatePost(post.id, { notified_at: new Date().toISOString() });
}
