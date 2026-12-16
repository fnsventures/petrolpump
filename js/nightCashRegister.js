// @ts-check
/* global requireAuth, applyRoleVisibility, formatCurrency, AppCache, AppError, AppDialog, getLocalDateString, toLocalDateString, escapeHtml, AdminDelete, CacheInvalidation, initPersistedDateInput, savePersistedDate, addDaysToDateString, PumpSettings, loadPumpSettings, formatFuelBadge, formatDisplayDate, PrintUtils, computeDayClosingShort, bindUnsavedDraft, LOOKUP_ROW_LIMIT, fetchAllRows, dcMoney, computeOpenShiftCredit, debounce, initPageSections, bindLiveRefresh, isSettingsPanelActive, formRequestId, clearFormRequestId, shareText, dcDom, dcRegisterPrintRange, dcRegisterPrintRows, deleteDayClosing, isAdmin, loadDayClosingBreakdown, nccAvailableData, nccPreviewData, openCloseDayForDate, printDayClosingRegister, registerLoadedOnce, renderCertifiedStatus */

/**
 * Day closing #register section: saved closings for a range and admin night-cash pickup
 * (get_night_cash_available, preview_night_cash_collection, collect_night_cash).
 */

function fmtNum(value) {
  if (value == null || value === "") return "—";
  return formatCurrency(Number(value));
}

function amtCell(value, extraClass = "") {
  const cls = ["col-amount", extraClass].filter(Boolean).join(" ");
  return `<td class="${cls}">${fmtNum(value)}</td>`;
}

function renderNightCashStatus(isCollected, collectedRef) {
  if (!isCollected) {
    return '<span class="badge badge--warning">At pump</span>';
  }
  const ref = collectedRef ? escapeHtml(collectedRef) : "";
  return `<span class="badge badge--info">Collected</span>${ref ? `<span class="dc-status-ref">${ref}</span>` : ""}`;
}

function formatNightCashMeta(pendingNightCash, collectedNightCash, pendingCount, collectedCount) {
  const parts = [];
  if (pendingCount) parts.push(`${formatCurrency(pendingNightCash)} at pump (${pendingCount})`);
  if (collectedCount) parts.push(`${formatCurrency(collectedNightCash)} collected (${collectedCount})`);
  return parts.length ? parts.join(" · ") : "No night cash in range";
}

function updateRegisterPeriodStats({
  totalPhonePay = 0,
  totalExpenses = 0,
  totalCollection = 0,
  totalNightCash = 0,
  pendingNightCash = 0,
  collectedNightCash = 0,
  pendingCount = 0,
  collectedCount = 0,
  visible = false,
} = {}) {
  const {
    registerPeriodStats: statsEl,
    periodPhonePay,
    periodExpenses,
    periodCollection,
    periodNightCash,
    periodNightCashMeta,
  } = dcDom || {};

  if (!statsEl) return;

  if (!visible) {
    statsEl.classList.add("hidden");
    return;
  }

  statsEl.classList.remove("hidden");
  if (periodPhonePay) periodPhonePay.textContent = fmtNum(totalPhonePay);
  if (periodExpenses) periodExpenses.textContent = fmtNum(totalExpenses);
  if (periodCollection) periodCollection.textContent = fmtNum(totalCollection);
  if (periodNightCash) periodNightCash.textContent = fmtNum(totalNightCash);
  if (periodNightCashMeta) {
    periodNightCashMeta.textContent = formatNightCashMeta(
      pendingNightCash,
      collectedNightCash,
      pendingCount,
      collectedCount
    );
  }
}

