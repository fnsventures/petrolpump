/* global requireAuth, applyRoleVisibility, formatCurrency, AppError, PumpSettings, loadPumpSettings, createDateRangeFilter, formatDateInput, formatDateRangeLabel, normalizeProduct, formatQuantity, DsrQueries, createBuyingRateContext, computeFuelRowMargin, isTestingExpenseCategory, isTestingExpenseRow, buildExpenseCategoryMap, computeProfitLossSummary, initDocsAccordion, mountDatePresets, syncDatePresetActive, initPageSections, bindLiveRefresh, LOOKUP_ROW_LIMIT, Chart, runAppRequest */

let analysisFilterApi = null;

document.addEventListener("DOMContentLoaded", async () => {
  await window.configPromise;
  const auth = await requireAuth({
    allowedRoles: ["admin"],
    onDenied: "dashboard.html",
    pageName: "analysis",
  });
  if (!auth) return;
  applyRoleVisibility(auth.role);

  if (typeof initPageSections === "function") {
    initPageSections({ defaultSection: "setup", validSections: ["setup", "metrics", "charts", "insights"] });
  }

  await loadPumpSettings();
  await initAnalysisPage();
});

bindLiveRefresh(() => {
  const range = analysisFilterApi?.getRange?.();
  if (range && document.getElementById("analysis-range")) {
    void loadAndRender(range);
  }
}, { match: () => Boolean(document.getElementById("analysis-range")) });

function formatPercent(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  const n = Number(value);
  const sign = n >= 0 ? "" : "";
  return sign + n.toFixed(1) + "%";
}

// --- Data fetch ---


async function fetchAnalysisData(startDate, endDate) {
  const [dsrBundle, expenseResult, billingResult, purchaseResult, categoryResult] = await Promise.all([
    DsrQueries.fetchDsrRows(startDate, endDate),
    DsrQueries.fetchExpenseDailyTotals(startDate, endDate),
    DsrQueries.fetchBillingTotalsByDate(startDate, endDate),
    DsrQueries.fetchPurchaseTotalsByDate(startDate, endDate),
    window.supabaseClient.from("expense_categories").select("name, label").limit(LOOKUP_ROW_LIMIT),
  ]);

  if (dsrBundle.error) throw dsrBundle.error;
  if (expenseResult.error) throw expenseResult.error;
  if (billingResult.error) throw billingResult.error;
  if (purchaseResult.error) throw purchaseResult.error;

  return {
    dsrData: dsrBundle.data ?? [],
    expenseData: expenseResult.data ?? [],
    receiptRows: dsrBundle.receiptRows ?? [],
    lubeSales: billingResult.total,
    lubeCogs: purchaseResult.total,
    lubeByDate: billingResult.byDate,
    vaultByDate: purchaseResult.byDate,
    categoryMap: buildExpenseCategoryMap(categoryResult.data),
  };
}

/** Period totals via shared P&L helper (same as Dashboard and Reports P&L). */
function computePeriodTotals(
  dsrData,
  expenseData,
  receiptRows,
  lubeSales,
  buyingContext,
  lubeCogs = 0,
  categoryMap = null
) {
  return computeProfitLossSummary({
    dsrRows: dsrData,
    receiptRows,
    expenseRows: expenseData,
    lubeSales,
    lubeCogs,
    requireAllBuying: true,
    buyingContext,
    categoryMap,
  });
}

/**
 * Build daily series: for each date in [start, end], compute sales (₹), cost (₹), expenses (₹), profit (₹).
 * Cost uses landed buying rate for fuel; vault purchase amounts are lube COGS by invoice date.
 * Profit = sales − fuel cost − vault COGS − expenses (testing excluded).
 */
function buildDailySeries(
  dsrData,
  expenseData,
  startDate,
  endDate,
  lubeByDate,
  canCalculate = true,
  buyingContext = null,
  vaultByDate = null,
  categoryMap = null
) {
  const buyingCtx = canCalculate ? buyingContext : null;
  const byDate = new Map();
  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const key = formatDateInput(d);
    byDate.set(key, {
      date: key,
      salesRupees: 0,
      costRupees: 0,
      lubeCogsRupees: 0,
      expenseRupees: 0,
      lubeRupees: 0,
      petrolL: 0,
      dieselL: 0,
      petrolRupees: 0,
      dieselRupees: 0,
      petrolGrossProfit: 0,
      dieselGrossProfit: 0,
    });
  }

  (dsrData ?? []).forEach((row) => {
    const key = row.date;
    if (!byDate.has(key)) return;
    const { revenue, cost, grossProfit, litres } = computeFuelRowMargin(row, buyingCtx);
    if (litres <= 0) return;
    const entry = byDate.get(key);
    entry.salesRupees += revenue;
    entry.costRupees += cost;
    if (normalizeProduct(row.product) === "petrol") {
      entry.petrolL += litres;
      entry.petrolRupees += revenue;
      entry.petrolGrossProfit += grossProfit;
    } else {
      entry.dieselL += litres;
      entry.dieselRupees += revenue;
      entry.dieselGrossProfit += grossProfit;
    }
  });

  (lubeByDate ?? new Map()).forEach((amount, key) => {
    if (!byDate.has(key)) return;
    const entry = byDate.get(key);
    entry.lubeRupees += amount;
    entry.salesRupees += amount;
  });

  (vaultByDate ?? new Map()).forEach((amount, key) => {
    if (!byDate.has(key)) return;
    byDate.get(key).lubeCogsRupees += amount;
  });

  (expenseData ?? []).forEach((row) => {
    const key = row.date;
    if (!byDate.has(key)) return;
    if (isTestingExpenseRow(row, categoryMap)) return;
    const amount = Number(row.amount ?? 0);
    if (!Number.isFinite(amount)) return;
    byDate.get(key).expenseRupees += amount;
  });

  const series = Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([, v]) => ({
      ...v,
      profitRupees: canCalculate
        ? v.salesRupees - v.costRupees - v.lubeCogsRupees - v.expenseRupees
        : null,
    }));

  return series;
}

