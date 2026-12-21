/* global formRequestId, clearFormRequestId, requireAuth, applyRoleVisibility, AppCache, AppError, AppDialog, escapeHtml, formatCurrency, PumpSettings, loadPumpSettings, StaffEmployees, PrintUtils, AppConfig, DriveFiles, ActionProgress, mountPdfPreview, preloadPdfPreview, AttendantShort, getMonthRange, getLocalDateString */

const BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];
const STATION_ID_BRAND = "BISHNUPRIYA FUELS";
const STATION_ISSUER_NAME = "M/s Bishnupriya Fuels";
const STATION_ISSUER_PLACE = "Padmanavpur";
const BPCL_TAGLINE = "Energising Lives";
const STAFF_PHOTO_BUCKET = "staff-photos";
const MAX_STAFF_PHOTO_BYTES = 2 * 1024 * 1024;
const MAX_STAFF_AADHAAR_BYTES = 10 * 1024 * 1024;
const STAFF_PHOTO_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);
const STAFF_AADHAAR_MIME = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);

document.addEventListener("DOMContentLoaded", async () => {
  await window.configPromise;
  const auth = await requireAuth({
    allowedRoles: ["admin", "supervisor"],
    onDenied: "dashboard.html",
    pageName: "staff",
  });
  if (!auth) return;
  applyRoleVisibility(auth.role);
  await loadPumpSettings(true);
  applyStaffBranding();
  refreshStaffDriveBanner(auth);
  initStaffPage(auth);
});

function applyStaffBranding() {
  const name = PumpSettings.getStationDisplayName();
  document.querySelectorAll("header.topbar .brand a[href='dashboard.html']").forEach((a) => {
    a.textContent = name;
  });
  const subtitle = document.querySelector("header.topbar .page-subtitle")?.textContent?.trim();
  if (subtitle) document.title = `${subtitle} · ${name}`;
}

function refreshStaffDriveBanner(auth) {
  const banner = document.getElementById("staff-drive-banner");
  if (!banner || typeof DriveFiles === "undefined") return;
  const local = DriveFiles.localSettings();
  if (local.enabled && local.rootFolderId) {
    banner.classList.add("hidden");
    banner.hidden = true;
    banner.textContent = "";
    return;
  }
  const hint =
    auth?.role === "admin"
      ? "Enable it in Settings → Integrations so photos and Aadhaar cards are stored in Drive."
      : "Ask an admin to enable Google Drive in Settings.";
  banner.className = "smart-alert smart-alert--warning";
  banner.hidden = false;
  banner.classList.remove("hidden");
  banner.textContent = `Google Drive is not fully configured. Staff photo and Aadhaar uploads need Drive. ${hint}`;
}

function staffInitial(name) {
  const t = (name || "").trim();
  return t ? t.charAt(0).toUpperCase() : "?";
}

function formatDetail(value) {
  const v = (value ?? "").toString().trim();
  return v || "—";
}

function normalizeEmployeeDetailFields(raw) {
  const digits = (v) => (v || "").replace(/\D/g, "");
  const aadhar = digits(raw.aadhar);
  const phone = digits(raw.phone);
  const pan = (raw.pan || "").trim().toUpperCase();
  const pf = (raw.pf || "").trim();
  const address = (raw.address || "").trim();
  const blood = (raw.bloodGroup || "").trim();
  const dob = (raw.dob || "").trim();
  const validFrom = (raw.validFrom || "").trim();
  const validTo = (raw.validTo || "").trim();
  if (aadhar && aadhar.length !== 12) return { error: "Aadhaar must be 12 digits." };
  if (phone && phone.length !== 10) return { error: "Phone must be 10 digits." };
  if (pan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) return { error: "PAN must be in ABCDE1234F format." };
  if (pf && pf.length > 30) return { error: "PF number is too long (max 30 characters)." };
  if (address.length > 500) return { error: "Address is too long (max 500 characters)." };
  if (blood && !BLOOD_GROUPS.includes(blood)) return { error: "Select a valid blood group." };
  if (dob && Number.isNaN(Date.parse(dob))) return { error: "Invalid date of birth." };
  if (validFrom && Number.isNaN(Date.parse(validFrom))) return { error: "Invalid ID valid-from date." };
  if (validTo && Number.isNaN(Date.parse(validTo))) return { error: "Invalid ID valid-to date." };
  if (validFrom && validTo && validFrom > validTo) {
    return { error: "ID valid-to must be on or after valid-from." };
  }
  return {
    aadhar_number: aadhar || null,
    phone_number: phone || null,
    pan_number: pan || null,
    pf_number: pf || null,
    address: address || null,
    blood_group: blood || null,
    date_of_birth: dob || null,
    id_valid_from: validFrom || null,
    id_valid_to: validTo || null,
  };
}

function readOptionalMoney(raw) {
  const text = String(raw || "").replace(/,/g, "").trim();
  if (!text) return { value: null };
  const amount = Number(text);
  if (!Number.isFinite(amount) || amount < 0) return { error: true };
  return { value: amount };
}

/** Admins can set pay on the staff form. Supervisors never see these inputs. */
function readOptionalSalaryFields(salaryInput, pfContributionInput) {
  if (!salaryInput && !pfContributionInput) return { values: {} };
  const salary = readOptionalMoney(salaryInput?.value);
  if (salary.error) return { error: "Monthly salary must be zero or more." };
  const pfAmt = readOptionalMoney(pfContributionInput?.value);
  if (pfAmt.error) return { error: "PF contribution must be zero or more." };
  const values = {};
  if (salaryInput) values.monthly_salary = salary.value ?? 0;
  if (pfContributionInput) values.pf_contribution = pfAmt.value;
  return { values };
}

function staffPhotoImgHtml(url, className) {
  const safeUrl = escapeHtml(url);
  const isDrive = /googleusercontent\.com|drive\.google\.com/.test(url);
  const cors = isDrive ? ` referrerpolicy="no-referrer"` : ` crossorigin="anonymous"`;
  return `<img class="${className}" src="${safeUrl}" alt=""${cors} />`;
}

function staffPhotoHtml(employee, className) {
  if (employee.photo_drive_file_id) {
    return `<img class="${className}" data-staff-photo="${escapeHtml(employee.id)}" alt="" />`;
  }
  if (employee.photo_url) return staffPhotoImgHtml(employee.photo_url, className);
  return "";
}

async function hydrateStaffPhotos(root) {
  if (typeof DriveFiles === "undefined") return;
  const imgs = (root || document).querySelectorAll("img[data-staff-photo]");
  await Promise.all(
    Array.from(imgs).map(async (img) => {
      const id = img.getAttribute("data-staff-photo");
      if (!id || img.dataset.hydrated === "1") return;
      img.dataset.hydrated = "1";
      try {
        const { blob } = await DriveFiles.download({ kind: "staff_photo", employeeId: id });
        img.src = URL.createObjectURL(blob);
      } catch (err) {
        AppError.report(err, { context: "hydrateStaffPhotos" });
      }
    })
  );
}

function buildPhotoSlotHtml(employee) {
  const photo = staffPhotoHtml(employee, "staff-id-photo");
  if (photo) return photo;
  return `<div class="staff-id-photo-placeholder" aria-hidden="true">${escapeHtml(staffInitial(employee.name))}</div>`;
}

function formatIdDateShort(isoDate) {
  if (!isoDate) return "—";
  const parts = String(isoDate).slice(0, 10).split("-");
  if (parts.length !== 3) return "—";
  const [, m, d] = parts;
  const y = parts[0].slice(-2);
  return `${d}/${m}/${y}`;
}

function formatDobDisplay(isoDate) {
  return formatIdDateShort(isoDate);
}

