// Android版（Capacitor）の結線・自動更新・安全設定のテスト。ネイティブ（Java）の純粋部分は
// android/app/src/test の JUnit で別に確かめる。ここでは JS 側と、Java/設定ファイルの静的な約束を見る。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { isAndroid, androidPlugin, androidListen, androidOpenLogin, androidClearWebSession } from '../src/android-host.js';
import { checkAndApplyAndroidUpdate, verifyAndroidManifest, androidSignedMessage, androidManifestUrlsForChannel, ANDROID_MANIFEST_URL, confirmAndroidBoot } from '../src/android-updater.js';
import { webviewFetchers } from '../src/run-check.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const JAVA = '../android/app/src/main/java/app/magnethub/unofficial/';
const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');

function androidEnv(plugins) { return { Capacitor: { getPlatform: () => 'android', Plugins: plugins } }; }

test('android-host: Android 以外では何もしない', async () => {
  assert.equal(isAndroid({}), false);
  assert.equal(isAndroid({ Capacitor: { getPlatform: () => 'web' } }), false);
  assert.equal(androidPlugin('MagnetCollect', { Capacitor: { getPlatform: () => 'web', Plugins: { MagnetCollect: {} } } }), null);
  assert.equal(androidListen('heartbeat', () => {}, {}), null);
  assert.equal(await androidOpenLogin('google', {}), false);
  assert.equal(await androidClearWebSession({}), false);
});

test('android-host: ネイティブのログイン画面・イベント・ログイン状態削除へ渡す', async () => {
  const calls = []; let listener = null; let removed = false;
  const env = androidEnv({ MagnetCollect: {
    openLogin: async (o) => { calls.push(['open', o]); },
    clearWebSession: async () => { calls.push(['clear']); },
    addListener: (name, cb) => { listener = { name, cb }; return { remove: () => { removed = true; } }; },
  } });
  assert.equal(await androidOpenLogin('google', env), true);
  assert.equal(await androidClearWebSession(env), true);
  assert.deepEqual(calls, [['open', { target: 'google' }], ['clear']]);
  const got = [];
  const off = await androidListen('loginStep', (d) => got.push(d), env);
  assert.equal(listener.name, 'loginStep');
  listener.cb({ target: 'slack', done: true }); listener.cb(undefined);
  assert.deepEqual(got, [{ target: 'slack', done: true }, {}]);
  off(); assert.equal(removed, true);
  // ネイティブが拒否しても例外を外へ出さない
  const bad = androidEnv({ MagnetCollect: { openLogin: async () => { throw new Error('x'); } } });
  assert.equal(await androidOpenLogin('google', bad), false);
});

test('webviewFetchers: PC版と同じ形・理由コード・時間切れ', async () => {
  const env = { Capacitor: { Plugins: { MagnetCollect: {
    fetch: async ({ source }) => ({
      gmail: { items: [{ id: 'a' }], unreadSnapshot: true },
      slack: { loginRequired: true },
      nlobby: { error: 'window', detail: 'webview-old' },
      classroom: [{ id: 'old' }],
    })[source] ?? new Promise(() => {}),
  } } } };
  const f = webviewFetchers(env, { timeoutMs: 30 });
  assert.deepEqual(await f.gmail(), { items: [{ id: 'a' }], unreadSnapshot: true });
  assert.deepEqual(await f.slack(), { loginRequired: true });
  await assert.rejects(f.nlobby(), (e) => e.code === 'window');
  if (f.classroom) assert.deepEqual(await f.classroom(), [{ id: 'old' }]);
  const hang = webviewFetchers({ Capacitor: { Plugins: { MagnetCollect: { fetch: () => new Promise(() => {}) } } } }, { timeoutMs: 20 });
  await assert.rejects(hang.gmail(), (e) => e.code === 'timeout');
  const thrower = webviewFetchers({ Capacitor: { Plugins: { MagnetCollect: { fetch: async () => { throw new Error('bridge'); } } } } });
  await assert.rejects(thrower.gmail(), (e) => e.code === 'ipc');
});

