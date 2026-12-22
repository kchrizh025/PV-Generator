-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to run more than once.
-- Adds: voiding (instead of deleting), departments, a requester database, and split expense lines.

create table if not exists public.departments (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  name_lower text not null unique,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.requesters (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  name_lower    text not null unique,
  department_id uuid not null references public.departments(id) on delete restrict,
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);

-- One row per account charged by a voucher (a voucher with 2 accounts has 2 lines).
create table if not exists public.voucher_lines (
  id           uuid primary key default gen_random_uuid(),
  voucher_id   uuid not null references public.vouchers(id) on delete restrict,
  category     text not null default 'Uncategorized',
  amount_cents bigint not null check (amount_cents > 0),
  note         text,
  sort         int  not null default 0,
  created_at   timestamptz not null default now()
);
create index if not exists voucher_lines_voucher_idx  on public.voucher_lines (voucher_id);
create index if not exists voucher_lines_category_idx on public.voucher_lines (category);

alter table public.vouchers
  add column if not exists status        text not null default 'active',
  add column if not exists void_reason   text,
  add column if not exists voided_at     timestamptz,
  add column if not exists voided_by     text,
  add column if not exists department_id uuid references public.departments(id),
  add column if not exists requester_id  uuid references public.requesters(id);
do $$ begin
  alter table public.vouchers add constraint vouchers_status_chk check (status in ('active','void'));
exception when duplicate_object then null; end $$;
create index if not exists vouchers_status_idx     on public.vouchers (status);
create index if not exists vouchers_department_idx on public.vouchers (department_id);

-- Only the backend (service-role key) may touch these tables.
alter table public.departments   enable row level security;
alter table public.requesters    enable row level security;
alter table public.voucher_lines enable row level security;

-- ---- Copy existing data into the new structure ----
insert into public.departments (name, name_lower) values ('Unassigned', 'unassigned') on conflict (name_lower) do nothing;

insert into public.requesters (name, name_lower, department_id)
select distinct on (lower(btrim(requester))) btrim(requester), lower(btrim(requester)),
       (select id from public.departments where name_lower = 'unassigned')
from public.vouchers
where btrim(requester) <> ''
order by lower(btrim(requester)), created_at
on conflict (name_lower) do nothing;

update public.vouchers v
   set requester_id = r.id, department_id = r.department_id
  from public.requesters r
 where r.name_lower = lower(btrim(v.requester)) and v.requester_id is null;

insert into public.voucher_lines (voucher_id, category, amount_cents, sort)
select v.id, coalesce(nullif(btrim(v.category), ''), 'Uncategorized'), v.amount_cents, 0
from public.vouchers v
where not exists (select 1 from public.voucher_lines l where l.voucher_id = v.id);

-- ---- Expenses can never be deleted, only voided ----
create or replace function public.block_delete() returns trigger language plpgsql as $$
begin
  raise exception 'Records cannot be deleted. Void the voucher instead.';
end $$;
drop trigger if exists vouchers_no_delete on public.vouchers;
create trigger vouchers_no_delete before delete on public.vouchers for each row execute function public.block_delete();
drop trigger if exists voucher_lines_no_delete on public.voucher_lines;
create trigger voucher_lines_no_delete before delete on public.voucher_lines for each row execute function public.block_delete();