function defaultIdValidity() {
  const y = new Date().getFullYear();
  return { from: `${y}-01-01`, to: `${y}-12-31` };
}

function getIdValidity(employee) {
  if (employee.id_valid_from && employee.id_valid_to) {
    return { from: employee.id_valid_from, to: employee.id_valid_to };
  }
  return defaultIdValidity();
}

function bloodDropIconSvg() {
  return `<svg class="staff-id-blood-drop" viewBox="0 0 24 24" width="14" height="14" focusable="false">
    <path fill="currentColor" d="M12 2s-7 8.5-7 12.5a7 7 0 0 0 14 0C19 10.5 12 2 12 2z"/>
  </svg>`;
}

function idCardWaveSvg() {
  return `<svg class="staff-id-wave-svg" viewBox="0 0 216 32" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <path fill="#002d5c" d="M0,10 C54,2 108,14 162,8 C186,5 204,11 216,9 L216,32 L0,32 Z"/>
    <path fill="#005baa" d="M0,15 C72,7 144,19 216,13 L216,32 L0,32 Z"/>
    <path fill="#f7b500" d="M0,22 C108,14 162,26 216,20 L216,32 L0,32 Z"/>
  </svg>`;
}

/** BPCL wave footer — same on front and back */
function idCardWaveFooterHtml() {
  return `
    <footer class="staff-id-wave-footer" aria-label="${escapeHtml(BPCL_TAGLINE)}">
      ${idCardWaveSvg()}
      <span class="staff-id-wave-tagline">${escapeHtml(BPCL_TAGLINE)}</span>
    </footer>`;
}

async function waitForTaglineFont(doc) {
  const fonts = doc.defaultView?.fonts || document.fonts;
  if (!fonts?.load) return;
  try {
    await fonts.load('600 11px "Caveat"');
  } catch {
    /* optional webfont */
  }
}

function idCardTopbarHtml(tagline) {
  const logoSrc =
    AppConfig.STATION_LOGO_LG_SRC || AppConfig.STATION_LOGO_SRC || AppConfig.BPCL_LOGO_SRC || "assets/logo-80.webp";
  const logoUrl = staffIdAssetUrl(logoSrc);
  return `
    <div class="staff-id-topbar">
      <img class="station-logo staff-id-topbar-logo" src="${logoUrl}" width="36" height="36" alt="Bishnupriya Fuels" />
      <div class="staff-id-topbar-text">
        <span class="staff-id-topbar-tag">${escapeHtml(tagline)}</span>
        <span class="staff-id-topbar-brand">${escapeHtml(STATION_ID_BRAND)}</span>
      </div>
    </div>`;
}

function idFieldRow(label, value) {
  return `
    <div class="staff-id-field">
      <span class="staff-id-field-label">${escapeHtml(label)}</span>
      <span class="staff-id-field-value">${escapeHtml(value || "—")}</span>
    </div>`;
}

function buildIdCardFrontHtml(employee) {
  const role = employee.role_display || "Staff";
  const dob = formatDobDisplay(employee.date_of_birth);
  const blood = employee.blood_group || "—";
  const name = escapeHtml(employee.name || "");
  return `
    <article class="staff-id-card staff-id-card--front" aria-label="ID card front">
      <div class="staff-id-card-glow" aria-hidden="true"></div>
      ${idCardTopbarHtml("Employee ID")}
      <div class="staff-id-card-body">
        <div class="staff-id-hero">
          <div class="staff-id-photo-ring">
            <div class="staff-id-photo-wrap">${buildPhotoSlotHtml(employee)}</div>
          </div>
        </div>
        <h3 class="staff-id-display-name">${name}</h3>
        <div class="staff-id-highlights">
          <span class="staff-id-highlight staff-id-highlight--role">${escapeHtml(role)}</span>
          <span class="staff-id-highlight staff-id-highlight--blood">
            <span class="staff-id-blood-icon" aria-hidden="true">${bloodDropIconSvg()}</span>
            <span class="staff-id-blood-value">${escapeHtml(blood)}</span>
          </span>
        </div>
        <div class="staff-id-fields">
          ${idFieldRow("D.O.B", dob)}
        </div>
      </div>
      ${idCardWaveFooterHtml()}
    </article>`;
}

function buildIdCardBackHtml(employee) {
  const validity = getIdValidity(employee);
  const from = formatIdDateShort(validity.from);
  const to = formatIdDateShort(validity.to);
  return `
    <article class="staff-id-card staff-id-card--back" aria-label="ID card back">
      <div class="staff-id-card-glow" aria-hidden="true"></div>
      ${idCardTopbarHtml("Official use")}
      <div class="staff-id-card-body staff-id-card-body--back">
        <ul class="staff-id-rules">
          <li>Wear the badge prominently while on duty.</li>
          <li>This card must be presented on demand.</li>
          <li>Return this card to the manager when employment ends.</li>
        </ul>
        <div class="staff-id-validity-box">
          <span class="staff-id-validity-label">Validity</span>
          <span class="staff-id-validity-dates">
            <span>${escapeHtml(from)}</span>
            <span class="staff-id-validity-sep">→</span>
            <span>${escapeHtml(to)}</span>
          </span>
        </div>
        <div class="staff-id-signature-block">
          <div class="staff-id-signature">
            <span class="staff-id-signature-label">Authorised signature</span>
            <span class="staff-id-signature-line"></span>
          </div>
          <div class="staff-id-issuer">
            <p class="staff-id-issuer-name">${escapeHtml(STATION_ISSUER_NAME)}</p>
            <p class="staff-id-issuer-place">${escapeHtml(STATION_ISSUER_PLACE)}</p>
          </div>
        </div>
      </div>
      ${idCardWaveFooterHtml()}
    </article>`;
}

function buildIdCardSheetHtml(employee) {
  return buildIdCardFrontHtml(employee) + buildIdCardBackHtml(employee);
}

function staffIdAssetUrl(path) {
  return new URL(path, window.location.href).href;
}

async function runStaffIdPrintInIframe(emp) {
  const sheetHtml = buildIdCardSheetHtml(emp);
  const headExtras = [
    `<link rel="stylesheet" href="${staffIdAssetUrl("css/fonts.css")}" />`,
    `<link rel="stylesheet" href="${staffIdAssetUrl("css/app-core.css")}" />`,
    `<link rel="stylesheet" href="${staffIdAssetUrl("css/app-staff.css")}" />`,
    `<link rel="stylesheet" href="${staffIdAssetUrl("css/staff-id-print.css")}" />`,
  ].join("\n  ");

  await PrintUtils.printInIframe({
    title: PrintUtils.buildPrintFilename("staff-id", emp.name || "staff"),
    bodyHtml: sheetHtml,
    headExtras,
    containerClass: "staff-id-sheet",
    iframeTitle: "Staff ID print",
    iframeStyle: PrintUtils.COMPACT_IFRAME_STYLE,
    cleanupTimeoutMs: 3000,
    waitForReady: async (doc) => {
      await waitForCardImages(doc.body);
      await waitForTaglineFont(doc);
      await PrintUtils.waitForPaint(doc);
    },
  });
}

function idCardReadiness(employee) {
  const missing = [];
  if (!employee.photo_url) missing.push("photo");
  if (!employee.blood_group) missing.push("blood group");
  if (!employee.date_of_birth) missing.push("date of birth");
  return missing;
}

function photoExtensionFromFile(file) {
  if (file.type === "image/png") return "png";
  if (file.type === "image/webp") return "webp";
  return "jpg";
}

function hasAadhaarCard(employee) {
  return Boolean(employee?.aadhaar_drive_file_id);
}

