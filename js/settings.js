// @ts-check
/* global requireAuth, applyRoleVisibility, AppCache, invalidateUserRoleCache, AppError, AppDialog, formatCurrency, formatGstLabel, escapeHtml, PumpSettings, loadPumpSettings, AppConfig, AdminDelete, StaffEmployees, PayrollRules, initPageSections, LOOKUP_ROW_LIMIT, ActionProgress, passwordResetRedirectUrl, formatDateTime */

/** @type {any} */
let currentAuth = null;

document.addEventListener("DOMContentLoaded", async () => {
  await window.configPromise;
  const auth = await requireAuth({
    allowedRoles: ["admin"],
    onDenied: "dashboard.html",
    pageName: "settings",
  });
  if (!auth) return;
  currentAuth = auth;
  applyRoleVisibility(auth.role);

  await loadPumpSettings(true);
  applyStationBranding();
  initSettingsNav();
  populateGstAndUnitSelects();
  bindStationForm(auth);
  bindBillingDefaultsForm(auth);
  bindPumpsForm(auth);
  bindShiftsForm(auth);
  bindPayrollForm(auth);
  bindAlertsForm(auth);
  bindIntegrationsForm(auth);
  initProducts();
  initUsersForm();
  initAccessListDelete();
  initStaffSalaries();
  initExpenseCategories();
  initDocumentTypeCategories();
  loadStaffList();
  document.getElementById("client-errors-refresh")?.addEventListener("click", () => void loadClientErrors());
});

// ─── Section navigation ──────────────────────────────────────────────────────

const VALID_SECTIONS = ["station", "billing", "pumps", "users", "salaries", "attendance", "alerts", "expenses", "documents", "integrations", "access", "errors"];

function parseOptionalNumber(raw, fallback) {
  const s = raw === undefined || raw === null ? "" : String(raw).trim();
  if (s === "") return fallback;
  const n = Number(s);
  return Number.isFinite(n) ? n : fallback;
}

function applyStationBranding() {
  const name = PumpSettings.getStationDisplayName();
  document.querySelectorAll("header.topbar .brand a[href='dashboard.html']").forEach((a) => {
    a.textContent = name;
  });
  const subtitle = document.querySelector("header.topbar .page-subtitle")?.textContent?.trim();
  if (subtitle) document.title = `${subtitle} · ${name}`;
}

function initSettingsNav() {
  if (typeof initPageSections === "function") {
    initPageSections({ defaultSection: "station", validSections: VALID_SECTIONS });
  }
  const refreshAccessIfNeeded = () => {
    const section = (location.hash || "").replace(/^#/, "");
    if (section === "access") void loadStaffList();
    if (section === "errors") void loadClientErrors();
  };
  window.addEventListener("hashchange", refreshAccessIfNeeded);
  refreshAccessIfNeeded();
}

function populateGstAndUnitSelects() {
  const unitSel = /** @type {HTMLSelectElement | null} */ (document.getElementById("prod-unit"));
  if (unitSel) {
    unitSel.innerHTML = AppConfig.PRODUCT_UNITS.map((u) => `<option value="${escapeHtml(u)}">${escapeHtml(u)}</option>`).join("");
  }
  const gstSel = /** @type {HTMLSelectElement | null} */ (document.getElementById("prod-gst"));
  if (gstSel) {
    gstSel.innerHTML = AppConfig.GST_SLABS.map((s) => {
      const label = s.pct < 0 ? "Non-GST" : s.pct === 0 ? "NIL (0%)" : s.pct + "%";
      const selected = s.pct === 18 ? " selected" : "";
      return `<option value="${s.pct}"${selected}>${escapeHtml(label)}</option>`;
    }).join("");
  }
}

// ─── Station ─────────────────────────────────────────────────────────────────

function bindStationForm(auth) {
  const form = /** @type {HTMLFormElement | null} */ (document.getElementById("station-form"));
  if (!form) return;
  const s = PumpSettings.getCachedSync().station || {};
  const set = (id, val) => {
    const el = /** @type {HTMLInputElement | null} */ (document.getElementById(id));
    if (el) el.value = val ?? "";
  };
  set("st-display-name", s.displayName);
  set("st-legal-name", s.legalName);
  set("st-retail-outlet", s.retailOutletName);
  set("st-cc-code", s.ccCode);
  set("st-brand-short", s.brandShort);
  set("st-brand-accent", s.brandAccent);
  set("st-tagline", s.tagline);
  set("st-address", s.address);
  set("st-email", s.email);
  set("st-mobile", s.mobile);
  set("st-gstin", s.gstin);
  set("st-license", s.license);
  set("st-pf-establishment", s.pfEstablishmentCode);
  set("st-support-email", s.supportEmail);
  set("st-support-whatsapp", s.supportWhatsapp);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const successEl = document.getElementById("station-success");
    const errorEl = document.getElementById("station-error");
    successEl?.classList.add("hidden");
    errorEl?.classList.add("hidden");
    const btn = /** @type {HTMLButtonElement | null} */ (form.querySelector('button[type="submit"]'));
    if (btn) { btn.disabled = true; btn.textContent = "Saving…"; }
    try {
      await PumpSettings.savePumpSettings({
        station: {
          displayName: /** @type {HTMLInputElement | null} */ (document.getElementById("st-display-name"))?.value?.trim(),
          legalName: /** @type {HTMLInputElement | null} */ (document.getElementById("st-legal-name"))?.value?.trim(),
          retailOutletName: /** @type {HTMLInputElement | null} */ (document.getElementById("st-retail-outlet"))?.value?.trim(),
          ccCode: /** @type {HTMLInputElement | null} */ (document.getElementById("st-cc-code"))?.value?.trim(),
          brandShort: /** @type {HTMLInputElement | null} */ (document.getElementById("st-brand-short"))?.value?.trim(),
          brandAccent: /** @type {HTMLInputElement | null} */ (document.getElementById("st-brand-accent"))?.value?.trim(),
          tagline: /** @type {HTMLInputElement | null} */ (document.getElementById("st-tagline"))?.value?.trim(),
          address: /** @type {HTMLTextAreaElement | null} */ (document.getElementById("st-address"))?.value?.trim(),
          email: /** @type {HTMLInputElement | null} */ (document.getElementById("st-email"))?.value?.trim(),
          mobile: /** @type {HTMLInputElement | null} */ (document.getElementById("st-mobile"))?.value?.trim(),
          gstin: /** @type {HTMLInputElement | null} */ (document.getElementById("st-gstin"))?.value?.trim(),
          license: /** @type {HTMLInputElement | null} */ (document.getElementById("st-license"))?.value?.trim(),
          pfEstablishmentCode: /** @type {HTMLInputElement | null} */ (document.getElementById("st-pf-establishment"))?.value?.trim() || "",
          supportEmail: /** @type {HTMLInputElement | null} */ (document.getElementById("st-support-email"))?.value?.trim(),
          supportWhatsapp: /** @type {HTMLInputElement | null} */ (document.getElementById("st-support-whatsapp"))?.value?.trim(),
        },
      }, auth.session?.user?.id);
      applyStationBranding();
      successEl?.classList.remove("hidden");
    } catch (err) {
      AppError.handle(err, { target: errorEl });
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "Save station details"; }
    }
  });
}

// ─── Billing defaults & products ─────────────────────────────────────────────

