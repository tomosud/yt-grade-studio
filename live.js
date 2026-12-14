'use strict';
/* 再生中の追従 (Live): 再生中のコマから逆グレードを推定し続け、画面のフィルタにだけ掛ける「仮の値」。app.js の後に読む。
 *
 * - 一時停止したときの処理と結果は今までと同じ: 止めたコマは app.js の grabRawFrame → dgRun / grRun (今の読み取り経路) で確定する。
 *   仮の値は state に入れない。保存・URL・Send・Keep・UE values・Undo の履歴・既定から動いた印・「効いていない」の知らせは確定の値だけを見る。
 * - 読み取り: ローカルの動画は <video> を直接読む。YouTube はタブ共有の切り出しを Element Capture (#vidWrap だけ。上に重ねた
 *   フィルタは写らない) に切り替えて読む (app.js の capSetMode)。止めたら今の切り出し (cropTo(#stage)) に戻す。
 *   Element Capture が無いブラウザ・タブ共有が無いときは追従しない (今のまま)。
 * - 推定: 一時停止と同じ前処理 (サンプル領域 → 黒帯の除去 → 224) と同じ推定器・つまみ。値は移動平均でならし、
 *   場面の切り替わり (カット) では前の値を捨てる。ホワイトバランスのゲインも同じようにならす。
 * - 負荷: 1 回にかかる時間がメインスレッドの 15% を超えないように間隔を広げる (250ms → 最大 1000ms)。
 * - 表示 (liveViews): 再生中は、一時停止の解析結果を描いている欄も仮の値で描き直す (最大 LIVE_VIEW ごと)。① = LUT の図 2 枚・状態の一言
 *   (WB のゲイン)・手動のときのサムネイル・タブの色の丸、② = SOURCE のサムネイルと流れの図の De-grade の丸。描いている間は「LIVE」の印。
 *   仮の値が消えたら (止めて確定した・タブを替えた・オフにした)、確定の値で描き直す (liveViewsOff)。state には書かない */
const LIVE = {
  nt: null, vid: '', tab: '', // 仮の逆グレード (estimateNeutral と同じ形) と、どの動画・タブの分か
  hold: 0, // 一時停止のあと、自動解析が確定するまで仮の値を出しておく期限 (performance.now)。確定したら liveDrop で 0
  p: null, g: null, sig: null, // ならした推定・WB のゲイン・前のコマの特徴 (カットの検出)
  busy: false, period: 250, next: 0, cost: [], playing: false, shown: false, err: '',
  frame: null, view: '', viewAt: 0, // 最後に読んだコマ (サンプル領域を切り出したもの)・仮の値で描いた欄のタブ・描いた時刻
  stats: { steps: 0, cuts: 0, ms: [], view: [], refs: [] }, refL: null, // 試験・調べもの用 (ms = 読み取り〜推定〜フィルタ、view = 欄の描き直し、refs = [参照画像の描き直しの ms, 枚数])。refL: 参照画像に掛けている仮のルック
};
const LIVE_EMA = 0.25, LIVE_CUT = 0.06, LIVE_MIN = 250, LIVE_MAX = 1000, LIVE_LOAD = 0.15, LIVE_HOLD = 2500, LIVE_STALE = 3000, LIVE_VIEW = 500;

const liveOn = () => true; // 再生中の追従は常にオン (2026-12-13 の決定: 切り替えは無くした。追従できない環境では帯の行に理由を出し、今までどおり一時停止のときだけ)
// 今のタブで追従しない理由 (帯に一言出す)。追従してよいときは ''
function liveWhyNot() {
  if (!video) return 'no video';
  if (PIN.it && curTab() !== 'dg') return 'off while an image is pinned';
  if (PIN.it && !isLocal() && capStream && !CAP.elemOK) return 'off while an image is pinned: this browser cannot read the video under it'; // 固定中は画面を写す経路 (crop) では固定した画像が写る。Element Capture (Chrome 132 以降) のときだけ読む
  if (bypass) return 'off during Bypass';
  if (curTab() === 'dg') return ''; // ① は常に逆グレードする (切り替えは無い)
  return state.dgFirst ? '' : 'off: De-grade first is off';
}
// 今のタブで追従してよいか (再生中かどうかは別): 逆グレードを動画に掛ける設定のときだけ
function liveTab() {
  if (!liveOn() || !video || bypass) return false;
  if (PIN.it) return curTab() === 'dg'; // ① は参照画像を固定中も、再生すれば追従する (Look の図と固定した画像の右側が変わる)。② は今まで通り止める
  if (curTab() === 'dg') return true; // ① は常に逆グレードして追従する (AUTO ANALYZE の Turn off は 2026-12-13 に無くした)
  return state.dgFirst;
}
const livePlaying = () => pOK() && P().getPlayerState() === 1 && !SEEK.drag && !document.hidden;
// コマを読めるか: ローカルの動画は直接、YouTube はタブ共有 (このタブ) + Element Capture
const liveReadable = () => isLocal() ? LP.ok : !!capStream && CAP.elemOK;

