-- get_dsr_stock_range opens the first day on the last complete dip before the range, even
-- when the day before the range has no row (it used to open on 0).
-- Fixture rows (postgres): MS dips 5000 on 2026-03-01, nothing on 2026-03-02, sale on 03-03.
begin;
select plan(4);

select tests.seed_users();
insert into public.dsr_petrol (date, opening_pump1_nozzle1, closing_pump1_nozzle1, petrol_rate, dip_reading, stock)
values ('2026-03-01', 100, 200, 100, 1, 5000),
       ('2026-03-03', 200, 300, 100, 1, 4900);

select tests.login('supervisor');
select is(
  (select opening_stock from public.get_dsr_stock_range('2026-03-03', '2026-03-03') where product = 'petrol'),
  5000::numeric, 'opening uses the last real dip two days back, not 0');
select is(
  (select variation from public.get_dsr_stock_range('2026-03-03', '2026-03-03') where product = 'petrol'),
  0::numeric, 'no false variation on the first day of the range');
select is(
  (select opening_stock from public.get_dsr_stock_range('2026-03-01', '2026-03-03') where product = 'petrol' and date = '2026-03-03'),
  5000::numeric, 'same opening when the range starts earlier');
select is(
  (select opening_stock from public.get_dsr_stock_range('2026-03-01', '2026-03-01') where product = 'petrol'),
  0::numeric, 'no earlier dip at all still opens on 0');
select tests.logout();

select * from finish();
rollback;
