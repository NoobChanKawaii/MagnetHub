// v10: PC版の自動収集が全ソース「収集できていません」になる問題の修正
//  - Tauri 2 ACL: build.rs でコマンド権限を定義し、収集窓（リモートURL）に collect_result/collect_progress を明示許可
//  - 収集スクリプトは結果を必ず1回返す（例外・想定外ホスト・ログイン画面・中継画面）
//  - Rust 側は現在URLでログイン画面/想定外ページを判定し、時間切れは「スクリプト応答なし」と区別
//  - ソースごとの失敗理由を画面の状態表示に出す（固定文のみ、個人情報なし）
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { APP_VERSION } from '../src/session.js';
import { createLocalApi, collectState, FAIL_REASON } from '../src/local-api.js';
import { createRunCheck, tauriFetchers, safeDetail } from '../src/run-check.js';

const here = new URL('.', import.meta.url);
const read = (p) => readFileSync(new URL(p, here), 'utf8');
function fakeStore() {
  const m = new Map();
  return { m, set: async (k, v) => m.set(k, structuredClone(v)), get: async (k) => structuredClone(m.get(k) ?? null),
    delete: async (k) => m.delete(k), wipeAll: async () => m.clear() };
}
function loadCollectJs(source) {
  const code = read('../src-tauri/src/collect.js').replace('__MH_SOURCE__', source);
  const module = { exports: {} };
  vm.runInNewContext(code, { module, setTimeout, clearTimeout, Promise, JSON, Object, String, Number, Array, Math, Error, Date, URL });
  return module.exports;
}
const loc = (href) => { const u = new URL(href); return { href, hostname: u.hostname, pathname: u.pathname, replace(x) { this.replaced = x; } }; };
async function runOnce(source, env, opt = { loginWaitMs: 0, redirectWaitMs: 0, retryMs: 0, waitMs: 0 }) {
  const cj = loadCollectJs(source), sent = [], stages = [];
  await cj.run(env, (p) => sent.push(p), (s) => stages.push(s), opt);
  return { sent, stages };
}

