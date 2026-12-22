-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to run more than once.
create table if not exists public.app_users (
  id             uuid primary key default gen_random_uuid(),
  username       text not null,
  username_lower text not null unique,
  pass_hash      text not null,
  created_at     timestamptz not null default now()
);
-- Only the backend (service-role key) may touch this table.
alter table public.app_users enable row level security;
