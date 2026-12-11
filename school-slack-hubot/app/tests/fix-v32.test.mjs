// v32: 実機報告（2026-12-11 14:46, Mac, v30）の3件と監査で見つけた欠陥の回帰テスト。
//  1. Gmail exception:gmail:TypeError … DOMParser（Trusted Types の受け口）と、セッション切れ時のフィード別オリジン転送（CORS）
//  2. Slack「ログイン中」のまま進まない … 固まった収集が定期チェックを永久に止める／古い成功で「ログイン中・監視中」と表示
//  3. v30 のまま更新されない … 旧版の画面は新版の入替依頼まで届く（実物コードで確認）。止まるのは旧版ホストの入替・再起動
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { checkAndApplyAppUpdate, describeUpdateError } from '../src/app-updater.js';
import { createRunCheck, tauriFetchers } from '../src/run-check.js';
import { createLocalApi } from '../src/local-api.js';
import { APP_VERSION } from '../src/update-keys.js';
import { simulateOldClient, inspectAppZip, cspAllows, webviewFetch, OLD_CLIENTS } from '../tools/old-client-sim.mjs';

const here = new URL('.', import.meta.url);
const read = (p) => readFileSync(new URL(p, here), 'utf8');
function loadCollectJs(source) {
  const code = read('../src-tauri/src/collect.js').replace('__MH_SOURCE__', source);
  const module = { exports: {} };
  vm.runInNewContext(code, { module, setTimeout, clearTimeout, Promise, JSON, Object, String, Number, Array, Math, Error, TypeError, Date, URL, RegExp, parseInt });
  return module.exports;
}
const loc = (href) => { const u = new URL(href); return { href, hostname: u.hostname, pathname: u.pathname, replace(x) { this.replaced = x; } }; };
async function runOnce(source, env, opt = { loginWaitMs: 0, redirectWaitMs: 0, retryMs: 0, waitMs: 0 }) {
  const cj = loadCollectJs(source), sent = [], stages = [];
  await cj.run(env, (p) => sent.push(JSON.parse(JSON.stringify(p))), (s) => stages.push(s), opt); // vm の別 realm から取り出す
  return { sent, stages };
}
function fakeStore(init = {}) {
  const m = new Map(Object.entries(init));
  return { m, set: async (k, v) => m.set(k, structuredClone(v)), get: async (k) => structuredClone(m.get(k) ?? null),
    delete: async (k) => m.delete(k), wipeAll: async () => m.clear() };
}
// Trusted Types を強制するページ（Gmail）では文字列の parseFromString が TypeError になる
class TrustedTypesDOMParser { parseFromString() { throw new TypeError("This document requires 'TrustedHTML' assignment."); } }

const ATOM = `<?xml version="1.0" encoding="UTF-8"?><feed version="0.3" xmlns="http://purl.org/atom/ns#">
<title>Gmail - 受信トレイ</title><fullcount>2</fullcount>
<entry><title>【締切】レポート提出 &amp; 確認</title><summary>12/20 までに提出してください &lt;重要&gt;</summary>
<link rel="alternate" href="https://mail.google.com/mail?account_id=x&amp;message_id=abc&amp;view=conv&amp;extsrc=atom" type="text/html" />
<modified>2026-12-11T05:00:00Z</modified><issued>2026-12-11T04:59:00Z</issued><id>tag:gmail.google.com,2004:111</id>
<author><name>教務（架空）</name><email>kyomu@example.com</email></author></entry>
<entry><title><![CDATA[面談 <日程>]]></title><summary>&#x660E;&#26085;</summary><link href='https://mail.google.com/mail?message_id=def'/>
<issued>2026-12-10T01:00:00Z</issued><id>tag:gmail.google.com,2004:222</id><author><email>only@example.com</email></author></entry>
</feed>`;

