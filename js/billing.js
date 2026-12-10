/* global requireAuth, applyRoleVisibility, formatCurrency, AppCache, AppError, showProgress, hideProgress, ActionProgress, escapeHtml, PumpSettings, loadPumpSettings, readDateRangeFromControls, createDateRangeFilter, getMonthRange, AdminDelete, CacheInvalidation, formatNumericDate, initPersistedDateInput, finishRecordFormSave, getLocalDateString, RECORD_DATE_KEYS, PrintUtils, AppConfig, DriveFiles, formRequestId, clearFormRequestId, syncLoadMorePager, bindUnsavedDraft, initPageSections, LOOKUP_ROW_LIMIT, debounce, formatGstLabel, runAppRequest, renderTableRetryRow, resetPaginationLoading, fetchAllRows, isCancelledRequestError, bindLiveRefresh, isSettingsPanelActive, highlightSavedEntry, DsrQueries, AppDialog */

let productsCache = [];
let billingDraft = null;
let currentAuth = null;
let printAfterSave = false;
let invoiceSaveBusy = false;

const PAGE_SIZE = 20;
let invoicesPagination = { offset: 0, hasMore: true, totalCount: 0, isLoading: false };

document.addEventListener("DOMContentLoaded", async () => {
  await window.configPromise;
  const auth = await requireAuth({
    allowedRoles: ["admin", "supervisor"],
    onDenied: "dashboard.html",
    pageName: "billing",
  });
  if (!auth) return;
  currentAuth = auth;
  applyRoleVisibility(auth.role);

  if (typeof initPageSections === "function") {
    initPageSections({ defaultSection: "create", validSections: ["create", "history"] });
  }

  await loadPumpSettings();
  applyStationLetterhead();
  refreshBillingDriveBanner();

  const dateInput = document.getElementById("invoice-date");
  if (dateInput) initPersistedDateInput(dateInput, RECORD_DATE_KEYS.billingInvoice);

  const partyInput = document.getElementById("party-name");
  const billing = PumpSettings.getCachedSync().billing || {};
  if (partyInput && !partyInput.value) partyInput.placeholder = billing.defaultPartyName || "Cash A/c";

  await loadProducts();
  addItemRow();
  initFormHandlers();
  initQuickBill();
  bindBillingDraft();
  initFilterHandlers();
  loadInvoices(true);
});

// ─── Products ────────────────────────────────────────────────────────────────

async function loadProducts() {
  const { data, error } = await window.supabaseClient
    .from("products")
    .select("id, name, unit, default_rate, gst_percent")
    .eq("is_active", true)
    .order("name")
    .limit(LOOKUP_ROW_LIMIT);

  if (error) {
    AppError.report(error, { context: "loadProducts" });
    return;
  }
  productsCache = data || [];
  populatePartyDatalist();
}

function applyStationLetterhead() {
  const s = PumpSettings.getCachedSync().station || {};
  const brandEl = document.getElementById("print-station-brand");
  if (brandEl) {
    const short = s.brandShort || "Bishnu Priya";
    const accent = s.brandAccent || "Fuels";
    brandEl.innerHTML = `${escapeHtml(short)} <span>${escapeHtml(accent)}</span>`;
  }
  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el && val) el.textContent = val;
  };
  setText("print-station-tagline", s.tagline);
  setText("print-station-address", s.address);
  setText("print-station-email", s.email);
  setText("print-station-mobile", s.mobile);
  setText("print-station-gstin", s.gstin);
  setText("print-station-license", s.license);

  const signFor = document.getElementById("print-sign-for");
  if (signFor) {
    const legal = (s.legalName || "").trim();
    const short = (s.brandShort || "Bishnu Priya").trim();
    const accent = (s.brandAccent || "Fuels").trim();
    const name = (legal || `${short} ${accent}`).toUpperCase();
    signFor.textContent = `FOR ${name}`;
  }
}

/** Fix common fuel product typos on printed invoices. */
function normalizeInvoiceItemName(name) {
  const raw = String(name ?? "").trim();
  if (!raw) return raw;
  const key = raw.toLowerCase();
  const fixes = {
    disel: "Diesel",
    disal: "Diesel",
    deisel: "Diesel",
    diesal: "Diesel",
    pertol: "Petrol",
    petorl: "Petrol",
  };
  return fixes[key] || raw;
}

async function runInvoicePrint(invoiceNumber) {
  const printRoot = document.getElementById("print-invoice");
  if (!printRoot) {
    window.print();
    return;
  }

  let sheetHtml = PrintUtils.applyPrintLogos(printRoot.innerHTML);

  const title = PrintUtils.buildPrintFilename(
    "tax-invoice",
    invoiceNumber || "draft"
  );

  try {
    await PrintUtils.printInIframe({
      title,
      bodyHtml: sheetHtml,
      cssHref: "css/invoice-print.css",
      containerClass: "print-invoice-container",
      iframeTitle: "Invoice print",
      imageSelectors: PrintUtils.PRINT_LOGO_IMAGE_SELECTORS,
      cleanupTimeoutMs: 5000,
      onFallback: () => window.print(),
    });
  } catch (err) {
    AppError?.report?.(err, { context: "runInvoicePrint" });
    window.print();
  }
}

function refreshBillingDriveBanner() {
  const banner = document.getElementById("billing-drive-banner");
  if (!banner || typeof DriveFiles === "undefined") return;
  const local = DriveFiles.localSettings();
  if (local.enabled && local.rootFolderId) {
    banner.classList.add("hidden");
    banner.hidden = true;
    banner.textContent = "";
    return;
  }
  const hint = currentAuth?.role === "admin"
    ? "Enable it in Settings → Integrations so created invoices are archived to Drive."
    : "Ask an admin to enable Google Drive in Settings.";
  banner.className = "smart-alert smart-alert--warning";
  banner.hidden = false;
  banner.classList.remove("hidden");
  banner.textContent = `Google Drive is not fully configured. Invoices still save for GST reports. ${hint}`;
}

