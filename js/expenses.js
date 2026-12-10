// @ts-check
/* global requireAuth, applyRoleVisibility, formatCurrency, AppCache, AppError, readDateRangeFromControls, createDateRangeFilter, getMonthRange, AdminDelete, CacheInvalidation, initPersistedDateInput, finishRecordFormSave, RECORD_DATE_KEYS, formRequestId, clearFormRequestId, mountLoadMorePager, syncLoadMorePager, bindUnsavedDraft, captureDomDraftFields, omitDraftFields, initPageSections, LOOKUP_ROW_LIMIT, runAppRequest, supabaseClient, renderTableRetryRow, resetPaginationLoading, escapeHtml, isCancelledRequestError, bindLiveRefresh, isSettingsPanelActive, highlightSavedEntry */

// Category labels: loaded from expense_categories; legacy fallbacks for old DB values
/** @type {Record<string, string>} */
let CATEGORY_LABEL_MAP = {};
const LEGACY_CATEGORY_LABELS = {
  miscellanious: "Miscellaneous",
  mstest: "Miscellaneous",
  hsdtest: "Others",
};

function getCategoryLabel(value) {
  return CATEGORY_LABEL_MAP[value] || LEGACY_CATEGORY_LABELS[value] || value || "—";
}

/** Salary is recorded on salary.html; linked expense rows stay for day-closing totals only. */
const SALARY_EXPENSE_CATEGORY = "salary";
const LAST_EXPENSE_CATEGORY_KEY = "bpf.expense.lastCategory";

function readLastExpenseCategory() {
  try {
    return localStorage.getItem(LAST_EXPENSE_CATEGORY_KEY) || "";
  } catch (_) {
    return "";
  }
}

function rememberExpenseCategory(category) {
  if (!category) return;
  try {
    localStorage.setItem(LAST_EXPENSE_CATEGORY_KEY, category);
  } catch (_) {
    /* private mode */
  }
}

function applyNonSalaryExpenseFilter(query) {
  return query.neq("category", SALARY_EXPENSE_CATEGORY);
}

// Pagination state
const PAGE_SIZE = 20;
/** @type {any} */
let currentAuth = null;
let expensesPagination = {
  offset: 0,
  hasMore: true,
  totalCount: 0,
  isLoading: false,
};

