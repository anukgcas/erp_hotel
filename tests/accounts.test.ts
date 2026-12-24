import { describe, it, expect, beforeAll, afterAll } from "vitest";
import Decimal from "decimal.js";
import { prisma } from "@/core/db";
import { decide } from "@/core/approvals";
import { setSetting } from "@/core/settings";
import { saveAttachment } from "@/core/files";
import { addDays, d, iso, todayStr } from "@/core/dates";
import { fo, rest, accounts as ac, stock } from "@/modules";
import { makeUser } from "./helpers";

const RUN = Date.now().toString(36).toUpperCase();
const today = () => d(todayStr());
const day = (n: number) => iso(addDays(today(), n));
let u: Record<string, any> = {};
let acct: any;
const bal = async (k: string) => (await ac.accountBalance(prisma, k)).toString();
const png = { type: "image/png", size: 8, bytes: async () => new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]) };
const bill = async (who: any) => (await saveAttachment(who, "Expense", "t" + Math.random(), png)).id;

beforeAll(async () => {
  u.acct = await makeUser("ac_acct", ["accountant"]);
  u.owner = await makeUser("ac_owner", ["owner"]);
  u.desk = await makeUser("ac_desk", ["front_desk"]);
  u.bar = await makeUser("ac_bar", ["bar_staff"]);
  await ac.syncPostings(); // start from a clean, caught-up state
  acct = Object.fromEntries((await prisma.account.findMany()).map((a) => [a.sysKey, a]));
});
afterAll(async () => { await setSetting(u.owner, "accounts.expense_approval_from", null); await setSetting(u.owner, "accounts.petty_cash_limit", null); });

describe("the books", () => {
  it("a voucher must balance, in the app and in the database", async () => {
    await expect(ac.postJournal(u.acct, { date: day(0), narration: "bad", lines: [{ accountId: acct.CASH.id, debit: "100" }, { accountId: acct.REV_OTHER.id, credit: "90" }] })).rejects.toThrow(/does not balance/);
    await expect(ac.postJournal(u.acct, { date: day(0), narration: "", lines: [{ accountId: acct.CASH.id, debit: "1" }, { accountId: acct.REV_OTHER.id, credit: "1" }] })).rejects.toThrow(/narration/);
    // straight into the database, around the app
    await expect(prisma.$transaction(async (tx) => {
      const v = await tx.voucher.create({ data: { number: "RAW-" + RUN, date: today(), kind: "JOURNAL", narration: "x" } });
      await tx.voucherLine.create({ data: { voucherId: v.id, accountId: acct.CASH.id, debit: "50" } });
    })).rejects.toThrow(/balance/);
  });

  it("entries cannot be edited or deleted; a correction is a new voucher and both stay", async () => {
    const v = await ac.postJournal(u.acct, { date: day(0), narration: "Owner capital in " + RUN, lines: [{ accountId: acct.BANK.id, debit: "5000" }, { accountId: acct.CAPITAL.id, credit: "5000" }] });
    await expect(prisma.voucher.update({ where: { id: v.id }, data: { narration: "changed" } })).rejects.toThrow();
    await expect(prisma.voucherLine.deleteMany({ where: { voucherId: v.id } })).rejects.toThrow();
    const before = await bal("BANK");
    const rv = await ac.reverseVoucher(u.acct, v.id, "Wrong head");
    expect(new Decimal(before).minus(await bal("BANK")).toString()).toBe("5000");
    expect(rv.reversesId).toBe(v.id);
    await expect(ac.reverseVoucher(u.acct, v.id, "again")).rejects.toThrow(/already been corrected/);
    expect(await prisma.voucher.count({ where: { id: v.id } })).toBe(1);
  });

  it("guest stays, payments and restaurant bills reach the books by themselves, once", async () => {
    await prisma.cashShift.updateMany({ where: { desk: "FRONT_DESK", status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date() } });
    await fo.openShift(u.desk, "FRONT_DESK", "0");
    const t = await prisma.roomType.create({ data: { code: "AC" + RUN, name: "t", baseRate: "1000" } });
    const room = await prisma.room.create({ data: { number: "AC-" + RUN, typeId: t.id } });
    const revBefore = new Decimal(await bal("REV_ROOM")), cashBefore = new Decimal(await bal("CASH")), arBefore = new Decimal(await bal("GUEST_AR"));
    const b = await fo.createBooking(u.desk, { guest: { name: "Acc Guest " + RUN, phone: "98" + Math.floor(Math.random() * 1e8) }, source: "WALK_IN", checkIn: day(0), checkOut: day(1), roomIds: [room.id] });
    await fo.checkIn(u.desk, b.booking.id, { idType: "ID", idNumber: "1" });
    await fo.postCharge(u.desk, b.folio.id, { kind: "EXTRA", description: "Laundry", amount: "200" });
    await fo.checkOut(u.desk, b.booking.id, [{ method: "CASH", amount: "1200" }]);
    const first = await ac.syncPostings();
    expect(first["guest charges"]).toBeGreaterThanOrEqual(2);
    const second = await ac.syncPostings();
    expect(Object.keys(second).length).toBe(0); // nothing is posted twice
    expect(new Decimal(await bal("REV_ROOM")).minus(revBefore).toString()).toBe("1000");
    expect(new Decimal(await bal("CASH")).minus(cashBefore).toString()).toBe("1200");
    expect(new Decimal(await bal("GUEST_AR")).minus(arBefore).toString()).toBe("0"); // guest owes nothing after paying
    // restaurant bill
    await prisma.cashShift.updateMany({ where: { desk: "REST", status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date() } });
    await fo.openShift(u.desk, "REST", "0");
    const tbl = await prisma.diningTable.create({ data: { outlet: "REST", name: "AC" + RUN } });
    const mi = await prisma.menuItem.create({ data: { outlet: "REST", category: "t", name: "Dish " + RUN, price: "300.00", taxKind: "food" } });
    const o = await rest.placeOrder(u.desk, { outlet: "REST", tableId: tbl.id, source: "STAFF", lines: [{ menuItemId: mi.id, qty: 2 }] });
    await rest.confirmOrder(u.desk, o.id, {});
    const foodBefore = new Decimal(await bal("REV_FOOD")), clr = new Decimal(await bal("SALES_CLEARING"));
    await rest.settleBill(u.desk, o.billId!, [{ method: "UPI", amount: "600", reference: "U" + RUN }]);
    await ac.syncPostings();
    expect(new Decimal(await bal("REV_FOOD")).minus(foodBefore).toString()).toBe("600");
    expect(new Decimal(await bal("SALES_CLEARING")).minus(clr).toString()).toBe("0");
  });

  it("the trial balance always balances, and so does the balance sheet", async () => {
    const tb = await ac.trialBalance(day(3));
    expect(tb.balanced).toBe(true);
    expect((await ac.balanceSheet(day(3))).balanced).toBe(true);
  });
});

