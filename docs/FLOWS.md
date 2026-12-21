# Flows

How a feature writes data, and in what order a normal day is entered. The table and column reference is [DATA_TABLES.md](DATA_TABLES.md).

### Flow overview

| Flow | Section | Key pages / data |
|------|---------|-------------------|
| Auth & roles | §1 | login → users (role) → dashboard; profile avatar; `check_page_access` |
| Dashboard | §1b | snapshot, DSR summary, admin P&amp;L, alerts, tank visuals |
| Daily operations | §2 | meter-reading → credit → expenses → day-closing (+ night-cash collection) |
| Credit ledger | §3 | credit_customers (amount_due + prepaid_balance), entries, payments |
| DSR & stock | §4 | dsr_petrol, dsr_diesel, dsr_stock view |
| Billing | §5 | products, invoices, save_invoice, Google Drive archive |
| Invoice documents | §5b | invoice_documents, invoice-documents edge function, Google Drive |
| Letter desk | §5c | letterhead_letters, drive-files, Google Drive |
| Reports | §6 | reports.html (admin); DSR, GST, trading/P&amp;L catalog |
| Analysis | §6b | analysis.html (admin); KPIs, charts, insights |
| HR | §7 | staff.html, employees, attendance, salary, Google Drive staff files |
| Admin & config | §8 | pump_settings, settings, audit_log, client_errors |

---

## 1. Authentication and role-based access

```
User opens app (index.html / login.html)
    → Enters email + password (or uses Forgot password → reset email)
    → Supabase Auth signs in
    → auth.js: fetch role from public.users where auth_user_id = the login id — NOT from the email claim or JWT metadata
    → If no public.users row: role unset → login.html?error=unprovisioned
    → Role cached (AppCache), stored in session
    → Redirect: admin/supervisor → dashboard.html
    → requireAuth({ pageName }) on protected pages → get_page_session RPC (role + check_page_access in one call)
    → Navigation: applyRoleVisibility() — admin sees Staff, Analysis, Reports, Settings
    → Topbar user menu: profile avatar upload (user-avatars bucket), logout
```

**Important:** All data access is enforced by RLS and security-definer RPC guards in the database. A user must exist in both Auth and `public.users`. Hiding links and `check_page_access` are for UX and defense-in-depth. Supervisors can read DSR, expenses, invoices, and credit because those pages are their job. Analysis and Reports stay off their menu. `buying_price_per_litre` is not granted to the browser role; only an admin sees it, through `dsr_cost`.

### `check_page_access` page identifiers

| `pageName` | Allowed roles |
|------------|---------------|
| `settings`, `staff`, `analysis`, `reports` | admin |
| `dashboard`, `dsr`, `day-closing`, `expenses`, `credit`, `credit-overdue`, `sales-daily`, `attendance`, `salary`, `billing`, `invoices`, `letterhead`, `reminders` | admin or supervisor |

`meter-reading.html` uses page name `dsr` for `check_page_access`. Legacy page name `credit-overdue` remains for bookmark compatibility; the UI lives on `credit.html#outstanding`.

---

## 1b. Dashboard flow

```
Open dashboard.html
    → requireAuth({ pageName: 'dashboard' })
    → Snapshot date picker (default: today)
    → Section nav (pageSections.js hash routing):

    snapshot (all roles)
        → Total sale L/₹, MS/HSD split, open credit (get_open_credit_as_of)
        → Links to Meter reading / DSR listing

    dsr (all roles)
        → Date range filter
        → Net sale, stock, variation per product (get_dsr_stock_range + mergeDsrStock)
        → Day summary: expenses, credit entries, net cash

    pl (admin only — hidden for supervisor)
        → Net profit range filter (quick glance)
        → Links to Analysis / Reports P&L and Meter reading → Purchase cost

    notifications (all roles)
        → Tasks due today / overdue + high-priority undated todos (Done / +3 days / More… / Call)
        → On login: landing popup for actionable tasks (once per session) + strip on Daily Snapshot
        → One-tap +3 days defers follow-up; More… offers quick choices (+ custom date)
        → Duplicate open credit calls blocked at schedule time
        → Day-closing reminder (if enabled in alerts)
        → Low stock MS/HSD vs pump_settings thresholds
        → Smart alerts (each toggleable in Settings → Alerts): total high credit,
          individual high credit (expandable customer links), stale credit (expandable),
          high variation, cash shortage/surplus, uncollected night cash, missing meter/rate/dip,
          unpaid salary (admin), attendance after shift end,
          MTD expense ratio, receipt without invoice upload (Drive on)
        → Admin: missing buying-price banner → Meter reading → Purchase cost

    At a glance (aside rail)
        → MS/HSD selling rates (today's DSR or last known)
        → Animated tank meters (% of pump_settings.config.pumps tank capacity)
```

