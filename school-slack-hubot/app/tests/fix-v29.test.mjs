import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { verifyManifest, versionGt, checkAndApplyAppUpdate } from '../src/app-updater.js';
import { UPDATE_PUBLIC_KEYS } from '../src/update-keys.js';

const read = f => readFileSync(new URL(f, import.meta.url), 'utf8');

test('v29 アプリ単体自動更新: 署名検証（実マニフェストv28で検証・改竄は拒否）', async () => {
  const m = JSON.parse(read('../../publish/release/manifest.json'));
  assert.equal(await verifyManifest(m), true);
  assert.equal(await verifyManifest({ ...m, version: '99' }), false);
  assert.equal(await verifyManifest({ ...m, sha256: '0'.repeat(64) }), false);
  assert.equal(await verifyManifest({ ...m, zip_url: 'http://example.com/x.zip' }), false);
  assert.equal(versionGt('29', '28'), true);
  assert.equal(versionGt('28', '28'), false);
});

test('v29 起動時チェック→適用（モックfetch/invoke、署名・ハッシュ一致時のみ適用）', async () => {
  const keyPath = new URL('../../.release-key', import.meta.url);
  if (!existsSync(keyPath)) return; // 配布元以外では署名鍵がないためスキップ
  const seed = readFileSync(keyPath, 'utf8').trim();
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(seed, 'hex')]);
  const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  const zip = Buffer.from('PK\x03\x04dummy-app-zip');
  const sha = createHash('sha256').update(zip).digest('hex');
  const manifest = {
    version: '30', zip_url: 'https://github.com/NoobChanKawaii/MagnetHub/releases/download/v30/MagnetHub.app.zip',
    sha256: sha, signature: sign(null, Buffer.from(`30\n${sha}`), key).toString('hex'),
  };
  const fetchFn = async (url) => url.endsWith('manifest.json')
    ? { json: async () => manifest }
    : { arrayBuffer: async () => zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.length) };
  let applied = null;
  const r = await checkAndApplyAppUpdate({
    fetchFn, currentVersion: '29', manifestUrl: 'https://example.com/manifest.json',
    invoke: async (cmd, args) => { applied = { cmd, args }; },
  });
  assert.equal(r.status, 'applying');
  assert.equal(applied.cmd, 'apply_app_update');
  assert.equal(Buffer.from(applied.args.zipBase64, 'base64').equals(zip), true);
  // 同版なら何もしない
  const r2 = await checkAndApplyAppUpdate({ fetchFn, currentVersion: '30', manifestUrl: 'https://example.com/manifest.json', invoke: async () => { throw new Error('呼ばれてはいけない'); } });
  assert.equal(r2.status, 'up-to-date');
  // ハッシュ不一致なら適用しない
  const badFetch = async (url) => url.endsWith('manifest.json')
    ? { json: async () => manifest }
    : { arrayBuffer: async () => new ArrayBuffer(4) };
  const r3 = await checkAndApplyAppUpdate({ fetchFn: badFetch, currentVersion: '29', manifestUrl: 'https://example.com/manifest.json', invoke: async () => { throw new Error('呼ばれてはいけない'); } });
  assert.equal(r3.status, 'error');
  assert.ok(UPDATE_PUBLIC_KEYS.length >= 1);
});

test('v29 結線: 起動時に自動適用・コマンド案内なし・CSP・Rustコマンド登録', () => {
  const boot = read('../src/boot-web.js');
  assert.match(boot, /checkAndApplyAppUpdate/);
  assert.doesNotMatch(boot, /起動-Mac\.command/);
  const conf = read('../src-tauri/tauri.conf.json');
  assert.match(conf, /raw\.githubusercontent\.com/);
  assert.match(read('../src-tauri/src/main.rs'), /fn apply_app_update/);
  assert.match(read('../src-tauri/build.rs'), /apply_app_update/);
  assert.match(read('../src-tauri/capabilities/default.json'), /allow-apply-app-update/);
  assert.match(read('../../version.txt').trim(), /^(3[1-9]|[4-9]\d)$/); // 下限のみ（一致は fix-v32 で検査）
  assert.match(read('../src/update-keys.js'), /APP_VERSION = '(3[1-9]|[4-9]\d)'/);
});