async function loadInvoiceWithItems(invoiceId) {
  const { data: invoice, error } = await window.supabaseClient
    .from("invoices")
    .select(
      "id, invoice_number, invoice_date, invoice_type, party_name, party_address, party_gstin, vehicle_no, mobile, km_reading, subtotal, discount, round_off, total_amount, drive_web_view_link"
    )
    .eq("id", invoiceId)
    .single();

  if (error || !invoice) return null;

  const { data: items } = await window.supabaseClient
    .from("invoice_items")
    .select("sl_no, item_name, quantity, unit, rate, gst_percent, amount")
    .eq("invoice_id", invoiceId)
    .order("sl_no")
    .limit(200);

  return { invoice, items: items || [] };
}

async function populatePartyDatalist() {
  const datalist = document.getElementById("party-list");
  if (!datalist) return;

  const { data } = await window.supabaseClient
    .from("invoices")
    .select("party_name")
    .order("created_at", { ascending: false })
    .limit(500);

  const uniqueNames = [...new Set((data || []).map((r) => r.party_name).filter(Boolean))].slice(0, 100);
  datalist.innerHTML = uniqueNames.map(n => `<option value="${escapeHtml(n)}">`).join("");
}

// ─── Line Items ──────────────────────────────────────────────────────────────

let itemCounter = 0;
let itemsTableDelegated = false;
const BILLING_UNITS = ["Pcs", "Ltr", "Kg", "Box", "Set", "Nos"];

function buildUnitOptions(selectedUnit) {
  return BILLING_UNITS.map(
    (unit) => `<option value="${unit}" ${unit === selectedUnit ? "selected" : ""}>${unit}</option>`
  ).join("");
}

function buildGstSelectOptions(selectedPct) {
  const slabs = AppConfig?.GST_SLABS || [];
  const hasSelection = selectedPct !== undefined && selectedPct !== null;
  return slabs
    .map((slab) => {
      const pct = slab.pct;
      let label;
      if (pct < 0) label = "Non-GST";
      else if (pct === 0) label = "NIL";
      else label = `${pct}%`;
      const isSelected = hasSelection ? Number(selectedPct) === pct : pct === 18;
      return `<option value="${pct}" ${isSelected ? "selected" : ""}>${label}</option>`;
    })
    .join("");
}

function syncItemNameField(row, product) {
  const nameInput = row.querySelector("[data-field='item_name']");
  const fieldsWrap = row.querySelector(".item-cell-fields");
  if (!nameInput || !fieldsWrap) return;

  if (product) {
    nameInput.value = normalizeInvoiceItemName(product.name);
    nameInput.hidden = true;
    nameInput.required = false;
    fieldsWrap.classList.add("item-cell-fields--catalog");
  } else {
    nameInput.value = "";
    nameInput.hidden = false;
    nameInput.required = true;
    nameInput.readOnly = false;
    fieldsWrap.classList.remove("item-cell-fields--catalog");
  }
}

function addItemRow(productId) {
  const tbody = document.getElementById("items-body");
  if (!tbody) return;
  itemCounter++;

  const row = document.createElement("tr");
  row.dataset.itemIdx = itemCounter;

  const product = productId ? productsCache.find(p => p.id === productId) : null;

  const productOptions = productsCache.map(p =>
    `<option value="${p.id}" ${p.id === productId ? "selected" : ""}>${escapeHtml(p.name)}</option>`
  ).join("");

  row.innerHTML = `
    <td class="col-sl" data-label="#">${tbody.children.length + 1}</td>
    <td class="col-item" data-label="Item Name">
      <div class="item-cell-fields">
        <select class="item-product-select billing-line-control" data-field="product_id">
          <option value="">— Custom —</option>
          ${productOptions}
        </select>
        <input type="text" class="item-name-input billing-line-control" data-field="item_name"
               value="${escapeHtml(product?.name || "")}"
               placeholder="Item name" required />
      </div>
    </td>
    <td class="col-qty" data-label="Qty"><input inputmode="decimal" type="text" data-field="quantity" step="0.001" min="0.001" value="1" class="billing-line-control" /></td>
    <td class="col-unit" data-label="Unit">
      <select data-field="unit" class="billing-line-control">${buildUnitOptions(product?.unit)}</select>
    </td>
    <td class="col-rate" data-label="Rate"><input inputmode="decimal" type="text" data-field="rate" step="0.01" min="0" value="${product?.default_rate || 0}" class="billing-line-control" /></td>
    <td class="col-gst" data-label="GST %">
      <select data-field="gst_percent" class="billing-line-control">
        ${buildGstSelectOptions(product?.gst_percent)}
      </select>
    </td>
    <td class="col-amount" data-label="Amount"><span class="item-amount">₹0.00</span></td>
    <td class="col-action" data-label="Remove"><button type="button" class="remove-item-btn" title="Remove" aria-label="Remove item">&times;</button></td>
  `;

  tbody.appendChild(row);

  syncItemNameField(row, product);
  initItemsTableDelegation();
  recalcRow(row);
}

function initItemsTableDelegation() {
  const tbody = document.getElementById("items-body");
  if (!tbody || itemsTableDelegated) return;
  itemsTableDelegated = true;

  const debouncedRecalc = debounce((row) => recalcRow(row), 120);

  tbody.addEventListener("change", (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement) || target.dataset.field !== "product_id") return;
    const row = target.closest("tr");
    if (row) onProductSelected(row, target.value);
  });

  tbody.addEventListener("input", (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement) || !target.dataset.field) return;
    if (!["quantity", "rate", "gst_percent"].includes(target.dataset.field)) return;
    const row = target.closest("tr");
    if (row) debouncedRecalc(row);
  });

  tbody.addEventListener("click", (e) => {
    const btn = e.target.closest?.(".remove-item-btn");
    if (!btn) return;
    const row = btn.closest("tr");
    if (!row || !row.parentNode) return;
    const parent = row.parentNode;
    const next = row.nextSibling;
    row.remove();
    renumberItems();
    recalcTotals();
    billingDraft?.persist();
    AppError.showToast("Item removed", "info", 8000, {
      actionLabel: "Undo",
      onAction: () => {
        if (next && next.parentNode === parent) parent.insertBefore(row, next);
        else parent.appendChild(row);
        renumberItems();
        recalcTotals();
        billingDraft?.persist();
      },
    });
  });
}

