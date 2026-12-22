-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to run more than once.
alter table public.app_users add column if not exists department_id uuid references public.departments(id);
alter table public.vouchers
  add column if not exists void_req_status text,
  add column if not exists void_req_reason text,
  add column if not exists void_req_by     text,
  add column if not exists void_req_at     timestamptz,
  add column if not exists void_req_note   text;
