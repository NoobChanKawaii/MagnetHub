import { test } from 'node:test';
import assert from 'node:assert';
import { SecureStore, exportKeyRaw, importKeyRaw } from '../src/secure-store.js';
import { AppUpdater, validatePresets, validateRules, versionGt } from '../src/updater.js';

const enc = new TextEncoder();
const sha256 = async (bytes) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map(b => b.toString(16).padStart(2, '0')).join('');

async function fixture() {
  const map = new Map(); let savedKey = null;
  const storage = { get: async k => map.get(k) ?? null, set: async (k, v) => map.set(k, v),
    delete: async k => map.delete(k), keys: async () => [...map.keys()] };
  const keyProvider = { load: async () => savedKey ? importKeyRaw(savedKey) : null,
    save: async k => { savedKey = await exportKeyRaw(k); }, destroy: async () => { savedKey = null; } };
  const store = new SecureStore(storage, keyProvider); await store.init();
  const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const pubHex = [...new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))]
    .map(b => b.toString(16).padStart(2, '0')).join('');
  return { map, store, kp, pubHex };
}

const PRESETS = { format: 'school-hub-presets/v1', presets: [
  { key: 'deadline', name: '締切・提出物', match: { keywords: ['締切'] }, action: { op: 'boost', value: 25 } }] };
const RULES = { format: 'school-hub-rules/v1', keyword_rules: [
  { keyword: '至急', weight: 20, sources: ['slack', 'gmail'] }] };

// 署名済みマニフェスト＋ファイル群を返すフェッチャを作る。
async function signedFetcher(f, { presets = PRESETS, rules = RULES, pVer = '1', rVer = '1',
                                  tamperSig = false, noSig = false, extra = {} } = {}) {
  const files = {
    'site/managed/presets.json': enc.encode(JSON.stringify(presets)),
    'site/managed/rules.json': enc.encode(JSON.stringify(rules)),
  };
  const manifest = { format: 'school-hub-manifest/v1', components: {
    presets: { version: pVer, files: [{ path: 'site/managed/presets.json',
      sha256: await sha256(files['site/managed/presets.json']), size: files['site/managed/presets.json'].length }] },
    rules: { version: rVer, files: [{ path: 'site/managed/rules.json',
      sha256: await sha256(files['site/managed/rules.json']), size: files['site/managed/rules.json'].length }] },
    ...extra,
  } };
  const raw = enc.encode(JSON.stringify(manifest));
  let sig = new Uint8Array(await crypto.subtle.sign('Ed25519', f.kp.privateKey, raw));
  if (tamperSig) sig[0] ^= 1;
  const sigText = enc.encode([...sig].map(b => b.toString(16).padStart(2, '0')).join(''));
  const calls = [];
  const fetcher = async (url) => {
    calls.push(url);
    if (url.endsWith('manifest.json')) return raw;
    if (url.endsWith('manifest.json.sig')) {
      if (noSig) { const e = new Error(url); e.code = 'not_found'; throw e; }
      return sigText;
    }
    for (const [path, data] of Object.entries(files)) if (url.endsWith(path)) return data;
    const e = new Error(url); e.code = 'not_found'; throw e;
  };
  return { fetcher, calls };
}

const URL_ = 'https://example.invalid/manifest.json';

test('鍵が空なら取得も適用もしない安全状態', async () => {
  const f = await fixture();
  const { fetcher, calls } = await signedFetcher(f);
  const up = new AppUpdater({ store: f.store, manifestUrl: URL_, publicKeys: [], fetcher });
  const r = await up.check();
  assert.equal(r.result, 'no_trusted_keys');
  assert.equal(calls.length, 0);
  assert.equal(await up.managedPresets(), null);
});

test('URL未設定なら何もしない', async () => {
  const f = await fixture();
  const up = new AppUpdater({ store: f.store, manifestUrl: '', publicKeys: [f.pubHex] });
  assert.equal((await up.check()).result, 'not_configured');
});

test('署名が合えばプリセット/ルールを暗号化ストアへ適用', async () => {
  const f = await fixture();
  const { fetcher } = await signedFetcher(f);
  const up = new AppUpdater({ store: f.store, manifestUrl: URL_, publicKeys: [f.pubHex], fetcher });
  const r = await up.check();
  assert.equal(r.result, 'applied');
  assert.deepEqual(r.applied, { presets: '1', rules: '1' });
  assert.deepEqual(await up.managedPresets(), PRESETS);
  assert.deepEqual(await up.managedRules(), RULES);
  assert.deepEqual(await up.versions(), { presets: '1', rules: '1' });
  assert.ok(![...f.map.values()].join('').includes('締切')); // 平文が残らない
  // 2回目は最新
  assert.equal((await up.check()).result, 'up_to_date');
});

test('署名なし・署名不一致では何も適用しない', async () => {
  for (const opts of [{ noSig: true }, { tamperSig: true }]) {
    const f = await fixture();
    const { fetcher } = await signedFetcher(f, opts);
    const up = new AppUpdater({ store: f.store, manifestUrl: URL_, publicKeys: [f.pubHex], fetcher });
    const r = await up.check();
    assert.equal(r.result, 'error');
    assert.equal(await up.managedPresets(), null);
    assert.deepEqual(await up.versions(), { presets: '0', rules: '0' });
  }
});

test('ハッシュ不一致・不正な中身では部分適用しない', async () => {
  const f = await fixture();
  const bad = { format: 'school-hub-rules/v1', keyword_rules: [{ keyword: 'x', weight: 999 }] };
  const { fetcher } = await signedFetcher(f, { rules: bad });
  const up = new AppUpdater({ store: f.store, manifestUrl: URL_, publicKeys: [f.pubHex], fetcher });
  assert.equal((await up.check()).result, 'error');
  assert.equal(await up.managedPresets(), null); // presets も入っていない
});

test('ダウングレードしない / app本体は適用しない', async () => {
  const f = await fixture();
  const { fetcher } = await signedFetcher(f, { pVer: '2', rVer: '2',
    extra: { app: { version: '9.9.9', files: [] } } });
  const up = new AppUpdater({ store: f.store, manifestUrl: URL_, publicKeys: [f.pubHex], fetcher });
  const r = await up.check();
  assert.equal(r.result, 'applied');
  assert.ok(r.skipped.app);
  const { fetcher: older } = await signedFetcher(f, { pVer: '1', rVer: '1' });
  const up2 = new AppUpdater({ store: f.store, manifestUrl: URL_, publicKeys: [f.pubHex], fetcher: older });
  assert.equal((await up2.check()).result, 'up_to_date');
  assert.deepEqual(await up2.versions(), { presets: '2', rules: '2' });
});

test('検証関数と版比較', () => {
  assert.throws(() => validatePresets({ format: 'x', presets: [] }));
  assert.throws(() => validateRules({ format: 'school-hub-rules/v1',
    keyword_rules: [{ keyword: 'a', weight: 1, sources: ['discord'] }] }));
  assert.ok(versionGt('1.10', '1.9') && !versionGt('1.0', '1') && !versionGt('0', '1'));
});
