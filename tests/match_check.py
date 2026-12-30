"""Look Match (match.html) を実際のブラウザーで動かす試験。playwright と Chrome が要る。
    python tests/match_check.py [ui|yt|film|film2|list|scene|local|size] [画面を保存するフォルダー]
ui = 操作と書き出し、yt = YouTube をタブの共有で読む (ネットが要る)、film・film2 = 前に作った固定の動画を B で再生 (同じくネット)、list = 「動画を選ぶ ▾」の一覧、scene・local = 場面ごとの LUT (YouTube・手元の映像。local は ffmpeg が要る)、size = 画面の大きさごとの収まり"""
import sys, io, json, pathlib, http.server, threading, functools, base64
from playwright.sync_api import sync_playwright
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', line_buffering=True)
ROOT = pathlib.Path(__file__).resolve().parent.parent; WHAT = sys.argv[1] if len(sys.argv) > 1 else 'ui'; OUT = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else None
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
class S(http.server.ThreadingHTTPServer): request_queue_size = 128
srv = S(('127.0.0.1', 0), functools.partial(H, directory=str(ROOT))); threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_port}/match.html'; bad = []
def ok(name, c, more=''): print(('OK  ' if c else 'NG  ') + name, more); c or bad.append(name)
def shot(pg, n): OUT and pg.screenshot(path=str(OUT / f'{n}.png'))
def start(pg, url=URL):
    pg.on('pageerror', lambda e: ok('page error', False, str(e))); pg.on('console', lambda m: print('    console', m.type, m.text[:200]) if m.type == 'error' else None)
    pg.goto(url); pg.wait_for_function('window.__lm && __lm.s.P', timeout=60000); idle(pg)