test('バージョン目印は v10 以降（www 同期済み）', () => {
  assert.match(APP_VERSION, /login-gate v(1\d|[234][0-9])$/);
  assert.match(read('../www/src/session.js'), /login-gate v\$\{NUMERIC_VERSION\}`/);
});

test('ACL: 全自前コマンドを build.rs で定義し、main は自前画面用、収集窓は結果返却と合図だけ', () => {
  const rs = read('../src-tauri/src/main.rs'), build = read('../src-tauri/build.rs');
  const handler = rs.match(/generate_handler!\[([\s\S]*?)\]/)[1].split(',').map((s) => s.trim()).filter(Boolean);
  const manifest = build.match(/commands\(&\[([\s\S]*?)\]\)/)[1].match(/"([a-z_]+)"/g).map((s) => s.slice(1, -1));
  assert.deepEqual([...manifest].sort(), [...handler].sort());
  assert.match(build, /tauri_build::AppManifest::new\(\)/);
  const main = JSON.parse(read('../src-tauri/capabilities/default.json'));
  const col = JSON.parse(read('../src-tauri/capabilities/collector.json'));
  const loginCap = JSON.parse(read('../src-tauri/capabilities/login.json'));
  const perm = (c) => 'allow-' + c.replace(/_/g, '-');
  // 全コマンドがどこかで許可されている（許可漏れ＝Tauri が拒否して「収集できていません」になる）
  for (const c of handler) assert.ok(main.permissions.includes(perm(c)) || col.permissions.includes(perm(c)) || loginCap.permissions.includes(perm(c)), c);
  assert.deepEqual(col.permissions, ['allow-collect-result', 'allow-collect-progress']);
  assert.deepEqual(loginCap.permissions, ['allow-login-probe']);
  assert.deepEqual(loginCap.windows, ['mh-login']);
  assert.ok(!main.permissions.includes('allow-collect-result'));
  assert.ok(!col.permissions.some((p) => /vault|open|collect-source/.test(p)));
  assert.equal(main.remote, undefined);
  assert.ok(!col.remote.urls.some((u) => u.includes('google.com/') && !u.startsWith('https://mail.google.com/')));
  // リモートURLは収集対象ホストと一致（URL パターンにない公式ページからは IPC 不可）
  assert.ok(col.remote.urls.includes('https://app.slack.com/*'));
});

test('Rust: 現在URLでログイン画面/想定外ページを判定、時間切れはスクリプト応答なしと区別、合図は固定語のみ', () => {
  const rs = read('../src-tauri/src/main.rs');
  assert.match(rs, /fn collect_page_kind/);
  assert.match(rs, /"loginRequired": true/);
  assert.match(rs, /"no-script"/);
  assert.match(rs, /"error": "host"/);
  assert.match(rs, /fn collect_progress[\s\S]*collect_caller_ok[\s\S]*STAGES/);
  assert.match(rs, /fn collect_result[\s\S]*collect_caller_ok/);
  assert.match(rs, /fn collect_caller_ok[\s\S]*mh-collect-\{source\}[\s\S]*collect_host_ok/);
  const hostOk = rs.slice(rs.indexOf('fn collect_host_ok'), rs.indexOf('fn collect_page_kind'));
  assert.doesNotMatch(hostOk, /accounts\.google\.com/); // ログイン画面からは結果を受け取らない
  assert.match(rs, /"slack" => Some\("https:\/\/app\.slack\.com\/client\/"\)/);
});

test('収集スクリプト: 例外でも必ず error を1回返す（詳細は固定コードのみ）', async () => {
  const env = { location: loc('https://mail.google.com/mail/u/0/'), fetch: async () => { throw new Error('taro@example.com の取得に失敗'); } };
  const { sent, stages } = await runOnce('gmail', env);
  assert.deepEqual(sent, [{ error: 'extract', detail: 'exception:gmail:Error' }]); // 例外文（個人情報を含み得る）は出さず、段階と型だけ
  assert.deepEqual(stages, ['started', 'extracting']);
  const e500 = await runOnce('gmail', { location: loc('https://mail.google.com/mail/u/0/'), fetch: async () => ({ status: 500, ok: false }) });
  assert.deepEqual(e500.sent, [{ error: 'extract', detail: 'gmail-feed-500' }]);
});

test('収集スクリプト: Gmail フィードの代わりにログイン画面(HTML)が返れば要ログイン', async () => {
  const env = { location: loc('https://mail.google.com/mail/u/0/'), fetch: async () => ({ status: 200, ok: true, text: async () => '<html>sign in</html>' }) };
  assert.deepEqual((await runOnce('gmail', env)).sent, [{ loginRequired: true }]);
});

test('収集スクリプト: 想定外ホスト→host、ログイン画面に留まる→要ログイン', async () => {
  assert.deepEqual((await runOnce('gmail', { location: loc('https://workspace.google.com/gmail/') })).sent, [{ error: 'host' }]);
  assert.deepEqual((await runOnce('nlobby', { location: loc('https://mail.google.com/') })).sent, [{ error: 'host' }]);
  const login = await runOnce('gmail', { location: loc('https://accounts.google.com/v3/signin/identifier') });
  assert.deepEqual(login.sent, [{ loginRequired: true }]);
  assert.deepEqual(login.stages, ['started', 'waiting']);
});

test('収集スクリプト: リダイレクト待ち（遷移したら何も返さず次ページで再実行）', async () => {
  const l = loc('https://nlobby.nnn.ed.jp/login');
  const env = { location: l };
  const cj = loadCollectJs('nlobby'), sent = [];
  const p = cj.run(env, (x) => sent.push(x), () => {}, { loginWaitMs: 20 });
  env.location = loc('https://nlobby.nnn.ed.jp/'); // SSO で戻った
  await p;
  assert.deepEqual(sent, []);
});

test('収集スクリプト: Slack の中継画面は1回だけ app.slack.com へ移動、2回目は要ログイン', async () => {
  const ss = new Map();
  const sessionStorage = { getItem: (k) => ss.get(k) ?? null, setItem: (k, v) => ss.set(k, v) };
  const env1 = { location: loc('https://n-highschool.slack.com/'), sessionStorage };
  const r1 = await runOnce('slack', env1);
  assert.deepEqual(r1.sent, []);
  assert.equal(env1.location.replaced, 'https://app.slack.com/client/');
  assert.ok(r1.stages.includes('redirect'));
  const env2 = { location: loc('https://n-highschool.slack.com/'), sessionStorage };
  assert.deepEqual((await runOnce('slack', env2)).sent, [{ loginRequired: true }]);
});

test('収集スクリプト: Slack API の HTTP/非JSON 失敗は理由コード付き error', async () => {
  const ls = new Map([['localConfig_v2', JSON.stringify({ teams: { T1: { domain: 'n-highschool', token: 'xoxc-test' } } })]]);
  class FD { append() {} }
  const base = { location: loc('https://app.slack.com/client/T1'), FormData: FD, localStorage: { getItem: (k) => ls.get(k) ?? null, setItem() {} } };
  const r429 = await runOnce('slack', { ...base, fetch: async () => ({ status: 429 }) });
  assert.deepEqual(r429.sent, [{ error: 'extract', detail: 'slack-http-429:auth.test' }]);
  const rate = await runOnce('slack', { ...base, fetch: async (u) => ({ status: 200, json: async () => (u.endsWith('auth.test') ? { ok: true, user_id: 'U' } : { ok: false, error: 'ratelimited' }) }) });
  assert.deepEqual(rate.sent, [{ error: 'extract', detail: 'slack:ratelimited' }]);
  const html = await runOnce('slack', { ...base, fetch: async () => ({ status: 200, json: async () => { throw new SyntaxError('<html>'); } }) });
  assert.deepEqual(html.sent, [{ error: 'extract', detail: 'slack-not-json:auth.test' }]);
});

test('理由コードが画面の状態表示（ソース別）まで届く。個人情報らしき詳細は捨てる', async () => {
  const store = fakeStore();
  const invoke = async (cmd, { source }) => {
    if (source === 'gmail') return { error: 'no-script', stage: '' };
    if (source === 'slack') return { error: 'extract', detail: 'taro@example.com' };
    throw new Error('Command collect_source not allowed by ACL');
  };
  const check = createRunCheck({ store, fetchers: tauriFetchers({ __TAURI__: { core: { invoke } } }) });
  const api = createLocalApi({ store, runCheck: check });
  await api.handle('/api/session/login', { method: 'POST', body: { provider: 'google' } });
  await check('login');
  const st = await api.handle('/api/status');
  const by = Object.fromEntries(st.hub.map((x) => [x.source, x]));
  assert.equal(by.gmail.state, 'failed'); assert.equal(by.gmail.reason, 'no-script');
  assert.match(by.gmail.message, /応答なし/);
  assert.equal(by.slack.reason, 'extract'); assert.doesNotMatch(by.slack.message, /@|taro/);
  assert.equal(by.nlobby.reason, 'ipc'); assert.doesNotMatch(by.nlobby.message, /ACL|collect_source/);
  const saved = JSON.stringify(await store.get('state'));
  assert.doesNotMatch(saved, /taro|ACL/);
});

test('理由コード: 時間切れ・段階の詳細、未知コードは理由不明', () => {
  assert.match(collectState('gmail', true, { ok: false, reason: 'timeout', detail: 'stage:extracting' }).message, /時間切れ.*\[stage:extracting\]/);
  assert.equal(collectState('gmail', true, { ok: false, reason: 'evil<script>' }).reason, 'unknown');
  assert.equal(collectState('gmail', true, { ok: false }).message.includes('理由不明'), true);
  assert.equal(safeDetail('a b@c'), undefined);
  for (const k of Object.keys(FAIL_REASON)) assert.doesNotMatch(FAIL_REASON[k], /[<>]/);
});

test('画面: 状態表示にソース別の失敗理由行を出す（site と www の両方、モック時は出さない）', () => {
  for (const p of ['../../site/static/app.js', '../www/app.js']) {
    const js = read(p);
    const body = js.slice(js.indexOf('function renderStatusChrome'), js.indexOf('function renderOverridePill'));
    assert.match(body, /st\.hub[\s\S]*x\.state !== "ok"[\s\S]*x\.label \+ "："/, p);
    assert.match(body, /st\.mode === "mock" \? ""/, p);
    assert.match(body, /h\(x\.label/, p); // エスケープして出す
  }
});
