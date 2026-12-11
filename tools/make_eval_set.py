"""逆グレーディングの評価用データを作る。

素の画像 (Places365 val など) にランダムな既知のグレードを掛け、
  cases/NNNN_graded.rgb   256x256x3 uint8 (グレーディング済み = 入力)
  cases/NNNN_neutral.rgb  256x256x3 uint8 (正解)
  cases/NNNN_canon.f32    17^3 x 3 float32 (CanonCGT の正規化 LUT、[b][g][r][ch])
  cases/index.json
を書き出す。指標の計算は tools/eval_degrade.js (ブラウザと同じ JS のコード) で行う。

  python tools/make_eval_set.py --images <work>/places_val --onnx models/canoncgt_canon.onnx --out <work>/eval --n 300
"""
import argparse, glob, json, os
import numpy as np
from PIL import Image
import onnxruntime as ort

p = argparse.ArgumentParser()
p.add_argument('--images', required=True); p.add_argument('--onnx', required=True); p.add_argument('--out', required=True)
p.add_argument('--n', type=int, default=300); p.add_argument('--seed', type=int, default=7)
a = p.parse_args()
rng = np.random.default_rng(a.seed)
LUM = np.array([0.2126, 0.7152, 0.0722], np.float32)


def hue_vec(deg, mag):  # 色相方向の RGB オフセット (合計 0)
    t = np.deg2rad(deg)
    return (mag * np.cos(t - np.arange(3) * 2 * np.pi / 3)).astype(np.float32)


def random_grade():
    """sRGB 値に掛けるグレード (アプリのモデルに近い: ゲイン/リフト/ガンマ → コントラスト → スプリットトーン → 彩度 → フェード)"""
    kind = rng.choice(['identity', 'mild', 'strong', 'teal_orange', 'bleach', 'fade', 'tint'], p=[0.08, 0.27, 0.2, 0.15, 0.1, 0.1, 0.1])
    g = dict(kind=str(kind), gain=np.ones(3, np.float32), lift=np.zeros(3, np.float32), gamma=np.ones(3, np.float32), contrast=1.0, pivot=0.45,
             sh=np.zeros(3, np.float32), hi=np.zeros(3, np.float32), sat=1.0, fade=0.0, white=1.0)
    if kind == 'identity': return g
    s = 0.5 if kind == 'mild' else 1.0
    g['gain'] = np.exp(rng.normal(0, 0.10 * s, 3)).astype(np.float32) * np.exp(rng.normal(0, 0.12 * s))
    g['gamma'] = np.exp(rng.normal(0, 0.08 * s, 3)).astype(np.float32) * np.exp(rng.normal(0, 0.12 * s))
    g['lift'] = rng.normal(0, 0.02 * s, 3).astype(np.float32)
    g['contrast'] = float(np.exp(rng.normal(0.05, 0.18 * s)))
    g['sat'] = float(np.clip(np.exp(rng.normal(0, 0.25 * s)), 0.3, 1.7))
    if kind == 'teal_orange':
        m = rng.uniform(0.04, 0.12); g['sh'] = hue_vec(rng.uniform(190, 230), m); g['hi'] = hue_vec(rng.uniform(15, 45), m * rng.uniform(0.6, 1.2))
    elif kind == 'bleach':
        g['sat'] = float(rng.uniform(0.3, 0.65)); g['contrast'] = float(rng.uniform(1.15, 1.5))
    elif kind == 'fade':
        g['fade'] = float(rng.uniform(0.03, 0.12)); g['white'] = float(rng.uniform(0.88, 1.0)); g['sh'] = hue_vec(rng.uniform(0, 360), rng.uniform(0, 0.05))
    elif kind == 'tint':
        g['sh'] = hue_vec(rng.uniform(0, 360), rng.uniform(0.03, 0.10)); g['hi'] = hue_vec(rng.uniform(0, 360), rng.uniform(0.03, 0.10))
    elif kind == 'strong' and rng.random() < 0.5:
        g['sh'] = hue_vec(rng.uniform(0, 360), rng.uniform(0, 0.08)); g['hi'] = hue_vec(rng.uniform(0, 360), rng.uniform(0, 0.08))
    return g


