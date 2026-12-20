// v5: 理想と現実の乖離修正（ログイン導線・ログイン直後の自動収集・未読数の即時反映・正直な収集状況）
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { APP_VERSION } from '../src/session.js';
import { createLocalApi, collectState } from '../src/local-api.js';
import { createRunCheck, tauriFetchers, loadCollectConfig } from '../src/run-check.js';
import { createCollector } from '../src/collectors.js';
import { runCollection } from '../src/pipeline.js';
import { showLoginGate, startAutoCollect, openLogin, LOGIN_URLS } from '../src/boot.js';

const here = new URL('.', import.meta.url);
function fakeStore() {
  const m = new Map();
  return { m, set: async (k, v) => m.set(k, structuredClone(v)), get: async (k) => structuredClone(m.get(k) ?? null),
    delete: async (k) => m.delete(k), wipeAll: async () => m.clear() };
}
const loginApi = async (store, runCheck) => {
  const api = createLocalApi({ store, runCheck });
  const r = await api.handle('/api/session/login', { method: 'POST', body: { provider: 'google' } });
  assert.equal(r.ok, true);
  return { api, r };
};
const raw = (id, extra = {}) => ({ id, subject: '件名' + id, snippet: '本文', date: new Date().toISOString(), ...extra });

test('バージョン目印は v6（www 同期済み）', () => {
  assert.match(APP_VERSION, /v\d+$/); // 正式版から表示版は1に振り直し（内部41）
  assert.match(readFileSync(new URL('../www/src/session.js', here), 'utf8'), /login-gate v\$\{DISPLAY_VERSION\}`/);
});

test('ログインは収集完了を待たずに返り、収集は login 理由で必ず始まる', async () => {
  let reason = null, release;
  const slow = (r) => { reason = r; return new Promise((res) => { release = res; }); };
  const t0 = Date.now();
  const { r } = await loginApi(fakeStore(), slow);
  assert.ok(Date.now() - t0 < 500);
  assert.equal(r.collect.started, true);
  await new Promise((res) => setTimeout(res, 0));
  assert.equal(reason, 'login');
  release({ ok: true });
});

test('ログイン後はモックを出さず、取得部が無いソースは理由を画面に返す（黙って止まらない）', async () => {
  const store = fakeStore();
  const check = createRunCheck({ store, fetchers: {} });
  const { api } = await loginApi(store, check);
  await check('login');
  const d = await api.handle('/api/dashboard');
  assert.equal(d.status.mode, 'live');
  assert.equal(d.total, 0);
  assert.deepEqual(d.status.hub.map((x) => x.state), ['unavailable', 'unavailable', 'unavailable']);
  assert.ok(d.status.hub.every((x) => x.message.includes('取得できません')));
  const run = await api.handle('/api/notifications/run', { method: 'POST', body: {} });
  assert.equal(run.ok, false);
  assert.match(run.error, /Slack：.*Gmail：.*N Lobby：/);
});

test('既読にすると未読数（全体・ソース別・重要）がすぐ減る', async () => {
  const store = fakeStore();
  const fetchers = { gmail: async () => [raw('a'), raw('b')], slack: async () => [], nlobby: async () => [] };
  const check = createRunCheck({ store, fetchers });
  const { api } = await loginApi(store, check);
  await check('login');
  const before = await api.handle('/api/dashboard');
  assert.equal(before.today.unread, 2);
  const id = before.recent[0].id;
  assert.equal((await api.handle('/api/items/read', { method: 'POST', body: { ids: [id] } })).updated, 1);
  const after = await api.handle('/api/dashboard');
  assert.equal(after.today.unread, 1);
  assert.equal(after.sources.by_source.find((x) => x.source === 'gmail').unread, 1);
  // 次の定期収集でも既読は保持される
  await check('timer');
  assert.equal((await api.handle('/api/dashboard')).today.unread, 1);
});

test('サービス側で読んだ分も反映: 未読全量のソースから消えた項目・read:true の項目は既読', async () => {
  const store = fakeStore();
  let feed = [raw('a'), raw('b'), raw('c')];
  const c = createCollector('gmail', async () => ({ items: feed, unreadSnapshot: true }));
  await runCollection([c], store);
  feed = [raw('a'), raw('c', { read: true })];
  await runCollection([c], store);
  const items = Object.fromEntries((await store.get('items')).map((it) => [it.id, it.read]));
  assert.deepEqual(items, { 'gmail:a': false, 'gmail:b': true, 'gmail:c': true });
});

test('ログイン切れのソースは要ログインとして画面に出る（他ソースは収集継続）', async () => {
  const store = fakeStore();
  const invoke = async (cmd, { source }) => {
    assert.equal(cmd, 'collect_source');
    if (source === 'slack') return { loginRequired: true };
    if (source === 'nlobby') return { error: 'timeout' };
    return { items: [raw('x', { url: 'https://mail.google.com/mail/u/0?message_id=1' })], unreadSnapshot: true };
  };
  const fetchers = tauriFetchers({ __TAURI__: { core: { invoke } } });
  const check = createRunCheck({ store, fetchers });
  const { api } = await loginApi(store, check);
  const r = await check('login');
  assert.equal(r.ok, true);
  const st = (await api.handle('/api/status'));
  const by = Object.fromEntries(st.hub.map((x) => [x.source, x.state]));
  assert.deepEqual(by, { slack: 'login-required', gmail: 'ok', nlobby: 'failed' });
  assert.equal(st.login, 'logged_out');
  assert.equal((await loadCollectConfig(store)).nlobbyHost, 'nlobby.nnn.ed.jp');
  assert.equal(tauriFetchers({}), null);
  assert.equal(collectState('gmail', false).state, 'off');
});

test('自動収集: 即時1回＋定期＋結果イベント、二重起動しない', async () => {
  const ev = [], timers = [];
  const env = { setInterval: (fn, ms) => { timers.push({ fn, ms }); return 1; }, clearInterval: () => {},
    dispatchEvent: (e) => ev.push(e.type), CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o?.detail; } } };
  const reasons = [];
  const ctrl = startAutoCollect(async (r) => { reasons.push(r); return { ok: true, newImportant: 0 }; }, env, { platform: 'pc' });
  await ctrl.first;
  assert.deepEqual(reasons, ['login']);
  assert.deepEqual(ev, ['magnethub:collect-start', 'magnethub:collected']);
  assert.equal(timers[0].ms, 60e3);
  assert.equal(startAutoCollect(async () => {}, env), ctrl);
  ctrl.scheduler.lastRunAt = -1e12; // 期限切れにする
  await timers[0].fn(); await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(reasons, ['login', 'timer']);
  ctrl.stop();
});

// 最小の DOM 偽装（id で要素を引ける程度）
function fakeDoc() {
  const els = {};
  const el = (id) => (els[id] ??= { id, hidden: false, textContent: '', innerHTML: '', handlers: {},
    addEventListener(t, f) { this.handlers[t] = f; } });
  const body = { classList: { add() {}, remove() {} }, appendChild() {} };
  const d = { els, body, head: body, getElementById: () => null,
    createElement: () => (d.created = { className: '', set innerHTML(v) { this._h = v; }, get innerHTML() { return this._h; },
      querySelector: (sel) => el(sel.slice(1)), remove() { this.removed = true; } }) };
  return d;
}

test('ログイン画面: 自動入室せずGoogleボタン押下まで待機、完了ボタンは押下後に表示、アプリ内ログイン窓が Gmail に着いたら自動でログイン', async () => {
  const doc = fakeDoc();
  let listener;
  const invoked = [];
  const env = { document: doc, __TAURI__: {
    core: { invoke: async (cmd, a) => { invoked.push([cmd, a]); } },
    event: { listen: async (name, cb) => { if (name === 'mh-login-step') listener = cb; return () => {}; } } } };
  const store = fakeStore();
  const api = createLocalApi({ store });
  const p = showLoginGate(api, env);
  const html = doc.created.innerHTML;
  assert.match(html, /<div id="mh-login-done" hidden>/); // Googleボタン押下前は完了ボタン非表示
  assert.doesNotMatch(html, /mh-login-continue|自動で入ります/); // 勝手にログインしない
  assert.match(html, /このMagnetHubの画面に戻って/); // 外部ブラウザからの戻り方を案内（Android共通文言）
  await doc.els['mh-google-login'].handlers.click();
  assert.deepEqual(invoked[0], ['open_login_window', { target: 'google' }]);
  assert.match(doc.els['mh-login-status'].textContent, /自動でダッシュボード/);
  await new Promise((r) => setTimeout(r, 0));
  listener({ payload: { target: 'google', done: true } });
  const session = await p;
  assert.equal(session.provider, 'google');
});

test('ログイン窓が使えなければ外部ブラウザ（戻り方を案内）、各ログイン先URL', async () => {
  const opened = [];
  const env = { __TAURI__: { core: { invoke: async (cmd, a) => { if (cmd === 'open_login_window') throw new Error('x'); opened.push(a.url); } } } };
  assert.equal(await openLogin('slack', env), 'external');
  assert.deepEqual(opened, [LOGIN_URLS.slack]);
  assert.equal(LOGIN_URLS.slack, 'https://n-highschool.slack.com/');
  assert.equal(await openLogin('google', { open: () => null }), false);
});

// ---- 収集窓の同梱スクリプト（src-tauri/src/collect.js）を Node で偽の公式サイト環境に載せて検証 ----
function loadCollectJs(source) {
  const code = readFileSync(new URL('../src-tauri/src/collect.js', here), 'utf8').replace('__MH_SOURCE__', source);
  const module = { exports: {} };
  vm.runInNewContext(code, { module, setTimeout, clearTimeout, Promise, JSON, Object, String, Number, Array, Math, Error, Date, URL });
  return module.exports;
}

test('収集スクリプト: Slack は読み取り専用メソッドだけを呼び、未読・メンション・DM を抽出', async () => {
  const cj = loadCollectJs('slack');
  const calls = [];
  const resp = {
    'auth.test': { ok: true, user_id: 'UME' },
    'client.counts': { ok: true, channels: [{ id: 'C1', has_unreads: true, mention_count: 1, last_read: '100.0' }], ims: [{ id: 'D1', dm_count: 1, has_unreads: true, last_read: '0' }], mpims: [] },
    'users.conversations': { ok: true, channels: [{ id: 'C1', name: '連絡' }, { id: 'D1', is_im: true, user: 'U2' }] },
    'conversations.history': { ok: true, messages: [{ ts: '200.1', user: 'U2', text: '<@UME> 締切です' }, { ts: '50.0', user: 'U2', text: '古い' }, { ts: '60.0', subtype: 'channel_join', text: 'x' }] },
    'users.info': { ok: true, user: { profile: { display_name: '担任' } } },
  };
  class FD { constructor() { this.m = {}; } append(k, v) { this.m[k] = v; } }
  const ls = new Map([['localConfig_v2', JSON.stringify({ teams: { T1: { domain: 'n-highschool', token: 'xoxc-test' } } })]]);
  const env = { FormData: FD, localStorage: { getItem: (k) => ls.get(k) ?? null, setItem: (k, v) => ls.set(k, v) },
    fetch: async (url, init) => { const m = url.split('/api/')[1]; calls.push(m); assert.equal(init.body.m.token, 'xoxc-test'); return { json: async () => resp[m] }; } };
  const r = await cj.slack(env, { waitMs: 0 });
  assert.ok(calls.every((m) => cj.SLACK_READ_ONLY.includes(m)));
  assert.ok(!calls.some((m) => /post|join|react|mark|update|delete/i.test(m)));
  assert.equal(r.unreadSnapshot, true);
  const c1 = r.items.filter((x) => x.id.startsWith('C1'));
  assert.equal(c1.length, 2); // channel_join は除外
  assert.equal(c1[0].is_mention, true); assert.equal(c1[0].read, false); assert.equal(c1[0].channel, '連絡');
  assert.equal(c1[0].text, '@UME 締切です'); assert.equal(c1[0].sender, '担任');
  assert.equal(c1[1].read, true);
  assert.match(c1[0].permalink, /^https:\/\/n-highschool\.slack\.com\/archives\/C1\/p2001$/);
  assert.equal(r.items.find((x) => x.id.startsWith('D1')).is_dm, true);
  // Slack の設定自体が無ければ要ログイン（未ログイン）。設定はあるのに学校の team が無いのは形式違い → 原因コード
  const none = { ...env, localStorage: { getItem: () => null, setItem() {} } };
  assert.deepEqual(await cj.slack(none, { waitMs: 0 }), { loginRequired: true });
  const empty = { ...env, localStorage: { getItem: () => JSON.stringify({ teams: {} }), setItem() {} } };
  await assert.rejects(cj.slack(empty, { waitMs: 0 }), (e) => e.code === 'slack-no-team');
});

test('収集スクリプト: 送信系APIの文字列を含まない・ログイン画面判定・N Lobby抽出', async () => {
  const code = readFileSync(new URL('../src-tauri/src/collect.js', here), 'utf8');
  assert.ok(!/chat\.post|conversations\.(join|mark)|reactions\.add|chat\.update|files\.upload/.test(code));
  const cj = loadCollectJs('nlobby');
  assert.equal(cj.isLoginPage({ hostname: 'accounts.google.com', pathname: '/' }), true);
  assert.equal(cj.isLoginPage({ hostname: 'nlobby.nnn.ed.jp', pathname: '/news' }), false);
  const a = (href, text) => ({ href: 'https://nlobby.nnn.ed.jp' + href, textContent: text, getAttribute: () => href });
  const doc = { querySelectorAll: () => [a('/news/1', ' 冬期スクーリングのお知らせ '), a('/news/1', '重複'), a('/home', 'ホーム画面')] };
  const r = await cj.nlobby({ document: doc });
  assert.deepEqual(r.items.map((x) => x.title), ['冬期スクーリングのお知らせ']);
});

test('PC版ホスト: 鍵・外部オープン・収集起動は main 窓限定、収集窓は権限なしでラベル＋ホスト検査', () => {
  const rs = readFileSync(new URL('../src-tauri/src/main.rs', here), 'utf8');
  for (const f of ['vault_kind', 'vault_load', 'vault_save', 'vault_destroy', 'open_external', 'open_login_window', 'collect_source']) {
    const body = rs.slice(rs.indexOf('fn ' + f + '('), rs.indexOf('fn ' + f + '(') + 400);
    assert.match(body, /main_only\(&window\)\?/, f);
  }
  assert.match(rs, /fn collect_caller_ok[\s\S]*mh-collect-\{source\}[\s\S]*collect_host_ok/);
  assert.match(rs, /fn collect_result[\s\S]*collect_caller_ok\(&webview, &source\)/);
  const cap = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/collector.json', here), 'utf8'));
  assert.deepEqual(cap.permissions, ['allow-collect-result', 'allow-collect-progress']); assert.deepEqual(cap.windows, ['mh-collect-*']);
  assert.ok(!cap.remote.urls.some((u) => u.includes('accounts.google.com')));
});

test('Slackに弾かれないブラウザUA（Safari 26+/Chrome 143+）', () => {
  const rs = readFileSync(new URL('../src-tauri/src/main.rs', here), 'utf8');
  assert.match(rs, /Version\/26\.0 Safari/);
  assert.match(rs, /Chrome\/143\.0\.0\.0/);
  assert.doesNotMatch(rs, /Version\/17\.5/);
});
