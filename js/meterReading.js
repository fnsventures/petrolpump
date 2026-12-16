// @ts-check
/* global addDaysToDateString, parseTankCapacityLitres, captureDomDraftFields, requireAuth, applyRoleVisibility, AppCache, AppError, escapeHtml, PumpSettings, loadPumpSettings, AppConfig, formatQuantity, formatCurrency, CacheInvalidation, AdminDelete, initPersistedDateInput, finishRecordFormSave, getLocalDateString, RECORD_DATE_KEYS, debounce, toLocalDateString, initPageSections, BuyingPriceEntry, getPlBuyingPriceHint, MeterShiftReading, mountDateStepper, mountWindowPager, syncWindowPager, bindUnsavedDraft, runAppRequest, supabaseClient, renderTableRetryRow, resetPaginationLoading, isCancelledRequestError, DsrQueries, bindLiveRefresh, isSettingsPanelActive, formRequestId, clearFormRequestId, setHtml, html, AppDialog, formatDisplayDate */

const PRODUCTS = ["petrol", "diesel"];
/** @type {string | null} */
let currentUserId = null;

/** Pump/nozzle layout; loaded from Settings (pump_settings). */
let PUMP_CONFIG = {
  petrol: { pumps: 2, nozzlesPerPump: 2 },
  diesel: { pumps: 2, nozzlesPerPump: 2 },
};

function applyPumpConfigFromSettings() {
  const pumps = PumpSettings.getPumpConfig();
  /** Daily dsr_* columns are fixed 2×2 — clamp so forms never emit unknown fields. */
  const clamp = (raw) => ({
    pumps: Math.min(Math.max(Number(raw?.pumps) || 2, 1), 2),
    nozzlesPerPump: Math.min(Math.max(Number(raw?.nozzlesPerPump) || 2, 1), 2),
  });
  PUMP_CONFIG = {
    petrol: clamp(pumps.petrol),
    diesel: clamp(pumps.diesel),
  };
}

/**
 * Rate column name per product (dsr table).
 * @type {Record<string, "petrol_rate" | "diesel_rate">}
 */
const RATE_FIELD_BY_PRODUCT = { petrol: "petrol_rate", diesel: "diesel_rate" };

/**
 * Maps product to its dedicated database table name (writes go here).
 * @type {Record<string, "dsr_petrol" | "dsr_diesel">}
 */
const DSR_TABLE = { petrol: "dsr_petrol", diesel: "dsr_diesel" };

/** Shown when a supervisor picks a date that already has a completed meter entry (read-only view). */
const MSG_SUPERVISOR_METER_DAY_LOCKED =
  "Meter readings for this date are already saved. Choose another date to enter new readings, or contact an admin if a correction is needed.";

/** Hint when shift register meters are prefilled on the daily sheet. */
const MSG_SHIFT_PREFILL_HINT =
  "Nozzle meters are filled from the shift register and locked. Enter testing, dip reading, dip stock (L), receipts, and selling rate here, then save.";

function shiftPrefillHint(agg) {
  if (!agg?.has_shifts) return MSG_SHIFT_PREFILL_HINT;
  if (agg.has_morning && agg.has_afternoon) {
    return "Full day from shift register (morning + afternoon). Meters are locked — enter testing, dip, stock, receipts, and rate here, then save.";
  }
  if (agg.has_morning) {
    return "Morning shift only — meters locked. Prefer finishing the afternoon shift before saving this sheet; afternoon save will refresh meters if the sheet already exists. Enter testing, dip, stock, and rate here.";
  }
  if (agg.has_afternoon) {
    return "Afternoon shift only — meters locked from the shift register. Enter testing, dip, stock, receipts, and rate here, then save.";
  }
  return MSG_SHIFT_PREFILL_HINT;
}

/** Field names owned by the shift register (readonly for supervisors on prefill). */
const SHIFT_PREFILL_METER_FIELD_RE =
  /^(opening_pump\d+_nozzle\d+|closing_pump\d+_nozzle\d+|sales_pump\d+|total_sales)$/;

/**
 * True when the daily sheet was finished: selling rate + dip or stock.
 * Rate alone (or receipts alone) must not lock the day — matches dsr_meter_row_is_complete.
 */
function isDailyMeterEntryComplete(row, product) {
  if (!row) return false;
  const rateField = RATE_FIELD_BY_PRODUCT[product];
  if (rateField == null) return false;
  const rate = Number(row[rateField]);
  if (!(Number.isFinite(rate) && rate > 0)) return false;
  const dipOk =
    row.dip_reading != null &&
    Number.isFinite(Number(row.dip_reading)) &&
    Number(row.dip_reading) !== 0;
  const stockOk =
    row.stock != null && Number.isFinite(Number(row.stock)) && Number(row.stock) > 0;
  return dipOk || stockOk;
}

/** True when the form was filled from shift rollup (not a finished DSR row). */
function isShiftPrefillRow(row) {
  return Boolean(row && row._fromShiftAggregate);
}

/**
 * Blank zero testing/dip/stock/receipts so supervisors enter real values on the meter sheet.
 */
function blankUnsetStockFields(form) {
  for (const name of ["testing", "dip_reading", "stock", "receipts"]) {
    const input = form.querySelector(`[name="${name}"]`);
    if (!input) continue;
    const v = Number(input.value);
    if (!Number.isFinite(v) || v === 0) input.value = "";
  }
}

/**
 * In-flight shift rollup requests per date. Settled results are not kept, so another
 * device's shift save shows on the next refresh.
 */
const shiftAggregateCache = new Map();

async function fetchShiftAggregatedDailyMeters(dateStr) {
  if (!dateStr) return null;
  if (shiftAggregateCache.has(dateStr)) return shiftAggregateCache.get(dateStr);

  const pending = (async () => {
    const { data, error } = await window.supabaseClient.rpc("get_shift_aggregated_daily_meters", {
      p_date: dateStr,
    });
    if (error) {
      AppError.report(error, { context: "fetchShiftAggregatedDailyMeters", dateStr });
      return null;
    }
    return data || null;
  })().finally(() => {
    if (shiftAggregateCache.get(dateStr) === pending) shiftAggregateCache.delete(dateStr);
  });

  shiftAggregateCache.set(dateStr, pending);
  return pending;
}

function invalidateShiftAggregateCache(dateStr) {
  if (dateStr) shiftAggregateCache.delete(dateStr);
  else shiftAggregateCache.clear();
}

/**
 * Apply testing/dip/stock/receipts/rate/remarks from an incomplete DSR row onto a
 * shift-prefilled form so partial meter-sheet progress is not wiped.
 */
function applyEditableStockFieldsFromRow(form, row, product) {
  if (!form || !row) return;
  for (const name of ["testing", "dip_reading", "stock", "receipts", "remarks"]) {
    const input =
      name === "remarks"
        ? form.querySelector(`[name="${name}"]`)
        : getFormFieldInput(form, name) || form.querySelector(`[name="${name}"]`);
    if (!input) continue;
    if (name === "remarks") {
      if (row.remarks != null && String(row.remarks).trim() !== "") {
        input.value = row.remarks;
      }
      continue;
    }
    if (row[name] == null) continue;
    const v = Number(row[name]);
    if (Number.isFinite(v) && v !== 0) input.value = v.toFixed(2);
  }
  const rateField = RATE_FIELD_BY_PRODUCT[product];
  if (rateField && row[rateField] != null) {
    const rate = Number(row[rateField]);
    if (Number.isFinite(rate) && rate > 0) applyRateToForm(form, product, rate);
  }
}

/**
 * Build a virtual incomplete DSR-shaped row from shift rollup (not persisted).
 * @returns {object | null}
 */
function shiftAggregateToVirtualRow(product, dateStr, aggregate) {
  const block = aggregate?.[product];
  if (!block || !block.has_shifts) return null;
  return {
    date: dateStr,
    _fromShiftAggregate: true,
    _shiftHint: shiftPrefillHint(block),
    has_morning: !!block.has_morning,
    has_afternoon: !!block.has_afternoon,
    opening_pump1_nozzle1: block.opening_pump1_nozzle1,
    opening_pump1_nozzle2: block.opening_pump1_nozzle2,
    opening_pump2_nozzle1: block.opening_pump2_nozzle1,
    opening_pump2_nozzle2: block.opening_pump2_nozzle2,
    closing_pump1_nozzle1: block.closing_pump1_nozzle1,
    closing_pump1_nozzle2: block.closing_pump1_nozzle2,
    closing_pump2_nozzle1: block.closing_pump2_nozzle1,
    closing_pump2_nozzle2: block.closing_pump2_nozzle2,
    sales_pump1: block.sales_pump1,
    sales_pump2: block.sales_pump2,
    total_sales: block.total_sales,
    // Testing is entered on the daily MS/HSD sheet, not from the shift register.
    testing: null,
    dip_reading: null,
    stock: null,
    receipts: null,
    petrol_rate: null,
    diesel_rate: null,
  };
}

/** Resolved after auth; drives supervisor vs admin meter form behaviour. */
let currentUserRole = "supervisor";

/**
 * Returns closing meter field names for a product config (e.g. closing_pump1_nozzle1, …).
 * @param {{ pumps: number, nozzlesPerPump: number }} config
 * @returns {string[]}
 */
function getClosingMeterFields(config) {
  const fields = [];
  for (let p = 1; p <= config.pumps; p++) {
    for (let n = 1; n <= config.nozzlesPerPump; n++) {
      fields.push(`closing_pump${p}_nozzle${n}`);
    }
  }
  return fields;
}

/**
 * Returns the date string (YYYY-MM-DD) for the day before the given date string.
 * @param {string} dateStr - YYYY-MM-DD
 * @returns {string}
 */
