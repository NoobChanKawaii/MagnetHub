import { test } from 'node:test';
import assert from 'node:assert';
import { login, getSession, logout } from '../src/session.js';
import { bootApp } from '../src/boot.js';
import { createKeyProvider } from '../src/key-provider.js';

function fakeStore() {
  const m = new Map();
  return { m, wiped: 0,
    set: async (k, v) => m.set(k, v), get: async (k) => m.get(k) ?? null,
    delete: async (k) => m.delete(k), wipeAll: async function () { m.clear(); this.wiped++; } };
}

test('ログイン: メールのみ保存、パスワードは拒否', async () => {
  const s = fakeStore();
  const r = await login(s, { email: ' You@NNN.ed.jp ' });
  assert.equal(r.email, 'you@nnn.ed.jp');
  assert.deepEqual(r.sources, ['slack', 'gmail', 'nlobby']);
  assert.ok(!JSON.stringify([...s.m.values()]).includes('password'));
  await assert.rejects(login(s, { email: 'a@b.jp', password: 'x' }));
  await assert.rejects(login(s, { email: 'bad' }));
  assert.equal((await getSession(s)).email, 'you@nnn.ed.jp');
});

test('ログアウト: 通常はセッションのみ、wipeで全削除', async () => {
  const s = fakeStore();
  await login(s, { email: 'a@nnn.ed.jp' }); await s.set('settings', { a: 1 });
  await logout(s);
  assert.equal(await getSession(s), null);
  assert.ok(s.m.has('settings'));
  await login(s, { email: 'a@nnn.ed.jp' });
  const r = await logout(s, { wipe: true });
  assert.equal(r.wiped, true); assert.equal(s.m.size, 0); assert.equal(s.wiped, 1);
});

test('API経由: ログイン→セッション取得→ログアウト（保存は暗号文のみ）', async () => {
  const m = new Map();
  const ls = { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  const vault = { stored: null, load: async () => vault.stored, save: async (k) => { vault.stored = k; }, destroy: async () => { vault.stored = null; } };
  const e = { localStorage: ls, fetch: async () => { throw new Error('外部送信禁止'); }, confirm: () => true, location: { reload() {} } };
  const { api } = await bootApp({ env: e, keyProvider: createKeyProvider(vault) });
  assert.equal((await api.handle('/api/session', { method: 'GET' })).session, null);
  const bad = await api.handle('/api/session/login', { method: 'POST', body: { email: 'bad', password: 'secret' } });
  assert.equal(bad.ok, false);
  const ok = await api.handle('/api/session/login', { method: 'POST', body: { email: 'a@nnn.ed.jp' } });
  assert.equal(ok.session.email, 'a@nnn.ed.jp');
  assert.ok(![...m.values()].join('').includes('a@nnn.ed.jp'), '平文メールが保存されている');
  assert.equal((await e.magnetHub.session()).email, 'a@nnn.ed.jp');
  await e.magnetHub.logout();
  assert.equal(await e.magnetHub.session(), null);
  // wipe付きログアウトは確認トークン必須
  await api.handle('/api/session/login', { method: 'POST', body: { email: 'a@nnn.ed.jp' } });
  assert.equal((await api.handle('/api/session/logout', { method: 'POST', body: { wipe: true } })).ok, false);
  await e.magnetHub.logout({ wipe: true });
  assert.equal(vault.stored, null);
});

test('ログイン1回で全機能解放・追加入力なし', async () => {
  const store = fakeStore();
  const s = await login(store, { email: 'a@nnn.ed.jp' });
  assert.ok(s.features.includes('local-ai') && s.features.includes('collect:slack'));
  const cfg = await store.get('collect_config');
  assert.deepEqual(cfg.enabled, { slack: true, gmail: true, nlobby: true });
  await logout(store);
  assert.deepEqual((await store.get('collect_config')).enabled, { slack: false, gmail: false, nlobby: false });
});

test('ワークスペース固定・ログインで自動収集開始', async () => {
  const store = fakeStore();
  const s = await login(store, { email: 'a@nnn.ed.jp' });
  assert.equal(s.workspace.domain, 'n-highschool.slack.com');
  assert.equal(s.autoCollect, true);
  assert.equal((await store.get('collect_config')).workspace.name, 'N高/S高/R高');
  // API経由: runCheckがlogin理由で呼ばれる
  const { createLocalApi } = await import('../src/local-api.js');
  let reason = null;
  const api = createLocalApi({ store: fakeStore(), runCheck: async (r) => { reason = r; return { notifications: [1] }; } });
  const ok = await api.handle('/api/session/login', { method: 'POST', body: { email: 'a@nnn.ed.jp' } });
  assert.equal(ok.collect.started, true); assert.equal(reason, 'login');
});

test('Googleログイン: パスワード・メール入力なしでセッション成立', async () => {
  const store = fakeStore();
  const s = await login(store, { provider: 'google' });
  assert.equal(s.provider, 'google'); assert.equal(s.email, null); assert.equal(s.autoCollect, true);
  assert.equal((await getSession(store)).provider, 'google');
  await assert.rejects(login(store, { provider: 'google', password: 'x' }));
  await assert.rejects(login(store, { provider: 'other' }));
});

test('旧形式セッションは無効（専用ログイン画面を出す）', async () => {
  const store = fakeStore();
  await store.set('session', { provider: 'email', email: 'a@nnn.ed.jp' });
  assert.equal(await getSession(store), null);
  await store.set('session', { provider: 'google' });
  assert.equal(await getSession(store), null);
  // v5以前（gateVersion 2）の残留セッションも無効化・削除され、ログイン画面から始まる
  await store.set('session', { provider: 'google', gateVersion: 4, appVersion: '2026-12-11 login-gate v8' });
  assert.equal(await getSession(store), null);
  assert.equal(store.m.has('session'), false);
});
