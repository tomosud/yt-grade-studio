"""一時停止したコマの確定 (逆グレードの推定) が、今の版と新しい版で完全に同じかを比べる試験。

  python tests/pause_regress.py <base_url> <new_url> [--clip proto/media/clip.mp4] [--yt JvvNQRHczp8] [--out out.json] [--only local,yt]

- base_url: 比べる元 (例: main のその時点の写しを別ポートで出したもの)。new_url: このブランチ。
- 本人の Chrome とは別の一時プロファイルで Chrome を起動する (タブ共有は自動で許可される)。
- 各版で同じ操作をする: 動画を少し再生 (新しい版では再生中の追従が動く) → 一時停止 → 同じ時刻へ動かす → 自動解析を待つ → 値を読む。
  読む値: state.neutral / state.gnt、画面に掛けるフィルタの中身、ルック LUT、URL と保存に入る値 (realState)、推定に使ったコマの画素の合計。
- 全部が一致すれば exit 0。違えば違った所を出して exit 1。
- YouTube は自動で動かした Chrome では 30 秒ほどで止まることがあるので、1 回の確認を短くしている。
  YouTube の画質 (自動で選ばれる) が版の間で違うとコマの画素が違うので、画質も記録する。"""
import argparse, json, sys, tempfile
from playwright.sync_api import sync_playwright

CHROME = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
ARGS = ["--auto-accept-this-tab-capture", "--autoplay-policy=no-user-gesture-required", "--window-position=40,40",
        "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-features=CalculateNativeWinOcclusion"]

SNAP = """(tab) => {
  const h = s => { let x = 2166136261; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619) >>> 0; } return x.toString(16) + ':' + s.length; };
  const nt = tab === 'dg' ? state.neutral : state.gnt, np = nt && nt.p ? neutralEff(nt) : null;
  const lut = np ? Array.from(CL.lutFromFn(CL.cmcInverseFn(np), 16), v => v.toFixed(6)).join(',') : '';
  const f = tab === 'dg' ? DG.frames[DG.frames.length - 1] : GRS.frame;
  let px = 0; if (f) for (let i = 0; i < f.px.length; i++) px += f.px[i];
  let q = ''; try { q = !isLocal() && player && player.getPlaybackQuality ? player.getPlaybackQuality() : ''; } catch (e) {}
  return { t: P().getCurrentTime(), neutral: JSON.stringify(nt), filter: h(buildFilter(false)), lut: h(lut), hash: h(JSON.stringify(realState())), framePx: px.toFixed(3), quality: q,
           frames: tab === 'dg' ? DG.frames.length : (GRS.frame ? 1 : 0), live: typeof LIVE !== 'undefined' ? LIVE.stats.steps : null };
}"""


DIAG = """() => ({ ok: pOK(), ps: pOK() ? P().getPlayerState() : null, t: pOK() ? P().getCurrentTime() : null, done: DGA.done, busy: DG.busy, cap: !!capStream,
  fits: vidFits(), hold: DGA.hold, now: performance.now(), auto: $('#dgAuto').checked, grAuto: grAuto(), src: grSource(), gr: GRS.err || GRS.msg, st: $('#dgStatus').textContent })"""


def wait_done(p, tab, timeout=20000):
    """自動解析 (De-grade: AUTO ANALYZE / Grade: DE-GRADE FIRST) が今の位置で終わるまで待つ"""
    p.wait_for_function("""(tab) => pOK() && P().getPlayerState() === 2 && !DG.busy && DGA.done[tab] === video.id + '@' + P().getCurrentTime()""",
                        arg=tab, timeout=timeout)
    p.wait_for_timeout(400)
    # 「済み」の印は解析を始める前に付く: 読んだコマが黒い・読めない・推定に失敗したときは値が空のまま済みになる。そのときの状態を残す
    w = p.evaluate("""(tab) => { const nt = tab === 'dg' ? state.neutral : state.gnt; return nt && nt.p ? '' : `no value after analysis (${tab}): ${$('#dgStatus').textContent} | ${GRS.err || GRS.msg || ''} | frames ${DG.frames.length}`; }""", tab)
    if w: print("WARN", w, file=sys.stderr, flush=True)