/** Build list of DSR reading number field names from current pump config. */
function getReadingNumberFields(product = "petrol") {
  const config = PUMP_CONFIG[product] || PUMP_CONFIG.petrol;
  const { pumps, nozzlesPerPump } = config;
  const fields = [];
  for (let p = 1; p <= pumps; p++) {
    for (let n = 1; n <= nozzlesPerPump; n++) {
      fields.push(`opening_pump${p}_nozzle${n}`);
    }
  }
  for (let p = 1; p <= pumps; p++) {
    for (let n = 1; n <= nozzlesPerPump; n++) {
      fields.push(`closing_pump${p}_nozzle${n}`);
    }
  }
  for (let p = 1; p <= pumps; p++) {
    fields.push(`sales_pump${p}`);
  }
  fields.push("total_sales", "testing", "dip_reading", "stock");
  return fields;
}

// Pagination configuration and state (page-based: 0 = first page)
/** Page size for "Recent meter entries" so "Load more" and Back show when there are more entries */
const METER_RECENT_PAGE_SIZE = 5;
const dsrPagination = {
  petrol: { currentPage: 0, totalCount: 0, isLoading: false },
  diesel: { currentPage: 0, totalCount: 0, isLoading: false },
};

/** Increments on each date refresh so stale async results do not overwrite the form. */
const meterRefreshGeneration = { petrol: 0, diesel: 0 };

document.addEventListener("DOMContentLoaded", async () => {
  await window.configPromise;
  const auth = await requireAuth({
    allowedRoles: ["admin", "supervisor"],
    onDenied: "dashboard.html",
    pageName: "dsr",
  });
  if (!auth) return;

  await loadPumpSettings();
  applyPumpConfigFromSettings();
  window.DsrFuelNav?.applyFuelNavMeta?.();

  currentUserId = auth.session?.user?.id ?? null;
  currentUserRole = auth.role ?? "supervisor";
  applyRoleVisibility(auth.role);

  const meterSections =
    currentUserRole === "admin"
      ? ["shift-readings", "petrol", "diesel", "purchase-cost"]
      : ["shift-readings", "petrol", "diesel"];

  initPageSections({
    navItemSelector: "#meter-sidebar-nav .settings-nav-item",
    panelSelector: ".settings-panels .settings-panel",
    defaultSection: "shift-readings",
    validSections: meterSections,
    hashAliases: {
      meter: "petrol",
      register: "shift-readings",
      handover: "shift-readings",
      pl: "purchase-cost",
      shift: "shift-readings",
      sales: "shift-readings",
      breakdown: "shift-readings",
    },
    onSectionChange: (section) => {
      document.getElementById("meter-finish-day")?.classList.toggle("hidden", section === "purchase-cost");
      if (section === "purchase-cost" && currentUserRole === "admin") {
        void ensurePurchaseCostLoaded();
      }
      if (section === "shift-readings" && typeof MeterShiftReading !== "undefined") {
        void MeterShiftReading.init({
          isAdmin: currentUserRole === "admin",
          userId: currentUserId,
        });
      }
    },
  });

  const landingHash = (location.hash || "").replace(/^#/, "").split("?")[0];
  const landsOnShift =
    !landingHash ||
    landingHash === "shift-readings" ||
    landingHash === "shift" ||
    landingHash === "register" ||
    landingHash === "handover" ||
    landingHash === "sales" ||
    landingHash === "breakdown";
  if (typeof MeterShiftReading !== "undefined" && landsOnShift) {
    void MeterShiftReading.init({ isAdmin: currentUserRole === "admin", userId: currentUserId });
  }

  PRODUCTS.forEach((product) => {
    initReadingForm(product);
    initMeterPaginationControls(product);
  });
  initMeterDeleteHandlers();
  initMeterTips();
  initFinishDay();
  linkMeterDates();
  await Promise.all(PRODUCTS.map((product) => loadReadingHistory(product, true)));

  const landingPurchaseCost =
    currentUserRole === "admin" &&
    (landingHash === "purchase-cost" || landingHash === "pl");
  if (landingPurchaseCost) {
    // Ensure list is rendered before focusing (onSectionChange refresh may still be in flight).
    await ensurePurchaseCostLoaded();
    setTimeout(() => BuyingPriceEntry?.focusFirstInput?.(), 200);
  }
});

function getPurchaseCostEntryOpts() {
  return {
    listEl: document.getElementById("purchase-cost-missing-list"),
    alertEl: document.getElementById("purchase-cost-alert"),
    emptyEl: document.getElementById("purchase-cost-empty"),
    errorEl: document.getElementById("purchase-cost-error"),
    countEl: document.getElementById("purchase-cost-count"),
    toggleAllEl: document.getElementById("purchase-cost-toggle-all"),
    onSaved: async () => {
      purchaseCostLoaded = false;
      await ensurePurchaseCostLoaded({ force: true });
    },
  };
}

/** @type {Promise<any> | null} */
let purchaseCostLoadPromise = null;
let purchaseCostLoaded = false;

/**
 * Load Purchase cost list once. Pass force to rebuild after save / clean live refresh.
 * Skips when already loaded or when the user has unsaved edits (unless force).
 */
async function ensurePurchaseCostLoaded(options = {}) {
  if (typeof BuyingPriceEntry?.refresh !== "function") return;
  const force = Boolean(options.force);
  if (!force && purchaseCostLoaded) return;
  if (purchaseCostLoadPromise) return purchaseCostLoadPromise;

  const listEl = document.getElementById("purchase-cost-missing-list");
  if (!force && typeof BuyingPriceEntry.hasUnsavedEdits === "function" && BuyingPriceEntry.hasUnsavedEdits(listEl)) {
    return;
  }

  const hintEl = document.getElementById("purchase-cost-hint");
  if (hintEl && typeof getPlBuyingPriceHint === "function") {
    hintEl.textContent = getPlBuyingPriceHint();
  }
  purchaseCostLoadPromise = BuyingPriceEntry.refresh({ ...getPurchaseCostEntryOpts(), force })
    .then((rows) => {
      // null => skipped to preserve edits; keep loaded flag as-is
      if (rows !== null) purchaseCostLoaded = true;
      return rows;
    })
    .finally(() => {
      purchaseCostLoadPromise = null;
    });
  return purchaseCostLoadPromise;
}

/** Column count for recent-entries table (includes Actions for admin). */
function getHistoryColCount(product) {
  const pumps = (PUMP_CONFIG[product] || PUMP_CONFIG.petrol).pumps;
  const base = 7 + pumps;
  return currentUserRole === "admin" ? base + 1 : base;
}

function initMeterDeleteHandlers() {
  AdminDelete.bindOnce(document.body, ".dsr-delete-entry", async (btn) => {
    const id = btn.dataset.id;
    const product = btn.dataset.product;
    const dateStr = btn.dataset.date;
    if (!id || !product) return;

    const fuelLabel = product === "petrol" ? "MS (Petrol)" : "HSD (Diesel)";

    await AdminDelete.execute({
      btn,
      auth: currentUserRole === "admin" ? { role: "admin" } : null,
      actionLabel: "delete meter entries",
      confirmMessage: `Delete the ${fuelLabel} meter entry for ${dateStr || "this date"}? This cannot be undone.`,
      deleteFn: () => {
        const table = DSR_TABLE[product] || "dsr_petrol";
        return window.supabaseClient.from(table).delete().eq("id", id);
      },
      cacheScope: "dsr",
      onSuccess: async () => {
        const form = /** @type {HTMLFormElement | null} */ (document.getElementById(`dsr-form-${product}`));
        const dateInput = /** @type {HTMLInputElement | null | undefined} */ (form?.querySelector('input[name="date"]'));
        if (form && dateInput?.value === dateStr) {
          await refreshMeterFormForSelectedDate(product, form);
        }
        await loadReadingHistory(product, true);
        
      },
      errorContext: { context: "deleteMeterEntry", product, id },
    });
  }, "dsrDeleteBound");
}

/** Columns needed to hydrate a meter form (avoids select("*")). */
function getMeterRowSelectColumns(product) {
  const config = PUMP_CONFIG[product] || PUMP_CONFIG.petrol;
  const opening = [];
  for (let p = 1; p <= config.pumps; p++) {
    for (let n = 1; n <= config.nozzlesPerPump; n++) {
      opening.push(`opening_pump${p}_nozzle${n}`);
    }
  }
  const closing = getClosingMeterFields(config);
  const pumpCols = Array.from({ length: config.pumps }, (_, i) => `sales_pump${i + 1}`);
  return [
    "id",
    "date",
    ...opening,
    ...closing,
    ...pumpCols,
    "total_sales",
    "testing",
    "dip_reading",
    "stock",
    "receipts",
    "petrol_rate",
    "diesel_rate",
    "remarks",
    "tank_capacity",
  ].join(", ");
}

/**
 * Full DSR row for a calendar date (latest by created_at if duplicates).
 * @returns {Promise<object | null>}
 */
async function fetchDsrFullRowForDate(product, dateStr) {
  if (!dateStr || !product) return null;
  const table = DSR_TABLE[product] || "dsr_petrol";
  const { data, error } = await window.supabaseClient
    .from(table)
    .select(getMeterRowSelectColumns(product))
    .eq("date", dateStr)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error || !data?.length) return null;
  /** @type {any} */
  const row = data[0];
  if (row?.tank_capacity) rowTankCapacity[product] = String(row.tank_capacity);
  return row;
}

/**
 * @param {HTMLFormElement} form
 * @param {object} row - dsr row
 * @param {string} product
 * @param {number | null | undefined} openingStockHint - previous day's stock value
 */
function applyDsrRowFieldsToMeterForm(form, row, product, openingStockHint) {
  const skip = new Set(["id", "created_at", "created_by", "product", "date"]);
  for (const [key, val] of Object.entries(row)) {
    if (skip.has(key)) continue;
    const input = /** @type {HTMLInputElement | null} */ (form.querySelector(`[name="${key}"]`));
    if (!input) continue;
    if (key === "remarks") {
      input.value = val ?? "";
      continue;
    }
    if (
      input.type === "number" ||
      input.inputMode === "decimal" ||
      input.inputMode === "numeric" ||
      input.classList.contains("meter-reading")
    ) {
      input.value = val != null && val !== "" ? Number(val).toFixed(2) : "";
    }
  }
  const openingInput = getFormFieldInput(form, "opening_stock");
  if (openingInput) {
    const hint = Number(openingStockHint);
    openingInput.value =
      openingStockHint != null && Number.isFinite(hint) && hint > 0 ? hint.toFixed(2) : "";
  }
}

