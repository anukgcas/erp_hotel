import Decimal from "decimal.js";
import { prisma } from "@/core/db";
import { todayStr, d, iso, addDays } from "@/core/dates";
import { pendingFor } from "@/core/approvals";
import type { SessionUser } from "@/core/auth";
import { dailyReport } from "../oversight";
import { accountBalance, profitAndLoss } from "../accounts";
import { stockValue } from "../purchase";
import { unpaidRent } from "../rentals";
import { onDutyNow } from "../staff";

const D0 = new Decimal(0);
const dec = (v: { toString(): string } | null | undefined) => new Decimal((v ?? 0).toString());

// Everything on the owner's screen, worked out from the real records. Problems come first.
export async function dashboard(user: SessionUser, date = todayStr()) {
  const start = new Date(date + "T00:00:00+05:30"), end = new Date(iso(addDays(d(date), 1)) + "T00:00:00+05:30");
  const monthStart = date.slice(0, 8) + "01";
  const [daily, pending, alerts] = await Promise.all([dailyReport(date), pendingFor(user), prisma.alert.findMany({ where: { status: { not: "ACCEPTED" } }, orderBy: { createdAt: "desc" }, take: 60 })]);

  const [mismatch, unmatchedBank, overdueTasks, lateTasks, escalatedTickets, unreviewedOutages, openHandovers, openCases, expiringDocs] = await Promise.all([
    prisma.vendorInvoice.count({ where: { status: "MISMATCH" } }),
    prisma.bankStatementLine.count({ where: { status: "UNMATCHED" } }),
    prisma.task.count({ where: { status: "OPEN", dueAt: { lt: new Date() } } }),
    prisma.task.count({ where: { status: "DONE" } }),
    prisma.ticket.count({ where: { status: { not: "CLOSED" }, escalationLevel: { gt: 0 } } }),
    prisma.outage.count({ where: { endedAt: { not: null }, reviewedAt: null } }),
    prisma.handover.count({ where: { ackAt: null } }),
    prisma.case.count({ where: { status: { not: "RESOLVED" } } }),
    prisma.document.count({ where: { archived: false, expiresOn: { lte: addDays(d(date), 30) } } }),
  ]);
  const rent = await unpaidRent(); const rentOverdue = rent.filter((r) => r.overdue && r.left.gt(0));
  const rentToday = (await prisma.rentPayment.findMany({ where: { paidOn: d(date) } })).reduce((a, p) => a.plus(dec(p.amount)), D0);

  const [cash, petty, bank, upi, card, guestAr, corpAr, rentAr, ap] = await Promise.all(["CASH", "PETTY", "BANK", "UPI", "CARD", "GUEST_AR", "CORP_AR", "RENT_AR", "AP"].map((k) => accountBalance(prisma, k)));
  const [todayPl, monthPl] = await Promise.all([profitAndLoss(date, date), profitAndLoss(monthStart, date)]);
  const vendorsDue = await prisma.vendorInvoice.findMany({ where: { status: "MATCHED" }, include: { vendor: true } });
  const stock = await stockValue();
  const [active, inNow, present, absent] = await Promise.all([
    prisma.employee.count({ where: { status: "ACTIVE" } }), onDutyNow(),
    prisma.attendanceDay.count({ where: { date: d(date), status: { in: ["PRESENT", "LATE", "HALF_DAY"] } } }),
    prisma.attendanceDay.count({ where: { date: d(date), status: { in: ["ABSENT", "MISSING_PUNCH"] } } }),
  ]);
  void start; void end; void vendorsDue;

  const revenue = { rooms: daily.roomRevenue, restaurant: daily.restaurantSales, bar: daily.barSales, rent: rentToday };
  return {
    date, alerts: [...alerts].sort((a, b) => ({ HIGH: 0, MEDIUM: 1, LOW: 2 } as Record<string, number>)[a.severity] - ({ HIGH: 0, MEDIUM: 1, LOW: 2 } as Record<string, number>)[b.severity]),
    attention: { approvals: pending.length, invoiceMismatches: mismatch, unmatchedBankLines: unmatchedBank, overdueTasks, tasksToCheck: lateTasks, escalatedFaults: escalatedTickets, overdueRent: rentOverdue.length, outagesToReview: unreviewedOutages, handoversWaiting: openHandovers, openCases, documentsExpiring: expiringDocs },
    revenue: { ...revenue, total: Object.values(revenue).reduce((a, v) => a.plus(v), D0) },
    rooms: { occupancyPct: daily.occupancyPct, arr: daily.arr, revPar: daily.revPar, sold: daily.roomsSold, total: daily.totalRooms, arrivals: daily.arrivals, departures: daily.departures },
    money: { expensesToday: todayPl.totalExpense, cashInHand: cash.plus(petty), bank: { bank, upi, card, total: bank.plus(upi).plus(card) }, monthProfit: monthPl.profit, monthIncome: monthPl.totalIncome },
    dues: { owedToYou: guestAr.plus(corpAr).plus(rentAr), owedByYou: ap, detail: { guests: guestAr, corporate: corpAr, rent: rentAr } },
    operations: { stockValue: stock.total, staffActive: active, staffIn: inNow.length, present, absent },
  };
}