idle = lambda pg: pg.evaluate('__lm.idle()')
# 画面の色は GPU の補間の細かさ (1/256) で、急な所では 3/255 ほどずれる
def ui(pw):
    b = pw.chromium.launch(channel='chrome', headless=True); cx = b.new_context(viewport={'width': 1760, 'height': 960}, accept_downloads=True, permissions=['clipboard-read', 'clipboard-write']); pg = cx.new_page(); start(pg); shot(pg, 'start')
    L = lambda: pg.evaluate('Array.from(__lm.s.L)'); D = lambda a, c: max(abs(x - y) for x, y in zip(a, c)); l0 = L()
    # ホイール⇄LUT: 押すと 2 回ずつ入れ替わり、押し続けても自分で元の表示に戻る
    side = lambda: pg.evaluate('[__lm.s.V.split, ...__lm.s.V.side]'); s0 = side(); pg.locator('#blk').focus(); pg.keyboard.down('Enter'); seen = [side()[1]]; shot(pg, 'blinkW')
    for i in range(52):
        if i % 4 == 0: pg.keyboard.down('Enter')   # 押しっぱなし (自動の繰り返し)
        pg.wait_for_timeout(90); v = side()[1]; v != seen[-1] and seen.append(v); i == 14 and shot(pg, 'blinkL')
    pg.keyboard.up('Enter'); ok('ホイール版と LUT 版が 2 回ずつ', seen == [2, 1, 2, 1, 0], str(seen)); ok('自動で元の表示に戻る', side() == s0 and pg.locator('#cmp').is_hidden())
    pg.click('#blk'); pg.wait_for_timeout(200); pg.click('#blk'); ok('途中で押すとすぐ戻る', side() == s0); pg.click('#blk'); pg.click('#mode [data-m=gap]'); ok('途中で比べ方を替えられる', side() == [False, 3, 3] and pg.locator('#cmp').is_hidden()); pg.click('#mode [data-m=split]')
    # カーブ: 点を足して引く → 絵が変わる → 元に戻す → やり直す
    r = pg.locator('#curve').bounding_box(); pg.mouse.move(r['x'] + r['width'] * .5, r['y'] + r['height'] * .5); pg.mouse.down(); pg.mouse.move(r['x'] + r['width'] * .5, r['y'] + r['height'] * .3, steps=6); pg.mouse.up(); idle(pg); l1 = L(); ok('カーブで LUT が変わる', D(l0, l1) > .1, f'{D(l0, l1):.3f}'); shot(pg, 'curve')
    pg.keyboard.press('Control+z'); idle(pg); ok('元に戻すで元の LUT', D(l0, L()) < 1e-6); pg.keyboard.press('Control+Shift+z'); idle(pg); ok('やり直しで戻る', D(l1, L()) < 1e-6)
    pg.mouse.click(r['x'] + r['width'] * .5, r['y'] + r['height'] * .3, button='right'); idle(pg); ok('右クリックで点が消える', D(l0, L()) < 1e-6)
    pg.select_option('#cSh', '0'); idle(pg); ok('形の一覧で変わる', D(l0, L()) > .02)
    # ホイール: 動かすと UE の値と LUT の両方に入る。強さを変えても残る
    pg.click('[data-t=wh]'); p0 = pg.evaluate('__lm.s.P'); l2 = L(); w = pg.locator('.w1 canvas').nth(3).bounding_box(); x, y = w['x'] + w['width'] / 2, w['y'] + w['height'] / 2; pg.mouse.move(x, y); pg.mouse.down(); pg.mouse.move(x + 25, y - 10, steps=5); pg.mouse.up(); idle(pg)
    t = pg.evaluate('__lm.s.W'); ok('ホイールで UE の値と LUT が変わる', len(t) and pg.evaluate('__lm.s.P') != p0 and D(l2, L()) > .01, json.dumps(t)); shot(pg, 'wheel')
    k = pg.locator('#knobs input').nth(1); k.focus(); pg.keyboard.press('ArrowLeft'); idle(pg); ok('強さを変えてもホイールの分は残る', pg.evaluate('__lm.s.W') == t)
    # Keep → 初期値 → Keep を押すと戻る。読み込み直しても続きから
    l3 = L(); pg.click('#keep'); pg.wait_for_selector('.kp'); pg.click('#reset'); pg.click('#cRe'); pg.click('#wRe'); idle(pg); ok('初期値に戻る', D(l0, L()) < 1e-5, f'{D(l0, L()):.6f}'); pg.click('.kp'); idle(pg); ok('Keep を押すと戻る', D(l3, L()) < 1e-3, f'{D(l3, L()):.5f}')
    pg.wait_for_timeout(600); pg.reload(); pg.wait_for_function('window.__lm && __lm.s.P', timeout=60000); idle(pg); ok('読み込み直しても続きから', D(l3, L()) < 1e-3 and pg.locator('.kp').count() == 1); shot(pg, 'reload')
    # 書き出し: .cube と UE 用 PNG が、画面の LUT と同じ
    def dl(sel, more=False):
        if more: pg.click('#more')
        with pg.expect_download() as d: pg.click(sel)
        return d.value.suggested_filename, pathlib.Path(d.value.path()).read_bytes()
    n, c = dl('#xCube'); v = [float(q) for ln in c.decode().splitlines() if ln[:1] in '0123456789-' and ln for q in ln.split()]; ok('.cube = 画面の LUT', len(v) == 33**3 * 3 and D(v, L()) < 2e-5, n)
    n, c = dl('#xCube65', True); ok('.cube 65 段', b'LUT_3D_SIZE 65' in c, n)
    n, c = dl('#xUe'); g = pg.evaluate('''async s => { const m = await createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob()), c = new OffscreenCanvas(256, 16), g = c.getContext('2d'); g.drawImage(m, 0, 0); const d = g.getImageData(0, 0, 256, 16).data, L = __lm.s.L; let e = 0; for (const [r, h, b] of [[0,0,0],[15,15,15],[15,0,0],[0,15,0],[0,0,15]]) for (let k = 0; k < 3; k++) e = Math.max(e, Math.abs(d[(h * 256 + b * 16 + r) * 4 + k] / 255 - L[((b ? 32 : 0) * 1089 + (h ? 32 : 0) * 33 + (r ? 32 : 0)) * 3 + k])); return [m.width, m.height, e]; }''', base64.b64encode(c).decode()); ok('UE 用 PNG の並びと値', g[:2] == [256, 16] and g[2] < .004, f'{n} {g}')
    # 画面の色 = LUT を掛けた色 (WebGL の表示を読む)
    e = pg.evaluate('''async () => { const { sample } = await import('./match/lut.js'), s = __lm.s, c = s.V.shot(1), w = c.width, h = c.height, a = c.getContext('2d').getImageData(0, 0, w, h).data, o = new OffscreenCanvas(w, h).getContext('2d'); o.drawImage(s.B[0].el, 0, 0, w, h); const b = o.getImageData(0, 0, w, h).data, q = [0, 0, 0]; let m = 0; for (let i = 0; i < b.length; i += 4 * 997) { sample(s.L, 33, b[i] / 255, b[i + 1] / 255, b[i + 2] / 255, q); for (let k = 0; k < 3; k++) m = Math.max(m, Math.abs(q[k] * 255 - a[i + k])); } return m; }'''); ok('画面の色 = 書き出す LUT', e < 4, f'最大 {e:.2f}/255')
    # リンク、貼り付け、2 枚足す
    pg.click('#more'); pg.click('#xLink'); pg.wait_for_timeout(200); u = pg.evaluate('navigator.clipboard.readText()'); p2 = b.new_context(viewport={'width': 1760, 'height': 960}).new_page(); start(p2, u); ok('リンクで同じ LUT', D(L(), p2.evaluate('Array.from(__lm.s.L)')) < 1e-3)
    pg.click('#dropB h2'); pg.evaluate('''async () => { const c = new OffscreenCanvas(640, 360), g = c.getContext('2d'); g.drawImage(__lm.s.A[0].el, 0, 0, 640, 360); await navigator.clipboard.write([new ClipboardItem({ 'image/png': await c.convertToBlob({ type: 'image/png' }) })]); }'''); pg.click('#psB'); pg.wait_for_function('__lm.s.B[0].own', timeout=8000); idle(pg); ok('B に貼り付け', pg.evaluate('[__lm.s.B[0].w, __lm.s.B[0].h]') == [640, 360])
    pg.locator('#grB .t').nth(6).click(modifiers=['Control']); pg.wait_for_function('__lm.s.B.length === 2'); idle(pg); ok('Ctrl+クリックで B を足す', pg.locator('#setB button').count() == 2); shot(pg, 'multi')
    # 重ねると試し見、離れると戻る
    l4 = L(); pg.locator('#reel .t').nth(4).hover(); pg.wait_for_function('__lm.s.TL', timeout=5000); shot(pg, 'try'); pg.mouse.move(900, 300); pg.wait_for_function('!__lm.s.TL'); ok('試し見は残らない', D(l4, L()) < 1e-9)
    pg.click('#reel .t >> nth=4'); idle(pg); pg.click('#ueCp'); ok('UE の値の文字', 'unreal' in pg.input_value('#ueText')); shot(pg, 'uecopy'); pg.click('#ueClose'); 
    ok('ふだんは暗部の注意なし', pg.locator('#cuW').is_hidden())
    pg.click('[data-t=fig]'); pg.wait_for_timeout(300); shot(pg, 'fig'); g = pg.locator('#fSolid').bounding_box(); ok('色の立体の大きさ', g['width'] > 230 and g['height'] > 180, str(g)); q = pg.locator('#curve').bounding_box(); pg.click('#cRe'); pg.mouse.move(q['x'] + q['width'] * .08, q['y'] + q['height'] * .92); pg.mouse.down(); pg.mouse.move(q['x'] + q['width'] * .08, q['y'] + q['height'] * .5, steps=4); pg.mouse.up(); idle(pg); ok('暗部を強く持ち上げると注意が出る', pg.locator('#cuW').is_visible()); shot(pg, 'dark'); pg.keyboard.press('Control+z'); idle(pg)
    # UE に送る: 橋渡しと UE の答えだけを偽物にして、画面の流れと送る中身を見る
    sent = [];
    def route(rt):
        u = rt.request.url; j = lambda o: rt.fulfill(status=200, headers={'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*'}, content_type='application/json', body=json.dumps(o))
        if rt.request.method == 'OPTIONS': return j({})
        if u.endswith('/status'): return j({'app': 'yt-grade-ue-bridge'})
        if u.endswith('/instances'): return j({'instances': [{'id': 'u1', 'project_name': 'Test', 'engine_version': '5.9.0', 'project_root': 'T'}], 'ue_processes': 1})
        code = rt.request.post_data_json['code']; send = code != pg_list; sent.append((send, code)); d = {'wrote': [['PPV_YTGrade', '/P']]} if send else {'level': 'L', 'volumes': [{'path': '/P', 'label': 'PPV_YTGrade', 'enabled': True, 'selected': False}]}
        j({'success': True, 'output': [{'type': 'Info', 'output': MARK + json.dumps(d)}]})
    pg_list = pg.evaluate('UEG.pyListText()'); src = (ROOT / 'uegrade.js').read_text('utf-8'); import re; MARK = re.search(r"PYMARK = '([^']+)'", src)[1]
    pg.route('**/v1/*', route); pg.click('#ueSend'); pg.wait_for_selector('#usGo:visible:enabled', timeout=8000); pg.click('#usGo'); pg.wait_for_selector('#usMsg .good', timeout=8000); shot(pg, 'uesend')
    s = [c for f, c in sent if f]; ok('UE に送る (偽の UE)', len(s) == 1 and s[0] == pg.evaluate("UEG.pySendText(__lm.s.P, 'filmic', { path: '/P' })"), pg.inner_text('#usMsg')); b.close()