def apply_grade(x, g):  # x: [..., 3] float 0..1
    v = np.clip(x * g['gain'] + g['lift'] * (1 - x), 0, 1) ** (1 / g['gamma'])
    v = np.clip((v - g['pivot']) * g['contrast'] + g['pivot'], 0, 1)
    y = (v @ LUM)[..., None]
    v = v + g['sh'] * (1 - y) ** 2 + g['hi'] * y ** 2          # スプリットトーン
    y = (v @ LUM)[..., None]
    v = y + (v - y) * g['sat']
    v = g['fade'] + v * (g['white'] - g['fade'])                # 黒浮き / 白の抑え
    return np.clip(v, 0, 1)


def lut_apply(L, x):  # L: [N,N,N,3] ([b][g][r]) 三線形
    N = L.shape[0]; f = np.clip(x, 0, 1) * (N - 1); i = np.minimum(f.astype(int), N - 2); t = f - i
    r, gg, b = i[..., 0], i[..., 1], i[..., 2]; tr, tg, tb = [t[..., k:k + 1] for k in range(3)]
    at = lambda db, dg, dr: L[b + db, gg + dg, r + dr]
    c0 = (at(0, 0, 0) * (1 - tr) + at(0, 0, 1) * tr) * (1 - tg) + (at(0, 1, 0) * (1 - tr) + at(0, 1, 1) * tr) * tg
    c1 = (at(1, 0, 0) * (1 - tr) + at(1, 0, 1) * tr) * (1 - tg) + (at(1, 1, 0) * (1 - tr) + at(1, 1, 1) * tr) * tg
    return c0 * (1 - tb) + c1 * tb


files = sorted(glob.glob(os.path.join(a.images, '**', '*.jpg'), recursive=True))
files = [files[i] for i in rng.permutation(len(files))[:a.n]]
sess = ort.InferenceSession(a.onnx, providers=['CPUExecutionProvider'])
os.makedirs(os.path.join(a.out, 'cases'), exist_ok=True)
index, sheet = [], []
for n, f in enumerate(files):
    im = np.asarray(Image.open(f).convert('RGB').resize((256, 256), Image.BICUBIC), np.float32) / 255
    g = random_grade()
    graded = np.round(apply_grade(im, g) * 255).astype(np.uint8)
    # 動画の圧縮を模して JPEG を 1 回通す
    tmp = os.path.join(a.out, '_tmp.jpg'); Image.fromarray(graded).save(tmp, quality=int(rng.integers(70, 93)))
    graded = np.asarray(Image.open(tmp).convert('RGB'))
    small = np.asarray(Image.fromarray(graded).resize((224, 224), Image.BILINEAR), np.float32) / 255
    lut = sess.run(None, {'image': small.transpose(2, 0, 1)[None]})[0].astype(np.float32)
    base = os.path.join(a.out, 'cases', f'{n:04d}')
    graded.tofile(base + '_graded.rgb'); np.round(im * 255).astype(np.uint8).tofile(base + '_neutral.rgb'); lut.tofile(base + '_canon.f32')
    index.append(dict(id=f'{n:04d}', kind=g['kind'], src=os.path.basename(f)))
    if n < 24:
        canon = np.clip(lut_apply(lut, graded.astype(np.float32) / 255), 0, 1)
        sheet.append(np.concatenate([graded, np.round(canon * 255).astype(np.uint8), np.round(im * 255).astype(np.uint8)], 1))
json.dump(index, open(os.path.join(a.out, 'cases', 'index.json'), 'w'))
rows = [np.concatenate(sheet[i:i + 2], 1) for i in range(0, len(sheet), 2)]
Image.fromarray(np.concatenate(rows, 0)).save(os.path.join(a.out, 'sheet.jpg'), quality=88)
print('wrote', len(index), 'cases; sheet columns = graded | CanonCGT | ground truth')
