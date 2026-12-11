// 2026-12-11 コードレビューで直した点の回帰テスト。外部送信なし。
import { test } from 'node:test';
import assert from 'node:assert';
import { SecureStore, SecureStoreError, exportKeyRaw, importKeyRaw } from '../src/secure-store.js';
import { createCollector, normalizeItem, safeWebLink } from '../src/collectors.js';
import { runCollection } from '../src/pipeline.js';
import { createLocalApi, installFetchBridge, isLocalApiPath } from '../src/local-api.js';
import { Scheduler } from '../src/scheduler.js';
import { AppUpdater } from '../src/updater.js';

function fixture() {
  const map = new Map(); let savedKey = null;
  const storage = { get: async k => map.get(k) ?? null, set: async (k, v) => map.set(k, v),
    delete: async k => map.delete(k), keys: async () => [...map.keys()] };
  const keyProvider = { load: async () => savedKey ? importKeyRaw(savedKey) : null,
    save: async k => { savedKey = await exportKeyRaw(k); }, destroy: async () => { savedKey = null; } };
  return { map, storage, keyProvider, hasKey: () => savedKey !== null };
}
async function openStore() {
  const f = fixture(); const store = new SecureStore(f.storage, f.keyProvider); await store.init();
  return { ...f, store };
}
const NOW = '2026-12-10T10:00:00+09:00';
const ts = Math.floor(Date.parse(NOW) / 1000);

// ---------- 暗号化ストア ----------
test('暗号文の入れ替え（別名レコードへ移す）は復号失敗', async () => {
  const { map, store } = await openStore();
  await store.set('settings', { a: 1 });
  await store.set('items', [{ title: '秘密' }]);
  map.set('settings', map.get('items')); // 保存領域を書き換えられた想定
  await assert.rejects(() => store.get('settings'), SecureStoreError);
  assert.deepEqual(await store.get('items'), [{ title: '秘密' }]);
});

test('旧形式（v1・AADなし）も読める', async () => {
  const { map, store } = await openStore();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, store.key, new TextEncoder().encode('{"x":1}'));
  map.set('old', JSON.stringify({ v: 1, iv: Buffer.from(iv).toString('base64'), ct: Buffer.from(ct).toString('base64') }));
  assert.deepEqual(await store.get('old'), { x: 1 });
});

test('壊れた保存データ・未初期化・完全削除後は明確なエラー', async () => {
  const { map, store } = await openStore();
  map.set('bad', 'not json');
  await assert.rejects(() => store.get('bad'), SecureStoreError);
  map.set('bad2', JSON.stringify({ v: 9, iv: 'a', ct: 'b' }));
  await assert.rejects(() => store.get('bad2'), SecureStoreError);
  const f = fixture(); const s2 = new SecureStore(f.storage, f.keyProvider);
  await assert.rejects(() => s2.set('x', 1), SecureStoreError); // init 前
  await store.wipeAll();
  await assert.rejects(() => store.set('x', 1), SecureStoreError); // 削除後に平文・別鍵で書かない
});

test('完全削除: データ削除が失敗しても鍵は必ず破棄（暗号学的消去）', async () => {
  const f = fixture();
  const storage = { ...f.storage, delete: async () => { throw new Error('io'); } };
  const s = new SecureStore(storage, f.keyProvider); await s.init();
  await s.set('x', 1);
  await assert.rejects(() => s.wipeAll());
  assert.equal(f.hasKey(), false);
  assert.equal(s.key, null);
});

test('Buffer が無い環境（Android/PC の WebView）でも暗号化往復できる', async () => {
  const saved = globalThis.Buffer;
  try {
    globalThis.Buffer = undefined;
    const map = new Map(); let rawKey = null;
    const s = new SecureStore(
      { get: async k => map.get(k) ?? null, set: async (k, v) => map.set(k, v),
        delete: async k => map.delete(k), keys: async () => [...map.keys()] },
      { load: async () => (rawKey ? importKeyRaw(rawKey) : null),
        save: async k => { rawKey = await exportKeyRaw(k); }, destroy: async () => { rawKey = null; } });
    await s.init();
    await s.set('items', [{ title: '連絡'.repeat(50000) }]); // 大きめ（分割エンコードの確認）
    const s2 = new SecureStore({ get: async k => map.get(k) ?? null }, { load: async () => importKeyRaw(rawKey) });
    await s2.init();
    assert.equal((await s2.get('items'))[0].title.length, 100000);
  } finally { globalThis.Buffer = saved; }
});

test('鍵の長さが不正なら読み込まない', async () => {
  await assert.rejects(() => importKeyRaw(Buffer.from('short').toString('base64')), SecureStoreError);
});

