import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
const read=f=>readFileSync(new URL(f,import.meta.url),'utf8');
test('v28 要る/要らない誤爆防止と更新経路',()=>{
 const js=read('../../site/static/app.js'), css=read('../../site/static/app.css'), sh=read('../../起動-Mac.command');
 // 操作列（.side）全体が飛ばない領域
 assert.match(js,/closest\("\.side"\)/);
 // ボタンは常に見え、拡大アニメーションで標的が動かない
 assert.match(css,/\.row \.side \.acts \{[^}]*opacity: \.75/);
 assert.match(css,/\.acts:has\(\.btn:hover\) \{ transform: none/);
 assert.match(css,/fb-up, \.row \.side \.acts \.btn\.fb-down \{ width: 52px/);
 // 起動ファイルは .app を開く前に更新確認し、更新時は作り直す
 assert.ok(sh.indexOf('self-update.mjs') < sh.indexOf('if [ -z "$UPDATED" ]'), '更新確認が先');
 assert.match(sh,/新しい版でアプリを作り直します/);
 // 版の一致
 assert.match(read('../../version.txt').trim(),/^(3[1-9]|[4-9]\d)$/); // 版上げで壊れないよう下限だけ固定（一致は fix-v32 で検査）
 assert.match(read('../src/update-keys.js'),/APP_VERSION = '(3[1-9]|[4-9]\d)'/);
});