Meter reading also has an admin-only **Purchase cost** section (`#purchase-cost`) for pre-VAT ₹/KL entry (feeds P&L / GST purchase register).

---

## 2. Daily operations flow (typical day)

A typical daily sequence:

```
1. Meter reading (meter-reading.html)
   → save_dsr_meter_row(product, date, row, request_id?) upserts dsr_petrol or dsr_diesel (IST "today"; a supervisor cannot change a finished row or a locked day; rejected when that day is certified, including for admin)
   → Nozzle readings, total_sales, testing, dip/stock, receipts, rates
   → Optional: Shift register — staff per nozzle, shift meters, cash + phone pay, short (₹)
   → Supervisors may re-save a shift with updates until day closing is saved (then admin only)
   → Admin: if receipts > 0, enter pre-VAT ₹/KL under Purchase cost
   → dsr_stock view recalculates opening/closing/variation automatically
   → Optional: open dsr.html for listing / stock summary

2. Credit (credit.html)
   → Add credit sale → add_credit_entry(...) (locks the customer row; optional p_request_id; IST "today"; rejected when that day is certified)
   → Record payment → record_credit_payment(..., same_day_settlement?, request_id?) (locks the customer row; rejected when that day is certified)
   → Overpayment stored as prepaid_balance (net = amount_due − prepaid)

3. Expenses (expenses.html)
   → Add expenses for the day → add_expense(date, category, amount, description?, request_id?) (retry-safe; IST "today"; no salary; rejected when that day is certified)
   → Shift-register expenses go through add_shift_expense(...), not this form
   → On phones, the "+" button above the tab bar (js/quickAdd.js) books a credit sale or an expense for today with the same RPCs

4. Day closing (day-closing.html)
   → get_day_closing_breakdown(date) — live components or saved snapshot
   → night_cash / phone_pay are typed. Shift cash and Cash/UPI settlements are a hint, not a prefill
   → Review/adjust, then save_day_closing(...) → short_today, snapshot, closing_reference (DC-YYYY-NNNNN)
   → Table insert, update, and delete are denied. save_day_closing writes night cash and short; delete_day_closing is the only delete
   → short_today becomes next day’s short_previous
   → Supervisor: may edit day closing until certified or night cash is collected
   → After day closing is saved: supervisors cannot change that day’s shifts (admin can)
   → Admin: can_overwrite until certified (and after night cash collected, admin may still edit if not certified)
   → Admin: set_day_closing_certified(date, true) to acknowledge after save — locks the statement for everyone, including admin
   → After certify: figures are frozen; print statement shows certifier name/time
   → Admin: set_day_closing_certified(date, false) to revoke, then edit, then acknowledge again (new name + timestamp)
   → Admin register tab: delete_day_closing (latest uncertified date only; collected or certified rows cannot be deleted)

5. Night-cash collection (day-closing.html — collection UI)
   → get_night_cash_available / preview_night_cash_collection(from, to)
   → collect_night_cash(from, to, remarks?) → night_cash_collections row
   → Links day_closing.night_cash_collection_id for included dates
   → After collection: supervisors cannot edit those closings; admins may still edit unless the day is certified
```

**Data dependencies** (full formula: [DAY_CLOSING.md](DAY_CLOSING.md)):

- **Total sale:** Gross litres × rate (testing included), from the latest `dsr` row per product.
- **Collection:** `credit_payments` that day with `same_day_settlement = false` (all modes).
- **Credit today:** Open credit (entries minus same-day payments, floored at 0) plus legacy `credit_customers.amount_due` when that customer has no entries.
- **Expenses today:** Sum of `expenses.amount` for that date.
- **Short previous:** Previous `day_closing.short_today`.
- **Night cash / Phone pay:** Typed amounts. The hint is shift cash/phone pay plus Cash/UPI settlements.
- **Certified:** `day_closing.certified` set by `set_day_closing_certified` (admin acknowledgment after save). While certified, the statement, that day's expenses, credit sales, payments, and meter rows are frozen for everyone until revoke.
- **Night cash collected:** `day_closing.night_cash_collection_id` set by `collect_night_cash`.
---

