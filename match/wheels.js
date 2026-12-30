// UE のカラーホイール (普段は閉じているタブ)。値は、仕上がりの LUT に自動で当てはめたもの。手で動かした分は trim に差として持ち、当てはめ直しても残る
const ROWS = [['sat', '彩度'], ['con', 'コントラスト'], ['gam', 'ガンマ'], ['gain', 'ゲイン'], ['off', 'オフセット']], REG = [['g', '全体'], ['s', '影'], ['m', '中間'], ['h', '光'], ['w', '色温度・境目']];
const SL = [['temp', '色温度', 2000, 12000, 10], ['tint', '色合い', -.5, .5, .005], ['shMax', '影の上限', .01, .6, .005], ['hiMin', '光の下限', .1, .95, .005], ['hiMax', '光の上限', 1, 6, .01]];
const T = Math.PI * 2, OFF = .2, cl = (x, a, b) => Math.min(b, Math.max(a, x)), hsv = (h, s) => [5, 3, 1].map(n => { const k = (n + h * 6) % 6; return 1 - s * Math.max(0, Math.min(k, 4 - k, 1)); }), vec = (x, y) => [0, 1, 2].map(i => Math.hypot(x, y) * Math.cos(Math.atan2(y, x) - i * T / 3));
const pos = (k, a) => { if (k === 'off') { const m = (a[0] + a[1] + a[2]) / 3; return [(a[0] - m) / OFF, (a[1] - a[2]) / Math.sqrt(3) / OFF]; } const x = Math.max(a[0], a[1], a[2]), n = Math.min(a[0], a[1], a[2]), d = x - n; if (d < 1e-9) return [0, 0]; const h = (x === a[0] ? ((a[1] - a[2]) / d + 6) % 6 : x === a[1] ? (a[2] - a[0]) / d + 2 : (a[0] - a[1]) / d + 4) / 6 * T, r = Math.sqrt(d / x); return [Math.cos(h) * r, Math.sin(h) * r]; };
const val = (k, x, y) => k === 'off' ? vec(x, y).map(v => v * OFF) : hsv(((Math.atan2(y, x) / T) % 1 + 1) % 1, Math.min(1, Math.hypot(x, y)) ** 2);
let disc = null; const bg = () => { if (disc) return disc; const n = 240, c = disc = Object.assign(document.createElement('canvas'), { width: n, height: n }), g = c.getContext('2d'), m = g.createImageData(n, n); for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const a = (x - 119.5) / 120, b = (y - 119.5) / 120, r = Math.hypot(a, b), i = (y * n + x) * 4; if (r > 1) continue; const v = vec(a, b), o = r > .88; for (let q = 0; q < 3; q++) m.data[i + q] = 255 * cl((o ? .5 : .17) + v[q] * .5 * (o ? 1 : .38), 0, 1); m.data[i + 3] = 255 * cl((1 - r) * 120, 0, 1); } g.putImageData(m, 0, 0); return c; };
const mk = (t, p = {}, ...c) => { const e = Object.assign(document.createElement(t), p); e.append(...c); return e; };
export class Wheels {
  /** change(済んだか): trim を動かした知らせ */
  constructor(box, seg, change) {
    this.box = box; this.change = change; this.reg = 'g'; this.trim = {}; this.P0 = null;
    this.tabs = REG.map(([k, t]) => { const b = mk('button', { textContent: t, onclick: () => { this.reg = k; this.build(); } }); b.k = k; return b; }); seg.append(...this.tabs); this.build();
  }
  value() { const P = JSON.parse(JSON.stringify(this.P0 || UEG.DEF())); for (const k in this.trim) { const [r, w, i] = k.split('.'); if (w) P[r][w][i] = cl(w === 'off' ? P[r][w][i] + this.trim[k] : P[r][w][i] * this.trim[k], UEG.LO[w], UEG.HI[w]); else P[k] += this.trim[k]; } return UEG.validate(P); }
  put(k, i, v, done) { const P = this.P0 || UEG.DEF(), key = i < 0 ? k : `${this.reg}.${k}.${i}`, b = i < 0 ? P[k] : P[this.reg][k][i], t = i < 0 || k === 'off' ? v - b : v / Math.max(b, 1e-3); if (Math.abs(t - (i < 0 || k === 'off' ? 0 : 1)) < 1e-5) delete this.trim[key]; else this.trim[key] = t; this.change(done); }
  drop(k) { for (const q of Object.keys(this.trim)) if (q === k || q.startsWith(k + '.')) delete this.trim[q]; this.draw(); this.change(true); }
  set(P0, trim) { this.P0 = P0; this.trim = trim; this.draw(); }
  build() {
    this.tabs.forEach(b => b.classList.toggle('on', b.k === this.reg)); this.el = []; this.box.className = this.reg === 'w' ? 'wsl' : 'wh5';
    if (this.reg === 'w') this.box.replaceChildren(...SL.map(([k, t, lo, hi, st]) => { const i = mk('input', { type: 'range', min: lo, max: hi, step: st }), o = mk('output'); i.oninput = () => { this.put(k, -1, +i.value, false); o.textContent = i.value; }; i.onchange = () => this.change(true); const l = mk('label', { className: 'k', title: 'ダブルクリック: 自動の値に戻す' }, mk('span', { textContent: t }), o, i); l.ondblclick = () => this.drop(k); this.el.push(() => { const v = this.value()[k]; i.value = v; o.textContent = +v.toFixed(k === 'temp' ? 0 : 3); l.classList.toggle('mod', k in this.trim); }); return l; }));
    else this.box.replaceChildren(...ROWS.map(([k, t]) => {
      const c = mk('canvas', { width: 240, height: 240, title: '引く: 色を動かす　ダブルクリック: 自動の値に戻す' }), w = mk('input', { type: 'range', min: k === 'off' ? -.3 : 0, max: k === 'off' ? .3 : 2, step: .001, title: '全体の量 (W)' }), o = mk('output'), d = mk('div', { className: 'w1' }, mk('span', { textContent: t }), c, w, o);
      const mv = (e, done) => { const r = c.getBoundingClientRect(); let x = ((e.clientX - r.left) / r.width * 2 - 1) / .86, y = ((e.clientY - r.top) / r.height * 2 - 1) / .86; const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; } val(k, x, y).forEach((v, i) => this.put(k, i, v, false)); this.draw(); if (done) this.change(true); };
      c.onpointerdown = e => { if (e.detail > 1) return; c.setPointerCapture(e.pointerId); c.dn = [e.clientX, e.clientY]; }; c.onpointermove = e => { if (c.hasPointerCapture(e.pointerId) && (c.go || Math.hypot(e.clientX - c.dn[0], e.clientY - c.dn[1]) > 2)) { c.go = true; mv(e, false); } }; c.onpointerup = e => { if (c.go) mv(e, true); c.go = false; };
      w.oninput = () => { this.put(k, 3, +w.value, false); this.draw(); }; w.onchange = () => this.change(true); d.ondblclick = () => this.drop(`${this.reg}.${k}`);
      this.el.push(() => { const a = this.value()[this.reg][k], g = c.getContext('2d'), p = pos(k, a), l = Math.max(1, Math.hypot(...p)); g.clearRect(0, 0, 240, 240); g.drawImage(bg(), 0, 0); g.strokeStyle = '#fff'; g.fillStyle = '#000a'; g.lineWidth = 5; g.beginPath(); g.arc(120 + p[0] / l * 103, 120 + p[1] / l * 103, 13, 0, 7); g.fill(); g.stroke(); w.value = a[3]; o.textContent = a[3].toFixed(3); d.classList.toggle('mod', Object.keys(this.trim).some(q => q.startsWith(`${this.reg}.${k}.`))); });
      return d; }));
    this.draw();
  }
  draw() { for (const f of this.el) f(); this.tabs.forEach(b => b.classList.toggle('mod', Object.keys(this.trim).some(k => b.k === 'w' ? !k.includes('.') : k.startsWith(b.k + '.')))); }
}
