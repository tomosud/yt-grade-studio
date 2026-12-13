'use strict';
/* ルックのカーブの「不自然な折れ」を測る (依存なし。抽選の中でも使える)。fn(rgb[3]) → rgb[3] (表示 sRGB 0..1)。
 * 自然 = なだらかに曲がるトゥ / ショルダー、端 (0 / 1) への張り付き、彩度による色成分の減り。
 * 不自然 = 中間での 平らな棚・角のある折れ・戻り・急な色相の回転。
 *  ・グレーのランプ (0..1): チャンネル別のトーンカーブとして、入力 0.1..0.9 かつ 出力 0.06..0.94 の所で 棚 / 角 / 戻り / 急さ を見る
 *  ・肌・空の青・暗い緑のランプ (黒 → その色): 明るさ L* だけで 棚 / 角 / 戻り を見る (成分の減りは彩度の働きなので見ない)
 *  ・グレーの出力の色かぶり (a*, b*) が明るさ 0.1 あたりに回る量 = swing */
(function (root) {
  const N = 128, H = 5, RAMPS = { gray: [1, 1, 1], skin: [0.95, 0.74, 0.62], sky: [0.55, 0.75, 1.0], green: [0.5, 0.72, 0.28] };
  const lin = v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  function lab(c) {
    const r = lin(Math.min(1, Math.max(0, c[0]))), g = lin(Math.min(1, Math.max(0, c[1]))), b = lin(Math.min(1, Math.max(0, c[2])));
    const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  }
  // 1 本の曲線 y[0..N] (入力 t = i/N、傾きは入力 1 あたり) の 棚 / 角 / 戻り / 急さ。use(i) が真の所だけ
  function curveStats(y, use, scale) {
    const s = []; for (let i = 0; i <= N; i++) { const a = Math.max(0, i - H), b = Math.min(N, i + H); s.push((y[b] - y[a]) / ((b - a) / N)); }
    const idx = []; for (let i = 0; i <= N; i++) if (use(i)) idx.push(i);
    const r = { shelf: 0, kink: 0, rev: 0, steep: 0, at: -1 }; if (idx.length < 8) return r;
    const med = idx.map(i => s[i]).sort((p, q) => p - q)[idx.length >> 1], fl = Math.max(0.05 * med, 0.02 * scale);
    let run = 0;
    for (const i of idx) {
      run = (use(i - 1) && s[i] < 0.3 * med) ? run + 1 : (s[i] < 0.3 * med ? 1 : 0); r.shelf = Math.max(r.shelf, run / N);
      if (i - H >= 0 && i + H <= N && use(i - H) && use(i + H)) { const k = Math.abs(Math.log(Math.max(s[i + H], fl) / Math.max(s[i - H], fl))); if (k > r.kink) { r.kink = k; r.at = i / N; } }
      if (s[i] < 0) r.rev = Math.max(r.rev, -s[i] / scale);
      r.steep = Math.max(r.steep, s[i] / scale);
    }
    return r;
  }
  // なめらかな曲線 (5 次の多項式、最小二乗) からの最大のずれ。v: [N+1][3] (Lab)、i0..i1 の範囲
  function bumpOf(v, i0, i1) {
    const D = 6, A = Array.from({ length: D }, () => new Array(D).fill(0)), B = Array.from({ length: 3 }, () => new Array(D).fill(0));
    const xs = []; for (let i = i0; i <= i1; i++) { const x = (i - i0) / (i1 - i0) * 2 - 1, p = [1]; for (let d = 1; d < D; d++) p.push(p[d - 1] * x); xs.push(p); for (let a = 0; a < D; a++) { for (let b = 0; b < D; b++) A[a][b] += p[a] * p[b]; for (let c = 0; c < 3; c++) B[c][a] += p[a] * v[i][c]; } }
    const solve = (M, y) => { const n = M.length, a = M.map((r, i) => [...r, y[i]]); for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r; [a[c], a[p]] = [a[p], a[c]]; for (let r = c + 1; r < n; r++) { const f = a[r][c] / a[c][c]; for (let k = c; k <= n; k++) a[r][k] -= f * a[c][k]; } } const x = new Array(n); for (let i = n - 1; i >= 0; i--) { let t = a[i][n]; for (let k = i + 1; k < n; k++) t -= a[i][k] * x[k]; x[i] = t / a[i][i]; } return x; };
    const co = B.map(y => solve(A.map(r => r.slice()), y)); let mx = 0, at = 0;
    xs.forEach((p, j) => { const e = Math.hypot(...[0, 1, 2].map(c => v[i0 + j][c] - co[c].reduce((t, k, d) => t + k * p[d], 0))); if (e > mx) { mx = e; at = (i0 + j) / N; } });
    return [mx, at];
  }
  function measure(fn) {
    const m = { bump: 0, bumpAt: '', shelf: 0, kink: 0, rev: 0, steep: 0, swing: 0, where: '' };
    // ルックが加えた変化 (出力 Lab − 入力 Lab) を、白への張り付きと黒の際を除いた範囲でなめらかな曲線に当て、最大のずれ (ΔE)
    const bumpRamp = (y, LL, base, name) => {
      const d = LL.map((q, i) => { const p = lab(base.map(v => v * i / N)); return [q[0] - p[0], q[1] - p[1], q[2] - p[2]]; });
      let i0 = Math.round(0.08 * N), i1 = Math.round(0.95 * N);
      while (i1 > i0 + 16 && Math.max(...y[i1]) > 0.985) i1--; while (i0 < i1 - 16 && LL[i0][0] < 4) i0++;
      if (i1 - i0 < 24) return; const [bm, ba] = bumpOf(d, i0, i1); if (bm > m.bump) { m.bump = bm; m.bumpAt = name + '@' + ba.toFixed(2); }
    };
    const upd = (r, name) => { for (const k of ['shelf', 'rev', 'steep']) m[k] = Math.max(m[k], r[k]); if (r.kink > m.kink) { m.kink = r.kink; m.where = `${name}@${r.at.toFixed(2)}`; } };
    for (const [name, base] of Object.entries(RAMPS)) {
      const y = []; for (let i = 0; i <= N; i++) y.push(Array.from(fn(base.map(v => v * i / N))));
      if (name === 'gray') {
        for (let c = 0; c < 3; c++) { const yc = y.map(q => q[c]); upd(curveStats(yc, i => i >= 0.1 * N && i <= 0.9 * N && yc[i] > 0.06 && yc[i] < 0.94, 1), 'gray.' + 'RGB'[c]); }
        const L = y.map(lab); bumpRamp(y, L, base, 'gray');
        for (let i = Math.round(0.1 * N) + H; i <= Math.round(0.9 * N) - H; i++) { const a = L[i - H], b = L[i + H]; m.swing = Math.max(m.swing, Math.hypot(b[1] - a[1], b[2] - a[2]) / (2 * H / N) / 10); }
      } else {
        const LL = y.map(lab), L = LL.map(q => q[0] / 100), mx = Math.max(...base); bumpRamp(y, LL, base, name);
        upd(curveStats(L, i => i / N * mx >= 0.1 && i / N * mx <= 0.9 && L[i] > 0.06 && L[i] < 0.94, 1), name + '.L');
      }
    }
    for (const k of ['bump', 'shelf', 'kink', 'rev', 'steep', 'swing']) m[k] = Math.round(m[k] * 1000) / 1000;
    return m;
  }
  function pass(m, thr) { return m.bump <= thr.bump && m.rev <= thr.rev && m.steep <= thr.steep; }
  const api = { measure, pass, RAMPS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.CurveCheck = api;
})(typeof self !== 'undefined' ? self : globalThis);
