-- Petrol Pump schema for Supabase
-- Run inside the Supabase SQL editor or via supabase cli.
--
-- SECURITY MODEL:
-- ===============
-- This schema implements Row Level Security (RLS) as the PRIMARY authorization layer.
-- Client-side role checks (applyRoleVisibility, requireAuth) are for UX only.
-- All data access is enforced at the database level regardless of client-side bypasses.
--
-- Roles:
--   - admin: Full access to all operations including delete and staff management
--   - supervisor: Read all, insert/update own records, no delete access

-- SQL-language functions below reference tables defined later in this file.
set check_function_bodies = off;

create extension if not exists "uuid-ossp";
create extension if not exists pg_net;

-- ============================================================================
-- ROLE HELPER FUNCTIONS (Security Definer - bypasses RLS for internal checks)
-- ============================================================================

-- Get the current user's role from public.users only (no JWT metadata or email-claim fallback).
-- Returns 'admin', 'supervisor', or null if not provisioned.
create or replace function public.get_user_role()
returns text
language sql
security definer
stable
set search_path = public
as $$
  select role
  from public.users
  where auth_user_id = auth.uid()
  limit 1;
$$;

comment on function public.get_user_role() is
  'Returns admin/supervisor from public.users for auth.uid(). Null if not provisioned.';

-- Helper function to check if current user is admin.
-- False (not null) when the caller is unprovisioned, so `if not is_admin()` denies them.
create or replace function public.is_admin()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select case
    when auth.uid() is null then null
    else coalesce(public.get_user_role() = 'admin', false)
  end;
$$;

comment on function public.is_admin() is
  'True when auth.uid() is a provisioned admin. False for any other login. Null when there is no login (restore / SQL editor).';

-- True when daily meter sheet was finished (not a shift-sync stub with meters only).
create or replace function public.dsr_meter_row_is_complete(
  p_selling_rate numeric,
  p_dip_reading numeric,
  p_stock numeric,
  p_receipts numeric
)
returns boolean
language sql
immutable
as $$
  select
    (p_selling_rate is not null and p_selling_rate > 0)
    and (
      coalesce(p_dip_reading, 0) <> 0
      or coalesce(p_stock, 0) > 0
    );
$$;

comment on function public.dsr_meter_row_is_complete(numeric, numeric, numeric, numeric) is
  'True when daily meter sheet is finished: selling rate set and dip or stock entered. Receipts/rate alone do not count.';

grant execute on function public.dsr_meter_row_is_complete(numeric, numeric, numeric, numeric) to authenticated;

-- RPC to update DSR buying price (used from Meter Reading → Purchase cost); bypasses RLS so admin update always succeeds.
-- Checks both dsr_petrol and dsr_diesel since caller only has the row UUID.
create or replace function public.update_dsr_buying_price(
  p_dsr_id uuid,
  p_value numeric,
  p_supplier_invoice_no text default null,
  p_supplier_gstin text default null,
  p_invoice_document_id uuid default null,
  p_purchase_delivery_per_kl numeric default null,
  p_purchase_lfr_per_kl numeric default null,
  p_purchase_delivery_total numeric default null,
  p_purchase_delivery_qty_kl numeric default null,
  p_purchase_lfr_total numeric default null,
  p_purchase_lfr_qty_kl numeric default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_meta boolean := p_supplier_invoice_no is not null
    or p_supplier_gstin is not null
    or p_invoice_document_id is not null;
  v_date date;
  v_table text;
begin
  if not public.is_admin() then
    raise exception 'Admin access required to set buying price';
  end if;

  update public.dsr_petrol
  set
    buying_price_per_litre = p_value,
    supplier_invoice_no = case
      when not v_meta then supplier_invoice_no
      else nullif(trim(p_supplier_invoice_no), '')
    end,
    supplier_gstin = case
      when not v_meta then supplier_gstin
      else nullif(upper(trim(p_supplier_gstin)), '')
    end,
    invoice_document_id = case
      when not v_meta then invoice_document_id
      else p_invoice_document_id
    end,
    purchase_delivery_per_kl = coalesce(p_purchase_delivery_per_kl, purchase_delivery_per_kl),
    purchase_lfr_per_kl = coalesce(p_purchase_lfr_per_kl, purchase_lfr_per_kl),
    purchase_delivery_total = coalesce(p_purchase_delivery_total, purchase_delivery_total),
    purchase_delivery_qty_kl = coalesce(p_purchase_delivery_qty_kl, purchase_delivery_qty_kl),
    purchase_lfr_total = coalesce(p_purchase_lfr_total, purchase_lfr_total),
    purchase_lfr_qty_kl = coalesce(p_purchase_lfr_qty_kl, purchase_lfr_qty_kl)
  where id = p_dsr_id
  returning date into v_date;
  if found then
    v_table := 'petrol';
  else
    update public.dsr_diesel
    set
      buying_price_per_litre = p_value,
      supplier_invoice_no = case
        when not v_meta then supplier_invoice_no
        else nullif(trim(p_supplier_invoice_no), '')
      end,
      supplier_gstin = case
        when not v_meta then supplier_gstin
        else nullif(upper(trim(p_supplier_gstin)), '')
      end,
      invoice_document_id = case
        when not v_meta then invoice_document_id
        else p_invoice_document_id
      end,
      purchase_delivery_per_kl = coalesce(p_purchase_delivery_per_kl, purchase_delivery_per_kl),
      purchase_lfr_per_kl = coalesce(p_purchase_lfr_per_kl, purchase_lfr_per_kl),
      purchase_delivery_total = coalesce(p_purchase_delivery_total, purchase_delivery_total),
      purchase_delivery_qty_kl = coalesce(p_purchase_delivery_qty_kl, purchase_delivery_qty_kl),
      purchase_lfr_total = coalesce(p_purchase_lfr_total, purchase_lfr_total),
      purchase_lfr_qty_kl = coalesce(p_purchase_lfr_qty_kl, purchase_lfr_qty_kl)
    where id = p_dsr_id
    returning date into v_date;
    if not found then
      raise exception 'DSR record not found';
    end if;
    v_table := 'diesel';
  end if;

  if p_purchase_lfr_per_kl is not null and v_date is not null then
    if v_table = 'petrol' then
      update public.dsr_diesel
      set
        purchase_lfr_per_kl = p_purchase_lfr_per_kl,
        purchase_lfr_total = coalesce(p_purchase_lfr_total, purchase_lfr_total),
        purchase_lfr_qty_kl = coalesce(p_purchase_lfr_qty_kl, purchase_lfr_qty_kl)
      where date = v_date and receipts > 0;
    else
      update public.dsr_petrol
      set
        purchase_lfr_per_kl = p_purchase_lfr_per_kl,
        purchase_lfr_total = coalesce(p_purchase_lfr_total, purchase_lfr_total),
        purchase_lfr_qty_kl = coalesce(p_purchase_lfr_qty_kl, purchase_lfr_qty_kl)
      where date = v_date and receipts > 0;
    end if;
  end if;
end;
$$;
comment on function public.update_dsr_buying_price(uuid, numeric, text, text, uuid, numeric, numeric, numeric, numeric, numeric, numeric) is
  'Admin-only: set pre-VAT buying price, optional supplier invoice link, and per-receipt delivery/LFR. Null charge args leave existing values. Shared LFR syncs to the other product on the same date.';

grant execute on function public.update_dsr_buying_price(uuid, numeric, text, text, uuid, numeric, numeric, numeric, numeric, numeric, numeric) to authenticated;

create or replace function public.update_dsr_purchase_lfr(
  p_date date,
  p_lfr_total numeric,
  p_lfr_qty_kl numeric,
  p_lfr_per_kl numeric
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_petrol int := 0;
  v_diesel int := 0;
begin
  if not public.is_admin() then
    raise exception 'Admin access required to set LFR';
  end if;
  if p_date is null then
    raise exception 'Receipt date is required';
  end if;
  if p_lfr_total is null or p_lfr_total < 0 then
    raise exception 'LFR taxable amount must be 0 or more';
  end if;
  if p_lfr_qty_kl is null or p_lfr_qty_kl <= 0 then
    raise exception 'LFR quantity (KL) must be greater than 0';
  end if;
  if p_lfr_per_kl is null or p_lfr_per_kl < 0 then
    raise exception 'LFR per KL must be 0 or more';
  end if;

  update public.dsr_petrol
  set
    purchase_lfr_per_kl = p_lfr_per_kl,
    purchase_lfr_total = p_lfr_total,
    purchase_lfr_qty_kl = p_lfr_qty_kl
  where date = p_date and receipts > 0;
  get diagnostics v_petrol = row_count;

  update public.dsr_diesel
  set
    purchase_lfr_per_kl = p_lfr_per_kl,
    purchase_lfr_total = p_lfr_total,
    purchase_lfr_qty_kl = p_lfr_qty_kl
  where date = p_date and receipts > 0;
  get diagnostics v_diesel = row_count;

  if v_petrol + v_diesel = 0 then
    raise exception 'No fuel receipt on %', p_date;
  end if;

  return jsonb_build_object('date', p_date, 'petrol', v_petrol > 0, 'diesel', v_diesel > 0);
end;
$$;

comment on function public.update_dsr_purchase_lfr(date, numeric, numeric, numeric) is
  'Admin-only: set the shared LFR (taxable total, KL, per-KL incl. GST) on every dsr_petrol / dsr_diesel receipt row for a date, without touching buying price or delivery. Meter trigger rejects a certified day.';

revoke all on function public.update_dsr_purchase_lfr(date, numeric, numeric, numeric) from public, anon;

grant execute on function public.update_dsr_purchase_lfr(date, numeric, numeric, numeric) to authenticated;


-- Helper function to check if current user is supervisor or admin
-- Supervisors have read access and can manage their own records
create or replace function public.is_supervisor_or_admin()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select case
    when auth.uid() is null then null
    else coalesce(public.get_user_role() in ('admin', 'supervisor'), false)
  end;
$$;

comment on function public.is_supervisor_or_admin() is
  'True when auth.uid() is provisioned staff. False for any other login. Null when there is no login (restore / SQL editor).';

-- Reject unprovisioned auth users (exist in auth.users but not public.users)
create or replace function public.require_staff_access()
returns void
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  -- No login: table owner, service role, or a restore. Not a signed-up stranger.
  if auth.uid() is null then
    return;
  end if;
  if not public.is_supervisor_or_admin() then
    raise exception 'Provisioned staff access required';
  end if;
end;
$$;

comment on function public.require_staff_access() is
  'Raises unless the caller is a provisioned admin or supervisor. No-op when there is no login.';

-- Station calendar date (IST). Use instead of current_date, which is UTC on Supabase.
create or replace function public.meter_station_today()
returns date
language sql
stable
security definer
set search_path = public
as $$
  select (timezone('Asia/Kolkata', now()))::date;
$$;

comment on function public.meter_station_today() is
  'Station calendar date (IST) for meter lock rules.';

grant execute on function public.meter_station_today() to authenticated;

-- Request ledger for retry-safe money writes (p_request_id on RPCs).

create table if not exists public.write_requests (
  request_id uuid primary key,
  kind text not null,
  created_by uuid,
  response jsonb not null,
  created_at timestamptz not null default timezone('utc'::text, now())
);

create index if not exists write_requests_created_at_idx
  on public.write_requests (created_at);

comment on table public.write_requests is
  'Results of money-writing RPCs keyed by the client request id. A retried request returns the stored result. Rows older than 14 days are pruned. Written only by write_request_store().';

alter table public.write_requests enable row level security;
revoke all on table public.write_requests from anon, authenticated;

create or replace function public.write_request_replay(p_request_id uuid, p_kind text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.write_requests%rowtype;
begin
  if p_request_id is null then
    return null;
  end if;

  -- Concurrent duplicates wait here until the first one commits, then replay its result.
  perform pg_advisory_xact_lock(hashtextextended('write_request:' || p_request_id::text, 0));

  select * into v_row from public.write_requests where request_id = p_request_id;
  if not found then
    return null;
  end if;
  if v_row.kind <> p_kind or v_row.created_by is distinct from auth.uid() then
    raise exception 'Request id already used for a different action';
  end if;
  return v_row.response;
end;
$$;

comment on function public.write_request_replay(uuid, text) is
  'Internal: stored result for a retried request id, or null. Locks the id until commit.';

create or replace function public.write_request_store(p_request_id uuid, p_kind text, p_response jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_request_id is null then
    return;
  end if;

  insert into public.write_requests (request_id, kind, created_by, response)
  values (p_request_id, p_kind, auth.uid(), p_response)
  on conflict (request_id) do nothing;

  delete from public.write_requests
  where created_at < timezone('utc'::text, now()) - interval '14 days';
end;
$$;

comment on function public.write_request_store(uuid, text, jsonb) is
  'Internal: remember the result of a request id (same transaction as the write).';

revoke all on function public.write_request_replay(uuid, text) from public, anon, authenticated;
revoke all on function public.write_request_store(uuid, text, jsonb) from public, anon, authenticated;

-- ============================================================================
-- AUDIT LOG TABLE (tracks sensitive operations)
-- ============================================================================

create table if not exists public.audit_log (
  id uuid primary key default uuid_generate_v4(),
  table_name text not null,
  record_id uuid,
  action text not null check (action in ('INSERT', 'UPDATE', 'DELETE')),
  old_data jsonb,
  new_data jsonb,
  performed_by uuid references auth.users (id) on delete set null,
  performed_by_email text,
  performed_at timestamp with time zone default timezone('utc'::text, now())
);

create index if not exists audit_log_table_idx on public.audit_log (table_name, performed_at desc);
create index if not exists audit_log_performed_at_idx on public.audit_log (performed_at);

comment on table public.audit_log is
  'Audit trail for sensitive operations (admin-only view). Rows older than 6 months are deleted by purge_audit_log_batch.';

alter table public.audit_log enable row level security;

-- Only admins can view audit logs
drop policy if exists "audit_log_select_admin" on public.audit_log;
create policy "audit_log_select_admin" on public.audit_log
  for select
  to authenticated
  using ((select public.is_admin()));

-- No direct inserts/updates/deletes - only via triggers
drop policy if exists "audit_log_no_direct_write" on public.audit_log;
create policy "audit_log_no_direct_write" on public.audit_log
  for all
  to authenticated
  using (false)
  with check (false);

-- ============================================================================
-- CLIENT ERRORS (AppError.report, 20261030102202_client_errors)
-- ============================================================================

create table if not exists public.client_errors (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default timezone('utc'::text, now()),
  occurred_at timestamptz,
  user_id uuid default auth.uid() references auth.users (id) on delete set null,
  user_email text,
  role text,
  page text,
  message text not null,
  code text,
  name text,
  stack text,
  context jsonb,
  app_version text,
  app_env text,
  user_agent text
);

create index if not exists client_errors_created_at_idx on public.client_errors (created_at desc);
create index if not exists client_errors_user_created_idx on public.client_errors (user_id, created_at desc);

comment on table public.client_errors is
  'Browser errors sent by AppError.report. Insert: any login (user, email, role set by client_errors_before_insert). Select: admin. Rows older than 90 days are deleted on insert.';

alter table public.client_errors enable row level security;

revoke all on table public.client_errors from anon, authenticated;
grant select, insert on table public.client_errors to authenticated;

drop policy if exists "client_errors_insert_own" on public.client_errors;
create policy "client_errors_insert_own" on public.client_errors
  for insert
  to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "client_errors_select_admin" on public.client_errors;
create policy "client_errors_select_admin" on public.client_errors
  for select
  to authenticated
  using ((select public.is_admin()));

create or replace function public.client_errors_before_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.id := gen_random_uuid();
  new.created_at := timezone('utc'::text, now());
  new.user_id := auth.uid();
  new.user_email := nullif(auth.jwt() ->> 'email', '');
  new.role := public.get_user_role();
  new.page := left(new.page, 200);
  new.message := left(coalesce(nullif(new.message, ''), '(no message)'), 2000);
  new.code := left(new.code, 100);
  new.name := left(new.name, 100);
  new.stack := left(new.stack, 4000);
  new.app_version := left(new.app_version, 100);
  new.app_env := left(new.app_env, 20);
  new.user_agent := left(new.user_agent, 400);
  if new.context is not null and octet_length(new.context::text) > 4000 then
    new.context := jsonb_build_object('truncated', left(new.context::text, 4000));
  end if;
  if new.occurred_at is null or new.occurred_at > new.created_at + interval '5 minutes' then
    new.occurred_at := new.created_at;
  end if;

  if (select count(*) from public.client_errors
      where user_id is not distinct from new.user_id
        and created_at > new.created_at - interval '1 minute') >= 30 then
    return null;
  end if;

  delete from public.client_errors where created_at < new.created_at - interval '90 days';
  return new;
end;
$$;

comment on function public.client_errors_before_insert() is
  'Trigger: stamps user, email and role from the session, trims text, drops rows past 30 per user per minute, deletes rows older than 90 days.';

revoke execute on function public.client_errors_before_insert() from public, anon;

drop trigger if exists client_errors_before_insert on public.client_errors;
create trigger client_errors_before_insert
  before insert on public.client_errors
  for each row execute function public.client_errors_before_insert();

-- Staging sets key 'audit' to 'off'. No row means audit stays on (production).
create table if not exists public.runtime_flags (
  key text primary key,
  value text not null
);

comment on table public.runtime_flags is
  'Switches read by security-definer functions. Production has no audit row (logging stays on). Staging sets audit=off so the playground stores no audit_log rows.';

alter table public.runtime_flags enable row level security;

revoke all on table public.runtime_flags from public, anon, authenticated;

-- ============================================================================
-- SECURE ADMIN FUNCTIONS (Server-side enforcement for critical operations)
-- ============================================================================

-- Secure function to add/update app user (admin-only, server-side validation)
create or replace function public.upsert_staff(
  p_email text,
  p_role text,
  p_display_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
  v_auth_id uuid;
begin
  if not public.is_admin() then
    if coalesce(current_setting('app.allow_first_admin', true), '') is distinct from 'on'
       or exists (select 1 from public.users where role = 'admin')
       or lower(trim(p_email)) <> lower(trim(coalesce(auth.jwt() ->> 'email', '')))
       or p_role <> 'admin' then
      raise exception 'Access denied: Admin role required';
    end if;
  end if;
  if p_role not in ('admin', 'supervisor') then
    raise exception 'Invalid role: must be admin or supervisor';
  end if;
  if p_email is null or trim(p_email) = '' then
    raise exception 'Email is required';
  end if;

  select a.id
  into v_auth_id
  from auth.users a
  where lower(trim(a.email)) = lower(trim(p_email))
  limit 1;

  if v_auth_id is null then
    raise exception 'Create this login in Supabase Authentication first';
  end if;

  insert into public.users (email, role, display_name, auth_user_id)
  values (lower(trim(p_email)), p_role, nullif(trim(p_display_name), ''), v_auth_id)
  on conflict (email) do update set
    role = excluded.role,
    display_name = excluded.display_name,
    auth_user_id = excluded.auth_user_id
  returning jsonb_build_object(
    'id', id,
    'email', email,
    'role', role,
    'display_name', display_name,
    'auth_user_id', auth_user_id
  ) into v_result;
  return v_result;
end;
$$;


-- Secure function to delete app user and Supabase Auth account (admin-only)
create or replace function public.delete_staff(p_email text)
returns boolean
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_email text := lower(trim(p_email));
  v_auth_id uuid;
  v_app_deleted boolean := false;
begin
  if not public.is_admin() then
    raise exception 'Access denied: Admin role required';
  end if;
  if v_email = lower(trim(auth.jwt() ->> 'email')) then
    raise exception 'Cannot delete your own account';
  end if;

  select id into v_auth_id
  from auth.users
  where lower(trim(email)) = v_email;

  delete from public.users where email = v_email;
  v_app_deleted := found;

  if v_auth_id is not null then
    delete from auth.users where id = v_auth_id;
  end if;

  return v_app_deleted or v_auth_id is not null;
end;
$$;

comment on function public.delete_staff(text) is 'Securely delete app user and Supabase Auth account with server-side admin validation.';

-- Function to validate user has access to a specific page/feature
-- Can be called from client to verify access before showing sensitive data
create or replace function public.check_page_access(p_page text)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_role text;
  v_allowed boolean;
begin
  v_role := public.get_user_role();
  
  -- Define page access rules
  v_allowed := case p_page
    when 'settings' then v_role = 'admin'
    when 'staff' then v_role = 'admin'
    when 'analysis' then v_role = 'admin'
    when 'reports' then v_role = 'admin'
    when 'dashboard' then v_role in ('admin', 'supervisor')
    when 'dsr' then v_role in ('admin', 'supervisor')
    when 'day-closing' then v_role in ('admin', 'supervisor')
    when 'expenses' then v_role in ('admin', 'supervisor')
    when 'credit-overdue' then v_role in ('admin', 'supervisor')
    when 'credit' then v_role in ('admin', 'supervisor')
    when 'sales-daily' then v_role in ('admin', 'supervisor')
    when 'attendance' then v_role in ('admin', 'supervisor')
    when 'salary' then v_role in ('admin', 'supervisor')
    when 'billing' then v_role in ('admin', 'supervisor')
    when 'invoices' then v_role in ('admin', 'supervisor')
    when 'letterhead' then v_role in ('admin', 'supervisor')
    when 'reminders' then v_role in ('admin', 'supervisor')
    when 'e20-register' then v_role in ('admin', 'supervisor')
    else false
  end;

  return jsonb_build_object(
    'allowed', v_allowed,
    'role', v_role,
    'page', p_page
  );
end;
$$;

comment on function public.check_page_access(text) is 'Server-side page access validation. Returns allowed status and user role.';

create or replace function public.get_page_session(p_page text default null)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_user record;
  v_access jsonb;
begin
  select u.role, nullif(trim(u.display_name), '') as display_name, nullif(trim(u.avatar_url), '') as avatar_url
  into v_user
  from public.users u
  where u.auth_user_id = auth.uid()
  limit 1;

  if p_page is not null then
    v_access := public.check_page_access(p_page);
  end if;

  return jsonb_build_object(
    'role', v_user.role,
    'display_name', v_user.display_name,
    'avatar_url', v_user.avatar_url,
    'page', p_page,
    'allowed', case when p_page is null then null else coalesce((v_access->>'allowed')::boolean, false) end
  );
end;
$$;

comment on function public.get_page_session(text) is
  'Page start: role, display_name and avatar_url from public.users for auth.uid(), and check_page_access(p_page).allowed. UX and defense-in-depth only; RLS and RPC guards enforce access.';

-- ============================================================================
-- DSR TABLES: Separate tables for petrol (MS) and diesel (HSD) meter readings
-- ============================================================================
-- Filled by Meter Reading form: nozzle readings, total_sales, testing, dip_reading, stock (L), receipts, rates.
-- Used by: day-closing (sales), P&L (buying price, receipts), dashboard (net sale, stock fallback), analysis.
-- See also: dsr_stock for optional stock-reconciliation fields (dip_stock, variation).

-- PETROL (MS) meter readings
create table if not exists public.dsr_petrol (
  id uuid primary key default uuid_generate_v4(),
  date date not null,
  tank_capacity text not null default '15KL',
  opening_pump1_nozzle1 numeric(14,2) not null default 0,
  opening_pump1_nozzle2 numeric(14,2) not null default 0,
  opening_pump2_nozzle1 numeric(14,2) not null default 0,
  opening_pump2_nozzle2 numeric(14,2) not null default 0,
  closing_pump1_nozzle1 numeric(14,2) not null default 0,
  closing_pump1_nozzle2 numeric(14,2) not null default 0,
  closing_pump2_nozzle1 numeric(14,2) not null default 0,
  closing_pump2_nozzle2 numeric(14,2) not null default 0,
  sales_pump1 numeric(14,2) not null default 0,
  sales_pump2 numeric(14,2) not null default 0,
  total_sales numeric(14,2) not null default 0,
  testing numeric(14,2) not null default 0,
  dip_reading numeric(14,2) not null default 0,
  stock numeric(14,2) not null default 0,
  receipts numeric(14,2) not null default 0,
  petrol_rate numeric(10,2),
  diesel_rate numeric(10,2),
  buying_price_per_litre numeric(12, 5),
  remarks text,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamp with time zone default timezone('utc'::text, now()),
  supplier_invoice_no text,
  supplier_gstin text,
  invoice_document_id uuid,
  purchase_delivery_per_kl numeric(12, 4),
  purchase_lfr_per_kl numeric(12, 4),
  purchase_delivery_total numeric(14, 2),
  purchase_delivery_qty_kl numeric(12, 4),
  purchase_lfr_total numeric(14, 2),
  purchase_lfr_qty_kl numeric(12, 4),
  constraint dsr_petrol_date_unique unique (date)
);

comment on table public.dsr_petrol is 'Petrol (MS) meter readings. One row per day per tank. Replaces dsr rows where product=petrol.';
comment on constraint dsr_petrol_date_unique on public.dsr_petrol is
  'One MS meter row per business date (prevents day-closing / stock double-count).';
comment on column public.dsr_petrol.buying_price_per_litre is
  'Pre-VAT fuel cost per litre. Not granted to authenticated; update_dsr_buying_price (admin) writes it.';
comment on column public.dsr_petrol.supplier_invoice_no is
  'BPCL / supplier invoice number for this receipt day (GST purchase register).';
comment on column public.dsr_petrol.supplier_gstin is
  'Supplier GSTIN for this receipt (defaults from Settings when blank).';
comment on column public.dsr_petrol.invoice_document_id is
  'Optional link to vault purchase PDF (invoice_documents) for this receipt day.';
comment on column public.dsr_petrol.purchase_delivery_per_kl is
  'Delivery ₹/KL from invoice (DLY total ÷ KL). Used in landed cost; null treated as 0 until entered on Purchase cost.';
comment on column public.dsr_petrol.purchase_delivery_qty_kl is
  'KL used with delivery total to derive purchase_delivery_per_kl.';
comment on column public.dsr_petrol.purchase_delivery_total is
  'Invoice DLY/TAXABLE CHARGE total ₹ (audit / re-edit).';
comment on column public.dsr_petrol.purchase_lfr_per_kl is
  'LFR ₹/KL incl. GST from LFR invoice. Null treated as 0 until entered on Purchase cost.';
comment on column public.dsr_petrol.purchase_lfr_qty_kl is
  'Total KL on the LFR invoice (e.g. MS+HSD).';
comment on column public.dsr_petrol.purchase_lfr_total is
  'LFR invoice taxable ₹ (usually shared across MS+HSD on the load).';

alter table public.dsr_petrol enable row level security;

drop policy if exists "dsr_petrol_select_authenticated" on public.dsr_petrol;
create policy "dsr_petrol_select_authenticated" on public.dsr_petrol
  for select to authenticated using ((select public.is_supervisor_or_admin()));

drop policy if exists "dsr_petrol_delete_admin" on public.dsr_petrol;
create policy "dsr_petrol_delete_admin" on public.dsr_petrol
  for delete to authenticated using ((select public.is_admin()));

-- DIESEL (HSD) meter readings
create table if not exists public.dsr_diesel (
  id uuid primary key default uuid_generate_v4(),
  date date not null,
  tank_capacity text not null default '20KL',
  opening_pump1_nozzle1 numeric(14,2) not null default 0,
  opening_pump1_nozzle2 numeric(14,2) not null default 0,
  opening_pump2_nozzle1 numeric(14,2) not null default 0,
  opening_pump2_nozzle2 numeric(14,2) not null default 0,
  closing_pump1_nozzle1 numeric(14,2) not null default 0,
  closing_pump1_nozzle2 numeric(14,2) not null default 0,
  closing_pump2_nozzle1 numeric(14,2) not null default 0,
  closing_pump2_nozzle2 numeric(14,2) not null default 0,
  sales_pump1 numeric(14,2) not null default 0,
  sales_pump2 numeric(14,2) not null default 0,
  total_sales numeric(14,2) not null default 0,
  testing numeric(14,2) not null default 0,
  dip_reading numeric(14,2) not null default 0,
  stock numeric(14,2) not null default 0,
  receipts numeric(14,2) not null default 0,
  petrol_rate numeric(10,2),
  diesel_rate numeric(10,2),
  buying_price_per_litre numeric(12, 5),
  remarks text,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamp with time zone default timezone('utc'::text, now()),
  supplier_invoice_no text,
  supplier_gstin text,
  invoice_document_id uuid,
  purchase_delivery_per_kl numeric(12, 4),
  purchase_lfr_per_kl numeric(12, 4),
  purchase_delivery_total numeric(14, 2),
  purchase_delivery_qty_kl numeric(12, 4),
  purchase_lfr_total numeric(14, 2),
  purchase_lfr_qty_kl numeric(12, 4),
  constraint dsr_diesel_date_unique unique (date)
);

create index if not exists dsr_petrol_receipts_buying_idx
  on public.dsr_petrol (date desc)
  where receipts > 0 and buying_price_per_litre is not null;

create index if not exists dsr_diesel_receipts_buying_idx
  on public.dsr_diesel (date desc)
  where receipts > 0 and buying_price_per_litre is not null;

create index if not exists dsr_petrol_missing_buying_idx
  on public.dsr_petrol (date desc)
  where receipts > 0
    and (buying_price_per_litre is null or buying_price_per_litre <= 0);

comment on index public.dsr_petrol_missing_buying_idx is
  'Partial index for Purchase cost / P&L todo: petrol receipts missing buying price.';

create index if not exists dsr_diesel_missing_buying_idx
  on public.dsr_diesel (date desc)
  where receipts > 0
    and (buying_price_per_litre is null or buying_price_per_litre <= 0);

comment on index public.dsr_diesel_missing_buying_idx is
  'Partial index for Purchase cost / P&L todo: diesel receipts missing buying price.';

create index if not exists dsr_petrol_invoice_document_idx
  on public.dsr_petrol (invoice_document_id)
  where invoice_document_id is not null;

create index if not exists dsr_diesel_invoice_document_idx
  on public.dsr_diesel (invoice_document_id)
  where invoice_document_id is not null;

comment on table public.dsr_diesel is 'Diesel (HSD) meter readings. One row per day per tank. Replaces dsr rows where product=diesel.';
comment on constraint dsr_diesel_date_unique on public.dsr_diesel is
  'One HSD meter row per business date (prevents day-closing / stock double-count).';
comment on column public.dsr_diesel.buying_price_per_litre is
  'Pre-VAT fuel cost per litre. Not granted to authenticated; update_dsr_buying_price (admin) writes it.';
comment on column public.dsr_diesel.supplier_invoice_no is
  'BPCL / supplier invoice number for this receipt day (GST purchase register).';
comment on column public.dsr_diesel.supplier_gstin is
  'Supplier GSTIN for this receipt (defaults from Settings when blank).';
comment on column public.dsr_diesel.invoice_document_id is
  'Optional link to vault purchase PDF (invoice_documents) for this receipt day.';
comment on column public.dsr_diesel.purchase_delivery_per_kl is
  'Delivery ₹/KL from invoice (DLY total ÷ KL). Used in landed cost; null treated as 0 until entered on Purchase cost.';
comment on column public.dsr_diesel.purchase_delivery_qty_kl is
  'KL used with delivery total to derive purchase_delivery_per_kl.';
comment on column public.dsr_diesel.purchase_delivery_total is
  'Invoice DLY/TAXABLE CHARGE total ₹ (audit / re-edit).';
comment on column public.dsr_diesel.purchase_lfr_per_kl is
  'LFR ₹/KL incl. GST from LFR invoice. Null treated as 0 until entered on Purchase cost.';
comment on column public.dsr_diesel.purchase_lfr_qty_kl is
  'Total KL on the LFR invoice (e.g. MS+HSD).';
comment on column public.dsr_diesel.purchase_lfr_total is
  'LFR invoice taxable ₹ (usually shared across MS+HSD on the load).';

alter table public.dsr_diesel enable row level security;

drop policy if exists "dsr_diesel_select_authenticated" on public.dsr_diesel;
create policy "dsr_diesel_select_authenticated" on public.dsr_diesel
  for select to authenticated using ((select public.is_supervisor_or_admin()));

drop policy if exists "dsr_diesel_delete_admin" on public.dsr_diesel;
create policy "dsr_diesel_delete_admin" on public.dsr_diesel
  for delete to authenticated using ((select public.is_admin()));

-- buying_price_per_litre stays admin-only. Table-level select would include it.
revoke select, insert, update on table public.dsr_petrol from public, anon, authenticated;
revoke select, insert, update on table public.dsr_diesel from public, anon, authenticated;

grant select, insert, update (
  id,
  date,
  tank_capacity,
  opening_pump1_nozzle1,
  opening_pump1_nozzle2,
  opening_pump2_nozzle1,
  opening_pump2_nozzle2,
  closing_pump1_nozzle1,
  closing_pump1_nozzle2,
  closing_pump2_nozzle1,
  closing_pump2_nozzle2,
  sales_pump1,
  sales_pump2,
  total_sales,
  testing,
  dip_reading,
  stock,
  receipts,
  petrol_rate,
  diesel_rate,
  remarks,
  created_by,
  created_at,
  supplier_invoice_no,
  supplier_gstin,
  invoice_document_id,
  purchase_delivery_per_kl,
  purchase_lfr_per_kl,
  purchase_delivery_total,
  purchase_delivery_qty_kl,
  purchase_lfr_total,
  purchase_lfr_qty_kl
) on table public.dsr_petrol to authenticated;

grant select, insert, update (
  id,
  date,
  tank_capacity,
  opening_pump1_nozzle1,
  opening_pump1_nozzle2,
  opening_pump2_nozzle1,
  opening_pump2_nozzle2,
  closing_pump1_nozzle1,
  closing_pump1_nozzle2,
  closing_pump2_nozzle1,
  closing_pump2_nozzle2,
  sales_pump1,
  sales_pump2,
  total_sales,
  testing,
  dip_reading,
  stock,
  receipts,
  petrol_rate,
  diesel_rate,
  remarks,
  created_by,
  created_at,
  supplier_invoice_no,
  supplier_gstin,
  invoice_document_id,
  purchase_delivery_per_kl,
  purchase_lfr_per_kl,
  purchase_delivery_total,
  purchase_delivery_qty_kl,
  purchase_lfr_total,
  purchase_lfr_qty_kl
) on table public.dsr_diesel to authenticated;

-- Daily meter rows: closing >= opening, non-negative values, testing <= total sales.
create or replace function public.dsr_validate_meter_row()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new jsonb;
  v_old jsonb;
  v_label text := case when tg_table_name = 'dsr_petrol' then 'MS' else 'HSD' end;
  v_product text := case when tg_table_name = 'dsr_petrol' then 'petrol' else 'diesel' end;
  v_open numeric;
  v_close numeric;
  v_key text;
  v_pump int;
  v_nozzle int;
  v_sales1 numeric := 0;
  v_sales2 numeric := 0;
  v_prev_o1 numeric;
  v_prev_o2 numeric;
  v_prev_o3 numeric;
  v_prev_o4 numeric;
  v_prev_rate numeric;
  v_rate numeric;
  v_expected numeric;
  v_rate_text text;
  v_meters_changed boolean := tg_op = 'INSERT';
  v_rate_changed boolean := tg_op = 'INSERT';
  v_keys constant text[] := array[
    'opening_pump1_nozzle1', 'opening_pump1_nozzle2', 'opening_pump2_nozzle1', 'opening_pump2_nozzle2',
    'closing_pump1_nozzle1', 'closing_pump1_nozzle2', 'closing_pump2_nozzle1', 'closing_pump2_nozzle2',
    'sales_pump1', 'sales_pump2', 'total_sales', 'testing', 'stock', 'receipts'
  ];
begin
  if tg_op = 'DELETE' then
    perform public.raise_if_day_closing_certified(old.date);
    return old;
  end if;

  v_new := to_jsonb(new);
  perform public.raise_if_day_closing_certified(new.date);
  if tg_op = 'UPDATE' and old.date is distinct from new.date then
    perform public.raise_if_day_closing_certified(old.date);
  end if;

  if tg_op = 'UPDATE' then
    v_old := to_jsonb(old);
    v_meters_changed := exists (select 1 from unnest(v_keys) k where v_new->k is distinct from v_old->k);
    if tg_table_name = 'dsr_petrol' then
      v_rate_changed := new.petrol_rate is distinct from old.petrol_rate;
    else
      v_rate_changed := new.diesel_rate is distinct from old.diesel_rate;
    end if;
    if not v_meters_changed and not v_rate_changed then
      return new;
    end if;
  end if;

  if v_meters_changed then
    for v_pump in 1..2 loop
      for v_nozzle in 1..2 loop
        v_open := (v_new->>format('opening_pump%s_nozzle%s', v_pump, v_nozzle))::numeric;
        v_close := (v_new->>format('closing_pump%s_nozzle%s', v_pump, v_nozzle))::numeric;
        if v_open < 0 or v_close < 0 then
          raise exception using errcode = 'check_violation',
            message = format('%s meter readings must be >= 0 (Pump %s · Nozzle %s).', v_label, v_pump, v_nozzle);
        end if;
        if v_close < v_open then
          raise exception using errcode = 'check_violation',
            message = format('%s closing must be >= opening for Pump %s · Nozzle %s.', v_label, v_pump, v_nozzle);
        end if;
      end loop;
    end loop;

    v_sales1 :=
      ((v_new->>'closing_pump1_nozzle1')::numeric - (v_new->>'opening_pump1_nozzle1')::numeric)
      + ((v_new->>'closing_pump1_nozzle2')::numeric - (v_new->>'opening_pump1_nozzle2')::numeric);
    v_sales2 :=
      ((v_new->>'closing_pump2_nozzle1')::numeric - (v_new->>'opening_pump2_nozzle1')::numeric)
      + ((v_new->>'closing_pump2_nozzle2')::numeric - (v_new->>'opening_pump2_nozzle2')::numeric);
    new.sales_pump1 := v_sales1;
    new.sales_pump2 := v_sales2;
    new.total_sales := v_sales1 + v_sales2;

    foreach v_key in array array['sales_pump1', 'sales_pump2', 'total_sales', 'testing', 'stock', 'receipts'] loop
      if (to_jsonb(new)->>v_key)::numeric < 0 then
        raise exception using errcode = 'check_violation',
          message = format('%s %s cannot be negative.', v_label, replace(v_key, '_', ' '));
      end if;
    end loop;

    if new.testing > new.total_sales then
      raise exception using errcode = 'check_violation',
        message = format('%s testing cannot exceed total sales.', v_label);
    end if;

    if tg_table_name = 'dsr_petrol' then
      select p.closing_pump1_nozzle1, p.closing_pump1_nozzle2, p.closing_pump2_nozzle1, p.closing_pump2_nozzle2
      into v_prev_o1, v_prev_o2, v_prev_o3, v_prev_o4
      from public.dsr_petrol p
      where p.date < new.date
      order by p.date desc
      limit 1;
    else
      select d.closing_pump1_nozzle1, d.closing_pump1_nozzle2, d.closing_pump2_nozzle1, d.closing_pump2_nozzle2
      into v_prev_o1, v_prev_o2, v_prev_o3, v_prev_o4
      from public.dsr_diesel d
      where d.date < new.date
      order by d.date desc
      limit 1;
    end if;

    if found and not public.is_admin() and (
      abs(new.opening_pump1_nozzle1 - v_prev_o1) > 0.001
      or abs(new.opening_pump1_nozzle2 - v_prev_o2) > 0.001
      or abs(new.opening_pump2_nozzle1 - v_prev_o3) > 0.001
      or abs(new.opening_pump2_nozzle2 - v_prev_o4) > 0.001
    ) then
      raise exception using errcode = 'check_violation',
        message = format('%s opening must match the previous closing. An admin can record a meter rollover.', v_label);
    end if;
  end if;

  if v_rate_changed or v_meters_changed then
    if tg_table_name = 'dsr_petrol' then
      v_rate := new.petrol_rate;
      select p.petrol_rate into v_prev_rate
      from public.dsr_petrol p
      where p.date < new.date and p.petrol_rate is not null
      order by p.date desc
      limit 1;
    else
      v_rate := new.diesel_rate;
      select d.diesel_rate into v_prev_rate
      from public.dsr_diesel d
      where d.date < new.date and d.diesel_rate is not null
      order by d.date desc
      limit 1;
    end if;

    select s.config #>> array['rates', v_product] into v_rate_text
    from public.pump_settings s
    where s.id = 1;
    if v_rate_text ~ '^[0-9]+(\.[0-9]+)?$' then
      v_expected := v_rate_text::numeric;
    else
      v_expected := v_prev_rate;
    end if;

    if v_rate_changed and coalesce(v_rate, 0) <= 0 then
      raise exception using errcode = 'check_violation',
        message = format('%s selling rate is required.', v_label);
    end if;
    if coalesce(v_rate, 0) > 0 and v_expected is not null and abs(v_rate - v_expected) > 0.009 and not public.is_admin() then
      raise exception using errcode = 'check_violation',
        message = format('%s rate must match the configured price (%s). An admin can change the price.', v_label, v_expected);
    end if;
  end if;

  return new;
end;
$$;

comment on function public.dsr_validate_meter_row() is
  'Trigger: reject a certified day, calculate nozzle sales, require opening to match the previous closing unless an admin records a rollover, and require the selling rate to match the configured price unless an admin changes it.';

revoke all on function public.dsr_validate_meter_row() from public, anon;
grant execute on function public.dsr_validate_meter_row() to authenticated;

drop trigger if exists dsr_petrol_validate_meters on public.dsr_petrol;
create trigger dsr_petrol_validate_meters
  before insert or update or delete on public.dsr_petrol
  for each row execute function public.dsr_validate_meter_row();

drop trigger if exists dsr_diesel_validate_meters on public.dsr_diesel;
create trigger dsr_diesel_validate_meters
  before insert or update or delete on public.dsr_diesel
  for each row execute function public.dsr_validate_meter_row();

-- Staff union. Does not mention buying_price_per_litre (security invoker).
drop view if exists public.dsr;
create view public.dsr
with (security_invoker = true) as
  select id, date, 'petrol'::text as product, tank_capacity,
    opening_pump1_nozzle1, opening_pump1_nozzle2,
    opening_pump2_nozzle1, opening_pump2_nozzle2,
    closing_pump1_nozzle1, closing_pump1_nozzle2,
    closing_pump2_nozzle1, closing_pump2_nozzle2,
    sales_pump1, sales_pump2, total_sales, testing,
    dip_reading, stock, receipts,
    petrol_rate, diesel_rate,
    supplier_invoice_no, supplier_gstin, invoice_document_id,
    remarks, created_by, created_at,
    purchase_delivery_per_kl, purchase_lfr_per_kl,
    purchase_delivery_total, purchase_delivery_qty_kl,
    purchase_lfr_total, purchase_lfr_qty_kl
  from public.dsr_petrol
  union all
  select id, date, 'diesel'::text as product, tank_capacity,
    opening_pump1_nozzle1, opening_pump1_nozzle2,
    opening_pump2_nozzle1, opening_pump2_nozzle2,
    closing_pump1_nozzle1, closing_pump1_nozzle2,
    closing_pump2_nozzle1, closing_pump2_nozzle2,
    sales_pump1, sales_pump2, total_sales, testing,
    dip_reading, stock, receipts,
    petrol_rate, diesel_rate,
    supplier_invoice_no, supplier_gstin, invoice_document_id,
    remarks, created_by, created_at,
    purchase_delivery_per_kl, purchase_lfr_per_kl,
    purchase_delivery_total, purchase_delivery_qty_kl,
    purchase_lfr_total, purchase_lfr_qty_kl
  from public.dsr_diesel;

comment on view public.dsr is
  'Staff union of dsr_petrol and dsr_diesel. One row per product per date (unique date constraint). Does not include buying_price_per_litre.';

grant select on public.dsr to authenticated;

create view public.dsr_cost
with (security_invoker = false, security_barrier = true) as
select *
from (
  select id, date, 'petrol'::text as product, tank_capacity,
    opening_pump1_nozzle1, opening_pump1_nozzle2,
    opening_pump2_nozzle1, opening_pump2_nozzle2,
    closing_pump1_nozzle1, closing_pump1_nozzle2,
    closing_pump2_nozzle1, closing_pump2_nozzle2,
    sales_pump1, sales_pump2, total_sales, testing,
    dip_reading, stock, receipts,
    petrol_rate, diesel_rate, buying_price_per_litre,
    supplier_invoice_no, supplier_gstin, invoice_document_id,
    remarks, created_by, created_at,
    purchase_delivery_per_kl, purchase_lfr_per_kl,
    purchase_delivery_total, purchase_delivery_qty_kl,
    purchase_lfr_total, purchase_lfr_qty_kl
  from public.dsr_petrol
  union all
  select id, date, 'diesel'::text as product, tank_capacity,
    opening_pump1_nozzle1, opening_pump1_nozzle2,
    opening_pump2_nozzle1, opening_pump2_nozzle2,
    closing_pump1_nozzle1, closing_pump1_nozzle2,
    closing_pump2_nozzle1, closing_pump2_nozzle2,
    sales_pump1, sales_pump2, total_sales, testing,
    dip_reading, stock, receipts,
    petrol_rate, diesel_rate, buying_price_per_litre,
    supplier_invoice_no, supplier_gstin, invoice_document_id,
    remarks, created_by, created_at,
    purchase_delivery_per_kl, purchase_lfr_per_kl,
    purchase_delivery_total, purchase_delivery_qty_kl,
    purchase_lfr_total, purchase_lfr_qty_kl
  from public.dsr_diesel
) rows
where (select public.is_admin());

comment on view public.dsr_cost is
  'Admin-only DSR union, including buying_price_per_litre. Supervisors get no rows.';

revoke all on public.dsr_cost from public, anon;
grant select on public.dsr_cost to authenticated;


-- ============================================================================
-- DSR STOCK: computed stock reconciliation view (derived from dsr_petrol/dsr_diesel)
-- ============================================================================
-- All stock values are derived on-the-fly: opening_stock = previous day's
-- dip_stock (LAG window), closing_stock = total_stock - net_sale, etc.
-- No separate tables needed; always consistent with meter readings.
-- At ~730 rows/year the window function is trivial.

-- Subqueries list columns explicitly (as migrations expanded `*` before purchase_* columns existed).
create or replace view public.dsr_stock
with (security_invoker = true) as
with base as (
  select
    date,
    'petrol'::text as product,
    (
      case
        when public.dsr_meter_row_is_complete(petrol_rate, dip_reading, stock, receipts)
          then stock
        else null
      end
    )::numeric(14,2) as dip_stock,
    receipts,
    total_sales as sale_from_meter,
    testing,
    greatest(total_sales - testing, 0) as net_sale,
    remarks as remark,
    created_by,
    created_at
  from (
    select distinct on (date)
      id, date, tank_capacity, opening_pump1_nozzle1, opening_pump1_nozzle2,
      opening_pump2_nozzle1, opening_pump2_nozzle2, closing_pump1_nozzle1,
      closing_pump1_nozzle2, closing_pump2_nozzle1, closing_pump2_nozzle2,
      sales_pump1, sales_pump2, total_sales, testing, dip_reading, stock,
      receipts, petrol_rate, diesel_rate, remarks,
      created_by, created_at, supplier_invoice_no, supplier_gstin,
      invoice_document_id
    from public.dsr_petrol
    order by date, created_at desc nulls last, id desc
  ) p
  union all
  select
    date,
    'diesel'::text as product,
    (
      case
        when public.dsr_meter_row_is_complete(diesel_rate, dip_reading, stock, receipts)
          then stock
        else null
      end
    )::numeric(14,2) as dip_stock,
    receipts,
    total_sales as sale_from_meter,
    testing,
    greatest(total_sales - testing, 0) as net_sale,
    remarks as remark,
    created_by,
    created_at
  from (
    select distinct on (date)
      id, date, tank_capacity, opening_pump1_nozzle1, opening_pump1_nozzle2,
      opening_pump2_nozzle1, opening_pump2_nozzle2, closing_pump1_nozzle1,
      closing_pump1_nozzle2, closing_pump2_nozzle1, closing_pump2_nozzle2,
      sales_pump1, sales_pump2, total_sales, testing, dip_reading, stock,
      receipts, petrol_rate, diesel_rate, remarks,
      created_by, created_at, supplier_invoice_no, supplier_gstin,
      invoice_document_id
    from public.dsr_diesel
    order by date, created_at desc nulls last, id desc
  ) d
),
with_opening as (
  select
    b.*,
    coalesce(
      (
        select p.dip_stock
        from base p
        where p.product = b.product
          and p.date < b.date
          and p.dip_stock is not null
        order by p.date desc
        limit 1
      ),
      0
    )::numeric(14,2) as opening_stock
  from base b
)
select
  date,
  product,
  opening_stock,
  receipts,
  (opening_stock + receipts)::numeric(14,2) as total_stock,
  sale_from_meter,
  testing,
  net_sale,
  ((opening_stock + receipts) - net_sale)::numeric(14,2) as closing_stock,
  dip_stock,
  (
    case
      when dip_stock is null then null
      else (((opening_stock + receipts) - net_sale) - dip_stock)
    end
  )::numeric(14,2) as variation,
  remark,
  created_by,
  created_at
from with_opening;

comment on view public.dsr_stock is
  'Stock reconciliation. Incomplete meter stubs expose NULL dip_stock so opening lookback skips them.';


create or replace function public.get_dsr_stock_range(p_start date, p_end date)
returns table (
  date date,
  product text,
  opening_stock numeric,
  receipts numeric,
  total_stock numeric,
  sale_from_meter numeric,
  testing numeric,
  net_sale numeric,
  closing_stock numeric,
  dip_stock numeric,
  variation numeric,
  remark text,
  created_by uuid,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.require_staff_access();
  return query
  with bounds as (
    select (p_start - interval '1 day')::date as lookback_start
  ),
  -- Last complete dip before the lookback window, so the first day of any range opens on the
  -- last real dip even when the day before it is missing or unfinished (it used to open on 0).
  seed as (
    select 'petrol'::text as product,
      (select p.stock from public.dsr_petrol p, bounds b
       where p.date < b.lookback_start
         and public.dsr_meter_row_is_complete(p.petrol_rate, p.dip_reading, p.stock, p.receipts)
       order by p.date desc limit 1)::numeric(14,2) as dip_stock
    union all
    select 'diesel'::text,
      (select p.stock from public.dsr_diesel p, bounds b
       where p.date < b.lookback_start
         and public.dsr_meter_row_is_complete(p.diesel_rate, p.dip_reading, p.stock, p.receipts)
       order by p.date desc limit 1)::numeric(14,2)
  ),
  base as (
    select
      d.date,
      'petrol'::text as product,
      case
        when public.dsr_meter_row_is_complete(d.petrol_rate, d.dip_reading, d.stock, d.receipts)
          then d.stock
        else null
      end::numeric(14,2) as dip_stock,
      d.receipts,
      d.total_sales as sale_from_meter,
      d.testing,
      greatest(d.total_sales - d.testing, 0) as net_sale,
      d.remarks as remark,
      d.created_by,
      d.created_at
    from (
      select distinct on (p.date) p.*
      from public.dsr_petrol p, bounds b
      where p.date >= b.lookback_start and p.date <= p_end
      order by p.date, p.created_at desc nulls last, p.id desc
    ) d
    union all
    select
      d.date,
      'diesel'::text,
      case
        when public.dsr_meter_row_is_complete(d.diesel_rate, d.dip_reading, d.stock, d.receipts)
          then d.stock
        else null
      end::numeric(14,2),
      d.receipts,
      d.total_sales,
      d.testing,
      greatest(d.total_sales - d.testing, 0),
      d.remarks,
      d.created_by,
      d.created_at
    from (
      select distinct on (p.date) p.*
      from public.dsr_diesel p, bounds b
      where p.date >= b.lookback_start and p.date <= p_end
      order by p.date, p.created_at desc nulls last, p.id desc
    ) d
  ),
  with_opening as (
    select
      b.*,
      coalesce(
        (
          select p.dip_stock
          from base p
          where p.product = b.product
            and p.date < b.date
            and p.dip_stock is not null
          order by p.date desc
          limit 1
        ),
        (select s.dip_stock from seed s where s.product = b.product),
        0
      ) as opening_stock
    from base b
  )
  select
    w.date,
    w.product,
    w.opening_stock,
    w.receipts,
    (w.opening_stock + w.receipts) as total_stock,
    w.sale_from_meter,
    w.testing,
    w.net_sale,
    ((w.opening_stock + w.receipts) - w.net_sale) as closing_stock,
    w.dip_stock,
    case
      when w.dip_stock is null then null
      else (((w.opening_stock + w.receipts) - w.net_sale) - w.dip_stock)
    end as variation,
    w.remark,
    w.created_by,
    w.created_at
  from with_opening w
  where w.date >= p_start and w.date <= p_end;
end;
$$;

comment on function public.get_dsr_stock_range(date, date) is
  'DSR stock range; incomplete stubs return NULL dip_stock; opening uses last real dip.';


-- Expense categories (user-managed; admin add/delete in Settings)
create table if not exists public.expense_categories (
  id uuid primary key default uuid_generate_v4(),
  name text not null unique,
  label text not null,
  sort_order int not null default 0,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

create index if not exists expense_categories_sort_idx on public.expense_categories (sort_order, label);

comment on table public.expense_categories is 'User-managed expense categories shown in Expenses form and Settings.';

alter table public.expense_categories enable row level security;

drop policy if exists "expense_categories_select_authenticated" on public.expense_categories;
create policy "expense_categories_select_authenticated" on public.expense_categories
  for select to authenticated using ((select public.is_supervisor_or_admin()));

drop policy if exists "expense_categories_insert_admin" on public.expense_categories;
create policy "expense_categories_insert_admin" on public.expense_categories
  for insert to authenticated with check ((select public.is_admin()));

drop policy if exists "expense_categories_update_admin" on public.expense_categories;
create policy "expense_categories_update_admin" on public.expense_categories
  for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

drop policy if exists "expense_categories_delete_admin" on public.expense_categories;
create policy "expense_categories_delete_admin" on public.expense_categories
  for delete to authenticated using ((select public.is_admin()));

-- ============================================================================
-- BILLING: Products, Invoices, Invoice Items
-- Generalized billing for lube sales, accessories, and any product sales
-- ============================================================================

-- Products master table
create table if not exists public.products (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  hsn_code text,
  unit text not null default 'Pcs',
  default_rate numeric(12,2) not null default 0,
  gst_percent numeric(5,2) not null default 18,
  is_active boolean not null default true,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create index if not exists products_active_idx on public.products (is_active, name);

comment on table public.products is 'Product master for billing — lubricants, accessories, etc.';

alter table public.products enable row level security;

drop policy if exists "products_select_authenticated" on public.products;
create policy "products_select_authenticated" on public.products
  for select to authenticated using ((select public.is_supervisor_or_admin()));

drop policy if exists "products_insert_admin" on public.products;
create policy "products_insert_admin" on public.products
  for insert to authenticated with check ((select public.is_admin()));

drop policy if exists "products_update_admin" on public.products;
create policy "products_update_admin" on public.products
  for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

drop policy if exists "products_delete_admin" on public.products;
create policy "products_delete_admin" on public.products
  for delete to authenticated using ((select public.is_admin()));


-- Invoice number sequence
create sequence if not exists public.invoice_number_seq start with 1 increment by 1;

-- Invoices table
create table if not exists public.invoices (
  id uuid primary key default uuid_generate_v4(),
  invoice_number text not null unique,
  invoice_date date not null default public.meter_station_today(),
  invoice_type text not null default 'CASH' check (invoice_type in ('CASH', 'CREDIT')),
  party_name text not null default 'Cash A/c',
  party_address text,
  party_gstin text,
  vehicle_no text,
  mobile text,
  km_reading text,
  subtotal numeric(12,2) not null default 0,
  discount numeric(12,2) not null default 0,
  round_off numeric(12,2) not null default 0,
  total_amount numeric(12,2) not null default 0,
  cgst_total numeric(12,2) not null default 0,
  sgst_total numeric(12,2) not null default 0,
  igst_total numeric(12,2) not null default 0,
  non_gst_total numeric(12,2) not null default 0,
  nil_rate_total numeric(12,2) not null default 0,
  notes text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  drive_file_id text,
  drive_folder_id text,
  drive_web_view_link text,
  drive_file_name text
);

create index if not exists invoices_date_idx on public.invoices (invoice_date desc);
create index if not exists invoices_party_idx on public.invoices (party_name);
create index if not exists invoices_number_idx on public.invoices (invoice_number);
create index if not exists invoices_list_order_idx on public.invoices (invoice_date desc, created_at desc);

comment on table public.invoices is 'Sales invoices / cash memos for products (lubricants, accessories, etc).';
comment on column public.invoices.drive_file_id is
  'Google Drive file ID for the generated sales invoice document.';
comment on column public.invoices.drive_web_view_link is
  'Google Drive view link for the archived sales invoice.';

alter table public.invoices enable row level security;

drop policy if exists "invoices_select_authenticated" on public.invoices;
create policy "invoices_select_authenticated" on public.invoices
  for select to authenticated using ((select public.is_supervisor_or_admin()));

drop policy if exists "invoices_insert_own" on public.invoices;
create policy "invoices_insert_own" on public.invoices
  for insert to authenticated with check (false);

drop policy if exists "invoices_update_by_role" on public.invoices;
create policy "invoices_update_by_role" on public.invoices
  for update to authenticated using (false) with check (false);

drop policy if exists "invoices_delete_admin" on public.invoices;
create policy "invoices_delete_admin" on public.invoices
  for delete to authenticated using ((select public.is_admin()));


-- Typed letterhead history (blank stationery is not stored)
create table if not exists public.letterhead_letters (
  id uuid primary key default uuid_generate_v4(),
  letter_date date not null default public.meter_station_today(),
  subject text not null default '',
  body text not null default '',
  export_type text not null default 'print'
    check (export_type in ('print', 'word', 'save')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default timezone('utc'::text, now()),
  include_sign boolean not null default true,
  drive_file_id text,
  drive_folder_id text,
  drive_web_view_link text,
  drive_file_name text,
  mime_type text,
  constraint letterhead_letters_has_content check (
    length(trim(subject)) > 0 or length(trim(body)) > 0
  )
);

create index if not exists letterhead_letters_date_idx
  on public.letterhead_letters (letter_date desc, created_at desc);

create index if not exists letterhead_letters_created_at_idx
  on public.letterhead_letters (created_at desc);

comment on table public.letterhead_letters is
  'Index of official letters. The PDF lives in Google Drive. body is held only until archive succeeds, then cleared.';
comment on column public.letterhead_letters.body is
  'Temporary letter text used to build the Drive PDF. Cleared after a successful archive so the database stays small.';
comment on column public.letterhead_letters.include_sign is
  'When true, printed/saved letter includes FROM station name / Authorised Signatory block.';
comment on column public.letterhead_letters.drive_file_id is
  'Google Drive file ID for the archived letter document.';
comment on column public.letterhead_letters.subject is
  'Short subject for history lists. Full letter content is the Drive PDF.';

alter table public.letterhead_letters enable row level security;

drop policy if exists "letterhead_letters_select" on public.letterhead_letters;
create policy "letterhead_letters_select" on public.letterhead_letters
  for select to authenticated
  using ((select public.is_supervisor_or_admin()));

drop policy if exists "letterhead_letters_insert_own" on public.letterhead_letters;
create policy "letterhead_letters_insert_own" on public.letterhead_letters
  for insert to authenticated
  with check (
    (select public.is_supervisor_or_admin())
    and created_by = (select auth.uid())
  );

drop policy if exists "letterhead_letters_update_by_role" on public.letterhead_letters;
create policy "letterhead_letters_update_by_role" on public.letterhead_letters
  for update to authenticated
  using (
    (select public.is_supervisor_or_admin())
    and (created_by = (select auth.uid()) or (select public.is_admin()))
  )
  with check (
    (select public.is_supervisor_or_admin())
    and (created_by = (select auth.uid()) or (select public.is_admin()))
  );

-- drive_* columns are set only by the drive-files edge function (service role).
revoke insert, update on table public.letterhead_letters from authenticated;
grant insert (letter_date, subject, body, export_type, include_sign, created_by)
  on table public.letterhead_letters to authenticated;
grant update (letter_date, subject, body, export_type, include_sign)
  on table public.letterhead_letters to authenticated;

drop policy if exists "letterhead_letters_delete_admin" on public.letterhead_letters;
create policy "letterhead_letters_delete_admin" on public.letterhead_letters
  for delete to authenticated
  using ((select public.is_admin()));


create table if not exists public.drive_folder_cache (
  cache_key text primary key,
  folder_id text not null,
  updated_at timestamptz not null default timezone('utc'::text, now())
);

comment on table public.drive_folder_cache is
  'Cached Google Drive folder IDs (service role only). Avoids listing/creating the same year/month folders on every archive.';

alter table public.drive_folder_cache enable row level security;

create or replace function public.enqueue_drive_pdf_archive(p_kind text, p_record_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_headers jsonb;
  v_host text;
  v_auth text;
  v_apikey text;
  v_url text;
  v_payload jsonb;
  v_drive jsonb;
begin
  perform public.require_staff_access();

  begin
  if p_kind is null or p_record_id is null then
    return;
  end if;

  select config->'integrations'->'googleDrive'
    into v_drive
  from public.pump_settings
  where id = 1;
  if coalesce(v_drive->>'enabled', '') <> 'true'
     or length(trim(coalesce(v_drive->>'rootFolderId', ''))) = 0 then
    return;
  end if;

  begin
    v_headers := current_setting('request.headers', true)::jsonb;
  exception when others then
    return;
  end;
  if v_headers is null then
    return;
  end if;

  v_host := nullif(trim(v_headers->>'host'), '');
  v_auth := nullif(trim(v_headers->>'authorization'), '');
  v_apikey := coalesce(nullif(trim(v_headers->>'apikey'), ''), nullif(trim(v_headers->>'x-api-key'), ''));
  if v_host is null or v_auth is null then
    return;
  end if;

  v_url := case
    when v_host like '%localhost%' or v_host like '127.0.0.1%'
      then 'http://' || v_host || '/functions/v1/drive-files'
    else 'https://' || v_host || '/functions/v1/drive-files'
  end;

  if p_kind = 'sales_invoice' then
    v_payload := jsonb_build_object('action', 'archive', 'kind', 'sales_invoice', 'invoiceId', p_record_id);
  elsif p_kind = 'letter' then
    v_payload := jsonb_build_object('action', 'archive', 'kind', 'letter', 'letterId', p_record_id);
  else
    return;
  end if;

  perform net.http_post(
    url := v_url,
    headers := jsonb_strip_nulls(jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', v_auth,
      'apikey', v_apikey
    )),
    body := v_payload,
    timeout_milliseconds := 25000
  );
  exception
    when others then
      raise warning 'enqueue_drive_pdf_archive failed: %', sqlerrm;
  end;
end;
$$;

comment on function public.enqueue_drive_pdf_archive(text, uuid) is
  'Fire-and-forget Drive PDF archive via pg_net. Provisioned staff only. Never blocks invoice/letter save.';

revoke all on function public.enqueue_drive_pdf_archive(text, uuid) from public, anon;
grant execute on function public.enqueue_drive_pdf_archive(text, uuid) to authenticated;

create or replace function public.enqueue_drive_pdf_from_invoice()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.enqueue_drive_pdf_archive('sales_invoice', new.id);
  return new;
end;
$$;

create or replace function public.enqueue_drive_pdf_from_letter()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.enqueue_drive_pdf_archive('letter', new.id);
  return new;
end;
$$;

drop trigger if exists invoices_enqueue_drive_pdf on public.invoices;
create constraint trigger invoices_enqueue_drive_pdf
after insert on public.invoices
deferrable initially deferred
for each row
execute function public.enqueue_drive_pdf_from_invoice();

drop trigger if exists letterhead_letters_enqueue_drive_pdf on public.letterhead_letters;
create constraint trigger letterhead_letters_enqueue_drive_pdf
after insert on public.letterhead_letters
deferrable initially deferred
for each row
execute function public.enqueue_drive_pdf_from_letter();


-- Document types (user-managed; admin add/edit/delete in Settings)
create table if not exists public.document_categories (
  id uuid primary key default uuid_generate_v4(),
  name text not null unique,
  label text not null,
  sort_order int not null default 0,
  created_at timestamp with time zone default timezone('utc'::text, now()),
  folder_layout text not null default 'year'
    check (folder_layout in ('year_month', 'year'))
);

create index if not exists document_categories_sort_idx on public.document_categories (sort_order, label);

comment on table public.document_categories is
  'User-managed document types shown in Vault upload/filter and Settings.';
comment on column public.document_categories.folder_layout is
  'Google Drive path: year_month = Root/YYYY/{label}/Month; year = Root/YYYY (flat).';

alter table public.document_categories enable row level security;

drop policy if exists "document_categories_select_authenticated" on public.document_categories;
create policy "document_categories_select_authenticated" on public.document_categories
  for select to authenticated using ((select public.is_supervisor_or_admin()));

drop policy if exists "document_categories_insert_admin" on public.document_categories;
create policy "document_categories_insert_admin" on public.document_categories
  for insert to authenticated with check ((select public.is_admin()));

drop policy if exists "document_categories_update_admin" on public.document_categories;
create policy "document_categories_update_admin" on public.document_categories
  for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

drop policy if exists "document_categories_delete_admin" on public.document_categories;
create policy "document_categories_delete_admin" on public.document_categories
  for delete to authenticated using ((select public.is_admin()));

insert into public.document_categories (name, label, folder_layout, sort_order)
values
  ('purchase', 'Purchase invoices', 'year_month', 1),
  ('license', 'License / permit', 'year', 2),
  ('insurance', 'Insurance', 'year', 3),
  ('compliance', 'Tax / compliance', 'year', 4),
  ('bank', 'Bank / finance', 'year', 5),
  ('other', 'Other', 'year', 6)
on conflict (name) do update set
  label = excluded.label,
  folder_layout = excluded.folder_layout,
  sort_order = excluded.sort_order;

-- Pump vault documents (purchase invoices + other important files in Google Drive)
create table if not exists public.invoice_documents (
  id uuid primary key default uuid_generate_v4(),
  invoice_date date not null,
  year smallint not null,
  month smallint not null check (month between 1 and 12),
  title text,
  vendor text,
  amount numeric(14, 2),
  file_name text not null,
  mime_type text not null,
  file_size bigint not null check (file_size > 0),
  drive_file_id text not null,
  drive_folder_id text,
  drive_web_view_link text,
  notes text,
  uploaded_by uuid references auth.users (id) on delete set null,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  category text not null default 'purchase',
  public_link_revoked_at timestamp with time zone
);

create index if not exists invoice_documents_date_idx on public.invoice_documents (invoice_date desc);
create index if not exists invoice_documents_year_month_idx on public.invoice_documents (year desc, month desc);
create index if not exists invoice_documents_category_idx on public.invoice_documents (category);
create index if not exists invoice_documents_purchase_date_idx
  on public.invoice_documents (invoice_date desc)
  where category = 'purchase';

comment on index public.invoice_documents_purchase_date_idx is
  'Partial index for purchase vault lookups by invoice_date (reports/P&L lube COGS).';

comment on table public.invoice_documents is
  'Pump vault documents stored in Google Drive under 01 Finance / 03 Compliance.';
comment on column public.invoice_documents.category is
  'Document type slug; display label comes from document_categories.';
comment on column public.invoice_documents.invoice_date is
  'Document date used for year/month Drive folders and library filters.';
comment on column public.invoice_documents.drive_file_id is
  'Google Drive file ID for download via edge function.';
comment on column public.invoice_documents.drive_web_view_link is
  'Drive URL for the file. Vault uploads are not shared with anyone; open them through the invoice-documents function.';
comment on column public.invoice_documents.public_link_revoked_at is
  'When the file-level anyone-with-the-link permission was confirmed absent. Null until that check runs.';

alter table public.dsr_petrol
  drop constraint if exists dsr_petrol_invoice_document_id_fkey;
alter table public.dsr_petrol
  add constraint dsr_petrol_invoice_document_id_fkey
  foreign key (invoice_document_id) references public.invoice_documents (id) on delete set null;

alter table public.dsr_diesel
  drop constraint if exists dsr_diesel_invoice_document_id_fkey;
alter table public.dsr_diesel
  add constraint dsr_diesel_invoice_document_id_fkey
  foreign key (invoice_document_id) references public.invoice_documents (id) on delete set null;

create or replace function public.get_invoice_document_category_counts(
  p_start date default null,
  p_end date default null
)
returns table (category text, doc_count bigint, latest_date date)
language sql
stable
security invoker
set search_path = public
as $$
  select d.category, count(*)::bigint, max(d.invoice_date)
  from public.invoice_documents d
  where (p_start is null or d.invoice_date >= p_start)
    and (p_end is null or d.invoice_date <= p_end)
  group by d.category;
$$;

comment on function public.get_invoice_document_category_counts(date, date) is
  'Invoice vault outline: document count and latest invoice_date per category in an optional date range. Runs as the caller, so invoice_documents RLS applies.';

grant execute on function public.get_invoice_document_category_counts(date, date) to authenticated;

alter table public.invoice_documents enable row level security;

drop policy if exists "invoice_documents_select" on public.invoice_documents;
create policy "invoice_documents_select" on public.invoice_documents
  for select to authenticated
  using ((select public.is_supervisor_or_admin()));

drop policy if exists "invoice_documents_insert" on public.invoice_documents;
-- Rows are inserted by the invoice-documents edge function (service role).
create policy "invoice_documents_insert" on public.invoice_documents
  for insert to authenticated with check (false);

drop policy if exists "invoice_documents_delete_admin" on public.invoice_documents;
create policy "invoice_documents_delete_admin" on public.invoice_documents
  for delete to authenticated
  using ((select public.is_admin()));


-- Invoice line items
create table if not exists public.invoice_items (
  id uuid primary key default uuid_generate_v4(),
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  sl_no integer not null,
  product_id uuid references public.products(id) on delete set null,
  item_name text not null,
  hsn_code text,
  quantity numeric(12,3) not null default 1,
  unit text not null default 'Pcs',
  rate numeric(12,2) not null default 0,
  gst_percent numeric(5,2) not null default 18,
  amount numeric(12,2) not null default 0,
  created_at timestamptz default now(),
  created_by uuid references auth.users(id) on delete set null
);

-- Existing DBs created invoice_items without created_by; CREATE TABLE IF NOT EXISTS will not add it.
alter table public.invoice_items
  add column if not exists created_by uuid references auth.users(id) on delete set null;

create index if not exists invoice_items_invoice_idx on public.invoice_items (invoice_id);
create index if not exists invoice_items_product_idx
  on public.invoice_items (product_id)
  where product_id is not null;

comment on table public.invoice_items is 'Line items for each invoice — product, qty, rate, GST.';
comment on column public.invoice_items.created_by is
  'Auth user who created the line item (set by save_invoice).';

alter table public.invoice_items enable row level security;

drop policy if exists "invoice_items_select_authenticated" on public.invoice_items;
create policy "invoice_items_select_authenticated" on public.invoice_items
  for select to authenticated using ((select public.is_supervisor_or_admin()));

drop policy if exists "invoice_items_insert_own" on public.invoice_items;
create policy "invoice_items_insert_own" on public.invoice_items
  for insert to authenticated with check (false);

drop policy if exists "invoice_items_update_by_role" on public.invoice_items;
create policy "invoice_items_update_by_role" on public.invoice_items
  for update to authenticated using (false) with check (false);

drop policy if exists "invoice_items_delete_authenticated" on public.invoice_items;
drop policy if exists "invoice_items_delete_admin" on public.invoice_items;
create policy "invoice_items_delete_admin" on public.invoice_items
  for delete to authenticated using ((select public.is_admin()));


-- Generate next invoice number (CRI/NNNN). Provisioned staff only.
create or replace function public.generate_invoice_number()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_year text;
  v_seq integer;
  v_number text;
begin
  perform public.require_staff_access();
  v_year := to_char(current_date, 'YYYY');
  v_seq := nextval('public.invoice_number_seq');
  v_number := 'CRI/' || lpad(v_seq::text, 4, '0');
  return v_number;
end;
$$;

comment on function public.generate_invoice_number() is
  'Next CRI/NNNN invoice number. Provisioned staff only.';

revoke all on function public.generate_invoice_number() from public, anon;
grant execute on function public.generate_invoice_number() to authenticated;


-- Save a complete invoice with items in a single transaction
create or replace function public.save_invoice(
  p_invoice_date date,
  p_invoice_type text,
  p_party_name text,
  p_party_address text default null,
  p_party_gstin text default null,
  p_vehicle_no text default null,
  p_mobile text default null,
  p_km_reading text default null,
  p_discount numeric default 0,
  p_notes text default null,
  p_items jsonb default '[]'::jsonb,
  p_request_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_replay jsonb;
  v_out jsonb;
  v_discount numeric;
  v_invoice_id uuid;
  v_invoice_number text;
  v_subtotal numeric := 0;
  v_cgst numeric := 0;
  v_sgst numeric := 0;
  v_non_gst numeric := 0;
  v_nil_rate numeric := 0;
  v_gross numeric := 0;
  v_round_off numeric := 0;
  v_total numeric := 0;
  v_item jsonb;
  v_line_amount numeric;
  v_line_taxable numeric;
  v_line_gst numeric;
  v_line_cgst numeric;
  v_line_sgst numeric;
  v_gst_pct numeric;
  v_qty numeric;
  v_rate numeric;
begin
  perform public.require_staff_access();

  v_replay := public.write_request_replay(p_request_id, 'save_invoice');
  if v_replay is not null then
    return v_replay;
  end if;

  if p_invoice_date is null then
    raise exception 'Invoice date is required';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Add at least one item';
  end if;
  v_discount := coalesce(p_discount, 0);
  if v_discount < 0 or v_discount = 'NaN'::numeric then
    raise exception 'Discount cannot be negative';
  end if;

  v_invoice_number := public.generate_invoice_number();
  v_invoice_id := uuid_generate_v4();

  -- Pass 1: compute totals (invoice row must exist before line items — FK on invoice_id)
  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_qty := coalesce((v_item->>'quantity')::numeric, 1);
    v_rate := coalesce((v_item->>'rate')::numeric, 0);
    v_gst_pct := coalesce((v_item->>'gst_percent')::numeric, 0);
    if v_qty <= 0 or v_qty = 'NaN'::numeric then
      raise exception 'Quantity must be greater than 0';
    end if;
    if v_rate <= 0 or v_rate = 'NaN'::numeric then
      raise exception 'Rate must be greater than 0';
    end if;
    if v_gst_pct <> -1 and (v_gst_pct < 0 or v_gst_pct > 100) then
      raise exception 'Invalid GST percent';
    end if;
    v_line_amount := round(v_qty * v_rate, 2);

    if v_gst_pct > 0 then
      v_line_taxable := round(v_line_amount / (1 + v_gst_pct / 100), 2);
      v_line_gst := v_line_amount - v_line_taxable;
      v_line_cgst := round(v_line_gst / 2, 2);
      v_line_sgst := v_line_gst - v_line_cgst;
      v_cgst := v_cgst + v_line_cgst;
      v_sgst := v_sgst + v_line_sgst;
    elsif v_gst_pct = 0 then
      v_nil_rate := v_nil_rate + v_line_amount;
    else
      v_non_gst := v_non_gst + v_line_amount;
    end if;

    v_subtotal := v_subtotal + v_line_amount;
  end loop;

  if v_discount > v_subtotal then
    raise exception 'Discount cannot exceed the invoice subtotal';
  end if;

  v_gross := v_subtotal - v_discount;
  v_round_off := round(v_gross) - v_gross;
  v_total := round(v_gross);

  insert into public.invoices (
    id, invoice_number, invoice_date, invoice_type,
    party_name, party_address, party_gstin,
    vehicle_no, mobile, km_reading,
    subtotal, discount, round_off, total_amount,
    cgst_total, sgst_total, igst_total, non_gst_total, nil_rate_total,
    notes, created_by
  ) values (
    v_invoice_id, v_invoice_number, p_invoice_date, p_invoice_type,
    p_party_name, p_party_address, p_party_gstin,
    p_vehicle_no, p_mobile, p_km_reading,
    v_subtotal, v_discount, v_round_off, v_total,
    v_cgst, v_sgst, 0, v_non_gst, v_nil_rate,
    p_notes, auth.uid()
  );

  -- Pass 2: insert line items after parent invoice exists
  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_qty := coalesce((v_item->>'quantity')::numeric, 1);
    v_rate := coalesce((v_item->>'rate')::numeric, 0);
    v_gst_pct := coalesce((v_item->>'gst_percent')::numeric, 0);
    v_line_amount := round(v_qty * v_rate, 2);

    insert into public.invoice_items (
      invoice_id, sl_no, product_id, item_name, hsn_code,
      quantity, unit, rate, gst_percent, amount, created_by
    ) values (
      v_invoice_id,
      coalesce((v_item->>'sl_no')::integer, 1),
      case when v_item->>'product_id' is not null and v_item->>'product_id' != ''
        then (v_item->>'product_id')::uuid else null end,
      coalesce(v_item->>'item_name', 'Item'),
      v_item->>'hsn_code',
      v_qty,
      coalesce(v_item->>'unit', 'Pcs'),
      v_rate,
      v_gst_pct,
      v_line_amount,
      auth.uid()
    );
  end loop;

  v_out := jsonb_build_object(
    'id', v_invoice_id,
    'invoice_number', v_invoice_number,
    'total_amount', v_total,
    'subtotal', v_subtotal,
    'cgst', v_cgst,
    'sgst', v_sgst,
    'discount', v_discount,
    'round_off', v_round_off
  );
  perform public.write_request_store(p_request_id, 'save_invoice', v_out);
  return v_out;
end;
$$;

comment on function public.save_invoice(date, text, text, text, text, text, text, text, numeric, text, jsonb, uuid) is
  'Save a complete invoice with line items in a single transaction. Validates quantity, rate, GST and discount. Retry-safe with p_request_id.';


-- App users (login / operator roles; display_name shown in UI)
-- Constraint/index names keep the legacy staff_* prefix (table was renamed from public.staff).
create table if not exists public.users (
  id uuid default uuid_generate_v4() constraint staff_pkey primary key,
  email text not null constraint staff_email_key unique,
  auth_user_id uuid references auth.users (id) on delete set null,
  role text not null constraint staff_role_check check (role in ('admin', 'supervisor')),
  created_at timestamp with time zone default timezone('utc'::text, now()),
  display_name text constraint staff_display_name_check check (char_length(trim(display_name)) <= 120 or display_name is null),
  avatar_url text
);

create index if not exists staff_email_idx on public.users (email);
create unique index if not exists users_auth_user_id_key
  on public.users (auth_user_id)
  where auth_user_id is not null;

comment on table public.users is 'App users (login / operator roles). Display name shown in UI.';
comment on column public.users.auth_user_id is
  'auth.users.id for this login. Role checks use this, not the email claim.';
comment on column public.users.display_name is 'Name shown in the app (e.g. welcome message). Optional; falls back to email if empty.';
comment on column public.users.avatar_url is 'Public URL of operator profile photo (Supabase Storage user-avatars bucket).';

create or replace function public.my_avatar_storage_folder()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select lower(regexp_replace(trim(coalesce(auth.jwt() ->> 'email', '')), '[^a-z0-9._-]', '_', 'g'));
$$;

comment on function public.my_avatar_storage_folder() is
  'Storage folder segment for the current user avatar object.';

grant execute on function public.my_avatar_storage_folder() to authenticated;

create or replace function public.update_my_avatar(p_avatar_url text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.require_staff_access();
  update public.users
  set avatar_url = nullif(trim(p_avatar_url), '')
  where auth_user_id = auth.uid();
  if not found then
    raise exception 'User not provisioned';
  end if;
end;
$$;

comment on function public.update_my_avatar(text) is
  'Set or clear avatar_url for the current login (own row only).';

grant execute on function public.update_my_avatar(text) to authenticated;

alter table public.users enable row level security;

drop policy if exists "users_select_authenticated" on public.users;
create policy "users_select_authenticated" on public.users
  for select to authenticated using ((select public.is_supervisor_or_admin()));

drop policy if exists "users_insert_admin" on public.users;
create policy "users_insert_admin" on public.users
  for insert to authenticated
  with check (
    (select public.is_admin())
    or (
      coalesce(current_setting('app.allow_first_admin', true), '') = 'on'
      and not exists (select 1 from public.users u where u.role = 'admin')
      and lower(trim(email)) = lower(trim(coalesce((select auth.jwt()) ->> 'email', '')))
      and role = 'admin'
    )
  );

drop policy if exists "users_update_admin" on public.users;
create policy "users_update_admin" on public.users
  for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

drop policy if exists "users_delete_admin" on public.users;
create policy "users_delete_admin" on public.users
  for delete to authenticated using ((select public.is_admin()));

create or replace function public.set_app_user_auth_id()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_auth_id uuid;
begin
  select a.id
  into v_auth_id
  from auth.users a
  where lower(trim(a.email)) = lower(trim(new.email))
  limit 1;

  if v_auth_id is not null then
    new.auth_user_id := v_auth_id;
  end if;
  return new;
end;
$$;

comment on function public.set_app_user_auth_id() is
  'Sets users.auth_user_id from auth.users when the emails match.';

drop trigger if exists users_set_auth_id on public.users;
create trigger users_set_auth_id
  before insert or update of email on public.users
  for each row execute function public.set_app_user_auth_id();

create or replace function public.link_app_user_auth_id()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.users
  set auth_user_id = new.id
  where auth_user_id is null
    and lower(trim(email)) = lower(trim(new.email));
  return new;
end;
$$;

comment on function public.link_app_user_auth_id() is
  'Links a new Auth user to a public.users row that does not yet have auth_user_id.';

drop trigger if exists auth_users_link_app_user on auth.users;
create trigger auth_users_link_app_user
  after insert or update of email on auth.users
  for each row execute function public.link_app_user_auth_id();

revoke all on function public.set_app_user_auth_id() from public, anon, authenticated;
revoke all on function public.link_app_user_auth_id() from public, anon, authenticated;

-- Employees (pump staff who receive salary – distinct from app users)
-- Constraint/index names keep the legacy staff_members_* prefix (table was renamed).
create table if not exists public.employees (
  id uuid default uuid_generate_v4() constraint staff_members_pkey primary key,
  name text not null constraint staff_members_name_check check (char_length(trim(name)) > 0 and char_length(name) <= 120),
  role_display text constraint staff_members_role_display_check check (char_length(role_display) <= 60),
  monthly_salary numeric(14,2) not null default 0 constraint staff_members_monthly_salary_check check (monthly_salary >= 0),
  display_order smallint not null default 0,
  is_active boolean not null default true,
  created_by uuid constraint staff_members_created_by_fkey references auth.users (id) on delete set null,
  created_at timestamp with time zone default timezone('utc'::text, now()),
  pf_contribution numeric(14,2) check (pf_contribution is null or pf_contribution >= 0),
  aadhar_number text check (aadhar_number is null or aadhar_number ~ '^[0-9]{12}$'),
  address text check (address is null or char_length(trim(address)) <= 500),
  phone_number text check (phone_number is null or phone_number ~ '^[0-9]{10}$'),
  pan_number text check (pan_number is null or pan_number ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  pf_number text check (pf_number is null or (char_length(trim(pf_number)) > 0 and char_length(pf_number) <= 30)),
  blood_group text check (
    blood_group is null
    or blood_group in ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-')
  ),
  photo_url text,
  date_of_birth date,
  id_valid_from date,
  id_valid_to date,
  photo_drive_file_id text,
  aadhaar_drive_file_id text,
  aadhaar_file_name text
);

create index if not exists staff_members_display_order_idx on public.employees (display_order, name);
create index if not exists employees_active_roster_idx
  on public.employees (display_order, name)
  where is_active = true;

comment on table public.employees is
  'Pump employees who receive salary. Profile mutations: admin or supervisor. monthly_salary and pf_contribution: admin only. Delete: admin only.';
comment on column public.employees.is_active is
  'Employment status. false = inactive everywhere (salary, attendance, E-20, settings).';
comment on column public.employees.photo_url is 'Display URL for staff ID photo (Google Drive public image link).';
comment on column public.employees.photo_drive_file_id is 'Google Drive file ID for the staff photo.';
comment on column public.employees.aadhaar_drive_file_id is
  'Google Drive file ID for the attached Aadhaar card (private; download via edge function).';
comment on column public.employees.aadhaar_file_name is 'Original/stored Aadhaar file name in Google Drive.';
comment on column public.employees.date_of_birth is 'Date of birth (shown on staff ID card).';
comment on column public.employees.id_valid_from is 'ID card valid from (back of card).';
comment on column public.employees.id_valid_to is 'ID card valid until (back of card).';
comment on column public.employees.aadhar_number is
  '12-digit Aadhaar (optional)';
comment on column public.employees.address is
  'Residential / correspondence address';
comment on column public.employees.blood_group is
  'Blood group shown on printable staff ID card (optional).';
comment on column public.employees.pan_number is
  'PAN in ABCDE1234F format (optional)';
comment on column public.employees.pf_contribution is
  'Fixed monthly PF amount in ₹ (employee deduction; employer matches on salary slip).';
comment on column public.employees.pf_number is
  'Provident Fund account / UAN (optional)';
comment on column public.employees.phone_number is
  '10-digit mobile (optional)';

create or replace function public.set_employee_active(
  p_employee_id uuid,
  p_is_active boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Admin access required';
  end if;

  if p_employee_id is null then
    raise exception 'Employee id is required';
  end if;

  update public.employees
  set is_active = coalesce(p_is_active, false)
  where id = p_employee_id;

  if not found then
    raise exception 'Employee not found';
  end if;
end;
$$;

comment on function public.set_employee_active(uuid, boolean) is
  'Admin-only: mark employee active or inactive. Inactive staff are excluded from all operational rosters.';

grant execute on function public.set_employee_active(uuid, boolean) to authenticated;

create or replace function public.set_employee_photo(p_employee_id uuid, p_photo_url text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_supervisor_or_admin() then
    raise exception 'Staff access required';
  end if;
  update public.employees
  set
    photo_url = nullif(trim(p_photo_url), ''),
    photo_drive_file_id = case
      when nullif(trim(p_photo_url), '') is null then null
      else photo_drive_file_id
    end
  where id = p_employee_id;
  if not found then
    raise exception 'Employee not found';
  end if;
end;
$$;

comment on function public.set_employee_photo(uuid, text) is
  'Set or clear photo_url for an active employee (admin or supervisor).';

grant execute on function public.set_employee_photo(uuid, text) to authenticated;

create or replace function public.list_employees_roster()
returns table (
  id uuid,
  name text,
  role_display text,
  monthly_salary numeric,
  display_order smallint
)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  perform public.require_staff_access();
  return query
  select e.id, e.name, e.role_display, e.monthly_salary, e.display_order
  from public.employees e
  where e.is_active = true
  order by e.display_order, e.name;
end;
$$;

comment on function public.list_employees_roster() is
  'Active employees without PII — for salary and attendance (all authenticated).';

grant execute on function public.list_employees_roster() to authenticated;

create or replace function public.list_employees_salary()
returns table (
  id uuid,
  name text,
  role_display text,
  monthly_salary numeric,
  display_order smallint,
  phone_number text,
  aadhar_number text,
  address text,
  pan_number text,
  pf_number text,
  pf_contribution numeric,
  blood_group text,
  photo_url text,
  date_of_birth date,
  id_valid_from date,
  id_valid_to date,
  photo_drive_file_id text,
  aadhaar_drive_file_id text,
  aadhaar_file_name text
)
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  -- Identity fields (Aadhaar, PAN, PF no., address, DOB, Drive files) are admin-only.
  v_admin boolean := coalesce(public.is_admin(), false);
begin
  perform public.require_staff_access();
  return query
  select
    e.id,
    e.name,
    e.role_display,
    e.monthly_salary,
    e.display_order,
    e.phone_number,
    case when v_admin then e.aadhar_number end,
    case when v_admin then e.address end,
    case when v_admin then e.pan_number end,
    case when v_admin then e.pf_number end,
    e.pf_contribution,
    e.blood_group,
    e.photo_url,
    case when v_admin then e.date_of_birth end,
    e.id_valid_from,
    e.id_valid_to,
    case when v_admin then e.photo_drive_file_id end,
    case when v_admin then e.aadhaar_drive_file_id end,
    case when v_admin then e.aadhaar_file_name end
  from public.employees e
  where e.is_active = true
  order by e.display_order, e.name;
end;
$$;

comment on function public.list_employees_salary() is
  'Active employees for salary and shifts (provisioned staff). Identity fields (Aadhaar, PAN, PF no., address, DOB, Drive file ids) are null unless the caller is admin.';

grant execute on function public.list_employees_salary() to authenticated;

create or replace function public.list_employees_admin(p_status text default 'active')
returns table (
  id uuid,
  name text,
  role_display text,
  display_order smallint,
  monthly_salary numeric,
  phone_number text,
  aadhar_number text,
  address text,
  pan_number text,
  pf_number text,
  pf_contribution numeric,
  blood_group text,
  photo_url text,
  photo_drive_file_id text,
  aadhaar_drive_file_id text,
  aadhaar_file_name text,
  date_of_birth date,
  id_valid_from date,
  id_valid_to date,
  is_active boolean
)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  return query
  select
    e.id, e.name, e.role_display, e.display_order, e.monthly_salary, e.phone_number,
    e.aadhar_number, e.address, e.pan_number, e.pf_number, e.pf_contribution, e.blood_group,
    e.photo_url, e.photo_drive_file_id, e.aadhaar_drive_file_id, e.aadhaar_file_name,
    e.date_of_birth, e.id_valid_from, e.id_valid_to, e.is_active
  from public.employees e
  where case coalesce(p_status, 'active')
          when 'all' then true
          when 'inactive' then e.is_active = false
          else e.is_active = true
        end
  order by e.display_order, e.name, e.id;
end;
$$;

comment on function public.list_employees_admin(text) is
  'Admin: full employee rows including identity fields. p_status = active | inactive | all.';

revoke all on function public.list_employees_admin(text) from public, anon;

grant execute on function public.list_employees_admin(text) to authenticated;

create or replace function public.get_employees_by_ids(p_ids uuid[])
returns table (
  id uuid,
  name text,
  role_display text,
  monthly_salary numeric,
  display_order smallint,
  phone_number text,
  aadhar_number text,
  address text,
  pan_number text,
  pf_number text,
  pf_contribution numeric,
  blood_group text,
  photo_url text,
  date_of_birth date,
  id_valid_from date,
  id_valid_to date,
  is_active boolean,
  photo_drive_file_id text,
  aadhaar_drive_file_id text,
  aadhaar_file_name text
)
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  -- Identity fields (Aadhaar, PAN, PF no., address, DOB, Drive files) are admin-only.
  v_admin boolean := coalesce(public.is_admin(), false);
begin
  perform public.require_staff_access();
  if p_ids is null or cardinality(p_ids) = 0 then
    return;
  end if;
  return query
  select
    e.id,
    e.name,
    e.role_display,
    e.monthly_salary,
    e.display_order,
    e.phone_number,
    case when v_admin then e.aadhar_number end,
    case when v_admin then e.address end,
    case when v_admin then e.pan_number end,
    case when v_admin then e.pf_number end,
    e.pf_contribution,
    e.blood_group,
    e.photo_url,
    case when v_admin then e.date_of_birth end,
    e.id_valid_from,
    e.id_valid_to,
    e.is_active,
    case when v_admin then e.photo_drive_file_id end,
    case when v_admin then e.aadhaar_drive_file_id end,
    case when v_admin then e.aadhaar_file_name end
  from public.employees e
  where e.id = any (p_ids);
end;
$$;

comment on function public.get_employees_by_ids(uuid[]) is
  'Lookup employees by id including inactive — for historical salary/attendance display. Identity fields are null unless the caller is admin.';

grant execute on function public.get_employees_by_ids(uuid[]) to authenticated;

alter table public.employees enable row level security;

drop policy if exists "employees_select_admin" on public.employees;
drop policy if exists "employees_select_staff" on public.employees;
create policy "employees_select_staff" on public.employees
  for select to authenticated using ((select public.is_supervisor_or_admin()));

drop policy if exists "employees_insert_own_or_admin" on public.employees;
drop policy if exists "employees_insert_admin" on public.employees;
drop policy if exists "employees_insert_staff" on public.employees;
drop policy if exists "employees_insert_admin" on public.employees;
create policy "employees_insert_admin" on public.employees
  for insert to authenticated with check ((select public.is_admin()));

drop policy if exists "employees_update_by_role" on public.employees;
drop policy if exists "employees_update_admin" on public.employees;
drop policy if exists "employees_update_staff" on public.employees;
drop policy if exists "employees_update_admin" on public.employees;
create policy "employees_update_admin" on public.employees
  for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

-- Roster columns stay readable by supervisors (embeds such as employees(name)); identity
-- columns (Aadhaar, PAN, PF no., address, DOB, phone, Drive file ids) come only from
-- list_employees_admin, or list_employees_salary / get_employees_by_ids, which blank them
-- for non-admins.
revoke select on table public.employees from public, anon, authenticated;
grant select (
  id, name, role_display, monthly_salary, display_order, is_active, created_by, created_at,
  pf_contribution, blood_group, photo_url, id_valid_from, id_valid_to
) on table public.employees to authenticated;

drop policy if exists "employees_delete_admin" on public.employees;
create policy "employees_delete_admin" on public.employees
  for delete to authenticated using ((select public.is_admin()));

create or replace function public.employees_guard_salary_columns()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') = 'service_role' or public.is_admin() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if coalesce(new.monthly_salary, 0) <> 0 or new.pf_contribution is not null then
      raise exception 'Only an admin can set salary or PF contribution.';
    end if;
    if new.photo_drive_file_id is not null
       or new.aadhaar_drive_file_id is not null
       or new.photo_url is not null then
      raise exception 'Only an admin can set staff document files.';
    end if;
    return new;
  end if;

  if new.monthly_salary is distinct from old.monthly_salary
     or new.pf_contribution is distinct from old.pf_contribution then
    raise exception 'Only an admin can change salary or PF contribution.';
  end if;

  if new.photo_drive_file_id is distinct from old.photo_drive_file_id
     or new.aadhaar_drive_file_id is distinct from old.aadhaar_drive_file_id
     or new.aadhaar_file_name is distinct from old.aadhaar_file_name
     or new.photo_url is distinct from old.photo_url then
    raise exception 'Only an admin can change staff document files.';
  end if;

  return new;
end;
$$;

comment on function public.employees_guard_salary_columns() is
  'Trigger: supervisors may edit an employee profile. Salary, PF, and Drive file ids stay admin-only. The Drive edge function uses the service role.';

revoke all on function public.employees_guard_salary_columns() from public, anon;
grant execute on function public.employees_guard_salary_columns() to authenticated;

drop trigger if exists employees_guard_salary_columns on public.employees;
create trigger employees_guard_salary_columns
  before insert or update on public.employees
  for each row execute function public.employees_guard_salary_columns();

-- Salary payments (installments: employees receive salary in parts on different days)
create table if not exists public.salary_payments (
  id uuid primary key default uuid_generate_v4(),
  employee_id uuid not null references public.employees (id) on delete restrict,
  date date not null,
  amount numeric(14,2) not null check (amount > 0),
  note text check (char_length(note) <= 200),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamp with time zone default timezone('utc'::text, now()),
  salary_month date not null
);

create index if not exists salary_payments_employee_date_idx on public.salary_payments (employee_id, date desc);
create index if not exists salary_payments_date_idx on public.salary_payments (date desc);
create index if not exists salary_payments_salary_month_idx on public.salary_payments (salary_month desc, employee_id);

comment on table public.salary_payments is 'Installment salary payments to staff. One row per payment (e.g. 2000 today, 3000 next week).';
comment on column public.salary_payments.salary_month is
  'First day of the calendar month this payment applies to. Cash payment date may differ (e.g. January salary paid in February).';

alter table public.salary_payments enable row level security;

drop policy if exists "salary_payments_select_authenticated" on public.salary_payments;
create policy "salary_payments_select_authenticated" on public.salary_payments
  for select to authenticated using ((select public.is_supervisor_or_admin()));

drop policy if exists "salary_payments_insert_own" on public.salary_payments;
create policy "salary_payments_insert_own" on public.salary_payments
  for insert to authenticated with check (false);

drop policy if exists "salary_payments_update_by_role" on public.salary_payments;
create policy "salary_payments_update_by_role" on public.salary_payments
  for update to authenticated using (false) with check (false);

drop policy if exists "salary_payments_delete_admin" on public.salary_payments;
create policy "salary_payments_delete_admin" on public.salary_payments
  for delete to authenticated using ((select public.is_admin()));

-- Operating expenses
create table if not exists public.expenses (
  id uuid primary key default uuid_generate_v4(),
  date date not null,
  category text,
  description text,
  amount numeric(14,2) not null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamp with time zone default timezone('utc'::text, now()),
  salary_payment_id uuid references public.salary_payments (id) on delete cascade,
  employee_id uuid references public.employees (id) on delete set null,
  shift text check (shift is null or shift in ('morning', 'afternoon')),
  client_request_id uuid
);

create unique index if not exists expenses_salary_payment_id_unique on public.expenses (salary_payment_id) where salary_payment_id is not null;

create unique index if not exists expenses_client_request_id_unique
  on public.expenses (client_request_id)
  where client_request_id is not null;

comment on column public.expenses.client_request_id is
  'Client-generated id for the Expenses form; a retried insert hits the unique index instead of duplicating.';

create index if not exists expenses_date_idx on public.expenses (date desc);
create index if not exists expenses_created_at_idx on public.expenses (created_at desc);
create index if not exists expenses_category_idx on public.expenses (category);
create index if not exists expenses_employee_date_idx
  on public.expenses (employee_id, date)
  where employee_id is not null;
create index if not exists expenses_shift_staff_idx
  on public.expenses (date, shift, employee_id)
  where employee_id is not null;

comment on table public.expenses is 'Daily operating expenses for profit/loss.';
comment on column public.expenses.amount is
  'Amount in ₹. New rows must be greater than 0 (expenses_guard_amount). Older non-positive rows are left as recorded.';
comment on column public.expenses.employee_id is
  'Optional: staff whose till paid this expense during a shift.';
comment on column public.expenses.salary_payment_id is
  'When category is salary, links to the salary_payments row that created this expense.';
comment on column public.expenses.shift is
  'Optional: morning/afternoon when entered from shift register.';

alter table public.expenses enable row level security;

-- SELECT: All authenticated users can view all records
drop policy if exists "expenses_select_authenticated" on public.expenses;
drop policy if exists "expenses_select_by_role" on public.expenses;
create policy "expenses_select_authenticated" on public.expenses
  for select
  to authenticated
  using ((select public.is_supervisor_or_admin()));

-- INSERT: Users can only insert records owned by themselves
drop policy if exists "expenses_insert_authenticated" on public.expenses;
drop policy if exists "expenses_insert_own" on public.expenses;
-- Writes go through add_expense / add_shift_expense / record_salary_payment (security definer).
create policy "expenses_insert_own" on public.expenses
  for insert to authenticated with check (false);

-- UPDATE: Users can update their own records, admins can update all
drop policy if exists "expenses_update_by_role" on public.expenses;
create policy "expenses_update_by_role" on public.expenses
  for update to authenticated using (false) with check (false);

-- DELETE: Only admins can delete expense records (audit trail protection)
drop policy if exists "expenses_delete_admin" on public.expenses;
create policy "expenses_delete_admin" on public.expenses
  for delete to authenticated
  using (
    ((select public.is_admin()) and salary_payment_id is null)
    or (
      (select public.is_supervisor_or_admin())
      and created_by = (select auth.uid())
      and employee_id is not null
      and shift is not null
    )
  );

create or replace function public.expenses_guard_amount()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Leave a historical non-positive amount untouched when the update changes other columns.
  if tg_op = 'UPDATE' and new.amount is not distinct from old.amount then
    return new;
  end if;
  if new.amount is null or new.amount <= 0 then
    raise exception using errcode = 'check_violation',
      message = 'Amount must be greater than 0.';
  end if;
  return new;
end;
$$;

comment on function public.expenses_guard_amount() is
  'Trigger: reject a new expense amount that is not greater than 0. An update that leaves a historical non-positive amount unchanged is allowed.';

revoke all on function public.expenses_guard_amount() from public, anon;
grant execute on function public.expenses_guard_amount() to authenticated;

drop trigger if exists expenses_guard_amount on public.expenses;
create trigger expenses_guard_amount
  before insert or update on public.expenses
  for each row execute function public.expenses_guard_amount();

create or replace function public.expenses_guard_shift_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if old.shift is not null then
      perform public.require_meter_shift_writable(old.date, old.shift);
    end if;
    return old;
  end if;

  if new.shift is not null then
    perform public.require_meter_shift_writable(new.date, new.shift);
  end if;

  if tg_op = 'UPDATE'
     and old.shift is not null
     and (old.date is distinct from new.date or old.shift is distinct from new.shift) then
    perform public.require_meter_shift_writable(old.date, old.shift);
  end if;

  return new;
end;
$$;

comment on function public.expenses_guard_shift_write() is
  'Trigger: a shift-attributed expense insert, update, or delete uses the same lock as the shift register. Supervisors are blocked once day closing is saved, or the day is certified or night cash is collected. Book expenses (no shift) are unchanged.';

revoke all on function public.expenses_guard_shift_write() from public, anon;
grant execute on function public.expenses_guard_shift_write() to authenticated;

drop trigger if exists expenses_guard_shift_write on public.expenses;
create trigger expenses_guard_shift_write
  before insert or update or delete on public.expenses
  for each row execute function public.expenses_guard_shift_write();

-- Range totals. Callers must not download every expense, credit, or invoice row just to add them up.
create or replace function public.sum_expenses(
  p_start date,
  p_end date,
  p_exclude_salary boolean default false
)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  total numeric;
begin
  perform public.require_staff_access();
  select coalesce(sum(e.amount), 0)
    into total
  from public.expenses e
  where e.date >= p_start
    and e.date <= p_end
    and (
      not coalesce(p_exclude_salary, false)
      -- category <> 'salary' also drops null categories, matching the expenses page .neq filter.
      or e.category <> 'salary'
    );
  return total;
end;
$$;

comment on function public.sum_expenses(date, date, boolean) is
  'Sum of expense amounts in a date range. p_exclude_salary matches the expenses page (drops salary and null categories).';

create or replace function public.expense_totals_by_category(p_start date, p_end date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  perform public.require_staff_access();
  select coalesce(
    jsonb_agg(
      jsonb_build_object('category', s.category, 'amount', s.amount)
      order by s.category
    ),
    '[]'::jsonb
  )
    into result
  from (
    select coalesce(nullif(btrim(e.category), ''), 'misc') as category,
           coalesce(sum(e.amount), 0) as amount
    from public.expenses e
    where e.date >= p_start
      and e.date <= p_end
    group by 1
  ) s;
  return result;
end;
$$;

comment on function public.expense_totals_by_category(date, date) is
  'Expense amounts grouped by category for a date range. One object per category, not one per row.';

create or replace function public.expense_totals_by_day(p_start date, p_end date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  perform public.require_staff_access();
  select coalesce(
    jsonb_agg(
      jsonb_build_object('date', s.expense_date, 'category', s.category, 'amount', s.amount)
      order by s.expense_date, s.category
    ),
    '[]'::jsonb
  )
    into result
  from (
    select e.date as expense_date,
           coalesce(nullif(btrim(e.category), ''), 'misc') as category,
           coalesce(sum(e.amount), 0) as amount
    from public.expenses e
    where e.date >= p_start
      and e.date <= p_end
    group by 1, 2
  ) s;
  return result;
end;
$$;

comment on function public.expense_totals_by_day(date, date) is
  'Expense amounts grouped by day and category. Used by the analysis chart.';

create or replace function public.sum_credit_given(p_start date, p_end date)
returns numeric
language plpgsql stable security definer
set search_path = public
as $$
declare
  total numeric;
begin
  perform public.require_staff_access();
  select coalesce(sum(c.amount), 0) into total
  from public.credit_entries c
  where c.transaction_date >= p_start
    and c.transaction_date <= p_end
    and c.status = 'posted';
  return total;
end;
$$;

comment on function public.sum_credit_given(date, date) is
  'Sum of credit sale amounts (credit_entries.amount) in a date range. Dashboard in-hand uses this.';

create or replace function public.billing_totals_by_date(p_start date, p_end date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  perform public.require_staff_access();
  select coalesce(
    jsonb_agg(
      jsonb_build_object('date', s.day, 'amount', s.amount)
      order by s.day
    ),
    '[]'::jsonb
  )
    into result
  from (
    select i.invoice_date as day,
           coalesce(sum(i.total_amount), 0) as amount
    from public.invoices i
    where i.invoice_date >= p_start
      and i.invoice_date <= p_end
    group by 1
  ) s;
  return result;
end;
$$;

comment on function public.billing_totals_by_date(date, date) is
  'Billing invoice totals grouped by invoice date. Profit and loss lube sales.';

create or replace function public.purchase_totals_by_date(p_start date, p_end date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  perform public.require_staff_access();
  select coalesce(
    jsonb_agg(
      jsonb_build_object('date', s.day, 'amount', s.amount)
      order by s.day
    ),
    '[]'::jsonb
  )
    into result
  from (
    select d.invoice_date as day,
           coalesce(sum(d.amount), 0) as amount
    from public.invoice_documents d
    where d.category = 'purchase'
      and d.invoice_date >= p_start
      and d.invoice_date <= p_end
      and d.amount > 0
    group by 1
  ) s;
  return result;
end;
$$;

comment on function public.purchase_totals_by_date(date, date) is
  'Purchase-document amounts grouped by invoice date. Profit and loss lube cost.';

-- Admin waiver of calculated loss of pay for one employee and salary month.
-- No row means the calculated deduction applies.
create table if not exists public.salary_lop_exclusions (
  id uuid primary key default uuid_generate_v4(),
  employee_id uuid not null references public.employees (id) on delete cascade,
  salary_month date not null,
  note text check (char_length(note) <= 200),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamp with time zone default timezone('utc'::text, now()),
  unique (employee_id, salary_month),
  constraint salary_lop_exclusions_month_start check (
    salary_month = date_trunc('month', salary_month)::date
  )
);

create index if not exists salary_lop_exclusions_month_idx
  on public.salary_lop_exclusions (salary_month desc, employee_id);

comment on table public.salary_lop_exclusions is
  'Admin waiver of calculated loss of pay for one employee and salary month. Absent row means the deduction applies.';

comment on column public.salary_lop_exclusions.salary_month is
  'Pay period, first day of the month (same key as salary_payments.salary_month).';

alter table public.salary_lop_exclusions enable row level security;

drop policy if exists "salary_lop_exclusions_select" on public.salary_lop_exclusions;
create policy "salary_lop_exclusions_select" on public.salary_lop_exclusions
  for select to authenticated using ((select public.is_supervisor_or_admin()));

drop policy if exists "salary_lop_exclusions_insert_admin" on public.salary_lop_exclusions;
create policy "salary_lop_exclusions_insert_admin" on public.salary_lop_exclusions
  for insert to authenticated
  with check ((select public.is_admin()) and created_by = (select auth.uid()));

drop policy if exists "salary_lop_exclusions_delete_admin" on public.salary_lop_exclusions;
create policy "salary_lop_exclusions_delete_admin" on public.salary_lop_exclusions
  for delete to authenticated using ((select public.is_admin()));

-- Salary payment + linked expense in one transaction; server-side overpay check.
-- Take-home for one employee and salary month. Mirrors js/payrollRules.js
-- (computeMonthPay → applyLopExclusion → settleTakeHome) and computePfBreakdown in js/salary.js.
create or replace function public.salary_month_payable(p_employee_id uuid, p_salary_month date)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_month date := date_trunc('month', p_salary_month)::date;
  v_month_end date := (date_trunc('month', p_salary_month) + interval '1 month' - interval '1 day')::date;
  v_cfg jsonb;
  v_lop_on boolean;
  v_od_on boolean;
  v_paid_leave int;
  v_fixed_days int;
  v_divisor int;
  v_gross numeric;
  v_pf_fixed numeric;
  v_per_day numeric;
  v_leave int;
  v_half int;
  v_over_duty int;
  v_lop numeric;
  v_od numeric;
  v_before_pf numeric;
  v_pf numeric;
begin
  select
    round(greatest(coalesce(e.monthly_salary, 0), 0), 2),
    round(greatest(coalesce(e.pf_contribution, 0), 0), 2)
  into v_gross, v_pf_fixed
  from public.employees e
  where e.id = p_employee_id;
  if not found then
    raise exception 'Staff member not found';
  end if;

  select coalesce(s.config->'payroll', '{}'::jsonb) into v_cfg
  from public.pump_settings s
  where s.id = 1;
  v_cfg := coalesce(v_cfg, '{}'::jsonb);

  -- A missing key uses the default (on); an explicit non-true value turns the rule off.
  v_lop_on := case when v_cfg ? 'lossOfPayEnabled' then v_cfg->'lossOfPayEnabled' = 'true'::jsonb else true end;
  v_od_on := case when v_cfg ? 'overDutyEnabled' then v_cfg->'overDutyEnabled' = 'true'::jsonb else true end;
  v_paid_leave := case
    when jsonb_typeof(v_cfg->'paidLeaveDaysPerMonth') = 'number'
      then least(31, greatest(0, floor((v_cfg->>'paidLeaveDaysPerMonth')::numeric)))::int
    else 2
  end;
  v_fixed_days := case
    when jsonb_typeof(v_cfg->'fixedDaysInMonth') = 'number'
      then least(31, greatest(1, floor((v_cfg->>'fixedDaysInMonth')::numeric)))::int
    else 30
  end;
  v_divisor := case
    when v_cfg->>'dayRateBasis' = 'fixed' then v_fixed_days
    else extract(day from v_month_end)::int
  end;
  v_per_day := v_gross / v_divisor;

  select
    count(*) filter (where a.status in ('leave', 'absent')),
    count(*) filter (where a.status = 'half_day'),
    count(*) filter (where a.status = 'present' and a.over_duty)
  into v_leave, v_half, v_over_duty
  from public.employee_attendance a
  where a.employee_id = p_employee_id
    and a.date between v_month and v_month_end;

  v_lop := case
    when v_lop_on then round((greatest(0, v_leave - v_paid_leave) + v_half * 0.5) * v_per_day, 2)
    else 0
  end;
  if v_lop > 0 and exists (
    select 1 from public.salary_lop_exclusions x
    where x.employee_id = p_employee_id and x.salary_month = v_month
  ) then
    v_lop := 0;
  end if;
  v_od := case when v_od_on then round(v_over_duty * v_per_day, 2) else 0 end;

  v_before_pf := round(greatest(0, round(v_gross + v_od, 2) - v_lop), 2);
  v_pf := case when v_gross > 0 then least(v_pf_fixed, v_gross) else 0 end;
  v_pf := case when v_before_pf > 0 then least(v_pf, v_before_pf) else 0 end;
  return round(greatest(0, v_before_pf - v_pf), 2);
end;
$$;

comment on function public.salary_month_payable(uuid, date) is
  'Internal: net take-home for an employee and salary month (salary + over duty − loss of pay − PF). Mirrors js/payrollRules.js.';

revoke all on function public.salary_month_payable(uuid, date) from public, anon, authenticated;

create or replace function public.record_salary_payment(
  p_employee_id uuid,
  p_date date,
  p_salary_month date,
  p_amount numeric,
  p_note text default null,
  p_allow_overpay boolean default false,
  p_request_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_replay jsonb;
  v_out jsonb;
  v_month date;
  v_note text;
  v_name text;
  v_payable numeric;
  v_paid numeric;
  v_pending numeric;
  v_payment_id uuid;
  v_expense_id uuid;
begin
  perform public.require_staff_access();

  v_replay := public.write_request_replay(p_request_id, 'record_salary_payment');
  if v_replay is not null then
    return v_replay;
  end if;

  if p_employee_id is null then
    raise exception 'Select a staff member.';
  end if;
  if p_date is null then
    raise exception 'Payment date is required.';
  end if;
  if p_date > public.meter_station_today() then
    raise exception 'Payment date cannot be in the future.';
  end if;
  perform public.raise_if_day_closing_certified(p_date);
  if p_amount is null or p_amount <= 0 then
    raise exception 'Amount must be greater than 0.';
  end if;
  if p_salary_month is null then
    raise exception 'Select the salary month this payment applies to.';
  end if;
  v_month := date_trunc('month', p_salary_month)::date;
  v_note := nullif(btrim(coalesce(p_note, '')), '');
  if v_note is not null and char_length(v_note) > 200 then
    raise exception 'Note must be 200 characters or fewer.';
  end if;

  select e.name into v_name from public.employees e where e.id = p_employee_id;
  if not found then
    raise exception 'Staff member not found';
  end if;

  -- Concurrent payments for the same employee and month see each other's rows.
  perform pg_advisory_xact_lock(
    hashtextextended('salary_payment:' || p_employee_id::text || ':' || v_month::text, 0)
  );

  v_payable := public.salary_month_payable(p_employee_id, v_month);
  select coalesce(sum(sp.amount), 0) into v_paid
  from public.salary_payments sp
  where sp.employee_id = p_employee_id and sp.salary_month = v_month;
  v_pending := greatest(0, v_payable - v_paid);

  -- 0.05 absorbs paisa rounding differences against the browser's floating-point figures.
  -- p_allow_overpay is ignored unless the caller is an admin.
  -- A supervisor-created employee has salary 0, so payable 0 must not accept a payment.
  if v_payable <= 0 and not (public.is_admin() and coalesce(p_allow_overpay, false)) then
    raise exception using
      message = 'This staff member has no salary payable for the month.',
      detail = jsonb_build_object('payable', v_payable, 'paid', v_paid, 'pending', v_pending)::text,
      hint = 'salary_overpay';
  end if;
  if v_payable > 0 and p_amount > v_pending + 0.05
     and not (public.is_admin() and coalesce(p_allow_overpay, false)) then
    raise exception using
      message = 'Amount exceeds the remaining salary for this month.',
      detail = jsonb_build_object('payable', v_payable, 'paid', v_paid, 'pending', v_pending)::text,
      hint = 'salary_overpay';
  end if;

  insert into public.salary_payments (employee_id, date, salary_month, amount, note, created_by)
  values (p_employee_id, p_date, v_month, p_amount, v_note, auth.uid())
  returning id into v_payment_id;

  insert into public.expenses (date, category, description, amount, salary_payment_id, created_by)
  values (
    p_date,
    'salary',
    'Salary: ' || v_name || coalesce(' - ' || v_note, ''),
    p_amount,
    v_payment_id,
    auth.uid()
  )
  returning id into v_expense_id;

  v_out := jsonb_build_object(
    'id', v_payment_id,
    'expense_id', v_expense_id,
    'employee_id', p_employee_id,
    'date', p_date,
    'salary_month', v_month,
    'amount', p_amount,
    'payable', v_payable,
    'paid_before', v_paid,
    'pending_after', greatest(0, v_payable - v_paid - p_amount)
  );
  perform public.write_request_store(p_request_id, 'record_salary_payment', v_out);
  return v_out;
end;
$$;

comment on function public.record_salary_payment(uuid, date, date, numeric, text, boolean, uuid) is
  'Record a salary payment and its linked salary expense in one transaction. Rejects a certified payment date. Raises hint salary_overpay when the amount exceeds the month''s remaining take-home. p_allow_overpay is honored for admins only. Retry-safe with p_request_id.';

grant execute on function public.record_salary_payment(uuid, date, date, numeric, text, boolean, uuid) to authenticated;

create or replace function public.delete_salary_payment(p_payment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pay public.salary_payments%rowtype;
  v_name text;
  v_linked uuid;
  v_legacy uuid;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can delete salary payments.';
  end if;

  select * into v_pay from public.salary_payments where id = p_payment_id for update;
  if not found then
    raise exception 'Salary payment not found. Refresh the page and try again.';
  end if;

  perform public.raise_if_day_closing_certified(v_pay.date);

  select x.id into v_linked from public.expenses x where x.salary_payment_id = p_payment_id;

  if v_linked is null then
    -- Payments recorded before expenses.salary_payment_id existed have an unlinked expense.
    -- Only unlinked rows are candidates, so another payment's expense is never touched.
    select e.name into v_name from public.employees e where e.id = v_pay.employee_id;
    select x.id into v_legacy
    from public.expenses x
    where x.salary_payment_id is null
      and x.category = 'salary'
      and x.date = v_pay.date
      and x.amount = v_pay.amount
      and x.description = 'Salary: ' || coalesce(v_name, '') || coalesce(' - ' || nullif(btrim(v_pay.note), ''), '')
    order by x.created_at
    limit 1;
    if v_legacy is not null then
      delete from public.expenses where id = v_legacy;
    end if;
  end if;

  -- The linked expense (if any) is removed by the ON DELETE CASCADE foreign key.
  delete from public.salary_payments where id = p_payment_id;

  return jsonb_build_object(
    'id', p_payment_id,
    'expense_id', coalesce(v_linked, v_legacy),
    'expense_deleted', coalesce(v_linked, v_legacy) is not null
  );
end;
$$;

comment on function public.delete_salary_payment(uuid) is
  'Admin: delete a salary payment and its expense (linked row, or an exact unlinked legacy match). Rejects a certified payment date.';

grant execute on function public.delete_salary_payment(uuid) to authenticated;

-- Employee attendance (one row per employee per date: present/absent/half_day/leave, optional check-in/out)
-- Constraint names keep the legacy staff_attendance_* prefix (table was renamed).
create table if not exists public.employee_attendance (
  id uuid default uuid_generate_v4() constraint staff_attendance_pkey primary key,
  employee_id uuid not null constraint staff_attendance_employee_id_fkey references public.employees (id) on delete restrict,
  date date not null,
  status text not null constraint staff_attendance_status_check check (status in ('present', 'absent', 'half_day', 'leave')),
  check_in time,
  check_out time,
  note text constraint staff_attendance_note_check check (char_length(note) <= 200),
  created_by uuid constraint staff_attendance_created_by_fkey references auth.users (id) on delete set null,
  created_at timestamp with time zone default timezone('utc'::text, now()),
  updated_at timestamp with time zone default timezone('utc'::text, now()),
  shift text,
  over_duty boolean not null default false,
  constraint staff_attendance_staff_member_id_date_key unique (employee_id, date)
);

create index if not exists employee_attendance_date_idx on public.employee_attendance (date desc);
create index if not exists employee_attendance_employee_date_idx on public.employee_attendance (employee_id, date desc);

comment on table public.employee_attendance is 'Daily attendance for employees (present/absent/half_day/leave with optional check-in/out).';

comment on column public.employee_attendance.over_duty is
  'Extra duty on a present day. When payroll over-duty pay is enabled, adds one day of salary.';
comment on column public.employee_attendance.shift is
  'Shift name key: morning, afternoon, or null. Display names from Settings > Attendance shifts.';

alter table public.employee_attendance enable row level security;

drop policy if exists "employee_attendance_select_authenticated" on public.employee_attendance;
create policy "employee_attendance_select_authenticated" on public.employee_attendance
  for select to authenticated using ((select public.is_supervisor_or_admin()));

drop policy if exists "employee_attendance_insert_own" on public.employee_attendance;
create policy "employee_attendance_insert_own" on public.employee_attendance
  for insert to authenticated with check ((select public.is_supervisor_or_admin()) and created_by = (select auth.uid()));

drop policy if exists "employee_attendance_update_own" on public.employee_attendance;
create policy "employee_attendance_update_own" on public.employee_attendance
  for update to authenticated
  using ((select public.is_supervisor_or_admin()) and (created_by = (select auth.uid()) or (select public.is_admin())))
  with check ((select public.is_supervisor_or_admin()) and (created_by = (select auth.uid()) or (select public.is_admin())));

drop policy if exists "employee_attendance_delete_admin" on public.employee_attendance;
create policy "employee_attendance_delete_admin" on public.employee_attendance
  for delete to authenticated using ((select public.is_admin()));

create or replace function public.save_employee_attendance_batch(
  p_date date,
  p_rows jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row jsonb;
  v_count int := 0;
  v_emp_id uuid;
  v_bad_count int;
  v_status text;
  v_over_duty boolean;
  v_today date;
  v_month_end date;
begin
  if not public.is_supervisor_or_admin() then
    raise exception 'Supervisor or admin access required';
  end if;

  if p_date is null then
    raise exception 'Date is required';
  end if;
  v_today := public.meter_station_today();
  if p_date > v_today then
    raise exception 'Attendance cannot be marked for a future date';
  end if;
  perform public.raise_if_day_closing_certified(p_date);

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    return jsonb_build_object('saved', 0);
  end if;

  -- Pay during the month, and yesterday's row the next morning (including the
  -- morning after the month ends), must still save. For a supervisor, older
  -- days in a finished month that already has a payment stay locked. An admin
  -- can always correct those days.
  v_month_end := (date_trunc('month', p_date) + interval '1 month' - interval '1 day')::date;
  if not public.is_admin()
     and p_date < (v_today - 1)
     and v_today > v_month_end
     and exists (
       select 1
       from public.salary_payments sp
       where sp.salary_month = date_trunc('month', p_date)::date
         and sp.employee_id in (
           select (t.value->>'employee_id')::uuid
           from jsonb_array_elements(p_rows) as t(value)
           where nullif(trim(t.value->>'employee_id'), '') is not null
         )
     )
  then
    raise exception 'Attendance is locked because salary for this month has been paid';
  end if;

  select count(*)::int into v_bad_count
  from (
    select distinct (t.value->>'employee_id')::uuid as emp_id
    from jsonb_array_elements(p_rows) as t(value)
    where nullif(trim(t.value->>'employee_id'), '') is not null
  ) ids
  left join public.employees e on e.id = ids.emp_id
  where e.id is null or e.is_active is not true;

  if v_bad_count > 0 then
    raise exception 'Cannot mark attendance for missing or inactive staff';
  end if;

  for v_row in select value from jsonb_array_elements(p_rows) as t(value)
  loop
    if nullif(trim(v_row->>'employee_id'), '') is null then
      continue;
    end if;

    v_emp_id := (v_row->>'employee_id')::uuid;
    if not public.is_admin() and exists (
      select 1 from public.employee_attendance a
      where a.employee_id = v_emp_id
        and a.date = p_date
        and a.created_by is distinct from auth.uid()
    ) then
      raise exception 'Attendance for this staff member was entered by someone else';
    end if;
    v_status := coalesce(nullif(trim(v_row->>'status'), ''), 'present');
    v_over_duty := v_status = 'present' and coalesce((v_row->>'over_duty')::boolean, false);

    insert into public.employee_attendance (
      employee_id, date, status, shift, note, over_duty, created_by, updated_at
    )
    values (
      v_emp_id,
      p_date,
      v_status,
      nullif(trim(v_row->>'shift'), ''),
      nullif(trim(v_row->>'note'), ''),
      v_over_duty,
      auth.uid(),
      timezone('utc'::text, now())
    )
    on conflict (employee_id, date) do update set
      status = excluded.status,
      shift = excluded.shift,
      note = excluded.note,
      over_duty = excluded.over_duty,
      updated_at = excluded.updated_at;
    v_count := v_count + 1;
  end loop;

  return jsonb_build_object('saved', v_count);
end;
$$;

comment on function public.save_employee_attendance_batch(date, jsonb) is
  'Upsert attendance for one date. Blocks future and certified dates, and rows another user created. For a supervisor, a salary payment locks days before yesterday in a month that has already ended. An admin is not blocked by a salary payment.';

grant execute on function public.save_employee_attendance_batch(date, jsonb) to authenticated;

-- Credit customers ledger
create table if not exists public.credit_customers (
  id uuid primary key default uuid_generate_v4(),
  customer_name text not null check (char_length(customer_name) <= 120),
  vehicle_no text check (char_length(vehicle_no) <= 32),
  amount_due numeric(14,2) not null default 0,
  last_payment date,
  notes text,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamp with time zone default timezone('utc'::text, now()),
  date date default public.meter_station_today(),
  mobile text check (mobile is null or char_length(trim(mobile)) <= 20),
  address text check (address is null or char_length(trim(address)) <= 500),
  prepaid_balance numeric(14,2) not null default 0 check (prepaid_balance >= 0),
  credit_limit numeric(14,2) check (credit_limit is null or credit_limit >= 0)
);

create index if not exists credit_amount_idx on public.credit_customers (amount_due desc);
create index if not exists credit_customers_created_at_idx on public.credit_customers (created_at desc);
create index if not exists credit_customers_date_idx on public.credit_customers (date desc);
create unique index if not exists credit_customers_name_mobile_unique
  on public.credit_customers (
    lower(trim(customer_name)),
    regexp_replace(mobile, '\D', '', 'g')
  )
  where nullif(regexp_replace(coalesce(mobile, ''), '\D', '', 'g'), '') is not null;

comment on table public.credit_customers is 'Credit ledger for fleet and institutional customers.';
comment on column public.credit_customers.date is
  'Fixed at creation. Opening balances are credit entries, so this date no longer moves day closing.';
comment on column public.credit_customers.credit_limit is
  'Optional cap. A sale over the limit warns the operator; it is not rejected.';
comment on column public.credit_customers.mobile is 'Customer mobile / phone (optional)';
comment on column public.credit_customers.address is 'Customer address (optional)';
comment on column public.credit_customers.prepaid_balance is
  'Advance from overpayment. Not granted to authenticated; sync_credit_customer_balances writes it. Net = amount_due - prepaid_balance.';
comment on column public.credit_customers.amount_due is
  'Outstanding from unsettled sales. Not granted to authenticated; sync_credit_customer_balances writes it.';

alter table public.credit_customers enable row level security;

-- SELECT: All authenticated users can view all records
drop policy if exists "credit_select_authenticated" on public.credit_customers;
drop policy if exists "credit_select_by_role" on public.credit_customers;
create policy "credit_select_authenticated" on public.credit_customers
  for select
  to authenticated
  using ((select public.is_supervisor_or_admin()));

-- INSERT: Users can only insert records owned by themselves
drop policy if exists "credit_insert_authenticated" on public.credit_customers;
drop policy if exists "credit_insert_own" on public.credit_customers;
create policy "credit_insert_own" on public.credit_customers
  for insert
  to authenticated
  with check (
    (select public.is_supervisor_or_admin()) and created_by = (select auth.uid())
  );

-- UPDATE: Supervisors and admins may edit contact fields. amount_due and
-- prepaid_balance are not granted to authenticated (see grants below).
drop policy if exists "credit_update_authenticated" on public.credit_customers;
drop policy if exists "credit_update_by_role" on public.credit_customers;
create policy "credit_update_by_role" on public.credit_customers
  for update
  to authenticated
  using ((select public.is_supervisor_or_admin()))
  with check ((select public.is_supervisor_or_admin()));

-- DELETE: Only admins can delete credit records (audit trail protection)
drop policy if exists "credit_delete_authenticated" on public.credit_customers;
drop policy if exists "credit_delete_admin" on public.credit_customers;
create policy "credit_delete_admin" on public.credit_customers
  for delete
  to authenticated
  using (
    (select public.is_admin())
  );

-- ============================================================================
-- CREDIT ENTRIES (one row per credit sale – Transaction Date = DSR date)
-- ============================================================================
create table if not exists public.credit_entries (
  id uuid primary key default uuid_generate_v4(),
  credit_customer_id uuid not null references public.credit_customers (id) on delete restrict,
  transaction_date date not null,
  fuel_type text not null check (fuel_type in ('MS', 'HSD')),
  quantity numeric(14,3) not null check (quantity > 0),
  amount numeric(14,2) not null check (amount > 0),
  amount_settled numeric(14,2) not null default 0 check (amount_settled >= 0),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamp with time zone default timezone('utc'::text, now()),
  employee_id uuid references public.employees (id) on delete set null,
  shift text check (shift is null or shift in ('morning', 'afternoon')),
  constraint credit_entries_settled_le_amount check (amount_settled <= amount),
  status text not null default 'posted' check (status in ('posted', 'cancelled')),
  entry_kind text not null default 'sale' check (entry_kind in ('sale', 'opening')),
  cancelled_at timestamptz,
  cancelled_by uuid references auth.users (id) on delete set null
);

create index if not exists credit_entries_customer_date_idx on public.credit_entries (credit_customer_id, transaction_date);
create index if not exists credit_entries_transaction_date_idx on public.credit_entries (transaction_date desc);
create index if not exists credit_entries_employee_date_idx
  on public.credit_entries (employee_id, transaction_date)
  where employee_id is not null;
create index if not exists credit_entries_open_fifo_idx
  on public.credit_entries (credit_customer_id, transaction_date, id)
  where amount_settled < amount;
create index if not exists credit_entries_shift_staff_idx
  on public.credit_entries (transaction_date, shift, employee_id)
  where employee_id is not null;

comment on table public.credit_entries is 'One row per credit sale. Transaction date = DSR date (business date of fuel delivery).';
comment on column public.credit_entries.transaction_date is 'Business date when fuel was dispensed on credit; drives DSR credit_today.';
comment on column public.credit_entries.amount_settled is
  'Amount already paid against this sale. Payment RPCs write it. authenticated has no insert or update on credit_entries.';
comment on column public.credit_entries.employee_id is
  'Optional: staff who gave credit during a shift register entry.';
comment on column public.credit_entries.shift is
  'Optional: morning/afternoon when entered from shift register.';
comment on column public.credit_entries.status is
  'posted, or cancelled only for a leftover row from before admin delete removed the record. Cancelled rows stay out of balances until an admin deletes them.';

alter table public.credit_entries enable row level security;

drop policy if exists "credit_entries_select_authenticated" on public.credit_entries;
create policy "credit_entries_select_authenticated" on public.credit_entries
  for select to authenticated using ((select public.is_supervisor_or_admin()));

drop policy if exists "credit_entries_insert_own" on public.credit_entries;
create policy "credit_entries_insert_own" on public.credit_entries
  for insert to authenticated with check (false);

drop policy if exists "credit_entries_update_by_role" on public.credit_entries;
create policy "credit_entries_update_by_role" on public.credit_entries
  for update to authenticated using (false) with check (false);

drop policy if exists "credit_entries_delete_admin" on public.credit_entries;
create policy "credit_entries_delete_admin" on public.credit_entries
  for delete to authenticated using (false);

revoke delete on table public.credit_entries from public, anon, authenticated;

-- Browser roles cannot write balances. Security-definer RPCs run as the owner.
revoke insert, update on table public.credit_customers from public, anon, authenticated;
revoke insert, update on table public.credit_entries from public, anon, authenticated;

grant insert (
  customer_name,
  vehicle_no,
  last_payment,
  notes,
  created_by,
  date,
  mobile,
  address
) on table public.credit_customers to authenticated;

grant update (
  customer_name,
  vehicle_no,
  last_payment,
  notes,
  mobile,
  address,
  credit_limit
) on table public.credit_customers to authenticated;

-- credit_entries: no column grants. add_credit_entry and the payment RPCs write the row.

create or replace function public.credit_entries_sync_amount_due()
returns trigger language plpgsql security definer
set search_path = public
as $$
declare
  v_customer_id uuid;
begin
  if coalesce(current_setting('app.skip_credit_sync', true), '') = 'true' then
    if tg_op = 'DELETE' then return old; else return new; end if;
  end if;
  if tg_op = 'DELETE' then
    v_customer_id := old.credit_customer_id;
  else
    v_customer_id := new.credit_customer_id;
  end if;
  perform public.sync_credit_customer_balances(v_customer_id);
  if tg_op = 'DELETE' then return old; else return new; end if;
end;
$$;

create or replace function public.sync_credit_customer_balances(p_credit_customer_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new_due numeric;
  v_prepaid numeric;
  v_payment_total numeric;
  v_settled_total numeric;
begin
  select
    coalesce(sum(amount - amount_settled), 0),
    coalesce(sum(amount_settled), 0)
  into v_new_due, v_settled_total
  from public.credit_entries
  where credit_customer_id = p_credit_customer_id
    and status = 'posted';

  select coalesce(sum(amount), 0) into v_payment_total
  from public.credit_payments
  where credit_customer_id = p_credit_customer_id
    and status = 'posted';

  v_prepaid := greatest(0, v_payment_total - v_settled_total);

  update public.credit_customers
  set amount_due = v_new_due, prepaid_balance = v_prepaid
  where id = p_credit_customer_id;
end;
$$;

comment on function public.sync_credit_customer_balances(uuid) is
  'Sync amount_due and prepaid_balance from credit_entries and credit_payments.';

revoke all on function public.sync_credit_customer_balances(uuid) from public;
revoke all on function public.sync_credit_customer_balances(uuid) from authenticated;

drop trigger if exists credit_entries_sync_trigger on public.credit_entries;
create trigger credit_entries_sync_trigger
  after insert or update or delete on public.credit_entries
  for each row execute function public.credit_entries_sync_amount_due();

-- ============================================================================
-- CREDIT PAYMENTS (collection = money received from credit; Settlement Date = date)
-- ============================================================================
create table if not exists public.credit_payments (
  id uuid primary key default uuid_generate_v4(),
  credit_customer_id uuid not null references public.credit_customers (id) on delete restrict,
  date date not null,
  amount numeric(14,2) not null check (amount > 0),
  note text check (char_length(note) <= 200),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamp with time zone default timezone('utc'::text, now()),
  payment_mode text check (payment_mode in ('Cash', 'UPI', 'Bank')),
  same_day_settlement boolean not null default false,
  status text not null default 'posted' check (status in ('posted', 'cancelled')),
  cancelled_at timestamptz,
  cancelled_by uuid references auth.users (id) on delete set null
);

create index if not exists credit_payments_date_idx on public.credit_payments (date desc);
create index if not exists credit_payments_customer_idx on public.credit_payments (credit_customer_id, date desc);
create index if not exists credit_payments_same_day_date_idx
  on public.credit_payments (date)
  where same_day_settlement;

comment on table public.credit_payments is 'Payments received from credit customers. Sum by date = collection for day closing.';
comment on column public.credit_payments.payment_mode is 'Mode of payment received (Settlement Date = date column).';
comment on column public.credit_payments.same_day_settlement is
  'When true, payment settles same-day credit: excluded from Collection, counted in Night cash / Phone pay.';
comment on column public.credit_payments.status is
  'posted, or cancelled only for a leftover row from before admin delete removed the record. Cancelled payments stay out of balances until an admin deletes them.';

alter table public.credit_payments enable row level security;

drop policy if exists "credit_payments_select_authenticated" on public.credit_payments;
create policy "credit_payments_select_authenticated" on public.credit_payments
  for select to authenticated using ((select public.is_supervisor_or_admin()));

drop policy if exists "credit_payments_insert_own" on public.credit_payments;
create policy "credit_payments_insert_own" on public.credit_payments
  for insert to authenticated with check (false);

drop policy if exists "credit_payments_update_by_role" on public.credit_payments;
create policy "credit_payments_update_by_role" on public.credit_payments
  for update to authenticated using (false) with check (false);

drop policy if exists "credit_payments_delete_admin" on public.credit_payments;
create policy "credit_payments_delete_admin" on public.credit_payments
  for delete to authenticated using (false);

revoke delete on table public.credit_payments from public, anon, authenticated;

-- ============================================================================
-- REMINDERS (station todos: credit follow-ups, calls, dated tasks)
-- ============================================================================
create table if not exists public.reminders (
  id uuid primary key default uuid_generate_v4(),
  title text not null
    check (char_length(trim(title)) between 1 and 200),
  notes text
    check (notes is null or char_length(notes) <= 2000),
  -- null due_date = undated todo (Backlog); set a date to treat as a reminder
  due_date date,
  priority text not null default 'normal'
    check (priority in ('low', 'normal', 'high')),
  reminder_type text not null default 'general'
    check (reminder_type in ('general', 'todo', 'credit_followup', 'call', 'payment', 'other')),
  status text not null default 'open'
    check (status in ('open', 'done', 'cancelled')),
  credit_customer_id uuid references public.credit_customers (id) on delete set null,
  completed_at timestamptz,
  completed_by uuid references auth.users (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default timezone('utc'::text, now()),
  updated_at timestamptz not null default timezone('utc'::text, now()),
  constraint reminders_completed_consistency check (
    (status = 'done' and completed_at is not null)
    or (status <> 'done' and completed_at is null and completed_by is null)
  )
);

create index if not exists reminders_open_due_idx
  on public.reminders (due_date asc nulls last, priority)
  where status = 'open';

create index if not exists reminders_open_backlog_idx
  on public.reminders (priority, created_at desc)
  where status = 'open' and due_date is null;

create index if not exists reminders_status_due_idx
  on public.reminders (status, due_date desc nulls last, created_at desc);

create index if not exists reminders_credit_customer_idx
  on public.reminders (credit_customer_id)
  where credit_customer_id is not null;

comment on table public.reminders is
  'Station tasks: dated reminders and undated todos (credit follow-ups, calls, general work).';

comment on column public.reminders.due_date is
  'When set, item is a dated reminder. Null = undated todo in Backlog (high priority still surfaces on dashboard).';

alter table public.reminders enable row level security;

drop policy if exists "reminders_select" on public.reminders;
create policy "reminders_select" on public.reminders
  for select to authenticated
  using ((select public.is_supervisor_or_admin()));

drop policy if exists "reminders_insert_own" on public.reminders;
create policy "reminders_insert_own" on public.reminders
  for insert to authenticated
  with check (
    (select public.is_supervisor_or_admin())
    and created_by = (select auth.uid())
  );

drop policy if exists "reminders_update_staff" on public.reminders;
create policy "reminders_update_staff" on public.reminders
  for update to authenticated
  using ((select public.is_supervisor_or_admin()))
  with check ((select public.is_supervisor_or_admin()));

drop policy if exists "reminders_delete_admin" on public.reminders;
drop policy if exists "reminders_delete_staff" on public.reminders;
create policy "reminders_delete_staff" on public.reminders
  for delete to authenticated
  using ((select public.is_supervisor_or_admin()));

-- ============================================================================
-- E-20 TESTING REGISTER (daily quality monitoring — Part A water dip + Part B 2-hourly)
-- ============================================================================
create table if not exists public.e20_testing_registers (
  id uuid primary key default uuid_generate_v4(),
  register_date date not null,
  retail_outlet_name text
    check (retail_outlet_name is null or char_length(trim(retail_outlet_name)) <= 200),
  cc_code text
    check (cc_code is null or char_length(trim(cc_code)) <= 32),
  certified boolean not null default false,
  certified_at timestamptz,
  dealer_sign_name text
    check (dealer_sign_name is null or char_length(trim(dealer_sign_name)) <= 120),
  remarks text
    check (remarks is null or char_length(remarks) <= 2000),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default timezone('utc'::text, now()),
  updated_at timestamptz not null default timezone('utc'::text, now()),
  constraint e20_testing_registers_date_unique unique (register_date),
  constraint e20_testing_registers_certified_consistency check (
    (certified = false and certified_at is null)
    or (certified = true)
  )
);

-- Unique(register_date) already indexes date lookups; no extra date index.

comment on table public.e20_testing_registers is
  'Daily E-20 Testing Register header (outlet, CC code, RO dealer certification).';

create table if not exists public.e20_water_checks (
  id uuid primary key default uuid_generate_v4(),
  register_id uuid not null references public.e20_testing_registers (id) on delete cascade,
  check_time time,
  tank_no text not null
    check (char_length(trim(tank_no)) between 1 and 64),
  opening_dip_mm numeric(10, 2),
  water_finding_mm numeric(10, 2),
  water_present boolean,
  corrective_action text
    check (corrective_action is null or char_length(corrective_action) <= 500),
  tested_by text
    check (tested_by is null or char_length(trim(tested_by)) <= 120),
  manager_signed boolean not null default false,
  sort_order smallint not null default 0,
  created_at timestamptz not null default timezone('utc'::text, now())
);

create index if not exists e20_water_checks_register_idx
  on public.e20_water_checks (register_id, sort_order);

comment on table public.e20_water_checks is
  'Part A — morning water check through tank dip (one row per product tank).';

create table if not exists public.e20_quality_checks (
  id uuid primary key default uuid_generate_v4(),
  register_id uuid not null references public.e20_testing_registers (id) on delete cascade,
  slot_no smallint not null
    check (slot_no between 1 and 12),
  check_time time not null,
  visual_appearance text
    check (visual_appearance is null or visual_appearance in ('clear_bright', 'hazy')),
  water_separation boolean,
  action_taken text
    check (action_taken is null or char_length(action_taken) <= 500),
  tested_by text
    check (tested_by is null or char_length(trim(tested_by)) <= 120),
  tester_signed boolean not null default false,
  created_at timestamptz not null default timezone('utc'::text, now()),
  constraint e20_quality_checks_register_slot unique (register_id, slot_no)
);

-- Unique(register_id, slot_no) covers register lookups; no extra quality index.

comment on table public.e20_quality_checks is
  'Part B — E-20 petrol quality monitoring every 2 hours (12 fixed slots).';

alter table public.e20_testing_registers enable row level security;
alter table public.e20_water_checks enable row level security;
alter table public.e20_quality_checks enable row level security;

-- Header: full CRUD (delete admin-only). Children: select only — writes go through save RPC.
drop policy if exists "e20_registers_select" on public.e20_testing_registers;
create policy "e20_registers_select" on public.e20_testing_registers
  for select to authenticated
  using ((select public.is_supervisor_or_admin()));

drop policy if exists "e20_registers_insert_own" on public.e20_testing_registers;
create policy "e20_registers_insert_own" on public.e20_testing_registers
  for insert to authenticated
  with check (
    (select public.is_supervisor_or_admin())
    and created_by = (select auth.uid())
  );

drop policy if exists "e20_registers_update_staff" on public.e20_testing_registers;
create policy "e20_registers_update_staff" on public.e20_testing_registers
  for update to authenticated
  using ((select public.is_supervisor_or_admin()))
  with check ((select public.is_supervisor_or_admin()));

drop policy if exists "e20_registers_delete_admin" on public.e20_testing_registers;
create policy "e20_registers_delete_admin" on public.e20_testing_registers
  for delete to authenticated
  using ((select public.is_admin()));

drop policy if exists "e20_water_select" on public.e20_water_checks;
drop policy if exists "e20_water_insert" on public.e20_water_checks;
drop policy if exists "e20_water_update" on public.e20_water_checks;
drop policy if exists "e20_water_delete" on public.e20_water_checks;
drop policy if exists "e20_water_delete_admin" on public.e20_water_checks;
create policy "e20_water_select" on public.e20_water_checks
  for select to authenticated
  using ((select public.is_supervisor_or_admin()));
-- DELETE needed so admin parent-row cascade is not blocked by RLS.
create policy "e20_water_delete_admin" on public.e20_water_checks
  for delete to authenticated
  using ((select public.is_admin()));

drop policy if exists "e20_quality_select" on public.e20_quality_checks;
drop policy if exists "e20_quality_insert" on public.e20_quality_checks;
drop policy if exists "e20_quality_update" on public.e20_quality_checks;
drop policy if exists "e20_quality_delete" on public.e20_quality_checks;
drop policy if exists "e20_quality_delete_admin" on public.e20_quality_checks;
create policy "e20_quality_select" on public.e20_quality_checks
  for select to authenticated
  using ((select public.is_supervisor_or_admin()));
create policy "e20_quality_delete_admin" on public.e20_quality_checks
  for delete to authenticated
  using ((select public.is_admin()));

-- Parse Yes/No/boolean text from JSON payloads.
create or replace function public.e20_parse_yes_no(p_val text)
returns boolean
language sql
immutable
as $$
  select case
    when p_val is null or btrim(p_val) = '' then null
    when lower(btrim(p_val)) in ('true', 'yes', 'y', '1', 't') then true
    when lower(btrim(p_val)) in ('false', 'no', 'n', '0', 'f') then false
    else null
  end;
$$;

-- Atomic save: upsert header, replace Part A/B via set-based inserts.
create or replace function public.save_e20_testing_register(
  p_date date,
  p_outlet_name text,
  p_cc_code text,
  p_water_checks jsonb,
  p_quality_checks jsonb,
  p_certified boolean default false,
  p_certified_at timestamptz default null,
  p_dealer_sign_name text default null,
  p_remarks text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  perform public.require_staff_access();

  if p_date is null then
    raise exception 'Register date is required';
  end if;

  insert into public.e20_testing_registers (
    register_date,
    retail_outlet_name,
    cc_code,
    certified,
    certified_at,
    dealer_sign_name,
    remarks,
    created_by,
    updated_at
  )
  values (
    p_date,
    nullif(btrim(coalesce(p_outlet_name, '')), ''),
    nullif(btrim(coalesce(p_cc_code, '')), ''),
    coalesce(p_certified, false),
    case
      when coalesce(p_certified, false)
        then coalesce(p_certified_at, timezone('utc'::text, now()))
      else null
    end,
    nullif(btrim(coalesce(p_dealer_sign_name, '')), ''),
    nullif(btrim(coalesce(p_remarks, '')), ''),
    auth.uid(),
    timezone('utc'::text, now())
  )
  on conflict (register_date) do update set
    retail_outlet_name = excluded.retail_outlet_name,
    cc_code = excluded.cc_code,
    certified = excluded.certified,
    certified_at = excluded.certified_at,
    dealer_sign_name = excluded.dealer_sign_name,
    remarks = excluded.remarks,
    updated_at = excluded.updated_at
  returning id into v_id;

  delete from public.e20_water_checks where register_id = v_id;
  delete from public.e20_quality_checks where register_id = v_id;

  if p_water_checks is not null and jsonb_typeof(p_water_checks) = 'array' then
    insert into public.e20_water_checks (
      register_id,
      check_time,
      tank_no,
      opening_dip_mm,
      water_finding_mm,
      water_present,
      corrective_action,
      tested_by,
      manager_signed,
      sort_order
    )
    select
      v_id,
      nullif(btrim(coalesce(t.value->>'check_time', '')), '')::time,
      btrim(t.value->>'tank_no'),
      nullif(btrim(coalesce(t.value->>'opening_dip_mm', '')), '')::numeric,
      nullif(btrim(coalesce(t.value->>'water_finding_mm', '')), '')::numeric,
      public.e20_parse_yes_no(t.value->>'water_present'),
      nullif(btrim(coalesce(t.value->>'corrective_action', '')), ''),
      nullif(btrim(coalesce(t.value->>'tested_by', '')), ''),
      coalesce(public.e20_parse_yes_no(t.value->>'manager_signed'), false),
      coalesce(nullif(t.value->>'sort_order', '')::smallint, (t.ord - 1)::smallint)
    from jsonb_array_elements(p_water_checks) with ordinality as t(value, ord)
    where nullif(btrim(coalesce(t.value->>'tank_no', '')), '') is not null;
  end if;

  if p_quality_checks is not null and jsonb_typeof(p_quality_checks) = 'array' then
    insert into public.e20_quality_checks (
      register_id,
      slot_no,
      check_time,
      visual_appearance,
      water_separation,
      action_taken,
      tested_by,
      tester_signed
    )
    select
      v_id,
      (t.value->>'slot_no')::smallint,
      btrim(t.value->>'check_time')::time,
      nullif(btrim(coalesce(t.value->>'visual_appearance', '')), ''),
      public.e20_parse_yes_no(t.value->>'water_separation'),
      nullif(btrim(coalesce(t.value->>'action_taken', '')), ''),
      nullif(btrim(coalesce(t.value->>'tested_by', '')), ''),
      coalesce(
        public.e20_parse_yes_no(coalesce(t.value->>'tester_signed', t.value->>'signed')),
        false
      )
    from jsonb_array_elements(p_quality_checks) as t(value)
    where t.value->>'slot_no' is not null
      and nullif(btrim(coalesce(t.value->>'check_time', '')), '') is not null
      and (
        nullif(btrim(coalesce(t.value->>'visual_appearance', '')), '') is not null
        or public.e20_parse_yes_no(t.value->>'water_separation') is not null
        or nullif(btrim(coalesce(t.value->>'tested_by', '')), '') is not null
        or nullif(btrim(coalesce(t.value->>'action_taken', '')), '') is not null
        or coalesce(
          public.e20_parse_yes_no(coalesce(t.value->>'tester_signed', t.value->>'signed')),
          false
        )
      );
  end if;

  return v_id;
end;
$$;

comment on function public.save_e20_testing_register(date, text, text, jsonb, jsonb, boolean, timestamptz, text, text) is
  'Upsert daily E-20 Testing Register and replace Part A/B rows (set-based). Staff only.';

grant execute on function public.save_e20_testing_register(date, text, text, jsonb, jsonb, boolean, timestamptz, text, text) to authenticated;
grant execute on function public.e20_parse_yes_no(text) to authenticated;

grant select, insert, update, delete on public.e20_testing_registers to authenticated;
grant select, delete on public.e20_water_checks to authenticated;
grant select, delete on public.e20_quality_checks to authenticated;

-- ============================================================================
-- DAY CLOSING (night cash, phone pay, computed short)
-- Formula: (Total sale + Collection + Short previous) - (Night cash + Phone pay + Credit + Expenses) = Today's short
-- ============================================================================
create table if not exists public.day_closing (
  id uuid primary key default uuid_generate_v4(),
  date date not null unique,
  night_cash numeric(14,2) not null default 0 check (night_cash >= 0),
  phone_pay numeric(14,2) not null default 0 check (phone_pay >= 0),
  short_today numeric(14,2),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamp with time zone default timezone('utc'::text, now()),
  updated_at timestamp with time zone default timezone('utc'::text, now()),
  total_sale numeric(14,2),
  collection numeric(14,2),
  short_previous numeric(14,2),
  credit_today numeric(14,2),
  expenses_today numeric(14,2),
  closing_reference text,
  remarks text,
  night_cash_collection_id uuid, -- FK added after night_cash_collections is created
  certified boolean not null default false,
  certified_at timestamptz,
  certified_by uuid references auth.users (id) on delete set null,
  certified_by_name text check (certified_by_name is null or char_length(trim(certified_by_name)) <= 120),
  revoke_reason text check (revoke_reason is null or char_length(trim(revoke_reason)) between 3 and 500),
  constraint day_closing_certified_consistency check (
    (certified = false and certified_at is null and certified_by is null and certified_by_name is null)
    or (certified = true and certified_at is not null)
  )
);

create index if not exists day_closing_date_idx on public.day_closing (date desc);
create unique index if not exists day_closing_closing_reference_idx on public.day_closing (closing_reference) where closing_reference is not null;
create index if not exists day_closing_uncertified_idx on public.day_closing (date desc) where certified = false;

comment on table public.day_closing is 'Daily cash closing: night cash (hard cash), phone pay (UPI). short_today is computed from formula and stored for next day short_previous.';
comment on column public.day_closing.night_cash is 'Hard cash counted at day end.';
comment on column public.day_closing.phone_pay is 'Money received through PhonePe/UPI.';
comment on column public.day_closing.short_today is 'Computed: (total_sale + collection + short_previous) - (night_cash + phone_pay + credit + expenses). Stored for next day short_previous.';
comment on column public.day_closing.total_sale is 'Total sale (₹) at closing – snapshot for accounting.';
comment on column public.day_closing.collection is 'Collection from credit (₹) at closing – snapshot.';
comment on column public.day_closing.short_previous is 'Short carried from previous day (₹) – snapshot.';
comment on column public.day_closing.credit_today is 'New credit (₹) that day – snapshot.';
comment on column public.day_closing.expenses_today is 'Expenses (₹) that day – snapshot.';
comment on column public.day_closing.closing_reference is 'Unique reference for accounting (e.g. DC-2026-00001).';
comment on column public.day_closing.remarks is 'Optional remarks at closing.';
comment on column public.day_closing.certified is 'True after an admin acknowledges the saved statement. While true, figures are frozen for everyone until revoke.';
comment on column public.day_closing.certified_at is 'When the admin certified this closing.';
comment on column public.day_closing.certified_by is 'auth.users.id of the admin who certified.';
comment on column public.day_closing.certified_by_name is 'Display name (or email) snapshot of the certifying admin.';
comment on column public.day_closing.revoke_reason is 'Why certification was removed. Required when an admin revokes. The audit row is written even if the audit flag is off.';

alter table public.day_closing enable row level security;

drop policy if exists "day_closing_select_authenticated" on public.day_closing;
create policy "day_closing_select_authenticated" on public.day_closing
  for select to authenticated using ((select public.is_supervisor_or_admin()));

drop policy if exists "day_closing_insert_own" on public.day_closing;
create policy "day_closing_insert_own" on public.day_closing
  for insert to authenticated with check (false);

create or replace function public.day_closing_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = timezone('utc'::text, now());
  return new;
end;
$$;
drop trigger if exists day_closing_updated_at_trigger on public.day_closing;
create trigger day_closing_updated_at_trigger
  before update on public.day_closing
  for each row execute function public.day_closing_updated_at();

-- ============================================================================
-- NIGHT CASH COLLECTIONS (physical pickup register)
-- ============================================================================
create table if not exists public.night_cash_collections (
  id uuid primary key default uuid_generate_v4(),
  collection_reference text not null,
  from_date date not null,
  to_date date not null,
  day_count integer not null check (day_count > 0),
  total_amount numeric(14,2) not null check (total_amount >= 0),
  remarks text check (char_length(remarks) <= 500),
  collected_by uuid references auth.users (id) on delete set null,
  collected_at timestamp with time zone not null default timezone('utc'::text, now()),
  created_at timestamp with time zone default timezone('utc'::text, now()),
  check (from_date <= to_date)
);

create unique index if not exists night_cash_collections_reference_idx
  on public.night_cash_collections (collection_reference);

create index if not exists night_cash_collections_collected_at_idx
  on public.night_cash_collections (collected_at desc);

comment on table public.night_cash_collections is
  'Register of physical night cash pickups from the pump. Immutable via the app once recorded.';
comment on column public.night_cash_collections.collection_reference is
  'Unique reference for the register (e.g. NCC-2026-00001).';
comment on column public.night_cash_collections.total_amount is
  'Sum of night_cash from all linked day_closing rows in the collection period.';

alter table public.night_cash_collections enable row level security;

drop policy if exists "night_cash_collections_select_authenticated" on public.night_cash_collections;
create policy "night_cash_collections_select_authenticated" on public.night_cash_collections
  for select to authenticated using ((select public.is_supervisor_or_admin()));

alter table public.day_closing drop constraint if exists day_closing_night_cash_collection_id_fkey;
alter table public.day_closing
  add constraint day_closing_night_cash_collection_id_fkey
  foreign key (night_cash_collection_id) references public.night_cash_collections (id) on delete restrict;

create index if not exists day_closing_night_cash_collection_idx
  on public.day_closing (night_cash_collection_id)
  where night_cash_collection_id is not null;

comment on column public.day_closing.night_cash_collection_id is
  'When set, night cash was collected. Supervisors cannot edit; admins may still modify unless the closing is certified.';

drop policy if exists "day_closing_update_by_role" on public.day_closing;
create policy "day_closing_update_by_role" on public.day_closing
  for update to authenticated using (false) with check (false);

drop policy if exists "day_closing_delete_admin" on public.day_closing;
create policy "day_closing_delete_admin" on public.day_closing
  for delete to authenticated using (false);

create or replace function public.day_closing_block_collected_mutation()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    if coalesce(old.certified, false) then
      raise exception
        'Day closing for % is certified and locked. Revoke certification before deleting it.',
        old.date;
    end if;
    if old.night_cash_collection_id is not null then
      raise exception
        'Day closing for % is locked: night cash was collected. Remove the collection in the database first.',
        old.date;
    end if;
    return old;
  end if;

  if coalesce(old.certified, false) then
    -- Revoke: only certification columns may change.
    if not coalesce(new.certified, false) then
      if new.night_cash is distinct from old.night_cash
         or new.phone_pay is distinct from old.phone_pay
         or new.short_today is distinct from old.short_today
         or new.total_sale is distinct from old.total_sale
         or new.collection is distinct from old.collection
         or new.short_previous is distinct from old.short_previous
         or new.credit_today is distinct from old.credit_today
         or new.expenses_today is distinct from old.expenses_today
         or new.remarks is distinct from old.remarks
         or new.closing_reference is distinct from old.closing_reference
         or new.night_cash_collection_id is distinct from old.night_cash_collection_id
      then
        raise exception
          'Day closing for % is certified and locked. Revoke certification before changing it.',
          old.date;
      end if;
      return new;
    end if;

    -- Stay certified: allow night-cash collection link only.
    if new.night_cash is distinct from old.night_cash
       or new.phone_pay is distinct from old.phone_pay
       or new.short_today is distinct from old.short_today
       or new.total_sale is distinct from old.total_sale
       or new.collection is distinct from old.collection
       or new.short_previous is distinct from old.short_previous
       or new.credit_today is distinct from old.credit_today
       or new.expenses_today is distinct from old.expenses_today
       or new.remarks is distinct from old.remarks
       or new.closing_reference is distinct from old.closing_reference
       or new.certified_at is distinct from old.certified_at
       or new.certified_by is distinct from old.certified_by
       or new.certified_by_name is distinct from old.certified_by_name
    then
      raise exception
        'Day closing for % is certified and locked. Revoke certification before changing it.',
        old.date;
    end if;
  end if;

  if old.night_cash_collection_id is not null then
    if not public.is_admin() then
      raise exception
        'Day closing for % is locked: night cash was collected (ref %). Only an admin can modify it.',
        old.date,
        (select collection_reference from public.night_cash_collections where id = old.night_cash_collection_id);
    end if;
    if new.night_cash_collection_id is distinct from old.night_cash_collection_id then
      raise exception 'Cannot change night cash collection link on a collected day closing.';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists day_closing_block_collected_mutation_trigger on public.day_closing;
create trigger day_closing_block_collected_mutation_trigger
  before update or delete on public.day_closing
  for each row execute function public.day_closing_block_collected_mutation();

-- Shared day-closing totals (used by get_day_closing_breakdown and save_day_closing)
create or replace function public.day_closing_short(
  p_total_sale numeric,
  p_collection numeric,
  p_short_previous numeric,
  p_night_cash numeric,
  p_phone_pay numeric,
  p_credit_today numeric,
  p_expenses_today numeric
)
returns numeric
language sql
immutable
parallel safe
set search_path = public
as $$
  select (p_total_sale + p_collection + p_short_previous)
       - (p_night_cash + p_phone_pay + p_credit_today + p_expenses_today);
$$;

comment on function public.day_closing_short(numeric, numeric, numeric, numeric, numeric, numeric, numeric) is
  'Today''s short: (total sale + collection + short previous) - (night cash + phone pay + credit + expenses). Positive = shortage. The one copy of the formula (docs/DAY_CLOSING.md).';

revoke all on function public.day_closing_short(numeric, numeric, numeric, numeric, numeric, numeric, numeric) from public, anon;

grant execute on function public.day_closing_short(numeric, numeric, numeric, numeric, numeric, numeric, numeric) to authenticated;

create or replace function public.compute_day_closing_components(p_date date)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_total_sale numeric := 0;
  v_collection numeric := 0;
  v_short_previous numeric := 0;
  v_credit_ledger numeric := 0;
  v_credit_shift numeric := 0;
  v_credit_shift_gross numeric := 0;
  v_expenses_ledger numeric := 0;
  v_expenses_shift numeric := 0;
  v_shift_cash numeric := 0;
  v_shift_phone numeric := 0;
  v_same_day_settle numeric := 0;
  v_same_day_cash numeric := 0;
  v_same_day_upi numeric := 0;
  v_same_day_bank numeric := 0;
  v_payments_raw numeric := 0;
  v_credit_entries numeric := 0;
  v_credit_legacy numeric := 0;
  v_pay_cash numeric := 0;
  v_pay_upi numeric := 0;
  v_same_day_credit_reduce numeric := 0;
  v_open_credit numeric := 0;
begin
  perform public.require_staff_access();

  select coalesce(sum(
    coalesce(v_row.total_sales, 0)
    * case
        when v_row.product = 'petrol' then coalesce(v_row.petrol_rate, 0)
        when v_row.product = 'diesel' then coalesce(v_row.diesel_rate, 0)
        else 0
      end
  ), 0) into v_total_sale
  from (
    select distinct on (product)
      product, total_sales, petrol_rate, diesel_rate
    from public.dsr
    where date = p_date
    order by product, created_at desc nulls last, id desc
  ) v_row;

  with pay as (
    select
      credit_customer_id,
      sum(amount) as pay_today,
      sum(amount) filter (where coalesce(same_day_settlement, false)) as same_day_pay,
      sum(amount) filter (where not coalesce(same_day_settlement, false)) as collection_pay,
      sum(amount) filter (where lower(trim(coalesce(payment_mode, 'Cash'))) = 'cash') as pay_cash,
      sum(amount) filter (where lower(trim(coalesce(payment_mode, ''))) = 'upi') as pay_upi,
      sum(amount) filter (
        where coalesce(same_day_settlement, false)
          and lower(trim(coalesce(payment_mode, 'Cash'))) = 'cash'
      ) as same_day_cash,
      sum(amount) filter (
        where coalesce(same_day_settlement, false)
          and lower(trim(coalesce(payment_mode, ''))) = 'upi'
      ) as same_day_upi,
      sum(amount) filter (
        where coalesce(same_day_settlement, false)
          and lower(trim(coalesce(payment_mode, ''))) = 'bank'
      ) as same_day_bank
    from public.credit_payments
    where date = p_date
      and status = 'posted'
    group by credit_customer_id
  ),
  cred as (
    select
      credit_customer_id,
      sum(amount) as credit_today,
      sum(amount) filter (where employee_id is not null and shift is not null) as credit_shift
    from public.credit_entries
    where transaction_date = p_date
      and status = 'posted'
    group by credit_customer_id
  ),
  split as (
    select
      coalesce(p.pay_today, 0) as pay_today,
      coalesce(p.collection_pay, 0) as collection_pay,
      coalesce(p.same_day_pay, 0) as same_day_pay,
      coalesce(p.pay_cash, 0) as pay_cash,
      coalesce(p.pay_upi, 0) as pay_upi,
      coalesce(p.same_day_cash, 0) as same_day_cash,
      coalesce(p.same_day_upi, 0) as same_day_upi,
      coalesce(p.same_day_bank, 0) as same_day_bank,
      coalesce(c.credit_today, 0) as credit_today,
      coalesce(c.credit_shift, 0) as credit_shift,
      least(coalesce(p.same_day_pay, 0), coalesce(c.credit_today, 0)) as same_day_credit_reduce
    from pay p
    full outer join cred c using (credit_customer_id)
  )
  select
    coalesce(sum(pay_today), 0),
    coalesce(sum(collection_pay), 0),
    coalesce(sum(pay_cash), 0),
    coalesce(sum(pay_upi), 0),
    coalesce(sum(credit_today), 0),
    coalesce(sum(credit_shift), 0),
    coalesce(sum(same_day_pay), 0),
    coalesce(sum(same_day_cash), 0),
    coalesce(sum(same_day_upi), 0),
    coalesce(sum(same_day_bank), 0),
    coalesce(sum(same_day_credit_reduce), 0)
  into
    v_payments_raw, v_collection,
    v_pay_cash, v_pay_upi,
    v_credit_entries, v_credit_shift_gross,
    v_same_day_settle, v_same_day_cash, v_same_day_upi, v_same_day_bank,
    v_same_day_credit_reduce
  from split;

  select coalesce(sum(c.amount_due), 0) into v_credit_legacy
  from public.credit_customers c
  where c.date = p_date
    and not exists (
      select 1 from public.credit_entries e
      where e.credit_customer_id = c.id and e.status = 'posted'
    );

  v_open_credit := greatest(v_credit_entries - v_same_day_credit_reduce, 0);
  v_credit_ledger := v_open_credit + v_credit_legacy;

  select short_today into v_short_previous
  from public.day_closing where date = p_date - interval '1 day' limit 1;
  v_short_previous := coalesce(v_short_previous, 0);

  v_credit_shift := least(v_credit_shift_gross, v_open_credit);

  select coalesce(sum(amount), 0) into v_expenses_ledger
  from public.expenses where date = p_date;

  select coalesce(sum(amount), 0) into v_expenses_shift
  from public.expenses
  where date = p_date and employee_id is not null and shift is not null;

  select coalesce(sum(cash_collected), 0), coalesce(sum(phone_pay), 0)
  into v_shift_cash, v_shift_phone
  from public.meter_shift_cash
  where reading_date = p_date;

  return jsonb_build_object(
    'total_sale', coalesce(v_total_sale, 0),
    'collection', coalesce(v_collection, 0),
    'short_previous', coalesce(v_short_previous, 0),
    'credit_today', coalesce(v_credit_ledger, 0),
    'expenses_today', coalesce(v_expenses_ledger, 0),
    'credit_ledger', coalesce(v_credit_ledger, 0) - coalesce(v_credit_shift, 0),
    'credit_shift', coalesce(v_credit_shift, 0),
    'credit_shift_gross', coalesce(v_credit_shift_gross, 0),
    'expenses_ledger', coalesce(v_expenses_ledger, 0) - coalesce(v_expenses_shift, 0),
    'expenses_shift', coalesce(v_expenses_shift, 0),
    'shift_cash_total', coalesce(v_shift_cash, 0),
    'shift_phone_pay_total', coalesce(v_shift_phone, 0),
    'same_day_settle', coalesce(v_same_day_settle, 0),
    'same_day_settle_cash', coalesce(v_same_day_cash, 0),
    'same_day_settle_upi', coalesce(v_same_day_upi, 0),
    'same_day_settle_bank', coalesce(v_same_day_bank, 0),
    'settle_cash_total', coalesce(v_pay_cash, 0),
    'settle_upi_total', coalesce(v_pay_upi, 0),
    'suggested_night_cash', coalesce(v_shift_cash, 0) + coalesce(v_pay_cash, 0),
    'suggested_phone_pay', coalesce(v_shift_phone, 0) + coalesce(v_pay_upi, 0)
  );
end;
$$;

comment on function public.compute_day_closing_components(date) is
  'Day closing: credit_today = open credit (same-day settled excluded). credit_shift_gross = shift register credit for shift short.';



create or replace function public.recascade_day_closing_short_from(p_from_date date)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_row record;
  v_components jsonb;
  v_total_sale numeric;
  v_collection numeric;
  v_short_previous numeric;
  v_credit_today numeric;
  v_expenses_today numeric;
  v_short_today numeric;
begin
  for v_row in
    select date, night_cash, phone_pay, certified,
           total_sale, collection, short_previous, credit_today, expenses_today, short_today
    from public.day_closing
    where date > p_from_date
    order by date asc
  loop
    -- A certified day is frozen, so nothing after it can change through this chain.
    if coalesce(v_row.certified, false) then
      exit;
    end if;

    v_components := public.compute_day_closing_components(v_row.date);
    v_total_sale := coalesce((v_components->>'total_sale')::numeric, 0);
    v_collection := coalesce((v_components->>'collection')::numeric, 0);
    v_short_previous := coalesce((v_components->>'short_previous')::numeric, 0);
    v_credit_today := coalesce((v_components->>'credit_today')::numeric, 0);
    v_expenses_today := coalesce((v_components->>'expenses_today')::numeric, 0);
    v_short_today := public.day_closing_short(
      v_total_sale, v_collection, v_short_previous, v_row.night_cash, v_row.phone_pay, v_credit_today, v_expenses_today);

    -- Columns are numeric(14,2) and round on store; compare at that scale.
    if v_row.total_sale is not distinct from round(v_total_sale, 2)
       and v_row.collection is not distinct from round(v_collection, 2)
       and v_row.short_previous is not distinct from round(v_short_previous, 2)
       and v_row.credit_today is not distinct from round(v_credit_today, 2)
       and v_row.expenses_today is not distinct from round(v_expenses_today, 2)
       and v_row.short_today is not distinct from round(v_short_today, 2)
    then
      -- Later days read only this day's short_today, which did not move: the chain stops here.
      exit;
    end if;

    update public.day_closing set
      total_sale = v_total_sale,
      collection = v_collection,
      short_previous = v_short_previous,
      credit_today = v_credit_today,
      expenses_today = v_expenses_today,
      short_today = v_short_today
    where date = v_row.date;
  end loop;
end;
$$;

comment on function public.recascade_day_closing_short_from(date) is
  'After a day closing overwrite, recalculate the short chain for later dates. Stops at the first certified day or the first day whose totals are unchanged, since later days depend only on the previous day''s short_today.';

grant execute on function public.recascade_day_closing_short_from(date) to service_role;
revoke all on function public.recascade_day_closing_short_from(date) from public;
revoke all on function public.recascade_day_closing_short_from(date) from authenticated;

create or replace function public.raise_if_day_closing_certified(p_date date)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if p_date is null then
    return;
  end if;
  if exists (
    select 1
    from public.day_closing
    where date = p_date
      and coalesce(certified, false)
  ) then
    raise exception
      'Day closing for % is certified and locked. Revoke certification before changing it.',
      p_date;
  end if;
end;
$$;

comment on function public.raise_if_day_closing_certified(date) is
  'Raise when the date''s day closing is certified. Used by save/sync/delete paths.';

revoke all on function public.raise_if_day_closing_certified(date) from public;
revoke all on function public.raise_if_day_closing_certified(date) from authenticated;

-- RPC: Get day closing breakdown; when already_saved returns stored snapshot (for accounting)
create or replace function public.get_day_closing_breakdown(p_date date)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_components jsonb;
  v_existing record;
  v_collection_ref text;
  v_already_saved boolean := false;
  v_can_overwrite boolean := false;
  v_night_cash_collected boolean := false;
  v_certified boolean := false;
  v_use_snapshot boolean := false;
  v_expenses_today numeric := 0;
  v_total_sale numeric := 0;
  v_collection numeric := 0;
  v_short_previous numeric := 0;
  v_credit_today numeric := 0;
  v_shift_cash numeric := 0;
  v_shift_phone numeric := 0;
  v_settle_cash numeric := 0;
  v_settle_upi numeric := 0;
  v_suggested_cash numeric := 0;
  v_suggested_phone numeric := 0;
  v_saved_cash numeric := null;
  v_saved_phone numeric := null;
  v_petrol_done boolean := false;
  v_diesel_done boolean := false;
  v_morning_done boolean := false;
  v_afternoon_done boolean := false;
begin
  perform public.require_staff_access();

  select dc.total_sale, dc.collection, dc.short_previous, dc.credit_today, dc.expenses_today,
         dc.night_cash, dc.phone_pay, dc.short_today, dc.closing_reference, dc.remarks,
         dc.certified, dc.certified_at, dc.certified_by_name,
         dc.night_cash_collection_id, ncc.collection_reference
  into v_existing
  from public.day_closing dc
  left join public.night_cash_collections ncc on ncc.id = dc.night_cash_collection_id
  where dc.date = p_date
  limit 1;

  v_already_saved := found;
  v_night_cash_collected := v_already_saved and v_existing.night_cash_collection_id is not null;
  v_certified := v_already_saved and coalesce(v_existing.certified, false);
  v_collection_ref := v_existing.collection_reference;
  v_can_overwrite := v_already_saved and not v_certified and (
    public.is_admin()
    or not v_night_cash_collected
  );
  v_use_snapshot := v_already_saved and v_existing.total_sale is not null and not v_can_overwrite;

  v_components := public.compute_day_closing_components(p_date);
  v_shift_cash := coalesce((v_components->>'shift_cash_total')::numeric, 0);
  v_shift_phone := coalesce((v_components->>'shift_phone_pay_total')::numeric, 0);
  v_settle_cash := coalesce((v_components->>'settle_cash_total')::numeric, 0);
  v_settle_upi := coalesce((v_components->>'settle_upi_total')::numeric, 0);
  -- Authoritative suggestion: always shift + settles (ignore stale keys)
  v_suggested_cash := v_shift_cash + v_settle_cash;
  v_suggested_phone := v_shift_phone + v_settle_upi;

  -- Readiness: a meter sheet counts once its closing readings are entered (not just a blank row).
  select exists (
    select 1 from public.dsr_petrol d where d.date = p_date
      and (d.closing_pump1_nozzle1 + d.closing_pump1_nozzle2 + d.closing_pump2_nozzle1 + d.closing_pump2_nozzle2) > 0
  ) into v_petrol_done;
  select exists (
    select 1 from public.dsr_diesel d where d.date = p_date
      and (d.closing_pump1_nozzle1 + d.closing_pump1_nozzle2 + d.closing_pump2_nozzle1 + d.closing_pump2_nozzle2) > 0
  ) into v_diesel_done;
  select exists (select 1 from public.meter_shift_cash m where m.reading_date = p_date and m.shift = 'morning')
    into v_morning_done;
  select exists (select 1 from public.meter_shift_cash m where m.reading_date = p_date and m.shift = 'afternoon')
    into v_afternoon_done;

  if v_already_saved then
    v_saved_cash := coalesce(v_existing.night_cash, 0);
    v_saved_phone := coalesce(v_existing.phone_pay, 0);
  end if;

  if v_use_snapshot then
    v_total_sale := coalesce(v_existing.total_sale, 0);
    v_collection := coalesce(v_existing.collection, 0);
    v_short_previous := coalesce(v_existing.short_previous, 0);
    v_credit_today := coalesce(v_existing.credit_today, 0);
    v_expenses_today := coalesce(v_existing.expenses_today, 0);
  else
    v_total_sale := coalesce((v_components->>'total_sale')::numeric, 0);
    v_collection := coalesce((v_components->>'collection')::numeric, 0);
    v_short_previous := coalesce((v_components->>'short_previous')::numeric, 0);
    v_credit_today := coalesce((v_components->>'credit_today')::numeric, 0);
    v_expenses_today := coalesce((v_components->>'expenses_today')::numeric, 0);
  end if;

  return jsonb_build_object(
    'date', p_date,
    'total_sale', v_total_sale,
    'collection', v_collection,
    'short_previous', v_short_previous,
    'credit_today', v_credit_today,
    'expenses_today', v_expenses_today,
    'credit_ledger', coalesce((v_components->>'credit_ledger')::numeric, 0),
    'credit_shift', coalesce((v_components->>'credit_shift')::numeric, 0),
    'credit_shift_gross', coalesce((v_components->>'credit_shift_gross')::numeric, 0),
    'expenses_ledger', coalesce((v_components->>'expenses_ledger')::numeric, 0),
    'expenses_shift', coalesce((v_components->>'expenses_shift')::numeric, 0),
    'shift_cash_total', v_shift_cash,
    'shift_phone_pay_total', v_shift_phone,
    'same_day_settle', coalesce((v_components->>'same_day_settle')::numeric, 0),
    'same_day_settle_cash', coalesce((v_components->>'same_day_settle_cash')::numeric, 0),
    'same_day_settle_upi', coalesce((v_components->>'same_day_settle_upi')::numeric, 0),
    'same_day_settle_bank', coalesce((v_components->>'same_day_settle_bank')::numeric, 0),
    'settle_cash_total', v_settle_cash,
    'settle_upi_total', v_settle_upi,
    'suggested_night_cash', v_suggested_cash,
    'suggested_phone_pay', v_suggested_phone,
    'saved_night_cash', v_saved_cash,
    'saved_phone_pay', v_saved_phone,
    'snapshot', v_use_snapshot,
    -- Already saved: always return registered amounts. Suggestions stay in suggested_*.
    'night_cash', case
      when v_already_saved then v_saved_cash
      else v_suggested_cash
    end,
    'phone_pay', case
      when v_already_saved then v_saved_phone
      else v_suggested_phone
    end,
    'short_today', case when v_already_saved then coalesce(v_existing.short_today, 0) else null end,
    'closing_reference', case when v_already_saved then v_existing.closing_reference else null end,
    'remarks', case when v_already_saved then v_existing.remarks else null end,
    'already_saved', v_already_saved,
    'can_overwrite', v_can_overwrite,
    'night_cash_collected', v_night_cash_collected,
    'night_cash_collection_reference', v_collection_ref,
    'certified', v_certified,
    'certified_at', case when v_certified then v_existing.certified_at else null end,
    'certified_by_name', case when v_certified then v_existing.certified_by_name else null end,
    'can_certify', v_already_saved and not v_certified and public.is_admin(),
    'readiness', jsonb_build_object(
      'petrol', v_petrol_done,
      'diesel', v_diesel_done,
      'shift_morning', v_morning_done,
      'shift_afternoon', v_afternoon_done,
      'complete', v_petrol_done and v_diesel_done and v_morning_done and v_afternoon_done
    )
  );
end;
$$;

comment on function public.get_day_closing_breakdown(date) is
  'Day closing breakdown. Certified days return the frozen snapshot; can_overwrite is false for everyone until revoke. readiness reports whether petrol, diesel and both shifts are entered.';


-- RPC: Available (uncollected) night cash summary
create or replace function public.get_night_cash_available()
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_total numeric := 0;
  v_count int := 0;
  v_from date;
  v_to date;
  v_days jsonb;
begin
  perform public.require_staff_access();

  select
    coalesce(sum(night_cash), 0),
    count(*)::int,
    min(date),
    max(date),
    coalesce(jsonb_agg(
      jsonb_build_object(
        'date', date,
        'night_cash', night_cash,
        'closing_reference', closing_reference
      ) order by date asc
    ), '[]'::jsonb)
  into v_total, v_count, v_from, v_to, v_days
  from public.day_closing
  where night_cash_collection_id is null;

  return jsonb_build_object(
    'total_available', coalesce(v_total, 0),
    'day_count', coalesce(v_count, 0),
    'from_date', v_from,
    'to_date', v_to,
    'days', v_days
  );
end;
$$;

comment on function public.get_night_cash_available() is
  'Sum of uncollected night cash from saved day closings, with per-day breakdown.';

create or replace function public.preview_night_cash_collection(
  p_from_date date,
  p_to_date date
)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_included jsonb;
  v_total numeric := 0;
  v_count int := 0;
  v_collected_count int := 0;
  v_missing_count int := 0;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can preview night cash collection';
  end if;

  if p_from_date is null or p_to_date is null then
    raise exception 'from_date and to_date are required';
  end if;
  if p_from_date > p_to_date then
    raise exception 'from_date must be on or before to_date';
  end if;

  select
    coalesce(jsonb_agg(
      jsonb_build_object(
        'date', dc.date,
        'night_cash', dc.night_cash,
        'closing_reference', dc.closing_reference
      ) order by dc.date asc
    ) filter (where dc.night_cash_collection_id is null), '[]'::jsonb),
    coalesce(sum(dc.night_cash) filter (where dc.night_cash_collection_id is null), 0),
    count(*) filter (where dc.night_cash_collection_id is null)::int,
    count(*) filter (where dc.night_cash_collection_id is not null)::int
  into v_included, v_total, v_count, v_collected_count
  from public.day_closing dc
  where dc.date between p_from_date and p_to_date;

  v_missing_count := (p_to_date - p_from_date + 1) - v_count - v_collected_count;

  return jsonb_build_object(
    'from_date', p_from_date,
    'to_date', p_to_date,
    'total_amount', coalesce(v_total, 0),
    'day_count', coalesce(v_count, 0),
    'days', v_included,
    'already_collected_count', coalesce(v_collected_count, 0),
    'missing_closing_count', greatest(coalesce(v_missing_count, 0), 0)
  );
end;
$$;

comment on function public.preview_night_cash_collection(date, date) is
  'Admin-only: preview uncollected night cash in a date range before recording collection.';

create or replace function public.collect_night_cash(
  p_from_date date,
  p_to_date date,
  p_remarks text default null
)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_preview jsonb;
  v_total numeric;
  v_count int;
  v_collection_id uuid;
  v_ref text;
  v_seq bigint;
  v_year int;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can record night cash collection';
  end if;

  v_preview := public.preview_night_cash_collection(p_from_date, p_to_date);
  v_total := coalesce((v_preview->>'total_amount')::numeric, 0);
  v_count := coalesce((v_preview->>'day_count')::int, 0);

  if v_count = 0 then
    raise exception 'No uncollected day closings in this date range';
  end if;

  v_year := extract(year from p_to_date)::int;
  select coalesce(max(
    nullif(regexp_replace(collection_reference, '^NCC-[0-9]+-([0-9]+)$', '\1'), '')::bigint
  ), 0) + 1 into v_seq
  from public.night_cash_collections
  where extract(year from collected_at) = v_year
    and collection_reference ~ '^NCC-[0-9]+-[0-9]+$';

  v_ref := 'NCC-' || v_year::text || '-' || lpad(v_seq::text, 5, '0');

  insert into public.night_cash_collections (
    collection_reference, from_date, to_date, day_count, total_amount,
    remarks, collected_by
  )
  values (
    v_ref, p_from_date, p_to_date, v_count, v_total,
    nullif(trim(p_remarks), ''), auth.uid()
  )
  returning id into v_collection_id;

  update public.day_closing
  set night_cash_collection_id = v_collection_id
  where date between p_from_date and p_to_date
    and night_cash_collection_id is null;

  return jsonb_build_object(
    'id', v_collection_id,
    'collection_reference', v_ref,
    'from_date', p_from_date,
    'to_date', p_to_date,
    'day_count', v_count,
    'total_amount', v_total,
    'remarks', nullif(trim(p_remarks), ''),
    'days', v_preview->'days'
  );
end;
$$;

comment on function public.collect_night_cash(date, date, text) is
  'Admin-only: record physical night cash collection for a date range. Locks linked day closings.';

-- RPC: Save day closing with full statement snapshot and accounting reference
create or replace function public.save_day_closing(
  p_date date,
  p_night_cash numeric,
  p_phone_pay numeric,
  p_remarks text default null,
  p_request_id uuid default null
)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_components jsonb;
  v_existing record;
  v_is_overwrite boolean := false;
  v_total_sale numeric;
  v_collection numeric;
  v_short_previous numeric;
  v_credit_today numeric;
  v_expenses_today numeric;
  v_short_today numeric;
  v_ref text;
  v_seq bigint;
  v_replay jsonb;
  v_out jsonb;
begin
  perform public.require_staff_access();

  -- A retry after a lost response returns the first result instead of overwriting again.
  v_replay := public.write_request_replay(p_request_id, 'save_day_closing');
  if v_replay is not null then
    return v_replay;
  end if;

  if p_night_cash is null or p_night_cash < 0 then
    raise exception 'night_cash must be >= 0';
  end if;
  if p_phone_pay is null or p_phone_pay < 0 then
    raise exception 'phone_pay must be >= 0';
  end if;

  select closing_reference, night_cash_collection_id, certified into v_existing
  from public.day_closing where date = p_date;
  if found then
    perform public.raise_if_day_closing_certified(p_date);
    if v_existing.night_cash_collection_id is not null and not public.is_admin() then
      raise exception 'Day closing for % is locked: night cash was collected. Only an admin can modify it.', p_date;
    end if;
    v_is_overwrite := true;
    v_ref := v_existing.closing_reference;
  end if;

  v_components := public.compute_day_closing_components(p_date);
  v_total_sale := coalesce((v_components->>'total_sale')::numeric, 0);
  v_collection := coalesce((v_components->>'collection')::numeric, 0);
  v_short_previous := coalesce((v_components->>'short_previous')::numeric, 0);
  v_credit_today := coalesce((v_components->>'credit_today')::numeric, 0);
  v_expenses_today := coalesce((v_components->>'expenses_today')::numeric, 0);

  v_short_today := public.day_closing_short(
    v_total_sale, v_collection, v_short_previous, p_night_cash, p_phone_pay, v_credit_today, v_expenses_today);

  if v_is_overwrite then
    update public.day_closing set
      night_cash = p_night_cash,
      phone_pay = p_phone_pay,
      short_today = v_short_today,
      total_sale = v_total_sale,
      collection = v_collection,
      short_previous = v_short_previous,
      credit_today = v_credit_today,
      expenses_today = v_expenses_today,
      remarks = nullif(trim(p_remarks), '')
    where date = p_date;

    perform public.recascade_day_closing_short_from(p_date);
  else
    select coalesce(max(
      nullif(regexp_replace(closing_reference, '^DC-[0-9]+-([0-9]+)$', '\1'), '')::bigint
    ), 0) + 1 into v_seq
    from public.day_closing
    where extract(year from date) = extract(year from p_date)
      and closing_reference is not null
      and closing_reference ~ '^DC-[0-9]+-[0-9]+$';
    v_ref := 'DC-' || to_char(p_date, 'YYYY') || '-' || lpad(v_seq::text, 5, '0');

    insert into public.day_closing (
      date, night_cash, phone_pay, short_today,
      total_sale, collection, short_previous, credit_today, expenses_today,
      closing_reference, remarks, created_by
    )
    values (
      p_date, p_night_cash, p_phone_pay, v_short_today,
      v_total_sale, v_collection, v_short_previous, v_credit_today, v_expenses_today,
      v_ref, nullif(trim(p_remarks), ''), auth.uid()
    );
  end if;

  v_out := jsonb_build_object(
    'date', p_date,
    'total_sale', coalesce(v_total_sale, 0),
    'collection', coalesce(v_collection, 0),
    'short_previous', coalesce(v_short_previous, 0),
    'credit_today', coalesce(v_credit_today, 0),
    'expenses_today', coalesce(v_expenses_today, 0),
    'night_cash', coalesce(p_night_cash, 0),
    'phone_pay', coalesce(p_phone_pay, 0),
    'short_today', coalesce(v_short_today, 0),
    'closing_reference', v_ref,
    'remarks', nullif(trim(p_remarks), ''),
    'overwritten', v_is_overwrite,
    'certified', false
  );
  perform public.write_request_store(p_request_id, 'save_day_closing', v_out);
  return v_out;
end;
$$;
comment on function public.save_day_closing(date, numeric, numeric, text, uuid) is
  'Save or overwrite day closing. Certified rows are rejected until an admin revokes certification. Retry-safe with p_request_id.';

revoke all on function public.save_day_closing(date, numeric, numeric, text, uuid) from public, anon;

create or replace function public.set_day_closing_certified(
  p_date date,
  p_certified boolean,
  p_reason text default null
)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_existing record;
  v_name text;
  v_at timestamptz;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can certify or remove certification on a day closing';
  end if;

  if p_date is null then
    raise exception 'date is required';
  end if;

  select date, closing_reference, certified, certified_at, certified_by_name
  into v_existing
  from public.day_closing
  where date = p_date
  for update;

  if not found then
    raise exception 'Save day closing for % before certifying it.', p_date;
  end if;

  if coalesce(p_certified, false) then
    if coalesce(v_existing.certified, false) then
      return jsonb_build_object(
        'date', v_existing.date,
        'closing_reference', v_existing.closing_reference,
        'certified', true,
        'certified_at', v_existing.certified_at,
        'certified_by_name', v_existing.certified_by_name
      );
    end if;

    select coalesce(nullif(trim(u.display_name), ''), u.email)
    into v_name
    from public.users u
    where lower(trim(u.email)) = lower(trim(coalesce(auth.jwt() ->> 'email', '')))
    limit 1;
    v_name := coalesce(nullif(trim(v_name), ''), 'Admin');
    v_at := timezone('utc'::text, now());

    update public.day_closing set
      certified = true,
      certified_at = v_at,
      certified_by = auth.uid(),
      certified_by_name = v_name,
      revoke_reason = null
    where date = p_date;

    return jsonb_build_object(
      'date', p_date,
      'closing_reference', v_existing.closing_reference,
      'certified', true,
      'certified_at', v_at,
      'certified_by_name', v_name
    );
  end if;

  if not coalesce(v_existing.certified, false) then
    return jsonb_build_object(
      'date', v_existing.date,
      'closing_reference', v_existing.closing_reference,
      'certified', false,
      'certified_at', null,
      'certified_by_name', null
    );
  end if;

  if nullif(trim(coalesce(p_reason, '')), '') is null
     or char_length(trim(p_reason)) < 3 then
    raise exception 'A reason is required to remove certification';
  end if;

  perform set_config('app.force_audit', 'true', true);
  update public.day_closing set
    certified = false,
    certified_at = null,
    certified_by = null,
    certified_by_name = null,
    revoke_reason = trim(p_reason)
  where date = p_date;
  perform set_config('app.force_audit', '', true);

  return jsonb_build_object(
    'date', p_date,
    'closing_reference', v_existing.closing_reference,
    'certified', false,
    'certified_at', null,
    'certified_by_name', null
  );
end;
$$;

comment on function public.set_day_closing_certified(date, boolean, text) is
  'Admin-only: certify a saved statement or revoke it. Revoke requires a reason and always writes an audit row.';

-- RPC: Add credit entry (Transaction Date = DSR date; optional shift attribution)
drop function if exists public.add_credit_entry(text, date, numeric, text, text, numeric, text, text, text);
drop function if exists public.add_credit_entry(text, date, numeric, text, text, numeric, text, text, text, uuid, text);

create or replace function public.add_credit_entry(
  p_customer_name text,
  p_transaction_date date,
  p_amount numeric,
  p_vehicle_no text default null,
  p_fuel_type text default 'HSD',
  p_quantity numeric default 1,
  p_notes text default null,
  p_mobile text default null,
  p_address text default null,
  p_employee_id uuid default null,
  p_shift text default null,
  p_request_id uuid default null
)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_replay jsonb;
  v_out jsonb;
  v_customer_id uuid;
  v_entry_id uuid;
  v_fuel_type text;
  v_quantity numeric;
  v_shift text;
  v_name text;
  v_mobile text;
  v_name_matches int;
begin
  perform public.require_staff_access();

  v_replay := public.write_request_replay(p_request_id, 'add_credit_entry');
  if v_replay is not null then
    return v_replay;
  end if;

  -- Same form the credit_customers_normalize_name trigger stores, so extra spaces still match.
  v_name := btrim(regexp_replace(p_customer_name, '\s+', ' ', 'g'));
  if v_name is null or v_name = '' then
    raise exception 'customer name is required';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'amount must be positive';
  end if;
  if p_transaction_date > public.meter_station_today() then
    raise exception 'transaction date cannot be in the future';
  end if;

  v_shift := nullif(lower(btrim(coalesce(p_shift, ''))), '');
  if v_shift is not null and v_shift not in ('morning', 'afternoon') then
    raise exception 'shift must be morning or afternoon';
  end if;
  if (p_employee_id is null) <> (v_shift is null) then
    raise exception 'employee_id and shift must both be set or both be null';
  end if;
  if p_employee_id is not null then
    perform public.require_meter_shift_writable(p_transaction_date, v_shift);
    if not exists (
      select 1 from public.employees e
      where e.id = p_employee_id and coalesce(e.is_active, true)
    ) then
      raise exception 'Unknown or inactive staff';
    end if;
  end if;

  v_fuel_type := coalesce(nullif(trim(p_fuel_type), ''), 'HSD');
  if v_fuel_type not in ('MS', 'HSD') then
    raise exception 'fuel_type must be MS or HSD';
  end if;

  v_quantity := coalesce(nullif(p_quantity, 0), 1);
  if v_quantity <= 0 then
    raise exception 'quantity must be positive when provided';
  end if;

  v_mobile := nullif(regexp_replace(coalesce(p_mobile, ''), '\D', '', 'g'), '');
  perform pg_advisory_xact_lock(hashtext(lower(v_name) || ':' || coalesce(v_mobile, '')));

  if v_mobile is not null then
    select id into v_customer_id
    from public.credit_customers
    where lower(trim(customer_name)) = lower(v_name)
      and regexp_replace(coalesce(mobile, ''), '\D', '', 'g') = v_mobile
    limit 1;
  else
    select count(*) into v_name_matches
    from public.credit_customers
    where lower(trim(customer_name)) = lower(v_name)
      and nullif(regexp_replace(coalesce(mobile, ''), '\D', '', 'g'), '') is null;
    if v_name_matches > 1 then
      raise exception 'More than one customer is named %. Enter a mobile number.', v_name;
    end if;
    select id into v_customer_id
    from public.credit_customers
    where lower(trim(customer_name)) = lower(v_name)
      and nullif(regexp_replace(coalesce(mobile, ''), '\D', '', 'g'), '') is null
    limit 1;
    -- No mobile-less row: use the same-name customer if all its rows share one mobile.
    if v_customer_id is null then
      if (
        select count(distinct regexp_replace(mobile, '\D', '', 'g'))
        from public.credit_customers
        where lower(trim(customer_name)) = lower(v_name)
      ) > 1 then
        raise exception 'More than one customer is named %. Enter a mobile number.', v_name;
      end if;
      select id into v_customer_id
      from public.credit_customers
      where lower(trim(customer_name)) = lower(v_name)
      order by amount_due desc nulls last, created_at desc
      limit 1;
    end if;
  end if;

  if v_customer_id is null then
    begin
      insert into public.credit_customers (
        customer_name, vehicle_no, amount_due, date, notes, mobile, address, created_by
      )
      values (
        v_name,
        nullif(trim(p_vehicle_no), ''),
        0,
        p_transaction_date,
        nullif(trim(p_notes), ''),
        nullif(trim(p_mobile), ''),
        nullif(trim(p_address), ''),
        auth.uid()
      )
      returning id into v_customer_id;
    exception
      when unique_violation then
        select id into v_customer_id
        from public.credit_customers
        where lower(trim(customer_name)) = lower(v_name)
          and (
            (v_mobile is not null and regexp_replace(coalesce(mobile, ''), '\D', '', 'g') = v_mobile)
            or (
              v_mobile is null
              and nullif(regexp_replace(coalesce(mobile, ''), '\D', '', 'g'), '') is null
            )
          )
        limit 1;
    end;
  elsif nullif(trim(p_mobile), '') is not null
     or nullif(trim(p_address), '') is not null
     or nullif(trim(p_vehicle_no), '') is not null then
    update public.credit_customers
    set
      mobile = coalesce(nullif(trim(p_mobile), ''), mobile),
      address = coalesce(nullif(trim(p_address), ''), address),
      vehicle_no = coalesce(nullif(trim(p_vehicle_no), ''), vehicle_no)
    where id = v_customer_id;
  end if;

  perform public.raise_if_day_closing_certified(p_transaction_date);

  perform 1 from public.credit_customers where id = v_customer_id for update;

  insert into public.credit_entries (
    credit_customer_id, transaction_date, fuel_type, quantity, amount,
    created_by, employee_id, shift, entry_kind, status
  )
  values (
    v_customer_id, p_transaction_date, v_fuel_type, v_quantity, p_amount,
    auth.uid(), p_employee_id, v_shift, 'sale', 'posted'
  )
  returning id into v_entry_id;

  perform public.credit_settle_latest_sale(v_customer_id, v_entry_id, p_transaction_date, p_amount);

  v_out := jsonb_build_object(
    'credit_customer_id', v_customer_id,
    'credit_entry_id', v_entry_id,
    'transaction_date', p_transaction_date,
    'amount', p_amount,
    'employee_id', p_employee_id,
    'shift', v_shift
  );
  perform public.write_request_store(p_request_id, 'add_credit_entry', v_out);
  return v_out;
end;
$$;
comment on function public.add_credit_entry(text, date, numeric, text, text, numeric, text, text, text, uuid, text, uuid) is
  'Add a credit sale. Without a mobile, matches the same-name customer (a mobile-less row, else the only mobile on that name). Locks the customer row before applying prepaid. Rejects a certified day and future dates (IST). Retry-safe with p_request_id.';

create or replace function public.apply_credit_payment_to_day_closing(
  p_date date,
  p_same_day_settlement boolean default false,
  p_payment_mode text default 'Cash',
  p_amount numeric default 0
)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_row record;
  v_components jsonb;
  v_total_sale numeric;
  v_collection numeric;
  v_short_previous numeric;
  v_credit_today numeric;
  v_expenses_today numeric;
  v_night_cash numeric;
  v_phone_pay numeric;
  v_short_today numeric;
  v_mode text;
begin
  if p_date is null then
    return;
  end if;

  select
    night_cash, phone_pay, total_sale, collection, short_previous, credit_today,
    expenses_today, short_today, night_cash_collection_id, certified
  into v_row
  from public.day_closing
  where date = p_date
  limit 1;

  if not found then
    return;
  end if;

  perform public.raise_if_day_closing_certified(p_date);

  if v_row.night_cash_collection_id is not null and not public.is_admin() then
    return;
  end if;

  v_components := public.compute_day_closing_components(p_date);
  v_total_sale := coalesce((v_components->>'total_sale')::numeric, 0);
  v_collection := coalesce((v_components->>'collection')::numeric, 0);
  v_short_previous := coalesce((v_components->>'short_previous')::numeric, 0);
  v_credit_today := coalesce((v_components->>'credit_today')::numeric, 0);
  v_expenses_today := coalesce((v_components->>'expenses_today')::numeric, 0);

  v_night_cash := coalesce(v_row.night_cash, 0);
  v_phone_pay := coalesce(v_row.phone_pay, 0);

  if coalesce(p_same_day_settlement, false) and coalesce(p_amount, 0) <> 0
     and v_row.night_cash_collection_id is null then
    v_mode := lower(trim(coalesce(p_payment_mode, 'Cash')));
    if v_mode = 'upi' then
      v_phone_pay := greatest(0, v_phone_pay + p_amount);
    elsif v_mode = 'bank' then
      null;
    else
      v_night_cash := greatest(0, v_night_cash + p_amount);
    end if;
  end if;

  v_short_today := public.day_closing_short(
    v_total_sale, v_collection, v_short_previous, v_night_cash, v_phone_pay, v_credit_today, v_expenses_today);

  update public.day_closing set
    total_sale = v_total_sale,
    collection = v_collection,
    short_previous = v_short_previous,
    credit_today = v_credit_today,
    expenses_today = v_expenses_today,
    night_cash = v_night_cash,
    phone_pay = v_phone_pay,
    short_today = v_short_today
  where date = p_date;

  perform public.recascade_day_closing_short_from(p_date);
end;
$$;

comment on function public.apply_credit_payment_to_day_closing(date, boolean, text, numeric) is
  'After a credit payment: refresh day_closing. Certified dates are rejected until revoke.';

revoke all on function public.apply_credit_payment_to_day_closing(date, boolean, text, numeric) from public;
revoke all on function public.apply_credit_payment_to_day_closing(date, boolean, text, numeric) from authenticated;

-- RPC: Record credit payment (LIFO allocation; Settlement Date; payment_mode; same-day flag)
create or replace function public.record_credit_payment(
  p_credit_customer_id uuid,
  p_date date,
  p_amount numeric,
  p_note text default null,
  p_payment_mode text default 'Cash',
  p_same_day_settlement boolean default false,
  p_request_id uuid default null
)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_replay jsonb;
  v_out jsonb;
  v_new_due numeric;
  v_prepaid numeric;
begin
  perform public.require_staff_access();

  v_replay := public.write_request_replay(p_request_id, 'record_credit_payment');
  if v_replay is not null then
    return v_replay;
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'amount must be positive';
  end if;
  if p_date > public.meter_station_today() then
    raise exception 'payment date cannot be in the future';
  end if;
  if p_payment_mode is not null and p_payment_mode not in ('Cash', 'UPI', 'Bank') then
    raise exception 'payment_mode must be Cash, UPI, or Bank';
  end if;

  perform public.raise_if_day_closing_certified(p_date);

  perform 1
  from public.credit_customers
  where id = p_credit_customer_id
  for update;
  if not found then
    raise exception 'Credit customer not found';
  end if;

  perform set_config('app.skip_day_closing_refresh', 'true', true);
  perform set_config('app.skip_credit_sync', 'true', true);

  insert into public.credit_payments (
    credit_customer_id, date, amount, note, payment_mode, same_day_settlement, created_by, status
  )
  values (
    p_credit_customer_id,
    p_date,
    p_amount,
    nullif(trim(p_note), ''),
    coalesce(p_payment_mode, 'Cash'),
    coalesce(p_same_day_settlement, false),
    auth.uid(),
    'posted'
  );

  perform set_config('app.skip_credit_sync', '', true);
  perform set_config('app.skip_day_closing_refresh', '', true);

  perform public.credit_settle_latest_payment(p_credit_customer_id, p_date, p_amount);

  update public.credit_customers
  set last_payment = p_date
  where id = p_credit_customer_id;

  if coalesce(current_setting('app.defer_credit_day_closing', true), '') is distinct from 'true' then
    perform public.apply_credit_payment_to_day_closing(
      p_date,
      coalesce(p_same_day_settlement, false),
      coalesce(p_payment_mode, 'Cash'),
      p_amount
    );
  end if;

  select amount_due, prepaid_balance into v_new_due, v_prepaid
  from public.credit_customers
  where id = p_credit_customer_id;

  v_out := jsonb_build_object(
    'credit_customer_id', p_credit_customer_id,
    'date', p_date,
    'amount', p_amount,
    'same_day_settlement', coalesce(p_same_day_settlement, false),
    'new_due', v_new_due,
    'prepaid_balance', v_prepaid,
    'net_balance', v_new_due - v_prepaid
  );
  perform public.write_request_store(p_request_id, 'record_credit_payment', v_out);
  return v_out;
end;
$$;

comment on function public.record_credit_payment(uuid, date, numeric, text, text, boolean, uuid) is
  'Record payment. Locks the customer row. Same-day flag excludes from Collection and nets Credit today; syncs day closing. Rejects a certified day. Retry-safe with p_request_id.';


-- Batch settlement across multiple credit customer rows (one payment, one round trip)
create or replace function public.batch_record_credit_settlements(
  p_customer_ids uuid[],
  p_primary_customer_id uuid,
  p_date date,
  p_total_amount numeric,
  p_note text default null,
  p_payment_mode text default 'Cash',
  p_same_day_settlement boolean default false,
  p_request_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_replay jsonb;
  v_out jsonb;
  v_remaining numeric := p_total_amount;
  v_cust_id uuid;
  v_due numeric;
  v_pay_amount numeric;
  v_result jsonb;
  v_settlements jsonb := '[]'::jsonb;
begin
  perform public.require_staff_access();

  v_replay := public.write_request_replay(p_request_id, 'batch_record_credit_settlements');
  if v_replay is not null then
    return v_replay;
  end if;

  if p_total_amount is null or p_total_amount <= 0 then
    raise exception 'amount must be positive';
  end if;
  if p_date > public.meter_station_today() then
    raise exception 'payment date cannot be in the future';
  end if;
  perform public.raise_if_day_closing_certified(p_date);
  if p_payment_mode is not null and p_payment_mode not in ('Cash', 'UPI', 'Bank') then
    raise exception 'payment_mode must be Cash, UPI, or Bank';
  end if;
  if p_customer_ids is null or array_length(p_customer_ids, 1) is null then
    raise exception 'customer_ids required';
  end if;
  if p_primary_customer_id is null then
    raise exception 'primary_customer_id required';
  end if;

  perform id
  from public.credit_customers
  where id = any(p_customer_ids || array[p_primary_customer_id])
  order by id
  for update;

  perform set_config('app.defer_credit_day_closing', 'true', true);

  foreach v_cust_id in array p_customer_ids
  loop
    exit when v_remaining <= 0;

    select amount_due into v_due
    from public.credit_customers
    where id = v_cust_id;

    if not found then
      raise exception 'Credit customer not found';
    end if;

    if v_due <= 0 then
      continue;
    end if;

    v_pay_amount := least(v_remaining, v_due);
    v_result := public.record_credit_payment(
      v_cust_id, p_date, v_pay_amount, p_note, p_payment_mode, coalesce(p_same_day_settlement, false)
    );
    v_settlements := v_settlements || jsonb_build_array(v_result);
    v_remaining := v_remaining - v_pay_amount;
  end loop;

  if v_remaining > 0 then
    v_result := public.record_credit_payment(
      p_primary_customer_id, p_date, v_remaining, p_note, p_payment_mode, coalesce(p_same_day_settlement, false)
    );
    v_settlements := v_settlements || jsonb_build_array(v_result);
  end if;

  perform set_config('app.defer_credit_day_closing', '', true);

  perform public.apply_credit_payment_to_day_closing(
    p_date,
    coalesce(p_same_day_settlement, false),
    coalesce(p_payment_mode, 'Cash'),
    p_total_amount
  );

  v_out := jsonb_build_object(
    'date', p_date,
    'total_amount', p_total_amount,
    'same_day_settlement', coalesce(p_same_day_settlement, false),
    'settlements', v_settlements
  );
  perform public.write_request_store(p_request_id, 'batch_record_credit_settlements', v_out);
  return v_out;
end;
$$;
comment on function public.batch_record_credit_settlements(uuid[], uuid, date, numeric, text, text, boolean, uuid) is
  'Record one payment split across credit customer rows. Locks those rows. Optional same-day settlement flag. Rejects a certified day. Retry-safe with p_request_id.';

-- Re-apply LIFO settlements after a payment is removed (admin delete)
create or replace function public.reallocate_credit_settlements(p_credit_customer_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entry_ids uuid[];
  v_entry_dates date[];
  v_entry_amounts numeric[];
  v_settled numeric[];
  v_pay record;
  v_i int;
  v_n int;
  v_remaining numeric;
  v_open numeric;
  v_alloc numeric;
  v_pool numeric;
begin
  perform set_config('app.skip_credit_sync', 'true', true);
  perform set_config('app.skip_credit_audit', 'true', true);
  perform set_config('app.skip_day_closing_refresh', 'true', true);

  select
    array_agg(id order by transaction_date asc, id asc),
    array_agg(transaction_date order by transaction_date asc, id asc),
    array_agg(amount order by transaction_date asc, id asc)
  into v_entry_ids, v_entry_dates, v_entry_amounts
  from public.credit_entries
  where credit_customer_id = p_credit_customer_id
    and status = 'posted';

  v_n := coalesce(array_length(v_entry_ids, 1), 0);
  if v_n > 0 then
    v_settled := array_fill(0::numeric, array[v_n]);
  end if;

  for v_pay in
    select amount, date
    from public.credit_payments
    where credit_customer_id = p_credit_customer_id
      and status = 'posted'
    order by date asc, created_at asc, id asc
  loop
    v_remaining := v_pay.amount;
    for v_i in reverse v_n..1 loop
      exit when v_remaining <= 0;
      if v_entry_dates[v_i] > v_pay.date then
        continue;
      end if;
      v_open := v_entry_amounts[v_i] - v_settled[v_i];
      if v_open <= 0 then
        continue;
      end if;
      v_alloc := least(v_remaining, v_open);
      v_settled[v_i] := v_settled[v_i] + v_alloc;
      v_remaining := v_remaining - v_alloc;
    end loop;
  end loop;

  select coalesce(sum(amount), 0) into v_pool
  from public.credit_payments
  where credit_customer_id = p_credit_customer_id
    and status = 'posted';

  if v_n > 0 then
    v_pool := v_pool - coalesce((select sum(x) from unnest(v_settled) as x), 0);
    for v_i in 1..v_n loop
      exit when v_pool <= 0;
      v_open := v_entry_amounts[v_i] - v_settled[v_i];
      if v_open <= 0 then
        continue;
      end if;
      v_alloc := least(v_pool, v_open);
      v_settled[v_i] := v_settled[v_i] + v_alloc;
      v_pool := v_pool - v_alloc;
    end loop;

    update public.credit_entries e
    set amount_settled = s.settled
    from unnest(v_entry_ids, v_settled) as s(id, settled)
    where e.id = s.id
      and e.amount_settled is distinct from s.settled;
  end if;

  perform set_config('app.skip_credit_audit', '', true);
  perform set_config('app.skip_day_closing_refresh', '', true);
  perform set_config('app.skip_credit_sync', '', true);
  perform public.sync_credit_customer_balances(p_credit_customer_id);
end;
$$;

comment on function public.reallocate_credit_settlements(uuid) is
  'One pass: payments settle newest open sale on or before the payment date, then leftover advance settles the oldest open sale. Writes amount_settled once.';

revoke all on function public.reallocate_credit_settlements(uuid) from public;
revoke all on function public.reallocate_credit_settlements(uuid) from authenticated;

create or replace function public.credit_settle_latest_sale(
  p_credit_customer_id uuid,
  p_entry_id uuid,
  p_date date,
  p_amount numeric
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_max_entry date;
  v_max_pay date;
  v_prepaid numeric;
  v_apply numeric;
begin
  select max(transaction_date) into v_max_entry
  from public.credit_entries
  where credit_customer_id = p_credit_customer_id
    and status = 'posted'
    and id <> p_entry_id;

  select max(date) into v_max_pay
  from public.credit_payments
  where credit_customer_id = p_credit_customer_id
    and status = 'posted';

  if p_date < coalesce(v_max_entry, p_date)
     or p_date < coalesce(v_max_pay, p_date) then
    perform public.reallocate_credit_settlements(p_credit_customer_id);
    return;
  end if;

  select prepaid_balance into v_prepaid
  from public.credit_customers
  where id = p_credit_customer_id;

  v_apply := least(greatest(coalesce(v_prepaid, 0), 0), coalesce(p_amount, 0));
  if v_apply > 0 then
    perform set_config('app.skip_credit_sync', 'true', true);
    perform set_config('app.skip_credit_audit', 'true', true);
    update public.credit_entries
    set amount_settled = v_apply
    where id = p_entry_id;
    perform set_config('app.skip_credit_audit', '', true);
    perform set_config('app.skip_credit_sync', '', true);
  end if;
  perform public.sync_credit_customer_balances(p_credit_customer_id);
end;
$$;

create or replace function public.credit_settle_latest_payment(
  p_credit_customer_id uuid,
  p_date date,
  p_amount numeric
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entry record;
  v_remaining numeric;
  v_alloc numeric;
begin
  if exists (
    select 1 from public.credit_payments
    where credit_customer_id = p_credit_customer_id
      and status = 'posted'
      and date > p_date
  ) then
    perform public.reallocate_credit_settlements(p_credit_customer_id);
    return;
  end if;

  v_remaining := coalesce(p_amount, 0);
  perform set_config('app.skip_credit_sync', 'true', true);
  perform set_config('app.skip_credit_audit', 'true', true);

  for v_entry in
    select id, amount, amount_settled
    from public.credit_entries
    where credit_customer_id = p_credit_customer_id
      and status = 'posted'
      and transaction_date <= p_date
      and amount_settled < amount
    order by transaction_date desc, id desc
    for update
  loop
    exit when v_remaining <= 0;
    v_alloc := least(v_remaining, v_entry.amount - v_entry.amount_settled);
    update public.credit_entries
    set amount_settled = amount_settled + v_alloc
    where id = v_entry.id;
    v_remaining := v_remaining - v_alloc;
  end loop;

  if v_remaining > 0 then
    for v_entry in
      select id, amount, amount_settled
      from public.credit_entries
      where credit_customer_id = p_credit_customer_id
        and status = 'posted'
        and amount_settled < amount
      order by transaction_date asc, id asc
      for update
    loop
      exit when v_remaining <= 0;
      v_alloc := least(v_remaining, v_entry.amount - v_entry.amount_settled);
      update public.credit_entries
      set amount_settled = amount_settled + v_alloc
      where id = v_entry.id;
      v_remaining := v_remaining - v_alloc;
    end loop;
  end if;

  perform set_config('app.skip_credit_audit', '', true);
  perform set_config('app.skip_credit_sync', '', true);
  perform public.sync_credit_customer_balances(p_credit_customer_id);
end;
$$;

revoke all on function public.credit_settle_latest_sale(uuid, uuid, date, numeric) from public, anon, authenticated;
revoke all on function public.credit_settle_latest_payment(uuid, date, numeric) from public, anon, authenticated;

create or replace function public.sync_saved_day_closing_for_date(p_date date)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_row record;
  v_components jsonb;
  v_total_sale numeric;
  v_collection numeric;
  v_short_previous numeric;
  v_credit_today numeric;
  v_expenses_today numeric;
  v_short_today numeric;
  v_changed boolean := false;
begin
  select night_cash, phone_pay, total_sale, collection, short_previous, credit_today,
         expenses_today, short_today, certified
  into v_row
  from public.day_closing
  where date = p_date
  limit 1;

  if not found then
    return;
  end if;

  perform public.raise_if_day_closing_certified(p_date);

  v_components := public.compute_day_closing_components(p_date);
  v_total_sale := coalesce((v_components->>'total_sale')::numeric, 0);
  v_collection := coalesce((v_components->>'collection')::numeric, 0);
  v_short_previous := coalesce((v_components->>'short_previous')::numeric, 0);
  v_credit_today := coalesce((v_components->>'credit_today')::numeric, 0);
  v_expenses_today := coalesce((v_components->>'expenses_today')::numeric, 0);
  v_short_today := public.day_closing_short(
    v_total_sale, v_collection, v_short_previous,
    coalesce(v_row.night_cash, 0), coalesce(v_row.phone_pay, 0), v_credit_today, v_expenses_today);

  v_changed :=
    v_row.total_sale is distinct from v_total_sale
    or v_row.collection is distinct from v_collection
    or v_row.short_previous is distinct from v_short_previous
    or v_row.credit_today is distinct from v_credit_today
    or v_row.expenses_today is distinct from v_expenses_today
    or v_row.short_today is distinct from v_short_today;

  if not v_changed then
    return;
  end if;

  update public.day_closing set
    total_sale = v_total_sale,
    collection = v_collection,
    short_previous = v_short_previous,
    credit_today = v_credit_today,
    expenses_today = v_expenses_today,
    short_today = v_short_today
  where date = p_date;

  perform public.recascade_day_closing_short_from(p_date);
end;
$$;

comment on function public.sync_saved_day_closing_for_date(date) is
  'Refresh saved day_closing snapshot from live books. Certified dates are rejected until revoke.';

revoke all on function public.sync_saved_day_closing_for_date(date) from public;
revoke all on function public.sync_saved_day_closing_for_date(date) from authenticated;

-- Direct ledger writes (the Expenses form, a plain credit_entries insert) bypass the RPCs.
-- Reject a certified date, then refresh a saved closing that is still open.
create or replace function public.refresh_open_day_closing(p_date date)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_date is null then
    return;
  end if;

  -- Collected closings stay frozen for supervisors. Admins may still refresh them.
  -- Certified dates are rejected by the caller before this runs.
  if exists (
    select 1
    from public.day_closing dc
    where dc.date = p_date
      and not coalesce(dc.certified, false)
      and (
        dc.night_cash_collection_id is null
        or public.is_admin()
      )
  ) then
    perform public.sync_saved_day_closing_for_date(p_date);
  end if;
end;
$$;

comment on function public.refresh_open_day_closing(date) is
  'Refresh a saved day closing after a ledger or meter write. Skips certified dates and, for supervisors, nights whose cash was already collected.';

revoke all on function public.refresh_open_day_closing(date) from public, anon, authenticated;

create or replace function public.ledger_guard_certified_day()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_date date;
  v_old_date date;
begin
  -- A cancelled sale or payment is already out of balances and day closing.
  -- Deleting that leftover row must not be blocked by a certified or collected day.
  -- status is read in a nested IF: expenses has no status column, and a single
  -- AND expression can evaluate old.status before the table name is checked.
  if tg_op = 'DELETE'
     and tg_table_name in ('credit_entries', 'credit_payments')
  then
    if old.status = 'cancelled' then
      return null;
    end if;
  end if;

  if tg_table_name = 'credit_entries' then
    if tg_op = 'UPDATE'
       and old.transaction_date is not distinct from new.transaction_date
       and old.amount is not distinct from new.amount
       and old.credit_customer_id is not distinct from new.credit_customer_id
       and old.fuel_type is not distinct from new.fuel_type
       and old.quantity is not distinct from new.quantity
       and old.employee_id is not distinct from new.employee_id
       and old.shift is not distinct from new.shift
       and old.status is not distinct from new.status
       and old.entry_kind is not distinct from new.entry_kind
    then
      return null;
    end if;
    if tg_op = 'DELETE' then
      v_date := old.transaction_date;
      v_old_date := null;
    else
      v_date := new.transaction_date;
      v_old_date := case when tg_op = 'UPDATE' then old.transaction_date else null end;
    end if;
  else
    if tg_op = 'DELETE' then
      v_date := old.date;
      v_old_date := null;
    else
      v_date := new.date;
      v_old_date := case when tg_op = 'UPDATE' then old.date else null end;
    end if;
  end if;

  if tg_table_name = 'expenses' and v_date > public.meter_station_today() then
    raise exception 'Expense date cannot be in the future';
  end if;

  perform public.raise_if_day_closing_certified(v_date);
  if v_old_date is not null and v_old_date is distinct from v_date then
    perform public.raise_if_day_closing_certified(v_old_date);
  end if;

  if tg_table_name in ('expenses', 'credit_entries', 'credit_payments') then
    if exists (
      select 1 from public.day_closing dc
      where dc.date = v_date and dc.night_cash_collection_id is not null
    ) or (
      v_old_date is not null and exists (
        select 1 from public.day_closing dc
        where dc.date = v_old_date and dc.night_cash_collection_id is not null
      )
    ) then
      raise exception 'Night cash for this day has already been collected';
    end if;
  end if;

  if coalesce(current_setting('app.skip_day_closing_refresh', true), '') = 'true' then
    return null;
  end if;

  perform public.refresh_open_day_closing(v_date);
  if v_old_date is not null and v_old_date is distinct from v_date then
    perform public.refresh_open_day_closing(v_old_date);
  end if;

  return null;
end;
$$;

comment on function public.ledger_guard_certified_day() is
  'Trigger: reject expenses, credit sales and payments on a certified day, then refresh an uncertified saved closing. A delete of an already-cancelled credit sale or payment is allowed.';

revoke all on function public.ledger_guard_certified_day() from public, anon;
grant execute on function public.ledger_guard_certified_day() to authenticated;

drop trigger if exists expenses_guard_certified_day on public.expenses;
create trigger expenses_guard_certified_day
  after insert or update or delete on public.expenses
  for each row execute function public.ledger_guard_certified_day();

drop trigger if exists credit_entries_guard_certified_day on public.credit_entries;
create trigger credit_entries_guard_certified_day
  after insert or update or delete on public.credit_entries
  for each row execute function public.ledger_guard_certified_day();

drop trigger if exists credit_payments_guard_certified_day on public.credit_payments;
create trigger credit_payments_guard_certified_day
  after insert or update or delete on public.credit_payments
  for each row execute function public.ledger_guard_certified_day();

create or replace function public.dsr_refresh_open_day_closing()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    perform public.refresh_open_day_closing(old.date);
    return null;
  end if;
  perform public.refresh_open_day_closing(new.date);
  if tg_op = 'UPDATE' and old.date is distinct from new.date then
    perform public.refresh_open_day_closing(old.date);
  end if;
  return null;
end;
$$;

comment on function public.dsr_refresh_open_day_closing() is
  'Trigger: after a meter row change, refresh an uncertified saved day closing. Certified days are rejected by dsr_validate_meter_row.';

revoke all on function public.dsr_refresh_open_day_closing() from public, anon;
grant execute on function public.dsr_refresh_open_day_closing() to authenticated;

drop trigger if exists dsr_petrol_refresh_day_closing on public.dsr_petrol;
create trigger dsr_petrol_refresh_day_closing
  after insert or update or delete on public.dsr_petrol
  for each row execute function public.dsr_refresh_open_day_closing();

drop trigger if exists dsr_diesel_refresh_day_closing on public.dsr_diesel;
create trigger dsr_diesel_refresh_day_closing
  after insert or update or delete on public.dsr_diesel
  for each row execute function public.dsr_refresh_open_day_closing();

create or replace function public.delete_credit_payment(p_payment_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_payment record;
  v_new_due numeric;
  v_prepaid numeric;
  v_last_payment date;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can delete credit settlements';
  end if;

  select * into v_payment
  from public.credit_payments
  where id = p_payment_id;

  if not found then
    raise exception 'Settlement record not found';
  end if;

  if v_payment.status is distinct from 'cancelled' then
    perform public.raise_if_day_closing_certified(v_payment.date);
  end if;

  perform 1
  from public.credit_customers
  where id = v_payment.credit_customer_id
  for update;

  perform set_config('app.skip_day_closing_refresh', 'true', true);
  perform set_config('app.skip_credit_sync', 'true', true);

  delete from public.credit_payments
  where id = p_payment_id;

  perform set_config('app.skip_credit_sync', '', true);
  perform set_config('app.skip_day_closing_refresh', '', true);

  if v_payment.status is distinct from 'cancelled' then
    perform public.reallocate_credit_settlements(v_payment.credit_customer_id);

    select max(date) into v_last_payment
    from public.credit_payments
    where credit_customer_id = v_payment.credit_customer_id
      and status = 'posted';

    update public.credit_customers
    set last_payment = v_last_payment
    where id = v_payment.credit_customer_id;

    perform public.apply_credit_payment_to_day_closing(
      v_payment.date,
      coalesce(v_payment.same_day_settlement, false),
      coalesce(v_payment.payment_mode, 'Cash'),
      -v_payment.amount
    );
  end if;

  select amount_due, prepaid_balance into v_new_due, v_prepaid
  from public.credit_customers
  where id = v_payment.credit_customer_id;

  return jsonb_build_object(
    'credit_customer_id', v_payment.credit_customer_id,
    'deleted_amount', v_payment.amount,
    'deleted_date', v_payment.date,
    'deleted', true,
    'new_due', v_new_due,
    'prepaid_balance', v_prepaid
  );
end;
$$;

comment on function public.delete_credit_payment(uuid) is
  'Admin-only: delete a credit settlement and re-allocate remaining payments FIFO. The row is removed.';

create or replace function public.delete_day_closing(p_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_row record;
  v_latest_date date;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can delete day closing records';
  end if;

  select * into v_row from public.day_closing where id = p_id;
  if not found then
    raise exception 'Day closing record not found';
  end if;

  if coalesce(v_row.certified, false) then
    raise exception
      'Day closing for % is certified and locked. Revoke certification before deleting it.',
      v_row.date;
  end if;

  if v_row.night_cash_collection_id is not null then
    raise exception 'Day closing for % is locked: night cash was collected.', v_row.date;
  end if;

  select max(date) into v_latest_date from public.day_closing;

  if v_row.date < v_latest_date then
    raise exception 'Only the most recent day closing can be deleted. Remove newer closings first.';
  end if;

  delete from public.day_closing where id = p_id;

  return jsonb_build_object(
    'date', v_row.date,
    'closing_reference', v_row.closing_reference
  );
end;
$$;

comment on function public.delete_day_closing(uuid) is
  'Admin-only: delete the latest uncertified day closing so the date can be re-closed.';

create or replace function public.delete_credit_entry(p_entry_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_entry record;
  v_new_due numeric;
  v_prepaid numeric;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can delete credit entries';
  end if;

  select * into v_entry
  from public.credit_entries
  where id = p_entry_id;

  if not found then
    raise exception 'Credit entry not found';
  end if;

  if v_entry.status is distinct from 'cancelled' then
    perform public.raise_if_day_closing_certified(v_entry.transaction_date);
  end if;

  perform 1
  from public.credit_customers
  where id = v_entry.credit_customer_id
  for update;

  perform set_config('app.skip_day_closing_refresh', 'true', true);
  perform set_config('app.skip_credit_sync', 'true', true);

  delete from public.credit_entries
  where id = p_entry_id;

  perform set_config('app.skip_credit_sync', '', true);
  perform set_config('app.skip_day_closing_refresh', '', true);

  if v_entry.status is distinct from 'cancelled' then
    perform public.reallocate_credit_settlements(v_entry.credit_customer_id);
    perform public.sync_saved_day_closing_for_date(v_entry.transaction_date);
  end if;

  select amount_due, prepaid_balance into v_new_due, v_prepaid
  from public.credit_customers
  where id = v_entry.credit_customer_id;

  return jsonb_build_object(
    'credit_customer_id', v_entry.credit_customer_id,
    'amount', v_entry.amount,
    'transaction_date', v_entry.transaction_date,
    'deleted', true,
    'new_due', v_new_due,
    'prepaid_balance', v_prepaid
  );
end;
$$;

comment on function public.delete_credit_entry(uuid) is
  'Admin-only: delete a credit sale. The row is removed. Settled entries re-allocate remaining payments FIFO.';

-- Open credit as of date D (entries with transaction_date <= D minus payments with date <= D)
create or replace function public.get_open_credit_as_of(p_date date)
returns numeric
language sql
security definer
stable
set search_path = public
as $$
  with _auth as (select public.require_staff_access()),
  bal as (
    select lower(trim(c.customer_name)) as name_key,
           coalesce(sum(e.amount), 0) as credit_tot
    from public.credit_entries e
    inner join public.credit_customers c on c.id = e.credit_customer_id
    where e.transaction_date <= p_date
      and e.status = 'posted'
    group by 1
  ),
  pay as (
    select lower(trim(c.customer_name)) as name_key,
           coalesce(sum(p.amount), 0) as payment_tot
    from public.credit_payments p
    inner join public.credit_customers c on c.id = p.credit_customer_id
    where p.date <= p_date
      and p.status = 'posted'
    group by 1
  )
  select coalesce(sum(
    greatest(coalesce(b.credit_tot, 0) - coalesce(p.payment_tot, 0), 0)
  ), 0)
  from bal b
  full outer join pay p using (name_key);
$$;
comment on function public.get_open_credit_as_of(date) is
  'Total outstanding credit as of date D; one balance per customer name (clamped >= 0), matching credit ledger / Total outstanding.';

create or replace function public.get_outstanding_credit_list_as_of(p_date date)
returns table (
  customer_name text,
  vehicle_no text,
  amount_due_as_of numeric,
  last_payment_date date,
  sale_date date
)
language sql
security definer
stable
set search_path = public
as $$
  with _auth as (select public.require_staff_access()),
  cust as (
    select distinct on (lower(trim(c.customer_name)))
           lower(trim(c.customer_name)) as name_key,
           c.customer_name::text as customer_name,
           c.vehicle_no::text as vehicle_no
    from public.credit_customers c
    order by lower(trim(c.customer_name)),
             c.amount_due desc nulls last,
             c.created_at desc
  ),
  bal as (
    select lower(trim(c.customer_name)) as name_key,
           coalesce(sum(e.amount), 0) as credit_tot,
           max(e.transaction_date) as last_txn_date
    from public.credit_entries e
    inner join public.credit_customers c on c.id = e.credit_customer_id
    where e.transaction_date <= p_date
      and e.status = 'posted'
    group by 1
  ),
  pay as (
    select lower(trim(c.customer_name)) as name_key,
           coalesce(sum(p.amount), 0) as payment_tot,
           max(p.date) as last_pay_date
    from public.credit_payments p
    inner join public.credit_customers c on c.id = p.credit_customer_id
    where p.date <= p_date
      and p.status = 'posted'
    group by 1
  )
  select cust.customer_name,
         cust.vehicle_no,
         greatest(coalesce(b.credit_tot, 0) - coalesce(p.payment_tot, 0), 0)::numeric,
         p.last_pay_date,
         b.last_txn_date
  from bal b
  full outer join pay p using (name_key)
  inner join cust on cust.name_key = coalesce(b.name_key, p.name_key)
  where greatest(coalesce(b.credit_tot, 0) - coalesce(p.payment_tot, 0), 0) > 0
  order by 3 desc, 1;
$$;
comment on function public.get_outstanding_credit_list_as_of(date) is
  'Customers with outstanding balance as of date D; one row per customer name with net (credit - payments) clamped >= 0.';
-- Credit summary for a single customer (by name) as of a date (for overdue page detail modal)
create or replace function public.get_customer_credit_summary_as_of(
  p_customer_name text,
  p_date date
)
returns table (
  customer_name text,
  vehicle_no text,
  credit_taken numeric,
  settlement_done numeric,
  remaining numeric,
  last_payment_date date,
  first_sale_date date,
  last_credit_date date
)
language plpgsql security definer stable
set search_path = public
as $$
begin
  perform public.require_staff_access();
  return query
  with name_match as (
    select c.id as credit_customer_id,
           max(c.customer_name)::text as customer_name,
           max(c.vehicle_no)::text as vehicle_no
    from public.credit_customers c
    where lower(trim(c.customer_name)) = lower(trim(p_customer_name))
    group by c.id
  ),
  bal as (
    select e.credit_customer_id,
           coalesce(sum(e.amount), 0) as credit_tot,
           min(e.transaction_date) as min_txn_date,
           max(e.transaction_date) as max_txn_date
    from public.credit_entries e
    where e.transaction_date <= p_date
      and e.status = 'posted'
      and e.credit_customer_id in (select credit_customer_id from name_match)
    group by e.credit_customer_id
  ),
  pay as (
    select credit_customer_id,
           coalesce(sum(amount), 0) as payment_tot,
           max(date) as last_pay_date
    from public.credit_payments
    where date <= p_date
      and status = 'posted'
      and credit_customer_id in (select credit_customer_id from name_match)
    group by credit_customer_id
  ),
  per_customer as (
    select nm.customer_name,
           nm.vehicle_no,
           coalesce(b.credit_tot, 0) as credit_taken,
           coalesce(p.payment_tot, 0) as settlement_done,
           greatest(coalesce(b.credit_tot, 0) - coalesce(p.payment_tot, 0), 0)::numeric as remaining,
           p.last_pay_date as last_payment_date,
           b.min_txn_date as first_sale_date,
           b.max_txn_date as last_credit_date
    from name_match nm
    left join bal b on b.credit_customer_id = nm.credit_customer_id
    left join pay p on p.credit_customer_id = nm.credit_customer_id
  )
  select (max(pc.customer_name))::text,
         (max(pc.vehicle_no))::text,
         sum(pc.credit_taken)::numeric as credit_taken,
         sum(pc.settlement_done)::numeric as settlement_done,
         sum(pc.remaining)::numeric as remaining,
         max(pc.last_payment_date) as last_payment_date,
         min(pc.first_sale_date) as first_sale_date,
         max(pc.last_credit_date) as last_credit_date
  from per_customer pc;
end;
$$;
comment on function public.get_customer_credit_summary_as_of(text, date) is 'Credit summary for one customer (by name) as of date: credit_taken, settlement_done, remaining.';

-- Per-entry breakdown of credit and settlement for a customer (by name) as of a date
create or replace function public.get_customer_credit_breakdown_as_of(
  p_customer_name text,
  p_date date
)
returns table (
  entry_type text,
  entry_date date,
  amount numeric
)
language plpgsql security definer stable
set search_path = public
as $$
begin
  perform public.require_staff_access();
  return query
  with customer_ids as (
    select c.id as credit_customer_id
    from public.credit_customers c
    where lower(trim(c.customer_name)) = lower(trim(p_customer_name))
  ),
  credits as (
    select 'credit'::text as entry_type,
           e.transaction_date as entry_date,
           e.amount
    from public.credit_entries e
    join customer_ids ci on ci.credit_customer_id = e.credit_customer_id
    where e.transaction_date <= p_date
      and e.status = 'posted'
  ),
  payments as (
    select 'payment'::text as entry_type,
           p.date as entry_date,
           p.amount
    from public.credit_payments p
    join customer_ids ci on ci.credit_customer_id = p.credit_customer_id
    where p.date <= p_date
      and p.status = 'posted'
  )
  select u.entry_type, u.entry_date, u.amount
  from (
    select * from credits
    union all
    select * from payments
  ) u
  order by u.entry_date asc, u.entry_type asc;
end;
$$;
comment on function public.get_customer_credit_breakdown_as_of(text, date) is 'Per-entry breakdown: credit and payment rows with date and amount for overdue detail modal.';

-- Combined: summary + breakdown in one call (one round-trip for overdue modal)
create or replace function public.get_customer_credit_detail_as_of(
  p_customer_name text,
  p_date date,
  p_from date default null
)
returns table (
  customer_name text,
  vehicle_no text,
  credit_taken numeric,
  settlement_done numeric,
  remaining numeric,
  last_payment_date date,
  first_sale_date date,
  last_credit_date date,
  credit_entries jsonb,
  payment_entries jsonb,
  opening_balance numeric,
  closing_balance numeric
)
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_from date := p_from;
begin
  perform public.require_staff_access();
  return query
  with customer_ids as (
    select c.id as credit_customer_id
    from public.credit_customers c
    where lower(trim(c.customer_name)) = lower(trim(p_customer_name))
  ),
  opening as (
    select
      coalesce(sum(e.amount) filter (where e.status = 'posted' and (v_from is not null and e.transaction_date < v_from)), 0)
      - coalesce(sum(0), 0) as credit_before
    from public.credit_entries e
    where e.credit_customer_id in (select credit_customer_id from customer_ids)
  ),
  pay_before as (
    select coalesce(sum(p.amount), 0) as paid_before
    from public.credit_payments p
    where p.credit_customer_id in (select credit_customer_id from customer_ids)
      and p.status = 'posted'
      and v_from is not null
      and p.date < v_from
  ),
  period_credit as (
    select coalesce(sum(e.amount), 0) as credit_taken,
           min(e.transaction_date) as first_sale_date,
           max(e.transaction_date) as last_credit_date
    from public.credit_entries e
    where e.credit_customer_id in (select credit_customer_id from customer_ids)
      and e.status = 'posted'
      and e.transaction_date <= p_date
      and (v_from is null or e.transaction_date >= v_from)
  ),
  period_pay as (
    select coalesce(sum(p.amount), 0) as settlement_done,
           max(p.date) as last_payment_date
    from public.credit_payments p
    where p.credit_customer_id in (select credit_customer_id from customer_ids)
      and p.status = 'posted'
      and p.date <= p_date
      and (v_from is null or p.date >= v_from)
  ),
  name_row as (
    select max(c.customer_name)::text as customer_name, max(c.vehicle_no)::text as vehicle_no
    from public.credit_customers c
    where c.id in (select credit_customer_id from customer_ids)
  ),
  credits_json as (
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'id', e.id,
        'entry_date', e.transaction_date,
        'amount', e.amount,
        'fuel_type', e.fuel_type,
        'quantity', e.quantity,
        'amount_settled', e.amount_settled,
        'status', e.status,
        'entry_kind', e.entry_kind,
        'created_by_name', coalesce(nullif(trim(u.display_name), ''), nullif(trim(u.email), ''), '')
      ) order by e.transaction_date, e.created_at, e.id
    ), '[]'::jsonb) as entries
    from public.credit_entries e
    left join public.users u on u.auth_user_id = e.created_by
    where e.credit_customer_id in (select credit_customer_id from customer_ids)
      and e.transaction_date <= p_date
      and (v_from is null or e.transaction_date >= v_from)
  ),
  payments_json as (
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'entry_date', p.date,
        'amount', p.amount,
        'payment_mode', p.payment_mode,
        'note', p.note,
        'same_day_settlement', coalesce(p.same_day_settlement, false),
        'status', p.status,
        'created_by_name', coalesce(nullif(trim(u.display_name), ''), nullif(trim(u.email), ''), '')
      ) order by p.date, p.created_at, p.id
    ), '[]'::jsonb) as entries
    from public.credit_payments p
    left join public.users u on u.auth_user_id = p.created_by
    where p.credit_customer_id in (select credit_customer_id from customer_ids)
      and p.date <= p_date
      and (v_from is null or p.date >= v_from)
  )
  select
    n.customer_name,
    n.vehicle_no,
    pc.credit_taken,
    pp.settlement_done,
    (pc.credit_taken - pp.settlement_done),
    pp.last_payment_date,
    pc.first_sale_date,
    pc.last_credit_date,
    cj.entries,
    pj.entries,
    case when v_from is null then 0::numeric
         else (select coalesce(sum(e.amount), 0) from public.credit_entries e
               where e.credit_customer_id in (select credit_customer_id from customer_ids)
                 and e.status = 'posted' and e.transaction_date < v_from)
            - (select paid_before from pay_before)
    end,
    case when v_from is null then (pc.credit_taken - pp.settlement_done)
         else (
           (select coalesce(sum(e.amount), 0) from public.credit_entries e
            where e.credit_customer_id in (select credit_customer_id from customer_ids)
              and e.status = 'posted' and e.transaction_date < v_from)
           - (select paid_before from pay_before)
           + pc.credit_taken - pp.settlement_done
         )
    end
  from name_row n
  cross join period_credit pc
  cross join period_pay pp
  cross join credits_json cj
  cross join payments_json pj;
end;
$$;
comment on function public.get_customer_credit_detail_as_of(text, date, date) is
  'Customer statement for a date range. Totals, opening and closing come from SQL. p_from null means all history up to p_date.';

-- Credit ledger aggregated by customer name (one row per customer; primary id for Settle/Delete)
create or replace function public.get_credit_ledger_aggregated()
returns table (
  id uuid,
  customer_name text,
  vehicle_no text,
  amount_due numeric,
  prepaid_balance numeric,
  date date,
  last_payment date,
  notes text
)
language plpgsql security definer stable
set search_path = public
as $$
begin
  perform public.require_staff_access();
  return query
  with ranked as (
    select c.id, c.customer_name, c.vehicle_no, c.amount_due, c.prepaid_balance, c.date, c.last_payment, c.notes,
           row_number() over (
             partition by lower(trim(c.customer_name))
             order by c.amount_due desc nulls last, c.prepaid_balance desc nulls last, c.created_at desc
           ) as rn
    from public.credit_customers c
  ),
  agg as (
    select lower(trim(r.customer_name)) as name_key,
           sum(r.amount_due) as total_due,
           sum(r.prepaid_balance) as total_prepaid,
           min(r.date) as min_date,
           max(r.last_payment) as max_last_pay,
           (array_agg(r.notes order by r.amount_due desc nulls last))[1] as first_notes
    from ranked r
    group by lower(trim(r.customer_name))
  )
  select r.id,
         r.customer_name::text as customer_name,
         r.vehicle_no::text as vehicle_no,
         a.total_due::numeric as amount_due,
         a.total_prepaid::numeric as prepaid_balance,
         a.min_date as date,
         a.max_last_pay as last_payment,
         a.first_notes::text as notes
  from ranked r
  join agg a on lower(trim(r.customer_name)) = a.name_key
  where r.rn = 1
  order by
    case when a.total_prepaid > 0 and a.total_due <= a.total_prepaid then 0 else 1 end,
    case
      when a.total_prepaid > 0 and a.total_due <= a.total_prepaid then a.total_prepaid
      else a.total_due - a.total_prepaid
    end desc nulls last,
    r.customer_name;
end;
$$;
comment on function public.get_credit_ledger_aggregated() is 'Credit ledger with one row per customer (grouped by name). Advance payments listed first.';

-- Portfolio credit activity for overview page (totals + per-customer breakdown)
create or replace function public.get_credit_overview_period(
  p_from date,
  p_to date
)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  with _auth as (select public.require_staff_access()),
  credit_agg as (
    select lower(trim(c.customer_name)) as name_key,
           min(c.customer_name)::text as customer_name,
           coalesce(sum(e.amount), 0)::numeric as credit_taken
    from public.credit_entries e
    inner join public.credit_customers c on c.id = e.credit_customer_id
    where e.transaction_date <= p_to
      and e.status = 'posted'
      and (p_from is null or e.transaction_date >= p_from)
    group by 1
  ),
  payment_agg as (
    select lower(trim(c.customer_name)) as name_key,
           min(c.customer_name)::text as customer_name,
           coalesce(sum(p.amount), 0)::numeric as settled
    from public.credit_payments p
    inner join public.credit_customers c on c.id = p.credit_customer_id
    where p.date <= p_to
      and p.status = 'posted'
      and (p_from is null or p.date >= p_from)
    group by 1
  ),
  merged as (
    select coalesce(c.customer_name, p.customer_name) as customer_name,
           coalesce(c.credit_taken, 0) as credit_taken,
           coalesce(p.settled, 0) as settled,
           coalesce(c.credit_taken, 0) - coalesce(p.settled, 0) as overdue
    from credit_agg c
    full outer join payment_agg p using (name_key)
  ),
  totals as (
    select coalesce((select sum(credit_taken) from credit_agg), 0)::numeric as credit_taken,
           coalesce((select sum(settled) from payment_agg), 0)::numeric as settled
  ),
  top_customers as (
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'customer_name', s.customer_name,
          'credit_taken', s.credit_taken,
          'settled', s.settled,
          'overdue', s.overdue
        )
        order by s.credit_taken desc, s.customer_name
      ),
      '[]'::jsonb
    ) as rows
    from (
      select customer_name, credit_taken, settled, overdue
      from merged
      where credit_taken > 0 or settled > 0
      order by credit_taken desc, customer_name
      limit 50
    ) s
  )
  select jsonb_build_object(
    'credit_taken', t.credit_taken,
    'settled', t.settled,
    'overdue', t.credit_taken - t.settled,
    'customers', tc.rows
  )
  from _auth
  cross join totals t
  cross join top_customers tc;
$$;
comment on function public.get_credit_overview_period(date, date) is
  'Portfolio credit activity for a date range (null p_from = all time): totals and per-customer breakdown.';

create or replace function public.credit_customers_normalize_name()
returns trigger
language plpgsql
as $$
begin
  new.customer_name := btrim(regexp_replace(new.customer_name, '\s+', ' ', 'g'));
  return new;
end;
$$;

comment on function public.credit_customers_normalize_name() is
  'Trigger: store credit_customers.customer_name trimmed with inner whitespace collapsed to one space.';

revoke all on function public.credit_customers_normalize_name() from public, anon;

drop trigger if exists credit_customers_normalize_name on public.credit_customers;
create trigger credit_customers_normalize_name
  before insert or update of customer_name on public.credit_customers
  for each row execute function public.credit_customers_normalize_name();

create or replace function public.credit_customers_guard_date()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'UPDATE' and old.date is distinct from new.date then
    raise exception 'Customer date is fixed. Opening balances are recorded as credit entries.';
  end if;
  return new;
end;
$$;

drop trigger if exists credit_customers_guard_date on public.credit_customers;
create trigger credit_customers_guard_date
  before update on public.credit_customers
  for each row execute function public.credit_customers_guard_date();

create or replace function public.credit_customers_guard_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE'
     and new.credit_limit is distinct from old.credit_limit
     and not public.is_admin()
     and coalesce(auth.role(), '') is distinct from 'service_role' then
    raise exception 'Only an admin can change the credit limit.';
  end if;
  return new;
end;
$$;

drop trigger if exists credit_customers_guard_limit on public.credit_customers;
create trigger credit_customers_guard_limit
  before update on public.credit_customers
  for each row execute function public.credit_customers_guard_limit();

revoke all on function public.credit_customers_guard_limit() from public, anon;
grant execute on function public.credit_customers_guard_limit() to authenticated;

create or replace function public.get_credit_aging(p_as_of date default public.meter_station_today())
returns table (
  customer_id uuid,
  customer_name text,
  bucket text,
  period_from date,
  period_to date,
  credit_taken numeric,
  settlement_done numeric,
  outstanding numeric
)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  perform public.require_staff_access();

  return query
  with customers as (
    -- One line per name, like the credit list and customer page; the link opens the row that owes most.
    select
      c.id,
      lower(trim(c.customer_name)) as name_key,
      first_value(c.id) over w as primary_id,
      first_value(trim(c.customer_name)) over w as display_name
    from public.credit_customers c
    window w as (
      partition by lower(trim(c.customer_name))
      order by c.amount_due desc nulls last, c.prepaid_balance desc nulls last, c.created_at desc
    )
  ),
  activity as (
    select e.credit_customer_id as cid, e.transaction_date as d, e.amount as credit, 0::numeric as settled
    from public.credit_entries e
    where e.status = 'posted'
      and e.transaction_date <= p_as_of
    union all
    select p.credit_customer_id, p.date, 0::numeric, p.amount
    from public.credit_payments p
    where p.status = 'posted'
      and p.date <= p_as_of
  ),
  bucketed as (
    select
      cu.name_key,
      cu.primary_id,
      cu.display_name,
      a.d,
      a.credit,
      a.settled,
      case
        when p_as_of - a.d <= 30 then '0-30'
        when p_as_of - a.d <= 60 then '31-60'
        when p_as_of - a.d <= 90 then '61-90'
        else '90+'
      end as bucket
    from activity a
    join customers cu on cu.id = a.cid
  ),
  totals as (
    select
      b.name_key,
      b.primary_id,
      b.display_name,
      b.bucket,
      min(b.d) as first_date,
      sum(b.credit) as credit,
      sum(b.settled) as settled
    from bucketed b
    group by b.name_key, b.primary_id, b.display_name, b.bucket
  )
  select
    t.primary_id,
    t.display_name,
    t.bucket,
    case t.bucket
      when '0-30' then p_as_of - 30
      when '31-60' then p_as_of - 60
      when '61-90' then p_as_of - 90
      else t.first_date
    end,
    case t.bucket
      when '0-30' then p_as_of
      when '31-60' then p_as_of - 31
      when '61-90' then p_as_of - 61
      else p_as_of - 91
    end,
    t.credit,
    t.settled,
    t.credit - t.settled
  from totals t
  where abs(t.credit - t.settled) > 0.009;
end;
$$;

comment on function public.get_credit_aging(date) is
  'Aging by date window as of p_as_of (0-30, 31-60, 61-90, 90+ days back). One row per customer name (all its rows summed) per window with posted credit taken, settlements, and outstanding = credit - settlements in that window, matching the customer page Activity for the same dates. customer_id is the row that owes most. Negative outstanding is an advance.';

revoke all on function public.get_credit_aging(date) from public, anon;
grant execute on function public.get_credit_aging(date) to authenticated;

create or replace function public.check_credit_balances()
returns table (
  customer_id uuid,
  customer_name text,
  stored_due numeric,
  stored_prepaid numeric,
  book_due numeric,
  book_prepaid numeric,
  issue text
)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Only an admin can run the credit balance check';
  end if;

  return query
  with books as (
    select
      c.id,
      c.customer_name,
      c.amount_due as stored_due,
      c.prepaid_balance as stored_prepaid,
      coalesce(e.due, 0) as book_due,
      greatest(0, coalesce(p.paid, 0) - coalesce(e.settled, 0)) as book_prepaid
    from public.credit_customers c
    left join (
      select credit_customer_id,
             sum(amount - amount_settled) as due,
             sum(amount_settled) as settled
      from public.credit_entries
      where status = 'posted'
      group by credit_customer_id
    ) e on e.credit_customer_id = c.id
    left join (
      select credit_customer_id, sum(amount) as paid
      from public.credit_payments
      where status = 'posted'
      group by credit_customer_id
    ) p on p.credit_customer_id = c.id
  )
  select
    b.id,
    b.customer_name::text,
    b.stored_due,
    b.stored_prepaid,
    b.book_due,
    b.book_prepaid,
    case
      when b.stored_due > 0.009 and b.stored_prepaid > 0.009 then 'Owes money and holds advance'
      else 'Stored balance does not match entries'
    end
  from books b
  where abs(b.stored_due - b.book_due) > 0.009
     or abs(b.stored_prepaid - b.book_prepaid) > 0.009
     or (b.stored_due > 0.009 and b.stored_prepaid > 0.009)
  order by b.customer_name;
end;
$$;

-- ============================================================================
-- AUDIT TRIGGERS (automatic logging of sensitive operations)
-- ============================================================================

-- Generic audit trigger function
create or replace function public.audit_trigger_fn()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old jsonb;
  v_new jsonb;
begin
  if coalesce(current_setting('app.force_audit', true), '') is distinct from 'true' then
    if coalesce(current_setting('app.skip_credit_audit', true), '') = 'true' then
      if tg_op = 'DELETE' then
        return old;
      end if;
      return new;
    elsif exists (
      select 1 from public.runtime_flags
      where key = 'audit' and value = 'off'
    ) then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;
  end if;

  if tg_op = 'DELETE' then
    insert into public.audit_log (table_name, record_id, action, old_data, performed_by, performed_by_email)
    values (tg_table_name, old.id, tg_op, to_jsonb(old), auth.uid(), auth.jwt() ->> 'email');
    return old;
  elsif tg_op = 'UPDATE' then
    select
      jsonb_object_agg(n.key, o.value),
      jsonb_object_agg(n.key, n.value)
    into v_old, v_new
    from jsonb_each(to_jsonb(new)) n
    left join jsonb_each(to_jsonb(old)) o on o.key = n.key
    where n.key <> 'updated_at'
      and o.value is distinct from n.value;

    if v_new is null then
      return new;
    end if;

    insert into public.audit_log (table_name, record_id, action, old_data, new_data, performed_by, performed_by_email)
    values (tg_table_name, new.id, tg_op, v_old, v_new, auth.uid(), auth.jwt() ->> 'email');
    return new;
  elsif tg_op = 'INSERT' then
    insert into public.audit_log (table_name, record_id, action, new_data, performed_by, performed_by_email)
    values (tg_table_name, new.id, tg_op, to_jsonb(new), auth.uid(), auth.jwt() ->> 'email');
    return new;
  end if;
  return null;
end;
$$;

comment on function public.audit_trigger_fn() is
  'Writes audit_log unless runtime_flags.audit is off (staging). UPDATE rows hold only changed columns; an update that changes nothing but updated_at is not logged.';

-- One batch per call so the maintenance script can commit between deletes.
create or replace function public.purge_audit_log_batch(
  p_keep interval default interval '6 months',
  p_batch integer default 5000
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cutoff timestamptz;
  v_deleted integer;
begin
  if p_keep is null or p_keep < interval '30 days' then
    raise exception 'audit retention must be at least 30 days';
  end if;
  if p_batch is null or p_batch < 1 or p_batch > 20000 then
    raise exception 'audit purge batch must be between 1 and 20000';
  end if;

  v_cutoff := timezone('utc', now()) - p_keep;

  delete from public.audit_log
  where id in (
    select id
    from public.audit_log
    where performed_at < v_cutoff
    order by performed_at
    limit p_batch
  );

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

comment on function public.purge_audit_log_batch(interval, integer) is
  'Delete one batch of audit_log rows older than p_keep (default 6 months). Not granted to app roles; scripts/purge-audit-log.sh calls it.';

revoke all on function public.purge_audit_log_batch(interval, integer) from public, anon, authenticated, service_role;

-- Audit triggers for sensitive tables (users: full trail; financial: full trail)
drop trigger if exists audit_staff_trigger on public.users;
drop trigger if exists audit_users_trigger on public.users;
create trigger audit_users_trigger
  after insert or update or delete on public.users
  for each row execute function public.audit_trigger_fn();

-- DSR petrol: full audit
drop trigger if exists audit_dsr_petrol_trigger on public.dsr_petrol;
create trigger audit_dsr_petrol_trigger
  after insert or update or delete on public.dsr_petrol
  for each row execute function public.audit_trigger_fn();

-- DSR diesel: full audit
drop trigger if exists audit_dsr_diesel_trigger on public.dsr_diesel;
create trigger audit_dsr_diesel_trigger
  after insert or update or delete on public.dsr_diesel
  for each row execute function public.audit_trigger_fn();

-- DSR stock: audit triggers live on the underlying per-product tables (applied by prior migration).
-- No trigger needed on the dsr_stock view itself.

-- Expenses: full audit
drop trigger if exists audit_expenses_delete_trigger on public.expenses;
drop trigger if exists audit_expenses_trigger on public.expenses;
create trigger audit_expenses_trigger
  after insert or update or delete on public.expenses
  for each row execute function public.audit_trigger_fn();

-- Credit customers: full audit
drop trigger if exists audit_credit_delete_trigger on public.credit_customers;
drop trigger if exists audit_credit_trigger on public.credit_customers;
create trigger audit_credit_trigger
  after insert or update or delete on public.credit_customers
  for each row execute function public.audit_trigger_fn();

drop trigger if exists audit_credit_entries_trigger on public.credit_entries;
create trigger audit_credit_entries_trigger
  after insert or update or delete on public.credit_entries
  for each row execute function public.audit_trigger_fn();

-- Staff members: full audit
drop trigger if exists audit_staff_members_trigger on public.employees;
drop trigger if exists audit_employees_trigger on public.employees;
create trigger audit_employees_trigger
  after insert or update or delete on public.employees
  for each row execute function public.audit_trigger_fn();

-- Salary payments: full audit
drop trigger if exists audit_salary_payments_trigger on public.salary_payments;
create trigger audit_salary_payments_trigger
  after insert or update or delete on public.salary_payments
  for each row execute function public.audit_trigger_fn();

drop trigger if exists audit_salary_lop_exclusions_trigger on public.salary_lop_exclusions;
create trigger audit_salary_lop_exclusions_trigger
  after insert or update or delete on public.salary_lop_exclusions
  for each row execute function public.audit_trigger_fn();

-- Staff attendance: full audit
drop trigger if exists audit_staff_attendance_trigger on public.employee_attendance;
drop trigger if exists audit_employee_attendance_trigger on public.employee_attendance;
create trigger audit_employee_attendance_trigger
  after insert or update or delete on public.employee_attendance
  for each row execute function public.audit_trigger_fn();

-- Credit payments: full audit
drop trigger if exists audit_credit_payments_trigger on public.credit_payments;
create trigger audit_credit_payments_trigger
  after insert or update or delete on public.credit_payments
  for each row execute function public.audit_trigger_fn();

-- Day closing: full audit
drop trigger if exists audit_day_closing_trigger on public.day_closing;
create trigger audit_day_closing_trigger
  after insert or update or delete on public.day_closing
  for each row execute function public.audit_trigger_fn();

-- Invoices: full audit
drop trigger if exists audit_invoices_trigger on public.invoices;
create trigger audit_invoices_trigger
  after insert or update or delete on public.invoices
  for each row execute function public.audit_trigger_fn();

-- ─── Pump settings (centralized configuration) ───────────────────────────────

create table if not exists public.pump_settings (
  id int primary key default 1 check (id = 1),
  config jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

comment on table public.pump_settings is 'Single-row JSON config for station branding, alerts, shifts, pump layout, billing defaults.';

insert into public.pump_settings (id, config)
values (1, '{}'::jsonb)
on conflict (id) do nothing;

alter table public.pump_settings enable row level security;

drop policy if exists pump_settings_select_authenticated on public.pump_settings;
create policy pump_settings_select_authenticated
  on public.pump_settings for select to authenticated
  using ((select public.is_supervisor_or_admin()));

drop policy if exists pump_settings_upsert_admin on public.pump_settings;
create policy pump_settings_upsert_admin
  on public.pump_settings for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

grant select on public.pump_settings to authenticated;
grant insert, update on public.pump_settings to authenticated;

-- RPC execute grants for authenticated clients
grant execute on function public.require_staff_access() to authenticated;
grant execute on function public.check_page_access(text) to authenticated;
revoke all on function public.get_page_session(text) from public, anon;
grant execute on function public.get_page_session(text) to authenticated;
grant execute on function public.update_dsr_buying_price(uuid, numeric, text, text, uuid, numeric, numeric, numeric, numeric, numeric, numeric) to authenticated;
grant execute on function public.get_day_closing_breakdown(date) to authenticated;
grant execute on function public.get_night_cash_available() to authenticated;
grant execute on function public.preview_night_cash_collection(date, date) to authenticated;
grant execute on function public.collect_night_cash(date, date, text) to authenticated;
grant execute on function public.save_day_closing(date, numeric, numeric, text, uuid) to authenticated;
grant execute on function public.set_day_closing_certified(date, boolean, text) to authenticated;
grant execute on function public.save_e20_testing_register(date, text, text, jsonb, jsonb, boolean, timestamptz, text, text) to authenticated;
grant execute on function public.e20_parse_yes_no(text) to authenticated;
grant execute on function public.add_credit_entry(text, date, numeric, text, text, numeric, text, text, text, uuid, text, uuid) to authenticated;
grant execute on function public.record_credit_payment(uuid, date, numeric, text, text, boolean, uuid) to authenticated;
grant execute on function public.batch_record_credit_settlements(uuid[], uuid, date, numeric, text, text, boolean, uuid) to authenticated;
grant execute on function public.delete_credit_payment(uuid) to authenticated;
grant execute on function public.delete_credit_entry(uuid) to authenticated;
grant execute on function public.delete_day_closing(uuid) to authenticated;
grant execute on function public.get_credit_ledger_aggregated() to authenticated;
grant execute on function public.get_credit_overview_period(date, date) to authenticated;
grant execute on function public.get_open_credit_as_of(date) to authenticated;
grant execute on function public.get_outstanding_credit_list_as_of(date) to authenticated;
grant execute on function public.get_customer_credit_summary_as_of(text, date) to authenticated;
grant execute on function public.get_customer_credit_detail_as_of(text, date, date) to authenticated;
grant execute on function public.get_credit_aging(date) to authenticated;
grant execute on function public.check_credit_balances() to authenticated;
grant execute on function public.upsert_staff(text, text, text) to authenticated;
grant execute on function public.delete_staff(text) to authenticated;
grant execute on function public.save_invoice(date, text, text, text, text, text, text, text, numeric, text, jsonb, uuid) to authenticated;
grant execute on function public.get_dsr_stock_range(date, date) to authenticated;
grant execute on function public.sum_expenses(date, date, boolean) to authenticated;
grant execute on function public.expense_totals_by_category(date, date) to authenticated;
grant execute on function public.expense_totals_by_day(date, date) to authenticated;
grant execute on function public.sum_credit_given(date, date) to authenticated;
grant execute on function public.billing_totals_by_date(date, date) to authenticated;
grant execute on function public.purchase_totals_by_date(date, date) to authenticated;
grant execute on function public.save_employee_attendance_batch(date, jsonb) to authenticated;
grant execute on function public.compute_day_closing_components(date) to authenticated;
-- Shift-wise meter readings with staff attribution and cash short.
-- Additive / backward compatible: daily dsr_petrol / dsr_diesel are unchanged.
-- Optional enrichment so operators can see who sold how much from which nozzle.

-- ─── Nozzle assignments (who ran which meter this shift) ─────────────────────

create table if not exists public.meter_shift_readings (
  id uuid primary key default uuid_generate_v4(),
  reading_date date not null,
  product text not null
    check (product in ('petrol', 'diesel')),
  shift text not null
    check (shift in ('morning', 'afternoon')),
  employee_id uuid not null references public.employees (id) on delete restrict,
  pump_no smallint not null
    check (pump_no between 1 and 8),
  nozzle_no smallint not null
    check (nozzle_no between 1 and 8),
  opening_meter numeric(14, 2) not null default 0
    check (opening_meter >= 0),
  closing_meter numeric(14, 2) not null default 0
    check (closing_meter >= 0),
  testing_litres numeric(14, 2) not null default 0
    check (testing_litres >= 0),
  remarks text
    check (remarks is null or char_length(remarks) <= 500),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default timezone('utc'::text, now()),
  updated_at timestamptz not null default timezone('utc'::text, now()),
  constraint meter_shift_readings_unique_nozzle
    unique (reading_date, product, shift, pump_no, nozzle_no),
  constraint meter_shift_readings_closing_gte_opening
    check (closing_meter >= opening_meter)
);

create index if not exists meter_shift_readings_date_shift_idx
  on public.meter_shift_readings (reading_date desc, shift);

create index if not exists meter_shift_readings_employee_date_idx
  on public.meter_shift_readings (employee_id, reading_date desc);

comment on table public.meter_shift_readings is
  'Per-nozzle shift meters + staff. Writes only via save/delete_meter_shift_readings RPCs.';

comment on column public.meter_shift_readings.shift is
  'Shift key: morning | afternoon (labels from pump_settings.config.shifts).';

comment on column public.meter_shift_readings.testing_litres is
  'Testing litres attributed to this nozzle for the shift (subtracted from gross sale for expected cash).';

-- ─── Staff cash handover per shift (short = expected − collected) ───────────

create table if not exists public.meter_shift_cash (
  id uuid primary key default uuid_generate_v4(),
  reading_date date not null,
  shift text not null
    check (shift in ('morning', 'afternoon')),
  employee_id uuid not null references public.employees (id) on delete restrict,
  cash_collected numeric(14, 2) not null default 0
    check (cash_collected >= 0),
  remarks text
    check (remarks is null or char_length(remarks) <= 500),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default timezone('utc'::text, now()),
  updated_at timestamptz not null default timezone('utc'::text, now()),
  phone_pay numeric(14, 2) not null default 0
    check (phone_pay >= 0),
  credit_amount numeric(14, 2) not null default 0
    check (credit_amount >= 0),
  expense_amount numeric(14, 2) not null default 0
    check (expense_amount >= 0),
  constraint meter_shift_cash_unique_staff
    unique (reading_date, shift, employee_id)
);

create index if not exists meter_shift_cash_date_shift_idx
  on public.meter_shift_cash (reading_date desc, shift);

create index if not exists meter_shift_cash_employee_date_idx
  on public.meter_shift_cash (employee_id, reading_date desc);

comment on table public.meter_shift_cash is
  'Staff handover per shift: cash + phone pay + cached credit + expenses. Total = sum of four. Short = expected − total.';

comment on column public.meter_shift_cash.cash_collected is
  'Hard cash handed over by staff for the shift (₹).';

comment on column public.meter_shift_cash.phone_pay is
  'PhonePe / UPI collected by staff for the shift (₹).';

comment on column public.meter_shift_cash.credit_amount is
  'Cached shift-attributed credit (₹). Synced from credit_entries; used for short / reports.';

comment on column public.meter_shift_cash.expense_amount is
  'Cached shift-attributed expenses (₹). Synced from expenses; used for short / reports.';
-- ─── RLS (select only — writes go through SECURITY DEFINER RPCs) ─────────────

alter table public.meter_shift_readings enable row level security;
alter table public.meter_shift_cash enable row level security;

drop policy if exists "meter_shift_readings_select" on public.meter_shift_readings;
create policy "meter_shift_readings_select" on public.meter_shift_readings
  for select to authenticated
  using ((select public.is_supervisor_or_admin()));

drop policy if exists "meter_shift_readings_insert" on public.meter_shift_readings;
drop policy if exists "meter_shift_readings_update" on public.meter_shift_readings;
drop policy if exists "meter_shift_readings_delete" on public.meter_shift_readings;
drop policy if exists "meter_shift_readings_delete_admin" on public.meter_shift_readings;
drop policy if exists "meter_shift_readings_delete_staff" on public.meter_shift_readings;

drop policy if exists "meter_shift_cash_select" on public.meter_shift_cash;
create policy "meter_shift_cash_select" on public.meter_shift_cash
  for select to authenticated
  using ((select public.is_supervisor_or_admin()));

drop policy if exists "meter_shift_cash_insert" on public.meter_shift_cash;
drop policy if exists "meter_shift_cash_update" on public.meter_shift_cash;
drop policy if exists "meter_shift_cash_delete" on public.meter_shift_cash;
drop policy if exists "meter_shift_cash_delete_admin" on public.meter_shift_cash;
drop policy if exists "meter_shift_cash_delete_staff" on public.meter_shift_cash;

revoke insert, update, delete on public.meter_shift_readings from authenticated;
revoke insert, update, delete on public.meter_shift_cash from authenticated;
grant select on public.meter_shift_readings to authenticated;
grant select on public.meter_shift_cash to authenticated;

-- ─── Audit ──────────────────────────────────────────────────────────────────

drop trigger if exists audit_meter_shift_readings_trigger on public.meter_shift_readings;
create trigger audit_meter_shift_readings_trigger
  after insert or update or delete on public.meter_shift_readings
  for each row execute function public.audit_trigger_fn();

-- Cash and phone pay stay audited. credit_amount / expense_amount are a cache
-- of the ledger and are refreshed on every attributed credit or expense write.
drop trigger if exists audit_meter_shift_cash_trigger on public.meter_shift_cash;
create trigger audit_meter_shift_cash_trigger
  after insert or delete on public.meter_shift_cash
  for each row execute function public.audit_trigger_fn();

drop trigger if exists audit_meter_shift_cash_update_trigger on public.meter_shift_cash;
create trigger audit_meter_shift_cash_update_trigger
  after update on public.meter_shift_cash
  for each row
  when (
    old.reading_date is distinct from new.reading_date
    or old.shift is distinct from new.shift
    or old.employee_id is distinct from new.employee_id
    or old.cash_collected is distinct from new.cash_collected
    or old.phone_pay is distinct from new.phone_pay
    or old.remarks is distinct from new.remarks
  )
  execute function public.audit_trigger_fn();

-- get_meter_shift_readings is defined once later (with suggested openings).

-- ─── Sync cached credit/expense on meter_shift_cash from attributed ledger ───

create or replace function public.sync_meter_shift_cash_ledger_totals(
  p_date date,
  p_shift text,
  p_employee_id uuid
)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_shift text := lower(btrim(coalesce(p_shift, '')));
  v_credit numeric := 0;
  v_expense numeric := 0;
begin
  perform public.require_staff_access();

  if p_date is null or p_employee_id is null or v_shift not in ('morning', 'afternoon') then
    return;
  end if;

  select
    coalesce((
      select sum(ce.amount)
      from public.credit_entries ce
      where ce.transaction_date = p_date
        and ce.shift = v_shift
        and ce.employee_id = p_employee_id
        and ce.status = 'posted'
    ), 0),
    coalesce((
      select sum(ex.amount)
      from public.expenses ex
      where ex.date = p_date
        and ex.shift = v_shift
        and ex.employee_id = p_employee_id
    ), 0)
  into v_credit, v_expense;

  insert into public.meter_shift_cash (
    reading_date, shift, employee_id,
    cash_collected, phone_pay, credit_amount, expense_amount,
    updated_at
  )
  values (
    p_date, v_shift, p_employee_id,
    0, 0, v_credit, v_expense,
    timezone('utc'::text, now())
  )
  on conflict (reading_date, shift, employee_id)
  do update set
    credit_amount = excluded.credit_amount,
    expense_amount = excluded.expense_amount,
    updated_at = timezone('utc'::text, now())
  where meter_shift_cash.credit_amount is distinct from excluded.credit_amount
     or meter_shift_cash.expense_amount is distinct from excluded.expense_amount;
end;
$$;

comment on function public.sync_meter_shift_cash_ledger_totals(date, text, uuid) is
  'Refresh meter_shift_cash credit_amount/expense_amount from attributed ledger rows. Provisioned staff only. Unchanged totals are not rewritten.';

create or replace function public.trg_sync_shift_cash_from_credit_entries()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if old.employee_id is not null and old.shift is not null then
      perform public.sync_meter_shift_cash_ledger_totals(
        old.transaction_date, old.shift, old.employee_id
      );
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.employee_id is not null and new.shift is not null then
      perform public.sync_meter_shift_cash_ledger_totals(
        new.transaction_date, new.shift, new.employee_id
      );
    end if;
    return new;
  end if;

  if (
       old.employee_id is distinct from new.employee_id
       or old.shift is distinct from new.shift
       or old.transaction_date is distinct from new.transaction_date
       or old.amount is distinct from new.amount
       or old.status is distinct from new.status
     )
     and old.employee_id is not null
     and old.shift is not null
  then
    perform public.sync_meter_shift_cash_ledger_totals(
      old.transaction_date, old.shift, old.employee_id
    );
  end if;

  if new.employee_id is not null and new.shift is not null
     and (
       old.employee_id is distinct from new.employee_id
       or old.shift is distinct from new.shift
       or old.transaction_date is distinct from new.transaction_date
       or old.amount is distinct from new.amount
       or old.status is distinct from new.status
     )
  then
    perform public.sync_meter_shift_cash_ledger_totals(
      new.transaction_date, new.shift, new.employee_id
    );
  end if;

  return new;
end;
$$;

drop trigger if exists credit_entries_shift_cash_sync on public.credit_entries;
create trigger credit_entries_shift_cash_sync
  after insert or update or delete on public.credit_entries
  for each row execute function public.trg_sync_shift_cash_from_credit_entries();

create or replace function public.trg_sync_shift_cash_from_expenses()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if old.employee_id is not null and old.shift is not null then
      perform public.sync_meter_shift_cash_ledger_totals(
        old.date, old.shift, old.employee_id
      );
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.employee_id is not null and new.shift is not null then
      perform public.sync_meter_shift_cash_ledger_totals(
        new.date, new.shift, new.employee_id
      );
    end if;
    return new;
  end if;

  if (
       old.employee_id is distinct from new.employee_id
       or old.shift is distinct from new.shift
       or old.date is distinct from new.date
       or old.amount is distinct from new.amount
     )
     and old.employee_id is not null
     and old.shift is not null
  then
    perform public.sync_meter_shift_cash_ledger_totals(
      old.date, old.shift, old.employee_id
    );
  end if;

  if new.employee_id is not null and new.shift is not null
     and (
       old.employee_id is distinct from new.employee_id
       or old.shift is distinct from new.shift
       or old.date is distinct from new.date
       or old.amount is distinct from new.amount
     )
  then
    perform public.sync_meter_shift_cash_ledger_totals(
      new.date, new.shift, new.employee_id
    );
  end if;

  return new;
end;
$$;

drop trigger if exists expenses_shift_cash_sync on public.expenses;
create trigger expenses_shift_cash_sync
  after insert or update or delete on public.expenses
  for each row execute function public.trg_sync_shift_cash_from_expenses();

create or replace function public.add_shift_expense(
  p_date date,
  p_shift text,
  p_employee_id uuid,
  p_category text,
  p_amount numeric,
  p_description text default null,
  p_request_id uuid default null
)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_replay jsonb;
  v_out jsonb;
  v_shift text;
  v_id uuid;
  v_category text;
begin
  perform public.require_staff_access();

  v_replay := public.write_request_replay(p_request_id, 'add_shift_expense');
  if v_replay is not null then
    return v_replay;
  end if;

  if p_date is null then
    raise exception 'Date is required';
  end if;
  if p_date > public.meter_station_today() then
    raise exception 'Expense date cannot be in the future';
  end if;
  if p_employee_id is null then
    raise exception 'employee_id is required';
  end if;
  v_shift := lower(btrim(coalesce(p_shift, '')));
  if v_shift not in ('morning', 'afternoon') then
    raise exception 'Shift must be morning or afternoon';
  end if;

  perform public.require_meter_shift_writable(p_date, v_shift);

  if p_amount is null or p_amount <= 0 then
    raise exception 'amount must be positive';
  end if;

  v_category := nullif(btrim(coalesce(p_category, '')), '');
  if v_category is null then
    raise exception 'category is required';
  end if;
  if lower(v_category) = 'salary' then
    raise exception 'Salary expenses cannot be added from the shift register';
  end if;
  if not exists (
    select 1 from public.expense_categories c where c.name = v_category
  ) then
    raise exception 'Unknown expense category';
  end if;
  if not exists (
    select 1 from public.employees e
    where e.id = p_employee_id and coalesce(e.is_active, true)
  ) then
    raise exception 'Unknown or inactive staff';
  end if;

  perform public.raise_if_day_closing_certified(p_date);

  insert into public.expenses (
    date, category, description, amount, employee_id, shift, created_by
  )
  values (
    p_date,
    v_category,
    nullif(btrim(coalesce(p_description, '')), ''),
    p_amount,
    p_employee_id,
    v_shift,
    auth.uid()
  )
  returning id into v_id;

  v_out := jsonb_build_object(
    'id', v_id,
    'date', p_date,
    'shift', v_shift,
    'employee_id', p_employee_id,
    'amount', p_amount,
    'category', v_category
  );
  perform public.write_request_store(p_request_id, 'add_shift_expense', v_out);
  return v_out;
end;
$$;

comment on function public.add_shift_expense(date, text, uuid, text, numeric, text, uuid) is
  'Shift register expense attributed to staff + shift. Rejects a certified day and future dates (IST). Retry-safe with p_request_id.';

create or replace function public.delete_shift_credit_entry(p_entry_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_row public.credit_entries%rowtype;
begin
  perform public.require_staff_access();

  select * into v_row from public.credit_entries where id = p_entry_id;
  if not found then
    raise exception 'Credit entry not found';
  end if;
  if v_row.employee_id is null or v_row.shift is null then
    raise exception 'Only shift-register credit entries can be removed here';
  end if;

  if v_row.status is distinct from 'cancelled' then
    perform public.require_meter_shift_writable(v_row.transaction_date, v_row.shift);
    perform public.raise_if_day_closing_certified(v_row.transaction_date);
  end if;

  if not public.is_admin() and v_row.created_by is distinct from auth.uid() then
    raise exception 'Only the creator or an admin can remove this credit sale';
  end if;

  perform 1 from public.credit_customers where id = v_row.credit_customer_id for update;

  perform set_config('app.skip_day_closing_refresh', 'true', true);
  perform set_config('app.skip_credit_sync', 'true', true);

  delete from public.credit_entries
  where id = p_entry_id;

  perform set_config('app.skip_credit_sync', '', true);
  perform set_config('app.skip_day_closing_refresh', '', true);

  if v_row.status is distinct from 'cancelled' then
    perform public.reallocate_credit_settlements(v_row.credit_customer_id);
    perform public.sync_saved_day_closing_for_date(v_row.transaction_date);
  end if;

  return jsonb_build_object('deleted', true, 'id', p_entry_id);
end;
$$;

comment on function public.delete_shift_credit_entry(uuid) is
  'Remove a shift-register credit sale. The row is deleted, not marked cancelled.';

create or replace function public.delete_shift_expense(p_expense_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_row public.expenses%rowtype;
begin
  perform public.require_staff_access();

  select * into v_row from public.expenses where id = p_expense_id;
  if not found then
    raise exception 'Expense not found';
  end if;
  if v_row.employee_id is null or v_row.shift is null then
    raise exception 'Only shift-register expenses can be removed here';
  end if;

  perform public.require_meter_shift_writable(v_row.date, v_row.shift);

  if not public.is_admin() and v_row.created_by is distinct from auth.uid() then
    raise exception 'Only the creator or an admin can remove this expense';
  end if;

  delete from public.expenses where id = p_expense_id;

  return jsonb_build_object('deleted', true, 'id', p_expense_id);
end;
$$;

comment on function public.delete_shift_expense(uuid) is
  'Remove a shift-attributed expense; respects shift write lock; cache sync via trigger.';

create or replace function public.get_shift_staff_ledger(p_date date, p_shift text)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_shift text;
begin
  perform public.require_staff_access();
  if p_date is null then
    raise exception 'Date is required';
  end if;
  v_shift := lower(btrim(coalesce(p_shift, '')));
  if v_shift not in ('morning', 'afternoon') then
    raise exception 'Shift must be morning or afternoon';
  end if;

  return jsonb_build_object(
    'date', p_date,
    'shift', v_shift,
    'credit', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', e.id,
          'employee_id', e.employee_id,
          'customer_name', c.customer_name,
          'fuel_type', e.fuel_type,
          'quantity', e.quantity,
          'amount', e.amount,
          'amount_settled', e.amount_settled,
          'status', e.status,
          'created_by', e.created_by
        )
        order by c.customer_name, e.created_at
      )
      from public.credit_entries e
      join public.credit_customers c on c.id = e.credit_customer_id
      where e.transaction_date = p_date
        and e.shift = v_shift
        and e.employee_id is not null
        and e.status = 'posted'
    ), '[]'::jsonb),
    'expenses', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', x.id,
          'employee_id', x.employee_id,
          'category', x.category,
          'description', x.description,
          'amount', x.amount,
          'created_by', x.created_by
        )
        order by x.created_at
      )
      from public.expenses x
      where x.date = p_date
        and x.shift = v_shift
        and x.employee_id is not null
    ), '[]'::jsonb)
  );
end;
$$;

-- ─── save_meter_shift_readings ──────────────────────────────────────────────

create or replace function public.save_meter_shift_readings(
  p_date date,
  p_shift text,
  p_nozzles jsonb,
  p_cash jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_shift text;
  v_row jsonb;
  v_product text;
  v_pump smallint;
  v_nozzle smallint;
  v_employee uuid;
  v_opening numeric;
  v_closing numeric;
  v_testing numeric;
  v_remarks text;
  v_cash_amt numeric;
  v_phone_pay numeric;
  v_kept_nozzles int := 0;
  v_kept_cash int := 0;
  v_keys text[] := array[]::text[];
  v_emp_ids uuid[] := array[]::uuid[];
  v_existing_count int;
  v_morning_close numeric;
  v_dsr_apply jsonb;
begin
  perform public.require_staff_access();

  if p_date is null then
    raise exception 'Date is required';
  end if;

  v_shift := lower(btrim(coalesce(p_shift, '')));
  if v_shift not in ('morning', 'afternoon') then
    raise exception 'Shift must be morning or afternoon';
  end if;

  perform public.require_meter_shift_writable(p_date, v_shift);

  if p_nozzles is null or jsonb_typeof(p_nozzles) <> 'array' then
    raise exception 'Nozzles payload must be a JSON array';
  end if;

  if p_cash is null then
    p_cash := '[]'::jsonb;
  end if;
  if jsonb_typeof(p_cash) <> 'array' then
    raise exception 'Cash payload must be a JSON array';
  end if;

  select count(*)::int into v_existing_count
  from public.meter_shift_readings r
  where r.reading_date = p_date and r.shift = v_shift;

  for v_row in
    select value from jsonb_array_elements(p_nozzles)
  loop
    v_employee := nullif(btrim(coalesce(v_row->>'employee_id', '')), '')::uuid;
    if v_employee is null then
      continue;
    end if;

    v_product := lower(btrim(coalesce(v_row->>'product', '')));
    if v_product not in ('petrol', 'diesel') then
      raise exception 'Invalid product in nozzle row';
    end if;

    v_pump := (v_row->>'pump_no')::smallint;
    v_nozzle := (v_row->>'nozzle_no')::smallint;
    if v_pump is null or v_nozzle is null
       or v_pump < 1 or v_pump > 8
       or v_nozzle < 1 or v_nozzle > 8 then
      raise exception 'Invalid pump/nozzle in nozzle row';
    end if;

    if not exists (
      select 1 from public.employees e
      where e.id = v_employee and coalesce(e.is_active, true)
    ) then
      raise exception 'Staff is inactive or missing';
    end if;

    v_opening := coalesce((v_row->>'opening_meter')::numeric, 0);
    v_closing := coalesce((v_row->>'closing_meter')::numeric, 0);
    v_testing := coalesce((v_row->>'testing_litres')::numeric, 0);
    if v_opening < 0 or v_closing < 0 or v_testing < 0 then
      raise exception 'Meter and testing values must be >= 0';
    end if;
    if v_closing < v_opening then
      raise exception 'Closing meter must be >= opening meter (P% · N%)', v_pump, v_nozzle;
    end if;
    if v_testing > (v_closing - v_opening) then
      raise exception 'Testing cannot exceed sale litres (P% · N%)', v_pump, v_nozzle;
    end if;

    if v_shift = 'afternoon' then
      select m.closing_meter into v_morning_close
      from public.meter_shift_readings m
      where m.reading_date = p_date
        and m.shift = 'morning'
        and m.product = v_product
        and m.pump_no = v_pump
        and m.nozzle_no = v_nozzle;
      if found and v_morning_close is not null
         and abs(v_opening - v_morning_close) > 0.001 then
        raise exception
          'Afternoon opening for % P%·N% (%) must match morning closing (%)',
          v_product, v_pump, v_nozzle, v_opening, v_morning_close;
      end if;
    end if;

    v_remarks := nullif(btrim(coalesce(v_row->>'remarks', '')), '');

    insert into public.meter_shift_readings (
      reading_date, product, shift, employee_id,
      pump_no, nozzle_no, opening_meter, closing_meter, testing_litres,
      remarks, created_by, updated_at
    )
    values (
      p_date, v_product, v_shift, v_employee,
      v_pump, v_nozzle, v_opening, v_closing, v_testing,
      v_remarks, v_uid, timezone('utc'::text, now())
    )
    on conflict (reading_date, product, shift, pump_no, nozzle_no)
    do update set
      employee_id = excluded.employee_id,
      opening_meter = excluded.opening_meter,
      closing_meter = excluded.closing_meter,
      testing_litres = excluded.testing_litres,
      remarks = excluded.remarks,
      updated_at = timezone('utc'::text, now())
    where (
      meter_shift_readings.employee_id, meter_shift_readings.opening_meter,
      meter_shift_readings.closing_meter, meter_shift_readings.testing_litres,
      meter_shift_readings.remarks
    ) is distinct from (
      excluded.employee_id, excluded.opening_meter,
      excluded.closing_meter, excluded.testing_litres,
      excluded.remarks
    );

    v_keys := array_append(v_keys, v_product || ':' || v_pump::text || ':' || v_nozzle::text);
    v_kept_nozzles := v_kept_nozzles + 1;
  end loop;

  if v_kept_nozzles = 0 and coalesce(v_existing_count, 0) > 0 then
    raise exception
      'Assign at least one nozzle, or use Clear shift to delete existing readings';
  end if;

  delete from public.meter_shift_readings r
  where r.reading_date = p_date
    and r.shift = v_shift
    and not (
      (r.product || ':' || r.pump_no::text || ':' || r.nozzle_no::text) = any (v_keys)
    );

  -- Morning re-save: keep afternoon openings in handoff with morning closings.
  if v_shift = 'morning' then
    if exists (
      select 1
      from public.meter_shift_readings m
      join public.meter_shift_readings a
        on a.reading_date = m.reading_date
       and a.product = m.product
       and a.pump_no = m.pump_no
       and a.nozzle_no = m.nozzle_no
       and a.shift = 'afternoon'
      where m.reading_date = p_date
        and m.shift = 'morning'
        and a.closing_meter < m.closing_meter - 0.001
    ) then
      raise exception
        'Cannot update morning: afternoon closing is below the new morning closing on one or more nozzles. Fix afternoon first.';
    end if;

    update public.meter_shift_readings a
    set
      opening_meter = m.closing_meter,
      testing_litres = least(
        a.testing_litres,
        greatest(a.closing_meter - m.closing_meter, 0)
      ),
      updated_at = timezone('utc'::text, now())
    from public.meter_shift_readings m
    where m.reading_date = p_date
      and m.shift = 'morning'
      and a.reading_date = m.reading_date
      and a.shift = 'afternoon'
      and a.product = m.product
      and a.pump_no = m.pump_no
      and a.nozzle_no = m.nozzle_no
      and (
        abs(a.opening_meter - m.closing_meter) > 0.001
        or a.testing_litres > greatest(a.closing_meter - m.closing_meter, 0) + 0.001
      );
  end if;

  for v_row in
    select value from jsonb_array_elements(p_cash)
  loop
    v_employee := nullif(btrim(coalesce(v_row->>'employee_id', '')), '')::uuid;
    if v_employee is null then
      continue;
    end if;

    if not exists (
      select 1 from public.employees e
      where e.id = v_employee and coalesce(e.is_active, true)
    ) then
      raise exception 'Cash row references inactive or unknown staff';
    end if;

    v_cash_amt := coalesce((v_row->>'cash_collected')::numeric, 0);
    v_phone_pay := coalesce((v_row->>'phone_pay')::numeric, 0);
    if v_cash_amt < 0 then
      raise exception 'Cash collected must be >= 0';
    end if;
    if v_phone_pay < 0 then
      raise exception 'Phone pay must be >= 0';
    end if;
    v_remarks := nullif(btrim(coalesce(v_row->>'remarks', '')), '');

    insert into public.meter_shift_cash (
      reading_date, shift, employee_id,
      cash_collected, phone_pay, credit_amount, expense_amount,
      remarks, created_by, updated_at
    )
    values (
      p_date, v_shift, v_employee,
      v_cash_amt, v_phone_pay, 0, 0,
      v_remarks, v_uid, timezone('utc'::text, now())
    )
    on conflict (reading_date, shift, employee_id)
    do update set
      cash_collected = excluded.cash_collected,
      phone_pay = excluded.phone_pay,
      remarks = excluded.remarks,
      updated_at = timezone('utc'::text, now())
    where (
      meter_shift_cash.cash_collected, meter_shift_cash.phone_pay, meter_shift_cash.remarks
    ) is distinct from (
      excluded.cash_collected, excluded.phone_pay, excluded.remarks
    );

    v_emp_ids := array_append(v_emp_ids, v_employee);
    v_kept_cash := v_kept_cash + 1;
  end loop;

  foreach v_employee in array v_emp_ids
  loop
    perform public.sync_meter_shift_cash_ledger_totals(p_date, v_shift, v_employee);
  end loop;

  delete from public.meter_shift_cash c
  where c.reading_date = p_date
    and c.shift = v_shift
    and not (c.employee_id = any (v_emp_ids))
    and not exists (
      select 1 from public.meter_shift_readings r
      where r.reading_date = c.reading_date
        and r.shift = c.shift
        and r.employee_id = c.employee_id
    )
    and not exists (
      select 1 from public.credit_entries e
      where e.transaction_date = c.reading_date
        and e.shift = c.shift
        and e.employee_id = c.employee_id
    )
    and not exists (
      select 1 from public.expenses x
      where x.date = c.reading_date
        and x.shift = c.shift
        and x.employee_id = c.employee_id
    );

  v_dsr_apply := public.apply_shift_aggregate_to_dsr(p_date);

  return public.get_meter_shift_readings(p_date, v_shift)
    || jsonb_build_object(
      'saved_nozzles', v_kept_nozzles,
      'saved_cash', v_kept_cash,
      'dsr_meters_updated', coalesce(v_dsr_apply->'updated', '[]'::jsonb)
    );
end;
$$;

comment on function public.save_meter_shift_readings(date, text, jsonb, jsonb) is
  'Upsert shift nozzle + cash/phone; credit/expense cached from ledger. Push meters into dsr_*. Rows whose values are unchanged are not rewritten.';


-- ─── delete_meter_shift_readings ────────────────────────────────────────────

create or replace function public.delete_meter_shift_readings(
  p_date date,
  p_shift text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shift text;
  v_n int;
  v_c int;
  v_credit int := 0;
  v_expense int := 0;
  v_settled int := 0;
  v_customer_id uuid;
  v_dsr_apply jsonb;
begin
  perform public.require_staff_access();
  if not public.is_admin() then
    raise exception 'Only admin can delete shift readings';
  end if;

  if p_date is null then
    raise exception 'Date is required';
  end if;

  v_shift := lower(btrim(coalesce(p_shift, '')));
  if v_shift not in ('morning', 'afternoon') then
    raise exception 'Shift must be morning or afternoon';
  end if;

  select count(*)::int into v_settled
  from public.credit_entries e
  where e.transaction_date = p_date
    and e.shift = v_shift
    and e.employee_id is not null
    and e.status = 'posted'
    and coalesce(e.amount_settled, 0) > 0;
  if v_settled > 0 then
    raise exception
      'Cannot clear shift: % credit sale(s) already have payments. Remove settlements first.',
      v_settled;
  end if;

  for v_customer_id in
    select distinct e.credit_customer_id
    from public.credit_entries e
    where e.transaction_date = p_date
      and e.shift = v_shift
      and e.employee_id is not null
      and e.status = 'posted'
  loop
    delete from public.credit_entries e
    where e.transaction_date = p_date
      and e.shift = v_shift
      and e.employee_id is not null
      and e.credit_customer_id = v_customer_id
      and e.status = 'posted';
    get diagnostics v_n = row_count;
    v_credit := v_credit + v_n;
    perform public.reallocate_credit_settlements(v_customer_id);
  end loop;

  delete from public.credit_entries e
  where e.transaction_date = p_date
    and e.shift = v_shift
    and e.employee_id is not null
    and e.status = 'cancelled';

  delete from public.expenses x
  where x.date = p_date
    and x.shift = v_shift
    and x.employee_id is not null;
  get diagnostics v_expense = row_count;

  delete from public.meter_shift_readings
  where reading_date = p_date and shift = v_shift;
  get diagnostics v_n = row_count;

  delete from public.meter_shift_cash
  where reading_date = p_date and shift = v_shift;
  get diagnostics v_c = row_count;

  v_dsr_apply := public.apply_shift_aggregate_to_dsr(p_date);

  return jsonb_build_object(
    'date', p_date,
    'shift', v_shift,
    'deleted_nozzles', v_n,
    'deleted_cash', v_c,
    'deleted_credit', v_credit,
    'deleted_expenses', v_expense,
    'dsr_meters_updated', coalesce(v_dsr_apply->'updated', '[]'::jsonb)
  );
end;
$$;

comment on function public.delete_meter_shift_readings(date, text) is
  'Admin-only: remove shift nozzles and cash, delete shift credit sales, delete shift expenses, and refresh dsr_* meters.';

grant execute on function public.delete_meter_shift_readings(date, text) to authenticated;

create or replace function public.get_meter_shift_prior_closings(
  p_date date,
  p_shift text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shift text;
  v_prior_date date;
  v_prior_shift text;
begin
  perform public.require_staff_access();

  if p_date is null then
    raise exception 'Date is required';
  end if;

  v_shift := lower(btrim(coalesce(p_shift, '')));
  if v_shift not in ('morning', 'afternoon') then
    raise exception 'Shift must be morning or afternoon';
  end if;

  if v_shift = 'afternoon' then
    v_prior_date := p_date;
    v_prior_shift := 'morning';
  else
    v_prior_date := p_date - 1;
    v_prior_shift := 'afternoon';
  end if;

  return jsonb_build_object(
    'prior_date', v_prior_date,
    'prior_shift', v_prior_shift,
    'from_shift', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'product', r.product,
          'pump_no', r.pump_no,
          'nozzle_no', r.nozzle_no,
          'closing_meter', r.closing_meter
        )
        order by r.product, r.pump_no, r.nozzle_no
      )
      from public.meter_shift_readings r
      where r.reading_date = v_prior_date
        and r.shift = v_prior_shift
    ), '[]'::jsonb),
    'from_daily', jsonb_build_object(
      'petrol', (
        select jsonb_build_object(
          'closing_pump1_nozzle1', p.closing_pump1_nozzle1,
          'closing_pump1_nozzle2', p.closing_pump1_nozzle2,
          'closing_pump2_nozzle1', p.closing_pump2_nozzle1,
          'closing_pump2_nozzle2', p.closing_pump2_nozzle2
        )
        from public.dsr_petrol p
        where p.date < p_date
          and public.dsr_meter_row_is_complete(
            p.petrol_rate, p.dip_reading, p.stock, p.receipts
          )
        order by p.date desc
        limit 1
      ),
      'diesel', (
        select jsonb_build_object(
          'closing_pump1_nozzle1', d.closing_pump1_nozzle1,
          'closing_pump1_nozzle2', d.closing_pump1_nozzle2,
          'closing_pump2_nozzle1', d.closing_pump2_nozzle1,
          'closing_pump2_nozzle2', d.closing_pump2_nozzle2
        )
        from public.dsr_diesel d
        where d.date < p_date
          and public.dsr_meter_row_is_complete(
            d.diesel_rate, d.dip_reading, d.stock, d.receipts
          )
        order by d.date desc
        limit 1
      )
    )
  );
end;
$$;

comment on function public.get_meter_shift_prior_closings(date, text) is
  'Prior shift closings + last complete daily closings for opening prefill.';

grant execute on function public.get_meter_shift_prior_closings(date, text) to authenticated;

create or replace function public.meter_day_is_locked(p_date date)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.day_closing dc
    where dc.date = p_date
      and (
        coalesce(dc.certified, false)
        or dc.night_cash_collection_id is not null
      )
  );
$$;

comment on function public.meter_day_is_locked(date) is
  'True when day closing is certified or night cash collected — meter sync requires admin.';

grant execute on function public.meter_day_is_locked(date) to authenticated;

-- Meter rows are written only by save_dsr_meter_row / apply_shift_aggregate_to_dsr /
-- update_dsr_* (security definer); the client policies are closed.
drop policy if exists "dsr_petrol_insert_own" on public.dsr_petrol;
create policy "dsr_petrol_insert_own" on public.dsr_petrol
  for insert to authenticated with check (false);

drop policy if exists "dsr_petrol_update_by_role" on public.dsr_petrol;
create policy "dsr_petrol_update_by_role" on public.dsr_petrol
  for update to authenticated using (false) with check (false);

drop policy if exists "dsr_diesel_insert_own" on public.dsr_diesel;
create policy "dsr_diesel_insert_own" on public.dsr_diesel
  for insert to authenticated with check (false);

drop policy if exists "dsr_diesel_update_by_role" on public.dsr_diesel;
create policy "dsr_diesel_update_by_role" on public.dsr_diesel
  for update to authenticated using (false) with check (false);

create or replace function public.meter_day_has_closing(p_date date)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.day_closing dc where dc.date = p_date
  );
$$;

comment on function public.meter_day_has_closing(date) is
  'True when a day closing statement exists for the date (blocks supervisor shift edits).';

grant execute on function public.meter_day_has_closing(date) to authenticated;

create or replace function public.meter_day_has_daily_entry(p_date date)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.dsr_petrol p
    where p.date = p_date
      and public.dsr_meter_row_is_complete(
        p.petrol_rate, p.dip_reading, p.stock, p.receipts
      )
  )
  or exists (
    select 1
    from public.dsr_diesel d
    where d.date = p_date
      and public.dsr_meter_row_is_complete(
        d.diesel_rate, d.dip_reading, d.stock, d.receipts
      )
  );
$$;

comment on function public.meter_day_has_daily_entry(date) is
  'True when a completed daily MS or HSD sheet exists (excludes shift-sync stubs).';

grant execute on function public.meter_day_has_daily_entry(date) to authenticated;

drop function if exists public.meter_shift_lock_info(date);

-- Per-shift lock: supervisors may re-save until day closing is saved;
-- certified / night-cash collected also locks. Sync / daily push only checks
-- day-closing lock (certified / night cash).

create or replace function public.meter_shift_has_readings(p_date date, p_shift text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.meter_shift_readings r
    where r.reading_date = p_date
      and r.shift = lower(btrim(coalesce(p_shift, '')))
  );
$$;

comment on function public.meter_shift_has_readings(date, text) is
  'True when the given date+shift already has nozzle rows.';

grant execute on function public.meter_shift_has_readings(date, text) to authenticated;

create or replace function public.meter_shift_lock_info(
  p_date date,
  p_shift text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_day_locked boolean := false;
  v_closing_saved boolean := false;
  v_shift_saved boolean := false;
  v_shift text;
  v_today date := public.meter_station_today();
  v_reason text := null;
  v_readonly boolean := false;
begin
  perform public.require_staff_access();

  if p_date is null then
    raise exception 'Date is required';
  end if;

  v_shift := nullif(lower(btrim(coalesce(p_shift, ''))), '');
  if v_shift is not null and v_shift not in ('morning', 'afternoon') then
    raise exception 'Shift must be morning or afternoon';
  end if;

  v_day_locked := public.meter_day_is_locked(p_date);
  v_closing_saved := public.meter_day_has_closing(p_date);

  if v_shift is not null then
    v_shift_saved := public.meter_shift_has_readings(p_date, v_shift);
  end if;

  if v_day_locked and not public.is_admin() then
    v_readonly := true;
    v_reason :=
      'Day closing is certified or night cash is collected. Only an admin can change meters.';
  elsif v_closing_saved and not public.is_admin() then
    v_readonly := true;
    v_reason :=
      'Day closing is saved for this date. Only an admin can change shifts.';
  end if;

  return jsonb_build_object(
    'date', p_date,
    'shift', v_shift,
    'today', v_today,
    'day_locked', v_day_locked,
    'day_closing_saved', v_closing_saved,
    'past_closed', p_date < v_today and public.meter_day_has_daily_entry(p_date),
    'shift_has_data', v_shift_saved,
    'has_daily_entry', public.meter_day_has_daily_entry(p_date),
    'supervisor_readonly', v_readonly,
    'admin_can_edit', public.is_admin(),
    'lock_reason', v_reason
  );
end;
$$;

comment on function public.meter_shift_lock_info(date, text) is
  'Shift register lock for supervisors: day closing saved, or day certified / night cash collected.';

grant execute on function public.meter_shift_lock_info(date, text) to authenticated;

-- Sync / daily push: only block certified / night-cash days (not past+daily).
create or replace function public.require_meter_day_writable(p_date date)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.is_admin() then
    return;
  end if;

  if public.meter_day_is_locked(p_date) then
    raise exception
      'Day % is locked (certified or night cash collected). Only an admin can change meters.',
      p_date;
  end if;
end;
$$;

comment on function public.require_meter_day_writable(date) is
  'Non-admins blocked when day closing is certified or night cash is collected.';

-- Shift save: supervisors may re-save until day closing exists; admins always can.
create or replace function public.require_meter_shift_writable(p_date date, p_shift text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shift text;
begin
  perform public.require_meter_day_writable(p_date);

  if public.is_admin() then
    return;
  end if;

  v_shift := lower(btrim(coalesce(p_shift, '')));
  if v_shift not in ('morning', 'afternoon') then
    raise exception 'Shift must be morning or afternoon';
  end if;

  if public.meter_day_has_closing(p_date) then
    raise exception
      'Day closing is saved for %. Only an admin can change shift %.',
      p_date, v_shift;
  end if;
end;
$$;

comment on function public.require_meter_shift_writable(date, text) is
  'Supervisors can re-save a shift until day closing is saved; admins always can.';

grant execute on function public.require_meter_shift_writable(date, text) to authenticated;


-- ─── get_shift_aggregated_daily_meters ──────────────────────────────────────

create or replace function public.get_shift_aggregated_daily_meters(p_date date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_product text;
  v_result jsonb := jsonb_build_object('date', p_date);
  v_o11 numeric; v_o12 numeric; v_o21 numeric; v_o22 numeric;
  v_c11 numeric; v_c12 numeric; v_c21 numeric; v_c22 numeric;
  v_test numeric;
  v_s1 numeric; v_s2 numeric;
  v_has_any boolean;
  v_has_morning boolean;
  v_has_afternoon boolean;
begin
  perform public.require_staff_access();

  if p_date is null then
    raise exception 'Date is required';
  end if;

  foreach v_product in array array['petrol', 'diesel']
  loop
    select
      q.has_any,
      q.has_morning,
      q.has_afternoon,
      coalesce(q.o11_m, q.o11_a),
      coalesce(q.o12_m, q.o12_a),
      coalesce(q.o21_m, q.o21_a),
      coalesce(q.o22_m, q.o22_a),
      coalesce(q.c11_a, q.c11_m),
      coalesce(q.c12_a, q.c12_m),
      coalesce(q.c21_a, q.c21_m),
      coalesce(q.c22_a, q.c22_m),
      q.testing,
      q.s1,
      q.s2
    into
      v_has_any,
      v_has_morning,
      v_has_afternoon,
      v_o11, v_o12, v_o21, v_o22,
      v_c11, v_c12, v_c21, v_c22,
      v_test,
      v_s1, v_s2
    from (
      select
        count(*) > 0 as has_any,
        bool_or(r.shift = 'morning') as has_morning,
        bool_or(r.shift = 'afternoon') as has_afternoon,
        max(r.opening_meter) filter (where r.shift = 'morning' and r.pump_no = 1 and r.nozzle_no = 1) as o11_m,
        max(r.opening_meter) filter (where r.shift = 'afternoon' and r.pump_no = 1 and r.nozzle_no = 1) as o11_a,
        max(r.opening_meter) filter (where r.shift = 'morning' and r.pump_no = 1 and r.nozzle_no = 2) as o12_m,
        max(r.opening_meter) filter (where r.shift = 'afternoon' and r.pump_no = 1 and r.nozzle_no = 2) as o12_a,
        max(r.opening_meter) filter (where r.shift = 'morning' and r.pump_no = 2 and r.nozzle_no = 1) as o21_m,
        max(r.opening_meter) filter (where r.shift = 'afternoon' and r.pump_no = 2 and r.nozzle_no = 1) as o21_a,
        max(r.opening_meter) filter (where r.shift = 'morning' and r.pump_no = 2 and r.nozzle_no = 2) as o22_m,
        max(r.opening_meter) filter (where r.shift = 'afternoon' and r.pump_no = 2 and r.nozzle_no = 2) as o22_a,
        max(r.closing_meter) filter (where r.shift = 'afternoon' and r.pump_no = 1 and r.nozzle_no = 1) as c11_a,
        max(r.closing_meter) filter (where r.shift = 'morning' and r.pump_no = 1 and r.nozzle_no = 1) as c11_m,
        max(r.closing_meter) filter (where r.shift = 'afternoon' and r.pump_no = 1 and r.nozzle_no = 2) as c12_a,
        max(r.closing_meter) filter (where r.shift = 'morning' and r.pump_no = 1 and r.nozzle_no = 2) as c12_m,
        max(r.closing_meter) filter (where r.shift = 'afternoon' and r.pump_no = 2 and r.nozzle_no = 1) as c21_a,
        max(r.closing_meter) filter (where r.shift = 'morning' and r.pump_no = 2 and r.nozzle_no = 1) as c21_m,
        max(r.closing_meter) filter (where r.shift = 'afternoon' and r.pump_no = 2 and r.nozzle_no = 2) as c22_a,
        max(r.closing_meter) filter (where r.shift = 'morning' and r.pump_no = 2 and r.nozzle_no = 2) as c22_m,
        coalesce(sum(r.testing_litres), 0) as testing,
        coalesce(sum(greatest(r.closing_meter - r.opening_meter, 0)) filter (where r.pump_no = 1), 0) as s1,
        coalesce(sum(greatest(r.closing_meter - r.opening_meter, 0)) filter (where r.pump_no = 2), 0) as s2
      from public.meter_shift_readings r
      where r.reading_date = p_date
        and r.product = v_product
        and r.pump_no in (1, 2)
        and r.nozzle_no in (1, 2)
    ) q;

    if not coalesce(v_has_any, false) then
      v_result := v_result || jsonb_build_object(
        v_product,
        jsonb_build_object(
          'has_shifts', false,
          'has_morning', false,
          'has_afternoon', false
        )
      );
      continue;
    end if;

    v_c11 := coalesce(v_c11, v_o11);
    v_c12 := coalesce(v_c12, v_o12);
    v_c21 := coalesce(v_c21, v_o21);
    v_c22 := coalesce(v_c22, v_o22);
    v_s1 := coalesce(v_s1, 0);
    v_s2 := coalesce(v_s2, 0);
    v_test := coalesce(v_test, 0);

    v_result := v_result || jsonb_build_object(
      v_product,
      jsonb_build_object(
        'has_shifts', true,
        'has_morning', coalesce(v_has_morning, false),
        'has_afternoon', coalesce(v_has_afternoon, false),
        'opening_pump1_nozzle1', v_o11,
        'opening_pump1_nozzle2', v_o12,
        'opening_pump2_nozzle1', v_o21,
        'opening_pump2_nozzle2', v_o22,
        'closing_pump1_nozzle1', v_c11,
        'closing_pump1_nozzle2', v_c12,
        'closing_pump2_nozzle1', v_c21,
        'closing_pump2_nozzle2', v_c22,
        'sales_pump1', v_s1,
        'sales_pump2', v_s2,
        'total_sales', v_s1 + v_s2,
        'testing', v_test
      )
    );
  end loop;

  return v_result;
end;
$$;

comment on function public.get_shift_aggregated_daily_meters(date) is
  'Read-only shift rollup for meter form prefill. Entered nozzles only; never writes dsr_*.';

grant execute on function public.get_shift_aggregated_daily_meters(date) to authenticated;

-- sync_dsr_meters_from_shifts removed (no stub inserts).
-- Existing dsr_* meter columns refresh via apply_shift_aggregate_to_dsr on shift save/delete.

create or replace function public.apply_shift_aggregate_to_dsr(p_date date)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_agg jsonb;
  v_block jsonb;
  v_updated text[] := array[]::text[];
  v_id uuid;
begin
  perform public.require_staff_access();

  if p_date is null then
    raise exception 'Date is required';
  end if;

  if public.meter_day_is_locked(p_date) and not public.is_admin() then
    return jsonb_build_object(
      'date', p_date,
      'updated', '[]'::jsonb,
      'skipped_locked', true
    );
  end if;

  v_agg := public.get_shift_aggregated_daily_meters(p_date);

  -- 'updated' lists sheets that now match the shift rollup, written or already in sync.
  v_block := v_agg->'petrol';
  if coalesce((v_block->>'has_shifts')::boolean, false) then
    select p.id into v_id
    from public.dsr_petrol p
    where p.date = p_date
    order by p.created_at desc
    limit 1;

    if v_id is not null then
      update public.dsr_petrol p set
        opening_pump1_nozzle1 = s.opening_pump1_nozzle1,
        opening_pump1_nozzle2 = s.opening_pump1_nozzle2,
        opening_pump2_nozzle1 = s.opening_pump2_nozzle1,
        opening_pump2_nozzle2 = s.opening_pump2_nozzle2,
        closing_pump1_nozzle1 = s.closing_pump1_nozzle1,
        closing_pump1_nozzle2 = s.closing_pump1_nozzle2,
        closing_pump2_nozzle1 = s.closing_pump2_nozzle1,
        closing_pump2_nozzle2 = s.closing_pump2_nozzle2,
        sales_pump1 = s.sales_pump1,
        sales_pump2 = s.sales_pump2,
        total_sales = s.total_sales,
        testing = s.testing
      from (
        select
          coalesce((v_block->>'opening_pump1_nozzle1')::numeric, x.opening_pump1_nozzle1) as opening_pump1_nozzle1,
          coalesce((v_block->>'opening_pump1_nozzle2')::numeric, x.opening_pump1_nozzle2) as opening_pump1_nozzle2,
          coalesce((v_block->>'opening_pump2_nozzle1')::numeric, x.opening_pump2_nozzle1) as opening_pump2_nozzle1,
          coalesce((v_block->>'opening_pump2_nozzle2')::numeric, x.opening_pump2_nozzle2) as opening_pump2_nozzle2,
          coalesce((v_block->>'closing_pump1_nozzle1')::numeric, x.closing_pump1_nozzle1) as closing_pump1_nozzle1,
          coalesce((v_block->>'closing_pump1_nozzle2')::numeric, x.closing_pump1_nozzle2) as closing_pump1_nozzle2,
          coalesce((v_block->>'closing_pump2_nozzle1')::numeric, x.closing_pump2_nozzle1) as closing_pump2_nozzle1,
          coalesce((v_block->>'closing_pump2_nozzle2')::numeric, x.closing_pump2_nozzle2) as closing_pump2_nozzle2,
          coalesce((v_block->>'sales_pump1')::numeric, 0) as sales_pump1,
          coalesce((v_block->>'sales_pump2')::numeric, 0) as sales_pump2,
          coalesce((v_block->>'total_sales')::numeric, 0) as total_sales,
          coalesce((v_block->>'testing')::numeric, 0) as testing
        from public.dsr_petrol x
        where x.id = v_id
      ) s
      where p.id = v_id
        and (
          p.opening_pump1_nozzle1, p.opening_pump1_nozzle2, p.opening_pump2_nozzle1, p.opening_pump2_nozzle2,
          p.closing_pump1_nozzle1, p.closing_pump1_nozzle2, p.closing_pump2_nozzle1, p.closing_pump2_nozzle2,
          p.sales_pump1, p.sales_pump2, p.total_sales, p.testing
        ) is distinct from (
          s.opening_pump1_nozzle1, s.opening_pump1_nozzle2, s.opening_pump2_nozzle1, s.opening_pump2_nozzle2,
          s.closing_pump1_nozzle1, s.closing_pump1_nozzle2, s.closing_pump2_nozzle1, s.closing_pump2_nozzle2,
          s.sales_pump1, s.sales_pump2, s.total_sales, s.testing
        );
      v_updated := array_append(v_updated, 'petrol');
    end if;
  end if;

  v_block := v_agg->'diesel';
  if coalesce((v_block->>'has_shifts')::boolean, false) then
    select d.id into v_id
    from public.dsr_diesel d
    where d.date = p_date
    order by d.created_at desc
    limit 1;

    if v_id is not null then
      update public.dsr_diesel d set
        opening_pump1_nozzle1 = s.opening_pump1_nozzle1,
        opening_pump1_nozzle2 = s.opening_pump1_nozzle2,
        opening_pump2_nozzle1 = s.opening_pump2_nozzle1,
        opening_pump2_nozzle2 = s.opening_pump2_nozzle2,
        closing_pump1_nozzle1 = s.closing_pump1_nozzle1,
        closing_pump1_nozzle2 = s.closing_pump1_nozzle2,
        closing_pump2_nozzle1 = s.closing_pump2_nozzle1,
        closing_pump2_nozzle2 = s.closing_pump2_nozzle2,
        sales_pump1 = s.sales_pump1,
        sales_pump2 = s.sales_pump2,
        total_sales = s.total_sales,
        testing = s.testing
      from (
        select
          coalesce((v_block->>'opening_pump1_nozzle1')::numeric, x.opening_pump1_nozzle1) as opening_pump1_nozzle1,
          coalesce((v_block->>'opening_pump1_nozzle2')::numeric, x.opening_pump1_nozzle2) as opening_pump1_nozzle2,
          coalesce((v_block->>'opening_pump2_nozzle1')::numeric, x.opening_pump2_nozzle1) as opening_pump2_nozzle1,
          coalesce((v_block->>'opening_pump2_nozzle2')::numeric, x.opening_pump2_nozzle2) as opening_pump2_nozzle2,
          coalesce((v_block->>'closing_pump1_nozzle1')::numeric, x.closing_pump1_nozzle1) as closing_pump1_nozzle1,
          coalesce((v_block->>'closing_pump1_nozzle2')::numeric, x.closing_pump1_nozzle2) as closing_pump1_nozzle2,
          coalesce((v_block->>'closing_pump2_nozzle1')::numeric, x.closing_pump2_nozzle1) as closing_pump2_nozzle1,
          coalesce((v_block->>'closing_pump2_nozzle2')::numeric, x.closing_pump2_nozzle2) as closing_pump2_nozzle2,
          coalesce((v_block->>'sales_pump1')::numeric, 0) as sales_pump1,
          coalesce((v_block->>'sales_pump2')::numeric, 0) as sales_pump2,
          coalesce((v_block->>'total_sales')::numeric, 0) as total_sales,
          coalesce((v_block->>'testing')::numeric, 0) as testing
        from public.dsr_diesel x
        where x.id = v_id
      ) s
      where d.id = v_id
        and (
          d.opening_pump1_nozzle1, d.opening_pump1_nozzle2, d.opening_pump2_nozzle1, d.opening_pump2_nozzle2,
          d.closing_pump1_nozzle1, d.closing_pump1_nozzle2, d.closing_pump2_nozzle1, d.closing_pump2_nozzle2,
          d.sales_pump1, d.sales_pump2, d.total_sales, d.testing
        ) is distinct from (
          s.opening_pump1_nozzle1, s.opening_pump1_nozzle2, s.opening_pump2_nozzle1, s.opening_pump2_nozzle2,
          s.closing_pump1_nozzle1, s.closing_pump1_nozzle2, s.closing_pump2_nozzle1, s.closing_pump2_nozzle2,
          s.sales_pump1, s.sales_pump2, s.total_sales, s.testing
        );
      v_updated := array_append(v_updated, 'diesel');
    end if;
  end if;

  return jsonb_build_object(
    'date', p_date,
    'updated', to_jsonb(v_updated),
    'skipped_locked', false
  );
end;
$$;

comment on function public.apply_shift_aggregate_to_dsr(date) is
  'Update meter columns on existing dsr_* rows from shift rollup. Never inserts stubs; leaves dip/stock/rate/remarks alone. Rows already in sync are not rewritten.';

grant execute on function public.apply_shift_aggregate_to_dsr(date) to authenticated;


-- ─── sync_shift_meters_from_dsr ─────────────────────────────────────────────
-- Push openings to morning and closings to afternoon only from finished sheets.

create or replace function public.sync_shift_meters_from_dsr(
  p_date date,
  p_shift text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shift text;
  v_has_afternoon boolean;
  v_updated int := 0;
  v_n int;
begin
  perform public.require_staff_access();
  perform public.require_meter_day_writable(p_date);

  if p_date is null then
    raise exception 'Date is required';
  end if;

  v_shift := nullif(lower(btrim(coalesce(p_shift, ''))), '');
  if v_shift is not null and v_shift not in ('morning', 'afternoon') then
    raise exception 'Shift must be morning or afternoon';
  end if;

  select exists(
    select 1 from public.meter_shift_readings
    where reading_date = p_date and shift = 'afternoon'
  )
  into v_has_afternoon;

  -- Morning: align openings from complete daily only
  with daily as (
    (
      select 'petrol'::text as product,
        p.opening_pump1_nozzle1 as o11, p.opening_pump1_nozzle2 as o12,
        p.opening_pump2_nozzle1 as o21, p.opening_pump2_nozzle2 as o22
      from public.dsr_petrol p
      where p.date = p_date
        and public.dsr_meter_row_is_complete(
          p.petrol_rate, p.dip_reading, p.stock, p.receipts
        )
      order by p.created_at desc
      limit 1
    )
    union all
    (
      select 'diesel'::text,
        d.opening_pump1_nozzle1, d.opening_pump1_nozzle2,
        d.opening_pump2_nozzle1, d.opening_pump2_nozzle2
      from public.dsr_diesel d
      where d.date = p_date
        and public.dsr_meter_row_is_complete(
          d.diesel_rate, d.dip_reading, d.stock, d.receipts
        )
      order by d.created_at desc
      limit 1
    )
  ),
  nozzles as (
    select product, 1::smallint as pump_no, 1::smallint as nozzle_no, o11 as opening from daily
    union all select product, 1, 2, o12 from daily
    union all select product, 2, 1, o21 from daily
    union all select product, 2, 2, o22 from daily
  )
  update public.meter_shift_readings r set
    opening_meter = coalesce(n.opening, r.opening_meter),
    closing_meter = greatest(r.closing_meter, coalesce(n.opening, r.opening_meter)),
    updated_at = timezone('utc'::text, now())
  from nozzles n
  where r.reading_date = p_date
    and r.shift = 'morning'
    and r.product = n.product
    and r.pump_no = n.pump_no
    and r.nozzle_no = n.nozzle_no
    and (v_shift is null or v_shift = 'morning');

  get diagnostics v_n = row_count;
  v_updated := v_updated + coalesce(v_n, 0);

  if v_has_afternoon and (v_shift is null or v_shift = 'afternoon') then
    with daily as (
      (
        select 'petrol'::text as product,
          p.closing_pump1_nozzle1 as c11, p.closing_pump1_nozzle2 as c12,
          p.closing_pump2_nozzle1 as c21, p.closing_pump2_nozzle2 as c22
        from public.dsr_petrol p
        where p.date = p_date
          and public.dsr_meter_row_is_complete(
            p.petrol_rate, p.dip_reading, p.stock, p.receipts
          )
        order by p.created_at desc
        limit 1
      )
      union all
      (
        select 'diesel'::text,
          d.closing_pump1_nozzle1, d.closing_pump1_nozzle2,
          d.closing_pump2_nozzle1, d.closing_pump2_nozzle2
        from public.dsr_diesel d
        where d.date = p_date
          and public.dsr_meter_row_is_complete(
            d.diesel_rate, d.dip_reading, d.stock, d.receipts
          )
        order by d.created_at desc
        limit 1
      )
    ),
    nozzles as (
      select product, 1::smallint as pump_no, 1::smallint as nozzle_no, c11 as closing from daily
      union all select product, 1, 2, c12 from daily
      union all select product, 2, 1, c21 from daily
      union all select product, 2, 2, c22 from daily
    )
    update public.meter_shift_readings r set
      closing_meter = greatest(coalesce(n.closing, r.closing_meter), r.opening_meter),
      updated_at = timezone('utc'::text, now())
    from nozzles n
    where r.reading_date = p_date
      and r.shift = 'afternoon'
      and r.product = n.product
      and r.pump_no = n.pump_no
      and r.nozzle_no = n.nozzle_no;

    get diagnostics v_n = row_count;
    v_updated := v_updated + coalesce(v_n, 0);
  end if;

  -- Afternoon opening = morning closing (handoff continuity)
  if v_shift is null or v_shift = 'afternoon' then
    update public.meter_shift_readings aft set
      opening_meter = m.closing_meter,
      closing_meter = greatest(aft.closing_meter, m.closing_meter),
      updated_at = timezone('utc'::text, now())
    from public.meter_shift_readings m
    where aft.reading_date = p_date
      and aft.shift = 'afternoon'
      and m.reading_date = p_date
      and m.shift = 'morning'
      and m.product = aft.product
      and m.pump_no = aft.pump_no
      and m.nozzle_no = aft.nozzle_no;

    get diagnostics v_n = row_count;
    v_updated := v_updated + coalesce(v_n, 0);
  end if;

  return jsonb_build_object(
    'date', p_date,
    'shift', v_shift,
    'ok', true,
    'rows_touched', v_updated
  );
end;
$$;

comment on function public.sync_shift_meters_from_dsr(date, text) is
  'Push openings/closings from a finished meter sheet into shift rows; handoff afternoon open from morning close.';

-- ─── get_meter_shift_readings (with suggested openings) ─────────────────────

create or replace function public.get_meter_shift_readings(
  p_date date,
  p_shift text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shift text;
  v_petrol record;
  v_diesel record;
  v_petrol_complete boolean := false;
  v_diesel_complete boolean := false;
  v_prior jsonb;
  v_daily_meters jsonb;
  v_suggested jsonb := '{}'::jsonb;
begin
  perform public.require_staff_access();

  if p_date is null then
    raise exception 'Date is required';
  end if;

  v_shift := lower(btrim(coalesce(p_shift, '')));
  if v_shift not in ('morning', 'afternoon') then
    raise exception 'Shift must be morning or afternoon';
  end if;

  select p.*
  into v_petrol
  from public.dsr_petrol p
  where p.date = p_date
  order by p.created_at desc
  limit 1;

  select d.*
  into v_diesel
  from public.dsr_diesel d
  where d.date = p_date
  order by d.created_at desc
  limit 1;

  if v_petrol.id is not null then
    v_petrol_complete := public.dsr_meter_row_is_complete(
      v_petrol.petrol_rate, v_petrol.dip_reading, v_petrol.stock, v_petrol.receipts
    );
  end if;
  if v_diesel.id is not null then
    v_diesel_complete := public.dsr_meter_row_is_complete(
      v_diesel.diesel_rate, v_diesel.dip_reading, v_diesel.stock, v_diesel.receipts
    );
  end if;

  v_prior := public.get_meter_shift_prior_closings(p_date, v_shift);

  v_daily_meters := jsonb_build_object(
    'petrol', case when v_petrol.id is not null then jsonb_build_object(
      'opening_pump1_nozzle1', v_petrol.opening_pump1_nozzle1,
      'opening_pump1_nozzle2', v_petrol.opening_pump1_nozzle2,
      'opening_pump2_nozzle1', v_petrol.opening_pump2_nozzle1,
      'opening_pump2_nozzle2', v_petrol.opening_pump2_nozzle2,
      'closing_pump1_nozzle1', v_petrol.closing_pump1_nozzle1,
      'closing_pump1_nozzle2', v_petrol.closing_pump1_nozzle2,
      'closing_pump2_nozzle1', v_petrol.closing_pump2_nozzle1,
      'closing_pump2_nozzle2', v_petrol.closing_pump2_nozzle2,
      'sales_pump1', v_petrol.sales_pump1,
      'sales_pump2', v_petrol.sales_pump2,
      'total_sales', v_petrol.total_sales,
      'is_complete', v_petrol_complete
    ) else null end,
    'diesel', case when v_diesel.id is not null then jsonb_build_object(
      'opening_pump1_nozzle1', v_diesel.opening_pump1_nozzle1,
      'opening_pump1_nozzle2', v_diesel.opening_pump1_nozzle2,
      'opening_pump2_nozzle1', v_diesel.opening_pump2_nozzle1,
      'opening_pump2_nozzle2', v_diesel.opening_pump2_nozzle2,
      'closing_pump1_nozzle1', v_diesel.closing_pump1_nozzle1,
      'closing_pump1_nozzle2', v_diesel.closing_pump1_nozzle2,
      'closing_pump2_nozzle1', v_diesel.closing_pump2_nozzle1,
      'closing_pump2_nozzle2', v_diesel.closing_pump2_nozzle2,
      'sales_pump1', v_diesel.sales_pump1,
      'sales_pump2', v_diesel.sales_pump2,
      'total_sales', v_diesel.total_sales,
      'is_complete', v_diesel_complete
    ) else null end
  );

  select coalesce(
    jsonb_object_agg(
      (elem->>'product') || ':' || (elem->>'pump_no') || ':' || (elem->>'nozzle_no'),
      elem->'closing_meter'
    ),
    '{}'::jsonb
  )
  into v_suggested
  from jsonb_array_elements(coalesce(v_prior->'from_shift', '[]'::jsonb)) as elem;

  if v_shift = 'morning' then
    -- Same-day daily openings only from a finished sheet (avoid partial-row poison)
    if v_petrol_complete then
      v_suggested := v_suggested || jsonb_strip_nulls(jsonb_build_object(
        'petrol:1:1', coalesce(v_suggested->'petrol:1:1', v_daily_meters->'petrol'->'opening_pump1_nozzle1'),
        'petrol:1:2', coalesce(v_suggested->'petrol:1:2', v_daily_meters->'petrol'->'opening_pump1_nozzle2'),
        'petrol:2:1', coalesce(v_suggested->'petrol:2:1', v_daily_meters->'petrol'->'opening_pump2_nozzle1'),
        'petrol:2:2', coalesce(v_suggested->'petrol:2:2', v_daily_meters->'petrol'->'opening_pump2_nozzle2')
      ));
    end if;
    if v_diesel_complete then
      v_suggested := v_suggested || jsonb_strip_nulls(jsonb_build_object(
        'diesel:1:1', coalesce(v_suggested->'diesel:1:1', v_daily_meters->'diesel'->'opening_pump1_nozzle1'),
        'diesel:1:2', coalesce(v_suggested->'diesel:1:2', v_daily_meters->'diesel'->'opening_pump1_nozzle2'),
        'diesel:2:1', coalesce(v_suggested->'diesel:2:1', v_daily_meters->'diesel'->'opening_pump2_nozzle1'),
        'diesel:2:2', coalesce(v_suggested->'diesel:2:2', v_daily_meters->'diesel'->'opening_pump2_nozzle2')
      ));
    end if;
    if v_prior->'from_daily'->'petrol' is not null then
      v_suggested := v_suggested || jsonb_strip_nulls(jsonb_build_object(
        'petrol:1:1', coalesce(v_suggested->'petrol:1:1', v_prior->'from_daily'->'petrol'->'closing_pump1_nozzle1'),
        'petrol:1:2', coalesce(v_suggested->'petrol:1:2', v_prior->'from_daily'->'petrol'->'closing_pump1_nozzle2'),
        'petrol:2:1', coalesce(v_suggested->'petrol:2:1', v_prior->'from_daily'->'petrol'->'closing_pump2_nozzle1'),
        'petrol:2:2', coalesce(v_suggested->'petrol:2:2', v_prior->'from_daily'->'petrol'->'closing_pump2_nozzle2')
      ));
    end if;
    if v_prior->'from_daily'->'diesel' is not null then
      v_suggested := v_suggested || jsonb_strip_nulls(jsonb_build_object(
        'diesel:1:1', coalesce(v_suggested->'diesel:1:1', v_prior->'from_daily'->'diesel'->'closing_pump1_nozzle1'),
        'diesel:1:2', coalesce(v_suggested->'diesel:1:2', v_prior->'from_daily'->'diesel'->'closing_pump1_nozzle2'),
        'diesel:2:1', coalesce(v_suggested->'diesel:2:1', v_prior->'from_daily'->'diesel'->'closing_pump2_nozzle1'),
        'diesel:2:2', coalesce(v_suggested->'diesel:2:2', v_prior->'from_daily'->'diesel'->'closing_pump2_nozzle2')
      ));
    end if;
  end if;

  return jsonb_build_object(
    'date', p_date,
    'shift', v_shift,
    'rates', jsonb_build_object(
      'petrol', v_petrol.petrol_rate,
      'diesel', v_diesel.diesel_rate
    ),
    'daily_totals', jsonb_build_object(
      'petrol', jsonb_build_object(
        'total_sales', coalesce(v_petrol.total_sales, 0),
        'testing', coalesce(v_petrol.testing, 0),
        'has_row', v_petrol.id is not null,
        'has_complete_row', v_petrol_complete
      ),
      'diesel', jsonb_build_object(
        'total_sales', coalesce(v_diesel.total_sales, 0),
        'testing', coalesce(v_diesel.testing, 0),
        'has_row', v_diesel.id is not null,
        'has_complete_row', v_diesel_complete
      )
    ),
    'daily_meters', coalesce(v_daily_meters, '{}'::jsonb),
    'suggested_openings', v_suggested,
    'prior', v_prior,
    'nozzles', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', r.id,
          'product', r.product,
          'pump_no', r.pump_no,
          'nozzle_no', r.nozzle_no,
          'employee_id', r.employee_id,
          'employee_name', e.name,
          'opening_meter', r.opening_meter,
          'closing_meter', r.closing_meter,
          'testing_litres', r.testing_litres,
          'litres_sold', greatest(r.closing_meter - r.opening_meter, 0),
          'net_litres', greatest(r.closing_meter - r.opening_meter - r.testing_litres, 0),
          'remarks', r.remarks
        )
        order by r.product, r.pump_no, r.nozzle_no
      )
      from public.meter_shift_readings r
      left join public.employees e on e.id = r.employee_id
      where r.reading_date = p_date
        and r.shift = v_shift
    ), '[]'::jsonb),
    'cash', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', c.id,
          'employee_id', c.employee_id,
          'employee_name', e.name,
          'cash_collected', c.cash_collected,
          'phone_pay', c.phone_pay,
          'credit_amount', c.credit_amount,
          'expense_amount', c.expense_amount,
          'total_collected',
            coalesce(c.cash_collected, 0) + coalesce(c.phone_pay, 0)
            + coalesce(c.credit_amount, 0) + coalesce(c.expense_amount, 0),
          'remarks', c.remarks
        )
        order by e.display_order nulls last, e.name
      )
      from public.meter_shift_cash c
      left join public.employees e on e.id = c.employee_id
      where c.reading_date = p_date
        and c.shift = v_shift
    ), '[]'::jsonb),
    'attendance_hints', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'employee_id', a.employee_id,
          'employee_name', e.name,
          'status', a.status
        )
        order by e.display_order nulls last, e.name
      )
      from public.employee_attendance a
      join public.employees e on e.id = a.employee_id
      where a.date = p_date
        and a.shift = v_shift
        and a.status in ('present', 'half_day')
        and coalesce(e.is_active, true)
    ), '[]'::jsonb)
  );
end;
$$;

comment on function public.get_meter_shift_readings(date, text) is
  'Load shift nozzles, cash/phone/credit/expense, rates, daily meters, suggested openings, attendance hints.';

grant execute on function public.get_meter_shift_readings(date, text) to authenticated;
revoke all on function public.sync_meter_shift_cash_ledger_totals(date, text, uuid) from public, anon;
grant execute on function public.sync_meter_shift_cash_ledger_totals(date, text, uuid) to authenticated;
grant execute on function public.add_shift_expense(date, text, uuid, text, numeric, text, uuid) to authenticated;
grant execute on function public.delete_shift_credit_entry(uuid) to authenticated;
grant execute on function public.delete_shift_expense(uuid) to authenticated;
grant execute on function public.get_shift_staff_ledger(date, text) to authenticated;

-- ─── get_meter_sales_breakdown ──────────────────────────────────────────────

create or replace function public.get_meter_sales_breakdown(
  p_start date,
  p_end date
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.require_staff_access();

  if p_start is null or p_end is null then
    raise exception 'Start and end dates are required';
  end if;
  if p_end < p_start then
    raise exception 'End date must be on or after start date';
  end if;

  return (
    with readings as (
      select
        r.reading_date,
        r.shift,
        r.product,
        r.pump_no,
        r.employee_id,
        greatest(r.closing_meter - r.opening_meter, 0) as litres,
        greatest(r.closing_meter - r.opening_meter - r.testing_litres, 0) as net_litres
      from public.meter_shift_readings r
      where r.reading_date between p_start and p_end
    )
    select jsonb_build_object(
      'start', p_start,
      'end', p_end,
      'by_pump', coalesce((
        select jsonb_agg(to_jsonb(t) order by t.reading_date desc, t.shift, t.product, t.pump_no)
        from (
          select reading_date, shift, product, pump_no,
            sum(litres) as litres, sum(net_litres) as net_litres
          from readings
          group by reading_date, shift, product, pump_no
        ) t
      ), '[]'::jsonb),
      'by_shift', coalesce((
        select jsonb_agg(to_jsonb(t) order by t.reading_date desc, t.shift, t.product)
        from (
          select reading_date, shift, product,
            sum(litres) as litres, sum(net_litres) as net_litres,
            count(distinct employee_id) as staff_count
          from readings
          group by reading_date, shift, product
        ) t
      ), '[]'::jsonb),
      'by_salesman', coalesce((
        select jsonb_agg(to_jsonb(t) order by t.reading_date desc, t.employee_name, t.shift)
        from (
          select
            r.reading_date,
            r.shift,
            r.employee_id,
            e.name as employee_name,
            sum(case when r.product = 'petrol' then r.litres else 0 end) as petrol_litres,
            sum(case when r.product = 'diesel' then r.litres else 0 end) as diesel_litres,
            sum(case when r.product = 'petrol' then r.net_litres else 0 end) as petrol_net_litres,
            sum(case when r.product = 'diesel' then r.net_litres else 0 end) as diesel_net_litres,
            sum(r.litres) as total_litres,
            sum(r.net_litres) as net_litres,
            coalesce(max(c.cash_collected), 0) as cash_collected,
            coalesce(max(c.phone_pay), 0) as phone_pay,
            coalesce(max(c.credit_amount), 0) as credit_amount,
            coalesce(max(c.expense_amount), 0) as expense_amount,
            coalesce(max(c.cash_collected), 0) + coalesce(max(c.phone_pay), 0)
              + coalesce(max(c.credit_amount), 0) + coalesce(max(c.expense_amount), 0) as total_collected
          from readings r
          left join public.employees e on e.id = r.employee_id
          left join public.meter_shift_cash c
            on c.reading_date = r.reading_date
            and c.shift = r.shift
            and c.employee_id = r.employee_id
          group by r.reading_date, r.shift, r.employee_id, e.name
        ) t
      ), '[]'::jsonb),
      'daily_pump', coalesce((
        select jsonb_agg(to_jsonb(t) order by t.date desc, t.product)
        from (
          (
            select distinct on (p.date)
              p.date, 'petrol'::text as product,
              p.sales_pump1, p.sales_pump2, p.total_sales, p.testing
            from public.dsr_petrol p
            where p.date between p_start and p_end
            order by p.date, p.created_at desc
          )
          union all
          (
            select distinct on (d.date)
              d.date, 'diesel'::text as product,
              d.sales_pump1, d.sales_pump2, d.total_sales, d.testing
            from public.dsr_diesel d
            where d.date between p_start and p_end
            order by d.date, d.created_at desc
          )
        ) t
      ), '[]'::jsonb)
    )
  );
end;
$$;

comment on function public.get_meter_sales_breakdown(date, date) is
  'Pump / shift / salesman aggregates (cash + phone + credit + expense + total) plus daily pump columns.';


create or replace function public.get_dashboard_snapshot(p_start date, p_end date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_dsr jsonb;
  v_stock jsonb;
  v_expense numeric;
  v_credit numeric;
begin
  perform public.require_staff_access();
  if p_start is null or p_end is null or p_end < p_start then
    raise exception 'A valid date range is required';
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'date', d.date,
      'product', d.product,
      'total_sales', d.total_sales,
      'testing', d.testing,
      'stock', d.stock,
      'petrol_rate', d.petrol_rate,
      'diesel_rate', d.diesel_rate
    )
    order by d.date, d.product
  ), '[]'::jsonb)
  into v_dsr
  from public.dsr d
  where d.date between p_start and p_end;

  select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb)
  into v_stock
  from public.get_dsr_stock_range(p_start, p_end) s;

  v_expense := public.sum_expenses(p_start, p_end, false);
  v_credit := public.sum_credit_given(p_start, p_end);

  return jsonb_build_object(
    'dsrData', v_dsr,
    'stockData', v_stock,
    'expenseData', null,
    'creditData', null,
    'expenseTotal', v_expense,
    'creditGiven', v_credit
  );
end;
$$;

comment on function public.get_dashboard_snapshot(date, date) is
  'Dashboard range in one call: meter rows, stock, expense total, and posted credit given.';

grant execute on function public.get_dashboard_snapshot(date, date) to authenticated;

-- ============================================================================
-- STORAGE: avatar + staff photo buckets and object policies
-- ============================================================================
-- Mirrors 20260528300000_user_avatar, 20260528500000_employee_photo and
-- 20260707100000_staff_supervisor_access. Requires Supabase Storage (storage schema).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('user-avatars', 'user-avatars', false, 2097152, array['image/jpeg', 'image/png', 'image/webp']),
  ('staff-photos', 'staff-photos', false, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "user_avatars_select" on storage.objects;
create policy "user_avatars_select" on storage.objects
  for select to authenticated
  using (bucket_id = 'user-avatars');

drop policy if exists "user_avatars_insert_own" on storage.objects;
create policy "user_avatars_insert_own" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'user-avatars'
    and (storage.foldername(name))[1] = public.my_avatar_storage_folder()
  );

drop policy if exists "user_avatars_update_own" on storage.objects;
create policy "user_avatars_update_own" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'user-avatars'
    and (storage.foldername(name))[1] = public.my_avatar_storage_folder()
  )
  with check (
    bucket_id = 'user-avatars'
    and (storage.foldername(name))[1] = public.my_avatar_storage_folder()
  );

drop policy if exists "user_avatars_delete_own" on storage.objects;
create policy "user_avatars_delete_own" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'user-avatars'
    and (storage.foldername(name))[1] = public.my_avatar_storage_folder()
  );

drop policy if exists "staff_photos_select" on storage.objects;
create policy "staff_photos_select" on storage.objects
  for select to authenticated
  using (bucket_id = 'staff-photos');

drop policy if exists "staff_photos_insert_staff" on storage.objects;
create policy "staff_photos_insert_staff" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'staff-photos' and (select public.is_supervisor_or_admin()));

drop policy if exists "staff_photos_update_staff" on storage.objects;
create policy "staff_photos_update_staff" on storage.objects
  for update to authenticated
  using (bucket_id = 'staff-photos' and (select public.is_supervisor_or_admin()))
  with check (bucket_id = 'staff-photos' and (select public.is_supervisor_or_admin()));

drop policy if exists "staff_photos_delete_staff" on storage.objects;
create policy "staff_photos_delete_staff" on storage.objects
  for delete to authenticated
  using (bucket_id = 'staff-photos' and (select public.is_admin()));

-- ─── 20261030125449_tanker_decantation ───
-- Tanker decantation register: one row per compartment / product unloaded into a tank.
--
-- The operator records the tank dip (cm) and the stock it converts to (L) just before and just
-- after unloading, the invoice quantity, density and temperature, and optionally links the
-- purchase invoice in the vault. Sales are stopped while decanting, so the stock change is what
-- the tanker delivered:
--
--   received_litres          = stock_after - stock_before
--   delivery_variance_litres = received_litres - invoice_qty_litres   (negative = short delivery)
--
-- get_stock_variance (20261030125450) uses the day's decanted invoice quantity as the receipt
-- figure when a decantation exists, and reports the short delivery next to the dip variance.
--
-- Supervisors and admins add and edit rows; only admins delete. A supervisor cannot write a
-- row for a future date or for a day whose meters are locked (certified or night cash
-- collected), the same rule as the daily meter sheet.

create table if not exists public.tanker_decantations (
  id uuid primary key default gen_random_uuid(),
  decant_date date not null,
  product text not null check (product in ('petrol', 'diesel')),
  invoice_no text check (invoice_no is null or char_length(btrim(invoice_no)) between 1 and 64),
  invoice_document_id uuid references public.invoice_documents (id) on delete set null,
  truck_no text check (truck_no is null or char_length(btrim(truck_no)) between 1 and 32),
  invoice_qty_litres numeric(14, 2) not null check (invoice_qty_litres > 0),
  dip_before_cm numeric(8, 2) check (dip_before_cm is null or dip_before_cm >= 0),
  stock_before_litres numeric(14, 2) not null check (stock_before_litres >= 0),
  dip_after_cm numeric(8, 2) check (dip_after_cm is null or dip_after_cm >= 0),
  stock_after_litres numeric(14, 2) not null check (stock_after_litres >= 0),
  density_kg_m3 numeric(8, 2) check (density_kg_m3 is null or density_kg_m3 between 600 and 1000),
  invoice_density_kg_m3 numeric(8, 2)
    check (invoice_density_kg_m3 is null or invoice_density_kg_m3 between 600 and 1000),
  temperature_c numeric(5, 2) check (temperature_c is null or temperature_c between -10 and 70),
  received_litres numeric(14, 2) generated always as (stock_after_litres - stock_before_litres) stored,
  delivery_variance_litres numeric(14, 2)
    generated always as ((stock_after_litres - stock_before_litres) - invoice_qty_litres) stored,
  remarks text check (remarks is null or char_length(remarks) <= 500),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default timezone('utc'::text, now()),
  updated_at timestamptz not null default timezone('utc'::text, now()),
  constraint tanker_decantations_after_gte_before check (stock_after_litres >= stock_before_litres)
);

create index if not exists tanker_decantations_date_idx
  on public.tanker_decantations (decant_date desc, product);
create index if not exists tanker_decantations_invoice_document_idx
  on public.tanker_decantations (invoice_document_id)
  where invoice_document_id is not null;

comment on table public.tanker_decantations is
  'Tanker unloading: dip before/after, invoice qty, density, temperature. delivery_variance_litres < 0 is a short delivery. Feeds get_stock_variance receipts.';
comment on column public.tanker_decantations.stock_before_litres is
  'Tank stock (L) from the dip chart just before unloading.';
comment on column public.tanker_decantations.stock_after_litres is
  'Tank stock (L) from the dip chart after unloading and settling.';
comment on column public.tanker_decantations.delivery_variance_litres is
  '(stock_after - stock_before) - invoice_qty. Negative = short delivery.';
comment on column public.tanker_decantations.density_kg_m3 is
  'Observed density at the station (kg/m³).';
comment on column public.tanker_decantations.invoice_density_kg_m3 is
  'Density printed on the invoice / challan (kg/m³).';

create or replace function public.tanker_decantations_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_date date;
begin
  if tg_op = 'UPDATE' then
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  new.updated_at := timezone('utc'::text, now());
  new.invoice_no := nullif(btrim(coalesce(new.invoice_no, '')), '');
  new.truck_no := nullif(upper(btrim(coalesce(new.truck_no, ''))), '');
  new.remarks := nullif(btrim(coalesce(new.remarks, '')), '');

  if new.decant_date > public.meter_station_today() then
    raise exception 'Decantation date cannot be in the future.';
  end if;

  -- Same lock as the daily meter sheet: once the day is certified or its night cash collected,
  -- only an admin may change the stock that day's variance is computed from.
  if not coalesce(public.is_admin(), true) then
    foreach v_date in array array[new.decant_date, case when tg_op = 'UPDATE' then old.decant_date end] loop
      if v_date is not null and public.meter_day_is_locked(v_date) then
        raise exception 'Meters for % are locked (day certified or night cash collected). Ask an admin.', v_date;
      end if;
    end loop;
  end if;
  return new;
end;
$$;

drop trigger if exists tanker_decantations_guard on public.tanker_decantations;
create trigger tanker_decantations_guard
  before insert or update on public.tanker_decantations
  for each row execute function public.tanker_decantations_guard();

revoke all on function public.tanker_decantations_guard() from public, anon;

drop trigger if exists audit_tanker_decantations_trigger on public.tanker_decantations;
create trigger audit_tanker_decantations_trigger
  after insert or update or delete on public.tanker_decantations
  for each row execute function public.audit_trigger_fn();

alter table public.tanker_decantations enable row level security;

revoke all on table public.tanker_decantations from anon, authenticated;
grant select, insert, update, delete on table public.tanker_decantations to authenticated;

drop policy if exists "tanker_decantations_select" on public.tanker_decantations;
create policy "tanker_decantations_select" on public.tanker_decantations
  for select to authenticated
  using ((select public.is_supervisor_or_admin()));

drop policy if exists "tanker_decantations_insert_own" on public.tanker_decantations;
create policy "tanker_decantations_insert_own" on public.tanker_decantations
  for insert to authenticated
  with check ((select public.is_supervisor_or_admin()) and created_by = (select auth.uid()));

drop policy if exists "tanker_decantations_update_staff" on public.tanker_decantations;
create policy "tanker_decantations_update_staff" on public.tanker_decantations
  for update to authenticated
  using ((select public.is_supervisor_or_admin()))
  with check ((select public.is_supervisor_or_admin()));

drop policy if exists "tanker_decantations_delete_admin" on public.tanker_decantations;
create policy "tanker_decantations_delete_admin" on public.tanker_decantations
  for delete to authenticated
  using ((select public.is_admin()));

-- ─── 20261030125450_stock_variance ───
-- Dip vs book stock variance, per tank (product) and day.
--
--   receipts       = invoice qty from tanker_decantations that day, else dsr_*.receipts
--   book_stock     = opening_dip + receipts - meter_sales        (meter_sales = net of testing)
--   variance_l     = closing_dip - book_stock                    (negative = loss, positive = gain)
--   variance_pct   = variance_l / meter_sales * 100
--   variance_value = variance_l * that day's selling rate
--
-- Note the sign: dsr_stock.variation is book - dip (positive = loss). This RPC follows the
-- owner's view, dip - book, so a loss reads as a negative number of litres and rupees.
--
-- opening_dip is the last finished dip before the day, exactly as get_dsr_stock_range finds it.
-- A day without a finished meter sheet has null closing_dip and null variance.
--
-- Tolerance: pump_settings.config.alerts.stockVarianceTolerancePct (default 0.5). A day is
-- over_tolerance when |variance_pct| exceeds it.

create or replace function public.stock_variance_tolerance_pct()
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select case
       when s.config #>> '{alerts,stockVarianceTolerancePct}' ~ '^[0-9]+(\.[0-9]+)?$'
         then (s.config #>> '{alerts,stockVarianceTolerancePct}')::numeric
     end
     from public.pump_settings s where s.id = 1),
    0.5
  );
$$;

comment on function public.stock_variance_tolerance_pct() is
  'Stock variance tolerance (% of meter sales) from pump_settings.config.alerts.stockVarianceTolerancePct; 0.5 when unset.';

grant execute on function public.stock_variance_tolerance_pct() to authenticated;

create or replace function public.get_stock_variance(p_start date, p_end date)
returns table (
  date date,
  product text,
  opening_dip numeric,
  receipts numeric,
  dsr_receipts numeric,
  decanted_invoice_litres numeric,
  delivery_variance_litres numeric,
  meter_sales numeric,
  book_stock numeric,
  closing_dip numeric,
  variance_litres numeric,
  variance_pct numeric,
  rate numeric,
  variance_value numeric,
  tolerance_pct numeric,
  over_tolerance boolean
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tolerance numeric;
begin
  perform public.require_staff_access();
  if p_start is null or p_end is null then
    raise exception 'From and To dates are required.';
  end if;
  if p_start > p_end then
    raise exception 'From must be on or before To.';
  end if;
  if p_end - p_start > 400 then
    raise exception 'Choose a range of 400 days or less.';
  end if;

  v_tolerance := public.stock_variance_tolerance_pct();

  return query
  with stock as (
    select s.date, s.product, s.opening_stock, s.receipts, s.net_sale, s.dip_stock
    from public.get_dsr_stock_range(p_start, p_end) s
  ),
  decant as (
    select t.decant_date, t.product,
           sum(t.invoice_qty_litres) as invoice_litres,
           sum(t.delivery_variance_litres) as delivery_variance
    from public.tanker_decantations t
    where t.decant_date between p_start and p_end
    group by t.decant_date, t.product
  ),
  rates as (
    select x.date, 'petrol'::text as product, x.petrol_rate as rate
    from (select distinct on (p.date) p.date, p.petrol_rate
          from public.dsr_petrol p where p.date between p_start and p_end
          order by p.date, p.created_at desc nulls last, p.id desc) x
    union all
    select x.date, 'diesel'::text, x.diesel_rate
    from (select distinct on (d.date) d.date, d.diesel_rate
          from public.dsr_diesel d where d.date between p_start and p_end
          order by d.date, d.created_at desc nulls last, d.id desc) x
  ),
  calc as (
    select
      s.date,
      s.product,
      s.opening_stock as opening_dip,
      coalesce(dc.invoice_litres, s.receipts) as receipts,
      s.receipts as dsr_receipts,
      dc.invoice_litres as decanted_invoice_litres,
      dc.delivery_variance as delivery_variance_litres,
      s.net_sale as meter_sales,
      (s.opening_stock + coalesce(dc.invoice_litres, s.receipts) - s.net_sale) as book_stock,
      s.dip_stock as closing_dip,
      r.rate
    from stock s
    left join decant dc on dc.decant_date = s.date and dc.product = s.product
    left join rates r on r.date = s.date and r.product = s.product
  )
  select
    c.date,
    c.product,
    c.opening_dip,
    c.receipts,
    c.dsr_receipts,
    c.decanted_invoice_litres,
    c.delivery_variance_litres,
    c.meter_sales,
    c.book_stock,
    c.closing_dip,
    (c.closing_dip - c.book_stock) as variance_litres,
    case when c.closing_dip is not null and c.meter_sales > 0
      then round((c.closing_dip - c.book_stock) / c.meter_sales * 100, 3) end as variance_pct,
    c.rate,
    case when c.closing_dip is not null and c.rate is not null
      then round((c.closing_dip - c.book_stock) * c.rate, 2) end as variance_value,
    v_tolerance as tolerance_pct,
    coalesce(
      c.closing_dip is not null
        and c.meter_sales > 0
        and abs((c.closing_dip - c.book_stock) / c.meter_sales * 100) > v_tolerance,
      false
    ) as over_tolerance
  from calc c
  order by c.date desc, c.product;
end;
$$;

comment on function public.get_stock_variance(date, date) is
  'Per product and day: book = opening dip + receipts (decanted invoice qty, else DSR receipts) - net meter sale; variance = closing dip - book (negative = loss); % of meter sale; ₹ at selling rate; over_tolerance vs stock_variance_tolerance_pct().';

grant execute on function public.get_stock_variance(date, date) to authenticated;

-- ─── 20261030125451_attendant_short_excess ───
-- Short / excess per attendant and shift, computed on the server so the staff and salary
-- pages (and any report) show the same figure as the shift register.
--
--   expected       = net litres (closing - opening - testing, per nozzle) x that day's rate
--   handed_over    = cash + UPI (phone_pay) + shift credit + shift expenses
--   short_excess   = handed_over - expected          (negative = short, positive = excess)
--
-- This is the shift register's own figure (js/meterShiftReading.js computeStaffSummary) with
-- the sign flipped to "cash minus expected". There is no card column: card payments are
-- recorded as UPI. Rates come from that day's dsr_petrol / dsr_diesel row; with no rate the
-- expected and short_excess are null rather than a misleading 0.
--
-- Read-only. Turning a short into a salary deduction stays a separate, admin-confirmed
-- record_salary_payment call.

create or replace function public.get_attendant_short_excess(
  p_start date,
  p_end date,
  p_employee_id uuid default null
)
returns table (
  reading_date date,
  shift text,
  employee_id uuid,
  employee_name text,
  petrol_litres numeric,
  diesel_litres numeric,
  petrol_rate numeric,
  diesel_rate numeric,
  expected numeric,
  cash numeric,
  phone_pay numeric,
  credit numeric,
  expense numeric,
  handed_over numeric,
  short_excess numeric
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.require_staff_access();
  if p_start is null or p_end is null then
    raise exception 'From and To dates are required.';
  end if;
  if p_start > p_end then
    raise exception 'From must be on or before To.';
  end if;
  if p_end - p_start > 400 then
    raise exception 'Choose a range of 400 days or less.';
  end if;

  return query
  with meters as (
    select r.reading_date, r.shift, r.employee_id,
           sum(greatest(r.closing_meter - r.opening_meter - r.testing_litres, 0))
             filter (where r.product = 'petrol') as petrol_l,
           sum(greatest(r.closing_meter - r.opening_meter - r.testing_litres, 0))
             filter (where r.product = 'diesel') as diesel_l
    from public.meter_shift_readings r
    where r.reading_date between p_start and p_end
      and (p_employee_id is null or r.employee_id = p_employee_id)
    group by r.reading_date, r.shift, r.employee_id
  ),
  cash as (
    select c.reading_date, c.shift, c.employee_id,
           c.cash_collected, c.phone_pay, c.credit_amount, c.expense_amount
    from public.meter_shift_cash c
    where c.reading_date between p_start and p_end
      and (p_employee_id is null or c.employee_id = p_employee_id)
  ),
  joined as (
    select coalesce(m.reading_date, c.reading_date) as reading_date,
           coalesce(m.shift, c.shift) as shift,
           coalesce(m.employee_id, c.employee_id) as employee_id,
           coalesce(m.petrol_l, 0) as petrol_l,
           coalesce(m.diesel_l, 0) as diesel_l,
           coalesce(c.cash_collected, 0) as cash,
           coalesce(c.phone_pay, 0) as phone_pay,
           coalesce(c.credit_amount, 0) as credit,
           coalesce(c.expense_amount, 0) as expense
    from meters m
    full join cash c
      on c.reading_date = m.reading_date and c.shift = m.shift and c.employee_id = m.employee_id
  ),
  rates as (
    select dd.date,
           (select p.petrol_rate from public.dsr_petrol p where p.date = dd.date
            order by p.created_at desc nulls last, p.id desc limit 1) as petrol_rate,
           (select d.diesel_rate from public.dsr_diesel d where d.date = dd.date
            order by d.created_at desc nulls last, d.id desc limit 1) as diesel_rate
    from (select distinct j.reading_date as date from joined j) dd
  ),
  priced as (
    select j.*, r.petrol_rate, r.diesel_rate,
           case
             when (j.petrol_l > 0 and r.petrol_rate is null) or (j.diesel_l > 0 and r.diesel_rate is null)
               then null
             else round(j.petrol_l * coalesce(r.petrol_rate, 0) + j.diesel_l * coalesce(r.diesel_rate, 0), 2)
           end as expected
    from joined j
    left join rates r on r.date = j.reading_date
  )
  select p.reading_date, p.shift, p.employee_id, e.name,
         p.petrol_l, p.diesel_l, p.petrol_rate, p.diesel_rate,
         p.expected, p.cash, p.phone_pay, p.credit, p.expense,
         (p.cash + p.phone_pay + p.credit + p.expense) as handed_over,
         (p.cash + p.phone_pay + p.credit + p.expense) - p.expected as short_excess
  from priced p
  left join public.employees e on e.id = p.employee_id
  order by p.reading_date desc, p.shift, e.name;
end;
$$;

comment on function public.get_attendant_short_excess(date, date, uuid) is
  'Per shift and attendant: expected = net shift litres x day rate; handed_over = cash + UPI + shift credit + shift expenses; short_excess = handed_over - expected (negative = short). Null expected when a rate is missing.';

grant execute on function public.get_attendant_short_excess(date, date, uuid) to authenticated;

-- ─── 20261030125452_settlement_matching ───
-- UPI / bank settlement matching.
--
-- An admin uploads a bank or UPI-app statement CSV (DSR → Settlement). The browser parses it,
-- the admin maps the date / amount / reference columns, and import_settlement_lines stores the
-- credit lines. Lines with a reference already imported for the same source are skipped, so
-- re-uploading an overlapping statement does not double-count.
--
-- get_settlement_match compares, per business date, what the app recorded as digital money
-- with what the statement shows:
--
--   app_digital   = day_closing.phone_pay when the day is closed, else
--                   shift UPI (meter_shift_cash.phone_pay) + UPI credit payments that day
--   bank_amount   = statement lines dated business date + p_lag_days
--   difference    = bank_amount - app_digital   (negative = money missing from the bank)
--   status        = matched (|difference| <= tolerance) | short | excess | missing_bank | bank_only
--
-- Tolerance: p_tolerance, else pump_settings.config.alerts.settlementTolerance (₹), else 10.

create table if not exists public.settlement_imports (
  id uuid primary key default gen_random_uuid(),
  source text not null check (char_length(btrim(source)) between 1 and 60),
  file_name text check (file_name is null or char_length(file_name) <= 200),
  column_map jsonb not null default '{}'::jsonb,
  line_count integer not null default 0,
  skipped_count integer not null default 0,
  first_date date,
  last_date date,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default timezone('utc'::text, now())
);

create table if not exists public.settlement_lines (
  id uuid primary key default gen_random_uuid(),
  import_id uuid not null references public.settlement_imports (id) on delete cascade,
  source text not null,
  txn_date date not null,
  amount numeric(14, 2) not null check (amount > 0),
  reference text check (reference is null or char_length(reference) <= 120),
  description text check (description is null or char_length(description) <= 300),
  created_at timestamptz not null default timezone('utc'::text, now())
);

create index if not exists settlement_imports_created_idx on public.settlement_imports (created_at desc);
create index if not exists settlement_lines_date_idx on public.settlement_lines (txn_date);
create index if not exists settlement_lines_import_idx on public.settlement_lines (import_id);
create unique index if not exists settlement_lines_source_reference_unique
  on public.settlement_lines (lower(source), reference)
  where reference is not null;

comment on table public.settlement_imports is
  'One uploaded bank / UPI statement. Rows written by import_settlement_lines (admin).';
comment on table public.settlement_lines is
  'Credit lines from an uploaded statement. A reference is unique per source (re-uploads skip it).';

alter table public.settlement_imports enable row level security;
alter table public.settlement_lines enable row level security;

revoke all on table public.settlement_imports from anon, authenticated;
revoke all on table public.settlement_lines from anon, authenticated;
grant select, delete on table public.settlement_imports to authenticated;
grant select on table public.settlement_lines to authenticated;

drop policy if exists "settlement_imports_select_admin" on public.settlement_imports;
create policy "settlement_imports_select_admin" on public.settlement_imports
  for select to authenticated
  using ((select public.is_admin()));

drop policy if exists "settlement_imports_delete_admin" on public.settlement_imports;
create policy "settlement_imports_delete_admin" on public.settlement_imports
  for delete to authenticated
  using ((select public.is_admin()));

drop policy if exists "settlement_lines_select_admin" on public.settlement_lines;
create policy "settlement_lines_select_admin" on public.settlement_lines
  for select to authenticated
  using ((select public.is_admin()));

create or replace function public.import_settlement_lines(
  p_source text,
  p_file_name text,
  p_column_map jsonb,
  p_lines jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_source text := nullif(btrim(coalesce(p_source, '')), '');
  v_import uuid;
  v_total int;
  v_inserted int;
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'Only an admin can import settlement statements.';
  end if;
  if v_source is null then
    raise exception 'Name the statement source (e.g. SBI current account, PhonePe Business).';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'The statement has no credit lines to import.';
  end if;
  v_total := jsonb_array_length(p_lines);
  if v_total > 5000 then
    raise exception 'Import at most 5000 lines at a time (got %).', v_total;
  end if;

  insert into public.settlement_imports (source, file_name, column_map)
  values (left(v_source, 60), left(nullif(btrim(coalesce(p_file_name, '')), ''), 200),
          coalesce(p_column_map, '{}'::jsonb))
  returning id into v_import;

  with parsed as (
    select
      (l->>'date')::date as txn_date,
      round((l->>'amount')::numeric, 2) as amount,
      left(nullif(btrim(coalesce(l->>'reference', '')), ''), 120) as reference,
      left(nullif(btrim(coalesce(l->>'description', '')), ''), 300) as description
    from jsonb_array_elements(p_lines) l
  ),
  checked as (
    select * from parsed
    where txn_date is not null and amount > 0
      and txn_date <= public.meter_station_today()
  ),
  -- Within one file a reference can repeat (split lines); keep the first.
  deduped as (
    select distinct on (coalesce(reference, gen_random_uuid()::text)) *
    from checked
  ),
  ins as (
    insert into public.settlement_lines (import_id, source, txn_date, amount, reference, description)
    select v_import, left(v_source, 60), d.txn_date, d.amount, d.reference, d.description
    from deduped d
    on conflict (lower(source), reference) where reference is not null do nothing
    returning txn_date
  )
  select count(*)::int into v_inserted from ins;

  update public.settlement_imports si
  set line_count = v_inserted,
      skipped_count = v_total - v_inserted,
      first_date = (select min(sl.txn_date) from public.settlement_lines sl where sl.import_id = v_import),
      last_date = (select max(sl.txn_date) from public.settlement_lines sl where sl.import_id = v_import)
  where si.id = v_import;

  if v_inserted = 0 then
    delete from public.settlement_imports where id = v_import;
    v_import := null;
  end if;

  return jsonb_build_object('import_id', v_import, 'inserted', v_inserted, 'skipped', v_total - v_inserted);
exception
  when invalid_datetime_format or datetime_field_overflow or invalid_text_representation then
    raise exception 'A mapped date or amount could not be read (%). Check the column mapping.', sqlerrm;
end;
$$;

comment on function public.import_settlement_lines(text, text, jsonb, jsonb) is
  'Admin: store parsed statement credit lines [{date, amount, reference?, description?}]. Skips future dates, non-positive amounts and references already imported for the source.';

grant execute on function public.import_settlement_lines(text, text, jsonb, jsonb) to authenticated;

create or replace function public.get_settlement_match(
  p_start date,
  p_end date,
  p_tolerance numeric default null,
  p_lag_days integer default 0
)
returns table (
  business_date date,
  bank_date date,
  app_digital numeric,
  app_source text,
  bank_amount numeric,
  bank_lines integer,
  difference numeric,
  status text
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tol numeric;
  v_lag int := greatest(least(coalesce(p_lag_days, 0), 7), 0);
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'Only an admin can view settlement matching.';
  end if;
  if p_start is null or p_end is null or p_start > p_end then
    raise exception 'Choose a valid From / To range.';
  end if;
  if p_end - p_start > 400 then
    raise exception 'Choose a range of 400 days or less.';
  end if;

  v_tol := coalesce(
    p_tolerance,
    (select case when s.config #>> '{alerts,settlementTolerance}' ~ '^[0-9]+(\.[0-9]+)?$'
                 then (s.config #>> '{alerts,settlementTolerance}')::numeric end
     from public.pump_settings s where s.id = 1),
    10
  );

  return query
  with days as (
    select g::date as d from generate_series(p_start, p_end, interval '1 day') g
  ),
  shift_upi as (
    select c.reading_date as d, sum(c.phone_pay) as amt
    from public.meter_shift_cash c
    where c.reading_date between p_start and p_end
    group by 1
  ),
  credit_upi as (
    select cp.date as d, sum(cp.amount) as amt
    from public.credit_payments cp
    where cp.date between p_start and p_end
      and cp.status = 'posted'
      and lower(btrim(coalesce(cp.payment_mode, ''))) = 'upi'
    group by 1
  ),
  closing as (
    select dc.date as d, dc.phone_pay as amt
    from public.day_closing dc
    where dc.date between p_start and p_end
  ),
  bank as (
    select sl.txn_date as d, sum(sl.amount) as amt, count(*)::int as n
    from public.settlement_lines sl
    where sl.txn_date between p_start + v_lag and p_end + v_lag
    group by 1
  ),
  app as (
    select dd.d,
           case when cl.d is not null then cl.amt
                else coalesce(su.amt, 0) + coalesce(cu.amt, 0) end as amt,
           case when cl.d is not null then 'day_closing'
                when su.d is not null or cu.d is not null then 'shift_and_credit'
                else null end as src
    from days dd
    left join closing cl on cl.d = dd.d
    left join shift_upi su on su.d = dd.d
    left join credit_upi cu on cu.d = dd.d
  )
  select a.d,
         (a.d + v_lag)::date,
         a.amt,
         a.src,
         coalesce(b.amt, 0),
         coalesce(b.n, 0),
         coalesce(b.amt, 0) - a.amt,
         case
           when coalesce(a.amt, 0) = 0 and coalesce(b.amt, 0) = 0 then 'none'
           when coalesce(b.n, 0) = 0 then 'missing_bank'
           when coalesce(a.amt, 0) = 0 then 'bank_only'
           when abs(coalesce(b.amt, 0) - a.amt) <= v_tol then 'matched'
           when coalesce(b.amt, 0) < a.amt then 'short'
           else 'excess'
         end
  from app a
  left join bank b on b.d = a.d + v_lag
  where coalesce(a.amt, 0) <> 0 or coalesce(b.amt, 0) <> 0
  order by a.d desc;
end;
$$;

comment on function public.get_settlement_match(date, date, numeric, integer) is
  'Admin: per business date, app digital (day_closing.phone_pay, else shift UPI + UPI credit payments) vs imported statement lines on date + lag. status matched | short | excess | missing_bank | bank_only.';

grant execute on function public.get_settlement_match(date, date, numeric, integer) to authenticated;

-- Read-only credit statement links a customer can open without a login.
--
-- Staff call create_credit_statement_link(customer_id, days) and share
-- statement.html#t=<token>. Only sha256(token) is stored, so a database read does not
-- reveal working links. The token sits in the URL fragment, so it never reaches the web
-- server or a Referer header.
--
-- anon still executes no app function (rls.test.sql). The public page calls the
-- credit-statement Edge Function, which runs get_credit_statement_by_token as service_role.
-- The statement leaves out staff names and payment notes.

create table if not exists public.credit_statement_links (
  id uuid primary key default uuid_generate_v4(),
  credit_customer_id uuid not null references public.credit_customers (id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  last_viewed_at timestamptz,
  view_count integer not null default 0
);

create index if not exists credit_statement_links_customer_idx
  on public.credit_statement_links (credit_customer_id, created_at desc);

comment on table public.credit_statement_links is
  'Expiring read-only statement links. token_hash = sha256 hex of the token in statement.html#t=. Written only by create/revoke RPCs and the service-role reader.';

alter table public.credit_statement_links enable row level security;

revoke all on table public.credit_statement_links from anon, authenticated;
grant select on table public.credit_statement_links to authenticated;

drop policy if exists "credit_statement_links_select" on public.credit_statement_links;
create policy "credit_statement_links_select" on public.credit_statement_links
  for select
  to authenticated
  using ((select public.is_supervisor_or_admin()));

create or replace function public.create_credit_statement_link(
  p_customer_id uuid,
  p_valid_days integer default 30
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text;
  v_expires timestamptz;
  v_id uuid;
begin
  if not coalesce(public.is_supervisor_or_admin(), false) then
    raise exception 'Provisioned staff access required';
  end if;
  if p_valid_days is null or p_valid_days < 1 or p_valid_days > 90 then
    raise exception 'valid days must be between 1 and 90';
  end if;
  if not exists (select 1 from public.credit_customers c where c.id = p_customer_id) then
    raise exception 'Unknown credit customer';
  end if;

  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_expires := now() + make_interval(days => p_valid_days);

  insert into public.credit_statement_links (credit_customer_id, token_hash, expires_at, created_by)
  values (p_customer_id, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_expires, auth.uid())
  returning id into v_id;

  return jsonb_build_object('id', v_id, 'token', v_token, 'expires_at', v_expires);
end;
$$;

comment on function public.create_credit_statement_link(uuid, integer) is
  'Staff: new read-only statement link for a customer, valid 1–90 days. Returns the token once; only its hash is stored.';

revoke execute on function public.create_credit_statement_link(uuid, integer) from public, anon;
grant execute on function public.create_credit_statement_link(uuid, integer) to authenticated;

-- Revokes every live link for the customer's name group (the ledger groups rows by name).
create or replace function public.revoke_credit_statement_links(p_customer_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if not coalesce(public.is_supervisor_or_admin(), false) then
    raise exception 'Provisioned staff access required';
  end if;

  update public.credit_statement_links l
  set revoked_at = now()
  where l.revoked_at is null
    and l.expires_at > now()
    and l.credit_customer_id in (
      select c2.id
      from public.credit_customers c
      join public.credit_customers c2
        on lower(trim(c2.customer_name)) = lower(trim(c.customer_name))
      where c.id = p_customer_id
    );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

comment on function public.revoke_credit_statement_links(uuid) is
  'Staff: revoke all live statement links for this customer (all rows sharing the name). Returns how many.';

revoke execute on function public.revoke_credit_statement_links(uuid) from public, anon;
grant execute on function public.revoke_credit_statement_links(uuid) to authenticated;

-- Service role only (credit-statement Edge Function). Null when the token is unknown,
-- expired or revoked. Shows the last 90 days with an opening balance, plus every open bill.
create or replace function public.get_credit_statement_by_token(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_link public.credit_statement_links%rowtype;
  v_name text;
  v_today date := public.meter_station_today();
  v_from date := public.meter_station_today() - 90;
  v_station jsonb;
  v_out jsonb;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    return null;
  end if;

  select * into v_link
  from public.credit_statement_links l
  where l.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
    and l.revoked_at is null
    and l.expires_at > now();
  if not found then
    return null;
  end if;

  update public.credit_statement_links
  set last_viewed_at = now(), view_count = view_count + 1
  where id = v_link.id;

  select trim(c.customer_name) into v_name
  from public.credit_customers c
  where c.id = v_link.credit_customer_id;

  select coalesce(s.config -> 'station', '{}'::jsonb) into v_station
  from public.pump_settings s
  where s.id = 1;
  v_station := coalesce(v_station, '{}'::jsonb);

  with ids as (
    select c.id from public.credit_customers c
    where lower(trim(c.customer_name)) = lower(v_name)
  ),
  e as (
    select * from public.credit_entries
    where credit_customer_id in (select id from ids) and status = 'posted'
  ),
  p as (
    select * from public.credit_payments
    where credit_customer_id in (select id from ids) and status = 'posted'
  ),
  opening as (
    select
      (select coalesce(sum(amount), 0) from e where transaction_date < v_from)
      - (select coalesce(sum(amount), 0) from p where date < v_from) as amount
  ),
  moves as (
    select e.transaction_date as d, e.created_at as at, 0 as ord,
           case when e.entry_kind = 'opening' then 'opening' else 'fuel' end as kind,
           e.fuel_type, e.quantity, null::text as mode, e.amount as amount
    from e where e.transaction_date between v_from and v_today
    union all
    select p.date, p.created_at, 1, 'payment', null, null, p.payment_mode, -p.amount
    from p where p.date between v_from and v_today
  ),
  lines as (
    select m.*,
           (select amount from opening)
             + sum(m.amount) over (order by m.d, m.ord, m.at rows unbounded preceding) as balance
    from moves m
  )
  select jsonb_build_object(
    'customer_name', v_name,
    'station_name', coalesce(nullif(trim(v_station ->> 'legalName'), ''), 'BISHNU PRIYA FUELS'),
    'station', jsonb_build_object(
      'name', coalesce(nullif(trim(v_station ->> 'legalName'), ''), 'BISHNU PRIYA FUELS'),
      'tagline', coalesce(nullif(trim(v_station ->> 'tagline'), ''),
        'Authorized Dealer — Bharat Petroleum Corporation Ltd.'),
      'address', nullif(trim(v_station ->> 'address'), ''),
      'gstin', nullif(trim(v_station ->> 'gstin'), ''),
      'mobile', nullif(trim(v_station ->> 'mobile'), ''),
      'email', nullif(trim(v_station ->> 'email'), '')
    ),
    'as_of', v_today,
    'from', v_from,
    'expires_at', v_link.expires_at,
    'opening_balance', (select amount from opening),
    'balance',
      (select coalesce(sum(amount), 0) from e where transaction_date <= v_today)
      - (select coalesce(sum(amount), 0) from p where date <= v_today),
    'period_billed',
      (select coalesce(sum(amount), 0) from e where transaction_date between v_from and v_today),
    'period_paid',
      (select coalesce(sum(amount), 0) from p where date between v_from and v_today),
    'lines', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'date', d, 'kind', kind, 'fuel_type', fuel_type, 'quantity', quantity,
               'mode', mode, 'amount', amount, 'balance', balance
             ) order by d, ord, at), '[]'::jsonb)
      from lines),
    'credits', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'date', transaction_date, 'amount', amount, 'fuel_type', fuel_type,
               'quantity', quantity, 'opening', entry_kind = 'opening'
             ) order by transaction_date, created_at), '[]'::jsonb)
      from e where transaction_date between v_from and v_today),
    'payments', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'date', date, 'amount', amount, 'mode', payment_mode
             ) order by date, created_at), '[]'::jsonb)
      from p where date between v_from and v_today),
    'open_bills', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'date', transaction_date, 'amount', amount, 'open', amount - amount_settled,
               'age_days', v_today - transaction_date
             ) order by transaction_date, created_at), '[]'::jsonb)
      from e where amount - amount_settled > 0.009)
  ) into v_out;

  return v_out;
end;
$$;

comment on function public.get_credit_statement_by_token(text) is
  'Service role only (credit-statement Edge Function): customer statement for a live link token, or null. Station letterhead fields, period totals, ledger lines with running balance. No staff names or notes.';

revoke execute on function public.get_credit_statement_by_token(text) from public, anon, authenticated;
grant execute on function public.get_credit_statement_by_token(text) to service_role;

-- Book expense and daily meter sheet writes (20261109154008_expense_and_meter_row_rpcs).
-- ─── add_expense ─────────────────────────────────────────────────────────────

create or replace function public.add_expense(
  p_date date,
  p_category text,
  p_amount numeric,
  p_description text default null,
  p_request_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_replay jsonb;
  v_out jsonb;
  v_id uuid;
  v_category text;
begin
  perform public.require_staff_access();

  v_replay := public.write_request_replay(p_request_id, 'add_expense');
  if v_replay is not null then
    return v_replay;
  end if;

  if p_date is null then
    raise exception 'Date is required';
  end if;
  if p_date > public.meter_station_today() then
    raise exception 'Expense date cannot be in the future';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Amount must be greater than 0.';
  end if;

  v_category := nullif(btrim(coalesce(p_category, '')), '');
  if v_category is null then
    raise exception 'category is required';
  end if;
  if lower(v_category) = 'salary' then
    raise exception 'Salary is recorded on the Salary page, not as an expense';
  end if;
  if not exists (select 1 from public.expense_categories c where c.name = v_category) then
    raise exception 'Unknown expense category';
  end if;

  perform public.raise_if_day_closing_certified(p_date);

  insert into public.expenses (date, category, description, amount, created_by, client_request_id)
  values (
    p_date,
    v_category,
    nullif(btrim(coalesce(p_description, '')), ''),
    p_amount,
    auth.uid(),
    p_request_id
  )
  returning id into v_id;

  v_out := jsonb_build_object('id', v_id, 'date', p_date, 'amount', p_amount, 'category', v_category);
  perform public.write_request_store(p_request_id, 'add_expense', v_out);
  return v_out;
end;
$$;

comment on function public.add_expense(date, text, numeric, text, uuid) is
  'Book expense (no staff or shift) from the Expenses page. Rejects salary, unknown categories, a non-positive amount, a certified day and future dates (IST). Retry-safe with p_request_id.';

revoke all on function public.add_expense(date, text, numeric, text, uuid) from public, anon;
grant execute on function public.add_expense(date, text, numeric, text, uuid) to authenticated;

-- ─── save_dsr_meter_row ──────────────────────────────────────────────────────

create or replace function public.save_dsr_meter_row(
  p_product text,
  p_date date,
  p_row jsonb,
  p_request_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_replay jsonb;
  v_out jsonb;
  v_product text := lower(btrim(coalesce(p_product, '')));
  v_table text;
  v_rate_col text;
  v_cols text[];
  v_patch jsonb;
  v_col_list text;
  v_existing jsonb;
  v_saved jsonb;
begin
  perform public.require_staff_access();

  v_replay := public.write_request_replay(p_request_id, 'save_dsr_meter_row');
  if v_replay is not null then
    return v_replay;
  end if;

  if v_product not in ('petrol', 'diesel') then
    raise exception 'Product must be petrol or diesel';
  end if;
  if p_date is null then
    raise exception 'Date is required';
  end if;
  if p_date > public.meter_station_today() then
    raise exception 'Meter date cannot be in the future';
  end if;
  if p_row is null or jsonb_typeof(p_row) <> 'object' then
    raise exception 'Meter row must be a JSON object';
  end if;

  v_table := 'dsr_' || v_product;
  v_rate_col := v_product || '_rate';

  -- Columns the daily sheet may write. Purchase cost and invoice links have their own RPC.
  v_cols := array[
    'opening_pump1_nozzle1', 'opening_pump1_nozzle2', 'opening_pump2_nozzle1', 'opening_pump2_nozzle2',
    'closing_pump1_nozzle1', 'closing_pump1_nozzle2', 'closing_pump2_nozzle1', 'closing_pump2_nozzle2',
    'sales_pump1', 'sales_pump2', 'total_sales', 'testing', 'dip_reading', 'stock', 'receipts',
    v_rate_col, 'remarks'
  ];

  select jsonb_object_agg(e.key, e.value)
  into v_patch
  from jsonb_each(p_row) e
  where e.key = any(v_cols);

  if v_patch is null then
    raise exception 'No meter fields to save';
  end if;

  select string_agg(quote_ident(k), ', ') into v_col_list from jsonb_object_keys(v_patch) k;

  -- Same lock as the dsr_* insert/update policies.
  perform public.require_meter_day_writable(p_date);

  -- One writer per product and date; the second waits, then sees the first one's row.
  perform pg_advisory_xact_lock(hashtextextended('dsr_meter_row:' || v_table || ':' || p_date::text, 0));

  execute format('select to_jsonb(t) from public.%I t where t.date = $1 for update', v_table)
  into v_existing
  using p_date;

  if v_existing is not null then
    if not public.is_admin() and public.dsr_meter_row_is_complete(
      (v_existing->>v_rate_col)::numeric,
      (v_existing->>'dip_reading')::numeric,
      (v_existing->>'stock')::numeric,
      (v_existing->>'receipts')::numeric
    ) then
      raise exception
        'Meter readings for % are already saved. Only an admin can change them.', p_date;
    end if;

    execute format(
      'update public.%1$I t set (%2$s) = (select %2$s from jsonb_populate_record(t, $2)) '
      'where t.id = $1 returning to_jsonb(t)',
      v_table, v_col_list
    )
    into v_saved
    using (v_existing->>'id')::uuid, v_patch;
  else
    execute format(
      'insert into public.%1$I (date, created_by, %2$s) '
      'select $1, $3, %2$s from jsonb_populate_record(null::public.%1$I, $2) '
      'returning to_jsonb(%1$I)',
      v_table, v_col_list
    )
    into v_saved
    using p_date, v_patch, auth.uid();
  end if;

  -- A rate alone must not finish the day: require rate plus dip or stock.
  if not public.dsr_meter_row_is_complete(
    (v_saved->>v_rate_col)::numeric,
    (v_saved->>'dip_reading')::numeric,
    (v_saved->>'stock')::numeric,
    (v_saved->>'receipts')::numeric
  ) then
    raise exception 'Enter selling rate and dip reading or dip stock (L) before saving.';
  end if;

  v_out := jsonb_build_object(
    'id', v_saved->>'id',
    'product', v_product,
    'date', p_date,
    'created', v_existing is null
  );
  perform public.write_request_store(p_request_id, 'save_dsr_meter_row', v_out);
  return v_out;
end;
$$;

comment on function public.save_dsr_meter_row(text, date, jsonb, uuid) is
  'Daily meter sheet: insert or update the dsr_petrol / dsr_diesel row for a date. Writes only meter, stock, rate and remarks columns. Non-admins cannot change a locked day or a finished row. Requires rate plus dip or stock. Rejects future dates (IST); dsr_validate_meter_row still checks meters, rate and certification. Retry-safe with p_request_id.';

revoke all on function public.save_dsr_meter_row(text, date, jsonb, uuid) from public, anon;
grant execute on function public.save_dsr_meter_row(text, date, jsonb, uuid) to authenticated;

-- Anon / PUBLIC may not execute app functions (20261013092142_revoke_anon_function_execute,
-- 20261029161130_revoke_public_function_execute).
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig,
           has_function_privilege('authenticated', p.oid, 'execute') as auth_ok,
           has_function_privilege('service_role', p.oid, 'execute') as svc_ok
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    left join pg_depend d on d.objid = p.oid and d.deptype = 'e'
    where n.nspname = 'public'
      and p.prokind in ('f', 'p')
      and d.objid is null                       -- not owned by an extension
      and p.prorettype <> 'trigger'::regtype
  loop
    if f.auth_ok then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
    if f.svc_ok then
      execute format('grant execute on function %s to service_role', f.sig);
    end if;
    execute format('revoke execute on function %s from public, anon', f.sig);
  end loop;
end;
$$;

alter default privileges in schema public revoke execute on functions from public;
alter default privileges in schema public revoke execute on functions from anon;
alter default privileges for role postgres in schema public revoke execute on functions from public;
alter default privileges for role postgres in schema public revoke execute on functions from anon;
-- The `in schema` lines above cannot remove the global PUBLIC default; this one does
-- (20261029161130_revoke_public_function_execute).
alter default privileges for role postgres revoke execute on functions from public;