test('v32 Gmail: DOMParser を使わずに Atom を読む（Trusted Types で TypeError にならない）', async () => {
  const env = { location: loc('https://mail.google.com/mail/u/0/'), DOMParser: TrustedTypesDOMParser,
    fetch: async () => ({ status: 200, ok: true, text: async () => ATOM }) };
  const { sent } = await runOnce('gmail', env);
  assert.equal(sent.length, 1);
  const { items, unreadSnapshot } = sent[0];
  assert.equal(unreadSnapshot, true);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], { id: 'tag:gmail.google.com,2004:111', title: '【締切】レポート提出 & 確認', body: '12/20 までに提出してください <重要>',
    sender: '教務（架空）', created_at: '2026-12-11T04:59:00Z', url: 'https://mail.google.com/mail?account_id=x&message_id=abc&view=conv&extsrc=atom', kind: 'mail', read: false });
  assert.equal(items[1].title, '面談 <日程>');
  assert.equal(items[1].body, '明日');
  assert.equal(items[1].sender, 'only@example.com');
  assert.equal(items[1].url, 'https://mail.google.com/mail?message_id=def');
  assert.doesNotMatch(read('../src-tauri/src/collect.js').slice(0, read('../src-tauri/src/collect.js').indexOf('var SLACK_DOMAIN')), /new env\.DOMParser/);
});

test('v32 Gmail: フィードが別オリジンへ転送される（セッション切れ）→ TypeError ではなく要ログイン', async () => {
  const calls = [];
  const env = { location: loc('https://mail.google.com/mail/u/0/'),
    fetch: async (u, o) => { calls.push(o.redirect || 'follow'); if (o.redirect === 'manual') return { type: 'opaqueredirect', status: 0, ok: false }; throw new TypeError('Load failed'); } };
  const { sent } = await runOnce('gmail', env);
  assert.deepEqual(sent, [{ loginRequired: true }]);
  assert.deepEqual(calls, ['follow', 'manual']);
});

test('v32 Gmail: 通信そのものの失敗は再試行し、理由コード gmail-fetch（exception:gmail:TypeError にしない）', async () => {
  let n = 0;
  const env = { location: loc('https://mail.google.com/mail/u/0/'), fetch: async () => { n++; throw new TypeError('Load failed'); } };
  const { sent } = await runOnce('gmail', env);
  assert.deepEqual(sent, [{ error: 'extract', detail: 'gmail-fetch' }]);
  assert.equal(n, 4); // 通常→転送確認 を2回
  // 1回目だけ失敗して2回目に取れれば成功
  let k = 0;
  const flaky = { location: loc('https://mail.google.com/mail/u/0/'),
    fetch: async (u, o) => { k++; if (k <= 2) throw new TypeError('Load failed'); return { status: 200, ok: true, text: async () => ATOM }; } };
  assert.equal((await runOnce('gmail', flaky)).sent[0].items.length, 2);
});

test('v32 N Lobby: DOMParser が使えなくても一覧ページの HTML からお知らせを読む', async () => {
  const html = '<html><body><a href="/news/123">冬期スクーリングのお知らせ &amp; 持ち物</a><a href="/x">関係ない</a>'
    + '<script id="__NEXT_DATA__" type="application/json">{"props":{"notices":[{"id":7,"title":"保護者面談の日程について"}]}}</script></body></html>';
  const emptyDoc = { querySelectorAll: () => [], getElementById: () => null, body: null };
  const env = { location: loc('https://nlobby.nnn.ed.jp/'), document: emptyDoc, DOMParser: TrustedTypesDOMParser,
    fetch: async (u) => ({ ok: true, status: 200, url: u, text: async () => html }) };
  const { sent } = await runOnce('nlobby', env);
  const titles = sent[0].items.map((i) => i.title).sort();
  assert.deepEqual(titles, ['保護者面談の日程について', '冬期スクーリングのお知らせ & 持ち物']);
  assert.equal(sent[0].items.find((i) => i.url).url, 'https://nlobby.nnn.ed.jp/news/123');
});

function slackEnv({ unreadChannels = 3, slowMs = 0 } = {}) {
  const team = { id: 'T1', domain: 'n-highschool', url: 'https://n-highschool.slack.com/', token: 'xoxc-test' };
  const ls = new Map([['localConfig_v2', JSON.stringify({ teams: { T1: team } })]]);
  const chans = Array.from({ length: unreadChannels }, (_, i) => ({ id: 'C' + i, has_unreads: true, last_read: '0' }));
  const counts = { info: 0 };
  return { counts, env: {
    location: loc('https://app.slack.com/client/'),
    localStorage: { get length() { return ls.size; }, key: (i) => [...ls.keys()][i], getItem: (k) => ls.get(k) ?? null, setItem: (k, v) => ls.set(k, v) },
    FormData: class { constructor() { this.m = {}; } append(k, v) { this.m[k] = v; } },
    fetch: async (u, o) => {
      const method = u.split('/api/')[1].split('?')[0];
      if (slowMs) await new Promise((r) => setTimeout(r, slowMs));
      const j = method === 'auth.test' ? { ok: true, user_id: 'U0' }
        : method === 'client.counts' ? { ok: true, channels: chans }
        : method === 'users.conversations' ? { ok: true, channels: chans.map((c) => ({ id: c.id, name: 'ch' + c.id })) }
        : method === 'conversations.history' ? { ok: true, messages: [{ ts: '1700000000.000100', user: 'U' + o.body.m.channel, text: 'hi' }] }
        : method === 'users.info' ? (counts.info++, { ok: true, user: { name: 'n' + o.body.m.user } }) : { ok: false, error: 'x' };
      return { status: 200, ok: true, json: async () => j };
    } } };
}

