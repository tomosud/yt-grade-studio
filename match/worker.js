'use strict';
/* UE のカラーホイールの当てはめ (画面を止めないよう、別の糸で動かす)。計算は ../uegrade.js と ../lutfit.js をそのまま使う。
 * fit: 仕上がりの LUT に、B の画素の色で合うホイールの値を探す。trim: 手で動かした分 (掛け算の値は比、ほかは差) を足す。
 * 返す物: P0 = 当てはめた値、P = 手で動かした分も入れた値、U = P だけで作った LUT、D = 手で動かした分が作る色の変化 (17^3。LUT にも足す) */
self.window = self; self.document = { currentScript: null };
const Q = self.location.search, f0 = self.fetch.bind(self); self.fetch = (u, o) => f0(new URL('../' + u + Q, self.location.href), o);
importScripts('../uegrade.js' + Q, '../colorlab.js' + Q, '../lutfit.js' + Q);
const lutOf = (P, N) => { const f = UEG.compile(P); return ColorLab.lutFromFn(c => f(c, [0, 0, 0]), N); };
function withTrim(P0, trim) {
  const P = JSON.parse(JSON.stringify(P0)), cl = (x, a, b) => Math.min(b, Math.max(a, x));
  for (const k in trim || {}) {
    const [r, row, i] = k.split('.'), v = trim[k];
    if (row) { const o = P[r][row]; o[+i] = cl(row === 'off' ? o[+i] + v : o[+i] * v, UEG.LO[row], UEG.HI[row]); } else P[k] += v;
  }
  return UEG.validate(P) || P;
}
const out = (m, P0, more = {}) => {
  const P = withTrim(P0, m.trim), U = Float32Array.from(lutOf(P, 33)); let D = null;
  if (m.trim && Object.keys(m.trim).length) { const a = lutOf(P, 17), b = lutOf(P0, 17); D = new Float32Array(a.length); for (let i = 0; i < D.length; i++) D[i] = a[i] - b[i]; }
  self.postMessage({ id: m.id, P0, P, U, D, ...more }, [U.buffer, ...(D ? [D.buffer] : [])]);
};
self.onmessage = async e => {
  const m = e.data;
  try {
    await UEG.setMethod(m.tm);
    if (m.type === 'trim') return out(m, m.P0);
    const t0 = performance.now(), T = c => ColorLab.lutSample(m.L, m.N, c, [0, 0, 0]), px = []; for (let i = 0; i < m.px.length; i += 3) px.push([m.px[i], m.px[i + 1], m.px[i + 2]]);
    const r = await LutFit.fitLut2(T, { /* 色全体と B の色の両方を見る。B の色だけで決めると、B に無い色が大きく外れ、同じ値を別の場面に使えない */ extra: px, extraW: 3, iters: 8, scale: 'log', maxRefits: 2, tryAll: false });
    out(m, r.P, { ms: performance.now() - t0, values: r.values });
  } catch (x) { self.postMessage({ id: m.id, error: x.message || String(x) }); }
};
