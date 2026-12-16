// @ts-check
/* global requireAuth, applyRoleVisibility, formatCurrency, AppCache, AppError, AppDialog, getLocalDateString, toLocalDateString, escapeHtml, AdminDelete, CacheInvalidation, initPersistedDateInput, savePersistedDate, addDaysToDateString, PumpSettings, loadPumpSettings, formatFuelBadge, formatDisplayDate, PrintUtils, computeDayClosingShort, bindUnsavedDraft, LOOKUP_ROW_LIMIT, fetchAllRows, dcMoney, computeOpenShiftCredit, debounce, initPageSections, bindLiveRefresh, isSettingsPanelActive, formRequestId, clearFormRequestId, shareText, certifiedLabel, dayClosingBreakdown, dcDom, dcRegisterPrintRange, dcRegisterPrintRows, formatCertifiedWhen, parseDayClosingMoneyInput */

/**
 * Day closing: printable statement and register (PrintUtils).
 */

const DC_REGISTER_MONEY_KEYS = [
  "collection",
  "credit_today",
  "expenses_today",
  "night_cash",
  "phone_pay",
  "total_sale",
  "short_previous",
  "short_today",
];

function dcPrintNum(value) {
  return `<td class="num">${escapeHtml(formatCurrency(value))}</td>`;
}

function getDayClosingStatementAmounts() {
  const dateStr = dcDom?.dateInput?.value?.trim();
  if (!dateStr || !dayClosingBreakdown) {
    throw new Error("Load a day closing first.");
  }
  const b = dayClosingBreakdown;
  const nightCash = parseDayClosingMoneyInput(dcDom.nightCashInput);
  const phonePay = parseDayClosingMoneyInput(dcDom.phonePayInput);
  const totalSale = Number(b.total_sale ?? 0);
  const collection = Number(b.collection ?? 0);
  const shortPrevious = Number(b.short_previous ?? 0);
  const creditToday = Number(b.credit_today ?? 0);
  const expensesToday = Number(b.expenses_today ?? 0);
  return {
    dateStr,
    dateLabel: formatDisplayDate(dateStr),
    ref: b.closing_reference || "",
    remarks: dcDom.remarksInput?.value?.trim() || b.remarks || "",
    rows: [
      ["Total sale", totalSale],
      ["Collection", collection],
      ["Short previous", shortPrevious],
      ["Night cash", nightCash],
      ["Phone pay", phonePay],
      ["Credit today", creditToday],
      ["Expenses today", expensesToday],
      [
        "Today's short",
        computeDayClosingShort({
          totalSale,
          collection,
          shortPrevious,
          nightCash,
          phonePay,
          creditToday,
          expensesToday,
        }),
        true,
      ],
    ],
  };
}

function formatRegisterCashStatusText(row) {
  const collected = !!row.night_cash_collection_id;
  const collRef = row.night_cash_collections?.collection_reference;
  return collected ? `Collected${collRef ? ` (${collRef})` : ""}` : "At pump";
}

function renderCertifiedStatus(isCertified, certifiedAt) {
  if (isCertified) {
    const when = formatCertifiedWhen(certifiedAt);
    return `<span class="dc-status-stack"><span class="badge badge--success">Certified</span>${
      when ? `<span class="dc-status-ref">${escapeHtml(when)}</span>` : ""
    }</span>`;
  }
  return '<span class="badge badge--warning">Awaiting</span>';
}

