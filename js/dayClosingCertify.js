// @ts-check
/* global requireAuth, applyRoleVisibility, formatCurrency, AppCache, AppError, AppDialog, getLocalDateString, toLocalDateString, escapeHtml, AdminDelete, CacheInvalidation, initPersistedDateInput, savePersistedDate, addDaysToDateString, PumpSettings, loadPumpSettings, formatFuelBadge, formatDisplayDate, PrintUtils, computeDayClosingShort, bindUnsavedDraft, LOOKUP_ROW_LIMIT, fetchAllRows, dcMoney, computeOpenShiftCredit, debounce, initPageSections, bindLiveRefresh, isSettingsPanelActive, formRequestId, clearFormRequestId, shareText, dayClosingBreakdown, dayClosingHasUnsavedEdits, dcCertifyInFlight, dcCertifyPromptOpen, dcDom, dcStepPendingDate, isAdmin, isRegisterSectionActive, loadDayClosingBreakdown, loadDayClosingRegister, registerLoadedOnce */

/**
 * Day closing: admin certify panel (figures, status, certify / revoke).
 */

function formatCertifiedWhen(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
  } catch {
    return "";
  }
}

function certifiedLabel(breakdown) {
  if (!breakdown?.certified) return "";
  const name = String(breakdown.certified_by_name || "").trim();
  const when = formatCertifiedWhen(breakdown.certified_at);
  if (name && when) return `Certified by ${name} on ${when}`;
  if (name) return `Certified by ${name}`;
  if (when) return `Certified on ${when}`;
  return "Certified";
}

function renderCertifyFigures(breakdown) {
  const el = dcDom?.certifyFigures;
  if (!el) return;
  if (!breakdown?.already_saved) {
    el.innerHTML = "";
    el.classList.add("hidden");
    return;
  }
  const night = dcMoney(breakdown.saved_night_cash ?? breakdown.night_cash);
  const phone = dcMoney(breakdown.saved_phone_pay ?? breakdown.phone_pay);
  const shortToday =
    breakdown.short_today != null
      ? dcMoney(breakdown.short_today)
      : computeDayClosingShort({
          totalSale: dcMoney(breakdown.total_sale),
          collection: dcMoney(breakdown.collection),
          shortPrevious: dcMoney(breakdown.short_previous),
          nightCash: night,
          phonePay: phone,
          creditToday: dcMoney(breakdown.credit_today),
          expensesToday: dcMoney(breakdown.expenses_today),
        });
  const signature = `${night}|${phone}|${shortToday}`;
  if (el.dataset.signature === signature && !el.classList.contains("hidden")) return;
  el.dataset.signature = signature;
  el.innerHTML = `
    <dt>Night cash</dt><dd>${escapeHtml(formatCurrency(night))}</dd>
    <dt>PhonePe / UPI</dt><dd>${escapeHtml(formatCurrency(phone))}</dd>
    <dt>Today's short</dt><dd>${escapeHtml(formatCurrency(shortToday))}</dd>`;
  el.classList.remove("hidden");
}

function syncDayClosingCertifyPanel(breakdown, { clearError = true } = {}) {
  const panel = dcDom?.certifyPanel;
  if (!panel) return;

  const alreadySaved = !!breakdown?.already_saved;
  const certified = !!breakdown?.certified;
  const unsavedEdits = dayClosingHasUnsavedEdits(breakdown);
  const ackChecked = !!dcDom.certifyAck?.checked;
  const canCertify =
    alreadySaved &&
    !certified &&
    isAdmin &&
    !unsavedEdits &&
    ackChecked &&
    (breakdown?.can_certify != null ? !!breakdown.can_certify : true);
  const errorEl = dcDom.certifyError;

  if (clearError && errorEl && !errorEl.classList.contains("hidden")) {
    errorEl.classList.add("hidden");
    errorEl.textContent = "";
  }

  if (!alreadySaved) {
    if (panel.hidden && panel.classList.contains("hidden")) return;
    panel.classList.add("hidden");
    panel.hidden = true;
    if (dcDom.certifyAck) dcDom.certifyAck.checked = false;
    if (dcDom.certifyFigures) {
      dcDom.certifyFigures.classList.add("hidden");
      delete dcDom.certifyFigures.dataset.signature;
    }
    dcDom.certifyAckWrap?.classList.add("hidden");
    return;
  }

  panel.hidden = false;
  panel.classList.remove("hidden");
  const mode = certified ? "dc-certify--done" : "dc-certify--pending";
  if (!panel.classList.contains(mode)) {
    panel.classList.remove("dc-certify--pending", "dc-certify--done");
    panel.classList.add(mode);
  }

  const title = certified ? "Certified & locked" : "Awaiting acknowledgment";
  if (dcDom.certifyTitle && dcDom.certifyTitle.textContent !== title) {
    dcDom.certifyTitle.textContent = title;
  }
  if (dcDom.certifyDetail) {
    let detail = "";
    if (certified) {
      detail =
        certifiedLabel(breakdown) +
        (isAdmin
          ? " This statement is locked. Revoke certification to make corrections, then acknowledge again."
          : " This statement is locked.");
    } else if (isAdmin && unsavedEdits) {
      detail =
        "Save your changes before acknowledging. Certification locks night cash, PhonePe/UPI, and today's short for everyone, including admin.";
    } else if (isAdmin) {
      detail =
        "Review the figures below, then acknowledge to certify. After that, nobody can edit this statement until certification is revoked.";
    } else {
      detail = "Saved. Waiting for an admin to acknowledge and certify this statement.";
    }
    if (dcDom.certifyDetail.textContent !== detail) dcDom.certifyDetail.textContent = detail;
  }

  renderCertifyFigures(breakdown);

  const showAck = isAdmin && !certified && !unsavedEdits;
  dcDom.certifyAckWrap?.classList.toggle("hidden", !showAck);
  if (!showAck && dcDom.certifyAck && certified) {
    dcDom.certifyAck.checked = false;
  }

  if (dcDom.certifyBtn) {
    dcDom.certifyBtn.classList.toggle("hidden", !(isAdmin && alreadySaved && !certified));
    dcDom.certifyBtn.disabled = !canCertify || dcCertifyInFlight;
  }
  if (dcDom.uncertifyBtn) {
    const showUnlock = isAdmin && certified;
    dcDom.uncertifyBtn.classList.toggle("hidden", !showUnlock);
    dcDom.uncertifyBtn.disabled = !showUnlock || dcCertifyInFlight;
  }
}