/**
 * Hydrate meter form from a saved DSR row (opening stock from previous day).
 * Incomplete rows blank zero stock fields; rate fill is handled by ensureMeterRatePrefill.
 */
async function applyExistingDsrRowToMeterForm(product, form, row) {
  if (!row) return;

  const openingHint = await getPreviousDayDipStock(product, row.date);
  applyDsrRowFieldsToMeterForm(form, row, product, openingHint);

  if (!isDailyMeterEntryComplete(row, product)) {
    blankUnsetStockFields(form);
  }

  updateDerivedFields(form);
}

/**
 * Refresh MS/HSD forms when their selected date matches (e.g. after shift save).
 * Optionally force the form date to match so meters are visible immediately.
 */
async function refreshMeterFormsForShiftDate(dateStr, products, { alignDate = true } = {}) {
  if (!dateStr) return;
  invalidateShiftAggregateCache(dateStr);
  const list = Array.isArray(products) && products.length ? products : ["petrol", "diesel"];

  await Promise.all(
    list.map(async (product) => {
      const form = /** @type {HTMLFormElement | null} */ (document.getElementById(`dsr-form-${product}`));
      if (!form) return;
      const dateInput = /** @type {HTMLInputElement | null} */ (form.querySelector("input[name='date']"));
      if (!dateInput) return;
      if (alignDate && dateInput.value !== dateStr) {
        dateInput.value = dateStr;
        syncFinishDayDateLabel();
        try {
          localStorage.setItem(meterDateStorageKey(product), dateStr);
        } catch (_) {
          /* ignore */
        }
      }
      if (dateInput.value === dateStr) {
        await refreshMeterFormForSelectedDate(product, form);
      }
    })
  );

  await Promise.all(
    list.map((product) =>
      loadReadingHistory(product, true).catch(() => {
        /* ignore history refresh errors */
      })
    )
  );
}

/**
 * Apply shift rollup meters onto the form as a virtual prefill (no DSR row yet).
 * Stock/dip stay blank — entered only when saving the meter sheet.
 */
async function applyShiftAggregateToMeterForm(product, form, dateStr, agg) {
  if (!agg?.has_shifts) return null;

  const virtualRow = shiftAggregateToVirtualRow(product, dateStr, { [product]: agg });
  if (!virtualRow) return null;

  const openingHint = await getPreviousDayDipStock(product, dateStr);
  applyDsrRowFieldsToMeterForm(form, virtualRow, product, openingHint);
  blankUnsetStockFields(form);
  // Do not enrich openings from prior day — only show nozzles entered in the shift.
  updateDerivedFields(form);
  return virtualRow;
}

/** Clear full-day and shift-meter lock marks on inputs/buttons. */
function clearMeterFormLockMarks(form) {
  form.classList.remove("dsr-meter-supervisor-locked", "dsr-meter-shift-meters-locked");
  form.querySelectorAll("[data-dsr-supervisor-lock]").forEach((el) => {
    if (el.tagName === "BUTTON") {
      el.disabled = false;
    } else {
      el.readOnly = el.dataset.dsrOrigReadonly === "1";
    }
    el.removeAttribute("data-dsr-supervisor-lock");
    el.removeAttribute("data-dsr-orig-readonly");
  });
}

function setMeterFormSupervisorLocked(form, locked, { hint = null } = {}) {
  const suffix = form.id?.replace("dsr-form-", "") || "";
  const banner = document.getElementById(`dsr-meter-locked-banner-${suffix}`);

  clearMeterFormLockMarks(form);

  if (!locked) {
    if (banner) {
      if (hint) {
        banner.textContent = hint;
        banner.classList.remove("hidden");
        banner.classList.add("dsr-meter-prefill-hint");
      } else {
        banner.classList.add("hidden");
        banner.classList.remove("dsr-meter-prefill-hint");
        banner.textContent = "";
      }
    }
    return;
  }

  form.classList.add("dsr-meter-supervisor-locked");
  if (banner) {
    banner.textContent = MSG_SUPERVISOR_METER_DAY_LOCKED;
    banner.classList.remove("hidden");
    banner.classList.remove("dsr-meter-prefill-hint");
  }

  form.querySelectorAll("input, textarea, button").forEach((el) => {
    if (el.name === "date" || el.type === "hidden") return;
    // Refresh and day stepper stay available so a locked day can still be left.
    if (el.classList?.contains("dsr-refresh-form") || el.classList?.contains("date-step")) return;
    if (el.hasAttribute("data-dsr-supervisor-lock")) return;

    if (el.tagName === "BUTTON") {
      el.setAttribute("data-dsr-supervisor-lock", "");
      el.disabled = true;
      return;
    }
    el.setAttribute("data-dsr-supervisor-lock", "");
    el.setAttribute("data-dsr-orig-readonly", el.readOnly ? "1" : "0");
    el.readOnly = true;
  });
}

/**
 * Lock nozzle open/close (+ derived sales) for supervisors after shift sync.
 * Testing, dip stock, receipts, selling rate, and remarks stay editable until the day is finished.
 */
function setMeterFormShiftMetersLocked(form, locked, { hint = null } = {}) {
  const suffix = form.id?.replace("dsr-form-", "") || "";
  const banner = document.getElementById(`dsr-meter-locked-banner-${suffix}`);

  clearMeterFormLockMarks(form);

  if (banner) {
    if (locked && hint) {
      banner.textContent = hint;
      banner.classList.remove("hidden");
      banner.classList.add("dsr-meter-prefill-hint");
    } else if (!locked && hint) {
      banner.textContent = hint;
      banner.classList.remove("hidden");
      banner.classList.add("dsr-meter-prefill-hint");
    } else {
      banner.classList.add("hidden");
      banner.classList.remove("dsr-meter-prefill-hint");
      banner.textContent = "";
    }
  }

  if (!locked) return;

  form.classList.add("dsr-meter-shift-meters-locked");

  form.querySelectorAll("input, textarea").forEach((el) => {
    if (!el.name || !SHIFT_PREFILL_METER_FIELD_RE.test(el.name)) return;
    if (el.hasAttribute("data-dsr-supervisor-lock")) return;
    el.setAttribute("data-dsr-supervisor-lock", "");
    el.setAttribute("data-dsr-orig-readonly", el.readOnly ? "1" : "0");
    el.readOnly = true;
  });

  // Opening stock is from prior dip — lock when prefilled; leave editable if empty.
  const openingStock = getFormFieldInput(form, "opening_stock");
  if (
    openingStock &&
    !openingStock.hasAttribute("data-dsr-supervisor-lock") &&
    openingStock.value !== "" &&
    Number(openingStock.value) > 0
  ) {
    openingStock.setAttribute("data-dsr-supervisor-lock", "");
    openingStock.setAttribute("data-dsr-orig-readonly", openingStock.readOnly ? "1" : "0");
    openingStock.readOnly = true;
  }

  const copyPrev = form.querySelector(".dsr-copy-prev");
  if (copyPrev) {
    copyPrev.setAttribute("data-dsr-supervisor-lock", "");
    copyPrev.disabled = true;
  }
}

function applyMeterDayLockState(product, form, row) {
  if (currentUserRole !== "supervisor") {
    setMeterFormSupervisorLocked(form, false);
    return;
  }

  const complete = isDailyMeterEntryComplete(row, product);
  if (complete) {
    setMeterFormSupervisorLocked(form, true);
    return;
  }

  // Shift rollup prefill: lock meters; leave testing/dip/stock/rate editable.
  if (isShiftPrefillRow(row)) {
    const hint = row._shiftHint || MSG_SHIFT_PREFILL_HINT;
    setMeterFormShiftMetersLocked(form, true, { hint });
    return;
  }

  setMeterFormSupervisorLocked(form, false);
}

/**
 * Clear entry fields so a prior date’s closings/testing/dip do not linger
 * when the selected date has no saved row (or the user hits Refresh).
 * Date is preserved; openings/rate/stock are filled by prefill next.
 */
function clearMeterFormEntryFields(form, product) {
  if (!form) return;
  const config = PUMP_CONFIG[product] || PUMP_CONFIG.petrol;
  const names = [
    ...Array.from({ length: config.pumps }, (_, i) => {
      const p = i + 1;
      const openings = [];
      for (let n = 1; n <= config.nozzlesPerPump; n++) {
        openings.push(`opening_pump${p}_nozzle${n}`);
      }
      return openings;
    }).flat(),
    ...getClosingMeterFields(config),
    ...Array.from({ length: config.pumps }, (_, i) => `sales_pump${i + 1}`),
    "total_sales",
    "total_stock",
    "net_sale",
    "variation",
    "testing",
    "dip_reading",
    "stock",
    "receipts",
    "remarks",
    "opening_stock",
    RATE_FIELD_BY_PRODUCT[product],
  ].filter(Boolean);

  for (const name of names) {
    const input = getFormFieldInput(form, name) || form.querySelector(`[name="${name}"]`);
    if (input) input.value = "";
  }
}

/**
 * Prefill for new dates, load saved finished DSR, or shift rollup (clean model).
 * Finished sheet → show DSR. Otherwise → meters from shifts; keep any partial stock fields.
 */
const meterDrafts = {};

function ensureMeterDraft(product, form) {
  if (meterDrafts[product] || typeof bindUnsavedDraft !== "function") return meterDrafts[product] || null;
  meterDrafts[product] = bindUnsavedDraft({
    key: () => {
      const date = form.querySelector("input[name='date']")?.value;
      return date ? `meter.${product}.${date}` : null;
    },
    root: form,
    // Shift-owned meters come from the shift register; restoring a stale copy after a shift
    // save would overwrite the fresh closings (and Finish day would save them back).
    capture: () => {
      const fields = captureDomDraftFields(form);
      if (!fields) return fields;
      Object.keys(fields).forEach((name) => {
        if (name === "date" || SHIFT_PREFILL_METER_FIELD_RE.test(name)) delete fields[name];
      });
      return fields;
    },
    skipTarget: (/** @type {any} */ target) => target?.name === "date",
  });
  return meterDrafts[product];
}