/** Per-litre selling, landed buying, and gross margin by product (MS / HSD). */
function computeProductPerLitreMetrics(dsrData, buyingContext, canCalculate) {
  const byProduct = {
    petrol: { revenue: 0, cost: 0, grossProfit: 0, litres: 0 },
    diesel: { revenue: 0, cost: 0, grossProfit: 0, litres: 0 },
  };
  const buyingCtx = canCalculate && buyingContext ? buyingContext : null;
  for (const row of dsrData ?? []) {
    const product = normalizeProduct(row.product);
    if (product !== "petrol" && product !== "diesel") continue;
    const { revenue, cost, grossProfit, litres } = computeFuelRowMargin(row, buyingCtx);
    if (litres <= 0) continue;
    byProduct[product].revenue += revenue;
    byProduct[product].cost += cost;
    byProduct[product].grossProfit += grossProfit;
    byProduct[product].litres += litres;
  }
  const petrolL = byProduct.petrol.litres;
  const dieselL = byProduct.diesel.litres;
  return {
    petrolSellingPerLitre: petrolL > 0 ? byProduct.petrol.revenue / petrolL : null,
    dieselSellingPerLitre: dieselL > 0 ? byProduct.diesel.revenue / dieselL : null,
    petrolBuyingPerLitre: buyingCtx && petrolL > 0 ? byProduct.petrol.cost / petrolL : null,
    dieselBuyingPerLitre: buyingCtx && dieselL > 0 ? byProduct.diesel.cost / dieselL : null,
    petrolGrossMarginPerLitre: buyingCtx && petrolL > 0 ? byProduct.petrol.grossProfit / petrolL : null,
    dieselGrossMarginPerLitre: buyingCtx && dieselL > 0 ? byProduct.diesel.grossProfit / dieselL : null,
  };
}

/**
 * Get previous period of same length (number of days) before current start.
 */
function getPreviousPeriodStartEnd(currentStart, currentEnd) {
  const start = new Date(`${currentStart}T00:00:00`);
  const end = new Date(`${currentEnd}T00:00:00`);
  const days = Math.round((end - start) / (24 * 60 * 60 * 1000)) + 1;
  const prevEnd = new Date(start);
  prevEnd.setDate(prevEnd.getDate() - 1);
  const prevStart = new Date(prevEnd);
  prevStart.setDate(prevStart.getDate() - days + 1);
  return {
    start: formatDateInput(prevStart),
    end: formatDateInput(prevEnd),
  };
}

function computeGrowthPercent(currentTotal, previousTotal) {
  if (!Number.isFinite(previousTotal) || previousTotal === 0) return null;
  if (!Number.isFinite(currentTotal)) return null;
  return ((currentTotal - previousTotal) / previousTotal) * 100;
}

// --- UI: label, KPIs, charts ---

function setStatTone(el, value, isPercent) {
  if (!el) return;
  el.classList.remove("stat-positive", "stat-negative");
  if (value === null || value === undefined || (isPercent && value === 0)) return;
  if (Number(value) > 0) el.classList.add("stat-positive");
  else if (Number(value) < 0) el.classList.add("stat-negative");
}

function formatGrowthPercent(value) {
  if (value === null || value === undefined) return "—";
  return (value >= 0 ? "+" : "") + value.toFixed(1) + "%";
}

function formatDayLabel(dateStr) {
  if (!dateStr) return null;
  const d = new Date(`${dateStr}T00:00:00`);
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function setKpiCurrency(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value != null ? formatCurrency(value) : "—";
}

function setKpiPercent(id, value, withTone) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = value != null ? formatPercent(value) : "—";
  if (withTone) setStatTone(el, value, true);
}

function setKpiQuantity(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value != null ? formatQuantity(value) : "—";
}

