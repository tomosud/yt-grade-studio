"""再生した区間の帯 (hist.js) の事前データを作る: 自分で作った動画について、カットごとのチップの色とサムネイルを前もって用意する。

    python tools/hist_build.py frames  --work WORK --video YTID=MP4=MANIFEST[=SERIES] ...
    python tools/hist_build.py chips   --work WORK [--port 8774]
    python tools/hist_build.py pack    --work WORK --out hist

frames: 動画を頭から読み、(1) カット表の境目で実際に絵が切り替わっているかを測り (WORK/check_<YTID>.json)、
        (2) ショットごとに解析のコマ 5 枚 (448x252、カットの 10/30/50/70/90% の位置) とサムネイル (112x63、50% の位置) を書き出す。
        MANIFEST はカット表の CSV (out_start / out_end 秒・key・src_start の列)。
        SERIES を付けると、MANIFEST の output 列が SERIES/ で始まる行を巻 (SERIES_volNN.mp4、MANIFEST と同じ所の SERIES/ の下) の順に
        つないだものとして読む (巻のコマ数で時刻をずらす)。SERIES 付きの動画どうしは、同じ key・src_start のカットを 1 つのショットとして共有する
        (同じショットの並べ替えの動画は、サムネイルとチップを 1 組だけ持つ)。
chips:  ツールそのもの (index.html) をヘッドレスの Chrome で開き、追従と同じ JS (dgMakeFrame → framesP → ntUI → ntWb → histCols) を
        各ショットのコマに掛けてチップの色を作る (WORK/chips.json)。① の設定は既定 (ML model・Tone 1・Color 1・Gray world 1・DE-GRADE AMOUNT 1)。
pack:   リポジトリに置く形にまとめる: OUT/shots.bin (ショットごとに 12 段 x RGB)、OUT/<YTID>.json (カットの開始コマとショット番号)、
        OUT/t/NNN.webp (サムネイルを 10x10 にまとめたもの)。
元の動画・カット表・WORK はリポジトリに入れない (場所は引数で渡す)。"""
import argparse, csv, json, os, re, subprocess, sys, time, pathlib, collections, threading
import numpy as np

FPS = 24
POS = (0.1, 0.3, 0.5, 0.7, 0.9)  # 解析のコマの位置 (カットの中の割合)
TW, TH = 112, 63  # サムネイルの大きさ (hist.js の HIST_TW と同じ幅)
AW, AH = 448, 252  # 解析のコマの大きさ (app.js の cropSample と同じ画素数)
SHEET = 10  # サムネイルのまとめ: 10x10 枚で 1 枚


def nb_frames(p):
    r = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=nb_frames', '-of', 'csv=p=0', str(p)], capture_output=True, text=True)
    return int(r.stdout.strip())


def read_cuts(spec):
    """YTID=MP4=MANIFEST[=SERIES] → (ytid, mp4, [(start_frame, end_frame, shot_key)])"""
    parts = spec.split('=')
    if len(parts) not in (3, 4): raise SystemExit('--video wants YTID=MP4=MANIFEST[=SERIES]: ' + spec)
    ytid, mp4, man = parts[:3]; series = parts[3] if len(parts) == 4 else ''
    rows = list(csv.DictReader(open(man, encoding='utf-8-sig')))
    fr = lambda s: int(round(float(s) * FPS))
    cuts = []
    if series:
        vols = collections.defaultdict(list)
        for r in rows:
            o = r.get('output', '')
            if o.startswith(series + '/'): vols[o].append(r)
        off = 0
        for o in sorted(vols, key=lambda s: int(re.search(r'vol(\d+)', s).group(1))):
            for r in sorted(vols[o], key=lambda r: float(r['out_start'])):
                cuts.append((off + fr(r['out_start']), off + fr(r['out_end']), 'S:%s@%.2f' % (r['key'], float(r['src_start']))))
            off += nb_frames(pathlib.Path(man).parent / o)
    else:
        for r in sorted(rows, key=lambda r: float(r['out_start'])):
            cuts.append((fr(r['out_start']), fr(r['out_end']), '%s:%s@%.2f' % (ytid, r['key'], float(r['src_start']))))
    for a, b in zip(cuts, cuts[1:]):
        if a[1] != b[0]: raise SystemExit(f'{ytid}: the cut table has a gap or overlap at frame {a[1]} / {b[0]}')
    return ytid, mp4, cuts


