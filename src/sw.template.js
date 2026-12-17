// Service worker: keeps the app's own files on this device so the app opens and works without a connection.
// It never handles /models/ (the app keeps the model in its own cache) and never sends anything anywhere but this site.
const CACHE = "app-__VERSION__";
const FILES = __FILES__;

self.addEventListener("install", (e) => {
  // "reload" skips the browser's HTTP cache, so a new version is never built from stale files.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("app-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// A new version waits until the page says "reload now", so a file being worked on is never swapped out underneath you.
self.addEventListener("message", (e) => { if (e.data === "skip-waiting") self.skipWaiting(); });
self.addEventListener("fetch", (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== self.location.origin || u.pathname.startsWith("/models/")) return;
  e.respondWith(caches.open(CACHE).then(async (c) => (await c.match(r.mode === "navigate" ? "/index.html" : r, { ignoreSearch: true, ignoreVary: true })) || fetch(r)));
});
