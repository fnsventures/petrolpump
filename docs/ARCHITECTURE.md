# Architecture

How Bishnupriya Fuels is put together: pages, runtime, security, and deploy. Tables and RLS are [DATA_TABLES.md](DATA_TABLES.md). Page behaviour is [FLOWS.md](FLOWS.md). Laptop setup is [START.md](START.md).

---

## 1. Overview

| Layer | Technology | Purpose |
|-------|------------|---------|
| **Frontend** | Static HTML, CSS, vanilla JavaScript | Multi-page app; auth-guarded pages; role-based navigation |
| **Backend / Data** | Supabase (PostgreSQL, Auth, RLS) | Authentication, database, Row Level Security, RPCs |
| **Deployment** | GitHub Pages + GitHub Actions | Prod (root) and Staging (`/staging/`) with env-specific config |

Data access is **enforced at the database** via Row Level Security (RLS). Client-side role checks are for UX only (e.g. hiding admin links); they do not replace server-side enforcement.

---

## 2. Tech stack

| Area | Choice | Notes |
|------|--------|-------|
| **UI** | HTML5, CSS3, JavaScript (ES6+) | No framework; each page has a dedicated script |
| **Auth** | Supabase Auth | Email/password; JWT; role from `public.users` |
| **Database** | PostgreSQL (Supabase) | Schema in `supabase/schema.sql`; migrations in `supabase/migrations/` |
| **API** | Supabase client (REST + RPC) | Tables + Row Level Security + server-side RPCs |
| **Hosting** | GitHub Pages | Static site; custom domain via `CNAME` |
| **CI/CD** | GitHub Actions | Builds `js/env.js`, vendor bundle, HTML partials, minified assets |
| **Build** | Node (esbuild, Nunjucks) | `npm run build:vendor`, `build:html`, `minify`; see `package.json` |
| **Offline** | Service worker (`sw.js`) | Caches static assets; Supabase REST/functions are network-only (no API cache) |

---

## 3. Project structure

All application and documentation files live under the repository root. Below is the canonical layout.

### 3.1 Root and pages

```
petrolPump/
├── index.html              # Public landing (hero, about); links to login.html
├── login.html              # Operator login (Supabase Auth)
├── dashboard.html          # Authenticated home (snapshot, P&L section, quick links)
├── meter-reading.html      # Daily MS/HSD meter form (js/meterReading.js)
├── dsr.html                # DSR listing / stock summary (js/dsr.js); legacy #meter → meter-reading
├── sales-daily.html        # Legacy redirect → dsr.html
├── credit.html             # Credit ledger, customer detail, overdue tabs
├── credit-overdue.html     # Legacy URL → redirects to credit.html#outstanding
├── credit-customer.html    # Legacy URL → redirects to credit.html (preserves query/hash)
├── expenses.html           # Daily expenses by category
├── day-closing.html        # Day closing & short; admin certify; night-cash collection register
├── reminders.html          # Station tasks (dated reminders + undated todos)
├── e20-register.html       # E-20 fuel testing register
├── billing.html            # Lube/accessory invoicing (cash memos)
├── invoices.html           # Supplier/purchase invoice documents (Google Drive)
├── attendance.html         # Employee attendance (status, check-in/out)
├── salary.html             # Salary payments, pay-period tracking, printable slips
├── staff.html              # Employee roster, profile, photo, BPCL ID card (admin only)
├── letterhead.html         # Letter desk: letters on station letterhead (print + Drive archive)
├── analysis.html           # Business intelligence: KPIs, charts, insights (admin only)
├── reports.html            # Printable reports: DSR, GST, trading/P&L (admin only)
├── settings.html           # Station config, users, salaries, products, integrations (admin only)
├── about.html              # About / info page
├── 404.html                # Not found page
├── offline.html            # Offline fallback shown by the service worker
├── statement.html          # Public read-only credit statement (link token, no login)
├── assets/                 # BPCL logo, landing images
├── CNAME                   # GitHub Pages custom domain
├── sw.js                   # Service worker (PWA / offline caching)
└── README.md               # Project overview and doc links
```

### 3.2 Styles

```
css/
├── fonts.css                # Self-hosted @font-face (DM Sans, Source Serif 4, Caveat)
├── app-sidebar.css          # Layer 1–2 nav (injected by js/appNav.js)
├── tokens.css               # Colour, type scale, spacing, radius, shadow tokens + breakpoint list
├── reset.css                # Element defaults, app shell background
├── components.css           # Topbar, filters, forms, buttons, tables, dialogs, loaders
├── utilities.css            # .hidden, .text-sm, … (loaded last of the shared set)
├── app-layout.css           # Page shell: app-layout / section nav / panels
├── app-notifications.css    # Topbar notifications popup
├── app-core.css             # Shared components (panel-head, fuel badges, toasts, …)
├── app-{route}.css          # Per-page styles (dashboard, dsr, credit, reports, …)
├── login.css                # Login page
├── landing.css              # Public landing (index.html)
└── *-print.css              # Print layouts (invoice, salary slip, reports, …)
```

