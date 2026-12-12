import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { APP_VERSION, LOGIN_GATE_EVERY_LAUNCH, login, getSession } from '../src/session.js';
import { createLocalApi } from '../src/local-api.js';
const here = new URL('.', import.meta.url);
const read = (p) => readFileSync(new URL(p, here), 'utf8');
const fakeStore = () => { const m = new Map(); return { m, set: async (k, v) => m.set(k, v), get: async (k) => m.get(k) ?? null, delete: async (k) => m.delete(k), wipeAll: async () => m.clear() }; };

test('v20: 毎回ログインなし（リリース版・既存セッション維持）', async () => {
  assert.match(APP_VERSION, /^2026-12-11 login-gate v\d+$/); // 正式版から表示版（内部-40）
  assert.equal(LOGIN_GATE_EVERY_LAUNCH, false);
  const s = fakeStore(); await login(s, { email: 'a@nnn.ed.jp' });
  assert.ok(await getSession(s), '再起動相当でもセッションが残る');
  assert.match(read('../www/src/session.js'), /login-gate v\$\{DISPLAY_VERSION\}`/);
});

test('v22: Muse連携と詳細検索は削除済み', async () => {
  const store = fakeStore(); await login(store, { email: 'a@nnn.ed.jp' });
  const api = createLocalApi({ store });
  assert.equal((await api.handle('/api/search', { method: 'POST', body: { q: '提出' } })).ok, false);
  assert.equal((await api.handle('/api/outbox')).ok, false);
  const d = await api.handle('/api/dashboard');
  assert.equal(d.outbox, undefined); assert.equal(d.muse_enabled, undefined);
  const st = await api.handle('/api/settings');
  assert.equal(st.settings.muse, undefined);
  assert.equal(st.settings.notify.auto_queue_to_muse, undefined);
  for (const f of ['../www/index.html', '../www/app.js', '../src/local-api.js', '../src-tauri/src/main.rs', '../src-tauri/src/collect.js']) {
    assert.doesNotMatch(read(f), /Muse|詳細検索|outbox|search_source|search\.messages/, f);
  }
});
