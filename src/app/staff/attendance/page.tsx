import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { todayStr } from "@/core/dates";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Empty, Tabs, day } from "@/lib/ui";
import * as st from "@/modules/staff";
import { computeAttendanceAction, correctionAction, registerDeviceAction, linkBiometricAction, saveShiftAction, setRosterAction } from "../../actions3";
import { cookies } from "next/headers";

export const dynamic = "force-dynamic";
const TONE: Record<string, any> = { PRESENT: "green", LATE: "amber", HALF_DAY: "amber", ABSENT: "red", MISSING_PUNCH: "red", LEAVE: "blue", UNPAID_LEAVE: "blue", WEEKOFF: "slate" };
const hm = (x: Date | null) => (x ? x.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "—");

export default async function Attendance({ searchParams }: { searchParams: Promise<{ tab?: string; date?: string; err?: string; ok?: string }> }) {
  const u = await pageUser("staff:attendance"); const q = await searchParams; const tab = q.tab ?? "day"; const date = q.date ?? todayStr();
  return (
    <Shell user={u} title="Attendance" err={q.err} ok={q.ok}>
      <Tabs base="/staff/attendance" tabs={[["day", "Day"], ["now", "Who is in"], ["roster", "Shifts and roster"], ["devices", "Devices"]]} current={tab} />
      {tab === "day" && await DayView(u, date)}
      {tab === "now" && await Now()}
      {tab === "roster" && await Roster(u)}
      {tab === "devices" && await Devices(u)}
    </Shell>
  );
}
async function DayView(u: any, date: string) {
  const [rows, emps] = await Promise.all([prisma.attendanceDay.findMany({ where: { date: new Date(date) }, orderBy: { status: "asc" } }), prisma.employee.findMany({ where: { status: "ACTIVE" }, orderBy: { name: "asc" } })]);
  const en = new Map(emps.map((e) => [e.id, e.name])); const sorted = [...rows].sort((a, b) => Number(["ABSENT", "MISSING_PUNCH"].includes(b.status)) - Number(["ABSENT", "MISSING_PUNCH"].includes(a.status)));
  return (<>
    <form className="mb-4 flex flex-wrap items-end gap-2"><Field label="Date"><input type="date" name="date" defaultValue={date} className="inp" /></Field><button className="btn-sec">Show</button></form>
    {can(u, "staff:attendance") && <form action={computeAttendanceAction} className="mb-4"><input type="hidden" name="date" value={date} /><button className="btn-sec">Work out attendance for {day(date)} now</button></form>}
    {sorted.length === 0 ? <Empty>Nothing worked out for this day yet. Punches from the machine are turned into attendance every hour, or press the button above.</Empty> :
      <div className="card mb-6 overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Name</th><th className="th">Status</th><th className="th">In</th><th className="th">Out</th><th className="th text-right">Hours</th><th className="th text-right">Late (min)</th></tr></thead><tbody>
        {sorted.map((r) => <tr key={r.id} className={["ABSENT", "MISSING_PUNCH"].includes(r.status) ? "bg-red-50" : ""}><td className="td">{en.get(r.employeeId) ?? "?"}</td><td className="td"><Badge tone={TONE[r.status]}>{r.status.replace("_", " ")}</Badge>{r.corrected && <span className="ml-1 text-xs text-slate-500">corrected</span>}</td><td className="td">{hm(r.firstIn)}</td><td className="td">{hm(r.lastOut)}</td><td className="td text-right">{(r.minutes / 60).toFixed(1)}</td><td className="td text-right">{r.lateMinutes || ""}</td></tr>)}</tbody></table></div>}
    <form action={correctionAction} className="card grid gap-3 sm:grid-cols-4"><h2 className="font-semibold sm:col-span-4">Fix a missed or wrong punch (needs approval; the original punches stay)</h2>
      <Field label="Person"><select name="employeeId" className="inp">{emps.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field><Field label="Date"><input type="date" name="date" defaultValue={date} className="inp" /></Field><Field label="Correct in time"><input type="time" name="newIn" className="inp" /></Field><Field label="Correct out time"><input type="time" name="newOut" className="inp" /></Field>
      <div className="sm:col-span-3"><Field label="Reason"><input name="reason" required className="inp" /></Field></div><div className="flex items-end"><button className="btn w-full">Send for approval</button></div></form></>);
}
async function Now() {
  const on = await st.onDutyNow(); const emps = await prisma.employee.count({ where: { status: "ACTIVE" } });
  return (<><p className="mb-3 text-lg"><b>{on.length}</b> of {emps} staff are in right now.</p>
    {on.length === 0 ? <Empty>No one has punched in.</Empty> : <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{on.map((o) => <div key={o.employee.id} className="card"><b>{o.employee.name}</b><div className="text-sm text-slate-500">{o.employee.department?.name} · in since {hm(o.since)}</div></div>)}</div>}</>);
}
async function Roster(u: any) {
  const [shifts, emps] = await Promise.all([prisma.shift.findMany({ where: { active: true } }), prisma.employee.findMany({ where: { status: "ACTIVE" }, orderBy: { name: "asc" } })]);
  const from = new Date(todayStr()); const to = new Date(from.getTime() + 7 * 86400000);
  const entries = await prisma.rosterEntry.findMany({ where: { date: { gte: from, lt: to } } });
  const days = [...Array(7)].map((_, i) => new Date(from.getTime() + i * 86400000).toISOString().slice(0, 10));
  const sc = new Map(shifts.map((s) => [s.id, s.code]));
  return (<>
    <div className="card mb-6 overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Name</th>{days.map((x) => <th key={x} className="th">{day(x)}</th>)}</tr></thead><tbody>{emps.map((e) => <tr key={e.id}><td className="td">{e.name}</td>{days.map((x) => { const en = entries.find((r) => r.employeeId === e.id && r.date.toISOString().slice(0, 10) === x); return <td key={x} className="td">{en ? (en.shiftId ? sc.get(en.shiftId) : "OFF") : "—"}</td>; })}</tr>)}</tbody></table></div>
    {can(u, "staff:roster") && <div className="grid gap-4 lg:grid-cols-2">
      <form action={saveShiftAction} className="card grid gap-3 sm:grid-cols-3"><h2 className="font-semibold sm:col-span-3">Add a shift</h2><Field label="Code"><input name="code" required className="inp" /></Field><Field label="Name"><input name="name" required className="inp" /></Field><Field label="Grace (min)"><input name="grace" defaultValue="10" className="inp" /></Field><Field label="Starts"><input type="time" name="start" required className="inp" /></Field><Field label="Ends"><input type="time" name="end" required className="inp" /></Field><div className="flex items-end"><button className="btn w-full">Save</button></div></form>
      <form action={setRosterAction} className="card grid gap-3"><h2 className="font-semibold">Set roster</h2><Field label="Shift"><select name="shiftId" className="inp">{shifts.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.startTime}–{s.endTime})</option>)}<option value="OFF">Weekly off</option></select></Field><Field label="Dates (YYYY-MM-DD, separated by spaces)"><input name="dates" required className="inp" defaultValue={todayStr()} /></Field><Field label="People (hold Ctrl to pick several)"><select name="employeeId" multiple size={6} className="inp">{emps.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field><button className="btn">Save roster</button></form></div>}</>);
}
async function Devices(u: any) {
  const [devs, emps, ck] = await Promise.all([prisma.biometricDevice.findMany(), prisma.employee.findMany({ where: { status: "ACTIVE" }, orderBy: { name: "asc" } }), cookies()]);
  const k = ck.get("device_key")?.value;
  const unlinked = await prisma.attendancePunch.count({ where: { employeeId: null } });
  return (<>
    {k && <div className="card mb-4 border-green-300 bg-green-50">Device <b>{k.split(":")[0]}</b> key (shown once, copy it now): <code className="break-all">{k.split(":").slice(1).join(":")}</code></div>}
    <div className="card mb-4 text-sm text-slate-600">The machine (or its software) sends punches to <code>POST /api/biometric/punch</code> with header <code>x-device-key</code> and body <code>{`{"device":"CODE","punches":[{"userId":"17","at":"2026-12-24T09:02:11+05:30"}]}`}</code>. The machine&apos;s own user number is matched to a person below. Punches with no matching person wait here and are linked later ({unlinked} waiting).</div>
    <div className="card mb-4 overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Device</th><th className="th">Last heard</th></tr></thead><tbody>{devs.length === 0 && <tr><td className="td text-slate-500" colSpan={2}>No devices.</td></tr>}{devs.map((d) => <tr key={d.id}><td className="td">{d.name} ({d.code})</td><td className="td">{d.lastSeenAt ? d.lastSeenAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "never"}</td></tr>)}</tbody></table></div>
    {can(u, "staff:device:manage") && <div className="grid gap-4 lg:grid-cols-2">
      <form action={registerDeviceAction} className="card grid gap-3 sm:grid-cols-3"><h2 className="font-semibold sm:col-span-3">Add a device</h2><Field label="Code"><input name="code" required className="inp" /></Field><Field label="Name"><input name="name" required className="inp" /></Field><div className="flex items-end"><button className="btn w-full">Add</button></div></form>
      <form action={linkBiometricAction} className="card grid gap-3 sm:grid-cols-3"><h2 className="font-semibold sm:col-span-3">Link a person to their machine number</h2><Field label="Person"><select name="employeeId" className="inp">{emps.map((e) => <option key={e.id} value={e.id}>{e.name}{e.biometricId ? ` (#${e.biometricId})` : ""}</option>)}</select></Field><Field label="Machine user number"><input name="biometricId" className="inp" /></Field><div className="flex items-end"><button className="btn w-full">Link</button></div></form></div>}</>);
}