function setKpiGrowth(id, value) {
  const el = document.getElementById(id);
  if (!el) return;
  if (value === null) {
    el.textContent = "—";
    el.classList.remove("stat-positive", "stat-negative");
    return;
  }
  el.textContent = formatGrowthPercent(value);
  setStatTone(el, value, true);
}

function renderBuyingAlert(pl) {
  const alertEl = document.getElementById("analysis-buying-alert");
  if (!alertEl) return;
  const missing = pl?.missingBuyingPrice ?? [];
  const unresolved = pl?.unresolvedBuying ?? [];
  if (!pl?.canCalculate) {
    const n = unresolved.length || missing.length;
    alertEl.classList.remove("hidden");
    alertEl.textContent =
      n > 0
        ? `${n} sale/receipt day(s) have no resolvable buying rate (no prior receipt rate available). Enter pre-VAT ₹/KL on Meter reading → Purchase cost.`
        : "Some days have no resolvable buying rate. Enter pre-VAT ₹/KL on Meter reading → Purchase cost.";
  } else if (pl?.usingProvisionalBuying && missing.length > 0) {
    alertEl.classList.remove("hidden");
    alertEl.textContent = `${missing.length} receipt day(s) still need an entered buying price — figures use the previous receipt rate until you save ₹/KL on Meter reading → Purchase cost.`;
  } else {
    alertEl.classList.add("hidden");
    alertEl.textContent = "";
  }
}

function renderKPIs(totals, growthPercent, insights) {
  const growthNoteEl = document.getElementById("analysis-growth-note");

  setKpiCurrency("analysis-total-sales", totals.salesRupees);
  setKpiCurrency("analysis-total-expenses", totals.expenseRupees);
  setKpiCurrency("analysis-profit", totals.canCalculate ? totals.profitRupees : null);
  setStatTone(document.getElementById("analysis-profit"), totals.canCalculate ? totals.profitRupees : null, false);

  const growthEl = document.getElementById("analysis-growth");
  if (growthEl) {
    if (growthPercent === null) {
      growthEl.textContent = "—";
      growthEl.classList.remove("stat-positive", "stat-negative");
      if (growthNoteEl) growthNoteEl.textContent = "vs previous period (no prior data)";
    } else {
      growthEl.textContent = formatGrowthPercent(growthPercent);
      setStatTone(growthEl, growthPercent, true);
      if (growthNoteEl) growthNoteEl.textContent = "vs previous period";
    }
  }

  setKpiCurrency("analysis-fuel-cost", insights.fuelCostRupees);
  setKpiCurrency("analysis-gross-profit", insights.grossProfitRupees);
  setStatTone(document.getElementById("analysis-gross-profit"), insights.grossProfitRupees, false);
  setKpiPercent("analysis-gross-margin", insights.grossMarginPct, true);
  setKpiPercent("analysis-cost-ratio", insights.costRatioPct, false);
  setKpiCurrency("analysis-avg-daily-profit", insights.avgDailyProfit);
  setKpiCurrency("analysis-avg-daily-expenses", insights.avgDailyExpenses);
  setKpiCurrency("analysis-petrol-selling-per-litre", insights.petrolSellingPerLitre);
  setKpiCurrency("analysis-diesel-selling-per-litre", insights.dieselSellingPerLitre);
  setKpiCurrency("analysis-petrol-buying-per-litre", insights.petrolBuyingPerLitre);
  setKpiCurrency("analysis-diesel-buying-per-litre", insights.dieselBuyingPerLitre);
  setKpiCurrency("analysis-gross-margin-per-litre", insights.grossMarginPerLitre);
  setStatTone(document.getElementById("analysis-gross-margin-per-litre"), insights.grossMarginPerLitre, false);
  setKpiCurrency("analysis-petrol-gross-margin-per-litre", insights.petrolGrossMarginPerLitre);
  setStatTone(document.getElementById("analysis-petrol-gross-margin-per-litre"), insights.petrolGrossMarginPerLitre, false);
  setKpiCurrency("analysis-diesel-gross-margin-per-litre", insights.dieselGrossMarginPerLitre);
  setStatTone(document.getElementById("analysis-diesel-gross-margin-per-litre"), insights.dieselGrossMarginPerLitre, false);
  setKpiCurrency("analysis-profit-per-litre", insights.profitPerLitre);
  setStatTone(document.getElementById("analysis-profit-per-litre"), insights.profitPerLitre, false);

  setKpiQuantity("analysis-total-volume", insights.totalVolumeL);
  setKpiQuantity("analysis-avg-daily-volume", insights.avgDailyVolume);
  setKpiQuantity("analysis-petrol-volume", insights.petrolVolumeL);
  setKpiQuantity("analysis-diesel-volume", insights.dieselVolumeL);
  setKpiPercent("analysis-petrol-share", insights.petrolSharePct, false);
  setKpiPercent("analysis-diesel-share", insights.dieselSharePct, false);

  setKpiCurrency("analysis-avg-daily-sales", insights.avgDailySales);
  setKpiPercent("analysis-profit-margin", insights.profitMarginPct, true);
  setKpiPercent("analysis-expense-ratio", insights.expenseRatioPct, false);
  setKpiGrowth("analysis-profit-growth", insights.profitGrowthPercent);

  const bestDayEl = document.getElementById("analysis-best-day");
  const bestDayDateEl = document.getElementById("analysis-best-day-date");
  if (bestDayEl) bestDayEl.textContent = insights.bestDayAmount != null ? formatCurrency(insights.bestDayAmount) : "—";
  if (bestDayDateEl) bestDayDateEl.textContent = insights.bestDayDate ?? "—";

  const worstProfitEl = document.getElementById("analysis-worst-profit-day");
  const worstProfitDateEl = document.getElementById("analysis-worst-profit-date");
  if (worstProfitEl) worstProfitEl.textContent = insights.worstProfitAmount != null ? formatCurrency(insights.worstProfitAmount) : "—";
  if (worstProfitDateEl) worstProfitDateEl.textContent = insights.worstProfitDate ?? "—";
  setStatTone(worstProfitEl, insights.worstProfitAmount, false);

  const daysWithSalesEl = document.getElementById("analysis-days-with-sales");
  const daysWithSalesNoteEl = document.getElementById("analysis-days-with-sales-note");
  if (daysWithSalesEl) daysWithSalesEl.textContent = insights.daysWithSales != null ? String(insights.daysWithSales) : "—";
  if (daysWithSalesNoteEl) {
    daysWithSalesNoteEl.textContent =
      insights.totalDays != null ? `of ${insights.totalDays} calendar days` : "active days";
  }

  const daysProfitableEl = document.getElementById("analysis-days-profitable");
  const daysProfitableNoteEl = document.getElementById("analysis-days-profitable-note");
  if (daysProfitableEl) daysProfitableEl.textContent = insights.daysProfitable != null ? String(insights.daysProfitable) : "—";
  if (daysProfitableNoteEl) {
    daysProfitableNoteEl.textContent = insights.totalDays != null ? `of ${insights.totalDays} days` : "of period";
  }

  const lossDaysEl = document.getElementById("analysis-loss-days");
  if (lossDaysEl) lossDaysEl.textContent = insights.lossDays != null ? String(insights.lossDays) : "—";
  if (insights.lossDays > 0) lossDaysEl?.classList.add("stat-negative");
  else lossDaysEl?.classList.remove("stat-negative");
}