```
_partials/
├── app-pages.json           # Source of truth for each app page’s CSS/JS
├── app-head.njk             # Shared <head> (expanded at build)
├── base-css.njk             # Shared stylesheet <link>s (also used by login, landing, 404)
└── app-topbar.njk           # Shared topbar (expanded at build)
```

**Style rules:** stylesheets load as separate `<link>` tags (no `@import` chains except inside print CSS, which `js/printUtils.js` inlines). Use tokens from `css/tokens.css` for every colour and font size; `npm run lint:css` (also in PR checks) fails when a file gains a hardcoded colour versus `scripts/css-color-baseline.json`. After removing colours, run `node scripts/check-css-colors.mjs --update` to lower the baseline. Breakpoints are 480px, 768px, 960px and 1200px (`max-width: N` / `min-width: N+1`). Print CSS keeps its own tokens because it renders without `tokens.css`.

**Shared UI pieces** (all in `css/components.css`):
- **Badges:** `<span class="badge badge--success">`. Variants: `neutral`, `primary`, `info`, `success`, `warning`, `danger`, `accent`, `brand`, `petrol`, `diesel`. Add `badge--sm` for a small uppercase label and `badge--square` for tight corners. Keep a page class only for position and margins.
- **Page dialogs:** `<dialog class="app-modal app-modal-shell">` > `.app-modal-backdrop` + `.card.app-modal-panel` > `.app-modal-head` (h2 + `.app-modal-close`). Open and close with `AppDialog.show/hide`. Page CSS sets only the panel width. `app-modal-shell--floating` keeps the card floating on phones instead of a bottom sheet. Confirm and prompt dialogs use `AppDialog.confirm/prompt` (`.app-dialog`).
- **Buttons:** a plain `<button>` is primary. Modifiers follow `button-<variant>`: `button-primary`, `button-secondary`, `button-delete`, `button-small`, `button-icon`. Page-specific looks use `<scope>-button-<variant>`, e.g. `topbar-button-icon`. Classes like `shift-save-btn` are JS and layout hooks, not styles.

**Dark mode:** `js/theme.js` (loaded in `<head>`) sets `data-theme` on `<html>` from the saved choice (Light / Dark / Auto in the account menu, default Auto = system setting). The dark palette is `:root[data-theme="dark"]` in `css/tokens.css`, screen only, so print stays light. Paper previews (letterhead, ID card, report sheets) and the landing page keep the light palette. Colours set from JS (charts) read tokens with `getComputedStyle` and redraw on the `bpf:themechange` event.

**Page convention:** Authenticated HTML keeps unique body markup only. Chrome is:

```html
<head>
  <!-- @partial app-head -->
</head>
<body class="{page}-page">
  <!-- @partial app-topbar title="Dashboard" -->
  <main class="app-layout settings-layout">
  …
  <!-- @partial app-footer -->
```

`npm run dev` / CI run `scripts/build-html.mjs`, which fills head + topbar + footer (copyright year set at build) from `_partials/app-pages.json`. To add a page: create the HTML body, add an entry to `app-pages.json`, and add a link in `js/appNav.js` (`NAV_GROUPS`).

`settings-*` class names are legacy aliases of `app-layout` / `app-sections` / `app-panel`. New markup may use either; both are styled.

### 3.3 Scripts

