'use strict';
/* 再生した区間の帯 (動画のすぐ下、操作の並びの上)。app.js・live.js の後に読む。
 *
 * - 横は動画全体の時間 (左端 = 先頭、右端 = 終わり)。再生した区間にだけ、そこで推定したルック (中立 → その絵) のチップを並べる。
 *   チップの色は LUT の図の地・タブの丸と同じ作り (グレーの暗 → 明をルックに通した色かぶりを lutCast の 2.5 倍で、lutSw のグレーに足す) を縦にしたもの。
 *   下 = 暗、上 = 明 (図の縦軸と同じ向き)。
 * - 足すとき: 再生中の追従 (live.js) が推定した回のうち、場面の切り替わり (カット) と、同じ場面が続くなら HIST_DT 秒ごと。
 *   一時停止で確定した値 (dgRun / grRun) は別の種類 (fix) で足し、上に白い印を付ける。追従できない環境では fix だけが貯まる。
 *   ② で De-grade first がオフのときは、追従も確定の解析も走らないので貯まらない (帯の表示とクリックは使える)。
 * - クリック: その時刻へ (チップの上ならチップの時刻へ)。±1s のボタンと同じ口 (再生中は再生を続け、一時停止中は止まったコマで解析)。
 * - 長い動画 (1px が 1/HIST_ZMIN 秒より粗い) では、帯の上にマウスを載せると、カーソルの周りを拡大した帯を上に出す (時刻の目盛り付き。クリックで飛ぶ)。
 * - 保存しない (state・URL・Keep・Undo に入れない)。動画ごとにメモリに持ち、動画を読み直したら消す (タブの切り替えでは消さない)。
 *   ① と ② が同じ動画なら同じ帯。1 本あたり HIST_MAX 枚まで (超えたら古く足したものから捨てる)
 * - 事前の帯 (HIST_PRE): 自分たちで作った固定の動画 (Recent の Reference reels と Full collection) は、カットごとのチップとサムネイルを
 *   前もって作って hist/ に置いてある (tools/hist_build.py)。その動画を選ぶと読み込んで、帯を動画の全長ぶん埋める。
 *   事前の帯がある動画では、再生中の追従のチップは足さない (置き換えもしない)。一時停止で確定した値 (fix) は今まで通り別の層で足す
 *   (事前のチップは消さない)。読み込みに失敗したら今まで通り (再生で貯める) */
