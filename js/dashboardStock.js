/* global normalizeProduct, sumByProduct */

/**
 * Dashboard pure helpers: merge shift-register sales into DSR rows, apply fallback rates, and
 * pick the tank dip stock for a date (or the last one entered). No DOM or network; unit-tested
 * in tests/dashboardStock.test.mjs.
 */

/**
 * Merge finished DSR sheet rows with shift-register sales for the same date.
 * Clean model: shifts do not insert dsr_* stubs, so snapshot must read
 * get_shift_aggregated_daily_meters when the meter sheet is missing or has 0 sales.
 */
function mergeDsrRowsWithShiftSales(dsrRows, shiftAgg, dateStr) {
  const byProduct = new Map();
  for (const row of dsrRows ?? []) {
    const product = normalizeProduct(row.product);
    if (product) byProduct.set(product, { ...row, product });
  }

  for (const product of ["petrol", "diesel"]) {
    const block = shiftAgg?.[product];
    if (!block?.has_shifts) continue;
    const shiftSales = Number(block.total_sales ?? 0);
    if (!(shiftSales > 0)) continue;

    const existing = byProduct.get(product);
    const sheetSales = Number(existing?.total_sales ?? 0);
    if (sheetSales > 0) continue;

    if (existing) {
      byProduct.set(product, {
        ...existing,
        total_sales: shiftSales,
        testing: Number(block.testing ?? existing.testing ?? 0),
        _fromShiftAggregate: true,
      });
    } else {
      byProduct.set(product, {
        product,
        date: dateStr,
        total_sales: shiftSales,
        testing: Number(block.testing ?? 0),
        petrol_rate: null,
        diesel_rate: null,
        _fromShiftAggregate: true,
      });
    }
  }

  return Array.from(byProduct.values());
}

/** Copy resolved (on-date or last-entered) rates onto rows for ₹ totals. */
function applyResolvedRatesToSalesRows(rows, rates) {
  return (rows ?? []).map((row) => {
    const product = normalizeProduct(row.product);
    const next = { ...row };
    if (product === "petrol" && !(Number(next.petrol_rate) > 0) && Number(rates?.petrolRate) > 0) {
      next.petrol_rate = rates.petrolRate;
    }
    if (product === "diesel" && !(Number(next.diesel_rate) > 0) && Number(rates?.dieselRate) > 0) {
      next.diesel_rate = rates.dieselRate;
    }
    return next;
  });
}

function findLastDipStockEntry(stockData, dsrData, product, asOfDate) {
  const prod = normalizeProduct(product);
  const stockRows = (stockData ?? [])
    .filter(
      (row) =>
        row.date <= asOfDate &&
        normalizeProduct(row.product) === prod &&
        row.dip_stock != null &&
        Number.isFinite(Number(row.dip_stock)) &&
        Number(row.dip_stock) > 0
    )
    .sort((a, b) => b.date.localeCompare(a.date));
  if (stockRows.length) {
    return { stock: Number(stockRows[0].dip_stock), date: stockRows[0].date, fromDip: true };
  }

  const dsrRows = (dsrData ?? [])
    .filter(
      (row) =>
        row.date <= asOfDate &&
        normalizeProduct(row.product) === prod &&
        row.stock != null &&
        Number.isFinite(Number(row.stock)) &&
        Number(row.stock) > 0
    )
    .sort((a, b) => b.date.localeCompare(a.date));
  if (dsrRows.length) {
    return { stock: Number(dsrRows[0].stock), date: dsrRows[0].date, fromDip: false };
  }
  return null;
}

function dipStockOnDate(stockData, dsrData, product, dateStr) {
  const prod = normalizeProduct(product);
  const stockRows = (stockData ?? []).filter(
    (row) => row.date === dateStr && normalizeProduct(row.product) === prod
  );
  const hasDipRow = stockRows.some((row) => row.dip_stock != null && Number.isFinite(Number(row.dip_stock)));
  if (hasDipRow) {
    return {
      stock: sumByProduct(stockRows, prod, (row) => Number(row.dip_stock ?? 0)),
      date: dateStr,
      fromDip: true,
      isFallback: false,
    };
  }
  return null;
}

/**
 * Dip stock for selected date; if missing, use last entered on or before that date.
 */
function resolveDipStockWithFallback(stockData, dsrData, dateStr) {
  const petrolOnDate = dipStockOnDate(stockData, dsrData, "petrol", dateStr);
  const dieselOnDate = dipStockOnDate(stockData, dsrData, "diesel", dateStr);

  const petrolLast = petrolOnDate ?? findLastDipStockEntry(stockData, dsrData, "petrol", dateStr);
  const dieselLast = dieselOnDate ?? findLastDipStockEntry(stockData, dsrData, "diesel", dateStr);

  return {
    petrolStock: petrolLast?.stock ?? null,
    dieselStock: dieselLast?.stock ?? null,
    petrolMeta: petrolLast
      ? { date: petrolLast.date, isFallback: petrolLast.isFallback ?? petrolOnDate == null }
      : null,
    dieselMeta: dieselLast
      ? { date: dieselLast.date, isFallback: dieselLast.isFallback ?? dieselOnDate == null }
      : null,
  };
}
