-- Security and stock fixes (review 2026-12-16).
--
-- 1. Expenses and daily meter rows are written only through their RPCs (add_expense,
--    add_shift_expense, record_salary_payment, save_dsr_meter_row, apply_shift_aggregate_to_dsr,
--    update_dsr_*). All of them are security definer, so closing the client insert/update
--    policies stops a supervisor skipping the RPC checks (future date, category, request id)
--    through direct REST writes.
-- 2. Vault rows: invoice_documents rows are inserted by the invoice-documents edge function
--    (service role); the client policy is closed. letterhead_letters keeps its client insert,
--    but drive_* columns are only set by the drive-files edge function, so the client role
--    loses insert/update on those columns.
-- 3. Staff (HR master) is admin-only: page access, table writes, and the identity columns
--    (Aadhaar, PAN, PF number, address, DOB, Drive file ids). Supervisors keep the roster
--    columns used by salary, attendance, shifts and day closing.
-- 4. get_dsr_stock_range opens the first day on the last complete dip before the range
--    (was 0 when the previous day was missing or unfinished).
-- 5. recascade_day_closing_short_from stops at the first certified or unchanged day.

-- 1. Direct expense / meter writes
drop policy if exists "expenses_insert_own" on public.expenses;
create policy "expenses_insert_own" on public.expenses
  for insert to authenticated with check (false);

drop policy if exists "expenses_update_by_role" on public.expenses;
create policy "expenses_update_by_role" on public.expenses
  for update to authenticated using (false) with check (false);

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

-- 2. Vault rows
drop policy if exists "invoice_documents_insert" on public.invoice_documents;
create policy "invoice_documents_insert" on public.invoice_documents
  for insert to authenticated with check (false);

revoke insert, update on table public.letterhead_letters from authenticated;
grant insert (letter_date, subject, body, export_type, include_sign, created_by)
  on table public.letterhead_letters to authenticated;
grant update (letter_date, subject, body, export_type, include_sign)
  on table public.letterhead_letters to authenticated;

-- 3. Staff is admin-only
drop policy if exists "employees_insert_staff" on public.employees;
drop policy if exists "employees_insert_admin" on public.employees;
create policy "employees_insert_admin" on public.employees
  for insert to authenticated with check ((select public.is_admin()));

drop policy if exists "employees_update_staff" on public.employees;
drop policy if exists "employees_update_admin" on public.employees;
create policy "employees_update_admin" on public.employees
  for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

-- Roster columns stay readable by supervisors (embeds such as employees(name)); identity
-- columns come only from list_employees_salary / get_employees_by_ids, which blank them
-- for non-admins.
revoke select on table public.employees from public, anon, authenticated;
grant select (
  id, name, role_display, monthly_salary, display_order, is_active, created_by, created_at,
  pf_contribution, blood_group, photo_url, id_valid_from, id_valid_to
) on table public.employees to authenticated;

-- From supabase/functions-sql/get_dsr_stock_range.sql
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

grant execute on function public.get_dsr_stock_range(date, date) to authenticated;

-- From supabase/functions-sql/recascade_day_closing_short_from.sql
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
    v_short_today := (v_total_sale + v_collection + v_short_previous)
      - (v_row.night_cash + v_row.phone_pay + v_credit_today + v_expenses_today);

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

-- From supabase/functions-sql/list_employees_salary.sql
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

-- From supabase/functions-sql/get_employees_by_ids.sql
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

-- From supabase/functions-sql/check_page_access.sql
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

grant execute on function public.check_page_access(text) to authenticated;

-- From supabase/functions-sql/list_employees_admin.sql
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
