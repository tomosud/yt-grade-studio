#!/usr/bin/env python3
"""YT Grade Studio - UE bridge (橋渡し)。

ページ (公開側 https://tomosud.github.io または手元の run.bat) の「Send to UE」から、
同じ PC で開いている Unreal Editor に Python を届ける小さいローカルのプログラム。標準ライブラリだけで動く。

    python bridge/ue_bridge.py [--port 8796]

- 127.0.0.1 だけで待つ (ほかの PC からは届かない)。
- UE の Python の Remote Execution (Project Settings > Plugins > Python > Enable Remote Execution) を使う:
  UDP マルチキャスト 239.0.0.1:6766 の ping / pong で探し、open_connection で UE から TCP をつないでもらい、command を送る。
- 値の計算はしない。UE で実行する Python はページ (uegrade.js) が作り、ここはそのまま中継する。

口 (すべて JSON。どれも Origin / Host / X-YT-Grade-Bridge ヘッダーを確かめる):
    GET  /v1/status      -> {app, version, api}
    GET  /v1/instances   -> {instances: [{id, project_name, project_root, engine_version, engine_root, user, machine}], ue_processes}
    POST /v1/run         {id, code} -> {success, result, output: [{type, output}]}
失敗は {error: <符号>, message} と 4xx / 5xx。

安全: この口は、開いている UE で任意の Python を動かせる。ブラウザーからは次の条件を全部満たす要求だけを通す。
    1. Host が 127.0.0.1:<port> か localhost:<port> (DNS rebinding の防ぎ)
    2. Origin が許可の一覧にある (公開ページと、この PC の http(s)://localhost / 127.0.0.1)
    3. X-YT-Grade-Bridge: 1 がある (単純な要求にならず、必ず CORS のプリフライトが先に来る)
    4. POST は Content-Type: application/json
同じ PC のほかのプログラムは Origin を偽れるが、そういうプログラムは UE の Remote Execution に直接つなげるので、ここで増える口ではない。
"""
import argparse
import json
import socket
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

VERSION = '1.0.0'
API = 1                      # ページが見る口の版。口の形を変えたら上げる
DEFAULT_PORT = 8796
PUBLIC_ORIGINS = ['https://tomosud.github.io']
LOCAL_HOSTS = ('localhost', '127.0.0.1')
HEADER = 'X-YT-Grade-Bridge'
MAX_BODY = 512 * 1024
MAGIC, PROTO = 'ue_py', 1


class BridgeError(Exception):
    def __init__(self, code, message, status=502):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


