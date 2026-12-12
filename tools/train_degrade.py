"""逆グレーディングのモデルを学習して ONNX に書き出す。

考え方: 素の画像にランダムなグレードを掛けて (グレーディング済み, 素) の対を無限に作り、
グレーディング済みの画像 1 枚から「素に戻す色変換」のパラメータを当てさせる。
色変換は  カーブ(17 点 x RGB) → 3x3 行列 + オフセット → カーブ(17 点 x RGB)  の形に限る。
この形は SVG フィルタでそのまま映像に掛けられ、数式で逆変換できる (= 素 → 元のルックの LUT が作れる)。

出力 (ONNX): image [1,3,224,224] sRGB 0..1  →  params [114] = c1[3x17], m[3x3], b[3], c2[3x17]

  python tools/train_degrade.py --images <work>/places_all --cache <work>/places_256.npy \
      --eval <work>/eval/cases --out models/degrade.onnx --epochs 40
"""
import argparse, glob, json, math, os, time
from concurrent.futures import ThreadPoolExecutor
import numpy as np
import torch, torch.nn as nn, torch.nn.functional as F
import torchvision
from PIL import Image

p = argparse.ArgumentParser()
p.add_argument('--images'); p.add_argument('--cache', required=True); p.add_argument('--eval', required=True); p.add_argument('--out', required=True)
p.add_argument('--skip', type=int, default=3000, help='先頭の何枚を学習から外すか (評価セットの取り出し元)')
p.add_argument('--epochs', type=int, default=40); p.add_argument('--bs', type=int, default=128); p.add_argument('--lr', type=float, default=1e-3)
p.add_argument('--log', default=None)
p.add_argument('--real', default=None, help='実フレームの正解フォルダー (in/<name>.png = 元, fit/<name>.png = 中立, fit/<name>.npy = 元→中立の変換)')
p.add_argument('--init', default=None, help='続きから学習する重み (.pt)')
p.add_argument('--save', default=None, help='重み (.pt) の保存先')
p.add_argument('--real_eval', default=None, help='必ず評価に回す名前の一覧 (1 行 1 名)'); p.add_argument('--real_new', default=None, help='今回足した名前の一覧 (前回の分け方から外す)')
a = p.parse_args()
dev = 'cuda'
K = 16  # カーブの区間数
LUM = torch.tensor([0.2126, 0.7152, 0.0722], device=dev).view(1, 3, 1, 1)


def log(*s):
    line = ' '.join(str(x) for x in s); print(line, flush=True)
    if a.log: open(a.log, 'a', encoding='utf8').write(line + '\n')


# ---------- data ----------
if not os.path.exists(a.cache):
    files = sorted(glob.glob(os.path.join(a.images, '*.jpg')))[a.skip:]
    def load(f): return np.asarray(Image.open(f).convert('RGB').resize((256, 256), Image.BICUBIC), np.uint8)
    with ThreadPoolExecutor(16) as ex: arr = np.stack(list(ex.map(load, files)))
    np.save(a.cache, arr)
data = torch.from_numpy(np.load(a.cache)).to(dev)  # [N,256,256,3] uint8
log('train images', tuple(data.shape))


# ---------- random grades (GPU) ----------
def hue_vec(deg, mag):
    t = deg * math.pi / 180
    return torch.stack([mag * torch.cos(t - i * 2 * math.pi / 3) for i in range(3)], 1)  # [B,3]


def pwl(x, knots):
    """x: [B,3,H,W] 0..1, knots: [B,3,K+1] → 等間隔の折れ線"""
    n = knots.shape[-1] - 1
    f = x.clamp(0, 1) * n; i = f.floor().clamp(max=n - 1).long(); t = f - i
    B, C, H, W = x.shape
    k0 = torch.gather(knots, 2, i.view(B, C, -1)).view(B, C, H, W); k1 = torch.gather(knots, 2, (i + 1).view(B, C, -1)).view(B, C, H, W)
    return k0 + (k1 - k0) * t