function buildDayClosingStatementHtml() {
  const { dateLabel, ref, remarks, rows } = getDayClosingStatementAmounts();
  const certified = !!dayClosingBreakdown?.certified;
  const certLine = certifiedLabel(dayClosingBreakdown);
  const body = `
      <table class="report-table">
        <thead><tr><th>Particulars</th><th class="num">Amount (₹)</th></tr></thead>
        <tbody>
          ${rows
            .map(
              ([label, amt, isTotal]) =>
                `<tr${isTotal ? ' class="report-total-row"' : ""}><td>${escapeHtml(label)}</td>${dcPrintNum(amt)}</tr>`
            )
            .join("")}
        </tbody>
      </table>
      ${remarks ? `<p class="report-summary-line"><strong>Remarks:</strong> ${escapeHtml(remarks)}</p>` : ""}
      <p class="report-note muted">Formula: (Total sale + Collection + Short previous) − (Night cash + Phone pay + Credit + Expenses) = Today's short.</p>
      <div class="report-certify">
        <p class="report-certify-statement">I acknowledge that the night cash, PhonePe/UPI, and short on this statement are correct.</p>
        <div class="report-certify-sign">
          <div>
            <div class="line">${certified ? escapeHtml(certLine) : ""}</div>
            <div class="cap">Dealer / Admin</div>
          </div>
          <div>
            <div class="line"></div>
            <div class="cap">Supervisor</div>
          </div>
        </div>
      </div>`;
  return PrintUtils.wrapReportPrintSheet(
    "Day closing statement",
    [`Date: ${escapeHtml(dateLabel)}`, ref ? `Reference: <strong>${escapeHtml(ref)}</strong>` : ""],
    body,
    dateLabel
  );
}

function buildDayClosingRegisterHtml() {
  if (!dcRegisterPrintRows?.length || !dcRegisterPrintRange) {
    throw new Error("Load the register for a date range first.");
  }
  const { start, end, status } = dcRegisterPrintRange;
  const statusLabel =
    status === "pending" ? "at pump only" : status === "collected" ? "collected only" : "all";
  const periodLabel = `${formatDisplayDate(start)} – ${formatDisplayDate(end)} (${statusLabel})`;
  const body = `
      <table class="report-table report-table-compact">
        <thead>
          <tr>
            <th>Date</th><th>Ref</th>
            <th class="num">Collection</th><th class="num">Credit</th><th class="num">Expenses</th>
            <th class="num">Night cash</th><th class="num">Phone pay</th>
            <th class="num">Total sale</th><th class="num">Short prev</th><th class="num">Short</th>
            <th>Status</th><th>Certified</th><th>Remarks</th>
          </tr>
        </thead>
        <tbody>
          ${dcRegisterPrintRows
            .map(
              (row) => `<tr>
                <td>${escapeHtml(formatDisplayDate(row.date))}</td>
                <td>${escapeHtml(row.closing_reference ?? "—")}</td>
                ${DC_REGISTER_MONEY_KEYS.map((key) => dcPrintNum(row[key])).join("")}
                <td>${escapeHtml(formatRegisterCashStatusText(row))}</td>
                <td>${escapeHtml(row.certified ? "Certified" : "Awaiting")}</td>
                <td>${escapeHtml(row.remarks ?? "—")}</td>
              </tr>`
            )
            .join("")}
        </tbody>
      </table>
      <p class="report-note muted">${dcRegisterPrintRows.length} closing statement(s).</p>`;
  return PrintUtils.wrapReportPrintSheet(
    "Day closing register",
    [escapeHtml(periodLabel)],
    body,
    periodLabel
  );
}

async function runDayClosingPrint(bodyHtml, filenameParts) {
  await loadPumpSettings();
  const cssText = await PrintUtils.getReportPrintCssText();
  await PrintUtils.printInIframe({
    title: PrintUtils.buildPrintFilename(...filenameParts),
    bodyHtml,
    cssText,
    bodyClass: "report-print-body",
    containerClass: "report-print-container",
    iframeTitle: "Day closing print",
    imageSelectors: PrintUtils.PRINT_LOGO_IMAGE_SELECTORS,
  });
}

async function printDayClosingStatement() {
  try {
    const bodyHtml = buildDayClosingStatementHtml();
    await runDayClosingPrint(bodyHtml, ["day-closing", dcDom?.dateInput?.value?.trim() || "statement"]);
  } catch (err) {
    AppError.handle(err, { target: dcDom?.errorEl });
  }
}

async function printDayClosingRegister() {
  try {
    const bodyHtml = buildDayClosingRegisterHtml();
    const start = dcRegisterPrintRange?.start || "";
    const end = dcRegisterPrintRange?.end || "";
    await runDayClosingPrint(bodyHtml, ["day-closing-register", start, start !== end ? end : null]);
  } catch (err) {
    AppError.report(err, { context: "printDayClosingRegister" });
    const summaryEl = document.getElementById("dc-register-summary");
    if (summaryEl) summaryEl.textContent = err?.message || "Print failed.";
  }
}