class RemoteExecution:
    """UE の Python Remote Execution の相手側 (探す + 1 回のコマンド)。"""

    def __init__(self, group=('239.0.0.1', 6766), bind='127.0.0.1', ttl=0):
        self.group, self.bind, self.ttl = group, bind, ttl
        self.node = str(uuid.uuid4())
        self.lock = threading.Lock()   # UDP の 6766 と UE への接続は 1 つずつ

    def _udp(self):
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
        try:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            s.bind((self.bind, self.group[1]))
            s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_LOOP, 1)
            s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, self.ttl)
            s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(self.bind))
            s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, socket.inet_aton(self.group[0]) + socket.inet_aton(self.bind))
        except OSError as e:
            s.close()
            raise BridgeError('udp_failed', f'Could not open the UDP multicast socket {self.group[0]}:{self.group[1]} on {self.bind}: {e}', 500)
        return s

    def _msg(self, type_, dest=None, data=None):
        o = {'version': PROTO, 'magic': MAGIC, 'type': type_, 'source': self.node}
        if dest:
            o['dest'] = dest
        if data:
            o['data'] = data
        return json.dumps(o).encode('utf-8')

    def _cast(self, s, type_, dest=None, data=None):
        s.sendto(self._msg(type_, dest, data), self.group)

    def _parse(self, raw, want):
        try:
            o = json.loads(raw.decode('utf-8'))
        except (ValueError, UnicodeDecodeError):
            return None
        if not isinstance(o, dict) or o.get('magic') != MAGIC or o.get('version') != PROTO or o.get('type') != want:
            return None
        if o.get('source') == self.node or o.get('dest') not in (None, self.node):
            return None
        return o

    def _discover(self, s, wait):
        found, end, next_ping = {}, time.monotonic() + wait, 0.0
        while True:
            now = time.monotonic()
            if now >= end:
                break
            if now >= next_ping:
                self._cast(s, 'ping')
                next_ping = now + 0.4
            s.settimeout(max(0.01, min(end, next_ping) - now))
            try:
                raw, _ = s.recvfrom(65536)
            except socket.timeout:
                continue
            except OSError:
                continue   # Windows: 相手のいない送信のあとに 10054 が返ることがある
            o = self._parse(raw, 'pong')
            if o:
                found[o['source']] = o.get('data') or {}
        return found

    def discover(self, wait=1.0):
        with self.lock:
            s = self._udp()
            try:
                return self._discover(s, wait)
            finally:
                s.close()

    def run(self, node_id, code, timeout=30.0):
        with self.lock:
            udp = self._udp()
            lst = socket.socket(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP)
            conn = None
            try:
                lst.bind(('127.0.0.1', 0))   # 空いているポート (UE がここへつなぎに来る)
                lst.listen(1)
                lst.settimeout(2.0)
                ip, port = lst.getsockname()
                for _ in range(3):
                    self._cast(udp, 'open_connection', node_id, {'command_ip': ip, 'command_port': port})
                    try:
                        conn = lst.accept()[0]
                        break
                    except socket.timeout:
                        continue
                if conn is None:
                    raise BridgeError('ue_no_connect', 'That Unreal Editor did not connect back. It may have been closed, or another remote execution client is connected to it.')
                conn.settimeout(timeout)
                try:
                    conn.sendall(self._msg('command', node_id, {'command': code, 'unattended': True, 'exec_mode': 'ExecuteFile'}))
                    buf = b''
                    while True:
                        part = conn.recv(65536)
                        if not part:
                            raise BridgeError('ue_closed', 'Unreal Editor closed the connection before it answered (was it closed?).')
                        buf += part
                        o = self._parse(buf, 'command_result')   # JSON が最後まで届くまで読む
                        if o:
                            return o.get('data') or {}
                except socket.timeout:
                    raise BridgeError('ue_timeout', f'Unreal Editor did not answer within {timeout:.0f} s. A dialog may be open in Unreal, or it is busy.', 504)
                except (ConnectionError, OSError) as e:
                    raise BridgeError('ue_closed', f'The connection to Unreal Editor was lost (error {getattr(e, "winerror", None) or e.errno}). It may have been closed.')
            finally:
                try:
                    self._cast(udp, 'close_connection', node_id)
                except OSError:
                    pass
                for k in (conn, lst, udp):
                    if k:
                        k.close()


def ue_process_count():
    """動いている Unreal Editor の数 (「UE が無い」と「Remote Execution がオフ」を分けるため)。分からなければ None。"""
    try:
        if sys.platform == 'win32':   # Toolhelp のスナップショット (tasklist は PC によって 10 秒以上かかる)
            import ctypes
            from ctypes import wintypes

            class PE(ctypes.Structure):
                _fields_ = [('dwSize', wintypes.DWORD), ('cntUsage', wintypes.DWORD), ('th32ProcessID', wintypes.DWORD),
                            ('th32DefaultHeapID', ctypes.c_size_t), ('th32ModuleID', wintypes.DWORD), ('cntThreads', wintypes.DWORD),
                            ('th32ParentProcessID', wintypes.DWORD), ('pcPriClassBase', ctypes.c_long), ('dwFlags', wintypes.DWORD),
                            ('szExeFile', ctypes.c_wchar * 260)]
            k = ctypes.WinDLL('kernel32', use_last_error=True)
            k.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
            k.Process32FirstW.argtypes = k.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PE)]
            k.CloseHandle.argtypes = [wintypes.HANDLE]
            h = k.CreateToolhelp32Snapshot(2, 0)
            if h == wintypes.HANDLE(-1).value:
                return None
            n, e = 0, PE()
            e.dwSize = ctypes.sizeof(PE)
            ok = k.Process32FirstW(h, ctypes.byref(e))
            while ok:
                x = e.szExeFile.lower()
                n += x == 'unrealeditor.exe' or x.startswith('unrealeditor-win64-')
                ok = k.Process32NextW(h, ctypes.byref(e))
            k.CloseHandle(h)
            return n
        out = subprocess.run(['ps', '-A', '-o', 'comm='], capture_output=True, text=True, timeout=8).stdout
        return sum(1 for l in out.splitlines() if l.strip().rsplit('/', 1)[-1].startswith('UnrealEditor') and 'Cmd' not in l)
    except Exception:
        return None


