// SoundStack service worker v1.3.10 — app shell offline + offline songs with iOS-safe Range (206) responses.
const VERSION = 'ss-v1.3.10';
const SHELL_CACHE = 'ss-shell-' + VERSION;
const AUDIO_CACHE = 'suno-audio-v1';          // MP3s + covers saved for offline (kept across app updates)
const LEGACY_MUSIC = 'ss-music-1';            // songs cached by v1.0.0 (still readable)
const KEEP = [SHELL_CACHE, AUDIO_CACHE, LEGACY_MUSIC];
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'songs.js', 'tracks.json', 'manifest.webmanifest',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(SHELL_CACHE);
    // cache each file on its own so one missing file can't fail the whole install
    await Promise.all(SHELL.map(f => c.add(new Request(f, { cache: 'reload' })).catch(() => {})));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => !KEEP.includes(k)).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('message', e => { if (e.data === 'skipWaiting') self.skipWaiting(); });

const TRANSPARENT_GIF = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='), c => c.charCodeAt(0));
const abs = path => new URL(path, self.registration.scope).href;

// Look for a saved copy: offline bucket first, then the old v1.0 music cache, then any shell cache.
async function findCached(url) {
  for (const name of [AUDIO_CACHE, LEGACY_MUSIC]) {
    const c = await caches.open(name); const hit = await c.match(url, { ignoreSearch: true }); if (hit) return hit;
  }
  return caches.match(url, { ignoreSearch: true, cacheName: SHELL_CACHE });
}