describe("expenses, petty cash, bank matching", () => {
  it("an expense needs its bill attached; a look-alike is flagged; petty cash limits apply", async () => {
    await expect(ac.recordExpense(u.acct, { date: day(0), accountId: acct.EXP_GENERAL.id, payee: "Shop", amount: "100", paidFrom: "CASH", narration: "x" })).rejects.toThrow(/Attach the bill/);
    const dept = await prisma.department.upsert({ where: { code: "ACC" }, create: { code: "ACC", name: "Accounts" }, update: {} });
    const before = new Decimal(await bal("EXP_GENERAL"));
    const e1 = await ac.recordExpense(u.acct, { date: day(0), accountId: acct.EXP_GENERAL.id, departmentId: dept.id, payee: "Stationers " + RUN, amount: "250", taxAmount: "0", paidFrom: "CASH", narration: "Paper", attachmentId: await bill(u.acct) });
    expect(new Decimal(await bal("EXP_GENERAL")).minus(before).toString()).toBe("250");
    const e2 = await ac.recordExpense(u.acct, { date: day(0), accountId: acct.EXP_GENERAL.id, payee: "stationers " + RUN, amount: "250", paidFrom: "CASH", narration: "Paper again", attachmentId: await bill(u.acct) });
    expect(e2.possibleDuplicateOfId).toBe(e1.id);
    expect(await prisma.alert.count({ where: { type: "DUPLICATE_EXPENSE", entityId: e2.id } })).toBe(1);
    await expect(ac.recordExpense(u.acct, { date: day(0), accountId: acct.CASH.id, payee: "x", amount: "1", paidFrom: "CASH", narration: "x", attachmentId: await bill(u.acct) })).rejects.toThrow(/expense account/);
    // petty cash
    await expect(ac.recordExpense(u.acct, { date: day(0), accountId: acct.EXP_GENERAL.id, payee: "Tea " + RUN, amount: "10000000", paidFrom: "PETTY", narration: "x", attachmentId: await bill(u.acct) })).rejects.toThrow(/Not enough petty cash/);
    const pc = await ac.requestPettyCash(u.acct, "500", "Float " + RUN);
    await decide(u.owner, (await prisma.approvalRequest.findFirstOrThrow({ where: { entityId: pc.id } })).id, "APPROVED", "");
    expect(Number(await bal("PETTY"))).toBeGreaterThanOrEqual(500);
    await setSetting(u.owner, "accounts.petty_cash_limit", 100);
    await expect(ac.recordExpense(u.acct, { date: day(0), accountId: acct.EXP_GENERAL.id, payee: "Tea2 " + RUN, amount: "150", paidFrom: "PETTY", narration: "x", attachmentId: await bill(u.acct) })).rejects.toThrow(/at most/);
  });

  it("large expenses wait for approval and reach the books only then", async () => {
    await setSetting(u.owner, "accounts.expense_approval_from", 5000);
    const before = new Decimal(await bal("EXP_MAINT"));
    const e = await ac.recordExpense(u.acct, { date: day(0), accountId: acct.EXP_MAINT.id, payee: "Big AC repair " + RUN, amount: "8000", paidFrom: "BANK", narration: "Compressor", attachmentId: await bill(u.acct) });
    expect(e.status).toBe("PENDING_APPROVAL");
    expect(new Decimal(await bal("EXP_MAINT")).minus(before).toString()).toBe("0");
    await decide(u.owner, (await prisma.approvalRequest.findFirstOrThrow({ where: { entityId: e.id } })).id, "APPROVED", "");
    expect(new Decimal(await bal("EXP_MAINT")).minus(before).toString()).toBe("8000");
    expect((await prisma.expense.findUniqueOrThrow({ where: { id: e.id } })).status).toBe("POSTED");
    await setSetting(u.owner, "accounts.expense_approval_from", null);
  });

  it("bank statement lines match our payments by reference; the rest must be explained", async () => {
    const ref = "UPI" + RUN;
    await prisma.cashShift.updateMany({ where: { desk: "FRONT_DESK", status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date() } });
    await fo.openShift(u.desk, "FRONT_DESK", "0");
    const tbl = await prisma.diningTable.create({ data: { outlet: "REST", name: "BK" + RUN } });
    const mi = await prisma.menuItem.create({ data: { outlet: "REST", category: "t", name: "BkDish " + RUN, price: "111.00", taxKind: "food" } });
    const o = await rest.placeOrder(u.desk, { outlet: "REST", tableId: tbl.id, source: "STAFF", lines: [{ menuItemId: mi.id, qty: 1 }] });
    await rest.confirmOrder(u.desk, o.id, {});
    await prisma.cashShift.updateMany({ where: { desk: "REST", status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date() } });
    await fo.openShift(u.desk, "REST", "0");
    await rest.settleBill(u.desk, o.billId!, [{ method: "UPI", amount: "111", reference: ref }]);
    const csv = `date,description,amount,reference\n${day(0)},UPI settlement,111.00,${ref}\n${day(0)},Mystery credit,777.00,MYS${RUN}\nbadrow,,x,`;
    const r = await ac.importBankStatement(u.acct, acct.UPI.id, csv);
    expect(r.added).toBe(2); expect(r.bad.length).toBe(1); expect(r.matched).toBe(1);
    const again = await ac.importBankStatement(u.acct, acct.UPI.id, csv);
    expect(again.added).toBe(0); expect(again.skipped).toBe(2); // importing twice does not double up
    const lines = await prisma.bankStatementLine.findMany({ where: { accountId: acct.UPI.id, description: { in: ["UPI settlement", "Mystery credit"] }, reference: { in: [ref, "MYS" + RUN] } } });
    expect(lines.find((l) => l.reference === ref)!.status).toBe("MATCHED");
    const mys = lines.find((l) => l.reference === "MYS" + RUN)!;
    expect(mys.status).toBe("UNMATCHED");
    await expect(ac.explainStatementLine(u.acct, mys.id, "")).rejects.toThrow();
    await ac.explainStatementLine(u.acct, mys.id, "Deposit from owner's friend; journal passed");
    expect((await prisma.bankStatementLine.findUniqueOrThrow({ where: { id: mys.id } })).status).toBe("EXPLAINED");
  });
});