def random_grade(x, heavy_p=0.35):
    B = x.shape[0]; r = lambda *s: torch.rand(*s, device=dev); nrm = lambda *s: torch.randn(*s, device=dev)
    v = lambda t: t.view(B, -1, 1, 1)
    s = (0.15 + 1.1 * r(B)) * (r(B) > 0.08)                       # 全体の強さ。8% は無変換
    on = lambda prob: (r(B) < prob).float() * (s > 0)
    hv = (r(B) < heavy_p).float() * (s > 0)                       # 映画的な強いルック (色の被せ・ローキー)
    # 色の被せ: 1 色のフィルタを掛けたように他のチャンネルを落とす。暗く落とすローキーも混ぜる
    wash = 1 + hue_vec(r(B) * 360, (0.1 + 0.4 * r(B)) * hv); wash = wash / wash.amax(1, keepdim=True)
    dark = torch.exp(-nrm(B).abs() * 0.45 * hv * (r(B) < 0.6).float())
    x = x * v(wash) * v(dark)
    gain = torch.exp(nrm(B, 3) * 0.10 * s[:, None] + nrm(B, 1) * 0.13 * s[:, None])
    gamma = torch.exp(nrm(B, 3) * 0.08 * s[:, None] + nrm(B, 1) * 0.13 * s[:, None])
    lift = nrm(B, 3) * 0.02 * s[:, None]
    y = (x * v(gain) + v(lift) * (1 - x)).clamp(0, 1).pow(1 / v(gamma))
    con = torch.exp(0.05 * s + nrm(B) * 0.2 * s); piv = 0.35 + 0.2 * r(B)
    lin = ((y - v(piv)) * v(con) + v(piv))
    sig = torch.sigmoid((y - v(piv)) * v(con) * 5); lo = torch.sigmoid(-v(piv) * v(con) * 5); hi = torch.sigmoid((1 - v(piv)) * v(con) * 5)
    y = torch.where(v(on(0.4)) > 0, (sig - lo) / (hi - lo), lin).clamp(0, 1)
    # ランダムな単調カーブ (チャンネル共通 or 別)
    inc = torch.exp(nrm(B, 3, 6) * 0.35 * s[:, None, None]); same = (r(B, 1, 1) < 0.5).float(); inc = same * inc[:, :1] + (1 - same) * inc
    kn = torch.cat([torch.zeros(B, 3, 1, device=dev), torch.cumsum(inc / inc.sum(-1, keepdim=True), -1)], -1)
    y = torch.where(v(on(0.35)) > 0, pwl(y, kn), y)
    # スプリットトーン
    lum = (y * LUM).sum(1, keepdim=True)
    sh = hue_vec(r(B) * 360, r(B) * (0.11 * s + 0.12 * hv)) * on(0.5)[:, None]; hl = hue_vec(r(B) * 360, r(B) * (0.11 * s + 0.12 * hv)) * on(0.5)[:, None]
    y = y + v(sh) * (1 - lum) ** 2 + v(hl) * lum ** 2
    # チャンネルの混ざり (行の和 1)
    M = torch.eye(3, device=dev)[None] + nrm(B, 3, 3) * 0.06 * (s * on(0.3))[:, None, None]
    M = M / M.sum(-1, keepdim=True)
    y = torch.einsum('bij,bjhw->bihw', M, y)
    lum = (y * LUM).sum(1, keepdim=True)
    sat = torch.exp(nrm(B) * 0.3 * s - 0.05 * s).clamp(0.25, 1.8)
    sat = torch.where(on(0.12) > 0, 0.3 + 0.4 * r(B), sat)        # ブリーチバイパス風
    y = lum + (y - lum) * v(sat)
    fade = r(B) * 0.13 * on(0.25); white = 1 - r(B) * 0.13 * on(0.25)
    y = v(fade) + y.clamp(0, 1) * v(white - fade)
    y = y + nrm(*y.shape) * v(r(B) * 2.5 / 255)                   # 圧縮ノイズの代わり
    return ((y.clamp(0, 1) * 255).round() / 255)