// 画面に掛ける仮の逆グレード (app.js の liveNp から呼ぶ)。読み取りの間 (rawView) と、動画・タブが替わった後は出さない
function liveShown() {
  const L = LIVE;
  if (!L.nt || rawView || !video || L.vid !== video.id || L.tab !== curTab() || !liveTab()) return null;
  if (!L.playing && performance.now() > L.hold) return null;
  if (!isLocal() && L.playing && performance.now() - CAP.frameAt > LIVE_STALE) return null; // Element Capture のコマが来ない (動かない場面、または枠が条件を外れた): 古い推定を出し続けない
  return neutralEff(L.nt);
}
// 自動解析が確定した (または読めなかった): 仮の値をやめて確定の値に戻す
function liveDrop() { LIVE.hold = 0; liveSync(); }
function liveReset() { const L = LIVE; L.nt = L.p = L.g = L.sig = null; L.hold = 0; liveSync(); }

// 16x9 の平均色 (0..1)。前のコマとの差が LIVE_CUT を超えたら場面の切り替わり
function liveSig(px) {
  const S = 224, o = new Float32Array(16 * 9 * 3), n = (S / 16) * (S / 9);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const i = (y * S + x) * 3, c = (Math.floor(y * 9 / S) * 16 + Math.floor(x * 16 / S)) * 3; o[c] += px[i]; o[c + 1] += px[i + 1]; o[c + 2] += px[i + 2]; }
  for (let i = 0; i < o.length; i++) o[i] /= n; return o;
}
const liveSigDiff = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };
// 推定のならし: パラメータごとに a + (b - a) * k (cmcMean と同じく、パラメータの空間で混ぜる)
const lerpA = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
const lerpP = (a, b, k) => ({ c1: a.c1.map((c, i) => lerpA(c, b.c1[i], k)), m: lerpA(a.m, b.m, k), b: lerpA(a.b, b.b, k), c2: a.c2.map((c, i) => lerpA(c, b.c2[i], k)) });

// 今のコマを読む (サンプル領域を切り出したもの)。読めなければ null
function liveRead() {
  if (isLocal()) { const s = localFrame(); return s && cropSample(s, 0, 0, s.width, s.height); }
  const v = capVideo; if (CAP.mode !== 'elem' || !v || v.readyState < 2 || !v.videoWidth) return null;
  if (CAP.frameAt <= CAP.at + 50) return null;
  if (PIN.it && !stage.classList.contains('pinmirror')) return null; // 固定中で動画がまだ縮んでいる (読める絵が小さい) // 切り替えの後のコマがまだ来ていない (古いコマには重ねたフィルタが写っている)
  return cropSample(v, 0, 0, v.videoWidth, v.videoHeight); // Element Capture の絵は #vidWrap = 動画の枠そのもの
}

async function liveStep() {
  const L = LIVE, vid = video.id, tab = curTab(), t0 = performance.now();
  L.busy = true; let done = false;
  try {
    const tv = curTime(), c = liveRead(); if (!c) return; // tv: 読んだコマの時刻 (再生した区間の帯に使う)
    const f = dgMakeFrame(c, true); if (f.mean < 0.02) return; // 真っ黒なコマ (読み込み中など) は使わない
    const sig = liveSig(f.px), cut = !L.sig || liveSigDiff(sig, L.sig) > LIVE_CUT; L.sig = sig;
    const method = $('#dgMethod').value, p = await framesP([f], method);
    if (!video || video.id !== vid || curTab() !== tab || !L.playing) return; // 推定の間に動画・タブが替わった・止めた
    const fresh = cut || !L.p || L.vid !== vid || L.tab !== tab;
    if (fresh && L.p) L.stats.cuts++;
    L.p = fresh ? p : lerpP(L.p, p, LIVE_EMA);
    const nt = ntUI(method, L.p, null);
    if (nt.wb !== 'off') { ntWb(nt, [f]); L.g = fresh || !L.g ? nt.wbGain : lerpA(L.g, nt.wbGain, LIVE_EMA); nt.wbGain = L.g; }
    L.nt = nt; L.vid = vid; L.tab = tab; L.err = ''; L.frame = c;
    L.stats.steps++; done = true;
    if (typeof histLive === 'function') histLive(tv, nt, fresh, c); // 再生した区間の帯 (hist.js): カットと数秒ごとにだけ足す (c = 読んだコマ。サムネイルにする)
    applyFilter();
    setTimeout(liveViews, 0); // 欄の描き直しは推定の時間 (負荷の守り) に数えない。別に測る
  } catch (e) { L.err = String(e && e.message || e); console.warn('live step failed', e); }
  finally {
    const ms = performance.now() - t0; L.busy = false;
    if (done) { L.cost.push(ms); if (L.cost.length > 8) L.cost.shift(); L.stats.ms.push(+ms.toFixed(1)); if (L.stats.ms.length > 400) L.stats.ms.shift(); } // 読めなかった回は数えない
    if (L.cost.length) { // 負荷の守り: 重い PC では間隔を広げる。中央値で見る (最初のモデルの読み込みのような 1 回だけの重さには引きずられない)
      const med = [...L.cost].sort((a, b) => a - b)[L.cost.length >> 1];
      L.period = clamp(Math.round(med / LIVE_LOAD), LIVE_MIN, LIVE_MAX);
    }
    L.next = t0 + L.period;
  }
}