function bindBillingDefaultsForm(auth) {
  const form = /** @type {HTMLFormElement | null} */ (document.getElementById("billing-defaults-form"));
  if (!form) return;
  const b = PumpSettings.getCachedSync().billing || {};
  const set = (id, val) => {
    const el = /** @type {HTMLInputElement | null} */ (document.getElementById(id));
    if (el) el.value = val ?? "";
  };
  set("bill-invoice-prefix", b.invoicePrefix);
  set("bill-default-party", b.defaultPartyName);
  set("bill-fuel-gst", b.defaultFuelGstPct);
  const r = PumpSettings.getCachedSync().reports || {};
  set("bill-petrol-vat", r.petrolPurchaseVatPct ?? AppConfig.DEFAULT_REPORTS.petrolPurchaseVatPct);
  set("bill-diesel-vat", r.dieselPurchaseVatPct ?? AppConfig.DEFAULT_REPORTS.dieselPurchaseVatPct);
  const gstReportsEl = /** @type {HTMLInputElement | null} */ (document.getElementById("bill-include-in-gst-reports"));
  if (gstReportsEl) {
    const fromBilling = b.includeInGstReports;
    const fromReports = r.includeBillingInGst;
    gstReportsEl.checked =
      typeof fromBilling === "boolean"
        ? fromBilling
        : typeof fromReports === "boolean"
          ? fromReports
          : AppConfig.DEFAULT_BILLING.includeInGstReports !== false;
  }
  set("bill-receipt-start", b.receiptHistoryStart);
  set("bill-fuel-supplier-label", r.fuelSupplierLabel ?? AppConfig.DEFAULT_REPORTS.fuelSupplierLabel);
  set("bill-fuel-supplier-gstin", r.fuelSupplierGstin ?? AppConfig.DEFAULT_REPORTS.fuelSupplierGstin ?? "");

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const successEl = document.getElementById("billing-defaults-success");
    const errorEl = document.getElementById("billing-defaults-error");
    successEl?.classList.add("hidden");
    errorEl?.classList.add("hidden");
    if (successEl) successEl.textContent = "Billing defaults saved.";
    const btn = /** @type {HTMLButtonElement | null} */ (form.querySelector('button[type="submit"]'));
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Saving…";
    }
    try {
      const fuelGst = parseOptionalNumber(
        /** @type {HTMLInputElement | null} */ (document.getElementById("bill-fuel-gst"))?.value,
        b.defaultFuelGstPct ?? AppConfig.DEFAULT_BILLING.defaultFuelGstPct
      );
      const includeInGstReports = Boolean(
        /** @type {HTMLInputElement | null} */ (document.getElementById("bill-include-in-gst-reports"))?.checked
      );
      await PumpSettings.savePumpSettings(
        {
          billing: {
            invoicePrefix: /** @type {HTMLInputElement | null} */ (document.getElementById("bill-invoice-prefix"))?.value?.trim(),
            defaultPartyName: /** @type {HTMLInputElement | null} */ (document.getElementById("bill-default-party"))?.value?.trim(),
            defaultFuelGstPct: fuelGst,
            receiptHistoryStart: /** @type {HTMLInputElement | null} */ (document.getElementById("bill-receipt-start"))?.value,
            includeInGstReports,
          },
          reports: {
            fuelGstPct: fuelGst,
            petrolPurchaseVatPct: parseOptionalNumber(
              /** @type {HTMLInputElement | null} */ (document.getElementById("bill-petrol-vat"))?.value,
              r.petrolPurchaseVatPct ?? AppConfig.DEFAULT_REPORTS.petrolPurchaseVatPct
            ),
            dieselPurchaseVatPct: parseOptionalNumber(
              /** @type {HTMLInputElement | null} */ (document.getElementById("bill-diesel-vat"))?.value,
              r.dieselPurchaseVatPct ?? AppConfig.DEFAULT_REPORTS.dieselPurchaseVatPct
            ),
            includeBillingInGst: includeInGstReports,
            fuelSupplierLabel:
              /** @type {HTMLInputElement | null} */ (document.getElementById("bill-fuel-supplier-label"))?.value?.trim() ||
              AppConfig.DEFAULT_REPORTS.fuelSupplierLabel,
            fuelSupplierGstin:
              /** @type {HTMLInputElement | null} */ (document.getElementById("bill-fuel-supplier-gstin"))?.value?.trim().toUpperCase() || "",
          },
        },
        auth.session?.user?.id
      );
      successEl?.classList.remove("hidden");
    } catch (err) {
      AppError.handle(err, { target: errorEl });
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Save billing defaults";
      }
    }
  });
}

function initProducts() {
  const form = /** @type {HTMLFormElement | null} */ (document.getElementById("product-form"));
  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    await saveProduct(form);
  });
  void loadProducts();
}

async function loadProducts() {
  const tbody = document.getElementById("products-table-body");
  if (!tbody) return;
  const { data, error } = await window.supabaseClient
    .from("products")
    .select("id, name, hsn_code, unit, default_rate, gst_percent")
    .eq("is_active", true)
    .order("name")
    .limit(LOOKUP_ROW_LIMIT);

  if (error) {
    tbody.innerHTML = `<tr><td colspan="6" class="error">${escapeHtml(AppError.getUserMessage(error))}</td></tr>`;
    return;
  }
  if (!data?.length) {
    tbody.innerHTML = "<tr><td colspan=\"6\" class=\"muted\">No products yet.</td></tr>";
    return;
  }
  tbody.innerHTML = data
    .map(
      (p) => `
    <tr>
      <td>${escapeHtml(p.name)}</td>
      <td>${escapeHtml(p.hsn_code || "—")}</td>
      <td>${escapeHtml(p.unit)}</td>
      <td>${formatCurrency(p.default_rate)}</td>
      <td>${escapeHtml(formatGstLabel(p.gst_percent))}</td>
      <td>${AdminDelete.buttonHtml({
        selector: "delete-product-btn",
        data: { id: p.id },
        label: "Remove",
        title: "Remove product",
        small: false,
      })}</td>
    </tr>`
    )
    .join("");

  /** @type {NodeListOf<HTMLButtonElement>} */ (tbody.querySelectorAll(".delete-product-btn")).forEach((btn) => {
    btn.addEventListener("click", () => deleteProduct(btn.dataset.id));
  });
}

async function saveProduct(form) {
  const successEl = document.getElementById("product-success");
  const errorEl = document.getElementById("product-error");
  successEl?.classList.add("hidden");
  errorEl?.classList.add("hidden");
  const fd = new FormData(form);
  const payload = {
    name: String(fd.get("name") || "").trim(),
    hsn_code: String(fd.get("hsn_code") ?? "") || null,
    unit: String(fd.get("unit") ?? "") || "Pcs",
    default_rate: Number(fd.get("default_rate") || 0),
    gst_percent: Number(fd.get("gst_percent") ?? 18),
    is_active: true,
  };
  if (!payload.name) {
    if (errorEl) { errorEl.textContent = "Product name is required."; errorEl.classList.remove("hidden"); }
    return;
  }
  const { error } = await window.supabaseClient.from("products").insert(payload);
  if (error) {
    AppError.handle(error, { target: errorEl });
    return;
  }
  form.reset();
  const gstSel = /** @type {HTMLSelectElement | null} */ (document.getElementById("prod-gst"));
  if (gstSel) gstSel.value = "18";
  successEl?.classList.remove("hidden");
  await loadProducts();
}

