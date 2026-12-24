"use server";
import { requirePermission } from "@/core/rbac";
import { getUser } from "@/lib/session";
import { guard, s, actor } from "@/lib/guard";
import { saveAttachment } from "@/core/files";
import { crm, tasks, messaging, documents } from "@/modules";

const u = async (perm: string) => requirePermission(await getUser(), perm);
async function upload(f: FormData, field: string, who: { id: string; name: string }, entity: string) {
  const file = f.get(field) as File | null; if (!file || !file.size) return undefined;
  return (await saveAttachment(who, entity, "pending", { type: file.type, size: file.size, bytes: async () => new Uint8Array(await file.arrayBuffer()) })).id;
}
const lines = (x: string) => x.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const num = (x: string) => (x === "" ? undefined : Number(x));

// ============================================================ guests, rewards, offers
export async function saveGuestAction(f: FormData) {
  const w = await u("crm:manage"); const id = s(f, "id");
  return guard(`/crm/guest/${id}`, async () => { await crm.saveGuest(actor(w), id, { name: s(f, "name"), phone: s(f, "phone"), email: s(f, "email") }); return "Saved"; });
}
export async function consentAction(f: FormData) {
  const w = await u("crm:manage"); const id = s(f, "id");
  return guard(`/crm/guest/${id}`, async () => { await crm.setConsent(actor(w), id, s(f, "agreed") === "yes"); return s(f, "agreed") === "yes" ? "Recorded: the guest agreed to receive offers" : "Offers stopped for this guest"; });
}
export async function rewardAdjustAction(f: FormData) {
  const w = await u("crm:rewards"); const id = s(f, "id");
  return guard(`/crm/guest/${id}`, async () => { await crm.requestRewardAdjustment(w, id, Number(s(f, "points")) * (s(f, "dir") === "use" ? -1 : 1), s(f, "reason")); return "Sent for approval. Points change only after someone else approves."; });
}
export async function attachGuestAction(f: FormData) {
  const w = await u("crm:manage"); const bill = s(f, "billId");
  return guard(s(f, "back") || `/restaurant/bill/${bill}`, async () => { const g = await crm.attachGuestToBill(actor(w), bill, { name: s(f, "name"), phone: s(f, "phone") }); return `Bill linked to ${g.name}`; });
}
export async function createOfferAction(f: FormData) {
  const w = await u("crm:offers");
  return guard("/crm/offers", async () => {
    const o = await crm.createOffer(actor(w), { title: s(f, "title"), message: s(f, "message"), benefit: s(f, "benefit"), validFrom: s(f, "validFrom"), validTo: s(f, "validTo"), code: s(f, "code"), audience: { minVisits: num(s(f, "minVisits")), minSpend: num(s(f, "minSpend")), lapsedDays: num(s(f, "lapsedDays")), minPoints: num(s(f, "minPoints")), source: (s(f, "source") || "ANY") as any } });
    return `Offer ${o.code} saved. Check who will get it, then send.`;
  });
}
export async function sendOfferAction(f: FormData) {
  const w = await u("crm:offers");
  return guard("/crm/offers", async () => { const n = await crm.sendOffer(actor(w), s(f, "id")); return `Sent to ${n} guest(s) who agreed to offers`; });
}
export async function redeemOfferAction(f: FormData) {
  const w = await u("crm:manage"); const back = s(f, "back");
  return guard(back, async () => { const r = await crm.redeemOffer(actor(w), s(f, "code"), { bookingId: s(f, "bookingId") || undefined, billId: s(f, "billId") || undefined }); return `Offer recorded. The guest gets: ${r.benefit}. Apply any discount through the usual approval.`; });
}

// ============================================================ tasks
export async function saveTemplateAction(f: FormData) {
  const w = await u("tasks:manage");
  return guard("/tasks/manage", async () => { await tasks.saveTemplate(actor(w), { id: s(f, "id") || undefined, departmentId: s(f, "departmentId"), title: s(f, "title"), frequency: s(f, "frequency"), weekday: num(s(f, "weekday")) ?? null, monthDay: num(s(f, "monthDay")) ?? null, dueTime: s(f, "dueTime"), items: lines(String(f.get("items") ?? "")), photoRequired: s(f, "photo") === "yes", active: s(f, "active") !== "no" }); return "Task saved"; });
}
export async function generateTasksAction() {
  await u("tasks:manage");
  return guard("/tasks/manage", async () => { const n = await tasks.generateTasks(); return n ? `${n} task(s) made for today` : "Today's tasks were already made"; });
}
export async function addTaskAction(f: FormData) {
  const w = await u("tasks:verify");
  return guard("/tasks", async () => { await tasks.addTask(actor(w), { title: s(f, "title"), departmentId: s(f, "departmentId"), assigneeId: s(f, "assigneeId"), dueAt: s(f, "dueAt") ? new Date(s(f, "dueAt") + ":00+05:30").toISOString() : "", items: lines(String(f.get("items") ?? "")), photoRequired: s(f, "photo") === "yes" }); return "Task given"; });
}
export async function tickAction(f: FormData) {
  const w = await u("tasks:do"); const id = s(f, "id");
  return guard(`/tasks/${id}`, async () => { await tasks.tickItem(w, id, Number(s(f, "idx")), s(f, "done") === "yes"); });
}
export async function taskPhotoAction(f: FormData) {
  const w = await u("tasks:do"); const id = s(f, "id");
  return guard(`/tasks/${id}`, async () => { const a = await upload(f, "photo", actor(w), "Task"); if (!a) throw new Error("Choose a photo"); await tasks.addTaskPhoto(w, id, a); return "Photo added"; });
}
export async function completeTaskAction(f: FormData) {
  const w = await u("tasks:do"); const id = s(f, "id");
  return guard(`/tasks/${id}`, async () => { await tasks.completeTask(w, id, s(f, "note")); return "Done. A supervisor will check it."; });
}
export async function verifyTaskAction(f: FormData) {
  const w = await u("tasks:verify"); const id = s(f, "id");
  return guard(`/tasks/${id}`, async () => { await tasks.verifyTask(w, id, s(f, "ok") === "yes", s(f, "note")); return s(f, "ok") === "yes" ? "Checked and accepted" : "Sent back"; });
}
export async function handoverAction(f: FormData) {
  const w = await u("tasks:do");
  return guard("/tasks", async () => { await tasks.writeHandover(actor(w), s(f, "departmentId"), s(f, "notes")); return "Handover recorded"; });
}
export async function ackHandoverAction(f: FormData) {
  const w = await u("tasks:do");
  return guard("/tasks", async () => { await tasks.acknowledgeHandover(actor(w), s(f, "id")); return "Acknowledged"; });
}