def overlay(g):
    """プレーヤーの文字・シークバー・黒帯の代わり。グレードの掛からない画素を混ぜ、その場所は損失から外す。"""
    B, _, H, W = g.shape; keep = torch.ones(B, 1, H, W, device=dev); g = g.clone()
    for b in np.nonzero(np.random.rand(B) < 0.5)[0]:
        for _ in range(np.random.randint(1, 5)):
            h = np.random.randint(2, 16); w = np.random.randint(16, 200); y0 = np.random.randint(0, H - h); x0 = np.random.randint(0, W - 16)
            col = [(1, 1, 1), (1, 1, 1), (1, 0, 0.2), (0.6, 0.6, 0.6), (0, 0, 0)][np.random.randint(5)]
            g[b, :, y0:y0 + h, x0:x0 + w] = torch.tensor(col, device=dev).view(3, 1, 1); keep[b, :, y0:y0 + h, x0:x0 + w] = 0
        if np.random.rand() < 0.3:  # 切り残した黒帯
            n = np.random.randint(2, 24)
            if np.random.rand() < 0.5: g[b, :, :n] = 0; g[b, :, -n:] = 0; keep[b, :, :n] = 0; keep[b, :, -n:] = 0
            else: g[b, :, :, :n] = 0; keep[b, :, :, :n] = 0
    return g, keep


# ---------- real frames with reference neutrals ----------
def pwl_inv(y, knots):
    """pwl の逆。knots は単調増加 [B,3,K+1]"""
    B, C, H, W = y.shape; n = knots.shape[-1] - 1
    yy = y.clamp(0, 1).view(B, C, -1).contiguous()
    i = (torch.searchsorted(knots.contiguous(), yy, right=True) - 1).clamp(0, n - 1)
    k0 = torch.gather(knots, 2, i); k1 = torch.gather(knots, 2, i + 1)
    return ((i + (yy - k0) / (k1 - k0).clamp(min=1e-5)) / n).clamp(0, 1).view(B, C, H, W)


def apply_look(x, p):
    """p [B,114] = 元→中立 の変換。その逆 (中立→ルック) を x に掛ける"""
    B = x.shape[0]; c1 = p[:, :51].view(B, 3, 17); m = p[:, 51:60].view(B, 3, 3); b = p[:, 60:63]; c2 = p[:, 63:].view(B, 3, 17)
    z = pwl_inv(x, c2) - b.view(B, 3, 1, 1)
    return pwl_inv(torch.einsum('bij,bjhw->bihw', torch.linalg.inv(m), z).clamp(0, 1), c1)


real_tr = real_ev = looks = None
if a.real:
    names = sorted(os.path.basename(f)[:-4] for f in glob.glob(os.path.join(a.real, 'fit', '*.npy')))
    info = json.load(open(os.path.join(a.real, 'fit', 'fit.json')))
    names = [n for n in names if info[n]['residual'] < 14]
    # gt2 版: 前回の gt の名前は 4 代目と同じ分け方 (前回の gt だけの動画を並べて 5 本に 1 本) を保ち、
    # --real_eval に書いた名前 (gt2 の評価用の作品) は必ず評価へ。gt2 の学習用はすべて学習へ
    forced = set(open(a.real_eval, encoding='utf-8').read().split()) if a.real_eval else set()
    gt2 = set(open(a.real_new, encoding='utf-8').read().split()) if a.real_new else set()
    vids = sorted({n[:11] for n in names if n not in gt2 and n not in forced}); ev_v = set(vids[::5])
    _ev = lambda n: n in forced or (n not in gt2 and n[:11] in ev_v)
    ld = lambda d, n: np.asarray(Image.open(os.path.join(a.real, d, n + '.png')).convert('RGB').resize((256, 256), Image.BICUBIC), np.uint8)
    pack = lambda ns: (torch.from_numpy(np.stack([ld('in', n) for n in ns])).to(dev).permute(0, 3, 1, 2).float() / 255,
                       torch.from_numpy(np.stack([ld('fit', n) for n in ns])).to(dev).permute(0, 3, 1, 2).float() / 255)
    tr_n = [n for n in names if not _ev(n)]; ev_n_ = [n for n in names if _ev(n)]
    real_tr = pack(tr_n); real_ev = pack(ev_n_)
    looks = torch.from_numpy(np.stack([np.load(os.path.join(a.real, 'fit', n + '.npy')) for n in tr_n])).float().to(dev)
    IDP = torch.cat([torch.linspace(0, 1, 17).repeat(3), torch.eye(3).flatten(), torch.zeros(3), torch.linspace(0, 1, 17).repeat(3)]).to(dev)
    log('real pairs: train', len(tr_n), 'eval', len(ev_n_))


