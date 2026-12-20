import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConcierge, conciergeReply, applyProposal } from '../src/concierge.js';
import { loadLearning, recordFeedback, learnedWeights } from '../src/learning.js';
import { digestConfig, digestDue, nearDeadlines, buildDigestEntry } from '../src/morning-digest.js';
import { maybeMorningDigest } from '../src/run-check.js';
import { createLocalApi } from '../src/local-api.js';
import { loadProfiles } from '../src/pipeline.js';

function memStore(init = {}) {
  const m = new Map(Object.entries(structuredClone(init)));
  return { get: async k => m.get(k) ?? null, set: async (k, v) => m.set(k, v), delete: async k => m.delete(k), _m: m };
}
const item = (id, due, extra = {}) => ({ id, source: 'slack', kind: 'channel_post', channel: '連絡', sender: '教務',
  title: '#連絡', body: '提出してください', score: 50, read: false, hidden: false, expired: false,
  deadline: due ? { due } : null, brief: { text: `連絡${id}｜締切 ${due}｜提出する` }, member_ids: [id], ...extra });

test('朝の締切まとめ: 任意・既定オフ、時刻〜正午に1日1回', () => {
  const now = new Date(2026, 11, 12, 7, 45);
  assert.equal(digestConfig({}).enabled, false);
  assert.equal(digestDue({}, {}, now), false);
  const on = { extras: { morning_digest: { enabled: true, time: '07:30' } } };
  assert.equal(digestDue(on, {}, now), true);
  assert.equal(digestDue(on, {}, new Date(2026, 11, 12, 7, 0)), false);
  assert.equal(digestDue(on, {}, new Date(2026, 11, 12, 13, 0)), false);
  assert.equal(digestDue(on, { morningDigestSent: '2026-12-12' }, now), false);
  assert.equal(digestConfig({ extras: { morning_digest: { enabled: true, time: '25:99' } } }).time, '23:59');
});

test('朝の締切まとめ: 3日以内だけ締切順、期限切れ・隠れたもの除外', () => {
  const now = new Date(2026, 11, 12, 8, 0);
  const items = [item('a', '2026-12-15'), item('b', '2026-12-12'), item('c', '2026-12-20'),
    item('d', '2026-12-13', { expired: true }), item('e', '2026-12-13', { hidden: { kind: 'mute' } }), item('f', null)];
  const near = nearDeadlines(items, { now });
  assert.deepEqual(near.map(x => x.id), ['b', 'a']);
  assert.equal(near[0].days_left, 0);
  const entry = buildDigestEntry(items, { now });
  assert.equal(entry.type, 'digest');
  assert.ok(entry.body.includes('今日'));
  assert.equal(buildDigestEntry([item('c', '2026-12-20')], { now }), null);
});

test('朝の締切まとめ: 通知ベルへ1件だけ、二重に出ない', async () => {
  const raw = [{ id: 'x1', source: 'slack', kind: 'channel_post', channel: '連絡', sender: '教務',
    title: '#連絡', body: 'レポートは12月13日までに提出してください', read: false,
    created_at: '2026-12-12T00:00:00.000Z', ts: 1 }];
  const store = memStore({ items: raw, settings: { extras: { morning_digest: { enabled: true, time: '07:30' } } } });
  const now = new Date(2026, 11, 12, 8, 0);
  const e1 = await maybeMorningDigest(store, now);
  assert.ok(e1 && e1.count >= 1, JSON.stringify(e1));
  assert.equal(await maybeMorningDigest(store, now), null);
  const api = createLocalApi({ store, now: () => now.getTime() });
  const r = await api.handle('/api/notifications');
  assert.equal(r.entries.length, 1);
  assert.equal(r.entries[0].type, 'digest');
  const dash = await api.handle('/api/dashboard');
  assert.equal(dash.digest.enabled, true);
  assert.ok(dash.digest.count >= 1);
});

