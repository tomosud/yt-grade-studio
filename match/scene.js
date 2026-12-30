// 動画の場面の変わり目を見つける。小さく縮めたコマどうしを比べるだけで、色の計算は app.js がする
export const W = 48, H = 27; const NB = 32, cv = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h }), ctx = c => { const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; return g; };
/** 明るさの分布 (積み上げ) と平均の色。top = true のときは、上に重なる YouTube の題名の分を見ない */
function stat(d, top) { const h = new Float32Array(NB), m = [0, 0, 0]; let n = 0, x = 0; for (let i = (top ? 7 * W : 0) * 4; i < d.length; i += 4) { const r = d[i], g = d[i + 1], b = d[i + 2], y = r * .2126 + g * .7152 + b * .0722; h[Math.min(NB - 1, y * NB / 256 | 0)]++; m[0] += r; m[1] += g; m[2] += b; x = Math.max(x, r, g, b); n++; } let c = 0; for (let i = 0; i < NB; i++) h[i] = c += h[i] / n; return { h, m: m.map(v => v / n / 255), x }; }
/** 2 つの場面の色の違い (0 = 同じ。0.01 で見分けにくいくらい) */
const dist = (a, b) => { let e = 0; for (let i = 0; i < NB; i++) e += Math.abs(a.h[i] - b.h[i]); return e / NB + (Math.abs(a.m[0] - a.m[1] - b.m[0] + b.m[1]) + Math.abs(a.m[2] - a.m[1] - b.m[2] + b.m[1])) * .5; };
export class Scenes {
  constructor() { this.px = new Uint8Array(W * H * 4); this.reset(); }
  reset() { this.ref = this.old = null; this.t = this.fresh = 0; }
  /** W×H に縮めたコマ d → 'cut' = 場面が変わった (すぐ合わせ直す)、'drift' = 同じ場面のまま色が変わった (なめらかに合わせ直す)、null = そのまま */
  see(d, on, top) {
    const s = stat(d, top), now = performance.now(), px = this.px; const i0 = (top ? 7 * W : 0) * 4; let j = 0; for (let i = i0; i < d.length; i += 4) j += Math.abs(d[i] - px[i]) + Math.abs(d[i + 1] - px[i + 1]) + Math.abs(d[i + 2] - px[i + 2]); j /= (d.length - i0) * .75 * 255; px.set(d); if (s.x < 30) return null; // 真っ黒なコマには合わせない
    const hit = k => { this.ref = s; this.t = now; this.top = top; if (k === 'cut') this.fresh = now + 300; return k; }; if (!this.ref) return hit('cut');
    const e = dist(s, this.ref);
    if (j > .12 && e > .012 || j > .06 && e > .04) return hit('cut'); /* 実測: 切れ目は j 0.15 以上、大きな動きは 0.08 くらい */ if (now < this.fresh && e > .02) { const f = this.fresh; hit('cut'); this.fresh = f; return 'cut'; } // 切り替わりの直後は、コマが混ざっていることがある
    if (!this.old || now - this.old.t > 250) { const o = this.old; this.old = { s, t: now }; if (on && now - this.t > 700 && (this.top && !top || e > .04 && o && dist(s, o.s) < .012)) return hit('drift'); } return null;
  }
}
/** コマ v → 色を読むための画素 (黒帯と題名を外す)。still = 左の小さい絵に使う canvas (描き換える) */
export function read(v, still, top, bars) { still.getContext('2d').drawImage(v, 0, 0, still.width, still.height); const c = read.c = read.c || cv(192, 108), g = read.g = read.g || ctx(c); g.drawImage(still, 0, 0, 192, 108); let [x, y, w, h] = bars(c); if (top && y < 28) { h -= 28 - y; y = 28; } return g.getImageData(x, y, w, h).data; }
