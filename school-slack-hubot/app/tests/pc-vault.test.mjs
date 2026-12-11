import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPcVault } from '../src/pc-vault.js';
import { pcHostVault } from '../src/key-provider.js';

test('mac Keychain vault: load/save/destroy が security を呼ぶ', async () => {
  const calls = [];
  const exec = async (f, a) => { calls.push([f, a]); return a[0] === 'find-generic-password' ? 'a2V5\n' : ''; };
  const v = createPcVault({ platform: 'darwin', exec });
  assert.equal(v.kind, 'keychain');
  assert.equal(await v.load(), 'a2V5');
  await v.save('a2V5'); await v.destroy();
  assert.equal(calls.length, 3);
  assert.equal(pcHostVault({ keyVault: v }), v);
});

test('windows DPAPI vault: 鍵は stdin、暗号文パスのみ', async () => {
  const calls = [];
  const exec = async (f, a, input) => { calls.push({ f, a, input }); return ''; };
  const v = createPcVault({ platform: 'win32', exec, cipherPath: 'C:\\app\\key.dpapi' });
  assert.equal(v.kind, 'dpapi');
  await v.save('c2VjcmV0');
  assert.equal(calls[0].input, 'c2VjcmV0');
  assert.ok(!calls[0].a.join(' ').includes('c2VjcmV0'));
  await v.destroy();
});

test('未対応OS・exec無しは失敗（平文フォールバックなし）', () => {
  assert.throws(() => createPcVault({ platform: 'linux', exec: async () => '' }));
  assert.throws(() => createPcVault({ platform: 'darwin' }));
});

test('設定画面に完全削除ボタンがある', () => {
  const js = readFileSync(new URL('../../site/static/app.js', import.meta.url), 'utf8');
  assert.ok(js.includes('id="wipe-all"'));
  assert.ok(js.includes('window.magnetHub?.wipeAll'));
});
