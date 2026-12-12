"""再生中の追従 (live.js) を実際に動かして確かめる。結果は JSON と画面の画像で残す。

  python tests/live_check.py <url> <out_dir> [--clip proto/media/clip.mp4] [--yt JvvNQRHczp8] [--only local,yt]

確かめること (場面ごと):
- 再生中に仮の値が出て、推定が回る (回数・1 回の時間・間隔・カットの検出)。YouTube は共有の切り出しが Element Capture になる
- 再生中に state (保存・URL に入る値)・Undo の履歴・既定から動いた印・「効いていない」の知らせが変わらない
- 止めると今の経路で確定し、仮の値が消える。切り出しが今の形 (crop) に戻る
- Split・スコープ・Bypass・タブの切り替え・Keep・Send の後も追従と確定が崩れない
自動の Chrome では YouTube が 30 秒ほどで止まることがあるので、YouTube の場面は短くしている。"""
import argparse, json, os, sys, tempfile
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from pause_regress import CHROME, ARGS, QUIET, wait_done  # noqa: E402

PROBE = """() => ({
  t: +P().getCurrentTime().toFixed(2), ps: P().getPlayerState(), tab: curTab(), mode: CAP.mode, elemOK: CAP.elemOK,
  shown: !!liveNp(), steps: LIVE.stats.steps, cuts: LIVE.stats.cuts, period: LIVE.period, err: LIVE.err,
  ms: LIVE.stats.ms.slice(-20), st: [...document.querySelectorAll('.liveSt')].map(e => e.textContent),
  hint: $('#playHint').hidden ? '' : $('#playHint').textContent,
  real: JSON.stringify(realState()).length, realKey: (s => { let x = 0; for (let i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) >>> 0; return x; })(JSON.stringify(realState())),
  undo: H.u.length, chg: document.querySelectorAll('.chg').length, none: [$('#dgNone').hidden, $('#grNone').hidden].join(','),
  hash: location.hash.length, filterLen: filters[flip].innerHTML.length,
  view: LIVE.view, tagShown: !!document.querySelector('.liveTag') && getComputedStyle(document.querySelector('.liveTag')).display !== 'none',
  vms: LIVE.stats.view.slice(-10), dgStatus: $('#dgStatus').textContent.slice(0, 80), lutKey: (c => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let x = 0; for (let i = 0; i < d.length; i += 97) x = (x * 31 + d[i]) >>> 0; return x; })($(curTab() === 'dg' ? '#lutLook' : '#grAfter')),
  fs: !!document.fullscreenElement, frameAge: Math.round(performance.now() - CAP.frameAt), pinned: !!PIN.it, ue: JSON.stringify(state.ue) !== JSON.stringify(UEG.DEF())
})"""


def snap(p, out, name):
    p.screenshot(path=os.path.join(out, name + ".png"))


def start(p, url, kind, tab, clip, yt):
    if kind == "local":
        p.goto(f"{url}/#tab={tab}"); p.wait_for_timeout(2500)
        p.set_input_files("#vfile", clip)
        p.wait_for_function("() => LP.ok && lv.readyState >= 2", timeout=15000)
        p.evaluate("() => P().playVideo()")
    else:
        p.goto(f"{url}/#v={yt}&tab={tab}"); p.wait_for_timeout(5000)
        p.click("#capGo"); p.wait_for_function("() => !!capStream && playerOK", timeout=20000)
        for _ in range(3):
            try: p.wait_for_function("() => player.getPlayerState() === 1", timeout=6000); break
            except Exception: p.evaluate("() => player.playVideo()")


