// @ts-check
/* global requireAuth, applyRoleVisibility, formatCurrency, AppCache, AppError, AppDialog, getLocalDateString, toLocalDateString, escapeHtml, AdminDelete, CacheInvalidation, initPersistedDateInput, savePersistedDate, addDaysToDateString, PumpSettings, loadPumpSettings, formatFuelBadge, formatDisplayDate, PrintUtils, computeDayClosingShort, bindUnsavedDraft, LOOKUP_ROW_LIMIT, fetchAllRows, dcMoney, computeOpenShiftCredit, debounce, initPageSections, bindLiveRefresh, isSettingsPanelActive, formRequestId, clearFormRequestId, shareText, DC_DETAIL_COLUMNS, DC_DETAIL_KINDS, DC_LEGACY_EXPENSE_LABELS, dayClosingBreakdown, dcBreakdownEls, dcDetailsCache, dcDom, dcSettleMapsCache, dcShiftChannelCache, expenseCategoryLabels, getDcDetailElements, isAdmin, renderDayClosingCreditBreakdown */

/**
 * Day closing: expandable Collection / Credit / Expenses detail tables and their caches.
 */

function collapseDayClosingDetails() {
  Object.values(dcBreakdownEls).forEach(({ toggle, panel }) => {
    toggle?.setAttribute("aria-expanded", "false");
    if (panel) {
      panel.hidden = true;
      panel.innerHTML = "";
    }
  });
}

async function refreshDayClosingDetailsState(dateStr) {
  await Promise.all(DC_DETAIL_KINDS.map(async (kind) => {
    const { toggle } = getDcDetailElements(kind);
    if (toggle?.getAttribute("aria-expanded") === "true") {
      dcDetailsCache[kind] = null;
      await loadDayClosingDetail(kind, dateStr);
    }
  }));
}

function clearDayClosingChannelHints() {
  if (dcDom?.nightCashHint) dcDom.nightCashHint.innerHTML = "";
  if (dcDom?.phonePayHint) dcDom.phonePayHint.innerHTML = "";
  if (dcDom?.creditTodayHint) dcDom.creditTodayHint.innerHTML = "";
}

async function loadExpenseCategoryLabels() {
  if (expenseCategoryLabels) return expenseCategoryLabels;
  const { data, error } = await window.supabaseClient
      .from("expense_categories")
      .select("name, label")
      .limit(LOOKUP_ROW_LIMIT);
  if (error) throw error;
  expenseCategoryLabels = Object.fromEntries((data || []).map((row) => [row.name, row.label]));
  return expenseCategoryLabels;
}