async function deleteProduct(id) {
  if (!id || !(await AppDialog.confirm("Remove this product from the billing list?", { title: "Remove product", confirmLabel: "Remove", danger: true }))) return;
  try {
    await ActionProgress.track(
      { title: "Removing", status: "Removing this product…", doneStatus: "Removed" },
      async () => {
        const { error } = await window.supabaseClient.from("products").update({ is_active: false }).eq("id", id);
        if (error) throw error;
        await loadProducts();
      }
    );
  } catch (error) {
    AppError.showToast(AppError.getUserMessage(error), "error");
  }
}

// ─── Pumps ───────────────────────────────────────────────────────────────────

function bindPumpsForm(auth) {
  const form = /** @type {HTMLFormElement | null} */ (document.getElementById("pumps-form"));
  if (!form) return;
  const pumps = PumpSettings.getCachedSync().pumps || AppConfig.DEFAULT_PUMP_CONFIG;
  const fill = (product, prefix) => {
    const p = pumps[product] || {};
    const set = (suffix, val) => {
      const el = /** @type {HTMLInputElement | null} */ (document.getElementById(`pump-${product}-${suffix}`));
      if (el && val != null) el.value = val;
    };
    set("pumps", p.pumps);
    set("nozzles", p.nozzlesPerPump);
    set("label", p.tankLabel);
    set("capacity", p.tankCapacity);
  };
  fill("petrol");
  fill("diesel");

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const successEl = document.getElementById("pumps-success");
    const errorEl = document.getElementById("pumps-error");
    successEl?.classList.add("hidden");
    errorEl?.classList.add("hidden");
    const read = (product, suffix) => /** @type {HTMLInputElement | null} */ (document.getElementById(`pump-${product}-${suffix}`))?.value;
    const btn = /** @type {HTMLButtonElement | null} */ (form.querySelector('button[type="submit"]'));
    if (btn) { btn.disabled = true; btn.textContent = "Saving…"; }
    try {
      await PumpSettings.savePumpSettings({
        pumps: {
          petrol: {
            pumps: Math.min(Math.max(Number(read("petrol", "pumps")) || 2, 1), 2),
            nozzlesPerPump: Math.min(Math.max(Number(read("petrol", "nozzles")) || 2, 1), 2),
            tankLabel: read("petrol", "label")?.trim(),
            tankCapacity: read("petrol", "capacity")?.trim(),
          },
          diesel: {
            pumps: Math.min(Math.max(Number(read("diesel", "pumps")) || 2, 1), 2),
            nozzlesPerPump: Math.min(Math.max(Number(read("diesel", "nozzles")) || 2, 1), 2),
            tankLabel: read("diesel", "label")?.trim(),
            tankCapacity: read("diesel", "capacity")?.trim(),
          },
        },
      }, auth.session?.user?.id);
      successEl?.classList.remove("hidden");
    } catch (err) {
      AppError.handle(err, { target: errorEl });
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "Save pump configuration"; }
    }
  });
}

// ─── Shifts & alerts (DB-backed) ─────────────────────────────────────────────

function bindShiftsForm(auth) {
  const form = /** @type {HTMLFormElement | null} */ (document.getElementById("shifts-form"));
  if (!form) return;
  const sh = PumpSettings.getCachedSync().shifts || AppConfig.DEFAULT_SHIFTS;
  const fields = {
    morningName: /** @type {HTMLInputElement | null} */ (document.getElementById("shift-morning-name")),
    morningStart: /** @type {HTMLInputElement | null} */ (document.getElementById("shift-morning-start")),
    morningEnd: /** @type {HTMLInputElement | null} */ (document.getElementById("shift-morning-end")),
    afternoonName: /** @type {HTMLInputElement | null} */ (document.getElementById("shift-afternoon-name")),
    afternoonStart: /** @type {HTMLInputElement | null} */ (document.getElementById("shift-afternoon-start")),
    afternoonEnd: /** @type {HTMLInputElement | null} */ (document.getElementById("shift-afternoon-end")),
  };
  if (fields.morningName) fields.morningName.value = sh.morning?.name || "";
  if (fields.morningStart) fields.morningStart.value = sh.morning?.start || "";
  if (fields.morningEnd) fields.morningEnd.value = sh.morning?.end || "";
  if (fields.afternoonName) fields.afternoonName.value = sh.afternoon?.name || "";
  if (fields.afternoonStart) fields.afternoonStart.value = sh.afternoon?.start || "";
  if (fields.afternoonEnd) fields.afternoonEnd.value = sh.afternoon?.end || "";

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const successEl = document.getElementById("shifts-success");
    const errorEl = document.getElementById("shifts-error");
    successEl?.classList.add("hidden");
    errorEl?.classList.add("hidden");
    const btn = /** @type {HTMLButtonElement | null} */ (form.querySelector('button[type="submit"]'));
    if (btn) { btn.disabled = true; btn.textContent = "Saving…"; }
    try {
      await PumpSettings.savePumpSettings({
        shifts: {
          morning: {
            name: fields.morningName?.value?.trim() || AppConfig.DEFAULT_SHIFTS.morning.name,
            start: fields.morningStart?.value || AppConfig.DEFAULT_SHIFTS.morning.start,
            end: fields.morningEnd?.value || AppConfig.DEFAULT_SHIFTS.morning.end,
          },
          afternoon: {
            name: fields.afternoonName?.value?.trim() || AppConfig.DEFAULT_SHIFTS.afternoon.name,
            start: fields.afternoonStart?.value || AppConfig.DEFAULT_SHIFTS.afternoon.start,
            end: fields.afternoonEnd?.value || AppConfig.DEFAULT_SHIFTS.afternoon.end,
          },
        },
      }, auth.session?.user?.id);
      successEl?.classList.remove("hidden");
    } catch (err) {
      AppError.handle(err, { target: errorEl });
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "Save shifts"; }
    }
  });
}

