// 画像・映像の読み込み。黒帯を外して、統計用の小さい絵 (192x108) と一覧用の絵を作る
const isVideo = f => /^video\//.test(f.type) || /\.(mp4|webm|mov|m4v)$/i.test(f.name || ''), cv = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h }), G = c => { const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; return g; };
export function bars(c) { // 黒帯の内側の四角
  const { width: w, height: h } = c, W = 192, H = Math.max(8, Math.round(192 * h / w)), g = G(cv(W, H)); g.drawImage(c, 0, 0, W, H); const d = g.getImageData(0, 0, W, H).data, on = i => Math.max(d[i], d[i + 1], d[i + 2]) > 20;
  const row = y => { let n = 0; for (let i = 0; i < W; i++) n += on((y * W + i) * 4); return n > W * .02; }, col = i => { let n = 0; for (let y = 0; y < H; y++) n += on((y * W + i) * 4); return n > H * .02; };
  let t = 0, b = H - 1, l = 0, r = W - 1; while (t < b && !row(t)) t++; while (b > t && !row(b)) b--; while (l < r && !col(l)) l++; while (r > l && !col(r)) r--;
  if (b - t + 1 < H * .4 || r - l + 1 < W * .4 || (t < 2 && b > H - 3 && l < 2 && r > W - 3)) return [0, 0, w, h]; return [Math.ceil((l + .5) / W * w), Math.ceil((t + .5) / H * h), Math.floor((r - l) / W * w), Math.floor((b - t) / H * h)];
}
/** 絵 1 枚 → 統計用の画素 (192x108。黒帯は外す) と一覧用の絵 */
export function frame(src, w, h) {
  const s = Math.min(1, 1024 / Math.max(w, h)); let c = cv(Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))); G(c).drawImage(src, 0, 0, c.width, c.height); const [x, y, a, b] = bars(c), q = cv(a, b); G(q).drawImage(c, x, y, a, b, 0, 0, a, b); c = q;
  const th = cv(Math.max(1, Math.round(184 * a / b)), 184); G(th).drawImage(c, 0, 0, th.width, 184); while (c.width > 384 || c.height > 216) { const n = cv(Math.max(192, c.width >> 1), Math.max(108, c.height >> 1)); G(n).drawImage(c, 0, 0, n.width, n.height); c = n; } const o = cv(192, 108), g = G(o); g.drawImage(c, 0, 0, 192, 108); return { px: g.getImageData(0, 0, 192, 108).data, th };
}
const once = (el, ev, ms = 15000) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('映像の読み込みが終わりません')), ms), end = f => { clearTimeout(t); f(); }; el.addEventListener(ev, () => end(res), { once: true }); el.addEventListener('error', () => end(() => rej(new Error('この映像の形式は、このブラウザでは開けません（MP4 の H.264 なら開けます）'))), { once: true }); });
/** f = File か URL。映像は 8 か所から読む */
export async function openMedia(f) {
  const file = typeof f !== 'string', url = file ? URL.createObjectURL(f) : f, name = file ? f.name : url.split('/').pop();
  if (!file || !isVideo(f)) { const el = new Image(); el.src = url; await el.decode().catch(() => { throw new Error('この画像は開けません: ' + name); }); return { name, el, w: el.naturalWidth, h: el.naturalHeight, frames: [frame(el, el.naturalWidth, el.naturalHeight)], url }; }
  const el = Object.assign(document.createElement('video'), { muted: true, loop: true, playsInline: true, preload: 'auto' }), p = once(el, 'loadeddata'); el.src = url; await p; const frames = [], n = 8, w = el.videoWidth, h = el.videoHeight;
  for (let i = 0; i < n; i++) { const s = once(el, 'seeked'); el.currentTime = el.duration * (i + .5) / n; await s; const f = frame(el, w, h); if (f.px.some((v, j) => j % 4 === 1 && v > 24)) frames.push(f); } if (!frames.length) throw new Error('真っ黒なコマしか読めませんでした: ' + name);
  const s = once(el, 'seeked'); el.currentTime = el.duration * .45; await s; return { name, el, w, h, frames, url, video: true };
}
