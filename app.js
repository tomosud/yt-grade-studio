'use strict';
/* YT Grade Studio
 * YouTube 公式埋め込みプレイヤー (iframe) に SVG フィルタを掛けてリアルタイムにグレーディングする。
 * 映像のピクセルは取得しない (クロスオリジン) ので、全処理を SVG フィルタプリミティブで表現している。
 */
const $ = s => document.querySelector(s);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const clamp01 = v => clamp(v, 0, 1);
const TAU = Math.PI * 2;
const CL = window.ColorLab;

const UEG = window.UEG;
// グレードは UE (Unreal Engine) の Post Process Color Grading と同じ値で持つ (uegrade.js)。カーブはこのツールだけのもの。レンズ (ソフト / ブルーム) は廃止した: 古いデータの bloom / sharpen などは読み飛ばす
const DEF = () => ({
  ue: UEG.DEF(),
  tm: 'filmic', // UE のトーンマップの方式 (uegrade.js の TM: filmic / aces2 / aces1)。ホイールの値はこの方式で当てはめた・見ている値 (グレードの一部: Keep・Undo・共有に入る)
  curves: { m: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] },
  amt: 1, amtBase: null, // グレード全体の強さ (0 = 既定、1 = 元の設定) と、1 未満のときの元の設定 { ue, curves } (amtSync)
  // 逆グレード (元の映像 → 素の状態)。{ on, method, p: カーブ → 行列 → カーブ, tone, color, wb… } / なければ null
  neutral: null,
  // Grade タブ: 動画を逆グレードしてからグレードする (既定オン)。gnt = ① と違う動画のとき、Grade タブで推定したその動画の逆グレード ({ vid, …neutral と同じ形 })
  dgFirst: true, gnt: null,
  dgAmt: 1, // 逆グレード全体の強さ (0 = なし、1 = 推定どおり)。グレードの設定ではない (Reset・Keep では変えない)
});

const PRIM = [ // state.ue の値 (UE の White Balance)
  ['temp', 'Temp (K)', 1500, 15000, 10],
  ['tint', 'Tint', -1, 1, 0.01],
];
const REG = [ // state.ue の値 (UE の ColorCorrectionShadowsMax など。線形光の輝度)
  ['shMax', 'Shadows max', 0.01, 1, 0.005],
  ['hiMin', 'Highlights min', 0, 1, 0.005],
  ['hiMax', 'Highlights max', 1, 10, 0.05],
];
// 逆グレードの実際の変換: 推定した変換 p を トーン / 色味 に分けて強さを掛け、ホワイトバランスを重ねる (colorlab.js の cmcCompose)。
// 全体の強さ state.dgAmt (① の DE-GRADE AMOUNT) を ① と Grade タブの逆グレード (neutral / gnt) の両方に掛ける。noWb (WB を測るとき) は強さ 1 で
const dgAmtK = () => { const k = state.dgAmt; return typeof k === 'number' && Number.isFinite(k) ? clamp(k, 0, 1) : 1; };
const WB_M = ['gray', 'shades', 'white']; // ① の White balance の選択肢 (Off は無くした。弱めるのは WB strength、0 = 掛けない)
const neutralEff = (nt, noWb) => (nt && nt.p) ? CL.cmcCompose(nt.p, { tone: nt.tone ?? 1, color: nt.color ?? 1, wb: !noWb && nt.wbGain ? nt.wbGain : null, wbS: nt.wbS ?? 1, amt: noWb ? 1 : dgAmtK() }) : null;
const neutralParams = () => (state.neutral && !neutralForeign()) ? neutralEff(state.neutral) : null;
// Grade タブの動画に掛ける逆グレードの出どころ: 'dg' = ① De-grade の解析 (同じ動画)、'gr' = Grade タブで推定したこの動画のもの、null = まだ無い
// 優先: ② で一時停止したコマの推定 (gnt、この動画の分) → まだ無いときは ① の解析 (同じ動画)。② で止めるたびにそのコマで推定し直す
// (前は ① の解析があると ② では推定し直さず、① で最後に解析したコマの値を別の場面にも掛けていた)
function grSource() {
  if (!video) return null;
  if (state.gnt && state.gnt.p && state.gnt.vid === video.id) return 'gr';
  if (!neutralForeign() && state.neutral && state.neutral.p) return 'dg';
  return null;
}
// Grade タブの動画に掛ける逆グレード。切り替えがオフ・参照写真を固定中・まだ推定が無いときは null
function grNeutral() {
  if (!state.dgFirst || PIN.it) return null;
  const s = grSource(); return s === 'dg' ? neutralEff(state.neutral) : s === 'gr' ? neutralEff(state.gnt) : null;
}
const u4 = (r, g, b, w = 1) => [r, g, b, w];
const LOOKS = { // UE の値だけで書いたプリセット (カーブは使わない: UE に渡らないため。WhiteTemp は下げると青く、上げると暖かくなる)
  'Select a look…': null,
  'Teal & Orange': { ue: { g: { con: u4(1, 1, 1, 1.1), sat: u4(1, 1, 1, 1.1) }, s: { gain: u4(0.8, 1, 1.15) }, h: { gain: u4(1, 0.93, 0.8) } } },
  'Cinematic': { ue: { g: { con: u4(1, 1, 1, 1.12), sat: u4(1, 1, 1, 0.95) } } },
  'Bleach Bypass': { ue: { g: { sat: u4(1, 1, 1, 0.5), con: u4(1, 1, 1, 1.3) } } },
  'Vintage': { ue: { temp: 7600, g: { sat: u4(1, 1, 1, 0.8), con: u4(1, 0.9888, 0.8115, 0.8835), gain: u4(0.9934, 1, 0.9308, 0.9318), off: u4(-0.0002, -0.0003, 0.0005, 0.0143) } } }, // 以前のカーブ (黒の持ち上げ・青の抑え) をホイールに当てはめた値 (ΔE 平均 2.2)
  'Noir (B&W)': { ue: { g: { sat: u4(1, 1, 1, 0), con: u4(1, 1, 1, 1.35) } } },
  'Day for Night': { ue: { temp: 4800, g: { gain: u4(1, 1, 1, 0.5), sat: u4(1, 1, 1, 0.6), con: u4(1, 1, 1, 1.15) } } },
  'Cyberpunk': { ue: { tint: 0.3, g: { sat: u4(1, 1, 1, 1.3), con: u4(1, 1, 1, 1.08) }, s: { gain: u4(0.85, 0.9, 1.2) }, h: { gain: u4(1.1, 0.9, 1.05) } } },
  'Warm Sunset': { ue: { temp: 8200, g: { sat: u4(1, 1, 1, 1.1) }, h: { gain: u4(1.05, 1, 0.88) } } },
};

let state = DEF();
let bypass = false, split = true, splitPos = 0.5, splitY = 0.75, splitAng = 0; // 比較の境界: ノブの位置 (動画の枠に対する割合) と線の角度 (度。0 = 縦。法線の向きの側が処理後)
const PIN = { it: null }; // Grade タブで動画の場所に固定した参照写真 (下の pinRef)
let rawView = false; // フレームを取り込む間だけ true: フィルタも重ね描きも外して元の映像を出す
let video = null; // {id, start}。今プレイヤーに出ている動画
// タブごとの動画。null のタブは、もう一方のタブの動画をそのまま見せる (= 同じ動画)
const tabVid = { dg: null, grade: null }, curTab = () => document.body.classList.contains('tab-dg') ? 'dg' : 'grade';
// Grade タブで De-grade とは別の動画を見ているときは、逆グレード (その動画用ではない) を掛けない
const neutralForeign = () => curTab() === 'grade' && !!tabVid.dg && !!video && tabVid.dg.id !== video.id;
const ctrls = {};
const yt = $('#yt'), stage = $('#stage'), filters = [$('#grade0'), $('#grade1')];
let flip = 0;
const gradeOv = $('#gradeOv'), gradeOvA = $('#gradeOvA'), filtersA = [$('#gradeA0'), $('#gradeA1')];
// 今の映像に掛けている逆グレード: De-grade タブは ① の結果 (Apply to the video がオンのとき)、Grade タブは grNeutral。固定した参照写真には掛けない
const vidNeutral = () => PIN.it ? null : curTab() === 'grade' ? grNeutral() : neutralParams();
// 再生中の追従 (live.js) の仮の逆グレード。画面のフィルタとスコープにだけ使う (保存・URL・Send・Keep・UE values・Undo・印・知らせは確定の値 = vidNeutral)
const liveNp = () => typeof liveShown === 'function' && !PIN.it ? liveShown() : null; // 固定中の追従は Look の図と固定した画像にだけ出す (左上の小さい動画は素の絵のまま)
const shownNeutral = () => liveNp() || vidNeutral(); // 画面に掛かっている逆グレード
// Split の比較元 (元の側): 'dg' = 逆グレードしただけの絵 (グレードが始まる絵。既定)、'orig' = 元の映像。
// Grade タブで逆グレードが掛かっているときだけ効く。掛かっていない (オフ・推定待ち・固定した参照写真・De-grade タブ) ときは Original。選んだ方はセッションに保存
let splitA = 'dg';
/* Split はタブごとに別々に持つ (オン/オフ・ノブの位置・線の角度)。上の変数は今いるタブの値。タブを替えるとき SPL に預けて、行き先の値を戻す */
const SPL = { dg: null, grade: null };
const splDef = () => ({ on: true, x: 0.5, y: 0.75, a: 0 });
const splGet = () => ({ on: split, x: splitPos, y: splitY, a: splitAng });
const splParse = o => { const d = splDef(), num = v => typeof v === 'number' && Number.isFinite(v); if (!o || typeof o !== 'object') return d; return { on: true, x: num(o.x) ? clamp01(o.x) : d.x, y: num(o.y) ? clamp01(o.y) : d.y, a: num(o.a) ? clamp(o.a, -180, 180) : d.a }; };
function splSet(o) { o = splParse(o); split = o.on; splitPos = o.x; splitY = o.y; splitAng = o.a; $('#splitPos').value = splitPos; }
const splitADg = () => splitA === 'dg' && curTab() === 'grade' && !!shownNeutral();
const BACKDROP = /Chrome\//.test(navigator.userAgent) && CSS.supports('backdrop-filter', 'url(#a)');

/* ---------- math ---------- */
function spline(pts) { // 単調 3 次補間 (Fritsch–Carlson)
  const n = pts.length, xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) d[i] = (ys[i + 1] - ys[i]) / Math.max(xs[i + 1] - xs[i], 1e-6);
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return x => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0; while (x > xs[i + 1]) i++;
    const h = Math.max(xs[i + 1] - xs[i], 1e-6), t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}
const lin2 = p => p.length === 2 && p[0][0] === 0 && p[0][1] === 0 && p[1][0] === 1 && p[1][1] === 1;
/* グレード全体の強さ (state.amt = k、0..1)。つまみを動かすと、ホイール・スライダー・カーブの値そのものが既定へ向かって動く (表示 = 実効の値)。
 * 元の設定 (k = 1 のときの値) は state.amtBase に、範囲に切り詰めない実数のまま預ける。見えている値 = f(元の値, k) を UI の範囲に収めたもの。
 *   掛け算で効く値 (Saturation / Contrast / Gamma / Gain の RGB と W): max(v, 1e-4)^k。Offset・Tint: v*k。
 *   Temp: 6500K からの差をミレッド (1e6/K) で k 倍。範囲の境目 (Shadows max など): 既定との差を k 倍。カーブの点: 対角線との差を k 倍。
 * 範囲で止まった値は AMT.clip に入り、その数値の色を変える。k を下げれば元の値から計算し直すので、同じ k なら何度往復しても同じ値。
 * k < 1 で手で動かした値は、その値と k から元の値を逆算する (動かしたものだけ。v^(1/k)、v/k、ミレッドの差 /k、対角線との差 /k)。
 * k < 0.1 では逆算が不安定なので、見えている値を元の設定として確定し、強さを 1.00 に戻す */
const AMT = { k: 1, cur: '', exp: null, clip: new Set(), load: true, dg: undefined };
const amtK = () => { const k = state.amt; return typeof k === 'number' && Number.isFinite(k) ? clamp(k, 0, 1) : 1; };
const ueEff = () => state.ue, curvesEff = () => state.curves; // 表示 = 実効の値 (LUT・UE values・画面はこれを使う)
const AMT_LIM = { temp: [1500, 15000], tint: [-1, 1], shMax: [0.01, 1], hiMin: [0, 1], hiMax: [1, 10] }; // スライダーの範囲 (PRIM / REG と同じ)
const amtFwd = { // 元の値 → 強さ k の値 (切り詰める前)
  row: (w, v, k) => w === 'off' ? v * k : Math.max(v, 1e-4) ** k,
  temp: (v, k) => { const m0 = 1e6 / 6500, m = m0 + (1e6 / v - m0) * k; return m > 0 ? 1e6 / m : Infinity; },
  tint: (v, k) => v * k,
  reg: (q, v, k) => UEG.DEF()[q] + (v - UEG.DEF()[q]) * k,
  pt: ([x, y], k) => [x, x + (y - x) * k],
};
const amtInv = { // 見えている値 → 元の値 (k >= 0.1)
  row: (w, v, k) => w === 'off' ? v / k : v > 0 ? v ** (1 / k) : 0,
  temp: (v, k) => { const m0 = 1e6 / 6500, m = Math.max(1, m0 + (1e6 / v - m0) / k); return 1e6 / m; },
  tint: (v, k) => v / k,
  reg: (q, v, k) => UEG.DEF()[q] + (v - UEG.DEF()[q]) / k,
  pt: ([x, y], k) => [x, x + (y - x) / k],
};
function gradeScale(B, k) { // 元の設定 B = { ue, curves } を強さ k で既定へ寄せ、範囲に収めた値 (k = 1 は元の値そのものを収めたもの)
  const P = B.ue, o = JSON.parse(JSON.stringify(P)), clip = new Set(), one = k >= 1;
  const lim = (key, v, lo, hi) => { if (v < lo - 1e-9 || v > hi + 1e-9) { clip.add(key); return Math.min(hi, Math.max(lo, v)); } return v; };
  for (const r of UEG.RANGES) for (const w of UEG.ROWS) o[r][w] = P[r][w].map(v => lim(r + '.' + w, one ? v : amtFwd.row(w, v, k), UEG.LO[w], UEG.HI[w]));
  for (const q of ['shMax', 'hiMin', 'hiMax']) o[q] = lim(q, one ? P[q] : amtFwd.reg(q, P[q], k), ...AMT_LIM[q]);
  o.temp = lim('temp', one ? P.temp : amtFwd.temp(P.temp, k), ...AMT_LIM.temp); o.tint = lim('tint', one ? P.tint : amtFwd.tint(P.tint, k), ...AMT_LIM.tint);
  const c = {}; for (const ch in B.curves) c[ch] = B.curves[ch].map(p => { const [x, y] = one ? p : amtFwd.pt(p, k); return [x, clamp01(y)]; });
  return { ue: o, curves: c, clip };
}
function amtSync() { // 描くたびに呼ぶ。値を書き換えた (表示を合わせる必要がある) ら true
  const k = amtK(), cp = v => JSON.parse(JSON.stringify(v)), cur = () => JSON.stringify([state.ue, state.curves]);
  const load = AMT.load; AMT.load = false;
  const show = (B, kk) => { const e = gradeScale(B, kk); state.ue = e.ue; state.curves = e.curves; AMT.clip = e.clip; settle(kk); };
  const settle = kk => { AMT.k = kk; AMT.cur = cur(); AMT.exp = cp([state.ue, state.curves]); };
  const drop = () => { state.amtBase = null; AMT.clip = new Set(); AMT.k = 1; AMT.cur = ''; AMT.exp = null; };
  let B = state.amtBase;
  if (!B) {
    if (k >= 1) { if (AMT.clip.size) { AMT.clip = new Set(); return true; } AMT.k = 1; return false; }
    B = state.amtBase = { ue: cp(state.ue), curves: cp(state.curves) }; show(B, k); return true; // 1 から下げた (または古いデータ: 値は元の設定のまま)
  }
  if (load) { show(B, k); if (k >= 1 && !AMT.clip.size) drop(); return true; } // 読み込んだ: 預けた元の値が正
  if (cur() === AMT.cur) { if (k === AMT.k) return false; show(B, k); if (k >= 1 && !AMT.clip.size) drop(); return true; } // つまみを動かした
  // 手で動かした
  if (k < 0.1) { state.amt = 1; drop(); ctrls.amt.set(1); saveHash(); saveSession(); toast('Grade amount back to 1.00: the values you see are now the grade.'); return true; }
  const [eu, ec] = AMT.exp || [gradeScale(B, k).ue, gradeScale(B, k).curves], U = state.ue, NB = cp(B);
  for (const r of UEG.RANGES) for (const w of UEG.ROWS) U[r][w].forEach((v, i) => { if (v !== eu[r][w][i]) NB.ue[r][w][i] = amtInv.row(w, v, k); });
  for (const q of ['shMax', 'hiMin', 'hiMax']) if (U[q] !== eu[q]) NB.ue[q] = amtInv.reg(q, U[q], k);
  if (U.temp !== eu.temp) NB.ue.temp = amtInv.temp(U.temp, k); if (U.tint !== eu.tint) NB.ue.tint = amtInv.tint(U.tint, k);
  for (const ch in state.curves) { // カーブは点ごと: 前と同じ点は預けた元の点、新しい・動かした点は逆算 (0..1 に収まらなくても実数で持つ)
    const now = state.curves[ch], was = ec[ch] || []; if (JSON.stringify(now) === JSON.stringify(was)) continue;
    NB.curves[ch] = now.map(p => { const j = was.findIndex(q => q[0] === p[0] && q[1] === p[1]); return j >= 0 && B.curves[ch][j] ? cp(B.curves[ch][j]) : amtInv.pt(p, k); });
  }
  state.amtBase = NB; AMT.clip = gradeScale(NB, k).clip; settle(k); saveHash(); saveSession(); return true; // 見えている値はそのまま (手で置いた値)
}
const curvesId = () => { const C = curvesEff(); return ['m', 'r', 'g', 'b'].every(c => C[c].every(([x, y]) => Math.abs(x - y) < 1e-9) || lin2(C[c])); };
function curveLUTs() { // カーブ (Y → R/G/B) をチャンネル別の 256 点の表にする (強さを掛けた実効のカーブ)
  const C = curvesEff(), cm = spline(C.m), N = 256;
  return ['r', 'g', 'b'].map(ch => { const cc = spline(C[ch]); return Array.from({ length: N }, (_, i) => +clamp01(cc(clamp01(cm(i / (N - 1))))).toFixed(4)).join(' '); });
}
/* UE のホイールは 3D の変換 (トーンマッパーの逆 → 線形 AP1 → トーンマッパー) で、SVG フィルタには載らない。
 * そこで正確な計算 (UEG.compile) を「行列 → カーブ」の 2 段に最小二乗で近似して映像に掛ける。LUT の書き出しや参照写真は正確な計算を使う。
 * 以前は「カーブ (x^1.5 から) → 行列 → カーブ」の 3 段だった。SVG フィルタは段ごとに 8bit に丸めるので、最初のカーブで暗部が詰まり最後のカーブで広がって
 * 暗いなだらかな階調に段 (バンディング) が出た。2 段なら段は正確な計算とほぼ同じ (3 段以上の跳び: 中央値 38 → 3、正確 2)。代わりに平均誤差は 0.7 → 1.0 / 255 ほど
 * 値が変わるたびに前回の近似から少しだけ進め、手が止まっている間に追い込む。GA.err = 近似の平均誤差 (0-255) */
let ueReady = false;
const GA = { key: '', ch: null, X: null, Y: null, err: 0, left: 0, timer: 0 };
function gradeApprox() {
  const P = ueReady ? ueEff() : null;
  if (!ueReady || UEG.isIdentity(P)) { GA.key = ''; clearTimeout(GA.timer); gaShow(); return null; }
  if (!GA.X) { // 近似に使う色: グレーの周りに散らした 700 点 (決め打ちの乱数) とグレーの階段
    const a = []; let s = 7; const rnd = () => (s = s * 16807 % 2147483647) / 2147483647;
    for (let i = 0; i < 700; i++) { const g = rnd() ** 1.2, k = 0.4 * rnd(); for (let c = 0; c < 3; c++) a.push(clamp01(g + (rnd() - 0.5) * k)); }
    for (let i = 0; i <= 32; i++) a.push(i / 32, i / 32, i / 32);
    GA.X = Float64Array.from(a); GA.Y = new Float64Array(a.length);
  }
  const key = UEG.method() + JSON.stringify(P);
  if (key !== GA.key) {
    GA.key = key; const f = UEG.compile(P), x = [0, 0, 0], o = [0, 0, 0];
    for (let i = 0; i < GA.X.length; i += 3) { x[0] = GA.X[i]; x[1] = GA.X[i + 1]; x[2] = GA.X[i + 2]; f(x, o); GA.Y[i] = o[0]; GA.Y[i + 1] = o[1]; GA.Y[i + 2] = o[2]; }
    if (!GA.ch) { GA.ch = UEG.chainNew(3); GA.ch.L = GA.ch.L.slice(1); GA.err = UEG.chainFit(GA.ch, GA.X, GA.Y, 300, 0.01); } // 行列 (恒等) → カーブ (恒等) から
    GA.ch.adam = null; GA.err = UEG.chainFit(GA.ch, GA.X, GA.Y, 100, 0.01); GA.left = 5;
    clearTimeout(GA.timer); GA.timer = setTimeout(gaRefine, 120);
  }
  gaShow(); return GA.ch;
}
function gaRefine() { if (!GA.key || GA.left <= 0) return; GA.left--; GA.err = UEG.chainFit(GA.ch, GA.X, GA.Y, 300, 0.004); update(); GA.timer = setTimeout(gaRefine, 150); }
function gaShow() { const e = $('#grApprox'); if (e) e.title = e.textContent = GA.key ? `Video preview is an approximation of the UE math (avg error ${GA.err.toFixed(1)} / 255). LUT export and UE values are exact.` : ''; }
/* UE のトーンマップの方式: state.tm が変わったら、その方式の表を読んでから計算を切り替える (読む間は前の方式のまま)。update() のたびに見る。
 * 読めなかったら、前の方式に戻して知らせる (最初の読み込みなら、グレードは掛からない) */
function tmSync() {
  const want = UEG.TM[state.tm] ? state.tm : 'filmic', sel = document.getElementById('ueTM'); if (sel && sel.value !== want) sel.value = want;
  if (want === tmSync.want) return; tmSync.want = want;
  UEG.setMethod(want).then(() => { if (tmSync.want !== want) return; ueReady = true; GA.key = ''; if (typeof renderKeeps === 'function' && keepBar.childElementCount) renderKeeps(); update(); }, e => {
    console.error(e); if (tmSync.want !== want) return;
    if (ueReady) { tmSync.want = state.tm = UEG.method(); toast(`Could not load the ${UEG.TM[want].label} tone map table: staying on ${UEG.TM[state.tm].label}`); update(); }
    else { tmSync.want = ''; toast('Could not load the UE tone map table: the grade is not applied'); }
  });
}

/* ---------- filter graph ---------- */
// onlyDg: 逆グレードの段だけ (Split の元の側を「De-graded」にするときに、その側に掛ける)
function buildFilter(splitInFilter, onlyDg) {
  const S = state; let cur = 'SourceGraphic', n = 0, h = '';
  const add = (tag, attrs, inner = '') => { const r = 's' + (++n); h += `<${tag} ${attrs} result="${r}">${inner}</${tag}>`; return r; };

  // Chromium は feComponentTransfer の表の出力を 8bit に切り捨てるので、半階調ぶん足して四捨五入にする (CPU 側の計算 = LUT 書き出しと合わせるため。実測で確認)
  const HALF = 0.5 / 255, up = t => t.split(' ').map(v => Math.min(1, +v + HALF).toFixed(4)).join(' ');
  const np = shownNeutral(); // 固定した参照写真は中立な素材なので、逆グレードの段は掛けない (vidNeutral が null。再生中の追従も出さない)
  if (np) { // 逆グレード: カーブ → 行列 → カーブ。ユーザーのグレードはこの後に掛かる
    const tv = k => k.map(v => Math.min(1, +v + HALF).toFixed(4)).join(' '), tf = c => ['R', 'G', 'B'].map((n, i) => `<feFunc${n} type="table" tableValues="${tv(c[i])}"/>`).join('');
    cur = add('feComponentTransfer', `in="${cur}"`, tf(np.c1));
    cur = add('feColorMatrix', `in="${cur}" type="matrix" values="${[0, 1, 2].map(i => `${np.m[i * 3]} ${np.m[i * 3 + 1]} ${np.m[i * 3 + 2]} 0 ${np.b[i]}`).join(' ')} 0 0 0 1 0"`);
    cur = add('feComponentTransfer', `in="${cur}"`, tf(np.c2));
  }
  if (onlyDg) return h;
  const dgOut = cur; // Split の元の側を De-graded にするとき、SVG の中で切り分ける版はこれを元の側に使う
  const GR = curTab() === 'grade'; // De-grade タブの映像は逆グレードの結果だけ (レンズ・ホイール・カーブは Grade タブで掛かる)
  const ch = GR ? gradeApprox() : null;
  const UC = GR && !curvesId() ? curveLUTs().map(t => t.split(' ').map(Number)) : null; // 手で描いたカーブ (256 点)
  const ucAt = (t, y) => { const f = clamp01(y) * (t.length - 1), i = Math.min(f | 0, t.length - 2), w = f - i; return t[i] + (t[i + 1] - t[i]) * w; };
  let ucDone = false;
  if (ch) ch.L.forEach((l, li) => { // UE のホイール (近似): 行列 → カーブ
    if (l.t === 'c') {
      const K = UEG.K, last = li === ch.L.length - 1 && UC; // 最後のカーブと手で描いたカーブを 1 枚の表にまとめる (8bit に丸める段を 1 つ減らす)
      if (last) ucDone = true;
      const tbl = c => last ? Array.from({ length: 256 }, (_, i) => { const x = i / 255 * (K - 1), j = Math.min(x | 0, K - 2), w = x - j, y = l.v[c * K + j] + (l.v[c * K + j + 1] - l.v[c * K + j]) * w; return Math.min(1, ucAt(UC[c], y) + HALF).toFixed(4); }).join(' ')
        : Array.from(l.v.subarray(c * K, c * K + K), v => Math.min(1, v + HALF).toFixed(4)).join(' ');
      cur = add('feComponentTransfer', `in="${cur}"`, ['R', 'G', 'B'].map((n, c) => `<feFunc${n} type="table" tableValues="${tbl(c)}"/>`).join(''));
    } else { const v = l.v; cur = add('feColorMatrix', `in="${cur}" type="matrix" values="${[0, 1, 2].map(i => `${v[i * 4].toFixed(5)} ${v[i * 4 + 1].toFixed(5)} ${v[i * 4 + 2].toFixed(5)} 0 ${v[i * 4 + 3].toFixed(5)}`).join(' ')} 0 0 0 1 0"`); }
  });
  if (UC && !ucDone) { const L = curveLUTs(); cur = add('feComponentTransfer', `in="${cur}"`, `<feFuncR type="table" tableValues="${up(L[0])}"/><feFuncG type="table" tableValues="${up(L[1])}"/><feFuncB type="table" tableValues="${up(L[2])}"/>`); }
  if (splitInFilter) { // 境界の片側 (処理後) だけを残す。斜めの境界のため、多角形を描いた画像をマスクにする
    const w = stage.clientWidth, hgt = stage.clientHeight, poly = splitPoly(w, hgt).map(q => q.map(v => v.toFixed(1)).join(',')).join(' ');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hgt}"><polygon points="${poly}" fill="#fff"/></svg>`;
    const f = add('feImage', `x="0" y="0" width="${w}" height="${hgt}" preserveAspectRatio="none" href="data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}"`);
    const m = add('feComposite', `in="${cur}" in2="${f}" operator="in"`);
    h += `<feMerge><feMergeNode in="${splitADg() ? dgOut : 'SourceGraphic'}"/><feMergeNode in="${m}"/></feMerge>`;
  }
  return h;
}

let raf = 0;
function update() { tmSync(); if (!raf) raf = requestAnimationFrame(render); }
function render() {
  raf = 0; if (typeof gradeSide === 'function') gradeSide();
  if (typeof chgMarks === 'function') { chgMarks(); dgEffUI(); } // 既定から動いたつまみの印と、逆グレードが効いていないときの知らせ
  if (amtSync()) { for (const k in ctrls) ctrls[k].set(ctrls[k].get()); for (const k in wheelDraw) wheelDraw[k](); drawCurve(); } // 強さで値が動いたら、ホイール・スライダー・カーブを合わせる
  const off = applyFilter();
  document.body.classList.toggle('rawview', rawView); // 読み取りの間: 動画の上に重なる拡大表示・帯の拡大・知らせを隠す (タブ共有の切り出しは重なったものごと写す。style.css)
  pinHints(); curveNoteUI(); splitDraw(!off); sampDraw(); tabTint(); resetUI(); amtUI(); flowDraw(); lockUI();
  saveHash(); saveSession();
}
// フィルタを作り直して掛ける。共有が無い・Bypass・読み取りの間 (rawView) は外す。外したら true。
// 再生中の追従 (live.js) はこれだけを呼ぶ (保存・パネルの表示は確定の値のままなので描き直さない)
function applyFilter() {
  // フィルタの中身を書き換えただけでは再描画されないため、2 つの <filter> を交互に切り替える
  flip ^= 1;
  const f = filters[flip]; f.innerHTML = buildFilter(!BACKDROP);
  const off = bypass || rawView || capLock(), ref = off ? 'none' : `url(#${f.id})`; // 共有が無いあいだは動画に色の処理を掛けない
  if (BACKDROP) {
    // Chromium: 動画がハードウェアオーバーレイに載ると iframe への filter:url() が無視されるため、
    // 上に重ねた透明レイヤーの backdrop-filter として掛ける
    gradeOv.style.backdropFilter = ref;
    const W = Math.max(1, stage.clientWidth), H = Math.max(1, stage.clientHeight); // 斜めの境界: 処理後の側だけを切り抜く (割合で持つので Theater / Fullscreen でもずれない)
    const poly = sg => `polygon(${splitPoly(W, H, sg).map(q => (q[0] / W * 100).toFixed(3) + '% ' + (q[1] / H * 100).toFixed(3) + '%').join(', ')})`;
    gradeOv.style.clipPath = !off ? poly(1) : '';
    // Split の元の側を De-graded にするとき: もう 1 枚の重ねレイヤーで、元の側にだけ逆グレードの段を掛ける
    const aDg = !off && splitADg(), fa = filtersA[flip]; fa.innerHTML = aDg ? buildFilter(false, true) : ''; filtersA[flip ^ 1].innerHTML = '';
    gradeOvA.style.backdropFilter = aDg ? `url(#${fa.id})` : 'none'; gradeOvA.style.clipPath = aDg ? poly(-1) : '';
  } else { for (const e of ytEls) e.style.filter = ref; lv.style.filter = $('#pinRef').style.filter = ref; }
  filters[flip ^ 1].innerHTML = '';
  { const cv = $('#pinCv'); if (!cv.hidden) { // De-grade タブの固定した参照画像: 処理後 (ルックを掛けた絵) を、Split なら処理後の側だけ出す
    const W = Math.max(1, stage.clientWidth), H = Math.max(1, stage.clientHeight);
    cv.style.visibility = off ? 'hidden' : ''; cv.style.clipPath = !off ? `polygon(${splitPoly(W, H, 1).map(q => (q[0] / W * 100).toFixed(3) + '% ' + (q[1] / H * 100).toFixed(3) + '%').join(', ')})` : ''; } }
  return off;
}
new ResizeObserver(() => update()).observe(stage);
/* ---------- 比較 (Split) の境界: ノブ = 移動、線 = ノブを中心に回転 (Fusion の A/B ワイプと同じ操作) ---------- */
// 処理後の側の多角形 (w x h px の枠を、ノブを通る線で切った片側)。法線 (cos, sin) の向きの側が処理後 (角度 0 = 縦の線で右側)
function splitPoly(w, h, sg = 1) { // sg = -1: 反対側 (元の側)
  const a = splitAng * Math.PI / 180, nx = Math.cos(a) * sg, ny = Math.sin(a) * sg;
  const kx = splitPos * w, ky = splitY * h, side = q => (q[0] - kx) * nx + (q[1] - ky) * ny;
  const box = [[0, 0], [w, 0], [w, h], [0, h]], out = [];
  for (let i = 0; i < 4; i++) { // 1 本の線で多角形を切る (Sutherland–Hodgman)
    const p = box[i], q = box[(i + 1) % 4], sp = side(p), sq = side(q);
    if (sp >= 0) out.push(p);
    if ((sp >= 0) !== (sq >= 0)) { const t = sp / (sp - sq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
  }
  return out.length >= 3 ? out : [[0, 0], [0, 0], [0, 0]];
}
function splitDraw(on) {
  const sw = $('#swipe'); sw.hidden = !on; if (!on) return;
  const W = stage.clientWidth, H = stage.clientHeight, x = splitPos * W, y = splitY * H, L = Math.hypot(W, H) * 2;
  const line = $('#swLine'); line.style.height = L + 'px'; line.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%) rotate(${splitAng}deg)`;
  $('#swKnob').style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
  // 線の両側のラベル: 法線の逆側 = 元の絵、法線の側 = 処理後 (タブと、実際に掛かっているものに合わせた言葉)。
  // 文字は水平のまま、ノブから法線の向きにラベルの大きさぶん離して置く。枠からはみ出すときは線に沿ってずらして枠の中に収める
  // 自分の側に入らない (ノブが枠の端に近い) ときは、反対側にもう一方と重ならないように置き、自分の側を指す矢印を付ける
  const a = splitAng * Math.PI / 180, nx = Math.cos(a), ny = Math.sin(a), [ta, tb] = splitLabels(), m = 4, S = [0, 1, -1, 2, -2, 3, -3, 4, -4, 6, -6, 8, -8, 11, -11, 15, -15];
  const arrow = sg => '→↘↓↙←↖↑↗'[((Math.round(Math.atan2(sg * ny, sg * nx) / (Math.PI / 4)) % 8) + 8) % 8];
  const fit = (el, sg, avoid) => { // 線の sg の側で、枠に収まり avoid と重ならない位置。無ければ null
    const w = el.offsetWidth, h = el.offsetHeight, d = 12 + Math.abs(nx) * w / 2 + Math.abs(ny) * h / 2;
    for (const s of S) {
      const px = x + sg * nx * d - ny * s * 14, py = y + sg * ny * d + nx * s * 14;
      if (px < w / 2 + m || px > W - w / 2 - m || py < h / 2 + m || py > H - h / 2 - m) continue;
      const r = [px - w / 2, py - h / 2, px + w / 2, py + h / 2];
      if (avoid && r[0] < avoid[2] + 3 && r[2] > avoid[0] - 3 && r[1] < avoid[3] + 3 && r[3] > avoid[1] - 3) continue;
      return r;
    }
    return null;
  };
  const put = (el, r) => { el.style.visibility = r ? '' : 'hidden'; if (r) el.style.transform = `translate(${(r[0] + r[2]) / 2}px, ${(r[1] + r[3]) / 2}px) translate(-50%, -50%)`; };
  const setT = (el, l, pre = '', post = '') => { // 色の丸 (流れの図・タブと同じ色) + 文字
    const k = pre + l.t + post + l.d.map(d => TT.grad[d] || '').join('|'); if (el.dataset.k === k) return; el.dataset.k = k;
    el.innerHTML = pre + l.d.map(d => `<i class="ldot" style="background:${TT.grad[d] || '#777'}"></i>`).join('') + l.t.replace(/[<&]/g, c => c === '<' ? '&lt;' : '&amp;') + post;
  };
  const A = $('#swA'), B = $('#swB'); setT(A, ta); setT(B, tb);
  A.classList.toggle('pick', !!ta.pick); A.title = !ta.pick ? '' : splitADg() ? 'This side: the de-graded picture, before the grade. Click: show the original video here' : 'This side: the original video. Click: show the de-graded picture (before the grade) here, to see the grade alone';
  let ra = fit(A, -1), rb = fit(B, 1);
  if (!ra) { setT(A, ta, arrow(-1) + ' '); ra = fit(A, 1, rb); }
  if (!rb) { setT(B, tb, '', ' ' + arrow(1)); rb = fit(B, -1, ra); }
  put(A, ra); put(B, rb);
  $('#splitPos').value = splitPos;
}
// 線の両側の絵が何か。De-grade タブ: 逆グレードだけ (Apply to the video がオンのとき)。Grade タブ: 逆グレード (オンで、参照画像でないとき) とレンズ・ホイール・カーブ
// { t: 文字, d: 添える色の丸 (TT.grad のキー), pick: 元の側をクリックで Original / De-graded に切り替えられる }
function splitLabels() {
  const O = { t: 'Original', d: ['orig'] };
  if (curTab() === 'dg' && PIN.it) return [{ t: 'Pinned image', d: ['orig'] }, neutralEff(state.neutral) ? { t: 'With the extracted look', d: ['look'] } : { t: 'Unchanged (no look yet)', d: ['orig'] }];
  if (curTab() === 'dg') return [O, shownNeutral() ? { t: 'De-graded', d: ['dg'] } : { t: 'Unchanged (de-grade not applied)', d: ['orig'] }]; // 再生中の追従の仮の値も (画面に掛かっているもの)
  const dgd = !!shownNeutral(), gr = !gradeNeutral(); // 固定した参照画像には逆グレードを掛けない
  if (dgd && splitA === 'dg') return [{ t: 'De-graded', d: ['dg'], pick: true }, gr ? { t: 'Graded', d: ['dg', 'grade'] } : { t: 'Unchanged', d: ['dg'] }]; // 比較元 = グレードが始まる絵: 違いはグレードだけ
  return [{ ...O, pick: dgd }, dgd && gr ? { t: 'De-graded + graded', d: ['dg', 'grade'] } : dgd ? { t: 'De-graded', d: ['dg'] } : gr ? { t: 'Graded', d: ['grade'] } : { t: 'Unchanged', d: ['orig'] }];
}
$('#swA').addEventListener('pointerdown', e => { // 元の側のラベル: Original ⇔ De-graded (グレード前の中立の絵)
  if (e.button !== 0 || !e.currentTarget.classList.contains('pick')) return; e.preventDefault(); e.stopPropagation();
  setSplitA(splitA === 'dg' ? 'orig' : 'dg');
});
function setSplitA(v) { if (splitA === v) return; splitA = v; swLoud(1500); flowDraw(); update(); saveSession(); }
// ラベルは普段は控えめ。Split をオンにした直後・ドラッグ中はしばらくはっきり出す (線やノブに乗せたときは CSS の :hover)
let swLoudT = 0;
function swLoud(ms) { $('#swipe').classList.add('loud'); clearTimeout(swLoudT); if (ms) swLoudT = setTimeout(() => $('#swipe').classList.remove('loud'), ms); }
{
  const SW = { mode: '', a0: 0, p0: 0, last: 0 }, cat = $('#swCatch'), rel = e => { const r = stage.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, r]; };
  const start = (e, mode) => { // ドラッグ中だけ全面の受け皿を出し、YouTube のプレイヤーにポインタを取られないようにする
    if (e.button !== 0) return; e.preventDefault(); e.stopPropagation();
    const now = performance.now(); if (mode === 'move' && now - SW.last < 400) { SW.last = 0; splitPos = 0.5; splitY = 0.75; splitAng = 0; update(); saveSession(); return; } SW.last = mode === 'move' ? now : 0; // ノブのダブルクリック: 既定に戻す (受け皿がポインタを取るので dblclick は届かない)
    SW.mode = mode; swLoud(0); cat.hidden = false; cat.style.cursor = mode === 'move' ? 'move' : getComputedStyle($('#swLine')).cursor; cat.setPointerCapture(e.pointerId);
    const [px, py, r] = rel(e); SW.a0 = splitAng; SW.p0 = Math.atan2((py - splitY) * r.height, (px - splitPos) * r.width) * 180 / Math.PI;
  };
  $('#swKnob').addEventListener('pointerdown', e => start(e, 'move'));
  $('#swLine').addEventListener('pointerdown', e => start(e, 'rot'));
  cat.addEventListener('pointermove', e => {
    if (!SW.mode) return; const [px, py, r] = rel(e);
    if (SW.mode === 'move') { splitPos = clamp01(px); splitY = clamp01(py); }
    else { // ノブを中心に、掴んだ所からの角度の差だけ回す (向きが裏返らない)。Shift で 15° 刻み
      let a = SW.a0 + Math.atan2((py - splitY) * r.height, (px - splitPos) * r.width) * 180 / Math.PI - SW.p0;
      a = ((a + 180) % 360 + 360) % 360 - 180; if (e.shiftKey) a = Math.round(a / 15) * 15;
      splitAng = a;
    }
    update();
  });
  const end = () => { if (!SW.mode) return; SW.mode = ''; cat.hidden = true; swLoud(1500); saveSession(); };
  cat.addEventListener('pointerup', end); cat.addEventListener('lostpointercapture', end);
  // ノブのダブルクリックは pointerdown の中で見る: 既定 (横は中央・高さ 3/4・縦線) に戻す。中央は YouTube の再生ボタンなので避ける
}
/* ---------- De-grade: サンプル領域 (逆グレードの推定に使う矩形)。動画ごとに枠に対する割合 [x, y, w, h] で持つ。既定 = 枠いっぱい ----------
 * 推定した逆グレード自体は画面全体に掛かる。領域は「どこを見て推定するか」だけを決める (字幕・ロゴ・黒帯・解説者の枠を避ける)
 * 操作の優先: 編集中 (Sample area… を押したあと) は矩形が Split のノブ・線より上。編集していないときは矩形はポインタを受けず、Split と動画の操作が効く。
 * 開始ボタン (タブ共有) はいつも矩形より上 */
const SAMP = { map: {}, edit: false, min: 0.08 }; // min: 枠に対する最小の幅・高さ
const sampFull = r => r[0] <= 0.001 && r[1] <= 0.001 && r[2] >= 0.999 && r[3] >= 0.999;
const sampGet = () => (video && SAMP.map[video.id]) || [0, 0, 1, 1];
function sampSet(r) {
  if (!video) return;
  delete SAMP.map[video.id];
  if (!sampFull(r)) { SAMP.map[video.id] = r.map(v => +v.toFixed(4)); const ks = Object.keys(SAMP.map); if (ks.length > 40) delete SAMP.map[ks[0]]; }
  sampDraw();
}
function sampDraw() {
  const dg = curTab() === 'dg', r = sampGet(), full = sampFull(r); if (!dg || !video) SAMP.edit = false;
  const el = $('#samp'); el.hidden = !(dg && video && !rawView && !PIN.it && (SAMP.edit || !full)); // 読み取りの間 (rawView) は隠す: 枠や暗い覆いをフレームに写さない
  el.classList.toggle('edit', SAMP.edit); el.classList.toggle('full', full);
  const b = $('#sampBox'); b.style.left = r[0] * 100 + '%'; b.style.top = r[1] * 100 + '%'; b.style.width = r[2] * 100 + '%'; b.style.height = r[3] * 100 + '%';
  const e = $('#sampEdit'); e.textContent = SAMP.edit ? 'Done' : 'Sample area…'; e.classList.toggle('primary', SAMP.edit); e.disabled = !video;
  $('#sampFull').disabled = full;
  $('#sampInfo').textContent = full ? 'Analyzed area: whole frame' : `Analyzed area: ${Math.round(r[2] * 100)}% × ${Math.round(r[3] * 100)}% of the frame`;
}
function sampChanged() { // 領域を変えたら、一時停止中のフレームを解析し直す (AUTO ANALYZE がオンのとき。ドラッグは離したときに 1 回)
  saveSession();
  if (curTab() === 'dg' && $('#dgAuto').checked && canRead() && pOK() && P().getPlayerState() === 2 && !DG.busy) dgRun(false);
}
function sampReset() { sampSet([0, 0, 1, 1]); sampChanged(); }
{
  const SP = { mode: '', r0: null, p0: null, last: 0 }, cat = $('#swCatch'), rel = e => { const r = stage.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
  $('#sampBox').addEventListener('pointerdown', e => { // 内側 = 移動、四隅と四辺のハンドル = 大きさ。ドラッグ中は Split と同じ全面の受け皿を使う
    if (e.button !== 0 || !SAMP.edit || e.target.closest('button')) return; e.preventDefault(); e.stopPropagation();
    const now = performance.now(); if (now - SP.last < 400) { SP.last = 0; sampReset(); return; } SP.last = now; // ダブルクリック = 枠いっぱいに戻す (受け皿がポインタを取るので dblclick は届かない)
    SP.mode = e.target.dataset.h || 'move'; SP.r0 = sampGet().slice(); SP.p0 = rel(e);
    cat.hidden = false; cat.style.cursor = getComputedStyle(e.target).cursor; cat.setPointerCapture(e.pointerId);
  });
  cat.addEventListener('pointermove', e => {
    if (!SP.mode) return; const [px, py] = rel(e), dx = px - SP.p0[0], dy = py - SP.p0[1], m = SAMP.min; let [x, y, w, h] = SP.r0;
    if (SP.mode === 'move') { x = clamp(x + dx, 0, 1 - w); y = clamp(y + dy, 0, 1 - h); }
    else { // 枠の外には出さない。反対側の辺は動かさない
      const k = SP.mode;
      if (k.includes('w')) { const x1 = x + w; x = clamp(x + dx, 0, x1 - m); w = x1 - x; }
      if (k.includes('e')) w = clamp(w + dx, m, 1 - x);
      if (k.includes('n')) { const y1 = y + h; y = clamp(y + dy, 0, y1 - m); h = y1 - y; }
      if (k.includes('s')) h = clamp(h + dy, m, 1 - y);
    }
    sampSet([x, y, w, h]);
  });
  const end = () => { if (!SP.mode) return; SP.mode = ''; cat.hidden = true; sampChanged(); };
  cat.addEventListener('pointerup', end); cat.addEventListener('lostpointercapture', end);
  $('#sampReset').addEventListener('click', sampReset); $('#sampFull').addEventListener('click', sampReset);
  $('#sampDone').addEventListener('click', () => { SAMP.edit = false; sampDraw(); });
  $('#sampEdit').addEventListener('click', () => { SAMP.edit = !SAMP.edit; sampDraw(); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && SAMP.edit) { SAMP.edit = false; sampDraw(); } });
}

/* ---------- sliders ---------- */
function mkSliders(root, defs, tgt = () => state, def = () => DEF()) {
  for (const [k, label, min, max, step] of defs) {
    const l = document.createElement('label'), i = document.createElement('input'), o = document.createElement('output');
    l.textContent = label; i.type = 'range'; i.min = min; i.max = max; i.step = step; l.dataset.k = i.dataset.k = o.dataset.k = k;
    const dec = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
    const show = () => { o.textContent = (+i.value).toFixed(dec); o.classList.toggle('clip', AMT.clip.has(k)); };
    const big = () => { if (typeof BIG !== 'undefined' && BIG.sl[k]) BIG.sl[k](); };
    i.addEventListener('input', () => { tgt()[k] = +i.value; show(); big(); update(); });
    const reset = () => { tgt()[k] = def()[k]; i.value = tgt()[k]; show(); big(); update(); };
    i.addEventListener('dblclick', reset); l.addEventListener('dblclick', reset);
    l.title = 'Double-click to reset';
    root.append(l, i, o);
    ctrls[k] = { set: v => { i.value = v; show(); if (typeof BIG !== 'undefined' && BIG.sl[k]) BIG.sl[k](); }, get: () => tgt()[k] };
  }
}
const AMTDEF = [['amt', 'GRADE AMOUNT', 0, 1, 0.01]];
mkSliders($('#amtRow'), AMTDEF);
const DGAMTDEF = [['dgAmt', 'DE-GRADE AMOUNT', 0, 1, 0.01]]; // ① の対のつまみ (同じ部品・同じ置き方)
mkSliders($('#dgAmtRow'), DGAMTDEF);
mkSliders($('#prim'), PRIM, () => state.ue, () => UEG.DEF());
mkSliders($('#regRange'), REG, () => state.ue, () => UEG.DEF());

/* ---------- color wheels (UE と同じ値) ---------- */
// 4 つの範囲 × Saturation / Contrast / Gamma / Gain / Offset。値は UE と同じ [R, G, B, W] で、効く値は RGB × W (Offset は RGB + W)。
// 円盤: 掛け算の値は RGB の色相と彩度 (最大の成分 = 1。中心が無色)、Offset は RGB の差 (中心が 0)。スライダー: W
const REGIONS = [['g', 'Global'], ['s', 'Shadows'], ['m', 'Midtones'], ['h', 'Highlights']];
const WHEELS = [['sat', 'Sat'], ['con', 'Contrast'], ['gam', 'Gamma'], ['gain', 'Gain'], ['off', 'Offset']];
const WR = 60, OFFK = 0.2; // 論理半径 (px)、Offset の円盤の端の大きさ
const hsv1 = (h, s) => [0, 1, 2].map(i => { const k = ((i === 0 ? 5 : i === 1 ? 3 : 1) + h * 6) % 6; return 1 - s * Math.max(0, Math.min(k, 4 - k, 1)); }); // V = 1 の HSV → RGB
const vecRGB = (x, y) => { const m = Math.hypot(x, y), a = Math.atan2(y, x); return [0, 1, 2].map(i => m * Math.cos(a - i * TAU / 3)); }; // 平面の位置 → 和が 0 の RGB
function wheelPos(k, a) { // [R,G,B,W] → 円盤の位置 (-1..1)
  if (k === 'off') { const mean = (a[0] + a[1] + a[2]) / 3, r = a[0] - mean, g = a[1] - mean, b = a[2] - mean; return [r / OFFK, (g - b) / Math.sqrt(3) / OFFK]; }
  const mx = Math.max(a[0], a[1], a[2]), mn = Math.min(a[0], a[1], a[2]); if (mx <= 1e-9 || mx - mn < 1e-9) return [0, 0];
  const s = (mx - mn) / mx, d = mx - mn; let h = mx === a[0] ? ((a[1] - a[2]) / d + 6) % 6 : mx === a[1] ? (a[2] - a[0]) / d + 2 : (a[0] - a[1]) / d + 4;
  const ang = h / 6 * TAU, r = Math.sqrt(s); return [Math.cos(ang) * r, Math.sin(ang) * r];
}
function wheelSet(k, a, x, y) { // 円盤の位置 → RGB (W はそのまま)
  if (k === 'off') { const v = vecRGB(x, y); for (let i = 0; i < 3; i++) a[i] = +(v[i] * OFFK).toFixed(4); return; }
  const r = Math.min(1, Math.hypot(x, y)), h = ((Math.atan2(y, x) / TAU) % 1 + 1) % 1, v = hsv1(h, r * r); for (let i = 0; i < 3; i++) a[i] = +v[i].toFixed(4);
}
const wheelBg = (size = WR * 4) => { // 円盤の背景。size = canvas の画素数 (拡大表示用に大きいものも作る)
  const c = document.createElement('canvas'); c.width = c.height = size;
  const x = c.getContext('2d'), im = x.createImageData(c.width, c.height), R = size / 2;
  for (let py = 0; py < c.height; py++) for (let px = 0; px < c.width; px++) {
    const dx = (px - R) / R, dy = (py - R) / R, r = Math.hypot(dx, dy), i = (py * c.width + px) * 4;
    if (r > 1) continue;
    const rgb = vecRGB(dx, dy), ring = r > 0.88 ? 1 : 0.38, base = r > 0.88 ? 0.5 : 0.17;
    for (let k = 0; k < 3; k++) im.data[i + k] = 255 * clamp01(base + rgb[k] * 0.5 * ring);
    im.data[i + 3] = 255 * clamp01((1 - r) * R);
  }
  x.putImageData(im, 0, 0); return c;
};
const wheelBgImg = wheelBg();
// 円盤と今の値の点を描く。大きさは canvas の画素数に合わせる (小さいホイールと拡大表示で共通)
function wheelPaint(g, cv, bg, k, a) {
  const R = cv.width / 2, s = cv.width / (WR * 4), p = wheelPos(k, a), d = Math.hypot(p[0], p[1]), q = d > 1 ? [p[0] / d, p[1] / d] : p;
  g.clearRect(0, 0, cv.width, cv.height); g.drawImage(bg, 0, 0, cv.width, cv.height);
  g.strokeStyle = '#fff3'; g.lineWidth = s; g.beginPath(); g.moveTo(R, 14 * s); g.lineTo(R, cv.height - 14 * s); g.moveTo(14 * s, R); g.lineTo(cv.width - 14 * s, R); g.stroke();
  g.strokeStyle = '#fff'; g.lineWidth = 3 * Math.min(s, 1.6); g.beginPath(); g.arc(R + q[0] * R * 0.86, R + q[1] * R * 0.86, 9 * Math.min(s, 1.6), 0, TAU); g.stroke();
  g.fillStyle = '#000a'; g.fill();
}
// ポインタの位置 → 円盤の値。表示上の大きさ (getBoundingClientRect) で割るので、拡大しても位置と値がずれない
function wheelXY(cv, k, a, e) {
  const r = cv.getBoundingClientRect();
  let x = ((e.clientX - r.left) / r.width * 2 - 1) / 0.86, y = ((e.clientY - r.top) / r.height * 2 - 1) / 0.86;
  const d = Math.hypot(x, y); if (d > 1) { x /= d; y /= d; }
  wheelSet(k, a, x, y);
}
const wheelDraw = {};
/* 拡大表示: 小さいホイールにマウスを載せて少し (220ms) 止めると、そのホイール 1 個を約 300px で重ねて出す。
 * 点の位置は小さいホイールと同じ所に来るよう、拡大した円盤の中心を小さいホイールの中心に合わせる (画面の端では内側に寄せる)。
 * パネルの外へ出ると閉じる (ドラッグ中は閉じない)。Esc でも閉じる。タッチ (ホバーが無い) では出さない */
const WB = { el: null, cv: null, g: null, bg: null, rec: null, timer: 0, drag: false };
function wbBuild() {
  const el = document.createElement('div'); el.id = 'wheelBig'; el.hidden = true;
  el.innerHTML = '<div class="wbhead"><b></b><small>double-click: reset · move away: close</small></div><canvas></canvas><div class="wbvals"></div><label class="wbw"><span>W</span><input type="range"><output></output></label>';
  document.body.append(el);
  const cv = el.querySelector('canvas'), px = Math.round(300 * Math.min(2, devicePixelRatio || 1)); cv.width = cv.height = px;
  Object.assign(WB, { el, cv, g: cv.getContext('2d'), bg: wheelBg(px) });
  const m = el.querySelector('input'), val = () => WB.rec.val(), redraw = () => { WB.rec.draw(); update(); };
  cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); WB.drag = true; wheelXY(cv, WB.rec.k, val(), e); redraw(); });
  cv.addEventListener('pointermove', e => { if (cv.hasPointerCapture(e.pointerId)) { wheelXY(cv, WB.rec.k, val(), e); redraw(); } else if (WB.drag && !e.buttons) WB.drag = false; });
  cv.addEventListener('lostpointercapture', () => { WB.drag = false; if (!el.matches(':hover')) wbClose(); }); // 離したときに外にいれば閉じる
  cv.addEventListener('dblclick', () => { const a = val(); a[0] = a[1] = a[2] = WB.rec.off ? 0 : 1; redraw(); });
  m.addEventListener('input', () => { val()[3] = +m.value; redraw(); });
  m.addEventListener('dblclick', () => { val()[3] = WB.rec.off ? 0 : 1; redraw(); });
  el.addEventListener('pointerleave', () => { if (!WB.drag) wbClose(); });
}
function wbDraw() {
  const r = WB.rec, a = r.val(), m = WB.el.querySelector('input');
  wheelPaint(WB.g, WB.cv, WB.bg, r.k, a);
  WB.el.querySelector('.wbvals').textContent = `R ${a[0].toFixed(3)}   G ${a[1].toFixed(3)}   B ${a[2].toFixed(3)}`;
  m.value = a[3]; WB.el.querySelector('output').textContent = a[3].toFixed(2);
}
function wbOpen(rec) {
  if (!WB.el) wbBuild();
  const el = WB.el, m = el.querySelector('input');
  WB.rec = rec; m.min = rec.off ? -1 : 0; m.max = rec.off ? 1 : 2; m.step = 0.005;
  el.querySelector('.wbhead b').textContent = `${rec.rname} · ${rec.label}`; el.title = rec.uname;
  wbDraw(); el.hidden = false; chgMarks();
  const s = rec.cv.getBoundingClientRect(), p = el.getBoundingClientRect(), c = WB.cv.getBoundingClientRect();
  const at = typeof ptrIn === 'function' && ptrIn(s), fx = at ? (PTR.x - s.left) / s.width : 0.5, fy = at ? (PTR.y - s.top) / s.height : 0.5; // 小さい円の上のカーソルの点 = 大きい円の同じ点
  const ax = at ? PTR.x : s.left + s.width / 2, ay = at ? PTR.y : s.top + s.height / 2;
  const left = ax - (c.left - p.left) - fx * c.width, top = ay - (c.top - p.top) - fy * c.height;
  el.style.left = Math.max(8, Math.min(innerWidth - p.width - 8, left)) + 'px';
  el.style.top = Math.max(8, Math.min(innerHeight - p.height - 8, top)) + 'px';
}
function wbClose() { clearTimeout(WB.timer); if (WB.el && !WB.drag) { WB.el.hidden = true; WB.rec = null; } }
addEventListener('keydown', e => { if (e.key === 'Escape') { WB.drag = false; wbClose(); } });
// 離したのが YouTube のプレイヤーの上 (別のフレーム) だと pointerup が届かないことがあるので、フォーカスが移ったときと外を押したときにも閉じる
addEventListener('blur', () => { WB.drag = false; wbClose(); });
addEventListener('pointerdown', e => { if (WB.el && !WB.el.hidden && !WB.el.contains(e.target)) { WB.drag = false; wbClose(); } }, true);
$('#wheelsCol').addEventListener('scroll', () => wbClose());
const WRECS = []; // 小さいホイール (既定から動いた印を付ける)
for (const [rk, rname] of REGIONS) {
 const sec = document.createElement('div'), head = document.createElement('div'), grid = document.createElement('div');
 sec.className = 'reg'; head.className = 'reghead'; grid.className = 'reggrid';
 const nm = document.createElement('b'); nm.textContent = rname; head.append(nm);
 sec.append(head, grid); $('#wheels').append(sec);
 for (const [k, label] of WHEELS) {
  const off = k === 'off', box = document.createElement('div'); box.className = 'wheel';
  const cv = document.createElement('canvas'); cv.width = cv.height = WR * 4;
  const m = document.createElement('input'); m.type = 'range'; m.min = off ? -1 : 0; m.max = off ? 1 : 2; m.step = 0.005;
  const cap = document.createElement('span');
  box.append(cv, m, cap); grid.append(box);
  const g = cv.getContext('2d'), val = () => state.ue[rk][k], uname = 'Color' + UEG.UNAME[k] + UEG.RNAME[rk];
  const rec = { rk, k, off, label, rname, uname, cv, val, cap }; WRECS.push(rec);
  const draw = rec.draw = () => {
    const a = val();
    wheelPaint(g, cv, wheelBgImg, k, a);
    m.value = a[3]; cap.textContent = `${label} ${a[3].toFixed(2)}`;
    cap.classList.toggle('clip', AMT.clip.has(rk + '.' + k)); // 強さを上げて範囲で止まっている
    box.title = `${uname}  R ${a[0].toFixed(3)}  G ${a[1].toFixed(3)}  B ${a[2].toFixed(3)}  W ${a[3].toFixed(3)}\nDisc: color (double-click to reset). Slider: W (double-click to reset). Hold the mouse still on the disc to enlarge it.`;
    if (WB.rec === rec) wbDraw();
  };
  wheelDraw[rk + k] = draw;
  const setXY = e => { wheelXY(cv, k, val(), e); draw(); update(); };
  cv.addEventListener('pointerdown', e => { clearTimeout(WB.timer); cv.setPointerCapture(e.pointerId); setXY(e); });
  cv.addEventListener('pointermove', e => { if (cv.hasPointerCapture(e.pointerId)) setXY(e); });
  cv.addEventListener('dblclick', () => { const a = val(); a[0] = a[1] = a[2] = off ? 0 : 1; draw(); update(); });
  // マウスを載せて少し止めたら拡大。通り過ぎるだけなら出さない
  cv.addEventListener('pointerenter', e => { if (e.pointerType !== 'mouse' || e.buttons) return; clearTimeout(WB.timer); WB.timer = setTimeout(() => wbOpen(rec), 220); });
  cv.addEventListener('pointerleave', () => clearTimeout(WB.timer));
  m.addEventListener('input', () => { val()[3] = +m.value; draw(); update(); });
  m.addEventListener('dblclick', () => { val()[3] = off ? 0 : 1; draw(); update(); });
 }
}

/* ---------- curves ---------- */
// 小さいカーブ (#curve) と、マウスを載せると出る大きいカーブ (拡大パネル) の両方に同じものを描き、どちらでも操作できる
const curveCv = $('#curve');
let curveCh = 'm', dragPt = -1;
const CCOL = { m: '#e6e6e6', r: '#ff5a5a', g: '#5ad36a', b: '#5a9bff' };
const curveCvs = () => [curveCv, BIG.ccv].filter(c => c && c.isConnected && (c === curveCv || !BIG.el.hidden));
function drawCurve() { for (const c of curveCvs()) drawCurveOn(c); }
function drawCurveOn(cv) {
  const cg = cv.getContext('2d'), W = cv.width, H = cv.height, R = cv === curveCv ? 3 : 5;
  cg.clearRect(0, 0, W, H);
  cg.strokeStyle = '#2c2f35'; cg.lineWidth = 1; cg.beginPath();
  for (let i = 1; i < 4; i++) { cg.moveTo(i * W / 4, 0); cg.lineTo(i * W / 4, H); cg.moveTo(0, i * H / 4); cg.lineTo(W, i * H / 4); }
  cg.moveTo(0, H); cg.lineTo(W, 0); cg.stroke();
  for (const ch of ['r', 'g', 'b', 'm']) {
    if (ch === curveCh) continue;
    const pts = state.curves[ch]; if (pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 1 && pts[1][1] === 1) continue;
    strokeCurve(ch, 0.35);
  }
  strokeCurve(curveCh, 1);
  cg.fillStyle = CCOL[curveCh];
  for (const p of state.curves[curveCh]) { cg.beginPath(); cg.arc(p[0] * W, (1 - p[1]) * H, R, 0, TAU); cg.fill(); }
  function strokeCurve(ch, alpha) {
    const f = spline(state.curves[ch]);
    cg.globalAlpha = alpha; cg.strokeStyle = CCOL[ch]; cg.lineWidth = cv === curveCv ? 1.4 : 2; cg.beginPath();
    for (let x = 0; x <= W; x += 2) { const y = (1 - clamp01(f(x / W))) * H; x ? cg.lineTo(x, y) : cg.moveTo(x, y); }
    cg.stroke(); cg.globalAlpha = 1;
  }
}
function curveBind(cv) {
  const pos = e => { const r = cv.getBoundingClientRect(); return [clamp01((e.clientX - r.left) / r.width), clamp01(1 - (e.clientY - r.top) / r.height)]; };
  const near = (x, y) => { const r = cv.getBoundingClientRect(), tol = 7 / Math.min(r.width, r.height); return state.curves[curveCh].findIndex(p => Math.hypot(p[0] - x, p[1] - y) < Math.max(0.03, tol)); };
  cv.addEventListener('pointerdown', e => {
    const [x, y] = pos(e), pts = state.curves[curveCh];
    dragPt = near(x, y);
    if (dragPt < 0) { dragPt = pts.findIndex(p => p[0] > x); if (dragPt < 0) dragPt = pts.length; pts.splice(dragPt, 0, [x, y]); }
    cv.setPointerCapture(e.pointerId); drawCurve(); update();
  });
  cv.addEventListener('pointermove', e => {
    if (dragPt < 0 || !cv.hasPointerCapture(e.pointerId)) return;
    const [x, y] = pos(e), pts = state.curves[curveCh];
    const lo = dragPt > 0 ? pts[dragPt - 1][0] + 0.01 : 0, hi = dragPt < pts.length - 1 ? pts[dragPt + 1][0] - 0.01 : 1;
    pts[dragPt] = [clamp(x, lo, Math.max(lo, hi)), y]; drawCurve(); update();
  });
  cv.addEventListener('pointerup', () => { dragPt = -1; });
  cv.addEventListener('dblclick', e => {
    const [x, y] = pos(e), pts = state.curves[curveCh], i = near(x, y);
    if (i >= 0 && pts.length > 2) { pts.splice(i, 1); drawCurve(); update(); }
  });
}
curveBind(curveCv);
function curveSetCh(c) {
  curveCh = c; for (const b of document.querySelectorAll('#curveTabs button, .bigp .ctabs button')) b.classList.toggle('on', b.dataset.c === c); drawCurve();
}
/* カーブ → ホイール: 今のグレード (ホイール + カーブ) を目標に、今のホイールから当てはめ直してカーブを対角線に戻す (White Balance と範囲の境は今のまま)。
 * カーブは UE values・Keep・共有リンクに渡らないので、持ち出す前にこれで値にする。Undo で戻る。返り値: 当てはめの結果 / null */
async function curvesFit() {
  if (curvesId()) { toast('No curves to fit: they are already straight'); return null; }
  if (LFIT.busy) { toast('Still fitting: wait a moment'); return null; }
  LFIT.busy = true; $('#curveFit').disabled = true; toast('Fitting the curves into the wheels…');
  try {
    await UEG.ready; const f = gradeColorFn(), r = await LutFit.fitLut2(c => f(c), { P0: JSON.parse(JSON.stringify(ueEff())), fixed: ['temp', 'tint', 'shMax', 'hiMin', 'hiMax'] });
    setGrade({ ue: r.P, curves: DEF().curves, amt: 1, amtBase: null });
    const big = r.dE.mean > 2 || r.dE.max > 12;
    toastUndo(`Curves fitted into the wheels: color difference \u0394E avg ${r.dE.mean.toFixed(1)}, max ${r.dE.max.toFixed(0)}${big ? ' — part of the curve shape cannot be done with the wheels (small bends are smoothed out)' : ''}.`, () => hUndo());
    return r;
  } catch (e) { console.error(e); toast('Could not fit the curves'); return null; }
  finally { LFIT.busy = false; curveNoteUI(); }
}
function curveNoteUI() { const c = !curvesId(); $('#curveNote').hidden = !c; $('#curveFit').disabled = !c || LFIT.busy; }
$('#curveFit').addEventListener('click', curvesFit);
// Keep・共有の前: カーブが残っていれば、ホイールに当てはめてから続けるかを聞く。true = 続けてよい (カーブ無し)
function curvesAsk(what) {
  if (curvesId()) return Promise.resolve(true);
  const d = $('#crvAsk'); $('#crvAskT').textContent = `The curves are not passed to ${what}`;
  return new Promise(res => {
    const done = v => { d.close(); $('#crvAskFit').onclick = $('#crvAskNo').onclick = d.oncancel = null; res(v); };
    $('#crvAskFit').onclick = async () => { d.close(); res(await curvesFit()); }; // 当てはめの結果 (失敗なら null)
    $('#crvAskNo').onclick = () => done(false); d.oncancel = () => done(false); d.showModal();
  });
}
function curveReset() { state.curves[curveCh] = [[0, 0], [1, 1]]; drawCurve(); update(); }
$('#curveTabs').addEventListener('click', e => { const c = e.target.dataset.c; if (c) curveSetCh(c); });
$('#curveReset').addEventListener('click', curveReset);

/* 拡大の調整パネル (スライダーの組・カーブ): ホイールの拡大と同じ作り。小さい表示にマウスを載せて少し (220ms) 止めると、その上に大きい表示を重ねて出す。
 * そこで値を動かせる (小さい表示と同じ値)。パネルの外へ出ると閉じる (ドラッグ中は閉じない)。Esc・外を押す・列のスクロールでも閉じる。タッチでは出さない */
const BIG = { el: null, key: '', timer: 0, drag: false, ccv: null, sl: {} };
function bigBuild() {
  const el = document.createElement('div'); el.className = 'bigp'; el.id = 'ctlBig'; el.hidden = true; document.body.append(el); BIG.el = el;
  el.addEventListener('pointerdown', () => { BIG.drag = true; });
  addEventListener('pointerup', () => { if (BIG.drag) { BIG.drag = false; if (!el.matches(':hover')) bigClose(); } }, true);
  el.addEventListener('pointerleave', () => { if (!BIG.drag) bigClose(); });
}
function bigClose() { clearTimeout(BIG.timer); if (BIG.el && !BIG.drag) { BIG.el.hidden = true; BIG.key = ''; BIG.sl = {}; } }
/* 拡大の基準: 拡大する直前にカーソルの下にあったつまみが、拡大した後もカーソルの真下に来るように面を置く (カーソルは動かせないので面の方を動かす)。
 * スライダー = カーソルに最も近い行 (ラベル・バー・値の組)。バーの上なら同じ割合の点、ラベルや値の上ならつまみ (今の値) の点をカーソルの下へ。
 * カーブ・ホイール = 小さい面の上の同じ割合の点。画面の端からはみ出す分は寄せる (そのときはずれるので、行の強調で補う)。
 * 置くのは開いたときの 1 回だけ (中で動いても面は動かさない)。基準の行は少しの間強調する */
const PTR = { x: -1, y: -1 };
addEventListener('pointermove', e => { PTR.x = e.clientX; PTR.y = e.clientY; }, true);
const ptrIn = r => PTR.x >= r.left && PTR.x <= r.right && PTR.y >= r.top && PTR.y <= r.bottom;
function sliderAt(roots) { // カーソルに最も近いスライダーの行 { k, f (バーの上の割合、バーの外なら null) }
  let best = null;
  for (const root of roots) for (const i of root.querySelectorAll('input[type=range][data-k]')) {
    const rs = [...root.querySelectorAll(`[data-k="${i.dataset.k}"]`)].map(e => e.getBoundingClientRect()).filter(r => r.width && r.height); if (!rs.length) continue;
    const L = Math.min(...rs.map(r => r.left)), R = Math.max(...rs.map(r => r.right)), T = Math.min(...rs.map(r => r.top)), B = Math.max(...rs.map(r => r.bottom));
    const dx = PTR.x < L ? L - PTR.x : PTR.x > R ? PTR.x - R : 0, dy = PTR.y < T ? T - PTR.y : PTR.y > B ? PTR.y - B : 0, d = Math.hypot(dx, dy * 2); // 縦のずれを重く (行を選ぶ)
    const b = i.getBoundingClientRect(), on = PTR.x >= b.left && PTR.x <= b.right;
    if (!best || d < best.d) best = { d, k: i.dataset.k, f: on ? clamp01((PTR.x - b.left) / b.width) : null };
  }
  return best;
}
function bigPlaceAt(t, fx, fy) { // 面の中の要素 t の (fx, fy) の点がカーソルの下に来るように置く (端では内側に寄せる)
  const el = BIG.el; el.hidden = false; const p = el.getBoundingClientRect(), r = t.getBoundingClientRect();
  el.style.left = clamp(PTR.x - (r.left - p.left) - fx * r.width, 2, Math.max(2, innerWidth - p.width - 2)) + 'px';
  el.style.top = clamp(PTR.y - (r.top - p.top) - fy * r.height, 2, Math.max(2, innerHeight - p.height - 2)) + 'px';
}
function bigFlash(els) { for (const e of els) { e.classList.remove('tgt'); void e.offsetWidth; e.classList.add('tgt'); } } // 基準にしたつまみを少しの間強調
function rowHover(root, on) { // 小さい表示: カーソルに最も近い行のラベルと値を明るく
  for (const e of root.querySelectorAll('.hov')) e.classList.remove('hov');
  if (!on) return; const t = sliderAt([root]); if (t) for (const e of root.querySelectorAll(`[data-k="${t.k}"]`)) e.classList.add('hov');
}
function bigPlace(anchor) { // 小さい表示の左上に合わせて重ねる (画面の端では内側に寄せる)
  const el = BIG.el, a = anchor.getBoundingClientRect(); el.hidden = false; const p = el.getBoundingClientRect();
  el.style.left = Math.max(8, Math.min(innerWidth - p.width - 8, a.left - 12)) + 'px';
  el.style.top = Math.max(8, Math.min(innerHeight - p.height - 8, a.top - 34)) + 'px';
}
function bigSliders(key, title, groups, anchor, roots = [anchor]) { // groups: [[defs, tgt, def]]。roots: 基準のつまみを探す小さい表示
  if (!BIG.el) bigBuild(); if (BIG.key === key && !BIG.el.hidden) return;
  const hit = roots.some(r => ptrIn(r.getBoundingClientRect())) ? sliderAt(roots) : null;
  const el = BIG.el; BIG.key = key; BIG.sl = {}; BIG.ccv = null;
  el.innerHTML = `<div class="wbhead"><b>${title}</b><small>double-click: reset · move away: close</small></div>`;
  const box = document.createElement('div'); box.className = 'sliders'; el.append(box);
  for (const [defs, tgt, def] of groups) for (const [k, label, min, max, step] of defs) {
    const l = document.createElement('label'), i = document.createElement('input'), o = document.createElement('output');
    l.textContent = label; i.type = 'range'; i.min = min; i.max = max; i.step = step; l.dataset.k = i.dataset.k = o.dataset.k = k;
    const dec = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3, show = () => { o.textContent = (+i.value).toFixed(dec); };
    const set = v => { tgt()[k] = v; if (ctrls[k]) ctrls[k].set(v); i.value = v; show(); update(); };
    i.addEventListener('input', () => set(+i.value));
    i.addEventListener('dblclick', () => set(def()[k])); l.addEventListener('dblclick', () => set(def()[k])); l.title = 'Double-click to reset';
    i.value = tgt()[k]; show(); box.append(l, i, o); BIG.sl[k] = () => { i.value = tgt()[k]; show(); };
  }
  const bi = hit && box.querySelector(`input[data-k="${hit.k}"]`);
  if (!bi) { bigPlace(anchor); return chgMarks(); }
  const w = bi.getBoundingClientRect().width || 1, v = (+bi.value - +bi.min) / ((+bi.max - +bi.min) || 1);
  bigPlaceAt(bi, hit.f ?? (7 + v * (w - 14)) / w, 0.5); // バーの外 (ラベル・値) なら、つまみ (今の値) をカーソルの下へ
  bigFlash(box.querySelectorAll(`[data-k="${hit.k}"]`)); chgMarks();
}
function bigCurve(anchor) {
  if (!BIG.el) bigBuild(); if (BIG.key === 'curve' && !BIG.el.hidden) return;
  const el = BIG.el; BIG.key = 'curve'; BIG.sl = {};
  el.innerHTML = '<div class="wbhead"><b>Curves</b><span class="ctabs">' + ['m', 'r', 'g', 'b'].map(c => `<button data-c="${c}">${c === 'm' ? 'Y' : c.toUpperCase()}</button>`).join('') + '</span><button class="creset">Reset</button></div>'
    + '<canvas title="click: add a point · drag: move · double-click: remove · move away: close"></canvas>'; // 説明は title に (カーブを面のいちばん下にして、画面の下端でもカーソルの下に来るように)
  const cv = el.querySelector('canvas'), k = Math.min(2, devicePixelRatio || 1); cv.width = Math.round(420 * k); cv.height = Math.round(300 * k); BIG.ccv = cv; curveBind(cv);
  el.querySelector('.ctabs').addEventListener('click', e => { const c = e.target.dataset.c; if (c) curveSetCh(c); });
  el.querySelector('.creset').addEventListener('click', curveReset);
  { const a = anchor.getBoundingClientRect(); if (ptrIn(a)) bigPlaceAt(cv, (PTR.x - a.left) / a.width, (PTR.y - a.top) / a.height); else bigPlace(anchor); } // カーブの同じ点をカーソルの下へ
  curveSetCh(curveCh); chgMarks();
}
const bigHover = (trigger, open) => {
  const rows = !!trigger.querySelector('input[type=range][data-k]');
  trigger.addEventListener('pointerenter', e => { if (e.pointerType !== 'mouse' || e.buttons) return; clearTimeout(BIG.timer); BIG.timer = setTimeout(open, 220); });
  trigger.addEventListener('pointermove', e => { if (rows && e.pointerType === 'mouse') rowHover(trigger, true); });
  trigger.addEventListener('pointerleave', () => { clearTimeout(BIG.timer); if (rows) rowHover(trigger, false); });
  trigger.addEventListener('pointerdown', () => clearTimeout(BIG.timer)); // 小さい方を直に動かし始めたら、途中で重ねない
};
addEventListener('keydown', e => { if (e.key === 'Escape') { BIG.drag = false; bigClose(); } });
addEventListener('blur', () => { BIG.drag = false; bigClose(); });
addEventListener('pointerdown', e => { if (BIG.el && !BIG.el.hidden && !BIG.el.contains(e.target)) { BIG.drag = false; bigClose(); } }, true);
$('#wheelsCol').addEventListener('scroll', () => { BIG.drag = false; bigClose(); });
{
  const rangesWb = [[REG, () => state.ue, () => UEG.DEF()], [PRIM, () => state.ue, () => UEG.DEF()]];
  for (const id of ['#regRange', '#prim']) bigHover($(id), () => bigSliders('rwb', 'Ranges · White balance', rangesWb, $('#regRange'), [$('#regRange'), $('#prim')]));
  bigHover(curveCv, () => bigCurve(curveCv));
  bigHover($('#amtRow'), () => bigSliders('amt', 'Grade amount (0 = all default · 1 = as set)', [[AMTDEF, () => state, () => DEF()]], $('#amtRow')));
  bigHover($('#dgAmtRow'), () => bigSliders('dgAmt', 'De-grade amount (0 = none · 1 = as estimated)', [[DGAMTDEF, () => state, () => DEF()]], $('#dgAmtRow')));
}

/* ---------- state I/O ---------- */
function syncUI() {
  for (const k in ctrls) ctrls[k].set(ctrls[k].get());
  for (const k in wheelDraw) wheelDraw[k]();
  drawCurve();
  if (typeof dgSync === 'function') dgSync();
}
function parseState(o) { // 保存・共有リンク・Keep の値を確かめて読み、新しい state を返す (state は変えない)
  const d = DEF(), num = v => typeof v === 'number' && Number.isFinite(v);
  const crvParse = (src, wide) => { const C = DEF().curves; for (const c in C) { const a = src && src[c]; if (Array.isArray(a) && a.length >= 2 && a.length <= 32 && a.every(p => Array.isArray(p) && p.length === 2 && p.every(num))) C[c] = a.map(p => [clamp01(p[0]), wide ? clamp(p[1], -1e3, 1e3) : clamp01(p[1])]).sort((p, q) => p[0] - q[0]); } return C; };
  const ntParse = q => { // 逆グレードの値を確かめて読む (state.neutral と state.gnt で共通)
    const pp = q && CL.cmcValidate(q.p); if (!pp) return null;
    const gain = Array.isArray(q.wbGain) && q.wbGain.length === 3 && q.wbGain.every(num) ? q.wbGain.map(v => clamp(v, 0.25, 4)) : null;
    const none = q.method === 'none'; // 前の Estimator: None (ホワイトバランスだけ) = Tone 0・Color 0 と同じ効果として読む (None は 2026-12-13 に無くした)
    return { on: q.on !== false, method: q.method === 'stat' ? 'stat' : 'ml', p: pp, tone: none ? 0 : num(q.tone) ? clamp01(q.tone) : 1, color: none ? 0 : num(q.color) ? clamp01(q.color) : 1,
      // White balance の Off は 2026-12-13 に無くした: 前の Off (と不明な値) は既定の Gray world として読み、Off の間のゲインは捨てる (次の解析で測る。それまでは WB なし = 前の Off と同じ絵)
      wb: WB_M.includes(q.wb) ? q.wb : 'gray', wbS: num(q.wbS) ? clamp01(q.wbS) : 1, wbGain: WB_M.includes(q.wb) ? gain : null };
  };
  if (o && typeof o === 'object') for (const k in d) {
    if (!(k in o)) continue;
    if (k === 'ue') d.ue = UEG.validate(o.ue);
    else if (k === 'tm') d.tm = typeof o.tm === 'string' && Object.prototype.hasOwnProperty.call(UEG.TM, o.tm) ? o.tm : 'filmic';
    else if (k === 'curves') d.curves = crvParse(o.curves);
    else if (k === 'amtBase') { // 元の設定は範囲に切り詰めずに読む (有限の数かだけ確かめ、極端な値には大きめの上限)
      const q = o.amtBase, U = UEG.DEF(), W = v => clamp(v, -1e6, 1e6);
      if (q && typeof q === 'object' && q.ue && typeof q.ue === 'object') {
        for (const r of UEG.RANGES) for (const w of UEG.ROWS) { const a = q.ue[r] && q.ue[r][w]; if (Array.isArray(a) && a.length === 4 && a.every(num)) U[r][w] = a.map(W); }
        for (const f of ['shMax', 'hiMin', 'hiMax', 'tint']) if (num(q.ue[f])) U[f] = W(q.ue[f]);
        if (num(q.ue.temp)) U.temp = clamp(q.ue.temp, 1, 1e9);
        d.amtBase = { ue: U, curves: crvParse(q.curves, true) };
      }
    }
    else if (k === 'neutral') { const v = ntParse(o.neutral); if (v) d.neutral = v; }
    else if (k === 'gnt') { const q = o.gnt, v = q && typeof q.vid === 'string' && /^[\w-]{11}$/.test(q.vid) ? ntParse(q) : null; if (v) d.gnt = { ...v, vid: q.vid }; }
    else if (k === 'dgFirst') d.dgFirst = o.dgFirst !== false;
    else if (num(o[k])) d[k] = o[k];
  }
  d.amt = clamp(num(d.amt) ? d.amt : 1, 0, 1); d.dgAmt = clamp(num(d.dgAmt) ? d.dgAmt : 1, 0, 1); // 以前の 0..2 の値は 1 に丸める
  return d;
}
function applyState(o) {
  AMT.load = true; // 強さ: 読み込んだ元の設定から見えている値を作り直す (amtSync)
  const d = parseState(o);
  state = d; syncUI(); update();
}
// 保存の形式の版 (共有 URL の fv、セッションの fv)。今は以前の形式の移行をしない (互換を保ち始めるときに、ここを見て読み分ける)
const FMT = 1;
const fmtNewer = v => Number.isFinite(+v) && +v > FMT;
const b64e = s => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64d = s => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))));
/* リロードしても動画・再生位置・グレード・表示状態が残るよう IndexedDB に保存する */
// IndexedDB が使えない・止まっているときに画面の下に出す一言 (kind: slow / error / newer / ready)。
// Keep の欄にも短く出す (+ Keep が黙って失敗しないように)。開けたら (ready) Keep の欄の文は消え、+ Keep をそのまま押し直せる
let IDBK = '';
const KEEP_DB = {
  slow: "Can't save Keeps: another tab of this site is open with an older version. Close the other tabs, then reload.",
  error: "Can't save Keeps: this browser does not allow saved data here.",
  newer: "Can't save Keeps here: a newer version is open in another tab. Reload this tab.",
};
function idbWarn(kind, e) {
  IDBK = kind === 'ready' ? '' : kind;
  const k = $('#keepDb'); if (k) { k.hidden = !KEEP_DB[kind]; if (KEEP_DB[kind]) { k.querySelector('span').textContent = KEEP_DB[kind]; k.querySelector('.reload').hidden = kind === 'error'; } }
  const n = $('#idbNote'); if (!n) return;
  const msg = {
    slow: 'Saved data is not available: another tab of YT Grade Studio with an older version is still open and blocks the update. Close the other tabs of this site, then reload. Nothing is lost.',
    error: `Saved data cannot be used in this browser${e && e.name ? ' (' + e.name + ')' : ''}: the session, Keeps, Recent videos and your own reference images are not remembered.`,
    newer: 'A newer version of YT Grade Studio was opened in another tab: reload this tab to keep saving.',
    ready: 'Saved data is available again: reload to restore your last session.',
  }[kind];
  n.querySelector('span').textContent = msg; n.querySelector('.reload').hidden = kind === 'error'; n.hidden = false;
}
const idb = (() => {
  // 開くのを待つのは最初の 3 秒だけ。古い版のタブが版上げを止めている (blocked) ときも、ほかの処理は止めずに失敗として返す
  let db = null, err = null, slow = false, req = null;
  const start = () => req || (req = new Promise((res, rej) => {
    if (!window.indexedDB) return rej(new Error('IndexedDB is not available'));
    let r; try { r = indexedDB.open('yt-grade-studio', 3); } catch (e) { return rej(e); }
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
      if (!d.objectStoreNames.contains('keeps')) d.createObjectStore('keeps', { keyPath: 'id', autoIncrement: true });
      if (!d.objectStoreNames.contains('refs')) d.createObjectStore('refs', { keyPath: 'id', autoIncrement: true }); // 自分で足した参照写真
    };
    r.onblocked = () => { console.warn('IndexedDB upgrade is blocked by another open tab of this site'); if (!db && !slow) { slow = true; idbWarn('slow'); } }; // すぐ知らせる (3 秒待たない)。ほかのタブが閉じれば onsuccess が来て直る
    r.onsuccess = () => {
      db = r.result;
      db.onversionchange = () => { db.close(); db = null; req = null; idbWarn('newer'); }; // 新しい版のタブの邪魔をしない
      if (slow) idbWarn('ready');
      res(db);
    };
    r.onerror = () => rej(r.error);
  }).catch(e => { err = e; idbWarn('error', e); throw e; }));
  const open = () => {
    if (db) return Promise.resolve(db);
    if (err) return Promise.reject(err);
    const p = start();
    if (slow) return Promise.reject(new Error('IndexedDB is not open (blocked)'));
    return Promise.race([p, new Promise((_, rej) => setTimeout(() => { if (!db && !err) { slow = true; idbWarn('slow'); rej(new Error('IndexedDB did not open in time')); } }, 3000))]);
  };
  const run = (mode, fn, store = 'kv') => open().then(db => new Promise((res, rej) => {
    const q = fn(db.transaction(store, mode).objectStore(store));
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
  }));
  return {
    get: k => run('readonly', s => s.get(k)), set: (k, v) => run('readwrite', s => s.put(v, k)),
    keeps: {
      all: () => run('readonly', s => s.getAll(), 'keeps'),
      put: rec => run('readwrite', s => s.put(rec), 'keeps'), // id なしなら採番され、その id が返る
      del: id => run('readwrite', s => s.delete(id), 'keeps'),
    },
    refs: {
      all: () => run('readonly', s => s.getAll(), 'refs'),
      put: rec => run('readwrite', s => s.put(rec), 'refs'),
      del: id => run('readwrite', s => s.delete(id), 'refs'),
    },
  };
})();
let restored = false, sessTimer = 0, idbReadOK = false; // idbReadOK: 起動時に保存データを読めた。読めなかったときは書き込まない (後で開けたときに古いデータを既定値で消さない)
function saveSession(now) {
  if (!restored || !idbReadOK) return; // 復元前に既定値で上書きしない
  clearTimeout(sessTimer);
  const write = () => {
    const t = vidPos();
    idb.set('session', {
      video: video ? { id: video.id, start: t ?? video.start ?? 0 } : null,
      videos: { dg: tabVid.dg, grade: tabVid.grade, [curTab()]: tabVid[curTab()] && video ? vref(video, t ?? video.start ?? 0) : tabVid[curTab()] },
      state: realState(), split, splitPos, splitY, splitAng, splitA, splitTabs: { dg: SPL.dg, grade: SPL.grade, [curTab()]: splGet() }, samp: SAMP.map, big: document.body.classList.contains('big'), tab: document.body.classList.contains('tab-dg') ? 'dg' : 'grade',
      fps: $('#fps').value, scopeMode: $('#scopeMode').value, fv: FMT, hash: location.hash,
    }).catch(e => console.warn('IndexedDB write failed', e));
  };
  if (now === true) write(); else sessTimer = setTimeout(write, 400);
}
let hashTimer = 0;
function saveHash() {
  if (typeof hSoon === 'function') hSoon(); // グレードが変わったかもしれない: 落ち着いたら Undo の履歴に積む
  clearTimeout(hashTimer);
  hashTimer = setTimeout(() => {
    const p = new URLSearchParams();
    if (video && !video.local) { p.set('v', video.id); if (video.start >= 1) p.set('t', Math.floor(video.start)); } // ローカルの動画は URL に入れられない (グレードの値だけ)
    { const o = tabVid[curTab() === 'dg' ? 'grade' : 'dg']; if (o && !o.local && video && o.id !== video.id) p.set('vo', o.id); } // もう一方のタブの動画 (違うときだけ)
    { const st = realState(); if (JSON.stringify(st) !== JSON.stringify(DEF())) p.set('g', b64e(JSON.stringify(st))); }
    if (document.body.classList.contains('big')) p.set('big', '1');
    p.set('tab', document.body.classList.contains('tab-dg') ? 'dg' : 'grade');
    if (p.has('g')) p.set('fv', FMT);
    history.replaceState(null, '', p.toString() ? '#' + p : location.pathname + location.search);
  }, 300);
}
// known: 起動時の復元から渡す、タブごとに前回覚えた位置 ({ dg, grade })。同じ動画なら、リンクの t (整数秒) と一致するとき / t が無い (vo) ときはそちらの細かい位置を使う
function loadHash(known) {
  const p = new URLSearchParams(location.hash.slice(1));
  if (fmtNewer(p.get('fv'))) setTimeout(() => toast('This link was made by a newer version of this tool: some settings may not load. Reload the page to get the newest version.'), 300);
  const at = (k, id, t) => { const q = known && known[k]; return q && q.id === id && (t == null || Math.floor(+q.start || 0) === t) ? Math.max(0, +q.start || 0) : t || 0; };
  if (p.get('g')) { try { applyState(JSON.parse(b64d(p.get('g')))); } catch (e) { console.warn('grade parse failed', e); } }
  if (p.has('big')) setBig(p.get('big') === '1');
  if (typeof setTab === 'function' && restored) setTab(linkTab(p));
  const v = p.get('v'); if (v && /^[\w-]{11}$/.test(v)) loadVideo({ id: v, start: at(curTab(), v, parseInt(p.get('t')) || 0) });
  const vo = p.get('vo'), ok = curTab() === 'dg' ? 'grade' : 'dg'; if (vo && /^[\w-]{11}$/.test(vo)) tabVid[ok] = { id: vo, start: at(ok, vo, null) };
}

/* ---------- ローカルの動画ファイル ----------
 * YouTube の代わりに、この PC の動画ファイルを同じ枠で再生する。ファイルはブラウザの中だけで扱い、どこにも送らない。
 * タブごとに別のファイルを持てる (① と ② で 1 本ずつ。LFILES)。どのタブからも指されなくなったファイルは手放す。
 * 保持は RamPlayer_web と同じ仕様 (タブごと): 開いたファイルのFile System Access のハンドル (と名前・大きさ・更新日時) を IndexedDB に置く。
 * ファイルそのものは複製しない。次に開いたとき、読む許可が残っていればそのまま開き、無ければ「Reopen …」のボタンを出す (押すと許可を求める)。
 * ハンドルが取れないブラウザでは名前だけを覚え、同じファイルをもう一度選んでもらう。履歴 (Recent) には入れない */
const lv = $('#lv');
const LOCAL = { url: '', name: '', size: 0, mod: 0, handle: null, rec: null, recs: {} }; // url など: 今の <video> に出しているファイル。recs: 保存した記録 (id ごと)
const LFILES = new Map(); // 開いているファイル: id → { url, name, size, mod, handle }
const isLocal = () => !!(video && video.local);
const fileId = f => 'file:' + f.name + '|' + f.size + '|' + f.mod;
const localId = () => fileId(LOCAL);
const recId = r => r ? fileId(r) : '';
function lfPrune() { // どのタブからも指されていないファイルを手放す
  const used = new Set(['dg', 'grade'].map(k => tabVid[k] && tabVid[k].local ? tabVid[k].id : null));
  for (const [id, f] of LFILES) if (!used.has(id)) { if (f.stream) f.stream.getTracks().forEach(t => t.stop()); else if (f.url !== LOCAL.url) URL.revokeObjectURL(f.url); LFILES.delete(id); }
  for (const id in LOCAL.recs) if (!used.has(id) && id !== recId(LOCAL.rec)) delete LOCAL.recs[id];
  if (idbReadOK) idb.set('localVideos', LOCAL.recs).catch(e => console.warn('IndexedDB write failed', e));
}
function lvWant() { // 今のタブが開きたいのに開いていないファイルの記録
  const t = tabVid[curTab()];
  if (t && t.local && !LFILES.has(t.id)) return LOCAL.recs[t.id] || (recId(LOCAL.rec) === t.id ? LOCAL.rec : null);
  return !LFILES.size && !video ? LOCAL.rec : null; // 何も開いていない: 最後のファイルを開き直せるように
}
const vref = (v, t) => v.local ? { id: v.id, start: t, local: true, name: v.name, img: v.img } : { id: v.id, start: t };
// YouTube の player と同じ呼び方 (状態: -1 準備中 / 0 終わり / 1 再生中 / 2 一時停止)
const LP = {
  ok: false,
  getPlayerState() { if (!LP.ok) return -1; if (isStill()) return 2; if (lv.ended) return 0; return lv.paused ? 2 : 1; }, // 静止画は常に一時停止として扱う
  getCurrentTime() { return lv.currentTime; },
  getDuration() { return lv.duration; },
  seekTo(t) { const d = lv.duration; lv.currentTime = Math.max(0, Number.isFinite(d) ? Math.min(t, d - 0.001) : t); },
  playVideo() { if (isStill()) return; lv.play().catch(e => console.warn('play failed', e)); }, // 静止画は再生しない (live.js も動かない)
  pauseVideo() { if (!isStill()) lv.pause(); },
};
const P = () => isLocal() ? LP : player, pOK = () => isLocal() ? LP.ok : playerOK;
lv.addEventListener('loadedmetadata', () => { LP.ok = true; if (isLocal() && video.start) LP.seekTo(video.start); update(); });
lv.addEventListener('play', () => { stepT = null; });
lv.addEventListener('loadeddata', () => { // このセッションの履歴に出す動画のサムネイル (最初に出たコマ)
  const it = isLocal() && !video.img && IMGS.find(q => q.vid && q.id === video.id); if (!it || it.thumb || !lv.videoWidth) return;
  setTimeout(() => { try { if (!lv.videoWidth || video.id !== it.id) return; const t = document.createElement('canvas'); t.height = 54; t.width = Math.max(1, Math.round(lv.videoWidth * 54 / lv.videoHeight)); t.getContext('2d').drawImage(lv, 0, 0, t.width, t.height); it.thumb = t.toDataURL('image/jpeg', 0.8); } catch (e) {} }, 300);
});
lv.addEventListener('error', () => { if (isLocal()) toast('This video file cannot be played in this browser (try mp4 / H.264 or webm)'); });
function lvResumeUI(ask) {
  const b = $('#lvResume'), r = lvWant(), show = !!r;
  b.hidden = !show; if (!show) return;
  b.textContent = r.handle ? `Reopen ${r.name}` : `Open ${r.name} again`;
  b.title = r.handle ? 'Open the video file you used last time (the browser asks to allow reading it)' : 'This browser cannot keep access to the file: choose it again';
  if (ask) toast(r.handle ? `Press “Reopen ${r.name}” above to continue with the video file` : `Choose ${r.name} again to continue`);
}
// 開いたファイルを使えるようにする (play: 今のタブで再生する)。新しいファイルは前の保持を置き換える
async function openLocal(file, handle, play = true) {
  if (file && isImgFile(file)) return openImage(file, file.name);
  if (!file || !/^video\/|\.(mp4|m4v|mov|webm|mkv|ogv)$/i.test(file.type || file.name)) return toast('That is not a video file');
  const meta = { name: file.name, size: file.size, mod: file.lastModified }, id = fileId(meta);
  if (!LFILES.has(id)) LFILES.set(id, { ...meta, url: URL.createObjectURL(file), handle });
  { const i = IMGS.findIndex(q => q.id === id), it = i >= 0 ? IMGS.splice(i, 1)[0] : { id, name: file.name, vid: true, thumb: '' }; it.file = file; it.handle = handle || it.handle || null; IMGS.unshift(it); IMGS.splice(IMG_MAX); } // このセッションで開いた動画
  LOCAL.rec = { handle: handle || null, ...meta, savedAt: Date.now() }; LOCAL.recs[id] = LOCAL.rec;
  if (idbReadOK) idb.set('localVideo', LOCAL.rec).catch(e => console.warn('IndexedDB write failed', e)); // 最後に開いたファイル (以前の形式)
  lvResumeUI();
  if (!play) { lfPrune(); return; }
  const tv = [tabVid[curTab()], tabVid[curTab() === 'dg' ? 'grade' : 'dg']].find(q => q && q.local && q.id === id), start = tv ? tv.start || 0 : 0; // 同じファイルなら前回の位置から (このタブに無ければもう一方のタブ)
  if (isLocal() && video.id === id) { LP.seekTo(start); return; }
  loadVideo({ id, start, local: true, name: file.name }); lfPrune();
  saveHash(); saveSession();
}
/* ---------- 静止画を動画の代わりに (File… / 動画の枠へのドロップ / 貼り付け) ----------
 * 画像は「1 コマだけの動画」として扱う: 縮めた絵を canvas に描き、その captureStream を <video id="lv"> の srcObject にする。
 * 表示・① の解析・スコープ・Keep のサムネイルはローカルの動画と同じ経路 (lv / localFrame) で動き、圧縮も掛からない。再生はしない。
 * 入れた画像と、開いたローカルの動画は、このページを開いているあいだだけ覚える (IMGS。IndexedDB には入れない。再読み込みで消える)。
 * 動画は File の参照を持つだけ (中身は複製しない): 許可の出し直しやファイルの選び直しなしで、その場で切り替えられる */
const IMG_MAX = 24, IMG_EDGE = 3840; // 覚える枚数と、長辺の上限 (メモリを抑える)
const IMGS = []; // 画像 { id, name, blob, thumb, w, h } / 動画 { id, name, vid: true, file, handle, thumb } 新しい順 (合わせて IMG_MAX 件)
let imgSeq = 0;
const isImgFile = f => !!f && (/^image\//.test(f.type) || /\.(png|jpe?g|webp|avif|gif|bmp)$/i.test(f.name || ''));
const isStill = () => isLocal() && !!video.img;
async function imgDecode(blob) { // スマホの写真の回転を反映。色は sRGB として扱う (広色域のプロファイルはブラウザが sRGB に変換する)
  let bm; try { bm = await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch (e) { return null; }
  const k = Math.min(1, IMG_EDGE / Math.max(bm.width, bm.height)), c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bm.width * k)); c.height = Math.max(1, Math.round(bm.height * k));
  c.getContext('2d').drawImage(bm, 0, 0, c.width, c.height); if (bm.close) bm.close(); return c;
}
async function openImage(blob, name, it) {
  name = name || 'Pasted image';
  if (!it && blob.lastModified && name !== 'Pasted image') { // 同じファイルを開き直した: 履歴の同じ行を使って先頭へ
    const i = IMGS.findIndex(q => q.name === name && q.blob.size === blob.size && q.blob.lastModified === blob.lastModified);
    if (i >= 0) { it = IMGS[i]; IMGS.splice(i, 1); IMGS.unshift(it); }
  }
  const c = await imgDecode(blob);
  if (!c) { toast(`“${name}” cannot be read as an image in this browser (PNG, JPEG, WebP, AVIF, GIF and BMP work; HEIC, TIFF and EXR do not)`); return false; }
  if (!it) { // 履歴に足す (貼り付けは毎回 1 件)
    const t = document.createElement('canvas'), k = 54 / c.height; t.width = Math.max(1, Math.round(c.width * k)); t.height = 54; t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
    it = { id: 'img:' + (++imgSeq), name, blob, thumb: t.toDataURL('image/jpeg', 0.8), w: c.width, h: c.height }; IMGS.unshift(it); IMGS.splice(IMG_MAX);
  }
  if (!LFILES.has(it.id)) { const s = c.captureStream(0); LFILES.set(it.id, { name, size: blob.size, mod: 0, url: '', handle: null, stream: s, cv: c }); }
  loadVideo({ id: it.id, start: 0, local: true, name, img: true }); lfPrune(); saveHash(); saveSession();
  return true;
}
function imgKick(lf) { // captureStream(0) はコマを頼んだときだけ流す: 出し直すたびに何度か頼む (受け手が付く前の 1 回は捨てられる)
  const t = lf.stream.getVideoTracks()[0]; if (!t || !t.requestFrame) return;
  for (const ms of [0, 60, 200, 600]) setTimeout(() => { try { t.requestFrame(); } catch (e) {} }, ms);
}
// 貼り付け: 画像があれば、マウスが REFERENCES の欄の上なら参照画像へ、それ以外は動画の所へ (今のタブ)。
// 入力欄で文字を貼るとき (クリップボードに文字があるとき) と、画像が無いときは何もしない (普通の貼り付けのまま)
let ptrEl = null;
addEventListener('pointermove', e => { ptrEl = e.target; }, { passive: true });
addEventListener('paste', e => {
  const cd = e.clipboardData; if (!cd) return;
  const files = [...cd.files].filter(isImgFile); if (!files.length) return;
  const a = document.activeElement, typing = a && a.matches && a.matches('input:not([type=range]):not([type=checkbox]):not([type=button]), textarea, [contenteditable=""], [contenteditable="true"]');
  if (typing && [...cd.types].includes('text/plain')) return;
  if (document.querySelector('dialog[open]')) return;
  e.preventDefault();
  if (ptrEl && ptrEl.closest && ptrEl.closest('#refsCol')) return refsAddFiles(files);
  openImage(files[0], files[0].name && files[0].name !== 'image.png' ? files[0].name : 'Pasted image').then(ok => { if (ok) toast(`Pasted image opened in ${curTab() === 'dg' ? '① Capture' : '② Adjust'} (point at REFERENCES and paste to add it there instead)`); });
});
async function pickLocal() {
  if (window.showOpenFilePicker) {
    try {
      const [h] = await showOpenFilePicker({ multiple: false, types: [{ description: 'Videos and images', accept: { 'video/*': ['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.ogv'], 'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif', '.bmp'] } }] });
      if (h) await openLocal(await h.getFile(), h);
    } catch (e) { if (e && e.name !== 'AbortError') { console.warn(e); toast('Could not open that file'); } }
  } else $('#vfile').click();
}
$('#openFile').addEventListener('click', pickLocal);
$('#vfile').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) openLocal(f, null); });
$('#lvResume').addEventListener('click', async () => {
  const r = lvWant(); if (!r) return;
  if (!r.handle) return pickLocal();
  try {
    const perm = r.handle.requestPermission ? await r.handle.requestPermission({ mode: 'read' }) : 'granted'; // クリックの中で許可を求める
    if (perm !== 'granted') return toast('Reading the file was not allowed');
    await openLocal(await r.handle.getFile(), r.handle);
  } catch (e) { console.warn(e); toast('The file could not be found (moved or deleted?). Open it again'); delete LOCAL.recs[recId(r)]; if (LOCAL.rec === r) { LOCAL.rec = null; idb.set('localVideo', null).catch(() => {}); } lvResumeUI(); }
});
/* 動画の枠へのドラッグ & ドロップ。
 * 動画の絵の大半は YouTube の iframe (別オリジン) で、その上のドラッグのイベントはこのページに届かない。そこで、ファイルを持ってウィンドウに
 * 入ってきたら動画の枠全体 (iframe・Split・共有の案内より上) を受け口 (#dropZone) で覆い、そこで受ける。
 * 動画ファイル → 読み込む。画像 → REFERENCES に足す。ほかの所に落としても、ブラウザがファイルを開いてページが切り替わらないよう既定の動きを止める */
const DZ = { el: $('#dropZone'), timer: 0 };
const dzFiles = e => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
function dzShow(on) { clearTimeout(DZ.timer); DZ.el.hidden = !on; if (on) DZ.timer = setTimeout(() => dzShow(false), 400); } // dragover が途切れたら (外へ出た・Esc) 消す
addEventListener('dragenter', e => { if (dzFiles(e)) dzShow(true); });
addEventListener('dragover', e => { if (!dzFiles(e)) return; e.preventDefault(); dzShow(true); if (!DZ.el.contains(e.target) && !e.target.closest('#refsCol')) e.dataTransfer.dropEffect = 'none'; });
addEventListener('drop', e => { if (!dzFiles(e)) return; e.preventDefault(); dzShow(false); });
addEventListener('keydown', e => { if (e.key === 'Escape' && !DZ.el.hidden) dzShow(false); });
DZ.el.addEventListener('dragover', e => { if (!dzFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
DZ.el.addEventListener('drop', async e => {
  if (!dzFiles(e)) return; e.preventDefault(); e.stopPropagation(); dzShow(false);
  const items = [...e.dataTransfer.items].filter(i => i.kind === 'file'), files = items.map(i => i.getAsFile()).filter(Boolean);
  const isVid = f => /^video\//.test(f.type) || /\.(mp4|m4v|mov|webm|mkv|ogv)$/i.test(f.name), isImg = f => /^image\//.test(f.type);
  const vi = files.findIndex(isVid);
  if (vi >= 0) { // ハンドルは await の前に取る (前回のファイルとして覚えておくため)
    const it = items[vi], hp = it.getAsFileSystemHandle ? it.getAsFileSystemHandle().catch(() => null) : Promise.resolve(null);
    const h = await hp; return openLocal(files[vi], h && h.kind === 'file' ? h : null);
  }
  const imgs = files.filter(isImgFile);
  if (imgs.length) return openImage(imgs[0], imgs[0].name); // 画像は動画の代わりに (参照画像へは REFERENCES の欄に落とす)
  toast('That is not a video or image file');
});
// 起動時: 前回のファイルの記録があれば、許可が残っていれば黙って開き直す。無ければボタンを出す
async function localBoot() {
  let r = null, rs = null; try { r = await idb.get('localVideo'); rs = await idb.get('localVideos'); } catch (e) {}
  if (r && r.name) LOCAL.rec = r;
  if (rs && typeof rs === 'object') for (const id in rs) if (rs[id] && rs[id].name) LOCAL.recs[id] = rs[id];
  if (LOCAL.rec && !LOCAL.recs[recId(LOCAL.rec)]) LOCAL.recs[recId(LOCAL.rec)] = LOCAL.rec;
  for (const id in LOCAL.recs) { // タブが指しているファイルごとに: 許可が残っていれば黙って開き直す
    const q = LOCAL.recs[id], cur = tabVid[curTab()];
    if (!q.handle || !q.handle.queryPermission) continue;
    try { if (await q.handle.queryPermission({ mode: 'read' }) === 'granted') { const f = await q.handle.getFile(); const rec = LOCAL.rec; await openLocal(f, q.handle, !video && !!cur && cur.local && cur.id === id); if (rec && recId(rec) !== id) LOCAL.rec = rec; } } catch (e) { console.warn('previous file unavailable', e); }
  }
  const t = tabVid[curTab()]; lvResumeUI(!!(t && t.local && !LFILES.has(t.id) && !video));
}

/* ---------- YouTube ---------- */
function parseYT(s) {
  s = s.trim();
  if (/^[\w-]{11}$/.test(s)) return { id: s, start: 0 };
  let u; try { u = new URL(/^https?:/i.test(s) ? s : 'https://' + s); } catch (e) { return null; }
  const h = u.hostname.replace(/^(www|m|music)\./, ''); let id = null;
  if (h === 'youtu.be') id = u.pathname.split('/')[1];
  else if (h === 'youtube.com' || h === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else { const m = u.pathname.match(/^\/(?:embed|shorts|live|v)\/([\w-]{11})/); if (m) id = m[1]; }
  }
  if (!id || !/^[\w-]{11}$/.test(id)) return null;
  const t = u.searchParams.get('t') || u.searchParams.get('start') || ''; let start = 0;
  if (/^\d+s?$/.test(t)) start = parseInt(t);
  else { const m = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/); if (m) start = (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0); }
  return { id, start };
}
// YouTube IFrame Player API: 再生位置の取得とコマ送り (一時停止 + 微小シーク) に使う
let player = null, playerOK = false, apiReady = false, stepT = null, stepAt = 0;
window.onYouTubeIframeAPIReady = () => { apiReady = true; attachPlayer(0); attachPlayer(1); };
{ const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; s.async = true; document.head.append(s); }
/* URL 欄の横の「Recent」: 上に固定の参照用の動画 (REELS。履歴とは別で、消去や上限の対象にしない)、その下に最近読み込んだ動画 (RECENT_MAX 件、IndexedDB)。
 * 固定の動画を足すときは REELS に 1 行足す (id が空の行は出さない)。REELS[0] は、何も読み込まれていないときに最初に読む動画 */
const REELS = [
  { id: 'JvvNQRHczp8', title: 'Cinematic Color Grades: Reference Reel', len: '11:10' },
  { id: 'fLV68MUtQQo', title: 'Everyday Cinematic Looks: Reference Reel of Common Grades', len: '16:53' },
  // 全部入りの長尺 (約 3 時間・無音)。一覧では "Full collection" の見出しの下に、短い名前 (short) の 1 行で詰めて出す
  { id: 'QgLiP4N8eyU', title: 'Cinematic Color Grades: Reference Reel Sorted by Hue', short: 'Sorted by hue', len: '2:56:31', full: true },
  { id: 'ifHlbZCW2vM', title: 'Cinematic Color Grades: Reference Reel Sorted by Brightness', short: 'Sorted by brightness', len: '2:56:31', full: true },
  { id: 'GocnrJFA4gs', title: 'Cinematic Color Grades: Reference Reel Sorted by Look Type', short: 'Sorted by look type', len: '2:56:31', full: true },
  { id: 'wZm0GOJwWKs', title: 'Cinematic Color Grades: Reference Reel from Common to Distinctive Looks', short: 'From common to distinctive', len: '2:56:31', full: true },
].filter(r => /^[\w-]{11}$/.test(r.id));
const isReel = id => REELS.some(r => r.id === id);
const RECENT_MAX = 12;
let recent = [];
const thumb = id => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
function recentRow(r, del) { // 1 行: サムネイル・題名 (・×)
  const b = document.createElement('div'); b.className = 'rrow' + (video && !video.local && video.id === r.id ? ' cur' : ''); b.title = (r.title || 'youtu.be/' + r.id) + (r.len ? ' (' + r.len + ')' : '') + ' — click to load in this tab';
  const im = new Image(); im.loading = 'lazy'; im.alt = ''; im.src = thumb(r.id); im.onerror = () => { im.style.visibility = 'hidden'; }; im.onload = () => { if (im.naturalWidth <= 120) im.style.visibility = 'hidden'; }; // 読めなければ枠だけ (無い動画は 120×90 の灰色の画像が返る)
  const i = document.createElement('i'); i.append(im); if (r.len) { const l = document.createElement('small'); l.textContent = r.len; i.append(l); }
  const t = document.createElement('span'); t.textContent = r.short || r.title || 'youtu.be/' + r.id; b.append(i, t); if (r.full) { b.classList.add('slim'); b.dataset.len = r.len || ''; }
  b.addEventListener('click', () => { recentShow(false); loadVideo({ id: r.id, start: 0 }); saveHash(); saveSession(); });
  if (del) { const x = document.createElement('button'); x.type = 'button'; x.className = 'x'; x.textContent = '×'; x.title = 'Remove from the history'; x.addEventListener('click', e => { e.stopPropagation(); del(); }); b.append(x); }
  return b;
}
function renderRecent() {
  const hist = recent.filter(r => !isReel(r.id)), pop = $('#recentPop'), h = (txt, tip) => { const e = document.createElement('div'); e.className = 'rhead'; e.title = tip; e.textContent = txt; return e; };
  $('#recent').textContent = `Recent (${hist.length}) ▾`;
  const parts = [];
  const best = REELS.filter(r => !r.full), full = REELS.filter(r => r.full); // サムネイルは開くたびに作り直すので、YouTube 側でまだ無くても後で出る
  if (best.length) parts.push(h('Reference reels', 'Reference videos of graded shots: always listed here, not part of the history'), ...best.map(r => recentRow(r)));
  if (full.length) parts.push(h('Full collection', 'Every shot of the collection (about 3 hours each, silent), in different orders: always listed here, not part of the history'), ...full.map(r => recentRow(r)));
  if (IMGS.length) { // このセッションで開いた画像と動画 (ページを開いているあいだだけ)
    parts.push(h('Opened this session', `Video files and images you opened, dropped or pasted, newest first (last ${IMG_MAX}). Forgotten when the page is reloaded`));
    for (const it of IMGS) {
      const b = document.createElement('div'); b.className = 'rrow' + (video && video.id === it.id ? ' cur' : ''); b.title = `${it.vid ? 'Video file' : `Image (${it.w}×${it.h})`}: ${it.name} — click to show it in this tab`;
      const i = document.createElement('i'); if (it.thumb) { const im = new Image(); im.alt = ''; im.src = it.thumb; i.append(im); }
      const k = document.createElement('b'); k.className = 'kind'; k.textContent = it.vid ? '▶' : '▣'; i.append(k);
      const t = document.createElement('span'); t.textContent = it.name; b.append(i, t);
      b.addEventListener('click', () => { recentShow(false); if (it.vid) openLocal(it.file, it.handle); else openImage(it.blob, it.name, it); }); parts.push(b);
    }
  }
  parts.push(h('Recent', `Videos you loaded, newest first (last ${RECENT_MAX}, stored in this browser). × removes one`));
  if (hist.length) for (const r of hist) parts.push(recentRow(r, () => recentDel(r.id)));
  else { const e = document.createElement('div'); e.className = 'rnone'; e.textContent = 'No videos yet'; parts.push(e); }
  pop.replaceChildren(...parts);
}
function saveRecent() { renderRecent(); if (idbReadOK) idb.set('recent', recent).catch(e => console.warn('IndexedDB write failed', e)); }
function pushRecent(id) {
  if (isReel(id)) { renderRecent(); return; } // 固定の動画は履歴に入れない
  const old = recent.find(r => r.id === id);
  recent = [{ id, title: old ? old.title : '' }, ...recent.filter(r => r.id !== id)].slice(0, RECENT_MAX); saveRecent();
}
function recentUndo(prev, msg) { toastUndo(msg, () => { recent = [...recent, ...prev.filter(p => !recent.some(r => r.id === p.id))].slice(0, RECENT_MAX); saveRecent(); }); } // 消したあとに読んだ動画は残す
function recentDel(id) { const prev = recent; recent = recent.filter(r => r.id !== id); saveRecent(); recentUndo(prev, 'Removed from the history.'); }
const titleAsked = new Set();
function recentTitles() { // 題名の無い行は YouTube の oEmbed から補う (1 本につき 1 回)
  for (const r of recent) if (!r.title && !titleAsked.has(r.id)) {
    titleAsked.add(r.id);
    fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + r.id)).then(q => q.ok ? q.json() : null)
      .then(j => { const q = recent.find(x => x.id === r.id); if (j && j.title && q && !q.title) { q.title = String(j.title).slice(0, 120); saveRecent(); } }).catch(() => {});
  }
}
function recentShow(on) { $('#recentPop').hidden = !on; $('#recent').classList.toggle('open', on); if (on) { renderRecent(); recentTitles(); } }
$('#recent').addEventListener('click', () => recentShow($('#recentPop').hidden));
addEventListener('pointerdown', e => { if (!$('#recentPop').hidden && !e.target.closest('#recentWrap')) recentShow(false); });
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#recentPop').hidden) recentShow(false); });
function noteTitle() { // タイトルはプレイヤー API から取れた時点で補う
  if (isLocal()) return;
  const d = playerOK && player.getVideoData ? player.getVideoData() : null; if (!d || !d.video_id || !d.title) return;
  const r = recent.find(q => q.id === d.video_id); if (r && r.title !== d.title) { r.title = String(d.title).slice(0, 120); saveRecent(); }
}
/* プレイヤーは 2 つまで (iframe 2 枚)。タブごとに別の動画なら別のプレイヤーで持ち、タブの切り替えは表示・非表示だけにする:
 * 読み直さない (cue しない) ので、最後に見ていたコマ・位置・状態がそのまま残り、再生前のサムネイル表示に戻らない。隠した側は一時停止する。
 * 同じ動画なら同じプレイヤーを使い、何もしない。player / playerOK は表示中のプレイヤーを指す */
const ytEls = [yt, (() => { const e = yt.cloneNode(false); e.id = 'yt2'; e.title = 'YouTube player 2'; e.removeAttribute('src'); e.style.visibility = 'hidden'; yt.after(e); return e; })()];
for (const e of ytEls) { e.classList.add('ytp'); Object.assign(e.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', border: '0', display: 'block' }); } // 枠いっぱい: CSS に加えて要素にも直接 (古い CSS が残っていても崩れない)
const SL = [{ p: null, ok: false, vid: null, want: null }, { p: null, ok: false, vid: null, want: null }]; let slot = 0;
function useSlot(i) {
  if (i !== slot) { const o = SL[slot]; if (o.ok) try { if (o.p.getPlayerState() === 1) o.p.pauseVideo(); } catch (e) {} }
  slot = i; player = SL[i].p; playerOK = SL[i].ok;
  ytEls.forEach((e, k) => { e.style.visibility = k === i ? '' : 'hidden'; });
}
function ytLoad(i, v) { // プレイヤー i に動画を読む (初めてなら iframe を作る)
  const s = SL[i]; s.vid = v.id; s.want = v;
  if (s.ok) s.p.cueVideoById({ videoId: v.id, startSeconds: v.start || 0 });
  else if (!s.p) { ytEls[i].src = `https://www.youtube.com/embed/${v.id}?rel=0&playsinline=1&fs=0&enablejsapi=1&origin=${encodeURIComponent(location.origin)}${v.start >= 1 ? '&start=' + Math.floor(v.start) : ''}`; attachPlayer(i); }
}
function attachPlayer(i) {
  const s = SL[i]; if (!apiReady || s.p || !ytEls[i].getAttribute('src')) return;
  try {
    s.p = new YT.Player(ytEls[i], { events: {
      onReady: () => { s.ok = true; if (i === slot) { player = s.p; playerOK = true; } noteTitle(); const v = s.want; if (v && v.id === s.vid && v.start % 1 && s.p.getPlayerState() !== 1) s.p.cueVideoById({ videoId: v.id, startSeconds: v.start }); }, // URL の start は整数秒: 秒の端数まで合わせる // URL の start は整数秒: 秒の端数まで合わせ直す
      onError: e => { if (i !== slot) return; const c = e.data; toast(c === 101 || c === 150 ? 'This video cannot be played here: its owner does not allow embedding, or it does not exist. Pick another video' : c === 100 ? 'This video was not found (removed or private). Pick another video' : `YouTube could not play this video (error ${c}). Pick another video`); },
      onStateChange: e => { if (i !== slot) return; if (e.data === 1) stepT = null; noteTitle(); },
    } });
    if (i === slot) player = s.p;
  } catch (e) { console.warn('YT API attach failed', e); }
}
function loadVideo(v, sw) { // sw: タブの切り替えで、そのタブの動画に戻すだけ
  const prevTab = tabVid[curTab()] ? tabVid[curTab()].id : video ? video.id : null; // このタブが持っていた動画 (再生した区間の帯で、その分だけ消す)
  const lf = v.local ? LFILES.get(v.id) : null;
  if (v.local && !lf) { tabVid[curTab()] = v; lvResumeUI(true); return; } // そのタブのローカルの動画がまだ開き直されていない: 「開き直す」ボタンを出す
  if (lf) Object.assign(LOCAL, { url: lf.url, name: lf.name, size: lf.size, mod: lf.mod, handle: lf.handle }); // <video> に出すファイル
  if (!sw) { // 各タブは自分で読んだ動画を持つ。もう一方のタブがまだ動画を持っていなければ、そのタブが見ていた動画 (無ければこの動画) をそのタブの分として固定する
    const ot = curTab() === 'dg' ? 'grade' : 'dg', prev = video ? vref(video, posNow()) : null;
    if (!tabVid[ot]) tabVid[ot] = prev || vref(v, v.start || 0);
  }
  if (PIN.it) pinRef(null);
  video = v; tabVid[curTab()] = v; stepT = null; if (!sw) lfPrune(); // 指されなくなったローカルのファイルを手放す
  if (typeof histVideo === 'function') histVideo(v.id, !!sw, prevTab); // 再生した区間の帯: このタブの動画を入れ替えた・読み直したら、このタブの分を消す (タブの切り替えでは消さない)
  if (v.local) { // ローカルの動画: <video> で再生 (YouTube のプレイヤーは止めて隠す)
    if (playerOK) try { player.pauseVideo(); } catch (e) {}
    for (const e of ytEls) e.style.visibility = 'hidden'; lv.hidden = false; $('#url').value = '';
    if (lf && lf.stream) { if (lv.srcObject !== lf.stream) { LP.ok = false; lv.removeAttribute('src'); lv.srcObject = lf.stream; } imgKick(lf); lv.play().catch(() => {}); } // 静止画 (流れを再生しないと絵が出ない。状態は LP で一時停止として返す)
    else if (lv.srcObject || lv.src !== LOCAL.url) { LP.ok = false; lv.srcObject = null; lv.src = LOCAL.url; } else if (LP.ok) LP.seekTo(v.start || 0);
  } else {
  lv.pause(); lv.hidden = true;
  pushRecent(v.id);
  $('#url').value = 'https://www.youtube.com/watch?v=' + v.id;
  const o = tabVid[curTab() === 'dg' ? 'grade' : 'dg'], oid = o && !o.local ? o.id : null; // もう一方のタブの動画 (そのプレイヤーは触らない)
  const has = SL.findIndex(q => q.vid === v.id);
  if (sw && has >= 0) useSlot(has); // タブの切り替え: この動画を持っているプレイヤーを出すだけ (読み直さない)
  else {
    const i = SL[slot].vid == null || SL[slot].vid === v.id || SL[slot].vid !== oid ? slot : slot ^ 1; // もう一方のタブの動画を持つプレイヤーは使わない
    useSlot(i); ytLoad(i, v);
  }
  }
  $('#empty').style.display = 'none'; document.body.classList.toggle('still', !!(v.local && v.img)); tabUI();
  update();
}
// 今の動画の実際の再生位置 (秒)。取れないとき (プレイヤーの準備中・別の動画を読み込み中・頭出し待ちで 0 を返すとき) は null。
// タブの切り替えや保存でこれを使い、取れないときは前に覚えた位置 (video.start) のままにする: 0 で上書きして頭に戻さない
function vidPos() {
  if (isLocal()) return LP.ok ? Math.round(lv.currentTime * 1000) / 1000 : null;
  if (!playerOK || !video) return null;
  let d = null; try { d = player.getVideoData && player.getVideoData(); } catch (e) {}
  if (d && d.video_id && d.video_id !== video.id) return null;
  const t = curTime(); if (t == null) return null;
  const st = player.getPlayerState(), s0 = video.start || 0;
  if ((st === 5 || st === -1) && t < 0.5 && s0 >= 0.5) return null;
  if (st === 5 && Math.abs(t - s0) < 1) return s0; // 頭出し待ち: 埋め込み URL の start は整数秒なので、覚えている細かい位置のほうが正しい
  return Math.round(t * 1000) / 1000; // 秒の端数も残す: 一時停止したコマにそのまま戻る (切り捨てると別のコマになり、自動解析が走り直す)
}
const posNow = () => vidPos() ?? (video && video.start) ?? 0;
function curTime() {
  if (!pOK()) return null;
  if (stepT != null && performance.now() - stepAt < 1500) return stepT;
  const t = P().getCurrentTime(); return Number.isFinite(t) ? t : null;
}
function stepFrame(dir) {
  if (!pOK()) return toast('The player is not ready yet');
  const fps = +$('#fps').value;
  P().pauseVideo();
  const t = Math.max(0, (curTime() || 0) + dir / fps);
  stepT = t; stepAt = performance.now();
  P().seekTo(t, true);
}
// 秒で戻す・送る (±1 / ±5 秒)。一時停止中なら止まったまま、移動後のコマはコマ送りと同じ口 (stepT → 止まったコマの解析) に乗る。再生中なら再生を続ける。端で止まる
function seekBy(sec) {
  if (!pOK()) return toast('The player is not ready yet');
  if (isStill()) return;
  const fps = +$('#fps').value, d = P().getDuration ? P().getDuration() : NaN;
  let t = Math.max(0, (curTime() || 0) + sec);
  if (Number.isFinite(d) && d > 0) t = Math.min(t, Math.max(0, d - 1 / fps)); // 最後のコマ
  stepT = t; stepAt = performance.now();
  P().seekTo(t, true);
}
function togglePlay() {
  if (!pOK()) return toast('The player is not ready yet');
  P().getPlayerState() === 1 ? P().pauseVideo() : P().playVideo();
}
$('#stepB').addEventListener('click', () => stepFrame(-1));
$('#stepF').addEventListener('click', () => stepFrame(1));
for (const [id, s] of [['#back5', -5], ['#back1', -1], ['#fwd1', 1], ['#fwd5', 5]]) $(id).addEventListener('click', () => seekBy(s));
$('#playBtn').addEventListener('click', togglePlay);
setInterval(() => {
  const t = curTime(); if (t == null) return;
  const fps = +$('#fps').value;
  $('#tc').textContent = fmtT(t, fps) + (isLocal() && Number.isFinite(lv.duration) ? ' / ' + fmtT(lv.duration, fps) : '');
}, 200);
/* ---------- ローカルの動画のシークバーとサムネイル ----------
 * 参考: RamPlayer_web のタイムライン。帯を幅に応じた枠 (20〜30 個、4K 級は 10〜16 個) に分け、各枠の真ん中の時刻のコマを 96x54 で作って
 * その枠の幅いっぱいに敷く (少し暗く)。マウスを載せると 180x102 のプレビューと時刻を浮かべ、まず近い作り置きを、続けてその時刻のコマを出す。
 * 作るのは裏で 1 枚ずつ (間を空けて)、別のファイルを開いたら作り直し。ドラッグ中は作らない。
 * RamPlayer_web は Mediabunny (WebCodecs) で復号するが、ここは依存を増やさないため、見えない別の <video> を動かして canvas に描く */
const SEEK = { cv: $('#seek'), drag: false, url: '', dur: 0, tv: null, thumbs: new Map(), hov: null, hovT: -1, gen: 0, busy: false, prev: null, want: -1 };
const SEEK_TW = 96, SEEK_TH = 54, SEEK_HOV_MAX = 40;
function fmtT(t, fps) { // M:SS.ff、1 時間を超えたら H:MM:SS.ff (長尺の参照リールは約 3 時間)
  t = Math.max(0, t || 0); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = Math.floor(t % 60), f = Math.floor((t % 1) * fps + 1e-6), p = v => String(v).padStart(2, '0');
  return (h ? `${h}:${p(m)}` : `${m}`) + `:${p(s)}.${p(f)}`;
}
function seekSlots() {
  const w = SEEK.cv.clientWidth || 1, px = (lv.videoWidth || 0) * (lv.videoHeight || 0);
  return px >= 8e6 ? Math.max(10, Math.min(16, Math.floor(w / 72))) : px >= 3.5e6 ? Math.max(14, Math.min(22, Math.floor(w / 56))) : Math.max(20, Math.min(30, Math.floor(w / 44)));
}
function seekReset() { // 別のファイルを開いた: 作り置きを捨てて作り直す
  SEEK.gen++; SEEK.thumbs.clear(); SEEK.hov = null; SEEK.url = LOCAL.url; SEEK.dur = lv.duration;
  if (!SEEK.tv) { SEEK.tv = document.createElement('video'); SEEK.tv.muted = true; SEEK.tv.preload = 'auto'; SEEK.tv.playsInline = true; }
  SEEK.tv.src = LOCAL.url; SEEK.tv.onloadedmetadata = () => fixDur(SEEK.tv); seekWork();
}
function seekGrab(t) { // 見えない <video> を t へ動かし、そのコマを 1 枚の canvas に (w x h)
  const v = SEEK.tv, gen = SEEK.gen;
  return new Promise(res => {
    let done = false; const fin = ok => { if (done) return; done = true; v.removeEventListener('seeked', on); clearTimeout(to); res(ok && gen === SEEK.gen); };
    const on = () => fin(true), to = setTimeout(() => fin(false), 4000);
    v.addEventListener('seeked', on); v.currentTime = Math.max(0, Math.min(t, (v.duration || t) - 0.001));
  }).then(ok => {
    if (!ok || !v.videoWidth) return null;
    const c = document.createElement('canvas'), k = Math.min(1, 180 / v.videoWidth); c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height); return c;
  });
}
async function seekWork() { // 裏で 1 枚ずつ。プレビューが待っている時刻を先に、次に帯の枠を順に
  if (SEEK.busy) return; SEEK.busy = true; const gen = SEEK.gen;
  try {
    while (gen === SEEK.gen && isLocal() && SEEK.url === LOCAL.url) {
      if (SEEK.tv.readyState < 1 || SEEK.tv._fixing || !Number.isFinite(SEEK.tv.duration)) { await sleep(150); continue; }
      if (SEEK.drag) { await sleep(150); continue; }
      const dur = SEEK.tv.duration; if (!Number.isFinite(dur) || dur <= 0) break;
      let job = null;
      if (SEEK.want >= 0) { job = { t: SEEK.want, hov: true }; SEEK.want = -1; }
      else { const n = seekSlots(); for (let i = 0; i < n; i++) { const key = n + ':' + i; if (!SEEK.thumbs.has(key)) { job = { t: (i + 0.5) * dur / n, key }; break; } } }
      if (!job) break;
      const c = await seekGrab(job.t); if (gen !== SEEK.gen) return;
      if (c) { if (job.hov) { SEEK.hov = { t: job.t, c }; seekPrevDraw(); if (typeof histPrevGot === 'function') histPrevGot(job.t, c); } else { SEEK.thumbs.set(job.key, c); seekEvict(); } }
      else if (!job.hov) SEEK.thumbs.set(job.key, null); // 読めない時刻は飛ばす
      await sleep(lv.paused ? 30 : 200); // 再生中は間を広く
    }
  } finally { SEEK.busy = false; }
}
function seekEvict() { // 幅が変わって枠の数が変わったら、古い数の作り置きを捨てる (メモリの上限: 枠の数ぶん + プレビュー 1 枚)
  const n = seekSlots() + ':'; if (SEEK.thumbs.size > 30) for (const k of [...SEEK.thumbs.keys()]) if (!k.startsWith(n)) SEEK.thumbs.delete(k);
}
function seekDraw() {
  const cv = SEEK.cv, on = isLocal() && LP.ok && Number.isFinite(lv.duration) && lv.duration > 0;
  if (cv.hidden === on) { cv.hidden = !on; $('#fpsHint').hidden = on; }
  if (!on) return;
  const dpr = Math.min(2, devicePixelRatio || 1), W = cv.clientWidth, H = cv.clientHeight; if (!W) return;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.fillStyle = '#050608'; g.fillRect(0, 0, W, H);
  const n = seekSlots(), dur = lv.duration;
  if (!SEEK.busy && SEEK.tv && SEEK.url === LOCAL.url) for (let i = 0; i < n; i++) if (!SEEK.thumbs.has(n + ':' + i)) { seekWork(); break; } // 幅が変わって枠が増えた・タブから戻った
  g.globalAlpha = 0.74;
  for (let i = 0; i < n; i++) {
    const c = SEEK.thumbs.get(n + ':' + i); if (!c) continue;
    const x0 = Math.floor(i * W / n), x1 = Math.floor((i + 1) * W / n), sh = c.width * H / (x1 - x0); // 枠の形に合わせて真ん中を切り出す
    const ch = Math.min(c.height, sh); g.drawImage(c, 0, (c.height - ch) / 2, c.width, ch, x0, 0, x1 - x0, H);
  }
  g.globalAlpha = 1; g.fillStyle = 'rgba(0,0,0,.2)'; g.fillRect(0, 0, W, H);
  const x = Math.round(lv.currentTime / dur * W);
  g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(0, H - 4, W, 4); g.fillStyle = '#f08a24'; g.fillRect(0, H - 4, x, 4); // 再生した所
  g.fillStyle = '#fff'; g.fillRect(x - 1, 0, 2, H); g.beginPath(); g.arc(x, 4, 3.5, 0, TAU); g.fill(); // 今の位置
  if (SEEK.hovT >= 0) { const hx = Math.round(SEEK.hovT / dur * W); g.fillStyle = '#ffffff70'; g.fillRect(hx, 0, 1, H); }
}
(function seekLoop() { seekDraw(); requestAnimationFrame(seekLoop); })();
// 長さが書かれていないファイル (MediaRecorder で録った webm など) は duration が Infinity: 一度末尾へ動かすと長さが分かるので、分かったら元の位置へ戻す
function fixDur(v) {
  if (v.duration !== Infinity || v._fixing) return; v._fixing = true; const back = v.currentTime;
  const on = () => { if (!Number.isFinite(v.duration)) return; v.removeEventListener('durationchange', on); v._fixing = false; v.currentTime = back; if (v === lv) { SEEK.dur = lv.duration; update(); } };
  v.addEventListener('durationchange', on); v.currentTime = 1e101;
}
lv.addEventListener('loadedmetadata', () => { fixDur(lv); if (LOCAL.url && SEEK.url !== LOCAL.url) seekReset(); });
const seekTime = e => { const r = SEEK.cv.getBoundingClientRect(); return clamp01((e.clientX - r.left) / r.width) * (lv.duration || 0); };
function seekTo(t) { stepT = null; LP.seekTo(t); }
SEEK.cv.addEventListener('pointerdown', e => {
  if (!isLocal() || !LP.ok) return; SEEK.cv.setPointerCapture(e.pointerId); SEEK.drag = true; seekTo(seekTime(e)); seekPrevShow(e);
});
SEEK.cv.addEventListener('pointermove', e => {
  if (!isLocal() || !LP.ok) return;
  if (SEEK.drag && SEEK.cv.hasPointerCapture(e.pointerId)) seekTo(seekTime(e)); // ドラッグ中も絵が追う
  seekPrevShow(e);
});
const seekEnd = () => { SEEK.drag = false; DGA.seen = -1; }; // 離したら、絵が落ち着いてから自動解析が 1 回走る (一時停止中)
SEEK.cv.addEventListener('pointerup', seekEnd); SEEK.cv.addEventListener('lostpointercapture', seekEnd);
SEEK.cv.addEventListener('pointerleave', () => { if (!SEEK.drag) seekPrevHide(); });
SEEK.cv.addEventListener('lostpointercapture', () => { if (!SEEK.cv.matches(':hover')) seekPrevHide(); });
function seekPrevShow(e) {
  if (!SEEK.prev) { const d = document.createElement('div'); d.id = 'seekPrev'; d.innerHTML = '<canvas width="360" height="204"></canvas><span></span>'; document.body.append(d); SEEK.prev = d; }
  const t = seekTime(e), d = SEEK.prev; SEEK.hovT = t; d.hidden = false;
  d.querySelector('span').textContent = fmtT(t, +$('#fps').value);
  const r = SEEK.cv.getBoundingClientRect(), w = 190; d.style.left = Math.max(8, Math.min(innerWidth - w - 8, e.clientX - w / 2)) + 'px'; d.style.top = (r.top - 132) + 'px';
  if (!SEEK.hov || Math.abs(SEEK.hov.t - t) > 0.5 / (+$('#fps').value || 30) * 2) { SEEK.want = t; seekWork(); }
  seekPrevDraw();
}
function seekPrevDraw() { // その時刻のコマがまだ無ければ、帯の近い作り置きを先に出す
  const d = SEEK.prev; if (!d || d.hidden) return; const t = SEEK.hovT, g = d.querySelector('canvas').getContext('2d');
  let c = SEEK.hov && Math.abs(SEEK.hov.t - t) < 0.25 ? SEEK.hov.c : null;
  if (!c) { const n = seekSlots(), i = Math.min(n - 1, Math.floor(t / (lv.duration || 1) * n)); c = SEEK.thumbs.get(n + ':' + i) || (SEEK.hov && SEEK.hov.c); }
  g.fillStyle = '#000'; g.fillRect(0, 0, 360, 204); if (!c) return;
  const k = Math.min(360 / c.width, 204 / c.height), w = c.width * k, h = c.height * k; g.drawImage(c, (360 - w) / 2, (204 - h) / 2, w, h);
}
function seekPrevHide() { SEEK.hovT = -1; SEEK.want = -1; if (SEEK.prev) SEEK.prev.hidden = true; }
$('#urlForm').addEventListener('submit', e => {
  e.preventDefault();
  const v = parseYT($('#url').value);
  if (!v) return toast('That does not look like a YouTube URL');
  loadVideo(v);
});

/* ---------- toolbar ---------- */
let toastT = 0;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.remove('act'); t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2400); }
// 押せる「Undo」付きの toast (数秒)。押すと undo() を呼ぶ
function toastUndo(msg, undo) {
  const t = $('#toast'), b = document.createElement('button'); t.textContent = msg + ' '; b.textContent = 'Undo'; t.append(b); t.classList.add('show', 'act');
  b.addEventListener('click', () => { clearTimeout(toastT); t.classList.remove('show', 'act'); undo(); });
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show', 'act'), 6000);
}
/* グレードの設定 = ホイール (UE の値。ホワイトバランスと Shadows max / Highlights min・max を含む)・カーブ・レンズ。
 * Reset とルックはこれだけを置き換える。逆グレード (neutral / gnt)・De-grade first (dgFirst) など、ほかの state はそのまま */
const GRADE_KEYS = ['ue', 'tm', 'curves', 'amt', 'amtBase']; // レンズ (bloom / sharpen …) は廃止: 古いデータにあっても読まない
const gradeOf = s => JSON.parse(JSON.stringify(Object.fromEntries(GRADE_KEYS.map(k => [k, s[k]]))));
// 保存物 (Keep・Save した JSON。古い形式は state 丸ごと) からグレードの設定だけを取り出す。無い項目は既定。① の解析結果などは読まない
const gradeFrom = s => gradeOf({ ...DEF(), ...Object.fromEntries(GRADE_KEYS.filter(q => s && typeof s === 'object' && q in s).map(q => [q, s[q]])) });
const gradeIsDef = () => JSON.stringify({ ...gradeOf(state), tm: '' }) === JSON.stringify({ ...gradeOf(DEF()), tm: '' }); // トーンマップの方式は「既定かどうか」に入れない (Reset でも変えない)
function setGrade(g) { applyState({ ...JSON.parse(JSON.stringify(state)), ...g }); saveHash(); saveSession(); }
// 置き換える前のグレードとルックの選択を覚えて、Undo の toast を出す
function gradeUndoable(msg) { return () => toastUndo(msg, () => hUndo()); } // toast の Undo = 全体の Undo (Ctrl+Z) の 1 手戻し
function amtUI() {
  const k = amtK(), chg = Math.abs(k - 1) > 1e-9; $('#amtRow').classList.toggle('chg', chg);
  const kd = dgAmtK(), dchg = Math.abs(kd - 1) > 1e-9; $('#dgAmtRow').classList.toggle('chg', dchg);
  $('#dgLookNote').textContent = dchg ? `neutral → this look × amount ${kd.toFixed(2)}` : 'neutral → this look';
  $('#dgInvNote').textContent = dchg ? `original → neutral × amount ${kd.toFixed(2)}` : 'original → neutral';
  if (AMT.dg !== state.dgAmt) { AMT.dg = state.dgAmt; if (typeof dgSync === 'function') setTimeout(dgSync); } // ① の LUT とプレビューを描き直す
}
function resetUI() {
  const b = $('#reset'), d = gradeIsDef(); if (b.disabled === d) return;
  b.disabled = d; b.title = d ? 'The grade is already at default' : 'Reset the grade (wheels, white balance, curves) to default — asks first';
}
function setBypass(b) { bypass = b; $('#bypass').classList.toggle('on', b); update(); }
$('#bypass').addEventListener('click', () => setBypass(!bypass));
$('#splitPos').addEventListener('input', e => { splitPos = +e.target.value; update(); });
/* ヘッダーの Reset: 確認してから、グレードの設定だけを既定に戻す。Esc・外側のクリック = やめる、Enter = 実行、既定のフォーカスは Cancel */
{
  const pop = $('#resetAsk'), btn = $('#reset');
  const close = () => { pop.hidden = true; removeEventListener('pointerdown', outside, true); removeEventListener('keydown', key, true); };
  const run = () => { close(); if (gradeIsDef()) return; const undo = gradeUndoable('Grade reset to default.'); setGrade({ ...gradeOf(DEF()), tm: state.tm }); activeKeep = null; renderKeeps(); undo(); };
  const outside = e => { if (!pop.contains(e.target) && e.target !== btn) close(); };
  const key = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); btn.focus(); } else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); run(); } };
  btn.addEventListener('click', () => {
    if (!pop.hidden) return close(); if (gradeIsDef()) return;
    const r = btn.getBoundingClientRect(); pop.hidden = false;
    pop.style.left = Math.max(8, Math.min(innerWidth - pop.offsetWidth - 8, r.left + r.width / 2 - pop.offsetWidth / 2)) + 'px'; pop.style.top = (r.bottom + 8) + 'px';
    $('#resetNo').focus(); addEventListener('pointerdown', outside, true); addEventListener('keydown', key, true);
  });
  $('#resetNo').addEventListener('click', close);
  $('#resetYes').addEventListener('click', run);
}
$('#fs').addEventListener('click', () => { document.fullscreenElement ? document.exitFullscreen() : stage.requestFullscreen().catch(() => toast('Could not enter fullscreen')); });
function setBig(b) { document.body.classList.toggle('big', b); $('#big').classList.toggle('on', b); update(); }
$('#big').addEventListener('click', () => setBig(!document.body.classList.contains('big')));
function shareURL() { // 動画 ID + 開始位置 + グレード設定を 1 本の URL に組み立てる
  const p = new URLSearchParams();
  if (video && !video.local) { // ローカルの動画・画像は共有できない (グレードだけ)
    p.set('v', video.id);
    const t = $('#shareT').checked ? Math.floor(curTime() ?? video.start ?? 0) : 0;
    if (t > 0) p.set('t', t);
  }
  if (JSON.stringify(state) !== JSON.stringify(DEF())) { p.set('g', b64e(JSON.stringify(state))); p.set('fv', FMT); }
  if ($('#shareBig').checked) p.set('big', '1');
  return location.origin + location.pathname + (p.toString() ? '#' + p : '');
}
const refreshShare = () => { $('#shareUrl').value = shareURL(); };
$('#share').addEventListener('click', async () => {
  if (!(await curvesAsk('shared links'))) return;
  if (!video) toast('No video loaded: the link will contain the grade only');
  else if (video.local) toast(video.img ? 'Images are not shared: the link contains the grade only' : 'Local video files are not shared: the link contains the grade only');
  $('#shareBig').checked = document.body.classList.contains('big');
  refreshShare(); $('#shareDlg').showModal(); $('#shareUrl').select();
});
$('#shareT').addEventListener('change', refreshShare);
$('#shareBig').addEventListener('change', refreshShare);
$('#shareClose').addEventListener('click', () => $('#shareDlg').close());
$('#shareCopy').addEventListener('click', () => {
  navigator.clipboard.writeText($('#shareUrl').value).then(
    () => { toast('Share link copied'); $('#shareDlg').close(); },
    () => { $('#shareUrl').select(); toast('Copy failed. Please copy the selected URL manually'); });
});

/* ---------- LUT export (Unreal Engine: 256x16, 16-bit PNG) ---------- */
// SVG フィルタと同じ色処理を CPU で評価する。空間系 (ブルーム/シャープ/グレイン/色収差/ビネット) は LUT では表現できないので含めない
function gradeColorFn() { // UE のホイール (正確な計算) → カーブ
  const g = ueReady ? UEG.compile(ueEff()) : (x, o) => { o[0] = x[0]; o[1] = x[1]; o[2] = x[2]; return o; };
  if (curvesId()) return c => g(c, [0, 0, 0]);
  const t = curveLUTs().map(s => s.split(' ').map(Number)), lk = (a, x) => { const f = clamp01(x) * (a.length - 1), i = Math.min(Math.floor(f), a.length - 2); return a[i] + (a[i + 1] - a[i]) * (f - i); };
  return c => { const o = g(c, [0, 0, 0]); return [lk(t[0], o[0]), lk(t[1], o[1]), lk(t[2], o[2])]; };
}
// 画面に出ている色 = 逆グレード → グレード (サムネイル用)
function fullColorFn() {
  const g = gradeColorFn(), np = curTab() === 'grade' ? grNeutral() : neutralParams();
  return np ? c => g(CL.cmcApply(np, c)) : g;
}
function saveBlob(data, name, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
// fn を 3D LUT にして保存する。fmt: 'ue' = Unreal Engine 用 256x16 の 16bit PNG / 'cube' = 33^3 の .cube
const vidTag = () => video.local ? (String(video.name || 'local').replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_').slice(0, 60) || 'local') : video.id; // 書き出すファイル名に入れる名前 (ローカルの動画・画像はファイル名)
async function exportLUT(fn, base, fmt) {
  if (fmt === 'cube') return saveBlob(CL.lutToCube(CL.lutFromFn(fn, 33), 33, base), base + '_33.cube', 'text/plain');
  if (!window.CompressionStream) throw new Error('CompressionStream missing');
  saveBlob(await CL.lutToStripPng(CL.lutFromFn(fn, 16), 16), base + '_LUT_256x16.png', 'image/png');
}
for (const [id, fmt] of [['grLutUE', 'ue'], ['grLutCube', 'cube']]) $('#' + id).addEventListener('click', async () => {
  try {
    await UEG.ready; await exportLUT(gradeColorFn(), 'grade' + (video ? '_' + vidTag() : ''), fmt);
    const skipped = !!grNeutral();
    toast(skipped ? 'LUT exported: wheels + curves only (the de-grade is not part of it)' : fmt === 'ue' ? 'LUT exported: 256x16, 16-bit PNG' : 'LUT exported: 33-point .cube');
  } catch (e) { console.error(e); toast('LUT export failed'); }
});
/* ---------- UE に貼る値 ---------- */
function ueFill() {
  const f = $('#ueFmt').value, P = ueEff(), T = $('#ueText'); // 強さを掛けた実効の値 (画面・LUT と同じ)
  T.value = f === 'py' ? UEG.pyText(P, state.tm) : f === 'pyreset' ? UEG.pyResetText() : f.startsWith('d:') ? UEG.detailsText(P, f.slice(2)) : f === 't3d' ? UEG.t3d(P) : f === 'settings' ? UEG.settingsText(P) : UEG.listText(P);
  T.classList.toggle('wrap', f === 'py' || f === 'pyreset' || f === 'settings'); // 1 行の書式は折り返して全部見せる
  const esc = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const ol = a => '<ol>' + a.map(t => '<li>' + esc(t) + '</li>').join('') + '</ol>';
  const p = t => '<p>' + esc(t) + '</p>';
  const N = {
    py: ol(['One-time setup: enable Edit > Plugins > Python Editor Script Plugin and restart Unreal.',
      'Select the Post Process Volume(s) to update. With nothing selected, the volume named PPV_YTGrade is used, or a new unbound one is created.',
      'Open Window > Output Log, keep the input mode on Cmd, paste this line and press Enter.',
      'It writes the 25 color wheel values and Temperature Type with their override checkboxes. Nothing else is touched (Misc, Color Grading LUT, Film / tone curve, Tonemapping Method stay as they are). Pasting again replaces the same 26 values. Ctrl+Z undoes it.',
      `These values were made for the ${UEG.TM[state.tm].label} tone mapper. If the volume renders with another one (its Tonemapping Method, or the project default), the line still pastes and prints a yellow warning in the Output Log: then choose that tone mapper here (UE tone mapper, next to the UE values button) and send again.`])
      + '<p class="warn">' + esc('Note: every wheel is overridden, so lower-priority volumes no longer affect these settings.') + '</p>',
    pyreset: p('Paste into the Output Log (Cmd mode) the same way. It returns the same 26 values of the selected volume(s) (or PPV_YTGrade) to default and clears their override checkboxes. Other settings are not touched. Nothing is created.'),
    t3d: p('Copy, click the level viewport in UE and use Edit → Paste (Ctrl+V): a new unbound Post Process Volume is created with every value and override set. It adds a new volume every time: delete the old one yourself.'),
    settings: p('The Settings value of a Post Process Volume (T3D / Python import_text).'),
    list: p('One property per line, for reading or typing in by hand.'),
  };
  $('#ueNote').innerHTML = (N[f] || p('In the Details panel of a Post Process Volume: open this group (its rows must be on screen), then right-click the group name → Paste All Properties in Group (or Shift + left click on it). UE does not set the override checkboxes: tick them yourself.'))
  ;
  $('#ueCrv').hidden = curvesId() || f === 'pyreset';
  $('#ueTmNote').textContent = state.tm === 'filmic' ? 'They assume UE defaults: Filmic tone mapper, sRGB working color space. If you changed the Film settings or Tone Curve Amount in UE, the look in UE will differ from here (these values never write them).'
    : `They were made for Tonemapping Method: Standard ACES (${UEG.TM[state.tm].label}${state.tm === 'aces1' ? ', r.HDR.Aces.Version 1' : ''}), sRGB working color space, Expand Gamut 1.0. With the Filmic tone mapper the look in UE will differ from here (these values never write the method).`;
}
// UE のトーンマップの方式の選択 (UE values のボタンの横)。値は変えず、計算の方式だけを替える (Undo の 1 手)
$('#ueTM').addEventListener('change', e => { const v = e.target.value; pvEnd(); state.tm = v; // 先に読む: pvEnd が選択を前の値に戻すことがある (試し見中)
  activeKeep = null; renderKeeps(); update(); saveHash(); saveSession(); toast(`UE tone mapper: ${UEG.TM[state.tm].label}. The wheel values are the same; the picture now shows how UE renders them with it.`); });
$('#ueCrvFit').addEventListener('click', async () => { if (await curvesFit()) ueFill(); });
$('#ueCopy').addEventListener('click', () => { ueFill(); $('#ueDlg').showModal(); });
/* ---------- Send to UE: 橋渡し (ue_bridge.bat = bridge/ue_bridge.py) 経由で、開いている UE に値を入れる ----------
 * つなぎ先: run.bat で開いたページ (localhost) なら、自分を配っているサーバーが橋渡しを兼ねる (同じ origin。ブラウザーの許可も CORS も要らない)。
 * 公開ページからは、この PC の橋渡し (ue_bridge.bat = 8796、または run.bat のサーバー = 8765) へ。こちらは Chrome が「ローカルへの接続」の許可を聞く。
 * 橋渡しには、このボタンを押したときだけつなぐ (読み込みでは探さない: 公開ページを開いただけの人に、ブラウザーの「ローカルへの接続」の許可を出さないため)。
 * UE で動かす Python は uegrade.js (UEG.pySendText / pyListText) が作る。橋渡しは中継だけ */
const BRIDGE_API = 1, REPO_URL = 'https://github.com/tomosud/yt-grade-studio';
const US_LOCAL = location.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(location.hostname); // この PC で配られたページ
const BRIDGES = [...(US_LOCAL ? [''] : []), ...['8796', '8765'].filter(p => !(US_LOCAL && location.port === p)).map(p => 'http://127.0.0.1:' + p)]; // '' = 自分の origin
const US = { src: 'grade', step: '', ue: null, list: [], vols: [], lastUE: '', lastPath: '', tas: true, seq: 0, base: '', st: null };
const usEsc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
// 橋渡しを呼ぶ。届かない = { net: true }、橋渡しが断った / UE で失敗 = { code, message } を投げる
async function usCall(path, body, ms, base = US.base) {
  const mk = tas => { const o = { method: body ? 'POST' : 'GET', headers: { 'X-YT-Grade-Bridge': '1' }, cache: 'no-store', signal: AbortSignal.timeout(ms) };
    if (body) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(body); }
    if (tas && base) o.targetAddressSpace = 'loopback'; return o; }; // Chrome の Local Network Access: 行き先がこの PC だと知らせる (知らないブラウザーは無視するか TypeError)
  let r;
  try { r = await fetch(base + path, mk(US.tas)); }
  catch (e) {
    if (!US.tas || !base || path !== '/v1/status') throw { net: true };
    try { r = await fetch(base + path, mk(false)); US.tas = false; } catch (e2) { throw { net: true }; } // 指定を知らないブラウザー: 指定なしでやり直す
  }
  let j = null; try { j = await r.json(); } catch (e) { }
  if (!r.ok || !j) throw { code: (j && j.error) || 'http_' + r.status, message: (j && j.message) || `The bridge answered ${r.status}.` };
  return j;
}
const usPerm = async () => { try { return (await navigator.permissions.query({ name: 'loopback-network' })).state; } catch (e) { return ''; } }; // Chrome 145 以降。ほかは ''
function usShow(step, html, o = {}) {
  US.step = step; $('#usMsg').innerHTML = html;
  $('#usPickUE').hidden = !(o.pick && US.list.length > 1); $('#usTarget').hidden = !o.target; $('#usRes').hidden = !o.res;
  $('#usGo').hidden = !o.target; $('#usGo').disabled = !!o.busy; $('#usGo').textContent = o.again ? 'Send again' : 'Send';
  $('#usRetry').hidden = !!o.busy || step === 'connect'; $('#usUE').disabled = $('#usVol').disabled = !!o.busy;
  for (const r of document.getElementsByName('usT')) r.disabled = !!o.busy || (r.value === 'old' && !US.vols.length);
  if (o.target && !o.busy) usTargetUI();
  $('#usCrv').hidden = curvesId();
}
const usOl = (head, a, tail = '') => usEsc(head) + '<ol>' + a.map(t => '<li>' + t + '</li>').join('') + '</ol>' + tail;
const usUEName = (d, dup) => `${d.project_name || '(no project)'} — UE ${String(d.engine_version || '').split('-')[0]} — ${d.project_root || d.engine_root || ''}` + (dup ? ` — #${String(d.id).slice(0, 4)}` : ''); // 同じプロジェクトを 2 つ開いているときだけ、見分けの印を付ける
function usTargetUI() { const old = document.querySelector('input[name=usT]:checked')?.value === 'old'; $('#usVol').classList.toggle('off', !old); } // 「新しく追加」のあいだは一覧を薄くする (押せば「既存」に切り替わる)
async function usStart() {
  const seq = ++US.seq, live = () => seq === US.seq && $('#usDlg').open;
  US.ue = null; US.list = []; US.vols = [];
  usShow('connect', 'Connecting to the local program on this PC…', { busy: true });
  // つなぎ先を順に試す。自分の origin はすぐ答える (橋渡しの無いサーバーなら 404)。ほかは長めに待つ: ブラウザーが許可を聞いているあいだは答えが来ない
  let st = null, old = null;
  for (const b of BRIDGES) {
    try { const j = await usCall('/v1/status', null, b ? 60000 : 6000, b); if (j.app === 'yt-grade-ue-bridge') { if (j.api >= BRIDGE_API) { st = j; US.base = b; break; } old = old || j; } } catch (e) { }
    if (!live()) return;
  }
  const link = `<a href="${REPO_URL}" target="_blank" rel="noopener">${REPO_URL.slice(8)}</a>`;
  if (!st && old)
    return usShow('old', usOl(`The local program on this PC is too old for this page (version ${usEsc(old.version || '?')}).`, ['Close its window.', `Update the tool's folder (git pull, or download it again from ${link}).`, 'Start <b>run.bat</b> again.']));
  if (!st && US_LOCAL)
    return usShow('nobridge', usOl('This page is open on this PC, but the program that serves it cannot send to Unreal (it was not started by the current run.bat).', [
      'Close the window that serves this page (an older run.bat, or another local server).',
      'Double-click <b>run.bat</b> in the tool\'s folder. It opens this page again, with Send to UE ready.']));
  if (!st) {
    const perm = await usPerm(); if (!live()) return;
    const head = perm === 'granted' ? 'The browser allows the connection, but nothing answers on this PC: the local program is not running.'
      : perm === 'denied' ? 'This browser is set to block this site from connecting to programs on this PC, so Send to UE cannot work from this page as it is.'
      : 'Could not connect to the local program on this PC. Either it is not running, or the browser\'s question (allow this site to connect to apps on this device) was not answered with Allow.';
    return usShow('nobridge', usOl(head + ' The simplest way:', [
      `Download the tool's folder: ${link} (Code → Download ZIP), and unzip it.`,
      'Double-click <b>run.bat</b> in it. The same page opens from your own PC, and Send to UE works there at once: no browser permission, nothing else to start. (Needs Python 3.)'],
      '<p>Keeps are saved per address, so the ones made on this public page do not appear there: move them with Export… / Import… next to the Keeps.</p>'
      + '<p>To stay on this public page instead: double-click <b>ue_bridge.bat</b> in that folder, keep its window open, press <b>Search again</b>'
      + (perm === 'denied' ? ', and first allow the connection: click the icon at the left of the address bar → site settings.</p>' : perm === 'granted' ? '.</p>' : ' and answer Allow when the browser asks.</p>')));
  }
  US.st = st;
  const ax = !US.base && st.exe; // デスクトップ版 (exe) から配られているとき: 版と、アプリを止める口
  $('#usApp').hidden = !ax; if (ax) $('#usApp').innerHTML = `Desktop app ${usEsc(ax.version)}${ax.commit ? ` (${usEsc(ax.commit)})` : ''} · page ${usEsc(st.current)} · <a href="#" id="usQuit" title="Stops the app on this PC (also: right-click its icon in the notification area → Quit). This page stops working until you start YT Grade Studio again">Quit the app</a>`;
  usShow('find', 'Looking for running Unreal Editors…', { busy: true });
  let r;
  try { r = await usCall('/v1/instances', null, 15000); } catch (e) { if (live()) usFail(e); return; }
  if (!live()) return;
  US.list = r.instances || [];
  if (!US.list.length) {
    return r.ue_processes === 0
      ? usShow('noue', usOl('No Unreal Editor is running on this PC.', ['Open your project in Unreal Editor.', 'Press <b>Search again</b>.']))
      : usShow('reoff', usOl(r.ue_processes ? 'Unreal Editor is running, but it does not answer. Remote Execution is probably off (or Unreal is still starting: then wait and search again).' : 'No Unreal Editor answered.', [
        'In Unreal: <b>Edit → Plugins</b>, enable <b>Python Editor Script Plugin</b> (restart Unreal if it was off).',
        'In Unreal: <b>Edit → Project Settings → Plugins → Python</b>, tick <b>Enable Remote Execution</b>. Leave Multicast Group Endpoint (239.0.0.1:6766) and Multicast Bind Address (127.0.0.1) at their defaults.',
        'Press <b>Search again</b>.']));
  }
  const sel = $('#usUE'); sel.innerHTML = US.list.map(d => `<option value="${usEsc(d.id)}">${usEsc(usUEName(d, US.list.some(x => x !== d && x.project_root === d.project_root)))}</option>`).join('');
  US.ue = US.list.find(d => d.project_root && d.project_root === US.lastUE) || (US.list.length === 1 ? US.list[0] : null);
  if (!US.ue) { // 2 つ以上あって前に送った先も無い: 選ばれるまで、どの UE にも何も送らない (一覧を読むのも選んだ後)
    sel.insertAdjacentHTML('afterbegin', '<option value="">Choose an Unreal Editor…</option>'); sel.value = '';
    return usShow('pick', `${US.list.length} Unreal Editors are running on this PC. Choose the one to send to.`, { pick: true });
  }
  sel.value = US.ue.id;
  await usVolumes(seq);
}
// 選んだ UE の今のレベルの Post Process Volume を読んで、入れ先の選択を出す。keep = その入れ先を選んだままにする (送った直後)
async function usVolumes(seq = ++US.seq, keep = null, resHtml = null) {
  const live = () => seq === US.seq && $('#usDlg').open, many = US.list.length > 1;
  if (!resHtml) usShow('list', `Reading the level of ${usEsc(US.ue.project_name || 'Unreal Editor')}…`, { busy: true, pick: true });
  let res;
  try { res = UEG.pyResult(await usCall('/v1/run', { id: US.ue.id, code: UEG.pyListText() }, 45000)); } catch (e) { if (live()) usFail(e); return; }
  if (!live()) return;
  if (!res.ok || !res.data) return usFail({ code: 'py', message: res.errors.join(' / ') || 'Unreal could not list the Post Process Volumes.' });
  US.vols = res.data.volumes || [];
  const tag = v => [v.unbound ? 'unbound' : 'bound', v.enabled ? '' : 'disabled', v.selected ? 'selected in UE' : ''].filter(Boolean).join(', ');
  $('#usVol').innerHTML = US.vols.map(v => `<option value="${usEsc(v.path)}">${usEsc(v.label)}  (${tag(v)})</option>`).join('');
  $('#usVol').size = Math.max(2, Math.min(8, US.vols.length));
  $('#usLevel').textContent = res.data.level ? ` in level ${res.data.level}` : '';
  // 最初の選択: 送った直後はその入れ先 → UE で選択中 → 前に送った入れ先 → PPV_YTGrade という名前 → どれも無ければ「新しく追加」
  const pick = (keep && US.vols.find(v => v.path === keep)) || US.vols.find(v => v.selected) || US.vols.find(v => v.path === US.lastPath) || US.vols.find(v => v.label === 'PPV_YTGrade');
  if (pick) $('#usVol').value = pick.path;
  for (const r of document.getElementsByName('usT')) r.checked = (r.value === 'old') === !!pick;
  $('#usTmNote').textContent = `The values are made for the ${UEG.TM[state.tm].label} tone mapper (${US.src === 'capture' ? 'the UE tone mapper choice of ② Adjust, as for UE values' : 'UE tone mapper, next to this button'}). Only the 26 color grading values are written; one Ctrl+Z in Unreal undoes it. The level is not saved.`;
  const n = US.vols.length, nsel = US.vols.filter(v => v.selected).length;
  usShow('target', (many ? `${US.list.length} Unreal Editors are running: choose one. ` : `Found ${usEsc(US.ue.project_name || 'Unreal Editor')} (UE ${usEsc(String(US.ue.engine_version || '').split('-')[0])}). `)
    + (n ? `${n} Post Process Volume${n > 1 ? 's' : ''} in the level${nsel > 1 ? ` (${nsel} selected in UE: the first one is chosen here)` : ''}.` : 'The level has no Post Process Volume yet: a new one will be added.')
    + (US.st && US.st.latest && US.st.current && US.st.latest > US.st.current ? ' <span class="warn">A newer version of this tool is published: update the tool\'s folder (git pull, or download it again) and start run.bat again.</span>' : ''),
    { pick: true, target: true, res: !!resHtml, again: !!resHtml });
  if (resHtml) $('#usRes').innerHTML = resHtml;
}
function usFail(e) {
  const m = e.net ? 'The local program stopped answering. Check that its window (run.bat, or ue_bridge.bat) is still open.'
    : e.code === 'ue_no_connect' ? 'That Unreal Editor no longer answers. It may have been closed, or another remote execution client is connected to it.'
    : e.code === 'ue_closed' ? 'Unreal Editor closed the connection before it answered. It may have been closed while sending: check in Unreal whether the values arrived.'
    : e.code === 'ue_timeout' ? 'Unreal Editor did not answer in time. A dialog may be open in Unreal (close it), or Unreal is busy. Check in Unreal whether the values arrived before sending again.'
    : e.code === 'bad_origin' ? 'The UE bridge refused this page: its address is not on the bridge\'s list of allowed pages. (For your own copy of the page, start the bridge with --allow-origin.)'
    : (e.message || 'Something went wrong.');
  usShow('fail', '<span class="warn">' + usEsc(m) + '</span> Press <b>Search again</b> to start over.');
}
async function usSend() {
  const seq = ++US.seq, old = document.querySelector('input[name=usT]:checked')?.value === 'old', path = $('#usVol').value;
  if (old && !path) return toast('Choose a Post Process Volume in the list');
  const target = old ? { path } : { new: true }, tm = state.tm, ue = US.ue;
  usShow('send', `Sending to ${usEsc(ue.project_name || 'Unreal Editor')}…`, { busy: true, pick: true, target: true });
  let res;
  try { res = UEG.pyResult(await usCall('/v1/run', { id: ue.id, code: UEG.pySendText(ueEff(), tm, target) }, 45000)); } catch (e) { if (seq === US.seq) usFail(e); return; }
  if (seq !== US.seq) return;
  const wrote = (res.data && res.data.wrote) || [], warn = res.warnings.map(w => `<li class="w">${usEsc(w)}</li>`).join('');
  let html;
  if (!res.ok) html = '<b class="warn">Unreal reported an error. Nothing may have been written.</b><ul>' + res.errors.map(w => `<li>${usEsc(w)}</li>`).join('') + '</ul>';
  else if (!wrote.length) html = '<b class="warn">Nothing was written: that Post Process Volume is no longer in the level.</b> The list below is up to date: choose again.';
  else {
    US.lastUE = ue.project_root || ''; US.lastPath = wrote[0][1];
    html = `<b>${old ? 'Wrote' : 'Added a new Post Process Volume and wrote'} the 26 color grading values${old ? ' to' : ':'} ${usEsc(wrote.map(w => w[0]).join(', '))}</b> (${usEsc(ue.project_name || 'Unreal Editor')}, made for ${usEsc(UEG.TM[tm].label)}). Ctrl+Z in Unreal undoes it.`
      + (warn ? '<ul>' + warn + '</ul>' : '');
    toast(`Sent to UE: ${wrote.map(w => w[0]).join(', ')}` + (res.warnings.length ? ` (${res.warnings.length} warning${res.warnings.length > 1 ? 's' : ''})` : ''));
  }
  $('#usRes').classList.toggle('bad', !res.ok || !wrote.length);
  await usVolumes(seq, wrote.length ? wrote[0][1] : null, html); // 一覧を読み直す (新しく作ったものを「既存」として選んでおく: もう一度送っても増えない)
}
// どちらの値を送るか: ② の Send to UE = 今のグレード。① の Send to UE = 取り出したルックをホイールに当てはめた値 (① の UE values と同じ手順で ② に入れてから送る)
const usOpen = src => { US.src = src; $('#usSrc').innerHTML = src === 'capture' ? 'Sending <b>the look captured in ① Capture</b>, fitted to the UE color wheels: the same values as <b>UE values</b> in ①. They are now the wheels of ② Adjust.' : 'Sending <b>the grade of ② Adjust</b> (the color wheels).'; $('#usDlg').showModal(); usStart(); };
$('#ueSend').addEventListener('click', () => usOpen('grade'));

/* ---------- デスクトップ版 (YTGradeStudio.exe) の帯 ----------
 * このページが exe から配られているとき (/v1/status の exe) だけ出る。聞くのは自分の origin だけなので、ブラウザーの許可は出ない。
 * - アプリ (exe) の新しい版がある: 「Update and restart」→ exe が自分を入れ替えて起動し直す → 新しい版が答えたら読み直す
 * - ページの新しい版を取り終えた: 「Reload」→ exe がその版に切り替える → 読み直す (使っている途中で版が混ざらないように、切り替えは押したときだけ) */
const AB = { hide: '', wait: false };
async function appBand() {
  if (!US_LOCAL || AB.wait) return;
  let st; try { st = await usCall('/v1/status', null, 5000, ''); } catch (e) { return; }
  const x = st && st.exe, el = $('#appBand'); if (!x) return;
  const h = x.busy === 'update' ? 'Updating the app…'
    : x.update ? `A new version of the app is available (${usEsc(x.version)} → ${usEsc(x.update)}). <button id="abUpd" class="primary">Update and restart</button>` + (x.error ? ` <span class="warn">${usEsc(x.error)}</span>` : '')
    : x.page_ready ? 'A newer version of this page is ready. <button id="abPage" class="primary">Reload</button>' : '';
  el.hidden = !h || AB.hide === h; if (h && el.dataset.h !== h) { el.dataset.h = h; el.innerHTML = h + '<button id="abX" title="Hide this">×</button>'; }
}
$('#appBand').addEventListener('click', async e => {
  const el = $('#appBand'), id = e.target.id;
  if (id === 'abX') { AB.hide = el.dataset.h; el.hidden = true; }
  if (id === 'abPage') { try { await usCall('/v1/app/pages', {}, 8000, ''); } catch (e2) { } location.reload(); }
  if (id === 'abUpd') {
    AB.wait = true; el.textContent = 'Updating the app… (the page reloads when the new version is running)';
    let from = '', err = '';
    try { from = (await usCall('/v1/status', null, 5000, '')).exe.version; await usCall('/v1/app/update', {}, 8000, ''); } catch (e2) { err = 'Could not start the update.'; }
    for (let i = 0; !err && i < 120; i++) { // 入れ替えのあいだは答えが無い: 新しい版が答えるまで待つ
      await new Promise(r => setTimeout(r, 1500));
      try { const x = (await usCall('/v1/status', null, 4000, '')).exe; if (x && x.version !== from) return location.reload(); if (x && x.error) err = x.error; } catch (e2) { }
    }
    AB.wait = false; el.dataset.h = ''; el.innerHTML = `<span class="warn">${usEsc(err || 'The app did not come back. Start YT Grade Studio again.')}</span><button id="abX" title="Hide this">×</button>`;
  }
});
$('#usApp').addEventListener('click', async e => {
  if (e.target.id !== 'usQuit') return; e.preventDefault();
  try { await usCall('/v1/app/quit', {}, 5000, ''); } catch (e2) { return; }
  US.seq++; $('#usApp').hidden = true; usShow('quit', 'The app has stopped. To use this page again, start YT Grade Studio (Start menu or the desktop shortcut) and reload.');
});
appBand(); setInterval(appBand, 600000);
$('#usRetry').addEventListener('click', usStart);
$('#usGo').addEventListener('click', usSend);
$('#usClose').addEventListener('click', () => $('#usDlg').close());
$('#usUE').addEventListener('change', e => { const d = US.list.find(d => d.id === e.target.value); if (!d) return; US.ue = d; e.target.querySelector('option[value=""]')?.remove(); usVolumes(); });
for (const ev of ['mousedown', 'focus', 'change']) $('#usVol').addEventListener(ev, () => { if (US.vols.length) { document.querySelector('input[name=usT][value=old]').checked = true; usTargetUI(); } });
for (const r of document.getElementsByName('usT')) r.addEventListener('change', usTargetUI);
$('#usCrvFit').addEventListener('click', async () => { if (await curvesFit()) $('#usCrv').hidden = true; });
// sRGB (0..1) → CIE Lab → ΔE (1976)
const labOf = c => { const l = c.map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4), X = (0.4124 * l[0] + 0.3576 * l[1] + 0.1805 * l[2]) / 0.95047, Y = 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2], Z = (0.0193 * l[0] + 0.1192 * l[1] + 0.9505 * l[2]) / 1.08883, f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116; return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))]; };
const dE = (a, b) => { const p = labOf(a), q = labOf(b); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
$('#ueFmt').addEventListener('change', ueFill);
$('#ueClose').addEventListener('click', () => $('#ueDlg').close());
$('#ueDo').addEventListener('click', () => navigator.clipboard.writeText($('#ueText').value).then(() => toast('UE values copied'), () => { $('#ueText').select(); toast('Copy failed. Please copy the selected text manually'); }));
addEventListener('keydown', e => {
  if (e.target.matches('input:not([type=range]), select, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'b') setBypass(!bypass);
  else if (k === 't') setBig(!document.body.classList.contains('big'));
  else if (k === ',') stepFrame(-1);
  else if (k === '.') stepFrame(1);
  else if (k === 'k') togglePlay();
  else if ((k === 'arrowleft' || k === 'arrowright') && !e.target.matches('input, [contenteditable]')) { e.preventDefault(); seekBy((k === 'arrowleft' ? -1 : 1) * (e.shiftKey ? 5 : 1)); } // ← / → = 1 秒、Shift = 5 秒 (つまみにフォーカスがあるときはつまみの矢印)
});

/* ---------- scopes (任意: タブキャプチャでグレーディング後の映像を解析) ---------- */
const scopeCv = $('#scope'), sg = scopeCv.getContext('2d');
const smp = document.createElement('canvas'); smp.width = 256; smp.height = 144;
const sctx = smp.getContext('2d', { willReadFrequently: true });
let capVideo = null, capStream = null, scopeTimer = 0, capCropped = false;
/* 共有の切り出し: 'crop' = #stage (重ねたフィルタごと写る。一時停止の解析・Keep のサムネイル・スコープの今の経路) /
 * 'elem' = Element Capture で #vidWrap (動画だけ) を写す。使えるときは共有中ずっと (再生中の追従とスコープ)。一時停止の解析・Keep のサムネイルは 'crop' に戻して読む。
 * elemOK: このタブを切り出せていて、ブラウザに Element Capture がある (Chrome 132 以降)。frameAt: 最後にコマが届いた時刻 (切り替えの後の古いコマを読まないため) */
const CAP = { mode: 'crop', want: 'crop', at: 0, frameAt: 0, elemOK: false, cropT: null, elemT: null, job: null, hold: 0 }; // hold: 今の切り出しで読んでいる途中 (live.js は切り替えない)
function capSetMode(m) {
  if (!capStream || (m === 'elem' && !CAP.elemOK)) return Promise.resolve();
  if (CAP.want === m && CAP.job) return CAP.job; CAP.want = m;
  const stream = capStream;
  return CAP.job = (CAP.job || Promise.resolve()).then(async () => {
    if (CAP.want !== m || CAP.mode === m || capStream !== stream) return;
    const tr = stream.getVideoTracks()[0];
    try {
      if (m === 'elem') await tr.restrictTo(CAP.elemT || (CAP.elemT = await RestrictionTarget.fromElement($('#vidWrap'))));
      else await tr.cropTo(CAP.cropT || (CAP.cropT = await CropTarget.fromElement(stage)));
      CAP.mode = m; CAP.at = performance.now();
    } catch (e) { console.warn('capture mode ' + m + ' failed', e); if (m === 'elem') { CAP.elemOK = false; CAP.want = ''; capSetMode('crop'); } }
  });
}
// 切り替えの後のコマが届くまで待つ (最長 ms)。切り替えていなければすぐ返る
function capFresh(ms = 1500) {
  if (CAP.frameAt > CAP.at || !capVideo) return Promise.resolve();
  return new Promise(res => { const t0 = performance.now(), w = () => (CAP.frameAt > CAP.at || performance.now() - t0 > ms ? res() : setTimeout(w, 20)); w(); });
}
/* タブ共有が無いあいだは、動画に色の処理を掛けず、動画から読む・動画に掛ける操作を止める (capLock)。
 * 共有が無いと解析も逆グレードの推定もできず、値と絵が合わなくなる: 間違った絵を正しいものと思わないように。
 * 止めないもの: 固定した参照画像の上のグレード (動画ではない)、静止画の解析 (Image…)、LUT・UE values、Keep・Save・Open・Reset (値だけを扱う)。値は消さない */
const capSupported = () => !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
const capLock = () => !!video && !PIN.it && !capStream && !isLocal(); // ローカルの動画は共有なしで直接読めるので止めない
const canRead = () => !!capStream || isLocal(); // 動画のコマを読める
// 止める部分: Grade タブは SOURCE からカーブまで (LUT の書き出しは残す)、De-grade タブは動画から読む操作
const LOCK_DG = ['#dgAutoBar', '#dgAnalyze', '#dgAdd', '#sampEdit', '#sampFull'];
let lockKey = '';
function lockUI() {
  const lk = capLock(), sup = capSupported(), pin = !!PIN.it, key = [lk, sup, pin].join('|'); if (key === lockKey) return; lockKey = key;
  document.body.classList.toggle('caplock', lk);
  const els = [...LOCK_DG.map(s => $(s))];
  for (const c of $('#wheelsCol').children) { if (c.classList.contains('lockNote')) continue; if (c.querySelector && c.querySelector('#grLutUE') || (c.nextElementSibling && c.nextElementSibling.querySelector && c.nextElementSibling.querySelector('#grLutUE'))) continue; /* LUT の節 (見出しと図) は止めない */ if (!c.classList.contains('phead') || c !== $('#wheelsCol').firstElementChild) els.push(c); }
  for (const e of els) if (e) { e.inert = lk; e.classList.toggle('vlock', lk); }
  for (const s of LOCK_DG) { const e = $(s); if (e && pin && !lk) { e.inert = true; e.classList.add('vlock'); e.title = e.title.replace(/ \(off while a reference image is pinned\)$/, '') + ' (off while a reference image is pinned)'; } else if (e) e.title = e.title.replace(/ \(off while a reference image is pinned\)$/, ''); } // 固定した参照画像は ① の解析の入力にしない
  const msg = sup ? 'Tab sharing is off: the video is shown as it is and these tools are off (without it the video cannot be read, so the picture would not match the values). Allow it to continue with the same values.'
    : 'This browser cannot share a tab (use Chrome or Edge on a computer), so the tools are off on the video. Reference images (click one in REFERENCES) and still images (Image…) still work.';
  for (const n of document.querySelectorAll('.lockNote')) { n.hidden = !lk; n.querySelector('span').textContent = msg; n.querySelector('button').hidden = !sup; }
}
const CAPG = { err: '', closed: false, ui: '' }; // De-grade の開始ボタン: err = 断られた理由、closed = 閉じた (帯の Allow tab sharing で許可する)
function drawScopeIdle() {
  $('#scopeArea').textContent = '';
  sg.fillStyle = '#000'; sg.fillRect(0, 0, scopeCv.width, scopeCv.height);
  sg.fillStyle = '#555'; sg.font = '12px sans-serif'; sg.textAlign = 'center';
  sg.fillText('Scopes stopped', scopeCv.width / 2, scopeCv.height / 2);
}
// タブ共有が断られた理由を、次に何をすればよいかが分かる言葉にする
function capErrText(e) {
  const n = e && e.name;
  if (n === 'NotAllowedError') return 'Tab sharing was not allowed: Cancel was pressed, or the browser or the system blocks screen capture for this site.';
  if (n === 'InvalidStateError') return 'The browser only asks for sharing right after a click. Press the button again.';
  if (n === 'NotFoundError' || n === 'NotReadableError' || n === 'AbortError') return 'The tab could not be captured (' + n + '). Try again; if it keeps failing, reload the page.';
  return 'Tab sharing failed' + (n ? ' (' + n + ')' : '') + '.';
}
// 共有を始める。成功したら true。断られたら理由を CAPG.err に残す (De-grade の開始ボタンに出す)
// getDisplayMedia は、押したボタンの処理の中で最初に呼ぶ (間に await を挟むと、ブラウザが許可を求めない)
async function startScopes() {
  CAPG.err = '';
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) { CAPG.err = 'This browser cannot share a tab. Use Chrome or Edge on a computer.'; dgAutoUI(); toast('This browser does not support screen capture'); return false; }
  try {
    capStream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: false, preferCurrentTab: true, selfBrowserSurface: 'include' });
  } catch (e) { CAPG.err = capErrText(e); dgAutoUI(); toast('Tab sharing was not allowed'); return false; }
  const track = capStream.getVideoTracks()[0];
  let cropped = false, canCrop = !!(window.CropTarget && track.cropTo);
  try { if (canCrop) { await track.cropTo(await CropTarget.fromElement(stage)); cropped = true; } } catch (e) { console.warn('cropTo failed', e); }
  if (canCrop && !cropped) setTimeout(() => toast('Another tab or window seems to be shared: for correct results stop sharing and choose “This tab”'), 300); // 切り出せるブラウザで失敗 = 別のタブ・画面を選んだ
  capCropped = cropped;
  Object.assign(CAP, { mode: 'crop', want: 'crop', at: performance.now(), frameAt: 0, job: null, elemT: null, cropT: null, elemOK: cropped && !!(window.RestrictionTarget && track.restrictTo) });
  $('#scopeHint').textContent = cropped ? 'Measuring the processed picture.' : 'Analyzing the whole shared surface (region cropping is unavailable in this browser; choose "This tab" for best results).';
  capVideo = document.createElement('video'); capVideo.muted = true; capVideo.srcObject = capStream; await capVideo.play();
  { const v = capVideo, cb = () => { if (capVideo !== v) return; CAP.frameAt = performance.now(); v.requestVideoFrameCallback(cb); }; if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(cb); else CAP.frameAt = Infinity; } // コマが届いた時刻
  track.addEventListener('ended', stopScopes);
  $('#scopeBtn').textContent = 'Stop'; $('#scopeBtn').classList.add('on');
  scopeTimer = setInterval(drawScope, 66);
  dgAutoUI(); update();
  return true;
}
function stopScopes() {
  clearInterval(scopeTimer); scopeTimer = 0;
  if (capStream) capStream.getTracks().forEach(t => t.stop());
  capStream = capVideo = null; capCropped = false; Object.assign(CAP, { mode: 'crop', want: 'crop', elemOK: false, job: null, elemT: null, cropT: null, hold: 0 });
  $('#scopeBtn').textContent = 'Start'; $('#scopeBtn').classList.remove('on');
  drawScopeIdle();
  CAPG.err = ''; CAPG.closed = false; dgAutoUI(); update(); // 共有が切れたら開始ボタンに戻し、動画の処理を止める (値は残す)
}
$('#scopeBtn').addEventListener('click', () => capStream ? stopScopes() : startScopes());
// スコープは処理後の絵を測る。元の絵を読めるとき (ローカルの動画は <video> を直接、YouTube は Element Capture で動画の部分だけ) は、
// 画面と同じ色の処理 (逆グレード → Grade タブはホイールとカーブ) を 17^3 の LUT で掛けて、Split の位置に関係なく全面を測る。
// 掛け方は LUT の書き出しと同じ CPU の計算 (画面のフィルタはその近似)。読めないとき (退避) は、画面を写したものの処理後の側だけを測る
const SCL = { key: '', L: null, N: 17 };
function scopeGrade(d) {
  const np = bypass ? null : shownNeutral(), gr = !bypass && curTab() === 'grade' && !PIN.it;
  const key = JSON.stringify([np, gr && [state.ue, state.curves, state.amt], ueReady]);
  if (key !== SCL.key) { SCL.key = key; const g = gr ? gradeColorFn() : null; SCL.L = np || g ? CL.lutFromFn(c => { const x = np ? CL.cmcApply(np, c) : c; return g ? g(x) : x; }, SCL.N) : null; }
  if (!SCL.L) return; const o = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) { CL.lutSample(SCL.L, SCL.N, [d[i] / 255, d[i + 1] / 255, d[i + 2] / 255], o); d[i] = o[0] * 255; d[i + 1] = o[1] * 255; d[i + 2] = o[2] * 255; }
}
const SCOPE_LF = document.createElement('canvas'); // ローカルの動画を枠の形 (黒帯込み) に縮めて描く (localFrame と同じ置き方、小さく)
function scopeLocal() {
  const vw = lv.videoWidth, vh = lv.videoHeight, sr = stage.getBoundingClientRect(), A = sr.width / Math.max(1, sr.height);
  const W0 = 640, H0 = Math.max(1, Math.round(W0 / A)), k = Math.min(W0 / vw, H0 / vh), c = SCOPE_LF;
  if (c.width !== W0) c.width = W0; if (c.height !== H0) c.height = H0;
  const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, W0, H0); g.drawImage(lv, (W0 - vw * k) / 2, (H0 - vh * k) / 2, vw * k, vh * k);
  return c;
}
// 画面を写したもの (退避の経路) から測るとき: Split の処理後の側だけを残す。線から 8px・ノブ・両側のラベルの近くは外す (alpha = 0)。残った割合を返す
function scopeMaskSplit(d, sw, sh, rx, ry, rw, rh) {
  const sr = stage.getBoundingClientRect(), W = sr.width, H = sr.height, a = splitAng * Math.PI / 180, nx = Math.cos(a), ny = Math.sin(a), kx = splitPos * W, ky = splitY * H;
  const avoid = ['#swKnob', '#swA', '#swB'].map(s => $(s)).filter(e => e && !$('#swipe').hidden && e.style.visibility !== 'hidden').map(e => { const r = e.getBoundingClientRect(); return [r.left - sr.left - 4, r.top - sr.top - 4, r.right - sr.left + 4, r.bottom - sr.top + 4]; });
  let keep = 0;
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const X = (rx + (x + 0.5) / sw * rw) * W, Y = (ry + (y + 0.5) / sh * rh) * H, i = (y * sw + x) * 4;
    const ok = (X - kx) * nx + (Y - ky) * ny >= 8 && !avoid.some(r => X >= r[0] && X <= r[2] && Y >= r[1] && Y <= r[3]);
    if (ok) keep++; else d[i + 3] = 0;
  }
  return keep / (sw * sh);
}
// 動画の枠 (stage) に、上に重なる表示 (参照画像の拡大・再生した区間の帯の拡大) が掛かっているか。タブ共有の切り出し (crop) はそれも写す
function overStage() {
  const r = stage.getBoundingClientRect();
  return ['#refZoom', '#histZoom', '#histTip'].some(q => { const e = $(q); if (!e || e.hidden) return false; const b = e.getBoundingClientRect(); return b.width && b.right > r.left && b.left < r.right && b.bottom > r.top && b.top < r.bottom; });
}
function drawScope() {
  if (!capVideo || capVideo.readyState < 2 || document.hidden) return;
  if (rawView) return; // 一時停止の読み取りの間 (フィルタを外した画面) は測らない
  if (!isLocal() && CAP.mode !== 'elem' && overStage()) return; // 画面を写す経路で、参照画像の拡大表示・帯の拡大が動画に重なっている: 重なったものを測らない (前の表示のまま)
  // 測るもの: 'local' = ローカルの動画を直接、'elem' = Element Capture (動画の部分だけ)、'screen' = 画面を写したもの (退避の経路・参照画像を固定中)
  const kind = PIN.it ? (!isLocal() && CAP.mode === 'elem' ? (curTab() === 'dg' ? 'pin' : '') : 'screen') : isLocal() ? (LP.ok && lv.readyState >= 2 && lv.videoWidth ? 'local' : '') : CAP.mode === 'elem' ? 'elem' : 'screen';
  if (!kind) return;
  if (kind !== 'local' && kind !== 'pin' && !(CAP.frameAt > CAP.at)) return; // 切り出しを替えた直後: まだ前の切り出しのコマ (次のコマを待つ)
  const sw = smp.width, sh = smp.height, W = scopeCv.width, H = scopeCv.height, mode = $('#scopeMode').value;
  let rx, ry, rw, rh;
  { // 測る範囲: その動画のサンプル領域 (De-grade の解析と同じ SAMP)。参照画像を固定中・動画なしは全体
    const sr = stage.getBoundingClientRect(), S = kind === 'local' ? scopeLocal() : kind === 'pin' ? ($('#pinCv').hidden ? $('#pinRef') : $('#pinCv')) : capVideo, vw = S.videoWidth || S.naturalWidth || S.width, vh = S.videoHeight || S.naturalHeight || S.height;
    let fx = 0, fy = 0, fw = vw, fh = vh; // 動画の枠 (プレイヤーの領域) が元の絵のどこか
    if (kind === 'screen' && !capCropped) { const kx = vw / innerWidth, ky = vh / innerHeight; fx = sr.left * kx; fy = sr.top * ky; fw = sr.width * kx; fh = sr.height * ky; }
    const R = video && !PIN.it ? sampGet() : [0, 0, 1, 1], full = sampFull(R);
    const ix = full ? 0 : 2 / Math.max(1, sr.width), iy = full ? 0 : 2 / Math.max(1, sr.height); // 枠の線 (2px) を写さない
    rx = R[0] + ix; ry = R[1] + iy; rw = Math.max(0.01, R[2] - 2 * ix); rh = Math.max(0.01, R[3] - 2 * iy);
    sctx.clearRect(0, 0, sw, sh); sctx.drawImage(S, fx + rx * fw, fy + ry * fh, rw * fw, rh * fh, 0, 0, sw, sh);
    const t = PIN.it ? 'Measured area: the pinned image' : full ? 'Measured area: whole frame' : `Measured area: sample area (${Math.round(R[2] * 100)}% × ${Math.round(R[3] * 100)}% of the frame)`;
    const a = $('#scopeArea'); if (a.textContent !== t) a.textContent = t;
  }
  const img = sctx.getImageData(0, 0, sw, sh), src = img.data;
  let hint;
  if (kind === 'pin') hint = 'Measuring the pinned image with the look (while the video plays under it, the look follows the video).';
  else if (kind !== 'screen') { scopeGrade(src); hint = `Measuring the processed picture: the ${kind === 'local' ? 'video file' : 'video'} is read without the overlay and the same processing is applied, so the whole area is measured wherever the split line is.`; }
  else {
    const f = scopeMaskSplit(src, sw, sh, rx, ry, rw, rh);
    hint = (PIN.it ? 'Measuring the pinned image as shown: only the processed side of the split.' : capCropped ? 'Measuring the screen: only the processed side of the split (this browser cannot read the video without the overlay; Chrome 132 or later can measure the whole picture).' : 'Measuring the whole shared surface: only the processed side of the split (region cropping is unavailable; choose "This tab" for best results).')
      + (f < 0.1 ? ' The processed side is too narrow to measure: move the split line.' : '');
  }
  { const h = $('#scopeHint'); if (h.textContent !== hint) h.textContent = hint; }
  if (mode === 'hist') {
    const bins = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)]; let mx = 1;
    for (let i = 0; i < src.length; i += 4) if (src[i + 3]) for (let k = 0; k < 3; k++) bins[k][src[i + k]]++;
    for (let k = 0; k < 3; k++) for (let i = 2; i < 254; i++) mx = Math.max(mx, bins[k][i]);
    sg.globalCompositeOperation = 'source-over'; sg.fillStyle = '#000'; sg.fillRect(0, 0, W, H);
    sg.globalCompositeOperation = 'lighter';
    ['#e03030', '#30c040', '#3060e8'].forEach((col, k) => {
      sg.fillStyle = col; sg.beginPath(); sg.moveTo(0, H);
      for (let i = 0; i < 256; i++) sg.lineTo(i / 255 * W, H - Math.min(1, bins[k][i] / mx) * (H - 6));
      sg.lineTo(W, H); sg.fill();
    });
    sg.globalCompositeOperation = 'source-over';
    return;
  }
  const out = sg.createImageData(W, H), o = out.data;
  for (let i = 3; i < o.length; i += 4) o[i] = 255;
  const top = 6, span = H - 12;
  if (mode === 'vector') {
    const cx = W / 2, cy = H / 2, sc = H * 0.95;
    for (let i = 0; i < src.length; i += 4) {
      if (!src[i + 3]) continue; // Split の元の側・線の近く (測らない)
      const r = src[i] / 255, g = src[i + 1] / 255, b = src[i + 2] / 255;
      const cb = -0.1146 * r - 0.3854 * g + 0.5 * b, cr = 0.5 * r - 0.4542 * g - 0.0458 * b;
      const x = Math.round(cx + cb * sc), y = Math.round(cy - cr * sc);
      if (x < 0 || x >= W || y < 0 || y >= H) continue;
      const j = (y * W + x) * 4; o[j] += 10 + src[i] * 0.12; o[j + 1] += 10 + src[i + 1] * 0.12; o[j + 2] += 10 + src[i + 2] * 0.12;
    }
    sg.putImageData(out, 0, 0);
    sg.strokeStyle = '#444'; sg.lineWidth = 1; sg.beginPath(); sg.arc(cx, cy, sc * 0.5, 0, TAU); sg.moveTo(cx - sc / 2, cy); sg.lineTo(cx + sc / 2, cy); sg.moveTo(cx, cy - sc / 2); sg.lineTo(cx, cy + sc / 2); sg.stroke();
    sg.strokeStyle = '#a86'; sg.beginPath(); sg.moveTo(cx, cy); sg.lineTo(cx - 0.168 * sc * 1.6, cy - 0.266 * sc * 1.6); sg.stroke(); // 肌色ライン
    vecTargets(sg, cx, cy, sc);
    return;
  }
  const parade = mode === 'parade', colW = parade ? W / 3 : W;
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const i = (y * sw + x) * 4, ox = Math.floor(x / sw * colW);
    if (!src[i + 3]) continue;
    if (parade) {
      for (let k = 0; k < 3; k++) {
        const j = ((top + Math.round((1 - src[i + k] / 255) * span)) * W + Math.floor(k * colW) + ox) * 4;
        o[j + k] += 22; o[j + (k + 1) % 3] += 5; o[j + (k + 2) % 3] += 5;
      }
    } else {
      const l = 0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2];
      const j = ((top + Math.round((1 - l / 255) * span)) * W + ox) * 4;
      o[j] += 9; o[j + 1] += 12; o[j + 2] += 9;
    }
  }
  sg.putImageData(out, 0, 0);
  sg.strokeStyle = '#ffffff22'; sg.lineWidth = 1; sg.beginPath();
  for (let i = 0; i <= 4; i++) { const y = Math.round(top + i * span / 4) + 0.5; sg.moveTo(0, y); sg.lineTo(W, y); }
  sg.stroke();
}

/* ベクトルスコープの 6 色の的: 75% のカラーバー (R'G'B' の 0.75 / 0) の 6 色が落ちる位置に小さい四角の枠と名前、100% の位置に小さい点。
 * 位置は点を置く式と同じ: Rec.709 の Cb = −0.1146 R − 0.3854 G + 0.5 B、Cr = 0.5 R − 0.4542 G − 0.0458 B (表示の値 0..1)、x = cx + Cb·sc、y = cy − Cr·sc */
const VEC_T = [['R', [1, 0, 0], '#ff8a8a'], ['Yl', [1, 1, 0], '#f2e48a'], ['G', [0, 1, 0], '#8ae29a'], ['Cy', [0, 1, 1], '#8ae6ee'], ['B', [0, 0, 1], '#9aa8ff'], ['Mg', [1, 0, 1], '#f09af0']];
const vecCbCr = ([r, g, b]) => [-0.1146 * r - 0.3854 * g + 0.5 * b, 0.5 * r - 0.4542 * g - 0.0458 * b];
function vecTargets(g, cx, cy, sc) {
  const h = Math.max(4, Math.round(sc * 0.025)); // 枠の半分の大きさ (±2.5%)
  g.save(); g.lineWidth = 1; g.font = '10px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const [name, c, col] of VEC_T) {
    const [cb, cr] = vecCbCr(c.map(v => v * 0.75)), x = cx + cb * sc, y = cy - cr * sc, [cb1, cr1] = vecCbCr(c), x1 = cx + cb1 * sc, y1 = cy - cr1 * sc;
    g.globalAlpha = 0.75; g.strokeStyle = col; g.strokeRect(Math.round(x - h) + 0.5, Math.round(y - h) + 0.5, 2 * h, 2 * h);
    g.fillStyle = col; g.fillRect(Math.round(x1) - 1, Math.round(y1) - 1, 2, 2); // 100%
    const d = Math.hypot(x - cx, y - cy) || 1, ux = (x - cx) / d, uy = (y - cy) / d, k = h + 9; // 名前は的の内側 (中心寄り)
    g.globalAlpha = 0.9; g.fillText(name, x - ux * k, y - uy * k);
  }
  g.restore();
}
/* ---------- keeps: グレードをサムネイル付きで IndexedDB に保存し、クリックで切り替える ---------- */
const KEEP_MAX = 1000, keepBar = $('#keeps');
let keeps = [], activeKeep = null, keepURLs = []; let KEEPNEW = null; // Send で入った最新の Keep (sentKeep)
function loadImg(src) {
  return new Promise((res, rej) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => res(i); i.onerror = rej; i.src = src; });
}
// Keep のサムネイル: 画面全体が最終のグレード後の絵 (Split の比較元の側・線・ノブ・サンプル領域の枠などの UI は入れない)。
// 素の絵を読み、画面と同じ処理 (逆グレード → グレード: fullColorFn) を canvas の上で掛ける
async function makeThumb() {
  const W = 160, H = 90, c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d', { willReadFrequently: true });
  const fit = (src, sw, sh, sx = 0, sy = 0, sW = sw, sH = sh) => { // 縦横比のまま中央に (余白は黒)
    const k = Math.min(W / sw, H / sh), tw = sw * k, th = sh * k; x.fillStyle = '#000'; x.fillRect(0, 0, W, H);
    x.drawImage(src, sx, sy, sW, sH, (W - tw) / 2, (H - th) / 2, tw, th); return x.getImageData(0, 0, W, H);
  };
  let graded = false, im = null;
  const pin = $('#pinRef');
  if (PIN.it && pin.complete && pin.naturalWidth) im = fit(pin, pin.naturalWidth, pin.naturalHeight); // 固定した参照画像 (逆グレードは掛けない: fullColorFn も固定中は掛けない)
  else if (isLocal() && lv.readyState >= 2) { x.drawImage(lv, 0, 0, W, H); im = x.getImageData(0, 0, W, H); } // ローカルの動画: 今のコマ (グレードは下で掛ける)
  else if (video && !video.local && capVideo && capVideo.readyState >= 2 && !capLock()) { // タブ共有中: フィルタと重ね描きを外した素の画面を読む
    CAP.hold++; try { await capSetMode('crop'); // Element Capture にしていても、今の切り出しで読む
    rawView = true; render();
    try {
      await sleep(400); await capFresh(); // フィルタなしの画面がキャプチャに届くまで待つ
      const vw = capVideo.videoWidth, vh = capVideo.videoHeight, r = stage.getBoundingClientRect();
      if (vw && vh) im = capCropped ? fit(capVideo, r.width, r.height, 0, 0, vw, vh)
        : fit(capVideo, r.width, r.height, r.left * vw / innerWidth, r.top * vh / innerHeight, r.width * vw / innerWidth, r.height * vh / innerHeight);
    } finally { rawView = false; render(); }
    } finally { CAP.hold--; }
  }
  if (!im && video && !video.local) {
    try { x.drawImage(await loadImg(`https://i.ytimg.com/vi/${video.id}/mqdefault.jpg`), 0, 0, W, H); im = x.getImageData(0, 0, W, H); } catch (e) { im = null; }
  }
  if (!graded) {
    if (!im) im = colorChart(x, W, H); // 動画のサムネイルが使えないときはカラーチャート
    const f = fullColorFn(), d = im.data;
    for (let i = 0; i < d.length; i += 4) {
      const cc = f([d[i] / 255, d[i + 1] / 255, d[i + 2] / 255]);
      d[i] = cc[0] * 255; d[i + 1] = cc[1] * 255; d[i + 2] = cc[2] * 255;
    }
    x.putImageData(im, 0, 0);
  }
  return new Promise(res => c.toBlob(res, 'image/jpeg', 0.82));
}
function colorChart(x, W, H) {
  const h = x.createLinearGradient(0, 0, W, 0); ['#f00', '#ff0', '#0f0', '#0ff', '#00f', '#f0f', '#f00'].forEach((col, i) => h.addColorStop(i / 6, col));
  x.fillStyle = h; x.fillRect(0, 0, W, H);
  const v = x.createLinearGradient(0, 0, 0, H); v.addColorStop(0, '#fff'); v.addColorStop(0.5, '#fff0'); v.addColorStop(0.5, '#0000'); v.addColorStop(1, '#000');
  x.fillStyle = v; x.fillRect(0, 0, W, H); return x.getImageData(0, 0, W, H);
}
function withGrade(g, fn) { const s = state; state = { ...state, ...g }; try { return fn(); } finally { state = s; } } // 別のグレードで色の計算をする (画面は変えない)
/* 見本の絵 (素の写真 1 枚) にグレードを掛けたサムネイル: 組み込みのルックと、サムネイルの無い取り込み (古い形式) に使う。
 * 決まった絵なので、ルック同士の違いだけが見える (動画によって変わらない) */
let SAMPLE = null;
async function sampleThumb(g) {
  const W = 160, H = 90, c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d', { willReadFrequently: true });
  let im = null;
  try { if (!SAMPLE) SAMPLE = await loadImg('refs/thumbs/harbor_fish_stall.jpg' + VER); x.drawImage(SAMPLE, 0, 0, W, H); im = x.getImageData(0, 0, W, H); } catch (e) { im = colorChart(x, W, H); }
  const f = withGrade(g, gradeColorFn), d = im.data;
  for (let i = 0; i < d.length; i += 4) { const cc = f([d[i] / 255, d[i + 1] / 255, d[i + 2] / 255]); d[i] = cc[0] * 255; d[i + 1] = cc[1] * 255; d[i + 2] = cc[2] * 255; }
  x.putImageData(im, 0, 0); return new Promise(res => c.toBlob(res, 'image/jpeg', 0.82));
}
/* 組み込みのルック: 以前のヘッダーの「Select a look…」の 8 個を、Keep と同じ形 (グレードのパラメータ) で Keep の一覧の右端に小さく並べる。
 * 試し見・クリックで当てる・Undo の 1 手は Keep と同じ。消せない・名前を変えられない・書き出しの「全部」には入れない */
const gradeClean = o => gradeOf(parseState(gradeFrom(o))); // 値を確かめた、グレードの設定だけ (無い項目は既定)
const BUILTIN = Object.entries(LOOKS).filter(([, l]) => l).map(([name, l]) => ({ id: 'look:' + name, name, builtin: true, grade: gradeClean({ ...gradeOf(DEF()), ...l }), url: '' }));
const keepById = id => id == null ? null : BUILTIN.find(q => q.id === id) || keeps.find(q => String(q.id) === String(id)) || null;
const sameId = (a, b) => a != null && b != null && String(a) === String(b);
let builtinThumbs = false;
async function builtinThumbsMake() {
  if (builtinThumbs) return; builtinThumbs = true;
  for (const b of BUILTIN) { try { const bl = await sampleThumb(b.grade); if (bl) b.url = URL.createObjectURL(bl); } catch (e) { console.warn(e); } }
  renderKeeps();
}
const keepCurves = k => { const C = keepGrade(k).curves; return !!C && ['m', 'r', 'g', 'b'].some(c => C[c] && !(C[c].every(([x, y]) => Math.abs(x - y) < 1e-9) || lin2(C[c]))); };
function renderKeeps() {
  keepURLs.forEach(u => URL.revokeObjectURL(u)); keepURLs = [];
  if (KEEPNEW != null && !sameId(activeKeep, KEEPNEW)) KEEPNEW = null; // NEW の札は、別の Keep・ルックに替えるまで
  const tile = k => {
    const d = document.createElement('div'); d.className = 'keep' + (k.builtin ? ' look' : '') + (sameId(k.id, activeKeep) ? ' on' : ''); d.dataset.id = k.id;
    if (k.builtin) {
      d.title = `${k.name} (built-in look)\nHover: preview this grade (moving away puts yours back)\nClick: apply it`;
      if (k.url) { const i = document.createElement('img'); i.alt = ''; i.src = k.url; d.append(i); }
      const n = document.createElement('span'); n.textContent = k.name; d.append(n); return d;
    }
    d.title = `${k.name}${k.sent ? '\nKept automatically when the look was sent from ① Capture' : ''}${sameId(k.id, KEEPNEW) ? ' (the latest)' : ''}\nHover: preview this grade (moving away puts yours back)\nClick: apply it · double-click the name: rename`;
    if (sameId(k.id, KEEPNEW)) { d.classList.add('new'); const nb = document.createElement('em'); nb.className = 'newTag'; nb.textContent = 'NEW'; d.append(nb); }
    if (keepCurves(k)) { const b = document.createElement('em'); b.className = 'fitTag poor'; b.textContent = 'CURVES'; d.append(b); d.title = 'This Keep has curves (made before curves stopped being kept): they are not passed to UE. Apply it and press Fit to wheels under CURVES, then Keep again\n' + d.title; }
    else { const fi = fitClean(k.fit); if (fi) { const b = document.createElement('em'); b.className = 'fitTag ' + fi.q; b.textContent = 'LUT'; d.append(b); d.title = fitText(fi) + '\n' + d.title; } }
    { const kt = keepGrade(k).tm; if (kt !== realState().tm) { const b = document.createElement('em'); b.className = 'tmTag'; b.textContent = UEG.TM[kt].label; d.append(b); d.title += `\nMade for the ${UEG.TM[kt].label} tone mapper: applying it switches UE tone mapper to ${UEG.TM[kt].label}`; } }
    if (k.thumb) { const i = document.createElement('img'); i.loading = 'lazy'; i.alt = ''; i.src = URL.createObjectURL(k.thumb); keepURLs.push(i.src); d.append(i); }
    const n = document.createElement('span'); n.textContent = k.name; d.append(n);
    const acts = document.createElement('div'); acts.className = 'acts';
    for (const [act, txt, tip] of [['export', '\u21E9', 'Export this Keep to a file'], ['rename', '\u270E', 'Rename (or double-click the name)'], ['del', '\u00D7', 'Delete']]) {
      const b = document.createElement('button'); b.dataset.act = act; b.textContent = txt; b.title = tip; acts.append(b);
    }
    d.append(acts); return d;
  };
  const sep = document.createElement('div'); sep.className = 'keepSep'; sep.textContent = 'LOOKS'; sep.title = 'Built-in looks: hover to preview, click to apply';
  keepBar.replaceChildren(...keeps.map(tile), sep, ...rndTile(), ...BUILTIN.map(tile));
  builtinThumbsMake();
  $('#keepAdd').title = `Keep the current grade with a thumbnail (${keeps.length}/${KEEP_MAX}, stored in this browser). Import… / Export… move Keeps to and from a file`;
  $('#keepExp').disabled = !keeps.length;
  pvMark();
}
/* LOOKS の先頭の "Random": 映画のカットから割り出した 22 の傾向 × 実在のルック 440 個 (random_looks.json) から 1 つ選んで混ぜ、② のホイールに入れる。
 * 傾向を重みで選ぶ → その中の実在のルック 1 個と近いもの 1〜2 個を混ぜる (random_looks.js)。値の範囲で振るのではないので、平均的・変な値にならない。
 * 押すたびに新しいルック (組み込みのルックと同じく、今のグレードを置き換え、Undo の 1 手になる)。↻ = 同じ傾向でもう 1 回。
 * 試し見は無し (押すまで分からない)。データは最初に押したときに読む */
const RND = { data: null, last: null, busy: false };
async function rndLoad() {
  if (RND.data) return RND.data;
  const js = f => new Promise((ok, ng) => { const sc = document.createElement('script'); sc.src = f + VER; sc.onload = ok; sc.onerror = () => ng(new Error(f)); document.head.append(sc); });
  if (!window.RandomLooks) await js('random_looks.js');
  if (!window.CurveCheck) await js('curvecheck.js'); // 混ぜた後のカーブの検査 (中間の棚・戻り・急な折れ)
  const r = await fetch('random_looks.json' + VER); if (!r.ok) throw new Error('random_looks.json ' + r.status);
  return (RND.data = await r.json());
}
async function rndRoll(cluster) {
  if (RND.busy) return; RND.busy = true; pvEnd();
  try {
    const data = await rndLoad(); await UEG.ready;
    const check = ue => { const f = UEG.compile(ue), o = [0, 0, 0]; return CurveCheck.pass(CurveCheck.measure(x => f(x, o)), data.check); }; // 落ちたら同じ傾向のまま引き直す (↻ も同じ)
    const look = RandomLooks.sample(data, (Math.random() * 2 ** 32) >>> 0, cluster ? { cluster, check } : { check }), ue = look.ue;
    for (const r of ['g', 's', 'm', 'h']) for (const k of ['sat', 'con', 'gam', 'gain', 'off']) ue[r][k] = UEG.normalize(k, ue[r][k]); // UE の画面と同じ見せ方 (効き目は同じ)
    const g = gradeClean({ ...gradeOf(DEF()), ue, tm: state.tm });
    setGrade(g); activeKeep = 'rnd'; RND.last = { name: look.name, cluster: look.cluster, g: JSON.stringify(gradeOf(state)) };
    renderKeeps();
    toast(`Random: ${look.name} — press Random again for another, ↻ for the same trend, Undo to go back`);
  } catch (e) { console.error(e); toast('Could not load the random looks'); }
  finally { RND.busy = false; }
}
const rndNow = () => !!(RND.last && activeKeep === 'rnd' && RND.last.g === JSON.stringify(gradeOf(realState()))); // 今のグレードが最後に引いたルックのまま
function rndTile() { // ボタンは常に "Random" の専用の見た目 (写真のサムネイルにしない: 組み込みのルックと見分ける)。引いた傾向の名前と ↻ はボタンの外の小さな札に
  const d = document.createElement('div'); d.className = 'keep look rnd' + (activeKeep === 'rnd' ? ' on' : ''); d.dataset.id = 'rnd';
  d.title = 'Random look: a film look picked from one of 22 trends found in movie frames (not random values).\nClick: a new look (replaces the current grade; Undo goes back)' + (RND.last ? `\nLast: ${RND.last.name}` : '');
  const die = document.createElement('b'); die.className = 'die'; die.textContent = '\u2684'; d.append(die);
  const n = document.createElement('span'); n.textContent = 'Random'; d.append(n);
  if (!RND.last) return [d];
  const t = document.createElement('div'); t.className = 'rndName' + (activeKeep === 'rnd' ? '' : ' old'); t.title = activeKeep === 'rnd' ? `The current grade is the random look "${RND.last.name}"` : `Last random look: ${RND.last.name} (the grade has changed since)`;
  const b = document.createElement('button'); b.className = 're'; b.textContent = '\u21BB'; b.title = `Another look of the same trend (${RND.last.name})`;
  const tx = document.createElement('small'); tx.textContent = RND.last.name; t.append(b, tx);
  return [d, t];
}
async function addKeep() {
  if (keeps.length >= KEEP_MAX) return toast(`Keep limit reached (${KEEP_MAX}). Delete some to add more`);
  const cf = await curvesAsk('Keeps'); if (!cf) return; const cfTxt = cf.dE ? ` (curves fitted into the wheels: \u0394E avg ${cf.dE.mean.toFixed(1)}, max ${cf.dE.max.toFixed(0)}; Ctrl+Z undoes the fit)` : '';
  try {
    const rec = {
      name: '', created: Date.now(), grade: gradeOf(state), // グレードの設定だけ (① の解析結果・逆グレード・オン/オフは入れない: ② → ① へ逆流させない)
      thumb: await makeThumb(), // 動画の情報は持たない (Keep はグレードの設定だけ)
    };
    rec.id = await idb.keeps.put(rec); rec.name = rndNow() ? `Random: ${RND.last.name}` : 'Keep ' + rec.id; await idb.keeps.put(rec); // 引いたルックのままなら、傾向の名前を初期値に
    keeps.unshift(rec); activeKeep = rec.id; renderKeeps(); keepBar.scrollLeft = 0; toast(`Saved "${rec.name}"${cfTxt}`);
  } catch (e) { console.error(e); toast(KEEP_DB[IDBK] || 'Could not save the keep'); }
}
$('#keepAdd').addEventListener('click', addKeep);
/* Send のたびに、送ったルックを Keep に 1 件足す (sent: 'send' の印)。サムネイル = 解析したコマ (f.thumb) に、逆グレード → 送ったホイール (画面と同じ処理) を掛けた絵。
 * 解析したコマが無い (保存から戻した) ときは見本の絵。名前 = "Sent 10:43 動画の題名"。同じグレード (取り込みと同じ gradeKey) が既にあれば足さず、それを「最新」にする。
 * 最新の 1 件 (KEEPNEW) は NEW の札と光る縁: 一覧の先頭 (重複なら見える所までスクロール)。別の Keep・ルックに替えるまで。Send の Undo では Keep は消さない */
async function sentKeep(g, np, f) {
  try {
    const key = gradeKey(g), same = keeps.find(k => gradeKey(keepGrade(k)) === key);
    if (same) { KEEPNEW = activeKeep = same.id; renderKeeps(); keepShowNew(); return; }
    if (keeps.length >= KEEP_MAX) return toast(`Keep limit reached (${KEEP_MAX}): the sent look was not kept. Delete some Keeps`);
    let thumb = null;
    if (f && f.thumb) {
      const W = 160, H = 90, c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d', { willReadFrequently: true });
      const s = f.thumb, k = Math.max(W / s.width, H / s.height), tw = s.width * k, th = s.height * k; x.drawImage(s, (W - tw) / 2, (H - th) / 2, tw, th); // Keep と同じ 16:9 に (はみ出す分は切る)
      const im = x.getImageData(0, 0, W, H), d = im.data, gf = withGrade(g, gradeColorFn);
      for (let i = 0; i < d.length; i += 4) { const cc = gf(CL.cmcApply(np, [d[i] / 255, d[i + 1] / 255, d[i + 2] / 255])); d[i] = cc[0] * 255; d[i + 1] = cc[1] * 255; d[i + 2] = cc[2] * 255; }
      x.putImageData(im, 0, 0); thumb = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.82));
    }
    if (!thumb) thumb = await sampleThumb(g);
    const t = new Date(), hm = `${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}`;
    const r = video && !video.local ? recent.find(q => q.id === video.id) : null, title = video ? (video.local ? String(video.name || '').replace(/\.[^.]+$/, '') : r && (r.short || r.title) || '') : '';
    const rec = { name: cleanName(`Sent ${hm}${title ? ' ' + title : ''}`), created: Date.now(), grade: g, thumb, sent: 'send' };
    rec.id = await idb.keeps.put(rec); keeps.unshift(rec);
    if (gradeKey(gradeOf(state)) === key) activeKeep = rec.id; // 保存の間にグレードを触っていなければ、今のグレード = この Keep
    KEEPNEW = rec.id; renderKeeps(); keepShowNew();
  } catch (e) { console.error(e); toast(KEEP_DB[IDBK] || 'Could not keep the sent look'); }
}
function keepShowNew() { // 最新の 1 件を見える所へ (先頭なら左端へ)
  const el = KEEPNEW != null && keepBar.querySelector(`.keep[data-id="${KEEPNEW}"]`); if (!el) return;
  if (el === keepBar.firstElementChild) keepBar.scrollLeft = 0; else el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  el.classList.remove('glow'); void el.offsetWidth; el.classList.add('glow');
}
// Keep のグレード。古い Keep (state を丸ごと保存していた) は、グレードの部分だけを取り出す (無い項目は既定)
const keepGrade = k => gradeFrom(k.grade || k.state || {});
// 当てるときのグレード: 組み込みのルックは値だけ (トーンマップの方式は今のまま)。Keep は当てはめたときの方式ごと当てる
const keepApplied = k => k.builtin ? { ...keepGrade(k), tm: realState().tm } : keepGrade(k);
/* Keep の名前をその場で変える: ✎ か、名前の上のダブルクリック。Enter = 確定、Esc = やめる、外を押す = 確定、空 = 元の名前のまま。
 * 名前は内容の同一性に入らない (同じグレードなら名前が違っても取り込みで重複として飛ばす)。組み込みのルックは変えられない */
function keepRename(el, k) {
  if (!el || !k || k.builtin || el.querySelector('input.kname')) return;
  pvEnd(); const span = el.querySelector('span'), inp = document.createElement('input'); inp.className = 'kname'; inp.value = k.name; inp.maxLength = 60; inp.spellcheck = false;
  el.classList.add('editing'); span.replaceWith(inp); inp.focus(); inp.select();
  let done = false;
  const end = async ok => {
    if (done) return; done = true;
    const n = cleanName(inp.value);
    if (ok && n && n !== k.name) { k.name = n; try { await idb.keeps.put(k); } catch (e) { console.error(e); toast('Could not rename the Keep'); } }
    renderKeeps();
  };
  inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); end(true); } else if (e.key === 'Escape') { e.preventDefault(); end(false); } });
  inp.addEventListener('blur', () => end(true));
}
keepBar.addEventListener('dblclick', e => { const sp = e.target.closest('.keep:not(.look) > span'); if (sp) keepRename(sp.parentNode, keepById(sp.parentNode.dataset.id)); });
keepBar.addEventListener('click', async e => {
  if (e.target.closest('input.kname')) return; // 名前の入力中
  if (e.target.closest('.rndName .re') && RND.last) return rndRoll(RND.last.cluster); // ↻ = 同じ傾向でもう 1 回
  const el = e.target.closest('.keep'); if (!el) return;
  if (el.dataset.id === 'rnd') return rndRoll(null);
  const k = keepById(el.dataset.id); if (!k) return;
  const act = k.builtin ? null : e.target.dataset.act;
  try {
    if (act === 'export') return exportKeeps([k], `keep-${fileSafe(k.name)}.json`);
    if (act === 'del') {
      if (!confirm(`Delete "${k.name}"? This cannot be undone.`)) return;
      await idb.keeps.del(k.id); keeps = keeps.filter(q => q !== k); renderKeeps();
    } else if (act === 'rename') { keepRename(el, k);
    } else {
      // 戻すのはグレードの設定だけ (Reset・ルックと同じ範囲)。① の解析結果 (neutral)・Grade 側の逆グレード (gnt)・オン/オフ (dgFirst) は変えない
      pvEnd(); // 試し見中なら、まず元の設定に戻してから当てる (見た目は同じ。Undo・保存は確定の値で)
      const kg = keepApplied(k), changed = JSON.stringify(gradeOf(state)) !== JSON.stringify(kg), tmCh = kg.tm !== state.tm; // Undo は付けない (本人の指示。タイルが選択状態になるので、文だけで知らせる)
      setGrade(kg); activeKeep = k.id; if (changed) toast(`"${k.name}" applied.${tmCh ? ` UE tone mapper: ${UEG.TM[kg.tm].label} (the one this Keep was made with).` : ''}`);
      // 動画は替えない: 今見ている動画にそのグレードを当てるだけ (古い Keep に入っている動画の情報は使わない)
      for (const c of keepBar.children) c.classList.toggle('on', sameId(c.dataset.id, k.id));
      if (KEEPNEW != null && !sameId(k.id, KEEPNEW)) { KEEPNEW = null; for (const c of keepBar.querySelectorAll('.keep.new')) { c.classList.remove('new', 'glow'); c.querySelector('.newTag')?.remove(); } } // NEW の札は別の Keep・ルックに替えたら外す
      { const rn = keepBar.querySelector('.rndName'); if (rn) rn.classList.add('old'); } // Random の札: 今のグレードはもう引いたルックではない
    }
  } catch (err) { console.error(err); toast('Keep operation failed'); }
});
/* Keep の試し見: マウスを乗せている間だけ、そのグレードを画面に出す (見るだけ)。クリックせずに一覧の外へ出ると、乗せる前の設定に戻す。
 * 乗せる前の state を文字列で預け (PV.saved)、保存・共有 URL には預けた方を書く (realState)。Undo の履歴・Keep・ルックの選択は触らない。
 * 乗せてから PV_WAIT ms 待って出す (通り過ぎただけでちらつかないように)。試し見の途中で隣の Keep へ移ると、戻さずにすぐ切り替える。
 * キー操作・一覧の外での押し下げ・ウィンドウを離れる、では先に元へ戻す。タッチ (ホバーが無い) ではしない */
const PV = { on: false, id: null, saved: null, tim: 0, watch: 0 }, PV_WAIT = 120;
function realState() { return PV.on ? JSON.parse(PV.saved) : state; } // 確定している設定 (試し見中は預けた方)
function pvMark() {
  for (const c of keepBar.children) c.classList.toggle('pv', PV.on && sameId(c.dataset.id, PV.id));
  const n = $('#keepPv'), k = PV.on && keepById(PV.id); n.hidden = !k; if (k) n.textContent = `Previewing "${k.name}" — click to apply`;
}
function pvShow(k) {
  if (!PV.on) { PV.saved = JSON.stringify(state); PV.on = true; PV.watch = setInterval(() => { if (!keepBar.matches(':hover')) pvEnd(); }, 250); } // 見張り: マウスが一気に YouTube の枠 (iframe) へ移ると、一覧を離れた知らせが来ないことがある
  PV.id = k.id; applyState({ ...JSON.parse(PV.saved), ...keepApplied(k) }); pvMark(); // クリックで当てたとき (setGrade) と同じ作り方
}
function pvEnd() { // 試し見をやめて元の設定に戻す (試し見していなければ何もしない)
  clearTimeout(PV.tim); if (!PV.on) return;
  clearInterval(PV.watch); const s = PV.saved; PV.on = false; PV.id = null; PV.saved = null; applyState(JSON.parse(s)); pvMark();
}
keepBar.addEventListener('pointerover', e => {
  if (e.pointerType !== 'mouse' || e.buttons) return;
  const el = e.target.closest('.keep');
  if (!el) return; // タイルの間のすき間: 今の試し見のまま
  if (el.dataset.id === 'rnd') { pvEnd(); return; } // Random は試し見しない (押すまで分からない)
  if (e.target.closest('.acts') || el.classList.contains('editing')) { pvEnd(); return; } // 名前の変更・削除のボタンの上・名前の入力中は試し見しない
  const k = keepById(el.dataset.id); if (!k || (PV.on && PV.id === k.id)) return;
  clearTimeout(PV.tim);
  if (PV.on) pvShow(k); else PV.tim = setTimeout(() => { if (el.matches(':hover') && !el.querySelector('.acts:hover')) pvShow(k); }, PV_WAIT);
});
keepBar.addEventListener('pointerleave', () => pvEnd());
addEventListener('keydown', () => pvEnd(), true);
addEventListener('pointerdown', e => { if (!e.target.closest || !e.target.closest('#keeps')) pvEnd(); }, true);
addEventListener('blur', () => pvEnd());
/* グレードの設定 (ホイール・WB・範囲・カーブ・GRADE AMOUNT と元の値 = gradeOf) の Undo / Redo。② Grade のタブに 1 本。
 * 1 手 = 操作が落ち着いた時点で、前に積んだときと値が違えば積む: マウスを離したとき / 入力の確定 (change) / Send・Keep・Reset・Open・ルックの後。
 * ドラッグの途中の値は積まない (押している間は待つ)。試し見 (PV) の間は積まない。上限 H_MAX 手 (古いものから捨てる)。
 * 消えるのは: ページを開き直したとき (再読み込み・共有リンクを開く)、同じページで共有リンクに替えたとき (hashchange)。
 * タブ切り替え・動画の入れ替え・再生・① の解析では消えない。Undo の後に新しく調整すると Redo の先は捨てる */
const H = { u: [], r: [], cur: null, tim: 0, down: false }, H_MAX = 100;
const hSnap = () => ({ g: JSON.stringify(gradeOf(state)), k: activeKeep });
function hUI() { const pend = !!H.cur && !PV.on && JSON.stringify(gradeOf(state)) !== H.cur.g; $('#undo').disabled = !H.u.length && !pend; $('#redo').disabled = !H.r.length || pend; }
function hReset() { clearTimeout(H.tim); H.u = []; H.r = []; H.cur = hSnap(); hUI(); }
function hCommit() {
  clearTimeout(H.tim); if (!H.cur || PV.on) return;
  const s = hSnap(); if (s.g !== H.cur.g) { H.u.push(H.cur); if (H.u.length > H_MAX) H.u.shift(); H.r = []; }
  H.cur = s; hUI();
}
function hSoon() { clearTimeout(H.tim); H.tim = setTimeout(() => (H.down ? hSoon() : hCommit()), 400); if (H.cur) hUI(); }
function hApply(s) { H.cur = s; setGrade(JSON.parse(s.g)); activeKeep = s.k; renderKeeps(); hUI(); }
function hUndo() { pvEnd(); hCommit(); if (!H.u.length) return; H.r.push(H.cur); hApply(H.u.pop()); toast(`Undo (${H.u.length} more)`); }
function hRedo() { pvEnd(); hCommit(); if (!H.r.length) return; H.u.push(H.cur); hApply(H.r.pop()); toast(`Redo (${H.r.length} more)`); }
addEventListener('pointerdown', () => { H.down = true; }, true);
addEventListener('pointerup', () => { H.down = false; hSoon(); }, true);
addEventListener('pointercancel', () => { H.down = false; hSoon(); }, true);
document.addEventListener('change', () => hSoon(), true);
$('#undo').addEventListener('click', hUndo); $('#redo').addEventListener('click', hRedo);
addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const k = e.key.toLowerCase(); if (k !== 'z' && k !== 'y') return;
  if (e.target.closest && e.target.closest('input:not([type=range]):not([type=checkbox]), textarea, select, [contenteditable], dialog[open]')) return; // 入力欄ではその欄の Undo
  if (curTab() !== 'grade') return;
  e.preventDefault(); if (k === 'y' || e.shiftKey) hRedo(); else hUndo();
});
idb.keeps.all().then(a => { keeps = a.sort((p, q) => q.id - p.id); renderKeeps(); }).catch(e => { console.warn('IndexedDB keeps read failed', e); renderKeeps(); });
/* ---------- Keep のファイル: 書き出し (全部 / 選んだもの / 1 件) と読み込み (全部 / 選んだもの) ----------
 * 形式: { format: "yt-grade-studio-keeps", version: 1, exported, keeps: [{ name, created, grade: { ue, curves, amt, amtBase }, thumb: "data:image/jpeg;base64,…", fit? }] }
 * fit: LUT から当てはめた Keep だけ。{ q: good | fair | poor, mean, max (ΔE), label (動いた値 例 WB + Global (6 values)), why, from } (fitClean)。
 * グレードはパラメータ (LUT ではない。LUT のファイルを落とすと、ホイールの値に当てはめて入れる)。逆グレード・動画は入れない (Keep はグレードの設定だけ)。
 * 同じ内容 = グレードのパラメータが同じ (値を確かめ、既定で埋め、小数 4 桁に丸めて比べる。名前・サムネイル・日時は内容に入れない)。
 * 同じ内容は取り込まない (既にある Keep・組み込みのルック・同じファイルの前の項目)。内容が違って名前が同じなら、上書きせず名前に (2) を付けて足す */
const KF = { format: 'yt-grade-studio-keeps', version: 1, maxBytes: 30e6, maxThumb: 400e3 };
const gradeKey = g => JSON.stringify(gradeClean(g), (k, v) => typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v);
const blobToURL = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(b); });
const fileSafe = n => String(n).replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').slice(0, 40) || 'keep';
const cleanName = n => typeof n === 'string' ? n.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 60) : '';
const okThumb = t => typeof t === 'string' && t.length <= KF.maxThumb && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(t) ? t : null; // 画像の data URL だけ (外部の URL・スクリプトは通さない)
async function exportKeeps(list, fname) {
  if (!list.length) return;
  try {
    const out = { format: KF.format, version: KF.version, app: 'YT Grade Studio', exported: new Date().toISOString(), keeps: [] };
    for (const k of list) out.keeps.push({ name: k.name, created: new Date(k.created || Date.now()).toISOString(), grade: gradeClean(keepGrade(k)), thumb: k.thumb ? await blobToURL(k.thumb) : null, ...(k.fit ? { fit: k.fit } : {}) });
    const txt = JSON.stringify(out, null, 1); saveBlob(txt, fname, 'application/json');
    toast(`Exported ${list.length} Keep${list.length > 1 ? 's' : ''} (${Math.max(1, Math.round(txt.length / 1024))} KB)`);
  } catch (e) { console.error(e); toast('Export failed'); }
}
// 選ぶ画面 (書き出しと読み込みで共通): 行 = { name, img (URL), note, on, dis }。go(選んだ行) で実行
function kioOpen(title, hint, rows, goLabel, go, copy) { // copy(選んだ行, サムネイルも入れるか): 書き出しだけ。「Copy as text」(クリップボードへ 1 行の文字列)
  const dlg = $('#kioDlg'), list = $('#kioList'); $('#kioCopy').hidden = $('#kioThumbL').hidden = !copy; $('#kioT').textContent = title; $('#kioHint').textContent = hint; list.replaceChildren();
  const cbs = rows.map(r => {
    const l = document.createElement('label'); l.className = 'kioRow' + (r.dis ? ' dis' : '');
    const c = document.createElement('input'); c.type = 'checkbox'; c.checked = !!r.on && !r.dis; c.disabled = !!r.dis;
    const im = document.createElement(r.img ? 'img' : 'i'); if (r.img) { im.src = r.img; im.alt = ''; }
    let n; if (r.edit) { n = document.createElement('input'); n.className = 'kioName'; n.value = r.name; n.maxLength = 60; n.spellcheck = false; n.title = 'Name of the new Keep (you can change it)'; n.addEventListener('click', e => e.preventDefault()); r.nameEl = n; }
    else { n = document.createElement('span'); n.textContent = r.name; }
    const t = document.createElement('small'); t.textContent = r.note || '';
    l.append(c, im, n, t); list.append(l); return c;
  });
  const count = () => { const n = cbs.filter(c => c.checked).length; $('#kioGo').textContent = goLabel(n); $('#kioGo').disabled = $('#kioCopy').disabled = !n; };
  list.onchange = count; $('#kioAll').onclick = () => { for (const c of cbs) if (!c.disabled) c.checked = true; count(); }; $('#kioNone').onclick = () => { for (const c of cbs) c.checked = false; count(); };
  $('#kioGo').onclick = () => { const sel = rows.filter((r, i) => cbs[i].checked); for (const r of sel) if (r.nameEl && r.it) r.it.name = cleanName(r.nameEl.value) || r.it.name; dlg.close(); go(sel); };
  $('#kioCopy').onclick = () => { if (copy) copy(rows.filter((r, i) => cbs[i].checked), $('#kioThumb').checked); }; // 閉じない (コピーの後にファイルにもできる)
  $('#kioCancel').onclick = () => dlg.close(); count(); dlg.showModal();
}
$('#keepExp').addEventListener('click', () => {
  if (!keeps.length) return toast('No Keeps to export yet');
  const urls = keeps.map(k => k.thumb ? URL.createObjectURL(k.thumb) : '');
  kioOpen('Export Keeps', 'Choose the Keeps to put in one file (grade parameters and a small thumbnail each), or copy them as one line of text to paste in a chat or a note (Copy as text). The built-in looks are not included.',
    keeps.map((k, i) => ({ k, name: k.name, img: urls[i], on: true })), n => `Save file (${n})`,
    sel => { exportKeeps(sel.map(r => r.k), sel.length === keeps.length ? `keeps-all-${new Date().toISOString().slice(0, 10)}.json` : `keeps-${sel.length}-${new Date().toISOString().slice(0, 10)}.json`); },
    (sel, th) => copyKeeps(sel.map(r => r.k), th));
  $('#kioDlg').addEventListener('close', () => urls.forEach(u => u && URL.revokeObjectURL(u)), { once: true });
});
$('#keepImp').addEventListener('click', keepImportBox);
/* Keep を 1 行の文字列で受け渡す (クリップボード。チャットやメモに貼れる): "YTGK1." + base64url(deflate(JSON)。zlib なので壊れた文字列はチェックサムで分かる)。
 * JSON はファイルと同じ形 (format / version / keeps: [{ name, created, grade, thumb }])。改行・空白・記号 (+ / =) を含まないので、貼り先で折り返されても読める (空白は読むときに捨てる)。
 * サムネイルは既定で入れない (読み込みで見本の写真から作る: 古い形式の取り込みと同じ)。入れるときは 80x45 の JPEG (1 件 1.5KB ほど)。
 * 読み込みはファイルと同じ (importKeepsObj: 同じ内容は飛ばす・名前が重なれば (2))。先頭の版の印が違う・壊れているときは何も変えずに知らせる */
const KT = { pre: 'YTGK1.', re: /YTGK(\d+)\.([A-Za-z0-9_-]*)/, maxChars: 8e6 };
const b64u = u8 => { let t = ''; for (let i = 0; i < u8.length; i += 0x8000) t += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(t).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64u = t => Uint8Array.from(atob(t.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((t.length + 3) % 4)), c => c.charCodeAt(0));
const zpipe = async (data, cs) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(cs)).arrayBuffer());
async function smallThumb(b) { // 80x45 の JPEG (data URL)
  const im = await createImageBitmap(b), c = document.createElement('canvas'); c.width = 80; c.height = 45; c.getContext('2d').drawImage(im, 0, 0, 80, 45); im.close && im.close();
  return c.toDataURL('image/jpeg', 0.7);
}
async function keepsText(list, th) {
  const out = { format: KF.format, version: KF.version, keeps: [] };
  for (const k of list) { const q = { name: k.name, created: new Date(k.created || Date.now()).toISOString(), grade: gradeClean(keepGrade(k)) }; if (k.fit) q.fit = k.fit; if (th && k.thumb) try { q.thumb = await smallThumb(k.thumb); } catch (e) {} out.keeps.push(q); }
  return KT.pre + b64u(await zpipe(JSON.stringify(out), new CompressionStream('deflate')));
}
async function copyKeeps(list, th) {
  if (!list.length) return;
  try {
    const t = await keepsText(list, th), what = `${list.length} Keep${list.length > 1 ? 's' : ''} as text (${t.length.toLocaleString()} characters${th ? ', with thumbnails' : ''})`;
    let ok = false; try { await navigator.clipboard.writeText(t); ok = true; } catch (e) { ok = copyOld(t); } // 書き込みを断られたら古い書き方 (選んでコピー)
    if (ok) return toast(`Copied ${what}. Paste it in Keeps → Paste`);
    keepTextBox(`The browser did not allow writing to the clipboard: the text of ${what} is selected below — press Ctrl+C to copy it.`, t); // それも駄目なら、選んだ状態で見せて Ctrl+C
  } catch (e) { console.error(e); toast('Could not make the Keeps text'); }
}
// 文字列から読む。Keep の文字列なら true (読めなくても知らせ済み)。Keep の文字列でなければ false (何も知らせない)
async function pasteKeepsText(text) {
  const t = String(text || '').replace(/\s+/g, ''), m = t.match(KT.re); if (!m) return false;
  if (+m[1] !== 1) { toast(+m[1] > 1 ? 'That Keeps text was made by a newer version of YT Grade Studio: reload this page to update, then paste it again' : 'That Keeps text has an unknown version'); return true; }
  if (t.length > KT.maxChars) { toast('That Keeps text is too long'); return true; }
  let o; try { o = JSON.parse(new TextDecoder().decode(await zpipe(unb64u(m[2]), new DecompressionStream('deflate')))); } catch (e) { toast('That Keeps text is broken (cut off or changed): nothing was imported. Copy it again'); return true; }
  importKeepsObj(o, 'the pasted text'); return true;
}
function copyOld(t) { const a = document.createElement('textarea'); a.value = t; a.style.cssText = 'position:fixed;left:-9999px;top:0'; ($('#kioDlg').open ? $('#kioDlg') : document.body).append(a); a.select(); let ok = false; try { ok = document.execCommand('copy'); } catch (e) {} a.remove(); return ok; }
// 貼る欄 (読む) と、見せる欄 (クリップボードに書けないとき: 選んだ状態で Ctrl+C) は同じダイアログ
// Import… の窓: Open file… (ファイル) / Paste text (クリップボードの文字列)。クリップボードを読めないときのために、文字列を貼る欄も置く (Read)
const KP_HINT = 'Or paste the text made with Export… → Copy as text (it starts with YTGK1.) below and press Read.';
function keepImportBox() { $('#kpT').textContent = 'Import Keeps'; $('#kpSrc').hidden = false; $('#kpHint').textContent = KP_HINT; $('#kpHint').classList.remove('warn'); $('#kpText').value = ''; $('#kpText').readOnly = false; $('#kpGo').hidden = false; $('#kpCancel').textContent = 'Cancel'; $('#kpDlg').showModal(); $('#kpClip').focus(); }
function keepTextBox(msg, t) { if ($('#kioDlg').open) $('#kioDlg').close(); $('#kpT').textContent = 'Keeps as text'; $('#kpSrc').hidden = true; $('#kpHint').textContent = msg; $('#kpHint').classList.remove('warn'); $('#kpText').value = t; $('#kpText').readOnly = true; $('#kpGo').hidden = true; $('#kpCancel').textContent = 'Close'; $('#kpDlg').showModal(); $('#kpText').focus(); $('#kpText').select(); }
$('#kpFile').addEventListener('click', () => { $('#kpDlg').close(); $('#file').click(); });
$('#kpClip').addEventListener('click', async () => {
  let t = null; try { t = await navigator.clipboard.readText(); } catch (e) { t = null; } // 断られたら、この窓の欄に貼ってもらう
  if (t != null && KT.re.test(t.replace(/\s+/g, ''))) { $('#kpDlg').close(); await pasteKeepsText(t); return; }
  $('#kpHint').textContent = t == null ? 'The browser did not allow reading the clipboard: paste the Keeps text below (Ctrl+V) and press Read.' : 'The clipboard has no Keeps text (it starts with YTGK1.): copy it again, or paste it below and press Read.';
  $('#kpHint').classList.add('warn'); $('#kpText').focus();
});
$('#kpGo').addEventListener('click', async () => { const t = $('#kpText').value; if (!KT.re.test(t.replace(/\s+/g, ''))) return toast('That is not Keeps text (it starts with YTGK1.)'); $('#kpDlg').close(); await pasteKeepsText(t); });
$('#kpCancel').addEventListener('click', () => $('#kpDlg').close());
$('#file').addEventListener('change', e => { const fs = [...e.target.files]; e.target.value = ''; keepFiles(fs); });
const isKeepsJson = q => /\.json$/i.test(q.name) || q.type === 'application/json';
function keepFiles(fs) { // Keep の欄に落とした・Open file… で選んだファイル: Keeps の .json か、LUT (いくつでも)
  if (!fs.length) return; const j = fs.find(isKeepsJson);
  if (j) { if (fs.length > 1) toast('Read the Keeps file only: drop LUT files separately'); return importKeepsFile(j); }
  importLutFiles(fs);
}
/* ---------- LUT のファイルを Keep に取り込む (.cube 3D / 1D、.3dl、Unreal の LUT の .png = 256x16 / 1024x32) ----------
 * 1 ファイル = 1 件の Keep (グレード = その LUT だけ。ホイール・カーブは既定)。名前 = ファイル名、サムネイル = 今のローカルの動画・画像のコマ (無ければ見本の写真) に掛けた絵。
 * 選ぶ画面はファイルの読み込みと同じ (同じ LUT は飛ばす)。読めないファイルは理由を知らせ、ほかは続ける。
 * 普通の画像 (LUT の大きさでない .png) は Keep にしない (動画の枠・REFERENCES の欄に落とすのとは別)。.uasset はブラウザーでは読めない */
const LUT_FILES = { maxFiles: 200, maxBytes: 64e6, ext: /\.(cube|3dl|lut|png)$/i };
async function lutRead(f) {
  const ext = (f.name.match(/\.([^.]+)$/) || [, ''])[1].toLowerCase();
  if (ext === 'uasset') throw new Error('An Unreal asset (.uasset) cannot be read here: in UE, right-click the LUT texture → Asset Actions → Export… as .png (or .tga → save as .png) and drop that');
  if (!LUT_FILES.ext.test(f.name) && f.type !== 'image/png') throw new Error(isImgFile(f) ? 'Only a .png can be an Unreal LUT image (256x16 or 1024x32). To look at a picture, drop it on the video or on REFERENCES' : 'Not a LUT file (.cube, .3dl, .lut or an Unreal LUT .png)');
  if (f.size > LUT_FILES.maxBytes) throw new Error(`Too large for a LUT (${(f.size / 1e6).toFixed(0)} MB)`);
  if (ext === 'png' || f.type === 'image/png') {
    const buf = new Uint8Array(await f.arrayBuffer());
    if (buf.length > 24 && buf[12] === 73 && buf[13] === 72 && buf[14] === 68 && buf[15] === 82) { const dv = new DataView(buf.buffer), w = dv.getUint32(16), h = dv.getUint32(20); if (!CL.isStripSize(w, h)) throw new Error(`A ${w}x${h} picture is not a LUT (an Unreal LUT is 256x16 or 1024x32). To look at a picture, drop it on the video or on REFERENCES`); }
    let im; try { im = await CL.decodePng(buf); } catch (e) {
      if (!/Interlaced|color format/.test(e.message)) throw e; // 珍しい形式だけブラウザーで開く (8bit に丸まる)
      const bmp = await createImageBitmap(f, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }), c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
      const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bmp, 0, 0); const d = x.getImageData(0, 0, c.width, c.height).data, rgb = new Float32Array(c.width * c.height * 3);
      for (let i = 0, o = 0; i < d.length; i += 4) { rgb[o++] = d[i] / 255; rgb[o++] = d[i + 1] / 255; rgb[o++] = d[i + 2] / 255; } im = { w: c.width, h: c.height, rgb };
    }
    const r = CL.lutFromStrip(im.rgb, im.w, im.h);
    if (lutLooksBGR(r.L, r.N)) { for (let i = 0; i < r.L.length; i += 3) { const t = r.L[i]; r.L[i] = r.L[i + 2]; r.L[i + 2] = t; } r.kind += ' · red and blue were swapped in the file (BGRA): corrected'; }
    return r;
  }
  const t = await f.text();
  if (/^\s*LUT_(3D|1D)_SIZE\b/mi.test(t) || ext === 'cube') return CL.parseCube(t);
  if (ext === '3dl') return CL.parse3dl(t);
  try { return CL.parse3dl(t); } catch (e) { throw new Error('This .lut format is not supported: use .cube, .3dl or an Unreal LUT .png'); } // .lut: 中身が .cube か .3dl のときだけ読む
}
/* UE のテクスチャの元データ (BGRA) をそのまま RGB の PNG に書いた絵は、赤と青が入れ替わる。原色・補色など 9 色の色相が入力からどれだけ動くかを、
 * そのままと入れ替えたもので比べ、そのままで大きく (平均 25 度超) 入れ替えると 1/3 未満になるときだけ入れ替える。
 * 実測: 普通の LUT はそのまま 0〜8 度 / 入れ替え 22〜65 度、入れ替わった LUT はそのまま 35〜61 度 / 入れ替え 3〜11 度 */
function lutLooksBGR(L, N) {
  const hue = c => { const l = labOf(c); return [Math.atan2(l[2], l[1]), Math.hypot(l[1], l[2])]; };
  const score = sw => { let s = 0; for (const p of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [0, 1, 1], [1, 0, 1], [.8, .3, .3], [.3, .8, .3], [.3, .3, .8]]) {
    const o = CL.lutSample(L, N, p, [0, 0, 0]), q = sw ? [o[2], o[1], o[0]] : o, [h1] = hue(p), [h2, c2] = hue(q); let d = Math.abs(h1 - h2); if (d > Math.PI) d = 2 * Math.PI - d; s += d * Math.min(1, c2 / 30); } return s / 9 * 180 / Math.PI; };
  const a = score(false); return a > 25 && score(true) < a / 3;
}
async function lutThumbBase() { // 160x90 の素の絵 (ImageData): ローカルの動画・画像の今のコマ、無ければ見本の写真
  const c = document.createElement('canvas'); c.width = 160; c.height = 90; const x = c.getContext('2d', { willReadFrequently: true });
  try {
    if (isLocal() && lv.readyState >= 2) x.drawImage(lv, 0, 0, 160, 90);
    else { if (!SAMPLE) SAMPLE = await loadImg('refs/thumbs/harbor_fish_stall.jpg' + VER); x.drawImage(SAMPLE, 0, 0, 160, 90); }
    return x.getImageData(0, 0, 160, 90);
  } catch (e) { return colorChart(x, 160, 90); }
}
// base に色の変換 f (rgb → rgb) を掛けた絵。split: 左半分は split (元の LUT)、右半分は f (当てはめ)。真ん中に細い線
function lutPaint(base, f, split) {
  const c = document.createElement('canvas'); c.width = base.width; c.height = base.height; const x = c.getContext('2d'), im = new ImageData(new Uint8ClampedArray(base.data), base.width, base.height), d = im.data, W = base.width;
  for (let i = 0; i < d.length; i += 4) { const g = split && (i / 4) % W < W / 2 ? split : f, cc = g([d[i] / 255, d[i + 1] / 255, d[i + 2] / 255]); d[i] = cc[0] * 255; d[i + 1] = cc[1] * 255; d[i + 2] = cc[2] * 255; }
  x.putImageData(im, 0, 0);
  if (split) { x.fillStyle = '#fff'; x.fillRect(W / 2 - 0.5, 0, 1, base.height); x.font = 'bold 9px sans-serif'; x.textBaseline = 'top'; for (const [t, X] of [['LUT', 3], ['fit', W / 2 + 3]]) { x.fillStyle = '#0009'; x.fillRect(X - 2, 2, x.measureText(t).width + 4, 11); x.fillStyle = '#fff'; x.fillText(t, X, 3); } }
  return new Promise(res => c.toBlob(res, 'image/jpeg', 0.82));
}
/* LUT から当てはめた Keep の情報 (Keep に保存し、書き出しにも入れる): { q: good | fair | poor, mean, max (ΔE), used (動かした値の数), stage (A: Global / B: + S/M/H), why, from (LUT の名前) } */
const FIT_Q = { good: 'Close', fair: 'Approximate', poor: 'Rough' };
function fitClean(f) {
  if (!f || typeof f !== 'object' || !FIT_Q[f.q]) return null; const num = v => typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(Math.max(v, 0), 999) * 10) / 10 : 0;
  return { q: f.q, mean: num(f.mean), max: num(f.max), label: typeof f.label === 'string' ? f.label.replace(/[^\w +()]/g, '').slice(0, 80) : '', why: typeof f.why === 'string' ? f.why.slice(0, 160) : '', from: cleanName(f.from) };
}
const fitText = f => `${FIT_Q[f.q]} match to the LUT${f.from ? ` "${f.from}"` : ''}: color difference \u0394E avg ${f.mean.toFixed(1)}, max ${f.max.toFixed(0)}${f.label ? ` \u00b7 ${f.label}` : ''}${f.why ? ` \u2014 ${f.why}` : ''}`; // label: 動いた値 (例 WB + Global (6 values))
// 合わない理由 (LutFit.traits): 色相ごとに違う動きはホイールでは出せない
function fitWhy(fit) {
  if (fit.grade === 'good') return '';
  const t = fit.traits, w = [];
  if (t.hueSd > LUT_WHY.hue) w.push('it turns some hues one way and others another way');
  if (t.satSd > LUT_WHY.sat) w.push('it changes the saturation of some colors much more than others');
  return w.length ? 'the wheels cannot do this: ' + w.join('; ') : 'the strongest colors move differently from the rest';
}
const LUT_WHY = { hue: 10, sat: 0.15 };
async function importLutFiles(fs) {
  if (fs.length > LUT_FILES.maxFiles) return toast(`Too many files at once (${fs.length}): drop up to ${LUT_FILES.maxFiles} LUTs`);
  if (LFIT.busy) return toast('Still fitting the LUTs dropped before: wait for them to finish');
  try { await UEG.ready; } catch (e) { return toast('The UE color math could not be loaded, so LUTs cannot be turned into wheel values'); }
  LFIT.busy = true; const out = [], bad = [], t0 = performance.now();
  try {
    const base = await lutThumbBase();
    for (const [i, f] of fs.entries()) {
      try {
        toast(fs.length > 1 ? `Fitting LUT ${i + 1} / ${fs.length} to the wheels: ${f.name}…` : `Fitting "${f.name}" to the wheels…`);
        const r = await lutRead(f), T = c => CL.lutSample(r.L, r.N, c, [0, 0, 0]), fit = await LutFit.fitLut2(T), name = cleanName(f.name.replace(/\.[^.]+$/, '')) || 'LUT';
        const g = gradeClean({ ...gradeOf(DEF()), ue: fit.P, tm: UEG.method() }), fi = fitClean({ q: fit.grade, mean: fit.dE.mean, max: fit.dE.max, label: fit.label, why: fitWhy(fit), from: name });
        const fg = withGrade(g, fullColorFn);
        out.push({ name, created: new Date().toISOString(), grade: g, fit: fi, thumb: await blobToURL(await lutPaint(base, fg)), preview: await blobToURL(await lutPaint(base, fg, T)), kind: r.kind + ' · ' + fitText({ ...fi, from: '' }) });
      } catch (e) { console.warn(f.name, e); bad.push(`${f.name}: ${e.message}`); }
    }
  } finally { LFIT.busy = false; }
  if (out.length) console.info(`LUT fit: ${out.length} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  if (bad.length) toast(bad.length === 1 ? bad[0] : `${bad.length} files could not be read — ${bad[0]}${bad.length > 1 ? ` (and ${bad.length - 1} more: see the console)` : ''}`);
  if (bad.length > 1) console.warn('LUT files not read:\n' + bad.join('\n'));
  if (out.length) importKeepsObj({ format: KF.format, version: KF.version, keeps: out }, fs.length === 1 ? `"${fs[0].name}"` : `${out.length} LUT file${out.length > 1 ? 's' : ''}`,
    'Each LUT was turned into wheel values (the closest the UE wheels can get). Left half of a picture: the LUT; right half: the Keep. ΔE: color difference (under 3 is hard to see).');
}
const LFIT = { busy: false };
{ // Keep の欄に .json を落としても読み込む (動画の受け口より先に受ける)
  const w = $('#keepWrap'), isF = e => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  w.addEventListener('dragover', e => { if (!isF(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; w.classList.add('drop'); });
  w.addEventListener('dragleave', () => w.classList.remove('drop'));
  w.addEventListener('drop', e => { if (!isF(e)) return; e.preventDefault(); e.stopPropagation(); w.classList.remove('drop'); keepFiles([...e.dataTransfer.files]); });
}
async function importKeepsFile(f) {
  if (f.size > KF.maxBytes) return toast(`That file is too large (${(f.size / 1e6).toFixed(0)} MB): not a Keeps file`);
  let o; try { o = JSON.parse(await f.text()); } catch (e) { return toast('Could not read that file: it is not valid JSON'); }
  importKeepsObj(o, `"${f.name}"`);
}
// 読み込みの中身 (ファイルとクリップボードの文字列で共通)。from = 一覧の見出しに出す出どころ
function importKeepsObj(o, from, hint2) {
  const bad = m => toast(m);
  if (!o || typeof o !== 'object' || Array.isArray(o)) return bad('That JSON is not a Keeps file');
  let items;
  if (o.format === KF.format) {
    if (typeof o.version !== 'number' || o.version < 1) return bad('That Keeps file has no valid version');
    if (o.version > KF.version) return bad('That Keeps file was made by a newer version of YT Grade Studio: reload this page to update, then import it again');
    if (!Array.isArray(o.keeps)) return bad('That Keeps file has no list of Keeps');
    if (o.keeps.length > KEEP_MAX) return bad(`That file has too many Keeps (${o.keeps.length}; the limit is ${KEEP_MAX})`);
    items = o.keeps.filter(q => q && typeof q === 'object' && !Array.isArray(q) && q.grade && typeof q.grade === 'object')
      .map((q, i) => ({ name: cleanName(q.name) || `Imported ${i + 1}`, created: Number.isFinite(Date.parse(q.created)) ? Date.parse(q.created) : Number.isFinite(q.created) ? q.created : Date.now(), grade: gradeClean(q.grade), thumb: okThumb(q.thumb), preview: okThumb(q.preview), fit: fitClean(q.fit), kind: typeof q.kind === 'string' ? q.kind.slice(0, 400) : '' }));
  } else if (typeof o.format === 'string') return bad(`That JSON is from another tool (format "${String(o.format).slice(0, 40)}")`);
  else return bad('That JSON is not a Keeps file'); // 以前の Save の JSON も受けない (開発中は古い形式との互換を持たない)
  if (!items.length) return bad('No Keeps in that file');
  const have = new Map(); for (const k of keeps) have.set(gradeKey(keepGrade(k)), `same as "${k.name}"`); for (const b of BUILTIN) have.set(gradeKey(b.grade), `same as the built-in look "${b.name}"`);
  const names = new Set(keeps.map(k => k.name));
  const rows = items.map(it => {
    const key = gradeKey(it.grade), same = have.get(key);
    if (same) return { it, name: it.name, img: it.preview || it.thumb, note: same + ' — skipped', dis: true };
    have.set(key, `same as "${it.name}" above`);
    let nm = it.name; for (let i = 2; names.has(nm); i++) nm = `${it.name} (${i})`; names.add(nm);
    return { it: { ...it, name: nm }, name: nm, img: it.preview || it.thumb, note: (nm !== it.name ? `new — "${it.name}" exists with another grade, added as "${nm}"` : 'new') + (it.kind ? ' · ' + it.kind : ''), on: true, edit: true };
  });
  const skip = rows.filter(r => r.dis).length;
  kioOpen(`Import Keeps from ${from}`, `${rows.length - skip} new, ${skip} already here (skipped). Same grade = same Keep, whatever the name. You can rename the new ones here.${hint2 ? ' ' + hint2 : ''}`,
    rows, n => `Import ${n}`, sel => importKeeps(sel.map(r => r.it), skip + rows.filter(r => !r.dis).length - sel.length, skip));
}
async function importKeeps(list, notChosen, dup) {
  if (keeps.length + list.length > KEEP_MAX) return toast(`Keep limit reached (${KEEP_MAX}). Delete some, or import fewer`);
  const added = [], names = new Set(keeps.map(k => k.name));
  for (const it of list) { const b = it.name; for (let i = 2; names.has(it.name); i++) it.name = `${b} (${i})`; names.add(it.name); } // 同じ名前は上書きせず (2) を付ける
  try {
    for (const it of [...list].reverse()) { // 後ろから足す: 一覧 (新しい順) がファイルと同じ並びになる
      let thumb = null;
      if (it.thumb) try { thumb = await (await fetch(it.thumb)).blob(); await createImageBitmap(thumb); } catch (e) { thumb = null; } // 画像として読めないものは捨てて作り直す
      if (!thumb) thumb = await sampleThumb(it.grade);
      const rec = { name: it.name, created: it.created, grade: it.grade, thumb }; if (it.fit) rec.fit = it.fit; rec.id = await idb.keeps.put(rec); added.push(rec);
    }
  } catch (e) { console.error(e); toast('Import failed'); }
  keeps = [...added, ...keeps].sort((p, q) => q.id - p.id); renderKeeps(); keepBar.scrollLeft = 0;
  const msg = `${added.length} added` + (dup ? `, ${dup} skipped (already here)` : '') + (notChosen > dup ? `, ${notChosen - dup} not chosen` : '') + '.';
  if (!added.length) return toast(msg);
  toastUndo(msg, async () => { for (const r of added) await idb.keeps.del(r.id).catch(() => {}); const ids = new Set(added.map(r => r.id)); keeps = keeps.filter(k => !ids.has(k.id)); if (ids.has(activeKeep)) activeKeep = null; renderKeeps(); toast(`Import undone (${added.length} removed)`); });
}

/* ---------- de-grade: 元の映像から素の状態を推定し、素 → 元のルックの LUT を作る ---------- */
// キャッシュバスター: index.html が app.js に付けた ?v= (tools/bump_version.py が更新) を、モデルと参照写真の URL にも付ける
const VER = (() => { try { return new URL(document.currentScript.src).search; } catch (e) { return ''; } })();
const DG = { frames: [], busy: false, sess: null };
const REF_SCENES = ["lake_boathouse_mirror", "blinds_two_figures", "puddle_city_reflection", "rain_window_kitchen", "cafe_window_reflection", "foliage_bench_couple", "car_window_driver", "foggy_street_lamps", "bus_window_city", "pine_forest_fog_walker", "rain_platform_umbrellas", "rearview_mirror_eyes", "steam_noodle_kitchen", "sheer_curtain_bed", "dune_fence_fog", "oxblood_panel_hall", "crowd_on_tracks", "field_bonfire_crowd", "green_tile_profile", "wet_garden_path", "backyard_pool_high", "red_brick_closeup", "cobalt_wall_woman", "greenhouse_garden", "white_tile_underpass", "car_park_three", "green_block_corridor", "blue_tile_passage", "yellow_wall_bench", "pool_edge_woman", "pier_fishermen", "office_floor_night", "produce_crates", "intersection_night_high", "stable_girl", "forest_road_back", "vineyard_couple", "taxi_backseat_night", "boxing_gym", "neon_alley_back", "bookshop_ots", "glass_tower_street", "classroom_teacher", "bus_shelter_night", "canyon_road", "crosswalk_city", "stairwell_back", "highway_overpass", "parking_garage", "rice_terrace", "office_ots", "teen_closeup", "tailor_hands", "warehouse_forklift", "lake_dock", "alpine_hut", "knitting_hands", "park_chess_ots", "mechanic_garage", "elevated_platform", "sewing_workshop", "potter_wheel", "net_mending", "living_room_empty", "cup_hands", "bakery_counter", "church_pews", "bus_stop_rain", "laundromat_empty", "container_port", "office_monitor_close", "girl_reading", "old_man_portrait", "mother_baby", "balcony_city_view", "whitewashed_alley", "family_dinner_ots", "rowing_boat", "desert_motel", "harbor_fish_stall", "couple_dancing", "painter_portrait", "skate_park", "courtyard_laundry", "tea_stall_closeup", "ferry_deck_back", "car_wash", "beach_dunes", "cat_armchair", "salt_flat_walker", "snow_road_car"]; // set6 の場面 (数は配列の長さで決まる)。暗い場面から明るい場面の順。1 場面 4 枚で、照明のラベルは場面ごと (多くは 柔らかい光 / 硬い光 / 低い光 / 夜、夜の街の場面は 4 枚とも夜)
const REF_LIGHTS = {"lake_boathouse_mirror":["overcast, misty", "sunny morning", "sunset", "blue dusk, lamp on"], "blinds_two_figures":["soft daylight through blinds", "hard sun stripes", "low warm sun stripes", "night, cool streetlight through blinds"], "puddle_city_reflection":["overcast after rain", "sun breaking through", "golden low sun", "night, streetlight"], "rain_window_kitchen":["rainy overcast", "sun shower, bright drops", "dusk, lamp on", "night, lamp only"], "cafe_window_reflection":["overcast, mixed reflection", "bright sun, reflection takes over", "dusk, lamps on inside", "night, warm interior and street lights"], "foliage_bench_couple":["overcast", "dappled sun", "golden backlight", "night, lamp post"], "car_window_driver":["overcast, grey reflections", "hard sun, bright reflections", "low sun, warm reflections", "night, city lights reflected"], "foggy_street_lamps":["day fog", "sunlit haze", "dusk fog, lamps on", "night fog, lamp halos"], "bus_window_city":["overcast", "hard sun on dirty glass", "sunset flare", "night, city light blur"], "pine_forest_fog_walker":["grey fog", "sunbeams through fog", "warm low sun in fog", "night fog, lantern"], "rain_platform_umbrellas":["grey downpour", "backlit sun shower", "dusk rain, lamps on", "night rain"], "rearview_mirror_eyes":["overcast day", "low sun through the windscreen", "blue dusk, lights coming on", "night, coloured city blur"], "steam_noodle_kitchen":["soft window light in steam", "hard sun beams through steam", "low warm sun in steam", "night, bare bulbs in steam"], "sheer_curtain_bed":["soft daylight", "hard sun through the window", "low warm sunset", "night, bedside lamp"], "dune_fence_fog":["grey fog", "sun through fog", "warm evening fog", "night fog, lighthouse beam"], "oxblood_panel_hall":["soft daylight from the far room", "hard afternoon sun", "low warm sunset", "night, brass sconce"], "crowd_on_tracks":["overcast day", "low evening sun ahead", "blue dusk, floodlights on", "deep night, floodlights and train windows"], "field_bonfire_crowd":["overcast day", "golden hour from the side", "blue dusk", "night, bonfire"], "green_tile_profile":["soft window light", "hard slit of sun", "low warm sun", "night, bare bulb"], "wet_garden_path":["overcast after rain", "sun after rain", "low sun with steam", "night, string bulbs and kitchen window"], "backyard_pool_high":["overcast day after rain", "golden hour", "blue dusk, lights on", "night, pool lights and windows"], "red_brick_closeup":["open shade", "hard midday sun", "low warm sun", "night, streetlight"], "cobalt_wall_woman":["overcast", "hard sun, crisp shadow", "low golden sun", "night, wall lamp"], "greenhouse_garden":["overcast day", "golden hour backlight", "blue dusk, bulb on", "night, greenhouse bulb"], "white_tile_underpass":["daylight from the exit", "hard sun shaft from the exit", "low sunset light down the tunnel", "night, fluorescent tubes"], "car_park_three":["overcast day", "sunset backlight", "blue dusk, lamp on", "night, headlights and lamp post"], "green_block_corridor":["soft daylight from the far end", "hard sun through a side window", "low warm sun down the corridor", "night, wall lamps only"], "blue_tile_passage":["open shade", "hard midday sun in the courtyard", "low warm sun into the passage", "night, wall lantern"], "yellow_wall_bench":["soft shade", "hard high sun", "sunset from the left", "night, fluorescent fixture"], "pool_edge_woman":["soft overcast", "golden hour backlight", "blue dusk, pool light on", "night, pool light and doorway"], "pier_fishermen":["overcast day", "sunset over the sea", "blue dusk, lamp on", "deep night, pier lamp only"], "office_floor_night":["night, a few ceiling lights", "night, all ceiling lights on", "monitors and exit light only", "city light only"], "produce_crates":["overcast", "hard sun", "low sun under the awning", "evening, bare bulbs"], "intersection_night_high":["blue dusk, lights coming on", "night, full city lights", "after rain, wet asphalt", "deep night, most lights off"], "stable_girl":["daylight through door", "hard sun beams", "low sun beams", "night, bare bulb"], "forest_road_back":["overcast", "dappled sun", "golden backlight", "dusk, blue"], "vineyard_couple":["overcast", "hard midday sun", "golden hour backlight", "blue hour"], "taxi_backseat_night":["night, white streetlights", "neon shop signs", "red traffic light", "dark road, dashboard glow"], "boxing_gym":["daylight, high windows", "hard sun beams", "low sun beams", "night, single lamp"], "neon_alley_back":["night, wall lamps", "coloured neon and sign lights", "light from open doorways", "after rain, wet reflections"], "bookshop_ots":["soft skylight", "hard sun through the door", "low sunset sun", "night, desk lamp"], "glass_tower_street":["overcast", "hard sun between towers", "low sun down the street", "night, city lights"], "classroom_teacher":["daylight windows", "hard sun", "low evening sun", "overcast, fluorescent on"], "bus_shelter_night":["overcast", "hard sun", "low sun", "night, ad panel and streetlight"], "canyon_road":["overcast", "harsh noon sun", "golden hour", "blue hour"], "crosswalk_city":["overcast", "hard sun", "dusk, blue", "night, street lights"], "stairwell_back":["daylight from the window", "hard sun patch", "low evening sun", "night, bare bulbs"], "highway_overpass":["overcast", "harsh noon sun", "dusk, blue", "night, sodium lights"], "parking_garage":["daylight from open side", "hard sun through open side", "low sun", "night, fluorescent tubes"], "rice_terrace":["overcast after rain", "hard midday sun", "golden hour", "misty dawn, blue"], "office_ots":["daylight and ceiling light", "hard sun through blinds", "low sun through blinds", "night, desk lamps only"], "teen_closeup":["open shade", "hard sun", "golden hour", "night, streetlight"], "tailor_hands":["soft window light", "hard sun patch", "low evening sun", "night, desk lamp"], "warehouse_forklift":["daylight from the door", "hard sun through the door", "low sun through the door", "night, white fluorescent"], "lake_dock":["overcast", "sunny morning", "sunset", "blue hour"], "alpine_hut":["overcast", "sunny", "sunset", "blue hour"], "knitting_hands":["soft window light", "hard sun", "low sun", "night, reading lamp"], "park_chess_ots":["open shade", "hard sun", "golden hour", "night, lamp post"], "mechanic_garage":["daylight from the shutter", "hard sun through the shutter", "low sun through the shutter", "night, hanging work lamp"], "elevated_platform":["overcast", "hard sun", "low evening sun", "night, platform lights"], "sewing_workshop":["daylight windows", "hard sun", "low sun", "night, fluorescent"], "potter_wheel":["soft window light", "hard sun through window", "low warm sun", "night, work lamp"], "net_mending":["overcast", "hard sun", "golden hour", "dusk, lamp"], "living_room_empty":["soft daylight", "hard sun", "golden sunset", "night, floor lamp"], "cup_hands":["soft window light", "hard sun on the table", "low warm sun", "night, table lamp"], "bakery_counter":["soft window light", "hard morning sun", "low morning sun", "pre-dawn, tungsten"], "church_pews":["soft window daylight", "hard sun beams", "low evening sun", "night, hanging lamps"], "bus_stop_rain":["rainy overcast", "hard sun after rain", "low sun after rain", "night, streetlight"], "laundromat_empty":["overcast daylight", "hard sun stripes", "sunset through windows", "night, fluorescent"], "container_port":["overcast", "hard sun", "sunset", "night, floodlights"], "office_monitor_close":["soft daylight", "hard sun", "low evening sun", "night, monitor and desk lamp"], "girl_reading":["soft window light", "hard morning sun", "golden afternoon", "night, bedside lamp"], "old_man_portrait":["overcast", "hard sun", "golden hour", "night, window light"], "mother_baby":["soft window light", "hard sun", "golden light", "night, small lamp"], "balcony_city_view":["overcast", "hard sun", "sunset", "deep night, city lights"], "whitewashed_alley":["overcast", "hard midday sun", "golden hour", "blue hour, lamp"], "family_dinner_ots":["soft evening daylight", "hard sun through window", "golden sunset", "night, pendant lamp"], "rowing_boat":["overcast", "sunny", "sunset", "misty dawn"], "desert_motel":["overcast", "hard midday sun", "golden hour", "night, porch lights"], "harbor_fish_stall":["overcast", "hard sun", "low evening sun", "dusk, work lamp"], "couple_dancing":["soft daylight", "hard sun beams", "golden sunset", "night, string lights"], "painter_portrait":["soft north window", "hard side sun", "warm low sun", "night, tungsten lamp"], "skate_park":["overcast", "harsh sun", "sunset backlight", "night, floodlights"], "courtyard_laundry":["overcast", "hard sun", "golden hour", "dusk, windows lit"], "tea_stall_closeup":["overcast", "hard sun", "low sun", "night, stall bulb"], "ferry_deck_back":["overcast", "hard midday sun", "low sun, late afternoon", "blue hour"], "car_wash":["overcast", "hard midday sun", "golden afternoon", "night, garage light"], "beach_dunes":["overcast", "harsh sun", "sunset", "blue hour"], "cat_armchair":["soft daylight", "hard sun", "low sun", "night, lamp"], "salt_flat_walker":["overcast", "hard midday sun", "golden hour, low side sun", "blue hour"], "snow_road_car":["overcast", "hard winter sun", "low winter sun", "night, headlights"]};
const ORT_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const loadScript = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('failed to load ' + src)); document.head.append(s); });
async function dgSession() { // 推論は ONNX Runtime Web (WASM)。初回だけランタイムとモデル (約 6 MB) を読む
  if (DG.sess) return DG.sess;
  if (!window.ort) await loadScript(ORT_URL + 'ort.min.js');
  ort.env.wasm.wasmPaths = ORT_URL; ort.env.wasm.numThreads = 1;
  return DG.sess = await ort.InferenceSession.create('models/degrade.onnx' + VER, { executionProviders: ['wasm'] });
}
// ローカルの動画の今のコマを、動画の枠と同じ形の canvas に置く (黒帯も枠と同じに)。読めなければ null
function localFrame() {
  if (!LP.ok || lv.readyState < 2 || !lv.videoWidth) return null;
  const vw = lv.videoWidth, vh = lv.videoHeight, sr0 = stage.getBoundingClientRect(), A0 = sr0.width / Math.max(1, sr0.height);
  const W0 = Math.round(Math.max(vw, vh * A0)), H0 = Math.round(W0 / A0), k = Math.min(W0 / vw, H0 / vh);
  const src = document.createElement('canvas'); src.width = W0; src.height = H0;
  const g = src.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, W0, H0); g.drawImage(lv, (W0 - vw * k) / 2, (H0 - vh * k) / 2, vw * k, vh * k);
  return src;
}
// src の中の動画の枠 (sx, sy, sw, sh) から、サンプル領域だけを切り出す (画素数は枠いっぱいのときと同じくらい)。
// 枠と暗い覆いは読み取りの間 (rawView) は隠れているが、念のため線の太さ (2px) ぶん内側に寄せる
function cropSample(src, sx, sy, sw, sh) {
  const R = sampGet(), full = sampFull(R), sr = stage.getBoundingClientRect(), ix = full ? 0 : 2 / Math.max(1, sr.width), iy = full ? 0 : 2 / Math.max(1, sr.height);
  const rx = R[0] + ix, ry = R[1] + iy, rw = Math.max(0.01, R[2] - 2 * ix), rh = Math.max(0.01, R[3] - 2 * iy), A = (rw * sr.width) / Math.max(1, rh * sr.height);
  const c = document.createElement('canvas'); c.width = Math.max(16, Math.round(Math.sqrt(448 * 252 * A))); c.height = Math.max(16, Math.round(448 * 252 / c.width));
  c.getContext('2d', { willReadFrequently: true }).drawImage(src, sx + rx * sw, sy + ry * sh, rw * sw, rh * sh, 0, 0, c.width, c.height);
  c._full = full; // 領域を決めたときは黒帯の自動除去をしない (指定した領域をそのまま使う)
  return c;
}
// 一時停止したコマを、フィルタを外した元の映像として 1 枚取り込む (確定の解析の読み取り。再生中の追従は live.js)
async function grabRawFrame() {
  let src, sx = 0, sy = 0, sw, sh;
  if (isLocal()) { // ローカルの動画: タブ共有を使わず、<video> の今のコマを直接読む
    src = localFrame(); if (!src) return null; sw = src.width; sh = src.height;
  } else {
  if (!capStream) await startScopes();
  if (!capVideo) return null;
  CAP.hold++; try {
  await capSetMode('crop'); // Element Capture にしていたら、今の切り出しに戻す
  rawView = true; render();
  await sleep(400); // フィルタなしの画面がキャプチャに届くまで待つ
  await capFresh(); // 切り出しを戻した直後なら、戻した後のコマが届くまで待つ (戻していなければ待たない)
  const vw = capVideo.videoWidth, vh = capVideo.videoHeight; src = capVideo; sw = vw; sh = vh;
  if (!capCropped) { // 領域の切り出しが使えないブラウザ: タブ全体からプレイヤーの位置を切り出す
    const r = stage.getBoundingClientRect(), kx = vw / innerWidth, ky = vh / innerHeight;
    sx = r.left * kx; sy = r.top * ky; sw = r.width * kx; sh = r.height * ky;
  }
  const c = cropSample(src, sx, sy, sw, sh);
  rawView = false; render();
  return c;
  } finally { CAP.hold--; }
  }
  const c = cropSample(src, sx, sy, sw, sh);
  return c;
}
function trimBars(c) { // 上下左右の黒帯 (レターボックス) を外す。各辺 25% まで
  const W = c.width, H = c.height, d = c.getContext('2d').getImageData(0, 0, W, H).data;
  const dark = (x0, y0, x1, y1) => { let s = 0, n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x += 2) { const i = (y * W + x) * 4; s += Math.max(d[i], d[i + 1], d[i + 2]); n++; } return s / n < 14; };
  let t = 0, b = H, l = 0, r = W;
  while (t < H * 0.25 && dark(0, t, W, t + 1)) t++;
  while (b > H * 0.75 && dark(0, b - 1, W, b)) b--;
  while (l < W * 0.25 && dark(l, t, l + 1, b)) l++;
  while (r > W * 0.75 && dark(r - 1, t, r, b)) r--;
  return [l + (l ? 2 : 0), t + (t ? 2 : 0), r - (r < W ? 2 : 0), b - (b < H ? 2 : 0)];
}
function dgMakeFrame(c, noThumb) { // noThumb: 再生中の追従 (サムネイルは作らない)
  const [l, t, r, b] = c._full === false ? [0, 0, c.width, c.height] : trimBars(c), S = 224;
  const m = document.createElement('canvas'); m.width = m.height = S; // モデルの入力 (224x224 に縮める)
  const mx = m.getContext('2d', { willReadFrequently: true }); mx.drawImage(c, l, t, r - l, b - t, 0, 0, S, S);
  const d = mx.getImageData(0, 0, S, S).data, px = new Float32Array(S * S * 3), chw = new Float32Array(S * S * 3);
  let lum = 0;
  for (let i = 0; i < S * S; i++) for (let k = 0; k < 3; k++) { const v = d[i * 4 + k] / 255; px[i * 3 + k] = v; chw[k * S * S + i] = v; lum += v; }
  if (noThumb) return { px, chw, thumb: null, mean: lum / (S * S * 3), part: c._full === false };
  const thumb = document.createElement('canvas'), k = Math.min(352 / (r - l), 198 / (b - t)); // 左のプレビュー: 解析に使った絵 (領域) を縦横比のまま
  thumb.width = Math.max(1, Math.min(352, Math.round((r - l) * k))); thumb.height = Math.max(1, Math.min(198, Math.round((b - t) * k)));
  thumb.getContext('2d', { willReadFrequently: true }).drawImage(c, l, t, r - l, b - t, 0, 0, thumb.width, thumb.height);
  return { px, chw, thumb, mean: lum / (S * S * 3), part: c._full === false };
}
// モデルを 1 回通す。一時停止の解析と再生中の追従が重ならないよう、順番に通す
function dgInfer(sess, chw) { const run = () => sess.run({ image: new ort.Tensor('float32', chw, [1, 3, 224, 224]) }); return DG.q = (DG.q || Promise.resolve()).then(run, run); }
// フレームから逆グレードの変換 p を推定する (一時停止の解析と再生中の追従で共通)
async function framesP(frames, method) {
  let p;
  if (method === 'none') p = CL.cmcIdentity();
  else if (method === 'ml') {
    const sess = await dgSession();
    for (const f of frames) if (!f.ml) f.ml = CL.cmcFromParams((await dgInfer(sess, f.chw)).params.data);
    p = CL.cmcMean(frames.map(f => f.ml));
  } else {
    const n = frames.length, all = new Float32Array(n * 224 * 112 * 3); let o = 0; // 1 画素おきに全フレームを集める
    for (const f of frames) for (let i = 0; i < 224 * 224; i += 2) { all[o++] = f.px[i * 3]; all[o++] = f.px[i * 3 + 1]; all[o++] = f.px[i * 3 + 2]; }
    p = CL.estimateStat(all);
  }
  p = CL.cmcValidate(p); if (!p) throw new Error('estimate produced invalid parameters');
  return p;
}
// 推定した p と ① のパネルのつまみ (Tone / Color / WB) から逆グレードの値を作る
const ntUI = (method, p, wbGain) => ({ on: true, method, p, tone: +$('#dgTone').value, color: +$('#dgColor').value, wb: $('#dgWb').value, wbS: +$('#dgWbS').value, wbGain });
// フレームから逆グレードを推定する。推定器と強さは ① De-grade のパネルの設定を使う (Grade タブの推定も同じ)
async function estimateNeutral(frames, prev) {
  const method = $('#dgMethod').value, nt = ntUI(method, await framesP(frames, method), prev ? prev.wbGain : null);
  ntWb(nt, frames); return nt;
}
async function dgEstimate() { state.neutral = await estimateNeutral(DG.frames, state.neutral); dgSync(); update(); sendUI(true); }
/* "Send the look to ② Grade" のボタン: 解析で新しいルックが確定して、まだ Send していないとき (unsent) は目立たせ、確定した直後だけ数回脈打つ (pulse)。
 * Send 済み (sent) は落ち着いた見た目。ボタンの丸 = タブの ① の丸と同じルックの色 (確定した値。再生中の仮の値は使わない: Send するのは確定の値) */
const DGS = { sent: '', fresh: '' }; // sent: 最後に Send したルックの鍵、fresh: このページで解析して確定したルックの鍵 (どちらも保存しない。保存から戻したルックには new look の札を付けない)
const lookKey = () => { const nt = state.neutral; return nt && nt.p ? JSON.stringify([nt.p, nt.tone, nt.color, nt.wb, nt.wbS, nt.wbGain]) : ''; };
function sendUI(fresh) {
  const b = $('#dgToGrade'), k = lookKey(), unsent = !!k && k !== DGS.sent, sent = !!k && !unsent;
  b.classList.toggle('primary', !sent); b.classList.toggle('unsent', unsent); b.classList.toggle('sent', sent);
  if (fresh) DGS.fresh = k;
  b.querySelector('.sst').textContent = sent ? '✓ sent' : unsent && k === DGS.fresh ? 'new look' : '';
  if (TT.grad.look) b.querySelector('.tsw').style.background = TT.grad.look;
  if (fresh && unsent) { b.classList.remove('pulse'); void b.offsetWidth; b.classList.add('pulse'); } // 確定した直後: 数回だけ脈打つ (アニメーションを最初から)
  if (!unsent) b.classList.remove('pulse');
}
$('#dgToGrade').addEventListener('animationend', e => e.currentTarget.classList.remove('pulse'));
// ホワイトバランスのゲインを、推定器の補正 (いまのトーン / 色味の強さ) を掛けた後のフレームから測り直す
function ntWb(nt, frames) {
  if (!nt || !nt.p || !frames.length) return;
  const e = neutralEff(nt, true), n = frames.length, all = new Float32Array(n * 224 * 112 * 3); let o = 0;
  for (const f of frames) for (let i = 0; i < 224 * 224; i += 2) { const c = CL.cmcApply(e, [f.px[i * 3], f.px[i * 3 + 1], f.px[i * 3 + 2]]); all[o++] = c[0]; all[o++] = c[1]; all[o++] = c[2]; }
  nt.wbGain = CL.wbGains(all, nt.wb);
}
function dgWb() { ntWb(state.neutral, DG.frames); }
/* Grade タブ: ① と違う動画 (または ① でまだ解析していない動画) の逆グレードを、このタブで推定する。
 * 一時停止したフレーム 1 枚から、① と同じ推定器・設定で推定し、state.gnt にその動画の分として持つ (① のルックは書き換えない) */
const GRS = { msg: '', err: '', frame: null, vid: '', pv: '' }; // frame: 推定に使ったフレーム (SOURCE のサムネイル用。保存はしない)
const grNeedsEst = () => curTab() === 'grade' && state.dgFirst && !PIN.it && !!video && !grSource(); // まだ推定が無い (開始ボタンを出す)
// 自動で推定し直す: オンで、動画 (固定した参照画像ではない) を見ていて、① の解析 (同じ動画) を使っていないとき。一時停止・コマ送り・シークのたび
const grAuto = () => curTab() === 'grade' && state.dgFirst && !PIN.it && !!video; // ① の解析があっても、② で止めたコマで推定し直す
async function grRun() {
  if (DG.busy || !video) return; const vid = video.id, ft = curTime(); // ft: 読むコマの時刻 (再生した区間の帯に使う)
  DG.busy = true; GRS.err = ''; GRS.msg = 'Reading the frame…'; tabUI();
  try {
    const c = await grabRawFrame(); if (!c) { GRS.err = CAPG.err || 'Tab sharing is needed to read the frame.'; return; }
    const f = dgMakeFrame(c);
    if (f.mean < 0.02) { GRS.err = 'The frame was black: play a little and pause on another frame.'; return; }
    GRS.msg = 'Estimating the de-grade…'; tabUI();
    const nt = await estimateNeutral([f], null);
    if (!video || video.id !== vid) return; // 推定の間に動画が替わった
    state.gnt = { ...nt, vid }; GRS.frame = f; GRS.vid = vid; update(); saveHash();
    if (typeof histFix === 'function') histFix(state.gnt, c, vid, ft); // 再生した区間の帯 (hist.js) に確定の印 (c = 解析で読んだコマ。サムネイルにする)
  } catch (e) { console.error(e); GRS.err = 'De-grade estimate failed: ' + (e && e.message || e); }
  finally { DG.busy = false; GRS.msg = ''; rawView = false; tabUI(); if (typeof liveDrop === 'function') liveDrop(); } // 確定した: 再生中の仮の値をやめる
}
async function dgRun(add) {
  if (DG.busy) return;
  if (PIN.it) return toast('A reference image is pinned: the analysis reads the video only. Back to the video first (click outside the image, or Esc).');
  DG.fromImg = false;
  if (!video) return toast('Load a video first');
  DG.busy = true; $('#dgStatus').textContent = 'Grabbing the frame…'; const vid = video.id, ft = curTime(); // 読む動画とコマの時刻 (再生した区間の帯に使う)
  try {
    const c = await grabRawFrame(); if (!c) { $('#dgStatus').textContent = 'Tab sharing is needed to read the frame.'; return; }
    const f = dgMakeFrame(c);
    if (f.mean < 0.02) { toast('The frame is black: start the video or pick another frame'); $('#dgStatus').textContent = 'The grabbed frame was black.'; return; }
    if (!add) DG.frames = [];
    DG.frames.push(f); if (DG.frames.length > 12) DG.frames.shift();
    $('#dgStatus').textContent = 'Estimating…';
    await dgEstimate();
    if (typeof histFix === 'function') histFix(state.neutral, c, vid, ft); // 再生した区間の帯 (hist.js) に確定の印 (c = 解析で読んだコマ。サムネイルにする)
  } catch (e) { console.error(e); $('#dgStatus').textContent = 'De-grade failed: ' + (e && e.message || e); toast('De-grade failed'); }
  finally { DG.busy = false; rawView = false; if (typeof liveDrop === 'function') liveDrop(); } // 確定した: 再生中の仮の値をやめる
}
// LUT の中身を小さく描く: 16 枚のスライス (青) を 8x2 に並べ、各スライス内は横が赤・縦が緑。fn が無ければ恒等
// LUT の中身を読める形で描く。左: グレーを入れたときの R / G / B の出力 (トーンカーブ。3 本が離れている所が色かぶり)。
// 左の背景は横軸の明るさごとに「そのグレーを LUT に通した色」の無彩色からのずれを LUT_CAST 倍して、暗く抑えたグレーに足した色 (青へ寄る LUT なら青み)。
// 下端の細い帯は、下が入力のグレー、上がその LUT の出力 (強調なし)。
// 右: 色のずれ (円の外周 = 12 色相の入力、線の先 = 出力。中央の点列 = 暗い→明るいグレーの色かぶり、背景の円 = グレー全体の平均の色かぶりの向きと色、どちらも LUT_CAST 倍)。
// 恒等の LUT では背景は色の付かないグレーになる。マウスを載せると LUT そのもの (16 枚の青スライス) を出す
const LUT_CAST = 2.5; // 色かぶりの強調の倍率 (図の説明文と README に書いてある値)
// グレー v を LUT に通した出力と、無彩色からのずれ (LUT_CAST 倍)。LUT の図の背景とタブのボタンの色の共通の根拠
const lutCast = (f, v) => { const o = f([v, v, v]), m = (o[0] + o[1] + o[2]) / 3; return [o, o.map(q => (q - m) * LUT_CAST)]; };
const lutBg = (d, v) => d.map(q => 0.07 + 0.16 * v + q); // 暗く抑えたグレー + 色かぶり (文字や線を読めるように)
function lutViz(cv, fn) {
  const x = cv.getContext('2d'), W = cv.width, H = cv.height, P = H, pad = 10, col = ['#ff5a5a', '#5ad36a', '#5a9bff'];
  x.setTransform(1, 0, 0, 1, 0, 0); x.imageSmoothingEnabled = true; x.clearRect(0, 0, W, H); x.fillStyle = '#0b0c0e'; x.fillRect(0, 0, W, H);
  const f = fn || (c => c), X = v => pad + v * (P - 2 * pad), Y = v => H - pad - v * (H - 2 * pad), rgb = c => `rgb(${c.map(v => Math.round(clamp01(v) * 255)).join(',')})`;
  const cast = v => lutCast(f, v); // 出力と、無彩色からのずれ (強調後)
  for (let px = Math.floor(X(0)); px < Math.ceil(X(1)); px++) {
    const v = clamp01((px + 0.5 - X(0)) / (X(1) - X(0))), [o, d] = cast(v); // 背景は暗く抑え、カーブの線を読めるようにする
    x.fillStyle = rgb(lutBg(d, v)); x.fillRect(px, Y(1), 1, Y(0) - Y(1));
    x.fillStyle = rgb(o); x.fillRect(px, H - pad + 1, 1, 4); x.fillStyle = rgb([v, v, v]); x.fillRect(px, H - pad + 5, 1, 4); // 下端の帯: 上 = 出力、下 = 入力
  }
  x.strokeStyle = '#2c2f35'; x.lineWidth = 1; x.beginPath(); for (let i = 0; i <= 4; i++) { x.moveTo(X(i / 4), Y(0)); x.lineTo(X(i / 4), Y(1)); x.moveTo(X(0), Y(i / 4)); x.lineTo(X(1), Y(i / 4)); } x.stroke();
  x.strokeStyle = '#555'; x.beginPath(); x.moveTo(X(0), Y(0)); x.lineTo(X(1), Y(1)); x.stroke();
  x.strokeStyle = '#000'; x.globalAlpha = 0.55; x.lineWidth = 4.5; // 線の縁取り (着色した背景の上でも読めるように)
  for (let c = 0; c < 3; c++) { x.beginPath(); for (let i = 0; i <= 64; i++) { const v = i / 64, o = f([v, v, v])[c]; i ? x.lineTo(X(v), Y(clamp01(o))) : x.moveTo(X(v), Y(clamp01(o))); } x.stroke(); }
  x.globalCompositeOperation = 'lighter'; x.lineWidth = 2.2;
  for (let c = 0; c < 3; c++) { x.strokeStyle = col[c]; x.globalAlpha = fn ? 0.95 : 0.3; x.beginPath(); for (let i = 0; i <= 64; i++) { const v = i / 64, o = f([v, v, v])[c]; i ? x.lineTo(X(v), Y(clamp01(o))) : x.moveTo(X(v), Y(clamp01(o))); } x.stroke(); }
  x.globalCompositeOperation = 'source-over'; x.globalAlpha = 1;
  // 色のずれ: R-(G+B)/2 を横、(G-B)*√3/2 を縦に取った平面 (赤が右、緑が左下、青が左上 = ホイールと同じ向き)
  const cx = P + (W - P) / 2, cy = H / 2, R = Math.min(W - P, H) / 2 - pad, S = R / 0.62, uv = c => [(c[0] - (c[1] + c[2]) / 2) * S, (c[1] - c[2]) * 0.866 * S];
  { let m = [0, 0, 0]; for (let i = 1; i <= 7; i++) { const d = cast(i / 8)[1]; m = m.map((q, k) => q + d[k] / 7); } // グレー全体の平均の色かぶり (強調後)
    const b = uv(m), g = x.createRadialGradient(cx + b[0], cy + b[1], 0, cx, cy, R); g.addColorStop(0, rgb(m.map(q => 0.2 + q))); g.addColorStop(1, rgb(m.map(q => 0.07 + q * 0.4)));
    x.fillStyle = g; x.beginPath(); x.arc(cx, cy, R, 0, TAU); x.fill(); }
  x.strokeStyle = '#2c2f35'; x.lineWidth = 1; x.beginPath(); x.arc(cx, cy, R, 0, TAU); x.moveTo(cx - R, cy); x.lineTo(cx + R, cy); x.moveTo(cx, cy - R); x.lineTo(cx, cy + R); x.stroke();
  for (let i = 0; i < 12; i++) {
    const h = i / 12, c = hsv1(h, 0.5).map(v => v * 0.75), o = f(c), a = uv(c), b = uv(o), css = `rgb(${c.map(v => Math.round(v * 255)).join(',')})`;
    x.strokeStyle = css; x.fillStyle = css; x.globalAlpha = fn ? 1 : 0.35; x.lineWidth = 2; x.beginPath(); x.moveTo(cx + a[0], cy + a[1]); x.lineTo(cx + b[0], cy + b[1]); x.stroke();
    x.beginPath(); x.arc(cx + a[0], cy + a[1], 2.5, 0, TAU); x.stroke(); x.beginPath(); x.arc(cx + b[0], cy + b[1], 5, 0, TAU); x.fill();
  }
  x.globalAlpha = 1;
  if (fn) for (let i = 1; i <= 7; i++) { const v = i / 8, b = uv(f([v, v, v])); x.fillStyle = `rgb(${Math.round(60 + v * 195)},${Math.round(60 + v * 195)},${Math.round(60 + v * 195)})`; x.beginPath(); x.arc(cx + b[0] * LUT_CAST, cy + b[1] * LUT_CAST, 3.2, 0, TAU); x.fill(); } // グレーの色かぶりは LUT_CAST 倍に拡大
}
function lutSlices(cv, fn) { // LUT そのもの: 16 枚の青スライス (赤 →、緑 ↓)
  const t = document.createElement('canvas'); t.width = 128; t.height = 32; const tx = t.getContext('2d'), im = tx.createImageData(128, 32), d = im.data;
  for (let b = 0; b < 16; b++) for (let g = 0; g < 16; g++) for (let r = 0; r < 16; r++) {
    const c = [r / 15, g / 15, b / 15], o = fn ? fn(c) : c, i = (((b >> 3) * 16 + g) * 128 + (b & 7) * 16 + r) * 4;
    d[i] = o[0] * 255 + 0.5; d[i + 1] = o[1] * 255 + 0.5; d[i + 2] = o[2] * 255 + 0.5; d[i + 3] = fn ? 255 : 90;
  }
  tx.putImageData(im, 0, 0); const x = cv.getContext('2d'); x.clearRect(0, 0, cv.width, cv.height); x.imageSmoothingEnabled = false; x.drawImage(t, 0, (cv.height - cv.width / 4) / 2, cv.width, cv.width / 4);
}
// De-grade の図 (#lutInv) は既定で畳む: 畳んでいる間は大きい図を描かず、見出しの小さい図 (#lutInvMini) だけを描く (再生中の追従の描き直しも小さい図だけ)
function lutDraw(cv, fn) { cv._fn = fn; if (cv.id === 'lutInv' && !$('#invBlk').open) return lutViz($('#lutInvMini'), fn); (cv._hover ? lutSlices : lutViz)(cv, fn); }
$('#invBlk').addEventListener('toggle', () => { const cv = $('#lutInv'); lutDraw(cv, cv._fn); });
for (const id of ['#lutLook', '#lutInv', '#lutGrade']) { const cv = $(id); cv.addEventListener('pointerenter', () => { cv._hover = true; lutDraw(cv, cv._fn); }); cv.addEventListener('pointerleave', () => { cv._hover = false; lutDraw(cv, cv._fn); }); }
function dgSync() { // パネルを state.neutral に合わせる
  const nt = state.neutral, has = !!(nt && nt.p), np = has ? neutralEff(nt) : null;
  if (has) { $('#dgMethod').value = nt.method; $('#dgTone').value = nt.tone ?? 1; $('#dgColor').value = nt.color ?? 1; $('#dgWb').value = WB_M.includes(nt.wb) ? nt.wb : 'gray'; $('#dgWbS').value = nt.wbS ?? 1; }
  for (const id of ['dgTone', 'dgColor', 'dgWbS']) $('#' + id + 'Out').textContent = (+$('#' + id).value).toFixed(2);
  dgEffUI(); chgMarks();
  tabUI();
  refsDraw();
  for (const id of ['dgLutUE', 'dgLutCube', 'dgInvUE', 'dgInvCube', 'dgClear', 'dgToGrade', 'dgUE', 'dgSend']) $('#' + id).disabled = !has;
  const f = DG.frames[DG.frames.length - 1], bx = $('#dgBefore').getContext('2d'), ax = $('#dgAfter').getContext('2d');
  bx.clearRect(0, 0, 352, 198); ax.clearRect(0, 0, 352, 198); lutDraw($('#lutLook'), has ? CL.cmcInverseFn(np) : null); lutDraw($('#lutInv'), has ? c => CL.cmcApply(np, c) : null);
  if (!has) { $('#dgStatus').textContent = 'Load a video, pause on a representative frame and press Analyze frame.'; return; }
  if (!f) { $('#dgStatus').textContent = 'De-grade restored from the saved state. Press Analyze frame to estimate it again.'; return; }
  const tw = f.thumb.width, th = f.thumb.height, ox = (352 - tw) >> 1, oy = (198 - th) >> 1; // 領域の縦横比のまま中央に
  bx.drawImage(f.thumb, ox, oy);
  const im = f.thumb.getContext('2d').getImageData(0, 0, tw, th), d = im.data;
  const look = CL.lutFromFn(CL.cmcInverseFn(np), 16), back = [0, 0, 0]; let err = 0;
  for (let i = 0; i < d.length; i += 4) { // 推定した素の絵と、ルック LUT (UE と同じ 16^3) で元に戻したときの誤差
    const c = CL.cmcApply(np, [d[i] / 255, d[i + 1] / 255, d[i + 2] / 255]);
    CL.lutSample(look, 16, c, back);
    err += Math.abs(back[0] * 255 - d[i]) + Math.abs(back[1] * 255 - d[i + 1]) + Math.abs(back[2] * 255 - d[i + 2]);
    d[i] = c[0] * 255; d[i + 1] = c[1] * 255; d[i + 2] = c[2] * 255;
  }
  ax.putImageData(im, ox, oy);
  const wbTxt = nt.wbGain ? ` White balance gain R ${nt.wbGain[0].toFixed(2)} G ${nt.wbGain[1].toFixed(2)} B ${nt.wbGain[2].toFixed(2)}.` : '';
  $('#dgStatus').textContent = `${{ ml: 'ML model', stat: 'Statistical', none: 'No estimator' }[nt.method]}, ${DG.frames.length} frame${DG.frames.length > 1 ? 's' : ''}.${wbTxt} The look LUT brings the neutral picture back to the original within ${(err / (d.length / 4 * 3)).toFixed(1)}/255 on average.`;
}
/* 逆グレードが効いていない / 弱められているときの知らせ (原因が何であれ気付けるように、何が原因かを名指しする)。
 * Tone / Color は解析のたびにつまみの値から読むので、一度 0 になると解析し直しても Clear しても再読み込みしても残る。
 * off = 全く効いていない (目立つ色の箱とボタン、動画の下の一言)。weak = 弱めているだけ (控えめな一行。印の付いたつまみはダブルクリックで戻る) */
function dgEffect(tab) {
  let nt = null;
  if (tab === 'dg') nt = state.neutral && state.neutral.p ? state.neutral : null;
  else { if (!state.dgFirst || PIN.it) return null; const s = grSource(); nt = s === 'dg' ? state.neutral : s === 'gr' ? state.gnt : null; }
  const domTC = +$('#dgTone').value === 0 && +$('#dgColor').value === 0 && +$('#dgWbS').value === 0;
  const fixTC = { fix: 'Set Tone and Color to 1.00', act: dgFixTC };
  if (!nt) return tab === 'dg' && domTC ? { off: [{ why: 'Tone and Color are 0 (the next analysis will not de-grade)', ...fixTC }], weak: [] } : null;
  const off = [], weak = [], f = v => v.toFixed(2), tone = nt.tone ?? 1, color = nt.color ?? 1, wb = !!nt.wbGain && (nt.wbS ?? 1) > 0, k = dgAmtK();
  if (bypass) off.push({ why: 'Bypass is on (B)', fix: 'Turn Bypass off', act: () => setBypass(false) });
  if (k === 0) off.push({ why: 'DE-GRADE AMOUNT is 0', fix: 'Set DE-GRADE AMOUNT to 1.00', act: () => { state.dgAmt = 1; syncUI(); update(); saveHash(); saveSession(); } });
  if (tone === 0 && color === 0 && !wb) off.push({ why: 'Tone and Color are 0', ...fixTC });
  if (!off.length) {
    if (tone < 1) weak.push(`Tone ${f(tone)}`); if (color < 1) weak.push(`Color ${f(color)}`);
    if (nt.wbGain && (nt.wbS ?? 1) < 1) weak.push(`WB strength ${f(nt.wbS)}`); if (k < 1) weak.push(`DE-GRADE AMOUNT ${f(k)}`);
  }
  return off.length || weak.length ? { off, weak } : null;
}
function dgFixTC() { // Tone / Color を 1.00 に: ① のつまみ (と ① の逆グレード) と、Grade タブで推定した分 (同じつまみの値で作られている)
  dgSetDef(['dgTone', 'dgColor']);
  const g = state.gnt; if (g && (g.tone ?? 1) === 0 && (g.color ?? 1) === 0) { g.tone = g.color = 1; update(); saveHash(); saveSession(); }
  tabUI();
}
const EFF = { key: '' };
const dgWeakShort = t => t.replace('WB strength', 'WB').replace('DE-GRADE AMOUNT', 'Amount'); // 弱めの札は短く (詳しくは title)
function dgEffUI() { // ① の状態の文の下 (#dgNone) と、② の SOURCE の文の下 (#grNone)
  const e = { dg: dgEffect('dg'), grade: dgEffect('grade') }, key = JSON.stringify([e.dg, e.grade].map(x => x && [x.off.map(o => o.why), x.weak]));
  if (key === EFF.key) return; EFF.key = key;
  for (const [id, x] of [['#dgNone', e.dg], ['#grNone', e.grade]]) {
    const el = $(id); if (!el) continue; el.hidden = !x; if (!x) continue; el.textContent = '';
    if (x.off.length) {
      el.className = 'dgNone'; const s = document.createElement('b'); s.textContent = `De-grade is not applied: ${x.off.map(o => o.why).join(' · ')}.`; el.append(s, ' ');
      for (const o of x.off) { const b = document.createElement('button'); b.textContent = o.fix; b.onclick = o.act; el.append(b); }
    } else { el.className = 'dgWeak'; el.textContent = x.weak.map(dgWeakShort).join(' · '); el.title = `De-grade reduced: ${x.weak.join(' · ')}. The marked controls reset on a double-click.`; }
  }
  const w = $('#grWeak'); if (w) { const x = e.grade; w.hidden = !(x && !x.off.length); if (!w.hidden) { w.textContent = '◐ ' + x.weak.map(dgWeakShort).join(' · '); w.title = `De-grade reduced: ${x.weak.join(' · ')}. The marked controls reset on a double-click.`; } }
  const gn = $('#grNone'); if (gn && gn.className === 'dgWeak') gn.hidden = true; // ② の弱めは #grWeak の小さい札に (知らせの文は出さない)
}
/* 既定から動いているつまみの印 (点 + オレンジの値): 「前に動かしたのを忘れていた」に気付けるように。小さい列・拡大表示の両方。
 * 印のあるつまみはダブルクリックで既定に戻る (title にも書く) */
function chgMarks() {
  const near = (a, b) => Math.abs(a - b) < 1e-6, D = DEF(), U = UEG.DEF();
  const top = k => typeof D[k] === 'number', defOf = k => top(k) ? D[k] : typeof U[k] === 'number' ? U[k] : null;
  for (const l of document.querySelectorAll('.sliders label[data-k]')) {
    const k = l.dataset.k, d = defOf(k); if (d == null) continue;
    const v = top(k) ? state[k] : state.ue[k], c = typeof v === 'number' && !near(v, d), o = l.parentNode.querySelector(`output[data-k="${k}"]`);
    if (l.classList.contains('chg') === c) continue;
    l.classList.toggle('chg', c); if (o) o.classList.toggle('chg', c);
    l.title = c ? `Changed from the default (${+d.toFixed(3)}) — double-click to reset` : 'Double-click to reset';
  }
  const wchg = r => { const d = r.off ? 0 : 1; return r.val().some(v => !near(v, d)); };
  for (const r of WRECS) { const c = wchg(r); if (r.cap.classList.contains('chg') !== c) { r.cap.classList.toggle('chg', c); r.cap.title = c ? 'Changed from the default — double-click the disc (color) or the slider (W) to reset' : ''; } }
  if (WB.el && WB.rec) WB.el.querySelector('.wbhead b').classList.toggle('chg', wchg(WB.rec));
  const ident = p => p.length === 2 && near(p[0][0], 0) && near(p[0][1], 0) && near(p[1][0], 1) && near(p[1][1], 1);
  for (const b of document.querySelectorAll('#curveTabs button, .bigp .ctabs button')) {
    const c = !ident(state.curves[b.dataset.c] || [[0, 0], [1, 1]]); b.classList.toggle('chg', c);
    b.title = c ? 'This curve is changed — Reset (with it selected) sets it back to the diagonal' : '';
  }
  for (const [id, d] of DGS_DEF) {
    const v = $('#' + id).value, c = typeof d === 'number' ? !near(+v, d) : v !== d;
    const l = $(`label[for="${id}"]`); if (l) l.classList.toggle('chg', c); const o = $('#' + id + 'Out'); if (o) o.classList.toggle('chg', c);
  }
}
const DGS_DEF = [['dgMethod', 'ml'], ['dgTone', 1], ['dgColor', 1], ['dgWb', 'gray'], ['dgWbS', 1]]; // ① の推定の設定の既定 (index.html の初期値)
for (const [id, d] of DGS_DEF) { const l = $(`label[for="${id}"]`); if (l) l.title += ` Double-click to reset (default: ${typeof d === 'number' ? d.toFixed(2) : $('#' + id).querySelector(`option[value="${d}"]`).textContent}).`; }
for (const id of ['dgMethod', 'dgWb']) $(`label[for="${id}"]`).addEventListener('dblclick', () => { const e = $('#' + id), d = DGS_DEF.find(q => q[0] === id)[1]; if (e.value === d) return; e.value = d; e.dispatchEvent(new Event('change', { bubbles: true })); chgMarks(); saveHash(); saveSession(); });
function dgSetDef(ids) { // つまみを既定 (1.00) に戻す: 入力と同じ道を通す (逆グレードがあれば値を書き、WB を測り直し、保存する)
  for (const id of ids) { $('#' + id).value = 1; $('#' + id).dispatchEvent(new Event('input', { bubbles: true })); }
  if (!state.neutral) dgSync(); saveHash(); saveSession();
}
for (const id of ['dgTone', 'dgColor', 'dgWbS']) for (const e of [$('#' + id), $(`label[for="${id}"]`)]) if (e) e.addEventListener('dblclick', () => dgSetDef([id])); // ダブルクリック = 既定 1.00
// 自動解析: 動画を一時停止するたびに、その場面で Analyze frame を実行する (De-grade タブを開いている間だけ)
// 停止中の再生位置を見張る: 一時停止・コマ送り・タイムスライダーの移動のどれでも、位置が変わって 0.5 秒落ち着いたら解析する
const DGA = { seen: -1, stable: 0, done: { dg: '', grade: '' } }; // done: タブごとに、最後に自動解析した「動画@位置」
// 自動解析の帯: 今の状態 (ON / OFF / タブ共有待ち) と、次に何をすればよいかを 1 か所に出す
// De-grade タブで共有がまだ無いときは、動画の上に開始ボタン (#capGate) を出す: 1 回のクリックで共有の許可を求め、許可されたら再生する
function dgAutoUI() {
  const on = $('#dgAuto').checked, cap = canRead(), dg = document.body.classList.contains('tab-dg'), vid = !!video;
  lockUI();
  // 手動のボタン (Analyze frame / + Frame / Clear) とサムネイル (Original / Neutral) は AUTO ANALYZE がオフのときだけ出す (オンなら結果は動画の上と Split で見える)。
  // 静止画 (Image…) を読んだあとは動画の上に絵が出ないので、オンでもサムネイルを出す
  $('.dgManual').hidden = $('.dgprev').hidden = on && !DG.fromImg; // 静止画のときは Clear で消せるように手動のボタンも出す
  const sup = capSupported(), gate = capLock() && !CAPG.closed, gateDg = gate && dg; // 共有が無いあいだは両方のタブで開始ボタンを出す
  if (!sup && !CAPG.err) CAPG.err = 'This browser cannot share a tab (use Chrome or Edge on a computer). Reference images and still images (Image…) still work.';
  const key = [on, cap, dg, vid, CAPG.closed, CAPG.err, gate, PIN.it].join('|'); if (DGA.ui === key) return; DGA.ui = key;
  $('#dgAutoBar').className = on ? (cap ? 'on' : 'wait') : 'off';
  $('#dgAutoState').textContent = on ? (cap ? 'ON' : 'ON — waiting for tab sharing') : 'OFF';
  $('#dgCapBtn').hidden = !on || cap || gateDg || !vid;
  $('#dgAutoMsg').textContent = !on ? 'Off: press “Analyze frame” to analyze the current frame.'
    : cap ? 'Pause the video: the paused frame is analyzed.'
    : !vid ? 'Load a video, then press Start on the video.'
    : gateDg ? 'Press Start on the video: it allows this tab to be read and starts playback.'
    : 'To read the video frame, the browser needs your permission to capture this tab (once per visit). Choose “This tab” in the dialog.';
  const g = $('#capGate'); g.hidden = !gate; g.classList.toggle('err', !!CAPG.err);
  $('#capErr').textContent = CAPG.err; $('#capErr').hidden = !CAPG.err; $('#capClose').hidden = !CAPG.err;
  $('#capGo').textContent = CAPG.err ? '▶ Try again — allow this tab & play' : '▶ Start — allow this tab & play'; $('#capGo').hidden = !sup;
}
$('#capGo').addEventListener('click', async () => {
  const ok = await startScopes(); // getDisplayMedia はこのクリックの中で呼ばれる
  if (!ok) return;
  if (pOK() && P().getPlayerState() !== 1) P().playVideo();
  const b = $(curTab() === 'dg' ? '#dgAutoBar' : '#grAutoBar'); b.classList.remove('flash'); void b.offsetWidth; b.classList.add('flash'); // 次にすること (一時停止) を目立たせる
});
$('#capClose').addEventListener('click', () => { CAPG.closed = true; dgAutoUI(); }); // 閉じたあとも処理は止まったまま。左の列の Allow tab sharing で許可できる
for (const n of document.querySelectorAll('.lockNote button')) n.addEventListener('click', () => $('#capGo').click());
setInterval(() => {
  dgAutoUI();
  const dg = document.body.classList.contains('tab-dg'); if (!dg) tabUI(); // Grade タブ: 逆グレードの状態の表示を追う
  // De-grade: AUTO ANALYZE がオンなら一時停止のたびに解析。Grade: De-grade first がオンなら、一時停止したフレームで推定し直す (同じきっかけ)
  if (!(dg ? $('#dgAuto').checked : grAuto()) || !pOK() || !canRead() || P().getPlayerState() !== 2 || performance.now() < (DGA.hold || 0) || !vidFits() || PIN.it || SEEK.drag) { DGA.seen = -1; return; } // hold: タブを切り替えた直後は、表示が落ち着くまで読まない
  const t = P().getCurrentTime();
  if (t !== DGA.seen) { DGA.seen = t; DGA.stable = 0; return; }
  const key = video.id + '@' + t, tk = dg ? 'dg' : 'grade';
  if (key === DGA.done[tk] || DG.busy || ++DGA.stable < 2) return;
  DGA.done[tk] = key; dg ? dgRun(false) : grRun();
}, 250);
/* 再生中の一言: 逆グレードの推定は一時停止したコマで行うので、再生中の絵は前に止めたコマの推定を別の場面に掛けたもの (正しくない)。
 * それを動画の下の余白に薄く出す (余白が狭ければ絵の下端に重ねる)。一時停止・参照画像の固定・Bypass・共有待ち (開始の案内が優先) では出さない。
 * De-grade タブ: AUTO ANALYZE がオンのとき。Grade タブ: DE-GRADE FIRST がオンのとき (グレードだけなら再生中も正しいので出さない) */
function playHintText() {
  if (!video || !pOK() || P().getPlayerState() !== 1 || PIN.it || bypass || capLock()) return '';
  if (liveNp()) return 'Live preview: the de-grade follows the video while it plays — pause to analyze and fix it for that frame'; // 再生中の追従 (live.js)
  if (curTab() === 'dg') return $('#dgAuto').checked ? 'Playing: the de-grade fits the last paused frame — pause to analyze this one' : '';
  if (!state.dgFirst) return '';
  return grSource() === 'dg' ? 'Playing: the de-grade fits the frame analyzed in ① Capture — pause to de-grade and grade this one'
    : 'Playing: the de-grade fits the last paused frame — pause to de-grade and grade this one';
}
function playHint() {
  const h = $('#playHint'); let t = playHintText(), warn = false;
  if (!t && video && !capLock()) { const e = dgEffect(curTab()); if (e && e.off.length) { t = `De-grade is not applied: ${e.off.map(o => o.why).join(' · ')}`; warn = true; } } // 全く効いていないとき (再生中の一言が優先)
  if (h.textContent !== t) h.textContent = t; h.classList.toggle('warn', warn);
  h.hidden = !t; if (!t) return;
  const v = $('#viewer').getBoundingClientRect(), s = stage.getBoundingClientRect(), gap = v.bottom - s.bottom, over = gap < 16;
  h.classList.toggle('over', over);
  h.style.top = (over ? s.bottom - v.top - 18 : s.bottom - v.top) + 'px'; h.style.lineHeight = (over ? 16 : Math.min(gap, 40)) + 'px';
}
setInterval(() => { playHint(); dgEffUI(); }, 250); // 知らせは描き直しを待たずに合わせる (Bypass・Apply to the video など、絵を描き直さない切り替えもある)
$('#dgCapBtn').addEventListener('click', () => startScopes()); // 共有の許可はユーザーの操作の中でしか求められない
/* ルック (素 → この映像の見た目) を UE のホイールの値に当てはめて Grade タブへ渡す。
 * 逆グレードは映像に掛けたままにするので、Grade タブの絵は「素の映像 + ホイール」= ほぼ元の見た目から始まる */
async function dgToGrade() {
  const nt = state.neutral, np = neutralEff(nt); if (!np) return toast('Analyze a frame first');
  if (DG.busy) return; DG.busy = true; const st = $('#dgStatus');
  try {
    await UEG.ready;
    const look = CL.cmcInverseFn(np), xs = [], ys = [], add = c => { const x = CL.cmcApply(np, c); xs.push(x); ys.push(look(x).slice ? look(x).slice() : [...look(x)]); };
    for (const f of DG.frames) { const n = f.px.length / 3, step = Math.max(1, Math.floor(n / Math.ceil(900 / DG.frames.length))); for (let i = (step >> 1); i < n; i += step) add([f.px[i * 3], f.px[i * 3 + 1], f.px[i * 3 + 2]]); }
    if (!DG.frames.length) { let s = 3; const rnd = () => (s = s * 16807 % 2147483647) / 2147483647; for (let i = 0; i < 700; i++) { const g = rnd(), k = 0.35 * rnd(); add([0, 1, 2].map(() => clamp01(g + (rnd() - 0.5) * k))); } }
    for (let i = 0; i <= 16; i++) { const x = [i / 16, i / 16, i / 16]; xs.push(x); ys.push([...look(x)]); }
    // 段階式 (LutFit.fitLut2): 少ない値から足し、効かない値は既定に戻す。コマの色を重く (extraW)、段を採るかはコマのずれで決める
    const T = c => [...look(c)], fit = await LutFit.fitLut2(T, { extra: xs, extraW: 10, focus: 'extra', sparseTol: 0.03, rel: 0.05, abs: 0.1, onProgress: (lv, it) => { st.textContent = `Fitting UE wheels (${lv}, step ${it + 1})…`; } });
    const mae = P => { const f = LutFit.gradeFn(P), o = [0, 0, 0]; let e = 0; xs.forEach((x, i) => { const y = f(x, o); for (let c = 0; c < 3; c++) e += Math.abs(y[c] - ys[i][c]); }); return e / (xs.length * 3) * 255; };
    const r = { P: fit.P, mae: mae(fit.P), mae0: mae(UEG.DEF()), label: fit.label };
    // Grade の設定は「送ったルックだけ」にする: ホイール・ホワイトバランス・範囲 = 当てはめた値、カーブ = 対角線、全体の強さ = 1.00 (裏の元の値も消す)。
    // 前のグレードに手が入っていたら、数秒の Undo で戻せるようにする (Keep に入れたものは消えない)
    const g = { ...gradeOf(DEF()), ue: r.P, tm: UEG.method() }, had = !gradeIsDef() && JSON.stringify(gradeOf(state)) !== JSON.stringify(g);
    const undo = had ? gradeUndoable(`Look sent: the previous grade (wheels, curves, amount) was replaced — fit error ${r.mae.toFixed(1)} / 255 · ${r.label}.`) : null;
    const src0 = video && !neutralForeign() ? { id: video.id, t: pOK() ? P().getCurrentTime() : null, f: DG.frames[DG.frames.length - 1] || null } : null;
    state.dgFirst = true; setGrade(g); TT.sent = ttGrade(); activeKeep = null; renderKeeps(); setTab('grade'); // Grade の絵 = 逆グレード → 当てはめたホイール = 元のルック
    if (src0 && video && video.id === src0.id) { // 同じ動画: ② の逆グレードも ① のこの値から始める (② で止めた次のコマから、そのコマで推定し直す)。同じコマを解析し直さない
      const { on, ...v } = JSON.parse(JSON.stringify(nt)); state.gnt = { ...v, vid: src0.id }; GRS.frame = src0.f; GRS.vid = src0.id; GRS.pv = '';
      if (src0.t != null) DGA.done.grade = src0.id + '@' + src0.t;
      update(); saveHash(); grUI();
    }
    DGS.sent = lookKey(); sendUI();
    if (undo) undo(); else toast(`Look sent to the wheels: ${r.label} · avg error ${r.mae.toFixed(1)} / 255 (the look itself changes colors by ${r.mae0.toFixed(1)})`);
    sentKeep(g, np, src0 && src0.f); // Send のたびに Keep に 1 件 (同じグレードがあれば足さずにそれを「最新」に)
  } catch (e) { console.error(e); toast('Could not fit the wheels'); } finally { DG.busy = false; dgSync(); }
}
$('#dgToGrade').addEventListener('click', dgToGrade);
$('#dgUE').addEventListener('click', async () => { await dgToGrade(); if (curTab() === 'grade') $('#ueCopy').click(); });
$('#dgSend').addEventListener('click', async () => { await dgToGrade(); if (curTab() === 'grade') usOpen('capture'); }); // UE values と同じ: 当てはめて ② に入れ、その値を送る
$('#dgAnalyze').addEventListener('click', () => dgRun(false));
$('#dgAdd').addEventListener('click', () => dgRun(true));
$('#dgImg').addEventListener('click', () => $('#dgFile').click());
$('#dgFile').addEventListener('change', async e => { // 動画の代わりに静止画 (スクリーンショットなど) から推定する
  const file = e.target.files[0]; e.target.value = ''; if (!file || DG.busy) return;
  DG.busy = true;
  try {
    const bmp = await createImageBitmap(file), c = document.createElement('canvas'); c.width = 448; c.height = Math.max(8, Math.round(448 * bmp.height / bmp.width));
    c.getContext('2d', { willReadFrequently: true }).drawImage(bmp, 0, 0, c.width, c.height);
    DG.frames = [dgMakeFrame(c)]; $('#dgStatus').textContent = 'Estimating…';
    await dgEstimate(); DG.fromImg = true; DGA.ui = ''; dgAutoUI();
  } catch (err) { console.error(err); $('#dgStatus').textContent = 'De-grade failed: ' + (err && err.message || err); toast('De-grade failed'); }
  finally { DG.busy = false; }
});
$('#dgClear').addEventListener('click', () => { DG.frames = []; state.neutral = null; DG.fromImg = false; dgSync(); dgAutoUI(); update(); });
$('#dgMethod').addEventListener('change', () => { if (DG.frames.length && !DG.busy) { DG.busy = true; dgEstimate().catch(e => { console.error(e); toast('De-grade failed'); $('#dgStatus').textContent = 'De-grade failed: ' + (e && e.message || e); }).finally(() => { DG.busy = false; }); } });
for (const [id, key] of [['dgTone', 'tone'], ['dgColor', 'color'], ['dgWbS', 'wbS'], ['dgWb', 'wb']]) {
  $('#' + id).addEventListener(id === 'dgWb' ? 'change' : 'input', e => {
    const nt = state.neutral; if (!nt) return dgSync();
    nt[key] = id === 'dgWb' ? e.target.value : +e.target.value;
    if (id !== 'dgWbS') dgWb(); // トーン / 色味を変えると残る色被せも変わるので測り直す
    if (id === 'dgWb' && !DG.frames.length) toast('White balance is measured at the next Analyze frame'); // 保存から戻した解析 (フレーム無し) では測り直せない: 選択は残し、次の解析で測る
    dgSync(); update();
  });
}
for (const [id, dir, fmt, name] of [['dgLutUE', 'look', 'ue', 'look'], ['dgLutCube', 'look', 'cube', 'look'], ['dgInvUE', 'inv', 'ue', 'degrade'], ['dgInvCube', 'inv', 'cube', 'degrade']]) {
  $('#' + id).addEventListener('click', async () => {
    const np = neutralEff(state.neutral); if (!np) return;
    try {
      await exportLUT(dir === 'look' ? CL.cmcInverseFn(np) : c => CL.cmcApply(np, c), name + (video ? '_' + vidTag() : ''), fmt);
      toast(dir === 'look' ? 'Look LUT exported (neutral → original look)' : 'De-grade LUT exported (original → neutral)');
    } catch (e) { console.error(e); toast('LUT export failed'); }
  });
}

/* ---------- 参照写真: 標準的な露出・ホワイトバランスの写真にルック LUT を掛けて、取り出したルックを見て確かめる ---------- */
const REFS = { items: null, raw: false, timer: 0, hover: null };
/* Grade タブ: 参照写真をクリックすると、動画の場所にその写真を固定して表示する。動画と同じ SVG フィルタ (ホイール・カーブ・エフェクト) が掛かる
 * 別の写真をクリック = 切り替え、固定した写真か同じサムネイルをダブルクリック / Esc = 動画に戻る。De-grade タブへ移ると外す */
function pinRef(it) {
  if (PIN.it === it) return;
  if (PIN.it) PIN.it.el.classList.remove('pinned');
  PIN.it = it; const im = $('#pinRef');
  stage.classList.toggle('pinned', !!it);
  stage.classList.toggle('pinvid', !!it && !!video); // 動画があれば、左上に小さく出しておく (どの動画のどのコマに戻るかが分かる)
  if (it) {
    it.el.classList.add('pinned'); im.src = it.full || it.im.src; im.hidden = false;
    pinCapSet();
    if (pOK() && P().getPlayerState() === 1) P().pauseVideo();
  } else { im.hidden = true; im.removeAttribute('src'); }
  pinPaint(); update();
}
/* 固定中の左上の小さい動画。YouTube を Element Capture で読める ① では、動画 (#vidWrap) を元の大きさのまま固定した画像の下に置き、読んだコマを #pinVidCv に写す
 * (#vidWrap を縮めると Element Capture の絵も 16% の 296x166 ほどになり、同じコマの推定がチップで平均 4.9/255 ずれた)。それ以外 (共有なし・ローカルの動画・②) は今まで通り #vidWrap を縮める */
const pinMirrorOn = () => !!PIN.it && !!video && !isLocal() && !!capStream && CAP.elemOK && curTab() === 'dg';
let pinMirrorAt = 0;
function pinMirror() {
  const on = pinMirrorOn(); if (stage.classList.contains('pinmirror') !== on) { stage.classList.toggle('pinmirror', on); pinMirrorAt = 0; }
  if (on && CAP.mode === 'elem' && CAP.frameAt > CAP.at && CAP.frameAt !== pinMirrorAt && capVideo && capVideo.videoWidth) {
    pinMirrorAt = CAP.frameAt; const c = $('#pinVidCv'), b = $('#pinVid').getBoundingClientRect(), w = Math.max(1, Math.round(b.width * devicePixelRatio)), h = Math.max(1, Math.round(b.height * devicePixelRatio));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const x = c.getContext('2d'), vw = capVideo.videoWidth, vh = capVideo.videoHeight, k = Math.min(w / vw, h / vh);
    x.fillStyle = '#000'; x.fillRect(0, 0, w, h); x.drawImage(capVideo, (w - vw * k) / 2, (h - vh * k) / 2, vw * k, vh * k);
  }
  requestAnimationFrame(pinMirror);
}
requestAnimationFrame(pinMirror);
// 固定中の案内 (動画の枠の上と下の余白に薄く 1 行)。余白が狭くて入らない側には出さない
function pinHints() {
  const hs = document.querySelectorAll('.pinHint'), v = $('#viewer').getBoundingClientRect(), s = stage.getBoundingClientRect();
  const band = [[0, s.top - v.top], [s.bottom - v.top, v.bottom - s.bottom]];
  hs.forEach((h, i) => { const [top, hgt] = band[i]; h.hidden = !PIN.it || hgt < 18; if (!h.hidden) { h.style.top = top + 'px'; h.style.lineHeight = hgt + 'px'; } });
}
new ResizeObserver(() => { if (PIN.it) pinHints(); }).observe($('#viewer'));
function pinCapSet() {
  const it = PIN.it; if (!it) return;
  const nolook = curTab() === 'dg' && !neutralEff(state.neutral);
  $('#pinCap').textContent = (it.el.title || '').replace(/^refs\//, '').replace(/\?.*$/, '') + (nolook ? ' — no look extracted yet: plain image' : ''); // 画像の名前だけ (戻り方は余白の薄い案内だけで伝える)
}
/* De-grade タブ: 固定した参照画像に取り出したルックを掛けた絵 (一覧のサムネイルと同じ処理) を、元の解像度で #pinCv に描く。
 * Grade タブは SVG フィルタ (今のグレード) を #pinRef に掛けるので使わない。ルックが無ければ素の画像だけ */
function pinPaint(L, maxW = 1600) {
  const cv = $('#pinCv'), it = PIN.it;
  if (!it || curTab() !== 'dg') { cv.hidden = true; return; }
  if (L === undefined) L = refsLut();
  pinCapSet(); if (!L) { cv.hidden = true; return; }
  const fi = refsFull(it); if (!(fi.complete && fi.naturalWidth)) { fi.addEventListener('load', () => { if (PIN.it === it) pinPaint(); }, { once: true }); }
  const w = Math.min(fi.naturalWidth || 1, maxW), h = Math.max(1, Math.round(w * fi.naturalHeight / fi.naturalWidth)); cv.width = w; cv.height = h;
  const x = cv.getContext('2d', { willReadFrequently: true }); x.drawImage(fi, 0, 0, w, h);
  x.putImageData(refsLutApply(x.getImageData(0, 0, w, h), L), 0, 0); cv.hidden = false;
}
// 固定中、絵 (固定した画像) の外の余白 (動画の列の黒い帯・画像の上下左右の余り) を押して離したら動画に戻る。
// 余白で押して余白で離したときだけ (Split のノブ・線などのドラッグの終わりが余白に落ちても戻らない)。絵の上のクリックは何もしない
{
  const viewer = $('#viewer'); let down = false;
  const margin = e => {
    if (!PIN.it) return false; const t = e.target, im = $('#pinRef');
    if (t === viewer) return true;
    if (t !== im && t !== stage) return false;
    const r = im.getBoundingClientRect(), k = Math.min(r.width / (im.naturalWidth || 1), r.height / (im.naturalHeight || 1)), w = (im.naturalWidth || 1) * k, h = (im.naturalHeight || 1) * k;
    const x0 = r.left + (r.width - w) / 2, y0 = r.top + (r.height - h) / 2;
    return e.clientX < x0 || e.clientX > x0 + w || e.clientY < y0 || e.clientY > y0 + h;
  };
  viewer.addEventListener('pointerdown', e => { down = e.button === 0 && margin(e); }, true);
  viewer.addEventListener('click', e => { const d = down; down = false; if (d && margin(e)) pinRef(null); });
}
$('#pinRef').addEventListener('dblclick', () => pinRef(null));
$('#pinVid').addEventListener('click', e => { e.stopPropagation(); pinRef(null); });
addEventListener('keydown', e => { if (e.key === 'Escape' && PIN.it) pinRef(null); });
// 1 枚ぶんのタイルを作る。id があれば自分で足した画像 (IndexedDB に保存、× で消せる)
// box: 同梱の写真は場面ごとに 1 行の枠 (照明条件の違う 4 枚を横に並べる) に入れる。full: 拡大・固定で使う元の解像度の画像 (src は一覧用の縮小版)
function refsAdd(src, name, id, first, box, full) {
  const im = new Image(), el = document.createElement('div'), host = box || $('#refs'); el.className = 'ref'; el.title = name;
  if (first) host.prepend(el); else host.append(el); // 読み込みの完了順ではなく、呼んだ順に並べる
  im.onerror = () => el.remove();
  im.onload = () => {
    const w = Math.min(im.naturalWidth, box ? Math.min(320, Math.max(96, Math.ceil((el.clientWidth || 80) * devicePixelRatio))) : 320), c = document.createElement('canvas'); // 一覧は軽い縮小版で描き、拡大表示のときだけ元の解像度で計算する
    c.width = w; c.height = Math.max(1, Math.round(w * im.naturalHeight / im.naturalWidth));
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0, c.width, c.height);
    el.append(c);
    const it = { c, x, el, id, im, full, src: x.getImageData(0, 0, c.width, c.height) };
    if (id != null) {
      const del = document.createElement('button'); del.textContent = '×'; del.title = 'Remove this image';
      del.addEventListener('click', ev => { ev.stopPropagation(); idb.refs.del(id).catch(e => console.warn('IndexedDB refs delete failed', e)); el.remove(); REFS.items = REFS.items.filter(q => q !== it); if (REFS.hover === it) refsZoom(null); if (PIN.it === it) pinRef(null); });
      el.append(del);
    }
    // 押している間だけ、拡大表示を無加工 (LUT なし) にする
    el.addEventListener('pointerdown', e => { if (e.target.tagName === 'BUTTON') return; REFS.downAt = performance.now(); if (REFS.hover !== it) refsZoom(it); REFS.hoverRaw = true; refsZoomPaint(); });
    // Grade タブ: 短いクリックで動画の場所に固定 (長押しは今までどおり「元の写真を見る」)。同じサムネイルのダブルクリックで動画に戻る
    // 両方のタブ: 短いクリックで動画の場所に固定、固定中のサムネイルをもう一度クリックで動画に戻る (長押しは今までどおり「元の写真を見る」)
    el.addEventListener('click', e => { if (e.target.tagName === 'BUTTON' || performance.now() - (REFS.downAt || 0) > 350) return; pinRef(PIN.it === it ? null : it); REFS.noZoom = it; refsZoom(null); }); // 固定した写真の上に拡大表示を重ねない (マウスが離れるまで)
    for (const ev of ['pointerup', 'pointercancel']) el.addEventListener(ev, () => { if (REFS.hoverRaw) { REFS.hoverRaw = false; refsZoomPaint(); } });
    el.addEventListener('pointerenter', () => refsZoom(it)); el.addEventListener('pointerleave', () => { REFS.noZoom = null; refsZoom(null); });
    REFS.items.push(it);
    refsPaint(it);
  };
  im.src = src;
}
function refsLoad() { // 起動時に読む。同梱の写真はすぐ並べ、自分で足した画像は IndexedDB から読めたら先頭に足す (DB が遅い・使えなくても同梱の写真は出る)
  if (REFS.items) return; REFS.items = [];
  for (const n of REF_SCENES) { // 1 行 = 1 場面の 4 枚 (何の光かは REF_LIGHTS のラベル)
    const box = document.createElement('div'); box.className = 'refq'; $('#refs').append(box);
    REF_LIGHTS[n].forEach((lb, i) => { const f = n + (i ? '_v' + i : ''); refsAdd('refs/thumbs/' + f + '.jpg' + VER, n + ' — ' + lb, undefined, false, box, 'refs/' + f + '.jpg' + VER); });
  }
  idb.refs.all().then(a => { for (const r of a.sort((p, q) => p.id - q.id)) if (r.blob) refsAdd(URL.createObjectURL(r.blob), r.name || 'image', r.id, true); }).catch(e => console.warn('IndexedDB refs read failed', e));
}
// 拡大・固定用の元の解像度の画像。一覧は縮小版なので、初めてマウスを載せたときに読み、読めたら拡大表示を描き直す
function refsFull(it) {
  if (!it.full) return it.im;
  if (!it.fullIm) { const f = new Image(); it.fullIm = f; f.onload = () => { if (REFS.hover === it) refsZoom(it, true); }; f.src = it.full; }
  return it.fullIm.complete && it.fullIm.naturalWidth ? it.fullIm : it.im;
}
// マウスを載せた写真を大きく見せる (右の列の左隣、動画の上に重ねる。操作は素通し)
function refsZoom(it, keepRaw) {
  if (it && REFS.noZoom === it) it = null;
  REFS.hover = it; if (!keepRaw) REFS.hoverRaw = false; const z = $('#refZoom'); z.hidden = !it; if (!it) { REFS.hoverSrc = null; return; }
  const zc = z.firstElementChild, a = $('#scopes').getBoundingClientRect(), r = it.el.getBoundingClientRect(), zx = zc.getContext('2d', { willReadFrequently: true }), fi = refsFull(it);
  zc.width = Math.min(fi.naturalWidth, 1280); zc.height = Math.max(1, Math.round(zc.width * fi.naturalHeight / fi.naturalWidth));
  zx.drawImage(fi, 0, 0, zc.width, zc.height); REFS.hoverSrc = zx.getImageData(0, 0, zc.width, zc.height);
  const side = a.left > 420, maxW = side ? Math.max(360, a.left - $('#viewCol').getBoundingClientRect().left - 16) : innerWidth - 16, /* 広い画面では動画の列に収め、左の操作パネルを隠さない */ w = Math.min(maxW, zc.width, (innerHeight - 48) * zc.width / zc.height), h = w * zc.height / zc.width + 24;
  z.style.width = w + 'px';
  z.style.left = (side ? a.left - w - 12 : (innerWidth - w) / 2) + 'px';
  z.style.top = Math.max(8, Math.min(innerHeight - h - 8, side ? r.top + r.height / 2 - h / 2 : r.top - h - 8)) + 'px';
  refsZoomPaint();
}
function refsLutApply(src, L) {
  const o = new ImageData(new Uint8ClampedArray(src.data), src.width, src.height), d = o.data, t = [0, 0, 0], N = L.N || 33; // N: 再生中の追従は 17 (live.js の liveRefs)
  for (let i = 0; i < d.length; i += 4) { CL.lutSample(L, N, [d[i] / 255, d[i + 1] / 255, d[i + 2] / 255], t); d[i] = t[0] * 255 + 0.5; d[i + 1] = t[1] * 255 + 0.5; d[i + 2] = t[2] * 255 + 0.5; }
  return o;
}
function refsZoomPaint(L = refsLut()) {
  if (!REFS.hoverSrc) return; const z = $('#refZoom'), raw = REFS.hoverRaw || !L;
  z.firstElementChild.getContext('2d').putImageData(raw ? REFS.hoverSrc : refsLutApply(REFS.hoverSrc, L), 0, 0);
  const gr = curTab() === 'grade';
  z.lastElementChild.textContent = REFS.hoverRaw ? `Original — release to show the ${gr ? 'grade' : 'look'}` : L ? `${gr ? 'Grade (wheels + curves)' : 'Look LUT'} applied — hold the mouse button to see the original` : gr ? 'Original — the grade is neutral' : 'Original — no look yet (analyze a frame first)';
  z.classList.toggle('raw', raw);
  refsOrig();
}
// ① De-grade で拡大表示が動画を隠している間、左上に動画の元の絵 (何も掛けていない今のコマ) を小さく出す。② Grade では出さない。
// 絵の元: ローカルの動画・画像は <video> を直接。YouTube は、再生中は追従が最後に読んだコマ (LIVE.frame)、止めているときは解析で読んだコマ (流れ図の Original と同じ)。
// まだ一度も読めていなければ出さない (黒い箱を出さない)
function refsOrig() {
  const o = $('#refZoom .orig'); let src = null, w = 0, h = 0;
  if (curTab() === 'dg' && video) {
    if (isLocal()) { if (LP.ok && lv.readyState >= 2 && lv.videoWidth) { src = lv; w = lv.videoWidth; h = lv.videoHeight; } }
    else {
      const lf = typeof LIVE !== 'undefined' && LIVE.frame && LIVE.vid === video.id ? LIVE.frame : null, df = DG.frames[DG.frames.length - 1], dt = df && df.thumb;
      const c = (pOK() && P().getPlayerState() === 1 ? lf || dt : dt || lf); if (c && c.width) { src = c; w = c.width; h = c.height; }
    }
  }
  o.hidden = !src; if (!src) return;
  const cv = o.firstElementChild, W = Math.round(Math.max(120, $('#refZoom').clientWidth * 0.22)); // 拡大表示の幅の 2 割ほど
  cv.width = W; cv.height = Math.max(1, Math.round(W * h / w)); cv.getContext('2d').drawImage(src, 0, 0, cv.width, cv.height);
}
$('#refAdd').addEventListener('click', () => $('#refFile').click());
// REFERENCES の欄に画像を落とすと参照画像に足す (動画の枠に落とした画像は、動画の代わりに開く)
$('#refsCol').addEventListener('dragover', e => { if (!dzFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; $('#refsCol').classList.add('drop'); });
$('#refsCol').addEventListener('dragleave', e => { if (!$('#refsCol').contains(e.relatedTarget)) $('#refsCol').classList.remove('drop'); });
$('#refsCol').addEventListener('drop', e => {
  if (!dzFiles(e)) return; e.preventDefault(); e.stopPropagation(); dzShow(false); $('#refsCol').classList.remove('drop');
  const imgs = [...e.dataTransfer.files].filter(isImgFile); if (imgs.length) refsAddFiles(imgs); else toast('Only images can be added to the references');
});
$('#refFile').addEventListener('change', e => { const files = [...e.target.files]; e.target.value = ''; refsAddFiles(files); });
async function refsAddFiles(files) { // 自分の画像を足す (選んだ・動画の枠に落とした)。長辺 1600 までに縮めた JPEG を IndexedDB に残す
  refsLoad(); let n = 0;
  for (const f of files) {
    try {
      const bmp = await createImageBitmap(f, { imageOrientation: 'from-image' }), k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k)); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9)), id = await idb.refs.put({ name: f.name, blob, added: Date.now() });
      refsAdd(URL.createObjectURL(blob), f.name, id, true); n++;
    } catch (err) { console.error(err); toast('Could not add ' + f.name); }
  }
  if (n) toast(n + ' image' + (n > 1 ? 's' : '') + ' added to the references (stored in this browser)');
}
const gradeNeutral = () => !ueReady || (UEG.isIdentity(ueEff()) && curvesId());
// 参照写真に掛ける LUT。De-grade タブ: 取り出したルック (素 → 元の見た目)。Grade タブ: 今のグレード (ホイール + カーブ)。どちらも素の写真に掛けて見る
function refsLut() {
  if (REFS.raw) return null;
  if (curTab() === 'grade') return gradeNeutral() ? null : CL.lutFromFn(gradeColorFn(), 33);
  if (typeof LIVE !== 'undefined' && LIVE.view === 'dg' && LIVE.refL) return LIVE.refL; // 再生中の追従: 仮の値のルック (live.js の liveRefs。止めると確定の値で描き直す)
  const np = neutralEff(state.neutral); return np ? CL.lutFromFn(CL.cmcInverseFn(np), 33) : null;
}
function refsPaint(it, L = refsLut()) { it.x.putImageData(L ? refsLutApply(it.src, L) : it.src, 0, 0); }
function refsDraw() { // スライダーを動かしている間は間引く
  if (!REFS.items) return;
  clearTimeout(REFS.timer); REFS.timer = setTimeout(() => { const L = refsLut(); for (const it of REFS.items) refsPaint(it, L); refsZoomPaint(L); pinPaint(L); }, curTab() === 'grade' ? 140 : 60);
}
{ const b = $('#refCmp'), set = v => { if (REFS.raw !== v) { REFS.raw = v; b.classList.toggle('on', v); refsDraw(); } };
  b.addEventListener('pointerdown', () => set(true)); for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, () => set(false)); }

/* ---------- タブ: Grade / De-grade。動画・再生位置・状態は共通で、パネルだけ切り替える ---------- */
// De-grade が既定のタブ。tab の無い古いリンクは、グレード (g) を持っていれば Grade として開く
function linkTab(p) { const t = p.get('tab'); return t === 'grade' || t === 'dg' ? t : p.has('g') ? 'grade' : 'dg'; }
// Grade タブの LUT の図と参照写真。グレードの値が変わったときだけ描き直す (render から呼ばれる)
const GS = { key: '' };
function gradeSide() {
  if (curTab() !== 'grade') return;
  const key = JSON.stringify([state.ue, state.curves, state.amt, ueReady, REFS.raw]); if (key === GS.key) return; GS.key = key;
  lutDraw($('#lutGrade'), gradeNeutral() ? null : gradeColorFn()); refsDraw();
}
/* タブのボタンの右端の色の丸: そのタブが持つグレーディングの色。① = 取り出したルック (#lutLook と同じ)、② = 今のグレード (#lutGrade と同じ)。
 * 丸の中は左 (暗) → 右 (明) のグラデーション。各明るさのグレーをその LUT に通した色かぶりを、LUT の図の背景と同じ計算 (lutCast、2.5 倍) で求め、
 * 図より明るいグレーに足す (小さくても色が分かるように)。ルックが無い / グレードが既定なら、ただのグレーのグラデーション。
 * 今いるタブは今までどおりオレンジの塗りで示す。sent = Send したときのグレード (比べて title に「Send から変えたか」を出す。保存はしない) */
// grad: 同じ作りのグラデーション (CSS)。orig = 無彩色、look = ① のルック、dg = 今の映像に掛けている逆グレードの変換 (#lutInv と同じ向き)、grade = 今のグレード。
// 流れの図 (SOURCE) と Split のラベルの丸もこれを使う
const TT = { key: '', timer: 0, sent: '', grad: {} }, ttGrade = () => JSON.stringify([state.ue, state.curves, state.amt, state.tm]), ttKey = () => { const nt = state.neutral; return JSON.stringify([state.dgAmt, nt && nt.p ? [nt.p, nt.tone, nt.color, nt.wb, nt.wbS, nt.wbGain] : 0, ttGrade(), ueReady, UEG.method(), TT.sent, vidNeutral(), curTab()]); };
function swGrad(fn) { // グレーの暗 → 明をその変換に通した色かぶり (LUT の図と同じ lutCast、2.5 倍) を、明るめのグレーに足した横のグラデーション
  const f = fn || (c => c), stops = [];
  for (let i = 0; i <= 6; i++) { const v = i / 6, c = lutSw(lutCast(f, v)[1], v).map(q => Math.round(clamp01(q) * 255)); stops.push(`rgb(${c.join(',')}) ${(v * 100).toFixed(0)}%`); }
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}
const lutSw = (d, v) => d.map(q => 0.1 + 0.55 * v + q); // 丸の地のグレー (図の背景 lutBg より明るい)
function tabTint() {
  const key = ttKey(); if (key === TT.key || TT.timer) return;
  TT.timer = setTimeout(() => { // ドラッグ中は間引く
    TT.timer = 0; const nt = state.neutral; TT.key = ttKey();
    const np = nt && nt.p ? neutralEff(nt) : null, fns = { dg: np ? CL.cmcInverseFn(np) : null, grade: gradeNeutral() ? null : gradeColorFn() };
    const vn = vidNeutral(); TT.grad = { orig: swGrad(null), look: swGrad(fns.dg), dg: swGrad(vn ? c => CL.cmcApply(vn, c) : null), grade: swGrad(fns.grade) };
    for (const [t, fn] of Object.entries(fns)) {
      const sw = $(`#tabs [data-tab=${t}] .tsw`); sw.style.background = t === 'dg' ? TT.grad.look : TT.grad.grade;
      sw.title = t === 'dg' ? (fn ? 'Look extracted in ① Capture' : 'No look extracted yet')
        : !fn ? 'No grade yet' : !TT.sent ? 'Current grade' : TT.sent === ttGrade() ? 'Current grade — same as the look sent from ①' : 'Current grade — changed since Send';
    }
    flowDraw(); update(); sendUI(); // 流れの図と Split のラベルの丸・Send のボタンの丸も同じ色に
  }, 120); // 待つ間に変わった値も、描くときに読むので取りこぼさない
}
function tabUI() {
  const t = curTab(), nt = state.neutral, has = !!(nt && nt.p);
  const ot = tabVid[t === 'dg' ? 'grade' : 'dg'], diff = !!(ot && video && ot.id !== video.id);
  $('#vidFor').textContent = (t === 'dg' ? 'Video for ① Capture' : 'Video for ② Adjust') + (diff ? ` (${t === 'dg' ? 'Adjust' : 'Capture'} has another)` : ' (same in both tabs)') + ':';
  $('#refsWhat').textContent = (t === 'dg' ? 'with the extracted look' : 'with your grade') + ' · click: show on the video · hover: enlarge · hold click: original';
  if (t === 'grade') grUI();
  sampDraw();
}
// Grade タブの「逆グレードしてからグレード」の状態: 何が掛かっているか / 次に何をすればよいか
/* SOURCE の流れの図: 今 Grade タブの映像に掛かっている段を、色の丸 (タブの丸と同じ作り) つきのチップを矢印でつないで示す。
 * 逆グレードがオン: Original → De-grade → Grade。推定待ちなら De-grade は破線・薄く。オフ / 固定した参照写真: Original → Grade。
 * De-grade のチップを押すと、Turn off / Turn on と同じ切り替え */
function flowDraw() {
  const el = $('#grFlow'); if (!el) return;
  const on = state.dgFirst && !PIN.it, has = !!shownNeutral(), /* 再生中の追従の仮の値も (推定待ちに見せない) */ G = { orig: '#777', grade: '#777', ...TT.grad }, aDg = splitADg();
  const chip = (cls, dot, name, tip, mark) => `<span class="chip ${cls}${mark ? ' cmp' : ''}" title="${tip}">${dot ? `<i class="ldot" style="background:${dot}"></i>` : ''}${name}${mark ? '<em>Split</em>' : ''}</span>`;
  const pickTip = has ? ' Click: compare the grade against this picture in Split.' : '';
  const parts = [chip('orig' + (has ? ' sel' : ''), G.orig, PIN.it ? 'Pinned image' : 'Original', (PIN.it ? 'The pinned reference image (neutral material).' : 'The video as it is.') + pickTip, !aDg)];
  if (on) parts.push(chip(has ? 'dg sel' : 'dg waiting', has ? G.dg : '', has ? 'De-grade' : 'De-grade (waiting)', has ? 'De-grade: removes the look of the video (same color as the de-grade LUT). The grade starts from this picture.' + pickTip + ' Turn off: the button above.' : 'De-grade: no estimate yet — the video is shown as it is until it is estimated.', split && aDg));
  else if (!PIN.it && video) parts.push(chip('dg off', '', 'De-grade off', 'De-grade first is off. Click: turn on'));
  parts.push(chip('', G.grade, 'Grade', 'The wheels, white balance and curves (the color in the ② Adjust tab)'));
  const h = parts.join('<b>→</b>'); if (el.innerHTML !== h) el.innerHTML = h;
}
$('#grFlow').addEventListener('click', e => { // Original / De-grade のチップ: Split の比較元を選ぶ (Split がオフならオンにする)。De-grade off のチップ: オンに戻す
  const c = e.target.closest('.chip'); if (!c) return;
  if (c.classList.contains('off')) return $('#grAutoBtn').click();
  if (!c.classList.contains('sel')) return;
  setSplitA(c.classList.contains('dg') ? 'dg' : 'orig'); flowDraw(); update();
});
function grUI() {
  const src = grSource(), on = state.dgFirst, cap = canRead(), g = state.gnt && video && state.gnt.vid === video.id ? state.gnt : null;
  const auto = on && !!video && !PIN.it; // 一時停止のたびに推定し直す状態
  $('#grAutoBar').className = !on ? 'off' : auto && !cap ? 'wait' : 'on';
  $('#grAutoState').textContent = on ? 'ON' : 'OFF';
  $('#grAutoBtn').textContent = on ? 'Turn off' : 'Turn on';
  $('#grCapBtn').hidden = !auto || cap || !$('#capGate').hidden;
  const M = { ml: 'ML model', stat: 'statistical', none: 'no estimator' };
  // 画面には要ることだけ (オン/オフ・Split の比較は流れ図、今のコマに合っているかは札、注意はあるときだけ)。詳しい説明は title
  const long = !video ? 'Load a video. Its de-grade is estimated automatically, then the wheels act on the neutral picture.'
    : !on ? 'Off: the video is graded as it is. Turn on to de-grade it first (estimated automatically each time you pause).'
    : PIN.it ? 'Pinned reference image: neutral material, so it is not de-graded.'
    : src === 'dg' ? 'De-grade: the look analyzed in ① Capture for now. ' + (cap ? 'Pausing here (frame step and the time slider too) estimates it for the paused frame.' : 'To estimate it for the paused frame here, allow tab sharing.')
    : src === 'gr' ? `De-grade: estimated here for this video (${M[g.method] || g.method}) on the paused frame. Pausing on another frame (frame step and the time slider too) estimates it again.` + (cap ? '' : ' To estimate again when you pause, allow tab sharing.')
    : cap ? 'Next: pause the video. The paused frame is analyzed automatically; until then the video is shown as it is.'
    : 'Press Start on the video (it asks to share this tab), then pause: the paused frame is analyzed automatically. Until then the video is shown as it is.';
  const short = !video ? 'Load a video: it is de-graded automatically.'
    : !on ? 'Off: graded as it is.'
    : PIN.it ? 'Pinned image: not de-graded (neutral material).'
    : GRS.msg ? GRS.msg
    : (GRS.err ? GRS.err + ' ' : '') + (src === 'dg' ? (cap ? '' : 'Allow tab sharing to estimate here.') : src === 'gr' ? (cap ? '' : 'Allow tab sharing to estimate again.')
      : cap ? 'Pause the video to estimate it.' : 'Press Start, then pause: the paused frame is estimated.');
  const e = $('#grSrc'); e.textContent = short; e.title = long; e.classList.toggle('warn', on && !!video && !PIN.it && !src);
  $('#grAutoBar').classList.toggle('pin', !!PIN.it); $('#grAutoBar').classList.toggle('novid', !video);
  $('#grRow').hidden = !auto; // サムネイルと札は、動画にデグレードを掛けているときだけ
  const fx = $('#grFix'); fx.hidden = !src; fx.textContent = src === 'gr' ? 'Fixed' : src === 'dg' ? '① Capture' : ''; fx.className = 'stTag fix'; fx.title = long; // 推定が無いときは流れ図の De-grade (waiting) と文で足りる
  flowDraw();
  grThumbs(on && !!video && !PIN.it, src);
}
// SOURCE の小さいサムネイル: 推定に使ったフレーム (Original) と、それを逆グレードした絵 (De-graded)。推定が替わったときだけ描き直す
function grThumbs(show, src) {
  const box = $('#grPrev'); box.hidden = !show; if (!show) return;
  if (typeof LIVE !== 'undefined' && LIVE.view === 'grade') return; // 再生中の追従が仮の値で描いている (live.js の liveViews。消えたら描き直す)
  if (!(src === 'dg' ? DG.frames[DG.frames.length - 1] : src === 'gr' && GRS.vid === video.id ? GRS.frame : null)) { box.hidden = true; GRS.pv = ''; return; } // 推定に使ったコマが無い (保存から戻した値など): 空の黒いサムネイルは出さない
  const f = src === 'dg' ? DG.frames[DG.frames.length - 1] : src === 'gr' && GRS.vid === video.id ? GRS.frame : null;
  const nt = src === 'dg' ? state.neutral : src === 'gr' ? state.gnt : null, np = f && nt ? neutralEff(nt) : null;
  const key = f ? (f.uid || (f.uid = Math.random())) + JSON.stringify(np) : ''; if (key === GRS.pv) return; GRS.pv = key;
  const bc = $('#grBefore'), ac = $('#grAfter'), bx = bc.getContext('2d'), ax = ac.getContext('2d'), W = bc.width, H = bc.height;
  bx.clearRect(0, 0, W, H); ax.clearRect(0, 0, W, H);
  $('#grPrevCap').textContent = !f ? (src === 'dg' ? 'The frame analyzed in ① Capture is shown after it is analyzed again there.' : src ? 'Pause the video: the frame used for the estimate is shown here.' : 'No estimate yet.') : f.part ? 'Analyzed: the sample area set in ① Capture.' : '';
  box.title = $('#grPrevCap').textContent; // 説明は title に (画面には小さいサムネイルだけ)
  if (!f || !np) return;
  const k = Math.min(W / f.thumb.width, H / f.thumb.height), tw = Math.max(1, Math.round(f.thumb.width * k)), th = Math.max(1, Math.round(f.thumb.height * k)), ox = (W - tw) >> 1, oy = (H - th) >> 1; // 縦横比のまま中央に
  bx.drawImage(f.thumb, ox, oy, tw, th);
  const im = bx.getImageData(ox, oy, tw, th), d = im.data;
  for (let i = 0; i < d.length; i += 4) { const c = CL.cmcApply(np, [d[i] / 255, d[i + 1] / 255, d[i + 2] / 255]); d[i] = c[0] * 255; d[i + 1] = c[1] * 255; d[i + 2] = c[2] * 255; }
  ax.putImageData(im, ox, oy);
}
$('#grAutoBtn').addEventListener('click', () => { state.dgFirst = !state.dgFirst; GRS.err = ''; DGA.ui = ''; DGA.done.grade = ''; grUI(); update(); }); // オンに戻したら、止まっているフレームを推定し直す
$('#grCapBtn').addEventListener('click', () => startScopes()); // 共有の許可はユーザーの操作の中でしか求められない
// 表示中のプレイヤー (iframe / <video>) が動画の枠いっぱいか。ずれている間 (小さい・作り途中) は自動推定で読まない
function vidFits() {
  const e = isLocal() ? lv : ytEls[slot]; if (!e) return false;
  const a = e.getBoundingClientRect(), b = stage.getBoundingClientRect();
  return Math.abs(a.left - b.left) < 2 && Math.abs(a.top - b.top) < 2 && Math.abs(a.width - b.width) < 2 && Math.abs(a.height - b.height) < 2;
}
function setTab(t) {
  if (!$('#resetAsk').hidden) $('#resetNo').click(); // Reset の確認を出したままタブを替えたら閉じる
  const dg = t === 'dg', old = curTab();
  if (old !== t && video) { const at = posNow(); video.start = at; if (tabVid[old] && tabVid[old].id === video.id) tabVid[old] = vref(video, at); } // 出ている動画がそのタブのものなら位置を覚える (開き直し待ちのタブに、もう一方の動画を書き込まない) // 戻ったときに同じ位置から。同じ動画ならプレイヤーは読み直さない (下)
  if (old !== t) { SPL[old] = splGet(); splSet(SPL[t]); } // Split はタブごと
  document.body.classList.toggle('tab-dg', dg);
  if (old !== t) pinRef(null); if (dg) wbClose(); // 固定した参照画像はタブを替えると外す (両方のタブ)
  DGA.ui = ''; GRS.err = ''; DGA.hold = performance.now() + 1500; // 自動解析の済み印 (DGA.done) はタブごとなので消さない: 行き来しただけで同じコマを解析し直さない
  for (const b of $('#tabs').querySelectorAll('button')) b.classList.toggle('on', b.dataset.tab === t);
  if (!tabVid[t] && video) tabVid[t] = vref(video, video.start || 0); // まだ動画を持っていないタブ (以前の保存など): 今出ている動画をこのタブの分として固定する
  const tv = tabVid[t]; if (tv && (!video || tv.id !== video.id)) loadVideo(tv, true); // このタブ用の動画が別にあれば切り替える
  lvResumeUI(); // このタブのファイルが開いていなければ「Reopen …」
  refsLoad(); GS.key = ''; refsDraw(); tabUI();
  update(); saveSession();
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b && b.dataset.tab) { setTab(b.dataset.tab); saveHash(); } });

/* ---------- init ---------- */
syncUI(); drawScopeIdle(); render(); refsLoad();
$('#idbNote .reload').addEventListener('click', () => location.reload()); $('#keepDb .reload').addEventListener('click', () => location.reload());
$('#idbNote .x').addEventListener('click', () => { $('#idbNote').hidden = true; });
(async () => {
  let s = null;
  try {
    s = await idb.get('session');
    const r = await idb.get('recent');
    if (Array.isArray(r)) recent = r.filter(q => q && /^[\w-]{11}$/.test(q.id) && !isReel(q.id)).slice(0, RECENT_MAX).map(q => ({ id: q.id, title: typeof q.title === 'string' ? q.title : '' }));
    idbReadOK = true;
  } catch (e) { console.warn('IndexedDB read failed', e); }
  renderRecent();
  if (s) {
    if (s.fps) $('#fps').value = s.fps;
    if (s.scopeMode) $('#scopeMode').value = s.scopeMode;
    dgAutoUI();
  }
  if (s && s.samp && typeof s.samp === 'object') for (const [k, r] of Object.entries(s.samp)) { // サンプル領域 (動画ごと)
    if (/^[\w-]{11}$/.test(k) && Array.isArray(r) && r.length === 4 && r.every(Number.isFinite)) { const x = clamp01(r[0]), y = clamp01(r[1]); SAMP.map[k] = [x, y, clamp(r[2], SAMP.min, 1 - x), clamp(r[3], SAMP.min, 1 - y)]; }
  }
  const p = new URLSearchParams(location.hash.slice(1));
  { const fl = (p.has('v') || p.has('g') || p.has('tab')) && !(s && s.hash === location.hash); document.body.classList.toggle('tab-dg', (fl ? linkTab(p) : s && s.tab ? s.tab : 'dg') === 'dg'); } // 動画を読む前にタブを決める
  // URL に動画/グレードがあり、それが前回自分で書いたものと違えば共有リンクとして優先。それ以外は IndexedDB から復元
  if ((p.has('v') || p.has('g')) && !(s && s.hash === location.hash)) loadHash(s && s.videos);
  else if (s) {
    applyState(s.state);
    { // タブごとの Split。古いデータ (1 組だけ) は両方のタブに同じ値として読む
      const one = { on: s.split, x: s.splitPos, y: s.splitY, a: s.splitAng }, t = s.splitTabs && typeof s.splitTabs === 'object' ? s.splitTabs : null;
      for (const k of ['dg', 'grade']) SPL[k] = splParse(t ? t[k] : one);
      splSet(SPL[curTab()]);
    }
    if (s.splitA === 'orig' || s.splitA === 'dg') splitA = s.splitA;
    setBig(!!s.big);
    for (const k of ['dg', 'grade']) { const q = s.videos && s.videos[k]; if (q && /^[\w-]{11}$/.test(q.id)) tabVid[k] = { id: q.id, start: Math.max(0, +q.start || 0) }; else if (q && q.local && typeof q.id === 'string' && q.id.startsWith('file:')) tabVid[k] = { id: q.id, start: Math.max(0, +q.start || 0), local: true, name: String(q.name || '') }; }
    if (tabVid[curTab()]) loadVideo(tabVid[curTab()]);
    else if (s.video && /^[\w-]{11}$/.test(s.video.id)) { const keep = { ...tabVid }; loadVideo({ id: s.video.id, start: Math.max(0, +s.video.start || 0) }); Object.assign(tabVid, keep); }
  }
  if (!video && !tabVid.dg && !tabVid.grade && REELS.length) loadVideo({ id: REELS[0].id, start: 0 }); // 何も読み込まれていない (初めて開いた): 参照用の 1 本目
  const fromLink = (p.has('v') || p.has('g') || p.has('tab')) && !(s && s.hash === location.hash);
  setTab(curTab());
  restored = true; saveSession(); hReset(); // Undo の履歴は開いたときから (前のセッションの分は持たない)
  localBoot();
})();
addEventListener('hashchange', () => { loadHash(); hReset(); }); // 共有リンクに替えた: 履歴はそこから
setInterval(saveSession, 5000); // 再生位置を定期保存
addEventListener('pagehide', () => saveSession(true));
$('#fps').addEventListener('change', () => saveSession());
$('#scopeMode').addEventListener('change', () => saveSession());