function bindPayrollForm(auth) {
  const form = /** @type {HTMLFormElement | null} */ (document.getElementById("payroll-form"));
  if (!form || typeof PayrollRules === "undefined") return;

  const lopInput = /** @type {HTMLInputElement | null} */ (document.getElementById("payroll-lop-enabled"));
  const leaveDaysInput = /** @type {HTMLInputElement | null} */ (document.getElementById("payroll-paid-leave-days"));
  const leaveDaysField = document.getElementById("payroll-leave-days-field");
  const odInput = /** @type {HTMLInputElement | null} */ (document.getElementById("payroll-od-enabled"));
  const basisInput = /** @type {HTMLSelectElement | null} */ (document.getElementById("payroll-day-basis"));
  const fixedDaysInput = /** @type {HTMLInputElement | null} */ (document.getElementById("payroll-fixed-days"));
  const fixedDaysField = document.getElementById("payroll-fixed-days-field");
  const exampleEl = document.getElementById("payroll-example");
  const def = AppConfig.DEFAULT_PAYROLL;

  function readDraft() {
    return {
      lossOfPayEnabled: Boolean(lopInput?.checked),
      paidLeaveDaysPerMonth: PayrollRules.clampInt(leaveDaysInput?.value, 0, 31, def.paidLeaveDaysPerMonth),
      overDutyEnabled: Boolean(odInput?.checked),
      dayRateBasis: basisInput?.value === "fixed" ? "fixed" : "calendar",
      fixedDaysInMonth: PayrollRules.clampInt(fixedDaysInput?.value, 1, 31, def.fixedDaysInMonth),
    };
  }

  function syncPayrollFields() {
    const lopOn = Boolean(lopInput?.checked);
    const fixed = basisInput?.value === "fixed";
    if (leaveDaysInput) leaveDaysInput.disabled = !lopOn;
    leaveDaysField?.classList.toggle("payroll-field-dim", !lopOn);
    if (fixedDaysField) fixedDaysField.hidden = !fixed;
    if (!exampleEl) return;
    const draft = readDraft();
    const sample = PayrollRules.computeMonthPay(15000, [], "2000-04", draft);
    const days = sample.divisor;
    const rate = sample.perDay;
    const lopText = draft.lossOfPayEnabled
      ? `one leave day past the ${draft.paidLeaveDaysPerMonth}-day allowance deducts ${formatCurrency(rate)}`
      : "extra leave does not change pay";
    const odText = draft.overDutyEnabled
      ? `one over-duty day adds ${formatCurrency(rate)}`
      : "over duty does not change pay";
    const basisText =
      draft.dayRateBasis === "fixed" ? `${days} fixed days` : "30 days in this example month";
    exampleEl.textContent = `Example on a ${formatCurrency(15000)} salary (${basisText}, ${formatCurrency(rate)} per day): ${lopText}; ${odText}. Leave inside the allowance is not deducted. A half-day deducts half a day when loss of pay is on.`;
  }

  const saved = PayrollRules.getPayrollConfig();
  setCheckboxState(lopInput, saved.lossOfPayEnabled);
  setCheckboxState(odInput, saved.overDutyEnabled);
  if (leaveDaysInput) leaveDaysInput.value = String(saved.paidLeaveDaysPerMonth);
  if (basisInput) basisInput.value = saved.dayRateBasis;
  if (fixedDaysInput) fixedDaysInput.value = String(saved.fixedDaysInMonth);
  syncPayrollFields();

  form.addEventListener("change", syncPayrollFields);
  form.addEventListener("input", syncPayrollFields);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const successEl = document.getElementById("payroll-success");
    const errorEl = document.getElementById("payroll-error");
    successEl?.classList.add("hidden");
    errorEl?.classList.add("hidden");
    const btn = /** @type {HTMLButtonElement | null} */ (form.querySelector('button[type="submit"]'));
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Saving…";
    }
    try {
      await PumpSettings.savePumpSettings({ payroll: readDraft() }, auth.session?.user?.id);
      syncPayrollFields();
      successEl?.classList.remove("hidden");
    } catch (err) {
      AppError.handle(err, { target: errorEl });
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Save pay rules";
      }
    }
  });
}

function setCheckboxState(el, on) {
  if (!el) return;
  const checked = Boolean(on);
  el.checked = checked;
  el.defaultChecked = checked;
}

function applyAlertsFormValues() {
  const a = PumpSettings.getAlertThresholds();
  const petrolInput = /** @type {HTMLInputElement | null} */ (document.getElementById("low-stock-petrol"));
  const dieselInput = /** @type {HTMLInputElement | null} */ (document.getElementById("low-stock-diesel"));
  const highCreditInput = /** @type {HTMLInputElement | null} */ (document.getElementById("alert-high-credit"));
  const highVariationInput = /** @type {HTMLInputElement | null} */ (document.getElementById("alert-high-variation"));
  const dayClosingShortageInput = /** @type {HTMLInputElement | null} */ (document.getElementById("alert-day-closing-shortage"));
  const nightCashMinInput = /** @type {HTMLInputElement | null} */ (document.getElementById("alert-night-cash-min"));
  const staleCreditDaysInput = /** @type {HTMLInputElement | null} */ (document.getElementById("alert-stale-credit-days"));
  const expenseRatioPctInput = /** @type {HTMLInputElement | null} */ (document.getElementById("alert-expense-ratio-pct"));
  const missingInvoiceDaysInput = /** @type {HTMLInputElement | null} */ (document.getElementById("alert-missing-invoice-days"));

  if (petrolInput) petrolInput.value = a.petrol;
  if (dieselInput) dieselInput.value = a.diesel;
  if (highCreditInput) highCreditInput.value = a.highCredit || "";
  const individualHighCreditInput = /** @type {HTMLInputElement | null} */ (document.getElementById("alert-individual-high-credit"));
  if (individualHighCreditInput) individualHighCreditInput.value = a.individualHighCredit || "";
  if (highVariationInput) highVariationInput.value = a.highVariation || "";
  const stockTolInput = /** @type {HTMLInputElement | null} */ (document.getElementById("alert-stock-variance-pct"));
  if (stockTolInput) stockTolInput.value = a.stockVarianceTolerancePct ?? 0.5;
  if (dayClosingShortageInput) dayClosingShortageInput.value = a.dayClosingShortage ?? 0;
  if (nightCashMinInput) nightCashMinInput.value = a.nightCashMinAmount ?? 0;
  if (staleCreditDaysInput) staleCreditDaysInput.value = a.staleCreditDays ?? 30;
  if (expenseRatioPctInput) expenseRatioPctInput.value = a.expenseRatioPct ?? 15;
  if (missingInvoiceDaysInput) missingInvoiceDaysInput.value = a.missingInvoiceLookbackDays ?? 30;

  setCheckboxState(document.getElementById("alert-shortage"), a.shortageAlert);
  setCheckboxState(document.getElementById("alert-surplus"), a.surplusAlert);
  setCheckboxState(document.getElementById("alert-night-cash"), a.nightCashAlert);
  setCheckboxState(document.getElementById("alert-missing-meter"), a.missingMeterAlert);
  setCheckboxState(document.getElementById("alert-missing-rate"), a.missingRateAlert);
  setCheckboxState(document.getElementById("alert-missing-dip"), a.missingDipAlert);
  setCheckboxState(document.getElementById("alert-stale-credit"), a.staleCreditAlert);
  setCheckboxState(document.getElementById("alert-unpaid-salary"), a.unpaidSalaryAlert);
  setCheckboxState(document.getElementById("alert-attendance"), a.attendanceAlert);
  setCheckboxState(document.getElementById("alert-expense-ratio"), a.expenseRatioAlert);
  setCheckboxState(document.getElementById("alert-missing-invoice"), a.missingInvoiceAlert);
  setCheckboxState(document.getElementById("alert-day-closing"), a.dayClosingReminder);
}

