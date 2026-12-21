-- recascade_day_closing_short_from walks later days in date order and stops at the first
-- certified day or the first day whose totals come out unchanged: later days only read the
-- previous day's short_today, so nothing beyond that point can move.
--
-- Fixture: tests.seed_books() (D1 2026-01-09, D2 2026-01-10) plus D3 2026-01-11 saved here.
-- A stale short_today planted on D3 (as postgres, bypassing the RPCs) shows whether the walk
-- reached D3: a full walk would rewrite it, a stopped walk leaves it.
begin;
select plan(5);

select tests.seed_users();
select tests.seed_books();

select tests.login('supervisor');
select public.save_day_closing('2026-01-09', 18000, 500, null);
select public.save_day_closing('2026-01-10', 24000, 2500, null);
select public.save_day_closing('2026-01-11', 0, 0, null);
select tests.logout();

create temp table d3_before on commit drop as
select short_today from public.day_closing where date = '2026-01-11';

-- 1. D1 re-saved with the same figures: D2 is unchanged, so the walk stops there.
update public.day_closing set short_today = short_today + 999 where date = '2026-01-11';
select tests.login('supervisor');
select public.save_day_closing('2026-01-09', 18000, 500, null);
select tests.logout();
select is(
  (select short_today from public.day_closing where date = '2026-01-11'),
  (select short_today + 999 from d3_before),
  'unchanged D2 stops the walk: planted D3 value is not rewritten');
update public.day_closing set short_today = (select short_today from d3_before) where date = '2026-01-11';

-- 2. A change on D1 still flows into D2 and D3 when nothing is certified.
select tests.login('supervisor');
select public.save_day_closing('2026-01-09', 17900, 500, null);
select tests.logout();
select is(
  (select short_today from public.day_closing where date = '2026-01-10'),
  175::numeric,
  'D1 short +100 moves D2 to 175');
select is(
  (select short_today from public.day_closing where date = '2026-01-11'),
  (select short_today + 100 from d3_before),
  'and D3 by the same +100');

-- 3. Certified D2 stops the walk: D3 keeps its value although D1 changed again.
select tests.login('admin');
select public.set_day_closing_certified('2026-01-10', true);
select public.save_day_closing('2026-01-09', 17800, 500, null);
select tests.logout();
select is(
  (select short_today from public.day_closing where date = '2026-01-10'),
  175::numeric,
  'certified D2 stays frozen');
select is(
  (select short_today from public.day_closing where date = '2026-01-11'),
  (select short_today + 100 from d3_before),
  'D3 after the certified day is not walked');

select * from finish();
rollback;
