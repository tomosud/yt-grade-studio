// 逆グレーディングの評価。ブラウザと同じ colorlab.js の計算を Node で回す。
//   node tools/eval_degrade.js <work>/eval/cases [models/degrade.onnx の出力を並べた params.f32]
// 指標: 正解 (素) との平均絶対誤差 /255、「素 → 元のルック」LUT (UE と同じ 16^3) で元の絵に戻したときの誤差 /255
const fs = require('fs'), path = require('path');
const CL = require('../colorlab.js');
const dir = process.argv[2], paramsFile = process.argv[3];
const idx = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
const f32 = f => { const b = fs.readFileSync(f); return new Float32Array(b.buffer, b.byteOffset, b.length / 4); };
const ml = paramsFile ? f32(paramsFile) : null; // 1 件 114 個
const px = f => { const b = fs.readFileSync(f), o = new Float32Array(b.length); for (let i = 0; i < b.length; i++) o[i] = b[i] / 255; return o; };
const mae = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length * 255; };
const map = (fn, a) => { const o = new Float32Array(a.length); for (let i = 0; i < a.length; i += 3) { const c = fn([a[i], a[i + 1], a[i + 2]]); o[i] = c[0]; o[i + 1] = c[1]; o[i + 2] = c[2]; } return o; };
const sub = (a, step) => { const o = []; for (let i = 0; i < a.length; i += 3 * step) o.push(a[i], a[i + 1], a[i + 2]); return Float32Array.from(o); };

const methods = { none: () => CL.cmcIdentity(), stat: g => CL.estimateStat(sub(g, 4), JSON.parse(process.env.STAT || '{}')) };
if (ml) methods.ml = (g, n) => CL.cmcFromParams(ml.subarray(n * 114, n * 114 + 114));
const acc = {}; let chroma = 0;
idx.forEach((c, n) => {
  const g = px(path.join(dir, c.id + '_graded.rgb')), t = px(path.join(dir, c.id + '_neutral.rgb'));
  for (let i = 0; i < t.length; i += 3) chroma += (Math.max(t[i], t[i + 1], t[i + 2]) - Math.min(t[i], t[i + 1], t[i + 2])) / (t.length / 3) / idx.length;
  for (const [name, est] of Object.entries(methods)) {
    const p = est(g, n), neutral = map(v => CL.cmcApply(p, v), g);
    const look = CL.lutFromFn(CL.cmcInverseFn(p), 16);           // 素 → 元のルック (UE 用 16^3)
    const back = map(v => CL.lutSample(look, 16, v, [0, 0, 0]), neutral);
    for (const k of ['ALL', c.kind]) {
      const a = (acc[name] ??= {})[k] ??= { n: 0, err: 0, rt: 0, better: 0 };
      a.n++; a.err += mae(neutral, t); a.rt += mae(back, g); a.better += mae(neutral, t) < mae(g, t) ? 1 : 0;
    }
  }
});
console.log('mean chroma (max-min) of the neutral images:', chroma.toFixed(4));
const kinds = Object.keys(acc.none).sort();
console.log('kind'.padEnd(13) + 'n'.padStart(4) + Object.keys(acc).map(m => (m + ' err').padStart(11) + (m === 'none' ? '' : ' better  rt'.padStart(12))).join(''));
for (const k of kinds) console.log(k.padEnd(13) + String(acc.none[k].n).padStart(4) + Object.entries(acc).map(([m, v]) => (v[k].err / v[k].n).toFixed(2).padStart(11) + (m === 'none' ? '' : ((v[k].better / v[k].n * 100).toFixed(0) + '%').padStart(6) + (v[k].rt / v[k].n).toFixed(2).padStart(6))).join(''));
console.log('err = 推定した素の絵と正解の平均絶対誤差 /255、better = 何もしないより良くなった割合、rt = 16^3 のルック LUT で元の絵に戻したときの誤差 /255');