function bindAlertsForm(auth) {
  const form = /** @type {HTMLFormElement | null} */ (document.getElementById("alerts-form"));
  if (!form) return;
  applyAlertsFormValues();

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const successEl = document.getElementById("alerts-success");
    const errorEl = document.getElementById("alerts-error");
    successEl?.classList.add("hidden");
    errorEl?.classList.add("hidden");
    const btn = /** @type {HTMLButtonElement | null} */ (form.querySelector('button[type="submit"]'));
    if (btn) { btn.disabled = true; btn.textContent = "Saving…"; }
    try {
      const curAlerts = PumpSettings.getCachedSync().alerts || {};
      const d = AppConfig.DEFAULT_ALERTS;
      const isOn = (id) => /** @type {HTMLInputElement | null} */ (document.getElementById(id))?.checked === true;
      await PumpSettings.savePumpSettings({
        alerts: {
          lowStockPetrol: parseOptionalNumber(
            /** @type {HTMLInputElement | null} */ (document.getElementById("low-stock-petrol"))?.value,
            curAlerts.lowStockPetrol ?? d.lowStockPetrol
          ),
          lowStockDiesel: parseOptionalNumber(
            /** @type {HTMLInputElement | null} */ (document.getElementById("low-stock-diesel"))?.value,
            curAlerts.lowStockDiesel ?? d.lowStockDiesel
          ),
          // Empty number fields mean "disabled / zero" for these thresholds (see form help text).
          highCredit: parseOptionalNumber(/** @type {HTMLInputElement | null} */ (document.getElementById("alert-high-credit"))?.value, 0),
          individualHighCredit: parseOptionalNumber(
            /** @type {HTMLInputElement | null} */ (document.getElementById("alert-individual-high-credit"))?.value,
            0
          ),
          highVariation: parseOptionalNumber(/** @type {HTMLInputElement | null} */ (document.getElementById("alert-high-variation"))?.value, 0),
          stockVarianceTolerancePct: Math.max(
            0,
            parseOptionalNumber(/** @type {HTMLInputElement | null} */ (document.getElementById("alert-stock-variance-pct"))?.value, d.stockVarianceTolerancePct)
          ),
          dayClosingShortage: parseOptionalNumber(
            /** @type {HTMLInputElement | null} */ (document.getElementById("alert-day-closing-shortage"))?.value,
            0
          ),
          shortageAlert: isOn("alert-shortage"),
          surplusAlert: isOn("alert-surplus"),
          nightCashAlert: isOn("alert-night-cash"),
          nightCashMinAmount: parseOptionalNumber(
            /** @type {HTMLInputElement | null} */ (document.getElementById("alert-night-cash-min"))?.value,
            0
          ),
          missingMeterAlert: isOn("alert-missing-meter"),
          missingRateAlert: isOn("alert-missing-rate"),
          missingDipAlert: isOn("alert-missing-dip"),
          staleCreditAlert: isOn("alert-stale-credit"),
          staleCreditDays: parseOptionalNumber(
            /** @type {HTMLInputElement | null} */ (document.getElementById("alert-stale-credit-days"))?.value,
            curAlerts.staleCreditDays ?? d.staleCreditDays
          ),
          unpaidSalaryAlert: isOn("alert-unpaid-salary"),
          attendanceAlert: isOn("alert-attendance"),
          expenseRatioAlert: isOn("alert-expense-ratio"),
          expenseRatioPct: parseOptionalNumber(
            /** @type {HTMLInputElement | null} */ (document.getElementById("alert-expense-ratio-pct"))?.value,
            curAlerts.expenseRatioPct ?? d.expenseRatioPct
          ),
          missingInvoiceAlert: isOn("alert-missing-invoice"),
          missingInvoiceLookbackDays: parseOptionalNumber(
            /** @type {HTMLInputElement | null} */ (document.getElementById("alert-missing-invoice-days"))?.value,
            curAlerts.missingInvoiceLookbackDays ?? d.missingInvoiceLookbackDays
          ),
          dayClosingReminder: isOn("alert-day-closing"),
        },
      }, auth.session?.user?.id);
      applyAlertsFormValues();
      successEl?.classList.remove("hidden");
    } catch (err) {
      AppError.handle(err, { target: errorEl });
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "Save alerts"; }
    }
  });
}

// ─── Integrations ────────────────────────────────────────────────────────────

function bindIntegrationsForm(auth) {
  const form = /** @type {HTMLFormElement | null} */ (document.getElementById("integrations-drive-form"));
  if (!form) return;
  const cfg = PumpSettings.getCachedSync().integrations?.googleDrive || AppConfig.DEFAULT_INTEGRATIONS.googleDrive;
  const enabledEl = /** @type {HTMLInputElement | null} */ (document.getElementById("gdrive-enabled"));
  const folderEl = /** @type {HTMLInputElement | null} */ (document.getElementById("gdrive-root-folder"));
  if (enabledEl) enabledEl.checked = cfg.enabled === true;
  if (folderEl) folderEl.value = cfg.rootFolderId || "";

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const successEl = document.getElementById("integrations-drive-success");
    const errorEl = document.getElementById("integrations-drive-error");
    successEl?.classList.add("hidden");
    errorEl?.classList.add("hidden");
    const btn = /** @type {HTMLButtonElement | null} */ (form.querySelector('button[type="submit"]'));
    if (btn) { btn.disabled = true; btn.textContent = "Saving…"; }
    try {
      const rootFolderId = (folderEl?.value || "").trim();
      if (enabledEl?.checked && !rootFolderId) {
        throw new Error("Root folder ID is required when Google Drive is enabled.");
      }
      await PumpSettings.savePumpSettings({
        integrations: {
          googleDrive: {
            enabled: enabledEl?.checked === true,
            rootFolderId,
          },
        },
      }, auth.session?.user?.id);
      successEl?.classList.remove("hidden");
    } catch (err) {
      AppError.handle(err, { target: errorEl });
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "Save integration settings"; }
    }
  });
}

// ─── Users ───────────────────────────────────────────────────────────────────

function initUsersForm() {
  const form = /** @type {HTMLFormElement | null} */ (document.getElementById("settings-form"));
  const successEl = document.getElementById("settings-success");
  const errorEl = document.getElementById("settings-error");
  if (!form) return;

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submitBtn = /** @type {HTMLButtonElement | null} */ (form.querySelector('button[type="submit"]'));
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = "Saving…"; }
    successEl?.classList.add("hidden");
    errorEl?.classList.add("hidden");
    if (successEl) successEl.textContent = "Role saved.";

    const formData = new FormData(form);
    const email = String(formData.get("email") || "").trim().toLowerCase();
    const role = /** @type {string} */ (formData.get("role"));
    const password = String(formData.get("password") || "").trim();

    if (!email) {
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "Save role"; }
      if (errorEl) { errorEl.textContent = "Email is required."; errorEl.classList.remove("hidden"); }
      return;
    }

    const { data: existingUser, error: userError } = await window.supabaseClient
      .from("users")
      .select("id")
      .eq("email", email)
      .maybeSingle();

    if (userError) {
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "Save role"; }
      AppError.handle(userError, { target: errorEl });
      return;
    }

    let passwordNote = "";
    if (!existingUser && password) {
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "Save role"; }
      if (errorEl) {
        errorEl.textContent = "Create this login in Supabase → Authentication → Users, then save the role with the password field empty. Public sign-up is turned off in the dashboard, so this page cannot create the account.";
        errorEl.classList.remove("hidden");
      }
      return;
    }
    if (password && existingUser) {
      const { error: resetError } = await window.supabaseClient.auth.resetPasswordForEmail(email, {
        redirectTo: typeof passwordResetRedirectUrl === "function"
          ? passwordResetRedirectUrl()
          : new URL("login.html", window.location.href).href,
      });
      if (resetError) {
        if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "Save role"; }
        AppError.handle(resetError, { target: errorEl });
        return;
      }
      passwordNote = " Password reset email sent.";
    }

    const displayName = String(formData.get("display_name") ?? "").trim() || null;
    const { error } = await window.supabaseClient.rpc("upsert_staff", {
      p_email: email,
      p_role: role,
      p_display_name: displayName || null,
    });

    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "Save role"; }
    if (error) {
      AppError.handle(error, { target: errorEl });
      return;
    }

    form.reset();
    if (successEl) {
      successEl.textContent = passwordNote ? `Role saved.${passwordNote}` : "Role saved.";
      successEl.classList.remove("hidden");
    }
    if (typeof invalidateUserRoleCache === "function") invalidateUserRoleCache(email);
    StaffEmployees.invalidateActiveEmployeesCache();
    loadStaffList();
  });
}

