"""UE の橋渡し (bridge/ue_bridge.py) の口の試験。UE は要らない (断る / 通す の判定だけ)。
    python tests/bridge_check.py
橋渡しを空いているポートで起こし、Origin・Host・ヘッダー・Content-Type の組み合わせごとの答えを確かめて、止める。"""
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
finally:
    proc.terminate(); proc.wait(5)
print(f'\n{fail} FAILED' if fail else '\nall ok'); sys.exit(1 if fail else 0)
