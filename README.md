# 3vela

3vela is a full-stack product-link marketplace. The project is organized into:

- `frontend/` — public pages, styles, browser scripts, brand assets, and help guide.
- `server/` — Express API, authentication/session logic, marketplace services, and server scripts.
- `database/` — Supabase PostgreSQL schema.
- `.env.example` — environment-variable template.

## Run

1. Install dependencies with `npm install`.
2. Copy `.env.example` to `.env` and configure Supabase and the required server secrets.
3. Apply `database/schema.sql` to the Supabase project.
4. Start with `npm start` (or `npm run dev` during development).

The market intentionally starts with no demo products. Categories are created automatically, including Ebooks. Add product links through the admin tools after configuring an authorized admin account.

## Important deployment/auth notes

- Configure Supabase Auth redirect URLs and Google provider credentials in the Supabase dashboard before enabling Google OAuth.
- Sign-up uses Supabase Auth native confirmation emails. Enable email confirmations and configure the confirmation email template to use the Supabase confirmation URL with `{{ .RedirectTo }}` as its redirect destination. Add `https://YOUR_SITE/auth/callback.html` to Supabase Auth redirect allowlist.
- Password sign-in uses Supabase Auth directly. Google OAuth uses PKCE; enable Google in Supabase Auth and configure the provider Client ID/secret plus the callback URL shown by Supabase.
- `ADMIN_EMAILS` is a comma-separated server-side allowlist. Each allowlisted admin must create a five-digit passcode on first access, then pass a six-digit email OTP challenge that expires after 60 seconds. Admin verification is held in a six-minute idle cookie and is required for all `/api/admin` routes.
- Apply `database/migrations/0002_admin_passcodes.sql` to an existing database (or use the updated `database/schema.sql` for a fresh setup) so the `admin_passcodes` table exists. The server requires `BREVO_API_KEY` and `BREVO_SENDER_EMAIL` to deliver admin OTP email.

Never commit `.env` or expose `SUPABASE_SERVICE_KEY` in frontend code.