// ─── Sortable category lists (expenses + vault document types) ───────────────

const CATEGORY_DRAG_HANDLE_SVG = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
  <circle cx="5" cy="4" r="1.25" fill="currentColor"/>
  <circle cx="11" cy="4" r="1.25" fill="currentColor"/>
  <circle cx="5" cy="8" r="1.25" fill="currentColor"/>
  <circle cx="11" cy="8" r="1.25" fill="currentColor"/>
  <circle cx="5" cy="12" r="1.25" fill="currentColor"/>
  <circle cx="11" cy="12" r="1.25" fill="currentColor"/>
</svg>`;

function slugifyCategoryName(label) {
  return (
    String(label || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "_")
      .replace(/[^a-z0-9_]/g, "")
      .slice(0, 60) || "miscellaneous"
  );
}

/**
 * Shared add / edit / delete / drag-reorder UI for slug+label category tables.
 */
function createSortableCategoryManager(opts) {
  let cache = [];
  const prefix = opts.prefix;
  const editSel = `.edit-${prefix}`;
  const saveSel = `.save-${prefix}`;
  const cancelSel = `.cancel-${prefix}`;
  const deleteSel = `.delete-${prefix}`;

  function dragHandleHtml(label) {
    return `<span class="expense-cat-drag-handle" role="button" tabindex="0" aria-label="Drag to reorder ${escapeHtml(label)}" title="Drag to reorder">${CATEGORY_DRAG_HANDLE_SVG}</span>`;
  }

  function rowHtml(row) {
    return `
    <tr data-category-id="${escapeHtml(row.id)}">
      <td class="expense-cat-drag-col">${dragHandleHtml(row.label)}</td>
      <td class="expense-cat-label">${escapeHtml(row.label)}</td>
      <td class="expense-cat-actions">
        <button type="button" class="button-secondary button-small edit-${prefix}" data-id="${escapeHtml(row.id)}" data-label="${escapeHtml(row.label)}">Edit</button>
        ${AdminDelete.buttonHtml({
          selector: `delete-${prefix}`,
          data: { id: row.id, name: row.name, label: row.label },
          title: opts.deleteTitle,
          small: true,
        })}
      </td>
    </tr>`;
  }

  function render(rows) {
    const tbody = document.getElementById(opts.tbodyId);
    if (!tbody) return;
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="3" class="muted">${escapeHtml(opts.emptyMessage)}</td></tr>`;
      return;
    }
    tbody.innerHTML = rows.map(rowHtml).join("");
  }

  function nextSortOrder() {
    if (!cache.length) return 1;
    return Math.max(...cache.map((row) => row.sort_order)) + 1;
  }

  async function load() {
    const tbody = document.getElementById(opts.tbodyId);
    if (!tbody) return;
    const { data, error } = await window.supabaseClient
      .from(opts.table)
      .select("id, name, label, sort_order")
      .order("sort_order", { ascending: true })
      .order("label", { ascending: true });

    if (error) {
      tbody.innerHTML = `<tr><td colspan="3" class="error">${escapeHtml(AppError.getUserMessage(error))}</td></tr>`;
      cache = [];
      return;
    }
    cache = data ?? [];
    render(cache);
  }

  function initDragSort(tbody) {
    if (!tbody || tbody.dataset.dragSortBound) return;
    tbody.dataset.dragSortBound = "1";

    /** @type {any} */
    let dragState = null;

    const finishDrag = async (e) => {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      const { row, handle } = dragState;
      row.classList.remove("expense-cat-dragging");
      tbody.classList.remove("expense-cat-sort-active");
      try {
        handle.releasePointerCapture(e.pointerId);
      } catch {
        /* pointer already released */
      }
      dragState = null;
      const orderedIds = [...tbody.querySelectorAll("tr[data-category-id]")].map((tr) => tr.dataset.categoryId);
      await persistOrder(orderedIds);
    };

    tbody.addEventListener("pointerdown", (e) => {
      const handle = e.target.closest(".expense-cat-drag-handle");
      if (!handle) return;
      const row = handle.closest("tr[data-category-id]");
      if (!row || row.classList.contains("is-editing")) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      dragState = { row, handle, pointerId: e.pointerId };
      row.classList.add("expense-cat-dragging");
      tbody.classList.add("expense-cat-sort-active");
    });

    tbody.addEventListener("pointermove", (e) => {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      e.preventDefault();
      const target = document.elementFromPoint(e.clientX, e.clientY);
      const overRow = target?.closest?.("tr[data-category-id]");
      if (!overRow || overRow === dragState.row || overRow.classList.contains("is-editing")) return;
      const rect = overRow.getBoundingClientRect();
      const insertBefore = e.clientY < rect.top + rect.height / 2;
      if (insertBefore) {
        if (dragState.row.nextElementSibling === overRow) return;
        tbody.insertBefore(dragState.row, overRow);
        return;
      }
      if (dragState.row === overRow.nextElementSibling) return;
      tbody.insertBefore(dragState.row, overRow.nextElementSibling);
    });

    tbody.addEventListener("pointerup", finishDrag);
    tbody.addEventListener("pointercancel", finishDrag);
  }

  async function persistOrder(orderedIds) {
    if (!orderedIds?.length) return;

    const previousIds = cache.map((row) => row.id);
    if (orderedIds.length === previousIds.length && orderedIds.every((id, i) => id === previousIds[i])) {
      return;
    }

    const sortById = new Map(cache.map((row) => [row.id, row.sort_order]));
    const updates = [];
    orderedIds.forEach((id, index) => {
      const nextOrder = index + 1;
      if (sortById.get(id) !== nextOrder) {
        updates.push(window.supabaseClient.from(opts.table).update({ sort_order: nextOrder }).eq("id", id));
      }
    });

    const byId = new Map(cache.map((row) => [row.id, row]));
    cache = orderedIds.map((id, index) => ({
      ...byId.get(id),
      sort_order: index + 1,
    }));

    if (!updates.length) return;

    const results = await Promise.all(updates);
    const failed = results.find((r) => r.error);
    if (failed?.error) {
      AppError.showToast(AppError.getUserMessage(failed.error), "error");
      load();
    }
  }

  function startEdit(btn) {
    const row = btn.closest("tr");
    const labelCell = row?.querySelector(".expense-cat-label");
    const actionsCell = row?.querySelector(".expense-cat-actions");
    if (!row || !labelCell || !actionsCell) return;
    row.classList.add("is-editing");
    const currentLabel = btn.dataset.label || labelCell.textContent || "";
    labelCell.innerHTML = `<input type="text" class="expense-cat-label-input" maxlength="80" value="${escapeHtml(currentLabel)}" aria-label="${escapeHtml(opts.editAriaLabel)}" />`;
    actionsCell.innerHTML = `
    <button type="button" class="button-secondary button-small save-${prefix}" data-id="${escapeHtml(btn.dataset.id || "")}">Save</button>
    <button type="button" class="button-secondary button-small cancel-${prefix}">Cancel</button>`;
    labelCell.querySelector(".expense-cat-label-input")?.focus();
  }

  async function saveLabel(btn) {
    const id = btn.dataset.id;
    const row = btn.closest("tr");
    const input = row?.querySelector(".expense-cat-label-input");
    const label = String(input?.value || "").trim();
    if (!id) return;
    if (!label) {
      AppError.showToast(`${opts.noun[0].toUpperCase()}${opts.noun.slice(1)} name cannot be empty.`, "warning");
      input?.focus();
      return;
    }
    const trimmed = label.slice(0, 80);
    const cached = cache.find((r) => r.id === id);
    if (cached && cached.label === trimmed) {
      render(cache);
      return;
    }
    btn.disabled = true;
    btn.textContent = "Saving…";
    const { error } = await window.supabaseClient.from(opts.table).update({ label: trimmed }).eq("id", id);
    if (error) {
      AppError.showToast(AppError.getUserMessage(error), "error");
      btn.disabled = false;
      btn.textContent = "Save";
      return;
    }
    if (cached) cached.label = trimmed;
    render(cache);
  }

  async function handleDelete(btn) {
    const id = btn.dataset.id;
    const name = btn.dataset.name;
    const label = btn.dataset.label || name;
    if (!id || !(await AppDialog.confirm(`Delete ${opts.noun} "${label}"?`, { title: `Delete ${opts.noun}`, confirmLabel: "Delete", danger: true }))) return;
    // opts.usageTable is a runtime table name; the typed client's union over every table is too deep for tsc.
    const { count } = await /** @type {any} */ (window.supabaseClient)
      .from(opts.usageTable)
      .select("id", { count: "exact", head: true })
      .eq(opts.usageColumn, name);
    if (count > 0) {
      AppError.showToast(`Cannot delete: ${count} ${opts.usageNoun} use this ${opts.noun}.`, "warning");
      return;
    }
    try {
      await ActionProgress.track(
        { title: "Deleting", status: `Removing this ${opts.noun}…`, doneStatus: "Deleted" },
        async () => {
          const { error } = await window.supabaseClient.from(opts.table).delete().eq("id", id);
          if (error) throw error;
          cache = cache.filter((r) => r.id !== id);
          render(cache);
        }
      );
    } catch (error) {
      AppError.showToast(AppError.getUserMessage(error), "error");
    }
  }

  function init() {
    const tbody = document.getElementById(opts.tbodyId);
    initDragSort(tbody);
    load();
    tbody?.addEventListener("click", (e) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      const editBtn = t.closest(editSel);
      if (editBtn) {
        e.preventDefault();
        startEdit(editBtn);
        return;
      }
      const saveBtn = t.closest(saveSel);
      if (saveBtn) {
        e.preventDefault();
        void saveLabel(saveBtn);
        return;
      }
      const cancelBtn = t.closest(cancelSel);
      if (cancelBtn) {
        e.preventDefault();
        render(cache);
        return;
      }
      const deleteBtn = t.closest(deleteSel);
      if (deleteBtn) {
        e.preventDefault();
        void handleDelete(deleteBtn);
      }
    });

    const addForm = /** @type {HTMLFormElement | null} */ (document.getElementById(opts.addFormId));
    const labelInput = /** @type {HTMLInputElement | null} */ (document.getElementById(opts.labelInputId));
    const addError = document.getElementById(opts.addErrorId);
    const addSuccess = document.getElementById(opts.addSuccessId);

    if (addForm && labelInput) {
      addForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const submitBtn = /** @type {HTMLButtonElement | null} */ (addForm.querySelector('button[type="submit"]'));
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = "Saving…";
        }
        addError?.classList.add("hidden");
        addSuccess?.classList.add("hidden");
        const label = String(labelInput.value || "").trim();
        if (!label) {
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = "Add";
          }
          if (addError) {
            addError.textContent = `Enter a ${opts.noun} name.`;
            addError.classList.remove("hidden");
          }
          return;
        }
        const { data: inserted, error } = await window.supabaseClient
          .from(opts.table)
          .insert({
            name: slugifyCategoryName(label),
            label: label.slice(0, 80),
            sort_order: nextSortOrder(),
          })
          .select("id, name, label, sort_order")
          .single();
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = "Add";
        }
        if (error) {
          if (error.code === "23505" && addError) {
            addError.textContent = `${opts.noun[0].toUpperCase()}${opts.noun.slice(1)} already exists.`;
            addError.classList.remove("hidden");
          } else AppError.handle(error, { target: addError });
          return;
        }
        cache = [...cache, inserted];
        addForm.reset();
        addSuccess?.classList.remove("hidden");
        render(cache);
      });
    }
  }

  return { init };
}

