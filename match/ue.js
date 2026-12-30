// UE へ渡す: 値の文字列を写す、開いている UE に直接入れる。橋渡し (run.bat / YTGradeStudio.exe / ue_bridge.bat) への口は今までのツールと同じ。
// 橋渡しには「UE に送る」を押したときだけつなぐ。UE で動かす Python は ../uegrade.js が作る
const $ = s => document.querySelector(s), LOCAL = location.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const BASES = [...(LOCAL ? [''] : []), ...['8796', '8765'].filter(p => !(LOCAL && location.port === p)).map(p => 'http://127.0.0.1:' + p)], REPO = 'https://github.com/tomosud/yt-grade-studio';
const S = { base: '', ue: null, list: [], vols: [], last: '', lastUE: '', seq: 0, get: null, tas: true }, esc = t => String(t).replace(/[&<"]/g, c => ({ '&': '&amp;', '<': '&lt;', '"': '&quot;' })[c]);
async function call(path, body, ms, base = S.base) {
  const mk = tas => { const o = { method: body ? 'POST' : 'GET', headers: { 'X-YT-Grade-Bridge': '1' }, cache: 'no-store', signal: AbortSignal.timeout(ms) }; if (body) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(body); } if (tas && base) o.targetAddressSpace = 'loopback'; return o; };
  let r; try { r = await fetch(base + path, mk(S.tas)); } catch { if (!S.tas || !base || path !== '/v1/status') throw { net: true }; try { r = await fetch(base + path, mk(false)); S.tas = false; } catch { throw { net: true }; } }
  const j = await r.json().catch(() => null); if (!r.ok || !j) throw { code: j?.error || 'http_' + r.status, message: j?.message }; return j;
}
const show = (html, o = {}) => { $('#usMsg').innerHTML = html; $('#usUE').hidden = !(S.list.length > 1 && o.pick); $('#usTo').hidden = !o.to; $('#usGo').hidden = !o.to; $('#usGo').disabled = !!o.busy; $('#usAgain').hidden = !!o.busy; };
const ol = (h, a) => `${h}<ol>${a.map(t => `<li>${t}</li>`).join('')}</ol>`;
const fail = e => show('<b class="bad">' + esc(e.net ? 'この PC の橋渡しが答えなくなりました。run.bat か YTGradeStudio が動いているか確かめてください' : e.code === 'ue_no_connect' || e.code === 'ue_closed' ? 'UE が答えません。閉じられたか、起動の途中かもしれません' : e.code === 'ue_timeout' ? 'UE の答えが時間内に来ませんでした。UE に確認の窓が出ていないか見てください。値が入ったかどうかも UE で確かめてください' : e.message || 'うまくいきませんでした（' + (e.code || e) + '）') + '</b>');
async function start() {
  const q = ++S.seq, live = () => q === S.seq && $('#ueDlg').open; S.list = []; S.ue = null; show('この PC の橋渡しを探しています…', { busy: true }); let ok = false;
  for (const b of BASES) { try { const j = await call('/v1/status', null, b ? 60000 : 6000, b); if (j.app === 'yt-grade-ue-bridge') { S.base = b; ok = true; break; } } catch { } if (!live()) return; }
  if (!ok) return show(ol('UE への橋渡しが見つかりません。', [`<a href="${REPO}/releases" target="_blank" rel="noopener">YTGradeStudio.exe</a> を起動する（または、このツールのフォルダーの run.bat を開く）`, 'そこで開いたページの「Look Match」から送る', 'この公開ページのまま送るときは、起動したまま「もう一度探す」を押し、ブラウザの問いに「許可」で答える']));
  show('起動中の Unreal Editor を探しています…', { busy: true }); let r; try { r = await call('/v1/instances', null, 15000); } catch (e) { return live() && fail(e); } if (!live()) return; S.list = r.instances || [];
  if (!S.list.length) return show(r.ue_processes === 0 ? 'Unreal Editor が起動していません。プロジェクトを開いてから「もう一度探す」を押してください' : ol('Unreal Editor が答えません。次の設定を確かめてください。', ['UE の Edit → Plugins で <b>Python Editor Script Plugin</b> を有効にする（変えたら UE を再起動）', 'UE の Edit → Project Settings → Plugins → Python で <b>Enable Remote Execution</b> にチェックを入れる', '「もう一度探す」を押す']));
  $('#usUE').innerHTML = '<option value="">どの Unreal Editor に送るか選ぶ…</option>' + S.list.map(d => `<option value="${esc(d.id)}">${esc(d.project_name || '(プロジェクトなし)')} — UE ${esc(String(d.engine_version || '').split('-')[0])}</option>`).join('');
  S.ue = S.list.find(d => d.project_root && d.project_root === S.lastUE) || (S.list.length === 1 ? S.list[0] : null); if (!S.ue) return show(`Unreal Editor が ${S.list.length} つ動いています。`, { pick: true }); $('#usUE').value = S.ue.id; await vols(q);
}
async function vols(q = ++S.seq, keep = '', head = '') {
  const live = () => q === S.seq && $('#ueDlg').open; if (!head) show('レベルの Post Process Volume を読んでいます…', { busy: true, pick: true }); let r; try { r = UEG.pyResult(await call('/v1/run', { id: S.ue.id, code: UEG.pyListText() }, 45000)); } catch (e) { return live() && fail(e); } if (!live()) return; if (!r.ok || !r.data) return fail({ message: r.errors.join(' / ') || 'Post Process Volume の一覧を読めません' });
  S.vols = r.data.volumes || []; const p = S.vols.find(v => v.path === keep) || S.vols.find(v => v.selected) || S.vols.find(v => v.path === S.last) || S.vols.find(v => v.label === 'PPV_YTGrade');
  $('#usVol').innerHTML = '<option value="">＋ 新しい Post Process Volume を追加（全体に効く）</option>' + S.vols.map(v => `<option value="${esc(v.path)}">${esc(v.label)}${v.selected ? '（UE で選択中）' : ''}${v.enabled ? '' : '（無効）'}</option>`).join(''); $('#usVol').value = p ? p.path : '';
  show(head || `<b>${esc(S.ue.project_name || 'Unreal Editor')}</b> の${r.data.level ? 'レベル ' + esc(r.data.level) : '今のレベル'}に送ります。`, { pick: true, to: true });
}
async function send() {
  const q = ++S.seq, path = $('#usVol').value, { P, tm } = S.get(); show('送っています…', { busy: true, to: true, pick: true }); let r; try { r = UEG.pyResult(await call('/v1/run', { id: S.ue.id, code: UEG.pySendText(P, tm, path ? { path } : { new: true }) }, 45000)); } catch (e) { return q === S.seq && fail(e); } if (q !== S.seq) return;
  const w = r.data?.wrote || []; if (!r.ok) return fail({ message: 'UE でエラーが出ました: ' + r.errors.join(' / ') }); if (w.length) { S.last = w[0][1]; S.lastUE = S.ue.project_root || ''; }
  await vols(q, S.last, w.length ? `<b class="good">${esc(w.map(x => x[0]).join('、'))} に入れました。</b> UE の Ctrl+Z で戻せます。レベルは保存していません。${r.warnings.map(x => `<br><span class="bad">${esc(x)}</span>`).join('')}` : '<b class="bad">入れ先が見つからず、何も書きませんでした。</b>選び直してください。');
}
const FMT = [['py', 'Python（UE の Output Log に貼って Enter）', P => UEG.pyText(P.P, P.tm)], ['t3d', '新しい Post Process Volume（レベルの画面に貼る）', P => UEG.t3d(P.P)], ['settings', 'Settings 構造体（1 行）', P => UEG.settingsText(P.P)], ['list', '値の一覧', P => UEG.listText(P.P)]];
export function init(get, toast) {
  S.get = get; const f = $('#ueFmt'), fill = () => { $('#ueText').value = FMT.find(x => x[0] === f.value)[2](get()); }; f.innerHTML = FMT.map(([k, t]) => `<option value="${k}">${t}</option>`).join(''); f.onchange = fill;
  $('#ueCopy').onclick = async () => { try { await navigator.clipboard.writeText($('#ueText').value); toast('UE の値をコピーしました'); } catch { $('#ueText').select(); toast('コピーできませんでした。選んである文字を Ctrl+C で写してください', true); } };
  $('#usGo').onclick = send; $('#usAgain').onclick = start; $('#ueClose').onclick = () => $('#ueDlg').close(); $('#usUE').onchange = e => { S.ue = S.list.find(d => d.id === e.target.value) || null; if (S.ue) vols(); };
  return tab => { fill(); $('#ueDlg').showModal(); $('#ueDlg').classList.toggle('copy', tab === 'copy'); $('.cpy').open = tab === 'copy'; if (tab !== 'copy') start(); else S.seq++; };
}
