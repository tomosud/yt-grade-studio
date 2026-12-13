"""再生した区間の帯 (hist.js) を実際に動かして確かめる。結果は JSON と画面の画像で残す。

  python tests/hist_check.py <url> <out_dir> [--clip proto/media/clip.mp4] [--yt ifHlbZCW2vM] [--only local,yt]

確かめること:
- 再生するとチップが貯まる (カットで 1 枚 + 同じ場面なら数秒ごと)。止めて確定すると、確定のチップ (fix) が足される
- チップのクリックでその時刻へ飛ぶ (一時停止中は止まったまま、そのコマで解析し直す)
- 長い動画では、帯に載せると拡大の帯が出て、そのクリックでも飛ぶ
- ① と ② が同じ動画なら同じ帯。動画を読み直すと消える
- 追従の 1 回あたりの時間に上乗せが無いか (チップを足す・帯を描く時間)"""
import argparse, json, os, sys, tempfile
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from pause_regress import CHROME, ARGS, QUIET, wait_done  # noqa: E402

PROBE = """() => { const h = video ? (HIST.vids.get(video.id) || []) : [], med = x => x.length ? [...x].sort((p, q) => p - q)[x.length >> 1] : null;
  return { t: +P().getCurrentTime().toFixed(2), ps: P().getPlayerState(), tab: curTab(), vid: video && video.id, dur: histDur(), n: h.length,
    kinds: h.reduce((o, c) => (o[c.kind] = (o[c.kind] || 0) + 1, o), {}), chips: h.slice(0, 40).map(c => [+c.t.toFixed(2), +c.e.toFixed(2), c.kind]),
    shown: !$('#hist').hidden, zoom: !$('#histZoom').hidden, span: histSpan(), tip: $('#histTip').hidden ? '' : $('#histTip').textContent,
    addMed: med(HIST.stats.add), addMax: Math.max(0, ...HIST.stats.add), drawMed: med(HIST.stats.draw), drawMax: Math.max(0, ...HIST.stats.draw),
    liveMed: med(LIVE.stats.ms), thumbs: HIST.thumbs, kb: +(HIST.bytes / 1024).toFixed(1), thMed: med(HIST.stats.thumb), thMax: Math.max(0, ...HIST.stats.thumb), worker: !!histW, tipImg: !$('#histTip').hidden && !$('#histTip img').hidden ? $('#histTip img').naturalWidth + 'x' + $('#histTip img').naturalHeight : '', steps: LIVE.stats.steps, cuts: LIVE.stats.cuts, st: [...document.querySelectorAll('.liveSt')].map(e => e.textContent) }; }"""


def snap(p, out, name):
    p.screenshot(path=os.path.join(out, name + ".png"))


def strip_xy(p, frac, zoom=False):
    """帯 (または拡大の帯) の上の点: 横は frac (0..1)、縦は真ん中 (拡大の帯はチップの段)"""
    b = p.evaluate(f"() => {{ const r = $('{'#histZc' if zoom else '#histCv'}').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; }}")
    return b[0] + b[2] * frac, b[1] + (b[3] * 0.65 if zoom else b[3] / 2)


def chip_frac(p, i, zoom=False):
    """i 番目のチップの真ん中の位置 (帯の幅に対する割合)"""
    return p.evaluate("""([i, zoom]) => { const h = HIST.vids.get(video.id).filter(c => c.kind !== 'fix'), c = h[i], nx = h[i + 1], e = Math.min(c.e, nx ? nx.t : Infinity), m = (c.t + Math.max(e, c.t + 0.3)) / 2;
      if (!zoom) return m / histDur(); const S = histSpan(); return (m - (HIST.zc - S / 2)) / S; }""", [i, zoom])


def play_until(p, sec):
    p.evaluate("() => P().playVideo()")
    p.wait_for_function(f"() => P().getCurrentTime() >= {sec}", timeout=int(sec * 1000 + 30000))


