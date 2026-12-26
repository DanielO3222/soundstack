"""SoundStack v1.1 test: offline sync, offline playback with no network, remove/undo/restore, tracks.json updates.
Run: python tests/test_offline.py [url]"""
import sys, os, json, shutil, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
SITE = "/tmp/ss-site-test"; PORT = 8833; URL = f"http://127.0.0.1:{PORT}/"
SHOTS = "/workspace/soundstack-upgrade/shots"; os.makedirs(SHOTS, exist_ok=True)
shutil.rmtree(SITE, ignore_errors=True)
shutil.copytree(SRC, SITE, ignore=shutil.ignore_patterns(".git", "screenshots", "tests"))
srv = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT), "--directory", SITE], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
ok, bad = [], []
def check(c, m): (ok if c else bad).append(m); print(("PASS " if c else "FAIL ") + m, flush=True)
try:
  with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    pg = ctx.new_page(); errs = []
    pg.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    pg.on("console", lambda m: m.type == "error" and errs.append("console: " + m.text + " " + str(m.location)))
    pg.goto(URL); pg.wait_for_function("() => window.SS && SS.lib.length > 0"); pg.wait_for_timeout(2500)
    pg.wait_for_function("() => navigator.serviceWorker.controller", timeout=15000)
    pill0 = pg.inner_text("#sync-t"); print("pill before sync:", pill0)
    N = pg.evaluate("() => SS.lib.length"); print("songs:", N)
    pg.screenshot(path=f"{SHOTS}/1-before-sync.png")
    pg.click("#btn-sync")
    pg.wait_for_function("() => /Offline Ready/.test(document.querySelector('#sync-t').textContent)", timeout=120000)
    pill1 = pg.inner_text("#sync-t"); check(pill1 == f"Offline Ready ({N}/{N})", f"Sync downloads every song: pill says '{pill1}'")
    cached = pg.evaluate("async () => { const c = await caches.open('suno-audio-v1'); const ks = await c.keys(); return [ks.filter(k => k.url.includes('/songs/')).length, ks.filter(k => k.url.includes('/covers/')).length]; }")
    check(cached == [N, N], f"offline bucket suno-audio-v1 holds 9 MP3s + 9 covers {cached}")
    pg.screenshot(path=f"{SHOTS}/2-offline-ready.png")

    # Range handling by the service worker from the cached copy
    rng = pg.evaluate("""async () => { const out = [];
      for (const r of ['bytes=0-1', 'bytes=1000-1999', 'bytes=-500', 'bytes=5677000-']) { const x = await fetch('songs/light-goes-dark.mp3', { headers: { Range: r } });
        out.push([r, x.status, x.headers.get('Content-Range'), x.headers.get('Content-Length'), x.headers.get('Accept-Ranges'), (await x.arrayBuffer()).byteLength]); }
      const full = await fetch('songs/light-goes-dark.mp3'); out.push(['full', full.status, (await full.arrayBuffer()).byteLength]); return out; }""")
    for row in rng: print("  range", row)
    check(rng[0][1] == 206 and rng[0][2] == "bytes 0-1/5677078" and rng[0][5] == 2, "Range bytes=0-1 -> 206 with correct Content-Range")
    check(rng[1][1] == 206 and rng[1][2] == "bytes 1000-1999/5677078" and rng[1][5] == 1000, "Range bytes=1000-1999 -> 206, 1000 bytes")
    check(rng[2][1] == 206 and rng[2][2] == "bytes 5676578-5677077/5677078" and rng[2][5] == 500, "suffix Range bytes=-500 -> 206")
    check(rng[3][1] == 206 and rng[3][5] == 78, "open-ended Range bytes=5677000- -> 206")

    # ---- go completely offline ----
    ctx.set_offline(True)
    pg.reload(); pg.wait_for_function("() => window.SS && SS.lib.length > 0", timeout=15000); pg.wait_for_timeout(2000)
    check(pg.evaluate("() => SS.lib.length") == N, "offline reload: app opens and loads 9 songs from tracks.json cache")
    check(pg.inner_text("#sync-t") == f"Offline Ready ({N}/{N})", f"offline reload: pill '{pg.inner_text('#sync-t')}'")
    pg.click("#btn-play"); pg.wait_for_timeout(2500)
    st = pg.evaluate("() => [SS.au.paused, SS.au.currentTime, SS.au.src.slice(0,5), SS.au.error && SS.au.error.code]")
    check(not st[0] and st[1] > 0.5 and not st[3], f"offline: Play works with no network (src {st[2]}, t={st[1]:.1f}s)")
    pg.evaluate("() => { SS.au.currentTime = 120; }"); pg.wait_for_timeout(2000)
    st = pg.evaluate("() => [SS.au.paused, SS.au.currentTime, SS.au.seekable.length && SS.au.seekable.end(0)]")
    check(not st[0] and st[1] > 120.3, f"offline: seeking to 2:00 works and keeps playing (t={st[1]:.1f}s, seekable end {st[2]})")
    # every song, via next
    played = []
    for i in range(N):
        pg.click("#btn-next"); pg.wait_for_timeout(1800)
        played.append(pg.evaluate("() => [SS.cur().title, SS.au.paused, +SS.au.currentTime.toFixed(1), SS.au.src.startsWith('blob:')]"))
    for r in played: print("  next", r)
    check(all((not r[1]) and r[2] > 0.3 for r in played) and len(set(r[0] for r in played)) == N, "offline: all 9 songs play when skipping through the stack")
    check(all(r[3] for r in played), "offline: songs play from the saved Blob copy (no network, no Range needed)")
    imgs = pg.evaluate("() => [...document.querySelectorAll('.case img')].every(i => i.complete && i.naturalWidth > 0)")
    check(imgs, "offline: every cover in the 3D stack loads")
    ms = pg.evaluate("() => navigator.mediaSession.metadata && [navigator.mediaSession.metadata.title, navigator.mediaSession.metadata.artist, navigator.mediaSession.metadata.artwork.length]")
    check(ms and ms[2] == 1, f"offline: lock-screen metadata {ms}")
    pg.screenshot(path=f"{SHOTS}/3-offline-playing.png")

    # ---- remove a song (offline), undo, remove again, stays removed ----
    pg.click("#btn-menu"); pg.wait_for_timeout(600)
    pg.screenshot(path=f"{SHOTS}/4-library-trash.png")
    title = pg.evaluate("() => SS.lib[1].title")
    pg.click("#list li[data-i='1'] .ldl"); pg.wait_for_timeout(800)
    n = pg.evaluate("() => SS.lib.length"); dl = pg.evaluate("() => SS.deletedIds")
    check(n == N - 1 and len(dl) == 1, f"trash in Library removes '{title}' ({n} left, deletedTrackIds={dl})")
    check(pg.locator("#toast-act").count() == 1 and pg.inner_text("#toast-act") == "Undo", "Undo button shows in the toast")
    pg.screenshot(path=f"{SHOTS}/5-removed-undo.png")
    pg.click("#toast-act"); pg.wait_for_timeout(800)
    check(pg.evaluate("() => SS.lib.length") == N and pg.evaluate("() => SS.deletedIds.length") == 0, "Undo brings the song back")
    pg.click("#list li[data-i='1'] .ldl"); pg.wait_for_timeout(1500)
    gone = pg.evaluate("""async (t) => { const c = await caches.open('suno-audio-v1'); const ks = await c.keys(); const slug = t; return ks.map(k => k.url.split('/').pop()); }""", title)
    removed_id = pg.evaluate("() => SS.deletedIds[0]")
    slug = removed_id.split('/')[-1].rsplit('.', 1)[0]
    check(not any(k == slug + ".mp3" for k in gone) and not any(k == slug + ".jpg" for k in gone), f"removed song's MP3 + cover deleted from offline cache ({slug})")
    q = pg.evaluate("() => SS.queue.map(i => SS.lib[i].id)")
    check(removed_id not in q, "removed song is gone from the play queue / Pick for me")
    pg.reload(); pg.wait_for_function("() => window.SS && SS.lib.length > 0"); pg.wait_for_timeout(1500)
    check(pg.evaluate("() => SS.lib.length") == N - 1 and pg.evaluate("(id) => !SS.lib.some(s => s.id === id)", removed_id), "removed song stays gone after reopening (offline)")
    pg.click("#btn-menu"); pg.wait_for_timeout(400); pg.click("#c-manage"); pg.wait_for_timeout(800)
    check(pg.locator("#m-removed li").count() == 1, "Manage sheet lists the removed song")
    pg.screenshot(path=f"{SHOTS}/6-manage-removed.png")
    pg.click("#m-removed li .lrs"); pg.wait_for_timeout(800)
    check(pg.evaluate("() => SS.lib.length") == N, "Restore in Manage brings it back")
    pg.click("#manage-close")

    # ---- back online: JamJam publishes a new song ----
    ctx.set_offline(False)
    pg.click("#btn-sync"); pg.wait_for_function("() => /Offline Ready/.test(document.querySelector('#sync-t').textContent)", timeout=120000)  # restored-while-offline song gets saved again once online
    tj = json.load(open(f"{SITE}/tracks.json"))
    new = dict(tj["tracks"][0]); new.update(id="test-new-song", file="songs/test-new-song.mp3", cover="covers/test-new-song.jpg", title="Test New Song")
    shutil.copy(f"{SITE}/songs/viking.mp3", f"{SITE}/songs/test-new-song.mp3"); shutil.copy(f"{SITE}/covers/viking.jpg", f"{SITE}/covers/test-new-song.jpg")
    tj["tracks"].append(new); tj["version"] = tj.get("version", 0) + 1; json.dump(tj, open(f"{SITE}/tracks.json", "w"))
    pg.reload(); pg.wait_for_function("() => window.SS && SS.lib.length > 0"); pg.wait_for_timeout(2500)
    n = pg.evaluate("() => SS.lib.length"); pill = pg.inner_text("#sync-t")
    check(n == N + 1 and pill == "Sync Offline (1 new)", f"new published song appears: {n} songs, pill '{pill}'")
    pg.screenshot(path=f"{SHOTS}/7-sync-new.png")
    pg.click("#btn-sync"); pg.wait_for_function("() => /Offline Ready/.test(document.querySelector('#sync-t').textContent)", timeout=60000)
    check(pg.inner_text("#sync-t") == f"Offline Ready ({N + 1}/{N + 1})", f"Sync saves the new song: '{pg.inner_text('#sync-t')}'")
    # removed song stays removed across sync
    pg.evaluate("() => SS.removeSong(SS.lib.find(s => s.slug === 'viking'))"); pg.wait_for_timeout(800)
    pg.click("#btn-sync"); pg.wait_for_timeout(1500); pg.reload(); pg.wait_for_function("() => window.SS && SS.lib.length > 0"); pg.wait_for_timeout(2000)
    check(pg.evaluate("() => !SS.lib.some(s => s.slug === 'viking')") and pg.evaluate("() => SS.lib.length") == N, "a removed song stays removed after Sync + reload")
    # permanently removed from repo
    tj["tracks"] = [t for t in tj["tracks"] if t["id"] != "test-new-song"]; json.dump(tj, open(f"{SITE}/tracks.json", "w"))
    pg.reload(); pg.wait_for_function("() => window.SS && SS.lib.length > 0"); pg.wait_for_timeout(2000)
    check(pg.evaluate("() => SS.lib.length") == N - 1, f"song removed from tracks.json disappears ({pg.evaluate('() => SS.lib.length')} left)")
    check(not errs, f"no console errors {errs[:5]}")
    b.close()
finally:
    srv.terminate()
print(f"\n{len(ok)} passed, {len(bad)} failed"); sys.exit(1 if bad else 0)
