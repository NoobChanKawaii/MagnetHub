// v15: 要点表示の課題修正（見出し優先・定型句除去・見切れ防止・期限切れは末尾）
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { brief, stripMarks, whatOf } from '../src/core/summary.js';

const NOW = new Date(2026, 11, 11, 9, 0).getTime();
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('実機写真: 締切間近の繰り返し・挨拶・装飾記号を見出しにしない', () => {
  assert.equal(whatOf({ body: '締切間近1::締切間近2::締切間近3::締切間近4\nキャリア相談会の参加者募集\n応募締切: 12/1 23:59' }), 'キャリア相談会の参加者募集');
  assert.equal(whatOf({ body: 'お疲れさまです。\n奨学金の応募受付を開始しました。\n締切: 12/21 10:00' }), '奨学金の応募受付開始');
  assert.equal(whatOf({ body: 'お疲れさまです、磁石祭2027 出展企画の募集です。\n締切: 1/10' }), '磁石祭2027 出展企画の募集');
  assert.equal(whatOf({ body: '\\\\ 重要なお知らせ\n磁石祭2027 文化祭製作委員会メンバー募集\n締切: 11/2' }), '磁石祭2027 文化祭製作委員会メンバー募集');
  assert.equal(stripMarks('締切間近1::締切間近2::'), '締切間近1 締切間近2');
  assert.doesNotMatch(brief({ body: '\\\\ 重要なお知らせ\n磁石祭2027 文化祭製作委員会メンバー募集\n締切: 11/2' }, { now: NOW }).what, /[\\:：]/);
});

test('見出し優先: 太字・【】見出しを本文の案内文より先に拾う／長題は切れ目で切る', () => {
  assert.equal(whatOf({ body: '皆さん、こんにちは。\n*:mega: 美進ゼミ トークセッション*\n締切: 12/20 23:59' }), '美進ゼミ トークセッション');
  const long = whatOf({ body: '応募受付中 あなたの「好き」を武器に、返済不要の奨学金で海外留学に挑戦するプログラムの参加者募集' });
  assert.ok(Array.from(long).length <= 43, long);
  assert.ok(!long.endsWith('で…') && !long.endsWith('に…'), long);
});

test('期限切れは一覧ソートで末尾・ダッシュボード重要/締切から除外', () => {
  const api = read('../src/local-api.js');
  assert.match(api, /\(a\.expired\?1:0\)-\(b\.expired\?1:0\)/);
  assert.match(api, /important_unread:vis\.filter\(x=>!x\.read&&x\.level==='high'&&!x\.expired\)/);
  assert.match(api, /deadlines:vis\.filter\(x=>x\.deadline&&!x\.expired\)/);
  const css = read('../../site/static/app.css');
  assert.match(css, /\.bf-what \{[^}]*flex: 1 1 100%;[^}]*overflow-wrap: anywhere/);
});

test('一行圧縮: 日時・フィラー・丁寧述語を落として名詞句化、本文重心で見出しを選ぶ', () => {
  assert.equal(whatOf({ body: 'ぜひご参加ください。\n冬期オンライン説明会を12/14（日）10:00に開催します。\n応募締切: 12/12' }), '冬期オンライン説明会開催');
  assert.equal(whatOf({ body: '奨学金の案内です。\n返済不要の奨学金の応募受付を開始しました。\n奨学金の締切は12/21です。' }), '返済不要の奨学金の応募受付開始');
});
