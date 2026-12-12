// 正式版2（内部42）で入った最重要のみ／サイト圧縮・Liquid Glass（外部AIはv43で削除）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseConcierge, conciergeReply, applyProposal } from '../src/concierge.js';
import { judgeAll, judgeOptFromSettings } from '../src/pipeline.js';
import { defaultProfiles } from '../src/core/filters.js';
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
test('スクショの失敗3件が通る: 取り消し単独／最重要以外／最重要のみ', () => {
  assert.equal(parseConcierge('取り消し').intent, 'undo-last');
  assert.deepEqual(parseConcierge('フィルターを最重要の連絡以外来ないように更新'), { intent: 'only-important', enabled: true });
  assert.deepEqual(parseConcierge('最重要のみ拾って'), { intent: 'only-important', enabled: true });
  assert.deepEqual(parseConcierge('全部表示に戻して'), { intent: 'only-important', enabled: false });
  const r = conciergeReply('最重要のみ拾って', { items: [{ level: 'high' }, { level: 'low' }, { level: 'medium' }] });
  assert.equal(r.proposal.type, 'only-important');
  assert.match(r.reply, /2 件が外れます/);
});

test('最重要のみ: 適用で設定に入り、判定で非重要が隠れ、取り消しで戻る', async () => {
  const mem = new Map();
  const store = { get: async (k) => mem.get(k) ?? null, set: async (k, v) => mem.set(k, v) };
  const loadProfiles = async () => defaultProfiles();
  await applyProposal(store, { type: 'only-important', enabled: true, description: '最重要のみ' }, { loadProfiles });
  assert.equal(mem.get('settings').extras.only_important, true);
  const opt = judgeOptFromSettings(mem.get('settings'));
  assert.equal(opt.onlyImportant, true);
  const items = judgeAll([
    { id: 'a', source: 'slack', kind: 'channel_post', channel: '連絡', sender: '教務', title: '提出締切', body: 'レポート提出締切は明日です。必ず提出してください。', score: 95, ts: 1 },
    { id: 'b', source: 'slack', kind: 'channel_post', channel: '雑談', sender: '生徒', title: '空', body: '今日の空きれい', score: 10, ts: 2 },
  ], defaultProfiles()[0], opt);
  assert.equal(items.find(i => i.id === 'b').hidden?.kind, 'only-important');
  await applyProposal(store, { type: 'undo-last' }, { loadProfiles });
  assert.notEqual(mem.get('settings').extras?.only_important, true);
});

test('プライバシー文言: ローカル絶対と明記', () => {
  const priv = read('../../PRIVACY.md');
  assert.match(priv, /ローカル絶対/);
  assert.match(priv, /指示文（名前や学校の情報を書いた場合も含む）も、外部AIや第三者へ一切送信しません/);
});