function onProductSelected(row, productId) {
  const product = productsCache.find(p => p.id === productId);
  const rateInput = row.querySelector("[data-field='rate']");
  const unitSelect = row.querySelector("[data-field='unit']");
  const gstSelect = row.querySelector("[data-field='gst_percent']");

  if (product) {
    rateInput.value = product.default_rate;
    unitSelect.value = product.unit;
    gstSelect.value = product.gst_percent;
  }
  syncItemNameField(row, product || null);
  recalcRow(row);
}

function recalcRow(row) {
  const qty = parseFloat(row.querySelector("[data-field='quantity']")?.value) || 0;
  const rate = parseFloat(row.querySelector("[data-field='rate']")?.value) || 0;
  const amount = Math.round(qty * rate * 100) / 100;
  row.querySelector(".item-amount").textContent = formatCurrency(amount);
  recalcTotals();
}

function renumberItems() {
  const rows = document.querySelectorAll("#items-body tr");
  rows.forEach((row, i) => {
    row.querySelector(".col-sl").textContent = i + 1;
  });
}

function getItemsData() {
  const rows = document.querySelectorAll("#items-body tr");
  return Array.from(rows).map((row, i) => {
    const qty = parseFloat(row.querySelector("[data-field='quantity']")?.value) || 1;
    const rate = parseFloat(row.querySelector("[data-field='rate']")?.value) || 0;
    const gst = parseFloat(row.querySelector("[data-field='gst_percent']")?.value) ?? 18;
    return {
      sl_no: i + 1,
      product_id: row.querySelector("[data-field='product_id']")?.value || null,
      item_name: normalizeInvoiceItemName(row.querySelector("[data-field='item_name']")?.value || "Item"),
      quantity: qty,
      unit: row.querySelector("[data-field='unit']")?.value || "Pcs",
      rate: rate,
      gst_percent: gst,
      amount: Math.round(qty * rate * 100) / 100,
    };
  });
}

function recalcTotals() {
  const items = getItemsData();
  let subtotal = 0, cgst = 0, sgst = 0, nonGst = 0, nilRate = 0;

  items.forEach(item => {
    subtotal += item.amount;
    if (item.gst_percent > 0) {
      const taxable = item.amount / (1 + item.gst_percent / 100);
      const gstAmt = item.amount - taxable;
      const halfGst = Math.round(gstAmt / 2 * 100) / 100;
      cgst += halfGst;
      sgst += gstAmt - halfGst;
    } else if (item.gst_percent === 0) {
      nilRate += item.amount;
    } else {
      nonGst += item.amount;
    }
  });

  const discount = parseFloat(document.getElementById("discount")?.value) || 0;
  const gross = subtotal - discount;
  const roundOff = Math.round(gross) - gross;
  const total = Math.round(gross);

  document.getElementById("subtotal-display").textContent = formatCurrency(subtotal);
  document.getElementById("summary-subtotal").textContent = formatCurrency(subtotal);
  document.getElementById("summary-discount").textContent = formatCurrency(discount);
  document.getElementById("summary-roundoff").textContent = (roundOff >= 0 ? "+" : "") + roundOff.toFixed(2);
  document.getElementById("summary-total").textContent = formatCurrency(total);
  document.getElementById("summary-cgst").textContent = formatCurrency(cgst);
  document.getElementById("summary-sgst").textContent = formatCurrency(sgst);

  const nonGstRow = document.getElementById("row-non-gst");
  const nilRateRow = document.getElementById("row-nil-rate");
  if (nonGstRow) nonGstRow.hidden = !(nonGst > 0);
  if (nilRateRow) nilRateRow.hidden = !(nilRate > 0);
  document.getElementById("summary-nongst").textContent = formatCurrency(nonGst);
  document.getElementById("summary-nilrate").textContent = formatCurrency(nilRate);
}

function captureBillingDraft() {
  const form = document.getElementById("invoice-form");
  if (!form) return null;
  const fields = {};
  form.querySelectorAll("input[name], textarea[name], select[name]").forEach((field) => {
    if (field.disabled || field.type === "hidden") return;
    fields[field.name] =
      field.type === "checkbox" || field.type === "radio" ? (field.checked ? "1" : "0") : field.value;
  });
  const lines = Array.from(document.querySelectorAll("#items-body tr")).map((row) => ({
    product_id: row.querySelector("[data-field='product_id']")?.value || "",
    item_name: row.querySelector("[data-field='item_name']")?.value || "",
    quantity: row.querySelector("[data-field='quantity']")?.value || "",
    unit: row.querySelector("[data-field='unit']")?.value || "",
    rate: row.querySelector("[data-field='rate']")?.value || "",
    gst_percent: row.querySelector("[data-field='gst_percent']")?.value || "",
  }));
  return { fields, lines };
}

function restoreBillingDraft(data) {
  const form = document.getElementById("invoice-form");
  const tbody = document.getElementById("items-body");
  if (!form || !tbody || !data) return false;
  Object.entries(data.fields || {}).forEach(([name, value]) => {
    const field = form.elements.namedItem(name);
    const input = field && "value" in field ? field : null;
    if (!input || input.disabled) return;
    if (input.type === "checkbox" || input.type === "radio") input.checked = value === "1";
    else input.value = value ?? "";
  });
  const lines = Array.isArray(data.lines) ? data.lines : [];
  tbody.innerHTML = "";
  itemCounter = 0;
  if (!lines.length) addItemRow();
  lines.forEach((line) => {
    addItemRow(line.product_id || undefined);
    const row = tbody.lastElementChild;
    if (!row) return;
    const set = (field, val) => {
      const el = row.querySelector(`[data-field="${field}"]`);
      if (el && val != null) el.value = val;
    };
    set("item_name", line.item_name);
    set("quantity", line.quantity);
    set("unit", line.unit);
    set("rate", line.rate);
    set("gst_percent", line.gst_percent);
    const product = productsCache.find((item) => item.id === line.product_id) || null;
    syncItemNameField(row, product);
    recalcRow(row);
  });
  recalcTotals();
  return true;
}