```
js/
├── env.js              # Runtime config — gitignored; generated in CI
├── env.example.js      # Template for local env.js
├── vendor/
│   ├── supabase.min.js           # Full client (app pages)
│   └── supabase-login.min.js     # Auth-only bundle (login.html)
├── appConfig.js        # Default pump settings, GST slabs, branding constants
├── supabase.js         # Supabase client from window.__APP_CONFIG__
├── supabaseLoginClient.js # Minimal auth client source for login.html (bundled → vendor/supabase-login.min.js)
├── topbarHelp.js       # Topbar "?" help popover (PAGE_HELP copy per page)
├── topbarProfile.js    # Topbar avatar and profile menu
├── auth.js             # Session guard, role, check_page_access, nav
├── frameGuard.js       # Frame-busting guard (loaded first on every page)
├── appNav.js           # Dev fallback: inject nav when HTML partials not built
├── roleBootstrap.js    # Early role visibility from cache (FOUC prevention)
├── pumpSettings.js     # Load/cache pump_settings.config
├── utils.js            # Shared utilities (formatting, debounce, DSR/fuel stock helpers, …)
├── dateControls.js     # Date / month steppers and month-year selects (pages that use them)
├── pagers.js           # Load-more and windowed table pagers (list pages)
├── fuelPnl.js          # Buying rates, fuel margin, P&L summary (dashboard, analysis, reports only)
├── dsrQueries.js       # Shared DSR fetch/select helpers; receipt-history split
├── dsrSummary.js       # DSR summary section (lazy-loaded from dsr.js)
├── dsrSections.js      # DSR summary section ids and copy
├── dsrFuelNav.js       # Fuel sidebar labels (MS/HSD + tank capacity)
├── errorHandler.js     # Centralized error reporting
├── appDialog.js        # Shared confirm, prompt, and form <dialog>
├── pwa.js              # Service worker registration, install / update popup, offline bar
├── cache.js            # AppCache (role, reports, settings, …)
├── dateRangeFilter.js  # Shared date-range UI for reports/dashboard
├── pageSections.js     # Settings-style section tabs
├── notifications.js    # Header notification inbox (same feed as Dashboard)
├── quickAdd.js         # Phone "+" sheet: credit sale or expense for today (add_credit_entry / add_expense)
├── printUtils.js       # Shared hidden-iframe print pipeline (invoice, reports, slips, ID card, letters)
├── driveFiles.js       # Client for the drive-files edge function
├── taskUtils.js        # Shared Tasks helpers (reminders.js + dashboard.js)
├── purchaseTaxUtils.js # Fuel purchase VAT/LST helpers for reports
├── buyingPriceEntry.js # Admin receipt-day ₹/KL entry (Meter reading → Purchase cost)
├── landing.js          # Landing page
├── dashboard.js        # Dashboard snapshot, lazy DSR/Net profit sections, alerts
├── dashboardStock.js   # Pure dashboard stock/sales merge helpers (tests/dashboardStock.test.mjs)
├── dsr.js              # DSR listing / stock summary page
├── dsrSalesBreakdown.js # DSR sales detail by pump / shift / salesman
├── dsrStockControl.js  # DSR stock variance, tanker decantation
├── statementCsv.js     # Bank / UPI statement CSV parsing (pure; tests/statementCsv.test.mjs)
├── attendantShort.js   # Short / excess per attendant (salary + staff pages)
├── meterReading.js     # Meter reading form (MS/HSD upserts) + Purchase cost
├── meterShiftReading.js # Shift register: nozzles, staff, cash (Meter reading)
├── dsrLegacyRedirect.js # dsr.html#meter → meter-reading.html
├── credit.js           # Credit list view, lazy tab modules
├── creditOverview.js   # Credit overview tab (lazy)
├── creditRecord.js     # Credit record tab (lazy)
├── creditCustomer.js   # Customer detail view (lazy)
├── creditCustomerDetail.js # Shared customer credit helpers
├── expenses.js         # Expenses
├── reminders.js        # Station tasks (dated reminders + undated todos)
├── dayClosingState.js  # Shared day-closing page state (loaded before the other day-closing files)
├── day-closing.js      # Day closing: load, form, save
├── dayClosingDetails.js # Breakdown detail panels
├── dayClosingCertify.js # Admin certify / uncertify
├── dayClosingPrint.js  # Day-closing print
├── nightCashRegister.js # Night cash collection register
├── shiftStaffLedger.js # Shift staff ledger: credit/expense rows from staff collections
├── e20Register.js      # E-20 testing register
├── billing.js          # Sales invoices → save_invoice RPC
├── invoices.js         # Supplier invoice documents → edge function
├── attendance.js       # Attendance batch save
├── salary.js           # Salary payments, pay-period tracking, expense linkage
├── payrollRules.js     # Leave allowance, loss of pay, over-duty pay
├── staff.js            # Employee roster CRUD, photo upload, ID card (admin)
├── staffEmployees.js   # Cached employee loader (admin table vs supervisor RPCs)
├── letterhead.js       # Letter desk
├── analysis.js         # BI dashboard: KPIs, charts, insights (admin)
├── reports.js          # Report catalog, data load, and print (admin)
├── reportsGst.js       # GST sales and purchase reports
├── reportsGstr1.js     # GSTR-1 register, CSV, and JSON
├── reportsGstr3b.js    # GSTR-3B summary and JSON
├── reportsPl.js        # Trading account and profit & loss
├── reportsSales.js     # Tank DSR, fuel income, pump / shift / salesman
├── queryPages.js       # Page PostgREST reads past the 1000-row cap
├── creditCustomerSearch.js # Credit-customer autocomplete (limited search)
├── dayClosingMath.js   # Day-closing short and shift-credit formulas
└── settings.js         # pump_settings, users, salaries, products, integrations (admin)
```

**Convention:** Each feature page has a corresponding script (e.g. `meter-reading.html` → `js/meterReading.js`, `dsr.html` → `js/dsr.js`). Shared behaviour lives in `auth.js`, `utils.js`, `dsrQueries.js`, `errorHandler.js`, `appDialog.js`, `cache.js`, `pageSections.js`. **Do not copy `<head>` or script lists between HTML files** — add CSS/JS to `_partials/app-pages.json` instead. `npm run lint:js` also runs `scripts/check-page-globals.mjs`, which fails when a page loads a script whose `/* global */` names no script on that page defines.