function settleMeterDraft(product, form) {
  const draft = meterDrafts[product];
  if (!draft) return;
  draft.resume();
  draft.adoptServerState();
  if (draft.restore()) {
    updateDerivedFields(form);
    AppError.showToast("Restored unsaved meter readings from this device.", "info");
  }
}

async function refreshMeterFormForSelectedDate(product, form) {
  const dateInput = form.querySelector("input[name='date']");
  if (!dateInput?.value) return;

  const draft = ensureMeterDraft(product, form);
  draft?.pause();
  const gen = (meterRefreshGeneration[product] = (meterRefreshGeneration[product] || 0) + 1);
  try {
  const dateStr = dateInput.value;

  setMeterFormSupervisorLocked(form, false);
  clearMeterFormEntryFields(form, product);
  clearMeterFormErrors(product, form);
  updateDerivedFields(form);

  const existingRow = await fetchDsrFullRowForDate(product, dateStr);
  if (gen !== meterRefreshGeneration[product]) return;

  /** @type {any} */
  let lockRow = null;
  const finished = existingRow && isDailyMeterEntryComplete(existingRow, product);

  if (finished) {
    await applyExistingDsrRowToMeterForm(product, form, existingRow);
    lockRow = existingRow;
  } else {
    const shiftAgg = await fetchShiftAggregatedDailyMeters(dateStr);
    if (gen !== meterRefreshGeneration[product]) return;
    const productAgg = shiftAgg?.[product];
    if (productAgg?.has_shifts) {
      lockRow = await applyShiftAggregateToMeterForm(product, form, dateStr, productAgg);
      // Preserve partial meter-sheet progress on an incomplete DSR row
      if (existingRow) {
        applyEditableStockFieldsFromRow(form, existingRow, product);
        updateDerivedFields(form);
      }
    } else if (existingRow) {
      await applyExistingDsrRowToMeterForm(product, form, existingRow);
      lockRow = existingRow;
    } else {
      await prefillOpeningFromPreviousDay(product, form);
    }
  }

  if (gen !== meterRefreshGeneration[product]) return;

  await ensureMeterRatePrefill(product, form);
  if (gen !== meterRefreshGeneration[product]) return;

  applyMeterDayLockState(product, form, lockRow);
  } finally {
    if (gen === meterRefreshGeneration[product]) settleMeterDraft(product, form);
    else draft?.resume();
  }
}

function initReadingForm(product) {
  const form = /** @type {HTMLFormElement | null} */ (document.getElementById(`dsr-form-${product}`));
  if (!form) return;

  initMeterFormDate(form, product);

  const dateInput = /** @type {HTMLInputElement | null} */ (form.querySelector("input[name='date']"));
  if (dateInput) {
    const onDateChange = () => {
      void refreshMeterFormForSelectedDate(product, form);
    };
    dateInput.addEventListener("change", onDateChange);
    dateInput.addEventListener("input", onDateChange);
    if (typeof mountDateStepper === "function") {
      mountDateStepper(dateInput, {
        compact: true,
        max: () => (typeof getLocalDateString === "function" ? getLocalDateString() : ""),
      });
    }
    void onDateChange();
  } else {
    updateDerivedFields(form);
  }

  const debouncedUpdateDerived = debounce(() => {
    if (form.classList.contains("dsr-meter-supervisor-locked")) return;
    updateDerivedFields(form);
  }, 120);
  form.addEventListener("input", debouncedUpdateDerived);

  const copyPrevBtn = /** @type {HTMLButtonElement | null} */ (form.querySelector(".dsr-copy-prev[data-product]"));
  if (copyPrevBtn && copyPrevBtn.dataset.product === product) {
    copyPrevBtn.addEventListener("click", async () => {
      if (form.classList.contains("dsr-meter-supervisor-locked")) return;
      if (form.classList.contains("dsr-meter-shift-meters-locked")) return;
      copyPrevBtn.disabled = true;
      copyPrevBtn.textContent = "Loading…";
      const d = /** @type {HTMLInputElement | null} */ (form.querySelector("input[name='date']"))?.value;
      try {
        const shiftAgg = d ? await fetchShiftAggregatedDailyMeters(d) : null;
        if (shiftAgg?.[product]?.has_shifts) {
          // Shifts own meters — refresh from rollup instead of prior-day inventing
          await refreshMeterFormForSelectedDate(product, form);
        } else {
          await prefillOpeningFromPreviousDay(product, form);
          updateDerivedFields(form);
          const row = d ? await fetchDsrFullRowForDate(product, d) : null;
          applyMeterDayLockState(product, form, row);
        }
      } finally {
        copyPrevBtn.disabled = false;
        copyPrevBtn.textContent = "Copy from previous day";
      }
    });
  }

  const refreshBtn = /** @type {HTMLButtonElement | null} */ (form.querySelector(".dsr-refresh-form[data-product]"));
  if (refreshBtn && refreshBtn.dataset.product === product) {
    refreshBtn.addEventListener("click", async () => {
      if (refreshBtn.dataset.busy === "1") return;
      refreshBtn.dataset.busy = "1";
      refreshBtn.disabled = true;
      const prevLabel = refreshBtn.textContent;
      refreshBtn.textContent = "Refreshing…";
      try {
        await refreshMeterFormForSelectedDate(product, form);
      } finally {
        refreshBtn.dataset.busy = "0";
        refreshBtn.textContent = prevLabel || "Refresh";
        // Keep enabled even when the day is supervisor-locked (excluded from lock).
        refreshBtn.disabled = false;
      }
    });
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    await saveMeterSheet(product, form);
  });

  bindMeterBlurValidation(product, form);
}

const SAVE_LABEL = "Save meter entry";

/**
 * Validate, confirm warnings, and save one daily meter sheet through save_dsr_meter_row.
 * Used by the sheet's own Save button and by Finish day.
 * @param {string} product - petrol | diesel
 * @param {HTMLFormElement} form
 * @returns {Promise<{ status: "saved" | "failed" | "locked" | "cancelled", message: string }>}
 * Anything that throws midway (a fetch, the confirm dialog, the sync step) still re-enables
 * the Save button and reports the error instead of leaving "Saving…".
 */
async function saveMeterSheet(product, form) {
  try {
    return await saveMeterSheetSteps(product, form);
  } catch (err) {
    const submitBtn = /** @type {HTMLButtonElement | null} */ (form.querySelector('button[type="submit"]'));
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = SAVE_LABEL;
    }
    const errorEl = document.getElementById(`dsr-error-${product}`);
    errorEl?.classList.remove("dsr-meter-locked-msg");
    AppError.handle(err, { target: errorEl, form });
    return { status: "failed", message: AppError.getUserMessage(err) };
  }
}

/**
 * @param {string} product
 * @param {HTMLFormElement} form
 * @returns {Promise<{ status: "saved" | "failed" | "locked" | "cancelled", message: string }>}
 */
