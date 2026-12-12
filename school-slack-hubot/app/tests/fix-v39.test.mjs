// v39: N Lobby中身取得（一覧→詳細本文）／ゴミ項目削除／100%同じ内容はチャンネル違いでも1件
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { judgeAll } from '../src/pipeline.js';
import { defaultProfiles } from '../src/core/filters.js';
import { isJunkNlobby } from '../src/collectors.js';

const here = new URL('.', import.meta.url);
const read = (p) => readFileSync(new URL(p, here), 'utf8');
function load() {
  const code = read('../src-tauri/src/collect.js').replace('__MH_SOURCE__', 'nlobby');
  const module = { exports: {} };
  vm.runInNewContext(code, { module, setTimeout, clearTimeout, Promise, JSON, Object, String, Number, Array, Math, Error, Date, URL });
  return module.exports;
}
const FAST = { loginWaitMs: 0, redirectWaitMs: 0, retryMs: 0, waitMs: 0, fetchMs: 100, ssoWaitMs: 100,
  listWaitMs: 600, detailWaitMs: 600, scrollMs: 0 };
const anchor = (href, text) => ({ href: 'https://nlobby.nnn.ed.jp' + href, innerText: text, textContent: text,
  getAttribute: () => href, parentElement: { textContent: text } });

test('N Lobby: /news一覧から詳細を開いて本文まで取る（ナビは拾わない）', async () => {
  const cj = load();
  const store = new Map();
  const sessionStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  const listDoc = { querySelectorAll: (sel) => sel === 'a[href]' ? [
      anchor('/news', '99+\nお知らせ'), anchor('/auth', 'ログインする'),
      anchor('/news/101', '未読\n2026/12/12\n冬期スクーリングの持ち物について'),
      anchor('/news/102', '2026/12/11\nレポート提出期限のお知らせ'),
    ] : [], getElementById: () => null, body: { textContent: 'お知らせ一覧' } };
  const detailDoc = (title, body) => {
    const main = { innerText: `ホーム\nお知らせ一覧\n${title}\n2026/12/12\n発信: 普通科推進室\n${body}\n一覧へ戻る`,
      textContent: '', querySelectorAll: () => [] };
    return { querySelectorAll: () => [], querySelector: () => main, getElementById: () => null,
      body: { textContent: title + body } };
  };
  const pages = {
    '/news': listDoc,
    '/news/101': detailDoc('冬期スクーリングの持ち物について', '冬期スクーリングでは上履きと筆記用具を持参してください。集合は9時です。'),
    '/news/102': detailDoc('レポート提出期限のお知らせ', '12月レポートの提出期限は12月15日です。Zen Studyから提出してください。'),
  };
  let path = '/';
  const sent = [];
  for (let step = 0; step < 6 && !sent.length; step++) {
    const env = { document: pages[path] || listDoc, sessionStorage, fetch: async () => { throw new Error('x'); },
      location: { href: 'https://nlobby.nnn.ed.jp' + path, hostname: 'nlobby.nnn.ed.jp', pathname: path,
        replace: (u) => { path = new URL(u).pathname; } } };
    await cj.run(env, (p) => sent.push(p), () => {}, FAST);
  }
  assert.equal(sent.length, 1);
  const items = sent[0].items;
  assert.equal(items.length, 2);
  assert.equal(items[0].title, '冬期スクーリングの持ち物について');
  assert.match(items[0].body, /上履きと筆記用具/);
  assert.equal(items[0].sender, '普通科推進室');
  assert.equal(items[0].created_at, '2026-12-12');
  assert.match(items[1].body, /12月15日/);
  assert.ok(!items.some((i) => /ログインする|99\+/.test(i.title)));
});

test('ゴミ項目（ログインする／99+お知らせ）は表示・保存から消える', () => {
  const junk = [
    { id: 'nlobby:x1', source: 'nlobby', kind: 'nlobby_notice', title: 'ログインする', body: '', ts: 1, read: false },
    { id: 'nlobby:x2', source: 'nlobby', kind: 'nlobby_notice', title: '99+お知らせ', body: '99+', ts: 2, read: false },
  ];
  assert.ok(junk.every(isJunkNlobby));
  const out = judgeAll(junk, defaultProfiles()[0]);
  assert.equal(out.length, 0);
});

test('重複: 同じ内容が複数チャンネルに並んでも締切一覧で1件（似ただけは残る）', () => {
  const body = 'レポートの提出期限は12月15日です。Zen Studyから提出してください。期限を過ぎると単位に影響します。';
  const mk = (id, channel, ts, b = body) => ({ id, source: 'slack', kind: 'channel_post', channel,
    sender: 'staff_info', title: '', body: b, ts, created_at: '2026-12-12T00:00:00Z', read: false });
  const out = judgeAll([
    mk('slack:C1-1', 'info_お知らせ', 100000), mk('slack:C2-1', '普通科_お知らせ', 103600),
    mk('slack:C3-1', 'olcp_ユニット1', 107200),
    mk('slack:C4-1', 'info_お知らせ', 110800, body.replace('12月15日', '12月20日')),
  ], defaultProfiles()[0], { now: Date.parse('2026-12-12T00:00:00Z') });
  const same = out.filter((i) => (i.member_ids || []).includes('slack:C1-1'));
  assert.equal(same.length, 1);
  assert.ok(same[0].member_ids.includes('slack:C2-1') && same[0].member_ids.includes('slack:C3-1'));
  // 締切が違うものは別項目として残る（消さない）
  assert.ok(out.some((i) => (i.member_ids || []).includes('slack:C4-1')));
});
