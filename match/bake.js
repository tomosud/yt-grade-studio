// 画素 → LUT。画面・検証・試験で同じ計算を使う
import { rgb8ToOklab, rgbToOklab, oklabToRgb } from './color.js'; import { identity } from './lut.js'; import { fit, apply } from './fit.js';
/** RGB か RGBA の 8bit 画素の一覧 → OKLab の並び */
export function toLab(list, ch = 4) { const n = list.reduce((s, d) => s + d.length / ch, 0), o = new Float32Array(n * 3); let k = 0; for (const d of list) for (let i = 0; i < d.length; i += ch, k += 3) rgb8ToOklab(d[i], d[i + 1], d[i + 2], o, k); return o; }
export function bake(A, B, opt, N = 33) { const F = fit(A, B, opt), I = identity(N), o = new Float32Array(I.length), t = [0, 0, 0], r = [0, 0, 0]; for (let i = 0; i < I.length; i += 3) { rgbToOklab(I[i], I[i + 1], I[i + 2], t); apply(F, t[0], t[1], t[2], t); oklabToRgb(t[0], t[1], t[2], r); o[i] = r[0]; o[i + 1] = r[1]; o[i + 2] = r[2]; } return o; }