const HIST = {
  vids: new Map(), cur: null, seq: 0, // 動画 id → チップ (時刻の順)。持つのは ① と ② の動画の分だけ (histVideo)。cur: 今の再生で伸ばしているチップ
  vidNow: null, chAt: -1e9, // 帯が今持っている動画の id・動画が替わった時刻 (performance.now)
  zc: -1, zIn: false, onStrip: false, hideT: 0, ht: -1, hov: null, // 拡大の帯の中心の時刻・拡大の帯 (とつなぎ) の上にいるか・帯の上にいるか・カーソルの時刻・ホバー中のチップ
  stats: { add: [], draw: [], thumb: [] }, // 試験・調べもの用: チップを足す時間 (ms、サムネイルを描くのを含む)・帯を描く時間・サムネイルを描く時間
  bytes: 0, thumbs: 0, // 持っているサムネイル (JPEG) の合計の大きさと枚数
};
const HIST_TW = 112, HIST_TQ = 0.7; // サムネイルの幅 (px) と JPEG の質。1 枚 3〜5KB ほど
const HIST_SETTLE = 700; // 動画が替わってから、追従のチップを足し始めるまでの間 (ms)
const HIST_DT = 2, HIST_NEAR = 0.5, HIST_MAX = 4000, HIST_K = 12, HIST_ZPX = 10, HIST_ZMIN = 4, HIST_JUMP = 1.5;
const histOn = () => !!video && !isStill();
const histDur = () => { if (!pOK()) return 0; const d = P().getDuration ? P().getDuration() : NaN; return Number.isFinite(d) && d > 0 ? d : 0; };
function histList(vid, make) { let h = HIST.vids.get(vid); if (!h && make) { h = []; HIST.vids.set(vid, h); } return h || []; }
// 帯が持つのは、① の動画の分と ② の動画の分だけ (同じ動画なら 1 つを共有)。
// 今のタブで動画を入れ替えた (URL・Recent・ファイル・ドロップ・貼り付け・"Opened this session"・共有リンク・再読み込み): そのタブが持っていた動画の分を消す
// (もう一方のタブが同じ動画を持っていれば残す)。同じ動画を読み直したときもその分を消す。
// タブの切り替え (sw) では消さない: 戻ればそのタブの動画の分がまた出る。prev: 入れ替える前にこのタブが持っていた動画の id
function histVideo(vid, sw, prev) {
  if (!sw && prev) { const o = tabVid[curTab() === 'dg' ? 'grade' : 'dg']; if (prev === vid || !(o && o.id === prev)) histForget(prev); }
  histKeep(); histPreApply(vid);
  if (vid === HIST.vidNow && sw) return;
  HIST.vidNow = vid; HIST.chAt = performance.now(); HIST.cur = null; HIST.hov = null; HIST.ht = -1;
  if (typeof $ === 'function' && $('#histTip')) { histTip(''); histZoomHide(true); histDraw(); }
}
// どのタブも指していない動画の分を捨てる (今出ている動画の分は残す)
function histKeep() {
  const ids = new Set(['dg', 'grade'].map(k => tabVid[k] && tabVid[k].id)); if (video) ids.add(video.id);
  for (const k of [...HIST.vids.keys()]) if (!ids.has(k)) histForget(k);
}
function histForget(vid) { for (const c of histList(vid)) histDrop(c); HIST.vids.delete(vid); }
// チップを捨てる: サムネイル (JPEG と表示用の URL) も手放す
function histDrop(c) {
  c.dead = true; c.tc = null; if (c.url) { if (c.url.startsWith('blob:')) URL.revokeObjectURL(c.url); c.url = ''; }
  if (c.thumb) { HIST.bytes -= c.thumb.size; HIST.thumbs--; c.thumb = null; }
}
// サムネイル: 推定・解析ですでに読んだコマ (何も掛けていない元の絵。サンプル領域の切り出し、448x252 ほどの CPU 側の canvas) を幅 HIST_TW に縮めて持つ。
// 読み取りは増やさない。推定の流れの中では小さい canvas に描くだけ (0.1〜0.3ms)。JPEG にするのは別のスレッド (ワーカーの OffscreenCanvas):
// ページの側の toBlob は、ローカルの動画を再生中だと 1 回 14〜110ms ほどメインスレッドを止めた (この PC の実測)。
// JPEG が届いたら canvas を手放す。届く前にホバーされたら canvas の絵をそのまま出す。ワーカーが使えないブラウザーでは toBlob で書き出す
let histTm = null, histW = null, histWid = 0;
const histCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d', { willReadFrequently: true })]; };
const HIST_WJOB = new Map();
function histWorker() {
  if (histW !== null) return histW;
  try {
    if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap !== 'function') throw 0;
    const src = `onmessage = async e => { const { id, bmp, q } = e.data; try { const oc = new OffscreenCanvas(bmp.width, bmp.height); oc.getContext('2d').drawImage(bmp, 0, 0); bmp.close(); postMessage({ id, b: await oc.convertToBlob({ type: 'image/jpeg', quality: q }) }); } catch (err) { postMessage({ id, b: null }); } };`;
    histW = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    histW.onmessage = e => { const c = HIST_WJOB.get(e.data.id); HIST_WJOB.delete(e.data.id); if (c) histSetThumb(c, e.data.b); };
  } catch (e) { histW = false; }
  return histW;
}
function histSetThumb(c, b) { if (!b || c.dead) return; c.thumb = b; c.tc = null; HIST.bytes += b.size; HIST.thumbs++; }
function histThumb(c, src) {
  if (!src || !src.width || !src.height) return; const t0 = performance.now();
  const w = HIST_TW, h = Math.max(1, Math.round(w * src.height / src.width)), [tc, x] = histCanvas(w, h);
  let from = src;
  if (src.width > w * 4) { if (!histTm || histTm[0].width !== w * 4 || histTm[0].height !== h * 4) histTm = histCanvas(w * 4, h * 4); histTm[1].imageSmoothingQuality = 'low'; histTm[1].drawImage(src, 0, 0, w * 4, h * 4); from = histTm[0]; } // 大きいコマは 4 倍の幅へ粗く縮めてから
  x.imageSmoothingQuality = 'medium'; x.drawImage(from, 0, 0, w, h);
  c.tw = w; c.th = h; c.tc = tc;
  const wk = histWorker();
  if (wk) createImageBitmap(tc).then(bmp => { if (c.dead) { bmp.close(); return; } const id = ++histWid; HIST_WJOB.set(id, c); wk.postMessage({ id, bmp, q: HIST_TQ }, [bmp]); }).catch(() => {});
  else tc.toBlob(b => histSetThumb(c, b), 'image/jpeg', HIST_TQ);
  HIST.stats.thumb.push(+(performance.now() - t0).toFixed(2)); if (HIST.stats.thumb.length > 400) HIST.stats.thumb.shift();
}
const histFmt = t => { t = Math.max(0, Math.floor(t)); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60, p = v => String(v).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`; };
// チップの色: 下 (暗) → 上 (明) の HIST_K 段。ルック = 逆グレードの逆 (① の Look の図と同じ向き)
function histCols(nt) {
  const np = neutralEff(nt), f = np ? CL.cmcInverseFn(np) : (c => c), o = new Uint8ClampedArray(HIST_K * 3);
  for (let i = 0; i < HIST_K; i++) { const v = (i + 0.5) / HIST_K, c = lutSw(lutCast(f, v)[1], v); o[i * 3] = c[0] * 255 + 0.5; o[i * 3 + 1] = c[1] * 255 + 0.5; o[i * 3 + 2] = c[2] * 255 + 0.5; }
  return o;
}
function histAdd(vid, t, nt, kind, src) {
  if (vid !== HIST.vidNow) return null; // 前の動画のコマ
  if (kind !== 'fix' && performance.now() - HIST.chAt < HIST_SETTLE) return null; // 替わった直後の追従: タブ共有の絵が前の動画のままのことがある (確定は解析を始めたときの動画で見る: histFix)
  const t0 = performance.now(), h = histList(vid, true), fix = kind === 'fix';
  for (let i = h.length - 1; i >= 0; i--) { const q = h[i]; if ((q.kind === 'fix') === fix && Math.abs(q.t - t) <= HIST_NEAR) { h.splice(i, 1); histDrop(q); if (q === HIST.cur) HIST.cur = null; } } // 重なる位置は新しいもので置き換え (追従と確定は別々に)
  const c = { t, e: t, kind, cols: histCols(nt), seq: ++HIST.seq };
  let lo = 0, hi = h.length; while (lo < hi) { const m = (lo + hi) >> 1; if (h[m].t <= t) lo = m + 1; else hi = m; } h.splice(lo, 0, c);
  if (h.length - (h.preN || 0) > HIST_MAX) { let k = -1; for (let i = 0; i < h.length; i++) if (h[i].kind !== 'pre' && (k < 0 || h[i].seq < h[k].seq)) k = i; if (h[k] === HIST.cur) HIST.cur = null; histDrop(h[k]); h.splice(k, 1); } // 事前のチップは数えず、捨てない
  if (!fix) { HIST.cur = c; c.vid = vid; }
  histThumb(c, src);
  HIST.stats.add.push(+(performance.now() - t0).toFixed(2)); if (HIST.stats.add.length > 400) HIST.stats.add.shift();
  return c;
}
// live.js の推定のたびに呼ぶ (t = 読んだコマの時刻)。カットと、同じ場面が続くなら HIST_DT 秒ごとにだけ足す
function histLive(t, nt, cut, src) {
  if (!video || t == null) return; const c = HIST.cur, vid = video.id;
  if (histList(vid).pre) return; // 事前の帯がある動画: 追従のチップは足さない
  if (!cut && c && c.vid === vid && t >= c.t && t - c.t < HIST_DT && t <= c.e + HIST_JUMP) return;
  histAdd(vid, t, nt, cut ? 'cut' : 'live', src);
}
// 一時停止で確定した (dgRun / grRun の成功)
function histFix(nt, src, vid, t) { if (!video || !nt || !nt.p || vid !== video.id || t == null) return; histAdd(vid, t, nt, 'fix', src); } // vid・t: 解析を始めたときの動画とコマの時刻 (解析の間に替わったら足さない)

// 250ms ごと: 再生中なら今のチップを伸ばし (飛んだら切る)、帯を描き直す
function histTick() {
  if (typeof state === 'undefined' || typeof $ !== 'function') return;
  const el = $('#hist'), on = histOn(); if (el.hidden === on) { el.hidden = !on; if (!on) histZoomHide(true); }
  if (!on) return;
  if (video.id !== HIST.vidNow) histVideo(video.id, true); // 替わったのを見落とした経路: どのタブも指していない動画の分だけ捨てる
  const c = HIST.cur, t = curTime();
  if (c && (c.vid !== video.id || t == null || t < c.e - 0.25 || t > c.e + HIST_JUMP)) HIST.cur = null; // 動画が替わった・シークで飛んだ
  else if (c && pOK() && P().getPlayerState() === 1 && t > c.e) {
    // 今の再生で通った所にある、前に足した追従のチップは新しいもので置き換える: 通り過ぎたものは捨て、先へはみ出しているもの (一番長い 1 枚) は頭を今の位置まで詰める
    const h = histList(c.vid); let keep = null;
    for (let i = h.length - 1; i >= 0; i--) {
      const q = h[i]; if (q === c || q.kind === 'fix' || q.seq > c.seq || q.t <= c.t || q.t > t) continue;
      if (q.e > t && (!keep || q.e > keep.e)) { if (keep) { histDrop(keep); h.splice(h.indexOf(keep), 1); } keep = q; } else { histDrop(q); h.splice(i, 1); }
    }
    if (keep) keep.t = t;
    c.e = t;
  }
  histDraw();
}
setInterval(histTick, 250);

// 1 本の帯のチップを ImageData に描く: [a, b] 秒を幅 W (device px) に、縦は y0 から H (device px)。確定のチップの最小の幅 minFix、境目を入れる最小の幅 sep。
// 印 (再生位置・カーソル・確定・ホバー中のチップの枠・拡大の範囲) はチップの上には描かない: 帯の上下の段 (histMarks) に置く
function histPaint(cv, a, b, y0, H, minFix, sep) {
  const x = cv.getContext('2d'), W = cv.width, h = histList(video.id), k = W / (b - a), X = t => (t - a) * k;
  const im = x.createImageData(W, H), d = im.data;
  for (let i = 0; i < d.length; i += 4) { d[i] = 5; d[i + 1] = 6; d[i + 2] = 8; d[i + 3] = 255; }
  const col = (c, x0, x1) => {
    x0 = Math.max(0, Math.floor(x0)); x1 = Math.min(W, Math.ceil(x1)); if (x1 <= x0) return;
    for (let y = 0; y < H; y++) { const s = Math.min(HIST_K - 1, Math.floor((1 - (y + 0.5) / H) * HIST_K)) * 3, r = c.cols[s], g = c.cols[s + 1], bl = c.cols[s + 2]; let o = (y * W + x0) * 4;
      for (let xx = x0; xx < x1; xx++, o += 4) { d[o] = r; d[o + 1] = g; d[o + 2] = bl; } }
  };
  const live = h.filter(c => c.kind !== 'fix'), fix = h.filter(c => c.kind === 'fix'), seps = [];
  for (let i = 0; i < live.length; i++) {
    const c = live[i], e = Math.min(c.e, i + 1 < live.length ? live[i + 1].t : Infinity); if (e < a || c.t > b) continue;
    const x0 = X(c.t), x1 = Math.max(x0 + 1, X(e)); col(c, x0, x1); if (sep && x1 - x0 >= sep) seps.push(x0);
  }
  for (const c of fix) { if (c.t < a - 1 || c.t > b + 1) continue; const x0 = X(c.t); col(c, x0 - minFix / 2, x0 + minFix / 2); }
  x.putImageData(im, 0, y0);
  x.fillStyle = '#000a'; for (const s of seps) x.fillRect(Math.round(s), y0, 1, H); // チップの境目 (1px)
  return { X, k, live, fix };
}
// 上下の段の印。y0..y1 = チップの縦の範囲、lt / lb = 上 / 下の段の高さ (device px)。
// 上の段: 今の再生位置 (白の ▼)・カーソル (橙の ▼)。下の段: 今の再生位置 (白の ▲)・カーソル (橙の ▲)・確定のコマ (白の ●)。
// ホバー中のチップは、チップのすぐ上と下に白い線 (チップの色は覆わない)
function histMarks(x, X, fix, y0, y1, lt, lb, r, minW, a, b) {
  const tri = (px, down, s, col) => { x.fillStyle = col; x.beginPath(); if (down) { x.moveTo(px - s, y0 - s - r); x.lineTo(px + s, y0 - s - r); x.lineTo(px, y0 - r); } else { x.moveTo(px - s, y1 + s + r); x.lineTo(px + s, y1 + s + r); x.lineTo(px, y1 + r); } x.fill(); };
  const inR = t => t >= a && t <= b;
  if (HIST.hov && inR(HIST.hov.t)) histMark(x, X, HIST.hov, y0, y1, minW, r);
  x.fillStyle = '#fff'; const dr = Math.max(1.5 * r, Math.min(lb * 0.32, 2.5 * r));
  for (const c of fix) if (inR(c.t)) { x.beginPath(); x.arc(X(c.t), y1 + lb / 2 + 0.5 * r, dr, 0, TAU); x.fill(); } // 確定のコマ
  const t = curTime(), sp = Math.min(lt, lb) * 0.55;
  if (t != null && inR(t)) { tri(X(t), true, sp, '#fff'); tri(X(t), false, sp, '#fff'); } // 今の再生位置
  if (HIST.ht >= 0 && inR(HIST.ht)) { tri(X(HIST.ht), true, sp * 0.8, '#ffb347'); tri(X(HIST.ht), false, sp * 0.8, '#ffb347'); } // カーソルの位置
}
const histSize = cv => { const r = window.devicePixelRatio || 1, w = Math.round(cv.clientWidth * r), hh = Math.round(cv.clientHeight * r); if (cv.width !== w || cv.height !== hh) { cv.width = w; cv.height = hh; } return r; };
// 拡大の帯の幅 (秒)。出さないときは 0
function histSpan() {
  const dur = histDur(), w = $('#histCv').clientWidth; if (!dur || !w || w / dur >= HIST_ZMIN) return 0; // 1px が 1/HIST_ZMIN 秒より細かい: 拡大は要らない
  return Math.min(dur, clamp(Math.round(w / HIST_ZPX), 60, 600));
}
const HS_LT = 6, HS_LB = 6; // 元の帯の上 / 下の段の高さ (css px)。チップの段は残り (style.css の #histCv の高さ - 12)
// 帯を描く。拡大中は、元の帯に拡大している範囲の枠 (上下の段の線と両端)、拡大の帯との間に範囲をつなぐ台形を出す
function histDraw() {
  if (!histOn() || $('#hist').hidden) return;
  const t0 = performance.now(), cv = $('#histCv'), r = histSize(cv), x = cv.getContext('2d'), dur = histDur(), W = cv.width, H = cv.height;
  x.fillStyle = '#0c0c0d'; x.fillRect(0, 0, W, H); if (!dur) return;
  const lt = Math.round(HS_LT * r), lb = Math.round(HS_LB * r), y0 = lt, y1 = H - lb;
  const { X, live, fix } = histPaint(cv, 0, dur, y0, y1 - y0, 2 * r, 0);
  if (!live.length && !fix.length) { x.fillStyle = '#6b707a'; x.font = `${10 * r}px system-ui, sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle';
    const msg = ['Played parts appear here with the look found there — click one to go back', 'Played parts appear here — click to go back', 'Played parts'].find(s => x.measureText(s).width < W - 8 * r);
    if (msg) x.fillText(msg, W / 2, (y0 + y1) / 2 + r); }
  const S = HIST.zc >= 0 && !$('#histZoom').hidden ? histSpan() : 0;
  if (S) { const a = HIST.zc - S / 2, x0 = Math.round(X(a)), x1 = Math.max(x0 + 3 * r, Math.round(X(a + S))); x.fillStyle = '#ffb347'; // 拡大している範囲: 上下の段の線と両端の短い縦線 (縦線も段の中だけ。チップは覆わない)
    x.fillRect(x0, 0, x1 - x0, Math.round(1.5 * r)); x.fillRect(x0, H - Math.round(1.5 * r), x1 - x0, Math.round(1.5 * r)); const e = Math.max(1, Math.round(r)); for (const [ya, yb] of [[0, y0], [y1, H]]) { x.fillRect(x0, ya, e, yb - ya); x.fillRect(x1 - e, ya, e, yb - ya); } }
  histMarks(x, X, fix, y0, y1, lt, lb, r, 3 * r, 0, dur);
  histLink(S, X, r);
  if (S) histZoomDraw(S);
  HIST.stats.draw.push(+(performance.now() - t0).toFixed(2)); if (HIST.stats.draw.length > 400) HIST.stats.draw.shift();
}
// ホバー中のチップの印: チップのすぐ上とすぐ下の段に白い線 (チップのグラデーションは覆わない)。最小の幅 minW
function histMark(x, X, c, y0, y1, minW, r) {
  const list = histList(video.id).filter(q => q.kind !== 'fix'), i = list.indexOf(c), e = c.kind === 'fix' ? c.t : Math.min(c.e, i >= 0 && i + 1 < list.length ? list[i + 1].t : Infinity);
  let x0 = X(c.t), x1 = X(e); if (x1 - x0 < minW) { const m = c.kind === 'fix' ? x0 : (x0 + x1) / 2; x0 = m - minW / 2; x1 = m + minW / 2; }
  const lw = Math.max(1, Math.round(1.5 * r)), g = Math.max(1, Math.round(0.5 * r)), xa = Math.round(x0), w = Math.max(lw, Math.round(x1 - x0));
  x.fillStyle = '#fff'; x.fillRect(xa, y0 - g - lw, w, lw); x.fillRect(xa, y1 + g, w, lw); // 上下の段に白い線 (左右の辺は隣のチップに掛かるので引かない)
}
// 拡大の帯 (上) の両端と、元の帯の範囲の枠 (下) の両端をつなぐ台形
function histLink(S, X, r) {
  const lk = $('#histLink'); lk.hidden = !S; if (!S) return;
  histSize(lk); const x = lk.getContext('2d'), W = lk.width, H = lk.height, a = HIST.zc - S / 2, b0 = X(a), b1 = Math.max(b0 + 3 * r, X(a + S));
  x.clearRect(0, 0, W, H); x.beginPath(); x.moveTo(0, 0); x.lineTo(W, 0); x.lineTo(b1, H); x.lineTo(b0, H); x.closePath();
  x.fillStyle = '#ffb3472b'; x.fill(); x.strokeStyle = '#ffb347aa'; x.lineWidth = r; x.beginPath(); x.moveTo(0.5, 0); x.lineTo(b0, H); x.moveTo(W - 0.5, 0); x.lineTo(b1, H); x.stroke();
  if (HIST.ht >= 0) { const top = (HIST.ht - a) / S * W, bot = X(HIST.ht); x.strokeStyle = '#ffb347'; x.lineWidth = r; x.beginPath(); x.moveTo(top, 0); x.lineTo(bot, H); x.stroke(); } // カーソルの位置どうしも細い線でつなぐ
}
const HZ_TOP = 14, HZ_LT = 8, HZ_LB = 8; // 拡大の帯: 上の目盛り・印の上の段・下の段の高さ (css px)。チップの段は残り (style.css の #histZoom の高さ)
function histZoomDraw(S) {
  const cv = $('#histZc'), r = histSize(cv), x = cv.getContext('2d'), W = cv.width, H = cv.height, a = HIST.zc - S / 2, b = a + S, top = Math.round(HZ_TOP * r), lt = Math.round(HZ_LT * r), lb = Math.round(HZ_LB * r), y0 = top + lt, y1 = H - lb;
  x.fillStyle = '#111214'; x.fillRect(0, 0, W, H);
  const { X, k, fix } = histPaint(cv, a, b, y0, y1 - y0, 8 * r, 4 * r);
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600], st = steps.find(s => s * k >= 80 * r) || 600; // 目盛り: 80px 以上の間隔
  x.font = `${10 * r}px ui-monospace, Consolas, monospace`; x.textBaseline = 'middle'; x.textAlign = 'left';
  for (let s = Math.ceil(a / st) * st; s <= b; s += st) { const px = Math.round(X(s)); x.fillStyle = '#5a5e68'; x.fillRect(px, top - 4 * r, Math.max(1, r), 4 * r); x.fillStyle = '#9aa0aa'; x.fillText(histFmt(s), px + 3 * r, top / 2); }
  histMarks(x, X, fix, y0, y1, lt, lb, r, 8 * r, a, b);
}
// クリックした所から飛ぶ時刻: チップの上ならそのチップの時刻 (確定の印は拡大の帯で ±4px、元の帯で ±0.5px で優先)、空いた所ならその時刻
function histPick(t, sPerPx, fixPx) {
  const h = video ? histList(video.id) : [];
  let best = null; for (const c of h) if (c.kind === 'fix' && Math.abs(c.t - t) <= fixPx * sPerPx && (!best || Math.abs(c.t - t) < Math.abs(best.t - t))) best = c;
  if (best) return best;
  const live = h.filter(c => c.kind !== 'fix');
  for (let i = live.length - 1; i >= 0; i--) { const c = live[i], e = Math.min(c.e, i + 1 < live.length ? live[i + 1].t : Infinity); if (c.t <= t + sPerPx && t <= Math.max(e, c.t + sPerPx)) return c; }
  return null;
}
// その時刻へ (±1s のボタンと同じ口: 一時停止中は止まったまま、そのコマで解析。再生中は再生を続ける)
function histSeek(t) {
  if (!pOK() || isStill()) return;
  const fps = +$('#fps').value, d = histDur(); t = Math.max(0, t); if (d) t = Math.min(t, Math.max(0, d - 1 / fps));
  stepT = t; stepAt = performance.now(); P().seekTo(t, true); HIST.cur = null;
}
// 札: 時刻と種類。チップの上なら、そのコマのサムネイルを上に添える (帯の幅の中に収める)
function histTipImg(c) {
  if (c && c.kind === 'pre' && !c.tc) histPreThumb(c); // 事前のチップ: まとめた画像から切り出す (まだ読んでいなければ読み始め、届いたら札を出し直す)
  const im = $('#histTip img'), ok = !!(c && (c.thumb || c.tc));
  if (ok && !c.url) c.url = c.thumb ? URL.createObjectURL(c.thumb) : c.tc.toDataURL('image/jpeg', HIST_TQ); // JPEG になる前: canvas の絵 (この 1 枚だけ)
  if (ok && c.thumb && c.url.startsWith('data:')) c.url = URL.createObjectURL(c.thumb);
  if (ok) { if (im.getAttribute('src') !== c.url) im.src = c.url; im.style.width = c.tw + 'px'; im.style.height = c.th + 'px'; } // 大きさを先に決める (読み込み前でも札の位置がずれない)
  im.hidden = !ok;
}
function histTip(text, xCss, zoom, c) {
  const tip = $('#histTip'); tip.hidden = !text; HIST.tipA = text ? [text, xCss, zoom, c] : null; if (!text) return;
  tip.querySelector('b').textContent = text; histTipImg(c); const w = $('#hist').clientWidth; tip.style.left = clamp(xCss - tip.offsetWidth / 2, 0, w - tip.offsetWidth) + 'px';
  tip.style.bottom = (zoom ? $('#histZoom').offsetHeight + HIST_GAP + 24 : 22) + 'px';
}
const HIST_GAP = 18; // 拡大の帯と元の帯の間 (つなぎの台形の高さ、css px。style.css の #histZoom の margin-bottom と合わせる)
const histKind = c => !c ? '' : c.kind === 'fix' ? ' · paused (analyzed)' : c.kind === 'cut' ? ' · new scene' : '';
function histZoomHide(now) {
  clearTimeout(HIST.hideT);
  const go = () => { if (HIST.onStrip || HIST.zIn) return; $('#histZoom').hidden = true; HIST.zc = -1; HIST.ht = -1; HIST.hov = null; histTip(''); histPrev(-1); histDraw(); };
  if (now) { HIST.onStrip = HIST.zIn = false; go(); } else HIST.hideT = setTimeout(go, 400);
}
{
  const cv = $('#histCv'), zc = $('#histZc'), lk = $('#histLink'), zoom = $('#histZoom'), off = (e, el) => e.clientX - el.getBoundingClientRect().left;
  const hover = (t, c, xCss, z) => { HIST.ht = t; HIST.hov = c; histTip(histFmt(c ? c.t : t) + histKind(c), xCss, z, c); histPrev(c ? -1 : t); histDraw(); }; // チップが無い所: まだ再生していない所のプレビュー (試作)
  cv.addEventListener('pointermove', e => {
    const dur = histDur(); if (!dur) return; HIST.onStrip = true; clearTimeout(HIST.hideT);
    const mx = off(e, cv), w = cv.clientWidth, t = clamp(mx / w, 0, 1) * dur, S = histSpan();
    // 拡大の帯へ向かって上へ動かしている間は範囲を動かさない (元の帯の 1px は長い動画で 10 秒ほど: 少しの横ずれで狙いのチップが外へ行くので)
    const dx = e.clientX - (HIST.px ?? e.clientX), dy = e.clientY - (HIST.py ?? e.clientY); HIST.px = e.clientX; HIST.py = e.clientY; // 動きの向きは前の位置との差で見る (movementX/Y は 0 のことがある)
    if (dy < 0 && Math.abs(dx) <= -dy * 2) HIST.lock = true; else if (dx || dy) HIST.lock = false; // 上へ動いたら範囲を止め、ほかの向きへ動いたら外す (動きの無い知らせでは変えない: 同じ位置の知らせが続けて来ることがある)
    // 範囲: カーソルの時刻が、拡大の帯でも元の帯と同じ横の位置に来るように取る (真上へ動かせば同じ時刻に乗る。端でも動画の外へはみ出さない)
    if (S) { if (!(HIST.lock && !zoom.hidden && HIST.zc >= 0)) HIST.zc = clamp(t - clamp(mx / w, 0, 1) * S + S / 2, S / 2, dur - S / 2); zoom.hidden = false; } else { zoom.hidden = true; HIST.zc = -1; }
    hover(t, histPick(t, dur / w, 0.5), cv.offsetLeft + mx, !!S);
  });
  cv.addEventListener('pointerleave', () => { HIST.onStrip = false; HIST.px = HIST.py = null; HIST.lock = false; histZoomHide(); });
  cv.addEventListener('click', e => { const dur = histDur(); if (!dur) return; const w = cv.clientWidth, t = clamp(off(e, cv) / w, 0, 1) * dur, c = histPick(t, dur / w, 0.5); histSeek(c ? c.t : t); });
  // つなぎの台形と拡大の帯の上では、範囲は動かない (拡大の帯の中でチップを選んで押せるように)
  for (const el of [zc, lk]) {
    el.addEventListener('pointerenter', () => { HIST.zIn = true; clearTimeout(HIST.hideT); });
    el.addEventListener('pointerleave', () => { HIST.zIn = false; histZoomHide(); });
  }
  zc.addEventListener('pointermove', e => {
    const S = histSpan(); if (!S || HIST.zc < 0) return; HIST.zIn = true; const mx = off(e, zc), w = zc.clientWidth, t = HIST.zc - S / 2 + clamp(mx / w, 0, 1) * S;
    hover(t, histPick(t, S / w, 4), zoom.offsetLeft + mx, true);
  });
  zc.addEventListener('click', e => { const S = histSpan(); if (!S || HIST.zc < 0) return; const w = zc.clientWidth, t = HIST.zc - S / 2 + clamp(off(e, zc) / w, 0, 1) * S, c = histPick(t, S / w, 4); histSeek(c ? c.t : t); });
  window.addEventListener('resize', () => histDraw());
}

