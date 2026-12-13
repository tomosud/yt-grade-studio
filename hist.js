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
 *   ① と ② が同じ動画なら同じ帯。1 本あたり HIST_MAX 枚まで (超えたら古く足したものから捨てる) */
const HIST = {
  vids: new Map(), cur: null, seq: 0, // 動画 id → チップ (時刻の順)。cur: 今の再生で伸ばしているチップ
  zc: -1, zIn: false, onStrip: false, hideT: 0, ht: -1, hov: null, // 拡大の帯の中心の時刻・拡大の帯 (とつなぎ) の上にいるか・帯の上にいるか・カーソルの時刻・ホバー中のチップ
  stats: { add: [], draw: [] }, // 試験・調べもの用: チップを足す時間 (ms)・帯を描く時間 (ms)
};
const HIST_DT = 2, HIST_NEAR = 0.5, HIST_MAX = 4000, HIST_K = 12, HIST_ZPX = 10, HIST_ZMIN = 4, HIST_JUMP = 1.5;
const histOn = () => !!video && !isStill();
const histDur = () => { if (!pOK()) return 0; const d = P().getDuration ? P().getDuration() : NaN; return Number.isFinite(d) && d > 0 ? d : 0; };
function histList(vid, make) { let h = HIST.vids.get(vid); if (!h && make) { h = []; HIST.vids.set(vid, h); } return h || []; }
// 動画を読み直した (タブの切り替えではない): その動画の帯を消し、どのタブも指していない動画の帯も捨てる。
// もう一方のタブが同じ動画を持っているなら消さない (① と ② で同じ帯を共有している: ② で ① の動画を開いた、など)
function histClear(vid) {
  const ot = tabVid[curTab() === 'dg' ? 'grade' : 'dg'];
  if (!(ot && ot.id === vid)) HIST.vids.delete(vid); HIST.cur = null;
  for (const k of [...HIST.vids.keys()]) if (!Object.values(tabVid).some(v => v && v.id === k)) HIST.vids.delete(k);
  histDraw();
}
const histFmt = t => { t = Math.max(0, Math.floor(t)); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60, p = v => String(v).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`; };
// チップの色: 下 (暗) → 上 (明) の HIST_K 段。ルック = 逆グレードの逆 (① の Look の図と同じ向き)
function histCols(nt) {
  const np = neutralEff(nt), f = np ? CL.cmcInverseFn(np) : (c => c), o = new Uint8ClampedArray(HIST_K * 3);
  for (let i = 0; i < HIST_K; i++) { const v = (i + 0.5) / HIST_K, c = lutSw(lutCast(f, v)[1], v); o[i * 3] = c[0] * 255 + 0.5; o[i * 3 + 1] = c[1] * 255 + 0.5; o[i * 3 + 2] = c[2] * 255 + 0.5; }
  return o;
}
function histAdd(vid, t, nt, kind) {
  const t0 = performance.now(), h = histList(vid, true), fix = kind === 'fix';
  for (let i = h.length - 1; i >= 0; i--) { const q = h[i]; if ((q.kind === 'fix') === fix && Math.abs(q.t - t) <= HIST_NEAR) { h.splice(i, 1); if (q === HIST.cur) HIST.cur = null; } } // 重なる位置は新しいもので置き換え (追従と確定は別々に)
  const c = { t, e: t, kind, cols: histCols(nt), seq: ++HIST.seq };
  let lo = 0, hi = h.length; while (lo < hi) { const m = (lo + hi) >> 1; if (h[m].t <= t) lo = m + 1; else hi = m; } h.splice(lo, 0, c);
  if (h.length > HIST_MAX) { let k = 0; for (let i = 1; i < h.length; i++) if (h[i].seq < h[k].seq) k = i; if (h[k] === HIST.cur) HIST.cur = null; h.splice(k, 1); }
  if (!fix) { HIST.cur = c; c.vid = vid; }
  HIST.stats.add.push(+(performance.now() - t0).toFixed(2)); if (HIST.stats.add.length > 400) HIST.stats.add.shift();
  return c;
}
// live.js の推定のたびに呼ぶ (t = 読んだコマの時刻)。カットと、同じ場面が続くなら HIST_DT 秒ごとにだけ足す
function histLive(t, nt, cut) {
  if (!video || t == null) return; const c = HIST.cur, vid = video.id;
  if (!cut && c && c.vid === vid && t >= c.t && t - c.t < HIST_DT && t <= c.e + HIST_JUMP) return;
  histAdd(vid, t, nt, cut ? 'cut' : 'live');
}
// 一時停止で確定した (dgRun / grRun の成功)
function histFix(nt) { if (!video || !nt || !nt.p) return; const t = curTime(); if (t == null) return; histAdd(video.id, t, nt, 'fix'); }

// 250ms ごと: 再生中なら今のチップを伸ばし (飛んだら切る)、帯を描き直す
function histTick() {
  if (typeof state === 'undefined' || typeof $ !== 'function') return;
  const el = $('#hist'), on = histOn(); if (el.hidden === on) { el.hidden = !on; if (!on) histZoomHide(true); }
  if (!on) return;
  const c = HIST.cur, t = curTime();
  if (c && (c.vid !== video.id || t == null || t < c.e - 0.25 || t > c.e + HIST_JUMP)) HIST.cur = null; // 動画が替わった・シークで飛んだ
  else if (c && pOK() && P().getPlayerState() === 1 && t > c.e) {
    // 今の再生で通った所にある、前に足した追従のチップは新しいもので置き換える: 通り過ぎたものは捨て、先へはみ出しているもの (一番長い 1 枚) は頭を今の位置まで詰める
    const h = histList(c.vid); let keep = null;
    for (let i = h.length - 1; i >= 0; i--) {
      const q = h[i]; if (q === c || q.kind === 'fix' || q.seq > c.seq || q.t <= c.t || q.t > t) continue;
      if (q.e > t && (!keep || q.e > keep.e)) { if (keep) h.splice(h.indexOf(keep), 1); keep = q; } else h.splice(i, 1);
    }
    if (keep) keep.t = t;
    c.e = t;
  }
  histDraw();
}
setInterval(histTick, 250);

// 1 本の帯を ImageData に描く: [a, b] 秒を幅 W (device px) に。チップの最小の幅 minW (device px)
function histPaint(cv, a, b, y0, minFix, sep) {
  const x = cv.getContext('2d'), W = cv.width, H = cv.height - y0, h = histList(video.id), k = W / (b - a), X = t => (t - a) * k;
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
  x.fillStyle = '#000a'; for (const s of seps) x.fillRect(Math.round(s), y0, 1, H); // チップの境目
  x.fillStyle = '#fff'; for (const c of fix) { if (c.t < a - 1 || c.t > b + 1) continue; const x0 = X(c.t); x.fillRect(Math.round(x0 - minFix / 2), y0, Math.max(2, Math.round(minFix)), Math.max(2, Math.round(H * 0.14))); } // 確定の印: 上の白い帯
  return { X, k, live, fix };
}
const histSize = cv => { const r = window.devicePixelRatio || 1, w = Math.round(cv.clientWidth * r), hh = Math.round(cv.clientHeight * r); if (cv.width !== w || cv.height !== hh) { cv.width = w; cv.height = hh; } return r; };
// 拡大の帯の幅 (秒)。出さないときは 0
function histSpan() {
  const dur = histDur(), w = $('#histCv').clientWidth; if (!dur || !w || w / dur >= HIST_ZMIN) return 0; // 1px が 1/HIST_ZMIN 秒より細かい: 拡大は要らない
  return Math.min(dur, clamp(Math.round(w / HIST_ZPX), 60, 600));
}
// 帯を描く。拡大中は、元の帯に拡大している範囲の枠、拡大の帯との間に範囲をつなぐ台形を出す。
// カーソルの時刻 (HIST.ht) の縦線とホバー中のチップ (押すと飛ぶ先、HIST.hov) の白い枠は、両方の帯に出す。今の再生位置 (白い線) も両方
function histDraw() {
  if (!histOn() || $('#hist').hidden) return;
  const t0 = performance.now(), cv = $('#histCv'), r = histSize(cv), x = cv.getContext('2d'), dur = histDur(), W = cv.width, H = cv.height;
  if (!dur) { x.fillStyle = '#050608'; x.fillRect(0, 0, W, H); return; }
  const { X, live, fix } = histPaint(cv, 0, dur, 0, 2 * r, 0), t = curTime();
  if (!live.length && !fix.length) { x.fillStyle = '#6b707a'; x.font = `${10 * r}px system-ui, sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle';
    const msg = ['Played parts appear here with the look found there — click one to go back', 'Played parts appear here — click to go back', 'Played parts'].find(s => x.measureText(s).width < W - 8 * r);
    if (msg) x.fillText(msg, W / 2, H / 2 + r); }
  const S = HIST.zc >= 0 && !$('#histZoom').hidden ? histSpan() : 0;
  if (S) { const a = HIST.zc - S / 2, x0 = Math.round(X(a)), x1 = Math.max(x0 + 3 * r, Math.round(X(a + S))); x.fillStyle = '#ffb34733'; x.fillRect(x0, 0, x1 - x0, H); x.strokeStyle = '#ffb347'; x.lineWidth = 2 * r; x.strokeRect(x0 + r, r, x1 - x0 - 2 * r, H - 2 * r); } // 拡大している範囲 (明るい縁)
  if (HIST.hov) histMark(x, X, HIST.hov, 0, H, 3 * r, r);
  if (t != null) { x.fillStyle = '#fff'; x.fillRect(Math.round(X(t) - r), 0, Math.max(2, Math.round(2 * r)), H); } // 今の再生位置
  if (HIST.ht >= 0) { x.fillStyle = '#ffb347'; x.fillRect(Math.round(X(HIST.ht) - r / 2), 0, Math.max(1, Math.round(r)), H); } // カーソルの位置
  histLink(S, X, r);
  if (S) histZoomDraw(S);
  HIST.stats.draw.push(+(performance.now() - t0).toFixed(2)); if (HIST.stats.draw.length > 400) HIST.stats.draw.shift();
}
// ホバー中のチップの白い枠 (最小の幅 minW)
function histMark(x, X, c, y0, h, minW, r) {
  const list = histList(video.id).filter(q => q.kind !== 'fix'), i = list.indexOf(c), e = c.kind === 'fix' ? c.t : Math.min(c.e, i >= 0 && i + 1 < list.length ? list[i + 1].t : Infinity);
  let x0 = X(c.t), x1 = X(e); if (x1 - x0 < minW) { const m = c.kind === 'fix' ? x0 : (x0 + x1) / 2; x0 = m - minW / 2; x1 = m + minW / 2; }
  x.strokeStyle = '#000'; x.lineWidth = 3 * r; x.strokeRect(Math.round(x0) + r, y0 + r, Math.round(x1 - x0) - 2 * r, h - 2 * r);
  x.strokeStyle = '#fff'; x.lineWidth = 1.5 * r; x.strokeRect(Math.round(x0) + r, y0 + r, Math.round(x1 - x0) - 2 * r, h - 2 * r);
}
// 拡大の帯 (上) の両端と、元の帯の範囲の枠 (下) の両端をつなぐ台形
function histLink(S, X, r) {
  const lk = $('#histLink'); lk.hidden = !S; if (!S) return;
  histSize(lk); const x = lk.getContext('2d'), W = lk.width, H = lk.height, a = HIST.zc - S / 2, b0 = X(a), b1 = Math.max(b0 + 3 * r, X(a + S));
  x.clearRect(0, 0, W, H); x.beginPath(); x.moveTo(0, 0); x.lineTo(W, 0); x.lineTo(b1, H); x.lineTo(b0, H); x.closePath();
  x.fillStyle = '#ffb3472b'; x.fill(); x.strokeStyle = '#ffb347aa'; x.lineWidth = r; x.beginPath(); x.moveTo(0.5, 0); x.lineTo(b0, H); x.moveTo(W - 0.5, 0); x.lineTo(b1, H); x.stroke();
  if (HIST.ht >= 0) { const top = (HIST.ht - a) / S * W, bot = X(HIST.ht); x.strokeStyle = '#ffb347'; x.lineWidth = r; x.beginPath(); x.moveTo(top, 0); x.lineTo(bot, H); x.stroke(); } // カーソルの位置どうしも細い線でつなぐ
}
const HZ_TOP = 14; // 拡大の帯の上の目盛りの高さ (css px)
function histZoomDraw(S) {
  const cv = $('#histZc'), r = histSize(cv), x = cv.getContext('2d'), W = cv.width, a = HIST.zc - S / 2, b = a + S, top = Math.round(HZ_TOP * r);
  x.fillStyle = '#111214'; x.fillRect(0, 0, W, top);
  const { X, k } = histPaint(cv, a, b, top, 8 * r, 4 * r), t = curTime();
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600], st = steps.find(s => s * k >= 80 * r) || 600; // 目盛り: 80px 以上の間隔
  x.font = `${10 * r}px ui-monospace, Consolas, monospace`; x.textBaseline = 'middle'; x.textAlign = 'left';
  for (let s = Math.ceil(a / st) * st; s <= b; s += st) { const px = Math.round(X(s)); x.fillStyle = '#5a5e68'; x.fillRect(px, top - 4 * r, Math.max(1, r), 4 * r); x.fillStyle = '#9aa0aa'; x.fillText(histFmt(s), px + 3 * r, top / 2); }
  if (HIST.hov) histMark(x, X, HIST.hov, top, cv.height - top, 8 * r, r);
  if (t != null && t >= a && t <= b) { x.fillStyle = '#fff'; x.fillRect(Math.round(X(t) - r), top, Math.max(2, Math.round(2 * r)), cv.height - top); }
  if (HIST.ht >= a && HIST.ht <= b) { const px = Math.round(X(HIST.ht)); x.fillStyle = '#ffb347'; x.fillRect(px - Math.round(r / 2), 0, Math.max(1, Math.round(r)), cv.height); x.beginPath(); x.moveTo(px - 4 * r, 0); x.lineTo(px + 4 * r, 0); x.lineTo(px, 5 * r); x.fill(); } // カーソルの位置 (上に ▼)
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
function histTip(text, xCss, zoom) {
  const tip = $('#histTip'); tip.hidden = !text; if (!text) return;
  tip.textContent = text; const w = $('#hist').clientWidth; tip.style.left = clamp(xCss - tip.offsetWidth / 2, 0, w - tip.offsetWidth) + 'px';
  tip.style.bottom = (zoom ? $('#histZoom').offsetHeight + HIST_GAP + 24 : 22) + 'px';
}
const HIST_GAP = 18; // 拡大の帯と元の帯の間 (つなぎの台形の高さ、css px。style.css の #histZoom の margin-bottom と合わせる)
const histKind = c => !c ? '' : c.kind === 'fix' ? ' · paused (analyzed)' : c.kind === 'cut' ? ' · new scene' : '';
function histZoomHide(now) {
  clearTimeout(HIST.hideT);
  const go = () => { if (HIST.onStrip || HIST.zIn) return; $('#histZoom').hidden = true; HIST.zc = -1; HIST.ht = -1; HIST.hov = null; histTip(''); histDraw(); };
  if (now) { HIST.onStrip = HIST.zIn = false; go(); } else HIST.hideT = setTimeout(go, 400);
}
{
  const cv = $('#histCv'), zc = $('#histZc'), lk = $('#histLink'), zoom = $('#histZoom'), off = (e, el) => e.clientX - el.getBoundingClientRect().left;
  const hover = (t, c, xCss, z) => { HIST.ht = t; HIST.hov = c; histTip(histFmt(c ? c.t : t) + histKind(c), xCss, z); histDraw(); };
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
