import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../../src/core/auth";

// SAMPLE DATA ONLY: invented names, rates and layout so every screen can be tried. Not the hotel's real data.
export const DEMO_PASSWORD = "Demo@12345";

export async function seedDemo(db: PrismaClient) {
  const users: [string, string, string[]][] = [
    ["owner", "Owner Demo", ["owner"]], ["admin", "Admin Demo", ["admin"]], ["frontdesk", "Front Desk Demo", ["front_desk"]],
    ["accountant", "Accountant Demo", ["accountant"]], ["hr", "HR Demo", ["hr"]], ["store", "Store Keeper Demo", ["store_keeper"]],
    ["manager", "Dept Head Demo", ["department_head"]], ["bar", "Bar Staff Demo", ["bar_staff"]],
    ["supervisor", "Front Office Supervisor Demo", ["front_office_supervisor"]], ["hk", "Housekeeper Demo", ["housekeeping_staff"]], ["hksup", "HK Supervisor Demo", ["housekeeping_supervisor"]],
    ["waiter", "Waiter Demo", ["waiter"]], ["kitchen", "Kitchen Demo", ["kitchen_display"]], ["tech", "Technician Demo", ["maintenance_technician"]], ["maint", "Maintenance In-charge Demo", ["maintenance_incharge"]],
  ];
  for (const [username, name, roleKeys] of users) {
    if (await db.user.findUnique({ where: { username } })) continue;
    const roles = await db.role.findMany({ where: { key: { in: roleKeys } } });
    await db.user.create({ data: { username, name, passwordHash: hashPassword(DEMO_PASSWORD), roles: { create: roles.map((r) => ({ roleId: r.id })) } } });
  }
  for (const [code, name] of [["FO", "Front Office"], ["HK", "Housekeeping"], ["BAR", "Bar"], ["REST", "Rooftop Restaurant"], ["ACC", "Accounts"], ["MNT", "Maintenance"], ["STORE", "Stores"]])
    await db.department.upsert({ where: { code }, create: { code, name }, update: {} });
  for (const [code, name] of [["ml", "Millilitre"], ["pcs", "Pieces"], ["kg", "Kilogram"], ["ltr", "Litre"]])
    await db.unit.upsert({ where: { code }, create: { code, name }, update: {} });
  for (const [code, name] of [["LIQ", "Liquor"], ["BEV", "Beverages"], ["GRO", "Groceries"], ["HK", "Housekeeping supplies"], ["AMN", "Guest amenities"]])
    await db.itemCategory.upsert({ where: { code }, create: { code, name }, update: {} });
  const types = [["STD", "Standard (sample)", "1500.00", 2], ["DLX", "Deluxe (sample)", "2200.00", 3], ["STE", "Suite (sample)", "3500.00", 4]] as const;
  for (const [code, name, rate, capacity] of types)
    await db.roomType.upsert({ where: { code }, create: { code, name, baseRate: rate, capacity }, update: {} });
  const rt = Object.fromEntries((await db.roomType.findMany()).map((t) => [t.code, t.id]));
  for (let floor = 1; floor <= 3; floor++) for (let n = 1; n <= 13; n++) {
    const number = `${floor}${String(n).padStart(2, "0")}`;
    const type = n <= 7 ? "STD" : n <= 12 ? "DLX" : "STE";
    await db.room.upsert({ where: { number }, create: { number, floor, typeId: rt[type] }, update: {} });
  }
  const cat = Object.fromEntries((await db.itemCategory.findMany()).map((c) => [c.code, c.id]));
  const unit = Object.fromEntries((await db.unit.findMany()).map((u) => [u.code, u.id]));
  const items: [string, string, string, string, string, string, boolean][] = [
    ["LIQ-001", "Sample Whisky 750ml", "LIQ", "ml", "2400.00", "1500", true], ["LIQ-002", "Sample Beer 650ml", "LIQ", "pcs", "150.00", "48", true],
    ["BEV-001", "Soda 300ml", "BEV", "pcs", "12.00", "100", false], ["GRO-001", "Basmati rice", "GRO", "kg", "95.00", "50", false],
    ["HK-001", "Bath towel", "HK", "pcs", "260.00", "40", false], ["AMN-001", "Soap bar", "AMN", "pcs", "8.00", "200", false],
  ];
  for (const [code, name, c, u, cost, reorder, isLiquor] of items)
    await db.item.upsert({ where: { code }, create: { code, name, categoryId: cat[c], unitId: unit[u], cost, reorderLevel: reorder, isLiquor }, update: {} });
  const dept = Object.fromEntries((await db.department.findMany()).map((d) => [d.code, d.id]));
  for (const [code, name, d, des, sal] of [["E001", "Sample Receptionist", "FO", "Receptionist", "18000.00"], ["E002", "Sample Housekeeper", "HK", "Room attendant", "14000.00"], ["E003", "Sample Bartender", "BAR", "Bartender", "20000.00"]])
    await db.employee.upsert({ where: { code }, create: { code, name, departmentId: dept[d], designation: des, monthlySalary: sal }, update: {} });
  // ---- Stage 2 sample data ----
  const whisky = await db.item.findUniqueOrThrow({ where: { code: "LIQ-001" } }), beer = await db.item.findUniqueOrThrow({ where: { code: "LIQ-002" } });
  await db.liquorSpec.upsert({ where: { itemId: whisky.id }, create: { itemId: whisky.id, bottleSizeMl: "750", emptyWeightG: "450", densityGPerMl: "0.95" }, update: {} });
  const menu: ["REST" | "BAR", string, string, string, string, boolean, string | null, string | null][] = [
    ["REST", "Starters", "Paneer Tikka (sample)", "260.00", "food", false, null, null], ["REST", "Mains", "Veg Biryani (sample)", "220.00", "food", false, null, null],
    ["REST", "Mains", "Butter Naan (sample)", "45.00", "food", false, null, null], ["REST", "Drinks", "Fresh Lime Soda (sample)", "70.00", "food", false, null, null],
    ["BAR", "Whisky", "Whisky 60ml (sample)", "300.00", "bar", true, whisky.id, "60"], ["BAR", "Beer", "Beer 650ml (sample)", "220.00", "bar", true, beer.id, null],
  ];
  for (const [outlet, category, name, price, taxKind, isLiquor, stockItemId, pourMl] of menu)
    await db.menuItem.upsert({ where: { outlet_name: { outlet, name } }, create: { outlet, category, name, price, taxKind, isLiquor, stockItemId, pourMl }, update: {} });
  for (const [outlet, name, x, y] of [["REST", "T1", 0, 0], ["REST", "T2", 1, 0], ["REST", "T3", 2, 0], ["REST", "T4", 0, 1], ["BAR", "B1", 0, 0], ["BAR", "B2", 1, 0]] as const)
    await db.diningTable.upsert({ where: { outlet_name: { outlet, name } }, create: { outlet, name, posX: x, posY: y }, update: {} });
  for (const [code, name] of [["BOOKINGCOM", "Booking.com (sample)"], ["MMT", "MakeMyTrip (sample)"]]) {
    const ch = await db.channel.upsert({ where: { code }, create: { code, name }, update: {} });
    for (const t of await db.roomType.findMany()) await db.channelRoomMap.upsert({ where: { channelId_roomTypeId: { channelId: ch.id, roomTypeId: t.id } }, create: { channelId: ch.id, roomTypeId: t.id, externalRoomId: code + "-" + t.code }, update: {} });
  }
  for (const name of ["Lobby", "Corridors", "Rooftop restaurant"]) await db.publicArea.upsert({ where: { name }, create: { name }, update: {} });
  for (const name of ["Bed sheet", "Bath towel", "Pillow cover"]) await db.linenItem.upsert({ where: { name }, create: { name }, update: {} });
  await db.corporateAccount.upsert({ where: { name: "Sample Corp Pvt Ltd" }, create: { name: "Sample Corp Pvt Ltd", creditLimit: "50000.00" }, update: {} });
  // ---- Stage 3 sample data ----
  for (const [code, name, terms] of [["V001", "Sample Provisions Traders", 15], ["V002", "Sample Cleaning Supplies", 30], ["V003", "Sample Beverages Distributor", 7]] as const)
    await db.vendor.upsert({ where: { code }, create: { code, name, paymentTermsDays: terms, phone: "9000000000" }, update: {} });
  for (const [code, name, startTime, endTime] of [["M", "Morning (sample)", "07:00", "15:00"], ["E", "Evening (sample)", "15:00", "23:00"], ["N", "Night (sample)", "23:00", "07:00"]] as const)
    await db.shift.upsert({ where: { code }, create: { code, name, startTime, endTime, graceMinutes: 10 }, update: {} });
  for (const [code, name, paid, yearlyQuota] of [["CL", "Casual leave (sample)", true, "12"], ["SL", "Sick leave (sample)", true, "8"], ["LOP", "Unpaid leave", false, "0"]] as const)
    await db.leaveType.upsert({ where: { code }, create: { code, name, paid, yearlyQuota }, update: {} });
  if (!(await db.tenant.findFirst({ where: { name: "Sample Tenant (shop)" } }))) await db.tenant.create({ data: { name: "Sample Tenant (shop)", phone: "9000000001" } });
  const eqs: [string, string, string][] = [["AC-LOBBY", "Lobby AC (sample)", "Lobby"], ["GEN-1", "Generator (sample)", "Basement"], ["LIFT-1", "Lift (sample)", "Main stairs"]];
  for (const [code, name, location] of eqs) await db.equipment.upsert({ where: { code }, create: { code, name, location }, update: {} });
  // ---- Stage 4 sample data ----
  for (const [deptCode, title, dueTime, items, photo] of [["HK", "Public areas walk-round (sample)", "11:00", ["Lobby clean", "Corridors clean", "Rooftop clean"], true], ["FO", "Check key cabinet and register (sample)", "09:00", ["Keys counted", "Register signed"], false]] as const) {
    const departmentId = dept[deptCode]; if (!departmentId) continue;
    if (!(await db.taskTemplate.findFirst({ where: { departmentId, title } }))) await db.taskTemplate.create({ data: { departmentId, title, frequency: "DAILY", dueTime, items: items.map((text) => ({ text })), photoRequired: photo } });
  }
  if (!(await db.guest.findFirst({ where: { name: "Sample Regular Guest" } }))) await db.guest.create({ data: { name: "Sample Regular Guest", phone: "9000000002", whatsappConsent: true, consentAt: new Date() } });
}
