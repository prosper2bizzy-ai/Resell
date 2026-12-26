// 3vela HTTP server. One process serves the API, realtime, and the static UI.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { Server } from "socket.io";
import webpush from "web-push";
import { config, DATA_DIR, devExposeOtp, isProduction, PUBLIC_DIR, publicSiteUrl } from "./src/config.js";
import { startJobs } from "./src/jobs.js";
import { configurePush, pushEnabled } from "./src/notify.js";
import { setIo } from "./src/realtime.js";
import adminRoutes from "./src/routes/admin.js";
import authRoutes from "./src/routes/auth.js";
import marketRoutes, { goRedirect } from "./src/routes/market.js";
import meRoutes from "./src/routes/me.js";
import pushRoutes from "./src/routes/push.js";
import supportRoutes from "./src/routes/support.js";
import { seedIfNeeded } from "./src/seed.js";
import { ACCESS_COOKIE, CONV_COOKIE, attachUser } from "./src/session.js";
import { initStore, getStore } from "./src/store/index.js";
import { DOCS_PATH } from "./src/config.js";
import { escapeHtml, readSession, unsignValue } from "./src/util.js";

function ensureVapid() {
  if (config.vapidPublic && config.vapidPrivate) return;
  if (isProduction()) return;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const file = path.join(DATA_DIR, "vapid.json");
  const keys = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : webpush.generateVAPIDKeys();
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(keys, null, 2));
  config.vapidPublic = keys.publicKey;
  config.vapidPrivate = keys.privateKey;
}

function readCookies(header) {
  const jar = {};
  String(header || "").split(";").forEach((part) => {
    const index = part.indexOf("=");
    if (index > 0) jar[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  });
  return jar;
}

function sendPage(res, file, { title, description, canonical, image }) {
  const site = publicSiteUrl();
  let html = fs.readFileSync(path.join(PUBLIC_DIR, file), "utf8");
  const replacements = {
    __TITLE__: escapeHtml(title || "3vela"),
    __DESCRIPTION__: escapeHtml(description || "Affiliate deals, posted like a chat. We may earn a commission from purchases."),
    __CANONICAL__: escapeHtml(canonical || site),
    __OG_IMAGE__: escapeHtml(image || `${site}/assets/icon-512.png`),
    __SITE__: escapeHtml(site),
  };
  for (const [key, value] of Object.entries(replacements)) html = html.replaceAll(key, value);
  res.set("Cache-Control", "no-cache");
  res.type("html").send(html);
}

const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");

app.use(
  helmet({
    crossOriginEmbedderPolicy: false,
    // The live preview is embedded. Production responses stay locked to this origin.
    frameguard: isProduction() ? { action: "sameorigin" } : false,
    contentSecurityPolicy: isProduction()
      ? {
          directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
            fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
            imgSrc: ["'self'", "data:", "blob:", "https:"],
            connectSrc: ["'self'", "ws:", "wss:"],
            objectSrc: ["'none'"],
            baseUri: ["'self'"],
            formAction: ["'self'"],
            frameAncestors: ["'self'"],
          },
        }
      : false,
  }),
);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      if (origin === publicSiteUrl()) return callback(null, true);
      if (!isProduction()) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
  }),
);
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "3vela" });
});

app.use(attachUser);

app.get("/api/meta", (_req, res) => {
  res.json({
    name: "3vela",
    db: getStore().mode,
    ai: Boolean(config.anthropicKey),
    push: pushEnabled(),
    devOtp: devExposeOtp(),
  });
});

app.use("/api/auth", authRoutes);
app.use("/api", marketRoutes);
app.use("/api/me", meRoutes);
app.use("/api/support", supportRoutes);
app.use("/api/push", pushRoutes);
app.use("/api/admin", adminRoutes);

app.get("/go/:postId", goRedirect);

app.get("/", (req, res) => {
  sendPage(res, "index.html", { title: "3vela", canonical: `${publicSiteUrl()}/` });
});

app.get("/category/:slug", async (req, res, next) => {
  try {
    const category = await getStore().categoryBySlug(req.params.slug);
    const name = category?.name || "Category";
    sendPage(res, "index.html", {
      title: `${name} · 3vela`,
      description: `Affiliate deals in ${name}. We may earn a commission from purchases.`,
      canonical: `${publicSiteUrl()}/category/${req.params.slug}`,
    });
  } catch (err) {
    next(err);
  }
});