async function loadNightCashAvailable() {
  const { nccAvailableTotal: totalEl, nccAvailableDays: daysEl, nccAvailableRange: rangeEl } = dcDom || {};
  if (!totalEl) return null;

  try {
    const { data, error } = await window.supabaseClient.rpc("get_night_cash_available");
    if (error) throw error;
    nccAvailableData = data;

    const total = Number(data?.total_available ?? 0);
    const count = Number(data?.day_count ?? 0);
    totalEl.textContent = fmtNum(total);
    daysEl.textContent = count ? String(count) : "0";
    if (data?.from_date && data?.to_date) {
      rangeEl.textContent = `${formatDisplayDate(data.from_date)} – ${formatDisplayDate(data.to_date)}`;
    } else {
      rangeEl.textContent = count ? "—" : "None pending";
    }

    return data;
  } catch (err) {
    AppError.report(err, { context: "loadNightCashAvailable" });
    nccAvailableData = null;
    totalEl.textContent = "—";
    if (daysEl) daysEl.textContent = "—";
    if (rangeEl) rangeEl.textContent = "Failed to load";
    return null;
  }
}

function applyNightCashCollectRange({ onlyIfEmpty = false, showError = false } = {}) {
  const { nccFromDate: fromInput, nccToDate: toInput, nccCollectError: errorEl, nccPreviewPanel: panel, nccCollectBtn: collectBtn } = dcDom || {};
  if (!fromInput || !toInput) return false;
  if (onlyIfEmpty && (fromInput.value || toInput.value)) return false;
  if (!nccAvailableData?.from_date || !nccAvailableData?.to_date || !Number(nccAvailableData?.day_count)) {
    if (showError && errorEl) {
      errorEl.textContent = "No uncollected night cash to fill.";
      errorEl.classList.remove("hidden");
    }
    return false;
  }
  errorEl?.classList.add("hidden");
  fromInput.value = nccAvailableData.from_date;
  toInput.value = nccAvailableData.to_date;
  panel?.classList.add("hidden");
  nccPreviewData = null;
  if (collectBtn) collectBtn.disabled = true;
  return true;
}

function fillNightCashCollectRange() {
  applyNightCashCollectRange({ showError: true });
}

async function loadNightCashCollectionRegister() {
  const body = dcDom?.nccRegisterBody;
  if (!body) return;

  body.innerHTML = '<tr><td colspan="7" class="muted">Loading…</td></tr>';
  try {
    const { data, error } = await fetchAllRows(() =>
      window.supabaseClient
        .from("night_cash_collections")
        .select("id, collection_reference, from_date, to_date, day_count, total_amount, collected_at, remarks")
        .order("collected_at", { ascending: false })
        .order("id", { ascending: true })
    );
    if (error) throw error;

    if (!data?.length) {
      body.innerHTML = '<tr><td colspan="7" class="muted">No collections recorded yet.</td></tr>';
      return;
    }

    body.innerHTML = data.map((row) => {
      const collectedAt = row.collected_at
        ? new Date(row.collected_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })
        : "—";
      return `<tr>
        <td><code>${escapeHtml(row.collection_reference || "—")}</code></td>
        <td>${escapeHtml(formatDisplayDate(row.from_date))}</td>
        <td>${escapeHtml(formatDisplayDate(row.to_date))}</td>
        <td class="col-num">${row.day_count ?? "—"}</td>
        ${amtCell(row.total_amount)}
        <td>${escapeHtml(collectedAt)}</td>
        <td>${escapeHtml(row.remarks || "—")}</td>
      </tr>`;
    }).join("");
  } catch (err) {
    AppError.report(err, { context: "loadNightCashCollectionRegister" });
    body.innerHTML = `<tr><td colspan="7" class="error">${escapeHtml(err?.message || "Failed to load register.")}</td></tr>`;
  }
}