function renderInsights(series, totals, insights) {
  const list = document.getElementById("analysis-insights-list");
  if (!list) return;

  const items = [];
  if (insights.bestDayDate && insights.bestDayAmount != null) {
    items.push(`Best sales day: ${insights.bestDayDate} — ${formatCurrency(insights.bestDayAmount)}`);
  }
  if (insights.worstProfitDate && insights.worstProfitAmount != null) {
    items.push(`Lowest profit day: ${insights.worstProfitDate} — ${formatCurrency(insights.worstProfitAmount)}`);
  }
  if (insights.grossMarginPct != null && Number.isFinite(insights.grossMarginPct)) {
    items.push(`Gross margin (before expenses): ${formatPercent(insights.grossMarginPct)}`);
  }
  if (insights.grossMarginPerLitre != null && insights.totalVolumeL > 0) {
    items.push(`Gross margin per litre: ${formatCurrency(insights.grossMarginPerLitre)}/L before operating expenses`);
  }
  if (insights.profitPerLitre != null && insights.totalVolumeL > 0) {
    items.push(`Net profit per litre: ${formatCurrency(insights.profitPerLitre)}/L across ${formatQuantity(insights.totalVolumeL)} L sold`);
  }
  if (insights.lossDays != null && insights.lossDays > 0 && insights.totalDays != null) {
    items.push(`${insights.lossDays} loss day(s) in the period — review fuel cost and expenses on those dates.`);
  }
  if (insights.daysWithSales != null && insights.totalDays != null && insights.daysWithSales < insights.totalDays) {
    const idle = insights.totalDays - insights.daysWithSales;
    if (idle > 0) {
      items.push(`${idle} calendar day(s) had no recorded sales in DSR.`);
    }
  }
  if (insights.expenseRatioPct != null && totals.salesRupees > 0) {
    items.push(`Expense ratio: ${formatPercent(insights.expenseRatioPct)} of sales`);
  }
  if (insights.petrolSharePct != null) {
    items.push(`Petrol contributed ${formatPercent(insights.petrolSharePct)} of revenue; diesel ${formatPercent(100 - insights.petrolSharePct)}`);
  }
  if (insights.daysProfitable != null && insights.totalDays != null && insights.totalDays > 0) {
    items.push(`Profitable on ${insights.daysProfitable} of ${insights.totalDays} days`);
  }
  if (insights.profitMarginPct != null && Number.isFinite(insights.profitMarginPct)) {
    items.push(`Net profit margin: ${formatPercent(insights.profitMarginPct)}`);
  }
  if (totals.lubeSalesRupees > 0) {
    items.push(`Includes ${formatCurrency(totals.lubeSalesRupees)} lube/billing in sales and net profit.`);
  }
  if (totals.lubeCogsRupees > 0) {
    items.push(`Document vault purchase invoice amounts ${formatCurrency(totals.lubeCogsRupees)} counted as lube COGS.`);
  }
  if (!totals.canCalculate) {
    items.push("Net profit unavailable — enter buying prices on receipt days in Meter reading → Purchase cost.");
  }
  if (insights.profitGrowthPercent != null && Number.isFinite(insights.profitGrowthPercent)) {
    const dir = insights.profitGrowthPercent >= 0 ? "up" : "down";
    items.push(`Profit ${dir} ${formatPercent(Math.abs(insights.profitGrowthPercent))} vs previous period — ${insights.profitGrowthPercent >= 0 ? "keep it up" : "review costs and pricing"}.`);
  }
  if (insights.expenseRatioPct != null && totals.salesRupees > 0 && insights.expenseRatioPct > 15) {
    items.push(`Expense ratio above 15% — consider tracking categories in Expenses to control costs.`);
  }

  if (items.length === 0) {
    list.innerHTML = "<p class=\"analysis-insight-empty muted\" role=\"listitem\">No insights for this range. Add DSR and expense data to see trends.</p>";
    return;
  }
  list.innerHTML = items
    .map((text) => `<div class="analysis-insight-card" role="listitem">${text}</div>`)
    .join("");
}