# まっさらなブラウザーだと、YouTube は冒頭から離れた時刻の読み込みを始めないことがある (今までのページでも同じ)。だから冒頭の時刻で試す
def yt(pw):
    b = pw.chromium.launch(channel='chrome', headless=True, args=['--auto-accept-this-tab-capture', '--autoplay-policy=no-user-gesture-required', '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion']); pg = b.new_page(viewport={'width': 1500, 'height': 820}); start(pg)
    pg.fill('#urlA input', 'https://youtu.be/JvvNQRHczp8?t=4'); pg.click('#urlA button'); pg.wait_for_function('__lm.YA.playing', timeout=20000); pg.wait_for_timeout(1500); shot(pg, 'ytA'); pg.click('#opA .go'); pg.wait_for_function('__lm.s.A[0].own', timeout=30000); idle(pg); ok('A: 動画のコマを読む', pg.evaluate('__lm.s.A[0].w') > 200, str(pg.evaluate('[__lm.s.A[0].name, __lm.s.A[0].w, __lm.s.A[0].h]'))); shot(pg, 'ytA2')
    pg.fill('#urlB input', 'https://www.youtube.com/watch?v=JvvNQRHczp8&t=20'); pg.click('#urlB button'); pg.wait_for_function('__lm.s.B[0].live', timeout=40000); idle(pg); pg.wait_for_timeout(2500); shot(pg, 'ytB'); f = '''() => { const c = __lm.s.V.shot(0, 64, 36).getContext('2d').getImageData(0, 0, 64, 36).data; return Array.from(c).filter((_, i) => i % 4 < 3); }'''; a = pg.evaluate(f); pg.wait_for_timeout(5000); c = pg.evaluate(f); ok('B: 動画が動いて見える', max(a) > 30 and sum(abs(x - y) for x, y in zip(a, c)) / len(a) > 2, f'{sum(abs(x - y) for x, y in zip(a, c)) / len(a):.1f}')
    pg.click('#opB >> text=全体'); pg.click('#play'); pg.wait_for_timeout(1500); idle(pg); ok('B: 「全体」は見た場面をまとめて読む', pg.evaluate('__lm.s.B[0].frames.length') > 1); shot(pg, 'ytB2'); pg.locator('#grB .t').nth(3).click(); pg.wait_for_function('!__lm.s.B[0].live'); idle(pg); ok('B: 見本に戻せる', pg.locator('#ytB').is_hidden() and pg.locator('#view').is_visible()); b.close()
