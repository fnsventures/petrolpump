/* global supabase, CacheInvalidation, saveDraftsForReload, loginUrlWithNext */

const PROD_HOSTS = ["bishnupriyafuels.fnsventures.in"];
const hostname = window.location.hostname;
const isProdHost = PROD_HOSTS.includes(hostname);

/** @type {Window["supabaseClient"]} */
let supabaseClient = null;
let configPromise = null;
let configResolved = false;
let configValid = false;
let runtimeConfig = {};
let runtimeEnv = "staging";

function getClient() {
  return supabaseClient;
}

function setClient(client) {
  supabaseClient = client;
  window.supabaseClient = client;
}

function isAppConfigValid() {
  return Boolean(
    runtimeConfig.SUPABASE_URL &&
    runtimeConfig.SUPABASE_ANON_KEY &&
    !String(runtimeConfig.SUPABASE_URL).includes("YOUR-PROJECT-ID")
  );
}

async function loadAppConfig() {
  if (configResolved) return configValid;

  // env.js normally runs before this file (defer order). Wait briefly if it is late.
  if (!window.__APP_CONFIG__) {
    const maxWaitMs = 2000;
    const startTime = Date.now();
    while (!window.__APP_CONFIG__ && Date.now() - startTime < maxWaitMs) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  runtimeConfig = window.__APP_CONFIG__ || {};
  runtimeEnv = runtimeConfig.APP_ENV || "staging";
  configValid = isAppConfigValid();
  configResolved = true;

  if (!runtimeConfig.SUPABASE_URL || !runtimeConfig.SUPABASE_ANON_KEY) {
    console.error(
      "Supabase configuration missing. Please ensure js/env.js exists with valid credentials. " +
        "See js/env.example.js for setup instructions."
    );
  }

  if (runtimeEnv === "prod" && !isProdHost) {
    console.warn("APP_ENV is set to 'prod' but running on a non-production host.");
  }

  if (!configValid) {
    console.warn("Supabase config is invalid. Check js/env.js and environment secrets.");
  }

  if (typeof supabase === "undefined") {
    throw new Error(
      "Supabase library failed to load. Refresh the page or clear your browser cache."
    );
  }

  try {
    const hash = new URLSearchParams(String(window.location.hash || "").replace(/^#/, ""));
    const query = new URLSearchParams(window.location.search);
    if (hash.get("type") === "recovery" || query.get("type") === "recovery") {
      window.__passwordRecovery = true;
    }
  } catch (_) {
    /* ignore malformed urls */
  }

  const client = supabase.createClient(
    runtimeConfig.SUPABASE_URL || "https://invalid.local",
    runtimeConfig.SUPABASE_ANON_KEY || "invalid",
    { global: { fetch: fetchWithTimeout } }
  );

  setClient(client);
  if (typeof client.auth?.onAuthStateChange === "function") {
    try {
      client.auth.onAuthStateChange((event) => {
        if (event === "PASSWORD_RECOVERY") window.__passwordRecovery = true;
        if (event === "SIGNED_OUT") handleSessionEnded();
      });
    } catch (_) {
      /* login.html's small client must still be able to sign in */
    }
  }
  window.isAppConfigValid = isAppConfigValid;

  return configValid;
}

const WRITE_RPC_PATTERN =
  /^(add|record|batch|save|delete|update|upsert|set|collect|create|sync)_/;

/**
 * True when a request changes data the user entered: table insert/update/delete (except the
 * error log) or an RPC whose name starts with a write verb.
 * @param {string} url
 * @param {string} method
 */
function isUserWriteRequest(url, method) {
  if (method === "GET" || method === "HEAD") return false;
  const m = /\/rest\/v1\/(rpc\/)?([A-Za-z0-9_]+)/.exec(url);
  if (!m) return false;
  if (m[1]) return WRITE_RPC_PATTERN.test(m[2]);
  return m[2] !== "client_errors";
}

/** Database / auth calls give up after this long so a weak signal fails visibly instead of spinning. */
const API_TIMEOUT_MS = 20000;

/**
 * fetch for the Supabase client: times out REST/auth calls (storage uploads and edge functions
 * keep the browser default). A write that gets no answer fires `bpf:write-no-response` so the
 * page can offer "Retry save" (same request id, so the server will not record it twice).
 * @param {RequestInfo | URL} input
 * @param {RequestInit} [init]
 */
async function fetchWithTimeout(input, init = {}) {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const method = String(init.method || (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
  const timed = /\/(rest|auth)\/v1\//.test(url);
  // supabase-js sends every .rpc() as POST, so read RPCs (get_*, check_*, sum_*) must not count;
  // client_errors is the error reporter itself and fails on the same weak signal.
  const isWrite = isUserWriteRequest(url, method);
  const noResponse = () => {
    if (isWrite) window.dispatchEvent(new CustomEvent("bpf:write-no-response", { detail: { url } }));
  };
  if (!timed || typeof AbortController === "undefined") {
    try {
      return await fetch(input, init);
    } catch (err) {
      noResponse();
      throw err;
    }
  }
  const controller = new AbortController();
  const outer = init.signal;
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", () => controller.abort(), { once: true });
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, API_TIMEOUT_MS);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (err) {
    if (timedOut) {
      noResponse();
      throw new TypeError("Network request timed out. Check the signal and retry.");
    }
    if (!outer?.aborted) noResponse();
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Session expired (phone left open overnight, refresh token revoked): keep the typed drafts
 * and go to login, which returns here afterwards. A deliberate Logout sets __bpfSigningOut first.
 */
function handleSessionEnded() {
  if (window.__bpfSigningOut || window.__passwordRecovery) return;
  const page = (window.location.pathname || "").split("/").pop() || "";
  if (/^(login|index|offline|404|about)\.html$/i.test(page) || page === "") return;
  // Logout in another tab: follow it to sign-in instead of reporting an expired session.
  let loggedOutAt = 0;
  try {
    loggedOutAt = Number(localStorage.getItem("bpf.loggedOutAt")) || 0;
  } catch (_) {
    /* storage blocked */
  }
  if (Date.now() - loggedOutAt < 30000) {
    window.location.href = "login.html?reason=signed-out";
    return;
  }
  try {
    if (typeof saveDraftsForReload === "function") saveDraftsForReload();
  } catch (_) {
    /* storage blocked: still redirect */
  }
  // Cached rows (staff roster, credit, figures) must not outlive the session on a shared phone.
  // Drafts live outside AppCache, so the typed values above survive this.
  try {
    window.AppCache?.clearAll();
  } catch (_) {
    /* storage blocked */
  }
  const target =
    typeof loginUrlWithNext === "function" ? loginUrlWithNext("login.html") : "login.html";
  window.location.href = target + (target.includes("?") ? "&" : "?") + "reason=expired";
}

configPromise = loadAppConfig();

function getSupabaseClient() {
  const client = getClient();
  if (!client) {
    throw new Error("Supabase client not initialized. Call await configPromise first.");
  }
  return client;
}

window.getSupabaseClient = getSupabaseClient;
window.configPromise = configPromise;

/**
 * Distinguish missing/invalid env.js from a network failure.
 * @returns {Promise<"ok"|"unreachable"|"missing"|"invalid"|"not-applied">}
 */
async function probeEnvJsStatus() {
  if (configValid) return "ok";

  // Config may have landed after this module started waiting.
  if (window.__APP_CONFIG__) {
    runtimeConfig = window.__APP_CONFIG__;
    runtimeEnv = runtimeConfig.APP_ENV || runtimeEnv;
    configValid = isAppConfigValid();
    if (configValid) return "ok";
  }

  const envUrl = new URL("js/env.js", window.location.href).href;
  try {
    const res = await fetch(envUrl, { cache: "no-store", credentials: "same-origin" });
    if (res.status === 404) return "missing";
    if (!res.ok) return "unreachable";
    const text = await res.text();
    if (
      !/SUPABASE_URL\s*:\s*["'][^"']+["']/.test(text) ||
      text.includes("YOUR-PROJECT-ID")
    ) {
      return "invalid";
    }
    return "not-applied";
  } catch {
    return "unreachable";
  }
}

function configBannerHtml(status) {
  switch (status) {
    case "unreachable":
      return (
        "<span>Cannot reach <code>js/env.js</code> (network error). Hard-refresh and check your connection. " +
        "On a custom domain, confirm DNS still points at <code>fnsventures.github.io</code>.</span>"
      );
    case "missing":
      return (
        "<span><code>js/env.js</code> was not found on this host. For local use, copy " +
        "<code>js/env.example.js</code> → <code>js/env.js</code>. For deployed sites, redeploy so CI regenerates it.</span>"
      );
    case "not-applied":
      return (
        "<span>Configuration file is present but did not load in this tab. " +
        "Hard-refresh (or unregister the service worker) and try again.</span>"
      );
    default:
      return (
        "<span>Application configuration is missing or invalid. Copy <code>js/env.example.js</code> " +
        "to <code>js/env.js</code> and add your Supabase credentials — or redeploy so CI regenerates " +
        "<code>env.js</code>.</span>"
      );
  }
}

function configErrorText(status) {
  switch (status) {
    case "unreachable":
      return "Cannot reach server configuration (network error). Hard-refresh and try again.";
    case "missing":
      return "js/env.js was not found. Copy js/env.example.js to js/env.js (local) or redeploy (hosted).";
    case "not-applied":
      return "Configuration did not load in this tab. Hard-refresh and try again.";
    default:
      return (
        "Server configuration is missing or invalid. Set up js/env.js " +
        "(see js/env.example.js) or redeploy before signing in."
      );
  }
}

async function getAppConfigErrorMessage() {
  if (configValid) return null;
  try {
    if (configPromise) await configPromise;
  } catch {
    /* ignore init failure; probe below */
  }
  if (configValid) return null;
  return configErrorText(await probeEnvJsStatus());
}

async function showConfigBanner() {
  if (typeof document === "undefined" || !document.body) return;

  try {
    if (configPromise) await configPromise;
  } catch {
    /* still show a banner if config never became valid */
  }

  if (configValid) return;

  let banner = document.getElementById("app-config-banner");
  if (banner) return;

  const status = await probeEnvJsStatus();
  if (status === "ok" || configValid) return;

  banner = document.createElement("div");
  banner.id = "app-config-banner";
  banner.className = "app-config-banner";
  banner.setAttribute("role", "alert");
  banner.dataset.configStatus = status;
  banner.innerHTML = configBannerHtml(status);
  document.body.insertBefore(banner, document.body.firstChild);
}

function sendToServiceWorker(type, payload = {}) {
  if (window.PWA?.sendToServiceWorker) {
    return window.PWA.sendToServiceWorker(type, payload);
  }

  return new Promise((resolve) => {
    if (!navigator.serviceWorker?.controller) {
      resolve(null);
      return;
    }

    const messageChannel = new MessageChannel();
    messageChannel.port1.onmessage = (event) => {
      resolve(event.data);
    };

    navigator.serviceWorker.controller.postMessage({ type, payload }, [messageChannel.port2]);

    setTimeout(() => resolve(null), 3000);
  });
}

async function clearAllCaches() {
  if (window.AppCache) {
    window.AppCache.clearAll();
  }

  await sendToServiceWorker("CLEAR_CACHE");

  console.log("[App] All caches cleared");
}

async function clearApiCaches() {
  if (typeof CacheInvalidation !== "undefined") {
    CacheInvalidation.invalidate("all_api");
  } else if (window.AppCache?.invalidateOperational) {
    window.AppCache.invalidateOperational();
  }

  console.log("[App] API caches cleared");
}

async function getCacheStats() {
  const localStats = window.AppCache ? window.AppCache.getStats() : null;
  const swStats = await sendToServiceWorker("GET_CACHE_STATS");

  return {
    localStorage: localStats,
    serviceWorker: swStats,
  };
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => void showConfigBanner());
  } else {
    void showConfigBanner();
  }
}

if (window.AppCache) {
  const runCacheCleanup = () => {
    try {
      window.AppCache.clearOldEntries();
    } catch {
      // Ignore cleanup errors
    }
  };
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(runCacheCleanup, { timeout: 5000 });
  } else {
    setTimeout(runCacheCleanup, 3000);
  }
  setInterval(runCacheCleanup, 30 * 60 * 1000);
}

// Classic-script globals (login.html and app pages load this via <script>, not type=module)
window.supabaseClient = supabaseClient;
window.configPromise = configPromise;
window.getSupabaseClient = getSupabaseClient;
window.isAppConfigValid = isAppConfigValid;
window.getAppConfigErrorMessage = getAppConfigErrorMessage;
window.clearAllCaches = clearAllCaches;
window.clearApiCaches = clearApiCaches;
window.getCacheStats = getCacheStats;