// 100ms ごと: 再生しているかを見て、キャプチャの切り出しを合わせ、間隔が来たら推定する
function liveTick() {
  if (typeof state === 'undefined' || typeof $ !== 'function') return; // app.js が読み込めなかった: 何もしない
  const L = LIVE, tab = liveTab(), playing = tab && livePlaying() && !DG.busy, now = performance.now();
  if (L.vid && video && (L.vid !== video.id || L.tab !== curTab()) && !L.busy) liveReset(); // 動画・タブが替わった
  // 再生が止まった: 自動解析が確定するまで (最長 LIVE_HOLD) 仮の値を出しておく。確定しないなら (オフ・読めない) すぐ戻す
  if (L.playing && !playing) {
    const auto = !PIN.it && canRead() && (curTab() === 'dg' ? $('#dgAuto').checked : grAuto()); // 固定中は一時停止の解析をしないので、すぐ確定の値に戻す
    L.hold = auto && pOK() && P().getPlayerState() === 2 ? now + LIVE_HOLD : 0;
  }
  L.playing = playing;
  // YouTube: 共有中は Element Capture (動画の部分だけ) で読む。再生中の追従と、スコープ (止めている間も、処理を計算で掛けて全面を測る) のため。
  // 一時停止の解析・Keep のサムネイルは自分で今の切り出し (crop) に戻して読む。その間 (DG.busy・rawView) は切り替えない。参照画像を固定中は画面を測るので crop
  // ① で固定中も Element Capture (動画は固定した画像の下に元の大きさで置いてある: app.js の pinMirror)。スコープは固定した画像を直接測る。② で固定中は今まで通り crop (画面の固定した画像を測る)
  if (!isLocal() && capStream && !DG.busy && !rawView && !CAP.hold) capSetMode(CAP.elemOK && (!PIN.it || pinMirrorOn()) ? 'elem' : 'crop');
  if (playing && liveReadable() && !L.busy && now >= L.next) liveStep();
  liveSync();
}
setInterval(liveTick, 100);