describe("companies, travel websites, loans, budgets, reports", () => {
  it("what a company owes falls when it pays, and cannot fall below zero", async () => {
    const corp = await prisma.corporateAccount.create({ data: { name: "Corp " + RUN, creditLimit: "10000" } });
    await prisma.$transaction(async (tx) => {
      const f = await tx.folio.findFirstOrThrow(); // any folio: only the CREDIT payment's corporate link matters here
      void f;
    });
    const room = await prisma.room.create({ data: { number: "CR-" + RUN, typeId: (await prisma.roomType.findFirstOrThrow()).id } });
    const b = await fo.createBooking(u.desk, { guest: { name: "Corp guest", phone: "97" + Math.floor(Math.random() * 1e8) }, source: "CORPORATE", corporateId: corp.id, checkIn: day(0), checkOut: day(1), roomIds: [room.id] });
    await fo.checkIn(u.desk, b.booking.id, { idType: "ID", idNumber: "1" });
    await fo.checkOut(u.desk, b.booking.id, []);
    const owed = await fo.corporateOutstanding(prisma, corp.id);
    expect(owed.gt(0)).toBe(true);
    await expect(ac.recordCorporateReceipt(u.acct, corp.id, { amount: owed.plus(1).toString(), method: "CASH", receivedOn: day(0) })).rejects.toThrow(/more than the company owes/);
    await ac.recordCorporateReceipt(u.acct, corp.id, { amount: owed.toString(), method: "BANK", reference: "NEFT" + RUN, receivedOn: day(0) });
    expect((await fo.corporateOutstanding(prisma, corp.id)).toString()).toBe("0");
  });

  it("a travel-website payout is booked with its commission and unknown bookings are flagged", async () => {
    const ch = await prisma.channel.upsert({ where: { code: "AC" + RUN }, create: { code: "AC" + RUN, name: "Site " + RUN }, update: {} });
    const bank = new Decimal(await bal("BANK")), com = new Decimal(await bal("EXP_OTA"));
    const p = await ac.recordOtaPayout(u.acct, { channelId: ch.id, reference: "PO" + RUN, receivedOn: day(0), bookings: [{ ref: "NOPE1" + RUN, amount: "1000" }, { ref: "NOPE2" + RUN, amount: "500" }], commission: "225" });
    expect(new Decimal(await bal("BANK")).minus(bank).toString()).toBe("1275");
    expect(new Decimal(await bal("EXP_OTA")).minus(com).toString()).toBe("225");
    expect((p.unmatched as string[]).length).toBe(2);
    expect(await prisma.alert.count({ where: { type: "OTA_PAYOUT_UNMATCHED", entityId: p.id } })).toBe(1);
    await expect(ac.recordOtaPayout(u.acct, { channelId: ch.id, reference: "PO" + RUN, receivedOn: day(0), bookings: [{ ref: "X", amount: "1" }], commission: "0" })).rejects.toThrow(); // same payout twice
  });

  it("a loan schedule repays exactly the principal; instalments are paid in order", async () => {
    const loan = await ac.createLoan(u.acct, { name: "Loan " + RUN, lender: "Bank", principal: "120000", annualRatePct: "12", months: 12, startDate: day(0), receivedInto: "BANK" });
    const ins = await prisma.loanInstalment.findMany({ where: { loanId: loan.id }, orderBy: { no: "asc" } });
    expect(ins.reduce((a, i) => a.plus(new Decimal(i.principal.toString())), new Decimal(0)).toString()).toBe("120000");
    expect(loan.emi.toString()).toBe("10661.85");
    await expect(ac.payInstalment(u.acct, ins[1].id, "BANK")).rejects.toThrow(/Pay in order/);
    const loansBefore = new Decimal(await bal("LOANS"));
    await ac.payInstalment(u.acct, ins[0].id, "BANK");
    expect(loansBefore.minus(await bal("LOANS")).toString()).toBe(ins[0].principal.toString());
    await expect(ac.payInstalment(u.acct, ins[0].id, "BANK")).rejects.toThrow(/already paid/);
  });

  it("department budgets are compared with spending; reports agree with the books", async () => {
    const dept = await prisma.department.create({ data: { code: "BU" + RUN.slice(-6), name: "Budget dept " + RUN } });
    const m = day(0).slice(0, 7);
    await ac.setBudget(u.acct, dept.id, m, "1000");
    await ac.recordExpense(u.acct, { date: day(0), accountId: acct.EXP_GENERAL.id, departmentId: dept.id, payee: "Bud " + RUN, amount: "1500", paidFrom: "CASH", narration: "over", attachmentId: await bill(u.acct) });
    const row = (await ac.budgetVsActual(m)).find((r) => r.department.id === dept.id)!;
    expect(row.spent.toString()).toBe("1500"); expect(row.over).toBe(true);
    const pl = await ac.profitAndLoss(day(0), day(0));
    expect(pl.totalIncome.minus(pl.totalExpense).toString()).toBe(pl.profit.toString());
    const led = await ac.ledger(acct.EXP_GENERAL.id, day(0), day(0));
    expect(led.rows.length).toBeGreaterThan(0);
    const cf = await ac.cashFlow(day(0), day(0));
    expect(cf.opening.plus(cf.inflow).minus(cf.outflow).toString()).toBe(cf.closing.toString());
    const tr = await ac.taxReport(day(-30), day(30));
    expect(tr.payable.toString()).toBe(tr.outputTax.minus(tr.inputTax).toString());
    expect(ac.taxReportCsv(tr)).toContain("Net tax payable");
  });
});