let chartSales = null;
let chartProfit = null;
let chartFuelMix = null;
let chartRevenueMix = null;

function updateAnalysisPeriodLabel(range) {
  const label = document.getElementById("analysis-date-label");
  if (!label || !range) return;
  if (typeof formatDateRangeLabel === "function") {
    label.textContent = formatDateRangeLabel(range, range.modeInfo, { style: "compact" });
  }
}

function goToAnalysisSection(sectionId) {
  const btn = document.querySelector(`.settings-nav-item[data-section="${sectionId}"]`);
  if (btn) btn.click();
}

function animateMetricsPanel() {
  const panel = document.querySelector('.analysis-metrics-panel[data-panel="metrics"]');
  if (!panel || panel.hidden) return;
  panel.classList.remove("is-animate-in");
  void panel.offsetWidth;
  panel.classList.add("is-animate-in");
}

function wireMetricsPanelAnimation() {
  document.querySelectorAll(".settings-nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.section === "metrics") {
        requestAnimationFrame(() => animateMetricsPanel());
      }
    });
  });
}

function resizeAnalysisCharts() {
  [chartSales, chartProfit, chartFuelMix, chartRevenueMix].forEach((chart) => {
    try {
      chart?.resize();
    } catch {
      /* chart may not be initialised yet */
    }
  });
}

function wireChartsSectionResize() {
  document.querySelectorAll(".settings-nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.section === "charts") {
        requestAnimationFrame(() => resizeAnalysisCharts());
      }
    });
  });

  let resizeTimer = 0;
  window.addEventListener("resize", () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (document.querySelector('.settings-panel[data-panel="charts"]:not([hidden])')) {
        resizeAnalysisCharts();
      }
    }, 150);
  });
}

function destroyCharts() {
  if (chartSales) { chartSales.destroy(); chartSales = null; }
  if (chartProfit) { chartProfit.destroy(); chartProfit = null; }
  if (chartFuelMix) { chartFuelMix.destroy(); chartFuelMix = null; }
  if (chartRevenueMix) { chartRevenueMix.destroy(); chartRevenueMix = null; }
}