function aadhaarStatusLabel(employee) {
  if (employee?.aadhaar_file_name) return employee.aadhaar_file_name;
  if (employee?.aadhaar_drive_file_id) return "Aadhaar card attached";
  return "";
}

async function uploadEmployeePhoto(employeeId, file) {
  if (!STAFF_PHOTO_MIME.has(file.type)) throw new Error("Use a JPG, PNG, or WebP image.");
  if (file.size > MAX_STAFF_PHOTO_BYTES) throw new Error("Image must be 2 MB or smaller.");
  if (typeof DriveFiles === "undefined") throw new Error("Google Drive helper is not loaded.");
  const ext = photoExtensionFromFile(file);
  const named = new File([file], `01 Photo.${ext}`, { type: file.type });
  const data = await DriveFiles.upload({
    kind: "staff_photo",
    file: named,
    fields: { employeeId, fileName: named.name },
  });
  return data?.photo?.photo_url || null;
}

async function clearEmployeePhoto(employeeId) {
  if (typeof DriveFiles !== "undefined") {
    await DriveFiles.remove({ kind: "staff_photo", employeeId });
    return;
  }
  await window.supabaseClient.storage.from(STAFF_PHOTO_BUCKET).remove([
    `${employeeId}/photo.jpg`,
    `${employeeId}/photo.png`,
    `${employeeId}/photo.webp`,
  ]);
  const { error: rpcError } = await window.supabaseClient.rpc("set_employee_photo", {
    p_employee_id: employeeId,
    p_photo_url: null,
  });
  if (rpcError) throw rpcError;
}

async function uploadEmployeeAadhaar(employeeId, file) {
  if (!STAFF_AADHAAR_MIME.has(file.type)) {
    throw new Error("Aadhaar card must be PDF, JPG, PNG, or WebP.");
  }
  if (file.size > MAX_STAFF_AADHAAR_BYTES) throw new Error("Aadhaar file must be 10 MB or smaller.");
  if (typeof DriveFiles === "undefined") throw new Error("Google Drive helper is not loaded.");
  const data = await DriveFiles.upload({
    kind: "staff_aadhaar",
    file,
    fields: { employeeId, fileName: file.name },
  });
  return data?.aadhaar || null;
}

async function clearEmployeeAadhaar(employeeId) {
  if (typeof DriveFiles === "undefined") throw new Error("Google Drive helper is not loaded.");
  await DriveFiles.remove({ kind: "staff_aadhaar", employeeId });
}

function waitForCardImages(root, timeoutMs = 4000) {
  const imgs = root.querySelectorAll("img.staff-id-photo, img.staff-id-topbar-logo");
  if (!imgs.length) return Promise.resolve();
  return Promise.race([
    Promise.all(
      Array.from(imgs).map(
        (img) =>
          new Promise((resolve) => {
            if (img.complete && img.naturalWidth > 0) resolve();
            else {
              img.onload = () => resolve();
              img.onerror = () => resolve();
            }
          })
      )
    ),
    new Promise((resolve) => window.setTimeout(resolve, timeoutMs)),
  ]);
}