test('v32 Slack: 未読チャンネルが13以上で一部しか読まない回は「無い=既読」にしない', async () => {
  const { env } = slackEnv({ unreadChannels: 14 });
  const { sent } = await runOnce('slack', env);
  assert.equal(sent[0].items.length, 12);
  assert.equal(sent[0].unreadSnapshot, false);
  const few = slackEnv({ unreadChannels: 3 });
  assert.equal((await runOnce('slack', few.env)).sent[0].unreadSnapshot, true);
});

test('v32 Slack: 時間予算と名前引き上限で、全体の時間切れ（0件）にせず取れた分を返す', async () => {
  const { env, counts } = slackEnv({ unreadChannels: 12 });
  const { sent } = await runOnce('slack', env, { retryMs: 0, waitMs: 0, maxLookups: 5 });
  assert.equal(counts.info, 5);
  assert.equal(sent[0].items.length, 12);
  const slow = slackEnv({ unreadChannels: 12, slowMs: 15 });
  const r = await runOnce('slack', slow.env, { retryMs: 0, waitMs: 0, budgetMs: 60 });
  assert.ok(r.sent[0].items.length < 12 && r.sent[0].items.length >= 0);
  assert.equal(r.sent[0].unreadSnapshot, false);
});

test('v32 定期チェック: 取得層が応答しなくても打ち切って次の回が動く（「ログイン中」のまま固まらない）', async () => {
  const store = fakeStore({ collect_config: { enabled: { slack: true, gmail: false, nlobby: false } } });
  let hang = true;
  const fetchers = { slack: () => (hang ? new Promise(() => {}) : Promise.resolve({ items: [{ id: 'm1', text: '連絡' }] })) };
  const check = createRunCheck({ store, fetchers, opt: { maxRunMs: 50 } });
  await assert.rejects(check('timer'), /run-timeout/);
  assert.equal(check.running, false);
  assert.ok((await store.get('state')).lastAttemptAt, '固まった回も試行時刻が残る');
  hang = false;
  const r = await check('timer');
  assert.equal(r.ok, true);
  assert.equal(r.status.slack.count, 1);
});

test('v32 PC収集: collect_source の応答が届かない時も画面側で打ち切る', async () => {
  const env = { __TAURI__: { core: { invoke: () => new Promise(() => {}) } } };
  const f = tauriFetchers(env, { timeoutMs: 30 });
  await assert.rejects(f.slack(), (e) => e.code === 'timeout' && e.detail === 'host-no-reply');
  const env2 = { __TAURI__: { core: { invoke: async () => { throw new Error('denied'); } } } };
  await assert.rejects(tauriFetchers(env2).gmail(), (e) => e.code === 'ipc');
});

test('v32 状態表示: 最終チェックが古ければ「監視中」「Slack: ログイン中」と言わない', async () => {
  const now = Date.parse('2026-12-11T06:00:00Z');
  const status = { slack: { ok: true, count: 3, lastOkAt: '2026-12-11T05:00:00Z' } };
  const base = { collect_config: { enabled: { slack: true, gmail: false, nlobby: false } }, items: [{ id: 'slack:1', source: 'slack', title: 'x', ts: 1 }] };
  const stale = createLocalApi({ store: fakeStore({ ...base, state: { lastRunAt: '2026-12-11T05:00:00Z', status } }), now: () => now });
  const s1 = await stale.handle('/api/status', { method: 'GET' });
  assert.equal(s1.health, 'stale');
  assert.equal(s1.login, 'unknown');
  const fresh = createLocalApi({ store: fakeStore({ ...base, state: { lastRunAt: '2026-12-11T05:59:00Z', status } }), now: () => now });
  const s2 = await fresh.handle('/api/status', { method: 'GET' });
  assert.equal(s2.health, 'running');
  assert.equal(s2.login, 'logged_in');
  // 試行だけ新しい（収集が固まって打ち切られた）場合も最終チェックとして見える
  const tried = createLocalApi({ store: fakeStore({ ...base, state: { lastRunAt: '2026-12-11T05:00:00Z', lastAttemptAt: '2026-12-11T05:59:30Z', status } }), now: () => now });
  assert.equal((await tried.handle('/api/status', { method: 'GET' })).last_check, '2026-12-11T05:59:30.000Z');
});

