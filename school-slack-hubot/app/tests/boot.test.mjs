import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { bootApp, webStorageBackend, requestWipe } from '../src/boot.js';
import { createKeyProvider, platformKeyProvider, androidKeystoreVault, pcHostVault, KeyVaultUnavailableError } from '../src/key-provider.js';
import { WIPE_CONFIRM } from '../src/local-api.js';

function fakeLocalStorage() {
  const m = new Map();
  return { m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}
function fakeVault() {
  const v = { stored: null, destroyed: 0,
    load: async () => v.stored, save: async (k) => { v.stored = k; }, destroy: async () => { v.stored = null; v.destroyed++; } };
  return v;
}
function env(extra = {}) {
  return { localStorage: fakeLocalStorage(), fetch: async () => { throw new Error('外部送信禁止'); }, ...extra };
}

test('起動時に鍵→暗号化ストア→local-api→fetch ブリッジがつながる（保存は暗号文のみ）', async () => {
  const vault = fakeVault(), e = env();
  await bootApp({ env: e, keyProvider: createKeyProvider(vault) });
  const r = await e.fetch('./api/settings', { method: 'PUT', body: JSON.stringify({ settings: { secret: '個人情報テスト' } }) });
  assert.equal(r.status, 200);
  const g = await (await e.fetch('./api/settings')).json();
  assert.equal(g.settings.secret, '個人情報テスト');
  const dump = [...e.localStorage.m.values()].join('');
  assert.ok(!dump.includes('個人情報テスト'), '平文が保存されている');
  assert.ok(!dump.includes(vault.stored), '鍵が保存領域に出ている');
  const d = await (await e.fetch('./api/dashboard')).json();
  assert.equal(typeof d.total, 'number');
});

test('再起動しても同じ鍵（安全領域）で復号できる', async () => {
  const vault = fakeVault(), ls = fakeLocalStorage();
  const e1 = env({ localStorage: ls });
  await bootApp({ env: e1, keyProvider: createKeyProvider(vault) });
  await e1.fetch('./api/settings', { method: 'PUT', body: JSON.stringify({ settings: { a: 1 } }) });
  const e2 = env({ localStorage: ls });
  await bootApp({ env: e2, keyProvider: createKeyProvider(vault) });
  assert.equal((await (await e2.fetch('./api/settings')).json()).settings.a, 1);
});

test('完全削除: 確認なしは拒否、確認ありでデータと鍵を両方消す', async () => {
  const vault = fakeVault(), e = env({ location: { reloaded: 0, reload() { this.reloaded++; } } });
  const { api } = await bootApp({ env: e, keyProvider: createKeyProvider(vault) });
  await e.fetch('./api/settings', { method: 'PUT', body: JSON.stringify({ settings: { a: 1 } }) });
  const bad = await api.handle('/api/data/wipe', { method: 'POST', body: { confirm: 'yes' } });
  assert.equal(bad.ok, false);
  assert.ok(vault.stored && e.localStorage.m.size > 0);

  e.confirm = () => false;
  assert.equal((await e.magnetHub.wipeAll()).error, 'cancelled');
  assert.ok(vault.stored);

  e.confirm = () => true;
  const r = await e.magnetHub.wipeAll();
  assert.equal(r.ok, true);
  assert.equal(vault.stored, null);
  assert.equal(vault.destroyed, 1);
  assert.equal([...e.localStorage.m.keys()].filter(k => k.startsWith('mh.enc.')).length, 0);
  assert.equal(e.location.reloaded, 1);
  // 削除後は鍵が無いので読めない（エラーとして返る）
  const after = await e.fetch('./api/settings');
  assert.equal(after.status, 423);
});

test('confirm が無い環境では完全削除しない', async () => {
  const vault = fakeVault(), e = env();
  const { api } = await bootApp({ env: e, keyProvider: createKeyProvider(vault) });
  assert.equal((await requestWipe(api, e)).error, 'cancelled');
  assert.ok(vault.stored);
  assert.ok(WIPE_CONFIRM);
});

test('安全領域が無ければ起動失敗（平文フォールバックなし）', async () => {
  const e = env();
  await assert.rejects(bootApp({ env: e }), KeyVaultUnavailableError);
  assert.equal(e.localStorage.m.size, 0);
  assert.throws(() => platformKeyProvider({}), KeyVaultUnavailableError);
});

test('Android Keystore / PC(DPAPI・Keychain) の vault 検出', async () => {
  const calls = [];
  const plugin = { load: async () => ({ key: null }), save: async (o) => calls.push(o), destroy: async () => calls.push('d') };
  assert.equal(androidKeystoreVault({ getPlatform: () => 'web', registerPlugin: () => plugin }), null);
  const v = androidKeystoreVault({ getPlatform: () => 'android', registerPlugin: () => plugin });
  assert.equal(await v.load(), null);
  await v.save('k'); assert.deepEqual(calls[0], { key: 'k' });
  assert.equal(pcHostVault({ keyVault: { kind: 'plain', ...fakeVault() } }), null);
  assert.ok(pcHostVault({ keyVault: { kind: 'dpapi', ...fakeVault() } }));
  assert.ok(pcHostVault({ keyVault: { kind: 'keychain', ...fakeVault() } }));
});

test('安全領域の失敗メッセージに鍵を含めない／JS 側の鍵は取り出し不可', async () => {
  const vault = fakeVault();
  const kp = createKeyProvider(vault);
  const { store } = await bootApp({ env: env(), keyProvider: kp });
  const reloaded = await kp.load();
  assert.equal(reloaded.extractable, false);
  const leaky = createKeyProvider({ load: async () => { throw new Error('KEY=' + vault.stored); }, save: async () => {}, destroy: async () => {} });
  await assert.rejects(leaky.load(), (err) => !String(err.message).includes(vault.stored));
  assert.ok(store);
});

test('index.html は既存 app.js の前に端末内処理を初期化する（見た目の変更なし）', () => {
  const html = readFileSync(new URL('../www/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('<script type="module" src="./src/boot-web.js"></script>'));
  assert.ok(!html.includes('<script src="./app.js"></script>'));
  const boot = readFileSync(new URL('../src/boot-web.js', import.meta.url), 'utf8');
  assert.match(boot, /app\.js/);
});

test('ネイティブ鍵保管は Keystore を使い、ログ出力しない', () => {
  const java = readFileSync(new URL('../android/app/src/main/java/app/magnethub/unofficial/KeyVaultPlugin.java', import.meta.url), 'utf8');
  assert.match(java, /AndroidKeyStore/);
  assert.ok(!/\bLog\.|printStackTrace|System\.out/.test(java));
  const main = readFileSync(new URL('../android/app/src/main/java/app/magnethub/unofficial/MainActivity.java', import.meta.url), 'utf8');
  assert.match(main, /registerPlugin\(KeyVaultPlugin\.class\)/);
});

import { openExternal } from '../src/boot.js';
test('openExternal: Tauriホスト経由で外部ブラウザへ渡す', async () => {
  let got = null;
  const env = { __TAURI__: { core: { invoke: async (cmd, args) => { got = [cmd, args]; } } } };
  assert.equal(await openExternal('https://accounts.google.com/', env), true);
  assert.deepEqual(got, ['open_external', { url: 'https://accounts.google.com/' }]);
  assert.equal(await openExternal('https://accounts.google.com/', { open: () => null }), false);
});

import { GOOGLE_LOGIN_URL } from '../src/boot.js';
test('GoogleログインURL: continueはgoogle.com内のみ（外部だと400）', () => {
  const u = new URL(GOOGLE_LOGIN_URL);
  assert.equal(u.hostname, 'accounts.google.com');
  const cont = new URL(u.searchParams.get('continue'));
  assert.ok(cont.hostname.endsWith('.google.com'));
});
