import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { checkAndApplyAppUpdate, zipUrlAllowed, base64DecodeToBuffer } from '../src/app-updater.js';

const read = f => readFileSync(new URL(f, import.meta.url), 'utf8');

// v31: v29→v30 自動更新が「更新しています…」のまま止まった件。
// 原因: WebView fetch は GitHub Releases ダウンロード（CORS ヘッダなし）で必ず失敗し、
// エラー表示も無かった。対策: ホスト(Rust curl)取得を優先・取得先を raw URL に・失敗表示・時間切れ。
test('v31 zip取得先の許可リスト', () => {
  assert.equal(zipUrlAllowed('https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/MagnetHub.app.zip'), true);
  assert.equal(zipUrlAllowed('https://github.com/NoobChanKawaii/MagnetHub/releases/download/v31/MagnetHub.app.zip'), true);
  assert.equal(zipUrlAllowed('https://github.com/evil/MagnetHub/x.zip'), false);
  assert.equal(zipUrlAllowed('https://example.com/x.zip'), false);
  assert.deepEqual([...new Uint8Array(base64DecodeToBuffer(Buffer.from('PKxx').toString('base64')))], [80, 75, 120, 120]);
});

test('v31 ホスト取得を優先し、fetch失敗（CORS相当）でも適用できる', async () => {
  const keyPath = new URL('../../.release-key', import.meta.url);
  if (!existsSync(keyPath)) return;
  const seed = readFileSync(keyPath, 'utf8').trim();
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(seed, 'hex')]);
  const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  const zip = Buffer.from('PK\x03\x04dummy-app-zip-v31');
  const sha = createHash('sha256').update(zip).digest('hex');
  const manifest = {
    version: '31', zip_url: 'https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/MagnetHub.app.zip',
    sha256: sha, signature: sign(null, Buffer.from(`31\n${sha}`), key).toString('hex'),
  };
  const fetchFn = async (url) => {
    if (url.endsWith('manifest.json')) return { json: async () => manifest };
    throw new TypeError('Load failed'); // CORS 失敗の再現
  };
  const calls = [];
  const invoke = async (cmd) => {
    calls.push(cmd);
    if (cmd === 'download_update_zip') return zip.toString('base64');
    return undefined;
  };
  const r = await checkAndApplyAppUpdate({ fetchFn, invoke, currentVersion: '30', manifestUrl: 'https://example.com/manifest.json' });
  assert.equal(r.status, 'applying');
  // v32: ファイル取得（download_update_file）を先に試し、無い/空なら v31 方式の base64 取得へ落ちる
  assert.deepEqual(calls, ['download_update_file', 'download_update_zip', 'apply_app_update']);
  // ホスト取得も fetch も失敗したら error を返す（表示側で失敗を出す）
  const r2 = await checkAndApplyAppUpdate({
    fetchFn, currentVersion: '30', manifestUrl: 'https://example.com/manifest.json',
    invoke: async () => { throw new Error('no'); },
  });
  assert.equal(r2.status, 'error');
  assert.equal(r2.version, '31');
});

test('v31 結線: Rust取得コマンド・失敗表示・raw URL・版数', () => {
  assert.match(read('../src-tauri/src/main.rs'), /fn download_update_zip/);
  assert.match(read('../src-tauri/build.rs'), /download_update_zip/);
  assert.match(read('../src-tauri/capabilities/default.json'), /allow-download-update-zip/);
  assert.match(read('../src/boot-web.js'), /更新に失敗しました/);
  assert.match(read('../../sign-manifest.mjs'), /raw\.githubusercontent\.com\/NoobChanKawaii\/MagnetHub\/main\/release\//); // v32 で版ごとのパスへ
  assert.match(read('../../publish/docs/mac-app-workflow.yml.txt'), /release\/v\$\{?V\}?\/MagnetHub\.app\.zip|release\/MagnetHub\.app\.zip/);
  assert.match(read('../../version.txt').trim(), /^(3[1-9]|[4-9]\d)$/); // 下限のみ（一致は fix-v32 で検査）
  assert.match(read('../src/update-keys.js'), /APP_VERSION = '(3[1-9]|[4-9]\d)'/);
});
