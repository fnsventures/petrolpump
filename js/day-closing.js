// @ts-check
/* global requireAuth, applyRoleVisibility, formatCurrency, AppCache, AppError, AppDialog, getLocalDateString, toLocalDateString, escapeHtml, AdminDelete, CacheInvalidation, initPersistedDateInput, savePersistedDate, addDaysToDateString, PumpSettings, loadPumpSettings, formatFuelBadge, formatDisplayDate, PrintUtils, computeDayClosingShort, bindUnsavedDraft, LOOKUP_ROW_LIMIT, fetchAllRows, dcMoney, computeOpenShiftCredit, debounce, initPageSections, bindLiveRefresh, isSettingsPanelActive, formRequestId, clearFormRequestId, shareText, DC_DETAIL_KINDS, DC_EMPTY, DC_LOADING, clearDayClosingChannelHints, collapseDayClosingDetails, dayClosingBreakdown, dcBreakdownEls, dcBreakdownRequestId, dcCloseLoadedDate, dcCommittingDate, dcDetailsCache, dcDom, dcDraft, dcShiftChannelCache, dcStepPendingDate, dcStepTarget, getDayClosingStatementAmounts, initRegisterSection, invalidateDcCloseCaches, invalidateDcSettleMapsCache, isAdmin, isRegisterSectionActive, loadDayClosingDetail, loadDayClosingRegister, loadDayCreditSettleMaps, loadExpenseCategoryLabels, onRegisterSectionShown, printDayClosingStatement, refreshDayClosingDetailsState, setDayClosingCertified, syncDayClosingCertifyPanel, syncDayClosingCreditHint, toggleDayClosingDetail */

// Day closing & short: (Total sale + Collection + Short previous) − (Night cash + Phone pay + Credit + Expenses) = Today's short
// Same-day settlements (checkbox on payment) are excluded from Collection/Credit and entered via Night cash / Phone pay.
//
// Page: day-closing.html, two sections (#close, #register).
//   #close    — load one date's breakdown, type counted Night cash / Phone pay, save, then admin certifies.
//   #register — saved closings for a date range, plus admin night-cash pickup (collect_night_cash).
//
// Server is the source of truth. All left-hand figures (total sale, collection, short previous,
// credit today, expenses) come from compute_day_closing_components via:
//   get_day_closing_breakdown (read), save_day_closing (insert / overwrite + recascade later days),
//   set_day_closing_certified, delete_day_closing (admin, latest uncertified only),
//   delete_credit_payment / delete_credit_entry (admin, from the detail panels),
//   get_night_cash_available, preview_night_cash_collection, collect_night_cash.
// Direct table reads (detail panels / hints / register only, never used for the saved figures):
//   credit_entries, credit_payments, credit_customers (legacy credit), expenses, expense_categories,
//   meter_shift_cash, day_closing, night_cash_collections.
// See docs/DAY_CLOSING.md for the SQL formulas and which migration currently defines each RPC.
//
// Lock states (enforced server-side; the UI only mirrors them):
//   certified            → frozen for everyone, including admin, until revoked.
//   night cash collected → frozen for supervisors; admin may still overwrite.

function cacheDayClosingDom() {
  if (dcDom) return;
  dcDom = {
    dateInput: document.getElementById("day-closing-date"),
    form: document.getElementById("day-closing-form"),
    refreshBtn: document.getElementById("day-closing-refresh"),
    nightCashInput: document.getElementById("dc-night-cash"),
    phonePayInput: document.getElementById("dc-phone-pay"),
    nightCashHint: document.getElementById("dc-night-cash-hint"),
    phonePayHint: document.getElementById("dc-phone-pay-hint"),
    creditTodayHint: document.getElementById("dc-credit-today-hint"),
    remarksInput: document.getElementById("dc-remarks"),
    saveBtn: document.getElementById("day-closing-save"),
    referenceLine: document.getElementById("dc-reference-line"),
    noActivityHint: document.getElementById("dc-no-activity-hint"),
    successEl: document.getElementById("day-closing-success"),
    errorEl: document.getElementById("day-closing-error"),
    alreadySavedEl: document.getElementById("day-closing-already-saved"),
    certifyPanel: document.getElementById("dc-certify-panel"),
    certifyTitle: document.getElementById("dc-certify-title"),
    certifyDetail: document.getElementById("dc-certify-detail"),
    certifyFigures: document.getElementById("dc-certify-figures"),
    certifyAckWrap: document.getElementById("dc-certify-ack-wrap"),
    certifyAck: document.getElementById("dc-certify-ack"),
    certifyBtn: document.getElementById("dc-certify-btn"),
    uncertifyBtn: document.getElementById("dc-uncertify-btn"),
    certifyError: document.getElementById("dc-certify-error"),
    prevDayBtn: document.getElementById("dc-prev-day"),
    nextDayBtn: document.getElementById("dc-next-day"),
    totalSaleEl: document.getElementById("dc-total-sale"),
    collectionEl: document.getElementById("dc-collection"),
    shortPrevEl: document.getElementById("dc-short-previous"),
    subtotalEl: document.getElementById("dc-subtotal"),
    creditTodayEl: document.getElementById("dc-credit-today"),
    expensesTodayEl: document.getElementById("dc-expenses-today"),
    shortTodayEl: document.getElementById("dc-short-today"),
    shortStatusEl: document.getElementById("dc-short-status"),
    shortageAlertEl: document.getElementById("dc-shortage-alert"),
    shortageAlertMessageEl: document.getElementById("dc-shortage-alert-message"),
    resultCardEl: document.getElementById("dc-result-card"),
    registerStart: document.getElementById("dc-register-start"),
    registerEnd: document.getElementById("dc-register-end"),
    registerLoadBtn: document.getElementById("dc-register-load"),
    registerBody: document.getElementById("dc-register-body"),
    registerFoot: document.getElementById("dc-register-foot"),
    registerStatus: document.getElementById("dc-register-status"),
    registerSummary: document.getElementById("dc-register-summary"),
    registerPeriodStats: document.getElementById("dc-register-period-stats"),
    periodPhonePay: document.getElementById("dc-period-phone-pay"),
    periodExpenses: document.getElementById("dc-period-expenses"),
    periodCollection: document.getElementById("dc-period-collection"),
    periodNightCash: document.getElementById("dc-period-night-cash"),
    periodNightCashMeta: document.getElementById("dc-period-night-cash-meta"),
    nccAvailableTotal: document.getElementById("ncc-available-total"),
    nccAvailableDays: document.getElementById("ncc-available-days"),
    nccAvailableRange: document.getElementById("ncc-available-range"),
    nccFromDate: document.getElementById("ncc-from-date"),
    nccToDate: document.getElementById("ncc-to-date"),
    nccPreviewPanel: document.getElementById("ncc-preview-panel"),
    nccCollectBtn: document.getElementById("ncc-collect-btn"),
    nccCollectError: document.getElementById("ncc-collect-error"),
    nccCollectSuccess: document.getElementById("ncc-collect-success"),
    nccPreviewBtn: document.getElementById("ncc-preview-btn"),
    nccPreviewDays: document.getElementById("ncc-preview-days"),
    nccPreviewTotal: document.getElementById("ncc-preview-total"),
    nccPreviewRange: document.getElementById("ncc-preview-range"),
    nccPreviewWarnings: document.getElementById("ncc-preview-warnings"),
    nccPreviewBody: document.getElementById("ncc-preview-body"),
    nccRemarks: document.getElementById("ncc-remarks"),
    nccRegisterBody: document.getElementById("ncc-register-body"),
  };
  document.querySelectorAll(".dc-breakdown-group").forEach((node) => {
    const group = /** @type {HTMLElement} */ (node);
    const kind = group.dataset.breakdown;
    if (kind) {
      dcBreakdownEls[kind] = {
        toggle: group.querySelector(".dc-breakdown-toggle"),
        panel: group.querySelector(".dc-breakdown-details"),
      };
    }
  });
}

