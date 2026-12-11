import { test } from 'node:test';
import assert from 'node:assert';
import { SecureStore, exportKeyRaw, importKeyRaw } from '../src/secure-store.js';
import { createRunCheck, webviewFetchers, consumePendingCheck } from '../src/run-check.js';

async function fixture() {
  const map = new Map(); let savedKey = null;
  const store = new SecureStore(
    { get: async k => map.get(k) ?? null, set: async (k, v) => map.set(k, v),
      delete: async k => map.delete(k), keys: async () => [...map.keys()] },
    { load: async () => savedKey ? importKeyRaw(savedKey) : null,
      save: async k => { savedKey = await exportKeyRaw(k); },
      destroy: async () => { savedKey = null; } });
  await store.init();
  return { map, store };
}
const NOW = '2026-12-11T06:00:00+09:00';
const ts = Math.floor(Date.parse(NOW) / 1000);

test('runCheck: 未設定では収集せず項目も作らない', async () => {
  const { store } = await fixture();
  const r = await createRunCheck({ store, fetchers: { slack: async () => [{ id: '1', title: 'x' }] } })();
  assert.equal(r.ok, false); assert.equal(r.error, 'not-configured');
  assert.equal(await store.get('items'), null);
});

test('runCheck: 有効ソースのみ収集→暗号化保存、無効ソースは呼ばない', async () => {
  const { map, store } = await fixture();
  await store.set('collect_config', { enabled: { slack: true, gmail: false } });
  let gmailCalled = false;
  const runCheck = createRunCheck({ store, opt: { nowIso: NOW }, fetchers: {
    slack: async () => [{ id: 's1', title: 'レポート提出期限', body: '12月15日までに提出', channel: 'info_x', sender: 'staff_info', score: 90, ts, created_at: NOW }],
    gmail: async () => { gmailCalled = true; return []; },
  } });
  const r = await runCheck('periodic');
  assert.equal(r.ok, true); assert.equal(gmailCalled, false);
  assert.equal(r.status.slack.count, 1);
  assert.ok(![...map.values()].join('').includes('レポート')); // 平文保存なし
  const r2 = await runCheck('periodic');
  assert.equal(r2.newImportant, 0); // 再通知なし
});

test('webviewFetchers: プラグイン不在はnull、ログイン切れを通す', async () => {
  assert.equal(webviewFetchers({}), null);
  const env = { Capacitor: { Plugins: { MagnetCollect: {
    fetch: async ({ source }) => source === 'slack' ? { loginRequired: true } : { items: [{ id: '1' }] },
    consumePendingCheck: async () => ({ pending: true }),
  } } } };
  const f = webviewFetchers(env);
  assert.deepEqual(await f.slack(), { loginRequired: true });
  assert.equal((await f.gmail()).length, 1);
  assert.equal(await consumePendingCheck(env), true);
  assert.equal(await consumePendingCheck({}), false);
});