/* ---------- 帯のまだ再生していない所のプレビュー (チップが無い位置にホバーしたとき。ローカルの動画だけ) ----------
 * 裏の <video> (SEEK、シークバーのプレビューと同じ) をその時刻へ動かしたコマを札に出す。カーソルが止まって HP_WAIT ms で 1 回だけ読む。
 * YouTube は出さない (時刻だけ): 2 つ目の小さいプレイヤーで試したが、止めたコマに題名・再生ボタン・シークバー・ロゴ・「その他の動画」が
 * 重なって絵の大半が隠れ、埋め込みの最小の大きさ (200x200) と、プレイヤーの表示を隠さない決まりもあるので見送った */
const HP_WAIT = 180;
const HP = { t: -1, timer: 0, at: 0, url: '', shown: -1, stats: { seek: [] } };
function histPrev(t) { // t < 0: 出さない
  clearTimeout(HP.timer); HP.t = t; if (t < 0 || !isLocal()) return;
  if (HP.shown >= 0 && Math.abs(HP.shown - t) < 0.5 && HP.url) histPrevImg(HP.url); else $('#histTip img').hidden = true;
  HP.timer = setTimeout(() => { SEEK.want = t; HP.at = performance.now(); seekWork(); }, HP_WAIT);
}
function histPrevImg(url) { const im = $('#histTip img'); if (im.getAttribute('src') !== url) im.src = url; im.style.width = '160px'; im.style.height = '90px'; im.hidden = false; }
// seekWork (app.js) がホバーの時刻のコマを読んだ
function histPrevGot(t, c) {
  if (HP.t < 0 || Math.abs(HP.t - t) > 0.01 || $('#histTip').hidden) return;
  HP.url = c.toDataURL('image/jpeg', 0.8); HP.shown = t; histPrevImg(HP.url);
  HP.stats.seek.push(+(performance.now() - HP.at).toFixed(0)); if (HP.stats.seek.length > 200) HP.stats.seek.shift();
  const tip = $('#histTip'), w = $('#hist').clientWidth, x = parseFloat(tip.style.left) + tip.offsetWidth / 2; tip.style.left = clamp(x - tip.offsetWidth / 2, 0, w - tip.offsetWidth) + 'px'; // 幅が変わった: 真ん中を保って置き直す
}