def origin_allowed(origin, extra):
    if not origin or origin == 'null':
        return False
    if origin in PUBLIC_ORIGINS or origin in extra:
        return True
    try:
        u = urlsplit(origin)
        _ = u.port
    except ValueError:
        return False
    return u.scheme in ('http', 'https') and u.hostname in LOCAL_HOSTS and not u.path and not u.query and '@' not in u.netloc


class Handler(BaseHTTPRequestHandler):
    server_version = 'YTGradeUEBridge/' + VERSION
    sys_version = ''

    def log_message(self, fmt, *args):
        pass

    def _say(self, text):
        print(time.strftime('%H:%M:%S ') + text, flush=True)

    def _send(self, status, obj=None, cors=None, extra=None):
        body = b'' if obj is None else json.dumps(obj).encode('utf-8')
        self.send_response(status)
        if cors:
            self.send_header('Access-Control-Allow-Origin', cors)
        self.send_header('Vary', 'Origin')
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        if obj is not None:
            self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _gate(self, preflight=False):
        """Host と Origin を確かめる。通ればその Origin、だめなら応答を返して None。"""
        port = self.server.server_address[1]
        host = (self.headers.get('Host') or '').strip().lower()
        if host not in tuple(f'{h}:{port}' for h in LOCAL_HOSTS):
            self._send(403, {'error': 'bad_host', 'message': 'Host must be 127.0.0.1 or localhost.'})
            return None
        origin = self.headers.get('Origin')
        if not origin_allowed(origin, self.server.extra_origins):
            self._say(f'refused: origin {origin!r} ({self.command} {self.path})')
            self._send(403, {'error': 'bad_origin', 'message': 'This origin is not allowed to use the bridge.'})
            return None
        if not preflight and self.headers.get(HEADER) != '1':
            self._send(403, {'error': 'bad_header', 'message': f'{HEADER}: 1 is required.'}, origin)
            return None
        return origin

    def do_OPTIONS(self):
        origin = self._gate(preflight=True)
        if not origin:
            return
        self._send(204, None, origin, {
            'Access-Control-Allow-Methods': 'GET, POST',
            'Access-Control-Allow-Headers': f'content-type, {HEADER.lower()}',
            'Access-Control-Allow-Private-Network': 'true',   # Chrome の Private Network Access のプリフライト用
            'Access-Control-Max-Age': '600',
        })

    def do_GET(self):
        origin = self._gate()
        if not origin:
            return
        try:
            if self.path == '/v1/status':
                return self._send(200, {'app': 'yt-grade-ue-bridge', 'version': VERSION, 'api': API}, origin)
            if self.path == '/v1/instances':
                found = self.server.ue.discover()
                inst = [dict({k: d.get(k, '') for k in ('project_name', 'project_root', 'engine_version', 'engine_root', 'user', 'machine')}, id=i) for i, d in found.items()]
                inst.sort(key=lambda d: (d['project_name'].lower(), d['id']))
                return self._send(200, {'instances': inst, 'ue_processes': ue_process_count() if not inst else None}, origin)
            self._send(404, {'error': 'not_found', 'message': 'Unknown path.'}, origin)
        except BridgeError as e:
            self._send(e.status, {'error': e.code, 'message': e.message}, origin)

    def do_POST(self):
        origin = self._gate()
        if not origin:
            return
        try:
            if self.path != '/v1/run':
                raise BridgeError('not_found', 'Unknown path.', 404)
            if (self.headers.get('Content-Type') or '').split(';')[0].strip().lower() != 'application/json':
                raise BridgeError('bad_request', 'Content-Type must be application/json.', 415)
            try:
                n = int(self.headers.get('Content-Length') or '')
            except ValueError:
                raise BridgeError('bad_request', 'Content-Length is required.', 411)
            if n < 2 or n > MAX_BODY:
                raise BridgeError('bad_request', 'The request body is empty or too large.', 413)
            try:
                req = json.loads(self.rfile.read(n).decode('utf-8'))
                node_id, code = req['id'], req['code']
                if not isinstance(node_id, str) or not isinstance(code, str) or not node_id or not code.strip():
                    raise ValueError
            except (ValueError, KeyError, TypeError, UnicodeDecodeError):
                raise BridgeError('bad_request', 'Send {"id": <instance id>, "code": <Python text>}.', 400)
            t = time.monotonic()
            data = self.server.ue.run(node_id, code)
            self._say(f'run: {len(code)} chars from {origin} -> {node_id[:8]}  {"ok" if data.get("success") else "FAILED"}  {time.monotonic() - t:.2f} s')
            self._send(200, {'success': bool(data.get('success')), 'result': data.get('result', ''), 'output': data.get('output') or []}, origin)
        except BridgeError as e:
            self._say(f'error: {e.code}: {e.message}')
            self._send(e.status, {'error': e.code, 'message': e.message}, origin)