async function signedFixture(over = {}) {
  const kp = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const pub = hex(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey)));
  const m = { version: '44', zip_url: 'https://github.com/NoobChanKawaii/MagnetHub/releases/download/v44/www-android.zip', sha256: 'ab'.repeat(32), ...over };
  m.signature = hex(new Uint8Array(await crypto.subtle.sign('Ed25519', kp.privateKey, androidSignedMessage(m))));
  return { kp, pub, m };
}
function updaterPlugin(sha) {
  const calls = [];
  return { calls, download: async (o) => { calls.push(['download', o]); return { sha256: sha, size: 10 }; },
    apply: async (o) => { calls.push(['apply', o]); }, confirm: async () => { calls.push(['confirm']); } };
}
const fetchJson = (map) => async (url) => (url in map ? { status: 200, json: async () => map[url] } : { status: 404, json: async () => ({}) });

test('Android自動更新: 署名は Android 専用の文面。PC版の署名・改ざんは拒否', async () => {
  const { pub, m, kp } = await signedFixture();
  assert.equal(await verifyAndroidManifest(m, [pub]), true);
  assert.equal(await verifyAndroidManifest({ ...m, version: '45' }, [pub]), false);
  assert.equal(await verifyAndroidManifest({ ...m, sha256: 'cd'.repeat(32) }, [pub]), false);
  assert.equal(await verifyAndroidManifest({ ...m, zip_url: 'http://github.com/x.zip' }, [pub]), false);
  // PC版 manifest と同じ "version\nsha256" への署名は Android では通らない
  const pcSig = hex(new Uint8Array(await crypto.subtle.sign('Ed25519', kp.privateKey, new TextEncoder().encode(`${m.version}\n${m.sha256}`))));
  assert.equal(await verifyAndroidManifest({ ...m, signature: pcSig }, [pub]), false);
});

test('Android自動更新: 新版を検証して取得・展開。ハッシュ不一致は展開しない', async () => {
  const { pub, m } = await signedFixture();
  const ok = updaterPlugin(m.sha256); let shown = null;
  const r = await checkAndApplyAndroidUpdate({ fetchFn: fetchJson({ [ANDROID_MANIFEST_URL]: m }), plugin: ok, currentVersion: '43', keys: [pub], onStatus: (v) => { shown = v; } });
  assert.deepEqual(r, { status: 'applying', version: '44' });
  assert.equal(shown, '44');
  assert.deepEqual(ok.calls, [['download', { url: m.zip_url }], ['apply', { version: '44', sha256: m.sha256 }]]);
  const bad = updaterPlugin('00'.repeat(32));
  const r2 = await checkAndApplyAndroidUpdate({ fetchFn: fetchJson({ [ANDROID_MANIFEST_URL]: m }), plugin: bad, currentVersion: '43', keys: [pub] });
  assert.equal(r2.status, 'error'); assert.equal(r2.reason, 'sha256');
  assert.deepEqual(bad.calls.map((c) => c[0]), ['download']);
});

test('Android自動更新: 未公開(404)・同じ版・配布元違い・プラグイン無し', async () => {
  const { pub, m } = await signedFixture();
  const p = updaterPlugin(m.sha256);
  assert.equal((await checkAndApplyAndroidUpdate({ fetchFn: fetchJson({}), plugin: p, keys: [pub] })).status, 'up-to-date');
  assert.equal((await checkAndApplyAndroidUpdate({ fetchFn: fetchJson({ [ANDROID_MANIFEST_URL]: m }), plugin: p, currentVersion: '44', keys: [pub] })).status, 'up-to-date');
  const evil = await signedFixture({ zip_url: 'https://example.com/www.zip' });
  const r = await checkAndApplyAndroidUpdate({ fetchFn: fetchJson({ [ANDROID_MANIFEST_URL]: evil.m }), plugin: p, currentVersion: '43', keys: [evil.pub] });
  assert.equal(r.reason, 'zip-url');
  assert.equal(p.calls.length, 0);
  assert.equal((await checkAndApplyAndroidUpdate({ fetchFn: fetchJson({}), plugin: null })).status, 'unsupported');
  const sigBad = await checkAndApplyAndroidUpdate({ fetchFn: fetchJson({ [ANDROID_MANIFEST_URL]: { ...m, signature: '00'.repeat(64) } }), plugin: p, currentVersion: '43', keys: [pub] });
  assert.equal(sigBad.reason, 'signature');
  const net = await checkAndApplyAndroidUpdate({ fetchFn: async () => { throw new Error('offline'); }, plugin: p, keys: [pub] });
  assert.equal(net.status, 'error');
  assert.deepEqual(androidManifestUrlsForChannel('stable').extraManifestUrls, []);
  assert.equal(androidManifestUrlsForChannel('beta').extraManifestUrls[0], ANDROID_MANIFEST_URL);
  assert.equal(await confirmAndroidBoot(p), true);
  assert.equal(await confirmAndroidBoot(null), false);
});

