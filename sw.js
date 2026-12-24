/* Hex Lab service worker: the whole app works offline, except features that need a server (AI feedback, cloud sync).
   - Same-origin files: network first (every deploy is picked up on the next load), cache as the fallback.
     All of them are listed in offline-files.json (scripts/gen-offline.mjs), with a content hash each.
   - Install caches every "core" file before the new version takes over, copying unchanged files from the previous cache.
   - Large "extra" files (kata bundles) and third-party files (code editor, fonts, the Python runtime) are downloaded
     after that, when a page asks (offline.js does on load), so a slow download never blocks an update.
   - Third-party files have versioned URLs, so they are served cache first. */
const VERSION = '527f64a84d59'; /* stamped by scripts/gen-offline.mjs */
const PREFIX = 'hex-lab-files-', CACHE = PREFIX + VERSION, CDN = 'hex-lab-cdn-v1';
const HASHES = '__offline-hashes__', MANIFEST = 'offline-files.json';
const CDN_HOSTS = ['cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const scope = () => self.registration.scope;
const abs = (f) => new URL(f, scope()).href;

async function readHashes(cache) { const r = await cache.match(abs(HASHES)); return r ? r.json() : {}; }
const writeHashes = (cache, h) => cache.put(abs(HASHES), new Response(JSON.stringify(h), { headers: { 'content-type': 'application/json' } }));
async function previousCache() {
  const names = (await caches.keys()).filter((k) => k.startsWith(PREFIX) && k !== CACHE);
  return names.length ? caches.open(names[names.length - 1]) : null;
}
async function fetchOk(url, init) { const r = await fetch(url, init); if (!r.ok && r.type !== 'opaque') throw new Error(r.status + ' ' + url); return r; }

/* Copy files whose hash did not change from the old cache; return the ones still missing. */
async function carryOver(cache, old, oldHashes, list, have) {
  const missing = [];
  for (const [f, h] of Object.entries(list)) {
    if (have[f] === h) continue;
    const hit = old && oldHashes[f] === h ? await old.match(abs(f)) : null;
    if (hit) { await cache.put(abs(f), hit); have[f] = h; } else missing.push(f);
  }
  return missing;
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const m = await (await fetchOk(abs(MANIFEST), { cache: 'reload' })).json();
    const cache = await caches.open(CACHE), old = await previousCache(), oldHashes = old ? await readHashes(old) : {};
    const have = await readHashes(cache);
    await cache.put(abs(MANIFEST), new Response(JSON.stringify(m), { headers: { 'content-type': 'application/json' } }));
    const missing = await carryOver(cache, old, oldHashes, m.core, have);
    for (let i = 0; i < missing.length; i += 8) {
      await Promise.all(missing.slice(i, i + 8).map(async (f) => { await cache.put(abs(f), await fetchOk(abs(f), { cache: 'reload' })); have[f] = m.core[f]; }));
    }
    await carryOver(cache, old, oldHashes, m.extra, have); /* no network: the rest comes with the background download */
    await writeHashes(cache, have);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    await Promise.all((await caches.keys()).filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

/* ---------- background download and status ---------- */
async function manifest() { const r = await (await caches.open(CACHE)).match(abs(MANIFEST)); return r ? r.json() : null; }
async function cdnList(m, cdn) {
  const urls = [...m.cdn, ...m.pyodide.files.map((f) => m.pyodide.base + f)];
  const lock = await cdn.match(m.pyodide.base + 'pyodide-lock.json');
  if (lock) {
    try {
      const pk = (await lock.json()).packages || {}, seen = new Set();
      const add = (name) => { if (seen.has(name) || !pk[name]) return; seen.add(name); urls.push(m.pyodide.base + pk[name].file_name); (pk[name].depends || []).forEach(add); };
      m.pyodide.packages.forEach(add);
    } catch { /* an unreadable lock only means the package is fetched on first use */ }
  }
  for (const css of m.cdn.filter((u) => u.startsWith('https://fonts.googleapis.com/'))) {
    const r = await cdn.match(css);
    if (r) for (const x of (await r.text()).matchAll(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g)) urls.push(x[1]);
  }
  return [...new Set(urls)];
}
async function status() {
  const m = await manifest(); if (!m) return { ready: false, total: 0, missing: 0, python: false };
  const cache = await caches.open(CACHE), cdn = await caches.open(CDN), have = await readHashes(cache);
  const missingFiles = [...Object.entries(m.core), ...Object.entries(m.extra)].filter(([f, h]) => have[f] !== h).map(([f]) => f);
  const urls = await cdnList(m, cdn), missingCdn = [];
  for (const u of urls) if (!(await cdn.match(u))) missingCdn.push(u);
  const python = !missingCdn.some((u) => u.startsWith(m.pyodide.base)) && !!(await cdn.match(m.pyodide.base + 'pyodide-lock.json'));
  const total = Object.keys(m.core).length + Object.keys(m.extra).length + urls.length;
  return { ready: !missingFiles.length && !missingCdn.length, total, missing: missingFiles.length + missingCdn.length, python, version: m.version };
}
let running = null;
async function broadcast(msg) { for (const c of await self.clients.matchAll({ includeUncontrolled: true })) c.postMessage(msg); }
function download() {
  running ||= (async () => {
    const m = await manifest(); if (!m) return;
    const cache = await caches.open(CACHE), cdn = await caches.open(CDN), have = await readHashes(cache);
    const files = Object.entries(m.extra).filter(([f, h]) => have[f] !== h);
    let failed = 0;
    const step = async () => broadcast({ type: 'offline-status', ...(await status()), busy: true });
    for (let i = 0; i < files.length; i += 6) {
      await Promise.all(files.slice(i, i + 6).map(async ([f, h]) => { try { await cache.put(abs(f), await fetchOk(abs(f), { cache: 'reload' })); have[f] = h; } catch { failed++; } }));
      await writeHashes(cache, have); if (i % 30 === 0) await step();
    }
    /* Third-party files: the Pyodide lock and the font CSS name more files, so two rounds. */
    for (let round = 0; round < 2; round++) {
      for (const u of await cdnList(m, cdn)) {
        if (await cdn.match(u)) continue;
        try { await cdn.put(u, await fetchOk(u, { mode: 'cors', credentials: 'omit' })); } catch { failed++; }
      }
      await step();
    }
    await broadcast({ type: 'offline-status', ...(await status()), busy: false, failed });
  })().finally(() => { running = null; });
  return running;
}
self.addEventListener('message', (e) => {
  const reply = (msg) => (e.source ? e.source.postMessage(msg) : broadcast(msg));
  if (e.data?.type === 'offline-download') e.waitUntil(download());
  else if (e.data?.type === 'offline-status') e.waitUntil(status().then((s) => reply({ type: 'offline-status', ...s, busy: !!running })));
});

/* ---------- fetch ---------- */
async function networkFirst(req) {
  const cache = await caches.open(CACHE), nav = req.mode === 'navigate';
  const cached = () => cache.match(req, { ignoreSearch: nav }).then((hit) => hit || (nav ? cache.match(abs('index.html')) : undefined));
  const net = fetch(req).then((res) => {
    if (res.ok && res.type === 'basic') { const copy = res.clone(); cache.put(req, copy).catch(() => {}); }
    return res;
  });
  net.catch(() => {}); /* handled below; this only stops an "unhandled rejection" when the cache answered first */
  /* On a connection that hangs instead of failing, fall back to the cache after a few seconds. */
  const slow = new Promise((resolve) => setTimeout(resolve, nav ? 3500 : 6000)).then(cached);
  try {
    const first = await Promise.race([net, slow]);
    if (first) return first;
    return await net;
  } catch {
    const hit = await cached(); if (hit) return hit;
    throw new Error('offline and not cached: ' + req.url);
  }
}
async function cacheFirst(req) {
  const cdn = await caches.open(CDN), hit = await cdn.match(req.url);
  /* Fetch with CORS (these hosts allow it) so the cache stores a readable response: an opaque one would be served
     too, but browsers count each opaque entry as several MB of storage quota. */
  const update = fetch(req.url, { mode: 'cors', credentials: 'omit' })
    .then((res) => { if (res.ok) cdn.put(req.url, res.clone()).catch(() => {}); return res; })
    .catch(() => fetch(req));
  if (hit) {
    if (new URL(req.url).host === 'fonts.googleapis.com') update.catch(() => {}); /* font CSS is not versioned: refresh it quietly */
    return hit;
  }
  return update;
}
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin === self.location.origin) {
    if (u.pathname.endsWith('/sw.js')) return;
    e.respondWith(networkFirst(req));
  } else if (CDN_HOSTS.includes(u.host)) {
    e.respondWith(cacheFirst(req));
  }
});