def real_looks(x):
    """実フレームから当てはめたルックを素の画像に掛ける。強さを振り、2 つのルックを混ぜることもある"""
    B = x.shape[0]; r = lambda *s: torch.rand(*s, device=dev)
    p = looks[torch.randint(len(looks), (B,), device=dev)]; q = looks[torch.randint(len(looks), (B,), device=dev)]
    mix = (r(B, 1) < 0.3).float() * r(B, 1); p = p * (1 - mix) + q * mix
    st = (0.5 + 0.7 * r(B, 1)); p = IDP + (p - IDP) * st
    p = torch.cat([torch.cummax(p[:, :51].view(B, 3, 17), 2)[0].flatten(1), p[:, 51:63], torch.cummax(p[:, 63:].view(B, 3, 17), 2)[0].flatten(1)], 1)
    return apply_look(x, p).clamp(0, 1)


# ---------- model ----------
class Net(nn.Module):
    def __init__(self):
        super().__init__()
        self.backbone = torchvision.models.mobilenet_v3_small(weights='DEFAULT').features
        self.head = nn.Sequential(nn.Linear(576 * 2, 512), nn.Hardswish(), nn.Linear(512, 3 * K + 9 + 3 + 3 * K))
        nn.init.zeros_(self.head[-1].weight); nn.init.zeros_(self.head[-1].bias)
        self.register_buffer('mean', torch.tensor([0.485, 0.456, 0.406]).view(1, 3, 1, 1)); self.register_buffer('std', torch.tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1))

    @staticmethod
    def knots(raw):  # [B,3,K] → 単調な [B,3,K+1] (0 → 1)。各区間に最小の傾きを残して逆変換できるようにする
        inc = F.softmax(raw, -1) * (1 - K * 0.002) + 0.002
        return torch.cat([torch.zeros_like(inc[..., :1]), torch.cumsum(inc, -1)], -1)

    def forward(self, x):
        f = self.backbone((x - self.mean) / self.std)
        f = torch.cat([f.mean((2, 3)), f.amax((2, 3))], 1)
        o = self.head(f); B = x.shape[0]
        c1 = self.knots(o[:, :3 * K].view(B, 3, K) * 4); c2 = self.knots(o[:, 3 * K + 12:].view(B, 3, K) * 4)
        m = torch.eye(3, device=x.device)[None] + o[:, 3 * K:3 * K + 9].view(B, 3, 3); b = o[:, 3 * K + 9:3 * K + 12] * 0.5
        return c1, m, b, c2


def apply_cmc(x, c1, m, b, c2):
    z = torch.einsum('bij,bjhw->bihw', m, pwl(x, c1)) + b.view(-1, 3, 1, 1)
    return pwl(z.clamp(0, 1), c2)


class Export(nn.Module):
    def __init__(self, net): super().__init__(); self.net = net
    def forward(self, x):
        c1, m, b, c2 = self.net(x)
        return torch.cat([c1.flatten(), m.flatten(), b.flatten(), c2.flatten()])


# ---------- eval set ----------
idx = json.load(open(os.path.join(a.eval, 'index.json')))
ev_g = torch.from_numpy(np.stack([np.fromfile(os.path.join(a.eval, c['id'] + '_graded.rgb'), np.uint8).reshape(256, 256, 3) for c in idx])).to(dev).permute(0, 3, 1, 2).float() / 255
ev_n = torch.from_numpy(np.stack([np.fromfile(os.path.join(a.eval, c['id'] + '_neutral.rgb'), np.uint8).reshape(256, 256, 3) for c in idx])).to(dev).permute(0, 3, 1, 2).float() / 255


@torch.no_grad()
def evaluate(net):
    net.eval()
    out = apply_cmc(ev_g, *net(F.interpolate(ev_g, size=224, mode='bilinear', antialias=True)))
    e = (out - ev_n).abs().mean((1, 2, 3)) * 255; e0 = (ev_g - ev_n).abs().mean((1, 2, 3)) * 255
    net.train(); return e, e0


torch.manual_seed(1234)
with torch.no_grad(): ev_h = random_grade(ev_n, heavy_p=1.0)   # 強いルックだけの評価 (固定)
torch.manual_seed(int(time.time()))


@torch.no_grad()
def evaluate_real(net):
    if real_ev is None: return (0.0, 0.0)
    net.eval(); g, n = real_ev
    out = apply_cmc(g, *net(F.interpolate(g, size=224, mode='bilinear', antialias=True)))
    r = ((out - n).abs().mean() * 255).item(), ((g - n).abs().mean() * 255).item()
    net.train(); return r