async function saveMeterSheetSteps(product, form) {
  const submitBtn = /** @type {HTMLButtonElement | null} */ (form.querySelector('button[type="submit"]'));
  const successEl = document.getElementById(`dsr-success-${product}`);
  const errorEl = document.getElementById(`dsr-error-${product}`);

  const resetButton = () => {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = SAVE_LABEL;
    }
  };
  /** @returns {{ status: "failed", message: string }} */
  const fail = (message, field) => {
    resetButton();
    errorEl?.classList.remove("dsr-meter-locked-msg");
    AppError.showSaveError(message, { target: errorEl, field });
    return { status: "failed", message };
  };
  /** @returns {{ status: "locked", message: string }} */
  const locked = () => {
    resetButton();
    if (errorEl) {
      errorEl.textContent = MSG_SUPERVISOR_METER_DAY_LOCKED;
      errorEl.classList.add("dsr-meter-locked-msg");
      errorEl.classList.remove("hidden");
    }
    return { status: "locked", message: "Already saved for this date (locked)." };
  };

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Saving…";
  }
  successEl?.classList.add("hidden");
  errorEl?.classList.remove("dsr-meter-locked-msg");
  errorEl?.classList.add("hidden");

  updateDerivedFields(form);

  const formData = new FormData(form);

  // Finish day calls this without a native submit, so check required fields here too.
  if (!form.classList.contains("dsr-meter-supervisor-locked") && !form.checkValidity()) {
    const invalid = /** @type {HTMLInputElement | null} */ (form.querySelector(":invalid"));
    const label = invalid?.id ? form.querySelector(`label[for="${invalid.id}"]`)?.textContent?.trim() : "";
    return fail(label ? `Fill in ${label}.` : "Fill in every required field.", invalid);
  }

  // Same checks as on leaving each field (closing ≥ opening, testing ≤ sales, numbers ≥ 0).
  const firstProblem = findMeterSheetProblem(product, form);
  if (firstProblem) return fail(firstProblem.message, firstProblem.field);

  /** @type {Record<string, any>} */
  const payload = {
    date: formData.get("date"),
    product,
    remarks: formData.get("remarks") || null,
  };

  getReadingNumberFields(product).forEach((field) => {
    payload[field] = toNumber(formData.get(field));
  });

  // Add the appropriate rate field based on product
  if (product === "petrol" && formData.get("petrol_rate")) {
    payload.petrol_rate = toNumber(formData.get("petrol_rate"));
  } else if (product === "diesel" && formData.get("diesel_rate")) {
    payload.diesel_rate = toNumber(formData.get("diesel_rate"));
  }

  payload.receipts = toNumber(formData.get("receipts"));

  if (!payload.date) return fail("Date is required.", form.querySelector('[name="date"]'));

  // Require rate + dip or stock so rate-prefill alone cannot lock the day.
  {
    const rateField = RATE_FIELD_BY_PRODUCT[product];
    const rateVal = rateField ? toNumber(formData.get(rateField)) : 0;
    const dipVal = toNumber(formData.get("dip_reading"));
    const stockVal = toNumber(formData.get("stock"));
    if (!(rateVal > 0 && (dipVal !== 0 || stockVal > 0))) {
      const field = !(rateVal > 0)
        ? form.querySelector(`[name="${rateField}"]`)
        : form.querySelector('[name="dip_reading"]') || form.querySelector('[name="stock"]');
      return fail("Enter selling rate and dip reading or dip stock (L) before saving.", field);
    }
  }

  if (form.classList.contains("dsr-meter-supervisor-locked")) return locked();

  // Early, friendlier message; save_dsr_meter_row enforces the same rule.
  const existingRow = await fetchDsrFullRowForDate(product, payload.date);
  if (existingRow && currentUserRole !== "admin" && isDailyMeterEntryComplete(existingRow, product)) {
    return locked();
  }

  // Unusual numbers are allowed (a big tanker day happens) but must be confirmed.
  const warnings = await collectMeterSheetWarnings(product, form);
  renderMeterWarnings(product, warnings);
  if (warnings.length) {
    const fuel = PRODUCT_DISPLAY[product] || product;
    const ok =
      typeof AppDialog !== "undefined" && typeof AppDialog.confirm === "function"
        ? await AppDialog.confirm(`${warnings.join("\n\n")}\n\nSave the ${fuel} sheet anyway?`, {
            title: `Check ${fuel} readings`,
            confirmLabel: "Save anyway",
            cancelLabel: "Go back and check",
          })
        : window.confirm(`${warnings.join("\n\n")}\n\nSave the ${fuel} sheet anyway?`);
    if (!ok) {
      resetButton();
      return { status: "cancelled", message: "Not saved: you chose to check the readings first." };
    }
  }

  // Insert or update in one server call (row lock, IST date, finished-row rule).
  const row = { ...payload };
  delete row.date;
  delete row.product;
  const { error: saveError } = await window.supabaseClient.rpc("save_dsr_meter_row", {
    p_product: product,
    p_date: payload.date,
    p_row: row,
    p_request_id: formRequestId(form, payload),
  });
  if (!saveError) clearFormRequestId(form);

  if (saveError) {
    resetButton();
    errorEl?.classList.remove("dsr-meter-locked-msg");
    AppError.handle(saveError, { target: errorEl, form });
    return { status: "failed", message: AppError.getUserMessage(saveError) };
  }

  meterDrafts[product]?.markClean();
  finishRecordFormSave(form, { date: payload.date }, {
    date: meterDateStorageKey(product),
  });
  invalidateShiftAggregateCache(payload.date);
  resetButton();

  // Push daily openings into morning shift rows; afternoon closings when afternoon exists
  let syncFailed = false;
  try {
    const { error: syncErr } = await window.supabaseClient.rpc("sync_shift_meters_from_dsr", {
      p_date: payload.date,
      // p_shift omitted = null (all shifts).
    });
    if (syncErr) throw syncErr;
  } catch (syncErr) {
    syncFailed = true;
    AppError.report(syncErr, { context: "meterReading.syncShiftFromDaily", product });
  }

  await refreshMeterFormForSelectedDate(product, form);
  renderMeterWarnings(product, []);
  let resultMessage = "Saved.";
  successEl?.classList.remove("hidden");
  if (successEl) {
    if (syncFailed) {
      resultMessage = "Saved, but shift meter sync failed — check the shift register.";
      successEl.textContent =
        "Entry saved, but shift meter sync failed — check the shift register.";
    } else {
      const hasReceipts = Number(payload.receipts) > 0;
      if (hasReceipts && currentUserRole === "admin") {
        resultMessage = "Saved. Receipts recorded — enter the buying price under Purchase cost.";
        setHtml(
          successEl,
          html`Entry saved. Receipts recorded — <a href="#purchase-cost">Enter pre-VAT ₹/KL under Purchase cost</a> to calculate profit from this day until the next receipt.`
        );
      } else if (hasReceipts) {
        resultMessage = "Saved. Receipts recorded — an admin can enter the buying price.";
        successEl.textContent =
          "Entry saved. Receipts recorded — an admin can enter pre-VAT ₹/KL under Meter reading → Purchase cost to calculate profit.";
      } else {
        successEl.textContent = "Entry saved successfully.";
      }
    }
  }
  loadReadingHistory(product, true); // Reset pagination to show new entry

  // Invalidate cache so dashboard reflects new DSR immediately
  if (typeof AppCache !== "undefined" && AppCache) {
    CacheInvalidation.invalidate("dsr");
  }
  return { status: "saved", message: resultMessage };
}

/** Labels used the first time a fuel is named in messages on this page. */
const PRODUCT_DISPLAY = { petrol: "Petrol (MS)", diesel: "Diesel (HSD)" };

/** How many times the usual day's sale counts as unusual (non-blocking warning). */
const UNUSUAL_SALE_FACTOR = 3;

/** Editable number fields on the daily sheet that must be ≥ 0. */
const NON_NEGATIVE_FIELD_RE = /^(opening_pump\d+_nozzle\d+|closing_pump\d+_nozzle\d+|testing|dip_reading|stock|receipts|opening_stock|petrol_rate|diesel_rate)$/;

/** tank_capacity from the last loaded DSR row, per product (fallback when settings have none). */
const rowTankCapacity = { petrol: "", diesel: "" };

/**
 * Litres from a capacity label such as "15KL", "20 KL" or "15000L".
 * @param {unknown} raw
 * @returns {number | null}
 */
/** Tank capacity in litres: Settings → pumps, else the DSR row's tank_capacity, else 15/20 KL. */
function getTankCapacityLitres(product) {
  /** @type {any} */
  const pumps = typeof PumpSettings !== "undefined" ? PumpSettings.getPumpConfig() : null;
  return (
    parseTankCapacityLitres(pumps?.[product]?.tankCapacity) ||
    parseTankCapacityLitres(rowTankCapacity[product]) ||
    (product === "diesel" ? 20000 : 15000)
  );
}

/** In-flight or settled "usual daily sale" lookups keyed by product + date. */
const usualDailySaleCache = new Map();

/**
 * Average total sales (L) over the last 14 saved days before dateStr; null when unknown.
 * @param {string} product
 * @param {string} dateStr
 * @returns {Promise<number | null>}
 */
function fetchUsualDailySale(product, dateStr) {
  if (!dateStr) return Promise.resolve(null);
  const key = `${product}:${dateStr}`;
  if (usualDailySaleCache.has(key)) return usualDailySaleCache.get(key);
  const table = DSR_TABLE[product] || "dsr_petrol";
  const pending = (async () => {
    try {
      const { data, error } = await window.supabaseClient
        .from(table)
        .select("date, total_sales")
        .lt("date", dateStr)
        .gt("total_sales", 0)
        .order("date", { ascending: false })
        .limit(14);
      if (error) {
        usualDailySaleCache.delete(key);
        AppError.report(error, { context: "fetchUsualDailySale", product });
        return null;
      }
      const values = (data || []).map((r) => Number(r.total_sales)).filter((v) => Number.isFinite(v) && v > 0);
      // A few days are not enough to call anything "unusual".
      if (values.length < 3) return null;
      return values.reduce((a, b) => a + b, 0) / values.length;
    } catch (err) {
      // Network throw: don't cache the failure for the rest of the page's life.
      usualDailySaleCache.delete(key);
      AppError.report(err, { context: "fetchUsualDailySale", product });
      return null;
    }
  })();
  usualDailySaleCache.set(key, pending);
  return pending;
}

/**
 * Hard problems (block save): bad numbers, negatives, closing < opening, testing > sales.
 * @param {string} product
 * @param {HTMLFormElement} form
 * @param {string} [onlyField] - check only problems related to this field name
 * @returns {{ message: string, field: HTMLInputElement | null } | null}
 */
function findMeterSheetProblem(product, form, onlyField) {
  const problems = listMeterSheetProblems(product, form, onlyField);
  return problems[0] || null;
}

/**
 * @param {string} product
 * @param {HTMLFormElement} form
 * @param {string} [onlyField]
 * @returns {{ message: string, field: HTMLInputElement | null }[]}
 */
function listMeterSheetProblems(product, form, onlyField) {
  /** @type {{ message: string, field: HTMLInputElement | null }[]} */
  const problems = [];
  const input = (name) => /** @type {HTMLInputElement | null} */ (getFormFieldInput(form, name));
  const related = (...names) => !onlyField || names.includes(onlyField);

  form.querySelectorAll("input[name]").forEach((node) => {
    const el = /** @type {HTMLInputElement} */ (node);
    if (el.readOnly || !NON_NEGATIVE_FIELD_RE.test(el.name) || !related(el.name)) return;
    const raw = el.value.trim().replace(/,/g, "");
    if (raw === "") return;
    const n = Number(raw);
    if (!Number.isFinite(n)) problems.push({ message: "Enter a number, for example 1234.50.", field: el });
    else if (n < 0) problems.push({ message: "This cannot be below zero.", field: el });
  });

  const config = PUMP_CONFIG[product] || PUMP_CONFIG.petrol;
  for (let p = 1; p <= config.pumps; p++) {
    for (let n = 1; n <= config.nozzlesPerPump; n++) {
      const openName = `opening_pump${p}_nozzle${n}`;
      const closeName = `closing_pump${p}_nozzle${n}`;
      if (!related(openName, closeName)) continue;
      const closeEl = input(closeName);
      if (!closeEl || closeEl.value.trim() === "") continue;
      if (toNumber(closeEl.value) < toNumber(input(openName)?.value)) {
        problems.push({ message: `Closing must be ≥ opening for Pump ${p} · Nozzle ${n}.`, field: closeEl });
      }
    }
  }

  const testingEl = input("testing");
  if (testingEl && related("testing", ...getClosingMeterFields(config))) {
    if (toNumber(testingEl.value) > toNumber(input("total_sales")?.value)) {
      problems.push({ message: "Testing cannot exceed total sales.", field: testingEl });
    }
  }
  return problems;
}

/**
 * Soft warnings (save after confirm): sale above tank capacity or far above a usual day.
 * @param {string} product
 * @param {HTMLFormElement} form
 * @returns {Promise<string[]>}
 */
