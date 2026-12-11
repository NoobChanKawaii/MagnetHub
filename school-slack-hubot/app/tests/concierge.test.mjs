import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseConcierge, conciergeReply, applyProposal } from '../src/concierge.js';
import { loadProfiles } from '../src/pipeline.js';

function memStore(init = {}) {
  const m = new Map(Object.entries(init));
  return { get: async k => m.get(k) ?? null, set: async (k, v) => m.set(k, v), delete: async k => m.delete(k), _m: m };
}

test('SENT残り参照なし', () => {
  const js = readFileSync(new URL('../../site/static/app.js', import.meta.url), 'utf8');
  assert.ok(!js.includes('SENT'));
  assert.ok(js.includes('routes.concierge'));
});

test('自然言語→フィルター提案→確認後適用', async () => {
  const r = conciergeReply('同好会の告知は拾って', { items: [], profiles: [] });
  assert.equal(r.proposal.type, 'add-block');
  assert.equal(r.proposal.block.action.op, 'boost');
  assert.ok(r.proposal.block.match.keywords.includes('同好会'));
  const store = memStore();
  const before = (await loadProfiles(store))[0].blocks.length;
  await applyProposal(store, r.proposal, { loadProfiles });
  const after = await loadProfiles(store);
  assert.equal(after[0].blocks.length, before + 1);
});

test('隠す・整理・要点・集中', async () => {
  assert.equal(parseConcierge('雑談は隠して').op, 'mute');
  assert.equal(parseConcierge('期限切れだけ整理して').intent, 'read-expired');
  const items = [{ id: 'a', read: false, expired: true, member_ids: ['a'] }, { id: 'b', read: false, expired: false }];
  const r = conciergeReply('期限切れだけ整理して', { items });
  const store = memStore({ items: structuredClone(items) });
  await applyProposal(store, r.proposal, { loadProfiles });
  const saved = await store.get('items');
  assert.equal(saved[0].read, true);
  assert.equal(saved[1].read, false);
  const sum = conciergeReply('今日の要点を教えて', { items: [{ read: false, expired: false, brief: { text: '説明会｜締切 12/12｜応募する' } }] });
  assert.ok(sum.reply.includes('説明会'));
  assert.equal(parseConcierge('集中モードにして').profile_id, 'focus');
});
