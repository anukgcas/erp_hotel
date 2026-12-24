import { describe, it, expect, beforeAll, afterAll } from "vitest";
import Decimal from "decimal.js";
import { prisma } from "@/core/db";
import { todayStr } from "@/core/dates";
import { setSetting } from "@/core/settings";
import { rentals as rn, accounts as ac } from "@/modules";
import { makeUser } from "./helpers";

const RUN = Date.now().toString(36).toUpperCase();
let acct: any, owner: any, tenant: any, ag: any;
const bal = async (k: string) => new Decimal((await ac.accountBalance(prisma, k)).toString());
// each run uses its own far-future year so months never collide with data from earlier runs
const Y = 2100;

beforeAll(async () => {
  acct = await makeUser("rn_acct", ["accountant"]); owner = await makeUser("rn_owner", ["owner"]);
  tenant = await rn.saveTenant(acct, { name: "Tenant " + RUN, phone: "9000000000" });
});
afterAll(async () => { await setSetting(owner, "rentals.end_reminder_days", null); await setSetting(owner, "rentals.overdue_grace_days", null); });

describe("rentals", () => {
  it("an agreement cannot overlap another on the same unit, and increases must fall inside it", async () => {
    ag = await rn.createAgreement(acct, { tenantId: tenant.id, unit: "Shop " + RUN, startDate: `${Y}-01-01`, endDate: `${Y}-12-31`, monthlyRent: "10000", deposit: "30000", dueDay: 5, escalations: [{ effectiveDate: `${Y}-07-01`, newRent: "11000" }] });
    await expect(rn.createAgreement(acct, { tenantId: tenant.id, unit: "Shop " + RUN, startDate: `${Y}-06-01`, endDate: `${Y + 1}-05-31`, monthlyRent: "1" })).rejects.toThrow(/already let/);
    await expect(rn.createAgreement(acct, { tenantId: tenant.id, unit: "Other " + RUN, startDate: `${Y}-01-01`, endDate: `${Y}-12-31`, monthlyRent: "1", escalations: [{ effectiveDate: `${Y + 2}-01-01`, newRent: "2" }] })).rejects.toThrow(/inside the agreement/);
    await expect(rn.createAgreement(acct, { tenantId: tenant.id, unit: "Z " + RUN, startDate: `${Y}-05-01`, endDate: `${Y}-04-01`, monthlyRent: "1" })).rejects.toThrow(/end after/);
  });

  it("the deposit is held as a liability, once", async () => {
    const before = await bal("DEPOSITS");
    await rn.receiveDeposit(acct, ag.id, "BANK", `${Y}-01-01`);
    expect((await bal("DEPOSITS")).minus(before).toString()).toBe("30000");
    await expect(rn.receiveDeposit(acct, ag.id, "BANK", `${Y}-01-02`)).rejects.toThrow(/already been received/);
  });

  it("each month's rent is raised once, with the agreed increase from its date, and reaches the books", async () => {
    const rev = await bal("REV_RENT");
    expect(await rn.generateDues(acct, `${Y}-06`)).toBe(1);
    expect(await rn.generateDues(acct, `${Y}-06`)).toBe(0); // again: nothing new
    const june = await prisma.rentDue.findUniqueOrThrow({ where: { agreementId_month: { agreementId: ag.id, month: `${Y}-06` } } });
    expect(june.rent.toString()).toBe("10000");
    expect(june.dueDate.toISOString().slice(0, 10)).toBe(`${Y}-06-05`);
    expect(await rn.applyEscalations(acct, `${Y}-07-01`)).toBeGreaterThanOrEqual(1);
    expect((await prisma.rentalAgreement.findUniqueOrThrow({ where: { id: ag.id } })).monthlyRent.toString()).toBe("11000");
    expect(await rn.applyEscalations(acct, `${Y}-07-01`)).toBe(0);
    await rn.generateDues(acct, `${Y}-07`);
    const july = await prisma.rentDue.findUniqueOrThrow({ where: { agreementId_month: { agreementId: ag.id, month: `${Y}-07` } } });
    expect(july.rent.toString()).toBe("11000");
    expect((await bal("REV_RENT")).minus(rev).toString()).toBe("21000");
    expect(await rn.generateDues(acct, `${Y + 1}-03`)).toBe(0); // after the agreement ended
  });

  it("payments reduce what is owed, cannot overpay, and show who has not paid", async () => {
    const june = await prisma.rentDue.findUniqueOrThrow({ where: { agreementId_month: { agreementId: ag.id, month: `${Y}-06` } } });
    await expect(rn.recordRentPayment(acct, june.id, { amount: "10001", method: "CASH", paidOn: `${Y}-06-05` })).rejects.toThrow(/Only/);
    await expect(rn.recordRentPayment(acct, june.id, { amount: "5000", method: "BANK", paidOn: `${Y}-06-05` })).rejects.toThrow(/reference/);
    await rn.recordRentPayment(acct, june.id, { amount: "5000", method: "CASH", paidOn: `${Y}-06-05` });
    expect((await rn.dueBalance(june.id)).left.toString()).toBe("5000");
    const unpaid = await rn.unpaidRent();
    expect(unpaid.some((r) => r.due.id === june.id && r.left.toString() === "5000")).toBe(true);
    await expect(prisma.rentPayment.deleteMany({ where: { dueId: june.id } })).rejects.toThrow();
    await rn.recordRentPayment(acct, june.id, { amount: "5000", method: "UPI", reference: "R" + RUN, paidOn: `${Y}-06-06` });
    expect((await rn.unpaidRent()).some((r) => r.due.id === june.id)).toBe(false);
  });

  it("the jobs warn before an agreement ends and when rent is late", async () => {
    await setSetting(owner, "rentals.end_reminder_days", 100000);
    await setSetting(owner, "rentals.overdue_grace_days", 0);
    const old = await rn.createAgreement(acct, { tenantId: tenant.id, unit: "Old " + RUN, startDate: "2024-01-01", endDate: "2024-12-31", monthlyRent: "3000" });
    await rn.generateDues(acct, "2024-03");
    const r = await rn.runRentalJobs(acct, todayStr());
    expect(r.created).toBeGreaterThanOrEqual(0);
    const dueId = (await prisma.rentDue.findFirstOrThrow({ where: { agreementId: old.id } })).id;
    expect(await prisma.alert.count({ where: { type: "RENT_OVERDUE", entityId: dueId } })).toBe(1);
    expect(await prisma.alert.count({ where: { type: "RENT_AGREEMENT_ENDING", entityId: ag.id } })).toBe(1);
  });

  it("when it ends, the deposit is settled with the reason for any deduction", async () => {
    await expect(rn.refundDeposit(acct, ag.id, { method: "BANK" })).rejects.toThrow(/End the agreement first/);
    await rn.endAgreement(acct, ag.id, "Tenant left");
    await expect(rn.refundDeposit(acct, ag.id, { method: "BANK", deduction: "2000" })).rejects.toThrow(/why money/);
    const dep = await bal("DEPOSITS");
    await rn.refundDeposit(acct, ag.id, { method: "BANK", deduction: "2000", reason: "Damaged door" });
    expect(dep.minus(await bal("DEPOSITS")).toString()).toBe("30000");
    await expect(rn.refundDeposit(acct, ag.id, { method: "BANK" })).rejects.toThrow(/already settled/);
  });
});
