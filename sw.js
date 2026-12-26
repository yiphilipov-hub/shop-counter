// Offline copy of Shop Counter: network first (so updates arrive), cache when there's no signal.
// "no-cache" asks the site every time, so a browser copy can't hold back a fix.
// Each file is kept once, without its ?v= number, so an old copy can never come back.
const CACHE = "shop-counter-v6";
const FILES = ["./", "core.js", "app.js", "style.css", "manifest.webmanifest", "icon.svg"];
const plain = (u) => { const x = new URL(u, location.href); return x.origin + x.pathname.replace(/index\.html$/, ""); };
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((n) => n.startsWith("shop-counter-") && n !== CACHE).map((n) => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request.url, { cache: "no-cache" }).then((r) => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(plain(e.request.url), copy))); }
    return r;
  }).catch(async () => (await (await caches.open(CACHE)).match(plain(e.request.url))) || Response.error()));
});