function bindBillingDraft() {
  const form = document.getElementById("invoice-form");
  if (!form || billingDraft || typeof bindUnsavedDraft !== "function") return;
  billingDraft = bindUnsavedDraft({
    key: "billing.invoice",
    root: form,
    capture: captureBillingDraft,
    restore: restoreBillingDraft,
  });
  billingDraft.adoptServerState();
  if (billingDraft.restore()) {
    recalcTotals();
    AppError.showToast("Restored an unsaved invoice from this device.", "info");
  }
}

// ─── Form Handlers ───────────────────────────────────────────────────────────

function initFormHandlers() {
  const form = document.getElementById("invoice-form");
  const addBtn = document.getElementById("add-item-btn");
  const discountInput = document.getElementById("discount");
  const saveOnlyBtn = document.getElementById("save-only-btn");

  addBtn?.addEventListener("click", () => {
    addItemRow();
    billingDraft?.persist();
  });

  discountInput?.addEventListener("input", debounce(() => recalcTotals(), 120));

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    printAfterSave = true;
    await saveInvoice();
  });

  saveOnlyBtn?.addEventListener("click", async () => {
    printAfterSave = false;
    await saveInvoice();
  });
}

async function saveInvoice() {
  if (invoiceSaveBusy) return;
  invoiceSaveBusy = true;
  const successEl = document.getElementById("invoice-success");
  const errorEl = document.getElementById("invoice-error");
  const saveBtn = document.getElementById("save-invoice-btn");
  const saveOnlyBtn = document.getElementById("save-only-btn");
  successEl?.classList.add("hidden");
  errorEl?.classList.add("hidden");

  if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = "Saving…"; }
  if (saveOnlyBtn) saveOnlyBtn.disabled = true;

  const items = getItemsData();
  if (!items.length) {
    AppError.showSaveError("Add at least one item.", {
      target: errorEl,
      field: document.getElementById("add-item-btn"),
    });
    resetSaveButtons();
    invoiceSaveBusy = false;
    return;
  }

  const invalidRow = Array.from(document.querySelectorAll("#items-body tr")).find((row) => {
    const name = row.querySelector("[data-field='item_name']");
    const qty = row.querySelector("[data-field='quantity']");
    const rate = row.querySelector("[data-field='rate']");
    return !String(name?.value || "").trim() || !(parseFloat(qty?.value) > 0) || !(parseFloat(rate?.value) > 0);
  });
  if (invalidRow) {
    const name = invalidRow.querySelector("[data-field='item_name']");
    const qty = invalidRow.querySelector("[data-field='quantity']");
    const rate = invalidRow.querySelector("[data-field='rate']");
    const field = !String(name?.value || "").trim() ? name : !(parseFloat(qty?.value) > 0) ? qty : rate;
    AppError.showSaveError("Each item needs a name, a quantity > 0 and a rate > 0.", {
      target: errorEl,
      field,
    });
    resetSaveButtons();
    invoiceSaveBusy = false;
    return;
  }

  const discountValue = parseFloat(document.getElementById("discount")?.value) || 0;
  const subtotalValue = items.reduce((sum, it) => sum + it.amount, 0);
  if (discountValue < 0 || discountValue > subtotalValue) {
    AppError.showSaveError("Discount must be between 0 and the invoice subtotal.", {
      target: errorEl,
      field: document.getElementById("discount"),
    });
    resetSaveButtons();
    invoiceSaveBusy = false;
    return;
  }

  const invoiceDate = document.getElementById("invoice-date")?.value;
  const partyName = document.getElementById("party-name")?.value?.trim() || "Cash A/c";

  if (!invoiceDate) {
    AppError.showSaveError("Date is required.", {
      target: errorEl,
      field: document.getElementById("invoice-date"),
    });
    resetSaveButtons();
    invoiceSaveBusy = false;
    return;
  }

  const invoiceForm = document.getElementById("invoice-form");
  const data = await submitInvoice(buildFullInvoiceParams(invoiceDate, partyName, discountValue, items), invoiceForm, {
    successEl,
    errorEl,
    print: printAfterSave,
  });
  invoiceSaveBusy = false;
  resetSaveButtons();
  if (data) resetForm();
}

function buildFullInvoiceParams(invoiceDate, partyName, discountValue, items) {
  return {
    p_invoice_date: invoiceDate,
    p_invoice_type: document.getElementById("invoice-type")?.value || "CASH",
    p_party_name: partyName,
    p_party_address: document.getElementById("party-address")?.value?.trim() || null,
    p_party_gstin: document.getElementById("party-gstin")?.value?.trim() || null,
    p_vehicle_no: document.getElementById("vehicle-no")?.value?.trim() || null,
    p_mobile: document.getElementById("mobile")?.value?.trim() || null,
    p_km_reading: document.getElementById("km-reading")?.value?.trim() || null,
    p_discount: discountValue,
    p_notes: document.getElementById("notes")?.value?.trim() || null,
    p_items: items,
  };
}

/**
 * Save through the save_invoice RPC (optionally print). Shared by the full and quick forms.
 * Returns the saved invoice, or null when the save failed (the error is shown in errorEl).
 */
