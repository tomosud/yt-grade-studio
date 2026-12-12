"""スコープが処理後の絵を測っているかを確かめる (Split は常にオン)。

  python tests/scope_check.py <url> <out_dir> [--clip proto/media/clip.mp4] [--yt JvvNQRHczp8]

場面ごとに (YouTube ① / ② / ローカル ①) 止めたコマで:
  - 測り方 (CAP.mode と、スコープの下の説明文)
  - 元の絵 + 計算で掛けた処理 (スコープの今の測り方) と、画面を写したものの処理後の側 (画面のフィルタ) の差。処理後の側の画素だけで比べる
  - 退避の経路 (Element Capture を使えないことにする): 処理後の側だけを測る説明と、Split が端に寄ったときの知らせ
"""
import argparse, json, os, sys, tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pause_regress import CHROME, ARGS, QUIET, wait_done  # noqa: E402
from live_check import start  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

# 処理後の絵 (今の測り方) と、画面を写した処理後の側を同じ枠・同じ大きさで読み比べる
COMPARE = """async () => {
  const sw = smp.width, sh = smp.height, c = document.createElement('canvas'); c.width = sw; c.height = sh;
  const g = c.getContext('2d', { willReadFrequently: true }), read = S => { g.clearRect(0, 0, sw, sh); g.drawImage(S, 0, 0, S.videoWidth || S.width, S.videoHeight || S.height, 0, 0, sw, sh); return g.getImageData(0, 0, sw, sh).data; };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const kind = isLocal() ? 'local' : CAP.mode;
  if (!isLocal()) await capFresh(3000); const fresh = isLocal() || CAP.frameAt > CAP.at, age = Math.round(performance.now() - CAP.at); // 切り出しを戻した後のコマか (スコープは届くまで描かない)
  const B = read(isLocal() ? scopeLocal() : capVideo); scopeGrade(B); // 今の測り方: 元の絵 + 処理
  CAP.hold++; await capSetMode('crop'); await capFresh(); await wait(600); // 画面 (フィルタごと) を写す
  const A = read(capVideo); const kept = scopeMaskSplit(A, sw, sh, 0, 0, 1, 1); CAP.hold--;
  let s = 0, mx = 0, n = 0; const mA = [0, 0, 0], mB = [0, 0, 0];
  for (let i = 0; i < A.length; i += 4) { if (!A[i + 3]) continue; n++; for (let k = 0; k < 3; k++) { const d = Math.abs(A[i + k] - B[i + k]); s += d; mx = Math.max(mx, d); mA[k] += A[i + k]; mB[k] += B[i + k]; } }
  return { kind, fresh, sinceSwitchMs: age, kept: +kept.toFixed(3), meanAbs: +(s / Math.max(1, n * 3)).toFixed(2), max: mx, meanScreen: mA.map(v => +(v / n).toFixed(1)), meanComputed: mB.map(v => +(v / n).toFixed(1)) };
}"""
STATE = "() => ({ mode: CAP.mode, elemOK: CAP.elemOK, hint: $('#scopeHint').textContent, area: $('#scopeArea').textContent })"


def scenario(pw, url, kind, tab, args, out):
    prof = tempfile.mkdtemp()
    ctx = pw.chromium.launch_persistent_context(prof, executable_path=CHROME, headless=False, viewport={"width": 1280, "height": 860}, args=ARGS)
    p = ctx.pages[0]
    p.add_init_script("window.addEventListener('load', () => setTimeout(" + QUIET + ", 0))")
    tag, r = f"{kind}_{tab}", {}
    try:
        start(p, url, kind, tab, args.clip, args.yt)
        if kind == "local":
            p.click("#scopeBtn"); p.wait_for_function("() => !!capVideo && capVideo.readyState >= 2", timeout=15000)
        p.evaluate("() => { $('#scopeMode').value = 'parade'; }")
        p.wait_for_timeout(3000)
        p.evaluate("() => P().pauseVideo()"); wait_done(p, tab, 20000)
        if tab == "grade": p.evaluate("() => { state.ue.g.sat = [1, 1, 1, 1.4]; state.ue.s.gain = [0.85, 0.95, 1.15, 1]; update(); }")
        p.wait_for_timeout(1500)
        r["paused"] = p.evaluate(STATE)
        p.screenshot(path=os.path.join(out, tag + "_1_paused.png"))
        r["compare"] = p.evaluate(COMPARE)
        p.wait_for_timeout(1500); r["after_compare"] = p.evaluate(STATE)
        if kind == "yt":  # 退避の経路: Element Capture を使えないことにする
            p.evaluate("() => { CAP.elemOK = false; capSetMode('crop'); }"); p.wait_for_timeout(1500)
            r["fallback"] = p.evaluate(STATE)
            p.screenshot(path=os.path.join(out, tag + "_2_fallback.png"))
            p.evaluate("() => { splitPos = 0.97; update(); }"); p.wait_for_timeout(1000)
            r["fallback_narrow"] = p.evaluate(STATE)
            p.screenshot(path=os.path.join(out, tag + "_3_fallback_narrow.png"))
    except Exception as e:
        r["error"] = str(e)[:300]
        p.screenshot(path=os.path.join(out, tag + "_error.png"))
    ctx.close()
    return r


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("url"); ap.add_argument("out")
    ap.add_argument("--clip", default=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "proto", "media", "clip.mp4"))
    ap.add_argument("--yt", default="JvvNQRHczp8")
    args = ap.parse_args(); os.makedirs(args.out, exist_ok=True)
    res = {}
    with sync_playwright() as pw:
        for kind, tab in (("yt", "dg"), ("yt", "grade"), ("local", "dg")):
            res[f"{kind}_{tab}"] = scenario(pw, args.url, kind, tab, args, args.out)
    json.dump(res, open(os.path.join(args.out, "scope_check.json"), "w"), indent=1)
    print(json.dumps(res, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    main()
