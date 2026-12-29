// mobile-sw.js — tiny app-shell cache for Twin Mobile (pages/mobile.html).
// Network-first for everything, falling back to the cached shell when offline.
// Scope is ./pages/ (the sw lives next to the page), so it never touches other pages.
const CACHE = 'twin-mobile-v1';
const SHELL = ['./mobile.html', './mobile.webmanifest', './mobile-icon.svg', '../lib/skin.js', '../assets/skins/house.css'];

self.addEventListener('install', (event) => {
    event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()).catch(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
    event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;          // never touch the evolver API / external tools
    event.respondWith(
        fetch(req).then((res) => {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
            return res;
        }).catch(() => caches.match(req).then((hit) => hit || caches.match('./mobile.html')))
    );
});
