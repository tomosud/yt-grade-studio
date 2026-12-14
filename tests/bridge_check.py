"""UE の橋渡し (bridge/ue_bridge.py) の口の試験。UE は要らない (断る / 通す の判定だけ)。
    python tests/bridge_check.py
橋渡しを空いているポートで起こし、Origin・Host・ヘッダー・Content-Type の組み合わせごとの答えを確かめて、止める。
ページも配る形 (--page = run.bat) は、配ってよいファイル / いけないファイル、同じ origin からの要求、2 つ目の起動も見る。"""
import http.client, json, pathlib, socket, subprocess, sys, time
ROOT = pathlib.Path(__file__).resolve().parent.parent
s = socket.socket(); s.bind(('127.0.0.1', 0)); PORT = s.getsockname()[1]; s.close()
proc = subprocess.Popen([sys.executable, str(ROOT / 'bridge' / 'ue_bridge.py'), '--port', str(PORT), '--allow-origin', 'https://fork.example'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
fail = 0
def req(method, path, headers=None, body=None, host=None):
    c = http.client.HTTPConnection('127.0.0.1', PORT, timeout=20); c.putrequest(method, path, skip_host=True)
    c.putheader('Host', host or f'127.0.0.1:{PORT}')
    for k, v in (headers or {}).items(): c.putheader(k, v)
    if body is not None: c.putheader('Content-Length', str(len(body)))
    c.endheaders(body); r = c.getresponse(); raw = r.read(); c.close()
    try: j = json.loads(raw) if raw else {}
    except ValueError: j = {}
    return r.status, j, {k.lower(): v for k, v in r.getheaders()}
def ok(c, msg):
    global fail; print(('ok   ' if c else 'FAIL ') + msg); fail += not c
try:
    for _ in range(50):
        try: socket.create_connection(('127.0.0.1', PORT), 0.2).close(); break
        except OSError: time.sleep(0.1)
    X = {'X-YT-Grade-Bridge': '1'}; L = f'http://localhost:{PORT + 1}'
    for o in ('https://tomosud.github.io', L, 'http://127.0.0.1:8765', 'http://localhost', 'https://fork.example'):
        st, j, h = req('GET', '/v1/status', {**X, 'Origin': o}); ok(st == 200 and j.get('app') == 'yt-grade-ue-bridge' and j.get('api') >= 1 and h.get('access-control-allow-origin') == o, f'allowed origin {o}')
    for o in (None, 'null', 'https://evil.example', 'https://tomosud.github.io.evil.example', 'http://tomosud.github.io', 'https://tomosud.github.io:444', 'http://localhost.evil.example', 'http://127.0.0.1.evil.example', 'http://user@localhost:1', 'file://', 'http://localhost:8765/x', 'http://[::1]:8765', 'http://192.168.0.5:8765'):
        st, j, h = req('GET', '/v1/status', {**X, **({'Origin': o} if o else {})}); ok(st == 403 and j.get('error') == 'bad_origin' and 'access-control-allow-origin' not in h, f'refused origin {o}')
    st, j, h = req('GET', '/v1/status', {'Origin': L}); ok(st == 403 and j.get('error') == 'bad_header', 'refused without the custom header (a "simple" request cannot reach it)')
    for host in ('evil.example', f'evil.example:{PORT}', f'127.0.0.1:{PORT + 1}', f'192.168.0.5:{PORT}'):
        st, j, h = req('GET', '/v1/status', {**X, 'Origin': L}, host=host); ok(st == 403 and j.get('error') == 'bad_host', f'refused Host {host} (DNS rebinding)')
    st, j, h = req('GET', '/v1/status', {**X, 'Origin': L}, host=f'localhost:{PORT}'); ok(st == 200, 'Host localhost is accepted')
    st, j, h = req('OPTIONS', '/v1/run', {'Origin': 'https://tomosud.github.io', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-yt-grade-bridge'})
    ok(st == 204 and h.get('access-control-allow-origin') == 'https://tomosud.github.io' and 'x-yt-grade-bridge' in h.get('access-control-allow-headers', '') and 'content-type' in h.get('access-control-allow-headers', '') and 'POST' in h.get('access-control-allow-methods', '') and h.get('vary') == 'Origin', 'preflight for an allowed origin')
    st, j, h = req('OPTIONS', '/v1/run', {'Origin': 'https://evil.example', 'Access-Control-Request-Method': 'POST'}); ok(st == 403 and 'access-control-allow-origin' not in h, 'preflight refused for another origin')
    B = json.dumps({'id': 'x', 'code': 'print(1)'}).encode(); J = {**X, 'Origin': L, 'Content-Type': 'application/json'}
    st, j, h = req('POST', '/v1/run', {**J, 'Origin': 'https://evil.example'}, B); ok(st == 403 and j.get('error') == 'bad_origin', 'run refused for another origin')
    st, j, h = req('POST', '/v1/run', {**J, 'Content-Type': 'text/plain'}, B); ok(st == 415, 'run refused with Content-Type text/plain')
    st, j, h = req('POST', '/v1/run', {**J, 'Content-Type': 'application/x-www-form-urlencoded'}, B); ok(st == 415, 'run refused with a form Content-Type')
    for bad in (b'{"id": 1, "code": "x"}', b'{"id": "x"}', b'{"id": "x", "code": "  "}', b'not json', b'[]'):
        st, j, h = req('POST', '/v1/run', J, bad); ok(st == 400 and j.get('error') == 'bad_request', f'run refused for body {bad[:24]!r}')
    try: st = req('POST', '/v1/run', J, b'{"id":"x","code":"' + b'a' * (600 * 1024) + b'"}')[0]
    except OSError: st = 413   # 読まずに断って切るので、送っている途中で切れることがある
    ok(st == 413, 'run refused for a body over the size limit')
    st, j, h = req('POST', '/v1/other', J, B); ok(st == 404, 'unknown path')
    st, j, h = req('GET', '/', {**X, 'Origin': L}); ok(st == 404, 'no page is served')
    c = socket.socket(); r = c.connect_ex((socket.gethostbyname(socket.gethostname()), PORT)); c.close(); ok(r != 0, 'not reachable on the LAN address (127.0.0.1 only)')
    # ---- ページも配る形 (run.bat): 同じポートで静的ファイルと橋渡し
    s = socket.socket(); s.bind(('127.0.0.1', 0)); PP = s.getsockname()[1]; s.close(); P1 = PORT
    page = subprocess.Popen([sys.executable, str(ROOT / 'bridge' / 'ue_bridge.py'), '--page', '--port', str(PP), '--no-update-check'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(50):
            try: socket.create_connection(('127.0.0.1', PP), 0.2).close(); break
            except OSError: time.sleep(0.1)
        PORT = PP
        def raw(path, headers=None, method='GET'):
            c = http.client.HTTPConnection('127.0.0.1', PP, timeout=20); c.putrequest(method, path, skip_host=True); c.putheader('Host', (headers or {}).pop('Host', f'localhost:{PP}'))
            for k, v in (headers or {}).items(): c.putheader(k, v)
            c.endheaders(); r = c.getresponse(); b = r.read(); c.close(); return r.status, b, {k.lower(): v for k, v in r.getheaders()}
        st, b, h = raw('/'); ok(st == 200 and b'<title>' in b and h['content-type'].startswith('text/html'), 'page: / is index.html')
        st, b, h = raw('/app.js?v=1'); ok(st == 200 and h['content-type'] == 'text/javascript' and len(b) == (ROOT / 'app.js').stat().st_size, 'page: app.js with a query, JavaScript type, full length')
        st, b, h = raw('/style.css'); ok(st == 200 and h['content-type'] == 'text/css', 'page: style.css')
        st, b, h = raw('/models/ue_tm_aces2_fwd.u16', method='HEAD'); ok(st == 200 and b == b'' and int(h['content-length']) == (ROOT / 'models' / 'ue_tm_aces2_fwd.u16').stat().st_size, 'page: HEAD of a model file')
        st, b, h2 = raw('/app.js', {'If-Modified-Since': h['last-modified'] if 'last-modified' in h else 'x'}); st2, _, h3 = raw('/app.js'); st3, b3, _ = raw('/app.js', {'If-Modified-Since': h3['last-modified']}); ok(st3 == 304 and b3 == b'', 'page: 304 when not modified')
        for bad in ('/.git/config', '/.git/HEAD', '/.claude/launch.json', '/.gitignore', '/bridge/ue_bridge.py', '/tools/bump_version.py', '/tests/bridge_check.py', '/run.bat', '/ue_bridge.bat',
                    '/../README.md', '/..%2f..%2fWindows/win.ini', '/%2e%2e/%2e%2e/Windows/win.ini', '/models/../.git/config', '/models/..%5c..%5c.git/config', '/C:/Windows/win.ini', '/index.html::$DATA', '/models/', '/models', '/nope.js', '/%00', '/README.md.'):
            st, b, h = raw(bad); ok(st == 404 and b'[core]' not in b and b'extensions' not in b, f'page: {bad} is not served ({st})')
        st, b, h = raw('/', {'Host': f'evil.example:{PP}'}); ok(st == 403, 'page: refused Host evil.example (DNS rebinding)')
        st, b, h = raw('/app.js', method='POST'); ok(st == 403, 'page: POST to a file is refused')
        X = {'X-YT-Grade-Bridge': '1'}
        st, j, h = req('GET', '/v1/status', {**X, 'Sec-Fetch-Site': 'same-origin'}, host=f'localhost:{PP}'); ok(st == 200 and j.get('page') is True and j.get('api') >= 1 and len(j.get('current', '')) == 12 and 'access-control-allow-origin' not in h, 'page: the served page itself (same-origin, no Origin) reaches the bridge')
        for sfs in (None, 'cross-site', 'same-site', 'none'):
            st, j, h = req('GET', '/v1/status', {**X, **({'Sec-Fetch-Site': sfs} if sfs else {})}); ok(st == 403 and j.get('error') == 'bad_origin', f'page: no Origin with Sec-Fetch-Site {sfs} is refused')
        st, j, h = req('GET', '/v1/status', {'Sec-Fetch-Site': 'same-origin'}); ok(st == 403 and j.get('error') == 'bad_header', 'page: same-origin without the custom header is refused')
        st, j, h = req('GET', '/v1/status', {**X, 'Origin': 'https://evil.example', 'Sec-Fetch-Site': 'same-origin'}); ok(st == 403, 'page: another origin is refused even if it claims same-origin')
        st, j, h = req('POST', '/v1/run', {**X, 'Origin': f'http://localhost:{PP}', 'Content-Type': 'application/json'}, b'{"id": 1}'); ok(st == 400, 'page: POST from the served page reaches the handler')
        st, j, h = req('GET', '/v1/status', {**X, 'Origin': 'https://tomosud.github.io'}); ok(st == 200, 'page: the public page may also use it')
        PORT = P1; st, j, h = req('GET', '/v1/status', {**X, 'Sec-Fetch-Site': 'same-origin'}); ok(st == 403, 'bridge only: a request without Origin is refused even with Sec-Fetch-Site')
        st, j, h = req('GET', '/app.js', {**X, 'Origin': L}); ok(st == 404, 'bridge only: no file is served')
        # 2 つ目の起動: もう動いていれば起こさない / ほかのプログラムが使っていれば知らせて終わる
        r = subprocess.run([sys.executable, str(ROOT / 'bridge' / 'ue_bridge.py'), '--page', '--port', str(PP), '--no-update-check'], capture_output=True, text=True, timeout=30)
        ok(r.returncode == 0 and 'already running' in r.stdout, 'second start on the same port: exits, says it is already running')
        r = subprocess.run([sys.executable, str(ROOT / 'bridge' / 'ue_bridge.py'), '--port', str(P1), '--no-update-check'], capture_output=True, text=True, timeout=30)
        ok(r.returncode == 0 and 'already running' in r.stdout, 'second bridge-only start: exits, says it is already running')
        r = subprocess.run([sys.executable, str(ROOT / 'bridge' / 'ue_bridge.py'), '--page', '--port', str(P1), '--no-update-check'], capture_output=True, text=True, timeout=30)
        ok(r.returncode == 3 and 'already used' in r.stdout, 'page start on a port held by the bridge alone: exits with a message')
        o = socket.socket(); o.bind(('127.0.0.1', 0)); o.listen(1); OP = o.getsockname()[1]
        r = subprocess.run([sys.executable, str(ROOT / 'bridge' / 'ue_bridge.py'), '--page', '--port', str(OP), '--no-update-check'], capture_output=True, text=True, timeout=30); o.close()
        ok(r.returncode == 3 and 'already used by another program' in r.stdout, 'page start on a port held by another program: exits with a message')
        n = sum(1 for l in subprocess.run(['netstat', '-ano'], capture_output=True, text=True).stdout.splitlines() if f'127.0.0.1:{PP} ' in l and 'LISTENING' in l) if sys.platform == 'win32' else 1
        ok(n == 1, f'only one listener on the page port ({n})')
    finally:
        page.terminate(); page.wait(5)
finally:
    proc.terminate(); proc.wait(5)
print(f'\n{fail} FAILED' if fail else '\nall ok'); sys.exit(1 if fail else 0)