// ============================================================ messages, announcements, cases
export async function sendMessageAction(f: FormData) {
  const w = await u("msg:use"); const c = s(f, "convId");
  return guard(`/messages?c=${c}`, async () => { const a = await upload(f, "file", actor(w), "Message"); await messaging.postMessage(actor(w), c, s(f, "body"), a); });
}
export async function startDirectAction(f: FormData) {
  const w = await u("msg:use");
  return guard("/messages", async () => { const c = await messaging.openDirect(actor(w), s(f, "userId")); return { to: `/messages?c=${c.id}` }; });
}
export async function openTaskChatAction(f: FormData) {
  const w = await u("msg:use");
  return guard(`/tasks/${s(f, "id")}`, async () => { const c = await messaging.taskConversation(w, s(f, "id")); return { to: `/messages?c=${c.id}` }; });
}
export async function announceAction(f: FormData) {
  const w = await u("msg:announce");
  return guard("/messages/announcements", async () => { await messaging.announce(actor(w), { title: s(f, "title"), body: s(f, "body"), departmentId: s(f, "departmentId") || null }); return "Announcement sent"; });
}
export async function ackAnnouncementAction(f: FormData) {
  const w = await u("msg:use");
  return guard("/messages/announcements", async () => { await messaging.acknowledge(actor(w), s(f, "id")); });
}
export async function openCaseAction(f: FormData) {
  const w = await u("cases:log");
  return guard("/cases", async () => { const c = await messaging.openCase(actor(w), { kind: s(f, "kind"), title: s(f, "title"), description: s(f, "description"), guestId: s(f, "guestId") || undefined, roomId: s(f, "roomId") || undefined, departmentId: s(f, "departmentId") || undefined }); return { to: `/cases?id=${c.id}`, msg: `${c.number} logged` }; });
}
export async function caseNoteAction(f: FormData) {
  const w = await u("cases:log"); const id = s(f, "id");
  return guard(`/cases?id=${id}`, async () => { await messaging.addCaseNote(actor(w), id, s(f, "text")); });
}
export async function assignCaseAction(f: FormData) {
  const w = await u("cases:manage"); const id = s(f, "id");
  return guard(`/cases?id=${id}`, async () => { await messaging.assignCase(actor(w), id, s(f, "assigneeId")); return "Assigned"; });
}
export async function resolveCaseAction(f: FormData) {
  const w = await u("cases:manage"); const id = s(f, "id");
  return guard(`/cases?id=${id}`, async () => { await messaging.resolveCase(actor(w), id, s(f, "text")); return "Closed"; });
}

// ============================================================ documents
export async function addDocumentAction(f: FormData) {
  const w = await u("docs:manage");
  return guard("/documents", async () => {
    const att = await upload(f, "file", actor(w), "Document"); if (!att) throw new Error("Attach the file");
    const d = await documents.addDocument(w, { category: s(f, "category"), title: s(f, "title"), reference: s(f, "reference"), expiresOn: s(f, "expiresOn") || undefined, remindDays: num(s(f, "remindDays")) ?? null, responsibleId: s(f, "responsibleId") || undefined, allowedRoles: f.getAll("roles").map(String), attachmentId: att });
    return { to: `/documents?id=${d.id}`, msg: "Document saved" };
  });
}
export async function addVersionAction(f: FormData) {
  const w = await u("docs:manage"); const id = s(f, "id");
  return guard(`/documents?id=${id}`, async () => { const att = await upload(f, "file", actor(w), "Document"); if (!att) throw new Error("Attach the file"); await documents.addVersion(w, id, att, s(f, "note"), s(f, "expiresOn") || undefined); return "New copy added; the old one is kept"; });
}
export async function documentAccessAction(f: FormData) {
  const w = await u("docs:manage"); const id = s(f, "id");
  return guard(`/documents?id=${id}`, async () => { await documents.setAccess(w, id, f.getAll("roles").map(String), s(f, "responsibleId") || undefined); return "Access changed"; });
}
export async function archiveDocumentAction(f: FormData) {
  const w = await u("docs:manage");
  return guard("/documents", async () => { await documents.archiveDocument(w, s(f, "id")); return "Archived"; });
}