// Slice a cached full (200) response into the byte range the player asked for. iOS Safari's <audio> always asks with Range
// and refuses to play unless it gets a proper 206 Partial Content.
async function ranged(hit, rangeHeader, type) {
  if (!rangeHeader) {
    const h = new Headers(hit.headers); h.set('Accept-Ranges', 'bytes');
    return new Response(hit.body, { status: 200, headers: h });
  }
  const blob = await hit.blob(), size = blob.size, m = /bytes\s*=\s*(\d*)\s*-\s*(\d*)/.exec(rangeHeader) || [];
  let s, end;
  if (!m[1] && m[2]) { s = Math.max(0, size - +m[2]); end = size - 1; }          // suffix range: last N bytes
  else { s = m[1] ? +m[1] : 0; end = m[2] ? Math.min(+m[2], size - 1) : size - 1; }
  if (!size || s >= size || s > end) return new Response('', { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
  return new Response(blob.slice(s, end + 1), { status: 206, headers: {
    'Content-Type': hit.headers.get('Content-Type') || type, 'Content-Range': 'bytes ' + s + '-' + end + '/' + size,
    'Content-Length': String(end - s + 1), 'Accept-Ranges': 'bytes' } });
}

// songs: cache-first (offline bucket), otherwise stream from the network and save a full copy in the background
const inflight = {};
function cacheSong(url) {
  if (!inflight[url]) inflight[url] = fetch(url, { cache: 'no-cache' })
    .then(r => r.status === 200 ? caches.open(AUDIO_CACHE).then(c => c.put(url, r)) : null)
    .catch(() => {}).then(() => { delete inflight[url]; });
  return inflight[url];
}
const cacheDelays = {};
async function songResponse(e, url) {
  const hit = await findCached(url);
  if (hit) return ranged(hit, e.request.headers.get('range'), 'audio/mpeg');
  // Give the requested audio stream priority before saving the full song for offline use.
  if (!cacheDelays[url]) {
    cacheDelays[url] = new Promise(resolve => setTimeout(resolve, 1800))
      .then(() => cacheSong(url)).finally(() => { delete cacheDelays[url]; });
  }
  e.waitUntil(cacheDelays[url]);
  const r = await fetch(e.request);
  // re-wrapped so every range the player gets has the same (synthetic) origin; Chrome errors when cached and network ranges mix
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: r.headers });
}
// Show saved covers immediately and revalidate once per page load.
const coverChecks = new Map();
const shellChecks = new Set();
async function coverChanged(a, b) {
  const ae = a.headers.get('etag'), be = b.headers.get('etag');
  if (ae && be) return ae !== be;
  const aa = await a.arrayBuffer(), bb = await b.arrayBuffer();
  if (aa.byteLength !== bb.byteLength) return true;
  const x = new Uint8Array(aa), y = new Uint8Array(bb);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return true;
  return false;
}
function refreshCover(url, hit) {
  if (coverChecks.has(url)) return coverChecks.get(url);
  const previous = hit ? hit.clone() : null;
  const task = (async () => {
    const r = await fetch(new Request(url, { cache: 'no-cache' }));
    if (!r.ok || r.status !== 200) throw new Error('bad cover response');
    const changed = previous ? await coverChanged(previous, r.clone()) : false;
    const c = await caches.open(AUDIO_CACHE);
    await c.put(url, r.clone());
    if (changed) {
      const clients = await self.clients.matchAll({ type: 'window' });
      clients.forEach(c => c.postMessage({ type: 'cover-updated', url, revision: Date.now() }));
    }
    return r;
  })();
  coverChecks.set(url, task);
  task.then(() => {}, () => coverChecks.delete(url));
  // Keep only completion state after the request finishes, rather than retaining response bodies.
  task.then(() => { if (coverChecks.get(url) === task) coverChecks.set(url, Promise.resolve(null)); }, () => {});
  return task;
}
async function coverResponse(req, url, e) {
  const hit = await findCached(url);
  if (hit) {
    if (self.navigator.onLine !== false) e.waitUntil(refreshCover(url, hit).then(() => {}).catch(() => {}));
    return hit;
  }
  try {
    let r = await refreshCover(url, null);
    if (r) return r.clone();
    r = await findCached(url);
    if (r) return r;
    throw new Error('cover unavailable');
  } catch (err) {
    return new Response(TRANSPARENT_GIF, { status: 200, headers: { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store' } });
  }
}
// track list: always try the network (no-store) so songs JamJam publishes show up; fall back to the last copy when offline
async function tracksResponse(req) {
  try {
    const r = await fetch(new Request(req.url, { cache: 'no-store' }));
    if (r.ok) { const copy = r.clone(); caches.open(SHELL_CACHE).then(c => c.put(abs('tracks.json'), copy)).catch(() => {}); return r; }
    throw new Error('bad status');
  } catch (err) {
    const hit = await caches.match(abs('tracks.json'), { ignoreSearch: true }) || await caches.match('tracks.json', { ignoreSearch: true });
    return hit || new Response('', { status: 504 });
  }
}
const SHELL_URLS = new Set(SHELL.map(abs));
async function shellResponse(req, e) {
  const u = new URL(req.url), clean = u.origin + u.pathname;
  if (SHELL_URLS.has(clean) || req.mode === 'navigate') {
    const c = await caches.open(SHELL_CACHE);
    let hit = await c.match(clean, { ignoreSearch: true });
    if (!hit && req.mode === 'navigate') hit = await c.match(abs('index.html')) || await c.match(abs('./'));
    if (hit) {
      if (!shellChecks.has(clean) && self.navigator.onLine !== false) {
        shellChecks.add(clean);
        e.waitUntil((async () => {
          try {
            const r = await fetch(clean, { cache: 'no-cache' });
            if (r.ok && r.status === 200) await c.put(clean, r);
          } catch (err) { shellChecks.delete(clean); }
        })());
      }
      return hit;
    }
  }
  try {
    const r = await fetch(req);
    if (r.ok && r.status === 200) { const copy = r.clone(); e.waitUntil(caches.open(SHELL_CACHE).then(c => c.put(req, copy)).catch(() => {})); return r; }
    return r;
  } catch (err) {
    const hit = await caches.open(SHELL_CACHE).then(c => c.match(req, { ignoreSearch: true }));
    if (hit) return hit;
    if (req.mode === 'navigate') { const idx = await caches.match(abs('index.html')) || await caches.match(abs('./')); if (idx) return idx; }
    return new Response('', { status: 504 });
  }
}
self.addEventListener('message', e => {
  if (!e.data || e.data.type !== 'revalidate-covers') return;
  coverChecks.clear();
  e.waitUntil((async () => {
    for (const url of e.data.urls || []) {
      try {
        const u = new URL(url);
        if (u.origin !== location.origin || !/\/covers\/[^/]+\.(jpe?g|png|webp)$/i.test(u.pathname)) continue;
        const hit = await findCached(u.href);
        if (hit) await refreshCover(u.href, hit);
      } catch (err) {}
    }
  })());
});

self.addEventListener('fetch', e => {
  if (e.request.mode === 'navigate') { coverChecks.clear(); shellChecks.clear(); }
  const req = e.request, u = new URL(req.url);
  if (req.method !== 'GET' || u.origin !== location.origin) return;
  const url = u.origin + u.pathname;
  if (/\/songs\/[^/]+\.(mp3|m4a|wav|aac|ogg|flac)$/i.test(u.pathname)) { e.respondWith(songResponse(e, url).catch(() => new Response('', { status: 504 }))); return; }
  if (/\/covers\/[^/]+\.(jpe?g|png|webp)$/i.test(u.pathname)) { e.respondWith(coverResponse(req, url, e)); return; }
  if (/\/videos\//i.test(u.pathname)) return;   // music videos stream straight from the network (Range requests); never stored by Sync Offline
  if (/\/tracks\.json$/i.test(u.pathname)) { e.respondWith(tracksResponse(req)); return; }
  e.respondWith(shellResponse(req, e));
});