function getDcDetailElements(kind) {
  return dcBreakdownEls[kind] || { toggle: null, panel: null };
}

/** Mirror today's short and the draft state into the phone save bar. */
function syncDayClosingStickyBar() {
  if (!dcDom?.shortTodayEl) return;
  const loading = dcDom.shortTodayEl.textContent === DC_LOADING;
  dcDom.form?.classList.toggle("dc-loading", loading);
  const sticky = document.getElementById("dc-sticky-short");
  if (sticky) {
    sticky.textContent = loading ? DC_EMPTY : dcDom.shortTodayEl.textContent;
    sticky.className = dcDom.shortTodayEl.className;
  }
  document.getElementById("dc-unsaved-chip")?.classList.toggle("hidden", !dcDraft?.isDirty());
}

function updateShortDisplay(shortToday) {
  if (!dcDom?.shortTodayEl) return;
  const amount = Number(shortToday);
  const formatted = formatCurrency(amount);
  dcDom.shortTodayEl.textContent = formatted;

  const card = dcDom.resultCardEl;
  const statusEl = dcDom.shortStatusEl;
  const shortage = PumpSettings.isDayClosingShortage(amount);
  const surplus = PumpSettings.isDayClosingSurplus(amount);
  const threshold = PumpSettings.getAlertThresholds().dayClosingShortage;

  card?.classList.remove("dc-short--shortage", "dc-short--balanced", "dc-short--surplus");
  dcDom.shortTodayEl.classList.remove("dc-short--shortage", "stat-positive", "stat-negative");

  if (shortage) {
    card?.classList.add("dc-short--shortage");
    dcDom.shortTodayEl.classList.add("dc-short--shortage");
    const missing = dayClosingReadinessMissing(dayClosingBreakdown);
    if (statusEl) {
      statusEl.textContent = missing
        ? `${missing} missing — short is not final`
        : "Still unaccounted — check night cash & PhonePe totals";
    }
  } else if (surplus) {
    card?.classList.add("dc-short--surplus");
    dcDom.shortTodayEl.classList.add("stat-negative");
    const missing = dayClosingReadinessMissing(dayClosingBreakdown);
    if (statusEl) {
      statusEl.textContent = missing
        ? `${missing} missing — enter readings before closing`
        : formatCurrency(Math.abs(amount)) + " over-accounted";
    }
  } else {
    card?.classList.add("dc-short--balanced");
    dcDom.shortTodayEl.classList.add("stat-positive");
    if (statusEl) statusEl.textContent = "Balanced — all money accounted for";
  }

  const alertEl = dcDom.shortageAlertEl;
  const alertMsgEl = dcDom.shortageAlertMessageEl;
  if (alertEl && alertMsgEl) {
    if (shortage && PumpSettings.getAlertThresholds().shortageAlert) {
      alertEl.classList.remove("hidden");
      alertMsgEl.textContent =
        threshold > 0
          ? `Short of ${formatted} exceeds your alert threshold (${formatCurrency(threshold)}). Check night cash & PhonePe totals.`
          : `Short of ${formatted} is still unaccounted. Check night cash & PhonePe totals.`;
    } else {
      alertEl.classList.add("hidden");
      alertMsgEl.textContent = "";
    }
  }
  syncDayClosingStickyBar();
}

function setBreakdownAmounts(text) {
  if (!dcDom) return;
  dcDom.totalSaleEl && (dcDom.totalSaleEl.textContent = text);
  dcDom.collectionEl && (dcDom.collectionEl.textContent = text);
  dcDom.shortPrevEl && (dcDom.shortPrevEl.textContent = text);
  dcDom.subtotalEl && (dcDom.subtotalEl.textContent = text);
  dcDom.creditTodayEl && (dcDom.creditTodayEl.textContent = text);
  dcDom.expensesTodayEl && (dcDom.expensesTodayEl.textContent = text);
  dcDom.shortTodayEl && (dcDom.shortTodayEl.textContent = text);
  syncDayClosingStickyBar();
  if (text === DC_LOADING || text === DC_EMPTY) {
    dcDom.shortStatusEl && (dcDom.shortStatusEl.textContent = "");
    dcDom.resultCardEl?.classList.remove("dc-short--shortage", "dc-short--balanced", "dc-short--surplus");
    dcDom.shortTodayEl?.classList.remove("dc-short--shortage", "stat-positive", "stat-negative");
    dcDom.shortageAlertEl?.classList.add("hidden");
    if (dcDom.shortageAlertMessageEl) dcDom.shortageAlertMessageEl.textContent = "";
  }
}

/**
 * Write a calendar day onto the date input.
 * Switching through text clears the browser's weekday segment, which otherwise
 * rejects the write or steps a week while a certified day has that field focused.
 */
function commitDayClosingDateInput(yyyyMmDd) {
  const input = dcDom?.dateInput;
  if (!input || !yyyyMmDd || dcCommittingDate) return;
  dcCommittingDate = true;
  try {
    input.blur();
    input.type = "text";
    input.value = yyyyMmDd;
    input.type = "date";
    input.step = "1";
    if (input.value !== yyyyMmDd) input.value = yyyyMmDd;
  } finally {
    dcCommittingDate = false;
  }
}

/**
 * Fetch get_day_closing_breakdown for a date and render it.
 * dcBreakdownRequestId guards against out-of-order responses: only the latest request may
 * write state, so rapid date changes never show a stale day's figures.
 */
async function loadDayClosingBreakdown(dateStr, { preserveSuccess = false, quiet = false } = {}) {
  if (!dateStr || !dcDom?.dateInput) return;

  if (dcDom.dateInput.value !== dateStr) commitDayClosingDateInput(dateStr);
  syncDayClosingDateStepper(dateStr);
  if (dcCloseLoadedDate && dcCloseLoadedDate !== dateStr) {
    collapseDayClosingDetails();
    if (dcDom.certifyAck) dcDom.certifyAck.checked = false;
  }
  dcCloseLoadedDate = dateStr;
  invalidateDcCloseCaches(dateStr);
  dcDraft?.pause();

  const requestId = ++dcBreakdownRequestId;

  if (!quiet) {
    if (!preserveSuccess) dcDom.successEl?.classList.add("hidden");
    dcDom.errorEl?.classList.add("hidden");
    setBreakdownAmounts(DC_LOADING);
    clearDayClosingChannelHints();
    syncDayClosingSteps(null);
  } else {
    dcDom.errorEl?.classList.add("hidden");
  }

  try {
    const { data, error } = await window.supabaseClient.rpc("get_day_closing_breakdown", { p_date: dateStr });
    if (requestId !== dcBreakdownRequestId) return;
    if (error) throw error;
    dayClosingBreakdown = data;
  } catch (err) {
    if (requestId !== dcBreakdownRequestId) return;
    AppError.report(err, { context: "loadDayClosingBreakdown" });
    dayClosingBreakdown = null;
    dcDraft?.resume();
    setBreakdownAmounts(DC_EMPTY);
    syncDayClosingCertifyPanel(null);
    // Hide the previous day's step strip / readiness warning (links would point at that day).
    syncDayClosingSteps(null);
    if (dcDom.errorEl) {
      dcDom.errorEl.textContent = err?.message || "Failed to load day closing breakdown.";
      dcDom.errorEl.classList.remove("hidden");
    }
    return;
  }

  if (requestId !== dcBreakdownRequestId) return;

  let b = dayClosingBreakdown || {};
  try {
    b = await enrichDayClosingSettleSuggestions(b, dateStr);
    dayClosingBreakdown = b;
  } catch (err) {
    AppError.report(err, { context: "enrichDayClosingSettleSuggestions" });
  }
  if (requestId !== dcBreakdownRequestId) return;

  applyDayClosingBreakdownUi(b, { preserveSuccess });
  settleDayClosingDraft();

  await refreshDayClosingDetailsState(dateStr).catch((err) => {
    AppError.report(err, { context: "refreshDayClosingDetailsState" });
  });
}