def local(ctx, url, args, r):
    p = ctx.pages[0]; out = args.out
    p.goto(f"{url}/#tab=dg"); p.wait_for_timeout(2500)
    p.set_input_files("#vfile", args.clip)
    p.wait_for_function("() => LP.ok && lv.readyState >= 2", timeout=15000)
    r["start"] = p.evaluate(PROBE)
    # 1. 再生して貯める
    p.evaluate("() => P().playVideo()"); p.wait_for_timeout(9000)
    r["played"] = p.evaluate(PROBE); snap(p, out, "local_1_played")
    # 2. 止めて確定 → fix のチップ
    p.evaluate("() => P().pauseVideo()")
    try: wait_done(p, "dg", 15000); r["confirmed"] = True
    except Exception as e: r["confirmed"] = str(e)[:120]
    p.wait_for_timeout(400); r["paused"] = p.evaluate(PROBE); snap(p, out, "local_2_paused")
    # 3. 載せる (短い動画は拡大を出さない) → 2 番目のチップをクリック: その時刻へ飛び、そのコマで解析
    x, y = strip_xy(p, chip_frac(p, 1)); p.mouse.move(x, y); p.wait_for_timeout(300)
    r["hover"] = p.evaluate(PROBE); snap(p, out, "local_3_hover")
    target = p.evaluate("() => HIST.vids.get(video.id).filter(c => c.kind !== 'fix')[1].t")
    p.mouse.click(x, y); p.wait_for_timeout(600)
    try: wait_done(p, "dg", 15000); r["click_analyzed"] = True
    except Exception as e: r["click_analyzed"] = str(e)[:120]
    r["clicked"] = {**p.evaluate(PROBE), "target": target, "neutral_at": p.evaluate("() => DGA.done.dg")}
    p.mouse.move(5, 5)
    # 4. ② に切り替える: 同じ動画なので同じ帯。② で再生しても同じ帯に貯まる
    p.evaluate("() => setTab('grade')"); p.wait_for_timeout(1500)
    if not p.evaluate("() => isLocal()"):  # ② が別の動画を持っている (新しいプロファイルの既定): ② でも同じファイルを開く
        p.set_input_files("#vfile", args.clip); p.wait_for_function("() => LP.ok && lv.readyState >= 2", timeout=15000); p.wait_for_timeout(800)
    r["grade_tab"] = p.evaluate(PROBE); snap(p, out, "local_4_grade_tab")
    p.evaluate("() => P().playVideo()"); p.wait_for_timeout(5000); p.evaluate("() => P().pauseVideo()")
    try: wait_done(p, "grade", 15000)
    except Exception: pass
    p.wait_for_timeout(400); r["grade_played"] = p.evaluate(PROBE); snap(p, out, "local_5_grade_played")
    p.evaluate("() => setTab('dg')"); p.wait_for_timeout(1000); r["back_dg"] = p.evaluate(PROBE)
    # 5. 読み直す (別の動画を読んでから戻る。同じファイルを選び直すのは頭出しだけで、読み直しにならない) → 消える
    p.evaluate("() => setTab('grade')"); p.fill("#url", "https://www.youtube.com/watch?v=JvvNQRHczp8"); p.evaluate("() => $('#urlForm').requestSubmit()"); p.wait_for_timeout(2500)
    p.evaluate("() => setTab('dg')"); p.fill("#url", "https://www.youtube.com/watch?v=JvvNQRHczp8"); p.evaluate("() => $('#urlForm').requestSubmit()"); p.wait_for_timeout(2500)
    r["other_video"] = p.evaluate(PROBE)
    p.set_input_files("#vfile", args.clip)
    p.wait_for_function("() => LP.ok && lv.readyState >= 2", timeout=15000); p.wait_for_timeout(800)
    r["reloaded"] = p.evaluate(PROBE); snap(p, out, "local_6_reloaded")


