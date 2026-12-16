-- Canonical definition of public.day_closing_short. Edit here, then:
--   node scripts/sql-functions.mjs emit day_closing_short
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
