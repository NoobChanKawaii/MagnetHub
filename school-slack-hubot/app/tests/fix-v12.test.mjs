// v12: 実機で Slack「exception」・N Lobby「時間切れ stage:extracting」・ポップアップ警告・重さ の修正
//  - 非表示窓でタイマーが止まっても待ちが進む（Rust が毎秒 __mhTick を eval）
//  - N Lobby は描画待ちに頼らず fetch した HTML / __NEXT_DATA__ から即抽出。何も無ければ空で返す
//  - Slack は詳細コード（段階・型・メソッド）、通信失敗のリトライと代替経路、localConfig の版違いに対応
//  - ポップアップ警告を出さない、背景の常時アニメ・ぼかし負荷を削減
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { APP_VERSION } from '../src/session.js';

const here = new URL('.', import.meta.url);
const read = (p) => readFileSync(new URL(p, here), 'utf8');
function load(source, extra = {}) {
  const code = read('../src-tauri/src/collect.js').replace('__MH_SOURCE__', source);
  const module = { exports: {} };
  vm.runInNewContext(code, { module, setTimeout, clearTimeout, Promise, JSON, Object, String, Number, Array, Math, Error, Date, URL, ...extra });
  return module.exports;
}
const loc = (href) => { const u = new URL(href); return { href, hostname: u.hostname, pathname: u.pathname }; };
const FAST = { loginWaitMs: 0, redirectWaitMs: 0, retryMs: 0, waitMs: 0 };
async function runOnce(source, env, opt = FAST) {
  const cj = load(source), sent = [], stages = [];
  await cj.run(env, (p) => sent.push(p), (s) => stages.push(s), opt);
  return { sent, stages };
}
// 最小の HTML パーサ（a[href] と script#__NEXT_DATA__ だけ）
class FakeDOMParser {
  parseFromString(html) {
    const as = [...html.matchAll(/<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({ href: '', textContent: m[2], getAttribute: () => m[1] }));
    const nd = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    return { querySelectorAll: () => as, getElementById: (id) => (id === '__NEXT_DATA__' && nd ? { textContent: nd[1] } : null) };
  }
}
const emptyDoc = { querySelectorAll: () => [], getElementById: () => null, body: null };

test('バージョン目印は v12 以降（src と www の両方）', () => {
  assert.match(APP_VERSION, /login-gate v(1[2-9]|[234][0-9])$/);
  assert.match(read('../www/src/session.js'), /login-gate v\$\{NUMERIC_VERSION\}`/);
  assert.doesNotMatch(read('../src/session.js') + read('../www/src/session.js'), /v11/);
});

test('非表示窓: setTimeout が一切発火しなくても tick で待ちが進む', async () => {
  const cj = load('nlobby', { setTimeout: () => 0, clearTimeout: () => {} });
  let done = false;
  const p = cj.sleep(30).then(() => { done = true; });
  cj.tick(); await Promise.resolve();
  assert.equal(done, false); // まだ時刻前
  await new Promise((r) => setTimeout(r, 40));
  cj.tick(); await p;
  assert.equal(done, true);
  // within も tick で時間切れにできる（fetch が止まっても全体は止まらない）
  const w = cj.within(new Promise(() => {}), 10, 'x-timeout');
  await new Promise((r) => setTimeout(r, 20));
  cj.tick();
  await assert.rejects(w, (e) => e.code === 'x-timeout');
});

test('Rust: 収集ループが毎秒 __mhTick を eval し、収集窓スクリプトが __mhTick を公開', () => {
  const rs = read('../src-tauri/src/main.rs');
  const loop = rs.slice(rs.indexOf('let out = loop'), rs.indexOf('let _ = w.destroy()'));
  assert.match(loop, /w\.eval\("window\.__mhTick&&window\.__mhTick\(\)"\)/);
  assert.match(read('../src-tauri/src/collect.js'), /defineProperty\(window, '__mhTick'/);
});

test('N Lobby: 表示中DOMが空でも一覧ページを fetch して即抽出（描画待ちしない）', async () => {
  const fetched = [];
  const env = { location: loc('https://nlobby.nnn.ed.jp/'), document: emptyDoc, DOMParser: FakeDOMParser,
    fetch: async (u, init) => { fetched.push([u, init.credentials]);
      return u.endsWith('/news') ? { ok: true, url: u, text: async () => '<a href="/news/12"> 冬期スクーリングのお知らせ </a><a href="/home">ホーム画面</a>' } : { ok: false, url: u }; } };
  const { sent, stages } = await runOnce('nlobby', env);
  assert.deepEqual(stages, ['started', 'extracting']);
  assert.equal(sent[0].items.length, 1); assert.equal(sent[0].items[0].id, 'https://nlobby.nnn.ed.jp/news/12');
  assert.deepEqual(fetched, [['https://nlobby.nnn.ed.jp/news', 'include']]); // 同一オリジンのみ・見つかったら止める
});

test('N Lobby: Next.js の埋め込みデータからお知らせを拾う', async () => {
  const data = { props: { pageProps: { news: [{ id: 7, title: '進路面談の日程について', publishedAt: '2026-12-01' }, { id: 8, title: 'x' }] } } };
  const html = '<script id="__NEXT_DATA__" type="application/json">' + JSON.stringify(data) + '</script>';
  const env = { location: loc('https://nlobby.nnn.ed.jp/'), document: emptyDoc, DOMParser: FakeDOMParser,
    fetch: async (u) => ({ ok: true, url: u, text: async () => html }) };
  const { sent } = await runOnce('nlobby', env);
  assert.equal(sent[0].items.length, 1);
  assert.equal(sent[0].items[0].id, 'nlobby-7');
  assert.equal(sent[0].items[0].title, '進路面談の日程について');
  assert.equal(sent[0].items[0].created_at, '2026-12-01');
});

test('N Lobby: 何も見つからなければ時間切れでなく空で返す／fetch がログインへ飛べば要ログイン／外部URLは拾わない', async () => {
  const none = { location: loc('https://nlobby.nnn.ed.jp/'), document: emptyDoc, DOMParser: FakeDOMParser,
    fetch: async (u) => ({ ok: true, url: u, text: async () => '<a href="https://evil.example/news/1">お知らせ偽物です</a>' }) };
  assert.deepEqual((await runOnce('nlobby', none)).sent, [{ error: 'nlobby-empty', detail: 'nlobby-empty' }]); // v37: 0件を成功にしない
  const hang = { ...none, fetch: () => new Promise(() => {}) }; // fetch が返らなくても止まらない
  const t0 = Date.now();
  assert.deepEqual((await runOnce('nlobby', hang, { ...FAST, fetchMs: 20 })).sent, [{ error: 'nlobby-empty', detail: 'nlobby-empty' }]);
  assert.ok(Date.now() - t0 < 2000);
  const login = { ...none, fetch: async () => ({ ok: true, url: 'https://accounts.google.com/v3/signin', text: async () => '' }) };
  assert.deepEqual((await runOnce('nlobby', login)).sent, [{ loginRequired: true }]);
});

// ---- Slack ----
class FD { constructor() { this.m = {}; } append(k, v) { this.m[k] = v; } }
const lsOf = (obj) => { const m = new Map(Object.entries(obj)); return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
const okResp = (method) => ({
  'auth.test': { ok: true, user_id: 'UME' },
  'client.counts': { ok: true, channels: [{ id: 'C1', has_unreads: true, mention_count: 0 }, { id: 'C2', has_unreads: true }], ims: [], mpims: [] },
  'users.conversations': { ok: true, channels: [{ id: 'C1', name: '連絡' }, { id: 'C2', name: '雑談' }] },
  'conversations.history': { ok: true, messages: [{ ts: '200.1', user: 'U2', text: 'お知らせ' }] },
  'users.info': { ok: true, user: { name: 'u2' } },
})[method];
const cfgV2 = JSON.stringify({ teams: { T1: { id: 'T1', domain: 'n-highschool', token: 'xoxc-t' } } });

test('Slack: ワークスペースAPIが通信失敗(CORS等)なら1回リトライ後 app.slack.com の同一オリジンAPIへ切替', async () => {
  const urls = [];
  const env = { location: loc('https://app.slack.com/client/T1'), FormData: FD, localStorage: lsOf({ localConfig_v2: cfgV2 }),
    fetch: async (u, init) => {
      urls.push(u);
      assert.equal(init.credentials, 'include'); assert.equal(init.method, 'POST');
      if (u.startsWith('https://n-highschool.slack.com/')) throw new TypeError('Load failed');
      const m = u.split('/api/')[1].split('?')[0];
      return { status: 200, json: async () => okResp(m) };
    } };
  const { sent } = await runOnce('slack', env);
  assert.equal(sent[0].items.length, 2);
  assert.equal(sent[0].unreadSnapshot, true);
  assert.deepEqual(urls.slice(0, 3), ['https://n-highschool.slack.com/api/auth.test', 'https://n-highschool.slack.com/api/auth.test', 'https://app.slack.com/api/auth.test?slack_route=T1']);
  assert.ok(urls.slice(3).every((u) => u.startsWith('https://app.slack.com/api/'))); // 通った経路を以後使う
  const methods = urls.map((u) => u.split('/api/')[1].split('?')[0]);
  const cj = load('slack');
  assert.ok(methods.every((m) => cj.SLACK_READ_ONLY.includes(m))); // 読み取り専用のまま
});

test('Slack: 全経路で通信失敗なら slack-fetch:<メソッド>、想定外例外は段階と型だけ（文言・個人情報なし）', async () => {
  const base = { location: loc('https://app.slack.com/client/T1'), FormData: FD, localStorage: lsOf({ localConfig_v2: cfgV2 }) };
  const all = await runOnce('slack', { ...base, fetch: async () => { throw new TypeError('Failed to fetch taro@example.com'); } });
  assert.deepEqual(all.sent, [{ error: 'extract', detail: 'slack-fetch:auth.test' }]);
  const odd = await runOnce('slack', { ...base, FormData: function () { throw new TypeError('担任 太郎'); } });
  assert.deepEqual(odd.sent, [{ error: 'extract', detail: 'exception:slack:TypeError' }]);
  for (const s of [all, odd]) assert.doesNotMatch(JSON.stringify(s.sent), /taro|太郎|example/);
  const hang = await runOnce('slack', { ...base, fetch: () => new Promise(() => {}) }, { ...FAST, fetchMs: 10 });
  assert.deepEqual(hang.sent, [{ error: 'extract', detail: 'slack-timeout:auth.test' }]);
  // 最長メソッド名でも詳細コードは 40 字以内（画面の安全フィルタで落ちない）
  assert.ok('slack-timeout:conversations.history'.length <= 40 && 'slack-not-json:conversations.history'.length <= 40);
});

test('Slack: localConfig の版違い（v3キー・配列・url欄）でも学校ワークスペースを見つける。他校/他WSは使わない', () => {
  const cj = load('slack');
  const v3 = lsOf({ localConfig_v3: JSON.stringify({ teams: [{ id: 'T9', url: 'https://n-highschool.slack.com/', token: 'xoxc-9' }] }) });
  assert.equal(cj.slackTeam({ localStorage: v3 }).team.token, 'xoxc-9');
  const other = lsOf({ localConfig_v2: JSON.stringify({ teams: { T2: { domain: 'other-ws', token: 'xoxc-x' } } }) });
  assert.deepEqual(cj.slackTeam({ localStorage: other }), { why: 'no-team' });
  const noTok = lsOf({ localConfig_v2: JSON.stringify({ teams: { T1: { domain: 'n-highschool' } } }) });
  assert.deepEqual(cj.slackTeam({ localStorage: noTok }), { why: 'no-token' });
  assert.deepEqual(cj.slackTeam({ localStorage: lsOf({}) }), { why: 'no-config' });
});

test('Slack: 一部チャンネルの履歴失敗では全体を落とさず、その回は「無い=既読」にしない', async () => {
  const env = { location: loc('https://app.slack.com/client/T1'), FormData: FD, localStorage: lsOf({ localConfig_v2: cfgV2 }),
    fetch: async (u, init) => {
      const m = u.split('/api/')[1].split('?')[0];
      if (m === 'conversations.history' && init.body.m.channel === 'C2') return { status: 200, json: async () => ({ ok: false, error: 'channel_not_found' }) };
      return { status: 200, json: async () => okResp(m) };
    } };
  const { sent } = await runOnce('slack', env);
  assert.equal(sent[0].items.length, 1);
  assert.equal(sent[0].unreadSnapshot, false);
  // 全滅ならその理由で失敗
  const dead = { ...env, fetch: async (u) => { const m = u.split('/api/')[1].split('?')[0];
    return { status: 200, json: async () => (m === 'conversations.history' ? { ok: false, error: 'missing_scope' } : okResp(m)) }; } };
  assert.deepEqual((await runOnce('slack', dead)).sent, [{ error: 'extract', detail: 'slack:missing_scope' }]);
});

test('収集スクリプト: 送信系APIを含まない・読み取りメソッド一覧は不変', () => {
  const code = read('../src-tauri/src/collect.js');
  assert.ok(!/chat\.post|conversations\.(join|mark)|reactions\.add|chat\.update|files\.upload/.test(code));
  assert.deepEqual([...load('slack').SLACK_READ_ONLY], ['auth.test', 'client.counts', 'users.conversations', 'conversations.history', 'users.info']);
  assert.doesNotMatch(code, /password|passwd/i);
});

test('画面: ポップアップ警告トーストを出さず、アプリ版はホスト経由・失敗時は詳細パネルへ静かに（www と site）', () => {
  for (const p of ['../www/app.js', '../../site/static/app.js']) {
    const js = read(p);
    assert.doesNotMatch(js, /ポップアップがブロック/, p);
    assert.doesNotMatch(js, /toastLink/, p);
    const body = js.slice(js.indexOf('function openSlack'), js.indexOf('window.__openSlack'));
    assert.match(body, /magnetHub\.openExternal\(L\.web\)/, p);
    assert.doesNotMatch(body, /window\.open\([^)]*noopener/, p); // noopener 付きは成功しても null → 誤検知の原因
    assert.match(body, /openItem\(it\)/, p);
  }
});

test('軽量化: 背景の常時アニメ停止・ぼかし削減・回転間隔6分・非表示で停止・reduced-motion 尊重（www と site）', () => {
  for (const p of ['../www/app.css', '../../site/static/app.css']) {
    const css = read(p);
    const blk = css.slice(css.indexOf('v12 軽量化'));
    assert.ok(blk.length > 100, p);
    assert.match(blk, /\.nature-slide[\s\S]*\.fog[\s\S]*animation: none !important/, p);
    assert.match(blk, /--glass-blur: blur\(12px\)/, p);
    assert.match(blk, /\.pill, \.chip, \.badge[\s\S]*backdrop-filter: none !important/, p);
    assert.match(blk, /@media \(prefers-reduced-motion: reduce\)/, p);
  }
  // v35: 写真ローテーションは背景映像と一緒に bg-player.js へ移設（写真は映像のフォールバックも兼ねる）
  for (const p of ['../www/bg-player.js', '../../site/static/bg-player.js']) {
    const rot = read(p);
    assert.match(rot, /PHOTO_MS = 360000/, p);
    assert.match(rot, /visibilitychange[\s\S]*clearTimeout\(pTimer\)/, p);
    assert.match(rot, /prefers-reduced-motion: reduce/, p);
    assert.doesNotMatch(rot, /setInterval/, p);
  }
});

import { judgeItem } from '../src/core/judge.js';
test('Google Classroomの新しい課題通知は既定で除外', () => {
  const r = judgeItem({ title: '新しい課題：12/10_コミュ活WS', body: 'Google Classroom', sender: '自分', source: 'gmail', score: 64 }, {});
  assert.equal(r.hidden?.kind, 'classroom');
  const keep = judgeItem({ title: 'レポート提出期限のお知らせ', body: '課題の締切', source: 'gmail', score: 64 }, {});
  assert.equal(keep.hidden, null);
});
