'use strict';
/* ランダムなルックの抽選 (② Grade 用)。random_looks.json を読み込んだオブジェクトを渡す。
 *   const look = RandomLooks.sample(data, seed)        // seed: 整数 (同じ seed → 同じルック)。省略すると Math.random
 *   look.ue   … UE ホイールの値 (uegrade.js の DEF() と同じ形: { g, s, m, h, shMax, hiMin, hiMax, temp, tint })
 *   look.cluster / look.name … 選ばれた傾向 (英語の短い名前)
 * 手順: 傾向 (クラスタ) を重みで選ぶ → その中の実在のルックを 1 つ選ぶ → 近い 1〜2 個と混ぜる (主の重み 0.55〜0.85)。
 * 混ぜるのは同じクラスタの近いルックだけなので、特徴は残り、平均的な絵にはならない */
(function (root) {
  function rng(seed) { // mulberry32
    if (seed == null) return Math.random;
    let a = (seed >>> 0) || 1;
    return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  function pick(w, r) { let s = 0; const t = r() * w.reduce((a, b) => a + b, 0); for (let i = 0; i < w.length; i++) { s += w[i]; if (t < s) return i; } return w.length - 1; }
  function toUE(v, data) {
    const L = data.layout, sc = L.scale, P = { shMax: 0.09, hiMin: 0.5, hiMax: 1.0, temp: 6500, tint: 0 }; let o = 0;
    for (const r of L.ranges) { P[r] = {}; for (const k of L.rows) { P[r][k] = []; for (let c = 0; c < 4; c++) P[r][k].push(Math.round(((k === 'off' ? 0 : 1) + v[o++] / sc) * 1e4) / 1e4); } }
    return P;
  }
  // opt.check(ue) が false を返したら、同じ乱数の続きで引き直す (最大 opt.tries 回、既定 12)。全部落ちたら最後のものに rejected: true を付けて返す
  // ブラウザでの例: check: ue => { const f = UEG.compile(ue), o = [0, 0, 0]; return CurveCheck.pass(CurveCheck.measure(x => f(x, o)), data.check); }
  function sample(data, seed, opt = {}) {
    const r = typeof seed === 'function' ? seed : rng(seed);
    let last = null; const n = opt.check ? (opt.tries || 12) : 1;
    for (let t = 0; t < n; t++) { last = draw(data, r, opt); if (!opt.check || opt.check(last.ue)) return t ? { ...last, retries: t } : last; }
    return { ...last, rejected: true };
  }
  function draw(data, r, opt) {
    const C = data.clusters;
    const ci = opt.cluster != null ? C.findIndex(c => c.id === opt.cluster || c.name === opt.cluster) : pick(C.map(c => c.weight), r);
    const cl = C[ci], a = Math.floor(r() * cl.count), main = cl.first + a, nb = cl.neighbors[a].slice();
    const [lo, hi] = data.blend.main, w0 = lo + (hi - lo) * r(), k = r() < 0.5 ? 1 : 2, parts = [[main, w0]];
    const ws = Array.from({ length: k }, () => 0.3 + r()), sw = ws.reduce((x, y) => x + y, 0);
    for (let j = 0; j < k; j++) { const q = Math.floor(r() * nb.length); parts.push([nb.splice(q, 1)[0], (1 - w0) * ws[j] / sw]); }
    const n = data.presets[0].length, v = new Array(n).fill(0);
    for (const [i, w] of parts) for (let j = 0; j < n; j++) v[j] += w * data.presets[i][j];
    return { ue: toUE(v, data), cluster: cl.id, name: cl.name, parts: parts.map(([i, w]) => [i, Math.round(w * 1000) / 1000]) };
  }
  const api = { sample, rng, toUE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.RandomLooks = api;
})(typeof self !== 'undefined' ? self : globalThis);
