import Link from "next/link";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { d, todayStr, addDays, iso } from "@/core/dates";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, day, inr } from "@/lib/ui";
import * as fo from "@/modules/frontoffice";
import { createBookingAction } from "../actions2";

export const dynamic = "force-dynamic";

export default async function FrontOffice({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await pageUser("fo:view"); const q = await searchParams;
  const today = todayStr(); const date = d(today);
  const checkIn = q.checkIn ?? today, checkOut = q.checkOut ?? iso(addDays(d(checkIn), 1));
  const [rooms, types, holds, arrivals, inhouse, corp, guests] = await Promise.all([
    prisma.room.findMany({ where: { active: true }, include: { type: true }, orderBy: { number: "asc" } }),
    prisma.roomType.findMany({ orderBy: { code: "asc" } }),
    prisma.roomHold.findMany({ where: { active: true, startDate: { lte: date }, endDate: { gt: date } }, include: { bookingRoom: { include: { booking: { include: { guest: true } } } } } }),
    prisma.booking.findMany({ where: { status: "BOOKED", checkIn: { lte: date } }, include: { guest: true, rooms: { include: { room: true } } }, orderBy: { checkIn: "asc" } }),
    prisma.booking.findMany({ where: { status: "CHECKED_IN" }, include: { guest: true, rooms: { include: { room: true } } }, orderBy: { checkOut: "asc" } }),
    prisma.corporateAccount.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    q.g ? fo.findGuests(q.g) : Promise.resolve([]),
  ]);
  const free = d(checkIn) < d(checkOut) ? await fo.freeRooms(prisma as any, d(checkIn), d(checkOut), q.typeId || undefined) : [];
  const sel = q.typeId ? types.find((t) => t.id === q.typeId) : null;
  const rate = sel && d(checkIn) < d(checkOut) ? await fo.rateFor(prisma as any, sel.id, d(checkIn), q.corp || null) : null;
  const bkOf = (h?: (typeof holds)[number]) => h?.bookingRoom?.booking ?? null;
  const stateOf = (rid: string) => {
    const h = holds.find((x) => x.roomId === rid);
    if (!h) return { label: "Free", cls: "bg-white" };
    if (h.kind === "REPAIR") return { label: "Off sale", cls: "bg-slate-200 text-slate-500" };
    if (bkOf(h)?.status === "CHECKED_IN") return { label: "In house", cls: "bg-blue-100 border-blue-300" };
    return { label: "Booked", cls: "bg-amber-50 border-amber-300" };
  };
  const dep = inhouse.filter((b) => iso(b.checkOut) <= today);
  return (
    <Shell user={u} title="Front desk" err={q.err} ok={q.ok}>
      <section className="mb-6">
        <h2 className="mb-2 font-semibold">Rooms today ({rooms.length})</h2>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-8">
          {rooms.map((r) => { const st = stateOf(r.id); const h = holds.find((x) => x.roomId === r.id && x.bookingRoomId); const hb = bkOf(h);
            const inner = (<><div className="text-xl font-bold">{r.number}</div><div className="text-xs">{r.type.code} · {st.label}</div>{hb && <div className="truncate text-xs">{hb.guest.name}</div>}{r.hkStatus !== "READY" && <div className="mt-1"><Badge tone={r.hkStatus === "DIRTY" ? "red" : "amber"}>{r.hkStatus === "DIRTY" ? "Needs cleaning" : r.hkStatus === "CLEANING" ? "Cleaning" : "To inspect"}</Badge></div>}</>);
            return hb ? <Link key={r.id} href={`/frontoffice/booking/${hb.id}`} className={`rounded-xl border p-3 text-center ${st.cls}`}>{inner}</Link> : <div key={r.id} className={`rounded-xl border p-3 text-center ${st.cls}`}>{inner}</div>; })}
        </div>
      </section>

      <div className="mb-6 grid gap-4 lg:grid-cols-2">
        <section className="card"><h2 className="mb-2 font-semibold">Arriving ({arrivals.length})</h2>
          {arrivals.length === 0 ? <p className="text-slate-500">No one is waiting to check in.</p> : arrivals.map((b) => (
            <Link key={b.id} href={`/frontoffice/booking/${b.id}`} className="flex items-center justify-between border-t border-slate-100 py-3 first:border-0"><span><b>{b.guest.name}</b> · {b.rooms.map((r) => r.room.number).join(", ")}<br /><span className="text-xs text-slate-500">{b.ref} · {day(b.checkIn)}→{day(b.checkOut)}</span></span>{iso(b.checkIn) < today ? <Badge tone="red">Late</Badge> : <Badge tone="amber">Today</Badge>}</Link>))}
        </section>
        <section className="card"><h2 className="mb-2 font-semibold">In house ({inhouse.length}) · leaving today or overdue ({dep.length})</h2>
          {inhouse.length === 0 ? <p className="text-slate-500">No guests in house.</p> : inhouse.map((b) => (
            <Link key={b.id} href={`/frontoffice/booking/${b.id}`} className="flex items-center justify-between border-t border-slate-100 py-3 first:border-0"><span><b>{b.guest.name}</b> · {b.rooms.map((r) => r.room.number).join(", ")}<br /><span className="text-xs text-slate-500">{b.ref} · out {day(b.checkOut)}</span></span>{iso(b.checkOut) <= today && <Badge tone="amber">Leaving</Badge>}</Link>))}
        </section>
      </div>

      {can(u, "fo:book") && (
        <section className="card">
          <h2 className="mb-3 text-lg font-semibold">New booking</h2>
          <form method="get" className="mb-4 grid gap-3 sm:grid-cols-5">
            <Field label="Arrive"><input type="date" name="checkIn" defaultValue={checkIn} className="inp" /></Field>
            <Field label="Leave"><input type="date" name="checkOut" defaultValue={checkOut} className="inp" /></Field>
            <Field label="Room type"><select name="typeId" defaultValue={q.typeId ?? ""} className="inp"><option value="">Any</option>{types.map((t) => <option key={t.id} value={t.id}>{t.code} · {t.name}</option>)}</select></Field>
            <Field label="Company (if any)"><select name="corp" defaultValue={q.corp ?? ""} className="inp"><option value="">None</option>{corp.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
            <div className="flex items-end"><button className="btn-sec w-full">Show free rooms</button></div>
          </form>
          <form method="get" className="mb-4 flex gap-2">
            <input type="hidden" name="checkIn" value={checkIn} /><input type="hidden" name="checkOut" value={checkOut} />
            <input name="g" defaultValue={q.g ?? ""} placeholder="Find a returning guest by phone or name" className="inp" /><button className="btn-sec">Find</button>
          </form>
          <p className="mb-2 text-sm text-slate-600">{free.length} free room(s) for {day(checkIn)}→{day(checkOut)}{rate ? ` · ${sel!.code} rate ${inr(rate)} for the first night` : ""}</p>
          <form action={createBookingAction} className="grid gap-3 sm:grid-cols-3">
            <input type="hidden" name="checkIn" value={checkIn} /><input type="hidden" name="checkOut" value={checkOut} /><input type="hidden" name="corporateId" value={q.corp ?? ""} />
            <Field label="Guest name"><input name="name" required defaultValue={guests[0]?.name} className="inp" /></Field>
            <Field label="Phone (for WhatsApp confirmation)"><input name="phone" inputMode="tel" defaultValue={guests[0]?.phone ?? ""} className="inp" /></Field>
            <Field label="Booked how"><select name="source" defaultValue={q.corp ? "CORPORATE" : "WALK_IN"} className="inp"><option value="WALK_IN">Walk-in</option><option value="DIRECT">Phone / direct</option><option value="CORPORATE">Company</option></select></Field>
            {guests.length > 0 && <Field label="Returning guest"><select name="guestId" className="inp">{guests.map((g) => <option key={g.id} value={g.id}>{g.name} · {g.phone}</option>)}</select></Field>}
            <Field label="Pick room(s) (hold Ctrl for more) or leave blank"><select name="roomId" multiple size={5} className="inp">{free.map((r) => <option key={r.id} value={r.id}>{r.number} · {r.type.code}</option>)}</select></Field>
            <div className="space-y-3">
              <Field label="Or: how many rooms of the type above"><input name="roomCount" defaultValue="1" className="inp" /></Field>
              <input type="hidden" name="roomTypeId" value={q.typeId ?? ""} />
              <Field label="Adults"><input name="adults" defaultValue="2" className="inp" /></Field>
            </div>
            <Field label="Notes"><input name="notes" className="inp" /></Field>
            <div className="flex items-end sm:col-span-2"><button className="btn w-full">Save booking</button></div>
          </form>
        </section>
      )}
    </Shell>
  );
}