### 3.4 Navigation (authenticated pages)

Three layers, all role-aware (`js/auth.js` → `applyRoleVisibility()`). Links marked `data-role="admin-only"` are hidden for supervisors; empty groups are removed.

| Layer | Where | Source |
|-------|--------|--------|
| **1** Groups | Sidebar | `js/appNav.js` → `NAV_GROUPS` |
| **2** Pages | Sidebar | same |
| **3** Sections | In-page nav / sections drawer | each HTML page + `js/pageSections.js` |

| Group | Pages | Supervisor | Admin |
|-------|-------|------------|-------|
| **Operations** | Dashboard, Meter reading, DSR, E-20 testing, Tasks | ✓ | ✓ |
| **Finance** | Credit, Expenses, Day closing, Billing | ✓ | ✓ |
| **HR** | Attendance, Salary, Staff, Document vault, Letter desk | ✓ (Staff hidden unless permitted) | ✓ |
| **Admin** | Analysis, Reports, Settings | ✗ | ✓ |

Legacy URLs `credit-customer.html` and `credit-overdue.html` redirect into `credit.html` with query/hash preserved.

---

### 3.5 Backend (Supabase)

```
supabase/
├── schema.sql     # Greenfield snapshot; must match migrations (scripts/check-schema-drift.sh); types/db.d.ts is generated from it
├── tests/         # pgTAP: day closing, certified lock, request ids, RLS (scripts/test-db.sh)
├── migrations/    # Incremental migrations — the source of truth (apply in filename order)
│   ├── 20250129*_dsr_*.sql
│   ├── 202502*_credit_*.sql
│   ├── 20250526*_split_dsr_petrol_diesel.sql
│   ├── 20250526*_billing_system.sql
│   ├── 20250527*_pump_settings.sql
│   ├── 20260528100000_employee_personal_details.sql
│   ├── 20260619100000_security_loophole_mitigation.sql
│   └── …
└── functions/
    ├── get-reports-data/     # Edge: batched reports page data
    ├── get-pl-data/          # Edge: batched P&L (DSR + expenses + lube)
    ├── invoice-documents/    # Edge: vault documents ↔ Google Drive
    ├── drive-files/          # Edge: print-style sales/letter PDFs + staff files ↔ Google Drive
    ├── credit-statement/     # Edge: public read-only statement for a link token (service role)
    ├── weekly-credit-sms/    # Edge: weekly balance SMS via Android SMS Gate (cron secret)
    └── _shared/        # googleDrive.ts (OAuth / service-account auth), archivePdf.ts, logoPng.ts
```

## 4. System diagram

