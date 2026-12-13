"""再生した区間の帯 (hist.js) を実際に動かして確かめる。結果は JSON と画面の画像で残す。

  python tests/hist_check.py <url> <out_dir> [--clip proto/media/clip.mp4] [--clip2 2本目の動画] [--yt ifHlbZCW2vM] [--yt2 JvvNQRHczp8] [--only local,yt,swap]
  (--clip2 は 1 本目と見分けやすい赤い動画: ffmpeg -i clip.mp4 -vf "hue=h=150:s=1.5,eq=brightness=0.1" clip2.mp4)

確かめること:
- 再生するとチップが貯まる (カットで 1 枚 + 同じ場面なら数秒ごと)。止めて確定すると、確定のチップ (fix) が足される
- チップのクリックでその時刻へ飛ぶ (一時停止中は止まったまま、そのコマで解析し直す)
- 長い動画では、帯に載せると拡大の帯が出て、そのクリックでも飛ぶ
- ① と ② が同じ動画なら同じ帯。動画を読み直すと消える
- 動画を替えると、そのタブの分が空になる (swap): ローカル 2 本・"Opened this session"・共有リンク・URL・YouTube 2 本・Recent・同じ動画の読み直し・再読み込み。
  タブの切り替えでは消えず、戻ればそのタブの帯が戻る。止めた直後 (解析の途中) に替えても前の動画の確定の印が入らない
- 追従の 1 回あたりの時間に上乗せが無いか (チップを足す・帯を描く時間)
- pre: 事前の帯がある動画 (--yt2) は、読み込んだだけで帯が全長ぶん埋まり、再生しても追従のチップが足されず事前のチップが変わらない。
  一時停止の確定 (fix) は別の 1 枚として足される。ほかの場面は事前の帯を切って (HIST_NO_PRE) 再生で貯める側を確かめる"""
import argparse, json, os, sys, tempfile
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from pause_regress import CHROME, ARGS, QUIET, wait_done  # noqa: E402