def step(p, tab, t, play_ms, yt):
    p.evaluate("() => P().playVideo()"); p.wait_for_timeout(play_ms)
    p.evaluate("""([t, yt]) => { DGA.done.dg = DGA.done.grade = ''; P().pauseVideo(); yt ? P().seekTo(t, true) : P().seekTo(t); }""", [t, yt])
    wait_done(p, tab)
    return p.evaluate(SNAP, tab)


def reanalyze(p, tab):
    """同じ位置のまま、もう一度自動解析させる"""
    p.evaluate("() => { DGA.done.dg = DGA.done.grade = ''; }")
    wait_done(p, tab)
    return p.evaluate(SNAP, tab)


# 自動の Chrome は画面に実際の窓として開くので、本人のマウスカーソルが窓の上にあると、参照画像の拡大表示 (動画の列に重なる) や
# Keep の試し見が開き、一時停止の読み取りに写り込む (今の版でも同じ)。試験の間はこの 2 つを開かないようにする (両方の版で同じ)
QUIET = """() => { window.refsZoom = () => {}; window.pvShow = () => {}; const z = document.querySelector('#refZoom'); if (z) z.hidden = true; }"""


def scenario(ctx, url, kind, tab, clip, yt_id, times, roundtrip):
    p = ctx.pages[0] if ctx.pages else ctx.new_page(); p.set_viewport_size({"width": 1280, "height": 860})
    p.add_init_script("window.addEventListener('load', () => setTimeout(" + QUIET + ", 0))")
    if kind == "local":
        p.goto(f"{url}/#tab={tab}"); p.wait_for_timeout(2500)
        p.set_input_files("#vfile", clip)
        p.wait_for_function("() => LP.ok && lv.readyState >= 2", timeout=15000)
        play_ms = 2500
    else:
        p.goto(f"{url}/#v={yt_id}&tab={tab}"); p.wait_for_timeout(5000)
        p.click("#capGo"); p.wait_for_function("() => !!capStream && playerOK", timeout=20000)
        for _ in range(3):  # 自動の Chrome では再生が始まらないことがある: もう一度押す
            try: p.wait_for_function("() => player.getPlayerState() === 1", timeout=6000); break
            except Exception: p.evaluate("() => player.playVideo()")
        p.wait_for_timeout(3000)
        play_ms = 1500
    out = {}
    for t in times:
        out[f"{kind}:{tab}@{t}"] = step(p, tab, t, play_ms, kind == "yt")
    if roundtrip and kind == "yt":
        # 新しい版の中だけで: 止めたコマを、切り出しを Element Capture にして戻した後でもう一度解析し、前と完全に同じか
        out[f"rt:{tab}:before"] = p.evaluate(SNAP, tab)
        out[f"rt:{tab}:elem"] = p.evaluate("""async () => { if (!CAP.elemOK) return 'no element capture'; await capSetMode('elem'); const m = CAP.mode; await new Promise(r => setTimeout(r, 800)); return m + ' frames:' + (CAP.frameAt > CAP.at); }""")
        out[f"rt:{tab}:after"] = reanalyze(p, tab)
    return out


