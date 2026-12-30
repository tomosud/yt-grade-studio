// 色変換。すべて sRGB (0..1) <-> OKLab (L 0..1)。research/common.py と同じ式。
export const toLin = x => x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
export const fromLin = x => x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
const EPS = 1e-6;
const LIN8 = Float32Array.from({ length: 256 }, (_, i) => toLin(i / 255));

export function linToOklab(r, g, b, o, i) {
  const l = Math.cbrt(Math.max(0, 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b) + EPS);
  const m = Math.cbrt(Math.max(0, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b) + EPS);
  const s = Math.cbrt(Math.max(0, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b) + EPS);
  o[i] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  o[i + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  o[i + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
}
export const rgbToOklab = (r, g, b, o, i = 0) => linToOklab(toLin(r), toLin(g), toLin(b), o, i);
export const rgb8ToOklab = (r, g, b, o, i = 0) => linToOklab(LIN8[r], LIN8[g], LIN8[b], o, i);

export function oklabToLin(L, a, b, o, i = 0) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  o[i] = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  o[i + 1] = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  o[i + 2] = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
}
// 範囲の外に出た色は、色相を保ち、彩度を下げながら明るさも少し中ほどへ寄せて収める (彩度だけだと、黄や青の純色の近くで急に変わる)
export function oklabToRgb(L, a, b, o, i = 0) {
  L = Math.min(1, Math.max(0, L)); const f = L + (.6 - L) * .5, put = t => { oklabToLin(f + (L - f) * t, a * t, b * t, o, i); return o[i] >= -1e-4 && o[i + 1] >= -1e-4 && o[i + 2] >= -1e-4 && o[i] <= 1.0001 && o[i + 1] <= 1.0001 && o[i + 2] <= 1.0001; };
  if (!put(1)) { let lo = 0, hi = 1; for (let k = 0; k < 14; k++) { const t = (lo + hi) / 2; put(t) ? lo = t : hi = t; } put(lo); }
  for (let c = 0; c < 3; c++) o[i + c] = fromLin(Math.min(1, Math.max(0, o[i + c])));
}
