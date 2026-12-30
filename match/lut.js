// 3D LUT。並びは .cube と同じ (r が最も速い)。添字 = ((b*N + g)*N + r)*3。値は sRGB 0..1。
export function identity(N) { const L = new Float32Array(N * N * N * 3); let i = 0; for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) { L[i++] = r / (N - 1); L[i++] = g / (N - 1); L[i++] = b / (N - 1); } return L; }
export function sample(L, N, r, g, b, o, k = 0) {
  const f = x => Math.min(1, Math.max(0, x)) * (N - 1), x = f(r), y = f(g), z = f(b), i = Math.min(N - 2, x | 0), j = Math.min(N - 2, y | 0), h = Math.min(N - 2, z | 0), u = x - i, v = y - j, w = z - h;
  for (let c = 0; c < 3; c++) {
    let s = 0; for (let d = 0; d < 8; d++) { const a = d & 1, e = d >> 1 & 1, m = d >> 2; s += L[(((h + m) * N + j + e) * N + i + a) * 3 + c] * (a ? u : 1 - u) * (e ? v : 1 - v) * (m ? w : 1 - w); } o[k + c] = s;
  }
}
export function resize(L, N, M) { if (N === M) return L; const I = identity(M), o = new Float32Array(M * M * M * 3); for (let i = 0; i < o.length; i += 3) sample(L, N, I[i], I[i + 1], I[i + 2], o, i); return o; }
export function toCube(L, N, title) {
  const t = [`TITLE "${title.replace(/["\r\n]/g, '')}"`, `LUT_3D_SIZE ${N}`, 'DOMAIN_MIN 0.0 0.0 0.0', 'DOMAIN_MAX 1.0 1.0 1.0'];
  for (let i = 0; i < L.length; i += 3) t.push(`${L[i].toFixed(6)} ${L[i + 1].toFixed(6)} ${L[i + 2].toFixed(6)}`); return t.join('\n') + '\n';
}
export function parseCube(txt) { let N = 0; const v = []; for (const l of txt.split(/\r?\n/)) { const m = l.match(/^\s*LUT_3D_SIZE\s+(\d+)/); if (m) N = +m[1]; else if (/^\s*[-\d.]/.test(l)) v.push(...l.trim().split(/\s+/).map(Number)); } if (!N || v.length !== N * N * N * 3) throw new Error('3D LUT として読めません'); return { L: Float32Array.from(v), N }; }
// Unreal Engine 用: 256x16、横 = 青のスライス 16 枚、スライスの中で x = 赤・y = 緑 (先日 UE 5.8 で確かめた並び)
export function toUeStrip(L, N) { const l = resize(L, N, 16), d = new Uint8ClampedArray(256 * 16 * 4); for (let b = 0; b < 16; b++) for (let g = 0; g < 16; g++) for (let r = 0; r < 16; r++) { const s = ((b * 16 + g) * 16 + r) * 3, p = (g * 256 + b * 16 + r) * 4; for (let c = 0; c < 3; c++) d[p + c] = Math.round(l[s + c] * 255); d[p + 3] = 255; } return new ImageData(d, 256, 16); }
