// Minimal service worker: caches static assets so the app shell opens when the link drops.
// Data is never served from cache; staff pages always come from the hotel server on the LAN.
const CACHE = "rr-erp-static-v1";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || !url.pathname.startsWith("/_next/static")) return;
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const hit = await c.match(e.request);
    if (hit) return hit;
    const res = await fetch(e.request);
    c.put(e.request, res.clone());
    return res;
  }));
});