async function collectMeterSheetWarnings(product, form) {
  const warnings = [];
  const fuel = PRODUCT_DISPLAY[product] || product;
  const cap = getTankCapacityLitres(product);
  const totalSales = getNumber(form, "total_sales");
  const stock = getNumber(form, "stock");
  const receipts = getNumber(form, "receipts");
  const L = (v) => `${formatQuantity(v)} L`;

  if (totalSales > cap) {
    warnings.push(`${fuel}: ${L(totalSales)} sold is more than the whole tank (${L(cap)}). Check the closing meter readings.`);
  }
  if (stock > cap) {
    warnings.push(`${fuel}: dip stock ${L(stock)} is more than the tank holds (${L(cap)}). Check the tank chart.`);
  }
  if (receipts > cap) {
    warnings.push(`${fuel}: receipts ${L(receipts)} are more than the tank holds (${L(cap)}).`);
  }

  const dateStr = /** @type {HTMLInputElement | null} */ (form.querySelector("input[name='date']"))?.value || "";
  if (totalSales > 0 && dateStr) {
    /** @type {number | null} */
    let usual = null;
    try {
      usual = await fetchUsualDailySale(product, dateStr);
    } catch (_) {
      usual = null;
    }
    if (usual && totalSales > usual * UNUSUAL_SALE_FACTOR) {
      warnings.push(
        `${fuel}: ${L(totalSales)} sold is more than ${UNUSUAL_SALE_FACTOR}× a usual day (about ${L(Math.round(usual))}). Check the closing meter readings.`
      );
    }
  }
  return warnings;
}

function renderMeterWarnings(product, warnings) {
  const box = document.getElementById(`dsr-warning-${product}`);
  if (!box) return;
  box.textContent = warnings.join(" ");
  box.classList.toggle("hidden", !warnings.length);
}

/** Error under one field without moving focus (blur checks must not trap the cursor). */
function markMeterFieldProblem(el, message) {
  const id = `${el.id || el.name}-error`;
  let note = document.getElementById(id);
  if (!note) {
    note = document.createElement("p");
    note.id = id;
    note.className = "field-error";
    const host = el.closest(".tank-field, td, .form-field") || el.parentElement;
    host?.appendChild(note);
  }
  note.textContent = message;
  el.classList.add("is-invalid");
  el.setAttribute("aria-invalid", "true");
  const described = new Set((el.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean));
  described.add(id);
  el.setAttribute("aria-describedby", [...described].join(" "));
}

function clearMeterFieldProblem(el) {
  const id = `${el.id || el.name}-error`;
  document.getElementById(id)?.remove();
  el.classList.remove("is-invalid");
  el.removeAttribute("aria-invalid");
  const described = (el.getAttribute("aria-describedby") || "").split(/\s+/).filter((t) => t && t !== id);
  if (described.length) el.setAttribute("aria-describedby", described.join(" "));
  else el.removeAttribute("aria-describedby");
}

/**
 * Drop every field error and the sheet error. Values set from code don't fire
 * input/change, so errors from a failed save on one date would stay on the next.
 * @param {string} product
 * @param {HTMLFormElement} form
 */
function clearMeterFormErrors(product, form) {
  form.querySelectorAll("input, select, textarea").forEach((el) => {
    AppError.clearFieldError(el);
    clearMeterFieldProblem(el);
  });
  form.querySelectorAll(".field-error").forEach((note) => note.remove());
  const errorEl = document.getElementById(`dsr-error-${product}`);
  if (errorEl) {
    errorEl.textContent = "";
    errorEl.classList.remove("dsr-meter-locked-msg");
    errorEl.classList.add("hidden");
  }
  renderMeterWarnings(product, []);
}

/** Check each field when the user leaves it; show capacity / unusual-sale warnings live. */
function bindMeterBlurValidation(product, form) {
  form.addEventListener("focusout", (event) => {
    const el = /** @type {HTMLInputElement | null} */ (event.target);
    if (!el || el.tagName !== "INPUT" || !el.name || el.readOnly || el.name === "date") return;
    if (form.classList.contains("dsr-meter-supervisor-locked")) return;
    updateDerivedFields(form);

    // Re-check every field this one affects (e.g. an opening change can fix its closing).
    const problems = listMeterSheetProblems(product, form, el.name);
    const touched = new Set([el]);
    const config = PUMP_CONFIG[product] || PUMP_CONFIG.petrol;
    const pair = el.name.match(/^(opening|closing)_(pump\d+_nozzle\d+)$/);
    if (pair) {
      const other = getFormFieldInput(form, `${pair[1] === "opening" ? "closing" : "opening"}_${pair[2]}`);
      if (other) touched.add(other);
    }
    if (/^closing_/.test(el.name) || el.name === "testing") {
      const testingEl = getFormFieldInput(form, "testing");
      if (testingEl) touched.add(testingEl);
      getClosingMeterFields(config).forEach((n) => {
        const c = getFormFieldInput(form, n);
        if (c) touched.add(c);
      });
    }
    touched.forEach((field) => {
      const hit = problems.find((p) => p.field === field);
      if (hit) markMeterFieldProblem(field, hit.message);
      else clearMeterFieldProblem(field);
    });

    void collectMeterSheetWarnings(product, form).then((w) => renderMeterWarnings(product, w));
  });
}

/** Tap-to-explain tips: a button with aria-expanded toggles the panel named in aria-controls. */
function initMeterTips() {
  document.querySelectorAll("[data-tip-toggle]").forEach((node) => {
    const btn = /** @type {HTMLButtonElement} */ (node);
    const panel = document.getElementById(btn.getAttribute("aria-controls") || "");
    if (!panel) return;
    btn.addEventListener("click", () => {
      const open = btn.getAttribute("aria-expanded") !== "true";
      btn.setAttribute("aria-expanded", String(open));
      panel.hidden = !open;
    });
  });
}

/** Selected date for Finish day: the Petrol (MS) sheet's date. */
function finishDayDate() {
  return /** @type {HTMLInputElement | null} */ (document.querySelector("#dsr-form-petrol input[name='date']"))?.value || "";
}

function syncFinishDayDateLabel() {
  const label = document.getElementById("meter-finish-day-date");
  const date = finishDayDate();
  if (label) label.textContent = date ? formatDisplayDate(date) : "the selected date";
}

/**
 * One button for the end of the day: save the shift register (when it has unsaved edits for
 * this date), then the Petrol (MS) and Diesel (HSD) sheets, one after the other.
 */
function initFinishDay() {
  const btn = /** @type {HTMLButtonElement | null} */ (document.getElementById("meter-finish-day-btn"));
  const statusEl = document.getElementById("meter-finish-day-status");
  if (!btn || !statusEl) return;

  PRODUCTS.forEach((product) => {
    const dateInput = document.querySelector(`#dsr-form-${product} input[name='date']`);
    dateInput?.addEventListener("change", syncFinishDayDateLabel);
  });
  syncFinishDayDateLabel();

  /** @type {{ label: string, status: string, message: string }[]} */
  let lines = [];
  const render = () => {
    statusEl.classList.toggle("hidden", !lines.length);
    setHtml(
      statusEl,
      lines.map(
        (l) => html`<li class="meter-finish-day-line meter-finish-day-line--${l.status}">
          <strong>${l.label}:</strong> ${l.message}
        </li>`
      )
    );
  };

  btn.addEventListener("click", async () => {
    if (btn.dataset.busy === "1") return;
    const date = finishDayDate();
    const dieselDate =
      /** @type {HTMLInputElement | null} */ (document.querySelector("#dsr-form-diesel input[name='date']"))?.value || "";
    lines = [];
    if (!date) {
      lines.push({ label: "Finish day", status: "failed", message: "Choose a reading date on the Petrol (MS) sheet first." });
      render();
      return;
    }
    if (dieselDate !== date) {
      lines.push({
        label: "Finish day",
        status: "failed",
        message: `The Petrol (MS) sheet is on ${formatDisplayDate(date)} but the Diesel (HSD) sheet is on ${formatDisplayDate(dieselDate)}. Set both to the same date.`,
      });
      render();
      return;
    }

    btn.dataset.busy = "1";
    btn.disabled = true;
    btn.textContent = "Saving…";
    try {
      // 1. Shift register: only when it shows this date and has unsaved edits.
      if (typeof MeterShiftReading !== "undefined" && typeof MeterShiftReading.hasUnsavedShift === "function") {
        const shown = MeterShiftReading.getDisplayedShift?.() || { date: "", shift: "" };
        if (shown.date === date && MeterShiftReading.hasUnsavedShift()) {
          lines.push({ label: "Shift register", status: "pending", message: "Saving…" });
          render();
          const ok = await MeterShiftReading.save();
          lines[lines.length - 1] = ok
            ? { label: "Shift register", status: "saved", message: "Saved." }
            : {
                label: "Shift register",
                status: "failed",
                message: "Not saved — see the message on the Shift register tab. Petrol and diesel sheets were not saved.",
              };
          render();
          if (!ok) return;
        } else {
          lines.push({ label: "Shift register", status: "skipped", message: "No unsaved changes." });
          render();
        }
      }

      // 2. Petrol (MS), then 3. Diesel (HSD): each through save_dsr_meter_row.
      for (const product of PRODUCTS) {
        const form = /** @type {HTMLFormElement | null} */ (document.getElementById(`dsr-form-${product}`));
        const label = PRODUCT_DISPLAY[product];
        if (!form) continue;
        lines.push({ label, status: "pending", message: "Saving…" });
        render();
        let result;
        try {
          result = await saveMeterSheet(product, form);
        } catch (err) {
          AppError.report(err, { context: "meterReading.finishDay", product });
          result = { status: "failed", message: AppError.getUserMessage(err) };
        }
        const message =
          result.status === "failed"
            ? `Not saved — ${result.message} Open the ${label} tab to fix it.`
            : result.message;
        lines[lines.length - 1] = { label, status: result.status, message };
        render();
      }
    } finally {
      btn.dataset.busy = "0";
      btn.disabled = false;
      btn.textContent = "Finish day";
    }
  });
}

