"""YT Grade Studio - デスクトップ版 (YTGradeStudio.exe) の起動部。標準ライブラリだけで動く。

ダブルクリックで起こすと:
  1. 自分を %LOCALAPPDATA%\\Programs\\YTGradeStudio に写して起こし直し、スタートメニューとデスクトップにショートカットを作る (初回だけ)
  2. ページと UE への橋渡し (ue_bridge.py。run.bat と同じもの) を http://localhost:8765 で配り、既定のブラウザーで開く
  3. タスクバーの右の通知領域にアイコンを出す (左クリック = ページを開く、右クリック = 終了)

ページの中身は exe に固めない。公開ページ (GitHub Pages) の pages.json (ファイルごとの git の blob の id) を見て、
変わったファイルだけを手元のキャッシュに取り、中身を id で確かめてから配る。公開ページを更新すれば、exe のページも同じ版になる。
オフラインや取得の失敗のときは前のキャッシュ、初回は exe に同梱した 1 版ぶんを使う。
exe 自体 (この起動部と橋渡し) の新しい版は、ページの上の帯から入れ替える。

試験用の環境変数 (付けたときだけ効く): YTGS_PORT、YTGS_HOME (キャッシュとログ)、YTGS_INSTALL_DIR、YTGS_SHORTCUT_DIR、
YTGS_PAGES / YTGS_UPDATES (置き場の URL か手元のフォルダー)、YTGS_BROWSER_LOG (ブラウザーを開く代わりに URL をこのファイルに書く)、
YTGS_NO_TRAY、YTGS_QUIET (メッセージの箱を出さずにログだけ)、YTGS_CHECK_SECONDS (新しい版を見に行く間隔。既定 1800)。
"""
import ctypes
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ue_bridge as ub  # noqa: E402

try:
    from ytgs_build_info import COMMIT   # ビルドのときに作る (tools/build_exe.py)
except ImportError:
    COMMIT = ''

APP, TITLE = 'YTGradeStudio', 'YT Grade Studio'
FROZEN = bool(getattr(sys, 'frozen', False))
LOCAL = Path(os.environ.get('LOCALAPPDATA') or Path.home() / 'AppData' / 'Local')
NO_WINDOW = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
MAX_FILE = 64 * 1024 * 1024


def env(name, default=''):
    return os.environ.get('YTGS_' + name) or default


def home():
    return Path(env('HOME') or LOCAL / APP)


def install_dir():
    return Path(env('INSTALL_DIR') or LOCAL / 'Programs' / APP)


def target():
    return install_dir() / (APP + '.exe')


def log(text):
    try:
        print(time.strftime('%Y-%m-%d %H:%M:%S ') + text, flush=True)
    except (OSError, ValueError):
        pass


def alert(text):
    log('message: ' + text.replace('\n', ' / '))
    if os.name == 'nt' and not env('QUIET'):
        ctypes.windll.user32.MessageBoxW(None, text, TITLE, 0x40)


def open_page(url):
    if env('BROWSER_LOG'):
        with open(env('BROWSER_LOG'), 'a', encoding='utf-8') as f:
            f.write(url + '\n')
    else:
        webbrowser.open(url)


def vtuple(v):
    return tuple(int(x) for x in re.findall(r'\d+', str(v))[:4])


def child_env():
    e = dict(os.environ)
    e['PYINSTALLER_RESET_ENVIRONMENT'] = '1'   # 1 ファイルの exe から同じ形の exe を起こすとき、展開先を引き継がせない
    return e


def fetch(base, name, limit, timeout=20, query=''):
    """置き場 (URL か手元のフォルダー) から 1 つ読む。limit を超えたら失敗。"""
    if re.match(r'https?://', base):
        rq = urllib.request.Request(base.rstrip('/') + '/' + urllib.parse.quote(name) + query,
                                    headers={'User-Agent': 'yt-grade-studio-local', 'Cache-Control': 'no-cache'})
        with urllib.request.urlopen(rq, timeout=timeout) as r:
            data = r.read(limit + 1)
    else:
        with open(os.path.join(base, *name.split('/')), 'rb') as f:
            data = f.read(limit + 1)
    if len(data) > limit:
        raise ValueError(f'{name}: too large')
    return data