async function submitInvoice(invoiceParams, invoiceForm, { successEl, errorEl, print }) {
  // Same id while the form is unchanged, so a retry after a timeout cannot create a second invoice.
  invoiceParams.p_request_id = formRequestId(invoiceForm, invoiceParams);

  const driveConfigured = DriveFiles?.localSettings?.()?.enabled && DriveFiles?.localSettings?.()?.rootFolderId;
  const progress = typeof ActionProgress !== "undefined" ? ActionProgress : null;

  try {
    const data = await (progress
      ? progress.run(
          {
            title: "Saving invoice",
            status: "Saving invoice…",
            steps: driveConfigured ? 2 : 1,
            doneStatus: "Invoice saved",
          },
          async (p) => {
            p.setStep(0, "Saving invoice…");
            const result = await window.supabaseClient.rpc("save_invoice", invoiceParams);
            if (result.error) throw result.error;
            if (driveConfigured && result.data?.id && DriveFiles?.waitUntilArchived) {
              p.setStep(1, "Filing PDF to Google Drive…");
              await DriveFiles.waitUntilArchived({ table: "invoices", id: result.data.id });
            }
            return result.data;
          }
        )
      : (async () => {
          const result = await window.supabaseClient.rpc("save_invoice", invoiceParams);
          if (result.error) throw result.error;
          return result.data;
        })());

    clearFormRequestId(invoiceForm);

    const driveNote = driveConfigured
      ? " PDF filed to Google Drive."
      : " Google Drive is not configured — invoice is still in billing history.";

    if (successEl) {
      successEl.textContent = `Invoice ${data.invoice_number} saved. Total: ${formatCurrency(data.total_amount)}.${driveNote}`;
      successEl.classList.remove("hidden");
    }

    if (print) {
      await showPrintInvoice(data.id);
    }

    highlightSavedEntry(document.getElementById("invoices-table-body"), [data.invoice_number]);
    loadInvoices(true);

    if (typeof CacheInvalidation !== "undefined") {
      CacheInvalidation.invalidate("operational");
    }
    return data;
  } catch (err) {
    AppError.handle(err, { target: errorEl });
    return null;
  } finally {
    hideProgress();
  }
}

function resetSaveButtons() {
  const saveBtn = document.getElementById("save-invoice-btn");
  const saveOnlyBtn = document.getElementById("save-only-btn");
  if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = "Save & Print Invoice"; }
  if (saveOnlyBtn) saveOnlyBtn.disabled = false;
}

function resetForm() {
  const form = document.getElementById("invoice-form");
  const savedDate = document.getElementById("invoice-date")?.value || getLocalDateString();
  finishRecordFormSave(form, { invoice_date: savedDate }, {
    invoice_date: RECORD_DATE_KEYS.billingInvoice,
  });
  const tbody = document.getElementById("items-body");
  if (tbody) tbody.innerHTML = "";
  itemCounter = 0;
  addItemRow();
  recalcTotals();
  billingDraft?.markClean();
}

// ─── Quick bill (walk-in fuel sale) ──────────────────────────────────────────

const BILLING_MODE_KEY = "billing.mode";
const QUICK_FUEL_LABEL = { petrol: "Petrol", diesel: "Diesel" };
/** Latest DSR selling rate per fuel: { rate, date } or null. */
let quickRates = { petrol: null, diesel: null };
/** Which of amount / litres the user typed last; the other one is derived. */
let quickLastEdited = "amount";

function readBillingMode() {
  try {
    const saved = localStorage.getItem(BILLING_MODE_KEY);
    if (saved === "quick" || saved === "full") return saved;
  } catch (_) {
    /* storage blocked */
  }
  return window.matchMedia("(max-width: 768px)").matches ? "quick" : "full";
}

function setBillingMode(mode, { remember = true } = {}) {
  const quick = mode === "quick";
  const quickForm = document.getElementById("quick-bill-form");
  const fullForm = document.getElementById("invoice-form");
  if (quickForm) quickForm.hidden = !quick;
  if (fullForm) fullForm.hidden = quick;
  document.querySelectorAll("[data-billing-mode]").forEach((btn) => {
    const active = btn.getAttribute("data-billing-mode") === mode;
    btn.setAttribute("aria-pressed", active ? "true" : "false");
    btn.classList.toggle("is-active", active);
  });
  if (remember) {
    try {
      localStorage.setItem(BILLING_MODE_KEY, mode);
    } catch (_) {
      /* storage blocked */
    }
  }
  if (quick) void loadQuickRates();
}

// A phone left on the counter overnight must pick up the morning's rate when it wakes.
window.addEventListener("bpf:app-resume", () => {
  if (!document.getElementById("quick-bill-form")?.hidden) void loadQuickRates();
});

function quickFuel() {
  const checked = document.querySelector("input[name='quick_fuel']:checked");
  return checked?.value === "petrol" ? "petrol" : "diesel";
}

function quickRate() {
  return Number(quickRates[quickFuel()]?.rate) || 0;
}

/** Fuel product from Settings → Billing (for product_id / GST / unit), matched by name. */
function quickFuelProduct(fuel) {
  return (
    productsCache.find((p) => normalizeInvoiceItemName(p.name).toLowerCase() === fuel) ||
    productsCache.find((p) => normalizeInvoiceItemName(p.name).toLowerCase().includes(fuel)) ||
    null
  );
}

async function loadQuickRates() {
  if (typeof DsrQueries === "undefined") return;
  const [petrol, diesel] = await Promise.all([
    DsrQueries.fetchLastDsrRate("petrol"),
    DsrQueries.fetchLastDsrRate("diesel"),
  ]);
  quickRates = { petrol, diesel };
  syncQuickBill();
}