function applyDayClosingBreakdownUi(b, { preserveSuccess = false } = {}) {
  const totalSale = Number(b.total_sale ?? 0);
  const collection = Number(b.collection ?? 0);
  const shortPrevious = Number(b.short_previous ?? 0);
  const creditToday = Number(b.credit_today ?? 0);
  const expensesToday = Number(b.expenses_today ?? 0);
  const subtotal = totalSale + collection + shortPrevious;

  if (dcDom.totalSaleEl) dcDom.totalSaleEl.textContent = formatCurrency(totalSale);
  if (dcDom.collectionEl) dcDom.collectionEl.textContent = formatCurrency(collection);
  if (dcDom.shortPrevEl) dcDom.shortPrevEl.textContent = formatCurrency(shortPrevious);
  if (dcDom.subtotalEl) dcDom.subtotalEl.textContent = formatCurrency(subtotal);
  if (dcDom.creditTodayEl) dcDom.creditTodayEl.textContent = formatCurrency(creditToday);
  if (dcDom.expensesTodayEl) dcDom.expensesTodayEl.textContent = formatCurrency(expensesToday);

  // can_overwrite comes from the RPC (false when certified, or when collected and not admin).
  const canOverwrite = canOverwriteDayClosing(b);
  const alreadySaved = !!b.already_saved;
  const certified = !!b.certified;
  const editable = !certified && (!alreadySaved || canOverwrite);

  dcDom.form?.classList.toggle("dc-form-locked", certified);
  document.querySelectorAll("[data-dc-input-badge]").forEach((badge) => {
    badge.textContent = certified ? "Locked" : "Enter";
  });

  // Never prefill suggestions — user must type counted amounts. Only restore saved values.
  if (alreadySaved) {
    setDayClosingMoneyInput(dcDom.nightCashInput, b.saved_night_cash ?? b.night_cash);
    setDayClosingMoneyInput(dcDom.phonePayInput, b.saved_phone_pay ?? b.phone_pay);
  } else {
    setDayClosingMoneyInput(dcDom.nightCashInput, "");
    setDayClosingMoneyInput(dcDom.phonePayInput, "");
  }
  syncDayClosingShiftCashHints(b);
  syncDayClosingCreditHint(b);
  syncDayClosingSteps(b);
  syncDayClosingSaveButton(dcDom.saveBtn);
  syncDayClosingAlreadySavedNotice(b);
  syncDayClosingCertifyPanel(b);

  if (dcDom.referenceLine) {
    if (b.closing_reference) {
      dcDom.referenceLine.textContent = "Reference: " + b.closing_reference + (b.remarks ? " · " + b.remarks : "");
      dcDom.referenceLine.classList.remove("hidden");
    } else {
      dcDom.referenceLine.classList.add("hidden");
    }
  }
  if (dcDom.remarksInput) {
    dcDom.remarksInput.value = b.remarks ?? "";
    dcDom.remarksInput.disabled = !editable;
  }
  if (dcDom.nightCashInput) dcDom.nightCashInput.disabled = !editable;
  if (dcDom.phonePayInput) dcDom.phonePayInput.disabled = !editable;
  if (dcDom.noActivityHint) {
    const hasActivity = totalSale || collection || shortPrevious || creditToday || expensesToday;
    dcDom.noActivityHint.classList.toggle("hidden", hasActivity || alreadySaved);
  }
  if (!preserveSuccess) dcDom.successEl?.classList.add("hidden");

  // Locked days show the stored short; editable days recompute live from the typed inputs.
  if (!editable && alreadySaved && b.short_today != null) {
    updateShortDisplay(Number(b.short_today));
  } else {
    updateDayClosingShortLive();
  }
}

function captureDayClosingDraft() {
  const fields = [dcDom?.nightCashInput, dcDom?.phonePayInput, dcDom?.remarksInput];
  if (fields.some((el) => !el || el.disabled)) return null;
  return {
    night_cash: dcDom.nightCashInput.value,
    phone_pay: dcDom.phonePayInput.value,
    remarks: dcDom.remarksInput.value,
  };
}

function restoreDayClosingDraft(fields) {
  if (!fields || captureDayClosingDraft() == null) return false;
  dcDom.nightCashInput.value = sanitizeDayClosingMoneyTyping(fields.night_cash);
  dcDom.phonePayInput.value = sanitizeDayClosingMoneyTyping(fields.phone_pay);
  dcDom.remarksInput.value = String(fields.remarks ?? "");
  return true;
}

function bindDayClosingDraft() {
  if (dcDraft || !dcDom?.form || typeof bindUnsavedDraft !== "function") return;
  dcDraft = bindUnsavedDraft({
    key: () => (dcCloseLoadedDate && !dcStepPendingDate ? `day-closing.${dcCloseLoadedDate}` : null),
    root: dcDom.form,
    capture: captureDayClosingDraft,
    restore: restoreDayClosingDraft,
    skipTarget: () => Boolean(dcStepPendingDate),
  });
}

/** After the breakdown fills the inputs: they become the saved state, then any local draft goes on top. */
function settleDayClosingDraft() {
  if (!dcDraft) return;
  dcDraft.resume();
  dcDraft.adoptServerState();
  const restored = dcDraft.restore();
  syncDayClosingStickyBar();
  if (!restored) return;
  updateDayClosingShortLive();
  syncDayClosingCertifyPanel(dayClosingBreakdown, { clearError: false });
  AppError.showToast("Restored unsaved day closing entries from this device.", "info");
}

/** Readings not yet entered for the loaded day, e.g. "diesel meters, afternoon shift" ("" when complete or unknown). */
function dayClosingReadinessMissing(breakdown) {
  const r = breakdown?.readiness;
  if (!r || r.complete) return "";
  const missing = [];
  if (!r.petrol) missing.push("Petrol (MS) meters");
  if (!r.diesel) missing.push("Diesel (HSD) meters");
  if (!r.shift_morning) missing.push("morning shift");
  if (!r.shift_afternoon) missing.push("afternoon shift");
  return missing.join(", ");
}

/** Meters → Credit → Expenses → Closing strip, plus a warning when readings (not money) are missing. */
function syncDayClosingSteps(b) {
  const strip = document.getElementById("dc-steps");
  const warn = document.getElementById("dc-readiness-warning");
  const r = b?.readiness;
  if (!strip) return;
  strip.classList.toggle("hidden", !b);
  const steps = {
    meters: r ? (r.complete ? "done" : "todo") : "unknown",
    credit: Number(b?.credit_today ?? 0) > 0 ? "done" : "none",
    expenses: Number(b?.expenses_today ?? 0) > 0 ? "done" : "none",
    closing: b?.certified ? "done" : b?.already_saved ? "done" : "todo",
  };
  const labels = { done: "Done", todo: "To do", none: "None yet", unknown: "" };
  // Step links open that page filtered to the loaded day.
  const day = dcCloseLoadedDate || dcDom?.dateInput?.value || "";
  const q = /^\d{4}-\d{2}-\d{2}$/.test(day) ? `?date=${encodeURIComponent(day)}` : "";
  const hrefs = {
    meters: `meter-reading.html${q}#shift-readings`,
    credit: `credit.html${q}#overview`,
    expenses: `expenses.html${q}#history`,
  };
  for (const [key, state] of Object.entries(steps)) {
    const li = strip.querySelector(`[data-dc-step="${key}"]`);
    if (!li) continue;
    const link = li.querySelector("a");
    if (link && hrefs[key]) link.setAttribute("href", hrefs[key]);
    li.className = `dc-step dc-step--${state}`;
    const stateEl = li.querySelector(".dc-step-state");
    if (stateEl) stateEl.textContent = key === "closing" && b?.certified ? "Certified" : labels[state];
  }
  const missing = dayClosingReadinessMissing(b);
  if (warn) {
    warn.textContent = missing
      ? `Readings missing: ${missing}. Total sale is incomplete, so the short below is not final.`
      : "";
    warn.classList.toggle("hidden", !missing || Boolean(b?.certified));
  }
}