# ---------------------------------------------------------------- ページのキャッシュ

def git_id(data):
    """git の blob の id (pages.json の値)。公開ページが配るのは、コミットされた blob の中身そのもの。"""
    return hashlib.sha1(b'blob %d\0' % len(data) + data).hexdigest()


def safe_rel(k):
    return (isinstance(k, str) and bool(k) and not any(c in k for c in '\\:\0')
            and all(x and not x.startswith('.') and not x.endswith(('.', ' ')) for x in k.split('/')))


def check_manifest(m):
    """pages.json の形を確かめる。おかしければ ValueError。"""
    if not isinstance(m, dict) or not re.fullmatch(r'\d{12}', str(m.get('version', ''))):
        raise ValueError('pages.json: no version')
    files, lazy = m.get('files'), m.get('lazy', [])
    if not isinstance(files, dict) or 'index.html' not in files or len(files) > 5000:
        raise ValueError('pages.json: bad file list')
    if not isinstance(lazy, list) or not all(isinstance(x, str) for x in lazy):
        raise ValueError('pages.json: bad lazy list')
    for k, v in files.items():
        if not safe_rel(k) or not re.fullmatch(r'[0-9a-f]{40}', str(v)):
            raise ValueError(f'pages.json: bad entry {k!r}')
    return {'version': str(m['version']), 'files': files, 'lazy': lazy}


class PageCache:
    """<root>/blobs/<id> に中身、<root>/manifest.json に今配っている版、<root>/staged.json に取り終えた次の版。
    版を切り替えるのは、その版の必要なファイル (lazy 以外) が全部そろって id が合ってから。lazy (参考写真) は使うときに取る。"""

    def __init__(self, root, source, bundle=None):
        self.root, self.source, self.bundle = Path(root), source, Path(bundle) if bundle else None
        self.blobs = self.root / 'blobs'
        self.active = self.staged = None
        self.lock = threading.Lock()

    def _read(self, path):
        try:
            return check_manifest(json.loads(Path(path).read_text('utf-8')))
        except (OSError, ValueError):
            return None

    def _write(self, name, m):
        tmp = self.root / (name + '.tmp')
        tmp.write_text(json.dumps(m), 'utf-8')
        os.replace(tmp, self.root / name)

    def _find(self, h):
        for d in (self.blobs, self.bundle / 'blobs' if self.bundle else None):
            if d and (d / h).is_file():
                return d / h
        return None

    def _core(self, m):
        return [k for k in m['files'] if not any(k.startswith(x) for x in m['lazy'])]

    def _complete(self, m):
        return all(self._find(m['files'][k]) for k in self._core(m))

    def load(self):
        self.blobs.mkdir(parents=True, exist_ok=True)
        a = self._read(self.root / 'manifest.json')
        if a and not self._complete(a):
            a = None
        b = self._read(self.bundle / 'manifest.json') if self.bundle else None
        if b and self._complete(b) and (not a or b['version'] > a['version']):
            a = b
        s = self._read(self.root / 'staged.json')
        self.active = a
        self.staged = s if s and self._complete(s) and (not a or s['version'] > a['version']) else None
        return a is not None

    def _get(self, m, rel):
        h = m['files'][rel]
        data = fetch(self.source, rel, MAX_FILE, query='?v=' + m['version'])
        if git_id(data) != h:
            raise ValueError(f'{rel}: the content is not the one of version {m["version"]}')
        tmp = self.blobs / f'{h}.{os.getpid()}.{threading.get_ident()}.tmp'
        tmp.write_bytes(data)
        os.replace(tmp, self.blobs / h)
        return self.blobs / h

    def resolve(self, rel):
        """配るファイル: (パス, id)。今の版に無い・取れない・中身が合わないなら None。"""
        m = self.active
        h = m and m['files'].get(rel)
        if not h:
            return None
        p = self._find(h)
        if p is None:
            try:
                p = self._get(m, rel)
            except Exception as e:  # noqa: BLE001
                log(f'page: could not get {rel}: {e}')
                return None
        return p, h

    def check(self):
        """公開側の版を見る。新しければ必要なファイルを全部取り、確かめてから「次の版」にする (切り替えは activate)。"""
        m = check_manifest(json.loads(fetch(self.source, 'pages.json', 2 * 1024 * 1024, query=f'?t={int(time.time())}')))
        cur = self.staged or self.active
        if cur and m['version'] <= cur['version']:
            return False
        for k in self._core(m):
            if not self._find(m['files'][k]):
                self._get(m, k)
        if ub.page_version(self._find(m['files']['index.html']).read_text('utf-8', 'replace')) != m['version']:
            raise ValueError('pages.json and index.html are of different versions')
        with self.lock:
            self._write('staged.json', m)
            self.staged = m
        log(f'page: version {m["version"]} is ready')
        return True

    def activate(self):
        with self.lock:
            s = self.staged
            if not s:
                return False
            self._write('manifest.json', s)
            self.active, self.staged = s, None
            try:
                (self.root / 'staged.json').unlink()
            except OSError:
                pass
        log(f'page: now serving version {s["version"]}')
        return True

    def sweep(self):
        keep = {h for m in (self.active, self.staged) if m for h in m['files'].values()}
        for p in self.blobs.iterdir():
            try:
                if (p.name not in keep and p.suffix != '.tmp') or (p.suffix == '.tmp' and time.time() - p.stat().st_mtime > 3600):
                    p.unlink()
            except OSError:
                pass

    def prefetch(self, stop):
        """lazy のファイルを、あとでオフラインでも使えるように静かに取っておく。"""
        m = self.active
        for k in m['files']:
            if stop.is_set() or self.active is not m:
                return
            if not self._find(m['files'][k]):
                try:
                    self._get(m, k)
                except Exception:  # noqa: BLE001
                    return
                stop.wait(0.05)