def film_pick(pg, i): pg.click('#urlB .yb'); pg.locator('#urlB .yr').nth(i).click()
def filmOpen(pw):
    b = pw.chromium.launch(channel='chrome', headless=True, args=['--auto-accept-this-tab-capture', '--autoplay-policy=no-user-gesture-required', '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion']); pg = b.new_page(viewport={'width': 1760, 'height': 960}); start(pg)
    L = lambda: pg.evaluate('Array.from(__lm.s.L)'); D = lambda a, c: max(abs(x - y) for x, y in zip(a, c)); f = '''() => { const c = __lm.s.V.shot(0, 64, 36).getContext('2d').getImageData(0, 0, 64, 36).data; return Array.from(c).filter((_, i) => i % 4 < 3); }'''; mean = lambda a, c: sum(abs(x - y) for x, y in zip(a, c)) / len(a)
    live = "!document.querySelector('#view').hidden && document.querySelector('#gate').hidden && __lm.s.B[0].live && __lm.YB.playing && __lm.s.B[0].w > 300"
    return b, pg, L, D, f, mean, live
def film(pw):
    b, pg, L, D, f, mean, live = filmOpen(pw)
    def near(l):   # 重いときは計算が遅れる。5 秒まで待って、LUT の差を返す
        for _ in range(10):
            idle(pg); r = D(l, L())
            if r < 1e-6: break
            pg.wait_for_timeout(200)
        return r
    def still():   # LUT が落ち着くまで待つ
        l = L()
        while True:
            pg.wait_for_timeout(400); idle(pg); m = L()
            if D(l, m) == 0: return m
            l = m
    pg.click('#urlB .yb'); ok('一覧に固定の 6 本', pg.locator('#urlB .yr').count() == 6 and pg.locator('#urlB .yr.slim').count() == 4); pg.wait_for_timeout(700); shot(pg, 'film0'); r = pg.locator('#urlB .yp').bounding_box(); ok('一覧が画面に収まる', r['x'] >= 0 and r['x'] + r['width'] <= 1760 and r['y'] + r['height'] <= 960); pg.keyboard.press('Escape'); ok('Esc で閉じる', pg.locator('#urlB .yp').is_hidden())
    # 共有を断ると、止まった絵と、押して始めるボタンが残る
    pg.evaluate("window.gd = navigator.mediaDevices.getDisplayMedia; navigator.mediaDevices.getDisplayMedia = () => Promise.reject(new DOMException('x', 'NotAllowedError')); 0"); film_pick(pg, 1); pg.wait_for_selector('#gate:visible'); pg.wait_for_function("document.querySelector('#msg').classList.contains('err')"); idle(pg); ok('断ったら始めるボタンが残る', pg.evaluate('__lm.s.B[0].film && !__lm.YB.id')); shot(pg, 'filmDeny')
    pg.keyboard.press('Control+z'); idle(pg); ok('元に戻すで元の B', pg.locator('#gate').is_hidden() and not pg.evaluate('!!__lm.s.B[0].live')); pg.evaluate("navigator.mediaDevices.getDisplayMedia = window.gd.bind(navigator.mediaDevices); 0")
    import time; t = time.time(); film_pick(pg, 0); pg.wait_for_function(live, timeout=40000); idle(pg); print('    押してから再生まで', round(time.time() - t, 1), '秒')
    pg.click('#opB >> text=全体'); pg.wait_for_timeout(5000); idle(pg); a = pg.evaluate(f); l0 = L(); shot(pg, 'filmPlay'); pg.wait_for_timeout(5000); c = pg.evaluate(f); ok('動画が動いて見える', max(a) > 30 and mean(a, c) > 2, f'{mean(a, c):.1f}'); ok('「全体」なら再生中に LUT は動かない', D(l0, L()) == 0)
    n = pg.evaluate("async () => { let n = 0; const o = __lm.Cap.onframe, d = []; let p = performance.now(); __lm.Cap.onframe = () => { n++; const t = performance.now(); d.push(t - p); p = t; o(); }; await new Promise(r => setTimeout(r, 4000)); __lm.Cap.onframe = o; return [n / 4, Math.max(...d)]; }"); ok('1 秒 20 コマ以上', n[0] > 20, f'{n[0]:.1f} コマ/秒、最長の間 {n[1]:.0f}ms')
    k = pg.locator('#knobs input').nth(0); k.focus(); [pg.keyboard.press('ArrowLeft') for _ in range(30)]; idle(pg); ok('再生したまま強さを変えられる', D(l0, L()) > .01 and pg.evaluate('__lm.YB.playing')); pg.click('#mode [data-m=res]'); pg.wait_for_timeout(300); shot(pg, 'filmRes')
    l1 = still(); pg.click('#opB >> text=場面ごと'); pg.wait_for_timeout(300); idle(pg); ok('場面に合わせる', D(l1, L()) > .005 and pg.evaluate('__lm.YB.playing')); shot(pg, 'filmScene'); pg.click('#opB >> text=全体'); r = near(l1); ok('全体に戻る', r < 1e-6, f'{r:.6f}')
    pg.click('#play'); pg.wait_for_timeout(1500); ok('止める', not pg.evaluate('__lm.YB.playing')); pg.click('#play'); pg.wait_for_function('__lm.YB.playing', timeout=8000); ok('また再生', True)
    # YouTube の一時的な失敗 (5): 3 回までは続きから自動で、続けて 4 回目は「再生」で戻る
    pg.wait_for_timeout(800); t0 = pg.evaluate('__lm.YB.time'); r = pg.evaluate('(() => { delete __lm.YB.failed; return __lm.YB.fail(5); })()'); pg.wait_for_function('__lm.YB.playing', timeout=15000); t1 = pg.evaluate('__lm.YB.time'); ok('失敗しても続きから戻る', r and abs(t1 - t0) < 4, f'{t0:.1f} → {t1:.1f} 秒')
    r = pg.evaluate('(() => { const n = performance.now(); __lm.YB.failed = [n, n, n]; const r = __lm.YB.fail(5); __lm.YB.p.stopVideo(); return r; })()'); pg.wait_for_timeout(800); pg.click('#play'); pg.wait_for_function('__lm.YB.playing', timeout=15000); t2 = pg.evaluate('__lm.YB.time'); ok('続くときは「再生」で戻る', r is False and abs(t2 - t1) < 5, f'{t2:.1f} 秒')
    b.close()