/* ---------- 事前の帯 (自分たちで作った固定の動画) ----------
 * hist/shots.json (12 段・サムネイルの大きさ)、hist/shots.bin (ショットごとに 12 段 x RGB)、hist/<id>.json (カットの開始コマの差 dt とショット番号 shot)、
 * hist/t/NNN.webp (サムネイル 10x10 枚を 1 枚に)。固定の動画を選んだときだけ読む (最初の表示を遅くしない)。サムネイルは札に出すときに、その 1 枚の分だけ読む。
 * URL には models/ と同じ ?v= を付ける (VER)。Full collection の 4 本は同じショットの並べ替えなので、ショットの色とサムネイルは共有 */
const HIST_PRE = new Set(['JvvNQRHczp8', 'fLV68MUtQQo', 'QgLiP4N8eyU', 'ifHlbZCW2vM', 'GocnrJFA4gs', 'wZm0GOJwWKs']);
const HPRE = { shots: null, vids: new Map(), sheets: new Map(), stats: { load: [] } };
const histPreURL = f => 'hist/' + f + (typeof VER === 'string' ? VER : '');
const histJSON = u => fetch(u).then(r => { if (!r.ok) throw new Error(u + ' ' + r.status); return r; });
function histPreGet(vid) {
  if (!HIST_PRE.has(vid) || window.HIST_NO_PRE) return Promise.resolve(null); // HIST_NO_PRE: 試験 (tests/hist_check.py) で再生で貯める側を確かめるとき
  if (!HPRE.vids.has(vid)) {
    const t0 = performance.now();
    if (!HPRE.shots) HPRE.shots = Promise.all([histJSON(histPreURL('shots.json')).then(r => r.json()), histJSON(histPreURL('shots.bin')).then(r => r.arrayBuffer())])
      .then(([m, b]) => ({ m, cols: new Uint8Array(b) })).catch(e => { HPRE.shots = null; throw e; });
    HPRE.vids.set(vid, Promise.all([HPRE.shots, histJSON(histPreURL(vid + '.json')).then(r => r.json())]).then(([S, v]) => {
      const n = v.shot.length, t = new Float64Array(n + 1); let f = 0;
      for (let i = 0; i <= n; i++) { f += v.dt[i]; t[i] = f / v.fps; } // t[n] = おわり
      HPRE.stats.load.push(+(performance.now() - t0).toFixed(0));
      return { S, t, shot: v.shot };
    }).catch(e => { console.warn('pre-made strip failed, falling back to collecting while playing', e); HPRE.vids.delete(vid); return null; }));
  }
  return HPRE.vids.get(vid);
}
// 事前の帯をその動画の帯に入れる (追従で足したチップは除く。確定の fix は残す)
function histPreApply(vid) {
  if (!HIST_PRE.has(vid) || window.HIST_NO_PRE || histList(vid).pre) return;
  histPreGet(vid).then(d => {
    if (!d) return;
    const ids = new Set(['dg', 'grade'].map(k => tabVid[k] && tabVid[k].id)); if (video) ids.add(video.id);
    if (!ids.has(vid)) return; // 読む間にどのタブからも外れた
    const h = histList(vid, true); if (h.pre) return;
    const K = d.S.m.k * 3, keep = [];
    for (const c of h) { if (c.kind === 'fix') keep.push(c); else { if (c === HIST.cur) HIST.cur = null; histDrop(c); } }
    h.length = 0; h.push(...keep);
    for (let i = 0; i < d.shot.length; i++) { const s = d.shot[i]; h.push({ t: d.t[i], e: d.t[i + 1], kind: 'pre', shot: s, cols: d.S.cols.subarray(s * K, s * K + K), seq: 0 }); }
    h.sort((a, b) => a.t - b.t); h.pre = true; h.preN = d.shot.length;
    if (vid === HIST.vidNow) histDraw();
  });
}
// 事前のチップのサムネイル: まとめた画像 (sheet 枚四方) から切り出して canvas にする
function histPreThumb(c) {
  HPRE.shots && HPRE.shots.then(({ m }) => {
    const per = m.sheet * m.sheet, n = Math.floor(c.shot / per), j = c.shot % per;
    let g = HPRE.sheets.get(n);
    if (!g) { g = histJSON(histPreURL(`t/${String(n).padStart(3, '0')}.webp`)).then(r => r.blob()).then(b => createImageBitmap(b)).catch(e => { HPRE.sheets.delete(n); throw e; }); HPRE.sheets.set(n, g); }
    return g.then(bmp => {
      if (c.dead || c.tc) return;
      const [tc, x] = histCanvas(m.tw, m.th); x.drawImage(bmp, (j % m.sheet) * m.tw, Math.floor(j / m.sheet) * m.th, m.tw, m.th, 0, 0, m.tw, m.th);
      c.tc = tc; c.tw = m.tw; c.th = m.th;
      if (HIST.hov === c && HIST.tipA) histTip(...HIST.tipA); // 届いた: 札を出し直す
    });
  }).catch(e => console.warn('pre-made thumbnail failed', e));
}
