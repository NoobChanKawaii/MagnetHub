import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installTauriHost } from '../src/pc-host.js';
import { pcHostVault } from '../src/key-provider.js';

test('Tauri vault を magnetHubHost に注入し key-provider が受け付ける', async () => {
  const calls = [];
  const invoke = async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === 'vault_kind') return 'keychain';
    if (cmd === 'vault_load') return 'a2V5';
    return null;
  };
  const env = {};
  assert.equal(await installTauriHost(env, invoke), true);
  const v = pcHostVault(env.magnetHubHost);
  assert.equal(v.kind, 'keychain');
  assert.equal(await v.load(), 'a2V5');
  await v.save('a2V5'); await v.destroy();
  assert.deepEqual(calls.map(c => c[0]), ['vault_kind', 'vault_load', 'vault_save', 'vault_destroy']);
});

test('Tauriでない/安全領域なしでは注入しない（平文フォールバックなし）', async () => {
  assert.equal(await installTauriHost({}, undefined), false);
  const env = {};
  assert.equal(await installTauriHost(env, async () => 'none'), false);
  assert.equal(env.magnetHubHost, undefined);
  assert.equal(await installTauriHost({}, async () => { throw new Error('x'); }), false);
});