@torch.no_grad()
def evaluate_heavy(net):
    net.eval()
    out = apply_cmc(ev_h, *net(F.interpolate(ev_h, size=224, mode='bilinear', antialias=True)))
    r = ((out - ev_n).abs().mean() * 255).item(), ((ev_h - ev_n).abs().mean() * 255).item()
    net.train(); return r


# ---------- train ----------
net = Net().to(dev)
if a.init: net.load_state_dict(torch.load(a.init, map_location=dev))
opt = torch.optim.AdamW(net.parameters(), lr=a.lr, weight_decay=1e-4)
steps = a.epochs * (len(data) // a.bs); sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=a.lr, total_steps=steps, pct_start=0.05)
t0 = time.time(); step = 0
for ep in range(a.epochs):
    perm = torch.randperm(len(data), device=dev); tot = 0.0; nb = 0
    for i in range(0, len(perm) - a.bs + 1, a.bs):
        x = data[perm[i:i + a.bs]].permute(0, 3, 1, 2).float() / 255
        ox, oy = np.random.randint(0, 33, 2); x = x[:, :, oy:oy + 224, ox:ox + 224]
        if np.random.rand() < 0.5: x = x.flip(3)
        with torch.no_grad():
            if looks is not None:
                h = a.bs // 2; g = torch.cat([random_grade(x[:h]), random_grade(real_looks(x[h:]), heavy_p=0.0) if np.random.rand() < 0.5 else real_looks(x[h:])])
                j = torch.randint(len(real_tr[0]), (24,), device=dev); oy2, ox2 = np.random.randint(0, 33, 2)   # 実フレームと正解の対をそのまま混ぜる
                rg = real_tr[0][j][:, :, oy2:oy2 + 224, ox2:ox2 + 224]; rn = real_tr[1][j][:, :, oy2:oy2 + 224, ox2:ox2 + 224]
                if np.random.rand() < 0.5: rg = rg.flip(3); rn = rn.flip(3)
                g = torch.cat([g, rg]); x = torch.cat([x, rn])
            g, keep = overlay(g)
        with torch.autocast('cuda', dtype=torch.bfloat16):
            c1, m, b, c2 = net(g)
        out = apply_cmc(g, c1.float(), m.float(), b.float(), c2.float())
        d = (out - x) * keep
        loss = d.abs().mean() + 0.3 * (d ** 2).mean().sqrt()
        opt.zero_grad(set_to_none=True); loss.backward(); nn.utils.clip_grad_norm_(net.parameters(), 2.0); opt.step(); sched.step()
        tot += loss.item(); nb += 1; step += 1
    e, e0 = evaluate(net)
    log(f'epoch {ep + 1}/{a.epochs} loss {tot / nb:.4f} | eval MAE/255: no-correction {e0.mean():.2f} -> model {e.mean():.2f} | improved {(e < e0).float().mean() * 100:.0f}% | heavy {evaluate_heavy(net)[1]:.2f} -> {evaluate_heavy(net)[0]:.2f} | real {evaluate_real(net)[1]:.2f} -> {evaluate_real(net)[0]:.2f} | {time.time() - t0:.0f}s')

e, e0 = evaluate(net)
kinds = sorted({c['kind'] for c in idx})
for k in kinds:
    sel = torch.tensor([c['kind'] == k for c in idx], device=dev)
    log(f'  {k:12s} n={int(sel.sum()):3d} no-correction {e0[sel].mean():6.2f} -> model {e[sel].mean():6.2f}')
net.eval().cpu()
os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
torch.save(net.state_dict(), a.save or os.path.splitext(a.cache)[0] + '_degrade.pt')
ex = Export(net); x = torch.rand(1, 3, 224, 224)
torch.onnx.export(ex, x, a.out, input_names=['image'], output_names=['params'], opset_version=17, dynamo=False)
import onnxruntime as ort  # noqa: E402
got = ort.InferenceSession(a.out, providers=['CPUExecutionProvider']).run(None, {'image': x.numpy()})[0]
log('onnx vs torch max abs diff', float(np.abs(got - ex(x).detach().numpy()).max()), 'size MB', round(os.path.getsize(a.out) / 1e6, 2))
log('DONE')