async function previewNightCashCollection() {
  if (!isAdmin) return;

  const {
    nccFromDate: fromInput,
    nccToDate: toInput,
    nccPreviewBtn: previewBtn,
    nccPreviewPanel: panel,
    nccCollectError: errorEl,
    nccCollectBtn: collectBtn,
    nccPreviewDays: previewDaysEl,
    nccPreviewTotal: previewTotalEl,
    nccPreviewRange: rangeEl,
    nccPreviewWarnings: warningsEl,
    nccPreviewBody: previewBody,
  } = dcDom || {};
  const from = fromInput?.value?.trim();
  const to = toInput?.value?.trim();

  errorEl?.classList.add("hidden");
  nccPreviewData = null;
  if (collectBtn) collectBtn.disabled = true;

  if (!from || !to) {
    AppError.showSaveError("Select both from and to dates.", {
      target: errorEl,
      field: from ? toInput : fromInput,
    });
    panel?.classList.add("hidden");
    return;
  }
  if (from > to) {
    AppError.showSaveError("From date must be on or before to date.", {
      target: errorEl,
      field: fromInput,
    });
    panel?.classList.add("hidden");
    return;
  }

  if (previewBtn) {
    previewBtn.disabled = true;
    previewBtn.textContent = "Loading…";
  }

  try {
    const { data, error } = await window.supabaseClient.rpc("preview_night_cash_collection", {
      p_from_date: from,
      p_to_date: to,
    });
    if (error) throw error;
    nccPreviewData = data;

    const days = Array.isArray(data?.days) ? data.days : [];
    const dayCount = Number(data?.day_count ?? 0);
    const total = Number(data?.total_amount ?? 0);

    if (previewDaysEl) previewDaysEl.textContent = String(dayCount);
    if (previewTotalEl) previewTotalEl.textContent = fmtNum(total);

    if (rangeEl) {
      rangeEl.textContent = `${formatDisplayDate(from)} – ${formatDisplayDate(to)}`;
    }

    const warnings = [];
    const missing = Number(data?.missing_closing_count ?? 0);
    const alreadyCollected = Number(data?.already_collected_count ?? 0);
    if (missing > 0) warnings.push(`${missing} day(s) in range have no day closing and will be skipped.`);
    if (alreadyCollected > 0) warnings.push(`${alreadyCollected} day(s) in range were already collected and are excluded.`);

    if (warningsEl) {
      if (warnings.length) {
        warningsEl.textContent = warnings.join(" ");
        warningsEl.classList.remove("hidden");
      } else {
        warningsEl.classList.add("hidden");
      }
    }

    if (previewBody) {
      previewBody.innerHTML = days.length
        ? days.map((row) => `<tr>
          <td>${escapeHtml(formatDisplayDate(row.date))}</td>
          <td><code>${escapeHtml(row.closing_reference || "—")}</code></td>
          ${amtCell(row.night_cash)}
        </tr>`).join("")
        : '<tr><td colspan="3" class="muted">No uncollected day closings in this range.</td></tr>';
    }

    panel?.classList.remove("hidden");
    if (collectBtn && isAdmin) collectBtn.disabled = dayCount === 0;
  } catch (err) {
    AppError.report(err, { context: "previewNightCashCollection" });
    panel?.classList.add("hidden");
    if (errorEl) {
      errorEl.textContent = err?.message || "Failed to preview collection.";
      errorEl.classList.remove("hidden");
    }
  } finally {
    if (previewBtn) {
      previewBtn.disabled = false;
      previewBtn.textContent = "Preview collection";
    }
  }
}