/** Chart colours come from css/tokens.css so charts follow the light/dark theme. */
function chartToken(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

let lastChartArgs = null;
document.addEventListener("bpf:themechange", () => {
  if (lastChartArgs) renderCharts(...lastChartArgs);
});

function renderCharts(series, totals) {
  lastChartArgs = [series, totals];
  destroyCharts();

  const labels = series.map((d) => {
    const date = new Date(`${d.date}T00:00:00`);
    return date.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  });
  const salesData = series.map((d) => d.salesRupees);
  const expenseData = series.map((d) => d.expenseRupees);
  const profitData = series.map((d) => (d.profitRupees != null ? d.profitRupees : null));
  const petrolRevenueData = series.map((d) => d.petrolRupees ?? 0);
  const dieselRevenueData = series.map((d) => d.dieselRupees ?? 0);

  const grid = { color: chartToken("--border") };
  const fontFamily = "inherit";
  const rupeeTick = (value) => "₹" + (value >= 1000 ? value / 1000 + "k" : value);
  const legendLabels = { color: chartToken("--text-heading"), font: { family: fontFamily, size: 12 } };
  const scaleTicks = { color: chartToken("--text-muted"), font: { family: fontFamily, size: 11 } };
  const bpclBlue = chartToken("--bpcl-blue");
  const bpclBlueSoft = chartToken("--bpcl-blue-soft");
  const bpclYellow = chartToken("--bpcl-yellow");
  const bpclYellowDark = chartToken("--bpcl-yellow-dark");
  const bpclGreen = chartToken("--bpcl-green");
  const bpclRed = chartToken("--bpcl-red");
  const surface = chartToken("--surface");
  // Chart.js parses colours itself (for hover shades), so build plain rgba() from the hex tokens.
  const tint = (hex, pct) => {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    if (!m) return hex;
    return `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${pct / 100})`;
  };

  const salesCtx = document.getElementById("chart-sales")?.getContext("2d");
  if (salesCtx) {
    chartSales = new Chart(salesCtx, {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            label: "Net sale (₹)",
            data: salesData,
            borderColor: bpclBlue,
            backgroundColor: bpclBlueSoft,
            fill: true,
            tension: 0.25,
            pointRadius: 2,
            pointHoverRadius: 5,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { grid, ticks: { ...scaleTicks, maxRotation: 45 } },
          y: { grid, ticks: { ...scaleTicks, callback: (v) => rupeeTick(v) } },
        },
      },
    });
  }

  const revenueMixCtx = document.getElementById("chart-revenue-mix")?.getContext("2d");
  if (revenueMixCtx) {
    chartRevenueMix = new Chart(revenueMixCtx, {
      type: "bar",
      data: {
        labels,
        datasets: [
          { label: "Petrol (₹)", data: petrolRevenueData, backgroundColor: tint(bpclBlue, 85), borderColor: bpclBlue, borderWidth: 1, borderRadius: 4 },
          { label: "Diesel (₹)", data: dieselRevenueData, backgroundColor: tint(bpclYellow, 90), borderColor: bpclYellowDark, borderWidth: 1, borderRadius: 4 },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: "top", labels: legendLabels } },
        scales: {
          x: { grid, stacked: true, ticks: { ...scaleTicks, maxRotation: 45 } },
          y: { grid, stacked: true, ticks: { ...scaleTicks, callback: (v) => rupeeTick(v) } },
        },
      },
    });
  }

  const profitCtx = document.getElementById("chart-profit")?.getContext("2d");
  if (profitCtx) {
    chartProfit = new Chart(profitCtx, {
      type: "bar",
      data: {
        labels,
        datasets: [
          { label: "Profit (₹)", data: profitData, backgroundColor: tint(bpclGreen, 65), borderColor: bpclGreen, borderWidth: 1, borderRadius: 4 },
          { label: "Expenses (₹)", data: expenseData, backgroundColor: tint(bpclRed, 55), borderColor: bpclRed, borderWidth: 1, borderRadius: 4 },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: "top", labels: legendLabels } },
        scales: {
          x: { grid, ticks: { ...scaleTicks, maxRotation: 45 } },
          y: { grid, ticks: { ...scaleTicks, callback: (v) => rupeeTick(v) } },
        },
      },
    });
  }

  const fuelCtx = document.getElementById("chart-fuel-mix")?.getContext("2d");
  if (fuelCtx) {
    const petrolL = series.reduce((s, d) => s + d.petrolL, 0);
    const dieselL = series.reduce((s, d) => s + d.dieselL, 0);
    chartFuelMix = new Chart(fuelCtx, {
      type: "doughnut",
      data: {
        labels: ["Petrol (L)", "Diesel (L)"],
        datasets: [
          {
            data: [petrolL, dieselL],
            backgroundColor: [bpclBlue, bpclYellow],
            borderWidth: 2,
            borderColor: surface,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: "bottom", labels: legendLabels },
        },
      },
    });
  }
}

