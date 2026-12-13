'use strict';
/* LutFit: LUT (表示 sRGB → 表示 sRGB) を、このツールのグレードの値 (UE のホイール。必要ならカーブ) に当てはめる。
 * 値は少ない方から段階的に足す: A = Global のホイール → B = + Shadows / Midtones / Highlights。
 * 各段の後で「既定に戻してもずれがほとんど増えない値」を既定に戻す (手で読んで直せる結果にする)。
 * ずれは ΔE (CIE76、sRGB D65 → Lab) で測る。DOM に触らない (ブラウザーでは window.LutFit、Node では require)。UEG (uegrade.js) を使う */
(function (root) {
  const UEG = () => root.UEG;
  const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
  // sRGB (0..1) → Lab
  function lab(c) {
    const l = c.map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const X = (0.4124 * l[0] + 0.3576 * l[1] + 0.1805 * l[2]) / 0.95047, Y = 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2], Z = (0.0193 * l[0] + 0.1192 * l[1] + 0.9505 * l[2]) / 1.08883;
    const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
    return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
  }
  const dE = (a, b) => { const p = lab(a), q = lab(b); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
  // 色の組: 当てはめ用 (格子 8^3 + グレーの周り 400 + グレーの階段) と、測る用 (格子 10^3 の中心 + グレーの周り 300。別の乱数)
  function samples(seed, grid, nGray, center) {
    const xs = []; let s = seed; const rnd = () => (s = s * 16807 % 2147483647) / 2147483647;
    for (let b = 0; b < grid; b++) for (let g = 0; g < grid; g++) for (let r = 0; r < grid; r++) xs.push(center ? [(r + 0.5) / grid, (g + 0.5) / grid, (b + 0.5) / grid] : [r / (grid - 1), g / (grid - 1), b / (grid - 1)]);
    for (let i = 0; i < nGray; i++) { const g = rnd(), k = 0.35 * rnd(); xs.push([0, 1, 2].map(() => clamp01(g + (rnd() - 0.5) * k))); }
    if (!center) for (let i = 0; i <= 16; i++) xs.push([i / 16, i / 16, i / 16]);
    return xs;
  }
  const FIT_X = samples(11, 8, 400, false), EVAL_X = samples(29, 10, 300, true);
  const CHROMA_W = FIT_X.map(x => { const l = lab(x); return 0.15 + 1 / (1 + (Math.hypot(l[1], l[2]) / 40) ** 2); });
  // ずれの要約: 平均・95% 点・最大 (ΔE)
  const NAT0 = EVAL_X.length - 300; // EVAL_X の後ろ 300 はグレーの周りの色 (ふつうの映像に多い色)
  function stats(f, T, X = EVAL_X) {
    const o = [0, 0, 0], e0 = X.map(x => dE(f(x, o), T(x))), e = e0.slice().sort((a, b) => a - b);
    const nat = X === EVAL_X ? e0.slice(NAT0).reduce((a, b) => a + b, 0) / (X.length - NAT0) : NaN;
    return { mean: e.reduce((a, b) => a + b, 0) / e.length, p95: e[Math.floor(e.length * 0.95)], max: e[e.length - 1], nat };
  }
  // app.js の spline と同じ (単調 3 次補間、Fritsch–Carlson)。カーブの点 [[x, y], …] → 関数
  function spline(pts) {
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
  // curves = { r, g, b: [[x, y], …] } (m は使わない) → グレードの関数 (ホイール → RGB のカーブ。app.js の gradeColorFn と同じ順)
  const gradeFn = (P, curves) => {
    const U = UEG().compile(P); if (!curves) return (x, o) => U(x, o);
    const f = ['r', 'g', 'b'].map(c => spline(curves[c]));
    return (x, o) => { U(x, o); for (let c = 0; c < 3; c++) o[c] = clamp01(f[c](clamp01(o[c]))); return o; };
  };
  /* RGB のカーブを最小二乗で当てはめる: ホイールの出力 u (チャンネル c) → 目標 t。K 点 (等間隔)、対角線へ弱く引く。
   * 点の y は 0..1 に収める。ほとんど対角線のカーブは対角線 (2 点) にする */
  function fitCurves(P, T, w = null, K = 7, lam = 1e-3) {
    const U = UEG().compile(P), o = [0, 0, 0], out = {};
    const us = FIT_X.map(x => U(x, o).slice()), ts = FIT_X.map(x => T(x));
    ['r', 'g', 'b'].forEach((ch, c) => {
      const A = Array.from({ length: K }, () => new Float64Array(K)), bv = new Float64Array(K);
      for (let i = 0; i < us.length; i++) {
        const f = clamp01(us[i][c]) * (K - 1), j = Math.min(f | 0, K - 2), a = f - j, t = ts[i][c], q = w ? w[i] : 1;
        A[j][j] += q * (1 - a) * (1 - a); A[j][j + 1] += q * (1 - a) * a; A[j + 1][j] += q * (1 - a) * a; A[j + 1][j + 1] += q * a * a; bv[j] += q * (1 - a) * t; bv[j + 1] += q * a * t;
      }
      const sw = w ? w.reduce((x, y) => x + y, 0) : us.length;
      for (let k = 0; k < K; k++) { A[k][k] += lam * sw; bv[k] += lam * sw * k / (K - 1); }
      const y = solve(A, bv).map(clamp01), pts = y.map((v, k) => [k / (K - 1), +v.toFixed(4)]);
      out[ch] = pts.every(p => Math.abs(p[1] - p[0]) < 0.004) ? [[0, 0], [1, 1]] : pts;
    });
    return out;
  }
  function solve(A, b) { // 小さい連立一次方程式 (ガウスの消去法)
    const n = b.length, M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]];
      for (let r = c + 1; r < n; r++) { const f = M[r][c] / (M[c][c] || 1e-12); for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j]; } }
    const x = new Array(n); for (let i = n - 1; i >= 0; i--) { let s = M[i][n]; for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j]; x[i] = s / (M[i][i] || 1e-12); } return x;
  }
  /* 値を減らす: 既定から動いた円盤 (範囲 × 段) を 1 つずつ既定に戻してみて、ずれ (ΔE の平均、当てはめ用の一部の色) の増えが tol 未満なら戻したままにする。
   * 動きの小さいものから試す。手で読んで直せる結果にするため (全部が少しずつ動いた値は直しにくい) */
  const SPARSE_X = FIT_X.filter((_, i) => i % 3 === 0);
  function sparsify(P, T, tol = 0.15, base = null) { // base: 戻す先 (省くと既定)
    const U = UEG(), D = base || U.DEF(), o = [0, 0, 0], ts = SPARSE_X.map(x => T(x));
    const err = Q => { const f = U.compile(Q); let s = 0; for (let i = 0; i < SPARSE_X.length; i++) s += dE(f(SPARSE_X[i], o), ts[i]); return s / SPARSE_X.length; };
    const Q = JSON.parse(JSON.stringify(P)); let e0 = err(Q);
    const cand = [];
    for (const r of U.RANGES) for (const k of U.ROWS) { const dev = Q[r][k].reduce((a, v, i) => a + Math.abs(v - D[r][k][i]), 0); if (dev > 1e-3) cand.push([dev, r, k]); }
    cand.sort((a, b) => a[0] - b[0]);
    for (const [, r, k] of cand) { const keep = Q[r][k]; Q[r][k] = D[r][k].slice(); const e = err(Q); if (e - e0 < tol) e0 = e; else Q[r][k] = keep; }
    return Q;
  }

  /* T: 目標の関数 (rgb → rgb)。返り値 { P, stage ('A' | 'B'), used (既定から動いた値の数), dE: {mean, p95, max}, stages: { A, B } } */
  async function fitLut(T, opt = {}) {
    const U = UEG(); await U.ready;
    const ys = FIT_X.map(x => T(x).slice());
    const res = {};
    // 重み: 彩度の低い色 (肌・空・グレーなど、ふつうの映像に多い色) を重くする。robust: 一度当てはめて、ホイールでは届かない色 (ずれの大きい色) を軽くしてやり直す
    const w = opt.weight === 'none' ? null : CHROMA_W; // 既定は彩度の重み
    const fitW = async (smh, ww) => U.fit(FIT_X, ys, { smh, iters: opt.iters || 14, onProgress: opt.onProgress, w: ww || undefined, P0: opt.P0 }); // opt.P0: 始めの値 (カーブ → ホイール: 今のホイール)
    const robust = async (smh, P0) => { if (opt.robust === false) return P0; const f = gradeFn(P0), o = [0, 0, 0], k = typeof opt.robust === 'number' ? opt.robust : 6;
      const ww = FIT_X.map((x, i) => (w ? w[i] : 1) / (1 + (dE(f(x, o), ys[i]) / k) ** 2)); return (await fitW(smh, ww)).P; };
    const sp = P => opt.sparse === false ? P : sparsify(P, T, opt.sparseTol ?? 0.15, opt.P0 || null);
    const PA = sp(await robust(false, (await fitW(false, w)).P));
    res.A = { P: PA, dE: stats(gradeFn(PA), T), used: usedCount(PA) };
    if (res.A.dE.mean > (opt.goodEnough ?? 1)) {
      const PB = sp(await robust(undefined, (await fitW(undefined, w)).P));
      res.B = { P: PB, dE: stats(gradeFn(PB), T), used: usedCount(PB) };
    }
    // 同じくらい合うなら値の少ない方: ずれ + 値 1 つあたり perValue (ΔE) で比べる
    const cost = q => q.dE.mean + (opt.perValue ?? 0.05) * q.used;
    const pick = res.B && cost(res.B) < cost(res.A) ? 'B' : 'A';
    if (opt.curves) { const f = gradeFn(res[pick].P), o = [0, 0, 0], ww = FIT_X.map((x, i) => (w ? w[i] : 1) / (1 + (dE(f(x, o), ys[i]) / 6) ** 2)), C = fitCurves(res[pick].P, T, ww); res.C = { P: res[pick].P, curves: C, dE: stats(gradeFn(res[pick].P, C), T) }; }
    return { P: res[pick].P, stage: pick, used: res[pick].used, dE: res[pick].dE, grade: grade(res[pick].dE), traits: traits(T), stages: res };
  }
  /* ---------- 段階式の当てはめ (v2) ----------
   * 値の名前 (uegrade.js の fitKeys と同じ): 'temp' 'tint' 'shMax' 'hiMin' 'hiMax'、ホイールは '範囲.行.成分' (成分 0..2 = R・G・B、3 = W)。
   * 段: 0 = White Balance + Global の W → 1 = + Global の RGB → 2 = + 範囲の境 + S/M/H の W → 3 = + S/M/H の RGB。
   * 次の段は、ずれ (ΔE 平均) が rel 以上かつ abs 以上減ったときだけ採る。そのあと値を減らす (RGB がほぼ同じなら W にまとめる・効かない値を既定に戻す・丸める) */
  const ROWS5 = ['sat', 'con', 'gam', 'gain', 'off'], KEYS_ALL = (() => { const k = ['temp', 'tint', 'shMax', 'hiMin', 'hiMax']; for (const r of ['g', 's', 'm', 'h']) for (const w of ROWS5) for (let c = 0; c < 4; c++) k.push(`${r}.${w}.${c}`); return k; })();
  const kGet = (P, k) => { const p = k.split('.'); return p.length === 1 ? P[k] : P[p[0]][p[1]][+p[2]]; };
  const kSet = (P, k, v) => { const p = k.split('.'); if (p.length === 1) P[k] = v; else P[p[0]][p[1]][+p[2]] = v; };
  const kTol = k => k === 'temp' ? 5 : k.includes('.off.') ? 5e-5 : 5e-4; // Offset は暗部で効くので細かく
  const moved = (P, D) => KEYS_ALL.filter(k => Math.abs(kGet(P, k) - kGet(D, k)) > kTol(k));
  const countValues = (P, D) => moved(D ? P : canon(P), D || UEG().DEF()).length; // 既定から動いた値の数 (R・G・B・W・Temp などを 1 つずつ)
  const STAGE_KEYS = [
    ['temp', 'tint', ...ROWS5.map(w => `g.${w}.3`)],
    ROWS5.flatMap(w => [0, 1, 2].map(c => `g.${w}.${c}`)),
    ['shMax', 'hiMin', 'hiMax', ...['s', 'm', 'h'].flatMap(r => ROWS5.map(w => `${r}.${w}.3`))],
    ['s', 'm', 'h'].flatMap(r => ROWS5.flatMap(w => [0, 1, 2].map(c => `${r}.${w}.${c}`))),
  ];
  /* ---------- 同じ変換のまま、動く値がいちばん少ない表し方に直す ----------
   * ① Contrast・Gamma・Gain は 1 チャンネルで y = A·x^B + O の (A, B) しか作らない (A = Gain·0.18^((1−C)/γ)、B = C/γ)。
   *    帯ごとの (A, B) を、Gamma = 1 (Contrast と Gain) / Contrast = 1 (Gamma と Gain) / Gain = 1 (Contrast と Gamma) / 今のまま のどれかで表す。
   * ② S/M/H を使うとき、効く値は Global × 帯 (Offset は Global + 帯)。チャンネルごとに Global を「3 帯に共通の値」か既定にして、帯は残りだけにする。
   * ③ 円盤ごとに R・G・B・W を、既定から動く値が少なくなるよう分ける (W = 既定 か R・G・B のどれか)。
   * 動く値の数がいちばん少ない表し方を採る (同じなら動きの小さい方)。変換は変わらない (近い値をそろえる分 tol だけ) */
  const LN18 = Math.log(0.18);
  function canon(P0, tol = 5e-4) {
    const U = UEG(), P = U.validate(JSON.parse(JSON.stringify(P0))), D = U.DEF(), R5 = ROWS5;
    const smh = !['s', 'm', 'h'].every(b => U.regIdentity(P[b])), bands = smh ? ['s', 'm', 'h'] : ['g'];
    // 帯ごとの効く値 e[b][row][i]
    const e = {}; for (const b of bands) { e[b] = {}; for (const k of R5) { const G = U.eff(P.g, k), B = smh ? U.eff(P[b], k) : null; e[b][k] = [0, 1, 2].map(i => k === 'off' ? G[i] + (B ? B[i] : 0) : G[i] * (B ? B[i] : 1)); } }
    const same = (a, b, k) => k === 'off' ? Math.abs(a - b) <= tol / 5 : Math.abs(Math.log(Math.max(a, 1e-6) / Math.max(b, 1e-6))) <= tol;
    const def = k => k === 'off' ? 0 : 1, dev = (a, b, k) => k === 'off' ? Math.abs(a - b) : Math.abs(Math.log(Math.max(a, 1e-6) / Math.max(b, 1e-6)));
    // ③: 3 つの値 → [R, G, B, W] と動く値の数
    const rgbw = (v, k) => {
      let best = null;
      for (const W of [def(k), ...v]) {
        const rgb = v.map(x => k === 'off' ? x - W : x / (W || 1e-9)), q = [...rgb, W];
        const n = (same(W, def(k), k) ? 0 : 1) + rgb.filter(x => !same(x, def(k), k)).length, m = q.reduce((a, x) => a + dev(x, def(k), k), 0);
        if (!best || n < best.n || (n === best.n && m < best.m - 1e-9)) best = { q, n, m };
      }
      return best;
    };
    let best = null;
    for (const mode of ['keep', 'gam1', 'con1', 'gain1']) {
      // ①: 帯・チャンネルごとに (C, γ, G) を選び直す
      const ee = {}; let okR = true;
      for (const b of bands) {
        ee[b] = { sat: e[b].sat, off: e[b].off, con: [], gam: [], gain: [] };
        for (let i = 0; i < 3; i++) {
          const C = e[b].con[i], g = e[b].gam[i], G = e[b].gain[i], Bx = C / g, A = G * Math.pow(0.18, (1 - C) / g);
          let c2 = C, g2 = g, G2 = G;
          if (mode === 'gam1') { g2 = 1; c2 = Bx; G2 = A / Math.pow(0.18, 1 - Bx); }
          else if (mode === 'con1') { c2 = 1; g2 = 1 / Bx; G2 = A; }
          else if (mode === 'gain1') { if (!(A > 0)) { okR = false; break; } const ig = Bx + Math.log(A) / LN18; if (!(ig > 0)) { okR = false; break; } g2 = 1 / ig; c2 = Bx * g2; G2 = 1; }
          for (const [k, v] of [['con', c2], ['gam', g2], ['gain', G2]]) { if (!(v >= 0.02 && v <= 8)) okR = false; ee[b][k].push(v); }
        }
      }
      if (!okR) continue;
      // ②: Global と帯に分ける
      const Q = U.DEF(); Q.temp = P.temp; Q.tint = P.tint; Q.shMax = P.shMax; Q.hiMin = P.hiMin; Q.hiMax = P.hiMax; let n = 0, m = 0;
      for (const k of R5) {
        const gv = [0, 0, 0], bv = {}; for (const b of bands) bv[b] = [0, 0, 0];
        for (let i = 0; i < 3; i++) {
          const vs = bands.map(b => ee[b][k][i]);
          if (!smh) { gv[i] = vs[0]; continue; }
          let bc = null;
          for (const g of [def(k), ...vs]) {
            const r = vs.map(v => k === 'off' ? v - g : v / g), c = (same(g, def(k), k) ? 0 : 1) + r.filter(x => !same(x, def(k), k)).length, mm = dev(g, def(k), k) + r.reduce((a, x) => a + dev(x, def(k), k), 0);
            if (!bc || c < bc.c || (c === bc.c && mm < bc.mm - 1e-9)) bc = { g, r, c, mm };
          }
          gv[i] = bc.g; bands.forEach((b, j) => { bv[b][i] = bc.r[j]; });
        }
        const rg = rgbw(gv, k); Q.g[k] = rg.q; n += rg.n; m += rg.m;
        if (smh) for (const b of bands) { const rb = rgbw(bv[b], k); Q[b][k] = rb.q; n += rb.n; m += rb.m; }
      }
      if (!best || n < best.n || (n === best.n && m < best.m - 1e-9)) best = { Q, n, m, mode };
    }
    const orig = moved(P, D).length; // 元の表し方の方が少なければそのまま
    if (orig < best.n || (orig === best.n && best.mode !== 'keep' && false)) best = { Q: P, n: orig, m: 0, mode: 'orig' };
    const Q = best.Q;
    if (!['s', 'm', 'h'].some(b => !U.regIdentity(Q[b]))) { Q.shMax = D.shMax; Q.hiMin = D.hiMin; Q.hiMax = D.hiMax; } // 帯を使わないなら境は効かない
    for (const k of KEYS_ALL) if (Math.abs(kGet(Q, k) - kGet(D, k)) <= kTol(k)) kSet(Q, k, kGet(D, k));
    Q._mode = best.mode; return Q;
  }
  const STAGE_NAME = ['WB + Global', 'Global RGB', 'Ranges', 'Ranges RGB'];
  // ラベル: 動いた値の種類 → 「WB + Global + Shadows (6 values)」
  function label(P, D) {
    const m = moved(P, D), has = re => m.some(k => re.test(k)), parts = [];
    if (has(/^(temp|tint)$/)) parts.push('WB'); if (has(/^g\./)) parts.push('Global');
    for (const [r, n] of [['s', 'Shadows'], ['m', 'Midtones'], ['h', 'Highlights']]) if (has(new RegExp('^' + r + '\\.'))) parts.push(n);
    if (has(/^(shMax|hiMin|hiMax)$/)) parts.push('Ranges');
    return m.length ? `${parts.join(' + ')} (${m.length} value${m.length > 1 ? 's' : ''})` : 'No change';
  }
  async function fitLut2(T, opt = {}) {
    const U = UEG(); await U.ready;
    // opt.extra: 足す色 (Send: 映像のコマの色)。色の立方体と同じ重さの合計になるよう、extraW (既定 1) 倍で重みを付ける
    const ex = opt.extra || [], X = ex.length ? FIT_X.concat(ex) : FIT_X, ys = X.map(x => T(x).slice()), D = opt.P0 ? U.validate(JSON.parse(JSON.stringify(opt.P0))) : U.DEF();
    const cw = opt.weight === 'none' ? FIT_X.map(() => 1) : CHROMA_W, cs = cw.reduce((a, b) => a + b, 0);
    const w0 = ex.length ? cw.concat(ex.map(() => cs / ex.length * (opt.extraW ?? 1))) : opt.weight === 'none' ? null : CHROMA_W, iters = opt.iters || 12, rel = opt.rel ?? 0.08, abs = opt.abs ?? 0.3, good = opt.goodEnough ?? 0.5;
    const ev = P => { const e = stats(gradeFn(P), T); if (ex.length) e.extra = stats(gradeFn(P), T, ex); return e; }; // extra: 足した色 (コマ) でのずれ
    const fitK = async (keys, P0, w) => (await U.fitKeys(X, ys, keys, { P0, w: w || undefined, iters, lamK: opt.lamK, scale: opt.scale, onProgress: opt.onProgress && (it => opt.onProgress(stName, it)) })).P; // onProgress(段の名前, 回)
    const robustW = P => { if (opt.robust === false) return w0; const f = gradeFn(P), o = [0, 0, 0], k = opt.robustK ?? 6; return X.map((x, i) => (w0 ? w0[i] : 1) / (1 + (dE(f(x, o), ys[i]) / k) ** 2)); };
    const fitStage = async (keys, P0) => { let P = await fitK(keys, P0, w0); if (opt.robust !== false) P = await fitK(keys, P, robustW(P)); return P; };
    const M = e => !e.extra ? e.mean : opt.focus === 'extra' ? e.extra.mean : (e.mean + e.extra.mean) / 2; // focus 'extra': コマの色だけで決める (Send) // 段を採るかの目安 (コマがあれば、コマと色の立方体の半々)
    let best = { P: D, dE: ev(D), stage: -1, keys: [] }; const tried = [];
    const t0 = Date.now(); let keys = [], stName = '';
    const fixed = new Set(opt.fixed || []); // 動かさない値 (カーブ → ホイール: White Balance と範囲の境は今のまま)
    if (opt.Pstart) best = { P: U.validate(JSON.parse(JSON.stringify(opt.Pstart))), dE: null, stage: 3, keys: [] }, best.dE = ev(best.P); // 当てはめ済みの値から値を減らすだけ (Send)
    for (let st = 0; st < (opt.Pstart ? 0 : STAGE_KEYS.length); st++) {
      if (M(best.dE) <= good) break;
      keys = [...keys, ...STAGE_KEYS[st].filter(k => !fixed.has(k))]; stName = STAGE_NAME[st];
      const P = await fitStage(keys, best.P), e = ev(P), gain = M(best.dE) - M(e);
      const ok = gain >= abs && gain >= rel * M(best.dE);
      tried.push({ stage: st, dE: e, ok, ms: Date.now() - t0 });
      if (ok) best = { P, dE: e, stage: st, keys: keys.slice() };
      else if (st >= 1 && opt.tryAll === false) break; // RGB や範囲で減らないなら、その先も減らないことが多い
    }
    const before = moved(best.P, D).length, Pfit = best.P;
    const P = opt.sparse === false ? best.P : await simplify(best.P, T, D, opt, fitK, w0, ex);
    const e = ev(P);
    return { P, stage: best.stage, stageName: best.stage < 0 ? 'None' : STAGE_NAME[best.stage], used: usedCount(P), values: moved(P, D).length, valuesBefore: before, label: label(P, D), dE: e, dEfit: best.dE, grade: grade(e), traits: traits(T), tried, Pfit, stages: {} };
  }
  /* 値を減らす: ① RGB がほぼ同じ円盤は W にまとめる ② 効かない値を既定に戻す (動きの小さいものから。ずれの増えが tol 未満なら戻す)
   * ③ 残った値だけで当てはめ直す ④ 丸める (Temp 10 K、ほかは 0.005 / 0.001) */
  /* 値を減らす: ① 動く値がいちばん少ない表し方に直す (canon。変換は変わらない) ② 値を 1 つずつ既定に戻してみる。
   * 戻した直後のずれの増えが tol 未満なら戻す。そうでなくても 5 倍未満なら、残りの値を当てはめ直してから比べる (重なった値は、ほかの値が引き受けられる)。
   * 削る順: 範囲の境 → 帯の色の差 → 帯の W → Global の色の差 → WB → Global の W (同じ組の中は動きの小さい順)
   * ③ 残った値だけで当てはめ直す ④ もう一度 ① → 丸める (Temp 10 K、Offset 0.0001、ほか 0.001) */
  const PRIO = k => /^(shMax|hiMin|hiMax)$/.test(k) ? 0 : /^[smh]\.\w+\.[012]$/.test(k) ? 1 : /^[smh]\./.test(k) ? 2 : /^g\.\w+\.[012]$/.test(k) ? 3 : /^(temp|tint)$/.test(k) ? 4 : 5;
  async function simplify(P0, T, D, opt, fitK, w0, ex = []) {
    const tol = opt.sparseTol ?? 0.1, o = [0, 0, 0], U = UEG(), useCanon = !opt.P0 && opt.canon !== false;
    const SX = ex.length && opt.focus === 'extra' ? ex.filter((_, i) => i % Math.max(1, Math.ceil(ex.length / 400)) === 0) : ex.length ? SPARSE_X.concat(ex.filter((_, i) => i % Math.max(1, Math.ceil(ex.length / SPARSE_X.length)) === 0)) : SPARSE_X, ts = SX.map(x => T(x));
    const err = Q => { const f = U.compile(Q); let s = 0; for (let i = 0; i < SX.length; i++) s += dE(f(SX[i], o), ts[i]); return s / SX.length; };
    const refitSub = async (keys, Q) => keys.length ? (await U.fitKeys(SX, ts, keys, { P0: Q, iters: opt.subIters || 5 })).P : Q;
    let Q = JSON.parse(JSON.stringify(P0)); if (useCanon) Q = canon(Q);
    let e0 = err(Q), refits = 0;
    const dev = k => Math.abs(kGet(Q, k) - kGet(D, k)) / (k === 'temp' ? 1000 : k === 'tint' ? 0.1 : k.length < 6 ? 0.1 : k.includes('.off.') ? 0.05 : 0.2);
    const cand = moved(Q, D).sort((a, b) => PRIO(a) - PRIO(b) || dev(a) - dev(b));
    let tk = Date.now();
    for (const k of cand) {
      if (Math.abs(kGet(Q, k) - kGet(D, k)) <= kTol(k)) continue;
      const keep = JSON.parse(JSON.stringify(Q)); kSet(Q, k, kGet(D, k)); let e = err(Q);
      if (e - e0 >= tol && e - e0 < 5 * tol && opt.refitDrop !== false && refits < (opt.maxRefits ?? 6)) { // 残りを当てはめ直して比べる
        refits++; const R = await refitSub(moved(Q, D), Q), e2 = err(R); if (e2 < e) { Q = R; e = e2; }
      }
      if (e - e0 < tol) e0 = Math.min(e0, e); else Q = keep;
      if (Date.now() - tk > 30) { await new Promise(r => setTimeout(r)); tk = Date.now(); } // 30 ms ごとに画面へ返す
    }
    const left = moved(Q, D);
    if (left.length && opt.refit !== false) { const R = await fitK(left, Q, w0); if (err(R) <= err(Q) + 1e-6) Q = R; } // ③
    if (useCanon) Q = canon(Q); // ④
    for (const k of moved(Q, D)) { const v = kGet(Q, k), st = k === 'temp' ? 10 : k.length < 6 ? 0.005 : k.includes('.off.') ? 1e-4 : 0.001; kSet(Q, k, Math.round(v / st) * st); }
    for (const k of KEYS_ALL) if (Math.abs(kGet(Q, k) - kGet(D, k)) <= kTol(k)) kSet(Q, k, kGet(D, k)); // 既定にぴったり
    delete Q._mode; return Q;
  }
  /* LUT の性質 (ホイールで表せない動き): 彩度の高い 12 色相 (グレー 0.5 の周り) を通し、出力の色相のずれ (度) と彩度の比を見る。
   * hueSd: 色相のずれの色相ごとのばらつき (色相をねじる LUT ほど大きい)。satSd: 彩度の比のばらつき (特定の色だけ彩度を変える LUT ほど大きい)。
   * ホイールは色相によらず同じ動き (彩度・RGB 別の明るさ) しかできないので、どちらも大きい LUT は合わない */
  function traits(T) {
    const hs = [], cs = [];
    for (let k = 0; k < 12; k++) {
      const h = k / 12 * 2 * Math.PI, x = [0, 1, 2].map(i => 0.5 + 0.35 * Math.cos(h - i * 2 * Math.PI / 3)), a = lab(x), b = lab(T(x));
      let d = Math.atan2(b[2], b[1]) - Math.atan2(a[2], a[1]); while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
      hs.push(d * 180 / Math.PI); cs.push(Math.hypot(b[1], b[2]) / Math.max(Math.hypot(a[1], a[2]), 1));
    }
    const sd = v => { const m = v.reduce((p, q) => p + q, 0) / v.length; return Math.sqrt(v.reduce((p, q) => p + (q - m) ** 2, 0) / v.length); };
    return { hueSd: sd(hs), satSd: sd(cs) };
  }
  // 合い具合の 3 段 (ΔE の平均、色の立方体全体): good ≤ 3 < fair ≤ 7 < poor
  const grade = d => d.mean <= 3 ? 'good' : d.mean <= 7 ? 'fair' : 'poor';
  // 既定から動いた値の数 (R/G/B/W の 4 つで 1 つと数える: 円盤 1 つ = 1)
  function usedCount(P) {
    const D = UEG().DEF(); let n = 0;
    for (const r of UEG().RANGES) for (const k of UEG().ROWS) if (P[r][k].some((v, i) => Math.abs(v - D[r][k][i]) > 1e-3)) n++;
    return n;
  }
  const api = { fitLut2, canon, label, moved, countValues, KEYS_ALL, lab, dE, stats, traits, grade, samples, FIT_X, EVAL_X, fitLut, usedCount, gradeFn, spline, fitCurves, sparsify };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.LutFit = api;
})(typeof self !== 'undefined' ? self : globalThis);