test('collect.js: Android の口（MagnetHubBridge）へ JSON で送る', async () => {
  const src = read('../src-tauri/src/collect.js');
  assert.match(src, /MagnetHubBridge/);
  assert.match(src, /postMessage\(JSON\.stringify/);
});

test('login.js: PC版（main.rs）のログイン判定と同じ正規表現', () => {
  const rs = read('../src-tauri/src/main.rs');
  const js = read('../android/app/src/main/assets/mh/login.js');
  const pick = (s, name) => (s.match(new RegExp(name + String.raw`\s*=\s*(/.+?/[a-z]*);`)) || [])[1];
  for (const name of ['LOGIN_RE', 'HOME_RE']) {
    const a = pick(rs, name), b = pick(js, name);
    assert.ok(a && b, name + ' が両方にある');
    assert.equal(b, a, name + ' が一致');
  }
  assert.match(js, /login_probe/);
});

test('Android ネイティブ: 収集先とログイン順・通信先が PC版と食い違わない', () => {
  const policy = read(JAVA + 'CollectPolicy.java');
  for (const u of ['https://nlobby.nnn.ed.jp/', 'https://n-highschool.slack.com/', 'mail.google.com']) assert.ok(policy.includes(u), u);
  const net = read(JAVA + 'NetworkPolicy.java');
  assert.match(net, /assets\.mixkit\.co/); // 背景の自然映像
  assert.match(net, /NoobChanKawaii\/MagnetHub/); // 更新の配布元
  assert.doesNotMatch(net, /http:\/\/(?!localhost)/);
});

test('Android 設定: バックアップ無効・平文通信禁止・ログ無効・デバッグ無効', () => {
  const mf = read('../android/app/src/main/AndroidManifest.xml');
  assert.match(mf, /android:allowBackup="false"/);
  assert.match(mf, /android:usesCleartextTraffic="false"/);
  assert.match(mf, /dataExtractionRules=/);
  assert.match(mf, /networkSecurityConfig=/);
  const perms = [...mf.matchAll(/uses-permission[^>]*android:name="([^"]+)"/g)].map((x) => x[1]);
  assert.deepEqual(perms, ['android.permission.INTERNET']);
  const nsc = read('../android/app/src/main/res/xml/network_security_config.xml');
  assert.match(nsc, /cleartextTrafficPermitted="false"/);
  const cfg = JSON.parse(read('../capacitor.config.json'));
  assert.equal(cfg.loggingBehavior, 'none');
  assert.equal(cfg.android.webContentsDebuggingEnabled, false);
  assert.equal(cfg.android.allowMixedContent, false);
  assert.equal(cfg.server.cleartext, false);
  // ネイティブ側は個人情報を出しうるログを使わない
  for (const f of ['CollectPlugin', 'UpdaterPlugin', 'KeyVaultPlugin', 'CollectCheckWorker', 'GuardedWebViewClient', 'MainActivity', 'SafeZip', 'UpdateState']) {
    assert.doesNotMatch(read(JAVA + f + '.java'), /\bLog\.|printStackTrace|System\.out/, f);
  }
  const gradle = read('../android/app/build.gradle');
  assert.match(gradle, /collect\.js/); // PC版の収集スクリプトをそのまま同梱
  assert.ok(existsSync(new URL(JAVA + 'MainActivity.java', import.meta.url)));
});

test('Android 起動: 自動更新は Android 専用の経路、確認とイベントを結線', () => {
  const s = read('../src/boot-web.js');
  assert.match(s, /checkAndApplyAndroidUpdate/);
  assert.match(s, /androidListen\('loginStep'/);
  assert.match(s, /androidListen\('heartbeat'/);
  assert.match(s, /confirmAndroidBoot/);
  const b = read('../src/boot.js');
  assert.match(b, /androidClearWebSession/);
  assert.match(b, /androidOpenLogin/);
});