function computeInsights(series, totals, profitGrowthPercent) {
  const numDays = series.length;
  const canCalculate = totals.canCalculate === true;
  const daysWithSales = series.filter((d) => d.salesRupees > 0).length;
  const avgDailySales = numDays > 0 ? totals.salesRupees / numDays : null;
  const profitMarginPct =
    totals.canCalculate && totals.salesRupees > 0 && totals.profitRupees != null
      ? (totals.profitRupees / totals.salesRupees) * 100
      : null;
  const petrolL = series.reduce((s, d) => s + d.petrolL, 0);
  const dieselL = series.reduce((s, d) => s + d.dieselL, 0);
  const totalVolumeL = petrolL + dieselL;
  const expenseRatioPct =
    totals.salesRupees > 0
      ? (totals.expenseRupees / totals.salesRupees) * 100
      : null;
  const bestDay =
    series.length > 0
      ? series.reduce((a, b) => (b.salesRupees > a.salesRupees ? b : a), series[0])
      : null;
  const worstProfitDay =
    canCalculate && series.some((d) => d.profitRupees != null)
      ? series.reduce(
          (a, b) =>
            (b.profitRupees ?? Infinity) < (a.profitRupees ?? Infinity) ? b : a,
          series[0]
        )
      : null;
  const daysProfitable = canCalculate
    ? series.filter((d) => d.profitRupees != null && d.profitRupees > 0).length
    : null;
  const lossDays = canCalculate
    ? series.filter((d) => d.profitRupees != null && d.profitRupees < 0).length
    : null;
  const petrolRevenue = series.reduce((s, d) => s + (d.petrolRupees ?? 0), 0);
  const dieselRevenue = series.reduce((s, d) => s + (d.dieselRupees ?? 0), 0);
  const totalRevenue = petrolRevenue + dieselRevenue;
  const petrolSharePct = totalRevenue > 0 ? (petrolRevenue / totalRevenue) * 100 : null;
  const dieselSharePct = totalRevenue > 0 ? (dieselRevenue / totalRevenue) * 100 : null;

  const fuelCostRupees = totals.canCalculate ? totals.costRupees : null;
  const grossProfitRupees = totals.canCalculate ? totals.grossProfitRupees : null;
  const grossMarginPct =
    totals.canCalculate && totals.salesRupees > 0 && grossProfitRupees != null
      ? (grossProfitRupees / totals.salesRupees) * 100
      : null;
  const costRatioPct =
    totals.canCalculate && totals.salesRupees > 0 && fuelCostRupees != null
      ? (fuelCostRupees / totals.salesRupees) * 100
      : null;
  const avgDailyProfit =
    totals.canCalculate && numDays > 0 && totals.profitRupees != null
      ? totals.profitRupees / numDays
      : null;
  const avgDailyExpenses = numDays > 0 ? totals.expenseRupees / numDays : null;
  const avgDailyVolume = numDays > 0 && totalVolumeL > 0 ? totalVolumeL / numDays : null;
  const petrolGrossProfitTotal = series.reduce((s, d) => s + (d.petrolGrossProfit ?? 0), 0);
  const dieselGrossProfitTotal = series.reduce((s, d) => s + (d.dieselGrossProfit ?? 0), 0);
  const grossMarginPerLitre =
    totals.canCalculate && totalVolumeL > 0 && grossProfitRupees != null
      ? grossProfitRupees / totalVolumeL
      : null;
  const petrolGrossMarginPerLitre =
    totals.canCalculate && petrolL > 0 ? petrolGrossProfitTotal / petrolL : null;
  const dieselGrossMarginPerLitre =
    totals.canCalculate && dieselL > 0 ? dieselGrossProfitTotal / dieselL : null;
  const profitPerLitre =
    totals.canCalculate && totalVolumeL > 0 && totals.profitRupees != null
      ? totals.profitRupees / totalVolumeL
      : null;

  return {
    numDays,
    avgDailySales,
    profitMarginPct,
    totalVolumeL: totalVolumeL > 0 ? totalVolumeL : null,
    petrolVolumeL: petrolL > 0 ? petrolL : null,
    dieselVolumeL: dieselL > 0 ? dieselL : null,
    avgDailyVolume: avgDailyVolume != null && avgDailyVolume > 0 ? avgDailyVolume : null,
    expenseRatioPct,
    fuelCostRupees,
    grossProfitRupees,
    grossMarginPct,
    costRatioPct,
    avgDailyProfit,
    avgDailyExpenses,
    petrolSellingPerLitre: null,
    dieselSellingPerLitre: null,
    petrolBuyingPerLitre: null,
    dieselBuyingPerLitre: null,
    grossMarginPerLitre,
    petrolGrossMarginPerLitre,
    dieselGrossMarginPerLitre,
    profitPerLitre,
    bestDayAmount: bestDay ? bestDay.salesRupees : null,
    bestDayDate: bestDay?.date ? formatDayLabel(bestDay.date) : null,
    worstProfitAmount: worstProfitDay ? worstProfitDay.profitRupees : null,
    worstProfitDate: worstProfitDay?.date ? formatDayLabel(worstProfitDay.date) : null,
    daysWithSales,
    daysProfitable,
    lossDays,
    totalDays: numDays,
    petrolSharePct,
    dieselSharePct,
    profitGrowthPercent: profitGrowthPercent ?? null,
  };
}

