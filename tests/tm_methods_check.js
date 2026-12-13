'use strict';
/* UE のトーンマップの方式 (Filmic / ACES 2.0 / ACES 1.3) ごとの試験:
 *   1. ホイールが既定なら、どの方式でも映像は変わらない
 *   2. 順 → 逆 の往復: シーン値 s → 表示 x → 逆変換 (toScene) → 順計算、が x に戻るか (逆変換の表の精度。白の手前で頭打ちにする範囲は除く)
 *   3. ACES の表の補間: UE 5.9 の実機で測った、格子に乗らない色 (tests/data/ue_<方式>_points.json。ホイール後の AP1 の値 → 表示) と比べる
 *   4. 方式で絵が変わること、Python の 1 行に値を作った方式が入ること
 *   node tests/tm_methods_check.js [--json out.json] */
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..');
global.window = global; global.self = global; global.document = { currentScript: null };
global.fetch = async u => { const b = fs.readFileSync(path.join(ROOT, String(u).split('?')[0])); return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; };
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'uegrade.js'), 'utf8'), { filename: 'uegrade.js' });
const pct = (a, p) => a[Math.min(a.length - 1, Math.floor(a.length * p))], st = e => { e.sort((a, b) => a - b); return { n: e.length, mean: e.reduce((a, b) => a + b, 0) / e.length, p95: pct(e, 0.95), p99: pct(e, 0.99), max: e[e.length - 1] }; };
const f2 = s => `n ${s.n}  mean ${s.mean.toFixed(3)}  p95 ${s.p95.toFixed(2)}  p99 ${s.p99.toFixed(2)}  max ${s.max.toFixed(1)}`;
// 合格の線 (0〜255 の段)。往復: 平均 / 99% 点。表の補間 (表示が飽和していない色): 平均 / 95% 点
const LIM = { rt: { mean: 0.3, p99: 3 }, tab: { aces2: { mean: 0.5, p95: 2 }, aces1: { mean: 0.8, p95: 3 } } };
(async () => {
  const out = {}; let fail = 0; const ok = (c, msg) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fail++; };
  const gray = {}, P1 = UEG.DEF(); P1.g.gain = [1.1, 1, 0.9, 1]; P1.g.sat[3] = 1.5; P1.g.con[3] = 1.4; const graded = {};
  for (const tm of ['filmic', 'aces2', 'aces1']) {
    await UEG.setMethod(tm); ok(UEG.method() === tm, `${tm}: tables loaded (${UEG.TM[tm].label})`);
    const o = [0, 0, 0], s = [0, 0, 0], x = [0, 0, 0], s2 = [0, 0, 0], x2 = [0, 0, 0], id = UEG.compile(UEG.DEF());
    ok([[0.2, 0.5, 0.8], [0, 0, 0], [1, 1, 1], [0.9, 0.1, 0.4]].every(c => id(c, o).every((v, i) => v === c[i])), `${tm}: default wheels leave the picture unchanged`);
    // 往復 (20^3 の log 等間隔のシーン値。表示の最大成分が 0.8 を超える色は、頭打ちの範囲なので除く)
    const e = []; let skipped = 0;
    for (let a = 0; a < 20; a++) for (let b = 0; b < 20; b++) for (let c = 0; c < 20; c++) {
      s[0] = 2 ** (-9 + 10.5 * (a + 0.37) / 20); s[1] = 2 ** (-9 + 10.5 * (b + 0.61) / 20); s[2] = 2 ** (-9 + 10.5 * (c + 0.13) / 20);
      UEG.scene(s, null, x); if (Math.max(x[0], x[1], x[2]) > 0.8) { skipped++; continue; }
      UEG.toScene(x, s2); UEG.scene(s2, null, x2); e.push(Math.max(Math.abs(x2[0] - x[0]), Math.abs(x2[1] - x[1]), Math.abs(x2[2] - x[2])) * 255);
    }
    const rt = st(e); out[tm] = { roundtrip: rt };
    ok(rt.mean < LIM.rt.mean && rt.p99 < LIM.rt.p99, `${tm}: scene → display → scene → display  ${f2(rt)}  (0-255; ${skipped} colors above 0.8 skipped)`);
    if (tm !== 'filmic') { // 実機の実測と比べる
      const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', `ue_${tm}_points.json`), 'utf8')), all = [], uns = [];
      D.c.forEach((c, i) => { UEG.post(c, o); const d = Math.max(Math.abs(o[0] - D.d[i][0]), Math.abs(o[1] - D.d[i][1]), Math.abs(o[2] - D.d[i][2])) * 255; all.push(d); if (Math.max(...D.d[i]) < 0.98) uns.push(d); });
      const sa = st(all), su = st(uns), L = LIM.tab[tm]; out[tm].table = { all: sa, unsaturated: su };
      ok(su.mean < L.mean && su.p95 < L.p95, `${tm}: table vs UE 5.9 measurements off the grid, display < 0.98  ${f2(su)}  (all: ${f2(sa)})`);
    }
    UEG.scene([0.18, 0.18, 0.18], null, o); gray[tm] = o.slice(); graded[tm] = UEG.compile(P1)([0.5, 0.4, 0.3], [0, 0, 0]);
    ok(UEG.pyText(P1).includes(`WANT='${UEG.TM[tm].label}'`) && UEG.pyText(P1).includes(`made for ${UEG.TM[tm].label}`), `${tm}: the Python line names the tone mapper the values were made for (${UEG.pyText(P1).length} chars)`);
    ok(!UEG.pyResetText().includes('WANT='), `${tm}: the reset line does not check the tone mapper`);
  }
  const far = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i]))) > 1 / 255;
  ok(far(gray.filmic, gray.aces1) && far(gray.aces2, gray.aces1), `scene gray 0.18 renders differently: filmic ${gray.filmic.map(v => v.toFixed(3))} · aces2 ${gray.aces2.map(v => v.toFixed(3))} · aces1 ${gray.aces1.map(v => v.toFixed(3))}`);
  ok(far(graded.filmic, graded.aces2) || far(graded.filmic, graded.aces1), `the same wheel values give a different picture per tone mapper: ${Object.entries(graded).map(([k, v]) => k + ' ' + v.map(q => q.toFixed(3))).join(' · ')}`);
  await UEG.setMethod('nope'); ok(UEG.method() === 'filmic', 'an unknown tone mapper falls back to Filmic');
  const j = process.argv.indexOf('--json'); if (j > 0) fs.writeFileSync(process.argv[j + 1], JSON.stringify(out, null, 1));
  console.log(fail ? `${fail} failed` : 'all ok'); process.exit(fail ? 1 : 0);
})();
