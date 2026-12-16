// @ts-check
/* global AppDialog, AppError, CacheInvalidation, formatCurrency, amountInWordsINR, getLocalDateString, formRequestId, clearFormRequestId, searchCreditCustomers, normCustomerName, debounce, html, setHtml, trustedHtml, LOOKUP_ROW_LIMIT */

/**
 * Quick add (phones): a "+" button above the daily tab bar opens one sheet to record a credit
 * sale or an expense for today without leaving the current page. Same server path as the full
 * forms: add_credit_entry / add_expense (station "today", retry-safe through p_request_id).
 * Payments stay on Credit, which shows the customer's balance first.
 */
(function () {
  const SALARY_CATEGORY = "salary";
  /** @type {HTMLDialogElement | null} */
  let dialog = null;
  let categoriesLoaded = false;
  /** @type {Map<string, any>} */
  const customersByName = new Map();

  const SHEET_HTML = `
    <div class="app-modal-backdrop" data-quick-close></div>
    <div class="card app-modal-panel quick-add-panel">
      <div class="app-modal-head">
        <h2 id="quick-add-title">Quick add · today</h2>
        <button type="button" class="app-modal-close" data-quick-close aria-label="Close"><span class="icon icon--close" aria-hidden="true"></span></button>
      </div>
      <div class="quick-add-tabs" role="tablist" aria-label="What to add">
        <button type="button" role="tab" class="quick-add-tab is-active" aria-selected="true" data-quick-tab="credit">Credit sale</button>
        <button type="button" role="tab" class="quick-add-tab" aria-selected="false" data-quick-tab="expense">Expense</button>
      </div>

      <form id="quick-add-credit" class="form" data-quick-form="credit" autocomplete="off" novalidate>
        <div class="form-grid">
          <div class="form-field form-field-span">
            <label for="quick-credit-customer">Customer</label>
            <input id="quick-credit-customer" name="customer" type="text" list="quick-credit-customers" required maxlength="120" autocomplete="off" />
            <datalist id="quick-credit-customers"></datalist>
          </div>
          <div class="form-field">
            <label for="quick-credit-fuel">Fuel</label>
            <select id="quick-credit-fuel" name="fuel">
              <option value="HSD" selected>Diesel (HSD)</option>
              <option value="MS">Petrol (MS)</option>
            </select>
          </div>
          <div class="form-field">
            <label for="quick-credit-amount">Amount (₹)</label>
            <input id="quick-credit-amount" name="amount" type="text" inputmode="decimal" required placeholder="0" aria-describedby="quick-credit-words" />
            <span id="quick-credit-words" class="muted text-sm" aria-live="polite"></span>
          </div>
          <div class="form-field form-field-span">
            <label for="quick-credit-vehicle">Vehicle no. <span class="optional-label">(opt.)</span></label>
            <input id="quick-credit-vehicle" name="vehicle" type="text" maxlength="32" autocapitalize="characters" placeholder="WB12AB3456" />
          </div>
        </div>
        <p class="error hidden" data-quick-error role="alert"></p>
        <button type="submit" class="quick-add-save">Save sale</button>
      </form>

      <form id="quick-add-expense" class="form hidden" data-quick-form="expense" autocomplete="off" novalidate>
        <div class="form-grid">
          <div class="form-field">
            <label for="quick-expense-category">Category</label>
            <select id="quick-expense-category" name="category" required><option value="">Loading…</option></select>
          </div>
          <div class="form-field">
            <label for="quick-expense-amount">Amount (₹)</label>
            <input id="quick-expense-amount" name="amount" type="text" inputmode="decimal" required placeholder="0" />
          </div>
          <div class="form-field form-field-span">
            <label for="quick-expense-note">Description <span class="optional-label">(opt.)</span></label>
            <input id="quick-expense-note" name="description" type="text" maxlength="500" />
          </div>
        </div>
        <p class="error hidden" data-quick-error role="alert"></p>
        <button type="submit" class="quick-add-save">Save expense</button>
      </form>
    </div>`;

  /** @param {string} raw */
  function parseAmount(raw) {
    const n = Number(String(raw || "").trim().replace(/,/g, ""));
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
  }

  /** @param {HTMLFormElement} form @param {string} message */
  function showError(form, message) {
    const el = /** @type {HTMLElement | null} */ (form.querySelector("[data-quick-error]"));
    if (!el) return;
    el.textContent = message;
    el.classList.toggle("hidden", !message);
  }

  /** @param {string} tab */
  function selectTab(tab) {
    if (!dialog) return;
    dialog.querySelectorAll("[data-quick-tab]").forEach((node) => {
      const btn = /** @type {HTMLElement} */ (node);
      const on = btn.dataset.quickTab === tab;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    });
    dialog.querySelectorAll("[data-quick-form]").forEach((node) => {
      const form = /** @type {HTMLElement} */ (node);
      form.classList.toggle("hidden", form.dataset.quickForm !== tab);
    });
    if (tab === "expense") void loadCategories();
    const first = /** @type {HTMLElement | null} */ (
      dialog.querySelector(`[data-quick-form="${tab}"] input, [data-quick-form="${tab}"] select`)
    );
    first?.focus();
  }

  async function loadCategories() {
    if (categoriesLoaded || !dialog) return;
    const select = /** @type {HTMLSelectElement | null} */ (dialog.querySelector("#quick-expense-category"));
    if (!select) return;
    const { data, error } = await window.supabaseClient
      .from("expense_categories")
      .select("name, label")
      .order("sort_order", { ascending: true })
      .order("label", { ascending: true })
      .limit(LOOKUP_ROW_LIMIT);
    if (error) {
      AppError.report(error, { context: "quickAdd.loadCategories" });
      setHtml(select, html`<option value="">Could not load categories</option>`);
      return;
    }
    const rows = (data || []).filter((row) => row.name !== SALARY_CATEGORY);
    setHtml(
      select,
      html`<option value="">Select category</option>${rows.map((row) => html`<option value="${row.name}">${row.label}</option>`)}`
    );
    categoriesLoaded = true;
  }

  const suggestCustomers = debounce(async (/** @type {string} */ query) => {
    if (!dialog) return;
    try {
      const rows = await searchCreditCustomers(query);
      customersByName.clear();
      for (const row of rows) {
        const key = normCustomerName(row.customer_name);
        if (!customersByName.has(key)) customersByName.set(key, row);
      }
      const list = dialog.querySelector("#quick-credit-customers");
      if (list) {
        setHtml(list, html`${[...customersByName.values()].map((row) => html`<option value="${row.customer_name}"></option>`)}`);
      }
    } catch (err) {
      AppError.report(err, { context: "quickAdd.searchCustomers" });
    }
  }, 200);

  function syncWords() {
    if (!dialog) return;
    const input = /** @type {HTMLInputElement | null} */ (dialog.querySelector("#quick-credit-amount"));
    const out = dialog.querySelector("#quick-credit-words");
    if (!input || !out) return;
    const amount = parseAmount(input.value);
    out.textContent = amount >= 1000 ? amountInWordsINR(amount) : "";
  }

  /** @param {HTMLFormElement} form */
  async function saveCredit(form) {
    const data = new FormData(form);
    const name = String(data.get("customer") || "").trim().replace(/\s+/g, " ");
    const amount = parseAmount(String(data.get("amount") || ""));
    if (!name) return showError(form, "Enter the customer.");
    if (!(amount > 0)) return showError(form, "Enter an amount greater than 0.");

    const existing = customersByName.get(normCustomerName(name)) || null;
    const net = existing ? Number(existing.amount_due || 0) - Number(existing.prepaid_balance || 0) : 0;
    const limit = Number(existing?.credit_limit || 0);
    if (!existing) {
      const ok = await AppDialog.confirm(`Create a new customer “${name}” and record ${formatCurrency(amount)}?`, {
        title: "New customer",
        confirmLabel: "Save sale",
      });
      if (!ok) return;
    } else if (limit > 0 && net + amount > limit) {
      const ok = await AppDialog.confirm(
        `${name} has a credit limit of ${formatCurrency(limit)}. This sale goes over it. Save ${formatCurrency(amount)} anyway?`,
        { title: "Over credit limit", confirmLabel: "Save sale" }
      );
      if (!ok) return;
    }

    const params = {
      p_customer_name: name,
      p_transaction_date: getLocalDateString(),
      p_amount: amount,
      p_fuel_type: String(data.get("fuel") || "HSD"),
      p_vehicle_no: String(data.get("vehicle") || "").trim() || null,
    };
    const { error } = await window.supabaseClient.rpc("add_credit_entry", {
      ...params,
      p_request_id: formRequestId(form, params),
    });
    if (error) throw error;
    clearFormRequestId(form);
    try {
      localStorage.setItem("credit-updated", String(Date.now()));
    } catch (_) {
      /* other tabs refresh on their next load */
    }
    return `Credit ${formatCurrency(amount)} for ${name} saved.`;
  }

  /** @param {HTMLFormElement} form */
  async function saveExpense(form) {
    const data = new FormData(form);
    const category = String(data.get("category") || "");
    const amount = parseAmount(String(data.get("amount") || ""));
    if (!category) return showError(form, "Choose a category.");
    if (!(amount > 0)) return showError(form, "Enter an amount greater than 0.");
    const params = {
      p_date: getLocalDateString(),
      p_category: category,
      p_amount: amount,
      p_description: String(data.get("description") || "").trim() || null,
    };
    const { error } = await window.supabaseClient.rpc("add_expense", {
      ...params,
      p_request_id: formRequestId(form, params),
    });
    if (error) throw error;
    clearFormRequestId(form);
    try {
      localStorage.setItem("expenses-updated", String(Date.now()));
    } catch (_) {
      /* other tabs refresh on their next load */
    }
    return `Expense ${formatCurrency(amount)} saved.`;
  }

  /** @param {SubmitEvent} event */
  async function onSubmit(event) {
    event.preventDefault();
    const form = /** @type {HTMLFormElement} */ (event.target);
    const btn = /** @type {HTMLButtonElement | null} */ (form.querySelector(".quick-add-save"));
    if (btn?.disabled) return;
    showError(form, "");
    const label = btn?.textContent || "";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Saving…";
    }
    try {
      const done = form.dataset.quickForm === "credit" ? await saveCredit(form) : await saveExpense(form);
      if (!done) return;
      if (typeof CacheInvalidation !== "undefined") CacheInvalidation.invalidate("operational");
      form.reset();
      syncWords();
      close();
      AppDialog.toast(done, "success");
      document.dispatchEvent(new CustomEvent("bpf:quick-added", { detail: { kind: form.dataset.quickForm } }));
    } catch (err) {
      AppError.report(err, { context: `quickAdd.${form.dataset.quickForm}` });
      showError(form, AppError.getUserMessage(err) || "Could not save. Try again.");
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = label;
      }
    }
  }

  function close() {
    if (dialog) AppDialog.hide(dialog);
  }

  function ensureDialog() {
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.className = "app-modal app-modal-shell quick-add";
    dialog.setAttribute("aria-labelledby", "quick-add-title");
    // Static markup: no interpolated data.
    setHtml(dialog, trustedHtml(SHEET_HTML));
    document.body.appendChild(dialog);
    dialog.addEventListener("click", (event) => {
      const target = /** @type {HTMLElement} */ (event.target);
      if (target.closest("[data-quick-close]")) close();
      const tab = /** @type {HTMLElement | null} */ (target.closest("[data-quick-tab]"));
      if (tab?.dataset.quickTab) selectTab(tab.dataset.quickTab);
    });
    dialog.querySelectorAll("form").forEach((form) => form.addEventListener("submit", (e) => void onSubmit(e)));
    const customer = /** @type {HTMLInputElement | null} */ (dialog.querySelector("#quick-credit-customer"));
    customer?.addEventListener("input", () => suggestCustomers(customer.value));
    dialog.querySelector("#quick-credit-amount")?.addEventListener("input", syncWords);
    return dialog;
  }

  function open(tab = "credit") {
    const el = ensureDialog();
    AppDialog.show(el, { focus: false });
    selectTab(tab);
    suggestCustomers("");
  }

  function mountButton() {
    if (!document.body.classList.contains("has-app-tabbar")) return;
    if (document.getElementById("quick-add-fab")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "quick-add-fab";
    btn.className = "quick-add-fab no-print";
    btn.setAttribute("aria-label", "Quick add credit sale or expense");
    btn.setAttribute("aria-haspopup", "dialog");
    btn.textContent = "+";
    btn.addEventListener("click", () => open());
    document.body.appendChild(btn);
  }

  /** Mount once the page knows it is signed in (tab bar added by appNav for staff pages). */
  function init() {
    if (!window.supabaseClient) return;
    mountButton();
  }

  window.QuickAdd = { open, init };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