## 3. Credit flow (ledger and settlement)

```
Create / identify customer
   → credit_customers
   → add_credit_entry(...) — locks the customer row, checks amount, IST date, and shift pairing; applies prepaid oldest-first; rejects a certified day
   → authenticated cannot insert or update credit_entries. Payment RPCs still update amount_settled. ledger_guard_certified_day still rejects a certified sale date.

Customer detail (credit.html#…)
   → Balance hero + period filter (this month, last 30 days, custom)
   → get_customer_credit_detail_as_of(name, date) for summary and line lists

Receive payment
   → record_credit_payment(customer_id, date, amount, note, payment_mode, same_day_settlement?, request_id?)
   → Locks the customer row, then LIFO allocation to credit_entries (newest open sale on or before the payment date); insert credit_payments
   → authenticated cannot insert or update credit_payments (same pattern as salary_payments)
   → Rejects a certified payment date
   → Overpayment increases prepaid_balance (sync RPC updates amount_due + prepaid)
   → Calls apply_credit_payment_to_day_closing (same-day Cash/UPI also adds to night cash / phone pay)

Batch settle (multiple customers)
   → batch_record_credit_settlements(...)

Admin corrections (admin only)
   → delete_credit_entry(id) — removes the sale and reallocates remaining payments
   → delete_credit_payment(id) — removes the payment and reallocates remaining payments LIFO
```

- **Net balance:** `amount_due − prepaid_balance`.
- **Ledger view:** `get_credit_ledger_aggregated()`.
- **Overdue / outstanding:** `get_outstanding_credit_list_as_of(date)` on `credit.html#outstanding`.
- **Customer detail:** In-page on `credit.html` (hash routes) — not a separate page. Legacy `credit-customer.html` redirects with query/hash preserved.
- **Legacy URL:** `credit-overdue.html` redirects to `credit.html#outstanding`.
- **Statement link:** customer view → **Share link**, or a WhatsApp/SMS contact icon (credit header, Tasks, dashboard, notifications) → `create_credit_statement_link` → `credit_statement_links`. The customer opens `statement.html#t=…`, which calls the `credit-statement` Edge Function (`get_credit_statement_by_token`, service role) and renders a letterhead statement with **Download PDF / Print**. Message wording (WhatsApp letter, short GSM-7 SMS) is in `supabase/functions/_shared/creditMessage.js`, shared with the weekly SMS job and mirrored in `js/taskUtils.js` (`tests/creditMessage.test.mjs` checks they match).
---

## 4. DSR and stock flow

- **Meter form** (`meter-reading.html` → `js/meterReading.js`) → `save_dsr_meter_row` → `dsr_petrol` or `dsr_diesel` (one row per date per product).
- **DSR listing** (`dsr.html` → `js/dsr.js`) → range views and stock summary.
- **Stock reconciliation** → read-only `dsr_stock` view (or `get_dsr_stock_range` for date ranges). Dip stock comes from the `stock` column on the meter row.
- **Union reads** → `dsr` view when code queries “all products”.
- **Legacy hashes** on `dsr.html` (`#meter`, `#petrol`, `#diesel`) redirect to `meter-reading.html`.
- **Stock control** (`dsr.html` → `js/dsrStockControl.js`):
  - `#stock-variance` → `get_stock_variance` (read; admin and supervisor). Grouped by tank (MS, then HSD) with a subtotal row each; the Tank filter shows one product. Rows over the tolerance are red; the dashboard tile reads the same RPC.
  - `#decantation` → insert / update `tanker_decantations` (admin and supervisor; supervisors blocked on locked days), delete (admin). The invoice quantity becomes that day's receipt in the variance.
- **Dashboard:** Snapshot date picker; **At a glance** rail shows MS/HSD rates and tank visuals using `pump_settings.config.reports.tanks` capacities.

