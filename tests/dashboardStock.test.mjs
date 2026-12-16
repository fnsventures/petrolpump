import assert from "node:assert/strict";
import test from "node:test";
import { createSandbox, loadScripts } from "./loadGlobals.mjs";

function load() {
  const sandbox = createSandbox();
  loadScripts(sandbox, ["js/utils.js", "js/dashboardStock.js"]);
  return sandbox;
}

const plain = (v) => JSON.parse(JSON.stringify(v));

test("mergeDsrRowsWithShiftSales fills a missing sheet from shift sales", () => {
  const { mergeDsrRowsWithShiftSales } = load();
  const rows = mergeDsrRowsWithShiftSales(
    [{ product: "petrol", total_sales: 0, testing: 0, petrol_rate: 100 }],
    { petrol: { has_shifts: true, total_sales: 250, testing: 5 }, diesel: { has_shifts: true, total_sales: 400 } },
    "2026-12-16"
  );
  const byProduct = Object.fromEntries(plain(rows).map((r) => [r.product, r]));
  assert.equal(byProduct.petrol.total_sales, 250, "sheet with 0 sales takes the shift total");
  assert.equal(byProduct.petrol.petrol_rate, 100, "sheet rate is kept");
  assert.equal(byProduct.diesel.total_sales, 400, "no sheet: a row is made from shifts");
  assert.equal(byProduct.diesel.date, "2026-12-16");
});

test("mergeDsrRowsWithShiftSales keeps a sheet that already has sales", () => {
  const { mergeDsrRowsWithShiftSales } = load();
  const rows = plain(
    mergeDsrRowsWithShiftSales(
      [{ product: "petrol", total_sales: 300 }],
      { petrol: { has_shifts: true, total_sales: 250 } },
      "2026-12-16"
    )
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].total_sales, 300);
  assert.equal(rows[0]._fromShiftAggregate, undefined);
});

test("applyResolvedRatesToSalesRows only fills missing rates", () => {
  const { applyResolvedRatesToSalesRows } = load();
  const rows = plain(
    applyResolvedRatesToSalesRows(
      [
        { product: "petrol", petrol_rate: null },
        { product: "diesel", diesel_rate: 91 },
      ],
      { petrolRate: 103.5, dieselRate: 90 }
    )
  );
  assert.equal(rows[0].petrol_rate, 103.5);
  assert.equal(rows[1].diesel_rate, 91, "an entered rate wins over the fallback");
});

test("resolveDipStockWithFallback uses the date's dip, else the last one entered", () => {
  const { resolveDipStockWithFallback } = load();
  const stock = [
    { date: "2026-12-14", product: "petrol", dip_stock: 9000 },
    { date: "2026-12-16", product: "diesel", dip_stock: 12000 },
  ];
  const dsr = [{ date: "2026-12-10", product: "petrol", stock: 7000 }];
  const r = plain(resolveDipStockWithFallback(stock, dsr, "2026-12-16"));
  assert.equal(r.dieselStock, 12000);
  assert.equal(r.dieselMeta.isFallback, false, "dip on the date itself");
  assert.equal(r.petrolStock, 9000, "petrol falls back to the latest dip before the date");
  assert.equal(r.petrolMeta.date, "2026-12-14");
  assert.equal(r.petrolMeta.isFallback, true);
});

test("resolveDipStockWithFallback falls back to the meter row stock, then to nothing", () => {
  const { resolveDipStockWithFallback } = load();
  const r = plain(resolveDipStockWithFallback([], [{ date: "2026-12-10", product: "petrol", stock: 7000 }], "2026-12-16"));
  assert.equal(r.petrolStock, 7000);
  assert.equal(r.dieselStock, null);
  assert.equal(r.dieselMeta, null);
});
