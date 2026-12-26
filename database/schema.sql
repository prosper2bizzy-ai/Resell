-- 3vela schema for Supabase PostgreSQL.
-- Run in the Supabase SQL editor (or psql) as a single script.
-- The API uses the service role key and bypasses RLS. Policies below
-- protect the anon/authenticated keys if they are ever used directly.

create extension if not exists pg_trgm;
create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Profiles (one row per auth user)
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  name text not null,
  email text not null unique,
  role text not null default 'user' check (role in ('admin', 'user')),
  created_at timestamptz not null default now()
);

create index if not exists profiles_role_idx on public.profiles (role);

-- ---------------------------------------------------------------------------
-- OTP codes. Only the HMAC is stored. Never store or log the raw code.
-- ---------------------------------------------------------------------------
create table if not exists public.otp_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles (id) on delete cascade,
  email text not null,
  purpose text not null check (purpose in ('signup', 'login', 'reset', 'admin_login')),
  code_hash text not null,
  expires_at timestamptz not null,
  attempts int not null default 0,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists otp_email_purpose_idx
  on public.otp_codes (email, purpose, created_at desc);

-- Encrypted Supabase session held between a successful password check and OTP.
create table if not exists public.pending_sessions (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  purpose text not null,
  token_enc text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists pending_email_idx
  on public.pending_sessions (email, purpose, created_at desc);

-- ---------------------------------------------------------------------------
-- Categories (self-referential tree)
-- ---------------------------------------------------------------------------
create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  parent_id uuid references public.categories (id) on delete cascade,
  name text not null,
  slug text not null unique,
  icon text not null default 'tag',
  sort_order int not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists categories_parent_idx
  on public.categories (parent_id, sort_order);

-- ---------------------------------------------------------------------------
-- Posts
-- status: draft | scheduled | published | unlisted | expired
-- unlisted posts are consultation deliveries: reachable via /go but not the feed.
-- ---------------------------------------------------------------------------
create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text not null default '',
  price numeric(12, 2),
  currency text not null default 'USD',
  image_url text,
  affiliate_url text not null,
  category_id uuid references public.categories (id) on delete set null,
  subcategory_id uuid references public.categories (id) on delete set null,
  search_terms text[] not null default '{}',
  search_vector tsvector,
  is_pinned boolean not null default false,
  is_hot boolean not null default false,
  expires_at timestamptz,
  scheduled_at timestamptz,
  published_at timestamptz,
  status text not null default 'draft'
    check (status in ('draft', 'scheduled', 'published', 'unlisted', 'expired')),
  click_count int not null default 0,
  like_count int not null default 0,
  fire_count int not null default 0,
  save_count int not null default 0,
  notified_at timestamptz,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists posts_feed_idx
  on public.posts (status, is_pinned desc, published_at desc);
create index if not exists posts_category_idx on public.posts (category_id);
create index if not exists posts_subcategory_idx on public.posts (subcategory_id);
create index if not exists posts_search_idx on public.posts using gin (search_vector);
create index if not exists posts_title_trgm on public.posts using gin (title gin_trgm_ops);
create index if not exists posts_terms_trgm
  on public.posts using gin ((array_to_string(search_terms, ' ')) gin_trgm_ops);

create or replace function public.posts_search_vector_update()
returns trigger
language plpgsql
as $$
begin
  new.search_vector :=
    setweight(to_tsvector('english', coalesce(new.title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(array_to_string(new.search_terms, ' '), '')), 'A') ||
    setweight(to_tsvector('english', coalesce(new.description, '')), 'B');
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists posts_search_vector_trg on public.posts;
create trigger posts_search_vector_trg
  before insert or update of title, description, search_terms
  on public.posts
  for each row execute function public.posts_search_vector_update();

-- ---------------------------------------------------------------------------
-- Reactions, saves, clicks
-- ---------------------------------------------------------------------------
create table if not exists public.post_reactions (
  user_id uuid not null references public.profiles (id) on delete cascade,
  post_id uuid not null references public.posts (id) on delete cascade,
  reaction text not null check (reaction in ('like', 'fire')),
  created_at timestamptz not null default now(),
  primary key (user_id, post_id, reaction)
);

create table if not exists public.saved_posts (
  user_id uuid not null references public.profiles (id) on delete cascade,
  post_id uuid not null references public.posts (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, post_id)
);

create table if not exists public.clicks (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts (id) on delete cascade,
  created_at timestamptz not null default now(),
  ip_hash text not null,
  user_id uuid references public.profiles (id) on delete set null,
  referrer text
);

create index if not exists clicks_post_idx on public.clicks (post_id, created_at desc);
create index if not exists clicks_time_idx on public.clicks (created_at);

-- ---------------------------------------------------------------------------
-- Consultations
-- ---------------------------------------------------------------------------
create table if not exists public.consultations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  product_name text not null,
  features text[] not null default '{}',
  budget_min numeric(12, 2),
  budget_max numeric(12, 2),
  notes text,
  image_url text,
  status text not null default 'pending' check (status in ('pending', 'found', 'closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists consultations_user_idx
  on public.consultations (user_id, created_at desc);
create index if not exists consultations_status_idx
  on public.consultations (status, updated_at desc);

create table if not exists public.consultation_results (
  id uuid primary key default gen_random_uuid(),
  consultation_id uuid not null references public.consultations (id) on delete cascade,
  post_id uuid references public.posts (id) on delete set null,
  note text,
  created_at timestamptz not null default now()
);

create index if not exists consultation_results_idx
  on public.consultation_results (consultation_id);

-- ---------------------------------------------------------------------------
-- Support
-- ---------------------------------------------------------------------------
create table if not exists public.support_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles (id) on delete set null,
  guest_name text,
  guest_email text,
  pending_prompt text,
  created_at timestamptz not null default now()
);

create index if not exists support_conv_user_idx
  on public.support_conversations (user_id, created_at desc);

create table if not exists public.support_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.support_conversations (id) on delete cascade,
  sender text not null check (sender in ('user', 'ai', 'admin', 'system')),
  body text not null,
  created_at timestamptz not null default now()
);

create index if not exists support_messages_conv_idx
  on public.support_messages (conversation_id, created_at);

create table if not exists public.tickets (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.support_conversations (id) on delete cascade,
  user_id uuid references public.profiles (id) on delete set null,
  guest_name text,
  guest_email text,
  subject text,
  status text not null check (status in ('live', 'outstanding', 'resolved')),
  live_until timestamptz,
  admin_replied boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists tickets_status_idx on public.tickets (status, updated_at desc);
create index if not exists tickets_live_idx on public.tickets (status, live_until);

-- ---------------------------------------------------------------------------
-- Push, notifications, settings, search log
-- ---------------------------------------------------------------------------
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles (id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  type text not null,
  title text not null,
  body text not null default '',
  link text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists notifications_user_idx
  on public.notifications (user_id, created_at desc);

create table if not exists public.site_settings (
  id int primary key default 1 check (id = 1),
  admin_online boolean not null default false,
  agent_wait_seconds int not null default 120,
  updated_at timestamptz not null default now()
);

insert into public.site_settings (id)
values (1)
on conflict (id) do nothing;

create table if not exists public.search_log (
  id uuid primary key default gen_random_uuid(),
  term text not null,
  created_at timestamptz not null default now()
);

create index if not exists search_log_term_idx on public.search_log (term, created_at desc);

-- ---------------------------------------------------------------------------
-- Auth profile trigger
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, name, email, role)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data->>'name', ''), split_part(new.email, '@', 1)),
    new.email,
    'user'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Search + click helpers (service role)
-- ---------------------------------------------------------------------------
create or replace function public.safe_tsquery(p text)
returns tsquery
language plpgsql
immutable
as $$
begin
  if p is null or length(btrim(p)) = 0 then
    return ''::tsquery;
  end if;
  begin
    return plainto_tsquery('english', left(p, 120));
  exception when others then
    return ''::tsquery;
  end;
end;
$$;

create or replace function public.search_posts(
  p_q text,
  p_category uuid,
  p_subcategory uuid,
  p_min numeric,
  p_max numeric,
  p_hot boolean,
  p_new_today boolean,
  p_sort text,
  p_limit integer,
  p_offset integer
)
returns setof public.posts
language sql
stable
as $$
  select p.*
  from public.posts p
  where p.status = 'published'
    and (p.expires_at is null or p.expires_at > now())
    and (p.published_at is null or p.published_at <= now())
    and (p_category is null or p.category_id = p_category)
    and (p_subcategory is null or p.subcategory_id = p_subcategory)
    and (p_min is null or (p.price is not null and p.price >= p_min))
    and (p_max is null or (p.price is not null and p.price <= p_max))
    and (coalesce(p_hot, false) = false or p.is_hot = true)
    and (
      coalesce(p_new_today, false) = false
      or p.published_at >= date_trunc('day', now() at time zone 'utc')
    )
    and (
      p_q is null or length(btrim(p_q)) = 0
      or (
        p.search_vector @@ public.safe_tsquery(p_q)
        or p.title ilike '%' || replace(replace(p_q, '%', ''), '_', '') || '%'
        or coalesce(p.description, '') ilike '%' || replace(replace(p_q, '%', ''), '_', '') || '%'
        or exists (
          select 1 from unnest(p.search_terms) as term
          where term ilike '%' || replace(replace(p_q, '%', ''), '_', '') || '%'
             or similarity(term, p_q) > 0.34
        )
        or similarity(p.title, p_q) > 0.28
        or similarity(coalesce(array_to_string(p.search_terms, ' '), ''), p_q) > 0.28
      )
    )
  order by
    p.is_pinned desc,
    case when p_sort = 'popular' then p.click_count end desc nulls last,
    case when p_sort = 'price_asc' then p.price end asc nulls last,
    case when p_sort = 'price_desc' then p.price end desc nulls last,
    p.published_at desc nulls last
  limit greatest(1, least(coalesce(p_limit, 20), 50))
  offset greatest(coalesce(p_offset, 0), 0);
$$;

create or replace function public.suggest_terms(p_q text)
returns table (term text)
language sql
stable
as $$
  select distinct s.term
  from (
    select t as term
    from public.posts p, unnest(p.search_terms) t
    where p.status = 'published'
      and length(btrim(coalesce(p_q, ''))) > 0
      and (t ilike p_q || '%' or similarity(t, p_q) > 0.4)
    union all
    select p.title as term
    from public.posts p
    where p.status = 'published'
      and length(btrim(coalesce(p_q, ''))) > 0
      and (p.title ilike '%' || p_q || '%' or similarity(p.title, p_q) > 0.35)
  ) s
  order by length(s.term)
  limit 8;
$$;

create or replace function public.bump_click(p_post uuid)
returns void
language sql
as $$
  update public.posts
  set click_count = click_count + 1
  where id = p_post;
$$;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- Users read/write only their own rows. The public can read published posts
-- and active categories. All admin writes go through the server (service role).
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.otp_codes enable row level security;
alter table public.pending_sessions enable row level security;
alter table public.categories enable row level security;
alter table public.posts enable row level security;
alter table public.post_reactions enable row level security;
alter table public.saved_posts enable row level security;
alter table public.clicks enable row level security;
alter table public.consultations enable row level security;
alter table public.consultation_results enable row level security;
alter table public.support_conversations enable row level security;
alter table public.support_messages enable row level security;
alter table public.tickets enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.notifications enable row level security;
alter table public.site_settings enable row level security;
alter table public.search_log enable row level security;

drop policy if exists profiles_self_read on public.profiles;
create policy profiles_self_read on public.profiles
  for select using (auth.uid() = id);

drop policy if exists categories_public_read on public.categories;
create policy categories_public_read on public.categories
  for select using (is_active = true);

drop policy if exists posts_public_read on public.posts;
create policy posts_public_read on public.posts
  for select using (
    status = 'published'
    and (expires_at is null or expires_at > now())
  );

drop policy if exists reactions_read on public.post_reactions;
create policy reactions_read on public.post_reactions
  for select using (true);

drop policy if exists reactions_insert_own on public.post_reactions;
create policy reactions_insert_own on public.post_reactions
  for insert with check (auth.uid() = user_id);

drop policy if exists reactions_delete_own on public.post_reactions;
create policy reactions_delete_own on public.post_reactions
  for delete using (auth.uid() = user_id);

drop policy if exists saves_own on public.saved_posts;
create policy saves_own on public.saved_posts
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists consultations_own_select on public.consultations;
create policy consultations_own_select on public.consultations
  for select using (auth.uid() = user_id);

drop policy if exists consultations_own_insert on public.consultations;
create policy consultations_own_insert on public.consultations
  for insert with check (auth.uid() = user_id);

drop policy if exists results_own_select on public.consultation_results;
create policy results_own_select on public.consultation_results
  for select using (
    exists (
      select 1 from public.consultations c
      where c.id = consultation_id and c.user_id = auth.uid()
    )
  );

drop policy if exists conv_own_select on public.support_conversations;
create policy conv_own_select on public.support_conversations
  for select using (auth.uid() = user_id);

drop policy if exists msg_own_select on public.support_messages;
create policy msg_own_select on public.support_messages
  for select using (
    exists (
      select 1 from public.support_conversations c
      where c.id = conversation_id and c.user_id = auth.uid()
    )
  );

drop policy if exists tickets_own_select on public.tickets;
create policy tickets_own_select on public.tickets
  for select using (auth.uid() = user_id);

drop policy if exists push_own on public.push_subscriptions;
create policy push_own on public.push_subscriptions
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists notif_own_select on public.notifications;
create policy notif_own_select on public.notifications
  for select using (auth.uid() = user_id);

drop policy if exists notif_own_update on public.notifications;
create policy notif_own_update on public.notifications
  for update using (auth.uid() = user_id);

drop policy if exists settings_read on public.site_settings;
create policy settings_read on public.site_settings
  for select using (true);

-- OTP, pending sessions, clicks, and search logs: no policies.
-- Default deny for anon/authenticated. Service role bypasses RLS.

revoke all on public.otp_codes from anon, authenticated;
revoke all on public.pending_sessions from anon, authenticated;
revoke all on public.clicks from anon, authenticated;
revoke all on public.search_log from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Storage bucket for manual product images
-- ---------------------------------------------------------------------------
do $$
begin
  insert into storage.buckets (id, name, public)
  values ('product-images', 'product-images', true)
  on conflict (id) do update set public = true;
exception when others then
  raise notice 'Could not create storage bucket (create it in the dashboard): %', sqlerrm;
end $$;

do $$
begin
  drop policy if exists "product images public read" on storage.objects;
  create policy "product images public read" on storage.objects
    for select using (bucket_id = 'product-images');
exception when others then
  raise notice 'Storage policy skipped: %', sqlerrm;
end $$;


-- Admin second-factor passcodes are stored as salted scrypt hashes by the server.
create table if not exists public.admin_passcodes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  passcode_hash text not null,
  updated_at timestamptz not null default now()
);
alter table public.admin_passcodes enable row level security;
revoke all on public.admin_passcodes from anon, authenticated;
