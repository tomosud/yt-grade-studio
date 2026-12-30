// 映画リールの絵 (hist/ の事前の帯: 1 カット 1 枚、112x63)。タブの共有を許可しなくても A に使える。
// hist/shots.bin = カットごとに暗 → 明の 12 段の色、hist/<動画>.json = カットの時間、hist/t/NNN.webp = 絵 10x10 枚ずつ
import { frame } from './media.js'; import { rgb8ToOklab } from './color.js';
const Q = new URL(import.meta.url).search, get = async f => { const r = await fetch('hist/' + f + Q); if (!r.ok) throw new Error('映画の絵を読めません: ' + f); return r; };
export const HUES = [['red', '赤', '#c8463c'], ['orange', '橙', '#d98436'], ['yellow', '黄', '#cdb64a'], ['green', '緑', '#5b9a56'], ['teal', '青緑', '#3f9a9a'], ['blue', '青', '#4a72cc'], ['pink', '桃・紫', '#b365a8'], ['mono', '無彩色', 'linear-gradient(135deg,#ddd,#333)']];
const BEST = ['JvvNQRHczp8', 'fLV68MUtQQo'], FULL = 'QgLiP4N8eyU', sheets = new Map(), vids = new Map(); let M = null;
const hueOf = (a, b) => { if (Math.hypot(a, b) < .016) return 'mono'; const h = (Math.atan2(b, a) * 180 / Math.PI + 360) % 360; return h < 38 ? 'red' : h < 75 ? 'orange' : h < 112 ? 'yellow' : h < 160 ? 'green' : h < 222 ? 'teal' : h < 290 ? 'blue' : h < 345 ? 'pink' : 'red'; };
async function video(id) {
  if (!vids.has(id)) vids.set(id, get(id + '.json').then(r => r.json()).then(v => { let f = 0; const at = new Map(), st = []; v.shot.forEach((s, i) => { f += v.dt[i]; st.push(f / v.fps); at.set(s, (f + v.dt[i + 1] * .5) / v.fps); }); return { id, shots: v.shot, at, st }; }));
  return vids.get(id);
}
/** → { best: [番号], all: [番号], hue(番号), light(番号) } */
export async function load() {
  const [m, bin, full, ...best] = await Promise.all([get('shots.json').then(r => r.json()), get('shots.bin').then(r => r.arrayBuffer()), video(FULL), ...BEST.map(video)]);
  M = m; const c = new Uint8Array(bin), hue = [], light = [], o = [0, 0, 0];
  for (let s = 0; s < m.shots; s++) { let a = 0, b = 0, L = 0; for (let k = 0; k < m.k; k++) { const i = (s * m.k + k) * 3; rgb8ToOklab(c[i], c[i + 1], c[i + 2], o); L += o[0]; a += o[1]; b += o[2]; } hue.push(hueOf(a / m.k, b / m.k)); light.push(L / m.k); }
  return { best: [...new Set(best.flatMap(v => v.shots))], all: [...new Set(full.shots)], hue: s => hue[s], light: s => light[s] };
}
/** 一覧の 1 枚に付ける背景 (まとめた画像の一部を見せる) */
export function css(s) { const n = M.sheet, p = n * n, j = s % p; return { backgroundImage: `url(hist/t/${String(Math.floor(s / p)).padStart(3, '0')}.webp${Q})`, backgroundSize: `${n * 100}% ${n * 100}%`, backgroundPosition: `${j % n / (n - 1) * 100}% ${Math.floor(j / n) / (n - 1) * 100}%` }; }
export async function open(s) {
  const n = M.sheet, p = n * n, i = Math.floor(s / p), j = s % p;
  if (!sheets.has(i)) sheets.set(i, get(`t/${String(i).padStart(3, '0')}.webp`).then(r => r.blob()).then(createImageBitmap).catch(e => { sheets.delete(i); throw e; }));
  const c = Object.assign(document.createElement('canvas'), { width: M.tw, height: M.th }); c.getContext('2d').drawImage(await sheets.get(i), (j % n) * M.tw, Math.floor(j / n) * M.th, M.tw, M.th, 0, 0, M.tw, M.th);
  return { shot: s, name: '映画の絵 ' + s, el: c, w: M.tw, h: M.th, frames: [frame(c, M.tw, M.th)] };
}
/** そのカットが動画のどこにあるか → { id, t } */
export async function where(s) { for (const id of [...BEST, FULL]) { const v = await video(id); if (v.at.has(s)) return { id, t: v.at.get(s) }; } return null; }
/** 前に作った固定の動画 [id, 名前, 長さ]。カットごとの絵が hist/ にあるので、再生しなくても色が分かる */
export const FILMS = [['JvvNQRHczp8', '映画のグレード集', '11 分'], ['fLV68MUtQQo', 'よくあるルック集', '17 分'], ['QgLiP4N8eyU', '全カット・色相の順', '2 時間 56 分'], ['ifHlbZCW2vM', '全カット・明るさの順', '2 時間 56 分'], ['GocnrJFA4gs', '全カット・ルックの種類の順', '2 時間 56 分'], ['wZm0GOJwWKs', '全カット・よくある物から個性的な物へ', '2 時間 56 分']];
const some = (v, x) => open(v.shots[Math.min(v.shots.length - 1, Math.floor(v.shots.length * x))]), posters = new Map();
export const poster = id => { if (!posters.has(id)) posters.set(id, video(id).then(v => some(v, .35)).then(m => m.el.toDataURL('image/webp', .9))); return posters.get(id); };
/** 固定の動画 1 本 → B の素材。色は、全体からまんべんなく取った 12 カットの絵から読む */
export async function film(id) { const v = await video(id), l = await Promise.all(Array.from({ length: 12 }, (_, i) => some(v, (i + .5) / 12))), p = await some(v, .35), frames = l.map(m => m.frames[0]); return { id: 'v:' + id, vid: id, film: true, live: true, video: true, name: FILMS.find(f => f[0] === id)?.[1] || id, el: p.el, still: p.el, w: p.w, h: p.h, frames, whole: frames }; }
/** 動画の時刻 t (秒) のカットの絵 */
export async function at(id, t) { const v = await video(id); let i = v.st.findLastIndex(s => s <= t + .02); return open(v.shots[Math.max(0, i)]); }
