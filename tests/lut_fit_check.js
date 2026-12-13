'use strict';
/* LUT → ホイールの値の当てはめ (lutfit.js) を、自分で作った LUT で確かめる。
 *   node tests/lut_fit_check.js
 * 1) 恒等の LUT は、どの値も動かさない (中立)。
 * 2) 往復: ホイールの値 P から UE .png (16^3) と .cube (33^3) を作って当てはめ直すと、元のグレードとの差が小さい (ΔE 平均 < 1.5)。
 * 3) 色相をねじる LUT (ホイールでは出せない) は fair / poor になり、理由 (traits.hueSd) が大きい */
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..');
global.window = global; global.self = global; global.document = { currentScript: null };
global.fetch = async u => { const b = fs.readFileSync(path.join(ROOT, String(u).split('?')[0])); return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; };
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'uegrade.js'), 'utf8'), { filename: 'uegrade.js' });
const CL = require('../colorlab.js'), LF = require('../lutfit.js');
let fails = 0; const ok = (cond, msg) => { console.log((cond ? 'ok  ' : 'FAIL') + ' ' + msg); if (!cond) fails++; };
const P = (f) => { const p = UEG.DEF(); f(p); return p; };
const GRADES = {
  warm: P(p => { p.g.gain = [1, 0.93, 0.82, 1.05]; p.g.sat = [1, 1, 1, 0.8]; }),
  contrast: P(p => { p.g.con = [1, 1, 1, 1.3]; p.g.gam = [1, 1, 1, 0.9]; p.g.off = [0, 0, 0, 0.01]; }),
  tealOrange: P(p => { p.s.gain = [0.85, 1, 1.1, 1]; p.h.gain = [1.08, 1, 0.85, 1]; p.g.sat = [1, 1, 1, 1.15]; }),
};
(async () => {
  await UEG.ready;
  { const t0 = Date.now(), f = await LF.fitLut(c => c.slice()); ok(f.used === 0 && f.dE.mean < 0.05 && UEG.isIdentity(f.P), `identity LUT → neutral wheels (used ${f.used}, ΔE ${f.dE.mean.toFixed(3)}, ${Date.now() - t0} ms)`); }
  for (const [nm, P0] of Object.entries(GRADES)) {
    const U = UEG.compile(P0), fn = c => U(c, [0, 0, 0]);
    for (const [fmt, N] of [['UE .png', 16], ['.cube', 33]]) {
      let L, n = N;
      if (N === 16) { const im = await CL.decodePng(await CL.lutToStripPng(CL.lutFromFn(fn, 16), 16)); ({ L, N: n } = CL.lutFromStrip(im.rgb, im.w, im.h)); }
      else ({ L, N: n } = CL.parseCube(CL.lutToCube(CL.lutFromFn(fn, 33), 33, 't')));
      const t0 = Date.now(), f = await LF.fitLut(c => CL.lutSample(L, n, c, [0, 0, 0])), s = LF.stats(LF.gradeFn(f.P), c => fn(c));
      ok(s.mean < 1.5 && f.grade === 'good', `${nm} via ${fmt}: back to the grade ΔE avg ${s.mean.toFixed(2)} max ${s.max.toFixed(1)}, ${f.used} values (${f.stage}), ${Date.now() - t0} ms`);
    }
  }
  { // 色相のねじれ: 色相を明るさによらず 40 度ずつ回す向きが、色相ごとに逆 (赤寄りは +、青寄りは −)
    const twist = c => { const l = (c[0] + c[1] + c[2]) / 3, a = [c[0] - l, c[1] - l, c[2] - l], k = c[0] > c[2] ? 0.7 : -0.7, cs = Math.cos(k), sn = Math.sin(k);
      const u = (a[0] - a[1]) / Math.SQRT2, v = (a[0] + a[1] - 2 * a[2]) / Math.sqrt(6), u2 = u * cs - v * sn, v2 = u * sn + v * cs;
      const r = u2 / Math.SQRT2 + v2 / Math.sqrt(6), g = -u2 / Math.SQRT2 + v2 / Math.sqrt(6), b = -2 * v2 / Math.sqrt(6); return [r + l, g + l, b + l].map(x => Math.min(1, Math.max(0, x))); };
    const f = await LF.fitLut(twist); ok(f.grade !== 'good' && f.traits.hueSd > 10, `hue twist LUT → ${f.grade} (ΔE ${f.dE.mean.toFixed(1)}), hue spread ${f.traits.hueSd.toFixed(0)}°`);
  }
  console.log(fails ? `${fails} FAILED` : 'all ok'); process.exit(fails ? 1 : 0);
})();