// ---------- 自動更新 ----------
const keyPath = new URL('../../.release-key', import.meta.url);
const hasKey = existsSync(keyPath);
function signer() {
  const seed = readFileSync(keyPath, 'utf8').trim();
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(seed, 'hex')]);
  return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}
function makeAppZip(version) {
  const d = mkdtempSync(join(tmpdir(), 'mh-v32-zip-'));
  try {
    mkdirSync(join(d, 'MagnetHub.app/Contents/MacOS'), { recursive: true });
    writeFileSync(join(d, 'MagnetHub.app/Contents/MacOS/magnethub'), '#!/bin/sh\n', { mode: 0o755 });
    writeFileSync(join(d, 'MagnetHub.app/Contents/Info.plist'), `<plist><dict><key>CFBundleShortVersionString</key><string>${version}.0.0</string></dict></plist>`);
    execFileSync('zip', ['-qr', 'a.zip', 'MagnetHub.app'], { cwd: d });
    return readFileSync(join(d, 'a.zip'));
  } finally { rmSync(d, { recursive: true, force: true }); }
}
function manifestFor(version, zip, zipUrl) {
  const sha = createHash('sha256').update(zip).digest('hex');
  return { version, zip_url: zipUrl, sha256: sha, signature: sign(null, Buffer.from(`${version}\n${sha}`), signer()).toString('hex') };
}
const MANIFEST_URL = 'https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/manifest.json';
const RAW_ZIP = (v) => `https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/v${v}/MagnetHub.app.zip`;
const serve = (manifest, zip) => async (url) => {
  const h = { 'access-control-allow-origin': '*' };
  if (url === MANIFEST_URL) return { status: 200, headers: h, body: Buffer.from(JSON.stringify(manifest)) };
  if (url === manifest.zip_url && url.startsWith('https://raw.githubusercontent.com/')) return { status: 200, headers: h, body: zip };
  if (url === manifest.zip_url) return { status: 302, headers: {}, location: 'https://objects.githubusercontent.com/github-production-release-asset/x' };
  if (url.startsWith('https://objects.githubusercontent.com/')) return { status: 200, headers: {}, body: zip }; // CORS ヘッダなし
  return { status: 404, headers: h, body: Buffer.from('') };
};

test('v32 旧版の経路: 旧版の CSP は raw を許可し、WebView fetch の CORS 再現は Releases 転送で TypeError', async () => {
  for (const c of OLD_CLIENTS) {
    const csp = read(`./fixtures/old-clients/${c}/csp.txt`);
    assert.ok(cspAllows(csp, 'https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/v32/MagnetHub.app.zip'), c);
    assert.ok(!cspAllows(csp, 'https://example.com/x.zip'), c);
  }
  const f = webviewFetch(read('./fixtures/old-clients/v30/csp.txt'), serve({ zip_url: 'https://github.com/NoobChanKawaii/MagnetHub/releases/download/v31/MagnetHub.app.zip' }, Buffer.from('PK')));
  await assert.rejects(f('https://github.com/NoobChanKawaii/MagnetHub/releases/download/v31/MagnetHub.app.zip'), TypeError);
});

test('v32 旧版の経路: v29/v30/v31 の実物コードが v32 の manifest（版ごとの raw URL）で入替依頼まで届く', { skip: !hasKey && 'release key なし' }, async () => {
  const zip = makeAppZip('32');
  const m = manifestFor('32', zip, RAW_ZIP('32'));
  for (const c of OLD_CLIENTS) {
    for (const hostDownload of c === 'v31' ? [true, false] : [false]) {
      const r = await simulateOldClient(c, { manifestUrl: MANIFEST_URL, transport: serve(m, zip), hostDownload });
      assert.equal(r.status, 'applying', `${c} host=${hostDownload}`);
      assert.equal(r.applied.sha256, m.sha256);
      assert.equal(r.applied.version, '32');
      const z = inspectAppZip(r.applied.zip, '32');
      assert.ok(z.hasExe && z.rootOnly && z.versionMatches);
    }
  }
  // 当時（v29→v30）の再現: Releases URL の manifest では v29 が zip を取れずに止まる
  const old = manifestFor('30', zip, 'https://github.com/NoobChanKawaii/MagnetHub/releases/download/v30/MagnetHub.app.zip');
  const r29 = await simulateOldClient('v29', { manifestUrl: MANIFEST_URL, transport: serve(old, zip) });
  assert.equal(r29.status, 'error');
  assert.equal(r29.reason, 'TypeError');
  assert.equal(r29.applied, null);
});

