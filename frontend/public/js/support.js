/* Support widget on every page. */
(function () {
  const R = window.Resell;
  function mount() {
    if (document.getElementById("support-panel")) return;
    const root = document.createElement("div");
    root.innerHTML = `
      <button class="support-launcher" id="support-open" type="button" aria-label="Open support chat">${icon("chat")}</button>
      <section class="support-panel" id="support-panel" aria-label="Support chat">
        <header class="support-head"><div><strong>3vela support</strong><div class="hint" style="color:#c9d4e3">Answers from the guide</div></div><button class="icon-btn" id="support-close" type="button" aria-label="Close">${icon("close")}</button></header>
        <div class="support-log" id="support-log"></div>
        <div class="choice" id="support-choice" hidden></div>
        <form class="support-form" id="support-form"><input id="support-text" class="ctrl" placeholder="Ask a question" autocomplete="off"><button class="btn" type="submit" aria-label="Send">${icon("send")}</button></form>
      </section>`;
    document.body.appendChild(root);
    const panel = document.getElementById("support-panel");
    document.getElementById("support-open").onclick = () => { panel.classList.add("open"); load(); };
    document.getElementById("support-close").onclick = () => panel.classList.remove("open");
    document.getElementById("support-form").onsubmit = async (event) => {
      event.preventDefault();
      const input = document.getElementById("support-text");
      const text = input.value.trim();
      if (!text) return;
      input.value = "";
      await send({ text });
    };
    document.addEventListener("3vela:support", (event) => {
      if (event.detail?.message) append([event.detail.message]);
    });
  }

  function bubble(message) {
    const safe = R.escape(message.body).replace(/&lt;a href=&quot;(\/[^&]*)&quot;&gt;([^&]*)&lt;\/a&gt;/g, (_m, href, label) => `<a href="${href}">${label}</a>`).replaceAll("\n", "<br>");
    return `<div class="msg ${message.sender}">${safe}</div>`;
  }
  function append(messages) {
    const log = document.getElementById("support-log");
    if (!log || !messages) return;
    log.insertAdjacentHTML("beforeend", messages.map(bubble).join(""));
    log.scrollTop = log.scrollHeight;
  }
  function choice(prompt) {
    const host = document.getElementById("support-choice");
    if (!host) return;
    if (prompt === "agent-confirm") {
      host.hidden = false;
      host.innerHTML = `<button class="btn" type="button" data-yes>Yes</button><button class="btn ghost" type="button" data-no>No</button>`;
      host.querySelector("[data-yes]").onclick = () => choose(true);
      host.querySelector("[data-no]").onclick = () => choose(false);
    } else if (prompt === "request-agent") {
      host.hidden = false;
      host.innerHTML = `<button class="btn" type="button">Talk to an agent</button>`;
      host.querySelector("button").onclick = () => send({ force: true });
    } else if (prompt === "need-guest") {
      host.hidden = false;
      host.innerHTML = `<input class="ctrl" id="g-name" placeholder="Your name"><input class="ctrl" id="g-email" placeholder="Email"><button class="btn" type="button">Request agent</button>`;
      host.querySelector("button").onclick = () => send({ force: true, name: document.getElementById("g-name").value, email: document.getElementById("g-email").value });
    } else host.hidden = true;
  }
  async function load() {
    const data = await R.api("/api/support/history");
    const log = document.getElementById("support-log");
    log.innerHTML = data.messages?.length ? data.messages.map(bubble).join("") : `<div class="hint">Ask about deals, accounts, or consultations.</div>`;
    choice(data.prompt);
  }
  async function send(extra) {
    try {
      const path = extra.force ? "/api/support/agent" : "/api/support/message";
      const data = await R.api(path, { method: "POST", body: JSON.stringify({ text: extra.text || "I need an agent", name: extra.name, email: extra.email }) });
      append(data.messages);
      choice(data.prompt);
    } catch (err) {
      R.toast(err.message, "error");
    }
  }
  async function choose(accept) {
    const data = await R.api("/api/support/agent-choice", { method: "POST", body: JSON.stringify({ accept }) });
    append(data.messages);
    choice(data.prompt);
  }
  window.ResellSupport = { mount };
})();