document.addEventListener("DOMContentLoaded", async () => {
  await window.configPromise;
  const auth = await requireAuth({
    allowedRoles: ["admin", "supervisor"],
    onDenied: "dashboard.html",
    pageName: "expenses",
  });
  if (!auth) return;
  currentAuth = auth;
  applyRoleVisibility(auth.role);

  const actionsHead = document.getElementById("expense-actions-head");
  if (actionsHead) actionsHead.hidden = auth.role !== "admin";

  if (typeof initPageSections === "function") {
    initPageSections({ defaultSection: "record", validSections: ["record", "history"] });
  }

  await loadAndFillCategorySelect();

  const form = /** @type {HTMLFormElement | null} */ (document.getElementById("expense-form"));
  const successEl = document.getElementById("expense-success");
  const errorEl = document.getElementById("expense-error");
  const dateInput = /** @type {HTMLInputElement | null} */ (document.getElementById("expense-date"));

  if (dateInput) {
    initPersistedDateInput(dateInput, RECORD_DATE_KEYS.expense);
  }

  /** @type {any} */
  let draft = null;
  if (form && typeof bindUnsavedDraft === "function") {
    // The date is remembered separately; an old draft must not bring back yesterday.
    draft = bindUnsavedDraft({
      key: "expense.record",
      root: form,
      capture: () => omitDraftFields(captureDomDraftFields(form), ["date"]),
      skipTarget: (/** @type {any} */ target) => target?.name === "date",
    });
    draft.adoptServerState();
    if (draft.restore()) AppError.showToast("Restored an unsaved expense from this device.", "info");
  }

  if (form) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const submitBtn = /** @type {HTMLButtonElement | null} */ (form.querySelector('button[type="submit"]'));
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = "Saving…";
      }
      successEl?.classList.add("hidden");
      errorEl?.classList.add("hidden");

      const formData = new FormData(form);
      const payload = {
        date: String(formData.get("date") ?? ""),
        category: String(formData.get("category") ?? "") || null,
        description: String(formData.get("description") ?? "") || undefined,
        amount: Number(formData.get("amount") || 0),
      };

      const failExpense = (message, field) => {
        AppError.showSaveError(message, { target: errorEl, field, form });
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = "Save expense";
        }
      };

      if (!payload.date) {
        failExpense("Date is required.", document.getElementById("expense-date"));
        return;
      }

      if (!payload.category) {
        failExpense("Please select a category.", document.getElementById("expense-category"));
        return;
      }

      if (!(payload.amount > 0)) {
        failExpense("Amount must be greater than 0.", document.getElementById("expense-amount"));
        return;
      }

      // Same id while the form is unchanged; a retry replays the first save instead of duplicating.
      const { error } = await window.supabaseClient.rpc("add_expense", {
        p_date: payload.date,
        p_category: payload.category,
        p_amount: payload.amount,
        p_description: payload.description,
        p_request_id: formRequestId(form, payload),
      });
      if (!error) clearFormRequestId(form);

      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "Save expense";
      }

      if (error) {
        AppError.handle(error, { target: errorEl, form });
        return;
      }

      const savedDate = payload.date;
      rememberExpenseCategory(payload.category);
      finishRecordFormSave(form, { date: savedDate, category: payload.category }, { date: RECORD_DATE_KEYS.expense });
      draft?.markClean();
      successEl?.classList.remove("hidden");
      highlightSavedEntry(document.getElementById("expense-table-body"), [savedDate, formatCurrency(payload.amount)]);
      loadExpenses(true);
      try {
        localStorage.setItem("expenses-updated", String(Date.now()));
      } catch (e) {
        /* ignore */
      }
      // Invalidate cache so dashboard reflects new expense immediately
      if (typeof CacheInvalidation !== "undefined") {
        CacheInvalidation.invalidate("operational");
      }
    });
  }

  initExpenseFilter();
  initExpensesPaginationControls();
  loadExpenses(true);
});

async function loadAndFillCategorySelect() {
  const select = /** @type {HTMLSelectElement | null} */ (document.getElementById("expense-category"));
  if (!select) return;

  const { data, error } = await window.supabaseClient
    .from("expense_categories")
    .select("name, label")
    .order("sort_order", { ascending: true })
    .order("label", { ascending: true })
    .limit(LOOKUP_ROW_LIMIT);

  CATEGORY_LABEL_MAP = {};
  const categories = [];
  if (!error && data?.length) {
    data.forEach((row) => {
      CATEGORY_LABEL_MAP[row.name] = row.label;
      categories.push({ value: row.name, label: row.label });
    });
  }
  Object.assign(CATEGORY_LABEL_MAP, LEGACY_CATEGORY_LABELS);

  select.innerHTML = "";
  const optPlaceholder = document.createElement("option");
  optPlaceholder.value = "";
  optPlaceholder.textContent = "Select category";
  select.appendChild(optPlaceholder);
  categories
    .filter((c) => c.value !== SALARY_EXPENSE_CATEGORY)
    .forEach((c) => {
      const opt = document.createElement("option");
      opt.value = c.value;
      opt.textContent = c.label;
      select.appendChild(opt);
    });

  const lastCategory = readLastExpenseCategory();
  if (lastCategory && [...select.options].some((opt) => opt.value === lastCategory)) {
    select.value = lastCategory;
  }
  if (!select.dataset.categoryMemoryBound) {
    select.dataset.categoryMemoryBound = "1";
    select.addEventListener("change", () => rememberExpenseCategory(select.value));
  }
}

function getExpenseDateRange() {
  const range = readDateRangeFromControls(
    document.getElementById("expense-range"),
    document.getElementById("expense-start"),
    document.getElementById("expense-end")
  );
  if (range) return { start: range.start, end: range.end };
  const today = new Date();
  return getMonthRange(today.getFullYear(), today.getMonth());
}