function canOverwriteDayClosing(breakdown) {
  if (breakdown?.certified) return false;
  return !!breakdown?.can_overwrite;
}

function dayClosingHasUnsavedEdits(breakdown) {
  if (!breakdown?.already_saved || breakdown.certified) return false;
  const savedNight = dcMoney(breakdown.saved_night_cash ?? breakdown.night_cash);
  const savedPhone = dcMoney(breakdown.saved_phone_pay ?? breakdown.phone_pay);
  const savedRemarks = String(breakdown.remarks ?? "").trim();
  const night = parseDayClosingMoneyInput(dcDom?.nightCashInput);
  const phone = parseDayClosingMoneyInput(dcDom?.phonePayInput);
  const remarks = dcDom?.remarksInput?.value?.trim() || "";
  return night !== savedNight || phone !== savedPhone || remarks !== savedRemarks;
}

function setDayClosingMoneyInput(el, value) {
  if (!el) return;
  if (value === "" || value == null) {
    el.value = "";
    return;
  }
  const n = Number(value);
  el.value = Number.isFinite(n) ? String(n) : "";
}

/** Keep only digits and at most one decimal point (typed money amounts). */
function sanitizeDayClosingMoneyTyping(raw) {
  const s = String(raw ?? "").replace(/[^\d.]/g, "");
  const dot = s.indexOf(".");
  if (dot === -1) return s;
  return s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, "");
}