function initExpenseCategories() {
  createSortableCategoryManager({
    table: "expense_categories",
    tbodyId: "settings-expense-categories",
    addFormId: "expense-category-add-form",
    labelInputId: "expense-category-label",
    addErrorId: "expense-category-add-error",
    addSuccessId: "expense-category-add-success",
    prefix: "expense-category",
    emptyMessage: "No categories.",
    noun: "category",
    usageTable: "expenses",
    usageColumn: "category",
    usageNoun: "expense(s)",
    deleteTitle: "Delete category",
    editAriaLabel: "Category name",
  }).init();
}

function initDocumentTypeCategories() {
  createSortableCategoryManager({
    table: "document_categories",
    tbodyId: "settings-document-categories",
    addFormId: "document-category-add-form",
    labelInputId: "document-category-label",
    addErrorId: "document-category-add-error",
    addSuccessId: "document-category-add-success",
    prefix: "document-category",
    emptyMessage: "No document types.",
    noun: "document type",
    usageTable: "invoice_documents",
    usageColumn: "category",
    usageNoun: "document(s)",
    deleteTitle: "Delete document type",
    editAriaLabel: "Document type name",
  }).init();
}

// ─── Staff salaries ──────────────────────────────────────────────────────────

function initStaffSalaries() {
  const tbody = /** @type {HTMLElement} */ (document.getElementById("emp-salaries-body"));
  const successEl = document.getElementById("emp-salaries-success");
  const errorEl = document.getElementById("emp-salaries-error");
  if (!tbody) return;

  let staffList = [];

  async function loadSalaries() {
    try {
      staffList = await StaffEmployees.loadActiveEmployees(window.supabaseClient, {
        isAdmin: true,
        useCache: false,
      });
      renderSalariesTable();
    } catch (error) {
      tbody.innerHTML = `<tr><td colspan="5" class="error">${escapeHtml(AppError.getUserMessage(error))}</td></tr>`;
    }
  }

  function formatPfContributionValue(value) {
    if (value == null || value === "") return "";
    const n = Number(value);
    return Number.isFinite(n) ? String(n) : "";
  }

  function renderSalariesTable() {
    if (!staffList.length) {
      tbody.innerHTML =
        '<tr><td colspan="5" class="muted">No staff yet. <a href="staff.html">Add staff in HR → Staff</a> first.</td></tr>';
      return;
    }
    tbody.innerHTML = staffList
      .map(
        (s) => `
      <tr data-employee-id="${escapeHtml(s.id)}">
        <td>${escapeHtml(s.name)}</td>
        <td>${escapeHtml(s.role_display ?? "—")}</td>
        <td>
          <input inputmode="decimal" type="text" class="emp-salary-input" min="0" step="0.01" value="${escapeHtml(String(s.monthly_salary ?? 0))}" aria-label="Monthly salary for ${escapeHtml(s.name)}" />
        </td>
        <td>
          <input inputmode="numeric" type="text" class="emp-pf-input" min="0" step="1" placeholder="e.g. 200 or 150" value="${escapeHtml(formatPfContributionValue(s.pf_contribution))}" aria-label="PF contribution for ${escapeHtml(s.name)}" />
        </td>
        <td>
          <button type="button" class="save-emp-salary-btn button-secondary" data-id="${escapeHtml(s.id)}">Save</button>
        </td>
      </tr>`
      )
      .join("");
  }

  tbody.addEventListener("click", async (e) => {
    const t = e.target;
    if (!(t instanceof Element)) return;
    const btn = /** @type {HTMLButtonElement | null} */ (t.closest(".save-emp-salary-btn"));
    if (!btn) return;
    e.preventDefault();
    const id = btn.getAttribute("data-id");
    const row = tbody.querySelector(`tr[data-employee-id="${id}"]`);
    const salaryInput = /** @type {HTMLInputElement | null | undefined} */ (row?.querySelector(".emp-salary-input"));
    const pfInput = /** @type {HTMLInputElement | null | undefined} */ (row?.querySelector(".emp-pf-input"));
    const monthlySalary = Number(salaryInput?.value ?? 0);
    const pfRaw = pfInput?.value ?? "";
    const pfContribution = String(pfRaw).trim() === "" ? null : Number(pfRaw);
    if (!Number.isFinite(monthlySalary) || monthlySalary < 0) {
      if (errorEl) {
        errorEl.textContent = "Enter a valid salary (0 or more).";
        errorEl.classList.remove("hidden");
      }
      successEl?.classList.add("hidden");
      return;
    }
    if (pfContribution != null && (!Number.isFinite(pfContribution) || pfContribution < 0)) {
      if (errorEl) {
        errorEl.textContent = "Enter a valid PF contribution (0 or more), or leave blank.";
        errorEl.classList.remove("hidden");
      }
      successEl?.classList.add("hidden");
      return;
    }
    btn.disabled = true;
    btn.textContent = "Saving…";
    successEl?.classList.add("hidden");
    errorEl?.classList.add("hidden");
    const { error } = await window.supabaseClient
      .from("employees")
      .update({ monthly_salary: monthlySalary, pf_contribution: pfContribution })
      .eq("id", /** @type {string} */ (id));
    btn.disabled = false;
    btn.textContent = "Save";
    if (error) {
      AppError.handle(error, { target: errorEl });
      return;
    }
    StaffEmployees.invalidateActiveEmployeesCache();
    const item = staffList.find((s) => s.id === id);
    if (item) {
      item.monthly_salary = monthlySalary;
      item.pf_contribution = pfContribution;
    }
    successEl?.classList.remove("hidden");
  });

  void loadSalaries();
}

