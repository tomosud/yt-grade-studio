"""② Grade で一時停止したとき、デグレードがそのコマに合うかを確かめる (YouTube + タブ共有)。

  python tests/grade_pause_check.py <url> <out_dir> [--yt JvvNQRHczp8] [--at 20] [--times 35,50,75]

① で --at のコマを解析して Send → ② で --times の各場面に止める。止めるたびに:
  - ② が使っているデグレードの出どころ (grSource) と値 (gnt / ① の neutral)、SOURCE のサムネイルの明るさ、画面
最後の場面では ① のタブに戻って同じコマを解析し、② の値と比べる (同じ読み取り・同じ推定なら近い値になる)。
"""
import argparse, json, os, sys, tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pause_regress import CHROME, ARGS, QUIET, wait_done  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

SNAP = """() => {
  const src = grSource(), nt = src === 'gr' ? state.gnt : src === 'dg' ? state.neutral : null;
  const lum = id => { const c = $(id), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2]; return +(s / (d.length / 4 * 3)).toFixed(1); };
  return { t: +P().getCurrentTime().toFixed(2), tab: curTab(), src, done: DGA.done.grade, gntVid: state.gnt && state.gnt.vid,
    p: nt ? nt.p : null, wb: nt && nt.wbGain ? nt.wbGain.map(v => +v.toFixed(3)) : null,
    thumbs: $('#grPrev').hidden ? 'hidden' : [lum('#grBefore'), lum('#grAfter')], srcText: $('#grSrc').textContent.slice(0, 90), state: $('#grAutoState').textContent };
}"""


def flat(p):
    return [v for a in (p["c1"] + [p["m"], p["b"]] + p["c2"]) for v in (a if isinstance(a, list) else [a])] if p else []


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("url"); ap.add_argument("out")
    ap.add_argument("--yt", default="JvvNQRHczp8"); ap.add_argument("--at", type=float, default=20)
    ap.add_argument("--times", default="35,50,75")
    a = ap.parse_args(); os.makedirs(a.out, exist_ok=True)
    res = {"stops": []}
    with sync_playwright() as pw:
        ctx = pw.chromium.launch_persistent_context(tempfile.mkdtemp(), executable_path=CHROME, headless=False, viewport={"width": 1280, "height": 860}, args=ARGS)
        p = ctx.pages[0]
        p.add_init_script("window.addEventListener('load', () => setTimeout(" + QUIET + ", 0))")
        p.goto(f"{a.url}/#v={a.yt}&tab=dg"); p.wait_for_timeout(5000)
        p.click("#capGo"); p.wait_for_function("() => !!capStream && playerOK", timeout=20000)
        for _ in range(3):
            try: p.wait_for_function("() => player.getPlayerState() === 1", timeout=6000); break
            except Exception: p.evaluate("() => player.playVideo()")
        p.wait_for_timeout(2000)
        p.evaluate(f"() => {{ P().pauseVideo(); P().seekTo({a.at}, true); }}"); wait_done(p, "dg", 30000)
        res["dg_at"] = p.evaluate("() => ({ t: P().getCurrentTime(), p: state.neutral.p })")
        p.click("#dgToGrade"); p.wait_for_function("() => curTab() === 'grade' && !DG.busy", timeout=60000); p.wait_for_timeout(2500)
        res["after_send"] = p.evaluate(SNAP); p.screenshot(path=os.path.join(a.out, "0_after_send.png"))
        for i, t in enumerate(float(x) for x in a.times.split(",")):
            p.evaluate("() => P().playVideo()"); p.wait_for_timeout(1500)
            p.evaluate(f"() => {{ P().pauseVideo(); P().seekTo({t}, true); }}")
            try: wait_done(p, "grade", 15000); ok = True
            except Exception: ok = False; p.wait_for_timeout(1000)
            s = p.evaluate(SNAP); s["analyzed"] = ok; res["stops"].append(s)
            p.screenshot(path=os.path.join(a.out, f"{i + 1}_grade_{int(t)}.png"))
        # 最後の場面を ① でも解析して比べる
        g = res["stops"][-1]
        p.evaluate("() => setTab('dg')"); p.wait_for_timeout(1500)
        try: wait_done(p, "dg", 20000)
        except Exception: pass
        d = p.evaluate("() => ({ t: P().getCurrentTime(), p: state.neutral && state.neutral.p })")
        fa, fb = flat(g["p"]), flat(d["p"])
        res["compare_last"] = {"t_grade": g["t"], "t_dg": round(d["t"], 2), "maxAbsDiff": round(max(abs(x - y) for x, y in zip(fa, fb)), 5) if fa and fb else None}
        p.screenshot(path=os.path.join(a.out, "9_dg_same_frame.png"))
        ctx.close()
    for s in res["stops"]: s["p"] = "…" if s["p"] else None
    res["dg_at"]["p"] = "…"
    json.dump(res, open(os.path.join(a.out, "grade_pause.json"), "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    print("written")


if __name__ == "__main__":
    main()
