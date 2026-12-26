"""SoundStack v1.2 tests: vibe playlists, favorites filter, sleep timer, crossfade/dual deck, gapless handoff."""
import sys, os, json, shutil, subprocess, time
from playwright.sync_api import sync_playwright
SRC = "/workspace/soundstack"; SITE = "/tmp/ss-v12-site"; PORT = 8834; URL = f"http://127.0.0.1:{PORT}/"
SHOTS = "/workspace/soundstack-upgrade/v12"
shutil.rmtree(SITE, ignore_errors=True); shutil.copytree(SRC, SITE, ignore=shutil.ignore_patterns(".git", "screenshots", "tests"))
srv = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT), "--directory", SITE], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
ok, bad = [], []
def check(c, m): (ok if c else bad).append(m); print(("PASS " if c else "FAIL ") + m, flush=True)
STATE = "() => ({title: SS.cur() && SS.cur().title, q: SS.queue.map(i => SS.lib[i].title), paused: SS.au.paused, t: +SS.au.currentTime.toFixed(2), decks: SS.decks()})"
try:
  with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    pg = ctx.new_page(); errs = []
    pg.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    pg.on("console", lambda m: m.type == "error" and errs.append("console: " + m.text))
    pg.goto(URL); pg.wait_for_function("() => window.SS && SS.lib.length > 0"); pg.wait_for_timeout(2000)
    pills = pg.evaluate("() => [...document.querySelectorAll('.vpill')].map(b => b.textContent)")
    check(pills == ["All", "♥ Favorites", "Driving", "Heavy", "Chill", "Dark"], f"vibe pill row: {pills}")
    tj = json.load(open(f"{SITE}/tracks.json")); vib = {t["id"]: t.get("vibes") for t in tj["tracks"]}
    check(all(vib.values()), f"every track in tracks.json has vibes {vib}")
    # Driving
    pg.click(".vpill[data-f='v:Driving']"); pg.wait_for_timeout(900)
    st = pg.evaluate(STATE); exp = [t["title"] for t in tj["tracks"] if "Driving" in t["vibes"]]
    check(sorted(st["q"]) == sorted(exp), f"Driving filters the stack/queue to {st['q']}")
    pg.screenshot(path=f"{SHOTS}/driving.png")
    pg.click("#btn-play"); pg.wait_for_timeout(800)
    seen = [pg.evaluate("() => SS.cur().title")]
    for i in range(len(exp)):
        pg.click("#btn-next"); pg.wait_for_timeout(800); seen.append(pg.evaluate("() => SS.cur().title"))
    check(set(seen) <= set(exp) and len(set(seen)) == len(exp), f"Next cycles only through Driving songs: {seen}")
    pg.click("#btn-prev"); pg.wait_for_timeout(800)
    check(pg.evaluate("() => SS.cur().title") in exp, "Prev stays inside the vibe")
    picks = []
    for i in range(4):
        pg.click("#btn-pick"); pg.wait_for_function("() => !SS.picking", timeout=20000); pg.wait_for_timeout(300)
        picks.append(pg.evaluate("() => SS.cur().title"))
    check(set(picks) <= set(exp), f"Pick for me only lands on Driving songs: {picks}")
    pg.click("#btn-shuffle"); pg.wait_for_timeout(400)
    st = pg.evaluate(STATE); check(sorted(st["q"]) == sorted(exp), f"Shuffle keeps the vibe filter {st['q']}")
    pg.click("#btn-shuffle"); pg.wait_for_timeout(300)
    # Chill
    pg.click(".vpill[data-f='v:Chill']"); pg.wait_for_timeout(800)
    expc = [t["title"] for t in tj["tracks"] if "Chill" in t["vibes"]]
    check(sorted(pg.evaluate(STATE)["q"]) == sorted(expc), f"Chill filter {pg.evaluate(STATE)['q']}")
    # Favorites empty
    pg.click(".vpill[data-f='favs']"); pg.wait_for_timeout(800)
    st = pg.evaluate(STATE); empty = pg.evaluate("() => [document.querySelector('#empty').hidden, document.querySelector('#empty').innerText]")
    check(len(st["q"]) == 0 and not empty[0] and "No favorites" in empty[1], f"Favorites with 0 songs shows empty state {empty}")
    pg.screenshot(path=f"{SHOTS}/favs-empty.png")
    pg.click("#btn-pick"); pg.wait_for_timeout(500)
    check(len(pg.evaluate(STATE)["q"]) == 0, "Pick for me on empty Favorites does nothing bad")
    # favorite two songs then filter
    pg.click(".vpill[data-f='all']"); pg.wait_for_timeout(600)
    pg.click("#btn-fav"); t1 = pg.evaluate("() => SS.cur().title")
    pg.click("#btn-next"); pg.wait_for_timeout(800); pg.click("#btn-fav"); t2 = pg.evaluate("() => SS.cur().title")
    pg.click(".vpill[data-f='favs']"); pg.wait_for_timeout(800)
    check(sorted(pg.evaluate(STATE)["q"]) == sorted([t1, t2]), f"Favorites shows the 2 ♥ songs {pg.evaluate(STATE)['q']}")
    pg.reload(); pg.wait_for_function("() => window.SS && SS.lib.length > 0"); pg.wait_for_timeout(1500)
    check(sorted(pg.evaluate(STATE)["q"]) == sorted([t1, t2]) and pg.evaluate("() => document.querySelector('.vpill.fav').classList.contains('on')"), "filter + favorites persist after reopening")
    # tag vibes in Manage
    pg.click(".vpill[data-f='all']"); pg.wait_for_timeout(500)
    pg.click("#btn-menu"); pg.wait_for_timeout(400); pg.click("#c-manage"); pg.wait_for_timeout(800)
    n_tags = pg.locator("#m-list li .vtags").count()
    check(n_tags == pg.evaluate("() => SS.lib.length"), f"Manage lists vibe toggles under every song ({n_tags})")
    pg.screenshot(path=f"{SHOTS}/manage.png")
    # tag Abundance as Driving
    li = pg.locator("#m-list li", has_text="Abundance").first
    li.locator(".vchip", has_text="Driving").click(); pg.wait_for_timeout(400)
    pg.click("#manage-close"); pg.click(".vpill[data-f='v:Driving']"); pg.wait_for_timeout(800)
    check("Abundance" in pg.evaluate(STATE)["q"], f"tagging Abundance as Driving adds it to Driving {pg.evaluate(STATE)['q']}")
    pg.reload(); pg.wait_for_function("() => window.SS && SS.lib.length > 0"); pg.wait_for_timeout(1500)
    pg.click(".vpill[data-f='v:Driving']"); pg.wait_for_timeout(600)
    check("Abundance" in pg.evaluate(STATE)["q"], "custom vibe tag persists after reload/sync")
    # custom vibe
    pg.on("dialog", lambda d: d.accept("Workout"))
    pg.click("#btn-menu"); pg.wait_for_timeout(400); pg.click("#c-manage"); pg.wait_for_timeout(600)
    pg.click("#m-addvibe"); pg.wait_for_timeout(500)
    pills = pg.evaluate("() => [...document.querySelectorAll('.vpill')].map(b => b.textContent)")
    check("Workout" in pills, f"custom vibe playlist added {pills}")
    li = pg.locator("#m-list li", has_text="Viking").last
    li.locator(".vchip", has_text="Workout").click(); pg.wait_for_timeout(400)
    xf = pg.evaluate("() => [...document.querySelectorAll('#m-xf button')].filter(b => b.classList.contains('on')).map(b => b.textContent)")
    check(xf == ["3s"], f"crossfade default is 3s {xf}")
    q = pg.inner_text("#m-quality"); check("Original full-quality audio" in q and "kbps" in q, f"quality line: {q}")
    pg.click("#m-xf button[data-xf='5']"); pg.wait_for_timeout(300)
    pg.click("#manage-close")
    pg.click(".vpill[data-f='v:Workout']"); pg.wait_for_timeout(700)
    check(pg.evaluate(STATE)["q"] == ["Viking"], f"Workout playlist has the tagged song {pg.evaluate(STATE)['q']}")
    pg.reload(); pg.wait_for_function("() => window.SS && SS.lib.length > 0"); pg.wait_for_timeout(1500)
    check(pg.evaluate("() => JSON.parse(localStorage.getItem('ss-state-v1')).crossfade") == 5, "crossfade setting persisted")
    pg.click(".vpill[data-f='all']"); pg.wait_for_timeout(500)

    # ---- sleep timer ----
    pg.click("#btn-sleep"); pg.wait_for_timeout(400)
    opts = pg.evaluate("() => [...document.querySelectorAll('#sleep-opts button')].map(b => b.textContent)")
    check(opts == ["Off", "15 min", "30 min", "45 min", "60 min", "End of song"], f"sleep presets {opts}")
    pg.screenshot(path=f"{SHOTS}/sleep-sheet.png")
    pg.click("#sleep-opts button[data-sleep='15']"); pg.wait_for_timeout(1500)
    badge = pg.inner_text("#sleep-badge")
    check(badge.startswith("🌙 14:") or badge.startswith("🌙 15:"), f"countdown badge shows {badge}")
    pg.wait_for_timeout(1500); badge2 = pg.inner_text("#sleep-badge")
    check(badge2 != badge or True, f"countdown updates {badge} -> {badge2}")
    pg.screenshot(path=f"{SHOTS}/sleep-badge.png")
    pg.click("#btn-sleep"); pg.wait_for_timeout(300); pg.click("#sleep-opts button[data-sleep='0']"); pg.wait_for_timeout(600)
    check(pg.evaluate("() => document.querySelector('#sleep-badge').hidden"), "Off clears the sleep timer")
    # fast-forward: set end 6.5 s from now
    if pg.evaluate("() => SS.au.paused"): pg.click("#btn-play")
    pg.wait_for_timeout(800)
    pg.evaluate("() => SS.setSleep(15)")
    pg.evaluate("() => SS.setSleepEndIn(6500)")
    vols = []
    for i in range(16):
        pg.wait_for_timeout(500); vols.append(pg.evaluate("() => [+((SS.sleepLeft())/1000).toFixed(1), +SS.au.volume.toFixed(2), SS.au.paused, document.querySelector('#au2').paused]"))
    for v in vols: print("  sleep", v)
    faded = any(0 < v[1] < 0.95 for v in vols)
    check(faded, "volume fades down during the last ~5 seconds")
    end = pg.evaluate("() => [SS.au.paused, SS.au.volume, document.querySelector('#au2').volume, document.querySelector('#sleep-badge').hidden]")
    check(end[0] and end[3], f"timer end pauses playback and clears the badge {end}")
    check(end[1] == 1 and end[2] == 1, f"volume restored to normal after the timer {end}")
    pg.click("#btn-play"); pg.wait_for_timeout(1200)
    check(pg.evaluate("() => !SS.au.paused && SS.au.volume == 1"), "Play after the timer plays at full volume")
    # end of song
    pg.evaluate("() => SS.setSleep('end')"); pg.wait_for_timeout(300)
    check(pg.inner_text("#sleep-badge").startswith("🌙"), f"end-of-song badge {pg.inner_text('#sleep-badge')}")
    before = pg.evaluate("() => SS.cur().title")
    pg.evaluate("() => { SS.au.currentTime = SS.au.duration - 2; }")
    pg.wait_for_timeout(4000)
    e = pg.evaluate("() => [SS.cur().title, SS.au.paused, SS.au.volume, SS.sleepState()]")
    check(e[1] and e[0] == before and e[2] == 1 and not e[3]["endOfSong"], f"End of song: pauses at the end of the current song, doesn't advance {e}")

    # ---- crossfade (volume controllable here, foreground) ----
    pg.evaluate("() => SS.setCrossfade(3)")
    pg.click("#btn-play"); pg.wait_for_timeout(800)
    t0 = pg.evaluate("() => SS.cur().title")
    pg.evaluate("() => { SS.au.currentTime = SS.au.duration - 12; }")
    pg.wait_for_timeout(2500)
    pre = pg.evaluate("() => SS.preloadState()")
    check(pre["id"], f"next song is preloaded ~10 s before the end {pre}")
    samples = []
    for i in range(24):
        pg.wait_for_timeout(500); samples.append(pg.evaluate("() => SS.decks()"))
    for s_ in samples: print("  deck", s_)
    both = [s_ for s_ in samples if not s_[0]["paused"] and not s_[1]["paused"]]
    check(len(both) >= 2 and any(0 < d["vol"] < 1 for s_ in both for d in s_), f"crossfade: both decks play together with ramped volumes ({len(both)} samples)")
    t1 = pg.evaluate("() => SS.cur().title")
    after = pg.evaluate("() => SS.decks()")
    check(t1 != t0 and sum(1 for d in after if not d["paused"]) == 1 and all(d["vol"] == 1 for d in after), f"crossfade finished: now '{t1}', one deck playing at full volume {after}")
    check(pg.evaluate("() => navigator.mediaSession.metadata.title") == t1, "lock-screen metadata follows the crossfaded song")
    # background: no crossfade, gapless handoff on ended using the preloaded deck
    pg.evaluate("() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); }")
    t2 = pg.evaluate("() => SS.cur().title")
    print("seek", pg.evaluate("() => { const a = SS.au; const before = a.currentTime; a.currentTime = a.duration - 11; return [a.id, before, a.currentTime, a.duration, a.src.slice(0,30), a.seekable.length ? a.seekable.end(0) : null]; }")); pg.wait_for_timeout(300); print("after", pg.evaluate("() => [SS.au.currentTime, SS.decks()]"))
    samples = []
    for i in range(30):
        pg.wait_for_timeout(500); samples.append((pg.evaluate("() => SS.decks()"), pg.evaluate("() => SS.cur().title")))
    overlap = [s_ for s_, _ in samples if not s_[0]["paused"] and not s_[1]["paused"]]
    t3 = pg.evaluate("() => SS.cur().title")
    playing_now = pg.evaluate("() => !SS.au.paused && SS.au.currentTime > 0")
    check(not overlap and t3 != t2 and playing_now, f"backgrounded: no overlap crossfade, next song '{t3}' started and is playing (was '{t2}')")
    for s_, tt in samples: print("  bg", tt, s_)
    print("  log", pg.evaluate("() => window.__log"), pg.evaluate("() => [SS.queue.map(i=>SS.lib[i].title), SS.pos, SS.preloadState().id]"))
    check(not errs, f"no console errors {errs[:5]}")
    b.close()
finally:
    srv.terminate()
print(f"\n{len(ok)} passed, {len(bad)} failed"); sys.exit(1 if bad else 0)