def frames_one(ytid, mp4, cuts, own, work, log):
    """動画を 1 回読む: 境目の確かめ (全部のカット) と、own のショットのコマの書き出し"""
    import av
    from PIL import Image
    want = {}  # コマ番号 → [(ショット番号, 何枚目 (-1 = サムネイル))]
    for i, (s, e, k) in enumerate(cuts):
        if k not in own: continue
        sid = own[k]
        for j, q in enumerate(POS): want.setdefault(min(e - 1, s + int(round((e - s) * q))), []).append((sid, j))
        want.setdefault(min(e - 1, s + (e - s) // 2), []).append((sid, -1))
    d = []; prev = None; first = None  # d[i] = コマ i と i+1 の差 (32x18 に縮めた絵の平均の差)
    c = av.open(mp4); st = c.streams.video[0]; st.thread_type = 'AUTO'
    t0 = time.time(); n = 0
    for f in c.decode(st):
        g = f.reformat(width=32, height=18, format='rgb24').to_ndarray().astype(np.int16)
        if prev is not None: d.append(float(np.abs(g - prev).mean()))
        else: first = float(g.mean())
        prev = g
        if n in want:
            im = Image.fromarray(f.reformat(width=AW, height=AH, format='rgb24', interpolation='AREA').to_ndarray())
            for sid, j in want[n]:
                if j < 0: im.resize((TW, TH), Image.LANCZOS).save(work / 'f' / f'{sid}_t.png')
                else: im.save(work / 'f' / f'{sid}_{j}.png')
        n += 1
        if n % 24000 == 0: log(f'{ytid}: {n} frames, {time.time() - t0:.0f}s')
    c.close()
    d = np.array(d)
    # 境目の確かめ: 表の境目 b (カット b の頭) の前後 ±6 コマで差が一番大きい所を探す。表どおりなら d[b-1] が一番大きい
    offs = collections.Counter(); weak = 0; far = []
    for s, e, k in cuts[1:]:
        lo, hi = max(0, s - 7), min(len(d), s + 6)
        w = d[lo:hi]
        if w.max() < 4: weak += 1; continue  # 似た絵が続く境目は測れない (数える)
        o = int(lo + w.argmax()) + 1 - s; offs[o] += 1
        if o: far.append((s, o, round(float(w.max()), 1)))
    res = {'frames': n, 'table_frames': cuts[-1][1], 'cuts': len(cuts), 'boundary_offset': dict(sorted(offs.items())), 'weak': weak, 'off_examples': far[:20],
           'first_frame_dark': first < 8}
    (work / f'check_{ytid}.json').write_text(json.dumps(res, indent=1))
    log(f'{ytid}: done {n} frames ({cuts[-1][1]} in the table), offsets {res["boundary_offset"]}, weak {weak}, {time.time() - t0:.0f}s')


def cmd_frames(a):
    work = pathlib.Path(a.work); (work / 'f').mkdir(parents=True, exist_ok=True)
    vids = [read_cuts(s) for s in a.video]
    shots = {}  # ショットの鍵 → 番号 (最初に出てくる動画の順)
    src = {}  # 番号 → そのコマを書き出す動画
    for ytid, mp4, cuts in vids:
        for s, e, k in cuts:
            if k not in shots: shots[k] = len(shots); src[shots[k]] = ytid
    idx = {ytid: [[s, shots[k]] for s, e, k in cuts] + [[cuts[-1][1], -1]] for ytid, mp4, cuts in vids}  # 最後はおわりのコマ
    (work / 'index.json').write_text(json.dumps({'shots': len(shots), 'videos': idx}))
    lk = threading.Lock(); logf = open(work / 'progress.txt', 'a', encoding='utf-8')
    def log(m):
        with lk: line = time.strftime('%H:%M:%S ') + m; print(line, flush=True); logf.write(line + '\n'); logf.flush()
    log(f'{len(shots)} shots over {len(vids)} videos')
    ts = []
    for ytid, mp4, cuts in vids:
        own = {k: shots[k] for s, e, k in cuts if src[shots[k]] == ytid}
        ts.append(threading.Thread(target=frames_one, args=(ytid, mp4, cuts, own, work, log)))
    for t in ts: t.start()
    for t in ts: t.join()


def cmd_chips(a):
    """ヘッドレスの Chrome でツールを開き、各ショットのチップの色を作る"""
    from playwright.sync_api import sync_playwright
    import http.server, functools, socketserver
    root = pathlib.Path(__file__).resolve().parent.parent; work = pathlib.Path(a.work)
    n = json.loads((work / 'index.json').read_text())['shots']
    class Q(http.server.SimpleHTTPRequestHandler):
        def translate_path(self, path):  # /_hb/<名前> は WORK/f/ から、ほかはリポジトリから
            if path.startswith('/_hb/'): return str(work / 'f' / path[5:].split('?')[0])
            return super().translate_path(path)
        def log_message(self, *x): pass
    H = functools.partial(Q, directory=str(root))
    srv = socketserver.ThreadingTCPServer(('127.0.0.1', a.port), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
    out = work / 'chips.json'; done = json.loads(out.read_text()) if out.exists() else {}
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(channel='chrome', headless=True); pg = b.new_page(viewport={'width': 1280, 'height': 860})
            pg.goto(f'http://127.0.0.1:{a.port}/#tab=dg'); pg.wait_for_function('typeof framesP === "function" && typeof histCols === "function"'); pg.wait_for_timeout(1500)
            # ① の設定を既定に (新しいプロファイルなので既定のはず。念のため確かめる)
            st = pg.evaluate("[$('#dgMethod').value, +$('#dgTone').value, +$('#dgColor').value, $('#dgWb').value, +$('#dgWbS').value, dgAmtK()]")
            if st != ['ml', 1, 1, 'gray', 1, 1]: raise SystemExit('the ① settings are not the defaults: %r' % st)
            pg.evaluate("""() => { window.__hb = async (sid) => {
              const fr = [];
              for (let j = 0; j < 5; j++) {
                let r; for (let k = 0; ; k++) { try { r = await fetch(`/_hb/${sid}_${j}.png`); break; } catch (e) { if (k >= 3) throw e; await new Promise(z => setTimeout(z, 500)); } } /* 取りこぼしは数回まで読み直す */ if (!r.ok) throw new Error(`frame ${sid}_${j}: ${r.status}`); const bl = await r.blob(); let bmp; try { bmp = await createImageBitmap(bl); } catch (e) { throw new Error(`frame ${sid}_${j}: ${bl.type} ${bl.size} bytes: ${e.message}`); }
                const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; c.getContext('2d', { willReadFrequently: true }).drawImage(bmp, 0, 0); c._full = true;
                fr.push(dgMakeFrame(c, true));
              }
              const use = fr.filter(f => f.mean >= 0.02), F = use.length ? use : fr; // 追従と同じく真っ黒なコマは使わない (全部黒ならそのまま)
              const col = fs => { const p = CL.cmcValidate(CL.cmcMean(fs.map(f => f.ml))); const nt = ntUI('ml', p, null); ntWb(nt, fs); return Array.from(histCols(nt)); };
              await framesP(fr, 'ml');
              return { mean: col(F), one: fr.map(f => col([f])) }; // mean: 5 枚の平均 (使う値)、one: 1 枚ずつ (比べる用)
            }; }""")  # 関数を返す式は Playwright がそのまま呼ぶので、代入は関数の中で行う
            t0 = time.time(); rng = range(*map(int, a.ids.split('-'))) if a.ids else range(n); todo = [i for i in rng if str(i) not in done]
            for k, i in enumerate(todo):
                done[str(i)] = pg.evaluate(f'__hb({int(i)})')
                if (k + 1) % 200 == 0 or k + 1 == len(todo):
                    out.write_text(json.dumps(done)); print(f'{len(done)}/{n} shots, {time.time() - t0:.0f}s', flush=True)
                    (work / 'progress.txt').open('a', encoding='utf-8').write(time.strftime('%H:%M:%S ') + f'chips {len(done)}/{n}\n')
            b.close()
    finally:
        srv.shutdown()


def cmd_pack(a):
    from PIL import Image
    work = pathlib.Path(a.work); out = pathlib.Path(a.out); (out / 't').mkdir(parents=True, exist_ok=True)
    ix = json.loads((work / 'index.json').read_text()); chips = json.loads((work / 'chips.json').read_text()); n = ix['shots']
    cols = bytearray()
    for i in range(n): cols += bytes(chips[str(i)]['mean'])
    (out / 'shots.bin').write_bytes(cols)
    per = SHEET * SHEET
    for s in range((n + per - 1) // per):
        im = Image.new('RGB', (SHEET * TW, SHEET * TH))
        for j in range(per):
            i = s * per + j
            if i >= n: break
            im.paste(Image.open(work / 'f' / f'{i}_t.png'), ((j % SHEET) * TW, (j // SHEET) * TH))
        im.save(out / 't' / f'{s:03d}.webp', quality=a.q, method=6)
    for ytid, cuts in ix['videos'].items():
        st = [c[0] for c in cuts]
        (out / f'{ytid}.json').write_text(json.dumps({'fps': FPS, 'dt': [st[0]] + [b - a for a, b in zip(st, st[1:])], 'shot': [c[1] for c in cuts[:-1]]}, separators=(',', ':')))
    meta = {'k': 12, 'shots': n, 'tw': TW, 'th': TH, 'sheet': SHEET}
    (out / 'shots.json').write_text(json.dumps(meta))
    tot = sum(f.stat().st_size for f in out.rglob('*') if f.is_file())
    print(f'packed {n} shots, {len(ix["videos"])} videos, {tot / 1e6:.2f} MB in {out}')


if __name__ == '__main__':
    ap = argparse.ArgumentParser(); sp = ap.add_subparsers(dest='cmd', required=True)
    f = sp.add_parser('frames'); f.add_argument('--work', required=True); f.add_argument('--video', action='append', required=True)
    c = sp.add_parser('chips'); c.add_argument('--work', required=True); c.add_argument('--port', type=int, default=8774); c.add_argument('--ids', default='', help='a-b: only these shots (a trial)')
    k = sp.add_parser('pack'); k.add_argument('--work', required=True); k.add_argument('--out', default='hist'); k.add_argument('--q', type=int, default=70)
    a = ap.parse_args(); {'frames': cmd_frames, 'chips': cmd_chips, 'pack': cmd_pack}[a.cmd](a)