function initStaffPage(auth) {
  const isAdmin = auth.role === "admin";
  const rosterList = document.getElementById("staff-roster-list");
  const rosterCount = document.getElementById("staff-roster-count");
  const rosterSearch = document.getElementById("staff-roster-search");
  const staffAddBtn = document.getElementById("staff-add-btn");
  const emptyState = document.getElementById("staff-empty-state");
  const formPanel = document.getElementById("staff-form-panel");
  const profilePanel = document.getElementById("staff-profile-panel");
  const formTitle = document.getElementById("staff-form-title");
  const staffMemberForm = document.getElementById("emp-member-form");
  const staffFormSuccess = document.getElementById("emp-form-success");
  const staffFormError = document.getElementById("emp-form-error");
  const staffSubmitBtn = document.getElementById("emp-submit-btn");
  const idInput = document.getElementById("emp-member-id");
  const nameInput = document.getElementById("emp-name");
  const roleInput = document.getElementById("emp-job-role");
  const bloodInput = document.getElementById("emp-blood-group");
  const phoneInput = document.getElementById("emp-phone");
  const aadharInput = document.getElementById("emp-aadhar");
  const panInput = document.getElementById("emp-pan");
  const pfInput = document.getElementById("emp-pf");
  const salaryInput = document.getElementById("emp-monthly-salary");
  const pfContributionInput = document.getElementById("emp-pf-contribution");
  const profileSalary = document.getElementById("staff-profile-salary");
  const addressInput = document.getElementById("emp-address");
  const photoFileInput = document.getElementById("emp-photo-file");
  const photoPreviewBox = document.getElementById("emp-photo-preview");
  const photoPreviewImg = document.getElementById("emp-photo-img");
  const photoPreviewInitial = document.getElementById("emp-photo-initial");
  const photoClearBtn = document.getElementById("emp-photo-clear");
  const aadhaarFileInput = document.getElementById("emp-aadhaar-file");
  const aadhaarStatusEl = document.getElementById("emp-aadhaar-status");
  const aadhaarClearBtn = document.getElementById("emp-aadhaar-clear");
  const profileAadhaarFile = document.getElementById("staff-profile-aadhaar-file");
  const profileName = document.getElementById("staff-profile-name");
  const profileRole = document.getElementById("staff-profile-role");
  const profilePhotoBox = document.getElementById("staff-profile-photo");
  const profilePhotoImg = document.getElementById("staff-profile-img");
  const profileInitial = document.getElementById("staff-profile-initial");
  const profileBlood = document.getElementById("staff-profile-blood");
  const profileDob = document.getElementById("staff-profile-dob");
  const profileValidity = document.getElementById("staff-profile-validity");
  const profilePhone = document.getElementById("staff-profile-phone");
  const dobInput = document.getElementById("emp-dob");
  const validFromInput = document.getElementById("emp-valid-from");
  const validToInput = document.getElementById("emp-valid-to");
  const profileAadhar = document.getElementById("staff-profile-aadhar");
  const profilePan = document.getElementById("staff-profile-pan");
  const profilePf = document.getElementById("staff-profile-pf");
  const profilePfContribution = document.getElementById("staff-profile-pf-contribution");
  const profileAddress = document.getElementById("staff-profile-address");
  const idCardHint = document.getElementById("id-card-hint");
  const idCardViewBtn = document.getElementById("id-card-view-btn");
  const idCardModal = document.getElementById("staff-id-modal");
  const idCardModalClose = document.getElementById("staff-id-modal-close");
  const printBtn = document.getElementById("id-card-print-btn");
  const profileStatus = document.getElementById("staff-profile-status");
  const deactivateBtn = document.getElementById("staff-profile-deactivate-btn");
  const reactivateBtn = document.getElementById("staff-profile-reactivate-btn");
  const statusFilterEl = document.querySelector(".staff-roster-status-filter");

  if (!rosterList || !staffMemberForm) return;

  let staffList = [];
  let staffListLoadError = null;
  let rosterFilter = "";
  let rosterStatus = "active";
  let selectedId = null;
  let pendingPhotoFile = null;
  let removePhotoOnSave = false;
  let pendingAadhaarFile = null;
  let removeAadhaarOnSave = false;
  let currentAadhaarName = "";
  let idCardModalOpen = false;
  let idCardRenderedForId = null;
  let aadhaarModalOpen = false;
  let aadhaarPreviewUrl = "";

  function showPanel(mode) {
    if (mode !== "profile") {
      closeIdCardModal();
      closeAadhaarModal();
    }
    emptyState?.classList.toggle("hidden", mode !== "empty");
    if (emptyState) emptyState.hidden = mode !== "empty";
    formPanel?.classList.toggle("hidden", mode !== "form");
    if (formPanel) formPanel.hidden = mode !== "form";
    profilePanel?.classList.toggle("hidden", mode !== "profile");
    if (profilePanel) profilePanel.hidden = mode !== "profile";
  }

  function setFormPhotoPreview(url, name) {
    if (!photoPreviewBox) return;
    if (url && photoPreviewImg) {
      photoPreviewImg.referrerPolicy = "no-referrer";
      photoPreviewImg.src = url;
      photoPreviewImg.alt = name ? `Photo of ${name}` : "";
      photoPreviewImg.classList.remove("hidden");
      if (photoPreviewInitial) photoPreviewInitial.textContent = "";
      photoPreviewBox.classList.remove("is-placeholder");
      photoClearBtn?.classList.remove("hidden");
    } else {
      if (photoPreviewImg) {
        photoPreviewImg.removeAttribute("src");
        photoPreviewImg.classList.add("hidden");
      }
      if (photoPreviewInitial) photoPreviewInitial.textContent = staffInitial(name);
      photoPreviewBox.classList.add("is-placeholder");
      photoClearBtn?.classList.add("hidden");
    }
  }

  function setProfilePhoto(url, name) {
    if (!profilePhotoBox) return;
    if (url && profilePhotoImg) {
      profilePhotoImg.referrerPolicy = "no-referrer";
      profilePhotoImg.src = url;
      profilePhotoImg.alt = name ? `Photo of ${name}` : "";
      profilePhotoImg.classList.remove("hidden");
      if (profileInitial) profileInitial.textContent = "";
      profilePhotoBox.classList.remove("is-placeholder");
    } else {
      if (profilePhotoImg) {
        profilePhotoImg.removeAttribute("src");
        profilePhotoImg.classList.add("hidden");
      }
      if (profileInitial) profileInitial.textContent = staffInitial(name);
      profilePhotoBox.classList.add("is-placeholder");
    }
  }

  function setFormAadhaarStatus(fileName) {
    currentAadhaarName = fileName || "";
    if (aadhaarStatusEl) {
      if (currentAadhaarName) {
        aadhaarStatusEl.textContent = currentAadhaarName;
        aadhaarStatusEl.classList.add("is-attached");
      } else {
        aadhaarStatusEl.textContent = "No card attached.";
        aadhaarStatusEl.classList.remove("is-attached");
      }
    }
    aadhaarClearBtn?.classList.toggle("hidden", !currentAadhaarName && !pendingAadhaarFile);
  }

  function resetFormAadhaar() {
    pendingAadhaarFile = null;
    removeAadhaarOnSave = false;
    if (aadhaarFileInput) aadhaarFileInput.value = "";
    setFormAadhaarStatus("");
  }

  function resetFormPhoto() {
    pendingPhotoFile = null;
    removePhotoOnSave = false;
    if (photoFileInput) photoFileInput.value = "";
    setFormPhotoPreview(null, "");
  }

  function fillFormFromEmployee(emp) {
    if (idInput) idInput.value = emp.id || "";
    if (nameInput) nameInput.value = emp.name || "";
    if (roleInput) roleInput.value = emp.role_display || "";
    if (bloodInput) bloodInput.value = emp.blood_group || "";
    if (dobInput) dobInput.value = emp.date_of_birth ? String(emp.date_of_birth).slice(0, 10) : "";
    if (validFromInput) validFromInput.value = emp.id_valid_from ? String(emp.id_valid_from).slice(0, 10) : "";
    if (validToInput) validToInput.value = emp.id_valid_to ? String(emp.id_valid_to).slice(0, 10) : "";
    if (phoneInput) phoneInput.value = emp.phone_number || "";
    if (aadharInput) aadharInput.value = emp.aadhar_number || "";
    if (panInput) panInput.value = emp.pan_number || "";
    if (pfInput) pfInput.value = emp.pf_number || "";
    if (salaryInput) {
      const salary = Number(emp.monthly_salary);
      salaryInput.value = Number.isFinite(salary) && salary > 0 ? String(salary) : "";
    }
    if (pfContributionInput) {
      const pfAmt = Number(emp.pf_contribution);
      pfContributionInput.value = Number.isFinite(pfAmt) && pfAmt > 0 ? String(pfAmt) : "";
    }
    if (addressInput) addressInput.value = emp.address || "";
    if (photoFileInput) photoFileInput.value = "";
    pendingPhotoFile = null;
    removePhotoOnSave = false;
    setFormPhotoPreview(emp.photo_url, emp.name);
    pendingAadhaarFile = null;
    removeAadhaarOnSave = false;
    if (aadhaarFileInput) aadhaarFileInput.value = "";
    setFormAadhaarStatus(aadhaarStatusLabel(emp));
    if (formTitle) formTitle.textContent = "Edit staff";
    if (staffSubmitBtn) staffSubmitBtn.textContent = "Save changes";
  }

  function resetFormForAdd() {
    staffMemberForm.reset();
    if (idInput) idInput.value = "";
    resetFormPhoto();
    resetFormAadhaar();
    const y = new Date().getFullYear();
    if (validFromInput) validFromInput.value = `${y}-01-01`;
    if (validToInput) validToInput.value = `${y}-12-31`;
    if (formTitle) formTitle.textContent = "Add staff";
    if (staffSubmitBtn) staffSubmitBtn.textContent = "Save staff";
    staffFormSuccess?.classList.add("hidden");
    staffFormError?.classList.add("hidden");
  }

  async function openAddForm() {
    if (rosterStatus === "inactive") {
      rosterStatus = "active";
      syncStatusFilterUi();
      selectedId = null;
      await loadStaffMembers();
      renderRosterList();
    }
    resetFormForAdd();
    showPanel("form");
    nameInput?.focus();
  }

  function openEditForm(emp) {
    fillFormFromEmployee(emp);
    showPanel("form");
    nameInput?.focus();
  }

  function updateIdCardControls(emp) {
    const missing = idCardReadiness(emp);
    if (printBtn) {
      printBtn.disabled = missing.length > 0;
      printBtn.title = missing.length
        ? `Add ${missing.join(" and ")} to enable printing`
        : "Print staff ID card";
    }
    if (idCardViewBtn) {
      idCardViewBtn.disabled = false;
      idCardViewBtn.title = missing.length
        ? `Preview available — add ${missing.join(" and ")} for printing`
        : "Open ID card preview";
    }
    if (idCardHint) {
      if (missing.length) {
        idCardHint.innerHTML = `Add <strong>${missing.map((m) => escapeHtml(m)).join("</strong>, <strong>")}</strong> in the profile to enable printing.`;
        idCardHint.className = "staff-id-status-banner staff-id-status-banner--warn";
      } else {
        idCardHint.textContent = "ID card complete — ready to print.";
        idCardHint.className = "staff-id-status-banner staff-id-status-banner--ready";
      }
    }
  }

  function getIdCardPreviewMount() {
    return document.getElementById("id-card-preview");
  }

  function paintIdCardPreview(emp) {
    const mount = getIdCardPreviewMount();
    if (!mount) return false;
    mount.innerHTML = `<div class="staff-id-sheet">${buildIdCardSheetHtml(emp)}</div>`;
    void hydrateStaffPhotos(mount);
    idCardRenderedForId = emp.id;
    return true;
  }

  async function renderIdCardPreview(emp) {
    if (!paintIdCardPreview(emp)) return;
    const mount = getIdCardPreviewMount();
    if (!mount) return;
    await waitForCardImages(mount);
    await waitForTaglineFont(document);
  }

  function closeIdCardModal() {
    if (!idCardModal || !idCardModalOpen) return;
    idCardModalOpen = false;
    AppDialog.hide(idCardModal);
    idCardViewBtn?.setAttribute("aria-expanded", "false");
    idCardViewBtn?.focus();
  }

  function openIdCardModal(emp) {
    if (!idCardModal || !emp) return;
    const mount = getIdCardPreviewMount();
    if (!mount) return;

    const modalTitle = document.getElementById("staff-id-modal-title");
    if (modalTitle) modalTitle.textContent = emp.name ? `${emp.name} · ID card` : "ID card preview";

    idCardModalOpen = true;
    idCardViewBtn?.setAttribute("aria-expanded", "true");
    AppDialog.show(idCardModal, { focus: idCardModalClose, onDismiss: closeIdCardModal });

    if (!paintIdCardPreview(emp)) {
      mount.innerHTML = '<p class="staff-id-modal-loading">Could not load ID card preview.</p>';
    } else {
      void waitForCardImages(mount).then(() => waitForTaglineFont(document));
    }

    updateIdCardControls(emp);
    idCardModalClose?.focus();
  }

  function renderIdCardPanel(emp) {
    updateIdCardControls(emp);
    if (idCardRenderedForId !== emp.id) {
      const mount = getIdCardPreviewMount();
      if (mount) mount.innerHTML = "";
      idCardRenderedForId = null;
    }
    if (idCardModalOpen) paintIdCardPreview(emp);
  }

  function renderProfile(emp) {
    if (aadhaarModalOpen && selectedId !== emp.id) closeAadhaarModal();
    selectedId = emp.id;
    const inactive = emp.is_active === false;
    if (profileName) profileName.textContent = emp.name || "—";
    if (profileRole) profileRole.textContent = emp.role_display || "Staff member";
    if (profileStatus) {
      if (inactive) {
        profileStatus.textContent =
          "Inactive — hidden from salary, attendance, E-20, and settings until reactivated.";
        profileStatus.classList.remove("hidden");
        profileStatus.classList.add("is-inactive");
        profileStatus.hidden = false;
      } else {
        profileStatus.textContent = "";
        profileStatus.classList.add("hidden");
        profileStatus.classList.remove("is-inactive");
        profileStatus.hidden = true;
      }
    }
    if (deactivateBtn) {
      deactivateBtn.classList.toggle("hidden", inactive);
      deactivateBtn.hidden = inactive;
    }
    if (reactivateBtn) {
      reactivateBtn.classList.toggle("hidden", !inactive);
      reactivateBtn.hidden = !inactive;
    }
    if (profileBlood) profileBlood.textContent = formatDetail(emp.blood_group);
    if (profileDob) profileDob.textContent = emp.date_of_birth ? formatDobDisplay(emp.date_of_birth) : "—";
    if (profileValidity) {
      const v = getIdValidity(emp);
      profileValidity.textContent = `${formatIdDateShort(v.from)} – ${formatIdDateShort(v.to)}`;
    }
    if (profilePhone) profilePhone.textContent = formatDetail(emp.phone_number);
    if (profileAadhar) profileAadhar.textContent = formatDetail(emp.aadhar_number);
    if (profileAadhaarFile) {
      if (hasAadhaarCard(emp)) {
        const label = escapeHtml(aadhaarStatusLabel(emp) || "Aadhaar card");
        profileAadhaarFile.innerHTML = `
          <div class="staff-aadhaar-file-row">
            <span class="staff-aadhaar-file-name">${label}</span>
            <span class="staff-aadhaar-actions">
              <button type="button" class="link" data-aadhaar-view="${escapeHtml(emp.id)}">View</button>
              <button type="button" class="link" data-aadhaar-download="${escapeHtml(emp.id)}">Download</button>
            </span>
          </div>
        `;
      } else {
        profileAadhaarFile.textContent = "Not attached";
      }
    }
    if (profilePan) profilePan.textContent = formatDetail(emp.pan_number);
    if (profilePf) profilePf.textContent = formatDetail(emp.pf_number);
    if (profileSalary) {
      const salary = Number(emp.monthly_salary);
      profileSalary.textContent =
        Number.isFinite(salary) && salary > 0 ? `${formatCurrency(salary)} / month` : "Not set";
    }
    if (profilePfContribution) {
      const amt = Number(emp.pf_contribution);
      profilePfContribution.textContent =
        Number.isFinite(amt) && amt > 0 ? `${formatCurrency(amt)} / month` : "Not set";
    }
    if (profileAddress) profileAddress.textContent = formatDetail(emp.address);
    setProfilePhoto(emp.photo_url, emp.name);
    renderRosterList();
    renderIdCardPanel(emp);
    void renderShortExcessCard(emp.id);
    showPanel("profile");
    if (location.hash !== `#${emp.id}`) {
      history.replaceState(null, "", `staff.html#${emp.id}`);
    }
  }

  const shortMonthInput = /** @type {HTMLInputElement|null} */ (document.getElementById("staff-short-month"));
  let shortCardRequest = 0;

  /** Monthly short / excess for the open profile (get_attendant_short_excess). */
  async function renderShortExcessCard(employeeId) {
    const netEl = document.getElementById("staff-short-net");
    const metaEl = document.getElementById("staff-short-meta");
    const shiftsEl = document.getElementById("staff-short-shifts");
    if (!netEl || !metaEl || !shiftsEl || !shortMonthInput || typeof AttendantShort === "undefined") return;
    if (!shortMonthInput.value) shortMonthInput.value = getLocalDateString().slice(0, 7);
    const [y, m] = shortMonthInput.value.split("-").map(Number);
    const { start, end } = getMonthRange(y, m - 1);
    const req = ++shortCardRequest;
    netEl.textContent = "Loading…";
    netEl.className = "";
    metaEl.textContent = "";
    shiftsEl.innerHTML = "";
    let rows;
    try {
      rows = await AttendantShort.load(start, end, employeeId);
    } catch (err) {
      if (req !== shortCardRequest) return;
      netEl.textContent = "—";
      shiftsEl.innerHTML = `<p class="error">${AttendantShort.reportError(err, "staffShortExcess")}</p>`;
      return;
    }
    if (req !== shortCardRequest) return;
    const [s] = AttendantShort.summarise(rows);
    if (!s) {
      netEl.textContent = "—";
      metaEl.textContent = "No shift handovers this month.";
      return;
    }
    netEl.textContent = AttendantShort.signed(s.net);
    netEl.className = AttendantShort.toneClass(s.net);
    metaEl.textContent =
      `${s.shifts} shift(s) · short ${formatCurrency(s.short)} · excess ${formatCurrency(s.excess)}` +
      (s.unpriced ? ` · ${s.unpriced} without rate` : "");
    shiftsEl.innerHTML = AttendantShort.shiftRowsHtml(s.rows);
  }

  shortMonthInput?.addEventListener("change", () => {
    if (selectedId) void renderShortExcessCard(selectedId);
  });

  function selectEmployee(id) {
    const emp = staffList.find((s) => s.id === id);
    if (emp) renderProfile(emp);
  }

  function filteredStaffList() {
    const q = rosterFilter.trim().toLowerCase();
    if (!q) return staffList;
    return staffList.filter((s) => {
      const name = (s.name || "").toLowerCase();
      const role = (s.role_display || "").toLowerCase();
      return name.includes(q) || role.includes(q);
    });
  }

  function renderRosterList() {
    if (!rosterList) return;
    if (staffListLoadError) {
      rosterList.innerHTML = `<li class="staff-roster-error">${escapeHtml(AppError.getUserMessage(staffListLoadError))}</li>`;
      if (rosterCount) rosterCount.textContent = "—";
      return;
    }
    const visible = filteredStaffList();
    const statusLabel = rosterStatus === "inactive" ? "inactive" : "active";
    if (rosterCount) {
      if (!staffList.length) {
        rosterCount.textContent =
          rosterStatus === "inactive" ? "No inactive staff" : "No staff yet";
      } else if (rosterFilter.trim()) {
        rosterCount.textContent = `${visible.length} of ${staffList.length} ${statusLabel}`;
      } else {
        rosterCount.textContent = `${staffList.length} ${statusLabel}`;
      }
    }
    if (!staffList.length) {
      rosterList.innerHTML =
        rosterStatus === "inactive"
          ? '<li class="staff-roster-empty muted">No inactive staff.</li>'
          : '<li class="staff-roster-empty muted">Add your first staff member.</li>';
      return;
    }
    if (!visible.length) {
      rosterList.innerHTML = '<li class="staff-roster-empty muted">No matches for your search.</li>';
      return;
    }
    rosterList.innerHTML = visible
      .map((s) => {
        const active = s.id === selectedId ? " is-active" : "";
        const inactiveCls = s.is_active === false ? " is-inactive-member" : "";
        const thumb = staffPhotoHtml(s, "staff-roster-thumb")
          || `<span class="staff-roster-thumb staff-roster-thumb-placeholder">${escapeHtml(staffInitial(s.name))}</span>`;
        let badge;
        if (s.is_active === false) {
          badge = `<span class="staff-id-badge staff-id-badge--inactive">Inactive</span>`;
        } else {
          const ready = idCardReadiness(s).length === 0;
          badge = ready
            ? `<span class="staff-id-badge staff-id-badge--ready">ID ready</span>`
            : `<span class="staff-id-badge staff-id-badge--draft">Draft</span>`;
        }
        return `
        <li>
          <button type="button" class="staff-roster-item settings-nav-item${active}${inactiveCls}" data-id="${escapeHtml(s.id)}" role="option" aria-selected="${s.id === selectedId}">
            ${thumb}
            <span class="staff-roster-item-text">
              <span class="staff-roster-item-name">${escapeHtml(s.name)}</span>
              <span class="staff-roster-item-meta">${escapeHtml(s.role_display || "Staff")}</span>
            </span>
            ${badge}
          </button>
        </li>`;
      })
      .join("");
    void hydrateStaffPhotos(rosterList);
  }

  async function loadStaffMembers() {
    try {
      staffList = await StaffEmployees.loadEmployees(window.supabaseClient, {
        isAdmin,
        useCache: true,
        status: rosterStatus,
      });
      staffListLoadError = null;
    } catch (error) {
      staffListLoadError = error;
      staffList = [];
      AppError.report(error, { context: "loadStaffMembers" });
    }
    return staffList;
  }

  async function resolveHashEmployee(hashId) {
    if (!hashId) return null;
    if (staffList.some((s) => s.id === hashId)) return { id: hashId, status: rosterStatus };
    if (!isAdmin) return null;
    try {
      const map = await StaffEmployees.resolveEmployeesByIds(window.supabaseClient, [hashId]);
      const emp = map.get(hashId);
      if (!emp) return null;
      return { id: hashId, status: emp.is_active === false ? "inactive" : "active" };
    } catch (err) {
      AppError.report(err, { context: "resolveHashEmployee" });
      return null;
    }
  }

  async function refreshAndSelect(id) {
    await loadStaffMembers();
    renderRosterList();
    if (id && staffList.some((s) => s.id === id)) selectEmployee(id);
    else if (staffList.length) selectEmployee(staffList[0].id);
    else {
      selectedId = null;
      showPanel("empty");
      history.replaceState(null, "", "staff.html");
      const emptyAdd = document.getElementById("staff-empty-add-btn");
      if (emptyAdd) emptyAdd.classList.toggle("hidden", rosterStatus === "inactive");
      const emptyCopy = emptyState?.querySelector(".card-head .muted");
      if (emptyCopy) {
        emptyCopy.textContent =
          rosterStatus === "inactive"
            ? "No inactive staff. Active team members appear under the Active filter."
            : "Select a team member from the roster to view their profile, manage details, and print an ID card.";
      }
    }
  }

  async function handleSetEmployeeActive(id, name, makeActive) {
    const action = makeActive ? "reactivate" : "mark inactive";
    const confirmMsg = makeActive
      ? `Reactivate ${name}?\n\nThey will appear again in salary, attendance, E-20, and settings.`
      : `Mark ${name} inactive?\n\nThey will be hidden from salary, attendance, E-20, and settings. Past payments and attendance stay in history.`;
    const confirmed = await AppDialog.confirm(confirmMsg, {
      title: makeActive ? "Reactivate staff" : "Mark staff inactive",
      confirmLabel: makeActive ? "Reactivate" : "Mark inactive",
      danger: !makeActive,
    });
    if (!confirmed) return;
    const busyBtn = makeActive ? reactivateBtn : deactivateBtn;
    if (busyBtn) busyBtn.disabled = true;
    try {
      await StaffEmployees.setEmployeeActive(window.supabaseClient, id, makeActive);
      rosterStatus = makeActive ? "active" : "inactive";
      syncStatusFilterUi();
      selectedId = null;
      await refreshAndSelect(id);
    } catch (err) {
      AppError.showToast(AppError.getUserMessage(err) || `Could not ${action}.`, "error");
    } finally {
      if (busyBtn) busyBtn.disabled = false;
    }
  }

  function syncStatusFilterUi() {
    statusFilterEl?.querySelectorAll(".staff-status-chip").forEach((btn) => {
      const selected = btn.getAttribute("data-status") === rosterStatus;
      btn.classList.toggle("is-selected", selected);
      btn.setAttribute("aria-pressed", selected ? "true" : "false");
    });
    if (staffAddBtn) staffAddBtn.classList.toggle("hidden", rosterStatus === "inactive");
  }

  rosterList.addEventListener("click", (e) => {
    const btn = e.target instanceof Element ? e.target.closest(".staff-roster-item") : null;
    if (!btn) return;
    selectEmployee(btn.getAttribute("data-id"));
  });

  rosterSearch?.addEventListener("input", () => {
    rosterFilter = rosterSearch.value || "";
    renderRosterList();
  });

  window.addEventListener("hashchange", () => {
    const hashId = (location.hash || "").replace(/^#/, "");
    if (!hashId) return;
    void (async () => {
      const resolved = await resolveHashEmployee(hashId);
      if (!resolved) return;
      if (resolved.status !== rosterStatus) {
        rosterStatus = resolved.status;
        syncStatusFilterUi();
        await refreshAndSelect(resolved.id);
        return;
      }
      selectEmployee(resolved.id);
    })();
  });

  document.getElementById("staff-add-btn")?.addEventListener("click", () => {
    void openAddForm();
  });
  document.getElementById("staff-empty-add-btn")?.addEventListener("click", () => {
    void openAddForm();
  });
  document.getElementById("staff-form-close")?.addEventListener("click", () => {
    if (selectedId && staffList.some((s) => s.id === selectedId)) selectEmployee(selectedId);
    else if (staffList.length) selectEmployee(staffList[0].id);
    else showPanel("empty");
  });

  document.getElementById("staff-profile-edit-btn")?.addEventListener("click", () => {
    const emp = staffList.find((s) => s.id === selectedId);
    if (emp) openEditForm(emp);
  });

  deactivateBtn?.addEventListener("click", () => {
    const emp = staffList.find((s) => s.id === selectedId);
    if (emp) void handleSetEmployeeActive(emp.id, emp.name, false);
  });

  reactivateBtn?.addEventListener("click", () => {
    const emp = staffList.find((s) => s.id === selectedId);
    if (emp) void handleSetEmployeeActive(emp.id, emp.name, true);
  });

  statusFilterEl?.addEventListener("click", (e) => {
    const btn = e.target instanceof Element ? e.target.closest(".staff-status-chip") : null;
    if (!btn || !isAdmin) return;
    const next = btn.getAttribute("data-status");
    if (!next || next === rosterStatus) return;
    rosterStatus = next;
    syncStatusFilterUi();
    selectedId = null;
    void refreshAndSelect(null);
  });

  syncStatusFilterUi();

  photoFileInput?.addEventListener("change", () => {
    const file = photoFileInput.files?.[0];
    if (!file) return;
    if (!STAFF_PHOTO_MIME.has(file.type)) {
      AppError.showToast("Use a JPG, PNG, or WebP image.", "warning");
      photoFileInput.value = "";
      return;
    }
    if (file.size > MAX_STAFF_PHOTO_BYTES) {
      AppError.showToast("Image must be 2 MB or smaller.", "warning");
      photoFileInput.value = "";
      return;
    }
    pendingPhotoFile = file;
    removePhotoOnSave = false;
    if (photoPreviewImg) {
      photoPreviewImg.src = URL.createObjectURL(file);
      photoPreviewImg.classList.remove("hidden");
      photoPreviewBox?.classList.remove("is-placeholder");
      photoClearBtn?.classList.remove("hidden");
    }
  });

  photoClearBtn?.addEventListener("click", () => {
    pendingPhotoFile = null;
    removePhotoOnSave = true;
    if (photoFileInput) photoFileInput.value = "";
    setFormPhotoPreview(null, nameInput?.value || "");
  });

  aadhaarFileInput?.addEventListener("change", () => {
    const file = aadhaarFileInput.files?.[0];
    if (!file) return;
    if (!STAFF_AADHAAR_MIME.has(file.type)) {
      AppError.showToast("Aadhaar card must be PDF, JPG, PNG, or WebP.", "warning");
      aadhaarFileInput.value = "";
      return;
    }
    if (file.size > MAX_STAFF_AADHAAR_BYTES) {
      AppError.showToast("Aadhaar file must be 10 MB or smaller.", "warning");
      aadhaarFileInput.value = "";
      return;
    }
    pendingAadhaarFile = file;
    removeAadhaarOnSave = false;
    setFormAadhaarStatus(file.name);
    aadhaarClearBtn?.classList.remove("hidden");
  });

  aadhaarClearBtn?.addEventListener("click", () => {
    pendingAadhaarFile = null;
    removeAadhaarOnSave = true;
    if (aadhaarFileInput) aadhaarFileInput.value = "";
    setFormAadhaarStatus("");
  });

  function revokeAadhaarPreview() {
    if (!aadhaarPreviewUrl) return;
    URL.revokeObjectURL(aadhaarPreviewUrl);
    aadhaarPreviewUrl = "";
  }

  function closeAadhaarModal() {
    const modal = document.getElementById("staff-aadhaar-modal");
    if (!modal) return;
    if (!aadhaarModalOpen) return;
    aadhaarModalOpen = false;
    AppDialog.hide(modal);
    const body = document.getElementById("staff-aadhaar-modal-body");
    if (body) body.innerHTML = "";
    revokeAadhaarPreview();
  }

  async function paintAadhaarPreview(blob, fileName) {
    const body = document.getElementById("staff-aadhaar-modal-body");
    if (!body) return;
    revokeAadhaarPreview();
    const type = String(blob.type || "").toLowerCase();
    const isPdf = type === "application/pdf" || /\.pdf$/i.test(fileName || "");
    if (type.startsWith("image/")) {
      const url = URL.createObjectURL(blob);
      aadhaarPreviewUrl = url;
      body.innerHTML = `<div class="staff-aadhaar-frame"><img alt="Aadhaar card" src="${url}" /></div>`;
      return;
    }
    if (isPdf) {
      body.innerHTML = `<div class="staff-aadhaar-frame staff-aadhaar-pdf"></div>`;
      const frame = body.querySelector(".staff-aadhaar-pdf");
      try {
        await mountPdfPreview(frame, blob);
      } catch (err) {
        AppError.report(err, { context: "staffAadhaarPreview" });
        if (body.querySelector(".staff-aadhaar-pdf") === frame) {
          body.innerHTML = `<p class="muted">This PDF can’t be previewed here. Use Download to save it.</p>`;
        }
      }
      return;
    }
    body.innerHTML = `<p class="muted">This file can’t be previewed here. Use Download to save it.</p>`;
  }

  async function openAadhaarModal(employeeId) {
    const modal = document.getElementById("staff-aadhaar-modal");
    const body = document.getElementById("staff-aadhaar-modal-body");
    const title = document.getElementById("staff-aadhaar-modal-title");
    const subtitle = document.getElementById("staff-aadhaar-modal-subtitle");
    if (!modal || !body) return;
    if (typeof DriveFiles === "undefined") {
      AppError.showToast("Google Drive helper is not loaded.", "error");
      return;
    }
    const emp = staffList.find((s) => s.id === employeeId);
    const fileName = emp?.aadhaar_file_name || "Aadhaar.pdf";
    if (/\.pdf$/i.test(fileName) && typeof preloadPdfPreview === "function") preloadPdfPreview();
    if (title) title.textContent = emp?.name ? `${emp.name} · Aadhaar` : "Aadhaar card";
    if (subtitle) subtitle.textContent = fileName;
    body.innerHTML = `<p class="staff-id-modal-loading">Opening…</p>`;
    aadhaarModalOpen = true;
    AppDialog.show(modal, { focus: "#staff-aadhaar-modal-close", onDismiss: closeAadhaarModal });
    try {
      const result = await DriveFiles.download({ kind: "staff_aadhaar", employeeId, fileName });
      if (!aadhaarModalOpen) return;
      await paintAadhaarPreview(result.blob, result.fileName || fileName);
      if (subtitle && result.fileName) subtitle.textContent = result.fileName;
    } catch (err) {
      AppError.report(err, { context: "staffAadhaarView" });
      if (!aadhaarModalOpen) return;
      body.innerHTML = `<p class="error">${escapeHtml(AppError.getUserMessage(err) || "Could not open the Aadhaar card.")}</p>`;
    }
  }

  profileAadhaarFile?.addEventListener("click", (e) => {
    const viewBtn = e.target instanceof Element ? e.target.closest("[data-aadhaar-view]") : null;
    const downloadBtn = e.target instanceof Element ? e.target.closest("[data-aadhaar-download]") : null;
    const trigger = viewBtn || downloadBtn;
    const employeeId = viewBtn?.getAttribute("data-aadhaar-view") || downloadBtn?.getAttribute("data-aadhaar-download");
    if (!employeeId || !trigger || trigger.disabled) return;
    if (typeof DriveFiles === "undefined") {
      AppError.showToast("Google Drive helper is not loaded.", "error");
      return;
    }
    if (viewBtn) {
      void openAadhaarModal(employeeId);
      return;
    }
    const emp = staffList.find((s) => s.id === employeeId);
    const fileName = emp?.aadhaar_file_name || "Aadhaar.pdf";
    const original = trigger.textContent;
    trigger.disabled = true;
    trigger.textContent = "Downloading…";
    DriveFiles.downloadAndSave({ kind: "staff_aadhaar", employeeId, fileName })
      .catch((err) => {
        AppError.report(err, { context: "staffAadhaarDownload" });
        AppError.showToast(AppError.getUserMessage(err) || "Could not download the Aadhaar card.", "error");
      })
      .finally(() => {
        trigger.disabled = false;
        trigger.textContent = original;
      });
  });

  document.getElementById("staff-aadhaar-modal-close")?.addEventListener("click", closeAadhaarModal);
  document.getElementById("staff-aadhaar-modal")?.querySelector("[data-aadhaar-close]")?.addEventListener("click", closeAadhaarModal);
  document.getElementById("staff-aadhaar-modal")?.addEventListener("click", (e) => {
    if (e.target?.id === "staff-aadhaar-modal") closeAadhaarModal();
  });
  document.getElementById("staff-aadhaar-modal-download")?.addEventListener("click", () => {
    const emp = staffList.find((s) => s.id === selectedId);
    if (!emp || typeof DriveFiles === "undefined") return;
    const btn = document.getElementById("staff-aadhaar-modal-download");
    if (btn) btn.disabled = true;
    DriveFiles.downloadAndSave({
      kind: "staff_aadhaar",
      employeeId: emp.id,
      fileName: emp.aadhaar_file_name || "Aadhaar.pdf",
    })
      .catch((err) => {
        AppError.report(err, { context: "staffAadhaarDownload" });
        AppError.showToast(AppError.getUserMessage(err) || "Could not download the Aadhaar card.", "error");
      })
      .finally(() => {
        if (btn) btn.disabled = false;
      });
  });

  async function runStaffIdPrint(emp) {
    try {
      await runStaffIdPrintInIframe(emp);
    } catch (err) {
      AppError.report(err, { context: "staffIdPrint" });
      AppError.showToast(AppError.getUserMessage(err) || "Could not open the print dialog.", "error");
    }
  }

  idCardViewBtn?.addEventListener("click", () => {
    const emp = staffList.find((s) => s.id === selectedId);
    if (emp) openIdCardModal(emp);
  });

  idCardModalClose?.addEventListener("click", closeIdCardModal);
  idCardModal?.querySelector("[data-staff-id-close]")?.addEventListener("click", closeIdCardModal);
  idCardModal?.addEventListener("click", (e) => {
    if (e.target === idCardModal) closeIdCardModal();
  });

  printBtn?.addEventListener("click", () => {
    const emp = staffList.find((s) => s.id === selectedId);
    if (!emp) return;
    const missing = idCardReadiness(emp);
    if (missing.length) {
      AppError.showToast(`Add ${missing.join(" and ")} in the profile before printing.`, "warning");
      openEditForm(emp);
      return;
    }
    void runStaffIdPrint(emp);
  });

  staffMemberForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const isEdit = Boolean(idInput?.value?.trim());
    if (staffSubmitBtn) {
      staffSubmitBtn.disabled = true;
      staffSubmitBtn.textContent = "Saving…";
    }
    staffFormSuccess?.classList.add("hidden");
    staffFormError?.classList.add("hidden");

    const id = idInput?.value?.trim() || null;
    const name = nameInput?.value?.trim();
    if (!name) {
      if (staffFormError) {
        staffFormError.textContent = "Name is required.";
        staffFormError.classList.remove("hidden");
      }
      if (staffSubmitBtn) {
        staffSubmitBtn.disabled = false;
        staffSubmitBtn.textContent = isEdit ? "Save changes" : "Save staff";
      }
      return;
    }

    const details = normalizeEmployeeDetailFields({
      aadhar: aadharInput?.value,
      phone: phoneInput?.value,
      pan: panInput?.value,
      pf: pfInput?.value,
      address: addressInput?.value,
      bloodGroup: bloodInput?.value,
      dob: dobInput?.value,
      validFrom: validFromInput?.value,
      validTo: validToInput?.value,
    });
    if (details.error) {
      if (staffFormError) {
        staffFormError.textContent = details.error;
        staffFormError.classList.remove("hidden");
      }
      if (staffSubmitBtn) {
        staffSubmitBtn.disabled = false;
        staffSubmitBtn.textContent = isEdit ? "Save changes" : "Save staff";
      }
      return;
    }

    const salaryFields = readOptionalSalaryFields(salaryInput, pfContributionInput);
    if (salaryFields.error) {
      if (staffFormError) {
        staffFormError.textContent = salaryFields.error;
        staffFormError.classList.remove("hidden");
      }
      if (staffSubmitBtn) {
        staffSubmitBtn.disabled = false;
        staffSubmitBtn.textContent = isEdit ? "Save changes" : "Save staff";
      }
      return;
    }

    const payload = { name, role_display: roleInput?.value?.trim() || null, ...details, ...salaryFields.values };
    if (!id && auth.session?.user?.id) payload.created_by = auth.session.user.id;
    const willTouchPhoto = Boolean(removePhotoOnSave || pendingPhotoFile);
    const willTouchAadhaar = Boolean(removeAadhaarOnSave || pendingAadhaarFile);
    const steps = 1 + (willTouchPhoto ? 1 : 0) + (willTouchAadhaar ? 1 : 0);
    const progress = typeof ActionProgress !== "undefined" ? ActionProgress : null;

    try {
      await (progress
        ? progress.run(
            {
              title: isEdit ? "Saving staff" : "Adding staff",
              status: "Saving staff record…",
              steps,
              doneStatus: "Saved",
            },
            (p) => saveStaffRecord(p)
          )
        : saveStaffRecord({ setStep() {} }));
    } catch (err) {
      AppError.handle(err, { target: staffFormError });
    } finally {
      if (staffSubmitBtn) {
        staffSubmitBtn.disabled = false;
        staffSubmitBtn.textContent = isEdit ? "Save changes" : "Save staff";
      }
    }

    async function saveStaffRecord(p) {
      p.setStep(0, "Saving staff record…");
      let employeeId = id;
      if (id) {
        const { error } = await window.supabaseClient.from("employees").update(payload).eq("id", id);
        if (error) throw error;
      } else {
        // Client-made id, kept while the values are unchanged: a retry after a lost response
        // hits the primary key instead of adding the same person twice.
        const newId = formRequestId(staffMemberForm, payload);
        const { error } = await window.supabaseClient.from("employees").insert({ ...payload, id: newId });
        if (error && error.code !== "23505") throw error;
        employeeId = newId;
        clearFormRequestId(staffMemberForm);
      }

      let step = 1;
      if (removePhotoOnSave && employeeId) {
        p.setStep(step, "Removing staff photo…");
        await clearEmployeePhoto(employeeId);
        step += 1;
      } else if (pendingPhotoFile && employeeId) {
        p.setStep(step, "Uploading photo to Google Drive…");
        await uploadEmployeePhoto(employeeId, pendingPhotoFile);
        step += 1;
      }
      if (removeAadhaarOnSave && employeeId) {
        p.setStep(step, "Removing Aadhaar card…");
        await clearEmployeeAadhaar(employeeId);
      } else if (pendingAadhaarFile && employeeId) {
        p.setStep(step, "Uploading Aadhaar card to Google Drive…");
        await uploadEmployeeAadhaar(employeeId, pendingAadhaarFile);
      }

      StaffEmployees.invalidateActiveEmployeesCache();
      await refreshAndSelect(employeeId);
    }
  });

  void (async () => {
    await loadStaffMembers();
    renderRosterList();
    const hashId = (location.hash || "").replace(/^#/, "");
    const resolved = await resolveHashEmployee(hashId);
    if (resolved) {
      if (resolved.status !== rosterStatus) {
        rosterStatus = resolved.status;
        syncStatusFilterUi();
        await refreshAndSelect(resolved.id);
        return;
      }
      selectEmployee(resolved.id);
    } else if (staffList.length) {
      selectEmployee(staffList[0].id);
    } else {
      showPanel("empty");
    }
  })();
}
