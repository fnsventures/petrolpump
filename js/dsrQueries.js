// @ts-check
/* global PumpSettings, getLocalDateString, AppCache, AppError, fetchAllRows, supabaseClient */

/**
 * Shared DSR and expense query helpers for dashboard, reports, and analysis.
 */
(function (global) {
  const DSR_SELECT_FULL =
    "date, product, sales_pump1, sales_pump2, total_sales, testing, stock, receipts, petrol_rate, diesel_rate, buying_price_per_litre, supplier_invoice_no, supplier_gstin, invoice_document_id, purchase_delivery_per_kl, purchase_lfr_per_kl, purchase_delivery_total, purchase_delivery_qty_kl, purchase_lfr_total, purchase_lfr_qty_kl";
  const DSR_SELECT_PL =
    "date, product, total_sales, testing, petrol_rate, diesel_rate, receipts, buying_price_per_litre, supplier_invoice_no, supplier_gstin, invoice_document_id, purchase_delivery_per_kl, purchase_lfr_per_kl";
  const DSR_SELECT_SUMMARY = "date, product, total_sales, testing, stock, petrol_rate, diesel_rate";
  const DSR_SELECT_RECEIPT =
    "date, product, receipts, buying_price_per_litre, purchase_delivery_per_kl, purchase_lfr_per_kl";
  const RECEIPT_LOOKBACK_PRODUCTS = ["petrol", "diesel"];

  function filterDsrByRange(rows, startDate, endDate) {
    return (rows ?? []).filter((row) => row.date >= startDate && row.date <= endDate);
  }

  function extractReceiptRows(rows) {
    return (rows ?? [])
      .filter((row) => {
        if (Number(row.receipts ?? 0) <= 0) return false;
        const rate = Number(row.buying_price_per_litre);
        return Number.isFinite(rate) && rate > 0;
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  /**
   * Latest priced receipt on/before the report window, per product.
   * Buying-rate carry-forward only needs this prior rate + in-range receipts.
   */
  async function fetchReceiptHistoryBefore(startDate, receiptStart) {
    if (!startDate || !receiptStart || receiptStart >= startDate) {
      return { data: [], error: null };
    }
    const results = await Promise.all(
      RECEIPT_LOOKBACK_PRODUCTS.map((product) =>
        supabaseClient
          .from("dsr_cost")
          .select(DSR_SELECT_RECEIPT)
          .eq("product", product)
          .gte("date", receiptStart)
          .lt("date", startDate)
          .gt("receipts", 0)
          .gt("buying_price_per_litre", 0)
          .order("date", { ascending: false })
          .limit(1)
      )
    );
    const error = results.find((r) => r.error)?.error ?? null;
    if (error) return { data: [], error };
    const data = results.flatMap((r) => r.data ?? []);
    return { data, error: null };
  }

  /**
   * Fetch DSR rows for a date range. When useReceiptHistoryStart is true (default),
   * loads receipt history for effective buying prices without fetching every DSR row
   * from receipt history start when the report range is shorter.
   */
  async function fetchDsrRows(startDate, endDate, options) {
    const opts = options || {};
    const receiptStart = opts.receiptHistoryStart ?? PumpSettings.getReceiptHistoryStart();
    const useReceiptHistory = opts.useReceiptHistoryStart !== false;
    const select = opts.select ?? DSR_SELECT_PL;

    if (useReceiptHistory && receiptStart < startDate) {
      const [rangeResult, receiptResult] = await Promise.all([
        fetchAllRows(() =>
          supabaseClient
            .from("dsr_cost")
            .select(select)
            .gte("date", startDate)
            .lte("date", endDate)
            .order("date", { ascending: true })
            .order("product", { ascending: true })
        ),
        fetchReceiptHistoryBefore(startDate, receiptStart),
      ]);

      const error = rangeResult.error || receiptResult.error;
      if (error) return { data: null, allDsr: [], receiptRows: [], error };

      const rangeRows = rangeResult.data ?? [];
      const allDsr = [...(receiptResult.data ?? []), ...rangeRows];
      return {
        data: rangeRows,
        allDsr,
        receiptRows: extractReceiptRows(allDsr),
        error: null,
      };
    }

    const queryStart = useReceiptHistory ? receiptStart : startDate;
    const { data, error } = await fetchAllRows(() =>
      window.supabaseClient
        .from("dsr_cost")
        .select(select)
        .gte("date", queryStart)
        .lte("date", endDate)
        .order("date", { ascending: true })
        .order("product", { ascending: true })
    );

    if (error) return { data: null, allDsr: [], receiptRows: [], error };

    const allDsr = data ?? [];
    return {
      data: filterDsrByRange(allDsr, startDate, endDate),
      allDsr,
      receiptRows: extractReceiptRows(allDsr),
      error: null,
    };
  }

  async function fetchExpenses(startDate, endDate, select) {
    const { data, error } = await fetchAllRows(() =>
      window.supabaseClient
        .from("expenses")
        .select(select || "date, category, amount")
        .gte("date", startDate)
        .lte("date", endDate)
        .order("date", { ascending: true })
    );
    return { data: data ?? [], error };
  }

  function asTotalRows(data) {
    return (Array.isArray(data) ? data : []).map((row) => ({
      date: row?.date || null,
      category: row?.category || "misc",
      amount: Number(row?.amount ?? 0),
    }));
  }

  function indexTotalsByDate(rows) {
    const byDate = new Map();
    let total = 0;
    for (const row of rows || []) {
      const amount = Number(row.amount ?? 0);
      if (!Number.isFinite(amount)) continue;
      total += amount;
      if (!row.date) continue;
      byDate.set(row.date, (byDate.get(row.date) ?? 0) + amount);
    }
    return { total, byDate };
  }

  async function fetchJsonTotals(fn, args) {
    const { data, error } = await window.supabaseClient.rpc(fn, args);
    if (error) return { data: [], total: 0, byDate: new Map(), error };
    const rows = asTotalRows(data);
    return { data: rows, ...indexTotalsByDate(rows), error: null };
  }

  /** One row per category. Profit & loss expense lines. */
  function fetchExpenseCategoryTotals(startDate, endDate) {
    return fetchJsonTotals("expense_totals_by_category", { p_start: startDate, p_end: endDate });
  }

  /** One row per day and category. Analysis chart. */
  function fetchExpenseDailyTotals(startDate, endDate) {
    return fetchJsonTotals("expense_totals_by_day", { p_start: startDate, p_end: endDate });
  }

  /** Billing invoice totals by date. Lube / billing sales. */
  function fetchBillingTotalsByDate(startDate, endDate) {
    return fetchJsonTotals("billing_totals_by_date", { p_start: startDate, p_end: endDate });
  }

  /** Purchase-document totals by date. Lube cost. */
  function fetchPurchaseTotalsByDate(startDate, endDate) {
    return fetchJsonTotals("purchase_totals_by_date", { p_start: startDate, p_end: endDate });
  }

  /** @type {Promise<any> | null} */
  let missingBuyingPriceInflight = null;
  let missingBuyingPriceSeq = 0;
  const MISSING_BUYING_CACHE_KEY = "missing_buying_price";

  /**
   * Receipt days needing purchase cost: missing pre-VAT rate and/or delivery/LFR.
   * Matches the Purchase cost list on Meter reading.
   */
  async function fetchMissingBuyingPriceRows(options = {}) {
    const force = Boolean(options.force);
    if (!force && missingBuyingPriceInflight) {
      return missingBuyingPriceInflight;
    }

    if (force && typeof AppCache !== "undefined" && AppCache) {
      AppCache.remove(MISSING_BUYING_CACHE_KEY);
    }

    if (!force && typeof AppCache !== "undefined" && AppCache) {
      const cached = AppCache.get(MISSING_BUYING_CACHE_KEY);
      if (!cached.isMiss && !cached.isExpired && Array.isArray(cached.data)) {
        return { data: cached.data, error: null };
      }
    }

    const seq = ++missingBuyingPriceSeq;
    const endStr = getLocalDateString();
    const startStr = PumpSettings.getReceiptHistoryStart();

    const req = (async () => {
      const { data, error } = await fetchAllRows(() =>
        window.supabaseClient
          .from("dsr_cost")
          .select("id, date, product, receipts, buying_price_per_litre, supplier_invoice_no, supplier_gstin, invoice_document_id, purchase_delivery_per_kl, purchase_lfr_per_kl, purchase_delivery_total, purchase_delivery_qty_kl, purchase_lfr_total, purchase_lfr_qty_kl")
          .gte("date", startStr)
          .lte("date", endStr)
          .gt("receipts", 0)
          .or(
            "buying_price_per_litre.is.null,buying_price_per_litre.lte.0,purchase_delivery_per_kl.is.null,purchase_lfr_per_kl.is.null"
          )
          .order("date", { ascending: false })
          .order("product", { ascending: true })
      );

      const rows = data ?? [];
      if (!error && typeof AppCache !== "undefined" && AppCache) {
        AppCache.set(MISSING_BUYING_CACHE_KEY, rows, "missing_buying_price");
      }
      return { data: rows, error };
    })().finally(() => {
      if (seq === missingBuyingPriceSeq) missingBuyingPriceInflight = null;
    });

    missingBuyingPriceInflight = req;
    return req;
  }

  /**
   * Every receipt row (both products) on the given dates, pending or not. Purchase cost shows a
   * whole receipt day so a product already saved still appears as "Saved" next to the pending one.
   * @param {string[]} dates
   */
  async function fetchReceiptRowsForDates(dates) {
    if (!dates?.length) return { data: [], error: null };
    const { data, error } = await fetchAllRows(() =>
      window.supabaseClient
        .from("dsr_cost")
        .select("id, date, product, receipts, buying_price_per_litre, supplier_invoice_no, supplier_gstin, invoice_document_id, purchase_delivery_per_kl, purchase_lfr_per_kl, purchase_delivery_total, purchase_delivery_qty_kl, purchase_lfr_total, purchase_lfr_qty_kl")
        .in("date", dates)
        .gt("receipts", 0)
        .order("date", { ascending: false })
        .order("product", { ascending: true })
    );
    return { data: data ?? [], error };
  }

  /** Lube/billing invoice totals for P&L (matches Reports trading account). */
  async function fetchLubeSales(startDate, endDate) {
    const { data, error } = await fetchAllRows(() =>
      window.supabaseClient
        .from("invoices")
        .select("id, invoice_date, total_amount")
        .gte("invoice_date", startDate)
        .lte("invoice_date", endDate)
        .order("invoice_date", { ascending: true })
        .order("id", { ascending: true })
    );
    if (error) return { total: 0, byDate: new Map(), error };

    const byDate = new Map();
    let total = 0;
    (data ?? []).forEach((row) => {
      const amount = Number(row.total_amount ?? 0);
      total += amount;
      const key = row.invoice_date;
      byDate.set(key, (byDate.get(key) ?? 0) + amount);
    });
    return { total, byDate, error: null };
  }

  /** @type {{ petrol: "petrol_rate", diesel: "diesel_rate" }} */
  const SELLING_RATE_FIELD = { petrol: "petrol_rate", diesel: "diesel_rate" };

  /**
   * Latest positive selling rate for a product. The only last-rate read: the de-duplicated
   * `dsr` view (one row per date), so every page resolves the same rate.
   * @param {"petrol"|"diesel"} product
   * @param {string} [onOrBefore] - YYYY-MM-DD: the rate in force on that day (back-dated entries)
   * @returns {Promise<{ rate: number, date: string | null } | null>}
   */
  async function fetchLastDsrRate(product, onOrBefore) {
    const rateField = SELLING_RATE_FIELD[product];
    if (!rateField) return null;
    let query = supabaseClient
      .from("dsr")
      .select(`date, ${rateField}`)
      .eq("product", product)
      .not(rateField, "is", null);
    if (onOrBefore && /^\d{4}-\d{2}-\d{2}$/.test(onOrBefore)) query = query.lte("date", onOrBefore);
    const { data, error } = await query.order("date", { ascending: false }).limit(30);
    if (error) {
      if (typeof AppError !== "undefined") {
        AppError.report(error, { context: "DsrQueries.fetchLastDsrRate", product });
      }
      return null;
    }
    for (const row of data ?? []) {
      const num = Number(row[rateField]);
      if (Number.isFinite(num) && num > 0) return { rate: num, date: row.date ?? null };
    }
    return null;
  }

  /** Merge DSR meter rows with dsr_stock dip/opening fields (date + product key). */
  function mergeDsrStock(dsrRows, stockRows) {
    const map = new Map();
    (dsrRows ?? []).forEach((row) => {
      const key = `${row.date}-${row.product}`;
      map.set(key, { ...row });
    });
    (stockRows ?? []).forEach((row) => {
      const key = `${row.date}-${row.product}`;
      map.set(key, { ...(map.get(key) || {}), ...row, product: row.product, date: row.date });
    });
    return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
  }

  global.DsrQueries = {
    DSR_SELECT_FULL,
    DSR_SELECT_PL,
    DSR_SELECT_SUMMARY,
    filterDsrByRange,
    extractReceiptRows,
    fetchDsrRows,
    fetchMissingBuyingPriceRows,
    fetchReceiptRowsForDates,
    fetchExpenses,
    fetchExpenseCategoryTotals,
    fetchExpenseDailyTotals,
    fetchBillingTotalsByDate,
    fetchPurchaseTotalsByDate,
    fetchLubeSales,
    fetchLastDsrRate,
    mergeDsrStock,
  };
})(typeof window !== "undefined" ? window : globalThis);
