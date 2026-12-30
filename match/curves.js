// 仕上げのカーブ。色合わせの後に掛ける。Y = R・G・B の 3 本に同じ曲線、そのあと R / G / B 別々の曲線 (今までのツールと同じ順)
export const ID = () => ({ m: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] });
export const isId = C => ['m', 'r', 'g', 'b'].every(k => C[k].every(p => Math.abs(p[0] - p[1]) < 1e-6));
const COL = { m: '#e8e8e8', r: '#ff6257', g: '#4fcf62', b: '#5b94ff' }, cl = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)), M = 1024;
export function table(C) { const f = Object.fromEntries(['m', 'r', 'g', 'b'].map(k => [k, LutFit.spline(C[k])])); return ['r', 'g', 'b'].map(k => Float32Array.from({ length: M + 1 }, (_, i) => cl(f[k](cl(f.m(i / M)))))); }
export function apply(L, C) { if (isId(C)) return L; const T = table(C), o = new Float32Array(L.length); for (let i = 0; i < L.length; i++) { const x = cl(L[i]) * M, j = Math.min(M - 1, x | 0), t = T[i % 3]; o[i] = t[j] + (t[j + 1] - t[j]) * (x - j); } return o; }
/** よく使う形。Y に入れる */
export const SHAPES = [['コントラストを強く', [[0, 0], [.25, .19], [.75, .81], [1, 1]]], ['コントラストを弱く', [[0, .02], [.25, .3], [.75, .71], [1, .97]]], ['黒を浮かせる', [[0, .06], [.2, .215], [.5, .5], [1, 1]]], ['黒を締める', [[0, 0], [.12, .06], [.4, .39], [1, 1]]], ['白を抑える', [[0, 0], [.6, .6], [.85, .81], [1, .92]]], ['全体を明るく', [[0, 0], [.45, .55], [1, 1]]], ['全体を暗く', [[0, 0], [.55, .45], [1, 1]]]];
export class Editor {
  /** get = 今のカーブ、change(済んだか) = 動かした知らせ */
  constructor(cv, get, change) {
    this.cv = cv; this.get = get; this.ch = 'm'; this.mark = null; this.hist = {}; let d = -1, moved = false;
    const pos = e => { const r = cv.getBoundingClientRect(); return [cl((e.clientX - r.left) / r.width), cl(1 - (e.clientY - r.top) / r.height), r]; }, near = ([x, y, r]) => this.pts.findIndex(p => Math.hypot((p[0] - x) * r.width, (p[1] - y) * r.height) < 12);
    cv.onpointerdown = e => { if (e.button) return; const p = pos(e); d = near(p); moved = false; if (d < 0) { d = this.pts.findIndex(q => q[0] > p[0]); if (d < 0) d = this.pts.length; this.pts.splice(d, 0, [p[0], p[1]]); moved = true; change(false); this.draw(); } cv.setPointerCapture(e.pointerId); };
    cv.onpointermove = e => { const p = pos(e); if (d < 0) { cv.style.cursor = near(p) >= 0 ? 'grab' : 'crosshair'; return; } const P = this.pts, lo = d ? P[d - 1][0] + .01 : 0, hi = d < P.length - 1 ? P[d + 1][0] - .01 : 1; P[d] = [cl(p[0], lo, Math.max(lo, hi)), p[1]]; moved = true; this.draw(); change(false); };
    cv.onpointerup = cv.onpointercancel = () => { if (d >= 0 && moved) change(true); d = -1; };
    const del = e => { e.preventDefault(); const i = near(pos(e)); if (i > 0 && i < this.pts.length - 1) { this.pts.splice(i, 1); this.draw(); change(true); } }; cv.ondblclick = del; cv.oncontextmenu = del;
    new ResizeObserver(() => this.draw()).observe(cv);
  }
  get pts() { return this.get()[this.ch]; }
  draw() {
    const cv = this.cv, k = Math.min(3, devicePixelRatio || 1), w = Math.round(cv.clientWidth * k), h = Math.round(cv.clientHeight * k); if (!w || !h) return; if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    const g = cv.getContext('2d'), C = this.get(); g.clearRect(0, 0, w, h); const H = this.hist[this.ch] || {}; // 山 = 今の結果、点線 = A。A の山に近づけるときの目安
    const hill = (a, fill) => { if (!a) return; const top = [...a].sort((x, y) => y - x)[2] || 1; g.beginPath(); g.moveTo(0, h); a.forEach((v, i) => g.lineTo(i / (a.length - 1) * w, h - Math.min(1, Math.sqrt(v / top)) * h * .62)); g.lineTo(w, h); if (fill) { g.fillStyle = fill; g.fill(); } else { g.strokeStyle = '#d0a35cc0'; g.lineWidth = 1.2 * k; g.setLineDash([3 * k, 3 * k]); g.stroke(); g.setLineDash([]); } };
    hill(H.b, '#ffffff1f'); hill(H.a, null);
    g.strokeStyle = '#ffffff18'; g.lineWidth = k; g.beginPath(); for (let i = 1; i < 4; i++) { g.moveTo(w * i / 4, 0); g.lineTo(w * i / 4, h); g.moveTo(0, h * i / 4); g.lineTo(w, h * i / 4); } g.stroke(); g.strokeStyle = '#ffffff45'; g.beginPath(); g.moveTo(0, h); g.lineTo(w, 0); g.stroke();
    const line = (c, a) => { const f = LutFit.spline(C[c]); g.globalAlpha = a; g.strokeStyle = COL[c]; g.lineWidth = (a === 1 ? 2.2 : 1.4) * k; g.beginPath(); for (let x = 0; x <= w; x += 2) { const y = h - cl(f(x / w)) * h; x ? g.lineTo(x, y) : g.moveTo(x, y); } g.stroke(); g.globalAlpha = 1; };
    for (const c of ['r', 'g', 'b', 'm']) if (c !== this.ch && C[c].some(p => Math.abs(p[0] - p[1]) > 1e-6)) line(c, .5); line(this.ch, 1);
    if (this.mark) { const m = this.mark, c = this.ch, v = c === 'm' ? m[0] * .2126 + m[1] * .7152 + m[2] * .0722 : m['rgb'.indexOf(c)], x = v * w; g.strokeStyle = '#ffd98a'; g.lineWidth = k; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
    g.fillStyle = COL[this.ch]; g.strokeStyle = '#000'; g.lineWidth = 1.5 * k; for (const p of this.pts) { g.beginPath(); g.arc(p[0] * w, h - p[1] * h, 4.5 * k, 0, 7); g.fill(); g.stroke(); }
  }
}