# ---------------------------------------------------------------- 決めた場所に置く

def version_of(exe):
    out = home() / f'version_{os.getpid()}.json'
    try:
        subprocess.run([str(exe), '--version-json', str(out)], timeout=90, env=child_env(), creationflags=NO_WINDOW)
        return json.loads(out.read_text('utf-8')).get('version') or '0'
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return '0'
    finally:
        try:
            out.unlink()
        except OSError:
            pass


def copy_exe(src, dst):
    tmp = dst.with_name(dst.name + '.install')
    try:
        dst.parent.mkdir(parents=True, exist_ok=True)
        with open(src, 'rb') as a, open(tmp, 'wb') as b:
            while True:
                buf = a.read(1 << 20)
                if not buf:
                    break
                b.write(buf)
        os.replace(tmp, dst)   # 動いている exe は置き換えられない: そのときは写さない
        return True
    except OSError:
        try:
            tmp.unlink()
        except OSError:
            pass
        return False


def shortcuts(exe):
    """スタートメニューとデスクトップにショートカット (失敗しても止めない)。"""
    q = lambda s: str(s).replace("'", "''")  # noqa: E731
    test = env('SHORTCUT_DIR')
    dirs = (f"(Join-Path '{q(test)}' 'Programs'), (Join-Path '{q(test)}' 'Desktop')" if test
            else "[Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop')")
    ps = ("$s = New-Object -ComObject WScript.Shell; "
          f"foreach ($d in @({dirs})) {{ New-Item -ItemType Directory -Force $d | Out-Null; "
          f"$l = $s.CreateShortcut((Join-Path $d '{TITLE}.lnk')); $l.TargetPath = '{q(exe)}'; "
          f"$l.WorkingDirectory = '{q(exe.parent)}'; $l.Description = '{TITLE}'; $l.Save() }}")
    try:
        subprocess.run(['powershell', '-NoProfile', '-NonInteractive', '-Command', ps], capture_output=True, timeout=60, creationflags=NO_WINDOW)
    except (OSError, subprocess.TimeoutExpired):
        pass


