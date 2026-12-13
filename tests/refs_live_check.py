"""① De-grade の再生中に、参照画像の一覧が仮の値のルックに追従し、止めると確定の値で描き直されるかを確かめる (YouTube + タブ共有)。

  python tests/refs_live_check.py <url> <out_dir>

出力: 見えているサムネイル 1 枚と、見えていない 1 枚の平均の色 (止めた時 / 再生中 / 止めた直後 / 確定後)、描いた枚数と時間 (LIVE.stats.refs)。
見えていない 1 枚は再生中に変わらない (見えている分だけ描く)。
"""
import json, sys, tempfile, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pause_regress import CHROME, ARGS, QUIET, wait_done
from playwright.sync_api import sync_playwright
url, S = sys.argv[1], sys.argv[2]; os.makedirs(S, exist_ok=True)
SIG = """() => { const vis = REFS.items.filter(it => { const r = it.el.getBoundingClientRect(); return r.width && r.bottom >= 0 && r.top <= innerHeight; });
  const sig = it => { const d = it.c.getContext('2d').getImageData(0, 0, it.c.width, it.c.height).data; let s = [0,0,0]; for (let i = 0; i < d.length; i += 4) { s[0] += d[i]; s[1] += d[i+1]; s[2] += d[i+2]; } return s.map(v => +(v / (d.length / 4)).toFixed(1)); };
  return { n: REFS.items.length, vis: vis.length, first: sig(vis[0]), hid: sig(REFS.items[REFS.items.length - 1]), view: LIVE.view, refL: !!LIVE.refL, ps: P().getPlayerState(), live: REFS.items.filter(i => i.live).length, hov: !!REFS.hoverSrc, zh: $("#refZoom").hidden,
    refs: LIVE.stats.refs.slice(-30), viewMs: LIVE.stats.view.slice(-30) }; }"""
with sync_playwright() as pw:
    ctx = pw.chromium.launch_persistent_context(tempfile.mkdtemp(), executable_path=CHROME, headless=False, viewport={"width": 1280, "height": 860}, args=ARGS)
    p = ctx.pages[0]; p.add_init_script("window.addEventListener('load', () => setTimeout(" + QUIET + ", 0))")
    errs = []; p.on("pageerror", lambda e: errs.append(str(e)))
    p.goto(url + "/#v=JvvNQRHczp8&tab=dg"); p.wait_for_timeout(5000)
    p.click("#capGo"); p.wait_for_function("() => !!capStream && playerOK", timeout=20000)
    for _ in range(3):
        try: p.wait_for_function("() => player.getPlayerState() === 1", timeout=6000); break
        except Exception: p.evaluate("() => player.playVideo()")
    p.wait_for_timeout(1500)
    p.evaluate("() => { P().pauseVideo(); P().seekTo(20, true); }"); wait_done(p, "dg", 30000); p.wait_for_timeout(800)
    out = {"paused0": p.evaluate(SIG)}
    p.screenshot(path=S + "/refs_paused0.png")
    p.evaluate("() => P().playVideo()"); p.wait_for_timeout(6000)
    out["play"] = p.evaluate(SIG); p.screenshot(path=S + "/refs_play.png")
    # hover zoom while playing (QUIET disables zoom? force)
    p.evaluate("() => { REFS.noZoom = null; }")
    out["play2"] = p.evaluate(SIG)
    p.evaluate("() => P().pauseVideo()"); p.wait_for_timeout(300)
    out["paused_now"] = p.evaluate(SIG)
    try: wait_done(p, "dg", 20000)
    except Exception: pass
    p.wait_for_timeout(800); out["paused1"] = p.evaluate(SIG); p.screenshot(path=S + "/refs_paused1.png")
    out["errors"] = errs[:5]
    for k in ("paused0", "play2", "paused_now"): out[k].pop("refs", None); out[k].pop("viewMs", None)
    print(json.dumps(out, ensure_ascii=False))
    ctx.close()
