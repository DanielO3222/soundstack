// SoundStack: a 3D cover-stack music player for your own Suno songs. Plain JS, no build step.
(() => {
'use strict';
const $ = s => document.querySelector(s);
let au = $('#au'); const deckA = au;
// listen on both decks; ignore events from the idle deck (except 'ended', which checks for itself)
function onDecks(type, fn) { for (const d of [deckA, deckB]) d.addEventListener(type, e => { if (type !== 'ended' && e.target !== au) return; fn(e); }); }
const deckB = $('#au2'), stage = $('#stage'), stackEl = $('#stack'), wave = $('#wave'), wctx = wave.getContext('2d');
const LS = 'ss-state-v1', VISIBLE = 16;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmt = t => { t = Math.max(0, Math.floor(t || 0)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };
const hash = s => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

// ---------- state ----------
let st = { favs: [], shuffle: false, repeat: 'all', favOnly: false, last: null, filter: 'all', crossfade: 3 };
try { Object.assign(st, JSON.parse(localStorage.getItem(LS) || '{}')); } catch (e) {}
const save = () => { try { localStorage.setItem(LS, JSON.stringify(st)); } catch (e) {} };
// songs removed on this phone (ids like "b:songs/<slug>.mp3" for bundled songs, "u…" for songs added with ＋)
const DEL_KEY = 'deletedTrackIds';
let deletedIds = []; try { deletedIds = JSON.parse(localStorage.getItem(DEL_KEY) || '[]') || []; } catch (e) {}
const saveDeleted = () => { try { localStorage.setItem(DEL_KEY, JSON.stringify(deletedIds)); } catch (e) {} };
let removedInfo = {}; try { removedInfo = JSON.parse(localStorage.getItem('ss-removed-info') || '{}') || {}; } catch (e) {}   // titles/covers for removed songs no longer in tracks.json
const saveRemovedInfo = () => { try { localStorage.setItem('ss-removed-info', JSON.stringify(removedInfo)); } catch (e) {} };
let catalog = [];      // every bundled song from tracks.json, including ones removed on this phone
let lib = [];          // all songs: {id, title, artist, style, cover, color, duration, peaks, url, user, pending}
let queue = [];        // indices into lib in play order (filtered by favorites)
let pos = 0;           // unbounded BROWSE position; front CD case = queue[mod(pos)]
let playPos = 0;       // unbounded PLAYBACK position; playing song = queue[mod(playPos)] (v1.3: browsing is decoupled from playback)
let busy = false, picking = false, userPaused = true;
const mod = (v, n) => ((v % n) + n) % n;
const cur = () => queue.length ? lib[queue[mod(playPos, queue.length)]] : null;   // the song that is playing / loaded
const front = () => queue.length ? lib[queue[mod(Math.round(pos), queue.length)]] : null;     // the CD case in front of the stack

// ---------- ID3v2 reader (title, artist, genre, embedded cover) ----------
function dec(bytes, enc) {
  try {
    if (enc === 0) return new TextDecoder('latin1').decode(bytes);
    if (enc === 1) return new TextDecoder('utf-16').decode(bytes);
    if (enc === 2) return new TextDecoder('utf-16be').decode(bytes);
    return new TextDecoder('utf-8').decode(bytes);
  } catch (e) { return ''; }
}
const clean = s => (s || '').replace(/\0+$/g, '').split('\0')[0].trim();
function termLen(b, i, enc) {   // index just past the null terminator for this encoding
  if (enc === 1 || enc === 2) { while (i + 1 < b.length && !(b[i] === 0 && b[i + 1] === 0)) i += 2; return i + 2; }
  while (i < b.length && b[i] !== 0) i++; return i + 1;
}
function unsync(b) { const o = []; for (let i = 0; i < b.length; i++) { o.push(b[i]); if (b[i] === 0xff && b[i + 1] === 0) i++; } return new Uint8Array(o); }
async function readID3(blob) {
  const head = new Uint8Array(await blob.slice(0, 10).arrayBuffer());
  if (head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return {};
  const ver = head[3], flags = head[5];
  const size = (head[6] & 127) << 21 | (head[7] & 127) << 14 | (head[8] & 127) << 7 | (head[9] & 127);
  let b = new Uint8Array(await blob.slice(10, 10 + size).arrayBuffer());
  if (flags & 0x80 && ver < 4) b = unsync(b);
  let i = 0; const out = {};
  if (flags & 0x40) { const n = ver === 4 ? ((b[0] & 127) << 21 | (b[1] & 127) << 14 | (b[2] & 127) << 7 | (b[3] & 127)) : (b[0] << 24 | b[1] << 16 | b[2] << 8 | b[3]) + 4; i = n; }
  const idLen = ver === 2 ? 3 : 4, hLen = ver === 2 ? 6 : 10;
  while (i + hLen <= b.length) {
    const id = String.fromCharCode(...b.slice(i, i + idLen));
    if (!/^[A-Z0-9]{3,4}$/.test(id)) break;
    let fs = ver === 2 ? (b[i + 3] << 16 | b[i + 4] << 8 | b[i + 5]) : ver === 4 ? ((b[i + 4] & 127) << 21 | (b[i + 5] & 127) << 14 | (b[i + 6] & 127) << 7 | (b[i + 7] & 127)) : (b[i + 4] << 24 | b[i + 5] << 16 | b[i + 6] << 8 | b[i + 7]) >>> 0;
    const fflags = ver === 4 ? b[i + 9] : 0;
    let f = b.slice(i + hLen, i + hLen + fs); i += hLen + fs;
    if (!fs) continue;
    if (fflags & 0x02) f = unsync(f);
    if (fflags & 0x01) f = f.slice(4);   // data length indicator
    const enc = f[0];
    if (/^(TIT2|TT2)$/.test(id)) out.title = clean(dec(f.slice(1), enc));
    else if (/^(TPE1|TP1)$/.test(id)) out.artist = clean(dec(f.slice(1), enc));
    else if (/^(TCON|TCO)$/.test(id)) out.genre = clean(dec(f.slice(1), enc)).replace(/^\(\d+\)/, '');
    else if ((id === 'APIC' || id === 'PIC') && !out.picture) {
      let j = 1, mime;
      if (id === 'PIC') { const fmt3 = String.fromCharCode(...f.slice(1, 4)).toLowerCase(); mime = fmt3 === 'png' ? 'image/png' : 'image/jpeg'; j = 4; }
      else { let k = j; while (k < f.length && f[k] !== 0) k++; mime = dec(f.slice(j, k), 0) || 'image/jpeg'; j = k + 1; }
      j += 1;                 // picture type
      j = termLen(f, j, enc); // description
      const data = f.slice(j);
      if (data.length > 100) { if (!/image\//.test(mime)) mime = data[0] === 0x89 ? 'image/png' : 'image/jpeg'; out.picture = new Blob([data], { type: mime }); }
    }
  }
  return out;
}

// ---------- colors + generated covers ----------
async function dominantColor(src) {
  try {
    const img = await loadImg(src), c = document.createElement('canvas'); c.width = c.height = 40;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, 40, 40);
    const d = x.getImageData(0, 0, 40, 40).data, bins = Array.from({ length: 24 }, () => [0, 0, 0, 0]);
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), v = mx, s = mx ? (mx - mn) / mx : 0;
      if (s < .22 || v < .18) continue;
      let h = mx === mn ? 0 : mx === r ? (g - b) / (mx - mn) : mx === g ? 2 + (b - r) / (mx - mn) : 4 + (r - g) / (mx - mn); h = mod(h / 6, 1);
      const bin = bins[Math.floor(h * 24) % 24], w = s * v * (.3 + v); bin[0] += r * w; bin[1] += g * w; bin[2] += b * w; bin[3] += w;
    }
    const best = bins.reduce((a, b) => b[3] > a[3] ? b : a);
    if (best[3] < .5) return '#7a7f99';
    let [r, g, b] = best.slice(0, 3).map(v => v / best[3]);
    const mx = Math.max(r, g, b), k = clamp(mx, .45, .85) / (mx || 1); [r, g, b] = [r, g, b].map(v => Math.round(clamp(v * k, 0, 1) * 255));
    return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
  } catch (e) { return '#6a5cff'; }
}
function loadImg(src) { return new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; }); }
function genCover(title) {   // only for songs with no embedded art
  const h = hash(title), h1 = h % 360, h2 = (h1 + 40 + (h >> 9) % 120) % 360, c = document.createElement('canvas'); c.width = c.height = 600;
  const x = c.getContext('2d'), g = x.createLinearGradient(0, 0, 600, 600);
  g.addColorStop(0, `hsl(${h1} 75% 52%)`); g.addColorStop(1, `hsl(${h2} 70% 22%)`); x.fillStyle = g; x.fillRect(0, 0, 600, 600);
  for (let i = 0; i < 7; i++) { const r = 80 + ((h >> i) % 200); x.globalAlpha = .18; x.fillStyle = `hsl(${(h1 + i * 30) % 360} 90% 70%)`; x.beginPath(); x.arc((h >> (i * 3)) % 600, (h >> (i * 2 + 1)) % 600, r, 0, 7); x.fill(); }
  x.globalAlpha = .5; x.strokeStyle = '#fff'; x.lineWidth = 3;
  for (let k = 0; k < 5; k++) { x.beginPath(); for (let px = 0; px <= 600; px += 10) x.lineTo(px, 380 + k * 22 + Math.sin(px / 40 + k + h % 7) * (18 - k * 3)); x.stroke(); }
  x.globalAlpha = 1; x.fillStyle = '#fff'; x.font = '700 46px -apple-system, Segoe UI, Roboto, sans-serif'; x.textBaseline = 'bottom';
  const words = title.split(/\s+/), lines = []; let line = '';
  for (const w of words) { if (x.measureText(line + ' ' + w).width > 520 && line) { lines.push(line); line = w; } else line = (line ? line + ' ' : '') + w; }
  lines.push(line); lines.slice(-3).reverse().forEach((l, i) => x.fillText(l, 40, 560 - i * 54));
  return new Promise(ok => c.toBlob(ok, 'image/jpeg', .88));
}

// ---------- IndexedDB for songs added from the phone ----------
const idb = { db: null };
function dbOpen() {
  if (idb.db) return Promise.resolve(idb.db);
  return new Promise((ok, no) => { const r = indexedDB.open('soundstack', 2); r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('songs')) d.createObjectStore('songs', { keyPath: 'id' }); if (!d.objectStoreNames.contains('removed')) d.createObjectStore('removed', { keyPath: 'id' }); }; r.onsuccess = () => ok(idb.db = r.result); r.onerror = () => no(r.error); });
}
async function dbAll() { const db = await dbOpen(); return new Promise((ok, no) => { const r = db.transaction('songs').objectStore('songs').getAll(); r.onsuccess = () => ok(r.result || []); r.onerror = () => no(r.error); }); }
async function dbPut(v) { const db = await dbOpen(); return new Promise((ok, no) => { const t = db.transaction('songs', 'readwrite'); t.objectStore('songs').put(v); t.oncomplete = ok; t.onerror = () => no(t.error); }); }
async function dbStore(store, mode, fn) { const db = await dbOpen(); return new Promise((ok, no) => { const t = db.transaction(store, mode); const r = fn(t.objectStore(store)); t.oncomplete = () => ok(r && r.result); t.onerror = () => no(t.error); }); }
const rmAll = async () => { try { return (await dbStore('removed', 'readonly', s => s.getAll())) || []; } catch (e) { return []; } };
const rmPut = rec => dbStore('removed', 'readwrite', s => s.put(rec));
const rmDel = id => dbStore('removed', 'readwrite', s => s.delete(id));
async function dbDel(id) { const db = await dbOpen(); return new Promise((ok, no) => { const t = db.transaction('songs', 'readwrite'); t.objectStore('songs').delete(id); t.oncomplete = ok; t.onerror = () => no(t.error); }); }

function fromRecord(r) {
  return { id: r.id, title: r.title, artist: r.artist || 'Odisus', style: r.style || 'Added from phone', color: r.color, duration: r.duration, peaks: r.peaks,
    url: URL.createObjectURL(r.blob), cover: URL.createObjectURL(r.cover), user: true, record: r };
}

async function peaksFor(blob) {   // decode at a low sample rate to keep memory small on phones
  try {
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext; if (!OAC) return null;
    const buf = await blob.arrayBuffer(), ctx = new OAC(1, 8000, 8000);
    const ab = await new Promise((ok, no) => { const p = ctx.decodeAudioData(buf, ok, no); if (p && p.then) p.then(ok, no); });
    const d = ab.getChannelData(0), n = 96, L = Math.floor(d.length / n), pk = [];
    for (let i = 0; i < n; i++) { let s = 0; for (let j = i * L; j < (i + 1) * L; j += 4) s += d[j] * d[j]; pk.push(Math.sqrt(s / (L / 4))); }
    const m = Math.max(...pk) || 1; return { peaks: pk.map(v => +(v / m).toFixed(2)), duration: ab.duration };
  } catch (e) { return null; }
}
function durationOf(url) { return new Promise(ok => { const a = new Audio(); a.preload = 'metadata'; a.onloadedmetadata = () => ok(a.duration); a.onerror = () => ok(0); a.src = url; setTimeout(() => ok(0), 8000); }); }

async function addFiles(files) {
  files = [...files].filter(f => /audio|mpeg|mp3|m4a|wav|aac|ogg/i.test(f.type + f.name)); if (!files.length) return;
  toast(`Adding ${files.length} song${files.length > 1 ? 's' : ''}…`);
  let added = 0, lastIdx = -1;
  for (const f of files) {
    try {
      const tags = await readID3(f).catch(() => ({}));
      const title = tags.title || f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Untitled';
      const cover = tags.picture || await genCover(title);
      const curl = URL.createObjectURL(cover), color = await dominantColor(curl); URL.revokeObjectURL(curl);
      const pk = await peaksFor(f), aurl = URL.createObjectURL(f);
      const duration = pk && pk.duration || await durationOf(aurl); URL.revokeObjectURL(aurl);
      const rec = { id: 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), title, artist: tags.artist || 'Odisus', style: tags.genre || 'Added from phone',
        color, duration, peaks: pk ? pk.peaks : null, blob: f, cover, added: Date.now() };
      await dbPut(rec);
      const s = fromRecord(rec); predecode(s); const dup = lib.findIndex(x => x.pending && x.title.toLowerCase() === title.toLowerCase());
      if (dup >= 0) { s.color = lib[dup].color || s.color; lib[dup] = s; lastIdx = dup; } else { lib.push(s); lastIdx = lib.length - 1; }
      added++;
    } catch (e) { console.warn('add failed', e); }
  }
  if (!added) { toast("Couldn't read that file"); return; }
  const was = !au.paused; rebuildQueue(lib[lastIdx]); playPos = pos; playingSong = cur(); loadedId = null; renderStack(false); showSong(1); renderList(); followFront(true); updateBrowse();
  toast(`Added ${added} song${added > 1 ? 's' : ''} ✓`);
}