def place():
    """ダブルクリックで起こしたとき: 起こすべき決めた場所の exe (自分がそれなら None)。無ければ・自分が新しければ写す。"""
    if os.name != 'nt' or not FROZEN:
        return None
    me, t = Path(sys.executable).resolve(), target()
    try:
        if os.path.normcase(str(me)) == os.path.normcase(str(t.resolve())):
            return None
    except OSError:
        return None
    copied = False
    if not t.exists():
        copied = copy_exe(me, t)
        if not copied:
            return None   # 写せなければ、自分で動く
    elif vtuple(ub.VERSION) > vtuple(version_of(t)):
        copied = copy_exe(me, t)
    if copied:
        shortcuts(t)
        log(f'installed {ub.VERSION} to {t}')
    return t


# ---------------------------------------------------------------- 動いているあいだ

class App:
    """ページから見える exe の状態と操作 (ue_bridge の /v1/status の exe と、POST /v1/app/…)。"""

    def __init__(self, cache):
        self.cache = cache
        self.update = None      # 新しい exe: {'version', 'file', 'size', 'sha256'}
        self.busy = self.error = ''
        self.quit = threading.Event()

    def page_version(self):
        return self.cache.active['version']

    def state(self):
        s = self.cache.staged
        return {'version': ub.VERSION, 'commit': COMMIT, 'update': self.update and self.update['version'],
                'page_ready': s['version'] if s else None, 'busy': self.busy, 'error': self.error}

    def command(self, cmd):
        if cmd == 'pages':      # 取り終えた次の版のページに切り替える (ページはこのあと読み直す)
            return 200, {'ok': self.cache.activate(), 'current': self.page_version()}
        if cmd == 'quit':
            threading.Timer(0.3, self.quit.set).start()
            return 200, {'ok': True}
        if cmd == 'update':
            if not self.update:
                return 409, {'error': 'no_update', 'message': 'There is no newer version.'}
            if not self.busy:
                self.busy, self.error = 'update', ''
                threading.Thread(target=self._update, daemon=True).start()
            return 202, {'ok': True, 'version': self.update['version']}
        return 404, {'error': 'not_found', 'message': 'Unknown path.'}

    def check_update(self):
        """置き場の latest.json を見る。今より新しい exe があれば update に入れる (入れ替えるのは人が帯を押したとき)。"""
        try:
            j = json.loads(fetch(env('UPDATES', UPDATES), 'latest.json', 65536, query=f'?t={int(time.time())}'))
            u = {'version': str(j['version']), 'file': str(j['file']), 'size': int(j['size']), 'sha256': str(j['sha256']).lower()}
            if (not re.fullmatch(r'\d+(\.\d+){1,3}', u['version']) or not re.fullmatch(r'[\w.\-]+\.exe', u['file'])
                    or not re.fullmatch(r'[0-9a-f]{64}', u['sha256']) or not 100_000 < u['size'] < 400_000_000):
                raise ValueError('bad latest.json')
        except Exception:  # noqa: BLE001  置き場が無い・オフライン: 何もしない
            return
        if vtuple(u['version']) > vtuple(ub.VERSION):
            if not self.update or self.update['version'] != u['version']:
                log(f'update: version {u["version"]} is available')
            self.update = u

    def _update(self):
        new = None
        try:
            if not FROZEN:
                raise RuntimeError('Only the installed app can update itself.')
            u, me = self.update, Path(sys.executable).resolve()
            new, old = me.with_name(me.name + '.new'), me.with_name(me.name + '.old')
            base, h, n = env('UPDATES', UPDATES), hashlib.sha256(), 0
            if re.match(r'https?://', base):
                src = urllib.request.urlopen(urllib.request.Request(base.rstrip('/') + '/' + urllib.parse.quote(u['file']),
                                                                    headers={'User-Agent': 'yt-grade-studio-local'}), timeout=30)
            else:
                src = open(os.path.join(base, u['file']), 'rb')
            with src, open(new, 'wb') as f:
                while True:
                    buf = src.read(1 << 20)
                    if not buf:
                        break
                    n += len(buf)
                    if n > u['size']:
                        raise RuntimeError('The download is larger than announced.')
                    h.update(buf)
                    f.write(buf)
            if n != u['size'] or h.hexdigest() != u['sha256']:
                raise RuntimeError('The download is incomplete or does not match (size / sha256).')
            if version_of(new) != u['version']:
                raise RuntimeError('The downloaded file does not report the announced version.')
            try:
                old.unlink()
            except OSError:
                pass
            os.replace(me, old)             # 動いている exe も名前は変えられる
            try:
                os.replace(new, me)
            except OSError:
                os.replace(old, me)
                raise
            log(f'update: replaced {ub.VERSION} with {u["version"]}, restarting')
            subprocess.Popen([str(me), '--after', str(os.getpid())], env=child_env(), close_fds=True,
                             creationflags=getattr(subprocess, 'DETACHED_PROCESS', 0) | getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0))
            self.quit.set()
        except Exception as e:  # noqa: BLE001
            log(f'update: failed: {e}')
            self.error, self.busy = f'Update failed: {e}', ''
            try:
                if new:
                    new.unlink()
            except OSError:
                pass


