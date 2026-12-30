// URL 欄の横の「動画を選ぶ ▾」: 前に作った固定の動画と、最近開いた YouTube の動画をサムネイルつきで選ぶ (Capture の Recent と同じ形)
import { FILMS } from './reel.js';
const KEY = 'ytgs_match_yt', MAX = 12, okId = r => r && /^[\w-]{11}$/.test(r.id) && !FILMS.some(f => f[0] === r.id), clean = l => (Array.isArray(l) ? l : []).filter(okId).slice(0, MAX).map(r => ({ id: r.id, title: typeof r.title === 'string' ? r.title.slice(0, 120) : '' }));
let own = []; try { own = clean(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch { }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(own)); } catch { } }, titles = new Map(), mk = (t, p, ...c) => { const e = Object.assign(document.createElement(t), p); e.append(...c); return e; };
/** 開いた動画を覚える (固定の動画は除く) */
export function note(id) { if (!okId({ id })) return; own = [{ id, title: own.find(r => r.id === id)?.title || titles.get(id) || '' }, ...own.filter(r => r.id !== id)].slice(0, MAX); save(); }
/** 今までの画面 (index.html) で開いた動画。読むだけ。まだ無ければ、保存場所は作らない */
const theirs = () => new Promise(ok => { try { const r = indexedDB.open('yt-grade-studio'); r.onupgradeneeded = () => r.transaction.abort(); r.onerror = r.onblocked = () => ok([]); r.onsuccess = () => { const d = r.result, end = v => { d.close(); ok(clean(v)); }; try { const q = d.transaction('kv').objectStore('kv').get('recent'); q.onsuccess = () => end(q.result); q.onerror = () => end([]); } catch { end([]); } }; } catch { ok([]); } });
const title = async id => { if (!titles.has(id)) { titles.set(id, ''); try { const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id)); titles.set(id, r.ok ? String((await r.json()).title || '').slice(0, 120) : ''); } catch { } } return titles.get(id); };
/** form = URL の欄。now() = 今開いている動画の id、pick(id) = 選んだとき (押した処理の中で呼ぶ) */
export function menu(form, now, pick, tip) {
  const b = mk('button', { type: 'button', className: 'yb', textContent: '動画を選ぶ ▾', title: '前に作った動画と、最近開いた動画から選ぶ' }), p = mk('div', { className: 'yp', hidden: true }); b.setAttribute('aria-expanded', 'false'); form.append(b, p);
  const show = on => { p.hidden = !on; b.classList.toggle('on', on); b.setAttribute('aria-expanded', on); if (on) { p.style.maxHeight = Math.max(200, innerHeight - b.getBoundingClientRect().bottom - 14) + 'px'; draw(); } };
  const row = ({ id, title: t, len, slim, del }) => {
    const im = mk('img', { alt: '', src: `https://i.ytimg.com/vi/${id}/mqdefault.jpg` }), n = mk('span', { textContent: t || 'youtu.be/' + id }), e = mk('button', { type: 'button', className: 'yr' + (slim ? ' slim' : '') + (now() === id ? ' now' : ''), title: tip }, mk('i', {}, im), n);
    im.onerror = () => { im.style.visibility = 'hidden'; }; im.onload = () => { if (im.naturalWidth <= 120) im.onerror(); }; // 無い動画は灰色の小さい絵が返る
    if (len) e.append(mk('small', { textContent: len })); if (del) e.append(mk('b', { textContent: '×', title: 'この一覧から消す' }));
    e.onclick = x => { if (x.target.tagName === 'B') { own = own.filter(r => r.id !== id); save(); return draw(); } show(false); pick(id); };
    if (!t) title(id).then(v => { if (!v) return; n.textContent = v; const o = own.find(r => r.id === id); if (o && !o.title) { o.title = v; save(); } }); return e;
  };
  let run = 0; async function draw() {
    const my = ++run, h = t => mk('div', { className: 'yh', textContent: t }), film = slim => FILMS.filter(f => !!f[3] === slim).map(([id, title, len]) => row({ id, title, len, slim }));
    const put = more => p.replaceChildren(h('前に作った動画'), ...film(false), h('全カット（並び順ちがい）'), ...film(true), h('最近の動画'), ...own.length ? own.map(r => row({ ...r, del: true })) : [mk('div', { className: 'yn', textContent: 'YouTube の URL を開くと、ここに並びます' })], ...more.length ? [h('YT Grade Studio で開いた動画'), ...more.map(r => row(r))] : []);
    put([]); const l = (await theirs()).filter(r => !own.some(o => o.id === r.id)); if (my === run && l.length && !p.hidden) { const y = p.scrollTop; put(l); p.scrollTop = y; }
  }
  b.onclick = () => show(p.hidden); addEventListener('pointerdown', e => { if (!p.hidden && !p.contains(e.target) && e.target !== b) show(false); }); addEventListener('blur', () => { if (!p.hidden && document.activeElement?.tagName === 'IFRAME') show(false); });
  form.addEventListener('keydown', e => { if (p.hidden) return; const l = [...p.querySelectorAll('.yr')], i = l.indexOf(document.activeElement), d = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (e.key === 'Escape') { show(false); b.focus(); } else if (d) l[Math.max(0, Math.min(l.length - 1, i + d))].focus(); else return; e.preventDefault(); e.stopPropagation(); });
}