function parseQuickNumber(el) {
  const n = parseFloat(String(el?.value ?? "").replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Litres and line amount the invoice will be saved with (same rounding as save_invoice). */
function quickBillLine() {
  const rate = quickRate();
  const amountEl = document.getElementById("quick-bill-amount");
  const litresEl = document.getElementById("quick-bill-litres");
  if (!(rate > 0)) return { rate, litres: 0, amount: 0 };
  let litres;
  if (quickLastEdited === "litres") litres = parseQuickNumber(litresEl);
  else litres = Math.round((parseQuickNumber(amountEl) / rate) * 1000) / 1000;
  const amount = Math.round(litres * rate * 100) / 100;
  return { rate, litres, amount };
}

function syncQuickBill() {
  const fuel = quickFuel();
  const rateEl = document.getElementById("quick-bill-rate");
  const amountEl = /** @type {HTMLInputElement|null} */ (document.getElementById("quick-bill-amount"));
  const litresEl = /** @type {HTMLInputElement|null} */ (document.getElementById("quick-bill-litres"));
  const totalEl = document.getElementById("quick-bill-total");
  const detailEl = document.getElementById("quick-bill-detail");
  const entry = quickRates[fuel];
  const today = getLocalDateString();

  if (rateEl) {
    if (entry?.rate > 0) {
      const when = entry.date === today ? "today" : `last entered ${formatNumericDate(entry.date)}`;
      rateEl.textContent = `${QUICK_FUEL_LABEL[fuel]} ${formatCurrency(entry.rate)}/L (${when})`;
      rateEl.classList.toggle("quick-bill-rate--stale", entry.date !== today);
    } else {
      rateEl.textContent = `No ${QUICK_FUEL_LABEL[fuel].toLowerCase()} selling rate yet. Enter today’s rate on the meter sheet first.`;
      rateEl.classList.add("quick-bill-rate--stale");
    }
  }

  const line = quickBillLine();
  // Fill the field the user did not type; never overwrite the one they are typing in.
  if (quickLastEdited === "amount" && litresEl && document.activeElement !== litresEl) {
    litresEl.value = line.litres > 0 ? String(line.litres) : "";
  } else if (quickLastEdited === "litres" && amountEl && document.activeElement !== amountEl) {
    amountEl.value = line.amount > 0 ? line.amount.toFixed(2) : "";
  }
  if (totalEl) totalEl.textContent = formatCurrency(Math.round(line.amount));
  if (detailEl) {
    detailEl.textContent = line.litres > 0 ? `${line.litres} L × ${formatCurrency(line.rate)}` : "";
  }
}

function resetQuickBill() {
  const form = /** @type {HTMLFormElement|null} */ (document.getElementById("quick-bill-form"));
  const fuel = quickFuel();
  form?.reset();
  const radio = /** @type {HTMLInputElement|null} */ (
    document.querySelector(`input[name='quick_fuel'][value='${fuel}']`)
  );
  if (radio) radio.checked = true;
  quickLastEdited = "amount";
  syncQuickBill();
}

async function saveQuickBill(print) {
  if (invoiceSaveBusy) return;
  const form = /** @type {HTMLFormElement|null} */ (document.getElementById("quick-bill-form"));
  const successEl = document.getElementById("quick-bill-success");
  const errorEl = document.getElementById("quick-bill-error");
  successEl?.classList.add("hidden");
  errorEl?.classList.add("hidden");

  const fuel = quickFuel();
  const line = quickBillLine();
  if (!(line.rate > 0)) {
    AppError.showSaveError(`No ${QUICK_FUEL_LABEL[fuel].toLowerCase()} selling rate found. Enter today’s rate on the meter sheet.`, {
      target: errorEl,
    });
    return;
  }
  if (!(line.litres > 0)) {
    AppError.showSaveError("Enter the ₹ amount or the litres.", {
      target: errorEl,
      field: document.getElementById("quick-bill-amount"),
    });
    return;
  }
  const rateEntry = quickRates[fuel];
  if (rateEntry?.date && rateEntry.date !== getLocalDateString()) {
    const ok = await AppDialog.confirm(
      `Today’s ${QUICK_FUEL_LABEL[fuel].toLowerCase()} rate isn’t entered yet. Bill at ${formatCurrency(line.rate)}/L, last entered ${formatNumericDate(rateEntry.date)}?`,
      { title: "Old selling rate", confirmLabel: "Bill at this rate" }
    );
    if (!ok) return;
  }

  const product = quickFuelProduct(fuel);
  const billing = PumpSettings.getCachedSync().billing || {};
  const gstFallback = Number(billing.defaultFuelGstPct ?? AppConfig?.DEFAULT_BILLING?.defaultFuelGstPct ?? 18);
  const params = {
    p_invoice_date: getLocalDateString(),
    p_invoice_type: "CASH",
    p_party_name: billing.defaultPartyName || "Cash A/c",
    p_party_address: null,
    p_party_gstin: null,
    p_vehicle_no: document.getElementById("quick-bill-vehicle")?.value?.trim().toUpperCase() || null,
    p_mobile: null,
    p_km_reading: null,
    p_discount: 0,
    p_notes: null,
    p_items: [
      {
        sl_no: 1,
        product_id: product?.id || null,
        item_name: product ? normalizeInvoiceItemName(product.name) : QUICK_FUEL_LABEL[fuel],
        quantity: line.litres,
        unit: "Ltr",
        rate: line.rate,
        gst_percent: product ? Number(product.gst_percent) : gstFallback,
        amount: line.amount,
      },
    ],
  };

  invoiceSaveBusy = true;
  const printBtn = /** @type {HTMLButtonElement|null} */ (document.getElementById("quick-bill-print-btn"));
  const saveBtn = /** @type {HTMLButtonElement|null} */ (document.getElementById("quick-bill-save-btn"));
  if (printBtn) printBtn.disabled = true;
  if (saveBtn) saveBtn.disabled = true;
  try {
    const data = await submitInvoice(params, form, { successEl, errorEl, print });
    if (data) resetQuickBill();
  } finally {
    invoiceSaveBusy = false;
    if (printBtn) printBtn.disabled = false;
    if (saveBtn) saveBtn.disabled = false;
  }
}

function initQuickBill() {
  const form = document.getElementById("quick-bill-form");
  if (!form) return;
  document.querySelectorAll("[data-billing-mode]").forEach((btn) => {
    btn.addEventListener("click", () => setBillingMode(btn.getAttribute("data-billing-mode") || "full"));
  });
  const recalc = debounce(() => syncQuickBill(), 120);
  document.getElementById("quick-bill-amount")?.addEventListener("input", () => {
    quickLastEdited = "amount";
    recalc();
  });
  document.getElementById("quick-bill-litres")?.addEventListener("input", () => {
    quickLastEdited = "litres";
    recalc();
  });
  form.querySelectorAll("input[name='quick_fuel']").forEach((radio) => {
    radio.addEventListener("change", () => syncQuickBill());
  });
  // Tidy the derived field once the user leaves the one they typed in.
  form.addEventListener("focusout", () => syncQuickBill());
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    void saveQuickBill(true);
  });
  document.getElementById("quick-bill-save-btn")?.addEventListener("click", () => {
    void saveQuickBill(false);
  });
  setBillingMode(readBillingMode(), { remember: false });
}

// ─── Print Invoice ───────────────────────────────────────────────────────────

async function showPrintInvoice(invoiceId) {
  const loaded = await loadInvoiceWithItems(invoiceId);
  if (!loaded) {
    AppError.showToast("Could not load invoice for printing.", "error");
    return;
  }

  populatePrintInvoice(loaded.invoice, loaded.items);
  await runInvoicePrint(loaded.invoice.invoice_number);
}