def film2(pw):
    b, pg, L, D, f, mean, live = filmOpen(pw); film_pick(pg, 0); pg.wait_for_function(live, timeout=40000)
    film_pick(pg, 1); pg.wait_for_function("__lm.YB.id === 'fLV68MUtQQo' && " + live, timeout=40000); idle(pg); pg.wait_for_timeout(1500); ok('別の動画に替わる', pg.evaluate("__lm.s.B[0].vid === 'fLV68MUtQQo'")); shot(pg, 'film2')
    pg.keyboard.press('Control+z'); pg.wait_for_function("__lm.YB.id === 'JvvNQRHczp8' && " + live, timeout=40000); ok('元に戻すで前の動画', True)
    pg.evaluate('__lm.Cap.stop()'); pg.wait_for_timeout(300); ok('共有を止めると続きから始めるボタン', pg.locator('#gate').is_visible() and pg.locator('#view').is_visible()); shot(pg, 'filmStop'); pg.click('#gate button'); pg.wait_for_function(live, timeout=40000); ok('押すと再開', True)
    pg.wait_for_timeout(600); pg.reload(); pg.wait_for_function('window.__lm && __lm.s.P', timeout=60000); idle(pg); ok('読み込み直すと、動画と始めるボタン', pg.evaluate('__lm.s.B[0].film') and pg.locator('#gate').is_visible()); shot(pg, 'filmReload'); pg.click('#gate button'); pg.wait_for_function(live, timeout=40000); ok('押すと再生', True)
    pg.locator('#grB .t').nth(3).click(); pg.wait_for_function('!__lm.s.B[0].live'); idle(pg); ok('見本に戻せる', pg.locator('#ytB').is_hidden() and pg.locator('#gate').is_hidden() and not pg.evaluate('__lm.YB.id')); b.close()
