// Permission catalogue (module:resource:action) and the default role set.
// Roles and their permissions live in the database and are editable by the admin;
// this file only seeds them.

export const PERMISSIONS: Record<string, string> = {
  "admin:users:manage": "Create and edit users, reset passwords",
  "admin:roles:manage": "Edit roles and their permissions",
  "admin:settings:manage": "Change hotel rules and settings",
  "admin:approvals:policy": "Edit approval levels and amount limits",
  "audit:view": "View the activity log",
  "rooms:view": "View rooms and room types",
  "rooms:manage": "Add and edit rooms and room types",
  "items:view": "View stock items",
  "items:manage": "Add and edit stock items",
  "staff:view": "View staff records",
  "staff:manage": "Add and edit staff records",
  "staff:salary:view": "See salary figures",
  "import:run": "Import old records from CSV",
  "approvals:view": "See the approvals inbox",
  "approvals:request": "Raise approval requests",
  // Stage 2
  "fo:view": "See the room grid, calendar, bookings and guest bills",
  "fo:book": "Create, change and cancel bookings",
  "fo:checkin": "Check guests in and out, post charges to guest bills",
  "fo:guests": "Search and edit guest profiles",
  "fo:corporate:manage": "Manage corporate accounts and credit limits",
  "fo:rates:manage": "Set seasonal and company room prices",
  "cash:shift": "Open and close a cash shift",
  "pay:take": "Take payments",
  "ota:view": "See travel-website status and history",
  "ota:manage": "Change prices, close sales and sync travel websites",
  "hk:view": "See and work on housekeeping tasks",
  "hk:assign": "Assign housekeeping tasks",
  "hk:inspect": "Inspect and approve cleaned rooms",
  "hk:count": "Do the blind room occupancy count",
  "hk:linen": "Record linen movements",
  "maint:report": "Report a fault",
  "maint:work": "Work on assigned repair tickets",
  "maint:manage": "Assign and manage all repair tickets",
  "rest:order": "Take restaurant and bar orders",
  "rest:manage": "Manage floor plan, tables, menu and QR codes",
  "kds:view": "Use the kitchen and bar order screen",
  "bar:operate": "Run the bar day (open, orders, free drinks, wastage)",
  "bar:count": "Do the bar opening and closing counts",
  "bar:supervise": "See bar variance reports",
  "stock:view": "See stock levels",
  "stock:manage": "Receive stock and set liquor bottle data",
  "stock:transfer:send": "Send stock from the warehouse to the bar",
  "stock:transfer:receive": "Confirm stock received at the bar",
  "alerts:view": "See alerts",
  "alerts:explain": "Record an explanation for an alert",
  "alerts:accept": "Accept an explained alert (senior)",
  "reconcile:manage": "Review what to reconcile after an internet outage",
  "reports:view": "See daily sales and occupancy reports",
  // Stage 3
  "purchase:view": "See purchase requests, orders, vendors and stock value",
  "purchase:request": "Raise material requests",
  "purchase:buy": "Record quotations and raise purchase orders",
  "purchase:receive": "Record goods received and issue stock to departments",
  "purchase:invoice": "Enter and match vendor invoices",
  "purchase:pay": "Request vendor payments",
  "vendors:manage": "Add and edit vendors",
  "acc:view": "See the books, reports and tax figures",
  "acc:post": "Enter expenses, journals and corrections",
  "acc:reconcile": "Match bank, gateway and travel-website payments",
  "acc:manage": "Manage chart of accounts, loans, budgets and petty cash",
  "rent:view": "See tenants, agreements and rent dues",
  "rent:manage": "Manage tenants and agreements, record rent received",
  "staff:attendance": "See attendance for all staff",
  "staff:roster": "Plan shifts and weekly offs",
  "staff:leave": "Manage leave types, balances and advances",
  "staff:payroll": "Prepare and check monthly salary",
  "staff:device:manage": "Manage attendance devices",
  "self:requests": "Apply for leave or a salary advance and see own attendance and payslips",
  "maint:equipment": "Manage equipment, service schedules and AMCs",
  "crm:view": "See guest profiles, visits, spending and reward points",
  "crm:manage": "Edit guest details, record offers and consent",
  "crm:offers": "Create and send offers, see which offers worked",
  "crm:rewards": "Ask to add or use reward points by hand (needs approval)",
  "tasks:do": "See and complete own daily tasks, write shift handovers, log incidents",
  "tasks:verify": "Check that tasks were done properly; receive late tasks",
  "tasks:manage": "Set up daily, weekly and monthly tasks for departments; see department scores",
  "cases:log": "Log complaints, requests, damage and disputes",
  "cases:manage": "Assign and close complaints, requests and incidents",
  "msg:use": "Use internal chat and read announcements",
  "msg:announce": "Send announcements to everyone or a department",
  "docs:view": "Open documents you have been given access to",
  "docs:manage": "Add documents and new versions",
  "docs:all": "Open every document, whatever its access list",
  "dash:view": "See the management dashboard",
};

