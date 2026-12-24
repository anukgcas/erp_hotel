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
};

const ALL = Object.keys(PERMISSIONS);
const base = ["approvals:view", "approvals:request"];

export const DEFAULT_ROLES: { key: string; name: string; permissions: string[] }[] = [
  { key: "owner", name: "Owner / Management", permissions: ALL },
  { key: "admin", name: "Admin", permissions: ALL },
  { key: "front_desk", name: "Front Desk", permissions: [...base, "rooms:view"] },
  { key: "front_office_supervisor", name: "Front Office Supervisor", permissions: [...base, "rooms:view", "rooms:manage"] },
  { key: "housekeeping_staff", name: "Housekeeping Staff", permissions: ["rooms:view"] },
  { key: "housekeeping_supervisor", name: "Housekeeping Supervisor", permissions: [...base, "rooms:view"] },
  { key: "waiter", name: "Waiter", permissions: [] },
  { key: "kitchen_display", name: "Kitchen / Bar Display", permissions: [] },
  { key: "bar_staff", name: "Bar Staff", permissions: [...base, "items:view"] },
  { key: "bar_supervisor", name: "Bar Supervisor", permissions: [...base, "items:view"] },
  { key: "store_keeper", name: "Store Keeper", permissions: [...base, "items:view", "items:manage"] },
  { key: "purchase_staff", name: "Purchase Staff", permissions: [...base, "items:view", "items:manage"] },
  { key: "department_head", name: "Department Head", permissions: [...base, "staff:view"] },
  { key: "accountant", name: "Accountant", permissions: [...base, "items:view", "staff:view", "staff:salary:view", "audit:view"] },
  { key: "hr", name: "HR", permissions: [...base, "staff:view", "staff:manage", "staff:salary:view", "import:run"] },
  { key: "maintenance_technician", name: "Maintenance Technician", permissions: [] },
  { key: "maintenance_incharge", name: "Maintenance In-charge", permissions: [...base] },
  { key: "employee", name: "Employee", permissions: ["approvals:request"] },
];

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
  { type: "maintenance.spend", name: "Maintenance spending" },
  { type: "crm.reward_adjustment", name: "Manual reward adjustment" },
];
