#!/usr/bin/env node
// Every name in a script's /* global … */ header must be defined by a script that the same page
// loads (or be a browser global). ESLint only checks that a name is declared in the header; this
// checks the page actually ships the file that defines it, so moving a helper into a new file
// without adding that file to _partials/app-pages.json fails here instead of at runtime.
//
//   node scripts/check-page-globals.mjs
//
// "Defined" = a top-level function / class / const / let / var, or `window.X =` / `global.X =`
// (IIFE modules). Lazily loaded scripts (loadScript) count for their page, as in typecheck.mjs.

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import globals from "globals";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const catalog = JSON.parse(readFileSync(path.join(root, "_partials/app-pages.json"), "utf8"));

const LAZY = {
  "credit.html": [
    "js/creditOverview.js",
    "js/creditRecord.js",
    "js/creditCustomerDetail.js",
    "js/creditCustomer.js",
    "js/printUtils.js",
  ],
};

// Provided by vendored bundles or env.js (not parsed).
const EXTERNAL = new Set(["supabase", "Chart", "pdfjsLib", "__APP_CONFIG__"]);
const BROWSER = new Set(Object.keys(globals.browser));

function pageScripts(name, page) {
  return [
    ...(catalog.earlyJs || []),
    ...(page.earlyScripts || []),
    ...(catalog.sharedJs || []),
    ...(page.beforeAuth || []),
    "js/topbarHelp.js",
    "js/topbarProfile.js",
    "js/auth.js",
    ...(catalog.sharedAfterAuth || []),
    ...(page.afterAuth || []),
    page.page,
    ...(LAZY[name] || []),
  ].filter((f) => f && f.startsWith("js/") && !f.startsWith("js/vendor/") && f !== "js/env.js");
}

const cache = new Map();
function scan(file) {
  if (cache.has(file)) return cache.get(file);
  const full = path.join(root, file);
  const src = existsSync(full) ? readFileSync(full, "utf8") : "";
  const used = new Set();
  const header = src.match(/\/\*\s*global\s+([^*]*)\*\//);
  if (header) {
    for (const raw of header[1].split(",")) {
      const name = raw.trim().split(":")[0].trim();
      if (name) used.add(name);
    }
  }
  const defined = new Set();
  const top = /^(?:async\s+)?(?:function\*?\s+([A-Za-z_$][\w$]*)|class\s+([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*))/gm;
  for (const m of src.matchAll(top)) defined.add(m[1] || m[2] || m[3]);
  for (const m of src.matchAll(/\b(?:window|global|globalThis|self)\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)) defined.add(m[1]);
  // Optional globals: every use sits behind a `typeof X` guard (or X?.), so a page may omit them.
  const optional = new Set();
  for (const name of used) {
    const guarded = new RegExp(`typeof\\s+${name.replace(/\$/g, "\\$")}\\b`).test(src);
    if (guarded) optional.add(name);
  }
  const out = { used, defined, optional, exists: existsSync(full) };
  cache.set(file, out);
  return out;
}

let failures = 0;
for (const [name, page] of Object.entries(catalog.pages)) {
  const files = [...new Set(pageScripts(name, page))];
  const defined = new Set();
  for (const f of files) {
    const s = scan(f);
    if (!s.exists) {
      console.error(`${name}: loads missing file ${f}`);
      failures++;
    }
    s.defined.forEach((d) => defined.add(d));
  }
  for (const f of files) {
    const s = scan(f);
    for (const g of s.used) {
      if (defined.has(g) || BROWSER.has(g) || EXTERNAL.has(g) || s.optional.has(g)) continue;
      console.error(`${name}: ${f} uses global "${g}" but no script on the page defines it`);
      failures++;
    }
  }
}

if (failures) {
  console.error(`\n${failures} problem(s). Add the defining script to _partials/app-pages.json.`);
  process.exit(1);
}
console.log(`Page globals OK: ${Object.keys(catalog.pages).length} pages.`);