const ALL = Object.keys(PERMISSIONS);
const base = ["approvals:view", "approvals:request"];

const BASE_ROLES: { key: string; name: string; permissions: string[] }[] = [
  { key: "owner", name: "Owner / Management", permissions: ALL },
  { key: "admin", name: "Admin", permissions: ALL },
  { key: "front_desk", name: "Front Desk", permissions: ["self:requests", ...base, "rooms:view", "fo:view", "fo:book", "fo:checkin", "fo:guests", "cash:shift", "pay:take", "maint:report"] },
  { key: "front_office_supervisor", name: "Front Office Supervisor", permissions: ["self:requests", ...base, "rooms:view", "rooms:manage", "fo:view", "fo:book", "fo:checkin", "fo:guests", "fo:corporate:manage", "fo:rates:manage", "cash:shift", "pay:take", "ota:view", "ota:manage", "alerts:view", "alerts:explain", "reconcile:manage", "reports:view", "maint:report"] },
  { key: "housekeeping_staff", name: "Housekeeping Staff", permissions: ["self:requests", "rooms:view", "hk:view", "hk:count", "maint:report"] },
  { key: "housekeeping_supervisor", name: "Housekeeping Supervisor", permissions: ["self:requests", ...base, "rooms:view", "hk:view", "hk:assign", "hk:inspect", "hk:count", "hk:linen", "stock:view", "maint:report"] },
  { key: "waiter", name: "Waiter", permissions: ["self:requests", "rest:order", "kds:view", "maint:report"] },
  { key: "restaurant_supervisor", name: "Restaurant Supervisor", permissions: ["self:requests", ...base, "rest:order", "rest:manage", "kds:view", "pay:take", "cash:shift", "alerts:view", "reports:view", "maint:report"] },
  { key: "kitchen_display", name: "Kitchen / Bar Display", permissions: ["kds:view"] },
  { key: "bar_staff", name: "Bar Staff", permissions: ["self:requests", ...base, "items:view", "rest:order", "kds:view", "pay:take", "cash:shift", "bar:operate", "bar:count", "stock:view", "stock:transfer:receive", "maint:report"] },
  { key: "bar_supervisor", name: "Bar Supervisor", permissions: ["self:requests", ...base, "items:view", "rest:order", "rest:manage", "kds:view", "pay:take", "cash:shift", "bar:operate", "bar:count", "bar:supervise", "stock:view", "stock:transfer:receive", "alerts:view", "alerts:explain", "reports:view", "maint:report"] },
  { key: "store_keeper", name: "Store Keeper", permissions: ["purchase:view", "purchase:request", "purchase:receive", ...base, "items:view", "items:manage", "stock:view", "stock:manage", "stock:transfer:send", "maint:report"] },
  { key: "purchase_staff", name: "Purchase Staff", permissions: ["purchase:view", "purchase:request", "purchase:buy", "vendors:manage", "stock:manage", ...base, "items:view", "items:manage", "stock:view"] },
  { key: "department_head", name: "Department Head", permissions: ["purchase:view", "purchase:request", "staff:attendance", "staff:roster", "self:requests", "maint:equipment", ...base, "staff:view", "maint:report"] },
  { key: "accountant", name: "Accountant", permissions: ["purchase:view", "purchase:invoice", "purchase:pay", "acc:view", "acc:post", "acc:reconcile", "acc:manage", "rent:view", "rent:manage", "staff:attendance", "vendors:manage", "self:requests", ...base, "items:view", "staff:view", "staff:salary:view", "audit:view", "fo:view", "stock:view", "alerts:view", "reports:view"] },
  { key: "hr", name: "HR", permissions: ["staff:attendance", "staff:roster", "staff:leave", "staff:payroll", "staff:device:manage", "self:requests", ...base, "staff:view", "staff:manage", "staff:salary:view", "import:run", "maint:report"] },
  { key: "maintenance_technician", name: "Maintenance Technician", permissions: ["self:requests", "maint:report", "maint:work"] },
  { key: "maintenance_incharge", name: "Maintenance In-charge", permissions: ["maint:equipment", "purchase:request", "self:requests", ...base, "maint:report", "maint:work", "maint:manage", "rooms:view"] },
  { key: "employee", name: "Employee", permissions: ["self:requests", "approvals:request", "maint:report"] },
];