async function loadAndRender(range) {
  const label = document.getElementById("analysis-date-label");
  const salesEl = document.getElementById("analysis-total-sales");
  const applyBtn = document.getElementById("analysis-apply");
  if (label) label.textContent = "Loading…";
  if (salesEl) salesEl.textContent = "…";
  if (applyBtn) applyBtn.disabled = true;

  try {
    await loadPumpSettings();
    await loadChartJs();

    const { dsrData, expenseData, receiptRows, lubeSales, lubeCogs, lubeByDate, vaultByDate, categoryMap } =
      await runAppRequest("Analysis data", () => fetchAnalysisData(range.start, range.end));
    const buyingContext = createBuyingRateContext(receiptRows);
    const pl = computePeriodTotals(
      dsrData,
      expenseData,
      receiptRows,
      lubeSales,
      buyingContext,
      lubeCogs,
      categoryMap
    );
    const series = buildDailySeries(
      dsrData,
      expenseData,
      range.start,
      range.end,
      lubeByDate,
      pl.canCalculate,
      buyingContext,
      vaultByDate,
      categoryMap
    );

    const totals = {
      salesRupees: pl.revenue + pl.lubeSales,
      fuelSalesRupees: pl.revenue,
      lubeSalesRupees: pl.lubeSales,
      lubeCogsRupees: pl.lubeCogs,
      costRupees: pl.costOfGoods,
      grossProfitRupees: pl.grossProfit,
      expenseRupees: pl.totalExpenses,
      profitRupees: pl.netProfit,
      canCalculate: pl.canCalculate,
    };
    let growthPercent = null;
    let profitGrowthPercent = null;
    try {
      const prev = getPreviousPeriodStartEnd(range.start, range.end);
      const prevData = await fetchAnalysisData(prev.start, prev.end);
      const prevBuyingContext = createBuyingRateContext(prevData.receiptRows);
      const prevPl = computePeriodTotals(
        prevData.dsrData,
        prevData.expenseData,
        prevData.receiptRows,
        prevData.lubeSales,
        prevBuyingContext,
        prevData.lubeCogs,
        prevData.categoryMap
      );
      const prevSales = prevPl.revenue + prevPl.lubeSales;
      const prevProfit = prevPl.canCalculate ? prevPl.netProfit : null;
      growthPercent = computeGrowthPercent(totals.salesRupees, prevSales);
      if (totals.canCalculate && prevPl.canCalculate && prevProfit != null && totals.profitRupees != null) {
        profitGrowthPercent = computeGrowthPercent(totals.profitRupees, prevProfit);
      }
    } catch {
      // no prior data or error
    }

    const insights = computeInsights(series, totals, profitGrowthPercent);
    const productPerLitre = computeProductPerLitreMetrics(dsrData, buyingContext, pl.canCalculate);
    insights.petrolSellingPerLitre = productPerLitre.petrolSellingPerLitre;
    insights.dieselSellingPerLitre = productPerLitre.dieselSellingPerLitre;
    insights.petrolBuyingPerLitre = productPerLitre.petrolBuyingPerLitre;
    insights.dieselBuyingPerLitre = productPerLitre.dieselBuyingPerLitre;
    insights.petrolGrossMarginPerLitre = productPerLitre.petrolGrossMarginPerLitre;
    insights.dieselGrossMarginPerLitre = productPerLitre.dieselGrossMarginPerLitre;

    renderBuyingAlert(pl);
    renderKPIs(totals, growthPercent, insights);
    renderInsights(series, totals, insights);
    renderCharts(series, totals);
    goToAnalysisSection("metrics");
    animateMetricsPanel();
  } catch (err) {
    AppError.report(err, { context: "loadAndRender" });
    if (label) label.textContent = "Could not load analysis. Check connection and try again.";
  } finally {
    updateAnalysisPeriodLabel(range);
    if (applyBtn) applyBtn.disabled = false;
  }
}

function loadChartJs() {
  if (typeof window.Chart !== "undefined") return Promise.resolve();
  return Promise.reject(new Error("Chart.js is not loaded"));
}

async function initAnalysisPage() {
  if (!document.getElementById("analysis-range")) return;

  initDocsAccordion(document.querySelector(".analysis-docs-accordion"));

  const presetHost = document.getElementById("analysis-date-presets");

  analysisFilterApi = createDateRangeFilter({
    storageKey: "analysis",
    ranges: ["today", "yesterday", "this-week", "this-month", "last-month", "last-3-months", "custom"],
    defaultRange: "this-month",
    rangeSelect: "analysis-range",
    startInput: "analysis-start",
    endInput: "analysis-end",
    customRange: "analysis-custom-range",
    form: "analysis-filter-form",
    applyBtn: "analysis-apply",
    labelEl: "analysis-date-label",
    labelStyle: "compact",
    trigger: "auto",
    runOnInit: true,
    onApply: (range) => {
      if (typeof syncDatePresetActive === "function") {
        syncDatePresetActive(presetHost, range?.start, range?.end);
      }
      return loadAndRender(range);
    },
  });

  if (presetHost && typeof mountDatePresets === "function") {
    mountDatePresets(presetHost, (_range, preset) => {
      const select = document.getElementById("analysis-range");
      if (!select) return;
      select.value = preset;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const initial = analysisFilterApi?.getRange();
    if (typeof syncDatePresetActive === "function") {
      syncDatePresetActive(presetHost, initial?.start, initial?.end);
    }
  }

  const previewPeriodLabel = () => {
    const range = analysisFilterApi?.getRange();
    if (range) updateAnalysisPeriodLabel(range);
  };
  document.getElementById("analysis-range")?.addEventListener("change", previewPeriodLabel);
  document.getElementById("analysis-start")?.addEventListener("change", previewPeriodLabel);
  document.getElementById("analysis-end")?.addEventListener("change", previewPeriodLabel);
  previewPeriodLabel();

  wireChartsSectionResize();
  wireMetricsPanelAnimation();

  try {
    await loadChartJs();
  } catch (err) {
    AppError.report(err, { context: "initAnalysisPage", type: "chartjs" });
  }
}
