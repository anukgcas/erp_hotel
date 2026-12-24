import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { d, todayStr, iso } from "@/core/dates";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, PayFields, Section, day, inr, when } from "@/lib/ui";
import * as fo from "@/modules/frontoffice";
import { redeemOfferAction } from "../../../actions4";
import { cancelBookingAction, changeDatesAction, checkInAction, checkOutAction, postChargeAction, takeAdvanceAction, requestDiscountAction, requestRefundAction, requestVoidAction } from "../../../actions2";

export const dynamic = "force-dynamic";
const tone = { BOOKED: "amber", CHECKED_IN: "blue", CHECKED_OUT: "green", CANCELLED: "red", NO_SHOW: "red" } as const;

export default async function BookingPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("fo:view"); const { id } = await params; const q = await searchParams;
  const b = await prisma.booking.findUnique({ where: { id }, include: { guest: true, channel: true, corporate: true, rooms: { include: { room: { include: { type: true } } } }, folio: true } });
  if (!b) notFound();
  const sum = b.folio ? await fo.folioSummary(prisma, b.folio.id) : null;
  const msgs = await prisma.outbox.findMany({ where: { kind: "WHATSAPP", dedupeKey: { contains: b.id } }, orderBy: { createdAt: "desc" }, take: 3 });
  const today = todayStr();
  const free = b.status === "BOOKED" ? await fo.freeRooms(prisma as any, b.checkIn, b.checkOut) : [];
  const upcoming = b.status === "CHECKED_IN" ? await fo.projectedRoomLines(prisma, b.id, d(today) > b.checkOut ? d(today) : b.checkOut) : [];
  const activeRooms = b.rooms.filter((r) => r.active);
  const open = b.folio?.status === "OPEN";
  return (
    <Shell user={u} title={`${b.guest.name} · ${b.ref}`} err={q.err} ok={q.ok}>
      {can(u, "crm:manage") && <form action={redeemOfferAction} className="card mb-4 flex flex-wrap items-center gap-2"><input type="hidden" name="bookingId" value={b.id} /><input type="hidden" name="back" value={`/frontoffice/booking/${b.id}`} /><span className="text-sm">Guest quoted an offer code?</span><input name="code" required placeholder="Offer code" className="inp !w-40" /><button className="btn-sec">Use offer</button><Link className="text-sm underline" href={`/crm/guest/${b.guestId}`}>Guest profile</Link></form>}
      <p className="mb-4"><Link href="/frontoffice" className="underline">← Front desk</Link></p>
      <div className="card mb-6">
        <div className="flex flex-wrap items-center gap-3"><Badge tone={tone[b.status]}>{b.status.replace("_", " ")}</Badge><span>{day(b.checkIn)} → {day(b.checkOut)}</span><span>Rooms: <b>{activeRooms.map((r) => r.room.number).join(", ")}</b></span><span>{b.guest.phone}</span>{b.corporate && <Badge tone="blue">{b.corporate.name}</Badge>}{b.channel && <Badge tone="blue">{b.channel.name}</Badge>}</div>
        {msgs.length > 0 && <p className="mt-2 text-sm text-slate-500">WhatsApp confirmation: {msgs[0].status === "SENT" ? "sent" : msgs[0].status === "PENDING" ? "waiting to be sent (it goes out when the internet is back)" : msgs[0].status.toLowerCase()}</p>}
      </div>

      {b.status === "BOOKED" && can(u, "fo:checkin") && (
        <Section title="Check in">
          <form action={checkInAction} className="card grid gap-3 sm:grid-cols-3"><input type="hidden" name="id" value={b.id} />
            <Field label="ID type"><select name="idType" defaultValue={b.guest.idType ?? ""} className="inp"><option value="">Choose</option><option>Aadhaar</option><option>Passport</option><option>Driving licence</option><option>Voter ID</option></select></Field>
            <Field label="ID number"><input name="idNumber" defaultValue={b.guest.idNumber ?? ""} className="inp" /></Field>
            {activeRooms.map((r) => <Field key={r.id} label={`Room ${r.room.number} → change to`}><select name={`room_${r.id}`} className="inp"><option value="">Keep</option>{free.filter((f) => f.id !== r.roomId).map((f) => <option key={f.id} value={f.id}>{f.number}</option>)}</select></Field>)}
            <div className="flex items-end sm:col-span-3"><button className="btn w-full sm:w-auto">Check in now</button></div>
          </form>
        </Section>
      )}

      {sum && (
        <Section title={`Guest bill ${b.folio!.number}`}>
          <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Date</th><th className="th">What</th><th className="th text-right">Amount</th><th className="th text-right">Tax</th><th className="th" /></tr></thead><tbody>
            {sum.folio.lines.map((l) => <tr key={l.id}><td className="td">{day(l.serviceDate)}</td><td className="td">{l.description}</td><td className="td text-right">{inr(l.amount)}</td><td className="td text-right">{inr(l.taxAmount)}</td><td className="td">{open && can(u, "fo:checkin") && !l.reversesLineId && Number(l.amount) > 0 && (
              <form action={requestVoidAction} className="flex gap-1"><input type="hidden" name="id" value={b.id} /><input type="hidden" name="lineId" value={l.id} /><input name="reason" required placeholder="Why correct?" className="inp !min-h-9 !w-36 text-sm" /><button className="btn-sec !min-h-9 !px-3 text-sm">Correct</button></form>)}</td></tr>)}
            {upcoming.map((l) => <tr key={l.bookingRoomId + l.date} className="text-slate-400"><td className="td">{day(l.date)}</td><td className="td">Room {l.roomNumber} night (added at check-out)</td><td className="td text-right">{inr(l.rate)}</td><td className="td" /><td className="td" /></tr>)}
            {sum.folio.payments.map((p) => <tr key={p.id}><td className="td">{day(p.createdAt)}</td><td className="td">{p.kind === "REFUND" ? "Refund" : p.kind === "ADVANCE" ? "Advance" : "Payment"} · {p.method}{p.reference ? ` · ${p.reference}` : ""}</td><td className="td text-right">{p.kind === "REFUND" ? "-" : ""}{inr(p.amount)}</td><td className="td" /><td className="td" /></tr>)}
          </tbody></table></div>
          <p className="mt-2 text-lg">Charges {inr(sum.grand)} · Paid {inr(sum.paid)} · <b>Balance {inr(sum.balance)}</b></p>
        </Section>
      )}

      {open && sum && (<>
        {can(u, "pay:take") && <Section title="Take a payment (advance)"><form action={takeAdvanceAction} className="card"><input type="hidden" name="id" value={b.id} /><input type="hidden" name="folioId" value={b.folio!.id} /><PayFields /><button className="btn mt-3">Record payment</button></form></Section>}
        {b.status === "CHECKED_IN" && can(u, "fo:checkin") && (<>
          <Section title="Add a charge"><form action={postChargeAction} className="card grid gap-3 sm:grid-cols-4"><input type="hidden" name="id" value={b.id} /><input type="hidden" name="folioId" value={b.folio!.id} /><div className="sm:col-span-2"><Field label="What for"><input name="description" required className="inp" placeholder="Laundry, extra bed…" /></Field></div><Field label="Amount ₹ (before tax)"><input name="amount" required inputMode="decimal" className="inp" /></Field><div className="flex items-end"><button className="btn w-full">Add</button></div></form></Section>
          <Section title="Ask for a discount or free room (needs approval)"><form action={requestDiscountAction} className="card grid gap-3 sm:grid-cols-4"><input type="hidden" name="id" value={b.id} /><input type="hidden" name="folioId" value={b.folio!.id} /><Field label="Amount ₹"><input name="amount" required inputMode="decimal" className="inp" /></Field><Field label="Type"><select name="free" className="inp"><option value="no">Discount</option><option value="yes">Free room</option></select></Field><Field label="Reason"><input name="reason" required className="inp" /></Field><div className="flex items-end"><button className="btn-sec w-full">Send for approval</button></div></form></Section>
          <Section title="Check out">
            <form action={checkOutAction} className="card"><input type="hidden" name="id" value={b.id} />
              <p className="mb-2 text-sm text-slate-600">Room nights are added to the bill when you check out. Pay the full balance below{b.corporate ? " (or leave blank to bill the company)" : ""}.</p>
              <PayFields label="Payment" /><div className="mt-2"><PayFields prefix="b_" label="Second payment (split)" /></div>
              <button className="btn mt-3">Check out and close bill</button></form>
          </Section>
        </>)}
      </>)}

      {b.status === "CHECKED_OUT" && sum && can(u, "pay:take") && Number(sum.paid) > 0 && (
        <Section title="Refund (needs approval)"><form action={requestRefundAction} className="card"><input type="hidden" name="id" value={b.id} /><input type="hidden" name="folioId" value={b.folio!.id} /><PayFields label="Refund" /><Field label="Reason"><input name="reason" required className="inp" /></Field><button className="btn-sec mt-3">Send for approval</button></form></Section>
      )}

      {b.status === "BOOKED" && can(u, "fo:book") && (
        <div className="grid gap-4 lg:grid-cols-2">
          <form action={changeDatesAction} className="card grid gap-3 sm:grid-cols-3"><input type="hidden" name="id" value={b.id} /><Field label="New arrival"><input type="date" name="checkIn" defaultValue={iso(b.checkIn)} className="inp" /></Field><Field label="New departure"><input type="date" name="checkOut" defaultValue={iso(b.checkOut)} className="inp" /></Field><div className="flex items-end"><button className="btn-sec w-full">Change dates</button></div></form>
          <form action={cancelBookingAction} className="card grid gap-3 sm:grid-cols-3"><input type="hidden" name="id" value={b.id} /><div className="sm:col-span-2"><Field label="Reason for cancelling"><input name="reason" required className="inp" /></Field></div><div className="flex items-end"><button className="btn-danger w-full">Cancel booking</button></div></form>
        </div>
      )}
      <p className="mt-6 text-xs text-slate-400">Created {when(b.createdAt)}</p>
    </Shell>
  );
}
