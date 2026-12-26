// Brevo transactional email. OTP values are never logged.
import { config, publicSiteUrl } from "./config.js";
import { escapeHtml } from "./util.js";

const SUBJECTS = {
  signup: "Your 3vela confirmation code",
  login: "Your 3vela sign-in code",
  reset: "Your 3vela password code",
  admin_login: "Your 3vela admin verification code",
  notice: "3vela account notice",
};

export function otpEmailHtml({ code, purpose, minutes = 10 }) {
  const logo = `${publicSiteUrl()}/assets/logo.png`;
  const headline =
    purpose === "reset" ? "Reset your password" : purpose === "login" ? "Sign in to 3vela" : purpose === "admin_login" ? "Verify admin access" : "Confirm your email";
  return `<!doctype html>
<html>
<body style="margin:0;background:#0b0f14;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:#12171f;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0b0f14;padding:28px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" style="max-width:480px;background:#ffffff;border-radius:16px;overflow:hidden;">
        <tr><td style="background:#07090d;padding:22px 24px;" align="center">
          <img src="${escapeHtml(logo)}" alt="3vela" width="180" style="display:block;border:0;max-width:180px;height:auto;">
        </td></tr>
        <tr><td style="padding:28px 28px 8px;font-size:22px;font-weight:700;">${headline}</td></tr>
        <tr><td style="padding:8px 28px 0;font-size:15px;line-height:1.5;color:#3d4b5c;">
          Enter this code in 3vela. It expires in ${purpose === "admin_login" ? "60 seconds" : `${minutes} minutes`} and can only be used once.
        </td></tr>
        <tr><td style="padding:22px 28px;" align="center">
          <div style="letter-spacing:10px;font-size:34px;font-weight:800;color:#0c4dff;background:#eef3ff;border-radius:12px;padding:14px 12px;">${escapeHtml(code)}</div>
        </td></tr>
        <tr><td style="padding:0 28px 28px;font-size:13px;line-height:1.5;color:#5d6b7c;">
          If you didn't request this, you can ignore this email. Nobody can access your account without the code.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

export async function sendEmail({ to, subject, html }) {
  if (!config.brevoKey || !config.brevoSender) {
    return { ok: false, reason: "unconfigured" };
  }
  try {
    const response = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": config.brevoKey,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        sender: { email: config.brevoSender, name: config.brevoName || "3vela" },
        to: [{ email: to }],
        subject,
        htmlContent: html,
      }),
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.error("[mail] Brevo rejected a message", response.status, detail.slice(0, 240));
      return { ok: false, reason: "rejected" };
    }
    return { ok: true };
  } catch (err) {
    console.error("[mail] Brevo request failed", err?.message || err);
    return { ok: false, reason: "network" };
  }
}

export async function sendOtpEmail({ to, code, purpose }) {
  return sendEmail({
    to,
    subject: SUBJECTS[purpose] || SUBJECTS.notice,
    html: otpEmailHtml({ code, purpose }),
  });
}

export async function sendNoticeEmail({ to, headline, text }) {
  const logo = `${publicSiteUrl()}/assets/logo.png`;
  const html = `<!doctype html><body style="margin:0;background:#0b0f14;font-family:Segoe UI,Helvetica,Arial,sans-serif;">
    <table width="100%" style="padding:28px 12px;"><tr><td align="center">
      <table style="max-width:480px;background:#fff;border-radius:16px;">
        <tr><td style="background:#07090d;padding:22px;" align="center"><img src="${escapeHtml(logo)}" alt="3vela" width="160"></td></tr>
        <tr><td style="padding:24px;font-size:18px;font-weight:700;">${escapeHtml(headline)}</td></tr>
        <tr><td style="padding:0 24px 24px;font-size:15px;line-height:1.5;color:#3d4b5c;">${escapeHtml(text)}</td></tr>
      </table>
    </td></tr></table></body>`;
  return sendEmail({ to, subject: SUBJECTS.notice, html });
}