function parseDayClosingMoneyInput(el) {
  const raw = el?.value?.trim() ?? "";
  if (!raw) return 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Ensure night cash / phone pay suggestions = shift till + Cash/UPI settlements.
 * Uses RPC settle_* when present; otherwise one shared payments fetch via settle maps cache.
 * When already saved, night_cash / phone_pay always reflect registered amounts (not suggestions).
 */
async function enrichDayClosingSettleSuggestions(breakdown, dateStr) {
  const b = { ...(breakdown || {}) };

  const needsSettleMaps = b.settle_cash_total == null || b.settle_upi_total == null;
  const hasRpcShiftSplit =
    b.shift_morning_cash != null ||
    b.shift_afternoon_cash != null ||
    b.shift_morning_phone != null ||
    b.shift_afternoon_phone != null;

  const [maps, shiftSplitFromFetch] = await Promise.all([
    needsSettleMaps ? loadDayCreditSettleMaps(dateStr) : null,
    hasRpcShiftSplit ? null : loadDayClosingShiftChannelTotals(dateStr).catch((err) => {
      AppError.report(err, { context: "loadDayClosingShiftChannelTotals" });
      return null;
    }),
  ]);

  let settleCash = b.settle_cash_total;
  let settleUpi = b.settle_upi_total;
  if (needsSettleMaps && maps) {
    settleCash = maps.settleCash;
    settleUpi = maps.settleUpi;
  }
  settleCash = dcMoney(settleCash);
  settleUpi = dcMoney(settleUpi);

  // Split settlements into prior-debt (Collection) and same-day parts for the hint display;
  // the parts sum back to settle_*, so suggested = shift till + all Cash/UPI settlements (as server).
  const sameCash = dcMoney(b.same_day_settle_cash);
  const sameUpi = dcMoney(b.same_day_settle_upi);
  const collectionCash = dcMoney(b.collection_cash_total ?? settleCash - sameCash);
  const collectionUpi = dcMoney(b.collection_upi_total ?? settleUpi - sameUpi);

  let shiftSplit = {
    morningCash: dcMoney(b.shift_morning_cash),
    afternoonCash: dcMoney(b.shift_afternoon_cash),
    morningPhone: dcMoney(b.shift_morning_phone),
    afternoonPhone: dcMoney(b.shift_afternoon_phone),
  };
  if (!hasRpcShiftSplit && shiftSplitFromFetch) {
    shiftSplit = shiftSplitFromFetch;
  }

  b.settle_cash_total = settleCash;
  b.settle_upi_total = settleUpi;
  b.collection_cash_total = collectionCash;
  b.collection_upi_total = collectionUpi;
  b.shift_morning_cash = shiftSplit.morningCash;
  b.shift_afternoon_cash = shiftSplit.afternoonCash;
  b.shift_morning_phone = shiftSplit.morningPhone;
  b.shift_afternoon_phone = shiftSplit.afternoonPhone;
  b.suggested_night_cash =
    shiftSplit.morningCash + shiftSplit.afternoonCash + collectionCash + sameCash;
  b.suggested_phone_pay =
    shiftSplit.morningPhone + shiftSplit.afternoonPhone + collectionUpi + sameUpi;

  if (b.already_saved) {
    // Prefer saved_* from RPC; fall back to night_cash/phone_pay only when saved_* missing.
    b.saved_night_cash = dcMoney(b.saved_night_cash ?? b.night_cash);
    b.saved_phone_pay = dcMoney(b.saved_phone_pay ?? b.phone_pay);
    b.night_cash = b.saved_night_cash;
    b.phone_pay = b.saved_phone_pay;
  }
  return b;
}

/** Shift till cash / phone pay split by morning and afternoon (cached per date). */
async function loadDayClosingShiftChannelTotals(dateStr) {
  if (dcShiftChannelCache.date === dateStr && dcShiftChannelCache.data) {
    return dcShiftChannelCache.data;
  }
  if (dcShiftChannelCache.date === dateStr && dcShiftChannelCache.promise) {
    return dcShiftChannelCache.promise;
  }

  const promise = (async () => {
    const { data, error } = await fetchAllRows(() =>
      window.supabaseClient
        .from("meter_shift_cash")
        .select("shift, cash_collected, phone_pay")
        .eq("reading_date", dateStr)
        .order("shift", { ascending: true })
    );
    if (error) throw error;

    const out = {
      morningCash: 0,
      afternoonCash: 0,
      morningPhone: 0,
      afternoonPhone: 0,
    };
    for (const row of data || []) {
      const cash = dcMoney(row.cash_collected);
      const phone = dcMoney(row.phone_pay);
      if (row.shift === "morning") {
        out.morningCash += cash;
        out.morningPhone += phone;
      } else if (row.shift === "afternoon") {
        out.afternoonCash += cash;
        out.afternoonPhone += phone;
      }
    }
    dcShiftChannelCache = { date: dateStr, data: out, promise: null };
    return out;
  })();

  dcShiftChannelCache = { date: dateStr, data: null, promise };
  return promise;
}

function dcShiftChannelLabels() {
  const cfg = typeof PumpSettings?.getShiftConfig === "function" ? PumpSettings.getShiftConfig() : {};
  return {
    morning: cfg.morningName || "Morning shift",
    afternoon: cfg.afternoonName || "Afternoon shift",
  };
}

/**
 * Credit today breakdown: shift credit − same day settlement = open credit.
 */
function renderDayClosingCreditBreakdown({
  shiftGross,
  sameDay,
  openShift,
  creditBook,
  creditToday,
  emptyLabel,
}) {
  const gross = dcMoney(shiftGross);
  const same = dcMoney(sameDay);
  const shiftOpen = computeOpenShiftCredit(gross, same, openShift);
  const book = dcMoney(creditBook);
  const total = dcMoney(creditToday);
  const hasParts = gross > 0.005 || same > 0.005 || book > 0.005;

  if (!hasParts && total <= 0.005) {
    return `<p class="dc-channel-empty muted">${escapeHtml(emptyLabel)}</p>`;
  }

  const lines = [];
  if (gross > 0.005) {
    lines.push(
      `<div class="dc-channel-line">
        <span class="dc-channel-line-label">Shift credit</span>
        <span>${formatCurrency(gross)}</span>
      </div>`
    );
  }
  if (same > 0.005) {
    lines.push(
      `<div class="dc-channel-line dc-channel-line--part">
        <span class="dc-channel-line-label" title="Credit sales paid on the same day. Counted in Night cash or Phone pay, not Collection."><span class="dc-channel-op" aria-hidden="true">−</span> Paid on the sale day</span>
        <span>${formatCurrency(same)}</span>
      </div>`
    );
  }
  if (gross > 0.005 || same > 0.005) {
    lines.push(
      `<div class="dc-channel-line dc-channel-line--total">
        <span class="dc-channel-line-label"><span class="dc-channel-op" aria-hidden="true">=</span> Open credit</span>
        <span>${formatCurrency(shiftOpen)}</span>
      </div>`
    );
  }
  if (book > 0.005) {
    lines.push(
      `<div class="dc-channel-line dc-channel-line--part">
        <span class="dc-channel-line-label"><span class="dc-channel-op" aria-hidden="true">+</span> Credit book</span>
        <span>${formatCurrency(book)}</span>
      </div>`,
      `<div class="dc-channel-line dc-channel-line--total">
        <span class="dc-channel-line-label"><span class="dc-channel-op" aria-hidden="true">=</span> Credit today</span>
        <span>${formatCurrency(total)}</span>
      </div>`
    );
  } else if (total > 0.005 && shiftOpen <= 0.005) {
    lines.push(
      `<div class="dc-channel-line dc-channel-line--total">
        <span class="dc-channel-line-label"><span class="dc-channel-op" aria-hidden="true">=</span> Open credit</span>
        <span>${formatCurrency(total)}</span>
      </div>`
    );
  }

  return `<div class="dc-channel-formula dc-channel-formula--detail">${lines.join("")}</div>`;
}

function renderDayClosingChannelBreakdown({
  morningShift,
  afternoonShift,
  collection,
  sameDay,
  suggested,
  morningLabel,
  afternoonLabel,
  emptyLabel,
}) {
  const morning = dcMoney(morningShift);
  const afternoon = dcMoney(afternoonShift);
  const coll = dcMoney(collection);
  const same = dcMoney(sameDay);
  const total = dcMoney(suggested);

  const rows = [
    { label: morningLabel, amount: morning },
    { label: afternoonLabel, amount: afternoon },
    { label: "Collection", amount: coll },
    { label: "Paid on the sale day", amount: same },
  ].filter((row) => row.amount > 0.005);

  if (!rows.length && total <= 0.005) {
    return `<p class="dc-channel-empty muted">${escapeHtml(emptyLabel)}</p>`;
  }

  if (!rows.length) {
    return `<p class="dc-channel-summary-line muted">Suggested amount ${formatCurrency(total)}</p>`;
  }

  const partLines = rows.map((row, index) => {
    const op = index === 0 ? "" : "+";
    return `<div class="dc-channel-line${index > 0 ? " dc-channel-line--part" : ""}">
      <span class="dc-channel-line-label">${op ? `<span class="dc-channel-op" aria-hidden="true">${op}</span> ` : ""}${escapeHtml(row.label)}</span>
      <span>${formatCurrency(row.amount)}</span>
    </div>`;
  });

  return `<details class="dc-channel-details">
    <summary class="dc-channel-summary">
      <span class="dc-channel-summary-label">Suggested amount</span>
      <span class="dc-channel-summary-amount">${formatCurrency(total)}</span>
    </summary>
    <div class="dc-channel-formula">${partLines.join("")}</div>
  </details>`;
}

function syncDayClosingShiftCashHints(breakdown) {
  const b = breakdown || {};
  const morningCash = dcMoney(b.shift_morning_cash);
  const afternoonCash = dcMoney(b.shift_afternoon_cash);
  const morningPhone = dcMoney(b.shift_morning_phone);
  const afternoonPhone = dcMoney(b.shift_afternoon_phone);
  const settleCash = dcMoney(b.settle_cash_total);
  const settleUpi = dcMoney(b.settle_upi_total);
  const sameCash = dcMoney(b.same_day_settle_cash);
  const sameUpi = dcMoney(b.same_day_settle_upi);
  const sameBank = dcMoney(b.same_day_settle_bank);
  const collectionCash = dcMoney(b.collection_cash_total ?? settleCash - sameCash);
  const collectionUpi = dcMoney(b.collection_upi_total ?? settleUpi - sameUpi);
  const suggestedCash = dcMoney(b.suggested_night_cash ?? morningCash + afternoonCash + collectionCash + sameCash);
  const suggestedPhone = dcMoney(
    b.suggested_phone_pay ?? morningPhone + afternoonPhone + collectionUpi + sameUpi
  );
  const labels = dcShiftChannelLabels();

  const cashHint = dcDom?.nightCashHint;
  if (cashHint) {
    let html = renderDayClosingChannelBreakdown({
      morningShift: morningCash,
      afternoonShift: afternoonCash,
      collection: collectionCash,
      sameDay: sameCash,
      suggested: suggestedCash,
      morningLabel: labels.morning,
      afternoonLabel: labels.afternoon,
      emptyLabel: "No shift cash or cash settlements for this date.",
    });
    if (suggestedCash > 0.005 && sameBank > 0.005) {
      html += `<p class="dc-channel-note muted">Bank ${formatCurrency(sameBank)} not included in night cash</p>`;
    }
    cashHint.innerHTML = html;
  }

  const phoneHint = dcDom?.phonePayHint;
  if (phoneHint) {
    phoneHint.innerHTML = renderDayClosingChannelBreakdown({
      morningShift: morningPhone,
      afternoonShift: afternoonPhone,
      collection: collectionUpi,
      sameDay: sameUpi,
      suggested: suggestedPhone,
      morningLabel: labels.morning,
      afternoonLabel: labels.afternoon,
      emptyLabel: "No shift PhonePe/UPI or UPI settlements for this date.",
    });
  }
}

function syncDayClosingSaveButton(btn) {
  if (!btn) return;
  const alreadySaved = !!dayClosingBreakdown?.already_saved;
  const certified = !!dayClosingBreakdown?.certified;
  const canOverwrite = canOverwriteDayClosing(dayClosingBreakdown);
  btn.classList.toggle("hidden", certified);
  btn.disabled = certified || (alreadySaved && !canOverwrite);
  btn.textContent = canOverwrite ? "Save changes" : "Save day closing";
}

function syncDayClosingAlreadySavedNotice(breakdown) {
  const el = dcDom?.alreadySavedEl;
  if (!el) return;
  if (!breakdown?.already_saved) {
    el.classList.add("hidden");
    return;
  }
  // Certification copy lives in the certify panel; this notice is only for night-cash lock.
  if (!breakdown.night_cash_collected) {
    el.classList.add("hidden");
    return;
  }
  const canOverwrite = canOverwriteDayClosing(breakdown);
  const ref = breakdown.night_cash_collection_reference || "collection";
  el.textContent = canOverwrite
    ? "Night cash collected. As admin you can still update values and save again."
    : `Night cash collected (${ref}). Locked for supervisors — only an admin can modify this day closing.`;
  el.classList.remove("hidden");
}

function updateDayClosingShortLive() {
  if (!dayClosingBreakdown || !dcDom) return;

  const totalSale = Number(dayClosingBreakdown.total_sale ?? 0);
  const collection = Number(dayClosingBreakdown.collection ?? 0);
  const shortPrevious = Number(dayClosingBreakdown.short_previous ?? 0);
  const creditToday = Number(dayClosingBreakdown.credit_today ?? 0);
  const expensesToday = Number(dayClosingBreakdown.expenses_today ?? 0);
  const nightCash = parseDayClosingMoneyInput(dcDom.nightCashInput);
  const phonePay = parseDayClosingMoneyInput(dcDom.phonePayInput);

  updateShortDisplay(
    computeDayClosingShort({
      totalSale,
      collection,
      shortPrevious,
      nightCash,
      phonePay,
      creditToday,
      expensesToday,
    })
  );
}

/** Typed night cash / phone pay / remarks not yet saved for the loaded date. */
function dayClosingHasPendingInput(breakdown) {
  if (dcStepPendingDate || breakdown?.certified) return false;
  if (breakdown?.already_saved) return dayClosingHasUnsavedEdits(breakdown);
  return [dcDom?.nightCashInput, dcDom?.phonePayInput, dcDom?.remarksInput].some((el) => el?.value?.trim());
}

function syncDayClosingDateStepper(dateStr) {
  const nextBtn = dcDom?.nextDayBtn;
  if (!nextBtn) return;
  const atToday = !!dateStr && dateStr >= getLocalDateString();
  nextBtn.disabled = atToday;
  nextBtn.title = atToday ? "Already at today" : "Next day";
}

// Rapid Prev/Next clicks only fetch the day the user settles on.
const loadSteppedDayClosingDate = debounce(async (dateStr) => {
  dcStepPendingDate = null;
  const url = new URL(window.location.href);
  if (url.searchParams.has("date")) {
    url.searchParams.set("date", dateStr);
    history.replaceState(history.state, "", url);
  }
  try {
    await openCloseDayForDate(dateStr);
  } catch (err) {
    AppError.report(err, { context: "stepDayClosingDate", dateStr });
  } finally {
    const finished = dateStr;
    // Keep ignoring date-input reverts until after this load, including the event
    // Chrome fires on the next frame.
    setTimeout(() => {
      if (dcStepTarget === finished) dcStepTarget = null;
    }, 400);
    syncDayClosingSaveButton(dcDom?.saveBtn);
  }
}, 250);

function dayClosingDateChangeIsStepping() {
  return dcCommittingDate || !!dcStepTarget;
}

async function stepDayClosingDate(days) {
  const input = dcDom?.dateInput;
  if (!input) return;
  const current = input.value?.trim() || getLocalDateString();
  const today = getLocalDateString();
  // Always one calendar day. A focused weekday segment on the date input steps a week.
  const delta = Number(days) < 0 ? -1 : 1;
  let target = addDaysToDateString(current, delta);
  if (target > today) target = today;
  if (target === current) return;
  if (
    dayClosingHasPendingInput(dayClosingBreakdown) &&
    !(await AppDialog.confirm("You have unsaved day closing entries for this date. Discard them and switch day?", {
      title: "Discard changes",
      confirmLabel: "Discard",
      danger: true,
    }))
  ) {
    return;
  }
  dcDraft?.markClean();
  syncDayClosingStickyBar();
  // Show the new date immediately; drop any in-flight load for an intermediate day.
  // Hold the target so a certified day's focused weekday segment cannot revert the input
  // and cancel this navigation.
  dcStepTarget = target;
  dcStepPendingDate = target;
  dcBreakdownRequestId++;
  commitDayClosingDateInput(target);
  syncDayClosingDateStepper(target);
  setBreakdownAmounts(DC_LOADING);
  [dcDom.nightCashInput, dcDom.phonePayInput, dcDom.remarksInput].forEach((el) => {
    if (el) el.value = "";
  });
  if (dcDom.saveBtn) dcDom.saveBtn.disabled = true;
  syncDayClosingCertifyPanel(null);
  loadSteppedDayClosingDate(target);
}

function openCloseDayForDate(dateStr) {
  if (!dateStr || !dcDom?.dateInput) return;
  savePersistedDate("day_closing_close", dateStr);
  if (location.hash !== "#close") location.hash = "close";
  if (dcDom.dateInput.value !== dateStr) commitDayClosingDateInput(dateStr);
  return loadDayClosingBreakdown(dateStr);
}

async function initializeDayClosing() {
  cacheDayClosingDom();
  const { dateInput, form, refreshBtn, nightCashInput, phonePayInput } = dcDom;
  if (!dateInput || !form) return;

  const todayStr = getLocalDateString();
  dateInput.step = "1";
  const dateStr = initPersistedDateInput(dateInput, "day_closing_close", {
    urlParam: "date",
    fallback: todayStr,
    onChange: (value) => {
      if (dayClosingDateChangeIsStepping()) {
        if (dcStepTarget && dateInput.value !== dcStepTarget) commitDayClosingDateInput(dcStepTarget);
        if (dcStepTarget) savePersistedDate("day_closing_close", dcStepTarget);
        return;
      }
      dcStepTarget = null;
      loadSteppedDayClosingDate.cancel();
      dcStepPendingDate = null;
      loadDayClosingBreakdown(value);
    },
  });

  const debouncedShortUpdate = debounce(updateDayClosingShortLive, 120);
  const bindMoneyInput = (el) => {
    if (!el) return;
    el.addEventListener("beforeinput", (e) => {
      if (e.inputType?.startsWith("insert") && e.data && /[^\d.]/.test(e.data)) {
        e.preventDefault();
      }
    });
    el.addEventListener("input", () => {
      const next = sanitizeDayClosingMoneyTyping(el.value);
      if (next !== el.value) el.value = next;
      debouncedShortUpdate();
      syncDayClosingCertifyPanel(dayClosingBreakdown, { clearError: false });
    });
    el.addEventListener("change", updateDayClosingShortLive);
  };
  bindMoneyInput(nightCashInput);
  bindMoneyInput(phonePayInput);
  bindDayClosingDraft();
  dcDom.remarksInput?.addEventListener("input", () => {
    syncDayClosingCertifyPanel(dayClosingBreakdown, { clearError: false });
  });
  // After the draft binding so its snapshot is current when the chip reads it.
  dcDom.form?.addEventListener("input", syncDayClosingStickyBar);
  dcDom.certifyAck?.addEventListener("change", () => {
    syncDayClosingCertifyPanel(dayClosingBreakdown, { clearError: false });
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (dcStepPendingDate) return;
    let alreadySavedHandled = false;
    const submitBtn = dcDom.saveBtn;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Saving…";
    }
    dcDom.successEl?.classList.add("hidden");
    dcDom.errorEl?.classList.add("hidden");

    const dateStr = dateInput.value?.trim();
    const nightCash = parseDayClosingMoneyInput(nightCashInput);
    const phonePay = parseDayClosingMoneyInput(phonePayInput);
    const remarks = dcDom.remarksInput?.value?.trim() || null;
    if (!dateStr) {
      syncDayClosingSaveButton(submitBtn);
      AppError.showSaveError("Please select a date.", { target: dcDom.errorEl, field: dateInput });
      return;
    }
    if (dayClosingBreakdown?.already_saved && !canOverwriteDayClosing(dayClosingBreakdown)) {
      alreadySavedHandled = true;
      syncDayClosingSaveButton(submitBtn);
      syncDayClosingAlreadySavedNotice(dayClosingBreakdown);
      dcDom.errorEl?.classList.add("hidden");
      if (dayClosingBreakdown?.certified && dcDom.errorEl) {
        dcDom.errorEl.textContent =
          "This statement is certified and locked. Revoke certification before changing it.";
        dcDom.errorEl.classList.remove("hidden");
      }
      return;
    }
    // A blank field is not ₹0: one missed field would record a large short that carries forward.
    const blankField = [nightCashInput, phonePayInput].find((el) => !el?.value?.trim());
    if (blankField) {
      syncDayClosingSaveButton(submitBtn);
      AppError.showSaveError(
        `Enter ${blankField === nightCashInput ? "Night cash" : "Phone pay"} (enter 0 if none).`,
        { target: dcDom.errorEl, field: blankField }
      );
      return;
    }
    if (nightCash < 0 || phonePay < 0) {
      syncDayClosingSaveButton(submitBtn);
      AppError.showSaveError("Night cash and Phone pay must be ≥ 0.", {
        target: dcDom.errorEl,
        field: nightCash < 0 ? nightCashInput : phonePayInput,
      });
      return;
    }

    // save_day_closing is idempotent per date (day_closing.date is unique): first save inserts with a
    // new DC-YYYY-NNNNN reference, later saves overwrite the same row, keep the reference, and
    // recascade short_previous/short_today for later uncertified days. Server recomputes all
    // left-hand figures; only night cash, phone pay and remarks are taken from the form.
    const newShort = computeDayClosingShort({
      totalSale: Number(dayClosingBreakdown?.total_sale ?? 0),
      collection: Number(dayClosingBreakdown?.collection ?? 0),
      shortPrevious: Number(dayClosingBreakdown?.short_previous ?? 0),
      nightCash,
      phonePay,
      creditToday: Number(dayClosingBreakdown?.credit_today ?? 0),
      expensesToday: Number(dayClosingBreakdown?.expenses_today ?? 0),
    });
    const saveValues = { dateStr, nightCash, phonePay, remarks };
    const requestId = formRequestId(form, saveValues);
    // Retry after a lost response, or Save pressed again with nothing changed: no overwrite prompt.
    const unchanged = Boolean(dayClosingBreakdown?.already_saved) && !dayClosingHasUnsavedEdits(dayClosingBreakdown);
    if (!unchanged && PumpSettings.isDayClosingShortage(newShort)) {
      const readinessNote = dayClosingReadinessMissing(dayClosingBreakdown);
      const ok = await AppDialog.confirm(
        `Save with short ${formatCurrency(newShort)}? This is above your alert threshold and carries forward to the next day.` +
          (readinessNote ? `\n\nStill missing: ${readinessNote}.` : ""),
        { title: "Save with short?", confirmLabel: "Save anyway", danger: true }
      );
      if (!ok) {
        syncDayClosingSaveButton(submitBtn);
        return;
      }
    }
    if (dayClosingBreakdown?.already_saved && !unchanged) {
      const oldShort = Number(dayClosingBreakdown.short_today ?? 0);
      const overwrite = await AppDialog.confirm(
        `Saving again overwrites this day closing. Short was ${formatCurrency(oldShort)}. It will become ${formatCurrency(newShort)}, and that short carries forward to later days.`,
        { title: "Overwrite day closing", confirmLabel: "Overwrite", danger: true }
      );
      if (!overwrite) {
        syncDayClosingSaveButton(submitBtn);
        return;
      }
    }
    try {
      const { data, error } = await window.supabaseClient.rpc("save_day_closing", {
        p_date: dateStr,
        p_night_cash: nightCash,
        p_phone_pay: phonePay,
        p_remarks: remarks,
        p_request_id: requestId,
      });
      if (error) throw error;
      clearFormRequestId(form);
      dcDraft?.markClean();
      syncDayClosingStickyBar();
      dayClosingBreakdown = {
        ...data,
        already_saved: true,
        certified: false,
        can_certify: isAdmin,
        can_overwrite: true,
        night_cash_collected: !!dayClosingBreakdown?.night_cash_collected,
        night_cash_collection_reference: dayClosingBreakdown?.night_cash_collection_reference ?? null,
      };
      updateDayClosingShortLive();
      syncDayClosingSaveButton(submitBtn);
      syncDayClosingAlreadySavedNotice(dayClosingBreakdown);
      syncDayClosingCertifyPanel(dayClosingBreakdown);
      if (dcDom.successEl) {
        const refPart = data?.closing_reference ? " Reference: " + data.closing_reference + "." : "";
        const action = data?.overwritten ? "Day closing updated." : "Day closing saved.";
        dcDom.successEl.classList.remove("hidden");
        dcDom.successEl.textContent =
          action +
          refPart +
          " Today's short: " +
          formatCurrency(Number(data?.short_today ?? 0)) +
          " (stored for next day).";
      }
      if (dcDom.referenceLine && data?.closing_reference) {
        dcDom.referenceLine.textContent = "Reference: " + data.closing_reference + (data.remarks ? " · " + data.remarks : "");
        dcDom.referenceLine.classList.remove("hidden");
      }
      dcDom.errorEl?.classList.add("hidden");
      if (dateInput.value !== dateStr) commitDayClosingDateInput(dateStr);
      savePersistedDate("day_closing_close", dateStr);
      await loadDayClosingBreakdown(dateStr, { preserveSuccess: true, quiet: true });
      // Invalidate cache so dashboard day-closing banners and data reflect immediately
      if (typeof CacheInvalidation !== "undefined") {
        CacheInvalidation.invalidate("operational");
      }
    } catch (err) {
      AppError.report(err, { context: "saveDayClosing" });
      // Server lock errors (certified / collected) mean our view is stale: reload instead of showing raw error.
      const isLocked = err?.message && String(err.message).includes("locked");
      if (isLocked) {
        alreadySavedHandled = true;
        dcDom.errorEl?.classList.add("hidden");
        await loadDayClosingBreakdown(dateStr);
      } else if (dcDom.errorEl) {
        AppError.showSaveError(AppError.getUserMessage(err), { target: dcDom.errorEl, form });
      }
    } finally {
      if (submitBtn && !alreadySavedHandled) syncDayClosingSaveButton(submitBtn);
    }
  });

  if (refreshBtn) {
    refreshBtn.addEventListener("click", () => loadDayClosingBreakdown(dateInput.value || todayStr));
  }
  document.getElementById("day-closing-print")?.addEventListener("click", () => {
    printDayClosingStatement();
  });
  document.getElementById("day-closing-share")?.addEventListener("click", () => {
    try {
      const b = dayClosingBreakdown;
      // Share only what the server saved: blank inputs would read as ₹0 and a JS-derived short.
      if (!b?.already_saved) throw new Error("Save the day closing before sharing it.");
      const a = getDayClosingStatementAmounts();
      const saved = {
        "Night cash": b.saved_night_cash ?? b.night_cash,
        "Phone pay": b.saved_phone_pay ?? b.phone_pay,
        "Today's short": b.short_today,
      };
      a.remarks = b.remarks || "";
      const lines = a.rows.map(([label, value]) => {
        const key = String(label);
        return `${key}: ${formatCurrency(Number(key in saved ? saved[key] : value))}`;
      });
      void shareText({
        title: `Day closing ${a.dateLabel}${a.ref ? ` (${a.ref})` : ""}`,
        text: lines.join("\n") + (a.remarks ? `\nRemarks: ${a.remarks}` : ""),
      });
    } catch (err) {
      AppError.showToast(AppError.getUserMessage(err), "error");
    }
  });
  dcDom.prevDayBtn?.addEventListener("click", (event) => {
    event.preventDefault();
    void stepDayClosingDate(-1);
  });
  dcDom.nextDayBtn?.addEventListener("click", (event) => {
    event.preventDefault();
    void stepDayClosingDate(1);
  });

  dcDom.certifyBtn?.addEventListener("click", () => setDayClosingCertified(true));
  dcDom.uncertifyBtn?.addEventListener("click", () => setDayClosingCertified(false));

  document.querySelector(".day-closing-breakdown")?.addEventListener("click", (event) => {
    const target = /** @type {Element} */ (event.target);
    // Links / buttons inside details (delete, record payment) must not toggle.
    if (target.closest("a, input, textarea, select, .dc-breakdown-details button, .admin-delete-btn, .dc-delete-payment, .dc-delete-credit")) {
      return;
    }
    const group = /** @type {HTMLElement | null} */ (target.closest(".dc-breakdown-group[data-breakdown]"));
    if (!group) return;
    // Toggle from the header row (label, chevron, or amount) — not from the open details panel.
    if (target.closest(".dc-breakdown-details")) return;
    const kind = group.dataset.breakdown;
    if (kind && DC_DETAIL_KINDS.includes(kind)) {
      event.preventDefault();
      toggleDayClosingDetail(kind);
    }
  });

  initDayClosingCreditDeleteHandlers();

  // Other tabs (credit / expenses / shift pages) signal changes via localStorage keys.
  window.addEventListener("storage", (e) => {
    if (e.key !== "credit-updated" && e.key !== "expenses-updated" && e.key !== "shift-updated") return;
    const dateStr = dateInput.value?.trim();
    if (!dateStr) return;
    dcDetailsCache = { date: dateStr, collection: null, credit: null, expenses: null };
    invalidateDcCloseCaches(dateStr);
    loadDayClosingBreakdown(dateStr).catch((err) => {
      AppError.report(err, { context: "operationalUpdatedRefreshDayClosing" });
    });
  });

  loadExpenseCategoryLabels().catch((err) => {
    AppError.report(err, { context: "loadExpenseCategoryLabels" });
  });

  await loadDayClosingBreakdown(dateInput.value || todayStr);
}

