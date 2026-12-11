import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync,existsSync} from 'node:fs';
const read=f=>readFileSync(new URL(f,import.meta.url),'utf8');
test('v24 privacy/safety/app launchers',()=>{
 assert.match(read('../src/session.js'),/login-gate v\$\{NUMERIC_VERSION\}/);
 for(const f of ['../../PRIVACY.md','../../SAFETY.md','../../アプリを作る-Mac.command','../../アプリを作る-Windows.bat','../tools/make-hashes.mjs'])assert.ok(existsSync(new URL(f,import.meta.url)),f);
 assert.match(read('../../PRIVACY.md'),/端末内だけ/);assert.match(read('../../SAFETY.md'),/未実施/);
 assert.match(read('../../アプリを作る-Mac.command'),/Applications\/MagnetHub\.app/);
 assert.match(read('../../起動-Mac.command'),/open "\$BUILT_APP"/);
});