// 小さいサムネイル 2 枚: 読んだコマ (Original) と、それを仮の逆グレードに通した絵 (17^3 の LUT で)
function liveThumbs(bc, ac, src, np) {
  const W = bc.width, H = bc.height, bx = bc.getContext('2d'), ax = ac.getContext('2d'), k = Math.min(W / src.width, H / src.height);
  const tw = Math.max(1, Math.round(src.width * k)), th = Math.max(1, Math.round(src.height * k)), ox = (W - tw) >> 1, oy = (H - th) >> 1;
  bx.clearRect(0, 0, W, H); ax.clearRect(0, 0, W, H); bx.drawImage(src, ox, oy, tw, th);
  const im = bx.getImageData(ox, oy, tw, th), d = im.data, N = 17, T = CL.lutFromFn(c => CL.cmcApply(np, c), N), o = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) { CL.lutSample(T, N, [d[i] / 255, d[i + 1] / 255, d[i + 2] / 255], o); d[i] = o[0] * 255; d[i + 1] = o[1] * 255; d[i + 2] = o[2] * 255; }
  ax.putImageData(im, ox, oy);
}
// 再生中: 解析結果を描いている欄を仮の値で描き直す (LIVE_VIEW ごとまで)
function liveViews() {
  const L = LIVE, t0 = performance.now(); if (t0 - L.viewAt < LIVE_VIEW) return;
  const np = liveShown(); if (!np || !L.playing) return;
  L.viewAt = t0; const tab = curTab(), nt = L.nt;
  document.body.classList.add('live-view');
  if (tab === 'dg') {
    lutDraw($('#lutLook'), CL.cmcInverseFn(np)); lutDraw($('#lutInv'), c => CL.cmcApply(np, c));
    if (!$('.dgprev').hidden && L.frame) liveThumbs($('#dgBefore'), $('#dgAfter'), L.frame, np);
    const wb = nt.wb && nt.wb !== 'off' && nt.wbGain ? ` White balance gain R ${nt.wbGain[0].toFixed(2)} G ${nt.wbGain[1].toFixed(2)} B ${nt.wbGain[2].toFixed(2)}.` : '';
    $('#dgStatus').textContent = `Live (while playing): ${{ ml: 'ML model', stat: 'Statistical' }[nt.method] || nt.method}.${wb} ` + (PIN.it ? 'An image is pinned: the look follows the small video while it plays, and goes back to the fixed values when paused (paused frames are analyzed after going back to the video).' : 'Pause to analyze the frame and fix the values; only those are kept.');
    $('#tabs [data-tab=dg] .tsw').style.background = swGrad(CL.cmcInverseFn(np));
    liveRefs(np);
    if (PIN.it) { const t1 = performance.now(); pinPaint(L.refL, 800); L.stats.pin = +(performance.now() - t1).toFixed(1); } // 固定した画像の右側 (取り出したルック) も仮の値で (追従中は幅 800 までで描く)
  } else {
    if (!$('#grPrev').hidden && L.frame) { liveThumbs($('#grBefore'), $('#grAfter'), L.frame, np); GRS.pv = 'live'; }
    TT.grad.dg = swGrad(c => CL.cmcApply(np, c)); flowDraw();
  }
  L.view = tab;
  L.stats.view.push(+(performance.now() - t0).toFixed(1)); if (L.stats.view.length > 400) L.stats.view.shift();
}
// ① の参照画像 (一覧・拡大表示) に、仮の値のルックを掛ける。一覧は見えている分だけ描く (全部で 240 枚ほどある)。
// ② の参照画像は今のグレードだけを掛ける (デグレードは関わらない) ので追従は要らない。固定した参照画像は追従しない (固定中は追従がオフ)
function liveRefs(np) {
  if (!REFS.items || REFS.raw) return;
  const t0 = performance.now(), L = CL.lutFromFn(CL.cmcInverseFn(np), 17); L.N = 17; LIVE.refL = L;
  let n = 0; liveRefsSeen();
  for (const it of REFS.items) {
    if (!it.seen) continue;
    refsPaint(it, L); it.live = true; n++;
  }
  const zoom = !$('#refZoom').hidden && !!REFS.hoverSrc; if (zoom) refsZoomPaint(L); // 拡大表示 (元の解像度) は出ているときだけ: 1 回 20ms ほど
  LIVE.stats.refs.push([+(performance.now() - t0).toFixed(1), n, zoom ? 1 : 0]); if (LIVE.stats.refs.length > 400) LIVE.stats.refs.shift();
}
// 一覧のどれが見えているか (it.seen)。位置を毎回読むと配置の計算し直しで 20ms ほどかかるので、IntersectionObserver に見張らせる
let liveIO = null;
function liveRefsSeen() {
  if (!liveIO) liveIO = new IntersectionObserver(es => { for (const e of es) { const it = e.target.liveIt; if (it) it.seen = e.isIntersecting; } });
  for (const it of REFS.items) if (!it.el.liveIt) { it.el.liveIt = it; liveIO.observe(it.el); }
}
// 仮の値が消えた: 欄を確定の値で描き直す
function liveViewsOff() {
  const L = LIVE; if (!L.view) return; const was = L.view; L.view = ''; L.viewAt = 0;
  document.body.classList.remove('live-view');
  dgSync(); GRS.pv = ''; if (curTab() === 'grade') grUI(); TT.key = ''; tabTint();
  if (L.refL || was === 'dg') { L.refL = null; if (PIN.it) pinPaint(); if (REFS.items) { const C = refsLut(); for (const it of REFS.items) if (it.live) { it.live = false; refsPaint(it, C); } refsZoomPaint(C); } }
}

// 表示: 仮の値の出し入れでフィルタを掛け直す。帯の一言 (追従中か・追従しない理由) を合わせる
function liveSync() {
  const L = LIVE, shown = !!liveShown();
  if (shown !== L.shown) { L.shown = shown; const off = applyFilter(); splitDraw(!off); flowDraw(); } // Split のラベルと流れの図も、画面に掛かっているものに合わせる
  if (L.view && !(shown && L.playing)) liveViewsOff(); // 止めた (確定を待つ間も欄は確定の値)・オフ・タブ替え
  const why = liveOn() && video ? liveWhyNot() : '';
  const st = !liveOn() ? '' : why ? why : !liveReadable() ? (isLocal() || capStream ? 'not available in this browser' : 'needs tab sharing')
    : L.playing ? (L.nt && shown ? 'following' : 'starting…') : '';
  for (const e of document.querySelectorAll('.liveSt')) if (e.textContent !== st) e.textContent = st;
  for (const e of document.querySelectorAll('.liveRow')) e.classList.toggle('act', shown && L.playing);
}