async function setDayClosingCertified(certified) {
  if (dcStepPendingDate) return;
  if (!isAdmin || dcCertifyInFlight || dcCertifyPromptOpen) return;
  const dateStr = dcDom?.dateInput?.value?.trim();
  if (!dateStr) return;
  if (!dayClosingBreakdown?.already_saved) {
    if (dcDom.certifyError) {
      dcDom.certifyError.textContent = "Save day closing before certifying.";
      dcDom.certifyError.classList.remove("hidden");
    }
    return;
  }
  if (!!dayClosingBreakdown.certified === !!certified) {
    syncDayClosingCertifyPanel(dayClosingBreakdown);
    return;
  }
  if (certified && dayClosingHasUnsavedEdits(dayClosingBreakdown)) {
    if (dcDom.certifyError) {
      dcDom.certifyError.textContent = "Save day closing before certifying.";
      dcDom.certifyError.classList.remove("hidden");
    }
    syncDayClosingCertifyPanel(dayClosingBreakdown, { clearError: false });
    return;
  }
  if (certified && !dcDom.certifyAck?.checked) {
    if (dcDom.certifyError) {
      dcDom.certifyError.textContent = "Confirm that you have reviewed the figures before certifying.";
      dcDom.certifyError.classList.remove("hidden");
    }
    syncDayClosingCertifyPanel(dayClosingBreakdown, { clearError: false });
    return;
  }

  const ref = dayClosingBreakdown?.closing_reference || "";
  const dateLabel = formatDisplayDate(dateStr);
  const collected = !!dayClosingBreakdown?.night_cash_collected;
  dcCertifyPromptOpen = true;
  let confirmed = false;
  /** @type {string | null} */
  let revokeReason = null;
  try {
    if (certified) {
      confirmed = await AppDialog.confirm(
        `Acknowledge and certify day closing for ${dateLabel}${ref ? ` (${ref})` : ""}?\n\nThis statement will lock. Nobody can edit it, including admin, until certification is revoked.`,
        { title: "Certify day closing", confirmLabel: "Certify" }
      );
    } else {
      revokeReason = await AppDialog.prompt(
        collected
          ? `Revoke certification for ${dateLabel}${ref ? ` (${ref})` : ""}?\n\nFigures will become editable for admin. Supervisors remain locked because night cash was already collected. You must acknowledge again after any change.`
          : `Revoke certification for ${dateLabel}${ref ? ` (${ref})` : ""}?\n\nFigures will become editable again. You must acknowledge and certify after any change.`,
        {
          title: "Revoke certification",
          confirmLabel: "Revoke",
          reasonLabel: "Why is certification being removed?",
          danger: true,
        }
      );
      confirmed = Boolean(revokeReason);
    }
  } finally {
    // Hold the guard past this click so a fall-through cannot open the popup again.
    window.setTimeout(() => {
      dcCertifyPromptOpen = false;
    }, 350);
  }
  if (!confirmed) return;

  const certifyBtn = dcDom.certifyBtn;
  const uncertifyBtn = dcDom.uncertifyBtn;
  const errorEl = dcDom.certifyError;
  errorEl?.classList.add("hidden");
  dcDom.successEl?.classList.add("hidden");
  dcDom.errorEl?.classList.add("hidden");

  dcCertifyInFlight = true;
  if (certifyBtn) {
    certifyBtn.disabled = true;
    if (certified) certifyBtn.textContent = "Certifying…";
  }
  if (uncertifyBtn) {
    uncertifyBtn.disabled = true;
    if (!certified) uncertifyBtn.textContent = "Revoking…";
  }

  try {
    const { data, error } = await window.supabaseClient.rpc("set_day_closing_certified", {
      p_date: dateStr,
      p_certified: !!certified,
      p_reason: revokeReason,
    });
    if (error) throw error;

    if (dcDom.dateInput?.value?.trim() !== dateStr) return;

    if (dcDom.successEl) {
      dcDom.successEl.textContent = certified
        ? `Day closing certified${data?.certified_by_name ? ` by ${data.certified_by_name}` : ""}. Statement is locked.`
        : "Certification revoked. You can edit and acknowledge again.";
      dcDom.successEl.classList.remove("hidden");
    }

    if (typeof CacheInvalidation !== "undefined") {
      CacheInvalidation.invalidate("operational");
    }
    await loadDayClosingBreakdown(dateStr, { preserveSuccess: true });
    if (isRegisterSectionActive() && registerLoadedOnce) {
      await loadDayClosingRegister();
    }
  } catch (err) {
    AppError.report(err, { context: "setDayClosingCertified", certified });
    if (errorEl) {
      errorEl.textContent = err?.message || "Failed to update certification.";
      errorEl.classList.remove("hidden");
    }
  } finally {
    dcCertifyInFlight = false;
    if (certifyBtn) certifyBtn.textContent = "Acknowledge & certify";
    if (uncertifyBtn) uncertifyBtn.textContent = "Revoke certification";
    syncDayClosingCertifyPanel(dayClosingBreakdown, { clearError: false });
  }
}
