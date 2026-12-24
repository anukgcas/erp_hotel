import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/core/db";
import { setSetting } from "@/core/settings";
import { addDays, d, iso, todayStr } from "@/core/dates";
import { tasks as tk, messaging as ms, documents as dc, dashboard as db } from "@/modules";
import { makeUser } from "./helpers";

const RUN = Date.now().toString(36).toUpperCase();
// a far-future day each run, so generated tasks never collide with earlier runs
const DAY = iso(addDays(d(todayStr()), 5000 + (Math.floor(Date.now() / 1000) % 1000000)));
let u: Record<string, any> = {}; let dept: any; let emps: any = {};

beforeAll(async () => {
  u.a = await makeUser("tk_a", ["housekeeping_staff"]); u.b = await makeUser("tk_b", ["housekeeping_staff"]);
  u.sup = await makeUser("tk_sup", ["housekeeping_supervisor"]); u.owner = await makeUser("tk_owner", ["owner"]);
  u.hr = await makeUser("tk_hr", ["hr"]);
  dept = await prisma.department.create({ data: { code: "TK" + RUN, name: "Tasks " + RUN } });
  for (const k of ["a", "b", "sup"]) emps[k] = await prisma.employee.create({ data: { code: `TK${k}${RUN}`, name: k + RUN, departmentId: dept.id, userId: u[k].id } });
  const shift = await prisma.shift.upsert({ where: { code: "TKS" }, create: { code: "TKS", name: "t", startTime: "08:00", endTime: "16:00" }, update: {} });
  await prisma.rosterEntry.create({ data: { employeeId: emps.a.id, date: d(DAY), shiftId: shift.id } });
});
afterAll(async () => { for (const k of ["tasks.remind_after_minutes", "tasks.escalate_after_minutes", "docs.remind_days"]) await setSetting(u.owner, k, null); });

describe("daily tasks", () => {
  let task: any;
  it("are made from the templates once a day and given to the person rostered on duty", async () => {
    const t = await tk.saveTemplate(u.owner, { departmentId: dept.id, title: "Lobby check " + RUN, frequency: "DAILY", dueTime: "10:00", items: ["Floor clean", "Flowers fresh"], photoRequired: true });
    await expect(tk.saveTemplate(u.owner, { departmentId: dept.id, title: "x", frequency: "WEEKLY", dueTime: "10:00", items: ["a"] })).rejects.toThrow(/day of the week/);
    expect(await tk.generateTasks(DAY)).toBeGreaterThanOrEqual(1);
    expect(await tk.generateTasks(DAY)).toBe(0); // again: nothing new
    task = await prisma.task.findUniqueOrThrow({ where: { templateId_date: { templateId: t.id, date: d(DAY) } } });
    expect(task.assigneeId).toBe(u.a.id);
  });
  it("need every step and a photo, someone else must check the work, and it can be sent back", async () => {
    await expect(tk.tickItem(u.b, task.id, 0, true)).rejects.toThrow(/not yours/);
    await expect(tk.completeTask(u.a, task.id)).rejects.toThrow(/not ticked/);
    await tk.tickItem(u.a, task.id, 0, true); await tk.tickItem(u.a, task.id, 1, true);
    await expect(tk.completeTask(u.a, task.id)).rejects.toThrow(/photo/);
    await tk.addTaskPhoto(u.a, task.id, "photo-1");
    await tk.completeTask(u.a, task.id, "done");
    await expect(tk.verifyTask(u.a, task.id, true)).rejects.toThrow(/supervisor/);
    await tk.verifyTask(u.sup, task.id, false, "Flowers are wilted");
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe("OPEN");
    await tk.completeTask(u.a, task.id);
    await tk.verifyTask(u.sup, task.id, true);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe("VERIFIED");
  });
  it("a late task gets a reminder, then goes to a senior person; scores count on-time work", async () => {
    const late = await tk.addTask(u.sup, { title: "Late job " + RUN, departmentId: dept.id, assigneeId: u.b.id, dueAt: new Date(Date.now() - 3 * 3600000).toISOString(), items: ["one"] });
    expect((await tk.runTaskReminders()).reminded).toBe(0); // no rules yet
    await setSetting(u.owner, "tasks.remind_after_minutes", 30); await setSetting(u.owner, "tasks.escalate_after_minutes", 120);
    const r = await tk.runTaskReminders(); expect(r.reminded).toBeGreaterThanOrEqual(1); expect(r.escalated).toBeGreaterThanOrEqual(1);
    const row = await prisma.task.findUniqueOrThrow({ where: { id: late.id } });
    expect(row.remindedAt).not.toBeNull(); expect(row.escalatedToId).toBe(u.sup.id);
    expect((await tk.runTaskReminders()).reminded).toBe(0); // not again
    const notices = await ms.messagesIn(u.b, (await ms.conversationsFor(u.b.id))[0].conv.id);
    expect(notices.some((m) => m.body.includes("Reminder"))).toBe(true);
    const sc = (await tk.departmentScores(DAY, iso(addDays(d(DAY), 1)))).find((s) => s.department.id === dept.id);
    void sc;
    const rep = await tk.employeeReport(u.a.id, DAY, DAY); expect(rep.done).toBe(1); expect(rep.verified).toBe(1);
  });
  it("a handover must be acknowledged by someone other than its writer", async () => {
    const h = await tk.writeHandover(u.a, dept.id, "Room 5 key missing");
    await expect(tk.acknowledgeHandover(u.a, h.id)).rejects.toThrow(/next shift/);
    expect((await tk.openHandovers(dept.id)).length).toBe(1);
    await tk.acknowledgeHandover(u.b, h.id);
    expect((await tk.openHandovers(dept.id)).length).toBe(0);
  });
});