function initAccessListDelete() {
  const tbody = document.getElementById("settings-table-body");
  AdminDelete.bindOnce(tbody, ".staff-access-delete-btn", deleteStaffAccess, "staffAccessDeleteBound");
}

async function deleteStaffAccess(btn) {
  const email = btn.dataset.email || "";
  const errorEl = document.getElementById("access-list-error");
  errorEl?.classList.add("hidden");

  await AdminDelete.execute({
    btn,
    auth: currentAuth,
    actionLabel: "remove users from the access list",
    confirmMessage: `Remove ${email} from the access list?\n\nThis deletes their app access and Supabase login. This cannot be undone.`,
    deleteFn: () => window.supabaseClient.rpc("delete_staff", { p_email: email }),
    cacheScope: "operational",
    onSuccess: async () => {
      if (typeof invalidateUserRoleCache === "function") invalidateUserRoleCache(email);
      await loadStaffList();
    },
    errorContext: { context: "deleteStaffAccess", email },
  });
}

async function loadStaffList() {
  const tbody = document.getElementById("settings-table-body");
  if (!tbody) return;
  tbody.innerHTML = "<tr><td colspan='5' class='muted'>Loading…</td></tr>";
  const { data, error } = await window.supabaseClient
    .from("users")
    .select("email, display_name, role, created_at")
    .order("created_at", { ascending: false })
    .limit(LOOKUP_ROW_LIMIT);
  if (error) {
    tbody.innerHTML = `<tr><td colspan='5' class='error'>${escapeHtml(AppError.getUserMessage(error))}</td></tr>`;
    return;
  }
  if (!data?.length) {
    tbody.innerHTML = "<tr><td colspan='5' class='muted'>No users yet.</td></tr>";
    return;
  }
  const currentEmail = currentAuth?.session?.user?.email?.toLowerCase() ?? "";
  tbody.innerHTML = data
    .map((row) => {
      const isSelf = row.email?.toLowerCase() === currentEmail;
      const actionCell = isSelf
        ? `<td class="table-actions muted">—</td>`
        : `<td class="table-actions">${AdminDelete.buttonHtml({
            selector: "staff-access-delete-btn",
            data: { email: row.email },
            label: "Remove",
            title: "Remove from access list",
            small: true,
          })}</td>`;
      return `
    <tr>
      <td>${escapeHtml(row.email)}</td>
      <td>${escapeHtml(row.display_name ?? "—")}</td>
      <td>${escapeHtml(row.role)}</td>
      <td>${formatSettingsDate(row.created_at)}</td>
      ${actionCell}
    </tr>`;
    })
    .join("");
}

function formatSettingsDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

// ─── App errors ──────────────────────────────────────────────────────────────

function shortBrowser(userAgent) {
  const ua = userAgent || "";
  const os = /Android/i.test(ua) ? "Android" : /iPhone|iPad/i.test(ua) ? "iOS" : /Windows/i.test(ua) ? "Windows" : /Mac OS/i.test(ua) ? "Mac" : "";
  const browser = /Edg\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
  return [browser, os].filter(Boolean).join(" · ") || "—";
}

async function loadClientErrors() {
  const tbody = document.getElementById("client-errors-body");
  if (!tbody) return;
  tbody.innerHTML = "<tr><td colspan='6' class='muted'>Loading…</td></tr>";
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await window.supabaseClient
    .from("client_errors")
    .select("created_at, user_email, role, page, message, code, context, app_version, user_agent")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) {
    tbody.innerHTML = `<tr><td colspan='6' class='error'>${escapeHtml(AppError.getUserMessage(error))}</td></tr>`;
    return;
  }
  if (!data?.length) {
    tbody.innerHTML = "<tr><td colspan='6' class='muted'>No errors in the last 7 days.</td></tr>";
    return;
  }
  tbody.innerHTML = data
    .map((row) => {
      const ctx = /** @type {any} */ (row.context);
      const where = ctx?.context || ctx?.source || "";
      const detail = [row.code, where].filter(Boolean).join(" · ");
      return `
        <tr>
          <td>${escapeHtml(formatDateTime(row.created_at))}</td>
          <td>${escapeHtml(row.user_email || "—")}<br><small class="muted">${escapeHtml(row.role || "unprovisioned")}</small></td>
          <td>${escapeHtml(row.page || "—")}</td>
          <td>${escapeHtml(row.message)}${detail ? `<br><small class="muted">${escapeHtml(detail)}</small>` : ""}</td>
          <td><small>${escapeHtml(row.app_version || "—")}</small></td>
          <td title="${escapeHtml(row.user_agent || "")}">${escapeHtml(shortBrowser(row.user_agent))}</td>
        </tr>`;
    })
    .join("");
}
