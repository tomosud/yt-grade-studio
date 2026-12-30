// LUT で出せて、カラーホイールで出せない所を調べる。B の画素で、LUT の色と、UE の値だけで作った色を比べる (差 = OKLab の距離 x100。2 くらいまでは見分けにくい)
import { rgbToOklab } from './color.js'; import { sample } from './lut.js'; import { CHIPS } from './viz.js';
const lab = c => { const o = [0, 0, 0]; rgbToOklab(...c, o); return o; }, at = (L, N, c) => { const o = [0, 0, 0]; sample(L, N, ...c, o); return o; }, D = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * 100;
const HN = ['赤', '橙', '黄', '黄緑', '緑', '青緑', '青', '紫', '桃'], HA = [25, 60, 100, 125, 150, 195, 255, 305, 350], R = Math.PI / 180, dh = (a, b) => { let d = a - b; while (d > 180) d -= 360; while (d < -180) d += 360; return d; };
const nameOf = q => { const c = Math.hypot(q[1], q[2]), l = q[0] < .38 ? '暗い' : q[0] < .7 ? '中間の' : '明るい'; if (c < .03) return l + '灰色'; const h = Math.atan2(q[2], q[1]) / R; let b = 0; HA.forEach((v, i) => { if (Math.abs(dh(h, v)) < Math.abs(dh(h, HA[b]))) b = i; }); return l + HN[b]; };
/** B の画素から n 色を等間隔に選ぶ (0..1) */
export function pick(list, n) { const t = list.reduce((s, p) => s + p.length / 4, 0), o = new Float32Array(n * 3), st = t / n; let k = 0, base = 0; for (const p of list) { const c = p.length / 4; while (k < n && (k + .5) * st < base + c) { const i = Math.min(c - 1, Math.floor((k + .5) * st + (k * 37 % 19 - 9) * .9 - base)); const j = Math.max(0, i) * 4; for (let q = 0; q < 3; q++) o[k * 3 + q] = p[j + q] / 255; k++; } base += c; } return o; }
export function measure(px, L, U, N) {
  const e = [], G = new Map(); for (let i = 0; i < px.length; i += 3) { const c = [px[i], px[i + 1], px[i + 2]], a = lab(at(L, N, c)), b = lab(at(U, N, c)), d = D(a, b), n = nameOf(lab(c)), g = G.get(n) || { n: 0, d: 0, a: [0, 0, 0], b: [0, 0, 0] }; g.n++; g.d += d; for (let k = 0; k < 3; k++) { g.a[k] += a[k]; g.b[k] += b[k]; } G.set(n, g); e.push(d); }
  e.sort((a, b) => a - b); const mean = e.reduce((s, v) => s + v, 0) / e.length, p95 = e[Math.floor(e.length * .95)], big = e.filter(v => v > 4).length / e.length; let w = null; for (const [n, g] of G) if (g.n / e.length > .015 && (!w || g.d / g.n > w.d)) w = { n, d: g.d / g.n, share: g.n / e.length, a: g.a.map(v => v / g.n), b: g.b.map(v => v / g.n) };
  let how = ''; if (w) { const [a, b] = [w.a, w.b], ca = Math.hypot(a[1], a[2]), cb = Math.hypot(b[1], b[2]), t = []; if (Math.abs(b[0] - a[0]) > .012) t.push(b[0] > a[0] ? '明るく' : '暗く'); if (Math.abs(cb - ca) > .01) t.push(cb > ca ? '鮮やかに' : 'くすんで'); const h = dh(Math.atan2(b[2], b[1]) / R, Math.atan2(a[2], a[1]) / R); if (Math.min(ca, cb) > .025 && Math.abs(h) > 7) t.push(`色相が ${Math.round(Math.abs(h))}° ずれて`); how = t.join('、'); }
  return { mean, p95, big, worst: w && { ...w, how }, level: mean < 1.5 && p95 < 4 ? 0 : mean < 3 && p95 < 7 ? 1 : 2 };
}
/** 代表色の 元 / LUT / UE */
export class Chips { /* far = LUT と UE の差が大きい色の数 */
  constructor(box) { this.l = CHIPS.map(([n, ...c]) => { const i = document.createElement('i'), b = [0, 1, 2].map(() => document.createElement('b')); i.append(...b); box.append(i); return { n, q: c.map(v => v / 255), i, b }; }); }
  set(L, U, N) { this.far = 0; const css = c => `rgb(${c.map(v => Math.round(v * 255)).join(' ')})`; for (const { n, q, i, b } of this.l) { const a = at(L, N, q), u = U ? at(U, N, q) : a, d = D(lab(a), lab(u)); [q, a, u].forEach((c, k) => { b[k].style.background = css(c); }); i.classList.toggle('far', d > 4); this.far += d > 4; i.title = `${n}\n上 = 元、中 = LUT、下 = UE の値\nLUT と UE の差 ${d.toFixed(1)}`; } }
}
