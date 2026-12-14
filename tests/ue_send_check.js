'use strict';
/* Send to UE (橋渡し経由) で UE に送る Python の試験 (UE は要らない):
 *   1. 貼り付けの 1 行 (pyText / pyResetText) は "py " で始まり、入れ先は「選択中 → PPV_YTGrade → 新規」のまま
 *   2. pySendText は "py " なしで、入れ先 (新規 / パス) だけが違い、値と警告の部分は貼り付けと同じ
 *   3. パスの文字 (引用符・バックスラッシュ・日本語・絵文字) は Python の ASCII の文字列になる
 *   4. pyResult が橋渡しの答えから JSON・警告・エラーを取り出す
 *   node tests/ue_send_check.js */
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..');
global.window = global; global.self = global; global.document = { currentScript: null };
global.fetch = async u => { const b = fs.readFileSync(path.join(ROOT, String(u).split('?')[0])); return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; };
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'uegrade.js'), 'utf8'), { filename: 'uegrade.js' });
let fail = 0; const ok = (c, msg) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fail++; };
const P = UEG.DEF(); P.temp = 5200; P.g.gain = [1.1, 1, 0.9, 1.05];
const SEL = "V=[a for a in S.get_selected_level_actors() if isinstance(a,u.PostProcessVolume)] or [a for a in S.get_all_level_actors() if isinstance(a,u.PostProcessVolume) and a.get_actor_label()=='PPV_YTGrade'];";
const paste = UEG.pyText(P, 'filmic'), reset = UEG.pyResetText();
ok(paste.startsWith('py import unreal as u;') && paste.includes(SEL) && paste.includes("V=V or ["), 'paste line: "py " prefix, selected -> PPV_YTGrade -> new');
ok(reset.startsWith('py import unreal as u;') && reset.includes(SEL) && !reset.includes('spawn_actor_from_class'), 'reset line: never creates a volume');
ok(!paste.includes('YTGRADE_RESULT') && !paste.includes('json'), 'paste line: no result line');
const tail = t => t.slice(t.indexOf("X='"), t.includes(';import json;print(') ? t.indexOf(';import json;print(') : undefined); // 値・書き込み・警告・ログの部分
for (const tm of ['filmic', 'aces2', 'aces1']) {
  const base = UEG.pyText(P, tm), nw = UEG.pySendText(P, tm, { new: true }), ex = UEG.pySendText(P, tm, { path: '/Game/M.M:PersistentLevel.PostProcessVolume_1' });
  ok(nw.startsWith('import unreal as u;') && ex.startsWith('import unreal as u;'), `${tm}: send text has no "py " prefix`);
  ok(tail(nw) === tail(base) && tail(ex) === tail(base), `${tm}: values, write, warnings and log are the same text as the paste line`);
  ok(nw.includes(`made for ${UEG.TM[tm].label}`) && nw.includes(`WANT='${UEG.TM[tm].label}'`), `${tm}: carries the tone mapper the values were made for`);
  ok(nw.includes('V=[];') && nw.includes('spawn_actor_from_class') && !nw.includes('get_selected_level_actors'), `${tm}: new -> always spawns, ignores the selection`);
  ok(ex.includes("a.get_path_name()=='/Game/M.M:PersistentLevel.PostProcessVolume_1'") && !ex.includes('spawn_actor_from_class') && !ex.includes('get_selected_level_actors'), `${tm}: path -> that volume only, never spawns`);
  ok(nw.endsWith("print('YTGRADE_RESULT '+json.dumps({'wrote':[[a.get_actor_label(),a.get_path_name()] for a in V]}))"), `${tm}: ends with the result line`);
}
ok(UEG.pySendText(P).includes('V=[];'), 'default target = new');
const odd = UEG.pySendText(P, 'filmic', { path: "a'b\\c\"日本😀\n;import os" });
const lit = odd.slice(odd.indexOf('get_path_name()==') + 17, odd.indexOf('];T=u.Scoped'));
ok(/^'[ -~]*'$/.test(lit) && !/[^\\]'/.test(lit.slice(1, -1)) && !lit.slice(1, -1).includes('\n'), 'odd path: one ASCII Python string, no bare quote or newline');
ok(lit === "'a\\U00000027b\\U0000005cc\"\\U000065e5\\U0000672c\\U0001f600\\U0000000a;import os'", 'odd path: escaped as \\UXXXXXXXX');
const list = UEG.pyListText();
ok(list.startsWith('import unreal as u,json;') && list.includes("'selected':a in E") && !/modify|import_text|spawn|set_editor_property|Transaction/.test(list), 'list text: read only');
const r = UEG.pyResult({ success: true, result: 'None', output: [
  { type: 'Warning', output: 'YT Grade: these values were made for the Filmic tone mapper, but X renders with ACES 2.0\r\n' },
  { type: 'Info', output: 'YT Grade: wrote 26 color grading values (made for Filmic) to X\r\n' },
  { type: 'Info', output: 'YTGRADE_RESULT {"wrote": [["X", "/Game/M.M:PersistentLevel.PostProcessVolume_1"]]}\r\n' }] });
ok(r.ok && r.data.wrote[0][0] === 'X' && r.warnings.length === 1 && r.warnings[0].startsWith('These values were made') && !r.errors.length, 'pyResult: data + warning');
const e = UEG.pyResult({ success: false, result: 'Traceback (most recent call last):\nRuntimeError: boom\n', output: [] });
ok(!e.ok && e.data === null && e.errors.length === 1 && e.errors[0].includes('boom'), 'pyResult: Python error');
ok(UEG.pyResult(null).ok === false && UEG.pyResult({ success: true, output: [{ type: 'Info', output: 'YTGRADE_RESULT {broken' }] }).data === null, 'pyResult: bad input does not throw');
console.log(fail ? `\n${fail} FAILED` : '\nall ok'); process.exit(fail ? 1 : 0);
