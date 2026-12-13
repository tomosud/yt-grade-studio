'use strict';
/* LUT の読み込み (colorlab.js の parseCube / parse3dl / decodePng / lutFromStrip) を、自分で作った LUT で確かめる。
 *   node tests/lut_import_check.js
 * 恒等・強い色の合成 (チャンネルの入れ替え + 曲線) を、.cube (3D / 1D / DOMAIN)・.3dl・このツールの UE .png (16bit) 書き出しにして読み戻し、
 * 元の関数との差 (0-255) を測る。壊れたファイル・LUT でない大きさは Error になること */
const CL = require('../colorlab.js');
const id = c => c.slice();
const strong = c => [Math.pow(c[1], 0.7), Math.min(1, 0.2 + 0.8 * c[2] * c[0] + 0.1), 1 - Math.pow(1 - c[0], 2)]; // 入れ替え + 掛け算 + 曲線
let fails = 0; const ok = (cond, msg) => { console.log((cond ? 'ok  ' : 'FAIL') + ' ' + msg); if (!cond) fails++; };
const err = (L, N, fn) => { let mx = 0, s = 0, n = 0; for (let i = 0; i < 2000; i++) { const c = [((i * 37) % 101) / 100, ((i * 53) % 97) / 96, ((i * 71) % 89) / 88], a = CL.lutSample(L, N, c), b = fn(c); for (let k = 0; k < 3; k++) { const d = Math.abs(a[k] - b[k]) * 255; s += d; mx = Math.max(mx, d); n++; } } return { mean: s / n, max: mx }; };
const throws = (f, re, msg) => { try { f(); ok(false, msg + ' (no error)'); } catch (e) { ok(re.test(e.message), msg + ': ' + e.message); } };
const athrows = async (f, re, msg) => { try { await f(); ok(false, msg + ' (no error)'); } catch (e) { ok(re.test(e.message), msg + ': ' + e.message); } };
(async () => {
  for (const [nm, fn] of [['identity', id], ['strong', strong]]) {
    const L33 = CL.lutFromFn(fn, 33), c = CL.parseCube(CL.lutToCube(L33, 33));
    const e1 = err(c.L, c.N, CL.lutFn(L33, 33)); ok(c.N === 33 && e1.max < 0.01, `${nm}: .cube 33 round trip, max ${e1.max.toFixed(4)}`);
    const png = await CL.lutToStripPng(CL.lutFromFn(fn, 16), 16), im = await CL.decodePng(png), s = CL.lutFromStrip(im.rgb, im.w, im.h);
    const e2 = err(s.L, s.N, CL.lutFn(CL.lutFromFn(fn, 16), 16)); ok(im.bits === 16 && s.N === 16 && e2.max < 0.01, `${nm}: UE .png 256x16 16-bit round trip, max ${e2.max.toFixed(4)}`);
    const p32 = await CL.lutToStripPng(CL.lutFromFn(fn, 32), 32), i32 = await CL.decodePng(p32), s32 = CL.lutFromStrip(i32.rgb, i32.w, i32.h); ok(i32.w === 1024 && s32.N === 32, `${nm}: 1024x32 read as 32^3`);
    // .3dl (12 bit、b が最も速い、刻みの行あり)
    const N = 17, rows = ['0 ' + Array.from({ length: N - 1 }, (_, i) => Math.round((i + 1) * 4095 / (N - 1))).join(' ')];
    for (let r = 0; r < N; r++) for (let g = 0; g < N; g++) for (let b = 0; b < N; b++) rows.push(fn([r / (N - 1), g / (N - 1), b / (N - 1)]).map(v => Math.round(v * 4095)).join(' '));
    const d = CL.parse3dl(rows.join('\n')), e3 = err(d.L, d.N, CL.lutFn(CL.lutFromFn(fn, N), N)); ok(d.N === 17 && e3.max < 0.1, `${nm}: .3dl 17 (12-bit) max ${e3.max.toFixed(3)}`);
  }
  { // 1D .cube (ガンマ 0.5) と DOMAIN (0..2 の入力)
    const t = ['LUT_1D_SIZE 256', ...Array.from({ length: 256 }, (_, i) => { const v = Math.sqrt(i / 255); return `${v} ${v} ${v}`; })].join('\n'), c = CL.parseCube(t);
    const e = err(c.L, c.N, x => x.map(Math.sqrt)); ok(c.N === 33 && e.mean < 2, `1D .cube → 33^3, mean ${e.mean.toFixed(2)} max ${e.max.toFixed(2)} (sqrt is steep near 0)`);
    const L2 = CL.lutFromFn(x => x.map(v => v / 2), 9), dom = ['LUT_3D_SIZE 9', 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 2 2 2', ...Array.from({ length: 729 }, (_, i) => [L2[i * 3], L2[i * 3 + 1], L2[i * 3 + 2]].join(' '))].join('\n');
    const cd = CL.parseCube(dom), ed = err(cd.L, cd.N, x => x.map(v => v / 4)); ok(ed.max < 0.6, `DOMAIN 0..2 → input mapped, max ${ed.max.toFixed(3)}`);
  }
  throws(() => CL.parseCube('LUT_3D_SIZE 17\n0 0 0\n1 1 1\n'), /cut off/, 'cut .cube');
  throws(() => CL.parseCube('LUT_3D_SIZE 2\n0 0 0\n1 x 1\n'), /not a number/, 'changed .cube');
  throws(() => CL.parseCube('hello\nworld'), /./, 'text that is not a LUT');
  throws(() => CL.parse3dl('0 1 2\n3 4 5\n'), /cut off|broken/, 'short .3dl');
  throws(() => CL.lutFromStrip(new Float32Array(300 * 200 * 3), 300, 200), /not a LUT/, 'a 300x200 picture');
  const good = await CL.lutToStripPng(CL.lutFromFn(id, 16), 16);
  await athrows(() => CL.decodePng(good.slice(0, good.length - 40)), /cut off|broken/, 'cut PNG');
  await athrows(() => CL.decodePng(new Uint8Array(100)), /Not a PNG/, 'not a PNG');
  console.log(fails ? `${fails} FAILED` : 'all ok'); process.exit(fails ? 1 : 0);
})();
