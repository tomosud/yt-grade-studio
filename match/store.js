// このブラウザの中だけに残す物 (自分の画像と Keep)。使えないとき (プライベートモードなど) は、開いている間だけ覚える
const mem = { own: new Map(), keep: new Map() }; let D = null;
const open_ = () => D = D || new Promise(ok => { try { const r = indexedDB.open('ytgs_match', 1); r.onupgradeneeded = () => { for (const s of ['own', 'keep']) r.result.createObjectStore(s, { keyPath: 'id' }); }; r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); } catch { ok(null); } });
const run = async (s, mode, f) => { const d = await open_(); if (!d) return null; return new Promise((ok, no) => { const t = d.transaction(s, mode), r = f(t.objectStore(s)); t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error); }); };
export async function all(s) { let l = []; try { l = await run(s, 'readonly', o => o.getAll()) || []; } catch (e) { console.warn(e); } for (const x of l) mem[s].set(x.id, x); return [...mem[s].values()].sort((a, b) => b.t - a.t); }
/** 保存できたら true。容量不足などで残せないときは false (開いている間は使える) */
export async function put(s, x) { mem[s].set(x.id, x); try { return await run(s, 'readwrite', o => o.put(x)) !== null; } catch (e) { console.warn(e); return false; } }
export async function del(s, id) { mem[s].delete(id); try { await run(s, 'readwrite', o => o.delete(id)); } catch (e) { console.warn(e); } }
export async function hash(b) { const h = new Uint8Array(await crypto.subtle.digest('SHA-1', await b.arrayBuffer())); return [...h.slice(0, 10)].map(v => v.toString(16).padStart(2, '0')).join(''); }
