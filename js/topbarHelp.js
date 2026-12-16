/* global supabaseClient, AppCache, AppError, AppConfig, safeAppReturnPath, createRequestGuard, getAvatarInitial, clearAllCaches, clearApiCaches, formatEmailLocalLabel, closeTopbarNotifications, closeTopbarUserMenu */

/**
 * Topbar "?" help: per-page copy (PAGE_HELP) and the help popover. Loaded before auth.js.
 */

const PAGE_HELP = {
  "dashboard.html": {
    title: "Dashboard",
    why: "Start here each shift. It shows whether yesterday’s sales, stock, and alerts are in a healthy state before you enter new work.",
    contains: [
      "Daily snapshot of sales, dips, and outstanding work",
      "DSR summary and, for admins, net profit",
      "Header notifications for overdue closings, stock, payroll, and tasks",
    ],
    how: [
      "Pick the snapshot date, then scan sales and fuel cards first.",
      "Open Notifications in the header if the badge is greater than zero.",
      "Use the sections rail to switch Snapshot, DSR summary, or Net profit.",
    ],
  },
  "meter-reading.html": {
    title: "Meter reading",
    why: "Meter readings are the source of truth for litres sold. Accurate shift and purchase entries keep DSR, stock, and profit correct.",
    contains: [
      "Shift opening and closing meter readings by pump",
      "Purchase / buying-price entries",
      "Testing, density, and related fuel movement",
    ],
    how: [
      "Enter shift readings in order: opening, then closing.",
      "Save each nozzle before moving on so litres post to DSR.",
      "Add buying price on receipt days so profit calculations can run.",
    ],
  },
  "dsr.html": {
    title: "DSR",
    why: "DSR is the official daily sales picture for the outlet. Use it to verify volume, value, and product mix before day closing.",
    contains: [
      "Petrol and diesel sales by pump",
      "Totals for the selected date",
      "Printable DSR layout",
      "Stock variance: dip vs book stock in litres and ₹",
      "Tanker decantation and short deliveries",
      "Settlement: bank / UPI statement matching (admin)",
    ],
    how: [
      "Select the date and review each product block.",
      "Compare litres with meter reading if a figure looks off.",
      "Print only after the day’s readings are complete.",
      "Record every tanker on Tanker decantation, then check Stock variance; red rows are over the tolerance.",
    ],
  },
  "e20-register.html": {
    title: "E-20 testing",
    why: "BPCL requires ethanol-blend checks. This register is the station’s compliance log for E-20 testing.",
    contains: ["Test entries by date", "Observed results and remarks", "Printable register"],
    how: [
      "Log each test as soon as it is done on the forecourt.",
      "Keep density and temperature fields complete.",
      "Print the register when the oil company or inspector asks.",
    ],
  },
  "reminders.html": {
    title: "Tasks",
    why: "Tasks catch work that is not a daily meter entry: follow-ups, statutory jobs, and station to-dos.",
    contains: ["Open and completed tasks", "Due dates and owners", "Links from dashboard notifications"],
    how: [
      "Add a task with a due date whenever work must not be forgotten.",
      "Mark complete only after the action is actually done.",
      "Check this list at the start of the shift if the header badge is up.",
    ],
  },
  "credit.html": {
    title: "Credit ledger",
    why: "Credit sales and collections drive cash and overdue risk. This is the ledger for customers who lift fuel on account.",
    contains: ["Credit customers and balances", "New credit sales and receipts", "Ageing / overdue view"],
    how: [
      "Record a credit sale against the correct customer and vehicle if asked.",
      "Post collections the same day cash or UPI is received.",
      "Open a customer to see history before increasing their limit.",
    ],
  },
  "credit-customer.html": {
    title: "Credit customer",
    why: "One customer’s statement: what they lifted, what they paid, and what is still due.",
    contains: ["Customer profile", "Invoice and receipt history", "Running balance"],
    how: [
      "Confirm identity and outstanding before recording a new lift.",
      "Use the statement when the customer asks for a balance.",
      "Return to Credit to switch customers.",
    ],
  },
  "credit-overdue.html": {
    title: "Credit overdue",
    why: "Overdue ageing shows who is slipping past agreed credit days so collections can be chased.",
    contains: ["Customers past due", "Age buckets", "Amounts outstanding"],
    how: [
      "Start with the oldest bucket.",
      "Call or visit, then record any collection in Credit.",
      "Re-check this list after receipts post.",
    ],
  },
  "expenses.html": {
    title: "Expenses",
    why: "Station expenses (power, wages extras, stores, repairs) must be logged so day closing and profit stay honest.",
    contains: ["Expense entries by date and category", "Notes and amounts", "Totals for the selected range"],
    how: [
      "Add an expense the day it is paid, with a clear category.",
      "Attach a remark for unusual amounts.",
      "Review the range total before certifying day closing.",
    ],
  },
  "day-closing.html": {
    title: "Day closing & short",
    why: "Day closing certifies the day’s cash, short/excess, and whether the books can be locked. Treat it as the daily sign-off.",
    contains: ["Cash, card, UPI, and credit split", "Short / excess against expected cash", "Certification / lock status"],
    how: [
      "Complete meter reading, DSR, expenses, and credit first.",
      "Count cash and enter the actual tendered amounts.",
      "Certify only when short/excess is explained.",
    ],
  },
  "billing.html": {
    title: "Billing",
    why: "Billing produces customer invoices for credit or bulk lifts that need a GST-ready document.",
    contains: ["Invoice drafts and issued bills", "Customer and product lines", "Print / share views"],
    how: [
      "Select the customer and add fuel or other lines.",
      "Check rate, quantity, and tax before issuing.",
      "Print or send only after the invoice is saved.",
    ],
  },
  "attendance.html": {
    title: "Attendance",
    why: "Attendance feeds salary and shift staffing. Missing marks create payroll disputes later.",
    contains: ["Daily presence by employee", "Leave / off marks", "Month view"],
    how: [
      "Mark the roster at the start or end of each shift.",
      "Correct a day the same day if someone was marked wrongly.",
      "Use Staff if an employee is missing from the list.",
    ],
  },
  "salary.html": {
    title: "Salary",
    why: "Salary turns attendance and pay rules into slips. Admins use it to process the month without spreadsheet drift.",
    contains: ["Monthly payroll", "Earnings and deductions", "Printable salary slips"],
    how: [
      "Confirm attendance is complete for the month first.",
      "Review each employee’s slip before payout.",
      "Print slips after the run is saved.",
    ],
  },
  "staff.html": {
    title: "Staff",
    why: "The employee master: who can log in, their role, and ID details used by attendance and salary.",
    contains: ["Staff roster", "Role and contact details", "ID card print"],
    how: [
      "Add a person before they need attendance or a login.",
      "Keep role accurate (admin vs supervisor vs operator).",
      "Print ID cards from this page when hiring.",
    ],
  },
  "invoices.html": {
    title: "Document vault",
    why: "Document vault stores official papers (invoices, letters, scans) so the station is not hunting paper during audits.",
    contains: ["Uploaded files", "Folders / tags", "Download access"],
    how: [
      "Upload a copy the day a document arrives.",
      "Name files with date and vendor so search works.",
      "Do not delete originals until the digital copy is verified.",
    ],
  },
  "letterhead.html": {
    title: "Letter desk",
    why: "Official station letters on BPCL letterhead: notices, certificates, and correspondence.",
    contains: ["Compose on letterhead", "Saved history", "Print layout"],
    how: [
      "Pick a template or blank letter, then fill the body.",
      "Preview before print so margins and logo sit correctly.",
      "Save a copy to history for the record.",
    ],
  },
  "analysis.html": {
    title: "Analysis",
    why: "Admin-only trends: volume, margin, and exceptions over a range, not just one day.",
    contains: ["Charts and comparisons", "Product and period filters", "Profit / purchase checks"],
    how: [
      "Set the date range before reading any chart.",
      "Drill into a dip by opening DSR or Meter reading for that day.",
      "Fix missing buying prices if profit looks empty.",
    ],
  },
  "reports.html": {
    title: "Reports",
    why: "Printable statutory and management reports for a chosen period.",
    contains: ["Report catalog", "Date filters", "Print / export views"],
    how: [
      "Choose the report, then the from–to dates.",
      "Generate and scan totals before printing.",
      "Use print only on a complete date range.",
    ],
  },
  "settings.html": {
    title: "Settings",
    why: "Station configuration: users, pumps, rates, and rules. Wrong settings corrupt every other page.",
    contains: ["Users and roles", "Pump and product setup", "Operating preferences"],
    how: [
      "Change one section at a time and save.",
      "Add users only after you know their role.",
      "Do not edit historical rates unless you intend to restated figures.",
    ],
  },
  "sales-daily.html": {
    title: "Daily sales",
    why: "A focused daily sales view when you need litres and value without the full dashboard.",
    contains: ["Sales by product for a date", "Links back to DSR / meters"],
    how: [
      "Select the date.",
      "If a number is wrong, correct it in Meter reading, not here.",
      "Return to Dashboard for alerts and snapshot context.",
    ],
  },
};