```
┌─────────────────────────────────────────────────────────────────────────┐
│                           Browser (User)                                  │
└─────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  Frontend (Static)                                                        │
│  • HTML pages (landing, dashboard, dsr, credit, billing, reports, …)      │
│  • js/env.js → window.__APP_CONFIG__ (Supabase URL, anon key)             │
│  • js/supabase.js (client + SW register), js/auth.js, js/*.js per page   │
│  • sw.js — static cache only; AppCache in js/cache.js (localStorage)      │
│  • css/tokens|reset|components|utilities.css, app-core.css + route CSS  │
└─────────────────────────────────────────────────────────────────────────┘
                                    │
                                    │  Supabase JS client (anon key)
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  Supabase                                                                 │
│  ┌─────────────────┐  ┌─────────────────┐  ┌─────────────────────────┐  │
│  │  Auth           │  │  PostgreSQL     │  │  Edge Functions (opt)   │  │
│  │  Email/Password  │  │  Tables + RLS   │  │  get-reports-data,      │  │
│  │  JWT → role     │  │  RPCs, Triggers │  │  get-pl-data,           │  │
│  │                 │  │                 │  │  invoice-documents      │  │
│  └─────────────────┘  └─────────────────┘  └─────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  Deployment                                                               │
│  GitHub Actions → js/env.js from secrets → GitHub Pages (prod / staging)   │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 5. Frontend (runtime)

### 5.1 Entry and config

- **Entry:** Public users open `index.html` (landing); operators use `login.html` → Supabase Auth → `dashboard.html`. Legacy bookmarks (`credit-customer.html`, `credit-overdue.html`) redirect into `credit.html` with hash/query preserved.
- **Config:** `js/env.js` exposes `window.__APP_CONFIG__` (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `APP_ENV`). In CI this file is generated from GitHub environment secrets; locally it is created from `env.example.js`. Station defaults and GST slabs live in `js/appConfig.js`; live values are merged from `pump_settings` via `js/pumpSettings.js`.
- **Supabase client:** `js/supabase.js` creates the client and exposes `clearAllCaches` / `clearApiCaches` helpers that coordinate `AppCache` and the service worker. SW registration is handled by `js/pwa.js`.

### 5.2 Authentication and session

- **Auth:** `js/auth.js` handles session guard, role resolution from `public.users` (never from JWT metadata), redirect to login when unauthenticated, and role-based nav.
- **`requireAuth({ pageName })`** calls RPC `get_page_session`, which returns the role, profile and the `check_page_access` verdict in one round trip. An allowed result is cached for 60 s per user and page (`AppCache` type `page_session`). When the server cannot be reached, a cached result up to 12 h old opens the page so it can be viewed offline; writes still need the network. Until the migration is applied, it falls back to the role lookup plus `check_page_access`.
- **Form drafts:** money and register forms (billing, attendance, letterhead, meter reading, expenses, credit sale and payment, salary payment, day closing, E-20) keep typed input in `localStorage` through `bindUnsavedDraft` (`js/utils.js`) and restore it on the next visit. The update banner's Reload calls `saveDraftsForReload()` first, so an app update does not lose typed input.
- **Unprovisioned users** (Auth account without `public.users` row) are redirected to `login.html?error=unprovisioned`.
- **Forgot password:** Login page uses Supabase `resetPasswordForEmail`.
- **Profile avatar:** Topbar user menu supports upload/remove of operator photo (JPG/PNG/WebP up to 10 MB, resized in the browser to a 256 px square WebP before upload; signed link cached per tab until near expiry) → Storage bucket `user-avatars`, RPC `update_my_avatar`, column `users.avatar_url`.
- **Topbar UX:** BPCL logo lockup, centered page subtitle, collapsible mobile nav with accordion groups.

### 5.3 Feature pages (summary)

| Page | Script | Primary purpose |
|------|--------|-----------------|
| `dashboard.html` | `dashboard.js` | Snapshot (always loaded); DSR summary + Net profit glance loaded lazily per section |
| `meter-reading.html` | `meterReading.js`, `meterShiftReading.js` | Daily MS/HSD entry; shift+staff meters with daily sync; Purchase cost |
| `dsr.html` | `dsr.js`, `dsrSummary.js`, `dsrSalesBreakdown.js`, `dsrStockControl.js` | Period DSR register (Period summary/MS/HSD) + sales detail by pump / shift / salesman; stock variance, tanker decantation |
| `sales-daily.html` | — | Legacy redirect to `dsr.html` |
| `credit.html` | `credit.js` | Ledger; overview/record/customer modules lazy-loaded |
| `expenses.html` | `expenses.js` | Daily expenses by category |
| `day-closing.html` | `day-closing.js` | Close day + admin certify + register; admin overwrite/delete |
| `billing.html` | `billing.js` | Outward lube invoices via `save_invoice` |
| `invoices.html` | `invoices.js` | Supplier invoice documents → Google Drive edge function |
| `attendance.html` | `attendance.js` | Batch attendance via `save_employee_attendance_batch` |
| `salary.html` | `salary.js` | Pay-period tracking, installments, slips, linked expenses |
| `staff.html` | `staff.js` | Employee roster, photo, ID card print (admin only) |
| `analysis.html` | `analysis.js` | BI: KPIs, daily series, Chart.js charts, insights (admin) |
| `reports.html` | `reports.js` plus `reportsGst.js`, `reportsGstr1.js`, `reportsGstr3b.js`, `reportsPl.js`, `reportsSales.js` | Printable DSR, GST, GSTR, trading account, P&amp;L (admin) |
| `settings.html` | `settings.js` | Station, billing, pumps, users, salaries, shifts, alerts, categories, integrations |

**Invoice documents:** Supplier/purchase invoice files upload to Google Drive via edge function `invoice-documents`; metadata in `invoice_documents`. Created **billing invoices**, **letters**, **staff photos**, and **Aadhaar cards** use `drive-files`. Setup: [Invoice documents guide](INVOICE_DOCUMENTS.md).

**Dashboard sections** (side nav via `pageSections.js`): `snapshot` (all roles, loads on init), `dsr` summary (loaded when section opened), `pl` (**admin only** — loaded when section opened via `get-pl-data` edge function with client fallback), `notifications` (alerts). Aside rail **At a glance** shows MS/HSD selling rates and animated tank fill % from `pump_settings.config.pumps` capacities.

**Analysis sections:** `setup` (date range), `metrics` (KPI cards), `charts` (sales, profit, fuel/revenue mix via Chart.js CDN), `insights` (text summaries). Printable P&amp;L is on **Reports** (`pl` report) and dashboard **P&amp;L** section — Analysis is a broader BI view.

### 5.4 Caching and offline (PWA)

- **`manifest.json`:** Installable web app (`standalone`), `start_url` → dashboard, shortcuts (Dashboard / DSR / Meters), `launch_handler` focuses an existing window on desktop.
- **`scripts/stamp-assets.mjs` (build time only):** Rewrites every local JS/CSS reference in the deploy output (HTML `src`/`href`, CSS `@import`, JS string literals like `"css/invoice-print.css"`) to `?v=<content hash>`, and generates `sw.js` `CACHE_VERSION` + `STATIC_ASSET_PATHS`. Source files never carry `?v=`; nothing is bumped by hand.
- **`sw.js`:** Lean app-shell precache + runtime LRU caches. Strategies:
  - HTML navigations: **network-first**; a cached copy is served only when the network fails, never because it is slow, so a new build is not hidden behind the previous one. `offline.html` when offline with nothing cached
  - Install precaches with `cache: "reload"` so it bypasses the browser HTTP cache (GitHub Pages `max-age=600`)
  - Static JS/CSS/fonts/images: **stale-while-revalidate** (exact URL match so `?v=` busting works)
  - Supabase REST / Edge Functions: **network-only** (ops data must never be SW-cached)
  - Updates: branded reload popup as soon as a new build is waiting, including on a tab left open. Reload applies it. Only the tab that asked is reloaded; other open tabs get the same popup so an in-progress entry is not wiped
  - Navigation Preload enabled when the browser supports it
- **`js/pwa.js`:** Registers the SW (`updateViaCache: "none"`), install prompt, update popup, offline bar, throttled `bpf:app-resume` (cache invalidation on reconnect/resume is centralized in `js/utils.js` → `onAppResumeEvent`)
- **`js/cache.js` (`AppCache`):** Short-lived API snapshots in `localStorage` with stale-while-revalidate, in-flight dedup, cross-tab invalidation (`BroadcastChannel` + `storage`), local `bpf:cache-invalidate` events, and `invalidateOperational()` for live data
- **`js/utils.js`:** `bindLiveRefresh()` wires a page handler to both `bpf:app-resume` and `bpf:cache-invalidate` (same-tab mutations and cross-tab edits)
- **`js/supabase.js`:** Exposes `clearAllCaches` / `clearApiCaches`. Logout calls `clearAllCaches`, which drops every `bpf_cache_` entry (including employee Aadhaar, PAN, phone, and address) and asks the service worker to clear its caches. `clearApiCaches` only drops live operational snapshots.
- Scope works for prod root and `/staging/`

---

## 6. Backend (Supabase)

### 6.1 Authentication

- **Provider:** Supabase Auth (email/password).
- **App roles:** Stored in `public.users` (`email`, `auth_user_id`, `role`, `display_name`). Role is resolved by matching `auth.uid()` to `users.auth_user_id`. Roles: `admin`, `supervisor`.

### 6.2 Database

- **Engine:** PostgreSQL (Supabase).
- **Schema:** Defined in `supabase/schema.sql`; changes are applied via migrations under `supabase/migrations/`.
- **Security:** RLS is enabled on all application tables. Policies use helper functions `get_user_role()`, `is_admin()`, `is_supervisor_or_admin()`, and `require_staff_access()` (security definer). Only users provisioned in `public.users` (admin or supervisor) can read or write operational data.
- **Audit:** Audit triggers on sensitive tables write to `audit_log` (table_name, record_id, action, old_data, new_data, performed_by, performed_at). Only admins can read `audit_log`. UPDATE rows hold only the changed columns. Production deletes rows older than 6 months in a weekly job. Staging sets `runtime_flags.audit = off`, so the trigger writes nothing and sync leaves `audit_log` empty. Cache-only refreshes of `meter_shift_cash.credit_amount` / `expense_amount` are not audited.

### 6.3 Key server-side constructs

- **DSR storage:** Physical tables `dsr_petrol` and `dsr_diesel`; views `dsr` (union) and `dsr_stock` (computed reconciliation); RPC `get_dsr_stock_range(start, end)`.
- **Page access:** `check_page_access(page)` — see [Flows §1](FLOWS.md#1-authentication-and-role-based-access) for the full page list.
- **Staff / HR RPCs:** `list_employees_roster()` (no PII — attendance/salary pickers), `list_employees_salary()` (full HR fields for slips), `set_employee_photo(uuid, url)` (admin), `save_employee_attendance_batch(date, jsonb)`.
- **Operator profile:** `update_my_avatar(url)`, `my_avatar_storage_folder()` (path helper for Storage RLS).
- **Credit RPCs:** `add_credit_entry`, `record_credit_payment`, `batch_record_credit_settlements`, `get_credit_ledger_aggregated`, `get_open_credit_as_of`, `get_outstanding_credit_list_as_of`, `get_customer_credit_detail_as_of`, `delete_credit_entry` (admin), `delete_credit_payment` (admin).
- **Day closing RPCs:** `get_day_closing_breakdown(date)` (returns `already_saved`, `can_overwrite`, `certified`, `can_certify`), `save_day_closing(...)` (rejects certified rows), `set_day_closing_certified(date, boolean)` (admin certify/revoke), `compute_day_closing_components(date)`, `delete_day_closing(uuid)` (admin — latest uncertified date only), `recascade_day_closing_short_from(date)` (internal; skips later certified days).
- **Billing:** `generate_invoice_number()` (provisioned staff only), `save_invoice(...)` — atomic header + line items; `invoice_items` client mutations denied by RLS.
- **DSR admin:** `update_dsr_buying_price(uuid, value)` — pre-VAT cost per litre for P&amp;L.
- **User management:** `upsert_staff(...)`, `delete_staff(email)` — admin staff provisioning with bootstrap rules.
- **Audit:** Triggers on users, dsr_petrol, dsr_diesel, meter_shift_readings, meter_shift_cash (not cache-only credit/expense refreshes), expenses, credit_customers, credit_entries, employees, salary_payments, salary_lop_exclusions, employee_attendance, credit_payments, day_closing, invoices → `audit_log`.

### 6.4 Supabase Storage buckets

| Bucket | Purpose | Upload policy |
|--------|---------|---------------|
| `user-avatars` | Operator profile photos (`users.avatar_url`) | Authenticated user writes to own folder (`my_avatar_storage_folder()`) |
| `staff-photos` | Legacy employee ID photos (`employees.photo_url`) | New uploads go to Google Drive via `drive-files`; old files may remain |

Bucket policies are created in migrations `20260528300000_user_avatar.sql` and `20260528500000_employee_photo.sql`.

### 6.5 Edge functions

| Function | Purpose | Deploy |
|----------|---------|--------|
| `get-reports-data` | Batched reports page payload | GitHub Actions or Supabase CLI |
| `get-pl-data` | Batched P&amp;L (DSR + receipt history, expenses, lube sales) | GitHub Actions or Supabase CLI |
| `invoice-documents` | Supplier invoice upload/download/delete/status ↔ Google Drive | GitHub Actions or Supabase CLI |
| `drive-files` | Print-style sales/letter PDFs + staff photo/Aadhaar ↔ Google Drive | GitHub Actions or Supabase CLI |
| `credit-statement` | Public (anon key) read-only customer statement for a `statement.html#t=` token; calls `get_credit_statement_by_token` as service role | GitHub Actions or Supabase CLI |
| `weekly-credit-sms` | Mon/Wed/Fri 9 am IST (`.github/workflows/weekly-credit-sms.yml`, `x-cron-secret`): SMS with balance + new statement link to customers who owe, at most 20 a run (`MAX_SMS_PER_RUN`), least-recently-texted first so the rest go on the next run, through an Android phone running SMS Gate. Wording from `_shared/creditMessage.js`, the same as the in-app SMS icon | GitHub Actions or Supabase CLI |