// Stage 4 grants: every role that can use self-service also gets tasks, chat, incident logging and document access;
// supervisors check tasks; management gets the rest.
const EVERYONE = ["tasks:do", "msg:use", "cases:log", "docs:view"];
const SUPERVISORS = ["front_office_supervisor", "housekeeping_supervisor", "restaurant_supervisor", "bar_supervisor", "department_head", "maintenance_incharge"];
const EXTRA: Record<string, string[]> = {
  front_desk: ["crm:view"],
  front_office_supervisor: ["crm:view", "crm:manage"],
  restaurant_supervisor: ["crm:view", "crm:manage"],
  bar_supervisor: ["crm:view"],
  department_head: ["tasks:manage", "docs:manage", "msg:announce", "cases:manage"],
  hr: ["docs:manage", "msg:announce"],
  accountant: ["docs:manage"],
  purchase_staff: ["docs:manage"],
  maintenance_incharge: ["docs:manage"],
};
export const DEFAULT_ROLES = BASE_ROLES.map((r) => {
  if (r.key === "owner") return r;
  const add = new Set<string>([...r.permissions]);
  if (r.permissions.includes("self:requests")) EVERYONE.forEach((p) => add.add(p));
  if (SUPERVISORS.includes(r.key)) ["tasks:verify", "cases:manage"].forEach((p) => add.add(p));
  (EXTRA[r.key] ?? []).forEach((p) => add.add(p));
  return { ...r, permissions: [...add] };
});

// Actions from the PRD that need approval. Levels are PLACEHOLDERS until the hotel confirms limits.
export const APPROVAL_ACTIONS: { type: string; name: string }[] = [
  { type: "purchase.request", name: "Purchase request" },
  { type: "purchase.quotation", name: "Quotation selection" },
  { type: "purchase.order", name: "Purchase order" },
  { type: "purchase.vendor_payment", name: "Vendor payment" },
  { type: "finance.petty_cash", name: "Petty cash" },
  { type: "staff.salary_advance", name: "Salary advance" },
  { type: "staff.leave", name: "Leave" },
  { type: "staff.attendance_correction", name: "Manual attendance correction" },
  { type: "frontoffice.room_discount", name: "Room discount" },
  { type: "frontoffice.free_room", name: "Free room" },
  { type: "frontoffice.refund", name: "Refund" },
  { type: "billing.bill_change", name: "Bill change" },
  { type: "billing.bill_cancel", name: "Bill cancellation" },
  { type: "stock.correction", name: "Stock correction" },
  { type: "stock.write_off", name: "Stock write-off" },
  { type: "finance.expense", name: "High-value expense" },
  { type: "staff.payroll", name: "Monthly salary" },
  { type: "purchase.invoice_exception", name: "Pay despite invoice mismatch" },
  { type: "maintenance.spend", name: "Maintenance spending" },
  { type: "crm.reward_adjustment", name: "Manual reward adjustment" },
];