test('学習: 投票が重みになり、取消・上限・オフが効く', async () => {
  const store = memStore();
  const items = [item('a', null), item('b', null, { channel: '雑談', sender: '誰か' })];
  await recordFeedback(store, items, ['a'], 1);
  await recordFeedback(store, items, ['b'], -1);
  let w = learnedWeights(await loadLearning(store), { enabled: true, step: 5, cap: 20 });
  assert.equal(w.channel['連絡'], 5);
  assert.equal(w.channel['雑談'], -5);
  await recordFeedback(store, items, ['a'], 0);
  w = learnedWeights(await loadLearning(store), { enabled: true, step: 5, cap: 20 });
  assert.equal(w.channel['連絡'], undefined);
  assert.deepEqual(learnedWeights(await loadLearning(store), { enabled: false }), { channel: {}, sender: {} });
});

test('学習: /api/feedback が保存され判定に反映される', async () => {
  const raw = [{ id: 'y1', source: 'slack', kind: 'channel_post', channel: '雑談', sender: '誰か',
    title: '#雑談', body: '今日の空きれい', read: false, created_at: '2026-12-12T00:00:00.000Z', ts: 1 }];
  const store = memStore({ items: raw });
  const api = createLocalApi({ store });
  const before = (await api.handle('/api/items')).items[0];
  const r = await api.handle('/api/feedback', { method: 'POST', body: { ids: ['y1'], vote: 1 } });
  assert.equal(r.ok, true);
  const after = (await api.handle('/api/items')).items[0];
  assert.equal(after.feedback, 1);
  assert.ok(after.score_breakdown.some(b => b.label === 'フィードバック学習' && b.value > 0), JSON.stringify(after.score_breakdown));
  const fl = await api.handle('/api/filters');
  assert.equal(fl.feedback_count, 1);
});

test('コンシェルジュ一言修正: 学習を消す/リセット/止める/状態', async () => {
  assert.deepEqual(parseConcierge('雑談の学習を消して'), { intent: 'forget-learning', keywords: ['雑談'] });
  assert.equal(parseConcierge('学習をリセットして').intent, 'reset-learning');
  assert.deepEqual(parseConcierge('学習を止めて'), { intent: 'set-learning', enabled: false });
  assert.equal(parseConcierge('学習どうなってる？').intent, 'learning-status');

  const store = memStore();
  await recordFeedback(store, [item('a', null, { channel: '雑談' }), item('b', null)], ['a', 'b'], -1);
  const reply = conciergeReply('雑談の学習を消して', { learning: await loadLearning(store) });
  assert.equal(reply.proposal.type, 'forget-learning');
  const applied = await applyProposal(store, reply.proposal, { loadProfiles });
  assert.ok(applied.message.includes('1 件'));
  assert.equal(Object.keys((await loadLearning(store)).votes).length, 1);

  const status = conciergeReply('学習どうなってる？', { learning: await loadLearning(store) });
  assert.ok(status.reply.includes('1 件'));
  const reset = conciergeReply('学習をリセットして', {});
  await applyProposal(store, reset.proposal, { loadProfiles });
  assert.equal(Object.keys((await loadLearning(store)).votes).length, 0);

  const off = conciergeReply('学習を止めて', {});
  await applyProposal(store, off.proposal, { loadProfiles });
  assert.equal((await store.get('settings')).learning.enabled, false);
});

test('コンシェルジュ: 朝の締切まとめを一言でオン/時刻/オフ', async () => {
  assert.deepEqual(parseConcierge('朝の締切まとめを7時にオンにして'),
    { intent: 'morning-digest', enabled: true, time: '07:00' });
  const store = memStore();
  const r = conciergeReply('朝の締切まとめを7時30分にオンにして', {});
  await applyProposal(store, r.proposal, { loadProfiles });
  assert.deepEqual((await store.get('settings')).extras.morning_digest, { enabled: true, time: '07:30' });
  const off = conciergeReply('朝の締切まとめをオフにして', {});
  await applyProposal(store, off.proposal, { loadProfiles });
  assert.equal((await store.get('settings')).extras.morning_digest.enabled, false);
});
