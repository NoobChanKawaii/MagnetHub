import { test } from 'node:test';
import assert from 'node:assert';
import { SecureStore, exportKeyRaw, importKeyRaw } from '../src/secure-store.js';
import { Scheduler } from '../src/scheduler.js';

function fixture() {
  const map = new Map(); let savedKey = null;
  const storage = { get: async k => map.get(k) ?? null, set: async (k, v) => map.set(k, v),
    delete: async k => map.delete(k), keys: async () => [...map.keys()] };
  const keyProvider = { load: async () => savedKey ? importKeyRaw(savedKey) : null,
    save: async k => { savedKey = await exportKeyRaw(k); }, destroy: async () => { savedKey = null; } };
  return { map, storage, keyProvider, hasKey: () => savedKey !== null };
}

test('暗号化往復: 平文が保存されない', async () => {
  const f = fixture(); const s = new SecureStore(f.storage, f.keyProvider); await s.init();
  await s.set('inbox', [{ title: '秘密の連絡' }]);
  assert.ok(![...f.map.values()].join('').includes('秘密'));
  assert.deepEqual(await s.get('inbox'), [{ title: '秘密の連絡' }]);
});
test('改ざん検知: 暗号文を変えると復号失敗', async () => {
  const f = fixture(); const s = new SecureStore(f.storage, f.keyProvider); await s.init();
  await s.set('x', 1);
  const o = JSON.parse(f.map.get('x')); o.ct = Buffer.from('tampered!!').toString('base64');
  f.map.set('x', JSON.stringify(o));
  await assert.rejects(() => s.get('x'));
});
test('完全削除: データと鍵の両方が消える', async () => {
  const f = fixture(); const s = new SecureStore(f.storage, f.keyProvider); await s.init();
  await s.set('x', 1); await s.wipeAll();
  assert.equal(f.map.size, 0); assert.equal(f.hasKey(), false);
});
test('スケジューラ: 最小間隔・重複防止・失敗継続', async () => {
  let t = 0, runs = 0;
  const sch = new Scheduler({ platform: 'android', intervalMs: 1000, now: () => t,
    task: async () => { runs++; if (runs === 1) throw new Error('net'); } });
  assert.equal(sch.intervalMs, 15 * 60e3);
  assert.equal((await sch.tickIfDue()).ok, false);
  assert.equal((await sch.tickIfDue()).skipped, 'not-due');
  t += 15 * 60e3;
  assert.equal((await sch.tickIfDue()).ok, true);
  assert.equal(runs, 2);
});