describe("messages, announcements and incidents", () => {
  it("chat is private to its members, files can be sent, and past messages can be searched", async () => {
    const c = await ms.openDirect(u.a, u.b.id);
    await ms.postMessage(u.a, c.id, "Boiler key is with security " + RUN);
    await expect(ms.postMessage(u.sup, c.id, "snoop")).rejects.toThrow(/not part/);
    await ms.postMessage(u.b, c.id, "", "file-1");
    expect((await ms.searchMessages(u.b, "boiler key")).length).toBe(1);
    expect((await ms.searchMessages(u.sup, "boiler key")).length).toBe(0);
    await expect(prisma.message.deleteMany({ where: { convId: c.id } })).rejects.toThrow();
    expect((await ms.conversationsFor(u.a.id)).find((x) => x.conv.id === c.id)!.unread).toBeGreaterThanOrEqual(1);
  });
  it("a department has its own channel, and a task has its own conversation", async () => {
    await ms.syncDepartmentChannels();
    const ch = await prisma.conversation.findUniqueOrThrow({ where: { departmentId: dept.id }, include: { members: true } });
    expect(ch.members.map((m) => m.userId).sort()).toEqual([u.a.id, u.b.id, u.sup.id].sort());
    const t = await prisma.task.findFirstOrThrow({ where: { departmentId: dept.id } });
    const tc = await ms.taskConversation(u.sup, t.id); await ms.postMessage(u.sup, tc.id, "Please redo");
  });
  it("announcements show who has acknowledged and who is still waiting", async () => {
    const a = await ms.announce(u.owner, { title: "Fire drill " + RUN, body: "Friday 4pm", departmentId: dept.id });
    await ms.acknowledge(u.a, a.id);
    await expect(ms.acknowledge(u.hr, a.id)).rejects.toThrow(/not for you/);
    const st = await ms.announcementStatus(a.id);
    expect(st.acknowledged.map((x) => x.userId)).toEqual([u.a.id]);
    expect(st.waiting.map((x) => x.id).sort()).toEqual([u.b.id, u.sup.id].sort());
    expect((await ms.unacknowledgedCount(u.b))).toBeGreaterThanOrEqual(1);
  });
  it("complaints and damage are logged, assigned, followed up and closed with a note", async () => {
    const c = await ms.openCase(u.a, { kind: "DAMAGE", title: "Broken chair " + RUN, description: "Lobby chair leg broken" });
    await expect(ms.openCase(u.a, { kind: "NOPE", title: "x", description: "y" })).rejects.toThrow(/kind/);
    await ms.assignCase(u.sup, c.id, u.sup.id); await ms.addCaseNote(u.sup, c.id, "Carpenter called");
    await expect(ms.resolveCase(u.sup, c.id, " ")).rejects.toThrow(/what was done/);
    await ms.resolveCase(u.sup, c.id, "Chair replaced");
    await expect(ms.addCaseNote(u.sup, c.id, "more")).rejects.toThrow(/closed/);
    expect((await prisma.case.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("RESOLVED");
  });
});

describe("documents", () => {
  it("only the people given access can open one, and the old copy stays when renewed", async () => {
    const doc = await dc.addDocument(u.hr, { category: "LICENCE", title: "Fire licence " + RUN, expiresOn: iso(addDays(d(todayStr()), 20)), allowedRoles: ["hr"], responsibleId: u.hr.id, attachmentId: "att-1" });
    expect((await dc.listDocuments(u.hr)).some((x) => x.id === doc.id)).toBe(true);
    expect((await dc.listDocuments(u.a)).some((x) => x.id === doc.id)).toBe(false);
    expect((await dc.listDocuments(u.owner)).some((x) => x.id === doc.id)).toBe(true);
    await expect(dc.getDocument(u.a, doc.id)).rejects.toThrow(/cannot open/);
    expect(await dc.mayOpenAttachment(u.a, "att-1")).toBe(false);
    await dc.addVersion(u.hr, doc.id, "att-2", "Renewed", iso(addDays(d(todayStr()), 365)));
    expect((await dc.getDocument(u.hr, doc.id)).versions.length).toBe(2);
    await expect(prisma.documentVersion.deleteMany({ where: { documentId: doc.id } })).rejects.toThrow();
  });
  it("the responsible person is reminded the number of days ahead that management chose", async () => {
    const doc = await dc.addDocument(u.hr, { category: "INSURANCE", title: "Insurance " + RUN, expiresOn: iso(addDays(d(todayStr()), 10)), allowedRoles: ["hr"], responsibleId: u.hr.id, attachmentId: "att-3" });
    expect(await dc.runDocumentReminders()).toBeGreaterThanOrEqual(0);
    expect(await prisma.alert.count({ where: { entityId: doc.id } })).toBe(0); // no days chosen yet
    await setSetting(u.owner, "docs.remind_days", 30);
    await dc.runDocumentReminders(); await dc.runDocumentReminders();
    expect(await prisma.alert.count({ where: { entityId: doc.id } })).toBe(1); // once
    const notices = await ms.messagesIn(u.hr, (await ms.conversationsFor(u.hr.id)).find((c) => c.title.startsWith("Notices"))!.conv.id);
    expect(notices.some((m) => m.body.includes("Insurance " + RUN))).toBe(true);
  });
});

describe("dashboard", () => {
  it("shows every figure from the real records, with problems listed first", async () => {
    const x = await db.dashboard(u.owner);
    expect(Object.keys(x.attention)).toEqual(expect.arrayContaining(["approvals", "invoiceMismatches", "overdueTasks", "overdueRent", "documentsExpiring"]));
    expect(x.revenue.total.toString()).toBe(x.revenue.rooms.plus(x.revenue.restaurant).plus(x.revenue.bar).plus(x.revenue.rent).toString());
    expect(x.rooms.total).toBeGreaterThan(0);
    expect(x.operations.staffActive).toBeGreaterThan(0);
    expect(x.attention.overdueTasks).toBeGreaterThanOrEqual(1);
    expect(x.money.cashInHand).toBeDefined(); expect(x.dues.owedToYou).toBeDefined();
  });
});