function printField(value) {
  const v = value != null ? String(value).trim() : "";
  return v || "\u00a0";
}

function populatePrintInvoice(invoice, items) {
  document.getElementById("print-invoice-type").textContent =
    invoice.invoice_type === "CREDIT" ? "Credit Invoice" : "Cash Memo";

  document.getElementById("print-party-name").textContent = printField(invoice.party_name);
  document.getElementById("print-party-address").textContent = printField(invoice.party_address);
  document.getElementById("print-party-gstin").textContent = printField(invoice.party_gstin);
  document.getElementById("print-vehicle-no").textContent = printField(invoice.vehicle_no);
  document.getElementById("print-invoice-number").textContent = invoice.invoice_number;
  document.getElementById("print-invoice-date").textContent = formatNumericDate(invoice.invoice_date);
  document.getElementById("print-mobile").textContent = printField(invoice.mobile);
  document.getElementById("print-km").textContent = printField(invoice.km_reading);

  const tbody = document.getElementById("print-items-body");
  let totalQty = 0;

  tbody.innerHTML = items.map(item => {
    totalQty += Number(item.quantity);
    return `
      <tr>
        <td>${item.sl_no}</td>
        <td>${escapeHtml(normalizeInvoiceItemName(item.item_name))}</td>
        <td>${item.quantity}</td>
        <td>${item.unit}</td>
        <td>${Number(item.rate).toFixed(2)}</td>
        <td>${formatGstLabel(item.gst_percent)}</td>
        <td>${Number(item.amount).toFixed(2)}</td>
      </tr>
    `;
  }).join("");

  document.getElementById("print-total-qty").textContent = totalQty;

  // Tax breakdown by GST slab
  const gstSlabs = {};
  let totalNonGst = 0, totalNilRate = 0;

  items.forEach(item => {
    const pct = Number(item.gst_percent);
    const amt = Number(item.amount);
    if (pct < 0) {
      totalNonGst += amt;
    } else if (pct === 0) {
      totalNilRate += amt;
    } else {
      if (!gstSlabs[pct]) gstSlabs[pct] = { goods: 0, tax: 0 };
      const taxable = amt / (1 + pct / 100);
      gstSlabs[pct].goods += taxable;
      gstSlabs[pct].tax += amt - taxable;
    }
  });

  const nongstText = totalNonGst > 0 ? totalNonGst.toFixed(2) : "—";
  const nilText = totalNilRate > 0 ? totalNilRate.toFixed(2) : "—";
  document.getElementById("print-nongst-goods").textContent = nongstText;
  document.getElementById("print-nil-goods").textContent = nilText;
  togglePrintTaxRow("print-nongst-row", totalNonGst > 0);
  togglePrintTaxRow("print-nil-row", totalNilRate > 0);

  (AppConfig?.GST_SLABS || [])
    .map((s) => s.pct)
    .filter((pct) => pct > 0)
    .forEach((pct) => {
    const goodsEl = document.getElementById(`print-gst${pct}-goods`);
    const taxEl = document.getElementById(`print-gst${pct}-tax`);
    if (gstSlabs[pct]) {
      if (goodsEl) goodsEl.textContent = gstSlabs[pct].goods.toFixed(2);
      if (taxEl) taxEl.textContent = gstSlabs[pct].tax.toFixed(2);
      togglePrintTaxRow(`print-gst${pct}-row`, true);
    } else {
      togglePrintTaxRow(`print-gst${pct}-row`, false);
    }
  });

  document.getElementById("print-subtotal").textContent = Number(invoice.subtotal).toFixed(2);
  const discount = Number(invoice.discount) || 0;
  document.getElementById("print-discount").textContent = discount.toFixed(2);
  togglePrintTaxRow("print-discount-row", discount > 0);
  document.getElementById("print-gross").textContent = Number(invoice.total_amount).toFixed(2);
  const roundOff = Number(invoice.round_off) || 0;
  document.getElementById("print-roundoff").textContent = roundOff.toFixed(2);
  // Always show round-off on the cash memo (0.00 when none) — matches pump retail bills.
  togglePrintTaxRow("print-roundoff-row", true);
}

function togglePrintTaxRow(rowId, show) {
  const row = document.getElementById(rowId);
  if (row) row.classList.toggle("invoice-tax-hidden", !show);
}

// ─── Invoice History ─────────────────────────────────────────────────────────

function getInvoiceDateRange() {
  const range = readDateRangeFromControls(
    document.getElementById("invoice-range"),
    document.getElementById("invoice-start"),
    document.getElementById("invoice-end")
  );
  if (range) return { start: range.start, end: range.end };
  const today = new Date();
  return getMonthRange(today.getFullYear(), today.getMonth());
}

function initFilterHandlers() {
  createDateRangeFilter({
    storageKey: "billing_invoices",
    ranges: ["today", "this-week", "this-month", "custom"],
    defaultRange: "this-month",
    rangeSelect: "invoice-range",
    startInput: "invoice-start",
    endInput: "invoice-end",
    customRange: "invoice-custom-range",
    applyBtn: "invoice-apply-filter",
    trigger: "apply",
    runOnInit: false,
    onApply: () => loadInvoices(true),
  });
  document.getElementById("invoices-load-more")?.addEventListener("click", () => loadInvoices(false));
}

