import { test } from 'node:test';
import assert from 'node:assert';
import { SecureStore, exportKeyRaw, importKeyRaw } from '../src/secure-store.js';
import { createCollector, normalizeItem } from '../src/collectors.js';
import { runCollection } from '../src/pipeline.js';
import { createLocalApi, installFetchBridge } from '../src/local-api.js';
import { Scheduler } from '../src/scheduler.js';

async function fixture() {
  const map = new Map(); let savedKey = null;
  const store = new SecureStore(
    { get: async k => map.get(k) ?? null, set: async (k, v) => map.set(k, v),
      delete: async k => map.delete(k), keys: async () => [...map.keys()] },
    { load: async () => savedKey ? importKeyRaw(savedKey) : null,
      save: async k => { savedKey = await exportKeyRaw(k); },
      destroy: async () => { savedKey = null; } });
  await store.init();
  return { map, store };
}
const NOW = '2026-12-10T10:00:00+09:00';
const ts = Math.floor(Date.parse(NOW) / 1000);

test('正規化: 不正データ棄却・上限・ソース接頭辞', () => {
  assert.equal(normalizeItem(null, 'slack'), null);
  assert.equal(normalizeItem({ title: 'x' }, 'slack'), null);
  const it = normalizeItem({ id: '1', title: 'あ'.repeat(999), body: 'b'.repeat(99999) }, 'gmail');
  assert.equal(it.id, 'gmail:1'); assert.equal(it.title.length, 300); assert.equal(it.body.length, 8000);
});

test('パイプライン: 3ソース収集→名寄せ→判定→暗号化保存→通知候補', async () => {
  const { map, store } = await fixture();
  const notice = { title: 'レポート提出期限のお知らせ', body: '12月15日までにレポートを提出してください', ts, created_at: NOW };
  const collectors = [
    createCollector('slack', async () => [{ id: 's1', channel: 'info_学園からのお知らせ', sender: 'staff_info', score: 90, ...notice }]),
    createCollector('gmail', async () => [{ id: 'g1', sender: '教務', score: 90, ...notice }]),
    createCollector('nlobby', async () => { throw new Error('down'); }),
  ];
  const r = await runCollection(collectors, store, { nowIso: NOW });
  assert.equal(r.status.nlobby.ok, false); // 1ソース失敗でも継続
  assert.equal(r.items.length, 1); // Slack+Gmail名寄せで1件
  assert.deepEqual(r.items[0].sources, ['slack', 'gmail']);
  assert.ok(r.items[0].deadline);
  assert.equal(r.notifications.length, 1);
  assert.ok(![...map.values()].join('').includes('レポート')); // 平文保存なし
  const r2 = await runCollection(collectors, store, { nowIso: NOW });
  assert.equal(r2.notifications.length, 0); // 既知項目は再通知しない
});

test('ログイン切れは項目化される', async () => {
  const { store } = await fixture();
  const r = await runCollection([createCollector('slack', async () => ({ loginRequired: true }))], store, { nowIso: NOW });
  assert.equal(r.items[0].kind, 'login_required');
  assert.equal(r.status.slack.loginRequired, true);
});

test('ローカルAPI+fetchブリッジ: UI接続', async () => {
  const { store } = await fixture();
  await runCollection([createCollector('gmail', async () => [
    { id: 'g1', title: '面談予約完了', body: '12月17日', sender: '教務', score: 85, ts, created_at: NOW }])],
    store, { nowIso: NOW });
  const api = createLocalApi({ store });
  const dash = await api.handle('./api/dashboard');
  assert.equal(dash.total, 1); assert.equal(dash.by_source.gmail.total, 1);
  const list = await api.handle('./api/items?limit=20&sort=new');
  assert.equal(list.items[0].title, '面談予約完了');
  await api.handle('./api/items/read', { method: 'POST', body: { ids: ['gmail:g1'], value: true } });
  assert.equal((await api.handle('./api/dashboard')).unread, 0);
  const fake = { fetch: async () => { throw new Error('net'); } };
  installFetchBridge(api, fake);
  const res = await fake.fetch('./api/status');
  assert.equal((await res.json()).mode, 'live');
});

test('スケジューラ経由の定期チェック（Android最小15分）', async () => {
  const { store } = await fixture();
  let runs = 0;
  const sch = new Scheduler({ platform: 'android', intervalMs: 1000,
    task: () => runCollection([createCollector('slack', async () => { runs++; return []; })], store, { nowIso: NOW }) });
  assert.equal(sch.intervalMs, 15 * 60e3);
  assert.equal((await sch.onAppOpen()).ok, true);
  assert.equal(runs, 1);
});

test('空データでも各画面用APIがUIの形で返る（モック表示）', async () => {
  const { store } = await fixture();
  const api = createLocalApi({ store });
  const d = await api.handle('./api/dashboard');
  assert.ok(d.today.total > 0); assert.ok(Array.isArray(d.days) && d.days.length === 7);
  assert.equal(d.status.mode, 'mock'); assert.ok(d.status.judge);
  const st = await api.handle('./api/settings');
  assert.equal(st.settings.muse, undefined); assert.ok(st.settings.extras.deadline_calendar);
  assert.ok(Array.isArray(st.kinds));
  const items = await api.handle('./api/items?unread_only=1');
  assert.ok(items.total > 0); assert.ok(items.facets.channel);
  const fl = await api.handle('./api/filters');
  assert.ok(fl.presets.length > 0); assert.ok(fl.scope);
  assert.ok((await api.handle('./api/status')).queue);
  assert.deepEqual((await api.handle('./api/activity')).entries, []);
});