def run(url, args, roundtrip=False):
    """場面ごとに新しい一時プロファイルの Chrome で開く (前の場面の保存 = IndexedDB を持ち越さない)"""
    res = {}
    with sync_playwright() as pw:
        for kind in args.only.split(","):
            for tab in ("dg", "grade"):
                for rep in range(1 if kind == "local" else args.yt_runs):
                    times = [5.0, 9.0, 13.0] if kind == "local" else [2.0, 4.0]
                    with tempfile.TemporaryDirectory() as prof:
                        ctx = pw.chromium.launch_persistent_context(prof, executable_path=CHROME, headless=False, viewport={"width": 1280, "height": 860}, args=ARGS)
                        tag = f"#{rep}" if kind == "yt" else ""
                        try: res.update({k + tag: v for k, v in scenario(ctx, url, kind, tab, args.clip, args.yt, times, roundtrip).items()})
                        except Exception as e:
                            res[f"{kind}:{tab}:error{tag}"] = str(e)[:200]
                            try:
                                pg = ctx.pages[0]; res[f"{kind}:{tab}:why{tag}"] = pg.evaluate(DIAG)
                                if args.out: pg.screenshot(path=args.out.replace(".json", f"_{kind}_{tab}{rep}_{url[-4:]}.png"))
                            except Exception as e2: res[f"{kind}:{tab}:why{tag}"] = str(e2)[:200]
                        ctx.close()
    return res


FIELDS = ("neutral", "filter", "lut", "hash", "framePx")


def same(x, y):
    return [f for f in FIELDS if x.get(f) != y.get(f)]


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("base"); ap.add_argument("new")
    ap.add_argument("--clip", default="proto/media/clip.mp4"); ap.add_argument("--yt", default="JvvNQRHczp8")
    ap.add_argument("--out", default=""); ap.add_argument("--only", default="local,yt"); ap.add_argument("--yt-runs", type=int, default=3)
    args = ap.parse_args()
    a, b = run(args.base, args), run(args.new, args, roundtrip=True)
    report, ok = {}, True
    # ローカル: 同じ操作で同じコマになるので、版どうしを完全一致で比べる
    for k in sorted(k for k in set(a) | set(b) if k.startswith("local:")):
        x, y = a.get(k), b.get(k)
        if not isinstance(x, dict) or not isinstance(y, dict) or "neutral" not in x: report[k] = {"base": x, "new": y, "equal": False}; ok = False; continue
        d = same(x, y) + (["t"] if x.get("t") != y.get("t") else [])
        report[k] = {"equal": not d, "diff": d, "live_steps_new": y.get("live")}; ok &= not d
    # YouTube: シークのたびに読めるコマが少し違う (同じ版でも)。画素の合計が同じ = 同じコマを読めた組だけを比べる
    for tab in ("dg", "grade"):
        for t in (2.0, 4.0):
            xs = [v for k, v in a.items() if k.startswith(f"yt:{tab}@{t}#") and isinstance(v, dict)]
            ys = [v for k, v in b.items() if k.startswith(f"yt:{tab}@{t}#") and isinstance(v, dict)]
            pairs = [(x, y) for x in xs for y in ys if x["framePx"] == y["framePx"]]
            bad = [same(x, y) for x, y in pairs if same(x, y)]
            report[f"yt:{tab}@{t}"] = {"base_frames": sorted({x["framePx"] for x in xs}), "new_frames": sorted({y["framePx"] for y in ys}),
                                     "matched_pairs": len(pairs), "equal_in_matched": not bad, "diff": bad[:3], "live_steps_new": [y.get("live") for y in ys]}
            ok &= not bad
    # 新しい版の中: 切り出しを Element Capture にして戻した前後で、止めたコマの解析が完全に同じか
    for k in sorted(k for k in b if k.startswith("rt:") and ":before" in k):
        x, y, e = b[k], b.get(k.replace(":before", ":after")), b.get(k.replace(":before", ":elem"))
        d = same(x, y) if isinstance(y, dict) else ["missing"]
        report[k.replace(":before", "")] = {"elem": e, "equal": not d, "diff": d}; ok &= not d
    errs = {k: v for k, v in {**{"base " + k: v for k, v in a.items()}, **{"new " + k: v for k, v in b.items()}}.items() if ":error" in k or ":why" in k}
    report["errors"] = errs
    print(json.dumps(report, indent=1))
    if args.out: json.dump({"base": a, "new": b, "report": report}, open(args.out, "w"), indent=1)
    print("ALL EQUAL" if ok else "DIFFERENT")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