# 場面ごと: 切れ目のたびに LUT が変わる、場面の中では動かない、A に近づく、コマが落ちない。手元の映像でも同じ
NEAR = '''async () => { const { rgbToOklab } = await import('./match/color.js'), { sample } = await import('./match/lut.js'), s = __lm.s, o = [0, 0, 0], l = [0, 0, 0], st = (ms, lut) => { let n = 0, a = [0, 0, 0]; for (const m of ms) for (const f of m.frames) for (let i = 0, p = f.px; i < p.length; i += 28) { let r = p[i] / 255, g = p[i + 1] / 255, b = p[i + 2] / 255; if (lut) { sample(lut, 33, r, g, b, o); [r, g, b] = o; } rgbToOklab(r, g, b, l); n++; for (let k = 0; k < 3; k++) a[k] += l[k] * 100; } return a.map(v => v / n); }, A = st(s.A), d = x => Math.hypot(...x.map((v, i) => v - A[i])); return [d(st(s.B)), d(st(s.B, s.L))]; }'''
def scene(pw):
    b, pg, L, D, f, mean, live = filmOpen(pw); film_pick(pg, 0); pg.wait_for_function(live, timeout=40000); idle(pg); pg.wait_for_timeout(500)
    r = pg.evaluate('''async () => { const j = await (await fetch('hist/JvvNQRHczp8.json')).json(); let c = 0; const cuts = j.dt.map(d => (c += d) / j.fps), o = __lm.Cap.onframe, ch = [], gap = []; let p = performance.now(), l = __lm.s.L, cost = []; const t0 = __lm.YB.time; __lm.Cap.onframe = () => { const t = performance.now(); gap.push(t - p); p = t; o(); cost.push(performance.now() - t); if (__lm.s.L !== l) { l = __lm.s.L; ch.push(__lm.YB.time); } }; await new Promise(r => setTimeout(r, 15000)); __lm.Cap.onframe = o; const t1 = __lm.YB.time; cost.sort((a, b) => b - a); return { cuts: cuts.filter(t => t > t0 + .3 && t < t1 - .4), ch, fps: gap.length / 15, max: Math.max(...gap), cost: [cost[0], cost[Math.floor(cost.length / 2)]] }; }''')
    hit = [c for c in r['cuts'] if any(-.15 < x - c < .6 for x in r['ch'])]; extra = [x for x in r['ch'] if not any(-.15 < x - c < .6 for c in r['cuts'])]
    ok('切れ目のたびに LUT が変わる', len(r['cuts']) > 3 and len(hit) == len(r['cuts']), f"切れ目 {len(r['cuts'])}、変わった {len(hit)}、切れ目以外 {len(extra)} {[round(x, 1) for x in extra][:8]}"); ok('場面の中ではほとんど動かない', len([x for x in extra if x > 6]) <= max(2, len(r['cuts']) * .4), '(始めの 6 秒は、YouTube の題名が消えるので除く)'); ok('コマが落ちない', r['fps'] > 20 and r['max'] < 350, f"{r['fps']:.1f} コマ/秒、最長 {r['max']:.0f}ms、1 コマの処理 最大 {r['cost'][0]:.0f}ms・ふつう {r['cost'][1]:.1f}ms")
    v = [];
    for i in range(3): pg.wait_for_timeout(2900); v.append(pg.evaluate(NEAR)); shot(pg, f'scene{i}')
    ok('どの場面も A に近づく', all(y < x or y < 2 for x, y in v), ' '.join(f'{x:.1f}→{y:.1f}' for x, y in v)); pg.click('#play'); pg.wait_for_timeout(700); idle(pg); l = L(); pg.wait_for_timeout(1500); ok('止めている間は動かない', D(l, L()) == 0)
    # 再生中にホイールの値が要る操作を押すと、止めて、その場面で計算してから続ける
    pg.click('#play'); pg.wait_for_function('__lm.YB.playing', timeout=15000); pg.wait_for_timeout(5500); ok('再生中はホイールの値を出さない', 'LUT だけ' in pg.inner_text('#gapT'), pg.inner_text('#gapT')); ok('UE の色見本も空にする', pg.locator('#chips b').last.is_hidden() and pg.locator('#chips b').nth(1).is_visible()); shot(pg, 'scenePlay'); pg.click('#ueCp'); pg.wait_for_selector('#ueDlg[open]', timeout=15000); idle(pg); ok('「コピー…」で止まり、この場面の値が出る', not pg.evaluate('__lm.YB.playing') and 'LUT だけ' not in pg.inner_text('#gapT'), pg.inner_text('#gapT').replace(chr(10), ' ')); u = pg.evaluate("async () => { const s = __lm.s, { sample } = await import('./match/lut.js'), a = [0, 0, 0], b = [0, 0, 0]; let d = 0, n = 0; const p = s.B[0].frames[0].px; for (let i = 0; i < p.length; i += 40) { const q = [p[i] / 255, p[i + 1] / 255, p[i + 2] / 255]; sample(s.L, 33, ...q, a); sample(s.U, 33, ...q, b); d += Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]); n += 3; } return d / n * 255; }"); ok('その値は、今の場面の LUT に合っている', u < 8, f'平均の差 {u:.1f}/255'); pg.keyboard.press('Escape'); l = L()
    pg.locator('#seek').evaluate("e => { e.value = 60; e.dispatchEvent(new Event('input')); }"); pg.wait_for_timeout(3500); idle(pg); ok('止めたまま別の場面へ移っても合わせ直す', D(l, L()) > .02)
    b.close()
