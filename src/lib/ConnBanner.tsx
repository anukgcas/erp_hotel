"use client";
import { useEffect, useState } from "react";
import Link from "next/link";

type St = { online: boolean; otaWaiting: number; alerts: number; unreviewed: number };

// Shown at the top of every screen. Re-checks every 15 s; if this device itself cannot reach the hotel server, says so too.
export function ConnBanner({ initial }: { initial: St }) {
  const [st, setSt] = useState<St>(initial);
  const [serverUp, setServerUp] = useState(true);
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const r = await fetch("/api/status", { cache: "no-store" });
        if (r.ok) { const j = await r.json(); if (!stop) { setServerUp(true); setSt((p) => ({ ...p, online: j.online, otaWaiting: j.otaWaiting, alerts: j.alerts })); } }
      } catch { if (!stop) setServerUp(false); }
    };
    const id = setInterval(tick, 15000); tick();
    return () => { stop = true; clearInterval(id); };
  }, []);
  return (
    <div>
      {!serverUp && <div role="alert" className="bg-red-700 p-3 text-center font-semibold text-white">This device cannot reach the hotel server. Check the Wi-Fi or cable. Nothing you type now is saved.</div>}
      {!st.online && (
        <div role="alert" className="bg-red-600 p-3 text-white">
          <b>Internet is down.</b> Travel websites (Booking.com, MakeMyTrip and the others) are <b>not being updated</b>: a room sold here can be sold again there, and their new bookings will not arrive. Desk, restaurant and bar keep working. Take UPI/card payments with the machine slip and write the reference.{" "}
          <Link href="/reconcile" className="underline">What to check afterwards →</Link>
          {st.otaWaiting > 0 && <span> ({st.otaWaiting} updates waiting to go out)</span>}
        </div>
      )}
      {st.online && st.unreviewed > 0 && (
        <div className="bg-amber-400 p-3 text-slate-900">Internet is back. <Link href="/reconcile" className="font-semibold underline">Check what to reconcile after the outage →</Link></div>
      )}
    </div>
  );
}