UPDATES = 'https://github.com/tomosud/yt-grade-studio/releases/latest/download/'


def tray(app, url):
    """通知領域のアイコン。左クリック = ページを開く、右クリック = メニュー (開く / 終了)。app.quit で終わる。"""
    from ctypes import wintypes as w
    user32, shell32 = ctypes.WinDLL('user32'), ctypes.WinDLL('shell32')
    kernel32 = ctypes.WinDLL('kernel32')
    LRESULT = ctypes.c_ssize_t
    WNDPROC = ctypes.WINFUNCTYPE(LRESULT, w.HWND, w.UINT, w.WPARAM, w.LPARAM)

    class WNDCLASS(ctypes.Structure):
        _fields_ = [('style', w.UINT), ('lpfnWndProc', WNDPROC), ('cbClsExtra', ctypes.c_int), ('cbWndExtra', ctypes.c_int),
                    ('hInstance', w.HINSTANCE), ('hIcon', w.HICON), ('hCursor', w.HANDLE), ('hbrBackground', w.HBRUSH),
                    ('lpszMenuName', w.LPCWSTR), ('lpszClassName', w.LPCWSTR)]

    class NID(ctypes.Structure):
        _fields_ = [('cbSize', w.DWORD), ('hWnd', w.HWND), ('uID', w.UINT), ('uFlags', w.UINT), ('uCallbackMessage', w.UINT),
                    ('hIcon', w.HICON), ('szTip', w.WCHAR * 128), ('dwState', w.DWORD), ('dwStateMask', w.DWORD),
                    ('szInfo', w.WCHAR * 256), ('uVersion', w.UINT), ('szInfoTitle', w.WCHAR * 64), ('dwInfoFlags', w.DWORD),
                    ('guidItem', ctypes.c_byte * 16), ('hBalloonIcon', w.HICON)]

    def sig(fn, res, *args):
        fn.restype, fn.argtypes = res, list(args)
        return fn
    DefWindowProc = sig(user32.DefWindowProcW, LRESULT, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
    CreateWindowEx = sig(user32.CreateWindowExW, w.HWND, w.DWORD, w.LPCWSTR, w.LPCWSTR, w.DWORD, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                         ctypes.c_int, w.HWND, w.HMENU, w.HINSTANCE, w.LPVOID)
    PostMessage = sig(user32.PostMessageW, w.BOOL, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
    GetMessage = sig(user32.GetMessageW, ctypes.c_int, ctypes.POINTER(w.MSG), w.HWND, w.UINT, w.UINT)
    AppendMenu = sig(user32.AppendMenuW, w.BOOL, w.HMENU, w.UINT, ctypes.c_size_t, w.LPCWSTR)
    TrackPopupMenu = sig(user32.TrackPopupMenu, ctypes.c_int, w.HMENU, w.UINT, ctypes.c_int, ctypes.c_int, ctypes.c_int, w.HWND, w.LPVOID)
    Notify = sig(shell32.Shell_NotifyIconW, w.BOOL, w.DWORD, ctypes.POINTER(NID))
    sig(user32.RegisterClassW, w.ATOM, ctypes.POINTER(WNDCLASS))
    sig(user32.CreatePopupMenu, w.HMENU)
    sig(user32.DestroyMenu, w.BOOL, w.HMENU)
    sig(user32.SetForegroundWindow, w.BOOL, w.HWND)
    sig(user32.LoadIconW, w.HICON, w.HINSTANCE, w.LPVOID)
    sig(kernel32.GetModuleHandleW, w.HMODULE, w.LPCWSTR)
    sig(shell32.ExtractIconExW, w.UINT, w.LPCWSTR, ctypes.c_int, ctypes.POINTER(w.HICON), ctypes.POINTER(w.HICON), w.UINT)
    WM_TRAY, WM_STOP, created = 0x8001, 0x8002, user32.RegisterWindowMessageW('TaskbarCreated')

    icon = w.HICON()
    if not shell32.ExtractIconExW(sys.executable, 0, None, ctypes.byref(icon), 1) or not icon.value:
        icon = w.HICON(user32.LoadIconW(None, 32512))
    nid = NID()
    nid.cbSize, nid.uID, nid.uFlags, nid.uCallbackMessage, nid.hIcon = ctypes.sizeof(NID), 1, 0x1 | 0x2 | 0x4, WM_TRAY, icon
    nid.szTip = f'{TITLE} ({url})'[:127]

    def menu(hwnd):
        m, pt = user32.CreatePopupMenu(), w.POINT()
        AppendMenu(m, 0, 1, f'Open {TITLE}')
        AppendMenu(m, 0x800, 0, None)
        AppendMenu(m, 0, 2, 'Quit')
        user32.GetCursorPos(ctypes.byref(pt))
        user32.SetForegroundWindow(hwnd)
        cmd = TrackPopupMenu(m, 0x100 | 0x2, pt.x, pt.y, 0, hwnd, None)   # TPM_RETURNCMD | TPM_RIGHTBUTTON
        user32.DestroyMenu(m)
        if cmd == 1:
            open_page(url)
        elif cmd == 2:
            app.quit.set()

    def proc(hwnd, msg, wp, lp):
        if msg == WM_TRAY:
            if lp == 0x0202:      # WM_LBUTTONUP
                open_page(url)
            elif lp == 0x0205:    # WM_RBUTTONUP
                menu(hwnd)
            return 0
        if msg == created:        # エクスプローラーが起動し直した: アイコンを出し直す
            Notify(0, ctypes.byref(nid))
            return 0
        if msg == WM_STOP:
            Notify(2, ctypes.byref(nid))
            user32.PostQuitMessage(0)
            return 0
        return DefWindowProc(hwnd, msg, wp, lp)

    wc, inst = WNDCLASS(), kernel32.GetModuleHandleW(None)
    wc.lpfnWndProc, wc.hInstance, wc.lpszClassName = WNDPROC(proc), inst, APP + 'Tray'
    user32.RegisterClassW(ctypes.byref(wc))
    hwnd = CreateWindowEx(0, wc.lpszClassName, TITLE, 0, 0, 0, 0, 0, None, None, inst, None)
    if not hwnd:
        raise OSError('no window')
    nid.hWnd = hwnd
    Notify(0, ctypes.byref(nid))
    threading.Thread(target=lambda: (app.quit.wait(), PostMessage(hwnd, WM_STOP, 0, 0)), daemon=True).start()
    msg = w.MSG()
    while GetMessage(ctypes.byref(msg), None, 0, 0) > 0:
        user32.TranslateMessage(ctypes.byref(msg))
        user32.DispatchMessageW(ctypes.byref(msg))


def main(argv=None):
    a = list(sys.argv[1:] if argv is None else argv)
    if a[:1] == ['--version-json'] and len(a) == 2:
        Path(a[1]).write_text(json.dumps({'version': ub.VERSION, 'commit': COMMIT}), 'utf-8')
        return 0
    home().mkdir(parents=True, exist_ok=True)
    if FROZEN or sys.stdout is None:   # 窓の無い exe: 出力はログのファイルへ
        logf = home() / 'app.log'
        if logf.exists() and logf.stat().st_size > 1_000_000:
            os.replace(logf, logf.with_suffix('.old.log'))
        sys.stdout = sys.stderr = open(logf, 'a', buffering=1, encoding='utf-8', errors='replace')
    after = '--after' in a
    if not after:
        t = place()
        if t:
            subprocess.Popen([str(t)], env=child_env(), close_fds=True)
            return 0
    port = int(env('PORT', str(ub.PAGE_PORT)))
    url = f'http://localhost:{port}/'
    if after:   # 更新のあとの起こし直し: 前の exe がポートを放すのを待つ
        for _ in range(60):
            if ub.probe(port) is None:
                break
            time.sleep(0.5)
    there = ub.probe(port)
    if isinstance(there, dict) and there.get('page'):   # もう動いている (この exe か run.bat): ページを開くだけ
        log(f'already running on port {port}: opening the page')
        open_page(url)
        return 0
    if there is not None:
        alert(f'Port {port} on this PC is used by another program (maybe an older run.bat window, or ue_bridge.bat).\n\nClose that window, then start {TITLE} again.')
        return 3
    if FROZEN:
        try:
            Path(sys.executable + '.old').unlink()
        except OSError:
            pass
    log(f'{TITLE} {ub.VERSION} ({COMMIT or "dev"}) starting on port {port}')
    bundle = Path(getattr(sys, '_MEIPASS', '')) / 'pages' if FROZEN else env('BUNDLE')
    cache = PageCache(home() / 'pages', env('PAGES', ub.PUBLIC_PAGE), bundle or None)
    have = cache.load()

    def look():
        try:
            cache.check()
        except Exception as e:  # noqa: BLE001  オフライン・公開側が更新の途中: 今のキャッシュのまま
            log(f'page: no update ({e})')
    first = threading.Thread(target=look, daemon=True)
    first.start()
    first.join(8 if have else 120)   # 起動を待たせるのは少しだけ。間に合わなかった版は、取り終えたらページの帯で知らせる
    cache.activate()
    if not cache.active:
        alert(f'{TITLE} could not get its page (no connection?). Connect to the internet and start it again.')
        return 4
    app = App(cache)
    try:
        srv = ub.Server(('127.0.0.1', port), ub.Handler)
    except OSError as e:
        alert(f'Could not open port {port} on this PC: {e}')
        return 3
    srv.page, srv.cache, srv.app = True, cache, app
    srv.ue = ub.RemoteExecution(('239.0.0.1', 6766), '127.0.0.1')
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    log(f'serving page version {app.page_version()} at {url}')
    if not after and not env('NO_BROWSER'):
        open_page(url)

    def background():
        app.check_update()
        cache.sweep()
        threading.Thread(target=cache.prefetch, args=(app.quit,), daemon=True).start()
        while not app.quit.wait(float(env('CHECK_SECONDS', '1800'))):
            look()
            app.check_update()
    threading.Thread(target=background, daemon=True).start()
    try:
        if os.name == 'nt' and not env('NO_TRAY'):
            tray(app, url)
        else:
            app.quit.wait()
    except Exception as e:  # noqa: BLE001
        log(f'tray: {e}')
        app.quit.wait()
    log('stopping')
    srv.shutdown()
    srv.server_close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