function broadcastCreditUpdated() {
  try {
    localStorage.setItem("credit-updated", String(Date.now()));
  } catch (e) {
    /* ignore */
  }
}

function initDayClosingCreditDeleteHandlers() {
  if (!isAdmin || document.body.dataset.dcCreditDeleteBound) return;
  document.body.dataset.dcCreditDeleteBound = "1";

  document.addEventListener("click", async (e) => {
    const target = /** @type {Element | null} */ (e.target);
    const paymentBtn = /** @type {HTMLButtonElement | null} */ (target?.closest?.(".dc-delete-payment") ?? null);
    const creditBtn = /** @type {HTMLButtonElement | null} */ (target?.closest?.(".dc-delete-credit") ?? null);
    const btn = paymentBtn || creditBtn;
    if (!btn) return;

    e.preventDefault();
    e.stopPropagation();

    if (dayClosingBreakdown?.certified) return;

    const dateInput = dcDom?.dateInput;
    const dateStr = dateInput?.value?.trim() || "";

    if (paymentBtn) {
      const paymentId = btn.getAttribute("data-payment-id");
      if (!paymentId) return;
      await deleteDayClosingPayment(paymentId, btn, dateStr);
      return;
    }

    const entryId = btn.getAttribute("data-entry-id");
    if (!entryId) return;
    await deleteDayClosingCreditEntry(entryId, btn, dateStr);
  });
}