function currentHelpPage() {
  const file = (window.location.pathname.split("/").pop() || "").split("?")[0];
  if (!file || file === "index.html") return "dashboard.html";
  return file;
}

function renderHelpHtml(entry) {
  const why = `<section class="topbar-help-section"><h3>Why this page</h3><p>${entry.why}</p></section>`;
  const contains = `<section class="topbar-help-section"><h3>What it contains</h3><ul>${entry.contains
    .map((item) => `<li>${item}</li>`)
    .join("")}</ul></section>`;
  const how = `<section class="topbar-help-section"><h3>How to use it</h3><ul>${entry.how
    .map((item) => `<li>${item}</li>`)
    .join("")}</ul></section>`;
  return why + contains + how;
}

function fillTopbarHelp() {
  const entry = PAGE_HELP[currentHelpPage()] || {
    title: "This page",
    why: "Use the menus on the left to move between Operations, Finance, HR, and Admin. Each screen is built for one station job.",
    contains: ["The live record for this task", "Filters and dates where needed", "Print views when the page supports them"],
    how: ["Read the on-screen labels before saving.", "Complete earlier steps (for example meter reading) before day closing.", "Open Help again after you switch pages — the guide follows the screen."],
  };
  const title = document.getElementById("topbar-help-title");
  const body = document.getElementById("topbar-help-body");
  if (title) title.textContent = entry.title;
  if (body) body.innerHTML = renderHelpHtml(entry);
}

function closeTopbarHelp() {
  const popup = document.getElementById("topbar-help-popup");
  const toggle = document.getElementById("topbar-help");
  popup?.classList.add("hidden");
  toggle?.setAttribute("aria-expanded", "false");
  toggle?.classList.remove("is-active");
}

function openTopbarHelp() {
  closeTopbarUserMenu();
  closeTopbarNotifications();
  fillTopbarHelp();
  const popup = document.getElementById("topbar-help-popup");
  const toggle = document.getElementById("topbar-help");
  if (!popup || !toggle) return;
  popup.classList.remove("hidden");
  toggle.setAttribute("aria-expanded", "true");
  toggle.classList.add("is-active");
}

function toggleTopbarHelp() {
  const popup = document.getElementById("topbar-help-popup");
  if (!popup || popup.classList.contains("hidden")) openTopbarHelp();
  else closeTopbarHelp();
}
