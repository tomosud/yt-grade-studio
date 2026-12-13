"""キャッシュバスター: index.html の ?v=... を今の時刻に書き換える。コミットの前に実行する。
    python tools/bump_version.py
style.css / colorlab.js / uegrade.js / lutfit.js / app.js / live.js / hist.js の読み込みに付く ?v= を更新する。app.js は自分の ?v= を読んで、
モデル (models/degrade.onnx) と参照写真 (refs/) の URL にも同じ値を付けるので、ここを変えれば全部が読み直される。"""
import re, time, pathlib
p = pathlib.Path(__file__).resolve().parent.parent / 'index.html'
s = p.read_bytes().decode('utf-8'); v = time.strftime('%Y%m%d%H%M')
s2, n = re.subn(r'\?v=[0-9A-Za-z]+', '?v=' + v, s)
if n != 7: raise SystemExit(f"expected 7 versioned URLs in index.html, found {n}")
p.write_bytes(s2.encode('utf-8')); print('version', v)