// ---------- library + queue ----------
function shuffled(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function rebuildQueue(keep) {
  keep = keep || cur();
  if (st.favOnly && (!st.filter || st.filter === 'all')) st.filter = 'favs';   // older saved state
  let idx = lib.map((s, i) => i).filter(i => inFilter(lib[i]));
  updateEmpty();
  if (st.shuffle) { idx = shuffled(idx); const k = idx.indexOf(lib.indexOf(keep)); if (k > 0) idx.unshift(idx.splice(k, 1)[0]); }
  queue = idx;
  const k = queue.indexOf(lib.indexOf(keep)); pos = k >= 0 ? k : 0;
  const kp = queue.indexOf(lib.indexOf(playingSong || keep)); playPos = kp >= 0 ? kp : pos;
}
let playingSong = null;   // remembered across queue rebuilds

// ---------- 3D stack ----------
const cards = new Map();   // virtual index -> element
let geo = {};
function layout() {
  const w = stage.clientWidth, h = stage.clientHeight, W = Math.round(clamp(Math.min(w * .66, h * .60), 140, 300));   // v1.3.1: bigger cases (lots of free space on the side)
  document.documentElement.style.setProperty('--W', W + 'px'); document.documentElement.style.setProperty('--T', Math.round(W * .075) + 'px');
  geo = { W, x0: w * .07, y0: h - W - h * .05, dx: W * .15, dy: W * .19, dz: W * .24 };
}
// v1.3.6: continuous position and direction through the front case, spread over several slots
function flowSegment(a, b, ma, mb, u, len) {
  const u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * a + (u3 - 2 * u2 + u) * len * ma + (-2 * u3 + 3 * u2) * b + (u3 - u2) * len * mb;
}
function slotTf(k) {
  const g = geo; let x, y, z, o = 1, rz = 0, sh = 0;
  if (k >= 3) {
    x = g.x0 + k * g.dx + g.dx * 1.1; y = g.y0 - k * g.dy - g.dy * .9; z = -k * g.dz - g.dz * 1.2;
    o = k >= VISIBLE - 1 ? 0 : k > 10 ? 1 - (k - 10) / 5 : 1;
    sh = Math.min(.6, .1 + k * .035);
  } else {
    // Coordinates in case widths. Preserve the front case and the stack from slot 3 onward.
    const exit = [-1.15, .42, .35], frontP = [0, 0, .1];
    const exitM = [1.45, -.46, -.20], mid = [.60, -.31, -.34];
    const end = [.615, -.741, -1.008], back = [.15, -.19, -.24];
    let q;
    if (k < 0) {
      const u = Math.min(1, -k);
      q = frontP.map((f, i) => flowSegment(exit[i], f, exitM[i], mid[i], 1 - u, 1));
      o = 1 - u;
      rz = -8 * u * u * (2 - u);
    } else {
      const u = k / 3;
      q = frontP.map((f, i) => flowSegment(f, end[i], mid[i], back[i], u, 3));
      sh = flowSegment(0, .205, 0, .035, u, 3);
    }
    x = g.x0 + g.W * q[0]; y = g.y0 + g.W * q[1]; z = g.W * q[2];
  }
  return { t: `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,${z.toFixed(1)}px) rotateY(34deg) rotateX(-4deg) rotateZ(${rz}deg)`, o, sh };
}
const pool = [], decoded = new Map();
let videoBrowseReady = false, videoBrowseAway = false, fullVideo = false;
const coverRevisions = new Map();
function coverKey(src) { const u = new URL(src, location.href); u.search = ''; u.hash = ''; return u.href; }
function coverSrc(src) {
  if (!src || !coverRevisions.size || /^(blob:|data:)/.test(src)) return src;
  const rev = coverRevisions.get(coverKey(src));
  return rev ? src + (src.includes('?') ? '&' : '?') + 'cover=' + rev : src;
}
function predecode(s) {
  if (!s.cover) return;
  const src = coverSrc(s.cover);
  if (decoded.has(src)) return;
  const i = new Image(); i.decoding = 'async'; i.src = src; decoded.set(src, i);
  if (i.decode) i.decode().catch(() => {});
}
// Prepare nearby covers in the direction of travel without decoding the whole library at startup.
let coverBase = null, coverDir = 1, coversStarted = false;
// After the first paint, prepare every remaining cover in small batches, including reverse entries.
let remainingCoversRunning = false, remainingCoversAgain = false, remainingCoversStarted = false;
async function loadRemainingCovers() {
  if (!remainingCoversStarted) return;
  if (remainingCoversRunning) { remainingCoversAgain = true; return; }
  remainingCoversRunning = true;
  try {
    do {
      remainingCoversAgain = false;
      const n = queue.length, base = Math.floor(pos), ordered = [];
      // Alternate backward and forward neighbors, then include any other library songs.
      for (let d = 1; d <= n; d++) {
        ordered.push(lib[queue[mod(base - d, n)]], lib[queue[mod(base + d, n)]]);
      }
      ordered.push(...lib);
      const pending = [];
      const seen = new Set();
      for (const song of ordered) {
        if (!song || !song.cover) continue;
        const src = coverSrc(song.cover);
        if (!decoded.has(src) && !seen.has(src)) { seen.add(src); pending.push(song); }
      }
      let i = 0;
      const worker = async () => {
        while (i < pending.length) {
          const song = pending[i++];
          predecode(song);
          const im = decoded.get(coverSrc(song.cover));
          try { if (im && im.decode) await im.decode(); } catch (e) {}
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      };
      await Promise.all([worker(), worker(), worker()]);
    } while (remainingCoversAgain);
  } finally { remainingCoversRunning = false; }
}
function warmCovers(force = false) {
  const n = queue.length; if (!coversStarted || !n) return;
  const base = Math.floor(pos);
  if (!force && base === coverBase) return;
  if (coverBase !== null && base !== coverBase) coverDir = base > coverBase ? 1 : -1;
  coverBase = base;
  const order = [0];
  for (let i = 1; i <= 12; i++) order.push(i * coverDir);
  for (let i = 1; i <= 4; i++) order.push(-i * coverDir);
  const seen = new Set();
  for (const d of order) {
    const song = lib[queue[mod(base + d, n)]];
    if (song && song.cover && !seen.has(song.cover)) { seen.add(song.cover); predecode(song); }
  }
}
function makeCard(song) {
  const reuse = pool.pop(); if (reuse) { setCardSong(reuse, song); return reuse; }
  const el = document.createElement('div'); el.className = 'case';
  el.innerHTML = '<div class="f-back"></div><div class="f-left"></div><div class="f-right"></div><div class="f-top"></div><div class="f-bot"></div><div class="f-front"><img alt="" draggable="false" decoding="async"><div class="hinge"></div><div class="case-cap"><b></b><span></span></div><div class="gloss"></div><div class="shade"></div></div>';
  setCardSong(el, song); return el;
}
function setCardSong(el, song) {
  if (el._song === song) return; el._song = song;
  const img = el._img || (el._img = el.querySelector('img')); img.src = coverSrc(song.cover) || ''; el.style.setProperty('--sc', song.color || '#888'); el.dataset.title = song.title;
  const cap = el.querySelector('.case-cap'); if (cap) { cap.querySelector('b').textContent = song.title || ''; cap.querySelector('span').textContent = [song.artist, song.duration ? fmt(song.duration) : ''].filter(Boolean).join('  ·  '); }
}
// v1.3.2: write a style only when its value actually changed (fewer style recalcs per frame on iOS Safari)
function place(el, k, dur) {
  const s = slotTf(k), c = el._c || (el._c = {});
  if (c.d !== dur) { el.style.setProperty('--d', dur + 's'); c.d = dur; }
  if (c.t !== s.t) { el.style.transform = s.t; c.t = s.t; }
  const o = String(s.o); if (c.o !== o) { el.style.opacity = o; c.o = o; }
  const sh = s.sh.toFixed(3); if (c.sh !== sh) { (el._shade || (el._shade = el.querySelector('.shade'))).style.opacity = sh; c.sh = sh; }   // shade opacity directly (composited) instead of a --sh variable that restyles the subtree
  const fr = Math.abs(k) < .5; if (c.fr !== fr) { el.classList.toggle('front', fr); c.fr = fr; }
  const hid = s.o <= 0; if (c.hid !== hid) { el.style.visibility = hid ? 'hidden' : ''; c.hid = hid; }   // fully faded cases are skipped by the compositor
}
function syncZ() {   // stacking order only depends on floor(pos); z-index is written only when a card's value changes (new card or floor(pos) moved)
  const b = Math.floor(pos);
  cards.forEach((el, v) => { const z = String(Math.round(100 - (v - b))); const c = el._c || (el._c = {}); if (c.z === z) return; el.style.zIndex = z; c.z = z; });
}
function renderStack(instant, dur = .6) {
  const n = queue.length; $('#empty').hidden = !!n; if (!n) updateEmpty();
  if (!n) { cards.forEach(el => el.remove()); cards.clear(); return; }
  const base = Math.floor(pos), want = new Set(); for (let v = base - 1; v < base + VISIBLE; v++) want.add(v);   // base-1: the case sliding out in front
  cards.forEach((el, v) => { if (!want.has(v)) {
    cards.delete(v); const k = v < pos ? -1 : VISIBLE;
    if (instant) { el.remove(); if (pool.length < 18) pool.push(el); return; }
    place(el, k, dur); setTimeout(() => { el.remove(); if (pool.length < 8) pool.push(el); }, dur * 1000 + 60);
  } });
  for (let v = base - 1; v < base + VISIBLE; v++) {
    const song = lib[queue[mod(v, n)]]; let el = cards.get(v);
    if (!el) {
      if (v < base && pos === base) continue;   // nothing sliding out when settled
      el = makeCard(song); cards.set(v, el); stackEl.appendChild(el);
      if (!instant) { place(el, v < pos && !cards.has(v + 1) ? -1 : (v <= pos ? -1 : VISIBLE), 0); el.getBoundingClientRect(); }
    } else setCardSong(el, song);
    place(el, v - pos, instant ? 0 : dur);
    if (v < base && pos === base && instant) { el.remove(); cards.delete(v); }
  }
  syncZ(); warmCovers();
  if (videoBrowseReady) syncVideoBrowse();
}
function step(dir, dur) { if (!queue.length) return; if (glide) { stopGlide(); pos = Math.round(pos); setMoving(false); } pos += dir;   // v1.3.4: wheel/trackpad during a long glide takes over from the case in front
  renderStack(false, dur); if (!picking) buzz(8); }

// ---------- now playing UI ----------
let bgFlip = 0, lastBg = '';
function setBg(song) {
  const key = song.cover + song.color; if (key === lastBg) return; lastBg = key;
  const nx = $('#bg' + (bgFlip ^ 1)), old = $('#bg' + bgFlip); bgFlip ^= 1;
  nx.style.setProperty('--img', song.cover ? `url("${coverSrc(song.cover)}")` : 'none'); nx.style.setProperty('--c', song.color || '#444');
  nx.classList.add('on'); old.classList.remove('on');
  document.documentElement.style.setProperty('--accent', song.color || '#6a5cff');
  document.querySelector('meta[name=theme-color]').content = song.color ? `color-mix(in srgb, ${song.color} 30%, #000)` : '#0b0b10';
}
let infoAnim = 0;
function showSong(dir) {
  const s = cur(); if (!s) { $('#title').textContent = 'SoundStack'; $('#meta').textContent = lib.length ? 'Nothing in this playlist yet' : 'Add songs to get started'; badge(null); return; }
  const info = $('#info'), set = () => {
    $('#title').textContent = s.title; $('#title').classList.toggle('long', s.title.length > 22);
    $('#meta').textContent = [s.artist, s.duration ? fmt(s.duration) : '', s.style].filter(Boolean).join('  ·  ');
  };
  const id = ++infoAnim;
  if (!dir || !info.animate) set();
  else {
    const off = 12 * dir;
    info.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateY(${-off}px)` }], { duration: 140, easing: 'ease-in', fill: 'forwards' }).onfinish = () => {
      if (id !== infoAnim) return; set();
      info.animate([{ opacity: 0, transform: `translateY(${off}px)` }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'forwards' });
    };
  }
  if (browsingAway()) setBg(front()); else setBg(s); $('#btn-fav').classList.toggle('on', st.favs.includes(s.id)); drawWave(); renderListCur(); updateBrowse();
}

// ---------- playback ----------
let loadedId = null;
function loadCur() {
  const s = cur(); if (!s) return false;
  if (s.pending) { return false; }
  if (loadedId !== s.id) { loadedId = s.id; au.src = s.playUrl || s.url; st.last = s.id; save(); updateSession(); prepareOfflineSrc(s); }
  return true;
}
// If the song is saved offline, swap the <audio> source to a Blob URL of that copy (keeps position + play state).
async function prepareOfflineSrc(s) {
  if (s.user || !s.url || s.playUrl) return;
  const blob = await cachedBlob(s.url); if (!blob || loadedId !== s.id || s.playUrl) return;
  s.playUrl = URL.createObjectURL(blob);
  const wasBlob = (au.getAttribute('src') || '').startsWith('blob:');
  if (wasBlob) return;
  const t = au.currentTime, playing = !au.paused;
  au.src = s.playUrl;
  const restore = () => { try { if (t) au.currentTime = t; } catch (e) {} if (playing && !userPaused) au.play().catch(() => {}); };
  if (au.readyState >= 1) restore(); else au.addEventListener('loadedmetadata', restore, { once: true });
}
function play() {
  const s = cur(); if (!s) return;
  if (s.pending) { toast('Add this song’s MP3: in Suno tap ⋯ → Download → MP3, then tap ＋'); return; }
  loadCur(); userPaused = false; if (!sleep.fading) { setDeckVolume(deckA, 1); setDeckVolume(deckB, 1); } const p = au.play();
  if (mvBootPending) {
    clearTimeout(mvBootTimer);
    au.addEventListener('playing', releaseBootVideo, { once: true });
    mvBootTimer = setTimeout(releaseBootVideo, 1500);
  } if (p && p.catch) p.catch(e => { if (e.name !== 'AbortError') { userPaused = true; syncPlay(); } });
}
function followFront(wasPlaying) { const s = cur(); if (!s || s.id === loadedId) return; if (wasPlaying && !s.pending) play(); else { au.pause(); loadCur(); } }
function pause() { userPaused = true; if (sleep.fading) { cancelFade(); setDeckVolume(deckA, 1); setDeckVolume(deckB, 1); } au.pause(); deckA.pause(); deckB.pause(); }
function toggle() { au.paused ? play() : pause(); }
function go(dir, dur = .6) {
  if (picking || !queue.length) return;
  abortCrossfade(); { const idle = au === deckA ? deckB : deckA; if (!idle.paused) idle.pause(); }
  const wasPlaying = !au.paused || !userPaused;
  step(dir, dur); showSong(dir);
  if (wasPlaying) { if (cur().pending) { au.pause(); } else play(); } else loadCur();
  badge(wasPlaying && !cur().pending ? 'Now playing' : null);
}
function syncPlay() {
  $('#play-path').setAttribute('d', au.paused ? 'M8 5v14l11-7z' : 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z');
  $('#btn-play').setAttribute('aria-label', au.paused ? 'Play' : 'Pause');
  const b = $('#badge'); b.classList.toggle('paused', au.paused);
  if (!au.paused && !b.classList.contains('show')) badge('Now playing');
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = au.paused ? 'paused' : 'playing';
}
onDecks('play', syncPlay); onDecks('pause', syncPlay); onDecks('ended', onEnded);
function onEnded(e) {
  if (e && e.target !== au) return;            // the idle deck finishing a fade-out
  if (xf.active) { finishCrossfade(); return; }
  if (sleep.endOfSong) { sleepFired(); return; }
  if (st.repeat === 'one') { au.currentTime = 0; play(); return; }
  if (st.repeat === 'off' && mod(playPos, queue.length) === queue.length - 1) { userPaused = true; syncPlay(); return; }
  advanceAuto();
}
// move to the next song automatically; uses the other deck if it already has that song preloaded (gapless)
function advanceAuto() {
  if (!queue.length) return;
  let tries = 0; do { stepPlay(1); tries++; } while (cur().pending && tries < queue.length);
  showSong(1);
  const s = cur(), other = au === deckB ? $('#au') : deckB;
  if (s && preloaded.id === s.id && preloaded.deck === other && other.getAttribute('src')) {
    const old = au; au = other; preloaded = { id: null, deck: null };
    loadedId = s.id; st.last = s.id; save(); updateSession();
    try { if (au.currentTime) au.currentTime = 0; } catch (e) {}
    old.pause();
    userPaused = false; au.play().catch(() => { au = old; loadedId = null; play(); });
    syncPlay(); return;
  }
  play();
}
// recover from a broken stream (e.g. the service worker took over mid-song on the first visit): reload at the same spot
let errTries = 0, lastT = 0;
const bust = u => u.startsWith('blob:') ? u : u.split('?')[0] + '?r=' + Date.now().toString(36);   // fresh URL so the browser doesn't mix its old network buffer with service-worker data
let errAt = 0;
onDecks('timeupdate', () => { if (au.currentTime > 0) lastT = au.currentTime; if (errTries && au.currentTime > errAt + 5) errTries = 0; });
onDecks('error', () => {
  const s = cur(); if (!au.getAttribute('src') || !s || s.id !== loadedId) return;
  if (errTries++ < 2) { const t = lastT, resume = !userPaused; errAt = t; au.src = bust(s.url); au.addEventListener('loadedmetadata', () => { try { au.currentTime = t; } catch (e) {} }, { once: true }); if (resume) au.play().catch(() => {}); return; }
  if (!s.user && !navigator.onLine) { cachedBlob(s.url).then(b => { if (b && loadedId === s.id) { s.playUrl = URL.createObjectURL(b); au.src = s.playUrl; if (!userPaused) au.play().catch(() => {}); } else toast('This song isn’t saved offline yet. Sync when you have signal.'); }); return; }
  if (!userPaused) toast("Couldn't play this song");
});
let lastPos = 0;
onDecks('timeupdate', () => {
  $('#t-cur').textContent = fmt(au.currentTime);
  const now = performance.now(); if (now - lastPos > 1000 && 'mediaSession' in navigator && navigator.mediaSession.setPositionState && isFinite(au.duration)) {
    lastPos = now; try { navigator.mediaSession.setPositionState({ duration: au.duration, position: Math.min(au.currentTime, au.duration), playbackRate: au.playbackRate || 1 }); } catch (e) {}
  }
});
onDecks('loadedmetadata', () => { const s = cur(); if (s && isFinite(au.duration)) { if (!s.duration || Math.abs(s.duration - au.duration) > 1) { s.duration = au.duration; showSong(0); } } drawWave(); });

function absUrl(u) { return new URL(u, location.href).href; }
function updateSession() {
  const s = cur(); if (!s || !('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: s.title, artist: s.artist || 'Odisus', album: 'SoundStack',
      artwork: s.cover ? [{ src: s.user ? s.cover : absUrl(coverSrc(s.cover)), sizes: '600x600', type: 'image/jpeg' }] : [] });
  } catch (e) {}
}
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession, h = (a, f) => { try { ms.setActionHandler(a, f); } catch (e) {} };
  h('play', play); h('pause', pause); h('previoustrack', () => skipPlay(-1)); h('nexttrack', () => skipPlay(1));
  h('seekto', d => { au.currentTime = d.seekTime; drawWave(); });
  h('seekbackward', d => { au.currentTime = Math.max(0, au.currentTime - (d.seekOffset || 10)); });
  h('seekforward', d => { au.currentTime = Math.min(au.duration || 1e9, au.currentTime + (d.seekOffset || 10)); });
}

// ---------- waveform scrubber ----------
function fakePeaks(id) { let h = hash(id); return Array.from({ length: 96 }, (_, i) => { h = Math.imul(h ^ (h >>> 13), 1103515245) >>> 0; return .35 + .5 * Math.abs(Math.sin(i / 7 + (h % 100) / 50)) * ((h % 1000) / 1000 * .5 + .5); }); }
let scrubbing = false;
function drawWave() {
  const dpr = window.devicePixelRatio || 1, w = wave.clientWidth, h = wave.clientHeight; if (!w) return;
  if (wave.width !== Math.round(w * dpr)) { wave.width = Math.round(w * dpr); wave.height = Math.round(h * dpr); }
  const x = wctx; x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, w, h);
  const s = cur(); if (!s) return;
  const pk = s.peaks && s.peaks.length ? s.peaks : (s._fp = s._fp || fakePeaks(s.id));
  const d = (loadedId === s.id && isFinite(au.duration) && au.duration) || s.duration || 1, t = loadedId === s.id ? au.currentTime : 0, p = clamp(t / d, 0, 1);
  const n = pk.length, bw = w / n, mid = h * .58;
  for (let i = 0; i < n; i++) {
    const v = Math.max(.08, pk[i]), bh = v * (h * .5), xx = i * bw + bw * .2, played = (i + .5) / n <= p;
    x.fillStyle = played ? 'rgba(255,255,255,.95)' : 'rgba(255,255,255,.28)';
    x.fillRect(xx, mid - bh, Math.max(1, bw * .55), bh * 1.0); x.fillStyle = played ? 'rgba(255,255,255,.35)' : 'rgba(255,255,255,.1)'; x.fillRect(xx, mid + 2, Math.max(1, bw * .55), bh * .35);
  }
  const px = p * w; x.fillStyle = '#fff'; x.fillRect(px - 1, 2, 2, h - 4); x.beginPath(); x.arc(px, 4, scrubbing ? 5 : 3.5, 0, 7); x.fill();
  $('#t-dur').textContent = fmt(d); if (!scrubbing) $('#t-cur').textContent = fmt(t);
}
function seekAt(e) {
  const r = wave.getBoundingClientRect(), p = clamp((e.clientX - r.left) / r.width, 0, 1), s = cur(); if (!s || s.pending) return;
  loadCur(); const d = isFinite(au.duration) && au.duration ? au.duration : s.duration || 0;
  if (d) { try { au.currentTime = p * d; } catch (err) {} $('#t-cur').textContent = fmt(p * d); }
  drawWave();
}
wave.addEventListener('pointerdown', e => { scrubbing = true; wave.setPointerCapture(e.pointerId); seekAt(e); });
wave.addEventListener('pointermove', e => { if (scrubbing) seekAt(e); });
const endScrub = () => { scrubbing = false; drawWave(); };
wave.addEventListener('pointerup', endScrub); wave.addEventListener('pointercancel', endScrub);
(function loop() { if (!au.paused || scrubbing) drawWave(); requestAnimationFrame(loop); })();

// ---------- Pick for me (slot-machine spin) ----------
let tctx = null;
function tick(tt) {   // soft mechanical click per card, pitch drops as the spin slows
  try {
    tctx = tctx || new (window.AudioContext || window.webkitAudioContext)(); const t = tctx.currentTime, o = tctx.createOscillator(), g = tctx.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(1400 - tt * 700, t); o.frequency.exponentialRampToValueAtTime(240, t + .03);
    g.gain.setValueAtTime(.05, t); g.gain.exponentialRampToValueAtTime(.0001, t + .05); o.connect(g).connect(tctx.destination); o.start(t); o.stop(t + .06);
  } catch (e) {}
}
function flash() { const f = $('#glow'); f.classList.remove('burst'); void f.offsetWidth; f.classList.add('burst'); }
let badgeT = 0;
function badge(text, pop) {
  const b = $('#badge'); clearTimeout(badgeT);
  if (!text) { b.classList.remove('show'); return; }
  $('#badge-t').textContent = text; b.classList.add('show');
  if (pop) { b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop'); }
}
async function pick() {
  if (picking || queue.length < 1) return;
  const playable = queue.filter(i => !lib[i].pending); if (!playable.length) { toast('Add a song first'); return; }
  picking = true; const btn = $('#btn-pick'); btn.classList.add('busy'); $('#pick-t').textContent = 'Picking…';
  $('#info').classList.add('picking'); badge('Picking…');
  const n = queue.length; let target;
  do { target = Math.floor(Math.random() * n); } while ((lib[queue[target]].pending || (n > 1 && target === mod(pos, n) && playable.length > 1)));
  const steps = 14 + Math.floor(Math.random() * 6) + mod(target - pos - 14, n);   // always spins a while, lands on target
  for (let i = 0; i < steps; i++) {
    const tt = i / (steps - 1), interval = 55 + 420 * tt * tt * tt;   // fast at first, then eases into the stop
    pos += 1; renderStack(false, Math.min(.7, interval / 1000 * 1.6)); buzz(tt > .7 ? 12 : 6); tick(tt);
    $('#title').textContent = cur().title; $('#title').classList.toggle('long', cur().title.length > 22);
    await new Promise(r => setTimeout(r, interval));
  }
  picking = false; playPos = pos; playingSong = cur(); btn.classList.remove('busy'); $('#pick-t').textContent = 'Pick for me';
  $('#info').classList.remove('picking'); showSong(1); play(); badge('✦ Tonight’s pick', true); buzz([20, 40, 30]); flash();
  setTimeout(() => { if (!au.paused) badge('Now playing'); }, 3500);
}

// ======================= v1.3: browse the stack without changing playback =======================
const browsingAway = () => { const f = front(), c = cur(); return !!(f && c && f.id !== c.id); };
// advance/rewind PLAYBACK by dir; the stack follows only if it was showing the playing song
function stepPlay(dir) {
  if (!queue.length) return;
  const follow = mod(Math.round(pos), queue.length) === mod(playPos, queue.length);
  playPos += dir; playingSong = cur();
  if (follow) pos += dir;
  renderStack(false, .6); if (!picking) buzz(8);
}
function skipPlay(dir) {
  if (picking || !queue.length) return;
  abortCrossfade(); { const idle = au === deckA ? deckB : deckA; if (!idle.paused) idle.pause(); }
  const wasPlaying = !au.paused || !userPaused;
  stepPlay(dir); showSong(dir);
  if (wasPlaying) { if (cur().pending) au.pause(); else play(); } else loadCur();
  badge(wasPlaying && !cur().pending ? 'Now playing' : null);
  updateBrowse();
}
// flip the front CD case only (playback untouched)
function browse(dir, dur = .45) {
  if (picking || !queue.length) return;
  step(dir, dur); updateBrowse();
}
function browseGlow(song) { if (holdGlideGlow) { pendingGlideGlow = true; return; } pendingGlideGlow = false; setBg(song); }
let browseSig = null;
function updateBrowse() {
  const box = $('#browse'); if (!box) return;
  const f = front(), away = browsingAway();
  const sig = (away ? '1' : '0') + '|' + (f ? f.id : '') + '|' + ((cur() || {}).id || '');
  if (sig === browseSig && box.hidden === !away) return;   // v1.3.2: nothing changed since the last frame
  browseSig = sig;
  box.hidden = !away;
  if (away) {
    $('#br-title').textContent = f.title;
    $('#br-meta').textContent = [f.artist, f.duration ? fmt(f.duration) : ''].filter(Boolean).join('  ·  ');
    browseGlow(f);   // defer expensive background repaints until a fast glide slows down
  } else if (cur()) { browseGlow(cur()); }
  stackEl.classList.toggle('browsing', away);
}
function snapToPlaying() {
  if (!queue.length) return;
  pos = Math.round(pos); stopGlide(); setMoving(false); const n = queue.length, fwd = mod(playPos - pos, n), back = fwd - n;
  const d = Math.abs(back) < fwd ? back : fwd;
  if (d) { pos += d; renderStack(false, .6); }
  if (videoBrowseReady && !d) renderStack(true);
  updateBrowse();
}
function playBrowsed() {
  const f = front(); if (!f) return;
  if (f.pending) { toast('Add this song’s MP3: in Suno tap ⋯ → Download → MP3, then tap ＋'); return; }
  abortCrossfade(); { const idle = au === deckA ? deckB : deckA; if (!idle.paused) idle.pause(); }
  playPos = pos; playingSong = f; loadedId = null;
  if (f.video) { mvPref = 'video'; videoBrowseAway = false; }
  showSong(0); play(); badge('Now playing'); updateBrowse();
}
// v1.3.4: a button pressed while a flick is still coasting lands the glide on the case it was heading for
function landGlide() { if (!glide) return; const t = glideTarget; stopGlide(); if (t != null) pos = t; else pos = Math.round(pos); setMoving(false); renderStack(true); updateBrowse(); }
function queuePlayNext() {
  landGlide();   // don't let a still-coasting glide carry the stack off the browsed case
  const f = front(), c = cur(); if (!f || !c || f === c) return;
  const fi = lib.indexOf(f), ci = lib.indexOf(c);
  // move the browsed song to right after the playing song in the play order
  const at = queue.indexOf(fi); if (at >= 0) queue.splice(at, 1);
  const p = queue.indexOf(ci);
  queue.splice(p + 1, 0, fi);
  // keep playback + browse pointing at the same songs
  playPos = queue.indexOf(ci);
  const fb = queue.indexOf(fi, p + 1); pos = fb >= 0 ? fb : playPos;
  playingSong = c;
  cards.forEach(el => el.remove()); cards.clear(); renderStack(true);
  preloaded = { id: null, deck: null };
  updateBrowse(); buzz(10);
  toast('Up next: ' + f.title);
}
$('#br-play').onclick = e => { e.stopPropagation(); landGlide(); playBrowsed(); };
$('#br-next').onclick = e => { e.stopPropagation(); queuePlayNext(); };
$('#br-back').onclick = e => { e.stopPropagation(); snapToPlaying(); };
$('#browse').addEventListener('pointerdown', e => e.stopPropagation());
$('#info').addEventListener('click', () => snapToPlaying());

// ---------- swipe on the stack (v1.3.4: proportional iOS-style friction glide; v1.3.3: slower, flowing glide; v1.3.2: rAF-coalesced 1:1 drag, time-windowed flick velocity, momentum glide into a critically damped snap; playback untouched) ----------
let sw = null, glide = 0, glideTarget = null, dragRaf = 0;
const floatEl = $('#float');
const caseStep = () => Math.max(56, (geo.W || 180) * .42);   // finger px that moves the stack by one case
let holdGlideGlow = false, pendingGlideGlow = false;
function resumeGlideGlow() {
  holdGlideGlow = false;
  if (!pendingGlideGlow) return;
  pendingGlideGlow = false;
  if (browsingAway()) setBg(front()); else if (cur()) setBg(cur());
}
function setMoving(on) {
  if (stackEl.classList.contains('drag') !== on) stackEl.classList.toggle('drag', on);
  if (floatEl.classList.contains('still') !== on) floatEl.classList.toggle('still', on);
  if (!on) resumeGlideGlow();
}
function stopGlide() { if (glide) cancelAnimationFrame(glide); glide = 0; glideTarget = null; resumeGlideGlow(); }
// v1.3.6: finite, gentle easing. Every release ends at zero speed without a final jump.
function finishMotion() {
  glide = 0; glideTarget = null; setMoving(false); renderStack(true);
  resumeGlideGlow(); updateBrowse();
}
function runMotion(target, T, curve) {
  stopGlide(); glideTarget = target;
  const start = pos, D = target - start;
  if (Math.abs(D) < .0005) { pos = target; finishMotion(); return; }
  setMoving(true);
  const t0 = performance.now();
  const tick = now => {
    const u = clamp((Math.max(now, t0) - t0) / (T * 1000), 0, 1);
    if (u >= 1 || Math.abs(D * (1 - curve(u))) < .0025) { pos = target; finishMotion(); buzz(6); return; }
    pos = start + D * curve(u);
    renderStack(true);
    if (holdGlideGlow && (u >= .65 || Math.abs(target - pos) < 1.25)) { resumeGlideGlow(); updateBrowse(); }
    updateBrowse();
    glide = requestAnimationFrame(tick);
  };
  glide = requestAnimationFrame(tick);
}
// Slow releases drift to the nearest case from their current velocity; no abrupt pull.
function springTo(target, v0) {
  const D = target - pos, A = Math.abs(D);
  const toward = A > 0 ? v0 * Math.sign(D) : 0;
  const T = .7 + .4 * Math.min(1, A / .5);
  const m = A > 0 ? clamp(toward * T / A, 0, 1.5) : 0;
  runMotion(target, T, u => u * u * (3 - 2 * u) + m * (u * u * u - 2 * u * u + u));
}
function settleTo(target, dur) { springTo(target, 0); }   // kept for tap / cancel settles
// Distance still follows v1.3.4/v1.3.5; the coast itself runs about 17% slower and ends with zero velocity.
const K_FRIC = 2.6;   // projection only: preserve swipe-strength-to-distance
const COAST_RATE = 2.15;
function coastTo(target, v0) {
  const D = target - pos, A = Math.abs(D);
  let speed = Math.abs(v0) * (COAST_RATE / K_FRIC);
  // Only soften extremely fast releases; retain ordering between swipe strengths.
  if (speed > 42) speed = 42 + (speed - 42) * .75;
  let k = A > 0 ? speed / A : COAST_RATE;
  if (!(k > 0)) k = COAST_RATE;
  k = clamp(k, 1.5, 3.0);   // short flicks no longer snap in at the old maximum of 5.5
  // Retain the long friction coast, then reach rest at zero speed in finite time.
  runMotion(target, 6 / k, u => 1 - (1 - u) * (1 - u) * Math.exp(-4 * u));
  if (glide && A > 2) holdGlideGlow = true;
}
// drag: pointer samples are stored immediately, the stack is redrawn once per animation frame
function dragPosFor(s, dx, dy) {
  // v1.3.5: move cases WITH the finger along the stack's down-left / up-right axis (pull down or left = next, push up or right = prev)
  const d = dy - dx * 0.65;
  return s.pos0 + d / caseStep();
}
function applyDrag() {
  dragRaf = 0; if (!sw || !sw.moved) return;
  pos = sw.pend; renderStack(true); updateBrowse();
}
stage.addEventListener('pointerdown', e => {
  if (picking) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  // catch a glide mid-flight: the stack stops under the finger; a tap that only caught it must not start playback
  const caught = !!glide;
  if (glide) { stopGlide(); setMoving(true); }
  const now = pointerTime(e);
  sw = { id: e.pointerId, x: e.clientX, y: e.clientY, pos0: pos, pend: pos, moved: false, caught, fromVideo: document.body.classList.contains('mv-on'), hist: [{ p: pos, t: now }] };
  try { stage.setPointerCapture(e.pointerId); } catch (err) {}
});
stage.addEventListener('pointermove', e => {
  if (!sw || e.pointerId !== sw.id) return;
  const dx = e.clientX - sw.x, dy = e.clientY - sw.y;
  sw.dx = dx; sw.dy = dy;
  if (!sw.moved && Math.hypot(dx, dy) < 6) return;
  if (!sw.moved) {
    sw.moved = true; setMoving(true);
    if (sw.fromVideo) { videoBrowseAway = true; updateVideo(); }
  }
  sw.pend = dragPosFor(sw, dx, dy);
  const now = pointerTime(e); sw.hist.push({ p: sw.pend, t: now }); while (sw.hist.length > 2 && now - sw.hist[0].t > 120) sw.hist.shift();
  if (!dragRaf) dragRaf = requestAnimationFrame(applyDrag);
});
function pointerTime(e) { return e && Number.isFinite(e.timeStamp) && e.timeStamp > 0 ? e.timeStamp : performance.now(); }
function releaseVelocity(s, now) {
  const h = s.hist; if (h.length < 2) return 0;
  const lastT = h[h.length - 1].t;
  if (now - lastT > 120) return 0;   // finger paused before lifting: no flick
  // least-squares slope over the last ~100 ms of movement (robust to one jittery sample)
  let pts = h.filter(q => lastT - q.t <= 100); if (pts.length < 2) pts = h.slice(-2);
  let st = 0, sp = 0; for (const q of pts) { st += q.t; sp += q.p; } st /= pts.length; sp /= pts.length;
  let num = 0, den = 0; for (const q of pts) { num += (q.t - st) * (q.p - sp); den += (q.t - st) * (q.t - st); }
  if (den < 1e-6) { const a = pts[0], b = pts[pts.length - 1]; return clamp((b.p - a.p) / Math.max(1, b.t - a.t) * 1000, -65, 65); }
  return clamp(num / den * 1000, -65, 65);   // v1.3.4: cases per second; a hard iPhone flick can carry through the whole stack
}
const swEnd = e => {
  if (!sw || (e.pointerId !== undefined && e.pointerId !== sw.id)) return; const s = sw; sw = null;
  if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; }
  if (s.moved) { pos = s.pend; }
  const dx = e.clientX - s.x, dy = e.clientY - s.y, dist = Math.hypot(dx, dy);
  if (!s.moved || dist < 10) {
    if (Math.abs(pos - Math.round(pos)) > 1e-3) springTo(Math.round(pos), 0); else { setMoving(false); renderStack(true); }
    if (s.caught || s.fromVideo) return;   // catching a glide or tapping the video does not change playback
    const hit = document.elementFromPoint(e.clientX, e.clientY); const t = hit && hit.closest && hit.closest('.case');  /* pointer capture retargets e.target to the stage */
    if (t && t.classList.contains('front')) { if (browsingAway()) playBrowsed(); else toggle(); }
    return;
  }
  const v = releaseVelocity(s, pointerTime(e));
  let target;
  if (Math.abs(v) > 1.6) {   // flick: glide with momentum proportional to the swipe, then rest on a case
    // v1.3.4: project the natural friction rest point, round to a case, then coast onto it with matched speed
    target = Math.round(pos + v / K_FRIC);
    coastTo(target, v);
  } else springTo(Math.round(pos), v);
};
stage.addEventListener('pointerup', swEnd);
stage.addEventListener('pointercancel', e => { if (!sw || e.pointerId !== sw.id) return; if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; } if (sw.moved) pos = sw.pend; sw = null; springTo(Math.round(pos), 0); });

// mouse wheel / trackpad scroll flips through cases without changing playback
let wheelAcc = 0, wheelT = 0;
stage.addEventListener('wheel', e => {
  if (picking) return; e.preventDefault();
  const now = performance.now(); if (now - wheelT > 400) wheelAcc = 0; wheelT = now;
  wheelAcc += Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : -e.deltaX;
  if (Math.abs(wheelAcc) > 40) { browse(wheelAcc > 0 ? 1 : -1); wheelAcc = 0; }
}, { passive: false });

// ---------- buttons ----------
$('#btn-play').onclick = toggle;
$('#btn-next').onclick = () => skipPlay(1);
$('#btn-prev').onclick = () => { if (au.currentTime > 4 && !au.paused) { au.currentTime = 0; return; } skipPlay(-1); };
$('#btn-pick').onclick = pick;
$('#btn-fav').onclick = () => {
  const s = cur(); if (!s) return; const i = st.favs.indexOf(s.id);
  if (i >= 0) st.favs.splice(i, 1); else st.favs.push(s.id); save();
  const b = $('#btn-fav'); b.classList.toggle('on', i < 0); b.classList.remove('beat'); void b.offsetWidth; b.classList.add('beat'); renderList();
  if (st.filter === 'favs') { const keep = cur(); rebuildQueue(keep); renderStack(true); showSong(0); }
};
function syncModes() {
  $('#btn-shuffle').classList.toggle('on', st.shuffle); $('#c-shuffle').classList.toggle('on', st.shuffle);
  const rb = $('#btn-repeat'); rb.classList.toggle('on', st.repeat !== 'off'); rb.classList.toggle('one', st.repeat === 'one');
  $('#c-repeat').textContent = 'Repeat: ' + ({ all: 'All', one: 'One', off: 'Off' })[st.repeat]; $('#c-repeat').classList.toggle('on', st.repeat !== 'off');
  $('#c-favs').classList.toggle('on', st.filter === 'favs');
}
function toggleShuffle() { st.shuffle = !st.shuffle; save(); rebuildQueue(); renderStack(false, .5); syncModes(); renderList(); toast(st.shuffle ? 'Shuffle on' : 'Shuffle off'); }
function cycleRepeat() { st.repeat = ({ all: 'one', one: 'off', off: 'all' })[st.repeat]; save(); syncModes(); toast('Repeat: ' + ({ all: 'all songs', one: 'this song', off: 'off' })[st.repeat]); }
$('#btn-shuffle').onclick = toggleShuffle; $('#c-shuffle').onclick = toggleShuffle;
$('#btn-repeat').onclick = cycleRepeat; $('#c-repeat').onclick = cycleRepeat;
$('#c-favs').onclick = () => { setFilter(st.filter === 'favs' ? 'all' : 'favs'); return; };
const fileIn = $('#file');
$('#btn-add').onclick = () => fileIn.click(); $('#sheet-add').onclick = () => fileIn.click();
fileIn.onchange = () => { const f = fileIn.files; addFiles(f).finally(() => { fileIn.value = ''; }); };

// ---------- library sheet + search ----------
const sheet = $('#sheet');
function openSheet(search) {
  sheet.hidden = false; $('#sheet-h').textContent = search ? 'Search' : 'Library'; $('#q').value = ''; renderList();
  if (search) setTimeout(() => $('#q').focus(), 50);
}
$('#btn-menu').onclick = () => openSheet(false); $('#btn-lib').onclick = () => openSheet(false);
$('#sheet-close').onclick = () => { sheet.hidden = true; };
sheet.addEventListener('click', e => { if (e.target === sheet) sheet.hidden = true; });
$('#q').addEventListener('input', renderList);
const heartSvg = '<svg viewBox="0 0 24 24"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>';
const xSvg = '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>';
const trashSvg = '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
function renderList() {
  if (sheet.hidden) return;
  const q = $('#q').value.trim().toLowerCase(), ul = $('#list'); ul.innerHTML = '';
  const items = lib.map((s, i) => [s, i]).filter(([s]) => !q || (s.title + ' ' + s.style + ' ' + s.artist).toLowerCase().includes(q));
  if (!items.length) { ul.innerHTML = '<li class="none">No songs match</li>'; return; }
  for (const [s, i] of items) {
    const li = document.createElement('li'); li.dataset.i = i; if (cur() === s) li.classList.add('cur');
    li.innerHTML = `<img alt="" src="${coverSrc(s.cover) || ''}"><div class="lt"><b></b><span></span></div><button class="lh${st.favs.includes(s.id) ? ' on' : ''}" aria-label="Favorite">${heartSvg}</button><button class="ldl" aria-label="Remove song" title="Remove">${trashSvg}</button>`;
    li.querySelector('b').textContent = s.title; if (s.video) { const m = document.createElement('i'); m.className = 'mvb'; m.textContent = 'MV'; m.title = 'Music video'; li.querySelector('b').appendChild(m); } li.querySelector('span').textContent = [s.duration ? fmt(s.duration) : '', s.pending ? 'MP3 not added yet' : s.style].filter(Boolean).join(' · ');
    if (offlineIds.has(s.id)) li.querySelector('span').innerHTML = '<i class="loff">↓</i>' + li.querySelector('span').textContent;
    ul.appendChild(li);
  }
}
function renderListCur() { if (sheet.hidden) return; const c = cur(); $('#list').querySelectorAll('li[data-i]').forEach(li => li.classList.toggle('cur', lib[+li.dataset.i] === c)); }
$('#list').addEventListener('click', async e => {
  const li = e.target.closest('li[data-i]'); if (!li) return; const s = lib[+li.dataset.i];
  if (e.target.closest('.lh')) { const k = st.favs.indexOf(s.id); if (k >= 0) st.favs.splice(k, 1); else st.favs.push(s.id); save(); renderList(); if (cur() === s) $('#btn-fav').classList.toggle('on', k < 0); return; }
  if (e.target.closest('.lx') || e.target.closest('.ldl')) { removeSong(s); return; }
  jumpTo(s); sheet.hidden = true;
});
function jumpTo(s) {
  let k = queue.indexOf(lib.indexOf(s));
  if (k < 0) { st.favOnly = false; st.filter = 'all'; save(); syncModes(); renderVibes(); rebuildQueue(s); renderStack(false); k = queue.indexOf(lib.indexOf(s)); }
  const n = queue.length, fwd = mod(k - pos, n); if (fwd) { pos += fwd; renderStack(false, .6); }
  playPos = pos; playingSong = cur(); loadedId = null;
  if (s && s.video) { mvPref = 'video'; videoBrowseAway = false; }
  showSong(1); play(); updateBrowse();
}

// ---------- misc ----------
const buzz = ms => { try { navigator.vibrate && navigator.vibrate(ms); } catch (e) {} };
let toastT = 0;
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2600); }
function toastAction(m, label, fn) {
  const t = $('#toast'); t.textContent = ''; const sp = document.createElement('span'); sp.textContent = m; const b = document.createElement('button'); b.textContent = label; b.id = 'toast-act';
  b.onclick = () => { t.classList.remove('show'); fn(); }; t.append(sp, b); t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 6000);
}
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  if (e.key === ' ') { e.preventDefault(); toggle(); } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') skipPlay(1); else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') skipPlay(-1);
});
let rz = 0; window.addEventListener('resize', () => { cancelAnimationFrame(rz); rz = requestAnimationFrame(() => { layout(); renderStack(true); drawWave(); }); });
// Fill in missing tags / art for bundled songs straight from the MP3's ID3 tag
async function enrichBundled(s) {
  try {
    const r = await fetch(s.url, { headers: { Range: 'bytes=0-524287' } }); if (!r.ok) return;
    const tags = await readID3(await r.blob());
    if (!s._titleSet && tags.title) s.title = tags.title; if (!s._artistSet && tags.artist) s.artist = tags.artist;
    if (!s.cover) s.cover = tags.picture ? URL.createObjectURL(tags.picture) : URL.createObjectURL(await genCover(s.title));
    if (!s.color) s.color = await dominantColor(s.cover);
    cards.forEach(el => { if (el._song === s) { el._song = null; setCardSong(el, s); } }); if (cur() === s) { lastBg = ''; showSong(0); }
  } catch (e) {}
}

// track list comes from tracks.json (published by publish_song.py); songs.js is only a fallback for very old caches
async function fetchCatalog() {
  try {
    const r = await fetch('tracks.json', { cache: 'no-store' });
    if (r.ok) { const j = await r.json(); const arr = Array.isArray(j) ? j : j.tracks; if (Array.isArray(arr)) { catalogVersion = Array.isArray(j) ? null : j.version; return arr; } }
  } catch (e) {}
  return window.SONGS || null;
}
let catalogVersion = null, startupCatalogFresh = false;
async function initialCatalog() {
  if (typeof caches !== 'undefined') {
    try {
      const hit = await caches.match(new URL('tracks.json', location.href).href, { ignoreSearch: true });
      if (hit) {
        const j = await hit.json(), arr = Array.isArray(j) ? j : j.tracks;
        if (Array.isArray(arr)) { catalogVersion = Array.isArray(j) ? null : j.version; return arr; }
      }
    } catch (e) {}
  }
  const arr = await fetchCatalog();
  startupCatalogFresh = Array.isArray(arr);
  return arr;
}
const bundledSong = s => ({ id: 'b:' + (s.file || s.title), slug: s.id || (s.file || '').split('/').pop().replace(/\.[^.]+$/, ''), title: s.title || (s.file || '').split('/').pop().replace(/\.[^.]+$/, ''), artist: s.artist || 'Odisus', style: s.style || '', cover: s.cover || '', color: s.color || '',
    duration: s.duration || 0, peaks: s.peaks || null, url: s.file || '', file: s.file || '', vibes: Array.isArray(s.vibes) ? s.vibes : [], pending: !s.file, suno: s.suno, _titleSet: !!s.title, _artistSet: !!s.artist, featured: !!s.featured, video: s.video || '' });

// ======================= v1.1: offline sync, remove / restore =======================
const AUDIO_CACHE = 'suno-audio-v1', LEGACY_MUSIC = 'ss-music-1';
const absUrl2 = u => new URL(u, location.href).href;
let offlineIds = new Set();     // song ids whose MP3 is saved on this phone
const canCache = typeof caches !== 'undefined';
async function cacheMatchAny(path) {
  if (!canCache || !path) return null;
  const url = absUrl2(path);
  for (const name of [AUDIO_CACHE, LEGACY_MUSIC]) { try { const c = await caches.open(name); const hit = await c.match(url, { ignoreSearch: true }); if (hit) return hit; } catch (e) {} }
  try { return (await caches.match(url, { ignoreSearch: true })) || null; } catch (e) { return null; }
}
async function cachedBlob(path) { try { const hit = await cacheMatchAny(path); return hit ? await hit.blob() : null; } catch (e) { return null; } }
async function refreshOfflineIds() {
  const set = new Set();
  for (const s of lib) {
    if (s.user) { set.add(s.id); continue; }            // songs added with ＋ live in the phone's own storage
    if (!s.url || s.pending) continue;
    if (await cacheMatchAny(s.url)) set.add(s.id);
  }
  offlineIds = set; updateSyncPill(); renderManage();
}
const bundledActive = () => lib.filter(s => !s.user && s.url && !s.pending && !deletedIds.includes(s.id));
const missingOffline = () => bundledActive().filter(s => !offlineIds.has(s.id));

// download one file fully and store it in the offline bucket
async function saveOffline(path, onBytes) {
  const r = await fetch(absUrl2(path), { cache: 'no-store' });
  if (!r.ok || r.status !== 200) throw new Error('HTTP ' + r.status);
  let blob;
  if (r.body && r.body.getReader && onBytes) {
    const reader = r.body.getReader(), parts = [];
    for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); onBytes(value.length); }
    blob = new Blob(parts, { type: r.headers.get('Content-Type') || '' });
  } else blob = await r.blob();
  const c = await caches.open(AUDIO_CACHE);
  await c.put(absUrl2(path), new Response(blob, { status: 200, headers: { 'Content-Type': blob.type || (/\.mp3$/i.test(path) ? 'audio/mpeg' : 'image/jpeg'), 'Content-Length': String(blob.size), 'Accept-Ranges': 'bytes' } }));
  return blob.size;
}
async function dropOffline(s) {   // free the phone storage used by this song's MP3 + cover
  if (!canCache || s.user) return;
  for (const name of await caches.keys()) {
    if (!/^suno-audio-|^ss-music-|^ss-shell-|^ss-v/.test(name)) continue;
    try { const c = await caches.open(name); for (const p of [s.url, s.cover]) if (p && !p.startsWith('blob:')) await c.delete(absUrl2(p), { ignoreSearch: true }); } catch (e) {}
  }
  if (s.playUrl) { try { URL.revokeObjectURL(s.playUrl); } catch (e) {} s.playUrl = null; }
}

// pull the newest tracks.json (JamJam publishes new songs there) and merge it in
async function refreshCatalog() {
  if (!navigator.onLine) return 0;
  const arr = await fetchCatalog(); if (!arr) return 0;   // null = couldn't read the list; [] = really empty
  const fresh = arr.map(bundledSong); catalog = fresh;
  const users = lib.filter(s => s.user);
  const byId = new Map(lib.filter(s => !s.user).map(s => [s.id, s]));
  const next = fresh.filter(s => !deletedIds.includes(s.id)).map(s => { const old = byId.get(s.id); return old ? Object.assign(old, s, { playUrl: old.file === s.file ? old.playUrl : null }) : s; });
  const before = lib.filter(s => !s.user).map(s => s.id).join('|');
  const keep = cur();
  lib = next.concat(users);
  warmCovers(true); loadRemainingCovers();
  const changed = before !== next.map(s => s.id).join('|');
  if (changed) { rebuildQueue(keep && lib.includes(keep) ? keep : undefined); cards.forEach(el => el.remove()); cards.clear(); renderStack(true); showSong(0); if (!loadedId || !lib.some(s => s.id === loadedId)) { loadedId = null; loadCur(); } renderList(); }
  return changed ? 1 : 0;
}

let syncing = false;
// Manual Sync also installs newly published app code and reloads into it when sync finishes.
const APP_SW_VERSION = 'ss-v1.3.10';
async function checkAppUpdate() {
  if (!('serviceWorker' in navigator) || !navigator.onLine || location.protocol === 'file:') return false;
  try {
    const r = await fetch('sw.js', { cache: 'no-store' });
    if (!r.ok) return false;
    const text = await r.text();
    const match = text.match(/const\s+VERSION\s*=\s*['"]([^'"]+)['"]/);
    if (!match || match[1] === APP_SW_VERSION) return false;
    const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
    await reg.update();
    const target = 'ss-shell-' + match[1];
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const active = navigator.serviceWorker.controller;
      if (active && !reg.installing && !reg.waiting && (await caches.keys()).includes(target)) {
        const c = await caches.open(target);
        if (await c.match(new URL('app.js', location.href).href)) return true;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  } catch (e) { console.warn('App update check unavailable', e); }
  return false;
}
async function syncOffline(manual) {
  if (syncing) return;
  if (!canCache) { toast('Offline saving isn’t available in this browser'); return; }
  syncing = true; setPill('busy', 'Checking…', 0);
  const appUpdate = manual ? checkAppUpdate() : null;
  try {
    await refreshCatalog();
    const todo = missingOffline();
    if (!todo.length) { await refreshOfflineIds(); if (manual) toast('All songs are saved offline ✓'); return; }
    if (!navigator.onLine) { toast(todo.length + ' song' + (todo.length > 1 ? 's' : '') + ' not saved yet. Connect to Wi-Fi or data to sync.'); return; }
    try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) {}   // ask the browser not to evict saved songs
    const total = todo.reduce((a, s) => a + (s.duration ? s.duration * 24000 : 5e6), 0); let got = 0, done = 0, failed = 0;
    for (const s of todo) {
      setPill('busy', 'Saving ' + (done + 1) + '/' + todo.length + '…', got / total);
      try {
        await saveOffline(s.url, n => { got += n; setPill('busy', 'Saving ' + (done + 1) + '/' + todo.length + '…', Math.min(.99, got / total)); });
        if (s.cover && !s.cover.startsWith('blob:')) await saveOffline(s.cover).catch(() => {});
        offlineIds.add(s.id);
      } catch (e) { failed++; console.warn('sync failed', s.title, e); }
      done++;
    }
    for (const s of bundledActive()) if (s.cover && !s.cover.startsWith('blob:') && !(await cacheMatchAny(s.cover))) await saveOffline(s.cover).catch(() => {});
    await refreshOfflineIds();
    const n = todo.length - failed;
    toast(failed ? 'Saved ' + n + ' song' + (n === 1 ? '' : 's') + ', ' + failed + ' failed. Tap Sync to retry.' : 'Saved ' + n + ' song' + (n === 1 ? '' : 's') + ' for offline ✓');
  } finally {
    syncing = false; updateSyncPill(); renderManage();
    if (appUpdate && await appUpdate) {
      // Keep the updated app for offline use, then show it now.
      location.reload();
    }
  }
}
function setPill(cls, text, p) {
  const b = $('#btn-sync'); if (!b) return;
  b.className = 'ic tb' + (cls ? ' ' + cls : ''); $('#sync-t').textContent = text;
  const sb = $('#sync-badge'); if (sb) { const m = /\((\d+) new\)|Sync Offline \((\d+)\)/.exec(text); const n = m ? +(m[1] || m[2]) : 0; sb.hidden = !(cls === 'new' && n); sb.textContent = n > 99 ? '99+' : String(n); }
  b.setAttribute('aria-label', text); b.title = text;
  $('#sync-bar').style.width = p ? Math.round(p * 100) + '%' : '0';
  const mb = $('#m-bar'); if (mb) mb.style.width = p ? Math.round(p * 100) + '%' : '0';
}
function updateSyncPill() {
  if (syncing) return;
  const all = bundledActive(), miss = missingOffline().length, saved = all.length - miss;
  if (!all.length) setPill('', 'Offline', 0);
  else if (!miss) setPill('ready', 'Offline Ready (' + saved + '/' + all.length + ')', 0);
  else if (!navigator.onLine) setPill('off', 'Offline · ' + saved + '/' + all.length + ' saved', 0);
  else setPill('new', saved ? 'Sync Offline (' + miss + ' new)' : 'Sync Offline (' + miss + ')', 0);
}

// ---------- remove with Undo ----------
function detachFromLibrary(s) {
  const wasCur = cur() === s, wasPlaying = !au.paused;
  const idx = queue.length ? mod(Math.round(pos), queue.length) : 0;
  const i = lib.indexOf(s); if (i >= 0) lib.splice(i, 1);
  if (wasCur) { au.pause(); au.removeAttribute('src'); au.load(); loadedId = null; }
  const keep = wasCur ? null : cur();
  rebuildQueue(keep || undefined);
  if (wasCur && queue.length) pos = Math.min(idx, queue.length - 1);
  cards.forEach(el => el.remove()); cards.clear(); renderStack(true); showSong(0);
  if (wasCur && cur()) { if (wasPlaying) play(); else loadCur(); }
  renderList(); renderManage();
}
async function removeSong(s) {
  if (!s) return;
  if (!deletedIds.includes(s.id)) deletedIds.push(s.id);
  saveDeleted();
  if (!s.user) { removedInfo[s.id] = { title: s.title, cover: s.cover && !s.cover.startsWith('blob:') ? s.cover : '', slug: s.slug }; saveRemovedInfo(); }
  detachFromLibrary(s);
  if (s.user) { try { if (s.record) await rmPut(Object.assign({}, s.record, { removedAt: Date.now() })); await dbDel(s.id); } catch (e) {} }
  else await dropOffline(s);
  offlineIds.delete(s.id); updateSyncPill();
  toastAction('Removed “' + s.title + '”', 'Undo', () => restoreSong(s.id, s));
}
async function restoreSong(id, obj) {
  deletedIds = deletedIds.filter(x => x !== id); saveDeleted();
  delete removedInfo[id]; saveRemovedInfo();
  let s = null;
  if ((obj && obj.user) || id.startsWith('u')) {
    try { const rec = (obj && obj.record) || (await rmAll()).find(r => r.id === id); if (rec) { await dbPut(rec); await rmDel(id); s = fromRecord(rec); } } catch (e) {}
  } else {
    const c = catalog.find(x => x.id === id);
    if (c) s = Object.assign({}, c);
  }
  if (s && !lib.some(x => x.id === id)) {
    if (!s.user) {   // put it back where tracks.json has it
      const order = catalog.map(x => x.id), k = order.indexOf(id);
      let at = lib.findIndex(x => !x.user && order.indexOf(x.id) > k);
      if (at < 0) { at = lib.findIndex(x => x.user); if (at < 0) at = lib.length; }
      lib.splice(at, 0, s);
    } else lib.push(s);
    predecode(s);
    const keep = cur(); rebuildQueue(keep || s); cards.forEach(el => el.remove()); cards.clear(); renderStack(true); showSong(0);
  }
  await refreshOfflineIds(); renderList(); renderManage();
  if (s && !s.user && navigator.onLine && !offlineIds.has(s.id)) syncOffline(false);
  toast(s ? 'Restored “' + s.title + '”' : 'That song is no longer in the library');
}

// ---------- manage sheet ----------
const manage = $('#manage');
function openManage() { sheet.hidden = true; manage.hidden = false; renderManage(); refreshOfflineIds(); }
$('#c-manage').onclick = openManage;
$('#manage-close').onclick = () => { manage.hidden = true; };
manage.addEventListener('click', e => { if (e.target === manage) manage.hidden = true; });
$('#m-sync').onclick = () => syncOffline(true);
$('#btn-sync').onclick = () => { if (!syncing) syncOffline(true); };
$('#m-clear').onclick = async () => {
  if (!confirm('Clear the offline copies saved on this phone? Your songs stay in the library and can be synced again when you have signal.')) return;
  for (const name of [AUDIO_CACHE, LEGACY_MUSIC]) { try { await caches.delete(name); } catch (e) {} }
  lib.forEach(s => { if (s.playUrl) { try { URL.revokeObjectURL(s.playUrl); } catch (e) {} s.playUrl = null; } });
  await refreshOfflineIds(); toast(navigator.onLine ? 'Offline copies cleared' : 'Offline copies cleared. Songs won’t play until you sync again.');
};
const esc = t => String(t || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
async function storageText() {
  let bytes = 0;
  try { for (const name of [AUDIO_CACHE, LEGACY_MUSIC]) { if (!(await caches.has(name))) continue; const c = await caches.open(name); for (const k of await c.keys()) { const r = await c.match(k); if (r) bytes += +(r.headers.get('Content-Length') || 0) || (await r.clone().blob()).size; } } } catch (e) {}
  try { for (const r of await dbAll()) bytes += (r.blob && r.blob.size || 0) + (r.cover && r.cover.size || 0); } catch (e) {}
  let extra = '';
  try { if (navigator.storage && navigator.storage.estimate) { const e = await navigator.storage.estimate(); if (e.quota) extra = ' · ' + (e.quota / 1e9).toFixed(1) + ' GB available'; } } catch (e) {}
  return (bytes / 1e6).toFixed(1) + ' MB' + extra;
}
async function renderManage() {
  if (!manage || manage.hidden) return;
  const all = bundledActive(), miss = missingOffline().length, userN = lib.filter(s => s.user).length;
  $('#m-off').textContent = (all.length - miss) + ' of ' + all.length + ' songs saved on this phone' + (userN ? ' (+' + userN + ' added with ＋)' : '') + (miss ? ' · ' + miss + ' to sync' : ' · ready for no signal');
  $('#m-sync').textContent = miss ? 'Sync ' + miss : 'Check';
  storageText().then(t => { $('#m-store').textContent = t; });
  const ul = $('#m-list'); ul.innerHTML = '';
  $('#m-count').textContent = '(' + lib.length + ')';
  for (const s of lib) {
    const li = document.createElement('li'); li.dataset.id = s.id;
    li.innerHTML = '<img alt="" src="' + esc(coverSrc(s.cover) || '') + '"><div class="lt"><b></b><span></span></div><button class="ldl" aria-label="Remove ' + esc(s.title) + '">' + trashSvg + '</button>';
    li.querySelector('b').textContent = s.title;
    li.querySelector('span').textContent = (offlineIds.has(s.id) ? '↓ Saved offline · ' : (s.pending ? '' : 'Not saved offline · ')) + (s.duration ? fmt(s.duration) : '') + (s.user ? ' · added with ＋' : '');
    ul.appendChild(li);
  }
  const rem = [];
  for (const id of deletedIds) {
    if (id.startsWith('u')) continue;
    const c = catalog.find(x => x.id === id), info = removedInfo[id] || {};
    if (c || info.title) rem.push({ id, title: (c && c.title) || info.title, cover: (c && c.cover) || info.cover || '', gone: !c });
  }
  for (const r of await rmAll()) if (deletedIds.includes(r.id)) rem.push({ id: r.id, title: r.title, cover: r.cover ? URL.createObjectURL(r.cover) : '', user: true });
  const rl = $('#m-removed'); rl.innerHTML = '';
  $('#m-rcount').textContent = rem.length ? '(' + rem.length + ')' : '';
  $('#m-rnone').hidden = !!rem.length;
  for (const r of rem) {
    const li = document.createElement('li'); li.dataset.id = r.id;
    li.innerHTML = '<img alt="" src="' + esc(r.cover) + '"><div class="lt"><b></b><span>' + (r.gone ? 'No longer published' : r.user ? 'Added with ＋' : 'Removed from this phone') + '</span></div><button class="lrs">Restore</button>';
    li.querySelector('b').textContent = r.title;
    rl.appendChild(li);
  }
}
const _renderManage = renderManage; renderManage = async function () { await _renderManage(); renderSettings(); addVibeTagsToManage(); };
$('#m-list').addEventListener('click', e => { const li = e.target.closest('li[data-id]'); if (!li || !e.target.closest('.ldl')) return; const s = lib.find(x => x.id === li.dataset.id); if (s) removeSong(s); });
$('#m-removed').addEventListener('click', e => { const li = e.target.closest('li[data-id]'); if (!li || !e.target.closest('.lrs')) return; restoreSong(li.dataset.id); });

function setupOfflineUI() {
  updateSyncPill();
  window.addEventListener('online', () => { updateSyncPill(); refreshCatalog().then(() => refreshOfflineIds()); });
  window.addEventListener('offline', updateSyncPill);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && navigator.onLine) refreshCatalog().then(() => refreshOfflineIds()); });
  onDecks('playing', () => { setTimeout(refreshOfflineIds, 4000); });   // the service worker saves songs as they play
  if (navigator.onLine && !startupCatalogFresh) refreshCatalog().then(() => refreshOfflineIds());
}

// ======================= v1.2: vibe playlists, sleep timer, crossfade =======================
let vibeOv = {}; try { vibeOv = JSON.parse(localStorage.getItem('ss-vibes-v1') || '{}') || {}; } catch (e) {}      // song id -> vibes chosen on this phone
let customVibes = []; try { customVibes = JSON.parse(localStorage.getItem('ss-custom-vibes') || '[]') || []; } catch (e) {}
const saveVibes = () => { try { localStorage.setItem('ss-vibes-v1', JSON.stringify(vibeOv)); localStorage.setItem('ss-custom-vibes', JSON.stringify(customVibes)); } catch (e) {} };
const BUILTIN_VIBES = ['Driving', 'Heavy', 'Chill', 'Dark'];
const normVibe = v => String(v || '').trim().replace(/\s+/g, ' ').slice(0, 24);
function vibesOf(s) { const v = Object.prototype.hasOwnProperty.call(vibeOv, s.id) ? vibeOv[s.id] : (s.vibes || []); return (v || []).map(normVibe).filter(Boolean); }
function allVibes() {
  const out = [], seen = new Set();
  const add = v => { v = normVibe(v); const k = v.toLowerCase(); if (v && !seen.has(k)) { seen.add(k); out.push(v); } };
  BUILTIN_VIBES.forEach(add); customVibes.forEach(add);
  lib.forEach(s => vibesOf(s).forEach(add)); catalog.forEach(s => (s.vibes || []).forEach(add));
  return out;
}
function inFilter(s) {
  const f = st.filter || 'all';
  if (f === 'all') return true;
  if (f === 'favs') return st.favs.includes(s.id);
  return vibesOf(s).some(v => v.toLowerCase() === f.toLowerCase());
}
function updateEmpty() {
  const el = $('#empty'); if (!el) return;
  const f = st.filter || 'all';
  if (!lib.length) el.innerHTML = 'No songs here yet.<br>Tap ＋ to add songs from your phone.';
  else if (f === 'favs') el.innerHTML = 'No favorites yet.<br>Tap ♥ on a song to add it here.';
  else if (f !== 'all') el.innerHTML = 'No ' + esc(f) + ' songs yet.<br>Tag songs in ☰ Library → ⚙ Manage & offline.';
  else el.innerHTML = 'No songs here yet.<br>Tap ＋ to add songs from your phone.';
}
function renderVibes() {
  const row = $('#vibes'); if (!row) return;
  const f = st.filter || 'all', items = [['all', 'All'], ['favs', '♥ Favorites']].concat(allVibes().map(v => ['v:' + v, v]));
  row.innerHTML = '';
  for (const [key, label] of items) {
    const b = document.createElement('button'); b.className = 'vpill' + (key === 'favs' ? ' fav' : '');
    const on = key === 'all' ? f === 'all' : key === 'favs' ? f === 'favs' : f.toLowerCase() === key.slice(2).toLowerCase();
    if (on) b.classList.add('on'); b.dataset.f = key; b.textContent = label; row.appendChild(b);
    if (key === 'all' && lib.some(song => song.video)) {
      const v = document.createElement('button'); v.type = 'button'; v.id = 'mv-video-pill';
      v.className = 'vpill'; v.textContent = 'Video'; v.setAttribute('aria-pressed', 'false');
      row.appendChild(v);
    }
  }
  if (videoBrowseReady) markVideoPill(document.body.classList.contains('mv-on'));
}
$('#vibes').addEventListener('click', e => {
  const b = e.target.closest('.vpill'); if (!b) return;
  if (b.id === 'mv-video-pill') { toggleVideoPill(); return; }
  const k = b.dataset.f;
  const leaveVideo = !picking && (document.body.classList.contains('mv-on') || document.body.classList.contains('mv-browsing'));
  setFilter(k.startsWith('v:') ? k.slice(2) : k);
  if (leaveVideo) {
    mvPref = 'cases'; layout(); renderStack(true); updateVideo();
  }
});
function setFilter(f) {
  if (picking) return;
  const was = !au.paused, before = cur();
  st.filter = f || 'all'; st.favOnly = st.filter === 'favs'; save();
  rebuildQueue(before); cards.forEach(el => el.remove()); cards.clear(); renderStack(true); showSong(0);
  if (!queue.length) { au.pause(); }
  else followFront(was);
  syncModes(); renderVibes(); renderList();
  const on = $('#vibes .vpill.on'); if (on && on.scrollIntoView) on.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
}
function setSongVibes(s, list) { vibeOv[s.id] = list.map(normVibe).filter(Boolean); saveVibes(); renderVibes(); if (st.filter !== 'all' && st.filter !== 'favs') { const keep = cur(); rebuildQueue(keep); renderStack(true); showSong(0); } renderManage(); }
function toggleSongVibe(s, v) {
  const cur_ = vibesOf(s), has = cur_.some(x => x.toLowerCase() === v.toLowerCase());
  setSongVibes(s, has ? cur_.filter(x => x.toLowerCase() !== v.toLowerCase()) : cur_.concat([v]));
}
function addCustomVibe() {
  const name = normVibe(prompt('Name your new vibe playlist (for example: Workout, Night drive)') || '');
  if (!name) return;
  if (['all', 'favorites', 'favs'].includes(name.toLowerCase())) { toast('That name is reserved'); return; }
  if (!allVibes().some(v => v.toLowerCase() === name.toLowerCase())) { customVibes.push(name); saveVibes(); }
  renderVibes(); renderManage(); toast('Added vibe “' + name + '”. Tap it under a song to tag it.');
}

// ---------- sleep timer ----------
const sleep = { mode: 0, endsAt: 0, endOfSong: false, tick: 0, fading: false };
function sleepLabel(ms) { const t = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); }
function renderSleep() {
  const b = $('#sleep-badge'), btn = $('#btn-sleep'); if (!b) return;
  if (sleep.endOfSong) { b.hidden = false; b.textContent = '🌙 End'; btn.classList.add('on'); }
  else if (sleep.endsAt) { b.hidden = false; b.textContent = '🌙 ' + sleepLabel(sleep.endsAt - Date.now()); btn.classList.add('on'); }
  else { b.hidden = true; btn.classList.remove('on'); }
  const stt = $('#sleep-status');
  if (stt) stt.textContent = sleep.endOfSong ? 'Stops when this song ends.' : sleep.endsAt ? 'Stops in ' + sleepLabel(sleep.endsAt - Date.now()) + '. Music fades out gently, then pauses.' : 'Music fades out gently and pauses when the timer ends.';
  document.querySelectorAll('#sleep-opts button').forEach(x => x.classList.toggle('on', sleep.endOfSong ? x.dataset.sleep === 'end' : sleep.endsAt ? +x.dataset.sleep === sleep.mode : x.dataset.sleep === '0'));
}
function setSleep(v) {
  clearInterval(sleep.tick); sleep.endsAt = 0; sleep.endOfSong = false; sleep.mode = 0;
  if (sleep.fading) cancelFade();
  if (v === 'end') sleep.endOfSong = true;
  else if (+v > 0) { sleep.mode = +v; sleep.endsAt = Date.now() + sleep.mode * 60000; sleep.tick = setInterval(sleepTick, 500); }
  renderSleep();
  toast(v === 'end' ? 'Sleep timer: end of song' : +v > 0 ? 'Sleep timer: ' + v + ' min' : 'Sleep timer off');
}
function sleepTick() {
  if (!sleep.endsAt) return;
  const left = sleep.endsAt - Date.now();
  if (left <= 5000 && !sleep.fading && !au.paused) startFadeOut(Math.max(300, left), () => sleepFired());
  if (left <= 0) { if (!sleep.fading) sleepFired(); return; }
  renderSleep();
}
function sleepFired() {
  clearInterval(sleep.tick); sleep.endsAt = 0; sleep.endOfSong = false; sleep.mode = 0; sleep.fading = false;
  cancelFade(true);
  userPaused = true; deckA.pause(); deckB.pause(); syncPlay();
  setDeckVolume(deckA, 1); setDeckVolume(deckB, 1);
  renderSleep();
  toast('Sleep timer: paused');
}
$('#btn-sleep').onclick = () => { $('#sleepsheet').hidden = false; renderSleep(); };
$('#sleep-close').onclick = () => { $('#sleepsheet').hidden = true; };
$('#sleepsheet').addEventListener('click', e => { if (e.target === $('#sleepsheet')) $('#sleepsheet').hidden = true; });
$('#sleep-opts').addEventListener('click', e => { const b = e.target.closest('button[data-sleep]'); if (!b) return; setSleep(b.dataset.sleep); setTimeout(() => { $('#sleepsheet').hidden = true; }, 350); });

// ---------- volume fades (only where the browser allows changing volume; iPhone volume is hardware-only) ----------
const volOK = (() => { try { const a = deckB, v0 = a.volume; a.volume = 0.5; const ok = Math.abs(a.volume - 0.5) < 0.01; a.volume = v0; return ok; } catch (e) { return false; } })();
function setDeckVolume(d, v) { if (!volOK) return; try { d.volume = Math.max(0, Math.min(1, v)); } catch (e) {} }
let fadeRAF = 0, fadeTimer = 0, fadeDone = null;
function cancelFade(runDone) {
  cancelAnimationFrame(fadeRAF); clearTimeout(fadeTimer); fadeRAF = fadeTimer = 0;
  const d = fadeDone; fadeDone = null; sleep.fading = false;
  if (runDone && d) d();
}
// fade both decks down over ms, then call done. Uses rAF in front, and a timer fallback because rAF stops in the background.
function startFadeOut(ms, done) {
  sleep.fading = true; fadeDone = done;
  const t0 = performance.now(), v0 = volOK ? au.volume : 1;
  const finish = () => { if (!fadeDone) return; cancelAnimationFrame(fadeRAF); clearTimeout(fadeTimer); const d = fadeDone; fadeDone = null; d(); };
  const stepF = () => {
    if (!fadeDone) return;
    const p = Math.min(1, (performance.now() - t0) / ms);
    if (volOK) { setDeckVolume(deckA, v0 * (1 - p)); setDeckVolume(deckB, v0 * (1 - p)); }
    if (p >= 1) { finish(); return; }
    fadeRAF = requestAnimationFrame(stepF);
  };
  if (volOK) stepF();
  fadeTimer = setTimeout(finish, ms + 250);
}

// ---------- crossfade + gapless preload (dual deck) ----------
const xf = { active: false, from: null, to: null, raf: 0, timer: 0 };
let preloaded = { id: null, deck: null };
let unlocked = false;
// iOS only lets an <audio> element start without a tap if it has played during a tap once: wake the spare deck on the first Play.
function unlockDecks() {
  if (unlocked) return; unlocked = true;
  const other = au === deckA ? deckB : deckA;
  try { other.muted = true; const p = other.play(); if (p && p.then) p.then(() => { other.pause(); other.muted = false; }).catch(() => { other.muted = false; }); else { other.pause(); other.muted = false; } } catch (e) { other.muted = false; }
}
onDecks('play', unlockDecks);
function nextAutoSong() {
  if (!queue.length || st.repeat === 'one') return null;
  const n = queue.length;
  if (st.repeat === 'off' && mod(playPos, n) === n - 1) return null;
  for (let i = 1; i <= n; i++) { const s = lib[queue[mod(playPos + i, n)]]; if (s && !s.pending) return i === n && s === cur() && st.repeat !== 'all' ? null : s; }
  return null;
}
async function srcForSong(s) {
  if (s.user) return s.url;
  if (s.playUrl) return s.playUrl;
  const blob = await cachedBlob(s.url);
  if (blob) { s.playUrl = URL.createObjectURL(blob); return s.playUrl; }
  return s.url;
}
async function preloadNext() {
  const s = nextAutoSong(); if (!s) return;
  const other = au === deckA ? deckB : deckA;
  if (preloaded.id === s.id && preloaded.deck === other) return;
  const src = await srcForSong(s);
  if (xf.active || nextAutoSong() !== s) return;
  other.preload = 'auto'; other.src = src; try { other.load(); } catch (e) {}
  preloaded = { id: s.id, deck: other };
}
function canCrossfade() { return volOK && !document.hidden && (st.crossfade || 0) > 0 && !sleep.endOfSong; }
async function startCrossfade() {
  const nx = nextAutoSong(); if (!nx || xf.active) return;
  const other = au === deckA ? deckB : deckA;
  if (!(preloaded.id === nx.id && preloaded.deck === other)) { const src = await srcForSong(nx); other.src = src; preloaded = { id: nx.id, deck: other }; }
  if (!canCrossfade() || au.paused) return;
  xf.active = true; xf.from = au; xf.to = other;
  const cf = (st.crossfade || 3) * 1000, t0 = performance.now();
  setDeckVolume(other, 0);
  try { if (other.currentTime) other.currentTime = 0; } catch (e) {}
  try { await other.play(); } catch (e) { xf.active = false; setDeckVolume(other, 1); return; }
  // the UI follows the incoming song right away
  const from = xf.from;
  let tries = 0; while (cur() !== nx && tries++ < queue.length) stepPlay(1);
  showSong(1); au = other; loadedId = nx.id; st.last = nx.id; save(); updateSession(); preloaded = { id: null, deck: null };
  const tick = () => {
    if (!xf.active) return;
    const p = Math.min(1, (performance.now() - t0) / cf);
    setDeckVolume(from, 1 - p); setDeckVolume(other, p);
    if (p >= 1) { finishCrossfade(); return; }
    xf.raf = requestAnimationFrame(tick);
  };
  tick();
  xf.timer = setTimeout(() => { if (xf.active) finishCrossfade(); }, cf + 400);
}
function finishCrossfade() {
  if (!xf.active) return;
  xf.active = false; cancelAnimationFrame(xf.raf); clearTimeout(xf.timer);
  if (xf.from && xf.from !== au) { xf.from.pause(); }
  setDeckVolume(deckA, 1); setDeckVolume(deckB, 1);
  xf.from = xf.to = null;
}
function abortCrossfade() {   // user skipped / paused mid-fade
  if (!xf.active) return;
  xf.active = false; cancelAnimationFrame(xf.raf); clearTimeout(xf.timer);
  if (xf.from && xf.from !== au) xf.from.pause();
  if (xf.to && xf.to !== au) xf.to.pause();
  setDeckVolume(deckA, 1); setDeckVolume(deckB, 1); xf.from = xf.to = null;
}
function onProgress() {
  if (sleep.endOfSong && volOK && !sleep.fading && !au.paused && isFinite(au.duration)) {
    const left = au.duration - au.currentTime; if (left <= 5 && left > 0) startFadeOut(left * 1000, () => {});
  }
  if (sleep.endsAt) sleepTick();
  const d = au.duration; if (!isFinite(d) || !d || au.paused || xf.active) return;
  const left = d - au.currentTime;
  if (left <= 10) preloadNext();
  if (canCrossfade() && left <= (st.crossfade || 3) && left > 0.05 && nextAutoSong()) startCrossfade();
}
onDecks('timeupdate', onProgress);
document.addEventListener('visibilitychange', () => { if (document.hidden && xf.active) finishCrossfade(); });
// user actions cancel an in-progress crossfade so the chosen song plays at full volume
['#btn-next', '#btn-prev', '#btn-pick'].forEach(sel => $(sel).addEventListener('click', abortCrossfade, true));
stage.addEventListener('pointerdown', abortCrossfade, true);

// ---------- manage: crossfade setting, quality, vibe tagging ----------
function renderSettings() {
  document.querySelectorAll('#m-xf button').forEach(b => b.classList.toggle('on', +b.dataset.xf === (st.crossfade || 0)));
  const mv = $('#m-vibes'); if (mv) { mv.innerHTML = ''; for (const v of allVibes()) { const c = document.createElement('span'); c.className = 'vchip'; c.textContent = v; mv.appendChild(c); } }
  qualityText().then(t => { const q = $('#m-quality'); if (q) q.textContent = t; });
}
$('#m-xf').addEventListener('click', e => { const b = e.target.closest('button[data-xf]'); if (!b) return; st.crossfade = +b.dataset.xf; save(); renderSettings(); toast(st.crossfade ? 'Crossfade: ' + st.crossfade + 's' : 'Crossfade off'); });
$('#m-addvibe').onclick = addCustomVibe;
async function qualityText() {
  const s = cur(); let info = '';
  try {
    if (s && !s.user && s.url) {
      const hit = await cacheMatchAny(s.url);
      let size = hit ? +(hit.headers.get('Content-Length') || 0) : 0;
      if (!size && navigator.onLine) { const r = await fetch(absUrl2(s.url), { method: 'HEAD' }); size = +(r.headers.get('Content-Length') || 0); }
      const d = s.duration || au.duration;
      if (size) info = ' · ' + s.title + ': ' + (size / 1e6).toFixed(1) + ' MB' + (d ? ', ~' + Math.round(size * 8 / d / 1000) + ' kbps' : '') + ' ' + (s.url.split('.').pop() || '').toUpperCase();
    } else if (s && s.user && s.record && s.record.blob) { const size = s.record.blob.size, d = s.duration; info = ' · ' + s.title + ': ' + (size / 1e6).toFixed(1) + ' MB' + (d ? ', ~' + Math.round(size * 8 / d / 1000) + ' kbps' : ''); }
  } catch (e) {}
  return 'Original full-quality audio · No compression' + info;
}
function addVibeTagsToManage() {
  const ul = $('#m-list'); if (!ul) return;
  ul.querySelectorAll('li[data-id]').forEach(li => {
    const s = lib.find(x => x.id === li.dataset.id); if (!s || li.querySelector('.vtags')) return;
    li.classList.add('vwrap');
    const box = document.createElement('div'); box.className = 'vtags';
    const mine = vibesOf(s).map(v => v.toLowerCase());
    for (const v of allVibes()) { const b = document.createElement('button'); b.className = 'vchip' + (mine.includes(v.toLowerCase()) ? ' on' : ''); b.textContent = v; b.dataset.v = v; box.appendChild(b); }
    li.appendChild(box);
  });
}
$('#m-list').addEventListener('click', e => {
  const b = e.target.closest('.vtags .vchip'); if (!b) return;
  const li = b.closest('li[data-id]'), s = lib.find(x => x.id === li.dataset.id); if (!s) return;
  toggleSongVibe(s, b.dataset.v); b.classList.toggle('on');
});

async function init() {
  const savedSongs = dbAll(); savedSongs.catch(() => {});
  catalog = ((await initialCatalog()) || []).map(bundledSong);
  lib = catalog.filter(s => !deletedIds.includes(s.id)).map(s => Object.assign({}, s));
  try { (await savedSongs).sort((a, b) => a.added - b.added).forEach(r => {
    const s = fromRecord(r), dup = lib.findIndex(x => x.pending && x.title.toLowerCase() === r.title.toLowerCase());
    if (dup >= 0) { s.color = lib[dup].color || s.color; lib[dup] = s; } else lib.push(s);
  }); } catch (e) { console.warn('IndexedDB unavailable', e); }
  layout();
  const last = lib.find(s => s.id === st.last && !s.pending) || lib.find(s => s.featured && !s.pending) || lib.find(s => !s.pending) || lib[0];
  rebuildQueue(last); coversStarted = true; renderStack(true); syncModes(); showSong(0); loadCur(); syncPlay();
  // Offline status is not needed to show the first case.
  refreshOfflineIds().then(() => updateSyncPill()).catch(e => console.warn('Offline status unavailable', e));
  lib.filter(s => !s.user && s.url && (!s.cover || !s.color || !s._titleSet)).forEach(enrichBundled);
  setupOfflineUI();
  renderVibes(); renderSleep();
  // entrance: cards fly in from the back
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    cards.forEach(el => place(el, VISIBLE, 0));
    stackEl.getBoundingClientRect();   // one layout for the whole entrance instead of one per case
    cards.forEach((el, v) => { const k = v - pos; setTimeout(() => { if (cards.get(v) === el) place(el, v - pos, .45); }, 20 + Math.max(0, Math.min(k, 6)) * 12); });
  }
  requestAnimationFrame(() => requestAnimationFrame(() => {
    remainingCoversStarted = true;
    loadRemainingCovers();
  }));
  mvBootTimer = setTimeout(releaseBootVideo, navigator.onLine ? 900 : 0);
}
window.SS = { front, get playPos() { return playPos; }, get au() { return au; }, decks: () => [deckA, deckB].map(d => ({ paused: d.paused, vol: +d.volume.toFixed(2), t: +d.currentTime.toFixed(1), src: (d.getAttribute('src') || '').split('/').pop().slice(0, 30) })), preloadState: () => preloaded, setSleep, setSleepEndIn: ms => { sleep.endsAt = Date.now() + ms; }, sleepLeft: () => sleep.endsAt ? sleep.endsAt - Date.now() : 0, sleepState: () => ({ mode: sleep.mode, endOfSong: sleep.endOfSong, endsAt: sleep.endsAt }), setCrossfade: v => { st.crossfade = v; save(); }, get filter() { return st.filter; }, setFilter, vibesOf, get deletedIds() { return deletedIds; }, get offlineIds() { return offlineIds; }, get catalog() { return catalog; }, syncOffline, removeSong, restoreSong, refreshCatalog, get lib() { return lib; }, mvState: () => ({ src: mvSrc, pref: mvPref, on: mvTheaterOn(), failed: [...mvFailed], muted: mv.muted, paused: mv.paused, t: mv.currentTime, rs: mv.readyState }), get queue() { return queue; }, get pos() { return pos; }, get picking() { return picking; }, cur, readID3, dominantColor, addFiles, go, pick, play, pause };
// ======================= v1.3.1: music videos (muted <video> synced to the <audio> master clock) =======================
const mv = $('#mv'), theater = $('#theater');
function markVideoPill(on) {
  const row = $('#vibes'); let pill = $('#mv-video-pill');
  const exists = lib.some(song => !!song.video);
  if (!pill && exists && row) {
    const all = row.querySelector('.vpill[data-f="all"]');
    pill = document.createElement('button'); pill.type = 'button'; pill.id = 'mv-video-pill';
    pill.className = 'vpill'; pill.textContent = 'Video';
    if (all) all.after(pill); else row.prepend(pill);
  }
  if (pill && !exists) { pill.remove(); pill = null; }
  if (pill) { pill.classList.toggle('on', on); pill.setAttribute('aria-pressed', String(on)); }
  if (row) row.querySelectorAll('.vpill[data-f]').forEach(b => {
    const k = b.dataset.f, f = st.filter || 'all';
    const active = k === 'all' ? f === 'all' : k === 'favs' ? f === 'favs' : f.toLowerCase() === k.slice(2).toLowerCase();
    b.classList.toggle('on', !on && active);
  });
}
const mvFailed = new Set();     // video paths that failed to load (offline / missing): fall back to the CD cases
let mvPref = 'video';           // 'video' | 'cases' — the user's choice while a video song plays
let mvSongKey = null, mvSrc = '', mvLoading = 0;
function muteMv() { if (!mv.muted) mv.muted = true; mv.defaultMuted = true; try { if (mv.volume !== 0) mv.volume = 0; } catch (e) {} }
muteMv();
mv.addEventListener('volumechange', muteMv);   // never let the video add its own (baked-in) audio
const mvVideoOf = s => (s && s.video && !mvFailed.has(s.video)) ? s.video : '';
const mvTheaterOn = () => document.body.classList.contains('mv-on');
function mvSeek(force) {
  if (!mvSrc || mv.readyState < 1) return;
  const t = au.currentTime || 0;
  if (force || Math.abs((mv.currentTime || 0) - t) > 0.25) { try { mv.currentTime = t; } catch (e) {} }
}
function mvFollowPlay() {
  if (!mvSrc) return;
  muteMv();
  const wantPlay = mvTheaterOn() && !au.paused && !au.ended && !document.hidden;
  if (wantPlay) { mvSeek(false); if (mv.paused) { const p = mv.play(); if (p && p.catch) p.catch(() => {}); } }
  else if (!mv.paused) mv.pause();
}
let mvBootPending = true, mvBootTimer = 0;
function releaseBootVideo() {
  if (!mvBootPending) return;
  mvBootPending = false; clearTimeout(mvBootTimer);
  updateVideo();
}
function mvDrop() {
  if (!mvSrc && !mv.getAttribute('src')) return;
  mvSrc = ''; try { mv.pause(); } catch (e) {} mv.removeAttribute('src'); try { mv.load(); } catch (e) {}
}
function mvFail(path) {
  if (!path) return;
  mvFailed.add(path); mvDrop(); updateVideo();
}
async function mvLoad(path) {
  const tok = ++mvLoading;
  if (!navigator.onLine) {   // offline: only use a saved copy; never fire a request that would fail (and log) — show the CD cases instead
    let hit = null; try { hit = typeof caches !== 'undefined' ? await caches.match(new URL(path, location.href).href, { ignoreSearch: true }) : null; } catch (e) {}
    if (tok !== mvLoading) return;
    if (!hit) { mvFail(path); return; }
  }
  // probe first so a missing/unreachable video never makes the <video> element log a load error in the console
  try {
    const pr = await fetch(path, { method: 'HEAD', cache: 'no-store' });
    if (tok !== mvLoading) return;
    if (!pr.ok) { mvFail(path); return; }
  } catch (e) { if (tok === mvLoading) mvFail(path); return; }
  mvSrc = path; muteMv(); mv.src = path;
  mv.addEventListener('loadedmetadata', () => { if (mvSrc === path) { mvSeek(true); mvFollowPlay(); } }, { once: true });
}
function syncVideoBrowse() {
  if (!mvVideoOf(cur())) return;
  const resting = !sw || !sw.moved;
  const atVideo = !browsingAway() && Math.abs(pos - Math.round(pos)) < .001;
  if (!videoBrowseAway) {
    if (!atVideo) { videoBrowseAway = true; updateVideo(); }
  } else if (atVideo && resting && !glide && !picking) {
    videoBrowseAway = false; updateVideo();
  }
}
function updateVideo() {
  const s = cur(), path = mvVideoOf(s);
  const key = s ? s.id : null;
  if (key !== mvSongKey) {
    mvSongKey = key; mvPref = 'video';   // a video song starts in Video view
    videoBrowseAway = browsingAway() || Math.abs(pos - Math.round(pos)) >= .001;
  }
  const avail = !!path;
  const on = avail && mvPref === 'video' && !videoBrowseAway;
  document.body.classList.toggle('mv-on', on);
  document.body.classList.toggle('mv-browsing', avail && mvPref === 'video' && videoBrowseAway);
  theater.classList.toggle('on', on);
  markVideoPill(on);
  $('#mv-expand').hidden = !on;
  if (!on && fullVideo) exitFullVideo();
  const bm = $('#badge-mv'); if (bm) bm.hidden = !(s && s.video);
  if (!avail) { mvDrop(); return; }
  if (mvSrc !== path) {
    if (mvBootPending && path && navigator.onLine) return;
    mvDrop(); mvLoad(path);
  }
  else { mvSeek(false); mvFollowPlay(); }
}
videoBrowseReady = true;
mv.addEventListener('error', () => { if (mvSrc) mvFail(mvSrc); });
function toggleVideoPill() {
  if (picking) return;
  if (document.body.classList.contains('mv-on')) {
    mvPref = 'cases';
    layout(); renderStack(true); updateVideo(); buzz(8);
    return;
  }
  const c = cur();
  const target = c && c.video ? c : lib.find(song => song.video && !song.pending);
  if (!target) return;
  stopGlide(); setMoving(false);
  // A previous offline attempt may now succeed.
  if (navigator.onLine && target.video) mvFailed.delete(target.video);
  if (c !== target) {
    jumpTo(target);   // play is called synchronously within the tap
  } else {
    if (browsingAway() || Math.abs(pos - Math.round(pos)) >= .001) snapToPlaying();
    if (au.paused) play();
  }
  mvSongKey = target.id;
  mvPref = 'video'; videoBrowseAway = false;
  layout(); renderStack(true);
  if (mvBootPending) releaseBootVideo(); else updateVideo();
  mvSeek(true); mvFollowPlay(); buzz(8);
}

const fullVideoEl = $('#mv-full'), fullControls = $('#mv-full-controls');
let fullTimer = 0, fullTouch = null, fullNative = false;
function syncFullPlay() {
  const b = $('#mv-full-play'), paused = au.paused;
  b.setAttribute('aria-label', paused ? 'Play' : 'Pause');
  b.innerHTML = paused
    ? '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" fill="currentColor" stroke="none"/></svg>'
    : '<svg viewBox="0 0 24 24"><path d="M7 5h3v14H7zM14 5h3v14h-3z" fill="currentColor" stroke="none"/></svg>';
}
function showFullControls(on) {
  clearTimeout(fullTimer); fullTimer = 0;
  fullControls.hidden = !on;
  if (on) { syncFullPlay(); fullTimer = setTimeout(() => showFullControls(false), 3000); }
}
function enterFullVideo() {
  if (!document.body.classList.contains('mv-on') || fullVideo) return;
  fullVideo = true;
  document.body.classList.add('mv-full');
  fullVideoEl.hidden = false;
  showFullControls(false);
  if (mvBootPending) releaseBootVideo();
  const el = document.documentElement;
  if (document.fullscreenEnabled && el.requestFullscreen) {
    try {
      fullNative = true;
      const p = el.requestFullscreen();
      if (p && p.catch) p.catch(() => { fullNative = false; });
    } catch (e) { fullNative = false; }
  }
}
function exitFullVideo() {
  if (!fullVideo) return;
  fullVideo = false; fullTouch = null;
  showFullControls(false);
  fullVideoEl.hidden = true;
  document.body.classList.remove('mv-full');
  if (fullNative && document.fullscreenElement && document.exitFullscreen) {
    try { const p = document.exitFullscreen(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
  }
  fullNative = false;
  if (geo.W) { layout(); renderStack(true); }
}
$('#mv-expand').addEventListener('click', enterFullVideo);
fullVideoEl.addEventListener('pointerdown', e => {
  e.stopPropagation();
  if (e.target.closest('button')) { fullTouch = null; return; }
  fullTouch = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
});
fullVideoEl.addEventListener('pointermove', e => {
  e.stopPropagation();
  if (fullTouch && Math.hypot(e.clientX - fullTouch.x, e.clientY - fullTouch.y) > 10) fullTouch.moved = true;
});
fullVideoEl.addEventListener('pointerup', e => {
  e.stopPropagation();
  const t = fullTouch; fullTouch = null;
  if (t && t.id === e.pointerId && !t.moved && Math.hypot(e.clientX - t.x, e.clientY - t.y) <= 10)
    showFullControls(fullControls.hidden);
});
fullVideoEl.addEventListener('pointercancel', () => { fullTouch = null; });
fullVideoEl.addEventListener('wheel', e => { e.preventDefault(); e.stopPropagation(); }, { passive: false });
$('#mv-full-play').addEventListener('click', e => {
  e.stopPropagation(); toggle(); syncFullPlay(); showFullControls(true);
});
$('#mv-full-exit').addEventListener('click', e => { e.stopPropagation(); exitFullVideo(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && fullVideo) exitFullVideo(); });
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && fullVideo && fullNative) { fullNative = false; exitFullVideo(); }
});
onDecks('play', () => { if (fullVideo) syncFullPlay(); });
onDecks('pause', () => { if (fullVideo) syncFullPlay(); });
onDecks('play', mvFollowPlay); onDecks('playing', mvFollowPlay); onDecks('pause', mvFollowPlay); onDecks('ended', mvFollowPlay);
onDecks('seeked', () => mvSeek(true));
onDecks('seeking', () => mvSeek(true));
onDecks('timeupdate', () => { if (!au.paused) mvSeek(false); });
onDecks('ratechange', () => { try { mv.playbackRate = au.playbackRate || 1; } catch (e) {} });
mv.addEventListener('waiting', () => {});
setInterval(() => { if (mvSrc && mvTheaterOn() && !au.paused) { mvSeek(false); if (mv.paused && mv.readyState >= 2) mvFollowPlay(); } }, 500);   // drift guard between timeupdate events
document.addEventListener('visibilitychange', () => { if (!document.hidden) mvSeek(true); mvFollowPlay(); });
window.addEventListener('offline', () => { const s = cur(); if (s && s.video && !mvSrc) updateVideo(); });
window.addEventListener('online', () => { const s = cur(); if (s && s.video && mvFailed.has(s.video)) { mvFailed.delete(s.video); updateVideo(); } });
const _showSong = showSong; showSong = function (dir) { const r = _showSong(dir); try { updateVideo(); } catch (e) {} return r; };
const _refreshCatalog = refreshCatalog; refreshCatalog = async function () { const r = await _refreshCatalog(); try { updateVideo(); } catch (e) {} return r; };

init();
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const registerSW = () => navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
  // On a first visit, let the initial covers get ahead of the offline-shell download.
  if (navigator.serviceWorker.controller) registerSW();
  else {
    const later = () => setTimeout(registerSW, 800);
    if (document.readyState === 'complete') later(); else window.addEventListener('load', later, { once: true });
  }
  navigator.serviceWorker.addEventListener('message', e => {
    const m = e.data;
    if (!m || m.type !== 'cover-updated' || !m.url) return;
    coverRevisions.set(m.url, String(m.revision));
    for (const src of [...decoded.keys()]) {
      if (!/^(blob:|data:)/.test(src) && coverKey(src) === m.url) decoded.delete(src);
    }
    const src = coverSrc(m.url);
    document.querySelectorAll('img').forEach(img => {
      const current = img.getAttribute('src');
      if (current && !/^(blob:|data:)/.test(current) && coverKey(current) === m.url) img.src = src;
    });
    ['#bg0', '#bg1'].forEach(sel => {
      const el = $(sel), css = el.style.getPropertyValue('--img');
      const match = css.match(/url\(["']?(.*?)["']?\)/);
      if (match && !/^(blob:|data:)/.test(match[1]) && coverKey(match[1]) === m.url) el.style.setProperty('--img', 'url("' + src + '")');
    });
    warmCovers(true);
    const song = cur(); if (song && song.cover && !song.user && coverKey(song.cover) === m.url) updateSession();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (navigator.serviceWorker.controller) {
      const urls = new Set();
      document.querySelectorAll('img').forEach(img => {
        const src = img.getAttribute('src');
        if (src && !/^(blob:|data:)/.test(src)) urls.add(coverKey(src));
      });
      navigator.serviceWorker.controller.postMessage({ type: 'revalidate-covers', urls: [...urls] });
    }
    navigator.serviceWorker.getRegistration().then(r => r && r.update()).catch(() => {});
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => { const s = cur(); if (au.paused && s && s.id === loadedId && !s.user) { const t = au.currentTime; au.src = bust(s.playUrl || s.url); if (t) au.addEventListener('loadedmetadata', () => { au.currentTime = t; }, { once: true }); } });
}
})();