/** Fetch prior-day dip stock (L) for opening stock. Skips incomplete rows with stock=0. */
async function getPreviousDayDipStock(product, dateStr) {
  if (!dateStr || !product) return 0;
  const table = DSR_TABLE[product] || "dsr_petrol";
  // Both rate columns exist on both tables; isDailyMeterEntryComplete reads the product's one.
  // A literal select string lets tsc check the columns.
  const { data, error } = await window.supabaseClient
    .from(table)
    .select("stock, dip_reading, receipts, date, petrol_rate, diesel_rate")
    .lt("date", dateStr)
    .order("date", { ascending: false })
    .limit(14);

  if (error || !data?.length) return 0;

  for (const row of data) {
    const stock = Number(row.stock);
    if (!Number.isFinite(stock) || stock <= 0) continue;
    // Prefer a finished daily sheet; otherwise any positive dip stock.
    if (isDailyMeterEntryComplete(row, product) || stock > 0) {
      return stock;
    }
  }
  return 0;
}

/**
 * Initialize pagination controls for DSR reading history table
 */
function initMeterPaginationControls(product) {
  mountWindowPager(document.querySelector(`#dsr-table-${product}`)?.closest(".dsr-history"), {
    infoId: `dsr-pagination-info-${product}`,
    backId: `dsr-pagination-back-${product}`,
    moreId: `dsr-load-more-${product}`,
    onBack: () => {
      if (dsrPagination[product].currentPage > 0) {
        dsrPagination[product].currentPage--;
        loadReadingHistory(product, false);
      }
    },
    onMore: () => {
      const totalPages = Math.ceil(dsrPagination[product].totalCount / METER_RECENT_PAGE_SIZE);
      if (dsrPagination[product].currentPage < totalPages - 1) {
        dsrPagination[product].currentPage++;
        loadReadingHistory(product, false);
      }
    },
  });
}

/**
 * PostgREST filter: finished meter sheets only (matches isDailyMeterEntryComplete).
 * @param {string} product - petrol | diesel
 */
function finishedMeterHistoryFilter(product) {
  const rateField = RATE_FIELD_BY_PRODUCT[product] || "petrol_rate";
  return `and(${rateField}.gt.0,dip_reading.neq.0),and(${rateField}.gt.0,stock.gt.0)`;
}

/**
 * Load reading history with pagination support
 * @param {string} product - Product type (petrol/diesel)
 * @param {boolean} reset - If true, resets pagination and clears existing data
 */
async function loadReadingHistory(product, reset = false) {
  const tbody = document.getElementById(`dsr-table-${product}`);
  const loadMoreBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById(`dsr-load-more-${product}`));
  const pagination = dsrPagination[product];

  if (!tbody) return;

  if (pagination.isLoading) return;
  pagination.isLoading = true;

  const colCount = getHistoryColCount(product);

  if (reset) {
    pagination.currentPage = 0;
    pagination.totalCount = 0;
    tbody.innerHTML = `<tr><td colspan='${colCount}' class='muted'>Loading recent readings…</td></tr>`;
  }

  if (loadMoreBtn) {
    loadMoreBtn.disabled = true;
    loadMoreBtn.textContent = "Loading…";
  }

  try {
    const config = PUMP_CONFIG[product] || PUMP_CONFIG.petrol;
    const pumpCols = Array.from({ length: config.pumps }, (_, i) => `sales_pump${i + 1}`).join(", ");
    const selectCols = `id, date, ${pumpCols}, total_sales, testing, dip_reading, stock, petrol_rate, diesel_rate, remarks`;
    const rangeStart = pagination.currentPage * METER_RECENT_PAGE_SIZE;
    const rangeEnd = rangeStart + METER_RECENT_PAGE_SIZE - 1;
    const table = DSR_TABLE[product] || "dsr_petrol";
    const completeOr = finishedMeterHistoryFilter(product);

    let data;
    let error;

    if (reset) {
      const [countRes, pageRes] = await runAppRequest(`${product} meter history`, () =>
        Promise.all([
          supabaseClient
            .from(table)
            .select("id", { count: "exact", head: true })
            .or(completeOr),
          supabaseClient
            .from(table)
            .select(selectCols)
            .or(completeOr)
            .order("date", { ascending: false })
            .range(rangeStart, rangeEnd),
        ])
      );

      if (!countRes.error) {
        pagination.totalCount = countRes.count || 0;
      }
      data = pageRes.data;
      error = pageRes.error || countRes.error;
    } else {
      const pageRes = await runAppRequest(`${product} meter history`, () =>
        supabaseClient
          .from(table)
          .select(selectCols)
          .or(completeOr)
          .order("date", { ascending: false })
          .range(rangeStart, rangeEnd)
      );
      data = pageRes.data;
      error = pageRes.error;
    }

    if (error) {
      if (reset) {
        renderTableRetryRow(tbody, colCount, AppError.getUserMessage(error), () =>
          loadReadingHistory(product, true)
        );
      }
      AppError.report(error, { context: "loadReadingHistory", product });
      resetPaginationLoading(pagination, loadMoreBtn);
      updateDsrPaginationUI(product);
      return;
    }

    const dataRows = data || [];

    if (reset && dataRows.length === 0) {
      tbody.innerHTML = `<tr><td colspan='${colCount}' class='muted'>No readings saved yet.</td></tr>`;
      pagination.isLoading = false;
      updateDsrPaginationUI(product);
      return;
    }

    if (!reset && dataRows.length === 0) {
      tbody.innerHTML = `<tr><td colspan='${colCount}' class='muted'>No more readings on this page.</td></tr>`;
      pagination.isLoading = false;
      updateDsrPaginationUI(product);
      return;
    }

    const pumpColNames = Array.from({ length: config.pumps }, (_, i) => `sales_pump${i + 1}`);
    const isAdmin = currentUserRole === "admin";
    tbody.innerHTML = dataRows
      .map((row) => {
        const rate = product === "petrol" ? row.petrol_rate : row.diesel_rate;
        const pumpCells = pumpColNames.map((col) => `<td>${formatQuantity(row[col])}</td>`).join("");
        const actionsCell = isAdmin
          ? `<td>${AdminDelete.buttonHtml({
              selector: "dsr-delete-entry",
              data: { id: row.id, product, date: row.date },
              title: "Delete meter entry (admin)",
            })}</td>`
          : "";
        return `<tr>
          <td>${row.date}</td>
          ${pumpCells}
          <td>${formatQuantity(row.total_sales)}</td>
          <td>${formatQuantity(row.testing)}</td>
          <td>${Number(row.dip_reading) ? formatQuantity(row.dip_reading) : "—"}</td>
          <td>${Number(row.stock) ? formatQuantity(row.stock) : "—"}</td>
          <td>${rate ? formatCurrency(rate) : "—"}</td>
          <td>${escapeHtml(row.remarks ?? "—")}</td>
          ${actionsCell}
        </tr>`;
      })
      .join("");
  } catch (err) {
    if (reset && !isCancelledRequestError(err)) {
      const errColCount = getHistoryColCount(product);
      renderTableRetryRow(tbody, errColCount, AppError.getUserMessage(err), () =>
        loadReadingHistory(product, true)
      );
    }
    if (!isCancelledRequestError(err)) {
      AppError.report(err, { context: "loadReadingHistory", product });
    }
  } finally {
    pagination.isLoading = false;
    updateDsrPaginationUI(product);
  }
}

/**
 * Update pagination UI elements for DSR reading history (info text, Back, Load more).
 */
function updateDsrPaginationUI(product) {
  const pagination = dsrPagination[product];
  const total = pagination.totalCount;
  syncWindowPager({
    info: document.getElementById(`dsr-pagination-info-${product}`),
    back: /** @type {HTMLButtonElement | null} */ (document.getElementById(`dsr-pagination-back-${product}`)),
    more: /** @type {HTMLButtonElement | null} */ (document.getElementById(`dsr-load-more-${product}`)),
    page: pagination.currentPage,
    pageSize: METER_RECENT_PAGE_SIZE,
    total,
    singlePageText: total > 0 ? `Showing all ${total} entries` : "",
    moreLabel: "Load more",
  });
}

// --- DSR prefill: fetch and apply helpers ---

/**
 * Fetches the DSR row to use for prefill: previous day if present, else latest before selected date.
 * @param {string} product - petrol | diesel
 * @param {string} selectedDateStr - YYYY-MM-DD
 * @param {string} selectCols - Comma-separated column names to select
 * @returns {Promise<{ row: object | null, error: Error | null }>}
 */