Deploy workflow: `.github/workflows/deploy-supabase-functions.yml`, when `supabase/functions/**` changes on `main` or `staging`. Each environment needs `SUPABASE_ACCESS_TOKEN` ([Account → Tokens](https://supabase.com/dashboard/account/tokens)) and `SUPABASE_PROJECT_REF` (Project Settings → General). It deploys every folder under `supabase/functions/` that has an `index.ts`, except `_shared`. Google secrets for `invoice-documents` and `drive-files` live in Supabase → **Edge Functions → Secrets**, not in GitHub — [SECRETS.md](SECRETS.md#c-supabase-edge-function-secrets).

The client falls back to direct queries if a read function is missing. Deploy the function before or with the frontend that calls it.

```bash
supabase login
supabase functions deploy get-reports-data --project-ref YOUR_PROJECT_REF
supabase functions deploy get-pl-data --project-ref YOUR_PROJECT_REF
supabase functions deploy invoice-documents --project-ref YOUR_PROJECT_REF
supabase functions deploy drive-files --project-ref YOUR_PROJECT_REF
```

Repeat for staging and prod. After the batch credit migration, confirm `batch_record_credit_settlements` with `scripts/verify-batch-rpc.sql` in the SQL Editor.

Full RPC and table reference: [Data Tables](DATA_TABLES.md).

---

## 7. Security model

- **Enforcement:** RLS and security-definer RPC guards are the primary authorization layer. Client-side checks only affect the UI.
- **Provisioned staff:** A user must exist in both Supabase Auth **and** `public.users` with role `admin` or `supervisor`. `get_user_role()` matches `users.auth_user_id` to `auth.uid()`. A signed-in user without that link gets `is_admin()` / `is_supervisor_or_admin()` = false, and `require_staff_access()` rejects them. A session with no login (restore, SQL editor) is unchanged.
- **Public sign-up:** Turn off **Allow new users to sign up** in the Supabase dashboard (prod and staging). The browser cannot change that setting. Settings saves a role only after the Auth user already exists.
- **Browser policy:** Pages send a Content-Security-Policy (`_partials/app-head.njk` and the standalone HTML files). Scripts are same-origin (`script-src 'self'`; Chart.js is vendored in `js/vendor/`). Styles are `style-src 'self'` with no `'unsafe-inline'`: no `style="…"` attributes in HTML or template strings, no `<style>` elements, no `setAttribute("style", …)` — use a class in a CSS file. CSSOM writes (`el.style.x = …`) and constructed stylesheets are allowed, so `js/printUtils.js` applies print CSS to the print iframe (and, on mobile, the in-page print host) with `adoptedStyleSheets`, and `js/driveFiles.js` does the same for the document preview tab (`about:blank` windows and iframes inherit this page's CSP). The service worker's synthetic offline response uses `default-src 'none'` and is unstyled.
- **Logout:** Signs out with `scope: "local"` (the device session is removed even when the revoke request fails, so the PWA cannot sign straight back in), removes every `sb-*-auth-token` key, and clears every `bpf_cache_` entry, including employee Aadhaar, PAN, phone, and address (`clearAllCaches`).
- **App lock (`js/appLock.js`, `css/app-lock.css`):** Optional, per device, set up from the account menu. After a password sign-in, the app unlocks with Face ID / fingerprint (a WebAuthn platform passkey checked for user verification) or a 4–6 digit MPIN (PBKDF2-SHA-256 hash in `localStorage`). It locks on a cold start of the app and after the chosen time in the background. Five wrong MPINs sign out fully. It is a screen lock, not server-side security: the Supabase session stays in `localStorage`, and RLS is unchanged. It loads in `<head>` (`earlyJs`) so a locked page never paints. Config keys are scoped by deploy path, because prod and `/staging/` share one origin.
- **Roles:**

| Capability | Admin | Supervisor |
|------------|-------|------------|
| Operations + Finance pages (Meter reading, DSR, credit, expenses, day closing, billing, invoices) | ✓ | ✓ |
| Attendance + salary recording | ✓ | ✓ |
| Staff roster / ID cards (`staff.html`) | ✓ | ✗ |
| Settings, Analysis, Reports | ✓ | ✗ |
| Dashboard Net profit glance | ✓ | ✗ |
| Meter reading → Purchase cost (buying price entry) | ✓ | ✗ |
| Product catalog edit (Settings → Billing) | ✓ | ✗ (can bill using existing products) |
| Employee master mutations (`employees` table) | ✓ | ✗ (reads via `list_employees_*` RPCs) |
| Day closing overwrite after save | ✓ until certified | ✓ until certified or night cash collected |
| Day closing certify / acknowledge | ✓ (locks everyone until revoke) | ✗ (view status only) |
| Night-cash collection (register pickup) | ✓ | ✗ (view only); admins may still edit linked closings unless certified |
| Delete latest day closing | ✓ if not certified and not collected | ✗ |
| Delete credit entries / payments | ✓ | ✗ |
| Delete supplier invoice documents | ✓ | ✗ |
| Delete salary payments | ✓ | ✗ |

- **Default policy pattern (operational tables):** SELECT for provisioned staff; INSERT with `is_supervisor_or_admin()` and `created_by = auth.uid()`; UPDATE for provisioned staff on own row or admin; DELETE admin only. Admin-only tables (e.g. `expense_categories`, `products`, `employees`) and exceptions are documented in [Data Tables](DATA_TABLES.md).
- **Admin bootstrap:** When no admin exists, the first user may self-provision via `upsert_staff` or the matching RLS INSERT — only their own JWT email, role must be `admin`. Prevents arbitrary email escalation before an admin is established.
- **Admin delete pattern:** `js/utils.js` → `AdminDelete` shows destructive actions only for admins (credit entries, day closing register, salary payments, etc.).
- **Shared client helpers:** `js/utils.js` exposes `formatNumericDate`, `formatNumberPlain`, `sumByProduct`, and `resolveDayFuelStock` for consistent report/dashboard formatting and fuel-stock resolution (prefer `dsr_stock.dip_stock` when present, else meter `stock`). Buying-rate and profit helpers (`createBuyingRateContext`, `computeFuelRowMargin`, `computeProfitLossSummary`, testing-expense split) are in `js/fuelPnl.js`, which only dashboard, analysis and reports load; add it to a page's `beforeAuth` in `_partials/app-pages.json` before using them.

---

## 8. Deployment

- **Hosting:** GitHub Pages (custom domain via `CNAME`).
- **Environments:** `main` → site root. `staging` → `/staging/`.
- **CI:** `.github/workflows/deploy-pages.yml` builds env, the vendor bundle, HTML partials, and minified assets, then pushes `gh-pages`. The release order is [OPERATIONS.md](OPERATIONS.md).
