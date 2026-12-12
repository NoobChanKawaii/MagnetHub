// v18: 一括既読ボタン（表示中50件だけでなく全件既読→未読バッジ0）
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync, existsSync } from 'node:fs';
import { createLocalApi } from '../src/local-api.js';
import { APP_VERSION } from '../src/session.js';

const here = new URL('.', import.meta.url);
const read = (p) => readFileSync(new URL(p, here), 'utf8');

test('バージョン目印は v18', () => {
  assert.match(APP_VERSION, /^2026-12-11 login-gate v\d+$/); // 正式版から表示版（内部-40）
  assert.match(read('../www/src/session.js'), /login-gate v\$\{DISPLAY_VERSION\}`/);
});

test('一括既読: 50件超の未読が全部既読になりバッジ0', async () => {
  const map = new Map();
  const items = Array.from({ length: 120 }, (_, i) => ({
    id: 'slack:' + i, source: 'slack', kind: 'channel_post', channel: 'info_お知らせ',
    sender: 'staff_info', title: '#info_お知らせ', body: '連絡' + i, score: 50,
    joined: true, read: i < 5, created_at: '2026-12-11T08:00:00+09:00', ts: 1000 + i,
  }));
  map.set('items', items);
  const store = { get: async k => map.get(k) ?? null, set: async (k, v) => map.set(k, v), delete: async k => map.delete(k) };
  const api = createLocalApi({ store });
  assert.equal((await api.handle('./api/dashboard')).today.unread, 115);
  const r = await api.handle('./api/items/read-all', { method: 'POST', body: {} });
  assert.equal(r.updated, 115);
  assert.equal((await api.handle('./api/dashboard')).today.unread, 0);
  assert.equal((await api.handle('./api/items?unread_only=1')).total, 0);
  assert.ok(map.get('items').every(it => it.read));
});

test('画面: 一括既読ボタンが全件APIを呼び即時更新する', () => {
  const js = existsSync(new URL('../../site/static/app.js', here)) ? read('../../site/static/app.js') : read('../www/app.js');
  assert.match(js, /一括既読（未読を全部消す）/);
  assert.match(js, /post\("\/api\/items\/read-all"/);
  assert.match(js, /await refreshChrome\(\); \/\/ バッジ・未読数を即時更新/);
});
