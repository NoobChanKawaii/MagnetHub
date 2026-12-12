// v37: N Lobby収集修正（ホーム1件で終わらない／ログイン画面テキスト判定／0件を成功にしない／カード・日付）
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { collectState } from '../src/local-api.js';
import { COLLECT_ERROR_CODES } from '../src/run-check.js';

const here = new URL('.', import.meta.url);
const read = (p) => readFileSync(new URL(p, here), 'utf8');
function load() {
  const code = read('../src-tauri/src/collect.js').replace('__MH_SOURCE__', 'nlobby');
  const module = { exports: {} };
  vm.runInNewContext(code, { module, setTimeout, clearTimeout, Promise, JSON, Object, String, Number, Array, Math, Error, Date, URL });
  return module.exports;
}
const loc = (href) => { const u = new URL(href); return { href, hostname: u.hostname, pathname: u.pathname }; };
const FAST = { loginWaitMs: 0, redirectWaitMs: 0, retryMs: 0, waitMs: 0, fetchMs: 100 };
const anchor = (href, text, parentText = '') => ({ href: 'https://nlobby.nnn.ed.jp' + href, textContent: text,
  getAttribute: () => href, parentElement: { textContent: parentText } });
async function runOnce(env) {
  const cj = load(), sent = [];
  await cj.run(env, (p) => sent.push(p), () => {}, FAST);
  return sent;
}

test('ホームで1件拾えても一覧を辿って統合する', async () => {
  const doc = { querySelectorAll: (sel) => sel === 'a[href]'
      ? [anchor('/news/1', 'ホームのお知らせ'), anchor('/news', 'お知らせ一覧')] : [],
    getElementById: () => null, body: { textContent: '' } };
  const env = { location: loc('https://nlobby.nnn.ed.jp/'), document: doc,
    fetch: async (u) => ({ ok: true, url: u, text: async () =>
      '<a href="/news/1">ホームのお知らせ</a><a href="/news/2">二つ目のお知らせ</a><a href="/news/3">三つ目のお知らせ</a>' }) };
  const sent = await runOnce(env);
  assert.equal(sent[0].items.length, 3);
});

test('ログイン画面（パスは/のまま）をテキストで判定', async () => {
  const doc = { querySelectorAll: () => [], getElementById: () => null,
    body: { textContent: 'N Lobby ログイン N高グループ生 高校メールアドレスのみ利用できます' } };
  const sent = await runOnce({ location: loc('https://nlobby.nnn.ed.jp/'), document: doc, fetch: async () => { throw new Error('x'); } });
  assert.deepEqual(sent, [{ loginRequired: true }]);
});

test('0件は nlobby-empty 失敗として画面に出る', async () => {
  const doc = { querySelectorAll: () => [], getElementById: () => null, body: { textContent: 'ホーム' } };
  const sent = await runOnce({ location: loc('https://nlobby.nnn.ed.jp/'), document: doc,
    fetch: async (u) => ({ ok: true, url: u, text: async () => '<p>何もない</p>' }) });
  assert.deepEqual(sent, [{ error: 'nlobby-empty', detail: 'nlobby-empty' }]);
  assert.ok(COLLECT_ERROR_CODES.includes('nlobby-empty'));
  const st = collectState('nlobby', true, { ok: false, reason: 'nlobby-empty', detail: 'nlobby-empty' }, false);
  assert.equal(st.state, 'failed');
  assert.match(st.message, /1件も読み取れなかった/);
});

test('カード型DOMと日付抽出、規約リンク除外', () => {
  const cj = load();
  const card = { textContent: '2026/12/10 冬期スクーリングの持ち物について', querySelector: () => null };
  const doc = { querySelectorAll: (sel) => sel === 'a[href]'
      ? [anchor('/info/terms', '利用規約はこちら'), anchor('/announcements/9', '進路面談の日程', '2026年12月11日 進路面談の日程')]
      : [card],
    getElementById: () => null, body: { textContent: '' } };
  const items = cj.nlobbyExtract(doc, 'https://nlobby.nnn.ed.jp');
  assert.equal(items.length, 2);
  assert.equal(items.find((i) => i.url).created_at, '2026-12-11');
  const c = items.find((i) => !i.url);
  assert.match(c.title, /冬期スクーリング/);
  assert.equal(c.created_at, '2026-12-10');
  // idが周期で変わらない
  assert.equal(cj.nlobbyExtract(doc, 'https://nlobby.nnn.ed.jp').find((i) => !i.url).id, c.id);
});