function renderDayClosingDetailTable(rows, columns, kind, { sameDayRouted = 0 } = {}) {
  let note = "";
  if (kind === "collection" && sameDayRouted > 0.005) {
    note = `<p class="muted dc-same-day-note">${formatCurrency(sameDayRouted)} same-day settlement → Night cash / Phone pay.</p>`;
  }
  if (!rows.length) {
    if (kind === "collection") {
      return (
        note ||
        '<p class="muted">No prior-debt settlements. <a href="credit.html#settle">Record payment</a></p>'
      );
    }
    if (kind === "credit") {
      return '<p class="muted">No open credit. <a href="credit.html#record">Record sale</a></p>';
    }
    if (kind === "expenses") {
      return '<p class="muted">No expenses. <a href="expenses.html">Add expense</a></p>';
    }
    return '<p class="muted">No entries for this date.</p>';
  }
  const showActions = isAdmin && !dayClosingBreakdown?.certified && (kind === "collection" || kind === "credit");
  // Admin delete buttons only on unlocked days; expenses are deleted from the Expenses page.
  const head = columns.map((col) => `<th>${escapeHtml(col.label)}</th>`).join("")
    + (showActions ? '<th class="table-actions">Actions</th>' : "");
  const body = rows.map((row) => {
    const cells = columns.map((col) => {
      const value = typeof col.format === "function" ? col.format(row) : (row[col.key] ?? "—");
      return `<td>${typeof value === "string" && col.escape !== false ? escapeHtml(String(value)) : value}</td>`;
    }).join("");
    let actions = "";
    if (showActions) {
      if (kind === "collection" && row.id) {
        actions = `<td class="table-actions">${AdminDelete.buttonHtml({
          selector: "dc-delete-payment",
          data: {
            paymentId: row.id,
            amount: String(row.paymentAmount ?? row.amount ?? ""),
            date: row.date || "",
          },
          title: "Delete settlement (admin)",
        })}</td>`;
      } else if (kind === "credit" && row.id && !row.legacy) {
        actions = `<td class="table-actions">${AdminDelete.buttonHtml({
          selector: "dc-delete-credit",
          data: {
            entryId: row.id,
            amount: String(row.entryAmount ?? row.amount ?? ""),
            date: row.date || "",
          },
          title: "Delete credit sale (admin)",
        })}</td>`;
      } else {
        actions = '<td class="table-actions muted">—</td>';
      }
    }
    return `<tr>${cells}${actions}</tr>`;
  }).join("");
  return `${note}<table class="dc-breakdown-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

/**
 * Load credit/payment totals for a date (cached per date).
 * Same-day pool comes from payments flagged same_day_settlement.
 * Client-side mirror of the per-customer split in compute_day_closing_components; only used for
 * detail panels and as a fallback when the RPC omits settle_* totals. Saved figures never use it.
 * Shares one in-flight promise per date so concurrent panels issue a single pair of queries.
 */
async function loadDayCreditSettleMaps(dateStr) {
  if (dcSettleMapsCache.date === dateStr && dcSettleMapsCache.data) {
    return dcSettleMapsCache.data;
  }
  if (dcSettleMapsCache.date === dateStr && dcSettleMapsCache.promise) {
    return dcSettleMapsCache.promise;
  }

  const promise = (async () => {
    const [entriesRes, paysRes] = await Promise.all([
      fetchAllRows(() =>
        window.supabaseClient
          .from("credit_entries")
          .select(
            "id, credit_customer_id, amount, fuel_type, quantity, transaction_date, shift, employee_id, created_at, employees(name), credit_customers(customer_name)"
          )
          .eq("transaction_date", dateStr)
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
      ),
      fetchAllRows(() =>
        window.supabaseClient
          .from("credit_payments")
          .select(
            "id, amount, payment_mode, date, credit_customer_id, created_at, same_day_settlement, credit_customers(customer_name)"
          )
          .eq("date", dateStr)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
      ),
    ]);
    if (entriesRes.error) throw entriesRes.error;
    if (paysRes.error) throw paysRes.error;

    const entries = entriesRes.data || [];
    const payments = paysRes.data || [];
    const byId = new Map();
    let settleCash = 0;
    let settleUpi = 0;

    const ensure = (id) => {
      if (!byId.has(id)) byId.set(id, { creditToday: 0, payToday: 0, sameDay: 0 });
      return byId.get(id);
    };

    for (const row of entries) {
      ensure(row.credit_customer_id).creditToday += Number(row.amount ?? 0);
    }
    for (const row of payments) {
      const amt = Number(row.amount ?? 0);
      const cur = ensure(row.credit_customer_id);
      cur.payToday += amt;
      if (row.same_day_settlement) cur.sameDay += amt;
      // Every Cash/UPI settlement today (same-day or not) is physically in the till; Bank is not.
      const mode = String(row.payment_mode || "Cash").trim().toLowerCase();
      if (mode === "upi") settleUpi += amt;
      else if (mode !== "bank") settleCash += amt;
    }
    // Cap same-day credit netting at today's credit (matches server).
    for (const cur of byId.values()) {
      cur.sameDay = Math.min(cur.sameDay, cur.creditToday);
    }

    const data = { entries, payments, byId, settleCash, settleUpi };
    dcSettleMapsCache = { date: dateStr, data, promise: null };
    return data;
  })();

  dcSettleMapsCache = { date: dateStr, data: null, promise };
  try {
    return await promise;
  } catch (err) {
    if (dcSettleMapsCache.promise === promise) {
      dcSettleMapsCache = { date: null, data: null, promise: null };
    }
    throw err;
  }
}

function invalidateDcSettleMapsCache(dateStr) {
  if (!dateStr || dcSettleMapsCache.date === dateStr) {
    dcSettleMapsCache = { date: null, data: null, promise: null };
  }
}

function invalidateDcShiftChannelCache(dateStr) {
  if (!dateStr || dcShiftChannelCache.date === dateStr) {
    dcShiftChannelCache = { date: null, data: null, promise: null };
  }
}

function invalidateDcCloseCaches(dateStr) {
  invalidateDcSettleMapsCache(dateStr);
  invalidateDcShiftChannelCache(dateStr);
  if (dateStr) {
    dcDetailsCache = { date: dateStr, collection: null, credit: null, expenses: null };
  }
}

async function fetchCollectionDetails(dateStr) {
  const { payments } = await loadDayCreditSettleMaps(dateStr);

  // Explicit flag: same-day settlements are omitted from Collection.
  let sameDayRouted = 0;
  const rows = [];
  for (const row of payments) {
    const amt = Number(row.amount ?? 0);
    if (row.same_day_settlement) {
      sameDayRouted += amt;
      continue;
    }
    if (amt <= 0.005) continue;
    rows.push({
      id: row.id ?? null,
      date: row.date || dateStr,
      customer: row.credit_customers?.customer_name || "—",
      mode: row.payment_mode || "—",
      amount: amt,
      paymentAmount: amt,
    });
  }
  return { rows, sameDayRouted };
}

async function fetchCreditTodayDetails(dateStr) {
  const [{ entries, byId }, legacyRes] = await Promise.all([
    loadDayCreditSettleMaps(dateStr),
    fetchAllRows(() =>
      window.supabaseClient
        .from("credit_customers")
        .select("id, customer_name, amount_due")
        .eq("date", dateStr)
        .gt("amount_due", 0)
        .order("customer_name", { ascending: true })
        .order("id", { ascending: true })
    ),
  ]);
  if (legacyRes.error) throw legacyRes.error;

  const sameDayLeft = new Map();
  for (const [id, c] of byId) sameDayLeft.set(id, c.sameDay);

  // Entries already newest-first; settle newest first (LIFO within the day).
  const entryRows = [];
  for (const row of entries) {
    const cid = row.credit_customer_id;
    const amt = Number(row.amount ?? 0);
    let sameLeft = sameDayLeft.get(cid) || 0;
    const settle = Math.min(amt, sameLeft);
    sameDayLeft.set(cid, sameLeft - settle);
    const remain = amt - settle;
    if (remain <= 0.005) continue;
    const staff = row.employees?.name;
    const shiftLabel = row.shift === "afternoon" ? "Afternoon" : row.shift === "morning" ? "Morning" : "";
    const via = staff ? ` · Shift ${shiftLabel}: ${staff}` : "";
    const qty = Number(row.quantity ?? 0);
    const qtyRemain = amt > 0 && qty > 0 ? (qty * remain) / amt : qty;
    entryRows.push({
      id: row.id ?? null,
      date: row.transaction_date || dateStr,
      customer: (row.credit_customers?.customer_name || "—") + via,
      fuel: row.fuel_type || "—",
      quantity: qtyRemain,
      amount: remain,
      entryAmount: amt,
      legacy: false,
    });
  }

  const legacyCandidates = legacyRes.data || [];
  let legacyRows = [];
  // Legacy credit = credit_customers.amount_due dated today for customers with no credit_entries
  // at all (pre-ledger data). Same-day settlement never nets legacy credit.
  if (legacyCandidates.length) {
    const ids = legacyCandidates.map((row) => row.id);
    const hasEntry = new Set(entries.map((e) => e.credit_customer_id));
    // Also exclude any legacy ids that have entries (even if not in today's entry list)
    const missing = ids.filter((id) => !hasEntry.has(id));
    if (missing.length) {
      const { data: withEntries, error: entryCheckError } = await fetchAllRows(() =>
        window.supabaseClient
          .from("credit_entries")
          .select("id, credit_customer_id")
          .in("credit_customer_id", missing)
          .order("id", { ascending: true })
      );
      if (entryCheckError) throw entryCheckError;
      for (const row of withEntries || []) hasEntry.add(row.credit_customer_id);
    }
    legacyRows = legacyCandidates
      .filter((row) => !hasEntry.has(row.id))
      .map((row) => ({
        customer: row.customer_name || "—",
        fuel: "—",
        quantity: null,
        amount: Number(row.amount_due ?? 0),
        legacy: true,
      }));
  }

  return [...entryRows, ...legacyRows];
}

async function fetchExpensesDetails(dateStr) {
  const [expensesRes, labelMap] = await Promise.all([
    fetchAllRows(() =>
      window.supabaseClient
        .from("expenses")
        .select("id, category, description, amount, shift, employee_id, employees(name)")
        .eq("date", dateStr)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
    ),
    loadExpenseCategoryLabels(),
  ]);
  if (expensesRes.error) throw expensesRes.error;
  const getCategoryLabel = (value) => labelMap[value] || DC_LEGACY_EXPENSE_LABELS[value] || value || "—";
  return (expensesRes.data || []).map((row) => {
    const staff = row.employees?.name;
    const shiftLabel = row.shift === "afternoon" ? "Afternoon" : row.shift === "morning" ? "Morning" : "";
    const via = staff ? ` · Shift ${shiftLabel}: ${staff}` : "";
    return {
      category: getCategoryLabel(row.category),
      description: (row.description || "—") + via,
      amount: Number(row.amount ?? 0),
    };
  });
}

const DC_DETAIL_FETCHERS = {
  collection: fetchCollectionDetails,
  credit: fetchCreditTodayDetails,
  expenses: fetchExpensesDetails,
};

async function loadDayClosingDetail(kind, dateStr) {
  const { panel } = getDcDetailElements(kind);
  if (!panel) return;

  if (dcDetailsCache.date === dateStr && dcDetailsCache[kind]) {
    panel.innerHTML = dcDetailsCache[kind];
    return;
  }

  panel.innerHTML = '<p class="muted">Loading…</p>';
  try {
    const fetched = await DC_DETAIL_FETCHERS[kind](dateStr);
    const rows = Array.isArray(fetched) ? fetched : fetched.rows;
    const sameDayRouted = Array.isArray(fetched) ? 0 : Number(fetched.sameDayRouted || 0);
    let html = renderDayClosingDetailTable(rows, DC_DETAIL_COLUMNS[kind], kind, { sameDayRouted });
    if (kind === "expenses") {
      html = renderExpensesDetailIntro() + html;
    }
    dcDetailsCache.date = dateStr;
    dcDetailsCache[kind] = html;
    panel.innerHTML = html;
  } catch (err) {
    AppError.report(err, { context: `loadDayClosingDetail:${kind}` });
    panel.innerHTML = `<p class="error">${escapeHtml(err?.message || "Failed to load details.")}</p>`;
  }
}

function syncDayClosingCreditHint(breakdown) {
  const b = breakdown || {};
  const hint = dcDom?.creditTodayHint;
  if (!hint) return;

  const shiftGross = dcMoney(b.credit_shift_gross);
  const sameDay = dcMoney(b.same_day_settle);
  const openShift = computeOpenShiftCredit(shiftGross, sameDay, b.credit_shift);

  if (shiftGross <= 0.005 && sameDay <= 0.005 && openShift <= 0.005) {
    hint.innerHTML = "";
    return;
  }

  hint.innerHTML = renderDayClosingCreditBreakdown({
    shiftGross,
    sameDay,
    openShift,
    creditBook: 0,
    creditToday: 0,
    emptyLabel: "No shift credit for this date.",
  });
}

function renderExpensesDetailIntro() {
  const b = dayClosingBreakdown || {};
  const ledger = dcMoney(b.expenses_ledger);
  const shift = dcMoney(b.expenses_shift);
  if (!ledger && !shift) return "";
  return `<p class="muted dc-detail-intro">Expense book ${formatCurrency(ledger)} · Shift ${formatCurrency(shift)}</p>`;
}

async function toggleDayClosingDetail(kind) {
  const dateStr = dcDom?.dateInput?.value?.trim();
  if (!dateStr) return;

  const { toggle, panel } = getDcDetailElements(kind);
  if (!toggle || !panel) return;

  // Ignore re-entrant clicks while a load is in flight for this panel.
  if (toggle.dataset.dcToggleBusy === "1") return;

  const isOpen = toggle.getAttribute("aria-expanded") === "true";
  if (isOpen) {
    toggle.setAttribute("aria-expanded", "false");
    panel.hidden = true;
    return;
  }

  toggle.setAttribute("aria-expanded", "true");
  panel.hidden = false;
  toggle.dataset.dcToggleBusy = "1";
  try {
    await loadDayClosingDetail(kind, dateStr);
  } finally {
    delete toggle.dataset.dcToggleBusy;
  }
}
