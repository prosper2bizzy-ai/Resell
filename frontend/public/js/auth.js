/* Supabase-native email confirmation, password sign-in, and Google PKCE OAuth. */
(function () {
  const R = window.Resell;
  if (!R) return;
  const $ = (id) => document.getElementById(id);
  const showError = (err) => { const node = $("form-error"); if (node) node.textContent = err?.message || "Something went wrong."; };
  async function config() { return R.api("/api/auth/config"); }
  function base64url(bytes) { return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,""); }
  async function googleSignIn() {
    const c = await config(); if (!c.supabaseUrl || !c.supabaseAnonKey) throw new Error("Google sign-in is not configured yet.");
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const challenge = base64url(digest); sessionStorage.setItem("3vela-pkce", verifier);
    const redirect = `${location.origin}/auth/callback.html`;
    const url = new URL(`${c.supabaseUrl}/auth/v1/authorize`);
    url.searchParams.set("provider", "google"); url.searchParams.set("redirect_to", redirect);
    url.searchParams.set("code_challenge", challenge); url.searchParams.set("code_challenge_method", "s256");
    location.href = url.toString();
  }
  async function boot() {
    const page = document.body.dataset.page;
    if (page !== "admin") await R.boot();
    if (["login","signup"].includes(page)) {
      $("auth-form")?.addEventListener("submit", async (e) => {
        e.preventDefault(); showError(null);
        try {
          const body = { email: $("email").value, password: $("password").value };
          if (page === "signup") body.name = $("name").value;
          const result = await R.api(page === "signup" ? "/api/auth/signup" : "/api/auth/login-native", { method:"POST", body:JSON.stringify(body) });
          if (page === "signup") { $("form-success").textContent = result.message; $("auth-form").reset(); }
          else location.href = "/dashboard";
        } catch (err) { showError(err); }
      });
      $("google-signin")?.addEventListener("click", () => googleSignIn().catch(showError));
    }
    if (page === "admin") await adminBoot();
  }
  async function adminBoot() {
    try {
      await R.boot();
      if (!R.user) { location.href = "/login"; return; }
      const status = await R.api("/api/auth/admin/status");
      const root = $("admin-gate");
      try { await R.api("/api/admin/posts"); root.innerHTML = `<h2>Admin access verified</h2><p>Your admin session expires after six minutes of inactivity.</p><a href="/">Return to marketplace</a>`; return; } catch {}
      root.innerHTML = `<h2>${status.passcodeSet ? "Admin security check" : "Create your admin passcode"}</h2><p>${status.passcodeSet ? "Enter your five-digit passcode." : "Choose a five-digit passcode for future admin logins."}</p><form id="admin-pass-form"><label>5-digit passcode<input id="admin-passcode" inputmode="numeric" maxlength="5" pattern="[0-9]{5}" required></label><button>${status.passcodeSet ? "Continue" : "Save passcode"}</button></form><p id="admin-error" role="alert"></p>`;
      $("admin-pass-form").addEventListener("submit", async (e) => {
        e.preventDefault(); const passcode = $("admin-passcode").value;
        try {
          if (!status.passcodeSet) await R.api("/api/auth/admin/passcode", {method:"POST",body:JSON.stringify({passcode})});
          await R.api("/api/auth/admin/challenge", {method:"POST",body:JSON.stringify({passcode})});
          root.innerHTML = `<h2>Email verification</h2><p>Enter the six-digit code sent to ${R.user.email}. It expires in 60 seconds.</p><form id="admin-otp-form"><label>6-digit code<input id="admin-otp" inputmode="numeric" maxlength="6" required></label><button>Verify and enter admin</button></form><p id="admin-error" role="alert"></p>`;
          $("admin-otp-form").addEventListener("submit", async (ev) => { ev.preventDefault(); try { await R.api("/api/auth/admin/verify",{method:"POST",body:JSON.stringify({code:$("admin-otp").value})}); location.reload(); } catch(err) { $("admin-error").textContent=err.message; } });
        } catch(err) { $("admin-error").textContent=err.message; }
      });
      try { await R.api("/api/admin/posts"); root.innerHTML = `<h2>Admin access verified</h2><p>Your admin session expires after six minutes of inactivity.</p><a href="/">Return to marketplace</a>`; } catch {}
    } catch(err) { showError(err); }
  }
  document.addEventListener("DOMContentLoaded", () => boot().catch(showError));
})();
