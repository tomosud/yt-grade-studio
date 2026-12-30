// YouTube のプレイヤーと、そのコマの読み取り。コマはタブの共有 (ブラウザが 1 回だけ許可を聞く) で、プレイヤーの部分だけを読む。どこにも送らない
let api = null;
const loadApi = () => api = api || new Promise((ok, no) => { const s = Object.assign(document.createElement('script'), { src: 'https://www.youtube.com/iframe_api' }); s.onerror = () => { api = null; no(new Error('YouTube につながりません')); }; window.onYouTubeIframeAPIReady = () => ok(window.YT); if (window.YT?.Player) return ok(window.YT); document.head.append(s); });
/** URL か 11 文字の ID → { id, t }。YouTube でなければ null */
export function parse(s) {
  s = String(s).trim(); if (/\s/.test(s)) return null; let u; try { u = new URL(/^https?:/i.test(s) ? s : 'https://' + s); } catch { return null; }
  const h = u.hostname.replace(/^(www|m|music)\./, ''), id = h === 'youtu.be' ? u.pathname.split('/')[1] : /^youtube(-nocookie)?\.com$/.test(h) ? u.searchParams.get('v') || (u.pathname.match(/^\/(?:embed|shorts|live|v)\/([\w-]{11})/) || [])[1] : null;
  if (!id || !/^[\w-]{11}$/.test(id)) return null; const m = (u.searchParams.get('t') || u.searchParams.get('start') || '').match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/) || [];
  return { id, t: (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) };
}
/* YouTube は、再生を始めて数秒、上に題名を重ねる。clean = 題名が消えていて、読んでよい */
const OVER = 4500;
export class Player {
  constructor(box) { this.box = box; this.p = null; this.last = -1; this.dirty = Infinity; }
  get clean() { return performance.now() > this.dirty; }
  state(s) { if (s === 1 && this.last !== 1) this.dirty = performance.now() + OVER; if (s === 2 && !this.clean) this.dirty = Infinity; if (s !== 3) this.last = s; }
  /** 題名の写っていないコマになるまで待つ。今のコマに写っていれば、少し戻して再生し、同じ時刻まで来るのを待つ (最大 14 秒) */
  async settle() { if (this.clean) return; const t = this.time; if (t > 1) this.seek(Math.max(0, t - OVER / 1000 - .7)); this.play(); const t0 = performance.now(); while (!(this.clean && this.playing && this.time >= t) && performance.now() - t0 < 14000) await new Promise(r => setTimeout(r, 25)); }
  async open(id, t = 0) {
    const YT = await loadApi(); this.id = id; this.box.hidden = false;
    this.last = -1; this.dirty = Infinity; this.err = false; this.t = t; if (this.p) { this.p.loadVideoById({ videoId: id, startSeconds: t }); return; }
    const d = document.createElement('div'); this.box.replaceChildren(d);
    this.p = await new Promise((ok, no) => { const p = new YT.Player(d, { width: '100%', height: '100%', videoId: id, playerVars: { mute: 1, start: Math.floor(t), controls: 0, rel: 0, playsinline: 1, fs: 0, disablekb: 1, origin: location.origin },
      events: { onReady: () => { p.mute(); p.playVideo(); ok(p); } /* 自動再生 (autoplay=1) と、始まる前の seekTo は、未開始のまま止まることがある */, onStateChange: e => { this.state(e.data); if (e.data === 1 && t % 1) { const x = t; t = 0; p.seekTo(x, true); } }, onError: e => { if (this.p === p && this.fail(e.data)) return; const m = [101, 150].includes(e.data) ? 'この動画は埋め込みが許可されていません' : e.data === 100 ? 'この動画は見つかりません' : `YouTube がこの動画を再生できません（${e.data}）`; this.onerror?.(new Error(m)); no(new Error(m)); } } }); });
  }
  /** 再生中の一時的な失敗 (5 = プレイヤー側)。続きから読み直す。30 秒のうちに 4 回目なら知らせて、「再生」で読み直す。true = 読み直した */
  fail(code) { if (code !== 5) return false; const now = performance.now(), l = this.failed = (this.failed || []).filter(t => now - t < 30000), again = l.length > 2; l.push(now); this.err = true; if (!again) this.play(); return !again; }
  get playing() { return this.p?.getPlayerState?.() === 1; }
  get time() { const t = this.p?.getCurrentTime?.() || 0; if (this.err) return this.t || 0; return this.t = t; }
  get duration() { return this.p?.getDuration?.() || 0; }
  play() { if (this.err) { this.err = false; this.last = -1; this.dirty = Infinity; this.p?.loadVideoById({ videoId: this.id, startSeconds: this.t || 0 }); } else this.p?.playVideo(); } pause() { this.p?.pauseVideo?.(); } seek(t) { this.dirty = this.playing ? performance.now() + OVER : Infinity; this.p?.seekTo(t, true); }
  close() { try { this.p?.destroy(); } catch { } this.p = null; this.id = null; this.box.hidden = true; this.box.replaceChildren(); }
}
/** 共有したタブのうち、1 つの要素だけを読む。Element Capture (Chrome 132 以降) なら、上に物が重なっていても読める */
export const Cap = {
  stream: null, video: null, el: null, home: null, at: 0, q: Promise.resolve(), over: !!window.RestrictionTarget,
  get on() { return !!this.stream; },
  p: null, start() { return this.stream ? Promise.resolve() : this.p = this.p || this.ask().finally(() => { this.p = null; }); },
  async ask() { // 押したボタンの処理の中で最初に呼ぶ (間に待ちを挟むと、ブラウザが許可を聞かない)
    if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('このブラウザではタブを共有できません。パソコンの Chrome か Edge で開いてください');
    let s; try { s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: false, preferCurrentTab: true, selfBrowserSurface: 'include' }); } catch (e) { throw new Error(e.name === 'NotAllowedError' ? 'タブの共有が許可されなかったので、YouTube のコマを読めません' : 'タブを共有できませんでした（' + e.name + '）'); }
    const tr = s.getVideoTracks()[0]; if (!tr.cropTo && !tr.restrictTo) { tr.stop(); throw new Error('このブラウザでは動画の部分だけを読めません。Chrome か Edge で開いてください'); }
    this.stream = s; this.track = tr; tr.addEventListener('ended', () => this.stop()); const v = this.video = Object.assign(document.createElement('video'), { muted: true, srcObject: s }); await v.play();
    const f = () => { if (this.video !== v) return; this.at = performance.now(); this.onframe?.(); v.requestVideoFrameCallback(f); }; v.requestVideoFrameCallback(f);
  },
  stop() { this.stream?.getTracks().forEach(t => t.stop()); this.stream = this.video = this.el = this.home = null; this.onstop?.(); },
  async aim(el) {
    if (this.el === el) return;
    try { if (this.over && this.track.restrictTo) await this.track.restrictTo(await RestrictionTarget.fromElement(el)); else await this.track.cropTo(await CropTarget.fromElement(el)); }
    catch (e) { this.stop(); throw new Error('別のタブか画面が共有されたようです。もう一度押して「このタブ」を選んでください'); }
    this.el = el; const t0 = performance.now(); // 切り替えた後のコマが届くまで待つ
    await new Promise(ok => { const w = () => this.at > t0 + 120 || performance.now() - t0 > 2500 ? ok() : setTimeout(w, 20); w(); });
  },
  /** 要素 el の今のコマを 1 枚の canvas に写す。終わったら、続けて読む相手 (home) に戻す */
  read(el) { const p = this.q.then(async () => { await this.aim(el); const v = this.video, c = Object.assign(document.createElement('canvas'), { width: v.videoWidth, height: v.videoHeight }); c.getContext('2d').drawImage(v, 0, 0); if (this.home && this.home !== el) await this.aim(this.home); return c; }); this.q = p.catch(() => { }); return p; },
  /** 続けて読む相手を決める (null = やめる) */
  follow(el) { this.home = el; if (!el || !this.stream) return Promise.resolve(); const p = this.q.then(() => this.aim(el)); this.q = p.catch(() => { }); return p; },
};