def yt(ctx, url, args, r):
    p = ctx.pages[0]; out = args.out
    p.goto(f"{url}/#v={args.yt}&tab=dg"); p.wait_for_timeout(5000)
    p.click("#capGo"); p.wait_for_function("() => !!capStream && playerOK", timeout=20000)
    for _ in range(3):
        try: p.wait_for_function("() => player.getPlayerState() === 1", timeout=6000); break
        except Exception: p.evaluate("() => player.playVideo()")
    p.wait_for_timeout(12000); r["played"] = p.evaluate(PROBE); snap(p, out, "yt_1_played")
    # 続けて再生 (自動の Chrome では、まだ読み込んでいない所へのシークで YouTube が止まることがあるので、飛ぶのは再生した範囲の中だけにする)
    p.wait_for_timeout(10000); r["played2"] = p.evaluate(PROBE)
    p.evaluate("() => P().pauseVideo()")
    try: wait_done(p, "dg", 20000); r["confirmed"] = True
    except Exception as e: r["confirmed"] = str(e)[:120]
    p.wait_for_timeout(400); r["paused"] = p.evaluate(PROBE)
    # 拡大: 3 番目のチップの所に載せる
    HOV = "() => ({ zc: +HIST.zc.toFixed(3), hov: HIST.hov && +HIST.hov.t.toFixed(3), ht: +HIST.ht.toFixed(2), zoom: !$('#histZoom').hidden, link: !$('#histLink').hidden })"
    target = p.evaluate("() => HIST.vids.get(video.id).filter(c => c.kind !== 'fix')[2].t")
    x, y = strip_xy(p, chip_frac(p, 2)); p.mouse.move(x - 30, y); p.mouse.move(x, y, steps=5); p.wait_for_timeout(300)
    r["zoom"] = {**p.evaluate(PROBE), **p.evaluate(HOV)}  # ここでは撮らない (撮るとき自動の Chrome がマウスを窓の外へ動かし、帯から出たことになる)
    # 元の帯 → 拡大の帯へ、真上に (少し右へずれながら) 動かす: 範囲 (zc) とホバー中のチップが変わらないこと
    zy = strip_xy(p, 0.5, zoom=True)[1]; path = []
    n = 12
    for k in range(1, n + 1):
        p.mouse.move(x + 3 * k / n, y + (zy - y) * k / n); path.append(p.evaluate(HOV))
    p.wait_for_timeout(300)
    r["zoom_hover"] = {**p.evaluate(PROBE), **p.evaluate(HOV), "path": path, "target": target}; snap(p, out, "yt_3_zoom_hover")
    aim, end = r["zoom"], r["zoom_hover"]
    r["aim_check"] = {"zc_same": all(q["zc"] == aim["zc"] for q in path), "ht_before": aim["ht"], "ht_in_zoom": end["ht"], "hov_in_zoom": end["hov"]}
    target = end["hov"]
    p.mouse.click(x + 3, zy); p.wait_for_timeout(800)
    try: wait_done(p, "dg", 20000); r["click_analyzed"] = True
    except Exception as e: r["click_analyzed"] = str(e)[:120]
    r["clicked"] = {**p.evaluate(PROBE), "target": target}
    snap(p, out, "yt_4_clicked")
    p.mouse.move(5, 5); p.wait_for_timeout(500)
    # Theater
    p.click("#big"); p.wait_for_timeout(800); snap(p, out, "yt_5_theater"); r["theater"] = p.evaluate(PROBE); p.click("#big")


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("url"); ap.add_argument("out")
    ap.add_argument("--clip", default="proto/media/clip.mp4"); ap.add_argument("--yt", default="ifHlbZCW2vM"); ap.add_argument("--only", default="local,yt")
    args = ap.parse_args(); os.makedirs(args.out, exist_ok=True); res = {}
    with sync_playwright() as pw:
        for kind in args.only.split(","):
            with tempfile.TemporaryDirectory() as prof:
                ctx = pw.chromium.launch_persistent_context(prof, executable_path=CHROME, headless=False, viewport={"width": 1280, "height": 860}, args=ARGS)
                p = ctx.pages[0]; p.set_viewport_size({"width": 1280, "height": 860})
                p.add_init_script("window.addEventListener('load', () => setTimeout(" + QUIET + ", 0))")
                errs = []; p.on("pageerror", lambda e: errs.append(str(e)[:200]))
                r = res[kind] = {}
                try: (local if kind == "local" else yt)(ctx, args.url, args, r)
                except Exception as e:
                    r["error"] = str(e)[:300]
                    try: snap(p, args.out, f"{kind}_error")
                    except Exception: pass
                r["pageerrors"] = errs
                ctx.close()
    json.dump(res, open(os.path.join(args.out, "hist_check.json"), "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    print("written", os.path.join(args.out, "hist_check.json"))


if __name__ == "__main__":
    main()
