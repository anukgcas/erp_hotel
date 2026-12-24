import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../../src/core/auth";

// SAMPLE DATA ONLY: invented names, rates and layout so every screen can be tried. Not the hotel's real data.
export const DEMO_PASSWORD = "Demo@12345";

export async function seedDemo(db: PrismaClient) {
  const users: [string, string, string[]][] = [
    ["owner", "Owner Demo", ["owner"]], ["admin", "Admin Demo", ["admin"]], ["frontdesk", "Front Desk Demo", ["front_desk"]],
    ["accountant", "Accountant Demo", ["accountant"]], ["hr", "HR Demo", ["hr"]], ["store", "Store Keeper Demo", ["store_keeper"]],
    ["manager", "Dept Head Demo", ["department_head"]], ["bar", "Bar Staff Demo", ["bar_staff"]],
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
}