test('v32 新版の更新: ホストのファイル取得→SHA-256照合→入替（大きな base64 を往復させない）', { skip: !hasKey && 'release key なし' }, async () => {
  const zip = makeAppZip('33');
  const m = manifestFor('33', zip, RAW_ZIP('33'));
  const fetchFn = async (u) => { if (u === MANIFEST_URL) return { json: async () => m }; throw new TypeError('Load failed'); };
  const calls = [];
  const invoke = async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === 'download_update_file') return { sha256: m.sha256, size: zip.length };
    return undefined;
  };
  const r = await checkAndApplyAppUpdate({ fetchFn, invoke, currentVersion: '32', manifestUrl: MANIFEST_URL });
  assert.equal(r.status, 'applying');
  assert.deepEqual(calls.map((c) => c[0]), ['download_update_file', 'apply_app_update']);
  assert.deepEqual(calls[1][1], { version: '33', sha256: m.sha256 });
  // ホストの SHA-256 が署名と違えば入替を頼まない
  const bad = await checkAndApplyAppUpdate({ fetchFn, currentVersion: '32', manifestUrl: MANIFEST_URL,
    invoke: async (cmd) => { if (cmd === 'download_update_file') return { sha256: '0'.repeat(64) }; throw new Error('呼ばれてはいけない'); } });
  assert.equal(bad.status, 'error'); assert.equal(bad.reason, 'sha256'); assert.equal(bad.version, '33');
  // 入替の失敗（アプリの管理）は理由つきで返す（旧方式に落ちて同じ失敗を繰り返さない）
  const seen = [];
  const am = await checkAndApplyAppUpdate({ fetchFn, currentVersion: '32', manifestUrl: MANIFEST_URL,
    invoke: async (cmd) => { seen.push(cmd); if (cmd === 'download_update_file') return { sha256: m.sha256 }; throw 'app-management|macOSの「アプリの管理」でMagnetHubが許可されていないため入れ替えできません'; } });
  assert.equal(am.status, 'error'); assert.equal(am.reason, 'app-management'); assert.match(am.message, /アプリの管理/);
  assert.deepEqual(seen, ['download_update_file', 'apply_app_update']);
  // ホストが固まっても時間切れで error（「更新しています…」のまま止めない）
  const hung = await checkAndApplyAppUpdate({ fetchFn, currentVersion: '32', manifestUrl: MANIFEST_URL, timeouts: { download: 20, apply: 20 },
    invoke: async (cmd) => (cmd === 'download_update_file' ? { sha256: m.sha256 } : new Promise(() => {})) });
  assert.equal(hung.status, 'error'); assert.equal(hung.reason, 'timeout');
  // マニフェストが取れない（オフライン）
  const off = await checkAndApplyAppUpdate({ fetchFn: async () => { throw new TypeError('offline'); }, invoke, currentVersion: '32', manifestUrl: MANIFEST_URL });
  assert.equal(off.status, 'error'); assert.equal(off.reason, 'network');
});

test('v32 失敗理由の表示: Rust の "コード|理由"・旧版の固定文・想定外の文', async () => {
  assert.deepEqual(describeUpdateError('readonly|読み取り専用の場所（ディスクイメージ等）から起動しているため入れ替えできません'),
    { reason: 'readonly', message: '読み取り専用の場所（ディスクイメージ等）から起動しているため入れ替えできません' });
  assert.equal(describeUpdateError('アプリを入れ替えられません（権限）').message, 'アプリを入れ替えられません（権限）');
  assert.equal(describeUpdateError('<script>alert(1)</script>').message, '更新に失敗しました');
  assert.equal(describeUpdateError(new TypeError('x')).reason, 'network');
  const { updateResultText } = await import('../src/boot-web.js');
  assert.match(updateResultText({ status: 'error', version: '33', reason: 'readonly', message: '読み取り専用の場所から起動しています' }), /更新に失敗しました（v33）: 読み取り専用の場所から起動しています。次回起動時に再試行します/);
  assert.equal(updateResultText({ status: 'applying' }), null);
  assert.equal(updateResultText({ status: 'up-to-date' }), null);
});

