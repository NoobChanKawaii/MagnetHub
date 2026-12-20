// 正式版5（内部45）: Android版（同一収集スクリプト・公式ログイン窓・APK配信準備）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { APP_VERSION, DISPLAY_VERSION } from '../src/update-keys.js';
import { openLogin } from '../src/boot.js';
import { webviewFetchers } from '../src/run-check.js';
import { runAppUpdate } from '../src/boot-web.js';
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const has = (p) => existsSync(new URL(p, import.meta.url));

test('版: 正式版5（内部45）一式（Android versionCode含む）', () => {
  assert.equal(APP_VERSION, '45');
  assert.equal(DISPLAY_VERSION, '5');
  assert.equal(read('../../version.txt').trim(), '45');
  assert.equal(JSON.parse(read('../src-tauri/tauri.conf.json')).version, '45.0.0');
  const gradle = read('../android/app/build.gradle');
  assert.match(gradle, /versionCode 45/);
  assert.match(gradle, /versionName "5\.0"/);
  if (has('../../publish/version.txt')) assert.equal(read('../../publish/version.txt').trim(), '45');
});

test('Android収集: PC版と同一collect.jsをassetsに同梱、骨組み抽出は廃止', () => {
  assert.equal(read('../android/app/src/main/assets/mh-collect.js'), read('../src-tauri/src/collect.js'));
  const java = read('../android/app/src/main/java/app/magnethub/unofficial/CollectPlugin.java');
  assert.match(java, /mh-collect\.js/);
  assert.match(java, /hostOk\(source, host\)/); // ブリッジのホスト検証
  assert.doesNotMatch(java, /querySelectorAll\('a\[href\]'\)/); // 旧骨組み
  assert.match(java, /openLogin/);
  assert.match(java, /nlobby\.nnn\.ed\.jp/);
  // www資産がandroid assetsと一致（古い画面を配らない）
  assert.equal(read('../android/app/src/main/assets/public/src/update-keys.js'), read('../www/src/update-keys.js'));
});

test('Androidマニフェスト: 最小権限・バックアップ不可・平文通信不可', () => {
  const m = read('../android/app/src/main/AndroidManifest.xml');
  assert.match(m, /allowBackup="false"/);
  assert.match(m, /usesCleartextTraffic="false"/);
  const perms = [...m.matchAll(/uses-permission android:name="([^"]+)"/g)].map(x => x[1]);
  assert.deepEqual(perms.sort(), ['android.permission.INTERNET', 'android.permission.POST_NOTIFICATIONS']);
});

test('Androidログイン: ネイティブ公式窓を使い、完了で自動収集へ', async () => {
  const calls = [];
  const env = { Capacitor: { registerPlugin: () => ({ openLogin: async (a) => { calls.push(a); return { done: true }; } }) } };
  assert.equal(await openLogin('google', env), 'in-app-done');
  assert.deepEqual(calls, [{ target: 'google' }]);
});

test('Android収集エラー: 理由コードで失敗が見える（0件成功にしない）', async () => {
  const env = { Capacitor: { registerPlugin: () => ({ fetch: async () => ({ error: 'nlobby-empty', detail: 'nlobby-empty' }) }) } };
  await assert.rejects(webviewFetchers(env).nlobby(), (e) => e.code === 'nlobby-empty');
  const env2 = { Capacitor: { registerPlugin: () => ({ fetch: async () => ({ loginRequired: true }) }) } };
  assert.deepEqual(await webviewFetchers(env2).slack(), { loginRequired: true });
  const env3 = { Capacitor: { registerPlugin: () => ({ fetch: async () => ({ items: [{ id: '1' }], unreadSnapshot: true }) }) } };
  assert.deepEqual(await webviewFetchers(env3).gmail(), { items: [{ id: '1' }], unreadSnapshot: true });
});

test('AndroidではMac用自動更新を走らせない', async () => {
  assert.deepEqual(await runAppUpdate({ Capacitor: {}, document: null }), { status: 'unsupported', reason: 'android-apk' });
});

test('Android配信ワークフロー: 実配置・署名Secrets・同一タグ添付', () => {
  const wf = has('../../publish/docs/android-app-workflow.yml.txt') ? read('../../publish/docs/android-app-workflow.yml.txt') : read('../.github/workflows/android-apk.yml');
  assert.match(wf, /name: android-app/);
  assert.match(wf, /school-slack-hubot\/app/);
  assert.match(wf, /ANDROID_KEYSTORE_BASE64/);
  assert.match(wf, /MagnetHub-Android\.apk/);
  assert.match(wf, /sync-android/);
});
