// @ts-check
/**
 * App lock: after a password sign-in, the app unlocks with Face ID / fingerprint (a device passkey,
 * WebAuthn platform authenticator) or an optional MPIN instead of the password.
 *
 * - Locks on a cold start of the app and after it has been in the background longer than the
 *   auto-lock time. Password sign-in (login.html) calls AppLock.markUnlocked().
 * - Device-only: nothing is stored on the server. The Supabase session stays in localStorage;
 *   this hides the app from someone holding an unlocked phone. Logout still needs the password.
 * - Runs in <head> (before the page paints) so a locked page never flashes. Styles: css/app-lock.css.
 * - Config lives in localStorage per deploy path (prod root and /staging/ share one origin).
 */
/* global handleLogout */

(function () {
  const BASE = (window.location.pathname || "/").replace(/[^/]*$/, "") || "/";
  const CONFIG_KEY = `bpf_applock:${BASE}`;
  const STATE_KEY = `bpf_applock_state:${BASE}`;
  const OFFER_KEY = `bpf_applock_offer:${BASE}`;
  const OFFER_DISMISSED_KEY = `bpf_applock_offer_dismissed:${BASE}`;
  const DEFAULT_TIMEOUT_MS = 60 * 1000;
  const TIMEOUT_CHOICES = [
    { ms: 30 * 1000, label: "After 30 seconds" },
    { ms: 60 * 1000, label: "After 1 minute" },
    { ms: 5 * 60 * 1000, label: "After 5 minutes" },
    { ms: 15 * 60 * 1000, label: "After 15 minutes" },
  ];
  const MAX_PIN_ATTEMPTS = 5;
  const PBKDF2_ITERATIONS = 150000;
  const PUBLIC_PAGE = /^(login|index|offline|404|about)\.html$/i;

  /**
   * @typedef {{ salt: string, hash: string, length: number, iterations: number }} PinRecord
   * @typedef {{ userId: string, email: string, credentialId: string|null, pin: PinRecord|null,
   *   timeoutMs: number, failedAttempts: number }} LockConfig
   * @typedef {{ unlocked: boolean, lastActive: number }} LockState
   */

  // ---------- storage ----------

  /** @returns {LockConfig|null} */
  function readConfig() {
    try {
      const raw = localStorage.getItem(CONFIG_KEY);
      if (!raw) return null;
      const cfg = JSON.parse(raw);
      if (!cfg?.userId || (!cfg.credentialId && !cfg.pin)) return null;
      return {
        userId: String(cfg.userId),
        email: String(cfg.email || ""),
        credentialId: cfg.credentialId || null,
        pin: cfg.pin || null,
        timeoutMs: Number(cfg.timeoutMs) > 0 ? Number(cfg.timeoutMs) : DEFAULT_TIMEOUT_MS,
        failedAttempts: Number(cfg.failedAttempts) || 0,
      };
    } catch (_) {
      return null;
    }
  }

  /** @param {LockConfig|null} cfg */
  function writeConfig(cfg) {
    try {
      if (!cfg || (!cfg.credentialId && !cfg.pin)) localStorage.removeItem(CONFIG_KEY);
      else localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
    } catch (_) {
      /* storage blocked: the lock simply stays off */
    }
    document.dispatchEvent(new CustomEvent("bpf:applock-change"));
  }

  /** @returns {LockState} */
  function readState() {
    try {
      const raw = sessionStorage.getItem(STATE_KEY);
      const st = raw ? JSON.parse(raw) : null;
      return { unlocked: st?.unlocked === true, lastActive: Number(st?.lastActive) || 0 };
    } catch (_) {
      return { unlocked: false, lastActive: 0 };
    }
  }

  /** @param {LockState} st */
  function writeState(st) {
    try {
      sessionStorage.setItem(STATE_KEY, JSON.stringify(st));
    } catch (_) {
      /* storage blocked: every load locks, which is the safe side */
    }
  }

  /** User ids of the Supabase sessions stored on this device (sb-<ref>-auth-token). */
  function storedSessionUserIds() {
    const ids = new Set();
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || !/^sb-.+-auth-token$/.test(key)) continue;
        const parsed = JSON.parse(localStorage.getItem(key) || "null");
        const session = parsed?.access_token ? parsed : parsed?.currentSession;
        const id = session?.user?.id;
        if (id && session?.refresh_token) ids.add(String(id));
      }
    } catch (_) {
      /* unreadable storage: treat as signed out */
    }
    return ids;
  }

  function isPublicPage() {
    const page = (window.location.pathname || "").split("/").pop() || "";
    return page === "" || PUBLIC_PAGE.test(page);
  }

  /** True when the lock is set up for the signed-in user on this device. */
  function isEnabled() {
    const cfg = readConfig();
    return Boolean(cfg && storedSessionUserIds().has(cfg.userId));
  }

  function isLockDue() {
    if (isPublicPage() || !isEnabled()) return false;
    const cfg = /** @type {LockConfig} */ (readConfig());
    const st = readState();
    if (!st.unlocked) return true;
    return Date.now() - st.lastActive > cfg.timeoutMs;
  }

  // ---------- encoding / crypto ----------

  /** @param {ArrayBuffer|Uint8Array} buf */
  function toBase64Url(buf) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let bin = "";
    bytes.forEach((b) => (bin += String.fromCharCode(b)));
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  /** @param {string} str @returns {Uint8Array<ArrayBuffer>} */
  function fromBase64Url(str) {
    const b64 = str.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  }

  /** @param {number} n @returns {Uint8Array<ArrayBuffer>} */
  function randomBytes(n) {
    return crypto.getRandomValues(new Uint8Array(n));
  }

  /**
   * @param {string} pin
   * @param {Uint8Array<ArrayBuffer>} salt
   * @param {number} iterations
   */
  async function derivePin(pin, salt, iterations) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
    return toBase64Url(bits);
  }

  /** @param {string} pin @returns {Promise<PinRecord>} */
  async function makePinRecord(pin) {
    const salt = randomBytes(16);
    const hash = await derivePin(pin, salt, PBKDF2_ITERATIONS);
    return { salt: toBase64Url(salt), hash, length: pin.length, iterations: PBKDF2_ITERATIONS };
  }

  /** @param {string} pin @param {PinRecord} record */
  async function checkPin(pin, record) {
    const hash = await derivePin(pin, fromBase64Url(record.salt), record.iterations);
    return hash === record.hash;
  }

  // ---------- biometrics (WebAuthn platform authenticator) ----------

  /** What the device calls its biometric unlock (iPadOS reports a Mac user agent with touch). */
  function biometricLabel() {
    const ua = navigator.userAgent || "";
    if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "Face ID";
    if (/Android/.test(ua)) return "fingerprint";
    if (/Macintosh/.test(ua)) return "Touch ID";
    if (/Windows/.test(ua)) return "Windows Hello";
    return "device unlock";
  }

  /** @type {Promise<boolean>|null} */
  let biometricCheck = null;
  function biometricAvailable() {
    if (!biometricCheck) {
      biometricCheck = (async () => {
        try {
          if (!window.isSecureContext || typeof PublicKeyCredential === "undefined") return false;
          return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
        } catch (_) {
          return false;
        }
      })();
    }
    return biometricCheck;
  }

  /**
   * Creates a device passkey used only to unlock this app. Must run from a tap (iOS requires it).
   * @param {{ userId: string, email: string }} user
   */
  async function registerBiometric(user) {
    const credential = /** @type {PublicKeyCredential|null} */ (
      await navigator.credentials.create({
        publicKey: {
          challenge: randomBytes(32),
          rp: { name: "Bishnupriya Fuels", id: window.location.hostname },
          user: {
            id: new TextEncoder().encode(user.userId),
            name: user.email || "operator",
            displayName: `${user.email || "Operator"} (app lock)`,
          },
          pubKeyCredParams: [
            { type: "public-key", alg: -7 },
            { type: "public-key", alg: -257 },
          ],
          authenticatorSelection: {
            authenticatorAttachment: "platform",
            userVerification: "required",
            residentKey: "discouraged",
          },
          attestation: "none",
          timeout: 60000,
        },
      })
    );
    if (!credential) throw new Error("No credential was created.");
    return toBase64Url(credential.rawId);
  }

  /** @param {string} credentialId */
  async function verifyBiometric(credentialId) {
    const assertion = /** @type {PublicKeyCredential|null} */ (
      await navigator.credentials.get({
        publicKey: {
          challenge: randomBytes(32),
          rpId: window.location.hostname,
          allowCredentials: [{ type: "public-key", id: fromBase64Url(credentialId), transports: ["internal"] }],
          userVerification: "required",
          timeout: 60000,
        },
      })
    );
    if (!assertion) return false;
    const response = /** @type {AuthenticatorAssertionResponse} */ (assertion.response);
    // authenticatorData byte 32 holds the flags; 0x04 = user verified (Face ID / fingerprint / device PIN).
    const flags = new Uint8Array(response.authenticatorData)[32] || 0;
    return (flags & 0x04) !== 0;
  }

  // ---------- DOM helpers ----------

  /**
   * @param {string} tag
   * @param {Record<string, any>} [props]
   * @param {(Node|string|null|undefined|false)[]} [children]
   */
  function el(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key === "className") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
      else if (key in node && typeof value !== "string") /** @type {any} */ (node)[key] = value;
      else node.setAttribute(key, value === true ? "" : String(value));
    }
    for (const child of children) {
      if (child == null || child === false) continue;
      node.append(child);
    }
    return node;
  }

  function onReady(fn) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fn, { once: true });
    else fn();
  }

  // ---------- lock screen ----------

  /** @type {HTMLDialogElement|null} */
  let lockDialog = null;
  /** @type {HTMLElement|null} */
  let lockMessage = null;
  /** @type {HTMLButtonElement|null} */
  let bioButton = null;
  /** @type {HTMLFormElement|null} */
  let pinForm = null;
  /** @type {HTMLInputElement|null} */
  let pinInput = null;
  /** @type {HTMLElement|null} */
  let lockUser = null;
  /** @type {MutationObserver|null} */
  let raiseObserver = null;
  let locked = false;
  let bioBusy = false;
  let pinBusy = false;

  /** @param {string} text @param {"error"|""} [type] */
  function setLockMessage(text, type = "") {
    if (!lockMessage) return;
    lockMessage.textContent = text;
    lockMessage.classList.toggle("is-error", type === "error");
    lockMessage.hidden = !text;
  }

  function buildLockDialog() {
    if (lockDialog) return lockDialog;
    pinInput = /** @type {HTMLInputElement} */ (
      el("input", {
        id: "app-lock-pin",
        className: "app-lock-pin-input",
        type: "password",
        inputmode: "numeric",
        pattern: "[0-9]*",
        maxlength: "6",
        autocomplete: "off",
        "aria-label": "MPIN",
        placeholder: "Enter MPIN",
      })
    );
    pinInput.addEventListener("input", () => {
      const input = /** @type {HTMLInputElement} */ (pinInput);
      input.value = input.value.replace(/\D/g, "").slice(0, 6);
      const cfg = readConfig();
      if (cfg?.pin && input.value.length === cfg.pin.length) void unlockWithPin();
    });
    pinForm = /** @type {HTMLFormElement} */ (
      el("form", { className: "app-lock-pin", novalidate: true }, [
        pinInput,
        el("button", { type: "submit", className: "button-secondary", text: "Unlock" }),
      ])
    );
    pinForm.addEventListener("submit", (event) => {
      event.preventDefault();
      void unlockWithPin();
    });
    bioButton = /** @type {HTMLButtonElement} */ (
      el("button", {
        type: "button",
        className: "button-primary app-lock-bio",
        onclick: () => void unlockWithBiometric(false),
      })
    );
    lockMessage = el("p", { className: "app-lock-message", role: "alert", "aria-live": "polite" });
    lockMessage.hidden = true;
    lockUser = el("p", { className: "app-lock-user" });

    const logo = /** @type {HTMLImageElement} */ (
      el("img", { className: "app-lock-logo", alt: "", width: 104, height: 104, decoding: "async" })
    );
    logo.src = new URL("assets/logo-104.webp", window.location.href).href;
    logo.addEventListener("error", () => {
      logo.src = new URL("assets/logo-104.png", window.location.href).href;
    }, { once: true });

    lockDialog = /** @type {HTMLDialogElement} */ (
      el("dialog", { id: "app-lock", className: "app-lock", "aria-labelledby": "app-lock-title" }, [
        el("div", { className: "app-lock-card" }, [
          logo,
          el("h2", { id: "app-lock-title", className: "app-lock-title", text: "Bishnupriya Fuels is locked" }),
          lockUser,
          bioButton,
          pinForm,
          lockMessage,
          el("button", {
            type: "button",
            className: "app-lock-password",
            text: "Use password instead",
            onclick: () => signOutForPassword(),
          }),
        ]),
      ])
    );
    // Escape / Android back must not dismiss the lock.
    lockDialog.addEventListener("cancel", (event) => event.preventDefault());
    lockDialog.addEventListener("close", () => {
      if (locked && lockDialog && !lockDialog.open) raiseLock();
    });
    document.body.append(lockDialog);
    return lockDialog;
  }

  /** (Re)opens the lock so it is the top modal, above any page dialog opened after it. */
  function raiseLock() {
    if (!lockDialog || !locked) return;
    if (lockDialog.open) lockDialog.close();
    lockDialog.showModal();
  }

  async function showLock() {
    locked = true;
    document.documentElement.classList.add("app-locked");
    writeState({ unlocked: false, lastActive: 0 });
    const cfg = readConfig();
    if (!cfg) return finishUnlock();
    const dialog = buildLockDialog();
    if (lockUser) lockUser.textContent = cfg.email ? `Signed in as ${cfg.email}` : "";
    const bio = Boolean(cfg.credentialId) && (await biometricAvailable());
    if (bioButton) {
      bioButton.hidden = !bio;
      bioButton.textContent = `Unlock with ${biometricLabel()}`;
    }
    if (pinForm) pinForm.hidden = !cfg.pin;
    if (pinInput) pinInput.value = "";
    setLockMessage(cfg.credentialId && !bio ? `${biometricLabel()} is not available right now. Use your MPIN or password.` : "");
    raiseLock();
    dialog.scrollTop = 0;
    if (!raiseObserver) {
      raiseObserver = new MutationObserver((mutations) => {
        const pageDialogOpened = mutations.some(
          (m) => m.target !== lockDialog && m.target instanceof HTMLDialogElement && m.target.open
        );
        if (pageDialogOpened) raiseLock();
      });
      raiseObserver.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
    }
    if (bio) {
      // iOS may refuse a prompt that did not come from a tap; the button stays for that case.
      void unlockWithBiometric(true);
    } else if (cfg.pin) {
      requestAnimationFrame(() => pinInput?.focus());
    }
  }

  function dismissLock() {
    locked = false;
    raiseObserver?.disconnect();
    raiseObserver = null;
    if (lockDialog?.open) lockDialog.close();
    document.documentElement.classList.remove("app-locked");
  }

  /** @param {LockConfig} [cfg] Clears the wrong-MPIN count when it is set. */
  function finishUnlock(cfg) {
    if (cfg?.failedAttempts) writeConfig({ ...cfg, failedAttempts: 0 });
    writeState({ unlocked: true, lastActive: Date.now() });
    dismissLock();
  }

  /** @param {boolean} auto */
  async function unlockWithBiometric(auto) {
    const cfg = readConfig();
    if (!cfg?.credentialId || bioBusy) return;
    bioBusy = true;
    if (!auto) setLockMessage("");
    try {
      if (await verifyBiometric(cfg.credentialId)) {
        finishUnlock(cfg);
        return;
      }
      setLockMessage(`${biometricLabel()} did not verify. Try again${cfg.pin ? " or use your MPIN" : ""}.`, "error");
    } catch (err) {
      const name = /** @type {any} */ (err)?.name;
      if (auto) {
        if (cfg.pin) requestAnimationFrame(() => pinInput?.focus());
      } else if (name === "NotAllowedError" || name === "AbortError") {
        setLockMessage(`${biometricLabel()} was cancelled. Tap the button to try again${cfg.pin ? ", or use your MPIN" : ""}.`, "error");
      } else {
        setLockMessage(`${biometricLabel()} is not working on this device. Use ${cfg.pin ? "your MPIN or " : ""}your password.`, "error");
      }
    } finally {
      bioBusy = false;
    }
  }

  async function unlockWithPin() {
    const cfg = readConfig();
    const input = pinInput;
    if (!cfg?.pin || !input || pinBusy) return;
    const pin = input.value;
    if (pin.length < 4) {
      setLockMessage("Enter your MPIN.", "error");
      return;
    }
    pinBusy = true;
    try {
      if (await checkPin(pin, cfg.pin)) {
        finishUnlock(cfg);
        return;
      }
      const failedAttempts = cfg.failedAttempts + 1;
      input.value = "";
      if (failedAttempts >= MAX_PIN_ATTEMPTS) {
        writeConfig({ ...cfg, failedAttempts: 0 });
        signOutForPassword();
        return;
      }
      writeConfig({ ...cfg, failedAttempts });
      const left = MAX_PIN_ATTEMPTS - failedAttempts;
      setLockMessage(`Wrong MPIN. ${left} ${left === 1 ? "try" : "tries"} left before you need your password.`, "error");
      input.focus();
    } finally {
      pinBusy = false;
    }
  }

  /**
   * Full sign-out (password needed next time); the lock setup is kept for this user.
   * Without auth.js loaded yet, login.html clears the stored session on ?reason=signed-out.
   */
  function signOutForPassword() {
    dismissLock();
    if (typeof handleLogout === "function") void handleLogout();
    else window.location.replace("login.html?reason=signed-out");
  }

  // ---------- settings dialog ----------

  /** @type {HTMLDialogElement|null} */
  let settingsDialog = null;
  /** @type {HTMLElement|null} */
  let settingsBody = null;
  /** @type {HTMLElement|null} */
  let settingsStatus = null;
  let pinEditorOpen = false;

  /** @param {string} text @param {"error"|"success"|""} [type] */
  function setSettingsStatus(text, type = "") {
    if (!settingsStatus) return;
    settingsStatus.textContent = text;
    settingsStatus.className = `app-lock-settings-status${type ? ` is-${type}` : ""}`;
    settingsStatus.hidden = !text;
  }

  async function currentUser() {
    const client = window.supabaseClient;
    if (!client) return null;
    const { data } = await client.auth.getSession();
    const user = data?.session?.user;
    return user?.id ? { userId: user.id, email: user.email || "" } : null;
  }

  /** @returns {Promise<LockConfig|null>} The config for the signed-in user (another user's is dropped). */
  async function configForCurrentUser() {
    const user = await currentUser();
    const cfg = readConfig();
    if (!user) return null;
    if (cfg && cfg.userId !== user.userId) {
      writeConfig(null);
      return null;
    }
    return cfg;
  }

  async function newConfig() {
    const user = await currentUser();
    if (!user) throw new Error("Sign in again, then set up the app lock.");
    return /** @type {LockConfig} */ ({
      userId: user.userId,
      email: user.email,
      credentialId: null,
      pin: null,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      failedAttempts: 0,
    });
  }

  async function enableBiometric() {
    setSettingsStatus("");
    try {
      const cfg = (await configForCurrentUser()) || (await newConfig());
      const credentialId = await registerBiometric({ userId: cfg.userId, email: cfg.email });
      writeConfig({ ...cfg, credentialId });
      writeState({ unlocked: true, lastActive: Date.now() });
      setSettingsStatus(`${capitalize(biometricLabel())} unlock is on.`, "success");
    } catch (err) {
      const name = /** @type {any} */ (err)?.name;
      setSettingsStatus(
        name === "NotAllowedError" || name === "AbortError"
          ? `${capitalize(biometricLabel())} setup was cancelled.`
          : `Could not turn on ${biometricLabel()}: ${/** @type {any} */ (err)?.message || "unknown error"}`,
        "error"
      );
    }
    void renderSettings();
  }

  async function disableBiometric() {
    const cfg = await configForCurrentUser();
    if (cfg) writeConfig({ ...cfg, credentialId: null });
    setSettingsStatus(
      cfg?.pin
        ? `${capitalize(biometricLabel())} unlock is off. The MPIN still unlocks the app.`
        : "App lock is off. You can remove the passkey from your device's password settings."
    );
    void renderSettings();
  }

  /** @param {string} pin @param {string} confirm */
  async function savePin(pin, confirm) {
    if (!/^\d{4,6}$/.test(pin)) {
      setSettingsStatus("MPIN must be 4 to 6 digits.", "error");
      return;
    }
    if (pin !== confirm) {
      setSettingsStatus("The two MPINs do not match.", "error");
      return;
    }
    try {
      const cfg = (await configForCurrentUser()) || (await newConfig());
      writeConfig({ ...cfg, pin: await makePinRecord(pin), failedAttempts: 0 });
      writeState({ unlocked: true, lastActive: Date.now() });
      pinEditorOpen = false;
      setSettingsStatus("MPIN saved.", "success");
    } catch (err) {
      setSettingsStatus(/** @type {any} */ (err)?.message || "Could not save the MPIN.", "error");
    }
    void renderSettings();
  }

  async function removePin() {
    const cfg = await configForCurrentUser();
    if (cfg) writeConfig({ ...cfg, pin: null });
    setSettingsStatus(cfg?.credentialId ? "MPIN removed." : "MPIN removed. App lock is off.");
    void renderSettings();
  }

  /** @param {string} s */
  function capitalize(s) {
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function buildPinEditor() {
    const pin = /** @type {HTMLInputElement} */ (
      el("input", { type: "password", inputmode: "numeric", pattern: "[0-9]*", maxlength: "6", autocomplete: "new-password", id: "app-lock-new-pin" })
    );
    const confirm = /** @type {HTMLInputElement} */ (
      el("input", { type: "password", inputmode: "numeric", pattern: "[0-9]*", maxlength: "6", autocomplete: "new-password", id: "app-lock-confirm-pin" })
    );
    [pin, confirm].forEach((input) =>
      input.addEventListener("input", () => {
        input.value = input.value.replace(/\D/g, "").slice(0, 6);
      })
    );
    const form = el("form", { className: "app-lock-pin-editor", novalidate: true }, [
      el("label", { for: "app-lock-new-pin", text: "New MPIN (4–6 digits)" }),
      pin,
      el("label", { for: "app-lock-confirm-pin", text: "Repeat MPIN" }),
      confirm,
      el("div", { className: "app-lock-settings-actions" }, [
        el("button", { type: "submit", className: "button-primary", text: "Save MPIN" }),
        el("button", {
          type: "button",
          className: "button-secondary",
          text: "Cancel",
          onclick: () => {
            pinEditorOpen = false;
            void renderSettings();
          },
        }),
      ]),
    ]);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void savePin(pin.value, confirm.value);
    });
    requestAnimationFrame(() => pin.focus());
    return form;
  }

  async function renderSettings() {
    if (!settingsBody) return;
    const cfg = await configForCurrentUser();
    const bioOk = await biometricAvailable();
    const label = biometricLabel();
    const on = Boolean(cfg);

    const bioRow = el("section", { className: "app-lock-settings-row" }, [
      el("h3", { text: capitalize(label) }),
      bioOk
        ? el("p", {
            text: cfg?.credentialId
              ? `On. Unlock the app with ${label}.`
              : `Unlock the app with ${label} instead of your password.`,
          })
        : el("p", { text: `${capitalize(label)} is not available on this device or browser. You can still use an MPIN.` }),
      bioOk &&
        el("button", {
          type: "button",
          className: cfg?.credentialId ? "button-secondary" : "button-primary",
          text: cfg?.credentialId ? `Turn off ${label}` : `Turn on ${label}`,
          onclick: () => void (cfg?.credentialId ? disableBiometric() : enableBiometric()),
        }),
    ]);

    const pinRow = el("section", { className: "app-lock-settings-row" }, [
      el("h3", { text: "MPIN (optional)" }),
      el("p", {
        text: cfg?.pin
          ? `On. A ${cfg.pin.length}-digit MPIN also unlocks the app.`
          : "A 4–6 digit code that unlocks the app, as a backup or instead of biometrics.",
      }),
      pinEditorOpen
        ? buildPinEditor()
        : el("div", { className: "app-lock-settings-actions" }, [
            el("button", {
              type: "button",
              className: "button-secondary",
              text: cfg?.pin ? "Change MPIN" : "Set MPIN",
              onclick: () => {
                pinEditorOpen = true;
                setSettingsStatus("");
                void renderSettings();
              },
            }),
            cfg?.pin &&
              el("button", { type: "button", className: "button-secondary", text: "Remove MPIN", onclick: () => void removePin() }),
          ]),
    ]);

    /** @type {HTMLElement|false} */
    let timeoutRow = false;
    if (on && cfg) {
      const select = /** @type {HTMLSelectElement} */ (el("select", { id: "app-lock-timeout" }));
      TIMEOUT_CHOICES.forEach((choice) => {
        const option = /** @type {HTMLOptionElement} */ (el("option", { value: String(choice.ms), text: choice.label }));
        option.selected = choice.ms === cfg.timeoutMs;
        select.append(option);
      });
      select.addEventListener("change", () => {
        const latest = readConfig();
        if (latest) writeConfig({ ...latest, timeoutMs: Number(select.value) || DEFAULT_TIMEOUT_MS });
        setSettingsStatus("Auto-lock saved.", "success");
      });
      timeoutRow = el("section", { className: "app-lock-settings-row" }, [
        el("label", { for: "app-lock-timeout", text: "Lock when the app has been in the background" }),
        select,
        el("p", { className: "app-lock-settings-hint", text: "The app also locks every time it is opened fresh." }),
      ]);
    }

    const intro = el("p", {
      className: "app-lock-settings-intro",
      text: on
        ? "App lock is on for this device."
        : "App lock is off. Turn on biometrics or set an MPIN so the app asks for it when you come back.",
    });
    settingsBody.replaceChildren(intro, bioRow, pinRow, ...(timeoutRow ? [timeoutRow] : []));
  }

  function buildSettingsDialog() {
    if (settingsDialog) return settingsDialog;
    settingsBody = el("div", { className: "app-lock-settings-body" });
    settingsStatus = el("p", { className: "app-lock-settings-status", role: "status", "aria-live": "polite" });
    settingsStatus.hidden = true;
    settingsDialog = /** @type {HTMLDialogElement} */ (
      el("dialog", { id: "app-lock-settings", className: "app-dialog app-lock-settings", "aria-labelledby": "app-lock-settings-title" }, [
        el("div", { className: "app-dialog-form" }, [
          el("h2", { id: "app-lock-settings-title", className: "app-dialog-title", text: "App lock" }),
          el("p", {
            className: "app-lock-settings-hint",
            text: "Stored on this device only. Logout still signs you out fully, and you need your password to sign in again.",
          }),
          settingsBody,
          settingsStatus,
          el("div", { className: "app-dialog-actions" }, [
            el("button", { type: "button", className: "button-secondary", text: "Close", onclick: closeSettings }),
          ]),
        ]),
      ])
    );
    document.body.append(settingsDialog);
    return settingsDialog;
  }

  function closeSettings() {
    pinEditorOpen = false;
    if (settingsDialog) window.AppDialog?.hide(settingsDialog);
  }

  async function openSettings() {
    const dialog = buildSettingsDialog();
    pinEditorOpen = false;
    setSettingsStatus("");
    await renderSettings();
    if (window.AppDialog?.show) window.AppDialog.show(dialog, { onDismiss: closeSettings });
    else dialog.showModal();
  }

  function lockNow() {
    if (!isEnabled()) return;
    if (settingsDialog?.open) closeSettings();
    void showLock();
  }

  // ---------- sign-in hand-off and first-run offer ----------

  /**
   * Called by login.html after a password sign-in or password reset. Drops another user's lock
   * setup and offers the lock once on the next page.
   * @param {{ userId?: string|null }} [opts]
   */
  function markUnlocked(opts = {}) {
    const cfg = readConfig();
    if (cfg && opts.userId && cfg.userId !== opts.userId) writeConfig(null);
    else if (cfg) writeConfig({ ...cfg, failedAttempts: 0 });
    writeState({ unlocked: true, lastActive: Date.now() });
    try {
      sessionStorage.setItem(OFFER_KEY, "1");
    } catch (_) {
      /* no offer this time */
    }
  }

  async function maybeOfferSetup() {
    try {
      if (!sessionStorage.getItem(OFFER_KEY)) return;
      sessionStorage.removeItem(OFFER_KEY);
      if (readConfig() || localStorage.getItem(OFFER_DISMISSED_KEY)) return;
    } catch (_) {
      return;
    }
    if (!(await biometricAvailable()) || !window.AppDialog?.confirm) return;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const label = biometricLabel();
    const yes = await window.AppDialog.confirm(
      `Unlock Bishnupriya Fuels with ${label} next time instead of typing your password. You can also add an MPIN.`,
      { title: `Use ${label}?`, confirmLabel: "Set up", cancelLabel: "Not now" }
    );
    if (yes) {
      void openSettings();
    } else {
      try {
        localStorage.setItem(OFFER_DISMISSED_KEY, "1");
      } catch (_) {
        /* ask again next sign-in */
      }
    }
  }

  // ---------- lifecycle ----------

  let hiddenAt = 0;

  function onHide() {
    if (locked) return;
    hiddenAt = Date.now();
    const st = readState();
    if (st.unlocked) writeState({ unlocked: true, lastActive: hiddenAt });
  }

  function onShow() {
    if (locked || isPublicPage()) return;
    const cfg = readConfig();
    if (!cfg || !isEnabled()) return;
    const since = hiddenAt || readState().lastActive;
    if (since && Date.now() - since > cfg.timeoutMs) void showLock();
    hiddenAt = 0;
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") onHide();
    else onShow();
  });
  window.addEventListener("pagehide", onHide);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) onShow();
  });

  // Boot: decide before the first paint (css/app-lock.css hides the page under html.app-locked).
  if (isLockDue()) {
    locked = true;
    document.documentElement.classList.add("app-locked");
    onReady(() => void showLock());
  } else if (!isPublicPage()) {
    if (isEnabled()) writeState({ unlocked: true, lastActive: Date.now() });
    onReady(() => void maybeOfferSetup());
  }

  window.AppLock = {
    isEnabled,
    lockNow,
    openSettings,
    markUnlocked,
  };
})();