async function recordNightCashCollection(e) {
  e.preventDefault();
  if (!isAdmin) return;

  const {
    nccFromDate: fromInput,
    nccToDate: toInput,
    nccRemarks: remarksInput,
    nccCollectBtn: collectBtn,
    nccCollectSuccess: successEl,
    nccCollectError: errorEl,
    nccPreviewPanel: panel,
    dateInput,
  } = dcDom || {};
  const from = fromInput?.value?.trim();
  const to = toInput?.value?.trim();
  const remarks = remarksInput?.value?.trim() || null;

  if (!nccPreviewData || Number(nccPreviewData.day_count ?? 0) === 0) {
    await previewNightCashCollection();
    if (!nccPreviewData || Number(nccPreviewData.day_count ?? 0) === 0) return;
  }

  const total = Number(nccPreviewData.total_amount ?? 0);
  const dayCount = Number(nccPreviewData.day_count ?? 0);
  const confirmed = await AppDialog.confirm(
    `Record collection of ${formatCurrency(total)} for ${dayCount} day(s) (${formatDisplayDate(from)} to ${formatDisplayDate(to)})?\n\nSupervisors will no longer be able to edit those day closings. Admins can still modify them.`,
    { title: "Record collection", confirmLabel: "Record" }
  );
  if (!confirmed) return;

  successEl?.classList.add("hidden");
  errorEl?.classList.add("hidden");
  if (collectBtn) {
    collectBtn.disabled = true;
    collectBtn.textContent = "Recording…";
  }

  try {
    const { data, error } = await window.supabaseClient.rpc("collect_night_cash", {
      p_from_date: from,
      p_to_date: to,
      p_remarks: remarks,
    });
    if (error) throw error;

    if (successEl) {
      successEl.textContent = `Collection recorded: ${data?.collection_reference || "OK"} · ${formatCurrency(data?.total_amount ?? total)} for ${data?.day_count ?? dayCount} day(s). Those days are locked for supervisors.`;
      successEl.classList.remove("hidden");
    }

    nccPreviewData = null;
    panel?.classList.add("hidden");
    if (remarksInput) remarksInput.value = "";
    if (fromInput) fromInput.value = "";
    if (toInput) toInput.value = "";

    registerLoadedOnce = true;
    await refreshRegisterPanel();

    if (dateInput?.value) await loadDayClosingBreakdown(dateInput.value);
  } catch (err) {
    AppError.report(err, { context: "recordNightCashCollection" });
    if (errorEl) {
      errorEl.textContent = err?.message || "Failed to record collection.";
      errorEl.classList.remove("hidden");
    }
  } finally {
    if (collectBtn) {
      collectBtn.textContent = "Record collection";
      collectBtn.disabled = !nccPreviewData || Number(nccPreviewData.day_count ?? 0) === 0;
    }
  }
}

function initNightCashCollection() {
  const { nccPreviewBtn: previewBtn } = dcDom || {};
  const form = document.getElementById("ncc-collect-form");
  const fillBtn = document.getElementById("ncc-fill-range-btn");
  if (!previewBtn && !form) return;

  previewBtn?.addEventListener("click", () => previewNightCashCollection());
  fillBtn?.addEventListener("click", fillNightCashCollectRange);
  form?.addEventListener("submit", recordNightCashCollection);
}

async function refreshRegisterPanel() {
  await loadRegisterNightCashData({ alsoLoadClosings: true });
}