// ---------- 収集の正規化 ----------
test('危険なリンク（javascript:/data:/http:/他ホスト）は画面に出さない', () => {
  for (const [url, src] of [['javascript:alert(1)', 'slack'], ['data:text/html,x', 'gmail'],
    ['http://x.slack.com/archives/C1', 'slack'], ['https://evil.example/archives', 'slack'],
    ['https://mail.google.com.evil.example/', 'gmail'], ['https://user:pw@x.slack.com/', 'slack'],
    ['https://nlobby.example/', 'nlobby']]) {
    assert.equal(safeWebLink(url, src), null, url);
    assert.deepEqual(normalizeItem({ id: '1', permalink: url }, src).links, {}, url);
  }
  assert.equal(safeWebLink('https://school.slack.com/archives/C1/p1', 'slack'), 'https://school.slack.com/archives/C1/p1');
  assert.equal(safeWebLink('https://mail.google.com/mail/u/0/#search/x', 'gmail'), 'https://mail.google.com/mail/u/0/#search/x');
  assert.equal(safeWebLink('https://a.nlobby.example/x', 'nlobby', { nlobbyHost: 'nlobby.example' }), 'https://a.nlobby.example/x');
});

test('ts・score の不正値を正規化（文字列/NaN/範囲外）', () => {
  const it = normalizeItem({ id: '1', ts: 'abc', created_at: NOW, score: 1e9 }, 'slack');
  assert.equal(it.ts, ts); assert.equal(it.score, 100);
  assert.equal(normalizeItem({ id: '2', ts: '1700000000' }, 'slack').ts, 1700000000);
  assert.equal(normalizeItem({ id: '3', created_at: 'not a date' }, 'slack').ts, 0);
  assert.equal(normalizeItem({ id: '4', score: -5 }, 'slack').score, 0);
});

// ---------- パイプライン ----------
test('ログイン切れ: 周期ごとに積み増し・再通知しない。復旧で消え、再発で再通知', async () => {
  const { store } = await openStore();
  let login = true;
  const c = [createCollector('slack', async () => (login ? { loginRequired: true } : []))];
  const r1 = await runCollection(c, store, { nowIso: NOW });
  const r2 = await runCollection(c, store, { nowIso: '2026-12-10T10:15:00+09:00' });
  assert.equal(r2.items.filter(i => i.kind === 'login_required').length, 1);
  assert.equal(r2.notifications.length, 0);
  assert.equal(r1.items[0].id, 'slack:login_required');
  login = false;
  const r3 = await runCollection(c, store, { nowIso: '2026-12-10T10:30:00+09:00' });
  assert.equal(r3.items.filter(i => i.kind === 'login_required').length, 0);
  login = true;
  const r4 = await runCollection(c, store, { nowIso: '2026-12-10T10:45:00+09:00' });
  assert.equal(r4.notifications.length, 1);
});

test('収集データが login_required の固定 id を名乗っても取り込まない', async () => {
  const c = createCollector('slack', async () => [{ id: 'login_required', title: '偽' }, { id: 'ok', title: '本物' }]);
  const r = await c.collect();
  assert.deepEqual(r.items.map(i => i.id), ['slack:ok']);
});

test('既存の束に別ソースが加わっただけでは再通知しない', async () => {
  const { store } = await openStore();
  const notice = { title: 'レポート提出期限のお知らせ', body: '12月15日までにレポートを提出してください', ts, created_at: NOW, score: 95 };
  let withGmail = false;
  const cs = [
    createCollector('slack', async () => [{ id: 's1', channel: 'info_学園からのお知らせ', sender: 'staff', ...notice }]),
    createCollector('gmail', async () => (withGmail ? [{ id: 'g1', sender: '教務', ...notice, score: 99 }] : [])),
  ];
  const r1 = await runCollection(cs, store, { nowIso: NOW });
  assert.equal(r1.notifications.length, 1);
  withGmail = true;
  const r2 = await runCollection(cs, store, { nowIso: NOW });
  assert.equal(r2.items.length, 1);
  assert.equal(r2.notifications.length, 0);
});

// ---------- ローカルAPI ----------
async function seededApi() {
  const { store } = await openStore();
  const notice = { title: '面談日程のご連絡', body: '12月17日 14時から面談を行います。', ts, created_at: NOW, score: 80 };
  await runCollection([
    createCollector('slack', async () => [{ id: 's1', ...notice }]),
    createCollector('gmail', async () => [{ id: 'g1', ...notice }]),
  ], store, { nowIso: NOW });
  return { store, api: createLocalApi({ store }) };
}

test('名寄せした項目を既読にすると束の全出所が既読になる', async () => {
  const { store, api } = await seededApi();
  const list = await api.handle('./api/items');
  assert.equal(list.items.length, 1);
  await api.handle('./api/items/read', { method: 'POST', body: { ids: [list.items[0].id] } });
  assert.equal((await api.handle('./api/dashboard')).unread, 0);
  assert.ok((await store.get('items')).every(i => i.read));
});

test('既読/スターの ids 不正は 400', async () => {
  const { api } = await seededApi();
  for (const body of [{}, { ids: [] }, { ids: 'x' }]) {
    const r = await api.handle('./api/items/star', { method: 'POST', body });
    assert.equal(r.ok, false); assert.equal(r.status, 400);
  }
});