async function afterDcCreditRelatedDelete(detailKind, dateStr) {
  if (typeof CacheInvalidation !== "undefined") {
    CacheInvalidation.invalidate("credit");
  }
  broadcastCreditUpdated();
  dcDetailsCache.collection = null;
  dcDetailsCache.credit = null;
  invalidateDcSettleMapsCache(dateStr);
  if (!dateStr) return;
  await loadDayClosingBreakdown(dateStr);
  const { toggle } = getDcDetailElements(detailKind);
  if (toggle?.getAttribute("aria-expanded") === "true") {
    await loadDayClosingDetail(detailKind, dateStr);
  }
}

async function deleteDayClosingPayment(paymentId, btn, dateStr) {
  const amount = Number(btn?.dataset?.amount || 0);
  const dateLabel = btn?.dataset?.date || dateStr || "this date";

  await AdminDelete.execute({
    btn,
    auth: isAdmin ? { role: "admin" } : null,
    actionLabel: "delete credit settlements",
    confirmMessage: `Delete settlement of ${formatCurrency(amount)} on ${dateLabel}?\n\nIt will be removed from collection, day closing, and short. This cannot be undone.`,
    deleteFn: () => window.supabaseClient.rpc("delete_credit_payment", { p_payment_id: paymentId }),
    cacheScope: "operational",
    onSuccess: () => afterDcCreditRelatedDelete("collection", dateStr),
    errorContext: { context: "deleteDayClosingPayment", paymentId },
  });
}

