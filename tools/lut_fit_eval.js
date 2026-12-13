'use strict';
/* LUT の当てはめ (lutfit.js) のずれを、たくさんの LUT で測る (Node)。
 *   node tools/lut_fit_eval.js <png のあるフォルダ (下のフォルダも見る)> <結果の .jsonl> [--limit N] [--every K]
 * 1 個ごとに { file, kind, stage, used, dE: {mean, p95, max}, A, B, sec } を 1 行で書き足す (途中から続けられる: 書いたものは飛ばす)。
 * --ue-thumb は UE のサムネイルを元の表に戻す (下)。進み具合は <結果>.progress.txt。赤と青が入れ替わった png (BGRA のまま書いたもの) はアプリと同じ判定で直してから測る */
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..');
global.window = global; global.self = global; global.document = { currentScript: null };
global.fetch = async u => { const b = fs.readFileSync(path.join(ROOT, String(u).split('?')[0])); return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; };
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'uegrade.js'), 'utf8'), { filename: 'uegrade.js' });
const CL = require(path.join(ROOT, 'colorlab.js'));
const LF = require(path.join(ROOT, 'lutfit.js'));

const [dir, out] = process.argv.slice(2);
const opt = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? +process.argv[i + 1] : d; };
const limit = opt('--limit', Infinity), every = opt('--every', 1);
// --ue-thumb: UE の .uasset から取り出したサムネイルの png (BGRA のまま、リニアの値を sRGB に符号化して描いたもの) を元の表に戻して読む
const ueThumb = process.argv.includes('--ue-thumb'), s2l = c => c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92;
const fitOpt = (() => { const i = process.argv.indexOf('--opt'); return i > 0 ? JSON.parse(process.argv[i + 1]) : {}; })(); // lutfit.js の fitLut に渡す (例: '{"curves":true}')
const files = []; (function walk(d) { for (const n of fs.readdirSync(d).sort()) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) walk(p); else if (/\.png$/i.test(n)) files.push(p); } })(dir);
const todo = files.filter((_, i) => i % every === 0).slice(0, limit);
const done = new Set(fs.existsSync(out) ? fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).file) : []);
const hue = c => { const l = LF.lab(c); return [Math.atan2(l[2], l[1]), Math.hypot(l[1], l[2])]; };
function looksBGR(L, N) { // app.js の lutLooksBGR と同じ
  const score = sw => { let s = 0; for (const p of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [0, 1, 1], [1, 0, 1], [.8, .3, .3], [.3, .8, .3], [.3, .3, .8]]) {
    const o = CL.lutSample(L, N, p, [0, 0, 0]), q = sw ? [o[2], o[1], o[0]] : o, [h1] = hue(p), [h2, c2] = hue(q); let d = Math.abs(h1 - h2); if (d > Math.PI) d = 2 * Math.PI - d; s += d * Math.min(1, c2 / 30); } return s / 9 * 180 / Math.PI; };
  const a = score(false); return a > 25 && score(true) < a / 3;
}
(async () => {
  await UEG.ready; const t0 = Date.now(); let n = 0;
  for (const f of todo) {
    const rel = path.relative(dir, f); if (done.has(rel)) continue;
    const t = Date.now(), im = await CL.decodePng(fs.readFileSync(f)), r = CL.lutFromStrip(im.rgb, im.w, im.h);
    const bgr = ueThumb || looksBGR(r.L, r.N); if (bgr) for (let i = 0; i < r.L.length; i += 3) { const v = r.L[i]; r.L[i] = r.L[i + 2]; r.L[i + 2] = v; }
    if (ueThumb) for (let i = 0; i < r.L.length; i++) r.L[i] = s2l(r.L[i]);
    const T = c => CL.lutSample(r.L, r.N, c, [0, 0, 0]), fit = await (fitOpt.v2 ? LF.fitLut2 : LF.fitLut)(T, fitOpt);
    const row = { file: rel, bgr, stage: fit.stage, used: fit.used, grade: fit.grade, traits: fit.traits, dE: fit.dE, A: fit.stages.A ? fit.stages.A.dE : null, B: fit.stages.B ? fit.stages.B.dE : null, C: fit.stages.C ? fit.stages.C.dE : null, values: fit.values, valuesBefore: fit.valuesBefore, label: fit.label, dEfit: fit.dEfit, tried: fit.tried, P: fit.P, sec: (Date.now() - t) / 1000 };
    fs.appendFileSync(out, JSON.stringify(row) + '\n'); n++;
    fs.writeFileSync(out + '.progress.txt', `${done.size + n}/${todo.length} ${((Date.now() - t0) / n / 1000).toFixed(2)} s each, last ${rel} dE ${fit.dE.mean.toFixed(1)}\n`);
  }
  console.log('done', n);
})();
