/* Market feed: categories, search, filters, infinite scroll, live posts. */
(function () {
  const feed = document.getElementById("feed");
  if (!feed) return;
  const R = window.Resell;
  const state = { categories: [], offset: 0, loading: false, done: false, q: "", sort: "newest", hot: false, fresh: false, min: "", max: "", sub: "", unseen: [] };
  const params = new URLSearchParams(location.search);

  function pathSlug() {
    const parts = location.pathname.split("/").filter(Boolean);
    if (parts[0] === "category") return decodeURIComponent(parts[1] || "");
    return "";
  }
  function focusId() {
    const parts = location.pathname.split("/").filter(Boolean);
    return parts[0] === "p" ? parts[1] : "";
  }

  state.q = params.get("q") || "";
  state.sort = params.get("sort") || "newest";
  state.hot = params.get("hot") === "1";
  state.fresh = params.get("new") === "1";
  state.min = params.get("min") || "";
  state.max = params.get("max") || "";
  state.sub = params.get("sub") || "";

  function currentCategory() {
    const slug = pathSlug();
    return state.categories.find((category) => category.slug === slug) || null;
  }

  function writeUrl() {
    const query = new URLSearchParams();
    if (state.q) query.set("q", state.q);
    if (state.sort && state.sort !== "newest") query.set("sort", state.sort);
    if (state.hot) query.set("hot", "1");
    if (state.fresh) query.set("new", "1");
    if (state.min) query.set("min", state.min);
    if (state.max) query.set("max", state.max);
    if (state.sub) query.set("sub", state.sub);
    const cat = currentCategory();
    const path = cat ? `/category/${cat.slug}` : focusId() ? location.pathname : "/";
    const next = path + (query.toString() ? `?${query}` : "");
    history.replaceState({}, "", next);
  }

  function tree(parentId) {
    return state.categories
      .filter((category) => (category.parent_id || null) === (parentId || null))
      .sort((a, b) => a.sort_order - b.sort_order);
  }

  function renderCats() {
    const row = document.getElementById("cat-row");
    const side = document.getElementById("sidebar");
    const active = pathSlug();
    if (row) {
      const chips = tree(null).map((category) => `
        <button class="cat-chip ${category.slug === active || currentCategory()?.parent_id === category.id ? "active" : ""}" data-slug="${category.slug}" type="button">
          <span class="cat-ico">${icon(category.icon)}</span><span>${R.escape(category.name)}</span>
        </button>`).join("");
      row.innerHTML = `<button class="cat-all" id="open-cats" type="button"><span class="cat-ico">${icon("grid")}</span><span>All</span></button>${chips}`;
      row.querySelectorAll("[data-slug]").forEach((button) => button.addEventListener("click", () => goCategory(button.dataset.slug)));
      document.getElementById("open-cats").addEventListener("click", () => document.getElementById("drawer").classList.add("open"));
    }
    const renderNode = (category) => {
      const children = tree(category.id);
      return `<div>
        <button class="tree-item ${category.slug === active ? "active" : ""}" data-slug="${category.slug}" type="button">
          <span>${icon(category.icon)} ${R.escape(category.name)}</span><span class="count">${category.product_count || 0}</span>
        </button>
        ${children.length ? `<div class="tree-children ${children.some((child) => child.slug === active) || category.slug === active ? "open" : ""}">${children.map(renderNode).join("")}</div>` : ""}
      </div>`;
    };
    const html = `<button class="tree-item ${!active ? "active" : ""}" data-slug="" type="button"><span>All deals</span></button>${tree(null).map(renderNode).join("")}`;
    if (side) {
      side.innerHTML = `<strong>Categories</strong>${html}`;
      side.querySelectorAll("[data-slug]").forEach((button) => button.addEventListener("click", () => goCategory(button.dataset.slug)));
    }
    const drawer = document.getElementById("drawer-body");
    if (drawer) {
      drawer.innerHTML = html;
      drawer.querySelectorAll("[data-slug]").forEach((button) => button.addEventListener("click", () => {
        document.getElementById("drawer").classList.remove("open");
        goCategory(button.dataset.slug);
      }));
    }
  }

  function goCategory(slug) {
    const target = slug ? `/category/${slug}` : "/";
    history.pushState({}, "", target);
    state.sub = "";
    reset();
  }

  function crumbs() {
    const host = document.getElementById("crumbs");
    const cat = currentCategory();
    if (!host) return;
    if (!cat) { host.innerHTML = `<a href="/">Home</a>`; return; }
    const parent = state.categories.find((item) => item.id === cat.parent_id);
    host.innerHTML = `<a href="/">Home</a> ${parent ? ` / <a href="/category/${parent.slug}">${R.escape(parent.name)}</a>` : ""} / <span>${R.escape(cat.name)}</span>`;
  }

  function chips() {
    const host = document.getElementById("chips");
    const items = [];
    if (state.q) items.push(["q", `Search: ${state.q}`]);
    if (state.hot) items.push(["hot", "Hot deals"]);
    if (state.fresh) items.push(["new", "New today"]);
    if (state.min) items.push(["min", `From ${state.min}`]);
    if (state.max) items.push(["max", `Up to ${state.max}`]);
    if (state.sub) {
      const sub = state.categories.find((category) => category.slug === state.sub);
      items.push(["sub", sub?.name || state.sub]);
    }
    host.innerHTML = items.map(([key, label]) => `<span class="chip">${R.escape(label)} <button type="button" data-clear="${key}" aria-label="Remove ${R.escape(label)}">×</button></span>`).join("")
      + (items.length ? `<button class="btn ghost" id="clear-all" type="button">Clear all</button>` : "");
    host.querySelectorAll("[data-clear]").forEach((button) => button.addEventListener("click", () => {
      const key = button.dataset.clear;
      if (key === "q") state.q = "";
      if (key === "hot") state.hot = false;
      if (key === "new") state.fresh = false;
      if (key === "min") state.min = "";
      if (key === "max") state.max = "";
      if (key === "sub") state.sub = "";
      syncControls();
      reset();
    }));
    document.getElementById("clear-all")?.addEventListener("click", () => {
      state.q = ""; state.hot = false; state.fresh = false; state.min = ""; state.max = ""; state.sub = ""; state.sort = "newest";
      syncControls();
      reset();
    });
  }

  function syncControls() {
    document.getElementById("q").value = state.q;
    document.getElementById("sort").value = state.sort;
    document.getElementById("hot").checked = state.hot;
    document.getElementById("fresh").checked = state.fresh;
    document.getElementById("min").value = state.min;
    document.getElementById("max").value = state.max;
  }

  function bubble(post) {
    const when = post.published_at || post.created_at;
    return `<article class="bubble ${post.is_pinned ? "pinned" : ""}" data-id="${post.id}" data-when="${when}">
      ${post.image_url ? `<img class="shot" src="${R.escape(post.image_url)}" alt="" loading="lazy">` : ""}
      <div class="bubble-body">
        <div class="meta-row"><span>${post.is_hot ? `<span class="tag hot">Hot deal</span>` : ""} ${post.category_name ? `<span class="tag">${R.escape(post.category_name)}</span>` : ""}</span><span class="time">${R.time(when)}</span></div>
        <h2>${R.escape(post.title)}</h2>
        <p>${R.escape(post.description || "")}</p>
        ${post.price != null ? `<div class="price">${R.money(post.price, post.currency)}</div>` : ""}
        <a class="view-btn" href="/go/${post.id}" target="_blank" rel="noopener sponsored">View products</a>
        <div class="reacts">
          <button type="button" data-react="like" class="${post.liked ? "on" : ""}" aria-label="Like">${icon("heart")} ${post.like_count || 0}</button>
          <button type="button" data-react="fire" class="${post.fired ? "on fire" : ""}" aria-label="Fire">${icon("flame")} ${post.fire_count || 0}</button>
          <button type="button" data-save class="${post.saved ? "on" : ""}" aria-label="Save">${icon("bookmark")} ${post.saved ? "Saved" : "Save"}</button>
          <button type="button" data-share aria-label="Share">${icon("share")} Share</button>
        </div>
      </div>
    </article>`;
  }

  function group(posts) {
    let last = "";
    return posts.map((post) => {
      const label = R.dayLabel(post.published_at || post.created_at);
      const divider = label !== last ? `<div class="day"><span>${label}</span></div>` : "";
      last = label;
      return divider + bubble(post);
    }).join("");
  }

  async function load(resetFeed) {
    if (state.loading || (state.done && !resetFeed)) return;
    state.loading = true;
    if (resetFeed) {
      state.offset = 0;
      state.done = false;
      feed.innerHTML = `<div class="skeleton"></div><div class="skeleton"></div>`;
    }
    const cat = currentCategory();
    const query = new URLSearchParams({
      offset: String(state.offset),
      limit: "8",
      sort: state.sort,
    });
    if (state.q) query.set("q", state.q);
    if (cat?.parent_id) query.set("sub", cat.slug);
    else if (cat) query.set("category", cat.slug);
    if (state.sub) query.set("sub", state.sub);
    if (state.hot) query.set("hot", "1");
    if (state.fresh) query.set("new", "1");
    if (state.min) query.set("min", state.min);
    if (state.max) query.set("max", state.max);
    try {
      const data = await R.api(`/api/posts?${query}`);
      const html = data.posts.length ? group(data.posts) : "";
      if (resetFeed) feed.innerHTML = html || `<div class="empty">No deals match those filters.</div>`;
      else feed.insertAdjacentHTML("beforeend", html);
      state.offset = data.nextOffset == null ? state.offset : data.nextOffset;
      state.done = data.nextOffset == null;
      bindFeed();
    } catch (err) {
      if (resetFeed) feed.innerHTML = `<div class="empty">${R.escape(err.message)}</div>`;
    } finally {
      state.loading = false;
    }
  }

  function bindFeed() {
    feed.querySelectorAll("[data-react]").forEach((button) => {
      if (button.dataset.bound) return;
      button.dataset.bound = "1";
      button.addEventListener("click", () => act(button, "react", { reaction: button.dataset.react }));
    });
    feed.querySelectorAll("[data-save]").forEach((button) => {
      if (button.dataset.bound) return;
      button.dataset.bound = "1";
      button.addEventListener("click", () => act(button, "save"));
    });
    feed.querySelectorAll("[data-share]").forEach((button) => {
      if (button.dataset.bound) return;
      button.dataset.bound = "1";
      button.addEventListener("click", () => share(button.closest("article")));
    });
  }

  async function act(button, kind, body) {
    if (!R.user) { location.href = "/login"; return; }
    const article = button.closest("article");
    try {
      const data = await R.api(`/api/posts/${article.dataset.id}/${kind}`, { method: "POST", body: JSON.stringify(body || {}) });
      const fresh = document.createElement("div");
      fresh.innerHTML = bubble(data.post);
      article.replaceWith(fresh.firstElementChild);
      bindFeed();
    } catch (err) {
      R.toast(err.message, "error");
    }
  }

  function share(article) {
    const url = `${location.origin}/p/${article.dataset.id}`;
    const title = article.querySelector("h2")?.textContent || "3vela";
    const pop = document.createElement("div");
    pop.className = "card share-pop";
    pop.style.marginTop = "8px";
    pop.innerHTML = `<button type="button" id="wa">Share to WhatsApp</button><button type="button" id="copy">Copy link</button>`;
    article.querySelector(".share-pop")?.remove();
    article.querySelector(".bubble-body").appendChild(pop);
    pop.querySelector("#wa").onclick = () => window.open(`https://wa.me/?text=${encodeURIComponent(`${title} ${url}`)}`, "_blank", "noopener");
    pop.querySelector("#copy").onclick = async () => {
      await navigator.clipboard.writeText(url);
      R.toast("Link copied.");
      pop.remove();
    };
  }

  function reset() {
    writeUrl();
    renderCats();
    crumbs();
    chips();
    load(true);
  }

  async function boot() {
    await R.boot();
    const data = await R.api("/api/categories");
    state.categories = data.categories;
    if (focusId()) {
      try {
        const one = await R.api(`/api/posts/${focusId()}`);
        feed.innerHTML = group([one.post]);
        bindFeed();
        state.done = true;
      } catch {
        /* fall through to the feed */
      }
    }
    syncControls();
    renderCats();
    crumbs();
    chips();
    if (!focusId()) await load(true);
    const sentinel = document.getElementById("more");
    new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) load(false);
    }).observe(sentinel);

    let timer;
    const search = document.getElementById("q");
    const suggest = document.getElementById("suggest");
    search.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        state.q = search.value.trim();
        if (state.q.length >= 2) {
          const data = await R.api(`/api/suggest?q=${encodeURIComponent(state.q)}`);
          suggest.innerHTML = data.terms.map((term) => `<button type="button">${R.escape(term)}</button>`).join("");
          suggest.classList.toggle("open", data.terms.length > 0);
          suggest.querySelectorAll("button").forEach((button) => button.addEventListener("click", () => {
            search.value = button.textContent;
            state.q = button.textContent;
            suggest.classList.remove("open");
            reset();
          }));
        } else suggest.classList.remove("open");
        reset();
      }, 250);
    });
    document.getElementById("sort").addEventListener("change", (event) => { state.sort = event.target.value; reset(); });
    document.getElementById("hot").addEventListener("change", (event) => { state.hot = event.target.checked; reset(); });
    document.getElementById("fresh").addEventListener("change", (event) => { state.fresh = event.target.checked; reset(); });
    document.getElementById("min").addEventListener("change", (event) => { state.min = event.target.value; reset(); });
    document.getElementById("max").addEventListener("change", (event) => { state.max = event.target.value; reset(); });
    document.getElementById("close-drawer").addEventListener("click", () => document.getElementById("drawer").classList.remove("open"));
    window.addEventListener("popstate", () => { state.q = new URLSearchParams(location.search).get("q") || state.q; reset(); });
    document.addEventListener("3vela:post", (event) => {
      state.unseen.push(event.detail);
      const pill = document.getElementById("new-pill");
      pill.textContent = `${state.unseen.length} new post${state.unseen.length > 1 ? "s" : ""}`;
      pill.classList.add("show");
    });
    document.getElementById("new-pill").addEventListener("click", () => {
      state.unseen = [];
      document.getElementById("new-pill").classList.remove("show");
      reset();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
    document.getElementById("subscribe").addEventListener("click", subscribe);
  }

  async function subscribe() {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      R.toast("This browser can't show deal alerts.", "error");
      return;
    }
    const meta = await R.api("/api/push/key");
    if (!meta.publicKey) { R.toast("Deal alerts are not configured on this server yet.", "error"); return; }
    const registration = await navigator.serviceWorker.ready;
    const key = urlBase64ToUint8Array(meta.publicKey);
    const sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await R.api("/api/push/subscribe", { method: "POST", body: JSON.stringify(sub) });
    R.toast("You're subscribed to new deals.");
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(base64);
    return Uint8Array.from([...raw].map((char) => char.charCodeAt(0)));
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => setTimeout(boot, 0));
  else setTimeout(boot, 0);
})();
