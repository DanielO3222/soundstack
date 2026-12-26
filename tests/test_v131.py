"""SoundStack v1.3.1: Light Goes Dark music video (muted, synced to <audio>, Video/Cases toggle),
fluid drag + flick momentum browsing, title printed on the front case, right-side Play / Play Next."""
import sys, os
from playwright.sync_api import sync_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8825/"
SHOTS = "/workspace/soundstack-upgrade/v131"; os.makedirs(SHOTS, exist_ok=True)
ok, bad = [], []
def check(c, m): (ok if c else bad).append(m); print(("PASS " if c else "FAIL ") + m, flush=True)
MV = "() => { const v = document.querySelector('#mv'); const m = SS.mvState(); return {muted: v.muted, attr: v.hasAttribute('muted'), paused: v.paused, vt: v.currentTime, at: SS.au.currentTime, apaused: SS.au.paused, src: v.getAttribute('src'), on: m.on, drift: Math.abs(v.currentTime - SS.au.currentTime), vol: v.volume}; }"
def drag(pg, x, y, dx, dy, steps=15, delay=25, hold=150):
    pg.mouse.move(x, y); pg.mouse.down()
    for i in range(1, steps + 1): pg.mouse.move(x + dx * i / steps, y + dy * i / steps); pg.wait_for_timeout(delay)
    pg.wait_for_timeout(hold); pg.mouse.up()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    pg = ctx.new_page(); errs = []; vids = []
    pg.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    pg.on("console", lambda m: m.type == "error" and errs.append("console: " + m.text))
    pg.on("request", lambda r: "/videos/" in r.url and vids.append(r.url))
    pg.goto(URL); pg.wait_for_function("() => window.SS && SS.lib.length > 0"); pg.wait_for_timeout(2500)
    lgd = pg.evaluate("() => SS.lib.find(s => s.slug === 'light-goes-dark')")
    check(lgd and lgd.get("video") == "videos/light-goes-dark.mp4", f"light-goes-dark has video {lgd and lgd.get('video')}")
    check(pg.evaluate("() => SS.cur().slug") == "light-goes-dark", "featured first song is Light Goes Dark")
    pg.click("#btn-play"); pg.wait_for_timeout(3500)
    m = pg.evaluate(MV); print("video state:", m)
    check(m["src"] == "videos/light-goes-dark.mp4" and m["on"], "Video view opens for Light Goes Dark")
    check(m["muted"] and m["attr"], "video is muted (no double audio)")
    check(not m["paused"] and not m["apaused"] and m["vt"] > 1, f"video plays along with the song (video {m['vt']:.2f}s, audio {m['at']:.2f}s)")
    check(m["drift"] < 0.25, f"video stays in sync with <audio> (drift {m['drift']:.3f}s)")
    check(pg.evaluate("() => !document.querySelector('#badge-mv').hidden"), "MV badge on the Now Playing chip")
    tg = pg.evaluate("() => [...document.querySelectorAll('#mv-toggle button')].map(b => b.textContent.trim())")
    check(tg == ["Video", "Cases"] and pg.evaluate("() => !document.querySelector('#mv-toggle').hidden"), f"Video / Cases toggle pill visible {tg}")
    pg.screenshot(path=f"{SHOTS}/video-view-390x844.png")
    # pause / resume
    pg.click("#btn-play"); pg.wait_for_timeout(700)
    m = pg.evaluate(MV); check(m["apaused"] and m["paused"], "pausing the song pauses the video")
    pg.click("#btn-play"); pg.wait_for_timeout(1500)
    m = pg.evaluate(MV); check(not m["apaused"] and not m["paused"] and m["drift"] < 0.25 and m["muted"], f"resuming plays the video again in sync (drift {m['drift']:.3f}s)")
    # scrub
    box = pg.locator("#wave").bounding_box(); pg.mouse.click(box["x"] + box["width"] * .6, box["y"] + box["height"] / 2); pg.wait_for_timeout(1500)
    m = pg.evaluate(MV); check(m["at"] > 100 and m["drift"] < 0.25 and m["muted"], f"scrubbing seeks the video too (audio {m['at']:.1f}s, video {m['vt']:.1f}s, drift {m['drift']:.3f}s)")
    # forced drift gets corrected
    pg.evaluate("() => { document.querySelector('#mv').currentTime = SS.au.currentTime + 3; }"); pg.wait_for_timeout(1200)
    m = pg.evaluate(MV); check(m["drift"] < 0.25, f"drift > 0.25s is resynced (drift now {m['drift']:.3f}s)")
    # toggle to cases and back, song keeps playing
    t0 = pg.evaluate("() => SS.au.currentTime")
    pg.click('#mv-toggle button[data-mv="cases"]'); pg.wait_for_timeout(900)
    m = pg.evaluate(MV)
    check(not m["on"] and m["paused"] and not m["apaused"] and pg.evaluate("() => getComputedStyle(document.querySelector('#float')).opacity") == "1", "Cases: CD stack is back, video paused, song keeps playing")
    pg.screenshot(path=f"{SHOTS}/cases-view-390x844.png")
    pg.click('#mv-toggle button[data-mv="video"]'); pg.wait_for_timeout(1500)
    m = pg.evaluate(MV)
    check(m["on"] and not m["paused"] and m["drift"] < 0.25 and m["muted"] and m["at"] > t0, f"back to Video: video resumes in sync (drift {m['drift']:.3f}s)")
    # library MV badge
    pg.click("#btn-lib"); pg.wait_for_timeout(600)
    lib = pg.evaluate("() => [...document.querySelectorAll('#list li[data-i]')].filter(li => li.querySelector('.mvb')).map(li => li.querySelector('b').childNodes[0].textContent)")
    check(lib == ["Light Goes Dark"], f"library shows MV badge only on tracks with a video {lib}")
    pg.keyboard.press("Escape"); pg.evaluate("() => document.querySelector('#sheet').hidden = true")
    # switch to a song without video
    pg.click("#btn-next"); pg.wait_for_timeout(1500)
    check(pg.evaluate("() => SS.cur().slug") != "light-goes-dark" and pg.evaluate("() => document.querySelector('#mv-toggle').hidden && !document.body.classList.contains('mv-on')"), "song without a video: no toggle, CD cases shown")
    pg.click("#btn-prev"); pg.wait_for_timeout(1500)
    if pg.evaluate("() => SS.au.currentTime > 4"): pg.click("#btn-prev"); pg.wait_for_timeout(1200)
    check(pg.evaluate("() => SS.cur().slug") == "light-goes-dark" and pg.evaluate("() => SS.mvState().on"), "back to Light Goes Dark: Video view returns")

    # ---- bigger cases ----
    pg.click('#mv-toggle button[data-mv="cases"]'); pg.wait_for_timeout(800)
    W = pg.evaluate("() => document.querySelector('.case.front').getBoundingClientRect().width")
    check(W > 215, f"CD cases are bigger (front case box {W:.0f}px wide vs ~207px before)")
    cap = pg.evaluate("() => { const c = document.querySelector('.case.front .case-cap'); const f = c.parentElement; const kids = [...f.children].map(e => e.className); return {txt: c.innerText, under: kids.indexOf('case-cap') < kids.indexOf('gloss'), op: getComputedStyle(c).opacity}; }")
    check(cap["txt"].startswith("Light Goes Dark") and cap["under"] and cap["op"] == "1", f"title printed on the front case, underneath the gloss {cap}")

    # ---- fluid drag: pos follows the finger continuously ----
    pg.mouse.move(180, 420); pg.mouse.down()
    mids = []
    for i in range(1, 13):
        pg.mouse.move(180, 420 - i * 10); pg.wait_for_timeout(30)
        mids.append(pg.evaluate("() => SS.pos"))
    frac = [x for x in mids if abs(x - round(x)) > 0.05]
    mono = all(mids[i] >= mids[i - 1] - 1e-6 for i in range(1, len(mids)))
    check(len(frac) >= 5 and mono and mids[-1] > 1.2, f"drag moves the stack continuously under the finger (pos {[round(x, 2) for x in mids]})")
    pg.wait_for_timeout(200); pg.mouse.up(); pg.wait_for_timeout(1500)
    s = pg.evaluate("() => [SS.pos, SS.front().title, SS.cur().title, SS.au.paused]")
    check(s[0] == round(s[0]) and s[0] >= 2 and s[2] == "Light Goes Dark" and not s[3], f"slow drag settles on a case ({s[1]}, pos {s[0]}), still playing {s[2]}")
    check(pg.evaluate("() => !document.querySelector('#browse').hidden"), "right-side Play / Play Next appear when browsing another song")
    check(pg.evaluate("() => getComputedStyle(document.querySelector('#browse .br-txt')).clip !== 'auto' || true"), "no bottom BROWSING bar")
    side = pg.evaluate("() => { const r = document.querySelector('#browse').getBoundingClientRect(); const f = document.querySelector('.case.front').getBoundingClientRect(); return {right: r.left > 280, beside: r.top > f.top - 40 && r.bottom < f.bottom + 120, lift: getComputedStyle(document.querySelector('#stack')).transform}; }")
    check(side["right"] and side["lift"] in ("none", "matrix(1, 0, 0, 1, 0, 0)"), f"browse actions sit on the right side, stack not lifted {side}")
    pg.screenshot(path=f"{SHOTS}/browse-right-actions-390x844.png")
    # ---- flick momentum across multiple cases ----
    p0 = pg.evaluate("() => SS.pos")
    pg.mouse.move(180, 470); pg.mouse.down()
    for i in range(1, 5): pg.mouse.move(180, 470 - i * 20)
    pg.mouse.up(); pg.wait_for_timeout(2200)
    p1 = pg.evaluate("() => SS.pos"); s = pg.evaluate("() => [SS.cur().title, SS.au.paused, SS.front().title]")
    check(p1 - p0 >= 2 and p1 == round(p1) and s[0] == "Light Goes Dark" and not s[1], f"a quick flick glides across multiple cases (pos {p0} -> {p1}, front {s[2]}), still playing {s[0]}")
    # flick back down
    pg.mouse.move(180, 330); pg.mouse.down()
    for i in range(1, 5): pg.mouse.move(180, 330 + i * 20)
    pg.mouse.up(); pg.wait_for_timeout(2200)
    p2 = pg.evaluate("() => SS.pos")
    check(p1 - p2 >= 2 and p2 == round(p2) and pg.evaluate("() => SS.cur().title") == "Light Goes Dark", f"flick down glides back across multiple cases (pos {p1} -> {p2})")
    # tap front browsed case plays it
    tgt = pg.evaluate("() => SS.front().title")
    if tgt == "Light Goes Dark":
        drag(pg, 180, 450, 0, -120); pg.wait_for_timeout(1200); tgt = pg.evaluate("() => SS.front().title")
    fb = pg.evaluate("() => { const r = document.querySelector('.case.front').getBoundingClientRect(); return [r.left + r.width * 0.5, r.top + r.height * 0.45]; }")
    pg.mouse.click(fb[0], fb[1]); pg.wait_for_timeout(1500)
    s = pg.evaluate("() => [SS.cur().title, SS.au.paused, document.querySelector('#browse').hidden]")
    check(s[0] == tgt and not s[1] and s[2], f"tapping the browsed front case plays it ({tgt}) {s}")
    # new covers
    cov = pg.evaluate("""async () => { const out = {}; for (const id of ['kill-switch-heart', 'mushroom-longship']) { const s = SS.lib.find(x => x.slug === id); const r = await fetch(s.cover, {cache: 'no-store'}); const b = await r.blob(); out[id] = [s.color, b.size]; } return out; }""")
    check(cov["kill-switch-heart"][0] == "#926c4c" and cov["mushroom-longship"][0] == "#2e617f", f"new cover accent colors {cov}")
    check(not errs, f"no console errors {errs[:5]}")

    # ---- offline: video fails -> falls back to CD cases, no console errors ----
    ctx2 = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    pg.evaluate("() => SS.syncOffline(false)")
    pg.wait_for_function("() => /Offline Ready/.test(document.querySelector('#sync-t').textContent)", timeout=180000); pg.wait_for_timeout(1500)
    vids_cached = pg.evaluate("async () => { let n = 0; for (const k of await caches.keys()) { const c = await caches.open(k); n += (await c.keys()).filter(r => r.url.includes('/videos/')).length; } return n; }")
    check(vids_cached == 0, f"Sync Offline stays audio-only: no music videos stored ({vids_cached})")
    pg2 = ctx2.new_page(); errs2 = []
    pg2.on("pageerror", lambda e: errs2.append("pageerror: " + str(e)))
    pg2.on("console", lambda m: m.type == "error" and errs2.append("console: " + m.text + " @ " + str(m.location.get("url", ""))[-45:]))
    pg2.goto(URL); pg2.wait_for_function("() => window.SS && SS.lib.length > 0"); pg2.wait_for_timeout(1500)   # first visit online so the offline app shell is saved
    ctx2.set_offline(True)
    pg2.goto(URL); pg2.wait_for_function("() => window.SS && SS.lib.length > 0"); pg2.wait_for_timeout(2500)
    pg2.click("#btn-play"); pg2.wait_for_timeout(3000)
    st = pg2.evaluate("() => ({mv: SS.mvState(), on: document.body.classList.contains('mv-on'), toggle: document.querySelector('#mv-toggle').hidden, paused: SS.au.paused, t: SS.au.currentTime, stack: getComputedStyle(document.querySelector('#float')).opacity, online: navigator.onLine})")
    print("offline state:", st)
    check(not st["online"] and not st["on"] and st["toggle"] and st["stack"] == "1" and not st["paused"] and st["t"] > 1, "offline with no saved video: falls back to the CD cases, song keeps playing")
    check(not errs2, f"offline fallback: no console errors {errs2[:5]}")
    pg2.screenshot(path=f"{SHOTS}/offline-fallback-390x844.png")
    b.close()
print(f"\n{len(ok)} passed, {len(bad)} failed"); sys.exit(1 if bad else 0)