app.get("/p/:id", async (req, res, next) => {
  try {
    const post = await getStore().getPost(req.params.id, null);
    if (!post) return sendPage(res, "index.html", { title: "3vela" });
    const image = post.image_url?.startsWith("http") ? post.image_url : `${publicSiteUrl()}${post.image_url || ""}`;
    sendPage(res, "index.html", {
      title: `${post.title} · 3vela`,
      description: post.description || post.title,
      canonical: `${publicSiteUrl()}/p/${post.id}`,
      image,
    });
  } catch (err) {
    next(err);
  }
});

const pages = {
  "/login": ["login.html", "Sign in · 3vela"],
  "/signup": ["signup.html", "Create account · 3vela"],
  "/verify": ["verify.html", "Enter code · 3vela"],
  "/forgot": ["forgot.html", "Reset password · 3vela"],
  "/dashboard": ["dashboard.html", "Your dashboard · 3vela"],
  "/consult": ["consult.html", "Find a product · 3vela"],
  "/admin": ["admin.html", "Admin · 3vela"],
};
for (const [route, [file, title]] of Object.entries(pages)) {
  app.get(route, (req, res) => {
    if (route === "/admin") {
      const allowed = config.adminEmails;
      if (!req.user || !allowed.includes(String(req.user.email || "").toLowerCase())) return res.redirect("/");
    }
    sendPage(res, file, { title, canonical: `${publicSiteUrl()}${route}` });
  });
}

app.get("/help", (_req, res) => {
  const article = fs.readFileSync(DOCS_PATH, "utf8");
  const wrapped = fs
    .readFileSync(path.join(PUBLIC_DIR, "help.html"), "utf8")
    .replace("__DOCS__", article)
    .replaceAll("__TITLE__", "Help · 3vela")
    .replaceAll("__DESCRIPTION__", "How 3vela works.")
    .replaceAll("__CANONICAL__", `${publicSiteUrl()}/help`)
    .replaceAll("__OG_IMAGE__", `${publicSiteUrl()}/assets/icon-512.png`)
    .replaceAll("__SITE__", publicSiteUrl());
  res.type("html").send(wrapped);
});

app.use((req, res, next) => {
  if (req.path === "/sw.js" || req.path === "/manifest.json") res.set("Cache-Control", "no-cache");
  next();
});
app.use(express.static(PUBLIC_DIR, { index: false, maxAge: isProduction() ? "1h" : 0 }));

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found." });
});
app.use((req, res) => {
  if (req.accepts("html")) return sendPage(res, "index.html", { title: "3vela" });
  res.status(404).json({ error: "Not found." });
});

app.use((err, req, res, _next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  const message = status >= 500 ? "Something went wrong. Please try again." : err.message || "Request failed.";
  if (req.path.startsWith("/api") || req.path.startsWith("/go")) {
    return res.status(status).json({ error: message });
  }
  res.status(status).type("html").send(`<!doctype html><title>3vela</title><p>${escapeHtml(message)}</p>`);
});

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true, credentials: true } });
setIo(io);

io.use(async (socket, next) => {
  try {
    const jar = readCookies(socket.handshake.headers.cookie);
    const store = getStore();
    if (store.mode === "local" && jar[ACCESS_COOKIE]) {
      const session = readSession(jar[ACCESS_COOKIE]);
      if (session?.typ === "access") {
        const ver = await store.sessionVersion(session.uid);
        if (ver === session.ver) socket.user = await store.findUserById(session.uid);
      }
    } else if (jar[ACCESS_COOKIE] && store.userFromAccessToken) {
      socket.user = await store.userFromAccessToken(jar[ACCESS_COOKIE]);
    }
    const conv = unsignValue(jar[CONV_COOKIE] || "");
    if (conv) socket.convId = conv;
  } catch (err) {
    console.error("[socket]", err?.message || err);
  }
  next();
});

io.on("connection", (socket) => {
  socket.join("feed");
  if (socket.user) {
    socket.join(`user:${socket.user.id}`);
    if (socket.user.role === "admin") socket.join("admin");
  }
  if (socket.convId) socket.join(`conv:${socket.convId}`);
});

await initStore();
ensureVapid();
configurePush();
await seedIfNeeded();
startJobs();

server.listen(config.port, "0.0.0.0", () => {
  console.log(`3vela listening on 0.0.0.0:${config.port} (${getStore().mode})`);
});
