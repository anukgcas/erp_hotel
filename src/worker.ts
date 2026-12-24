// Background worker. Every minute: check the internet, send queued WhatsApp / travel-website updates, keep the books up to date.
// Every hour: the daily housekeeping of each department (all of it safe to repeat).
export async function startWorker() {
  if (process.env.DISABLE_WORKER === "true") return;
  const g = globalThis as any; if (g.__erpWorker) return; g.__erpWorker = true;
  const guard = async (name: string, fn: () => Promise<unknown>) => { try { await fn(); } catch (e) { console.error(`worker: ${name} failed`, e); } };
  const minute = async () => {
    const { checkInternet } = await import("@/core/connectivity");
    const { processOutbox } = await import("@/core/outbox");
    const m = await import("@/modules");
    const st = await checkInternet({ maxAgeSec: 30 }).catch(() => null);
    if (st?.online) await guard("outbox", () => processOutbox());
    await guard("stale channels", () => m.ota.checkStaleChannels());
    await guard("books", () => m.accounts.syncPostings());
    await guard("task reminders", () => m.tasks.runTaskReminders());
    await guard("channels", () => m.messaging.syncDepartmentChannels());
  };
  const hour = async () => {
    const m = await import("@/modules");
    const { todayStr, addDays, d, iso } = await import("@/core/dates");
    const sys = { id: "system", name: "System" };
    const yesterday = iso(addDays(d(todayStr()), -1));
    await guard("attendance", async () => { await m.staff.computeAttendance(yesterday); await m.staff.computeAttendance(todayStr()); });
    await guard("rent", () => m.rentals.runRentalJobs(sys));
    await guard("service schedules", () => m.maint.runSchedules());
    await guard("escalation", () => m.maint.escalateOverdue());
    await guard("amc", () => m.maint.warnAmcEnding());
    await guard("recurring faults", () => m.maint.recurringFaults());
    await guard("loans", () => m.accounts.remindLoans());
    await guard("receivables", () => m.accounts.remindReceivables());
    await guard("daily checks", () => m.oversight.runDailyChecks(sys));
    await guard("daily tasks", () => m.tasks.generateTasks(todayStr()));
    await guard("reward points", () => m.crm.syncRewards());
    await guard("document reminders", () => m.documents.runDocumentReminders());
  };
  setInterval(() => void guard("minute", minute), 60_000);
  setInterval(() => void guard("hour", hour), 3_600_000);
  setTimeout(() => void guard("hour", hour), 30_000);
}