function initExpenseFilter() {
  createDateRangeFilter({
    storageKey: "expenses",
    ranges: ["this-week", "this-month", "custom"],
    defaultRange: "this-month",
    rangeSelect: "expense-range",
    startInput: "expense-start",
    endInput: "expense-end",
    customRange: "expense-custom-range",
    applyBtn: "expense-apply-filter",
    trigger: "apply",
    urlParam: "date",
    runOnInit: false,
    onApply: () => loadExpenses(true),
  });
}

/**
 * Initialize pagination controls for expenses table
 */
function initExpensesPaginationControls() {
  mountLoadMorePager(document.getElementById("expense-table-body")?.closest("section.card"), {
    infoId: "expenses-pagination-info",
    buttonId: "expenses-load-more",
    onMore: () => loadExpenses(false),
  });
}

/**
 * Load expenses with pagination and optional date filter
 * @param {boolean} reset - If true, resets pagination and reloads for current filter
 */
async function loadExpenses(reset = false) {
  const tbody = document.getElementById("expense-table-body");
  const loadMoreBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("expenses-load-more"));
  const paginationInfo = document.getElementById("expenses-pagination-info");
  const totalRow = document.getElementById("expense-total-row");
  const totalValue = document.getElementById("expense-total-value");
  const emptyCta = document.getElementById("expense-empty-cta");
  const tableEl = tbody?.closest("table");

  if (!tbody) return;
  if (expensesPagination.isLoading) return;
  expensesPagination.isLoading = true;

  const { start, end } = getExpenseDateRange();

  const colCount = currentAuth?.role === "admin" ? 5 : 4;

  if (reset) {
    expensesPagination.offset = 0;
    expensesPagination.hasMore = true;
    expensesPagination.totalCount = 0;
    tbody.innerHTML = `<tr><td colspan='${colCount}' class='muted'>Loading…</td></tr>`;
  }
  if (reset) {
    if (totalRow) totalRow.classList.add("hidden");
    if (emptyCta) emptyCta.classList.add("hidden");
  }
  if (loadMoreBtn) {
    loadMoreBtn.disabled = true;
    loadMoreBtn.textContent = "Loading…";
  }

  try {
    if (reset) {
      const { count, error: countError } = await runAppRequest("Expense count", () =>
        applyNonSalaryExpenseFilter(
          supabaseClient
            .from("expenses")
            .select("id", { count: "exact", head: true })
            .gte("date", start)
            .lte("date", end)
        )
      );
      if (!countError) expensesPagination.totalCount = count || 0;
    }

    const { data, error } = await runAppRequest("Expenses", () =>
      applyNonSalaryExpenseFilter(
        supabaseClient
          .from("expenses")
          .select("id, date, category, description, amount")
          .gte("date", start)
          .lte("date", end)
          .order("date", { ascending: false })
          // Tie-breakers keep pages stable when several expenses share a date.
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(expensesPagination.offset, expensesPagination.offset + PAGE_SIZE - 1)
      )
    );

    if (error) {
      if (reset) {
        renderTableRetryRow(tbody, colCount, AppError.getUserMessage(error), () => loadExpenses(true));
      }
      AppError.report(error, { context: "loadExpenses" });
      resetPaginationLoading(expensesPagination, loadMoreBtn);
      updateExpensesPaginationUI();
      return;
    }

    const fetchedCount = data?.length || 0;
    expensesPagination.offset += fetchedCount;
    expensesPagination.hasMore = fetchedCount === PAGE_SIZE;

    if (reset && !fetchedCount) {
      tbody.innerHTML = "";
      if (tableEl) tableEl.classList.add("hidden");
      if (emptyCta) {
        emptyCta.classList.remove("hidden");
        const emptyText = emptyCta.querySelector("p");
        if (emptyText) emptyText.textContent = "No expenses recorded for this period.";
      }
      if (totalRow) totalRow.classList.add("hidden");
      expensesPagination.isLoading = false;
      updateExpensesPaginationUI();
      return;
    }

    if (reset) {
      tbody.innerHTML = "";
      if (tableEl) tableEl.classList.remove("hidden");
    }

    const isAdmin = currentAuth?.role === "admin";
    data.forEach((row) => {
      const deleteBtn =
        isAdmin && row.id
          ? AdminDelete.buttonHtml({
              selector: "expense-delete-btn",
              data: {
                expenseId: row.id,
                category: row.category || "",
                date: row.date,
                amount: row.amount,
                description: row.description || "",
              },
              title: "Delete expense (admin)",
            })
          : "";
      const actionsCell = isAdmin ? `<td class="table-actions">${deleteBtn}</td>` : "";
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${row.date}</td>
        <td>${escapeHtml(getCategoryLabel(row.category))}</td>
        <td>${escapeHtml(row.description ?? "—")}</td>
        <td>${formatCurrency(row.amount)}</td>
        ${actionsCell}
      `;
      tbody.appendChild(tr);
    });

    if (!tbody.dataset.expenseDeleteBound) {
      AdminDelete.bindOnce(tbody, ".expense-delete-btn", deleteExpense, "expenseDeleteBound");
    }

    if (reset && totalRow && totalValue) {
      const { data: total, error: sumError } = await window.supabaseClient.rpc("sum_expenses", {
        p_start: start,
        p_end: end,
        p_exclude_salary: true,
      });
      if (sumError) {
        AppError.report(sumError, { context: "loadExpenses total" });
        totalRow.classList.add("hidden");
      } else {
        totalValue.textContent = formatCurrency(Number(total ?? 0));
        totalRow.classList.remove("hidden");
      }
    }

  } catch (err) {
    if (reset && !isCancelledRequestError(err)) {
      const colCount = currentAuth?.role === "admin" ? 5 : 4;
      renderTableRetryRow(tbody, colCount, AppError.getUserMessage(err), () => loadExpenses(true));
    }
    if (!isCancelledRequestError(err)) {
      AppError.report(err, { context: "loadExpenses" });
    }
  } finally {
    expensesPagination.isLoading = false;
    updateExpensesPaginationUI();
  }
}

async function deleteExpense(btn) {
  const category = btn.dataset.category || "";
  if (category === "salary") {
    AppError.showToast("Salary expenses are linked to salary payments. Delete the payment from the Salary page instead.", "warning");
    return;
  }

  const expenseId = btn.dataset.expenseId;
  const dateStr = btn.dataset.date || "";
  const amount = Number(btn.dataset.amount || 0);
  const description = btn.dataset.description || "";

  await AdminDelete.execute({
    btn,
    auth: currentAuth,
    actionLabel: "delete expenses",
    confirmMessage: `Delete expense of ${formatCurrency(amount)} on ${dateStr}${description ? ` (${description})` : ""}?\n\nThis cannot be undone.`,
    deleteFn: () => window.supabaseClient.from("expenses").delete().eq("id", expenseId),
    cacheScope: "operational",
    onSuccess: () => loadExpenses(true),
    errorContext: { context: "deleteExpense", expenseId },
  });
}

/**
 * Update pagination UI elements for expenses
 */
function updateExpensesPaginationUI() {
  syncLoadMorePager({
    info: document.getElementById("expenses-pagination-info"),
    button: /** @type {HTMLButtonElement | null} */ (document.getElementById("expenses-load-more")),
    shown: Math.min(expensesPagination.offset, expensesPagination.totalCount || expensesPagination.offset),
    total: expensesPagination.totalCount,
    hasMore: expensesPagination.hasMore,
    noun: "entries",
  });
}

bindLiveRefresh(
  () => {
    resetPaginationLoading(expensesPagination, document.getElementById("expenses-load-more"));
    if (isSettingsPanelActive("history")) void loadExpenses(true);
  },
  { match: () => Boolean(document.getElementById("expense-table-body")) }
);