Stock formulas and why petrol and diesel are separate tables: [DATA_TABLES.md → dsr_stock](DATA_TABLES.md#dsr_stock-view).
---

## 5. Billing flow (lube / accessories)

```
Product catalog (admin: Settings → Billing → Products)
   → products: name, HSN, unit, rate, gst_percent, is_active

Create invoice (billing.html)
   → Line items with GST slabs (from AppConfig.GST_SLABS)
   → save_invoice(date, type, party, …, items jsonb, request_id?)
   → Rejects non-positive quantity or rate, negative discount, and discount above subtotal
   → invoices + invoice_items; invoice_number from sequence + prefix in pump_settings.billing
   → Save returns immediately after the save overlay finishes (DB + Drive PDF)
      (Billing invoices / 2026 / invoice name)
   → Drive PDF uses the same letterhead, tax summary, and payment layout as print
      (css/invoice-print.css)

Reports
   → GST sales summary/detail reads invoices when billing.includeInGstReports is true
   → Fuel outward treated as nil-rated in GST reports
```

Supervisors can create invoices and view history; only admins manage the product catalog (RLS).

---

## 5b. Supplier invoice documents (invoices.html)

**Not the same as billing** — this flow stores **inward** supplier/purchase invoices (PDFs, scans), not outward sales memos.

```
Admin one-time setup (Settings → Integrations + Supabase secrets + edge function deploy)
   → See docs/INVOICE_DOCUMENTS.md for full steps

Upload (invoices.html → Upload tab)
   → multipart POST to edge function invoice-documents
   → file → Google Drive (purchase: Root/Purchase invoices/Year; other: Root/Other documents/Year/given name); metadata → invoice_documents

Library (invoices.html → Library tab)
   → period (this year by default) and type apply as soon as they change
   → counts per type load first; a group's rows load when that group is opened
   → groups (and purchase invoice days) start collapsed; the summary names the period
   → search asks Postgres for title, party, or file name
   → View opens the file in a popup on this page; Download and Delete (admin) use the edge function
```

**Roles:** Admin and supervisor can upload, list, view, download. **Delete** (Drive file + DB row) is **admin only**.

**Setup guide:** [Invoice documents](INVOICE_DOCUMENTS.md).

---

## 5c. Letter desk (letterhead.html)

```
Compose (letterhead.html)
   → Save / Print letter / Download Word writes letterhead_letters first
   → The page then calls drive-files to store the PDF in Google Drive
      (Letters, with no year folder). A deferred trigger queues the same archive if the
      browser closes after the save.
   → After the PDF is stored, the letter body is cleared
   → Drive PDF uses the same station letterhead as print (css/letterhead-print.css)
   → letterhead_letters stores date, subject, Drive file ID (not the letter text)

History
   → listed by letter date, then created time, 20 at a time, with subject search
   → the period applies as soon as it changes
   → View opens the PDF in a popup (the list stays put); Download saves it; Print is in the popup
   → Admin delete removes the Drive PDF and the history row, and keeps the row if the Drive delete fails
```

Blank stationery is not stored.

---

## 6. Reports flow (admin)

```
Reports (reports.html)
   → requireAuth({ pageName: 'reports' })
   → Section nav: About | Generate report
   → Date range filter (shared dateRangeFilter.js)
   → Report catalog (REPORT_CATALOG in reports.js; figures in reportsGst.js, reportsGstr1.js, reportsGstr3b.js, reportsPl.js, reportsSales.js):

       Operations
         → dsr — Tank-wise DSR (HSD + MS; shortage, book total, variance, TVA)
         → fuel-income — Fuel Income (daily MS/HSD margin: litres × (selling − landed buying))

       GST — Sales
         → gst-sales-summary — GST Sales Summary (inside/outside state; fuel NIL + optional billing)
         → gst-sales-detail — GST Sales Detail (daily SFC fuel NIL invoices; billing GSTIN/IGST)

       GST — Purchases
         → gst-purchase-summary — GST Purchase Summary (inside/outside via supplier GSTIN)
         → gst-purchase-detail — GST Purchase Detail (INV no, GSTIN, VAT)

       Accounts
         → trading — Trading account (stock-based GI; vault lube purchases when present)
         → pl — Profit & Loss (margin-based; same as Dashboard / Analysis)
         → pl — Profit & Loss (books debit/credit layout; margin formula = Dashboard)

       GST — Filing aids
         → gstr1 — GSTR-1 style register (B2B / B2CS / NIL fuel; CSV download)

   → Data from dsr_*, invoices, expenses, pump_settings (purchase VAT %, delivery)
   → Print-friendly layout (css/reports-print.css; no-print chrome)
```

---

## 6b. Analysis flow (admin)

```
Analysis (analysis.html)
   → requireAuth({ pageName: 'analysis' })
   → Section nav: setup | metrics | charts | insights
   → setup: date range picker
   → metrics: KPI cards (sales, expenses, profit, fuel mix)
   → charts: Chart.js (CDN) — daily sales, profit trend, fuel/revenue mix pies
   → insights: text summaries derived from the selected period
   → Data via DsrQueries + expenses (same sources as dashboard/reports, different presentation)
```

**Note:** Analysis is a **business intelligence dashboard** (KPIs + charts). Printable P&amp;L register is on **Reports** (`pl`). Buying-price entry is on **Meter reading → Purchase cost**. Dashboard → Net profit is a quick glance only.

## 7. HR flow (staff, attendance, salary)

### 7.1 Employee master (staff.html)

```
Staff (staff.html) — admin only (check_page_access('staff'))
   → requireAuth({ pageName: 'staff' })
   → Roster sidebar + profile panel
   → Reads via list_employees_admin; insert/update on employees (admin RLS)
   → Fields: name, job title, DOB, ID validity dates, photo, Aadhaar card scan, blood group,
             phone, Aadhaar number, PAN, PF/UAN, address
   → Photo + Aadhaar upload → Google Drive (Staff / {Name}) via drive-files
   → Photo: original image (public, for ID cards) plus a letterhead PDF copy
   → Aadhaar: JPEG/PNG scans filed as a letterhead PDF; native PDFs stored as-is
   → BPCL-style ID card preview + print (requires photo, blood group, DOB)
   → PF contribution amount edited in Settings → Staff salaries (not on staff form)
   → Deep link: staff.html#{employee_uuid}
   → Soft-deactivate (Mark inactive): `set_employee_active(id, false)` — staff disappear from
     salary, attendance, E-20, settings, and dashboard alerts. Past payments/attendance remain.
   → Reactivate: `set_employee_active(id, true)`. Admin Active/Inactive roster filter on Staff page.
```

Supervisors can open `staff.html` (view/edit profiles). Only admins may mark inactive / reactivate. Operational pages load active staff via `StaffEmployees` / `list_employees_roster()` / `list_employees_salary()`.

### 7.2 Attendance

```
Attendance (attendance.html)
   → list_employees_roster() for employee picker
   → save_employee_attendance_batch(date, jsonb) or per-row upsert
   → status: present | half_day | leave (older absent rows count as leave)
   → optional shift (from pump_settings.config.shifts), check_in/out, note
   → optional over_duty on a present day (extra day's pay when the rule is on)
   → A salary payment does not lock the open month. Yesterday can still be marked
     the next morning, including the morning after the month ends. For a supervisor,
     earlier days in a finished month that already has a payment stay locked.
     An admin is not blocked by a salary payment.
   → History tab: month grid plus pay-effect table (loss of pay and over duty)
```

### 7.3 Salary

```
Settings → Staff salaries (admin)
   → Set monthly_salary and fixed pf_contribution (₹/month) per employee

Salary (salary.html)
   → list_employees_salary() for employee data + slips
   → Select salary_month (pay period — first of month) separate from payment date
   → Record installment → record_salary_payment() writes salary_payments (date = when paid,
     salary_month = period) and the linked expenses row (category Salary, salary_payment_id FK)
     in one transaction; rejects overpay unless an admin confirms
   → A certified payment date is rejected, and a collected date is rejected for a supervisor.
     If that month still has salary due, the form records the cash on today instead of the locked day
   → Monthly summary: payable = salary − PF − loss of pay + over duty, from that month's attendance
   → Printable salary slips (css/salary-slip-print.css) with PF, loss of pay, over duty, establishment code
   → Admin can delete payment → delete_salary_payment() removes payment + linked expense
   → Short / excess section: get_attendant_short_excess() for the month, per attendant
     (handed over − expected). Optional admin "Deduct" records the net short through
     record_salary_payment() with note "Cash short deduction <Month>"; hidden once recorded
```

Staff profile (`staff.html`) shows the same monthly short / excess card for one attendant.

---

## 8. Admin-only flows

### Settings (settings.html)

Side nav sections (hash routing via `pageSections.js`):

| Section | Configures |
|---------|------------|
| `station` | Display/legal name, tagline, address, GSTIN, license, **PF establishment code**, contacts |
| `billing` | Invoice prefix, default party, fuel GST %, MS/HSD purchase VAT %, delivery ₹/KL, tax-inclusive flag, **include billing in GST reports**, receipt history start, **product master CRUD** |
| `pumps` | Petrol/diesel pump count, nozzles, tank labels/capacities |
| `users` | Email, display name, role, password → `upsert_staff` |
| `salaries` | Per-employee monthly salary + **fixed PF contribution (₹/month)** |
| `attendance` | Morning/afternoon shift names and times; **leave allowance, loss of pay, over-duty pay** (on/off, paid leave days, day-rate basis) |
| `alerts` | Dashboard notification toggles & thresholds (stock, credit, day-closing, night cash, readings, aging, payroll, attendance, expense ratio, invoices) |
| `expenses` | Expense category add/delete |
| `integrations` | Google Drive enable + root folder ID (billing, letters, staff files, vault documents) |
| `access` | Read-only list of provisioned `users` |

Persists to `pump_settings.config` (and direct table writes for `users`, `employees`, `expense_categories`, `products`).

**Note:** Employee personal profile (photo, blood group, ID card) is on **`staff.html`**, not Settings.

### Other admin-only pages

- **Staff (`staff.html`):** Roster, ID cards — see §7.1.
- **Analysis (`analysis.html`):** BI dashboard — see §6b.
- **Reports (`reports.html`):** Printable registers — see §6.
- **Dashboard Net profit:** Quick glance — see §1b.
- **Meter reading → Purchase cost:** Inline buying price — see §1b.
- **Audit log:** Admins read `audit_log`; writes via triggers only. Production drops rows older than 6 months in a weekly job. Staging does not store an audit log ([STORAGE_RETENTION.md](STORAGE_RETENTION.md)).
- **App errors:** Every page writes `client_errors` through `AppError.report` (batched, any login). Admins read them in Settings → App errors ([DATA_TABLES.md](DATA_TABLES.md#client_errors)).

---

## 9. Page → data mapping (quick reference)

| Page | Primary tables / RPCs |
|------|------------------------|
| Login | Supabase Auth, public.users (role), forgot password |
| Dashboard | dsr_petrol, dsr_diesel, dsr_stock, day_closing, expenses, credit_entries, pump_settings, get_dsr_stock_range, get_open_credit_as_of, get_day_closing_breakdown |
| Meter reading (`meter-reading.html`) | dsr_petrol, dsr_diesel, meter_shift_readings, meter_shift_cash, get/save/delete_meter_shift_readings, get_shift_aggregated_daily_meters, sync_shift_meters_from_dsr, meter_shift_lock_info, update_dsr_buying_price, update_dsr_purchase_lfr |
| DSR (`dsr.html`) | dsr view, dsr_stock, get_dsr_stock_range, get_meter_sales_breakdown (pump / shift / salesman), get_stock_variance, tanker_decantations |
| Credit | credit_*, add_credit_entry, record_credit_payment, batch_record_credit_settlements, prepaid_balance |
| Outstanding | get_outstanding_credit_list_as_of (credit.html#outstanding) |
| Billing | products, invoices, save_invoice, drive-files (sales invoice archive) |
| Invoice documents | invoice_documents, edge function invoice-documents, pump_settings.integrations.googleDrive |
| Letter desk | letterhead_letters, drive-files |
| Expenses | expenses, expense_categories |
| Day closing | day_closing, night_cash_collections, get_day_closing_breakdown, save_day_closing, set_day_closing_certified, collect_night_cash, delete_day_closing |
| E-20 testing (`e20-register.html`) | e20_testing_registers, e20_water_checks, e20_quality_checks, save_e20_testing_register |
| Staff | employees, drive-files (photo + Aadhaar), set_employee_photo, get_attendant_short_excess |
| Attendance | employee_attendance, list_employees_roster, save_employee_attendance_batch |
| Salary | salary_payments, expenses (salary_payment_id), list_employees_salary, employees, get_attendant_short_excess |
| Reports | dsr_*, invoices, expenses, pump_settings (admin) |
| Analysis | dsr_*, expenses via DsrQueries (admin) |
| Settings | pump_settings, users, employees, products, expense_categories, upsert_staff, delete_staff (admin) |
