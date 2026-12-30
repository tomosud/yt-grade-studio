"""キャッシュバスター: index.html の ?v=... を今の時刻に書き換える。コミットの前に実行する。
    python tools/bump_version.py
style.css / colorlab.js / uegrade.js / lutfit.js / app.js / live.js / hist.js の読み込みに付く ?v= を更新する。app.js は自分の ?v= を読んで、
モデル (models/degrade.onnx) と参照写真 (refs/) の URL にも同じ値を付けるので、ここを変えれば全部が読み直される。
match.html (Look Match) の ?v= も同じ値にする。2 つのページどうしのリンクにも付ける (GitHub Pages は HTML を 10 分覚えるため)。
そのあと pages.json (版と、ページのファイルごとの git の blob の id) を作り直す。デスクトップ版 (YTGradeStudio.exe) は公開ページの
pages.json を見て、変わったファイルだけを取り、中身を id で確かめてから配る (bridge/desktop.py)。"""
import re, time, pathlib
p = pathlib.Path(__file__).resolve().parent.parent / 'index.html'
s = p.read_bytes().decode('utf-8'); v = time.strftime('%Y%m%d%H%M')
s2, n = re.subn(r'\?v=[0-9A-Za-z]+', '?v=' + v, s)
if n != 8: raise SystemExit(f"expected 8 versioned URLs in index.html, found {n}")
q = p.with_name('match.html'); m = q.read_bytes().decode('utf-8'); m2, k = re.subn(r'\?v=[0-9A-Za-z]+', '?v=' + v, m)   # Look Match。部品 (match/*.js) の版は importmap で付ける
mods = {f.name for f in (q.parent / 'match').glob('*.js')} - {'app.js', 'worker.js'}; miss = [f for f in sorted(mods) if f'"./match/{f}?v=' not in m2]
if miss or k != len(mods) + 6: raise SystemExit(f"match.html: importmap is out of date (missing {miss}, {k} versioned URLs, expected {len(mods) + 6})")
p.write_bytes(s2.encode('utf-8')); q.write_bytes(m2.encode('utf-8')); print('version', v)


# ---- pages.json
import json, subprocess, sys
root = p.parent
sys.path.insert(0, str(root / 'bridge'))
import ue_bridge as ub
LAZY = ['refs/']   # 起動に要らないもの (参考写真): exe は使うときに取る
def served(f):
    parts = f.split('/')
    return (not any(x.startswith('.') for x in parts) and parts[0].lower() not in ub.NO_SERVE_DIRS and '.' + f.rsplit('.', 1)[-1].lower() not in ub.NO_SERVE_EXT
            and f != 'pages.json' and not any(c in f for c in '\\:'))
git = lambda *a, **k: subprocess.run(['git', '-c', 'core.quotepath=off', *a], cwd=root, capture_output=True, check=True, **k).stdout
# git に入れた (git add 済みの) ファイルだけを載せる。手元だけの文書の名前を公開しないため。新しいファイルは先に git add する
files = sorted(f for f in git('ls-files', '-z', '--cached').decode('utf-8').split('\0') if f and served(f) and (root / f).is_file())
ids = git('hash-object', '--stdin-paths', input='\n'.join(files).encode('utf-8')).decode().split()   # git add と同じ変換 (改行) をした中身の id = 公開ページが配る中身
assert len(ids) == len(files)
(root / 'pages.json').write_bytes((json.dumps({'version': v, 'lazy': LAZY, 'files': dict(zip(files, ids))}, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8'))
print('pages.json', len(files), 'files')