async function fetchDsrRowForPrefill(product, selectedDateStr, selectCols) {
  const prevDateStr = addDaysToDateString(selectedDateStr, -1);
  const table = DSR_TABLE[product] || "dsr_petrol";

  const { data: prevDayData, error: prevError } = await window.supabaseClient
    .from(table)
    .select(selectCols)
    .eq("date", prevDateStr)
    .maybeSingle();

  if (prevError) {
    AppError.report(prevError, { context: "fetchDsrRowForPrefill", product });
    return { row: null, error: prevError };
  }
  if (prevDayData) return { row: prevDayData, error: null };

  const { data: lastData, error: lastError } = await window.supabaseClient
    .from(table)
    .select(selectCols)
    .lt("date", selectedDateStr)
    .order("date", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (lastError) {
    AppError.report(lastError, { context: "fetchDsrRowForPrefill", product });
    return { row: null, error: lastError };
  }
  return { row: lastData, error: null };
}

/**
 * If the rate field is empty or zero, fill from the last entered selling rate.
 */
async function ensureMeterRatePrefill(product, form) {
  const rateField = RATE_FIELD_BY_PRODUCT[product];
  if (!rateField) return;
  const input = form.querySelector(`[name="${rateField}"]`);
  if (!input) return;
  const current = Number(input.value);
  if (Number.isFinite(current) && current > 0) return;
  const last = await DsrQueries.fetchLastDsrRate(product);
  if (last) applyRateToForm(form, product, last.rate);
}

/**
 * Applies opening meter values to the form from a DSR row, or "0.00" if no row.
 * @param {HTMLFormElement} form
 * @param {object | null} row - DSR row with closing_pump*_nozzle* fields
 * @param {{ pumps: number, nozzlesPerPump: number }} config
 */
function applyOpeningMeterToForm(form, row, config) {
  const closingFields = getClosingMeterFields(config);
  for (const closingKey of closingFields) {
    const openingKey = closingKey.replace("closing_", "opening_");
    const input = /** @type {HTMLInputElement | null} */ (form.querySelector(`[name="${openingKey}"]`));
    if (!input) continue;

    let value = "0.00";
    if (row) {
      const v = row[closingKey];
      if (v != null && Number.isFinite(Number(v))) value = Number(v).toFixed(2);
    }
    input.value = value;
  }
}

/**
 * Sets the rate input on the form if value is a valid number.
 * @param {HTMLFormElement} form
 * @param {string} product - petrol | diesel
 * @param {number | null} rateValue
 */
function applyRateToForm(form, product, rateValue) {
  const rateField = RATE_FIELD_BY_PRODUCT[product];
  if (!rateField) return;
  const input = /** @type {HTMLInputElement | null} */ (form.querySelector(`[name="${rateField}"]`));
  if (!input || rateValue == null || !Number.isFinite(rateValue) || rateValue <= 0) return;
  input.value = rateValue.toFixed(2);
}

/**
 * Prefill opening meter and rate from previous/last DSR. Opening uses previous day, else latest before date; if none, opening is zero. Rate uses that row or last entered rate.
 * @param {string} product - petrol | diesel
 * @param {HTMLFormElement} form - The DSR reading form
 */
async function prefillOpeningFromPreviousDay(product, form) {
  const dateInput = /** @type {HTMLInputElement | null} */ (form.querySelector("input[name='date']"));
  if (!dateInput?.value) return;

  const selectedDateStr = dateInput.value;
  const config = PUMP_CONFIG[product] || PUMP_CONFIG.petrol;
  const rateField = RATE_FIELD_BY_PRODUCT[product];
  const closingFields = getClosingMeterFields(config);
  const selectCols = closingFields.join(", ") + (rateField ? ", " + rateField : "");

  const { row, error } = await fetchDsrRowForPrefill(product, selectedDateStr, selectCols);
  if (error) return;

  applyOpeningMeterToForm(form, row, config);

  const priorRate = row?.[rateField] != null ? Number(row[rateField]) : NaN;
  const needsRateFallback = !Number.isFinite(priorRate) || priorRate <= 0;

  const [openingStock, rateFallback] = await Promise.all([
    getPreviousDayDipStock(product, selectedDateStr),
    needsRateFallback ? DsrQueries.fetchLastDsrRate(product) : Promise.resolve(null),
  ]);

  const openingStockInput = getFormFieldInput(form, "opening_stock");
  if (openingStockInput) {
    openingStockInput.value = openingStock > 0 ? openingStock.toFixed(2) : "";
  }

  applyRateToForm(
    form,
    product,
    needsRateFallback ? rateFallback?.rate ?? null : priorRate
  );

  updateDerivedFields(form);
}

function meterDateStorageKey(product) {
  return product === "petrol" ? RECORD_DATE_KEYS.dsrPetrol : RECORD_DATE_KEYS.dsrDiesel;
}

/** The shift register and both daily sheets are one day's work: their date inputs. */
const METER_DATE_INPUT_IDS = ["shift-meter-date", "petrol-reading-date", "diesel-reading-date"];

/**
 * One date for the whole page. Changing the date in any section moves the other two, so
 * Finish day (which reads the MS sheet's date) and the shift register can no longer
 * silently disagree. Each input still fires its own change handler, so every section
 * reloads for the new date; only inputs whose value moves get an event (no loop).
 */
function linkMeterDates() {
  let syncing = false;
  document.addEventListener("change", (event) => {
    const source = /** @type {HTMLInputElement} */ (event.target);
    if (syncing || !source || !METER_DATE_INPUT_IDS.includes(source.id) || !source.value) return;
    syncing = true;
    try {
      for (const id of METER_DATE_INPUT_IDS) {
        const input = /** @type {HTMLInputElement | null} */ (document.getElementById(id));
        if (!input || input === source || input.value === source.value) continue;
        input.value = source.value;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
    } finally {
      syncing = false;
    }
  });

  // Rates are typed once: a shift-register rate fills the same day's daily sheet when the
  // sheet's rate is still empty (an entered sheet rate is never overwritten).
  for (const product of PRODUCTS) {
    document.addEventListener("change", (event) => {
      const source = /** @type {HTMLInputElement} */ (event.target);
      if (source?.id !== `shift-meter-rate-${product}`) return;
      const rate = Number(String(source.value || "").replace(/,/g, ""));
      const form = /** @type {HTMLFormElement | null} */ (document.getElementById(`dsr-form-${product}`));
      const sheetDate = /** @type {HTMLInputElement | null} */ (form?.querySelector("input[name='date']"));
      const shiftDate = /** @type {HTMLInputElement | null} */ (document.getElementById("shift-meter-date"));
      const rateInput = /** @type {HTMLInputElement | null} */ (
        form?.querySelector(`[name="${RATE_FIELD_BY_PRODUCT[product]}"]`)
      );
      if (!form || !rateInput || rateInput.value.trim() || !(rate > 0)) return;
      if (sheetDate?.value !== shiftDate?.value) return;
      applyRateToForm(form, product, rate);
      updateDerivedFields(form);
    });
  }
}

function initMeterFormDate(form, product) {
  const dateInput = form.querySelector("input[name='date']");
  if (dateInput) initPersistedDateInput(dateInput, meterDateStorageKey(product), { urlParam: "date" });
}

function toNumber(value) {
  // Same parsing as listMeterSheetProblems: "12,000" / "1,23,456.00" are valid en-IN input.
  const num = Number(typeof value === "string" ? value.trim().replace(/,/g, "") : value ?? 0);
  return Number.isFinite(num) ? num : 0;
}

/**
 * Opening stock on meter forms uses id `{product}-opening-stock-inline` (see meter-reading.html).
 * Resolves inside the form so diesel/petrol stay independent.
 * @param {HTMLFormElement} form
 * @returns {HTMLInputElement | null}
 */
function getMeterReadingOpeningStockInput(form) {
  if (!form?.id?.startsWith("dsr-form-")) {
    return form?.querySelector('input[name="opening_stock"]') ?? null;
  }
  const product = form.id.slice("dsr-form-".length);
  const idSel =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? `#${CSS.escape(product)}-opening-stock-inline`
      : `#${product}-opening-stock-inline`;
  return form.querySelector(idSel) || form.querySelector('input[name="opening_stock"]');
}

function getFormFieldInput(form, name) {
  if (name === "opening_stock") {
    const meterOpening = getMeterReadingOpeningStockInput(form);
    if (meterOpening) return meterOpening;
  }
  return form.querySelector(`[name="${name}"]`);
}

function updateDerivedFields(form) {
  const product = form.id?.replace("dsr-form-", "") || "petrol";
  const config = PUMP_CONFIG[product] || PUMP_CONFIG.petrol;
  const { pumps, nozzlesPerPump } = config;

  const salesByPump = [];
  for (let p = 1; p <= pumps; p++) {
    let pumpSales = 0;
    for (let n = 1; n <= nozzlesPerPump; n++) {
      const opening = getNumber(form, `opening_pump${p}_nozzle${n}`);
      const closing = getNumber(form, `closing_pump${p}_nozzle${n}`);
      pumpSales += Math.max(closing - opening, 0);
    }
    salesByPump.push(pumpSales);
    setNumber(form, `sales_pump${p}`, pumpSales);
  }

  const totalSales = salesByPump.reduce((a, b) => a + b, 0);
  const testing = getNumber(form, "testing");
  const stock = getNumber(form, "stock");
  const openingStock = getNumber(form, "opening_stock");
  const receipts = getNumber(form, "receipts");
  const netSale = totalSales - testing;
  const totalStock = openingStock + receipts;
  const variation = stock - (totalStock - netSale);

  setNumber(form, "total_sales", totalSales);
  setNumber(form, "net_sale", netSale);
  setNumber(form, "total_stock", totalStock);
  setNumber(form, "variation", variation);
}

function getNumber(form, name) {
  const input = getFormFieldInput(form, name);
  if (!input) return 0;
  return toNumber(input.value);
}

function setNumber(form, name, value) {
  const input = getFormFieldInput(form, name);
  if (!input) return;
  if (!Number.isFinite(value)) {
    input.value = "";
    return;
  }
  input.value = value.toFixed(2);
}

// Expose for shift register → MS/HSD form refresh
window.MeterReadingForms = {
  refreshForShiftDate: refreshMeterFormsForShiftDate,
};

bindLiveRefresh(
  () => {
    PRODUCTS.forEach((product) => {
      resetPaginationLoading(dsrPagination[product], document.getElementById(`dsr-load-more-${product}`));
    });
    void Promise.all(PRODUCTS.map((product) => loadReadingHistory(product, true)));
    // Re-read the meter forms too, unless the operator has typed into one.
    PRODUCTS.forEach((product) => {
      const form = document.getElementById(`dsr-form-${product}`);
      if (form && !meterDrafts[product]?.isDirty()) void refreshMeterFormForSelectedDate(product, form);
    });
    if (typeof MeterShiftReading !== "undefined" && isSettingsPanelActive("shift-readings")) {
      void MeterShiftReading.init({ isAdmin: currentUserRole === "admin", userId: currentUserId });
    }
    if (currentUserRole === "admin" && isSettingsPanelActive("purchase-cost")) {
      const listEl = document.getElementById("purchase-cost-missing-list");
      const dirty =
        typeof BuyingPriceEntry?.hasUnsavedEdits === "function" &&
        BuyingPriceEntry.hasUnsavedEdits(listEl);
      if (!dirty) void ensurePurchaseCostLoaded({ force: true });
    }
  },
  { match: () => document.body.classList.contains("meter-reading-page") }
);
