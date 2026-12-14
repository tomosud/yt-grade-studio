"""デスクトップ版 (bridge/desktop.py) の試験。Python のまま、手元の一時フォルダーだけで動かす (ネットワーク・本人の環境は使わない)。
    python tests/desktop_check.py
見るもの: ページのキャッシュ (取る・確かめる・切り替える・壊れた配信を入れない)、exe の操作の口 (配ったページ自身からだけ)、2 つ目の起動。"""
import io, json, os, shutil, socket, subprocess, sys, tarfile, tempfile, time, urllib.request, urllib.error, pathlib
ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'bridge'))
import desktop as dt
bad = 0
def ok(c, name):
    global bad; bad += not c; print(('ok  ' if c else 'FAIL') + ' ' + name)
tmp = pathlib.Path(tempfile.mkdtemp(prefix='ytgs_test_'))
try:
    site = tmp / 'site'; site.mkdir()
    tar = subprocess.run(['git', '-c', 'core.autocrlf=false', 'archive', 'HEAD'], cwd=ROOT, capture_output=True, check=True).stdout
    tarfile.open(fileobj=io.BytesIO(tar)).extractall(site, filter='data')   # 公開ページが配るのと同じ中身 (コミットされた blob)
    man = json.loads((site / 'pages.json').read_text('utf-8')); ver = man['version']
    head = dict(x.split('\t')[::-1] for x in (y.split(' ', 2)[2] for y in subprocess.run(['git', '-c', 'core.quotepath=off', 'ls-tree', '-r', 'HEAD'], cwd=ROOT, capture_output=True, check=True).stdout.decode('utf-8').splitlines()))
    ok(all(head.get(k) == v for k, v in man['files'].items()), 'pages.json in HEAD matches the committed files')
    served = [k for k in head if k.split('/')[0] not in ('bridge', 'tools', 'tests') and not k.startswith('.') and not k.endswith(('.py', '.bat')) and k != 'pages.json']
    ok(sorted(served) == sorted(man['files']), f'pages.json lists every served file ({len(man["files"])})')
    ok(dt.ub.page_version((site / 'index.html').read_text('utf-8')) == ver, 'pages.json and index.html are the same version')

    c = dt.PageCache(tmp / 'c1', str(site))
    ok(c.load() is False and c.resolve('index.html') is None, 'empty cache: nothing to serve')
    ok(c.check() is True and c.active is None and c.staged['version'] == ver, 'check: a complete version is staged, not yet served')
    ok(c.activate() and c.active['version'] == ver, 'activate: now served')
    p, h = c.resolve('index.html'); ok(dt.git_id(p.read_bytes()) == h == man['files']['index.html'], 'served file has the id of the manifest')
    lazy = next(k for k in man['files'] if k.startswith('refs/'))
    ok(c._find(man['files'][lazy]) is None and c.resolve(lazy)[0].is_file(), 'a reference photo is fetched when asked')
    ok(c.resolve('nope.js') is None and c.resolve('bridge/desktop.py') is None, 'files outside the manifest are not served')
    ok(c.check() is False, 'same version again: nothing to do')
    c2 = dt.PageCache(tmp / 'c1', str(site)); ok(c2.load() and c2.active['version'] == ver, 'the cache is read back at the next start')

    def variant(name, fn):
        d = tmp / name; shutil.copytree(site, d, ignore=shutil.ignore_patterns('refs', 'hist', 'models')); fn(d); return d
    def newer(d, v='209912312359'):
        m = json.loads((d / 'pages.json').read_text('utf-8')); m['version'] = v; (d / 'pages.json').write_text(json.dumps(m), 'utf-8')
    def fails(src, why):
        k = dt.PageCache(tmp / 'c1', str(src)); k.load()
        try: k.check(); r = False
        except Exception: r = True
        ok(r and k.staged is None and k.active['version'] == ver, why)
    fails(variant('s_half', newer), 'half-deployed (new pages.json, old index.html): not staged')
    def cut(d): newer(d); (d / 'index.html').write_text((d / 'index.html').read_text('utf-8').replace(ver, '209912312359'), 'utf-8')
    fails(variant('s_edit', cut), 'a file that does not match its id: not staged')
    def trunc(d): b = (d / 'app.js').read_bytes(); (d / 'app.js').write_bytes(b[:len(b) // 2]); (d / 'pages.json').write_text((d / 'pages.json').read_text('utf-8').replace(ver, '209912312359'), 'utf-8')
    fails(variant('s_trunc', trunc), 'a truncated file: not staged')
    def old(d): newer(d, '200001010000')
    k = dt.PageCache(tmp / 'c1', str(variant('s_old', old))); k.load(); ok(k.check() is False, 'an older version on the public side is ignored')
    for name in ('../x', '.git/config', 'a\\b', 'C:/x', '', 'a//b', 'a/.b'):
        try: dt.check_manifest({'version': ver, 'files': {'index.html': '0' * 40, name: '0' * 40}}); r = False
        except ValueError: r = True
        ok(r, f'manifest with the path {name!r} is refused')
    app = dt.App(c)
    ok(app.command('nope')[0] == 404 and app.command('update')[0] == 409, 'app commands: unknown -> 404, update without a newer version -> 409')

    # ---- 起動して確かめる (Python のまま)
    s = socket.socket(); s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]; s.close()
    env = {**os.environ, 'YTGS_PORT': str(port), 'YTGS_HOME': str(tmp / 'home'), 'YTGS_PAGES': str(site), 'YTGS_UPDATES': str(tmp / 'none'),
           'YTGS_BROWSER_LOG': str(tmp / 'browser.log'), 'YTGS_NO_TRAY': '1', 'YTGS_QUIET': '1'}
    cmd = [sys.executable, str(ROOT / 'bridge' / 'desktop.py')]
    proc = subprocess.Popen(cmd, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        def req(path, method='GET', headers=None):
            try:
                with urllib.request.urlopen(urllib.request.Request(f'http://localhost:{port}{path}', method=method, headers=headers or {}, data=b'{}' if method == 'POST' else None), timeout=20) as r:
                    return r.status, r.read(), dict(r.headers)
            except urllib.error.HTTPError as e:
                return e.code, e.read(), dict(e.headers)
        for _ in range(100):
            try: socket.create_connection(('127.0.0.1', port), 0.2).close(); break
            except OSError: time.sleep(0.2)
        X, me = {'X-YT-Grade-Bridge': '1'}, f'http://localhost:{port}'
        st, b, h = req('/'); ok(st == 200 and b'<title>' in b and h.get('ETag') == f'"{man["files"]["index.html"]}"', 'started: / is the cached index.html with its id as ETag')
        st, b, h = req('/app.js', headers={'If-None-Match': f'"{man["files"]["app.js"]}"'}); ok(st == 304, '304 for a file the browser already has')
        for p in ('/pages.json', '/bridge/desktop.py', '/.git/config', '/run.bat', '/nope.js'):
            ok(req(p)[0] == 404, f'{p} is not served')
        st, b, h = req('/v1/status', headers={**X, 'Sec-Fetch-Site': 'same-origin'}); j = json.loads(b)
        ok(st == 200 and j['current'] == ver and j['exe']['version'] == dt.ub.VERSION and j['exe']['update'] is None, 'status reports the app and the page version')
        ok(req('/v1/app/quit', 'POST', {**X, 'Origin': 'https://tomosud.github.io'})[0] == 404, 'the public page cannot use the app commands')
        ok(req('/v1/app/quit', 'POST', {**X, 'Origin': 'https://evil.example'})[0] == 403, 'another origin is refused')
        ok(req('/v1/app/quit', 'POST', {'Origin': me})[0] == 403, 'app command without the custom header is refused')
        r = subprocess.run(cmd, env=env, capture_output=True, timeout=60)
        ok(r.returncode == 0 and (tmp / 'browser.log').read_text('utf-8').count(me) == 2, 'second start: exits and only opens the page')
        ok(req('/v1/app/quit', 'POST', {**X, 'Origin': me})[0] == 200 and proc.wait(15) == 0, 'quit from the served page stops the app')
    finally:
        if proc.poll() is None: proc.terminate()
finally:
    shutil.rmtree(tmp, ignore_errors=True)
print('all ok' if not bad else f'{bad} FAILED'); sys.exit(1 if bad else 0)