async function deleteDayClosingCreditEntry(entryId, btn, dateStr) {
  const amount = Number(btn?.dataset?.amount || 0);
  const dateLabel = btn?.dataset?.date || dateStr || "this date";

  await AdminDelete.execute({
    btn,
    auth: isAdmin ? { role: "admin" } : null,
    actionLabel: "delete credit entries",
    confirmMessage: `Delete credit sale of ${formatCurrency(amount)} on ${dateLabel}?\n\nIt will be removed from credit today, day closing, and short. This cannot be undone.`,
    deleteFn: () => window.supabaseClient.rpc("delete_credit_entry", { p_entry_id: entryId }),
    cacheScope: "operational",
    onSuccess: () => afterDcCreditRelatedDelete("credit", dateStr),
    errorContext: { context: "deleteDayClosingCreditEntry", entryId },
  });
}

async function deleteDayClosing(btn, reloadBtn) {
  const id = btn.dataset.id;
  const dateStr = btn.dataset.date || "";
  const ref = btn.dataset.ref || "";

  await AdminDelete.execute({
    btn,
    auth: isAdmin ? { role: "admin" } : null,
    actionLabel: "delete day closing records",
    confirmMessage: `Delete day closing for ${dateStr}${ref && ref !== "—" ? ` (${ref})` : ""}?\n\nOnly the latest closing can be removed so the day can be re-closed. This cannot be undone.`,
    deleteFn: () => window.supabaseClient.rpc("delete_day_closing", { p_id: id }),
    cacheScope: "operational",
    onSuccess: async () => {
      if (dcDom?.dateInput?.value === dateStr) {
        dayClosingBreakdown = null;
        await loadDayClosingBreakdown(dateStr);
      }
      if (isRegisterSectionActive()) await loadDayClosingRegister();
    },
    errorContext: { context: "deleteDayClosing", id },
  });
}

document.addEventListener("DOMContentLoaded", async () => {
  await window.configPromise;
  const auth = await requireAuth({
    allowedRoles: ["admin", "supervisor"],
    onDenied: "dashboard.html",
    pageName: "day-closing",
  });
  if (!auth) return;
  isAdmin = auth.role === "admin";
  applyRoleVisibility(auth.role);
  cacheDayClosingDom();

  const registerActionsHead = document.getElementById("dc-register-actions-head");
  if (registerActionsHead) registerActionsHead.hidden = !isAdmin;

  initRegisterSection();

  if (typeof initPageSections === "function") {
    initPageSections({
      defaultSection: "close",
      validSections: ["close", "register"],
      onSectionChange: (section) => {
        if (section === "register") {
          onRegisterSectionShown().catch((err) => {
            AppError.report(err, { context: "onRegisterSectionShown" });
          });
        }
      },
    });
  }

  await loadPumpSettings();
  await initializeDayClosing();
});

bindLiveRefresh(
  (event) => {
    // A save in this tab already reloaded the statement. Re-running init here
    // bound Prev/Next again and flashed Awaiting acknowledgment.
    if (event?.detail?.local) return;
    if (isSettingsPanelActive("register")) {
      void onRegisterSectionShown();
      return;
    }
    const dateInput = /** @type {HTMLInputElement | null} */ (document.getElementById("day-closing-date"));
    const dateStr = dateInput?.value?.trim();
    if (dateStr) void loadDayClosingBreakdown(dateStr, { quiet: true, preserveSuccess: true });
  },
  { match: () => Boolean(document.getElementById("day-closing-date") || document.getElementById("dc-register-body")) }
);
