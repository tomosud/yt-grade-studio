'use strict';
/* 正解が分かっている当てはめの試験: このツールの値で作ったルックを LUT (.cube 33^3) にして当てはめ直し、
 * 動いた値が、作ったときの値の数に収まるか (余計に動いた値の数) と、ずれ (ΔE) を見る。値の少なさの物差し。
 *   node tests/lut_fit_known.js [--json out.json] [--tm aces2]
 * 作った値の数は「いちばん少ない表し方」で数える (lutfit.js の countValues)。自作の LUT だけを使う */
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..');
global.window = global; global.self = global; global.document = { currentScript: null };
global.fetch = async u => { const b = fs.readFileSync(path.join(ROOT, String(u).split('?')[0])); return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; };
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'uegrade.js'), 'utf8'), { filename: 'uegrade.js' });
const CL = require('../colorlab.js'), LF = require('../lutfit.js');
const P = f => { const p = UEG.DEF(); f(p); return p; };
const LOOKS = {
  'saturation only': P(p => { p.g.sat[3] = 0.7; }),
  'gain W only': P(p => { p.g.gain[3] = 1.15; }),
  'temperature only': P(p => { p.temp = 5200; }),
  'offset W only': P(p => { p.g.off[3] = 0.03; }),
  'contrast W only': P(p => { p.g.con[3] = 1.2; }),
  'gamma W only': P(p => { p.g.gam[3] = 0.85; }),
  'warm gain RGB': P(p => { p.g.gain = [1.08, 1, 0.9, 1]; }),
  'shadows blue': P(p => { p.s.gain = [0.9, 0.95, 1.15, 1]; }),
  'shadows / highlights split': P(p => { p.s.gain = [0.85, 1, 1.15, 1]; p.h.gain = [1.1, 1, 0.85, 1]; }),
  'shadows blue, wider shadows': P(p => { p.s.gain = [0.9, 0.95, 1.15, 1]; p.shMax = 0.2; }),
  'midtones contrast': P(p => { p.m.con[3] = 1.25; }),
  'warm + desaturate + contrast': P(p => { p.temp = 5600; p.g.sat[3] = 0.8; p.g.con[3] = 1.15; }),
};
(async () => {
  const tm = process.argv.includes('--tm') ? process.argv[process.argv.indexOf('--tm') + 1] : 'filmic'; // UE のトーンマップの方式 (filmic / aces2 / aces1)
  await UEG.setMethod(tm); if (UEG.method() !== tm) throw new Error('unknown tone mapper: ' + tm); if (tm !== 'filmic') console.log('tone mapper:', UEG.TM[tm].label);
  const rows = []; let extra = 0, worse = 0;
  for (const [name, P0] of Object.entries(LOOKS)) {
    const U = UEG.compile(P0), fn = c => U(c, [0, 0, 0]);
    const { L, N } = CL.parseCube(CL.lutToCube(CL.lutFromFn(fn, 33), 33, 't')), T = c => CL.lutSample(L, N, c, [0, 0, 0]);
    const t0 = Date.now(), f = await LF.fitLut2(T), truth = LF.countValues(P0), e = LF.stats(LF.gradeFn(f.P), fn);
    const r = { name, truth, values: f.values, extra: Math.max(0, f.values - truth), dE: +e.mean.toFixed(2), label: f.label, ms: Date.now() - t0 };
    rows.push(r); extra += r.extra; if (e.mean > 1) worse++;
    console.log(`${name.padEnd(30)} made ${String(truth).padStart(2)}  fitted ${String(f.values).padStart(2)}  extra ${String(r.extra).padStart(2)}  ΔE ${r.dE.toFixed(2)}  ${f.label}  ${r.ms} ms`);
  }
  console.log(`total extra values: ${extra} over ${rows.length} looks; looks with ΔE > 1: ${worse}`);
  const j = process.argv.indexOf('--json'); if (j > 0) fs.writeFileSync(process.argv[j + 1], JSON.stringify(rows, null, 1));
})();