test('v32 起動順: 自動更新はログイン画面・収集より先に走る（不具合のある版から抜け出せる）', () => {
  const boot = read('../src/boot-web.js');
  assert.ok(boot.indexOf('runAppUpdate(globalThis)') < boot.indexOf('await showLoginGate'));
  assert.match(boot, /mh-heartbeat/);
  assert.match(read('../src-tauri/src/main.rs'), /emit_to\("main", "mh-heartbeat"/);
  assert.match(read('../src-tauri/Info.plist'), /NSAppSleepDisabled<\/key>\s*<true\/>/);
});

test('v32 Rust ホスト: 終了を待ってから開き直す・場所の判定・重い処理は別スレッド', () => {
  const rs = read('../src-tauri/src/main.rs'), up = read('../src-tauri/src/updater.rs');
  assert.match(rs, /mod updater;/);
  const apply = rs.slice(rs.indexOf('async fn apply_app_update'));
  assert.match(apply, /spawn_blocking/);
  assert.match(apply, /RELAUNCH_SH/);
  assert.doesNotMatch(apply, /Command::new\("\/usr\/bin\/open"\)\.arg\(&target\)/); // 実行中に直接 open しない
  assert.match(up, /kill -0/);
  assert.match(up, /AppTranslocation/);
  assert.match(rs, /async fn download_update_file/);
  // 旧版（v30）は同期コマンドだった
  assert.doesNotMatch(rs, /\n#\[tauri::command\]\nfn (apply_app_update|download_update_zip|download_update_file)\(/);
});

test('v32 Rust ホスト単体テスト（rustc がある環境のみ）: SHA-256・入替・巻き戻し・待機役', { skip: spawnSync('rustc', ['--version']).status !== 0 && 'rustc なし' }, () => {
  const d = mkdtempSync(join(tmpdir(), 'mh-rs-'));
  try {
    execFileSync('rustc', ['--edition', '2021', '--test', new URL('../src-tauri/src/updater.rs', here).pathname, '-o', join(d, 't')], { stdio: 'pipe' });
    const out = execFileSync(join(d, 't'), { encoding: 'utf8' });
    assert.match(out, /test result: ok\. 10 passed/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('v32 版数一式が一致（version.txt / update-keys / tauri.conf / publish / www）', () => {
  const v = read('../../version.txt').trim();
  assert.match(v, /^(3[2-9]|[4-9]\d)$/);
  assert.equal(APP_VERSION, v);
  assert.equal(JSON.parse(read('../src-tauri/tauri.conf.json')).version, `${v}.0.0`);
  assert.equal(read('../../publish/version.txt').trim(), v);
  for (const f of ['app-updater.js', 'update-keys.js', 'boot-web.js', 'run-check.js', 'local-api.js', 'boot.js']) {
    assert.equal(read('../www/src/' + f), read('../src/' + f), 'www 未同期: ' + f);
  }
  assert.match(read('../../publish/docs/mac-app-workflow.yml.txt'), /release\/v\$\{V\}\/MagnetHub\.app\.zip/);
  assert.match(read('../../sign-manifest.mjs'), /simulateOldClient/);
});

test('v32 配布物: 画面が使う背景画像が公開リポジトリ経由のビルドでも入る（v31 の .app では欠落）', () => {
  const imgs = JSON.parse(read('../www-images.json'));
  const used = new Set();
  for (const f of ['../www/app.css', '../www/app.js']) for (const m of read(f).matchAll(/nature-(\d+|\$\{n\})\.jpg/g)) used.add(m[0]);
  const names = used.has('nature-${n}.jpg') ? [...Array(12)].map((_, i) => `nature-${i + 1}.jpg`) : [...used];
  for (const n of names) {
    assert.ok(imgs[n], '未収録: ' + n);
    assert.equal(createHash('sha256').update(Buffer.from(imgs[n].base64, 'base64')).digest('hex'), imgs[n].sha256);
    assert.equal(imgs[n].sha256, createHash('sha256').update(readFileSync(new URL('../www/' + n, here))).digest('hex'), '古い: ' + n);
  }
  assert.match(read('../tools/sync-www.mjs'), /www-images\.json/);
});