def watch(p, ms, every=500):
    rows = []
    for _ in range(ms // every):
        p.wait_for_timeout(every); rows.append(p.evaluate(PROBE))
    return rows


def scenario(ctx, url, kind, tab, args):
    p = ctx.pages[0]; p.set_viewport_size({"width": 1280, "height": 860})
    p.add_init_script("window.addEventListener('load', () => setTimeout(" + QUIET + ", 0))")
    r, out, tag = {}, args.out, f"{kind}_{tab}"
    start(p, url, kind, tab, args.clip, args.yt)
    # 1. 再生中: 仮の値が出る。保存・履歴・印は変わらない
    r["play"] = watch(p, 6000 if kind == "local" else 5000)
    snap(p, out, f"{tag}_1_playing")
    # 2. 止める: 確定するまで仮の値を出し、確定したら消える
    p.evaluate("() => P().pauseVideo()")
    r["pause_0"] = p.evaluate(PROBE)
    try: wait_done(p, tab, 15000); r["confirmed"] = True
    except Exception as e: r["confirmed"] = str(e)[:120]
    p.wait_for_timeout(300); r["paused"] = p.evaluate(PROBE)
    snap(p, out, f"{tag}_2_paused")
    # 3. スコープを付けて再生 (Split は常にオン)
    if kind == "yt": p.evaluate("() => { $('#scopeMode').value = 'parade'; }")
    p.evaluate("() => P().playVideo()")
    r["split_play"] = watch(p, 3000)
    snap(p, out, f"{tag}_3_split_playing")
    # 4. Bypass の間は追従しない (仮の値を出さない)
    p.evaluate("() => setBypass(true)"); r["bypass"] = watch(p, 1000); p.evaluate("() => setBypass(false)")
    r["after_bypass"] = watch(p, 1500)
    # 5. タブを切り替える: 仮の値は前のタブの分を出さない
    other = "grade" if tab == "dg" else "dg"
    p.evaluate(f"() => setTab('{other}')"); r["switched"] = watch(p, 2500)
    snap(p, out, f"{tag}_4_switched_{other}")
    p.evaluate(f"() => setTab('{tab}')"); p.wait_for_timeout(500)
    # 6. 止めて確定 → Keep (Grade タブ) → 再生 → Keep / Undo の履歴が再生で増えない
    p.evaluate("() => P().pauseVideo()")
    try: wait_done(p, tab, 15000)
    except Exception: pass
    if tab == "grade":
        u0 = p.evaluate("() => keeps.length")
        p.evaluate("() => addKeep()"); p.wait_for_timeout(2500)
        r["keep_added"] = p.evaluate("() => keeps.length") - u0
    r["before_replay"] = p.evaluate(PROBE)
    p.evaluate("() => P().playVideo()"); r["replay"] = watch(p, 2500)
    p.evaluate("() => P().pauseVideo()")
    try: wait_done(p, tab, 15000)
    except Exception: pass
    p.wait_for_timeout(300); r["end"] = p.evaluate(PROBE)
    snap(p, out, f"{tag}_5_end")
    if tab == "dg":
        # 7. 全画面 (動画の枠を全画面に): 追従が続くか (YouTube は Element Capture のコマが届き続けるか)
        p.click("#fs"); p.wait_for_timeout(1000); p.evaluate("() => P().playVideo()")
        r["fullscreen"] = watch(p, 3000); snap(p, out, f"{tag}_6_fullscreen")
        p.evaluate("() => document.exitFullscreen().catch(() => {})"); p.wait_for_timeout(800)
        # 8. 参照画像の固定中は追従しない
        p.evaluate("() => pinRef(REFS.items[0])"); p.wait_for_timeout(300); p.evaluate("() => P().playVideo()")
        r["pinned"] = watch(p, 1500)
        p.evaluate("() => pinRef(null)"); p.wait_for_timeout(300)
        p.evaluate("() => P().pauseVideo()")
        try: wait_done(p, tab, 15000)
        except Exception: pass
        # 9. Send (① → ②): 確定の値から送る。② で再生すると追従する
        p.click("#dgToGrade"); p.wait_for_timeout(4000)
        r["sent"] = p.evaluate(PROBE)
        p.evaluate("() => P().playVideo()"); r["sent_play"] = watch(p, 2500); snap(p, out, f"{tag}_7_sent_playing")
        p.evaluate("() => P().pauseVideo()")
    if tab == "grade":
        # 10. De-grade first をオフ: 追従せず、帯に理由を出す。オンに戻すと追従する
        p.evaluate("() => { if (state.dgFirst) $('#grAutoBtn').click(); P().playVideo(); }")
        r["dgfirst_off"] = watch(p, 2000); snap(p, out, f"{tag}_8_dgfirst_off")
        p.evaluate("() => { if (!state.dgFirst) $('#grAutoBtn').click(); }")
        r["dgfirst_on"] = watch(p, 2500)
        p.evaluate("() => P().pauseVideo()")
    # 負荷: 再生しながら 10 秒、推定 (読み取り〜フィルタ) と欄の描き直しにかかった時間の合計を、メインスレッドの割合で
    p.evaluate("() => P().playVideo()"); p.wait_for_timeout(1500)
    r["load"] = p.evaluate("""async () => {
      const s0 = LIVE.stats.steps, a = LIVE.stats.ms.length, b = LIVE.stats.view.length, t0 = performance.now();
      let lt = 0; const po = new PerformanceObserver(l => { for (const e of l.getEntries()) lt += e.duration; }); try { po.observe({ type: 'longtask', buffered: false }); } catch (e) {}
      await new Promise(r => setTimeout(r, 10000)); po.disconnect();
      const el = performance.now() - t0, ms = LIVE.stats.ms.slice(a), vw = LIVE.stats.view.slice(b), sum = x => x.reduce((p, q) => p + q, 0), med = x => x.length ? [...x].sort((p, q) => p - q)[x.length >> 1] : null;
      return { steps: LIVE.stats.steps - s0, stepMed: med(ms), viewN: vw.length, viewMed: med(vw), busyPct: +((sum(ms) + sum(vw)) / el * 100).toFixed(1), longTaskMs: Math.round(lt), period: LIVE.period };
    }""")
    p.evaluate("() => P().pauseVideo()")
    return r


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("url"); ap.add_argument("out")
    ap.add_argument("--clip", default="proto/media/clip.mp4"); ap.add_argument("--yt", default="JvvNQRHczp8"); ap.add_argument("--only", default="local,yt")
    args = ap.parse_args(); os.makedirs(args.out, exist_ok=True)
    res = {}
    with sync_playwright() as pw:
        for kind in args.only.split(","):
            for tab in ("dg", "grade"):
                with tempfile.TemporaryDirectory() as prof:
                    ctx = pw.chromium.launch_persistent_context(prof, executable_path=CHROME, headless=False, viewport={"width": 1280, "height": 860}, args=ARGS)
                    try: res[f"{kind}:{tab}"] = scenario(ctx, args.url, kind, tab, args)
                    except Exception as e:
                        res[f"{kind}:{tab}"] = {"error": str(e)[:300]}
                        try: snap(ctx.pages[0], args.out, f"{kind}_{tab}_error")
                        except Exception: pass
                    ctx.close()
    json.dump(res, open(os.path.join(args.out, "live_check.json"), "w"), indent=1)
    print("written", os.path.join(args.out, "live_check.json"))


if __name__ == "__main__":
    main()
