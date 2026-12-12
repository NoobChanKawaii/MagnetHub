// v38: N Lobby SSOログイン修正／背景は自然の景色だけ／ミニゲーム削除
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';

const here = new URL('.', import.meta.url);
const read = (p) => readFileSync(new URL(p, here), 'utf8');
const has = (p) => existsSync(new URL(p, here));
function loadCollect() {
  const code = read('../src-tauri/src/collect.js').replace('__MH_SOURCE__', 'nlobby');
  const module = { exports: {} };
  vm.runInNewContext(code, { module, setTimeout, clearTimeout, Promise, JSON, Object, String, Number, Array, Math, Error, Date, URL });
  return module.exports;
}
const loc = (href) => { const u = new URL(href); return { href, hostname: u.hostname, pathname: u.pathname }; };
const FAST = { loginWaitMs: 0, redirectWaitMs: 0, retryMs: 0, waitMs: 0, fetchMs: 100, ssoWaitMs: 1200 };

test('N Lobbyログイン画面でGoogleボタンを押してSSO遷移したら要ログインで確定しない', async () => {
  const cj = loadCollect(), sent = [];
  let clicked = 0;
  const btn = { textContent: 'Googleでログイン', getAttribute: () => null,
    click() { clicked++; env.location = loc('https://accounts.google.com/o/oauth2/auth'); } };
  const doc = { querySelectorAll: (sel) => sel.includes('button') ? [btn] : [],
    getElementById: () => null, body: { textContent: 'N Lobby ログイン 高校メールアドレスのみ利用できます' } };
  const env = { location: loc('https://nlobby.nnn.ed.jp/'), document: doc, sessionStorage: { getItem: () => null, setItem() {} },
    fetch: async () => { throw new Error('x'); } };
  await cj.run(env, (p) => sent.push(p), () => {}, FAST);
  assert.equal(clicked, 1);
  assert.deepEqual(sent, []); // 遷移先で再実行される。ここで loginRequired を出さない
});

test('SSOでそのまま入れたら収集を続ける', async () => {
  const cj = loadCollect(), sent = [];
  const btn = { textContent: 'Googleアカウントでログイン', getAttribute: () => null,
    click() { doc.body.textContent = 'お知らせ一覧'; } };
  const anchor = { href: 'https://nlobby.nnn.ed.jp/news/1', textContent: '大事なお知らせ',
    getAttribute: () => '/news/1', parentElement: { textContent: '' } };
  const doc = { querySelectorAll: (sel) => sel.includes('button') ? [btn] : sel === 'a[href]' ? [anchor] : [],
    getElementById: () => null, body: { textContent: 'N Lobby ログイン 高校メールアドレスのみ利用できます' } };
  const env = { location: loc('https://nlobby.nnn.ed.jp/'), document: doc, sessionStorage: { getItem: () => null, setItem() {} },
    fetch: async (u) => ({ ok: true, url: u, text: async () => '<a href="/news/1">大事なお知らせ</a>' }) };
  await cj.run(env, (p) => sent.push(p), () => {}, FAST);
  assert.equal(sent[0].items.length, 1);
});

test('Googleボタンが無ければ従来どおり要ログイン', async () => {
  const cj = loadCollect(), sent = [];
  const doc = { querySelectorAll: () => [], getElementById: () => null,
    body: { textContent: 'N Lobby ログイン 高校メールアドレスのみ利用できます' } };
  await cj.run({ location: loc('https://nlobby.nnn.ed.jp/'), document: doc, fetch: async () => { throw new Error('x'); } },
    (p) => sent.push(p), () => {}, FAST);
  assert.deepEqual(sent, [{ loginRequired: true }]);
});

test('ログイン窓: N Lobby完了はURLで判定せず画面テキスト（login_probe）で確定する', () => {
  const rs = read('../src-tauri/src/main.rs');
  assert.match(rs, /2 => false/);
  assert.match(rs, /fn login_probe/);
  assert.match(rs, /LOGIN_JS/);
  assert.match(rs, /stateName: 'logged-in'/);
  assert.ok(has('../src-tauri/capabilities/login.json'));
  assert.match(read('../src-tauri/build.rs'), /login_probe/);
});

test('背景: 人・動物・建物・抽象などを除き自然の景色だけ、長尺Commonsは使わない', () => {
  const ctx = { window: {} }; vm.createContext(ctx);
  vm.runInContext(read('../../site/static/bg-videos.js'), ctx);
  vm.runInContext(read('../../site/static/bg-player.js'), ctx);
  const C = ctx.window.MHBgCore;
  const all = C.filterVideos(ctx.window.MH_BG_VIDEOS, ctx.window.MH_BG_CATS, 'all');
  assert.ok(all.length > 500, '自然の景色が十分残る: ' + all.length);
  for (const bad of ['feet-walking-on-the-beach', 'a-female-surfer-at-the-beach', 'abstract-red-fabric-flowing',
    'medieval-castle-in-the-mountains', 'cargo-ship-full-of-containers', 'dolphins-underwater',
    'black-ink-underwater', 'wooden-pier-over-a-body-of-water', 'skiers-on-a-snowy-slope'])
    assert.equal(C.isNatureSlug(bad), false, bad);
  for (const good of ['waterfall-landing-in-a-small-body-of-water', 'sun-rays-over-forest-treetops', 'aerial-shot-of-calm-blue-sea'])
    assert.equal(C.isNatureSlug(good), true, good);
  const html = read('../../site/static/index.html');
  assert.doesNotMatch(html, /bg-long\.js/);
  assert.doesNotMatch(read('../../site/static/bg-player.js'), /longs\.length \?/);
});

test('ミニゲーム削除: ナビ・画面・ファイルなし', () => {
  const html = read('../../site/static/index.html');
  assert.doesNotMatch(html, /ミニゲーム|game-core|game-ui|#\/game/);
  assert.doesNotMatch(read('../../site/static/app.js'), /routes\.game|MHGame/);
  assert.equal(has('../../site/static/game-core.js'), false);
  assert.equal(has('../../site/static/game-ui.js'), false);
});