def main():
    ap = argparse.ArgumentParser(description='YT Grade Studio - UE bridge: lets the page send color grading values to an open Unreal Editor.')
    ap.add_argument('--port', type=int, default=DEFAULT_PORT, help=f'port on 127.0.0.1 (default {DEFAULT_PORT}; the page expects this one)')
    ap.add_argument('--allow-origin', action='append', default=[], metavar='ORIGIN', help='extra page origin to accept, e.g. https://example.github.io (repeatable)')
    ap.add_argument('--multicast-group', default='239.0.0.1:6766', help='UE: Project Settings > Plugins > Python > Multicast Group Endpoint')
    ap.add_argument('--multicast-bind', default='127.0.0.1', help='UE: Project Settings > Plugins > Python > Multicast Bind Address')
    a = ap.parse_args()
    if sys.version_info < (3, 8):
        sys.exit('Python 3.8 or newer is required.')
    g = a.multicast_group.rsplit(':', 1)
    try:
        srv = ThreadingHTTPServer(('127.0.0.1', a.port), Handler)
    except OSError as e:
        sys.exit(f'Could not listen on 127.0.0.1:{a.port} ({e}).\nThe bridge may already be running in another window. If something else uses the port, close it and start again.')
    srv.daemon_threads = True
    srv.extra_origins = [o.rstrip('/') for o in a.allow_origin]
    srv.ue = RemoteExecution((g[0], int(g[1])), a.multicast_bind)
    print(f'YT Grade Studio - UE bridge {VERSION}')
    print(f'  listening on http://127.0.0.1:{a.port}  (this PC only)')
    print('  accepts pages from: ' + ', '.join(PUBLIC_ORIGINS + srv.extra_origins) + ', http://localhost, http://127.0.0.1')
    print('  In Unreal: Edit > Project Settings > Plugins > Python > Enable Remote Execution must be on.')
    print('  Keep this window open while you use "Send to UE". Close it or press Ctrl+C to stop.\n', flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == '__main__':
    main()
