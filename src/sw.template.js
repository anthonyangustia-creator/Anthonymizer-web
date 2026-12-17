// Service worker: keeps the app's own files on this device so the app opens and works without a connection.
// It never handles /models/ (the app keeps the model in its own cache) and never sends anything anywhere but this site.
const CACHE = "app-__VERSION__";
const FILES = __FILES__;

self.addEventListener("install", (e) => {
  // "reload" skips the browser's HTTP cache, so a new version is never built from stale files.
  // A redirected response (the host may redirect /index.html to /) must never be served to a page navigation: the browser refuses it
  // and shows "can't reach this page". So anything that was redirected is stored as a plain 200 copy.
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(FILES.map(async (f) => {
    const res = await fetch(new Request(f, { cache: "reload" }));
    if (!res.ok) throw new Error("could not fetch " + f);
    await c.put(f, res.redirected ? new Response(await res.blob(), { status: 200, headers: res.headers }) : res);
  }))));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("app-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// A new version waits until the page says "reload now", so a file being worked on is never swapped out underneath you.
self.addEventListener("message", (e) => { if (e.data === "skip-waiting") self.skipWaiting(); });
self.addEventListener("fetch", (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== self.location.origin || u.pathname.startsWith("/models/")) return;
  // Any failure inside the worker falls back to the network, so the worker can never be the reason a page does not open.
  e.respondWith((async () => {
    try {
      const c = await caches.open(CACHE);
      const hit = await c.match(r.mode === "navigate" ? "/" : r, { ignoreSearch: true, ignoreVary: true });
      if (hit && !hit.redirected) return hit;
    } catch { /* fall through to the network */ }
    return fetch(r);
  })());
});