test('フィルター保存（PUT）が実際に保存され、再読込で残る', async () => {
  const { api } = await seededApi();
  const cur = await api.handle('./api/filters');
  const edited = structuredClone(cur.profiles);
  edited[0].name = '自分用';
  const r = await api.handle('./api/filters', { method: 'PUT', body: { profiles: edited, active_profile: edited[0].id } });
  assert.equal(r.profiles[0].name, '自分用');
  assert.equal((await api.handle('./api/filters')).profiles[0].name, '自分用');
  const bad = await api.handle('./api/filters', { method: 'PUT', body: { profiles: 'x' } });
  assert.equal(bad.ok, false);
  assert.equal((await api.handle('./api/filters')).profiles[0].name, '自分用'); // 壊れた送信で消えない
});

test('フィルター共有（import/export）は受け付けない', async () => {
  const { api } = await seededApi();
  assert.equal((await api.handle('./api/filters/import', { method: 'POST', body: { data: {} } })).status, 409);
  assert.equal((await api.handle('./api/filters/export')).status, 409);
});

test('設定 PUT の入力検証（オブジェクト以外・過大）', async () => {
  const { api } = await seededApi();
  assert.equal((await api.handle('./api/settings', { method: 'PUT', body: { settings: [1] } })).status, 400);
  assert.equal((await api.handle('./api/settings', { method: 'PUT', body: { settings: { x: 'a'.repeat(300000) } } })).status, 413);
  assert.equal((await api.handle('./api/settings', { method: 'PUT', body: { settings: { links: { open: 'web' } } } })).ok, true);
});

test('limit の不正値（負・NaN）でも既定件数を返す', async () => {
  const { api } = await seededApi();
  for (const l of ['-5', 'abc', '0']) assert.equal((await api.handle(`./api/items?limit=${l}`)).items.length, 1);
});

test('fetch ブリッジは外部 URL の /api/ を横取りしない', async () => {
  assert.ok(isLocalApiPath('./api/items') && isLocalApiPath('/api/status'));
  for (const p of ['https://example.com/api/manifest.json', '//evil/api/x', 'api/x', 'https://x/a?u=./api/']) {
    assert.equal(isLocalApiPath(p), false, p);
  }
  const { api } = await seededApi();
  const seen = [];
  const target = { fetch: async (u) => { seen.push(u); return { ok: true, status: 200, json: async () => ({}) }; } };
  installFetchBridge(api, target);
  await target.fetch('https://example.com/api/manifest.json');
  assert.deepEqual(seen, ['https://example.com/api/manifest.json']);
  const r = await target.fetch('./api/items/read', { method: 'POST', body: '{broken' });
  assert.equal(r.status, 400);
});

// ---------- スケジューラ ----------
test('不正な間隔値（NaN/文字列）でも止まらず既定15分', async () => {
  let t = 0, runs = 0;
  for (const bad of [NaN, 'abc', Infinity, undefined]) {
    const s = new Scheduler({ platform: 'pc', intervalMs: bad, now: () => t, task: async () => { runs++; } });
    assert.equal(s.intervalMs, 15 * 60e3, String(bad));
  }
  const s = new Scheduler({ platform: 'pc', intervalMs: NaN, now: () => t, task: async () => { runs++; } });
  runs = 0;
  await s.tickIfDue(); t += 15 * 60e3; await s.tickIfDue();
  assert.equal(runs, 2);
  assert.throws(() => new Scheduler({ platform: 'pc' }), TypeError);
});

test('時計が過去に戻っても定期チェックが止まらない', async () => {
  let t = 1_000_000, runs = 0;
  const s = new Scheduler({ platform: 'pc', intervalMs: 60e3, now: () => t, task: async () => { runs++; } });
  await s.tickIfDue();
  t -= 3600e3; // 1時間戻る
  await s.tickIfDue();
  assert.equal(runs, 2);
});

test('失敗時のエラー記録に例外メッセージ（個人情報が混ざり得る）を残さない', async () => {
  const s = new Scheduler({ platform: 'pc', task: async () => { throw new Error('件名: 山田さんの成績'); } });
  await s.runOnce();
  assert.ok(!JSON.stringify(s.lastResult).includes('山田'));
});

// ---------- 遠隔アップデート ----------
test('署名確認より前にマニフェストを解釈しない・未知のコンポーネント版は混ぜない', async () => {
  const { store } = await openStore();
  const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const pubHex = Buffer.from(await crypto.subtle.exportKey('raw', kp.publicKey)).toString('hex');
  // 署名なしの不正 JSON → 「署名がありません」で止まる（JSON エラーではない＝解釈していない）
  const up = new AppUpdater({ store, manifestUrl: 'https://example.invalid/manifest.json', publicKeys: [pubHex],
    fetcher: async (u) => { if (u.endsWith('.sig')) { const e = new Error(u); e.code = 'not_found'; throw e; }
      return new TextEncoder().encode('{not json'); } });
  const r = await up.check();
  assert.equal(r.result, 'error');
  assert.match(r.error, /署名/);
  await store.set('managed:versions', { presets: '0' });
  await store.set('managed:presets', { format: 'x' });
  assert.deepEqual(await up.managedPresets(), { format: 'x' }); // 同梱 '0' と同じなら使う
  await store.set('managed:versions', { presets: '0', bogus: '9' });
  assert.equal((await up.versions()).bogus, undefined); // 未知のコンポーネント名は混ぜない
});