# 手元の映像 (暗い青 → 明るい緑を 1.5 秒ごとに繰り返す映像を ffmpeg で作る)
def local(pw):
    import subprocess, tempfile, os; d = tempfile.mkdtemp(); q = os.path.join(d, 'two.mp4'); g = lambda a, c: f"gradients=s=640x360:c0={a}:c1={c}:x0=0:y0=0:x1=640:y1=0:speed=0.00001:d=1.5:r=30"
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', g('0x0a0e14', '0x304a68'), '-f', 'lavfi', '-i', g('0x203018', '0xb0f0a0'), '-filter_complex', '[0][1]concat=n=2,loop=1:90:0,format=yuv420p', '-c:v', 'libx264', q], check=True)
    b = pw.chromium.launch(channel='chrome', headless=True); pg = b.new_page(viewport={'width': 1760, 'height': 960}); start(pg); pg.set_input_files('#fileB', q); pg.wait_for_function('__lm.s.B[0].video && !__lm.s.B[0].live', timeout=20000); idle(pg); ok('手元の映像にも「場面ごと」がある', pg.locator('#opB >> text=場面ごと').count() == 1); pg.click('#play')
    n = pg.evaluate("async () => { let l = __lm.s.L, n = []; const e = performance.now() + 7000; while (performance.now() < e) { await new Promise(r => requestAnimationFrame(r)); if (__lm.s.L !== l) { l = __lm.s.L; n.push(+__lm.s.B[0].el.currentTime.toFixed(2)); } } return n; }"); ok('手元の映像でも場面ごとに変わる', 3 <= len(n) <= 8, f'7 秒で {len(n)} 回 {n}'); shot(pg, 'local'); b.close(); os.remove(q); os.rmdir(d)
