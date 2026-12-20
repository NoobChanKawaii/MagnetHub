// 正式版3（内部43）: コンシェルジュはローカル絶対（外部AI削除）＋文型/スロット/辞書照合で賢く
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { parseConcierge, conciergeReply, conciergeChat, nearestTemplates } from '../src/concierge.js';
import { createLocalApi } from '../src/local-api.js';
import { defaultProfiles } from '../src/core/filters.js';
import { APP_VERSION, DISPLAY_VERSION } from '../src/update-keys.js';
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('版: 正式版3（内部43）以降、CSPに外部AI先がない', () => {
  assert.ok(Number(APP_VERSION) >= 43);
  assert.equal(Number(DISPLAY_VERSION), Number(APP_VERSION) - 40);
  assert.equal(read('../../version.txt').trim(), APP_VERSION);
  const conf = JSON.parse(read('../src-tauri/tauri.conf.json'));
  assert.equal(conf.version, APP_VERSION + '.0.0');
  assert.doesNotMatch(conf.app.security.csp, /generativelanguage|openai|anthropic/i);
  assert.equal(existsSync(new URL('../src/concierge-ai.js', import.meta.url)), false);
});

test('言い換えコーパス: 自然な言い方を文型＋スロットで理解する', () => {
  const cases = [
    ['田中先生からの連絡は重要視して', { op: 'boost', senders: ['田中先生'] }],
    ['田中先生のやつは絶対見逃したくない', { op: 'boost', senders: ['田中先生'] }],
    ['先生からの連絡だけ拾って', { op: 'boost', senders: ['先生'] }],
    ['宣伝みたいなのはもううんざり', { op: 'mute', keywords: ['宣伝'] }],
    ['雑談チャンネルはうるさいから消しといて', { op: 'mute', channels: ['雑談'] }],
    ['同好会の告知はちゃんと拾ってほしいな', { op: 'boost', keywords: ['同好会'] }],
    ['メールで来るやつだけ大事にして', { op: 'boost', sources: ['gmail'] }],
    ['全体メンションは弱めでいい', { op: 'suppress', mention: 'broadcast' }],
    ['DMは絶対に表示して', { op: 'boost', dm: true }],
    ['キャンペーン系はミュート', { op: 'mute', keywords: ['キャンペーン'] }],
    ['宣伝とか広告は下げて', { op: 'suppress', keywords: ['宣伝', '広告'] }],
    ['Gmailの宣伝だけ隠してSlackはそのまま', { op: 'mute', keywords: ['宣伝'], sources: ['gmail'] }],
  ];
  for (const [q, want] of cases) {
    const p = parseConcierge(q);
    assert.equal(p.intent, 'add-block', q + ' ' + JSON.stringify(p));
    for (const [k, v] of Object.entries(want)) assert.deepEqual(p[k], v, q + ' ' + k);
  }
  assert.deepEqual(parseConcierge('重要じゃないやつは全部隠して'), { intent: 'only-important', enabled: true });
  assert.deepEqual(parseConcierge('やっぱ全部見せて'), { intent: 'only-important', enabled: false });
  const multi = parseConcierge('原神同好会は拾って、他の同好会は隠して');
  assert.equal(multi.intent, 'add-blocks');
  assert.deepEqual(multi.blocks[1].exclude_keywords, ['原神同好会']);
  const ev = parseConcierge('イベント募集は任意なら下げて');
  assert.equal(ev.op, 'suppress');
  assert.ok(ev.keywords.includes('募集') && ev.keywords.includes('任意'));
});

test('実在の送信者/チャンネル名は辞書照合でスロットになる（本名でも端末内だけ）', () => {
  const ctx = { items: [{ sender: '山田太郎', channel: '連絡_全体', level: 'high', read: false, brief: { text: 'x' } }],
    profiles: defaultProfiles(), activeProfile: 'standard' };
  const r = conciergeReply('山田太郎からの連絡は重要視して', ctx);
  assert.deepEqual(r.proposal.block.match.senders, ['山田太郎']);
  const c = conciergeReply('連絡_全体は弱めて', ctx);
  assert.deepEqual(c.proposal.block.match.channels, ['連絡_全体']);
});

test('分からない言い方は決めつけず候補を出す', () => {
  const r = conciergeReply('なんかいい感じにして', { items: [] });
  assert.equal(r.proposal, null);
  assert.ok(r.choices.length >= 1);
  assert.ok(nearestTemplates('今日の要点おしえて').includes('今日の要点を教えて'));
});

test('ローカル絶対: 保存済みAPIキーは消え、外部AIエンドポイントはない', async () => {
  const mem = new Map([['concierge_ai', { apiKey: 'AIza-secret' }]]);
  const store = { get: async (k) => mem.get(k) ?? null, set: async (k, v) => mem.set(k, v) };
  const api = createLocalApi({ store });
  const r = await api.handle('/api/concierge/chat', { method: 'POST', body: { message: '宣伝は隠して' } });
  assert.equal(r.proposal.type, 'add-block');
  assert.deepEqual(mem.get('concierge_ai'), {});
  const gone = await api.handle('/api/concierge/ai', { method: 'GET' }).catch(e => ({ ok: false, error: e.message }));
  assert.notEqual(gone.configured, true);
  const chat = await conciergeChat('田中先生からの連絡は重要視して', { items: [], profiles: defaultProfiles(), activeProfile: 'standard' });
  assert.deepEqual(chat.proposal.block.match.senders, ['田中先生']);
});

test('サイト/仕様書: ローカル絶対・正式版v3以降', () => {
  const site = read('../../publish/docs/index.html');
  assert.match(site, /正式版 v[3-9]/);
  assert.match(site, /外部AIは使いません/);
  const spec = read('../../publish/docs/spec.html');
  assert.match(spec, /正式版v[3-9]/);
  assert.match(spec, /指示文に本名や学校の情報を書いても外へ送りません/);
  assert.doesNotMatch(site + spec, /Gemini APIキー/);
});
