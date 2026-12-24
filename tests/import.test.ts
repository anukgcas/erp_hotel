import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/core/db";
import { runImport } from "@/modules/import";
import { makeUser } from "./helpers";

let hr: any;
const code = "IMP" + Date.now().toString(36).toUpperCase();
beforeAll(async () => { hr = await makeUser("imp_hr", ["hr"]); });

describe("CSV import", () => {
  it("dry run proves the file works but writes nothing", async () => {
    const csv = `code,name\n${code}A,Dept A\n${code}B,Dept B\n`;
    const r = await runImport(hr, "departments", csv, { commit: false });
    expect(r.errors).toEqual([]);
    expect(r.created).toBe(2);
    expect(r.committed).toBe(false);
    expect(await prisma.department.count({ where: { code: { startsWith: code } } })).toBe(0);
  });
  it("commit writes, and re-import updates instead of duplicating", async () => {
    const csv = `code,name\n${code}A,Dept A\n${code}B,Dept B\n`;
    const r = await runImport(hr, "departments", csv, { commit: true });
    expect(r).toMatchObject({ committed: true, created: 2, updated: 0 });
    const again = await runImport(hr, "departments", csv.replace("Dept A", "Dept A2"), { commit: true });
    expect(again).toMatchObject({ created: 0, updated: 2 });
    expect((await prisma.department.findUnique({ where: { code: code + "A" } }))!.name).toBe("Dept A2");
    expect((await prisma.activityLog.count({ where: { action: "import.commit", entityId: "departments" } }))).toBeGreaterThan(0);
  });
  it("is all-or-nothing: one bad row blocks the whole file and reports row numbers", async () => {
    const csv = `code,name,baseRate,capacity\n${code}R1,Good,1500.00,2\n${code}R2,Bad rate,12abc,2\n${code}R3,Float,1500.999,2\n`;
    const r = await runImport(hr, "room_types", csv, { commit: true });
    expect(r.committed).toBe(false);
    expect(r.errors.map((e) => e.row)).toEqual([3, 4]);
    expect(await prisma.roomType.count({ where: { code: { startsWith: code } } })).toBe(0);
  });
  it("reports missing references and duplicate keys", async () => {
    const r = await runImport(hr, "rooms", `number,floor,typeCode\n${code}1,1,NOPE\n`, { commit: true });
    expect(r.errors[0].message).toMatch(/Room type "NOPE" does not exist/);
    const d = await runImport(hr, "departments", `code,name\nX${code},a\nX${code},b\n`, { commit: true });
    expect(d.errors[0].message).toMatch(/Duplicate/);
  });
  it("rejects wrong or missing columns", async () => {
    const r = await runImport(hr, "items", `code,name\nA,B\n`, { commit: true });
    expect(r.errors[0].message).toMatch(/Missing column/);
  });
  it("imports items with exact decimal money and defaults for empty cells", async () => {
    await runImport(hr, "units", `code,name\nu${code},Unit\n`, { commit: true });
    await runImport(hr, "item_categories", `code,name\nc${code},Cat\n`, { commit: true });
    const r = await runImport(hr, "items", `code,name,categoryCode,unitCode,cost,reorderLevel,isLiquor,active\n${code}-I,Thing,c${code},u${code},"1,234.50",,yes,\n`, { commit: true });
    expect(r.errors).toEqual([]);
    const it = (await prisma.item.findUnique({ where: { code: code + "-I" } }))!;
    expect(it.cost.toString()).toBe("1234.5");
    expect(it.reorderLevel.toString()).toBe("0");
    expect(it.isLiquor).toBe(true);
    expect(it.active).toBe(true); // empty "active" cell falls back to the default
  });
  it("employee import keeps salary exact and links departments", async () => {
    await runImport(hr, "departments", `code,name\nd${code},D\n`, { commit: true });
    const r = await runImport(hr, "employees", `code,name,departmentCode,joinDate,monthlySalary\n${code}-E,Asha,d${code},2025-03-01,18000.50\n`, { commit: true });
    expect(r.errors).toEqual([]);
    const e = (await prisma.employee.findUnique({ where: { code: code + "-E" }, include: { department: true } }))!;
    expect(e.monthlySalary!.toString()).toBe("18000.5");
    expect(e.department!.code).toBe("d" + code);
  });
});
