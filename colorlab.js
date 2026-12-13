'use strict';
/* ColorLab: 画素から色変換を推定する計算と、LUT の読み書き。
 * DOM に触らない純粋な関数だけを置く (ブラウザでは window.ColorLab、Node では require で使う)。
 */
(function (root) {
  const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;

  /* ---------- 3D LUT ---------- */
  // LUT は Float32Array(N*N*N*3)。添字は ((b*N + g)*N + r)*3 (.cube と同じく r が最も速く回る)
  function lutFromFn(fn, N) {
    const L = new Float32Array(N * N * N * 3); let o = 0;
    for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) {
      const c = fn([r / (N - 1), g / (N - 1), b / (N - 1)]);
      L[o++] = c[0]; L[o++] = c[1]; L[o++] = c[2];
    }
    return L;
  }
  // 三線形補間。UE の UnwrappedTexture3DSample (256x16 を 16 枚のスライスとして読む) と同じ結果になる
  function lutSample(L, N, c, out = [0, 0, 0]) {
    const m = N - 1;
    const fr = clamp01(c[0]) * m, fg = clamp01(c[1]) * m, fb = clamp01(c[2]) * m;
    const r0 = Math.min(fr | 0, m - 1), g0 = Math.min(fg | 0, m - 1), b0 = Math.min(fb | 0, m - 1);
    const tr = fr - r0, tg = fg - g0, tb = fb - b0;
    const i = ((b0 * N + g0) * N + r0) * 3, dg = N * 3, db = N * N * 3;
    for (let k = 0; k < 3; k++) {
      const c00 = L[i + k] + (L[i + 3 + k] - L[i + k]) * tr, c10 = L[i + dg + k] + (L[i + dg + 3 + k] - L[i + dg + k]) * tr;
      const c01 = L[i + db + k] + (L[i + db + 3 + k] - L[i + db + k]) * tr, c11 = L[i + db + dg + k] + (L[i + db + dg + 3 + k] - L[i + db + dg + k]) * tr;
      const c0 = c00 + (c10 - c00) * tg, c1 = c01 + (c11 - c01) * tg;
      out[k] = c0 + (c1 - c0) * tb;
    }
    return out;
  }
  const lutFn = (L, N) => c => lutSample(L, N, c);

  /* ---------- PNG (16 bit RGB) ---------- */
  const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function pngChunk(type, data) {
    const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
    dv.setUint32(0, data.length); for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i); out.set(data, 8);
    let c = 0xFFFFFFFF; for (let i = 4; i < 8 + data.length; i++) c = CRC_T[(c ^ out[i]) & 255] ^ (c >>> 8);
    dv.setUint32(8 + data.length, (c ^ 0xFFFFFFFF) >>> 0); return out;
  }
  async function deflate(raw) {
    return new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  }
  /* Unreal Engine の Color Grading LUT: 横に N 枚のスライス (青)、各スライス内は x=赤, y=緑 (上の行が緑 0)。
   * UE のシェーダーは 16^3 固定 (PostProcessCombineLUTs.usf: UnwrappedTexture3DSample(..., 16, 1/16)) なので N=16 で使う */
  async function lutToStripPng(L, N) {
    const W = N * N, H = N, raw = new Uint8Array(H * (1 + W * 6)), dv = new DataView(raw.buffer);
    for (let g = 0; g < N; g++) {
      const row = g * (1 + W * 6); // 行頭 1 バイトはフィルタ種別 (0 = なし)
      for (let b = 0; b < N; b++) for (let r = 0; r < N; r++) {
        const i = ((b * N + g) * N + r) * 3, o = row + 1 + (b * N + r) * 6;
        for (let k = 0; k < 3; k++) dv.setUint16(o + k * 2, Math.round(clamp01(L[i + k]) * 65535)); // ビッグエンディアン
      }
    }
    const ihdr = new Uint8Array(13), hv = new DataView(ihdr.buffer);
    hv.setUint32(0, W); hv.setUint32(4, H); ihdr[8] = 16; ihdr[9] = 2; // 16 bit / RGB
    const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', await deflate(raw)), pngChunk('IEND', new Uint8Array(0))];
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  // Resolve / Premiere / OBS などで使える .cube (3D)
  function lutToCube(L, N, title = 'YT Grade Studio') {
    const rows = [`TITLE "${title.replace(/"/g, '')}"`, `LUT_3D_SIZE ${N}`, 'DOMAIN_MIN 0.0 0.0 0.0', 'DOMAIN_MAX 1.0 1.0 1.0', ''];
    for (let i = 0; i < L.length; i += 3) rows.push(`${clamp01(L[i]).toFixed(6)} ${clamp01(L[i + 1]).toFixed(6)} ${clamp01(L[i + 2]).toFixed(6)}`);
    return rows.join('\n') + '\n';
  }

  /* ---------- LUT の読み込み (Keep に取り込む) ----------
   * どれも { L, N, kind } を返す (L は上の並び = .cube と同じ r が最も速い、0..1 に切る)。読めない・壊れているときは Error (message は人向けの英語)。
   * 1D の LUT と範囲 (DOMAIN) が 0..1 でない 3D は、33^3 の 3D に作り直す */
  const LUT_IN_MAX = 129; // 読む 3D の大きさの上限 (129^3 = 2.1M 点)
  function lutFromRows(rows, N, order) { // order 'rgb': r が最も速い (.cube) / 'bgr': b が最も速い (.3dl)
    const L = new Float32Array(N * N * N * 3);
    for (let i = 0; i < N * N * N; i++) {
      let j = i; if (order === 'bgr') { const b = i % N, g = ((i / N) | 0) % N, r = (i / (N * N)) | 0; j = (b * N + g) * N + r; }
      for (let k = 0; k < 3; k++) L[j * 3 + k] = clamp01(rows[i * 3 + k]);
    }
    return L;
  }
  function parseCube(text) {
    let N3 = 0, N1 = 0, dmin = [0, 0, 0], dmax = [1, 1, 1]; const v = [];
    for (const raw of String(text).split(/\r?\n/)) {
      const t = raw.replace(/#.*/, '').trim(); if (!t) continue;
      const w = t.split(/\s+/), k = w[0].toUpperCase();
      if (k === 'TITLE') continue;
      if (k === 'LUT_3D_SIZE') { N3 = parseInt(w[1]); continue; }
      if (k === 'LUT_1D_SIZE') { N1 = parseInt(w[1]); continue; }
      if (k === 'DOMAIN_MIN') { dmin = w.slice(1, 4).map(Number); continue; }
      if (k === 'DOMAIN_MAX') { dmax = w.slice(1, 4).map(Number); continue; }
      if (k === 'LUT_1D_INPUT_RANGE' || k === 'LUT_3D_INPUT_RANGE') { const a = +w[1], b = +w[2]; dmin = [a, a, a]; dmax = [b, b, b]; continue; }
      if (/^[A-Z_]+$/.test(k)) continue; // 知らない見出し (LUT_IN_VIDEO_RANGE など) は飛ばす
      if (w.length !== 3) throw new Error('This .cube file is broken (a data line does not have 3 numbers)');
      for (const x of w) { const n = Number(x); if (!Number.isFinite(n)) throw new Error('This .cube file is broken (not a number: ' + x.slice(0, 20) + ')'); v.push(n); }
    }
    if (![...dmin, ...dmax].every(Number.isFinite) || dmin.some((a, i) => !(dmax[i] > a))) throw new Error('This .cube file has a broken DOMAIN_MIN / DOMAIN_MAX');
    const dom = c => [0, 1, 2].map(i => (c[i] - dmin[i]) / (dmax[i] - dmin[i])), plain = dmin.every(x => x === 0) && dmax.every(x => x === 1);
    if (N3) {
      if (!(N3 >= 2 && N3 <= LUT_IN_MAX)) throw new Error(`LUT_3D_SIZE ${N3} is not supported (2 to ${LUT_IN_MAX})`);
      if (v.length !== N3 ** 3 * 3) throw new Error(`This .cube file is cut off or broken: ${v.length / 3 | 0} of ${N3 ** 3} entries`);
      const L = lutFromRows(v, N3, 'rgb');
      // DOMAIN が 0..1 でないときは、入力 0..1 を DOMAIN へ写す形で 33^3 に作り直す (範囲の外は端の値)
      return plain ? { L, N: N3, kind: '3D .cube' } : { L: lutFromFn(c => lutSample(L, N3, dom(c)), 33), N: 33, kind: '3D .cube (domain)' };
    }
    if (N1) {
      if (!(N1 >= 2 && N1 <= 65536)) throw new Error(`LUT_1D_SIZE ${N1} is not supported`);
      if (v.length !== N1 * 3) throw new Error(`This .cube file is cut off or broken: ${v.length / 3 | 0} of ${N1} entries`);
      const at = (ch, x) => { const f = clamp01(x) * (N1 - 1), i = Math.min(f | 0, N1 - 2), t = f - i; return clamp01(v[i * 3 + ch] + (v[(i + 1) * 3 + ch] - v[i * 3 + ch]) * t); };
      return { L: lutFromFn(c => { const d = dom(c); return [at(0, d[0]), at(1, d[1]), at(2, d[2])]; }, 33), N: 33, kind: '1D .cube' };
    }
    throw new Error('This file has no LUT_3D_SIZE or LUT_1D_SIZE: not a .cube LUT');
  }
  // .3dl (Lustre / Nuke / Flame): 先頭に入力の刻み (0 64 … 1023) の行があってもよい。各行は整数 3 つ (10 / 12 / 16 bit)、b が最も速く回る
  function parse3dl(text) {
    const rows = []; let mesh = 0;
    for (const raw of String(text).split(/\r?\n/)) {
      const t = raw.replace(/#.*/, '').trim(); if (!t) continue;
      const w = t.split(/\s+/);
      if (/^[A-Za-z]/.test(w[0])) continue; // 3DMESH / Mesh などの見出し
      if (!w.every(x => /^-?\d+(\.\d+)?$/.test(x))) throw new Error('This .3dl file is broken (not a number)');
      if (w.length !== 3) { if (!rows.length && !mesh && w.length >= 2) { mesh = w.length; continue; } throw new Error('This .3dl file is broken (a data line does not have 3 numbers)'); }
      rows.push(+w[0], +w[1], +w[2]);
    }
    const n = rows.length / 3, N = mesh || Math.round(Math.cbrt(n));
    if (!(N >= 2 && N <= LUT_IN_MAX) || N ** 3 !== n) throw new Error(`This .3dl file is cut off or broken: ${n} entries${mesh ? ` for a ${mesh}-point mesh` : ''}`);
    const mx = rows.reduce((a, x) => x > a ? x : a, 0), depth = [1, 255, 1023, 4095, 65535].find(d => mx <= d) || mx; // 値の最大から出力のビット深度を決める
    return { L: lutFromRows(rows.map(x => x / depth), N, 'bgr'), N, kind: '.3dl' };
  }
  /* ---------- PNG を自前で読む (色の管理も 8bit への丸めもしない: 16bit の LUT をそのまま読むため)。インターレースは読まない ---------- */
  async function inflate(bytes) {
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  }
  async function decodePng(buf) {
    const b = new Uint8Array(buf), dv = new DataView(b.buffer, b.byteOffset, b.byteLength), sig = [137, 80, 78, 71, 13, 10, 26, 10];
    if (b.length < 33 || sig.some((x, i) => b[i] !== x)) throw new Error('Not a PNG file');
    let p = 8, w = 0, h = 0, bits = 0, ct = 0, il = 0, pal = null; const idat = [];
    while (p + 8 <= b.length) {
      const len = dv.getUint32(p), type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]), d = b.subarray(p + 8, p + 8 + len);
      if (p + 12 + len > b.length) throw new Error('This PNG file is cut off');
      if (type === 'IHDR') { w = dv.getUint32(p + 8); h = dv.getUint32(p + 12); bits = b[p + 16]; ct = b[p + 17]; il = b[p + 20]; }
      else if (type === 'PLTE') pal = d;
      else if (type === 'IDAT') idat.push(d);
      else if (type === 'IEND') break;
      p += 12 + len;
    }
    if (!w || !h || !idat.length) throw new Error('This PNG file is broken');
    if (il) throw new Error('Interlaced PNG');
    const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct]; if (!ch || ![1, 2, 4, 8, 16].includes(bits) || (bits < 8 && ct !== 0 && ct !== 3)) throw new Error('This PNG color format is not supported');
    if (w * h > 4096 * 4096) throw new Error('This image is too large');
    const all = new Uint8Array(idat.reduce((s, x) => s + x.length, 0)); { let o = 0; for (const x of idat) { all.set(x, o); o += x.length; } }
    let raw; try { raw = await inflate(all); } catch (e) { throw new Error('This PNG file is broken (the image data does not unpack)'); }
    const bpp = Math.max(1, ch * bits / 8), stride = Math.ceil(w * ch * bits / 8);
    if (raw.length < h * (stride + 1)) throw new Error('This PNG file is cut off');
    const cur = new Uint8Array(stride), prev = new Uint8Array(stride), out = new Float32Array(w * h * 3), mx = (1 << bits) - 1;
    for (let y = 0; y < h; y++) {
      const f = raw[y * (stride + 1)], s = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0, up = prev[i], c = i >= bpp ? prev[i - bpp] : 0; let v = s[i];
        if (f === 1) v += a; else if (f === 2) v += up; else if (f === 3) v += (a + up) >> 1;
        else if (f === 4) { const q = a + up - c, pa = Math.abs(q - a), pb = Math.abs(q - up), pc = Math.abs(q - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
        else if (f !== 0) throw new Error('This PNG file is broken (bad filter)');
        cur[i] = v;
      }
      const smp = i => bits === 16 ? (cur[i * 2] << 8 | cur[i * 2 + 1]) / 65535 : bits === 8 ? cur[i] / 255 : ((cur[(i * bits) >> 3] >> (8 - bits - ((i * bits) & 7))) & mx) / mx;
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 3;
        if (ct === 3) { const k = Math.round(smp(x) * mx) * 3; if (!pal || k + 2 >= pal.length) throw new Error('This PNG file is broken (palette)'); out[o] = pal[k] / 255; out[o + 1] = pal[k + 1] / 255; out[o + 2] = pal[k + 2] / 255; }
        else if (ch <= 2) out[o] = out[o + 1] = out[o + 2] = smp(x * ch);
        else for (let k = 0; k < 3; k++) out[o + k] = smp(x * ch + k);
      }
      prev.set(cur);
    }
    return { w, h, rgb: out, bits };
  }
  // Unreal Engine の LUT の絵 (N*N x N: 横に N 枚のスライス = 青、スライスの中は x = 赤、y = 緑 (上が 0))。256x16 (16^3) と 1024x32 (32^3) など
  const isStripSize = (w, h) => h >= 2 && h <= 64 && w === h * h;
  function lutFromStrip(rgb, w, h) {
    if (!isStripSize(w, h)) throw new Error(`A ${w}x${h} image is not a LUT (the Unreal Engine LUT is 256x16 or 1024x32)`);
    const N = h, L = new Float32Array(N * N * N * 3);
    for (let g = 0; g < N; g++) for (let b = 0; b < N; b++) for (let r = 0; r < N; r++) {
      const i = (g * w + b * N + r) * 3, o = ((b * N + g) * N + r) * 3; L[o] = rgb[i]; L[o + 1] = rgb[i + 1]; L[o + 2] = rgb[i + 2];
    }
    return { L, N, kind: `Unreal LUT ${w}x${h}` };
  }

  /* ---------- CMC: カーブ → 3x3 行列 + オフセット → カーブ ----------
   * 逆グレード (グレーディング済み → 素) をこの形で持つ。SVG フィルタ 3 段
   * (feComponentTransfer → feColorMatrix → feComponentTransfer) と同じ計算なので、映像にそのまま掛けられ、
   * 各段が逆にできるので「素 → 元のルック」も数式で求まる。
   * p = { c1: [R,G,B の等間隔ノット配列], m: [9], b: [3], c2: [同上] } */
  const ramp = K => Array.from({ length: K + 1 }, (_, i) => i / K);
  const cmcIdentity = (K = 16) => ({ c1: [ramp(K), ramp(K), ramp(K)], m: [1, 0, 0, 0, 1, 0, 0, 0, 1], b: [0, 0, 0], c2: [ramp(K), ramp(K), ramp(K)] });
  function pwl(k, x) { const n = k.length - 1, f = clamp01(x) * n, i = Math.min(f | 0, n - 1); return k[i] + (k[i + 1] - k[i]) * (f - i); }
  function cmcApply(p, c) {
    const a = [pwl(p.c1[0], c[0]), pwl(p.c1[1], c[1]), pwl(p.c1[2], c[2])], m = p.m, out = [0, 0, 0];
    for (let i = 0; i < 3; i++) out[i] = pwl(p.c2[i], clamp01(m[i * 3] * a[0] + m[i * 3 + 1] * a[1] + m[i * 3 + 2] * a[2] + p.b[i]));
    return out;
  }
  /* 折れ線の逆。両端のほぼ平らな区間 (傾き 0.05 未満) は「潰れた範囲」とみなして外す:
   * 例えば元のルックで黒が 0.1 に浮いていると、逆グレードは 0〜0.1 を 0 に潰す。その逆は 0 → 0.1 (平らな区間の内側の端) を返す */
  function pwlInv(k, y) {
    const n = k.length - 1, eps = 0.05 / n; let lo = 0, hi = n;
    while (lo < n && k[lo + 1] - k[lo] < eps) lo++;
    while (hi > lo && k[hi] - k[hi - 1] < eps) hi--;
    if (lo >= hi) return clamp01(y);
    if (y <= k[lo]) return lo / n;
    if (y >= k[hi]) return hi / n;
    for (let i = lo; i < hi; i++) if (y <= k[i + 1]) { const d = k[i + 1] - k[i]; return (i + (d > 1e-9 ? (y - k[i]) / d : 0)) / n; }
    return hi / n;
  }
  function inv3(m) {
    const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C;
    if (Math.abs(det) < 1e-6) return null;
    return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map(v => v / det);
  }
  function cmcInverseFn(p) { // 素 → 元のルック
    const mi = inv3(p.m) || [1, 0, 0, 0, 1, 0, 0, 0, 1];
    return c => {
      const z = [pwlInv(p.c2[0], c[0]) - p.b[0], pwlInv(p.c2[1], c[1]) - p.b[1], pwlInv(p.c2[2], c[2]) - p.b[2]], out = [0, 0, 0];
      for (let i = 0; i < 3; i++) out[i] = pwlInv(p.c1[i], clamp01(mi[i * 3] * z[0] + mi[i * 3 + 1] * z[1] + mi[i * 3 + 2] * z[2]));
      return out;
    };
  }
  function cmcBlend(p, s) { // 強さ s (0 = 何もしない, 1 = そのまま)。各パラメータを恒等に向けて線形に混ぜる
    if (s >= 1) return p;
    const id = cmcIdentity(p.c1[0].length - 1), mix = (a, b) => a.map((v, i) => b[i] + (v - b[i]) * s);
    return { c1: p.c1.map((k, i) => mix(k, id.c1[i])), m: mix(p.m, id.m), b: mix(p.b, id.b), c2: p.c2.map((k, i) => mix(k, id.c2[i])) };
  }
  function cmcMean(list) { // 複数フレームの推定をパラメータごとに平均する
    const n = list.length, avg = get => get(list[0]).map((_, i) => list.reduce((s, p) => s + get(p)[i], 0) / n);
    return { c1: [0, 1, 2].map(c => avg(p => p.c1[c])), m: avg(p => p.m), b: avg(p => p.b), c2: [0, 1, 2].map(c => avg(p => p.c2[c])) };
  }
  function cmcFromParams(v, K = 16) { // モデルの出力 [c1 3x(K+1), m 9, b 3, c2 3x(K+1)]
    const n = K + 1, a = Array.from(v), cut = (o, len) => a.slice(o, o + len);
    return { c1: [0, 1, 2].map(c => cut(c * n, n)), m: cut(3 * n, 9), b: cut(3 * n + 9, 3), c2: [0, 1, 2].map(c => cut(3 * n + 12 + c * n, n)) };
  }
  function cmcValidate(p) { // 外から来た値 (URL / JSON) を検査して作り直す。不正なら null
    const num = v => typeof v === 'number' && Number.isFinite(v);
    const curve = k => Array.isArray(k) && k.length >= 2 && k.length <= 65 && k.every(num);
    if (!p || typeof p !== 'object' || !Array.isArray(p.c1) || !Array.isArray(p.c2) || p.c1.length !== 3 || p.c2.length !== 3) return null;
    if (!p.c1.every(curve) || !p.c2.every(curve) || !Array.isArray(p.m) || p.m.length !== 9 || !p.m.every(num) || !Array.isArray(p.b) || p.b.length !== 3 || !p.b.every(num)) return null;
    const r4 = v => Math.round(v * 1e4) / 1e4;
    return { c1: p.c1.map(k => k.map(v => r4(clamp01(v)))), m: p.m.map(v => r4(Math.max(-4, Math.min(4, v)))), b: p.b.map(v => r4(Math.max(-2, Math.min(2, v)))), c2: p.c2.map(k => k.map(v => r4(clamp01(v)))) };
  }

  /* ---------- 逆グレードを トーン / 色味 / ホワイトバランス に分けて、強さを別々に決める ----------
   * 目的: 「素 → 元のルック」の LUT に何を入れるかを選べるようにする (色味だけ、トーンも含める、など)。
   * D = 色味 ∘ トーン と分ける。トーン T は「グレー (v,v,v) を D に通したときの輝度」で、RGB 共通のカーブ。
   * 色味 = D ∘ T^-1 (グレー軸の輝度を変えない残り)。どちらも CMC の形のままなので、強さを掛けて合成し直しても CMC で表せる:
   *   c1' = c1(色味) ∘ T'、 c2' = WB ∘ c2(色味)。WB は線形光でのチャンネル別ゲイン (出力側のカーブに畳み込む) */
  const LUMA = [0.2126, 0.7152, 0.0722];
  const s2l = v => v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  const l2s = v => v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  function pwlX(k, x) { // 端の傾きで外へ伸ばす (0..1 に切らない)
    const n = k.length - 1, f = x * n, i = Math.max(0, Math.min(n - 1, Math.floor(f))); return k[i] + (k[i + 1] - k[i]) * (f - i);
  }
  function pwlInvX(k, y) { // 単調な折れ線の逆。端が潰れていなければ外へ伸ばす
    const n = k.length - 1, eps = 0.05 / n; let lo = 0, hi = n;
    while (lo < n && k[lo + 1] - k[lo] < eps) lo++;
    while (hi > lo && k[hi] - k[hi - 1] < eps) hi--;
    if (lo >= hi) return y;
    if (y <= k[lo]) return lo > 0 ? lo / n : (y - k[0]) / (k[1] - k[0]) / n;
    if (y >= k[hi]) return hi < n ? hi / n : 1 + (y - k[n]) / (k[n] - k[n - 1]) / n;
    for (let i = lo; i < hi; i++) if (y <= k[i + 1]) { const d = k[i + 1] - k[i]; return (i + (d > 1e-9 ? (y - k[i]) / d : 0)) / n; }
    return hi / n;
  }
  function cmcTone(p) { // グレー軸の輝度の応答 (単調にしたもの)
    const K = p.c1[0].length - 1;
    const tone = ramp(K).map(v => { const c = cmcApply(p, [v, v, v]); return clamp01(LUMA[0] * c[0] + LUMA[1] * c[1] + LUMA[2] * c[2]); });
    for (let i = 1; i <= K; i++) tone[i] = Math.max(tone[i], tone[i - 1]);
    return tone;
  }
  /* o = { tone: 0..1, color: 0..1, wb: [gR,gG,gB] (線形光のゲイン) | null, wbS: 0..1 }。返すのは 33 ノットの CMC。
   * 入力側のカーブ: 色味 1 のとき c1(U(v))、U は T^-1 (トーン 0 = 色味だけ) と恒等 (トーン 1 = 元の D そのまま) の間。
   * 色味 0 のときは T そのもの (トーンだけ)。色味の強さでその 2 つを混ぜ、行列と出力カーブは恒等に寄せる */
  // 全体の強さ k (o.amt、0..1): トーン・色味・WB の強さそれぞれに k を掛ける (実効 = 全体 × 個別)。k = 0 で恒等、k = 1 で今までと同じ
  function cmcCompose(p, o = {}) {
    const ka = Math.max(0, Math.min(1, o.amt ?? 1));
    const st = clamp01(o.tone ?? 1) * ka, sc = clamp01(o.color ?? 1) * ka, sw = o.wb ? clamp01(o.wbS ?? 1) * ka : 0, K2 = 32;
    const T = cmcTone(p), C = cmcBlend({ c1: p.c1, m: p.m, b: p.b, c2: p.c2 }, sc);
    const g = sw > 0 ? o.wb.map(v => Math.pow(Math.max(0.25, Math.min(4, v)), sw)) : [1, 1, 1];
    const W = (c, v) => sw > 0 ? clamp01(l2s(s2l(clamp01(v)) * g[c])) : v;
    const c1 = p.c1.map(k => {
      const out = ramp(K2).map(v => {
        const t = v + (pwl(T, v) - v) * st, ti = pwlInvX(T, v), u = ti + (v - ti) * st;
        return clamp01(t + (clamp01(pwlX(k, u)) - t) * sc);
      });
      for (let i = 1; i <= K2; i++) out[i] = Math.max(out[i], out[i - 1]);
      return out;
    });
    return { c1, m: C.m.slice(), b: C.b.slice(), c2: C.c2.map((k, c) => ramp(K2).map(v => W(c, pwl(k, v)))) };
  }
  /* ホワイトバランスのゲインを画素から見積もる。px は sRGB 0..1 の [r,g,b,...]。輝度が変わらないように正規化して返す。
   * gray = Gray World (平均が無彩色)、shades = Shades of Gray (p=6、明るい所を重く見る)、white = 明るい側 5% の平均を白とみなす */
  function wbGains(px, method) {
    const n = px.length / 3, ill = [0, 0, 0]; let cnt = 0, thr = 0;
    if (method === 'white') {
      const ys = new Float32Array(n);
      for (let i = 0; i < n; i++) ys[i] = LUMA[0] * px[i * 3] + LUMA[1] * px[i * 3 + 1] + LUMA[2] * px[i * 3 + 2];
      thr = Float32Array.from(ys).sort()[Math.floor(n * 0.95)];
    }
    for (let i = 0; i < n; i++) {
      const r = px[i * 3], gg = px[i * 3 + 1], b = px[i * 3 + 2], mx = Math.max(r, gg, b);
      if (mx > 0.98 || mx < 0.02) continue; // 飛んだ画素と真っ黒は色の情報がない
      if (method === 'white' && LUMA[0] * r + LUMA[1] * gg + LUMA[2] * b < thr) continue;
      const L = [s2l(r), s2l(gg), s2l(b)];
      for (let c = 0; c < 3; c++) ill[c] += method === 'shades' ? Math.pow(L[c], 6) : L[c];
      cnt++;
    }
    if (cnt < 50) return [1, 1, 1];
    const e = ill.map(v => method === 'shades' ? Math.pow(v / cnt, 1 / 6) : v / cnt);
    if (Math.min(...e) < 1e-5) return [1, 1, 1];
    const y = LUMA[0] * e[0] + LUMA[1] * e[1] + LUMA[2] * e[2];
    return e.map(v => Math.max(0.25, Math.min(4, y / v)));
  }

  /* ---------- 統計による逆グレードの推定 (学習なし・予備) ----------
   * px: Float32Array [r,g,b, r,g,b, ...] (sRGB 0..1)。
   * 1. 輝度帯ごとに、彩度の低い画素の色かぶり (c - Y) を測って打ち消す (シャドウ/ハイライト別のティントに対応)
   * 2. 黒点・白点を分位点から求めて伸ばす (黒浮き・白の抑えに対応)
   * 3. 彩度の平均を自然画像の目安に寄せる */
  const STAT = { bins: 12, tint: 0.7, satTarget: 0.132, satPow: 0.5 }; // satTarget は Places365 の素の画像 300 枚の実測平均
  function estimateStat(px, opt = {}) {
    const o = Object.assign({}, STAT, opt), n = px.length / 3, B = o.bins, K = 16;
    const Y = new Float32Array(n), ch = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const r = px[i * 3], g = px[i * 3 + 1], b = px[i * 3 + 2];
      Y[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b; ch[i] = Math.max(r, g, b) - Math.min(r, g, b);
    }
    const quant = (arr, q) => { const s = Float32Array.from(arr).sort(); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : 0; };
    // 1. 輝度帯ごとの色かぶり
    const members = Array.from({ length: B }, () => []);
    for (let i = 0; i < n; i++) members[Math.min(B - 1, Math.floor(Y[i] * B))].push(i);
    const tint = Array.from({ length: B }, () => [0, 0, 0, 0]); // dR, dG, dB, 信頼度
    for (let k = 0; k < B; k++) {
      const m = members[k]; if (m.length < 40) continue;
      const th = Math.min(0.18, quant(m.map(i => ch[i]), 0.35)); let cnt = 0; const s = [0, 0, 0];
      for (const i of m) if (ch[i] <= th) { cnt++; for (let c = 0; c < 3; c++) s[c] += px[i * 3 + c] - Y[i]; }
      if (cnt >= 30) tint[k] = [s[0] / cnt, s[1] / cnt, s[2] / cnt, Math.min(1, cnt / 300)];
    }
    const sm = tint.map((t, k) => { // 隣の帯とならす。証拠のない帯は 0 に寄る
      const a = tint[Math.max(0, k - 1)], b = tint[Math.min(B - 1, k + 1)];
      return [0, 1, 2].map(c => (a[c] * a[3] + 2 * t[c] * t[3] + b[c] * b[3]) / 4);
    });
    const tintAt = (c, v) => { const f = clamp01(v) * B - 0.5, i = Math.max(0, Math.min(B - 2, Math.floor(f))), t = clamp01(f - i); return sm[i][c] + (sm[i + 1][c] - sm[i][c]) * t; };
    const untint = (c, v) => v - o.tint * tintAt(c, v);
    // 2. 黒点・白点 (色かぶりを取った後の輝度で)
    const Y2 = new Float32Array(n);
    for (let i = 0; i < n; i++) Y2[i] = 0.2126 * untint(0, px[i * 3]) + 0.7152 * untint(1, px[i * 3 + 1]) + 0.0722 * untint(2, px[i * 3 + 2]);
    const p0 = quant(Y2, 0.005), p1 = quant(Y2, 0.995);
    const bk = p0 > 0.03 ? p0 * 0.85 : 0, wh = p1 < 0.92 ? p1 + (1 - p1) * 0.35 : 1;
    const lev = v => (v - bk) / Math.max(wh - bk, 0.2);
    const c1 = [0, 1, 2].map(c => {
      const k = ramp(K).map(v => clamp01(lev(untint(c, v))));
      for (let i = 1; i <= K; i++) k[i] = Math.max(k[i], k[i - 1]); // 単調に
      return k;
    });
    // 3. 彩度
    let sum = 0;
    for (let i = 0; i < n; i++) { const r = pwl(c1[0], px[i * 3]), g = pwl(c1[1], px[i * 3 + 1]), b = pwl(c1[2], px[i * 3 + 2]); sum += Math.max(r, g, b) - Math.min(r, g, b); }
    const mean = sum / Math.max(n, 1);
    let s = mean > 0.01 ? Math.pow(o.satTarget / mean, o.satPow) : 1;
    s = Math.abs(Math.log(s)) < 0.12 ? 1 : Math.max(0.7, Math.min(1.8, s));
    const l = [0.2126, 0.7152, 0.0722], m = [];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) m.push((1 - s) * l[j] + (i === j ? s : 0));
    return { c1, m, b: [0, 0, 0], c2: [ramp(K), ramp(K), ramp(K)] };
  }

  const api = { clamp01, lutFromFn, lutSample, lutFn, lutToStripPng, lutToCube, parseCube, parse3dl, decodePng, isStripSize, lutFromStrip,
    cmcIdentity, pwl, pwlInv, cmcApply, cmcInverseFn, cmcBlend, cmcMean, cmcFromParams, cmcValidate, estimateStat, cmcTone, cmcCompose, wbGains };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ColorLab = api;
})(typeof self !== 'undefined' ? self : globalThis);
