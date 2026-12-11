import { test } from 'node:test';
import assert from 'node:assert';
import { PcResidentTimer } from '../src/pc-timer.js';
import { buildNotification } from '../src/notify.js';

test('通知は件数のみで個人情報を含まない', () => {
  const p = buildNotification([{ title: '秘密の件名', sender: 'staff_x' }, { title: '別件' }]);
  assert.deepEqual(p, { title: 'MagnetHub', body: '重要な連絡が2件あります', count: 2 });
  assert.ok(!JSON.stringify(p).includes('秘密'));
  assert.equal(buildNotification([]), null);
});

test('PCタイマー: 最小間隔・起動時即時・定期・停止', async () => {
  let t = 0, runs = 0, tickFn = null, cleared = false;
  const notes = [];
  const timer = new PcResidentTimer({
    intervalMs: 1000, now: () => t,
    task: async () => { runs++; return { notifications: runs === 1 ? [{}] : [] }; },
    notify: p => notes.push(p),
    setIntervalFn: (fn, ms) => { tickFn = fn; assert.equal(ms, 60e3); return { unref() {} }; },
    clearIntervalFn: () => { cleared = true; },
  });
  assert.equal(timer.intervalMs, 60e3); // PC最小60秒へ引き上げ
  await timer.start();
  assert.equal(runs, 1);
  assert.equal(notes.length, 1);
  assert.equal((await timer.start()).skipped, 'already-started');
  tickFn(); await new Promise(r => setImmediate(r));
  assert.equal(runs, 1); // 未到来では実行しない
  t += 60e3; tickFn(); await new Promise(r => setImmediate(r));
  assert.equal(runs, 2);
  timer.stop(); assert.equal(cleared, true); assert.equal(timer.running, false);
});

test('PCタイマー: 失敗しても継続', async () => {
  let runs = 0;
  const timer = new PcResidentTimer({
    now: () => 0,
    task: async () => { runs++; throw new Error('net'); },
    setIntervalFn: () => ({ unref() {} }), clearIntervalFn: () => {},
  });
  assert.equal((await timer.start()).ok, false);
  timer.stop(); assert.equal(runs, 1);
});
