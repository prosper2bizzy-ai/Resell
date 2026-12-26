/* Shared chrome, API, theme, toasts, and price formatting. */
(function () {
  const R = (window.Resell = window.Resell || {});

  R.api = async function (path, options = {}) {
    const opts = { credentials: "include", ...options };
    opts.headers = { ...(options.body instanceof FormData ? {} : { "content-type": "application/json" }), ...(options.headers || {}) };
    const response = await fetch(path, opts);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || "Something went wrong. Please try again.");
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  };

  R.money = function (value, currency = "USD") {
    if (value == null || value === "") return "";
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(Number(value));
    } catch {
      return `${currency} ${value}`;
    }
  };

  R.time = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

  R.dayLabel = function (iso) {
    const date = new Date(iso);
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);
    if (date.toDateString() === today.toDateString()) return "Today";
    if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
    return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  };

  R.toast = function (message, kind) {
    let host = document.getElementById("toasts");
    if (!host) {
      host = document.createElement("div");
      host.id = "toasts";
      host.style.cssText = "position:fixed;left:12px;right:12px;bottom:80px;z-index:70;display:grid;gap:8px;";
      document.body.appendChild(host);
    }
    const node = document.createElement("div");
    node.className = kind === "error" ? "card error" : "card";
    node.textContent = message;
    host.appendChild(node);
    setTimeout(() => node.remove(), 4200);
  };

  function applyTheme(theme) {
    if (theme) document.documentElement.setAttribute("data-theme", theme);
    else document.documentElement.removeAttribute("data-theme");
    localStorage.setItem("3vela-theme", theme || "system");
  }

  R.user = null;

  R.boot = async function () {
    const saved = localStorage.getItem("3vela-theme");
    if (saved === "light" || saved === "dark") applyTheme(saved);
    try {
      const me = await R.api("/api/auth/me");
      R.user = me.user;
    } catch {
      R.user = null;
    }
    renderHeader();
    renderTabs();
    connectSocket();
    if (window.ResellSupport) window.ResellSupport.mount();
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
    return R.user;
  };

  function renderHeader() {
    const header = document.getElementById("app-header");
    if (!header) return;
    const admin = R.user?.role === "admin";
    header.className = "topbar";
    header.innerHTML = `
      <a class="brand" href="/" aria-label="3vela home"><img src="/assets/logo.png" alt="3vela"><span class="brand-tagline">Search less, find more</span></a>
      <div class="top-actions">
        <button class="icon-btn" id="theme-btn" type="button" aria-label="Toggle color theme">${icon(document.documentElement.getAttribute("data-theme") === "dark" ? "sun" : "moon")}</button>
        ${R.user ? `<button class="icon-btn" id="bell-btn" type="button" aria-label="Notifications">${icon("bell")}</button>` : ""}
        ${R.user ? `<button class="icon-btn" id="account-btn" type="button" aria-label="Account menu">${icon("user")}</button>` : `<a class="text-btn solid" href="/login">Sign in</a>`}
      </div>
      <div class="menu" id="account-menu">
        <a href="/dashboard">Dashboard</a>
        <a href="/consult">Find a product</a>
        ${admin ? `<a href="/admin">Admin</a>` : ""}
        <button type="button" id="logout-btn">Log out</button>
      </div>
      <div class="menu bell-panel" id="bell-menu"></div>`;
    document.getElementById("theme-btn")?.addEventListener("click", () => {
      const dark = document.documentElement.getAttribute("data-theme") === "dark" ||
        (!document.documentElement.getAttribute("data-theme") && matchMedia("(prefers-color-scheme: dark)").matches);
      applyTheme(dark ? "light" : "dark");
      renderHeader();
    });
    const menu = document.getElementById("account-menu");
    document.getElementById("account-btn")?.addEventListener("click", () => menu.classList.toggle("open"));
    document.getElementById("logout-btn")?.addEventListener("click", async () => {
      await R.api("/api/auth/logout", { method: "POST", body: "{}" });
      location.href = "/";
    });
    const bell = document.getElementById("bell-menu");
    document.getElementById("bell-btn")?.addEventListener("click", async () => {
      bell.classList.toggle("open");
      if (!bell.classList.contains("open")) return;
      const data = await R.api("/api/me/notifications");
      bell.innerHTML = data.notifications.length
        ? data.notifications.map((note) => `<a class="note ${note.read_at ? "" : "unread"}" href="${note.link || "/dashboard"}" data-id="${note.id}"><strong>${escapeHtml(note.title)}</strong><div class="hint">${escapeHtml(note.body || "")}</div></a>`).join("")
        : `<div class="empty">No notifications yet.</div>`;
      bell.querySelectorAll("[data-id]").forEach((link) => {
        link.addEventListener("click", () => R.api(`/api/me/notifications/${link.dataset.id}/read`, { method: "POST", body: "{}" }));
      });
    });
    document.addEventListener("click", (event) => {
      if (!header.contains(event.target)) {
        menu?.classList.remove("open");
        bell?.classList.remove("open");
      }
    });
  }

  function renderTabs() {
    const nav = document.getElementById("app-nav");
    if (!nav) return;
    const path = location.pathname;
    const item = (href, name, label) =>
      `<a href="${href}" class="${path === href ? "active" : ""}">${icon(name)}<span>${label}</span></a>`;
    nav.className = "tabbar";
    nav.innerHTML = [
      item("/", "home", "Market"),
      item("/consult", "search", "Find"),
      item("/dashboard", "bookmark", "Saved"),
      R.user?.role === "admin" ? item("/admin", "grid", "Admin") : item(R.user ? "/dashboard" : "/login", "user", "Account"),
    ].join("");
  }

  function connectSocket() {
    if (!window.io) return;
    const socket = window.io();
    R.socket = socket;
    socket.on("notification", () => {
      if (location.pathname === "/dashboard") document.dispatchEvent(new CustomEvent("3vela:notification"));
    });
    socket.on("post:new", (post) => document.dispatchEvent(new CustomEvent("3vela:post", { detail: post })));
    socket.on("support:message", (payload) => document.dispatchEvent(new CustomEvent("3vela:support", { detail: payload })));
    socket.on("tickets", (counts) => document.dispatchEvent(new CustomEvent("3vela:tickets", { detail: counts })));
  }

  R.escape = escapeHtml;
  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
  }

  R.mountOtp = function (form, { onSubmit, onResend }) {
    const boxes = [...form.querySelectorAll(".otp input")];
    const setCode = (value) => {
      const digits = String(value || "").replace(/\D/g, "").slice(0, 6);
      boxes.forEach((box, index) => { box.value = digits[index] || ""; });
      return digits;
    };
    boxes.forEach((box, index) => {
      box.addEventListener("input", () => {
        box.value = box.value.replace(/\D/g, "").slice(-1);
        if (box.value && boxes[index + 1]) boxes[index + 1].focus();
        if (boxes.every((item) => item.value)) onSubmit(boxes.map((item) => item.value).join(""));
      });
      box.addEventListener("keydown", (event) => {
        if (event.key === "Backspace" && !box.value && boxes[index - 1]) boxes[index - 1].focus();
      });
      box.addEventListener("paste", (event) => {
        event.preventDefault();
        const digits = setCode(event.clipboardData.getData("text"));
        if (digits.length === 6) onSubmit(digits);
      });
    });
    let left = 60;
    const resend = form.querySelector("[data-resend]");
    const timer = form.querySelector("[data-timer]");
    const tick = () => {
      if (!resend) return;
      resend.disabled = left > 0;
      if (timer) timer.textContent = left > 0 ? `Resend in ${left}s` : "";
      if (left > 0) { left -= 1; setTimeout(tick, 1000); }
    };
    tick();
    resend?.addEventListener("click", async () => {
      try {
        await onResend();
        left = 60;
        tick();
        R.toast("A new code is on the way.");
      } catch (err) {
        R.toast(err.message, "error");
      }
    });
    boxes[0]?.focus();
    return { setCode };
  };

  R.compressImage = function (file) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      const url = URL.createObjectURL(file);
      image.onload = () => {
        const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(image.width * scale);
        canvas.height = Math.round(image.height * scale);
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => {
          URL.revokeObjectURL(url);
          resolve(blob || file);
        }, "image/jpeg", 0.82);
      };
      image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Could not read that image.")); };
      image.src = url;
    });
  };

  document.addEventListener("DOMContentLoaded", () => { R.boot(); });
})();
