import { prisma } from "./db";
import { audit } from "./audit";
import { raiseAlert } from "./alerts";
import { getSetting } from "./settings";

// Is the hotel's internet working? The hotel network itself (desk, restaurant, bar) keeps running either way.
type Probe = () => Promise<boolean>;

const defaultProbe: Probe = async () => {
  if ((await getSetting<string>("dev.simulate_internet_down")) === "true") return false;
  const url = (await getSetting<string>("network.probe_url")) || "https://www.gstatic.com/generate_204";
  try { const r = await fetch(url, { signal: AbortSignal.timeout(3000), cache: "no-store" }); return r.status < 500; } catch { return false; }
};
let probe: Probe = defaultProbe;
export const setProbe = (p: Probe | null) => { probe = p ?? defaultProbe; }; // tests

export async function getConnectivity() {
  return prisma.connectivityState.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
}
export async function isOnline() { return (await getConnectivity()).online; }

// Probe at most every `maxAgeSec` seconds. Opens an outage record when the link drops and closes it on recovery.
export async function checkInternet(opts: { force?: boolean; maxAgeSec?: number } = {}) {
  const st = await getConnectivity();
  if (!opts.force && Date.now() - st.lastCheckedAt.getTime() < (opts.maxAgeSec ?? 20) * 1000) return st;
  const up = await probe();
  return prisma.$transaction(async (tx) => {
    if (up === st.online) return tx.connectivityState.update({ where: { id: 1 }, data: { lastCheckedAt: new Date() } });
    const nowD = new Date();
    if (!up) {
      const o = await tx.outage.create({ data: { startedAt: nowD } });
      await audit(tx, null, { action: "internet.down", entity: "Outage", entityId: o.id });
      await raiseAlert(tx, { type: "INTERNET_DOWN", severity: "HIGH", title: "Internet is down: travel websites and WhatsApp are not updating", detail: "Desk, restaurant and bar keep working. See Reconcile for what to check afterwards.", entityType: "Outage", entityId: o.id, dedupeKey: "outage:" + o.id, ownerRole: "front_office_supervisor" });
    } else {
      const o = await tx.outage.findFirst({ where: { endedAt: null }, orderBy: { startedAt: "desc" } });
      if (o) { await tx.outage.update({ where: { id: o.id }, data: { endedAt: nowD } }); await audit(tx, null, { action: "internet.up", entity: "Outage", entityId: o.id }); }
    }
    return tx.connectivityState.update({ where: { id: 1 }, data: { online: up, since: nowD, lastCheckedAt: nowD } });
  });
}