function isRegisterSectionActive() {
  return (location.hash || "").replace(/^#/, "") === "register";
}

async function loadRegisterNightCashData({ alsoLoadClosings = false } = {}) {
  const start = dcDom?.registerStart?.value?.trim();
  const end = dcDom?.registerEnd?.value?.trim();
  const tasks = [loadNightCashAvailable(), loadNightCashCollectionRegister()];

  if (alsoLoadClosings) {
    registerLoadedOnce = true;
    if (start && end) tasks.push(loadDayClosingRegister());
  }

  await Promise.all(tasks);
  applyNightCashCollectRange({ onlyIfEmpty: true });
}

async function onRegisterSectionShown() {
  await loadRegisterNightCashData({ alsoLoadClosings: true });
}

async function loadDayClosingRegister() {
  const {
    registerStart,
    registerEnd,
    registerLoadBtn,
    registerBody,
    registerFoot,
    registerStatus: statusFilter,
    registerSummary: summaryEl,
  } = dcDom || {};
  if (!registerStart || !registerEnd || !registerBody) return;

  const start = registerStart.value?.trim();
  const end = registerEnd.value?.trim();
  if (!start || !end) {
    if (summaryEl) summaryEl.textContent = "Select a date range and load.";
    return;
  }

  const colCount = isAdmin ? 14 : 13;
  if (registerLoadBtn) registerLoadBtn.disabled = true;
  registerBody.innerHTML = `<tr><td colspan='${colCount}' class='muted'>Loading…</td></tr>`;
  if (registerFoot) registerFoot.hidden = true;

  try {
    const status = statusFilter?.value || "all";
    const closingsQuery = fetchAllRows(() => {
      let query = window.supabaseClient
        .from("day_closing")
        .select("id, date, closing_reference, total_sale, collection, short_previous, credit_today, expenses_today, night_cash, phone_pay, short_today, remarks, certified, certified_at, night_cash_collection_id, night_cash_collections(collection_reference)")
        .gte("date", start)
        .lte("date", end)
        .order("date", { ascending: false })
        .order("id", { ascending: true });
      if (status === "pending") query = query.is("night_cash_collection_id", null);
      else if (status === "collected") query = query.not("night_cash_collection_id", "is", null);
      return query;
    });

    const latestQuery = isAdmin
      ? window.supabaseClient
          .from("day_closing")
          .select("date")
          .order("date", { ascending: false })
          .limit(1)
          .maybeSingle()
      : Promise.resolve({ data: null });

    const [{ data, error }, { data: latestRow }] = await Promise.all([
      closingsQuery,
      latestQuery,
    ]);
    if (error) throw error;

    const rows = data || [];
    dcRegisterPrintRows = rows;
    dcRegisterPrintRange = { start, end, status };

    if (!rows.length) {
      dcRegisterPrintRows = [];
      registerBody.innerHTML = `<tr><td colspan='${colCount}' class='muted'>No closing statements match this filter.</td></tr>`;
      if (registerFoot) registerFoot.hidden = true;
      updateRegisterPeriodStats({ visible: false });
      if (summaryEl) {
        summaryEl.textContent = `No rows for ${formatDisplayDate(start)} – ${formatDisplayDate(end)} (${status === "all" ? "all" : status}).`;
      }
      return;
    }

    const latestDate = latestRow?.date || null;
    const totals = {
      pendingNightCash: 0,
      collectedNightCash: 0,
      pendingCount: 0,
      collectedCount: 0,
      totalCollection: 0,
      totalCredit: 0,
      totalExpenses: 0,
      totalNightCash: 0,
      totalPhonePay: 0,
    };
    const htmlRows = [];

    for (const row of rows) {
      const d = row.date;
      const ref = row.closing_reference ?? "—";
      const collectedRef = row.night_cash_collections?.collection_reference;
      const isCollected = !!row.night_cash_collection_id;
      const nightCashAmt = Number(row.night_cash ?? 0);

      totals.totalCollection += Number(row.collection ?? 0);
      totals.totalCredit += Number(row.credit_today ?? 0);
      totals.totalExpenses += Number(row.expenses_today ?? 0);
      totals.totalNightCash += nightCashAmt;
      totals.totalPhonePay += Number(row.phone_pay ?? 0);

      if (isCollected) {
        totals.collectedNightCash += nightCashAmt;
        totals.collectedCount += 1;
      } else {
        totals.pendingNightCash += nightCashAmt;
        totals.pendingCount += 1;
      }

      // Mirrors delete_day_closing: only the latest closing, and never collected or certified ones,
      // so the short chain (short_previous) of later days is never orphaned.
      const canDelete = isAdmin && row.id && row.date === latestDate && !isCollected && !row.certified;
      const deleteBtn = canDelete
        ? AdminDelete.buttonHtml({
            selector: "dc-delete-btn",
            data: { id: row.id, date: d, ref },
            title: "Delete latest closing (admin)",
          })
        : isAdmin
          ? `<span class="muted" title="${
              isCollected
                ? `Night cash collected (${collectedRef || "locked"})`
                : row.certified
                  ? "Revoke certification before deleting"
                  : "Only the most recent closing can be deleted"
            }">—</span>`
          : "";
      const actionsCell = isAdmin ? `<td class="table-actions">${deleteBtn}</td>` : "";

      htmlRows.push(`<tr>
        <td class="col-sticky"><a href="day-closing.html?date=${encodeURIComponent(d)}#close" data-dc-date="${escapeHtml(d)}">${escapeHtml(formatDisplayDate(d))}</a></td>
        <td class="col-ref"><code>${escapeHtml(ref)}</code></td>
        ${amtCell(row.collection, "col-key")}
        ${amtCell(row.credit_today, "col-key")}
        ${amtCell(row.expenses_today, "col-key")}
        ${amtCell(row.night_cash, "col-key")}
        ${amtCell(row.phone_pay, "col-key")}
        ${amtCell(row.total_sale, "col-split-start col-secondary")}
        ${amtCell(row.short_previous, "col-secondary")}
        ${amtCell(row.short_today, "col-secondary")}
        <td class="col-secondary">${renderNightCashStatus(isCollected, collectedRef)}</td>
        <td class="col-secondary">${renderCertifiedStatus(!!row.certified, row.certified_at)}</td>
        <td class="col-secondary">${escapeHtml(row.remarks ?? "—")}</td>
        ${actionsCell}
      </tr>`);
    }

    registerBody.innerHTML = htmlRows.join("");

    if (registerFoot) {
      const actionsFoot = isAdmin ? '<td class="table-actions"></td>' : "";
      registerFoot.innerHTML = `<tr class="dc-register-totals">
        <td class="col-sticky" colspan="2"><strong>Total</strong></td>
        ${amtCell(totals.totalCollection, "col-key")}
        ${amtCell(totals.totalCredit, "col-key")}
        ${amtCell(totals.totalExpenses, "col-key")}
        ${amtCell(totals.totalNightCash, "col-key")}
        ${amtCell(totals.totalPhonePay, "col-key")}
        <td class="col-split-start col-secondary" colspan="6"></td>
        ${actionsFoot}
      </tr>`;
      registerFoot.hidden = false;
    }

    updateRegisterPeriodStats({ ...totals, visible: true });

    if (summaryEl) {
      const parts = [
        `${rows.length} closing${rows.length === 1 ? "" : "s"}`,
        `${formatDisplayDate(start)} – ${formatDisplayDate(end)}`,
      ];
      if (status !== "all") parts.push(status === "pending" ? "at pump only" : "collected only");
      summaryEl.textContent = parts.join(" · ");
    }

    if (!registerBody.dataset.dcDeleteBound) {
      AdminDelete.bindOnce(
        registerBody,
        ".dc-delete-btn",
        (btn) => deleteDayClosing(btn, registerLoadBtn),
        "dcDeleteBound"
      );
    }
    if (!registerBody.dataset.dcDateNavBound) {
      registerBody.dataset.dcDateNavBound = "1";
      registerBody.addEventListener("click", (event) => {
        const link = event.target.closest?.("a[data-dc-date]");
        if (!link || !registerBody.contains(link)) return;
        const dateStr = link.getAttribute("data-dc-date")?.trim();
        if (!dateStr) return;
        event.preventDefault();
        openCloseDayForDate(dateStr)?.catch((err) => {
          AppError.report(err, { context: "openCloseDayForDate", dateStr });
        });
      });
    }
  } catch (err) {
    AppError.report(err, { context: "loadDayClosingRegister" });
    registerBody.innerHTML = `<tr><td colspan='${colCount}' class='error'>${escapeHtml(err?.message || "Failed to load.")}</td></tr>`;
    if (registerFoot) registerFoot.hidden = true;
    updateRegisterPeriodStats({ visible: false });
    if (summaryEl) summaryEl.textContent = "Failed to load register.";
  } finally {
    if (registerLoadBtn) registerLoadBtn.disabled = false;
  }
}

function initRegisterSection() {
  const { registerStart, registerEnd, registerLoadBtn, registerStatus } = dcDom;
  const refreshAllBtn = document.getElementById("dc-register-refresh-all");
  const registerPrintBtn = document.getElementById("dc-register-print");

  if (registerStart && registerEnd) {
    const endDate = new Date();
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - 30);
    registerEnd.value = toLocalDateString(endDate);
    registerStart.value = toLocalDateString(startDate);
  }

  registerLoadBtn?.addEventListener("click", () => {
    registerLoadedOnce = true;
    loadDayClosingRegister();
  });
  registerStatus?.addEventListener("change", () => {
    if (registerLoadedOnce) loadDayClosingRegister();
  });
  refreshAllBtn?.addEventListener("click", () => refreshRegisterPanel());
  registerPrintBtn?.addEventListener("click", () => printDayClosingRegister());

  initNightCashCollection();
  PrintUtils.preloadReportPrintCss?.();
}
