-- Admin passcodes are salted scrypt hashes created by the server.
alter table public.otp_codes drop constraint if exists otp_codes_purpose_check;
alter table public.otp_codes add constraint otp_codes_purpose_check check (purpose in ('signup', 'login', 'reset', 'admin_login'));
create table if not exists public.admin_passcodes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  passcode_hash text not null,
  updated_at timestamptz not null default now()
);
alter table public.admin_passcodes enable row level security;
revoke all on public.admin_passcodes from anon, authenticated;