# 「動画を選ぶ ▾」の一覧: Capture の履歴を読む (無ければ保存場所を作らない)、開いた動画が残る、× で消える、A でも選べる
def list_(pw):
    b, pg, L, D, f, mean, live = filmOpen(pw); dbs = "async () => (await indexedDB.databases()).map(d => d.name)"
    pg.click('#urlB .yb'); pg.wait_for_timeout(500); ok('Capture の保存場所を勝手に作らない', 'yt-grade-studio' not in pg.evaluate(dbs)); pg.keyboard.press('Escape')
    pg.evaluate('''() => new Promise(ok => { const r = indexedDB.open('yt-grade-studio', 3); r.onupgradeneeded = () => { for (const s of ['kv', 'keeps', 'refs']) r.result.createObjectStore(s); }; r.onsuccess = () => { const t = r.result.transaction('kv', 'readwrite'); t.objectStore('kv').put([{ id: 'aqz-KE-bpKQ', title: '' }, { id: 'JvvNQRHczp8', title: 'x' }], 'recent'); t.oncomplete = () => { r.result.close(); ok(1); }; }; })''')
    pg.click('#urlB .yb'); pg.wait_for_function("document.querySelectorAll('#urlB .yr').length === 7"); pg.wait_for_function("!document.querySelectorAll('#urlB .yr span')[6].textContent.startsWith('youtu.be')", timeout=10000); ok('Capture の履歴が並び、題名が付く', True, pg.locator('#urlB .yr span').nth(6).inner_text())
    pg.locator('#urlB .yr').nth(6).click(); pg.wait_for_function('__lm.s.B[0].vid === "aqz-KE-bpKQ" && ' + live, timeout=40000); idle(pg); pg.click('#urlB .yb'); pg.wait_for_timeout(500); ok('選ぶと B で再生し、最近の動画に入る', pg.locator('#urlB .yr').count() == 7 and pg.locator('#urlB .yr b').count() == 1 and pg.locator('#urlB .yr.now').count() == 1); shot(pg, 'listB')
    pg.locator('#urlB .yr').nth(6).hover(); pg.locator('#urlB .yr b').click(); pg.wait_for_timeout(500); ok('× で履歴から消える (Capture の分は残る)', pg.locator('#urlB .yr b').count() == 0 and pg.locator('#urlB .yr').count() == 7); pg.mouse.click(880, 20); ok('外を押すと閉じる', pg.locator('#urlB .yp').is_hidden())
    pg.click('#urlA .yb'); pg.wait_for_timeout(500); shot(pg, 'listA'); pg.locator('#urlA .yr').nth(1).click(); pg.wait_for_function("__lm.YA.id === 'fLV68MUtQQo' && __lm.YA.playing", timeout=20000); ok('A でも選べる', True); b.close()
def size(pw):
    b = pw.chromium.launch(channel='chrome', headless=True)
    for w, h in [(2560, 1300), (1920, 950), (1366, 650), (1100, 700), (390, 800)]:
        pg = b.new_page(viewport={'width': w, 'height': h}); start(pg); o = pg.evaluate('[document.documentElement.scrollWidth, document.documentElement.scrollHeight]'); ok(f'{w}x{h} に収まる', o[0] <= w and (w < 1000 or o[1] <= h), str(o)); shot(pg, f'size{w}'); pg.close()
    b.close()
with sync_playwright() as pw: {'ui': ui, 'yt': yt, 'film': film, 'film2': film2, 'list': list_, 'scene': scene, 'local': local, 'size': size}[WHAT](pw)
print('NG: ' + ', '.join(bad) if bad else 'すべて OK'); sys.exit(bool(bad))