PROBE = """() => { const h = video ? (HIST.vids.get(video.id) || []) : [], med = x => x.length ? [...x].sort((p, q) => p - q)[x.length >> 1] : null;
  return { keys: [...HIST.vids.keys()].map(k => k.slice(0, 24) + ':' + HIST.vids.get(k).length), t: +P().getCurrentTime().toFixed(2), ps: P().getPlayerState(), tab: curTab(), vid: video && video.id, dur: histDur(), n: h.length,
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


# n: 今の動画のチップ、old: 替える前からあったチップ (seq が替える前の HIST.seq 以下)、stray: どのタブも指していない動画の分 (いつも 0)、
# held: 動画 id → チップの数、red: チップのサムネイルの赤み (R - G の平均。2 本目のローカル動画は赤い)
EMPTY = """async s0 => { const h = video ? (HIST.vids.get(video.id) || []) : [], red = [], tabs = new Set(['dg', 'grade'].map(k => tabVid[k] && tabVid[k].id));
  for (const c of h) { if (!c.thumb) continue; const b = await createImageBitmap(c.thumb), cv = new OffscreenCanvas(16, 9), x = cv.getContext('2d'); x.drawImage(b, 0, 0, 16, 9); const d = x.getImageData(0, 0, 16, 9).data; let r = 0; for (let i = 0; i < d.length; i += 4) r += d[i] - d[i + 1]; red.push(Math.round(r / 144)); }
  return { n: h.length, old: h.filter(c => c.seq <= s0).length, stray: [...HIST.vids.keys()].filter(k => !tabs.has(k)).length, held: Object.fromEntries([...HIST.vids].map(([k, v]) => [k.slice(0, 18), v.length])),
    red, kinds: h.map(c => c.kind[0] + c.t.toFixed(1)), tab: curTab(), vid: video && video.id.slice(0, 24), tip: !$('#histTip').hidden }; }"""


def swap(ctx, url, args, r):
    """動画を替えたら、そのタブの分の帯が空になる。タブの切り替えでは消えず、戻ればそのタブの動画の分が戻る。持つのは ① と ② の動画の分だけ"""
    p = ctx.pages[0]; out = args.out; ok = r["ok"] = {}; st = {"s0": 0}
    def mark(): st["s0"] = p.evaluate("() => HIST.seq")  # 替える直前の通し番号
    def redok(e, red): return red is None or all((v > 15) == red for v in e["red"])
    def check(name, play=0, red=None, old=0, extra=None):  # old: 替える前からあったチップの数の期待 (None = 見ない)。red: True = 今の動画は赤い 2 本目
        p.wait_for_timeout(1200); e = p.evaluate(EMPTY, st["s0"]); r[name] = e
        ok[name] = e["stray"] == 0 and (old is None or e["old"] == old) and redok(e, red) and (extra is None or extra(e))
        if play:
            p.evaluate("() => P().playVideo()"); p.wait_for_timeout(play); p.evaluate("() => P().pauseVideo()"); p.wait_for_timeout(800)
            e = r[name + "_played"] = p.evaluate(EMPTY, st["s0"]); ok[name + "_played"] = e["stray"] == 0 and redok(e, red)
        return e
    def open_file(f):
        mark(); p.set_input_files("#vfile", f); p.wait_for_function("() => LP.ok && lv.readyState >= 2", timeout=15000)
    def load_url(v):
        mark(); p.fill("#url", f"https://www.youtube.com/watch?v={v}"); p.evaluate("() => $('#urlForm').requestSubmit()")
    p.goto(f"{url}/#tab=dg"); p.wait_for_timeout(2500)
    open_file(args.clip); p.evaluate("() => P().playVideo()"); p.wait_for_timeout(6000); r["A"] = p.evaluate(EMPTY, 0)
    open_file(args.clip2); check("local_B", 5000, True); snap(p, out, "swap_1_localB")                     # ① で別のファイル
    mark(); p.evaluate("() => { const it = IMGS.find(q => q.vid && q.id !== video.id); openLocal(it.file, it.handle); }"); check("opened_A", 4000, False)  # Opened this session
    p.evaluate("() => P().pauseVideo()"); p.wait_for_timeout(150); open_file(args.clip2); check("paused_then_B", 0, True)  # 止めた直後 (解析の途中) に替える
    p.evaluate("() => P().playVideo()"); p.wait_for_timeout(5000); p.evaluate("() => P().pauseVideo()"); p.wait_for_timeout(1500)
    nb = p.evaluate(EMPTY, 0)["n"]; r["dg_B_n"] = nb
    mark(); p.evaluate("() => setTab('grade')"); p.wait_for_timeout(1500)
    check("tab_grade", 0, None, None, lambda e: not p.evaluate("() => isLocal()") and max([v for k, v in e["held"].items() if k.startswith("file:clip2")] or [0]) == nb); snap(p, out, "swap_2_grade")  # 別の動画のタブ: ① の分は持ったまま
    mark(); p.evaluate("() => setTab('dg')"); check("tab_back_dg", 0, True, None, lambda e: e["n"] == nb)    # ① に戻る: ① の帯が戻る
    p.evaluate("() => setTab('grade')"); p.wait_for_timeout(1500)
    load_url(args.yt2); check("grade_load", 0, None, 0, lambda e: max([v for k, v in e["held"].items() if k.startswith("file:clip2")] or [0]) == nb)  # ② で入れ替え: ① の分は残る
    open_file(args.clip2); check("grade_same_as_dg", 0, True, None, lambda e: e["n"] == nb)                # ② で ① と同じ動画: 共有
    p.evaluate("() => setTab('dg')"); p.wait_for_timeout(1500)
    mark(); p.evaluate(f"() => {{ location.hash = '#v={args.yt2}&tab=dg'; }}"); check("hash_link", 0, None, 0, lambda e: max([v for k, v in e["held"].items() if k.startswith("file:clip2")] or [0]) == nb); snap(p, out, "swap_3_hash")  # 共有リンク (② はまだ 2 本目)
    load_url(args.yt); check("url_load")                                                                      # URL を入れて Load
    p.click("#capGo"); p.wait_for_function("() => !!capStream && playerOK", timeout=20000)
    for _ in range(3):
        try: p.wait_for_function("() => player.getPlayerState() === 1", timeout=6000); break
        except Exception: p.evaluate("() => player.playVideo()")
    p.wait_for_timeout(9000); r["ytA"] = p.evaluate(EMPTY, 0); snap(p, out, "swap_4_ytA")
    load_url(args.yt2); check("yt_B", 6000); snap(p, out, "swap_5_ytB")                                     # YouTube → YouTube
    p.evaluate("() => P().pauseVideo()"); p.wait_for_timeout(150)
    p.evaluate("() => recentShow(true)"); p.wait_for_timeout(300)
    mark(); p.click("#recentPop .rrow:not(.cur) >> nth=0"); check("recent")                                 # Recent / 固定の欄 (止めた直後)
    load_url(p.evaluate("() => video.id")); check("same_reload")                                             # 同じ動画を Load し直す
    p.reload(); p.wait_for_timeout(5000); st["s0"] = 0; check("reload"); snap(p, out, "swap_6_reload")


PRE = """() => { const h = histList(video.id); return { pre: !!h.pre, n: h.length, kinds: h.reduce((o, c) => (o[c.kind] = (o[c.kind] || 0) + 1, o), {}), end: h.length ? +h[h.length - 1].e.toFixed(2) : 0, dur: histDur(),
  sig: h.filter(c => c.kind === 'pre').map(c => c.t.toFixed(3) + ':' + Array.from(c.cols).join(',')).join('|').length, steps: LIVE.stats.steps }; }"""


def pre(ctx, url, args, r):
    p = ctx.pages[0]
    p.goto(f"{url}/#v={args.yt2}&tab=dg"); p.wait_for_timeout(5000)
    p.click("#capGo"); p.wait_for_function("() => !!capStream && playerOK", timeout=20000)
    p.wait_for_function("() => histList(video.id).pre", timeout=20000); a = r["loaded"] = p.evaluate(PRE)
    p.evaluate("() => { P().mute(); P().seekTo(20, true); P().playVideo(); }"); p.wait_for_timeout(15000); b = r["played"] = p.evaluate(PRE)
    p.evaluate("() => { P().pauseVideo(); P().seekTo(40.5, true); }"); p.wait_for_timeout(3000); p.evaluate("() => $('#dgAnalyze').click()"); p.wait_for_timeout(5000)
    c = r["paused"] = p.evaluate(PRE); snap(p, args.out, "pre_1")
    r["ok"] = bool(a["pre"] and a["n"] > 0 and abs(a["end"] - a["dur"]) < 1.5 and b["steps"] > 0 and b["n"] == a["n"] and b["sig"] == a["sig"]
                   and c["kinds"].get("fix") == 1 and c["kinds"].get("pre") == a["n"] and c["sig"] == a["sig"])


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("url"); ap.add_argument("out")
    ap.add_argument("--clip", default="proto/media/clip.mp4"); ap.add_argument("--yt", default="ifHlbZCW2vM"); ap.add_argument("--clip2", default=""); ap.add_argument("--yt2", default="JvvNQRHczp8"); ap.add_argument("--only", default="local,yt,swap,pre")
    args = ap.parse_args(); os.makedirs(args.out, exist_ok=True); res = {}
    with sync_playwright() as pw:
        for kind in args.only.split(","):
            with tempfile.TemporaryDirectory() as prof:
                ctx = pw.chromium.launch_persistent_context(prof, executable_path=CHROME, headless=False, viewport={"width": 1280, "height": 860}, args=ARGS)
                p = ctx.pages[0]; p.set_viewport_size({"width": 1280, "height": 860})
                p.add_init_script("window.addEventListener('load', () => setTimeout(" + QUIET + ", 0))")
                if kind != "pre": p.add_init_script("window.HIST_NO_PRE = true")  # 事前の帯を切って、再生で貯める側を確かめる
                errs = []; p.on("pageerror", lambda e: errs.append(str(e)[:200]))
                r = res[kind] = {}
                try: {"local": local, "yt": yt, "swap": swap, "pre": pre}[kind](ctx, args.url, args, r)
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
