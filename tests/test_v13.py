"""SoundStack v1.3: browse the 3D stack without interrupting playback; Play / Play Next / back to playing; clean header."""
import sys
from playwright.sync_api import sync_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8822/"
SHOTS = "/workspace/soundstack-upgrade/v13"
ok, bad = [], []
def check(c, m): (ok if c else bad).append(m); print(("PASS " if c else "FAIL ") + m, flush=True)
def swipe(pg, x1, y1, x2, y2):
    pg.mouse.move(x1, y1); pg.mouse.down()
    for i in range(1, 9): pg.mouse.move(x1 + (x2 - x1) * i / 8, y1 + (y2 - y1) * i / 8)
    pg.mouse.up(); pg.wait_for_timeout(800)
ST = "() => ({playing: SS.cur() && SS.cur().title, front: SS.front() && SS.front().title, src: SS.au.currentSrc || SS.au.src, t: SS.au.currentTime, paused: SS.au.paused, title: document.querySelector('#title').textContent, browseHidden: document.querySelector('#browse').hidden, brTitle: document.querySelector('#br-title').textContent})"
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    pg = ctx.new_page(); errs = []
    pg.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    pg.on("console", lambda m: m.type == "error" and errs.append("console: " + m.text))
    pg.goto(URL); pg.wait_for_function("() => window.SS && SS.lib.length > 0"); pg.wait_for_timeout(2500)
    n = pg.evaluate("() => SS.lib.length"); check(n == 28, f"loads all {n} songs (JamJam's additions kept)")
    hdr = pg.evaluate("() => { const tb = document.querySelector('.topbar'); return {brandLeft: document.querySelector('.brand').getBoundingClientRect().left < 40, btns: [...tb.querySelectorAll('button')].map(b => b.id), pill: !!document.querySelector('.syncpill'), titleInHeader: !!document.querySelector('header #title')} }")
    check(hdr["brandLeft"] and hdr["btns"] == ["btn-sync", "btn-add", "btn-lib"] and not hdr["pill"] and not hdr["titleInHeader"], f"header: wordmark left, round Sync/+/Library buttons right, no stacked pill, title moved to bottom {hdr}")
    pg.screenshot(path=f"{SHOTS}/home.png")
    pg.click("#btn-play"); pg.wait_for_timeout(1500)
    # v1.3.1: Light Goes Dark (the featured first song) now opens in its music-video view; flip to Cases to test browsing
    if pg.evaluate("() => !document.querySelector('#mv-toggle').hidden && document.body.classList.contains('mv-on')"):
        pg.click('#mv-toggle button[data-mv="cases"]'); pg.wait_for_timeout(600)
    s0 = pg.evaluate(ST); check(not s0["paused"] and s0["playing"] == s0["front"], f"playing {s0['playing']}")
    # slide UP (vertical) twice
    swipe(pg, 200, 420, 200, 300); swipe(pg, 200, 420, 200, 300)
    pg.wait_for_timeout(1200)
    s1 = pg.evaluate(ST)
    check(s1["front"] != s0["front"], f"sliding up moves the front CD case: {s0['front']} -> {s1['front']}")
    check(s1["playing"] == s0["playing"] and s1["src"] == s0["src"] and s1["t"] > s0["t"] + 1.5 and not s1["paused"], f"the playing song keeps playing uninterrupted (same src, time {s0['t']:.1f}s -> {s1['t']:.1f}s)")
    check(s1["title"] == s0["playing"], f"bottom player still shows the playing song ({s1['title']})")
    check(not s1["browseHidden"] and s1["brTitle"] == s1["front"], f"browse bar shows the browsed case '{s1['brTitle']}' with Play / Play Next")
    pg.screenshot(path=f"{SHOTS}/browse.png")
    # slide DOWN goes back
    swipe(pg, 200, 300, 200, 430)
    s2 = pg.evaluate(ST); check(s2["front"] != s1["front"] and s2["playing"] == s0["playing"], f"sliding down goes back a case ({s2['front']}), still playing {s2['playing']}")
    # diagonal swipe still browses
    swipe(pg, 170, 480, 80, 600)
    s3 = pg.evaluate(ST); check(s3["playing"] == s0["playing"] and not s3["paused"], "diagonal swipe browses without changing playback")
    # wheel
    pg.mouse.move(200, 400); pg.mouse.wheel(0, 120); pg.wait_for_timeout(700)
    s3b = pg.evaluate(ST); check(s3b["front"] != s3["front"] and s3b["playing"] == s0["playing"], f"wheel/trackpad scroll browses ({s3['front']} -> {s3b['front']})")
    # back to playing via bottom title
    pg.click("#info"); pg.wait_for_timeout(900)
    s4 = pg.evaluate(ST); check(s4["front"] == s4["playing"] and s4["browseHidden"], "tapping the bottom Now Playing title snaps the stack back to the playing case")
    # Play Next
    swipe(pg, 200, 420, 200, 280); swipe(pg, 200, 420, 200, 280); swipe(pg, 200, 420, 200, 280)
    s5 = pg.evaluate(ST); target = s5["front"]
    check(target != s5["playing"], f"browsed to '{target}' while '{s5['playing']}' plays")
    pg.click("#br-next"); pg.wait_for_timeout(800)
    t = pg.evaluate("() => document.querySelector('#toast').textContent")
    s6 = pg.evaluate(ST)
    q = pg.evaluate("() => { const q = SS.queue.map(i => SS.lib[i].title); const p = ((SS.playPos % q.length) + q.length) % q.length; return [q[p], q[(p + 1) % q.length]]; }")
    check(t == "Up next: " + target and s6["playing"] == s0["playing"] and not s6["paused"] and s6["src"] == s0["src"], f"Play Next: toast '{t}', current song keeps playing")
    check(q[0] == s0["playing"] and q[1] == target, f"Play Next puts '{target}' right after '{s0['playing']}' in the play order {q}")
    check(s6["front"] == target, "stack stays on the browsed case after Play Next (keep browsing)")
    pg.click("#btn-next"); pg.wait_for_timeout(1500)
    s7 = pg.evaluate(ST)
    check(s7["playing"] == target and not s7["paused"], f"Next plays the queued song ({s7['playing']})")
    # tap browsed case to play it
    swipe(pg, 200, 420, 200, 280); swipe(pg, 200, 420, 200, 280)
    s8 = pg.evaluate(ST); tgt2 = s8["front"]
    box = pg.evaluate("() => { const r = document.querySelector('.case.front').getBoundingClientRect(); return [r.left + r.width * 0.55, r.top + r.height * 0.5]; }")
    pg.mouse.click(box[0], box[1]); pg.wait_for_timeout(1500)
    s9 = pg.evaluate(ST)
    check(tgt2 != s8["playing"] and s9["playing"] == tgt2 and not s9["paused"] and s9["title"] == tgt2 and s9["browseHidden"], f"tapping the browsed front case plays it ({s8['playing']} -> {s9['playing']})")
    # Play pill
    swipe(pg, 200, 420, 200, 280)
    s10 = pg.evaluate(ST); tgt3 = s10["front"]
    pg.click("#br-play"); pg.wait_for_timeout(1500)
    s11 = pg.evaluate(ST)
    check(s11["playing"] == tgt3 and not s11["paused"], f"▶ Play pill plays the browsed song ({s11['playing']})")
    # back pill
    swipe(pg, 200, 420, 200, 280); pg.click("#br-back"); pg.wait_for_timeout(900)
    s12 = pg.evaluate(ST); check(s12["front"] == s12["playing"] and s12["browseHidden"], "♪ back pill snaps the stack to the playing case")
    # tapping front case when it's the playing one toggles pause
    box = pg.evaluate("() => { const r = document.querySelector('.case.front').getBoundingClientRect(); return [r.left + r.width * 0.55, r.top + r.height * 0.5]; }")
    pg.mouse.click(box[0], box[1]); pg.wait_for_timeout(600)
    check(pg.evaluate("() => SS.au.paused"), "tapping the playing case still toggles play/pause")
    pg.mouse.click(box[0], box[1]); pg.wait_for_timeout(800)
    # auto-advance while browsing keeps browsing position
    swipe(pg, 200, 420, 200, 280); swipe(pg, 200, 420, 200, 280)
    s13 = pg.evaluate(ST)
    pg.evaluate("() => { SS.au.currentTime = SS.au.duration - 0.6; }"); pg.wait_for_timeout(2500)
    s14 = pg.evaluate(ST)
    check(s14["playing"] != s13["playing"] and s14["front"] == s13["front"] and not s14["paused"], f"song ended while browsing: playback advanced to {s14['playing']}, stack stayed on browsed '{s14['front']}'")
    # pick for me
    pg.click("#btn-pick"); pg.wait_for_function("() => !SS.picking", timeout=20000); pg.wait_for_timeout(800)
    s15 = pg.evaluate(ST); check(s15["front"] == s15["playing"] and not s15["paused"], f"Pick for me lands and plays {s15['playing']}")
    pg.click("#btn-lib"); pg.wait_for_timeout(500)
    check(pg.evaluate("() => !document.querySelector('#sheet').hidden"), "top Library button opens the Library")
    check(not errs, f"no console errors {errs[:5]}")
    b.close()
print(f"\n{len(ok)} passed, {len(bad)} failed"); sys.exit(1 if bad else 0)
