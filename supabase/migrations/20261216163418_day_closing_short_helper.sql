-- From supabase/functions-sql/day_closing_short.sql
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

-- From supabase/functions-sql/save_day_closing.sql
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

grant execute on function public.save_day_closing(date, numeric, numeric, text, uuid) to authenticated;

-- From supabase/functions-sql/sync_saved_day_closing_for_date.sql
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

-- From supabase/functions-sql/apply_credit_payment_to_day_closing.sql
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
