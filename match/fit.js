// A の配色を B へ移す色変換を求める。学習済みモデルは使わない。入力は OKLab の画素の並び (L, a, b, L, a, b, …)。
// 1) 明るさ: 分位点どうしを対応させ、途中まで寄せる (傾きに上下限)
// 2) 色: 明るさの帯ごとに、B の色の広がりを A の色の広がりへ移す最小移動の線形写像 (Monge 写像)。
//    B の中で相対的に冷たい色は A の冷たい色へ、暖かい色は A の暖かい色へ行く。寒暖の順は入れ替わらない
export const P = [.005, .02, .05, .1, .2, .3, .4, .5, .6, .7, .8, .9, .95, .98, .995];
// obj: これより鮮やかな色は「物の色」とみて、だんだん軽く数える (赤い壁・芝生が全体に移るのを防ぐ)。skin: 肌の色を守る強さ
export const DEF = { tone: .7, color: .9, sep: 1.15, obj: .12, skin: 1, bw: .08 };
const CAP = .26, G = 65, NB = 33, clamp = (x, a, b) => x < a ? a : x > b ? b : x, sq = x => Math.sqrt(Math.max(0, x));
const R = Math.PI / 180, bump = (x, a, b, c, d) => { const u = x < b ? (x - a) / (b - a) : (d - x) / (d - c), t = clamp(u, 0, 1); return t * t * (3 - 2 * t); };
export function quant(px) { const n = px.length / 3, l = new Float32Array(n); for (let i = 0; i < n; i++) l[i] = px[i * 3]; l.sort(); return P.map(p => { const x = p * (n - 1), i = Math.min(n - 2, Math.floor(x)); return l[i] + (l[i + 1] - l[i]) * (x - i); }); }
/** 明るさの曲線 (0..1 を G 点)。傾きの上下限で、つぶれと段差を防ぐ */
export function toneCurve(qa, qb, amt, lo = .45, hi = 1.5) {
  const X = [], Y = []; for (let i = 0; i < P.length; i++) { const x = qb[i]; if (X.length && x - X[X.length - 1] < .004) continue; X.push(x); Y.push(x + CAP * Math.tanh((qa[i] - x) * amt / CAP)); }
  const at = x => { const n = X.length - 1; if (x <= X[0]) return Y[0] * (X[0] > 0 ? x / X[0] : 0) * .5 + Math.max(0, Y[0] - (X[0] - x)) * .5; if (x >= X[n]) return Y[n] + (x - X[n]) * Math.min(1, (1 - Y[n]) / Math.max(1e-3, 1 - X[n])); let i = 1; while (X[i] < x) i++; return Y[i - 1] + (Y[i] - Y[i - 1]) * (x - X[i - 1]) / (X[i] - X[i - 1]); };
  let c = Float64Array.from({ length: G }, (_, i) => at(i / (G - 1)));
  for (let k = 0; k < 3; k++) { const o = c.slice(); for (let i = 0; i < G; i++) { let s = 0, w = 0; for (let d = -5; d <= 5; d++) { const j = clamp(i + d, 0, G - 1), e = Math.exp(-d * d / 8), over = i + d - j; s += e * (o[j] + over * (j ? o[G - 1] - o[G - 2] : o[1] - o[0])); w += e; } c[i] = s / w; } }
  // 傾きを収める。B の真ん中の明るさを基準に、そこから両側へ積み直す
  const h = 1 / (G - 1), m = clamp(Math.round(qb[7] * (G - 1)), 1, G - 2), r = new Float64Array(G); r[m] = c[m]; for (let i = m + 1; i < G; i++) r[i] = r[i - 1] + clamp(c[i] - c[i - 1], lo * h, hi * h); for (let i = m - 1; i >= 0; i--) r[i] = r[i + 1] - clamp(c[i + 1] - c[i], lo * h, hi * h);
  return r.map(v => clamp(v, 0, 1));
}
const curve = (c, x) => { const t = clamp(x, 0, 1) * (G - 1), i = Math.min(G - 2, Math.floor(t)); return c[i] + (c[i + 1] - c[i]) * (t - i); };
/** 明るさの帯ごとの色の平均と広がり。少ない帯は、広い帯の値で補う */
/** 明るさを変えた分だけ彩度も動かす (明るくすると粉っぽく、暗くするとどぎつくなるのを防ぐ) */
const keep = (L, y) => clamp(((y + .05) / (L + .05)) ** .6, .7, 1.4);
/** 統計での重み。鮮やかな色・草木の緑・濃い赤は「物の色」なので軽くする */
const weight = (a, b, c0) => { const c = Math.hypot(a, b), h = Math.atan2(b, a) * 180 / Math.PI; return Math.exp(-c * c / (c0 * c0)) * (1 - .75 * bump(h, 95, 112, 145, 160) * bump(c, .03, .06, 9, 10)) * (1 - .75 * bump(h, -5, 12, 32, 42) * bump(c, .07, .12, 9, 10)); };
/** 明るさに対する彩度。暗い赤も「鮮やか」と数える */
const dense = (L, a, b, lo, hi) => { const t = clamp((Math.hypot(a, b) / (L + .1) - lo) / (hi - lo), 0, 1); return t * t * (3 - 2 * t); };
/** 鮮やかな色は、明るくする量を控える (濃い赤が鮭色になるのを防ぐ) */
const rise = (L, y, a, b) => y > L ? L + (y - L) * (1 - .65 * dense(L, a, b, .15, .3)) : y;
function bands(px, tone, c0, bw) {
  const H = new Float64Array(NB * 6), n = px.length / 3; for (let i = 0; i < n; i++) { const L0 = px[i * 3], L = tone ? rise(L0, curve(tone, L0), px[i * 3 + 1], px[i * 3 + 2]) : L0, g = tone ? keep(L0, L) : 1, a = px[i * 3 + 1] * g, b = px[i * 3 + 2] * g, k = clamp(Math.round(L * (NB - 1)), 0, NB - 1) * 6, w = (c0 > 1 ? 1 : weight(px[i * 3 + 1], px[i * 3 + 2], c0)) / n; H[k] += w; H[k + 1] += a * w; H[k + 2] += b * w; H[k + 3] += a * a * w; H[k + 4] += a * b * w; H[k + 5] += b * b * w; }
  const sm = (j, s) => { const o = new Float64Array(6); for (let k = 0; k < NB; k++) { const e = Math.exp(-(((k - j) / (NB - 1) / s) ** 2) / 2); for (let c = 0; c < 6; c++) o[c] += e * H[k * 6 + c]; } return o; }, out = [];
  for (let j = 0; j < NB; j++) { const f = sm(j, bw), w = sm(j, .16), z = sm(j, 1), o = f.map((v, c) => v + .02 * (w[c] + .01 * z[c]) / (w[0] + .01 * z[0])), s = o[0]; const ma = o[1] / s, mb = o[2] / s; out.push({ w: f[0], ma, mb, aa: o[3] / s - ma * ma, ab: o[4] / s - ma * mb, bb: o[5] / s - mb * mb }); }
  return out;
}
const root = (a, b, d) => { const s = sq(a * d - b * b), t = sq(a + d + 2 * s) || 1e-9; return [(a + s) / t, b / t, (d + s) / t]; }; // 2x2 対称行列の平方根
const inv = ([a, b, d]) => { const k = 1 / (a * d - b * b); return [d * k, -b * k, a * k]; };
const sand = ([p, q, r], [a, b, d]) => { const x = p * a + q * b, y = p * b + q * d, z = q * a + r * b, w = q * b + r * d; return [x * p + y * q, x * q + y * r, z * q + w * r]; }; // S M S
const eig = (a, b, d, f) => { const m = (a + d) / 2, e = sq(((a - d) / 2) ** 2 + b * b), l1 = f(m + e), l2 = f(m - e), th = Math.atan2(2 * b, a - d) / 2, c = Math.cos(th), s = Math.sin(th); return [l1 * c * c + l2 * s * s, (l1 - l2) * c * s, l1 * s * s + l2 * c * c]; };
/** A が白黒か 0..1 と、その色かぶり */
function grayOf(px) { const n = px.length / 3; let a = 0, b = 0, v = 0; for (let i = 0; i < n; i++) { a += px[i * 3 + 1] / n; b += px[i * 3 + 2] / n; } for (let i = 0; i < n; i++) v += ((px[i * 3 + 1] - a) ** 2 + (px[i * 3 + 2] - b) ** 2) / n; return [clamp((.0065 - sq(v)) / .002, 0, 1), a, b]; }
/** A 全体が 1 色の光で染まっているか 0..1 (青一色の夜など)。このときは物の色の割引も肌の保護もしない */
function oneTint(px) { const n = px.length / 3; let a = 0, b = 0, v = 0; for (let i = 0; i < n; i++) { a += px[i * 3 + 1] / n; b += px[i * 3 + 2] / n; } for (let i = 0; i < n; i++) v += ((px[i * 3 + 1] - a) ** 2 + (px[i * 3 + 2] - b) ** 2) / n; const t = clamp((Math.hypot(a, b) / (sq(v) + .004) - 2) / 1.5, 0, 1); return t * t * (3 - 2 * t); }
/** → { tone, bands } 。apply に渡す */
export function fit(pa, pb, opt = {}) {
  const o = { ...DEF, ...opt }, tone = toneCurve(quant(pa), quant(pb), o.tone), mono = oneTint(pa), c0 = mono > .5 ? 9 : o.obj, A = bands(pa, null, c0, o.bw), B = bands(pb, tone, o.obj, o.bw), E = 4e-5, m = [];
  for (let j = 0; j < NB; j++) {
    const a = A[j], b = B[j], cb = [b.aa + E, b.ab, b.bb + E], ca = [a.aa + E, a.ab, a.bb + E], r = root(...cb), ri = inv(r), S = eig(...sand(ri, root(...sand(r, ca))), v => clamp(v ** o.sep, .5, 1.9));
    const dx = a.ma - b.ma, dy = a.mb - b.mb, l = Math.hypot(dx, dy) + 1e-9, C = .055 + .3 * mono, k = C * Math.tanh(l / C) / l; // 全体のかぶりは上限つき
    m.push([b.ma + dx * k, b.mb + dy * k, b.ma, b.mb, ...S, ...inv(cb)]);
  }
  return { tone, m, color: o.color, skin: o.skin * (1 - mono), hold: 1 - mono, gray: grayOf(pa) };
}
/** 肌らしさ 0..1 (明るさ・色相・彩度だけで見る。木や砂も含まれるが、守っても害は小さい) */
export const skin = (L, a, b) => { const c = Math.hypot(a, b); return bump(Math.atan2(b, a) / R, -12, 18, 68, 90) * bump(c, .03, .058, .14, .2) * bump(L, .26, .44, .9, 1); };
/** 鮮やかな赤〜橙の物。途中で色相が割れてまだらになるのを防ぐため、肌と同じ範囲に収める */
const vivid = (L, a, b) => bump(Math.atan2(b, a) / R, -60, -25, 62, 85) * dense(L, a, b, .16, .24);
/** OKLab 1 点 → OKLab */
export function apply(F, L, a, b, o = [0, 0, 0]) {
  const y = rise(L, curve(F.tone, L), a, b), t = y * (NB - 1), i = Math.min(NB - 2, Math.floor(t)), u = t - i, M = F.m[i], N = F.m[i + 1], g = k => M[k] + (N[k] - M[k]) * u;
  const kp = keep(L, y); a *= kp; b *= kp; let x = a - g(2), z = b - g(3); const d = sq(x * x * g(7) + 2 * x * z * g(8) + z * z * g(9)), k = d > 2.5 ? 2.5 / d : 1; x *= k; z *= k; // B に無い鮮やかな色は、端の色と同じだけ動かす
  const da = g(0) + g(4) * x + g(5) * z - g(2) - x, db = g(1) + g(5) * x + g(6) * z - g(3) - z, f = F.color * Math.min(1, y / .06);
  let p = a + da * f, q = b + db * f; const s = Math.max(F.skin * skin(L, a / kp, b / kp), F.hold * vivid(L, a / kp, b / kp));
  if (s > 0) { // 肌は色相 ±14 度・彩度 0.65〜1.25 倍、鮮やかな赤は ±7 度・0.85 倍以上に収まる所まで、動きを縮める
    const h0 = Math.atan2(b, a), c0 = Math.hypot(a, b), v = vivid(L, a / kp, b / kp), hm = 14 - 7 * v, cm = .65 + .2 * v, ok = k => { const u_ = a + (p - a) * k, v_ = b + (q - b) * k, c = Math.hypot(u_, v_) / c0; return Math.abs(Math.atan2(v_ * Math.cos(h0) - u_ * Math.sin(h0), u_ * Math.cos(h0) + v_ * Math.sin(h0))) / R <= hm && c >= cm && c <= 1.25; };
    let lo = 1; if (!ok(1)) { let hi = 1; lo = 0; for (let i = 0; i < 14; i++) { const m = (lo + hi) / 2; ok(m) ? lo = m : hi = m; } } const k = 1 + (lo - 1) * s; p = a + (p - a) * k; q = b + (q - b) * k; }
  const [w, ga, gb] = F.gray; if (w) { const e = clamp(y * (1 - y) * 4, 0, 1); p += (ga * e - p) * w * Math.min(1, F.color * 1.2); q += (gb * e - q) * w * Math.min(1, F.color * 1.2); }
  o[0] = y; o[1] = p; o[2] = q; return o;
}
