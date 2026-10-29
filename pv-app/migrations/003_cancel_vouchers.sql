-- Migration 003: cancelled vouchers (keeps the PV No., stores when and why it was cancelled).
-- Run in Supabase SQL Editor BEFORE deploying PV4. Additive and safe to run twice.

alter table public.vouchers
  add column if not exists cancelled_at  timestamptz,
  add column if not exists cancel_reason text;

-- A cancelled voucher must always carry a reason (at least 3 characters).
alter table public.vouchers drop constraint if exists vouchers_cancel_reason_chk;
alter table public.vouchers add constraint vouchers_cancel_reason_chk
  check (cancelled_at is null or length(btrim(coalesce(cancel_reason, ''))) >= 3);

create index if not exists vouchers_cancelled_idx on public.vouchers (cancelled_at) where cancelled_at is not null;