async function loadInvoices(reset = false) {
  const tbody = document.getElementById("invoices-table-body");
  const loadMoreBtn = document.getElementById("invoices-load-more");
  const paginationInfo = document.getElementById("invoices-pagination-info");
  if (!tbody) return;
  if (invoicesPagination.isLoading) return;
  invoicesPagination.isLoading = true;

  const { start, end } = getInvoiceDateRange();

  if (reset) {
    invoicesPagination.offset = 0;
    invoicesPagination.hasMore = true;
    invoicesPagination.totalCount = 0;
    tbody.innerHTML = "<tr><td colspan='7' class='muted'>Loading…</td></tr>";
  }

  if (loadMoreBtn) { loadMoreBtn.disabled = true; loadMoreBtn.textContent = "Loading…"; }

  try {
    if (reset) {
      const { count } = await runAppRequest("Invoice count", () =>
        window.supabaseClient
          .from("invoices")
          .select("id", { count: "exact", head: true })
          .gte("invoice_date", start)
          .lte("invoice_date", end)
      );
      invoicesPagination.totalCount = count || 0;
    }

    const { data, error } = await runAppRequest("Invoices", () =>
      window.supabaseClient
        .from("invoices")
        .select("id, invoice_number, invoice_date, party_name, vehicle_no, total_amount, invoice_type, drive_web_view_link")
        .gte("invoice_date", start)
        .lte("invoice_date", end)
        .order("created_at", { ascending: false })
        .range(invoicesPagination.offset, invoicesPagination.offset + PAGE_SIZE - 1)
    );

    if (error) {
      if (reset) renderTableRetryRow(tbody, 7, AppError.getUserMessage(error), () => loadInvoices(true));
      AppError.report(error, { context: "loadInvoices" });
      resetPaginationLoading(invoicesPagination, loadMoreBtn);
      updateInvoicesPaginationUI();
      return;
    }

    const fetchedCount = data?.length || 0;
    invoicesPagination.offset += fetchedCount;
    invoicesPagination.hasMore = fetchedCount === PAGE_SIZE;

    if (reset && !fetchedCount) {
      tbody.innerHTML = "<tr><td colspan='7' class='muted'>No invoices for this period.</td></tr>";
      invoicesPagination.isLoading = false;
      updateInvoicesPaginationUI();
      return;
    }

    if (reset) tbody.innerHTML = "";

    // Load item counts
    const invoiceIds = data.map(d => d.id);
    const { data: itemCounts } = await fetchAllRows(() =>
      window.supabaseClient
        .from("invoice_items")
        .select("invoice_id")
        .in("invoice_id", invoiceIds)
        .order("invoice_id", { ascending: true })
    );

    const countMap = {};
    (itemCounts || []).forEach(ic => {
      countMap[ic.invoice_id] = (countMap[ic.invoice_id] || 0) + 1;
    });

    const adminUser = currentAuth?.role === "admin";

    data.forEach(inv => {
      const tr = document.createElement("tr");
      const deleteBtn = adminUser
        ? ` ${AdminDelete.buttonHtml({
            selector: "invoice-delete-btn",
            data: {
              invoiceId: inv.id,
              invoiceNumber: inv.invoice_number,
              invoiceDate: inv.invoice_date,
              invoiceAmount: inv.total_amount,
            },
            title: "Delete invoice (admin)",
          })}`
        : "";
      const driveLink = inv.drive_web_view_link
        ? ` <a class="link" href="${escapeHtml(inv.drive_web_view_link)}" target="_blank" rel="noopener">Drive<span class="icon icon--external icon-after" aria-hidden="true"></span><span class="sr-only"> (opens in a new tab)</span></a>`
        : "";
      tr.innerHTML = `
        <td><strong>${escapeHtml(inv.invoice_number)}</strong></td>
        <td>${formatNumericDate(inv.invoice_date)}</td>
        <td>${escapeHtml(inv.party_name)}</td>
        <td>${escapeHtml(inv.vehicle_no || "—")}</td>
        <td>${countMap[inv.id] || 0}</td>
        <td>${formatCurrency(inv.total_amount)}</td>
        <td class="table-actions">
          <button class="link" data-print-invoice="${inv.id}" title="Print">Print</button>${driveLink}${deleteBtn}
        </td>
      `;
      tbody.appendChild(tr);
    });

    tbody.querySelectorAll("[data-print-invoice]").forEach(btn => {
      btn.addEventListener("click", () => showPrintInvoice(btn.dataset.printInvoice));
    });

    if (!tbody.dataset.invoiceDeleteBound) {
      AdminDelete.bindOnce(tbody, ".invoice-delete-btn", deleteInvoice, "invoiceDeleteBound");
    }

  } catch (err) {
    if (reset && !isCancelledRequestError(err)) {
      renderTableRetryRow(tbody, 7, AppError.getUserMessage(err), () => loadInvoices(true));
    }
    if (!isCancelledRequestError(err)) {
      AppError.report(err, { context: "loadInvoices" });
    }
  } finally {
    invoicesPagination.isLoading = false;
    updateInvoicesPaginationUI();
  }
}

async function deleteInvoice(btn) {
  const invoiceId = btn.dataset.invoiceId;
  const invoiceNumber = btn.dataset.invoiceNumber || "this invoice";
  const invoiceDate = btn.dataset.invoiceDate || "";
  const invoiceAmount = Number(btn.dataset.invoiceAmount || 0);

  await AdminDelete.execute({
    btn,
    auth: currentAuth,
    actionLabel: "delete invoices",
    confirmMessage: `Delete invoice ${invoiceNumber} dated ${formatNumericDate(invoiceDate)} (${formatCurrency(invoiceAmount)})?\n\nThis cannot be undone.`,
    deleteFn: async () => {
      try {
        await DriveFiles.remove({ kind: "sales_invoice", id: invoiceId, deleteRecord: true });
        return { error: null };
      } catch (err) {
        AppError.report(err, { context: "deleteInvoiceDrive", invoiceId });
        return window.supabaseClient.from("invoices").delete().eq("id", invoiceId);
      }
    },
    cacheScope: "operational",
    onSuccess: () => loadInvoices(true),
    errorContext: { context: "deleteInvoice", invoiceId },
  });
}

function updateInvoicesPaginationUI() {
  syncLoadMorePager({
    info: document.getElementById("invoices-pagination-info"),
    button: document.getElementById("invoices-load-more"),
    shown: Math.min(invoicesPagination.offset, invoicesPagination.totalCount || invoicesPagination.offset),
    total: invoicesPagination.totalCount,
    hasMore: invoicesPagination.hasMore,
    noun: "invoices",
  });
}

bindLiveRefresh(
  () => {
    resetPaginationLoading(invoicesPagination, document.getElementById("invoices-load-more"));
    if (isSettingsPanelActive("history")) void loadInvoices(true);
  },
  { match: () => document.body.classList.contains("billing-page") }
);
