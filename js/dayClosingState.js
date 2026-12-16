// @ts-check
/* global requireAuth, applyRoleVisibility, formatCurrency, AppCache, AppError, AppDialog, getLocalDateString, toLocalDateString, escapeHtml, AdminDelete, CacheInvalidation, initPersistedDateInput, savePersistedDate, addDaysToDateString, PumpSettings, loadPumpSettings, formatFuelBadge, formatDisplayDate, PrintUtils, computeDayClosingShort, bindUnsavedDraft, LOOKUP_ROW_LIMIT, fetchAllRows, dcMoney, computeOpenShiftCredit, debounce, initPageSections, bindLiveRefresh, isSettingsPanelActive, formRequestId, clearFormRequestId, shareText */

/**
 * Day closing page state shared by day-closing*.js (classic globals; loaded first).
 * Every top-level `let` the page scripts share lives here, so each file only reads/writes it.
 */

/** @type {any} */
let dayClosingBreakdown = null;
let isAdmin = false;
let dcBreakdownRequestId = 0;
let dcCertifyInFlight = false;
let dcCertifyPromptOpen = false;
let dcDetailsCache = { date: null, collection: null, credit: null, expenses: null };
/** @type {{ date: string | null, data: any, promise: Promise<any> | null }} */
let dcSettleMapsCache = { date: null, data: null, promise: null };
/** @type {{ date: string | null, data: any, promise: Promise<any> | null }} */
let dcShiftChannelCache = { date: null, data: null, promise: null };
/** @type {string | null} */
let dcCloseLoadedDate = null;
/** @type {string | null} */
let dcStepPendingDate = null;
/** Date a Prev/Next click is moving to. Ignores a date-input revert while this is set. */
/** @type {string | null} */
let dcStepTarget = null;
let dcCommittingDate = false;
/** @type {Record<string, string> | null} */
let expenseCategoryLabels = null;
/** @type {any} */
let dcDom = null;
/** Typed night cash / phone pay / remarks for the loaded date, kept on this device. */
/** @type {any} */
let dcDraft = null;
let dcRegisterPrintRows = [];
/** @type {any} */
let dcRegisterPrintRange = null;
const dcBreakdownEls = {};
const DC_LOADING = "…";
const DC_EMPTY = "—";

const DC_DETAIL_KINDS = ["collection", "credit", "expenses"];
const DC_LEGACY_EXPENSE_LABELS = {
  miscellanious: "Miscellaneous",
  mstest: "Miscellaneous",
  hsdtest: "Others",
};
const DC_AMOUNT_COLUMN = {
  label: "Amount",
  format: (row) => formatCurrency(row.amount),
  escape: false,
};
const DC_DETAIL_COLUMNS = {
  collection: [
    { label: "Customer", key: "customer" },
    { label: "Mode", key: "mode" },
    DC_AMOUNT_COLUMN,
  ],
  credit: [
    { label: "Customer", key: "customer" },
    { label: "Fuel", format: (row) => (row.legacy ? "Legacy" : formatFuelBadge(row.fuel)), escape: false },
    { label: "Qty (L)", format: (row) => (row.quantity == null ? "—" : row.quantity.toFixed(3)) },
    DC_AMOUNT_COLUMN,
  ],
  expenses: [
    { label: "Category", key: "category" },
    { label: "Description", key: "description" },
    DC_AMOUNT_COLUMN,
  ],
};

/** @type {any} */
let nccPreviewData = null;
/** @type {any} */
let nccAvailableData = null;
let registerLoadedOnce = false;
