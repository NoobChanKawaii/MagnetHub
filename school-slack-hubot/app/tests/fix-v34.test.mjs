// v34: 更新チャンネル2本立て（安定版＝全体／ベータ＝試行用）と、ベータ→全体配信（promote）の回帰テスト。
// 署名は使い捨ての Ed25519 鍵で行う（配布用の秘密鍵には触れない）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkAndApplyAppUpdate, getUpdateChannel, setUpdateChannel, manifestUrlsForChannel, UPDATE_CHANNEL_KEY, verifyManifest,
} from '../src/app-updater.js';
import { DEFAULT_MANIFEST_URL, BETA_MANIFEST_URL, APP_VERSION } from '../src/update-keys.js';
import { runAppUpdate } from '../src/boot-web.js';

const here = new URL('.', import.meta.url);
const read = (p) => readFileSync(new URL(p, here), 'utf8');
const has = (p) => existsSync(new URL(p, here));
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
// 配布元の作業場（VM）にだけある物。公開リポジトリの school-slack-hubot/ 配下では飛ばす
const DEV = has('../../sign-manifest.mjs') && has('../../site/static/app.js') && has('../../RELEASE.md') && has('../../publish/version.txt');
const NO_DEV = !DEV && '配布元の作業場（sign-manifest.mjs 等）なし';
const { parseArgs, checkVersionOrder, verifyBetaForPromote, promotedManifest, OUT_PATHS, USAGE } = DEV ? await import('../../sign-manifest.mjs') : {};
const zipUrlFor = (v) => `https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/v${v}/MagnetHub.app.zip`;

// 使い捨て鍵
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUB = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
const KEYS = [PUB];
const manifestFor = (version, zip) => {
  const sha = createHash('sha256').update(zip).digest('hex');
  return { version, zip_url: zipUrlFor(version), sha256: sha, signature: sign(null, Buffer.from(`${version}\n${sha}`), privateKey).toString('hex') };
};
function makeAppZip(version) {
  const d = mkdtempSync(join(tmpdir(), 'mh-v34-zip-'));
  try {
    mkdirSync(join(d, 'MagnetHub.app/Contents/MacOS'), { recursive: true });
    writeFileSync(join(d, 'MagnetHub.app/Contents/MacOS/magnethub'), '#!/bin/sh\n', { mode: 0o755 });
    writeFileSync(join(d, 'MagnetHub.app/Contents/Info.plist'), `<plist><dict><key>CFBundleShortVersionString</key><string>${version}.0.0</string></dict></plist>`);
    execFileSync('zip', ['-qr', 'a.zip', 'MagnetHub.app'], { cwd: d });
    return readFileSync(join(d, 'a.zip'));
  } finally { rmSync(d, { recursive: true, force: true }); }
}
const memStorage = (init = {}) => { const m = new Map(Object.entries(init)); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
// manifest 配信の作り物。served: {url: manifest}。取得した URL を記録する
function server(served) {
  const seen = [];
  const fetchFn = async (url) => { seen.push(url); if (!served[url]) throw new TypeError('Load failed'); return { json: async () => served[url] }; };
  return { fetchFn, seen };
}
const okInvoke = (zipFor) => async (cmd, args) => (cmd === 'download_update_file' ? { sha256: zipFor(args.url) } : undefined);

// v35 以降も通るよう、v34 以上で版上げ一式が互いに揃っていることを見る（v35 で固定値から変更）
test('v34 版上げ一式が揃っている', () => {
  assert.ok(Number(APP_VERSION) >= 34, APP_VERSION);
  assert.equal(read('../../version.txt').trim(), APP_VERSION);
  if (DEV) assert.equal(read('../../publish/version.txt').trim(), APP_VERSION);
  assert.equal(JSON.parse(read('../src-tauri/tauri.conf.json')).version, `${APP_VERSION}.0.0`);
});

test('v34 チャンネル: 既定は安定版。ベータを選んだ時だけベータ manifest を見る', () => {
  assert.equal(UPDATE_CHANNEL_KEY, 'mh_update_channel');
  assert.equal(getUpdateChannel(undefined), 'stable');
  assert.equal(getUpdateChannel(memStorage()), 'stable');
  assert.equal(getUpdateChannel(memStorage({ mh_update_channel: 'nightly' })), 'stable');
  assert.equal(getUpdateChannel({ getItem() { throw new Error('denied'); } }), 'stable');
  assert.equal(getUpdateChannel(memStorage({ mh_update_channel: 'beta' })), 'beta');
  assert.equal(BETA_MANIFEST_URL, 'https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/beta/manifest.json');
  assert.equal(DEFAULT_MANIFEST_URL, 'https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/manifest.json');
  assert.deepEqual(manifestUrlsForChannel('stable'), { manifestUrl: DEFAULT_MANIFEST_URL, extraManifestUrls: [] });
  assert.deepEqual(manifestUrlsForChannel('beta'), { manifestUrl: BETA_MANIFEST_URL, extraManifestUrls: [DEFAULT_MANIFEST_URL] });
});

test('v34 チャンネル設定は端末内ストレージに保持され、不正値は安定版になる', () => {
  const s = memStorage();
  assert.equal(setUpdateChannel(s, 'beta'), 'beta');
  assert.equal(s.m.get('mh_update_channel'), 'beta');
  assert.equal(getUpdateChannel(s), 'beta'); // 同じ保存領域を読み直しても残る（.app 入替後も localStorage は残る）
  assert.equal(setUpdateChannel(s, 'whatever'), 'stable');
  assert.equal(getUpdateChannel(s), 'stable');
});

test('v34 安定版チャンネルはベータ manifest を一切取得しない（他の利用者の挙動は不変）', async () => {
  const z35 = makeAppZip('35');
  const { fetchFn, seen } = server({ [BETA_MANIFEST_URL]: manifestFor('35', z35) });
  const r = await checkAndApplyAppUpdate({ fetchFn, invoke: async () => { throw new Error('呼ばれてはいけない'); }, currentVersion: '34', keys: KEYS, ...manifestUrlsForChannel('stable') });
  assert.deepEqual(seen, [DEFAULT_MANIFEST_URL]);
  assert.equal(r.status, 'error'); assert.equal(r.reason, 'network'); assert.equal(r.version, undefined);
});

test('v34 ベータチャンネル: ベータの新版を入れる／ベータ未公開・安定版が先行なら安定版を入れる', async () => {
  const z = { 35: makeAppZip('35'), 36: makeAppZip('36') };
  const shaOf = (url) => createHash('sha256').update(z[/v(\d+)\//.exec(url)[1]]).digest('hex');
  const calls = [];
  const invoke = async (cmd, args) => { calls.push([cmd, args]); return okInvoke(shaOf)(cmd, args); };
  // ベータ v35 ＞ 安定版 v34
  let s = server({ [BETA_MANIFEST_URL]: manifestFor('35', z[35]), [DEFAULT_MANIFEST_URL]: manifestFor('34', makeAppZip('34')) });
  let r = await checkAndApplyAppUpdate({ fetchFn: s.fetchFn, invoke, currentVersion: '34', keys: KEYS, ...manifestUrlsForChannel('beta') });
  assert.equal(r.status, 'applying'); assert.equal(r.version, '35');
  assert.deepEqual(calls.at(-1), ['apply_app_update', { version: '35', sha256: shaOf(zipUrlFor('35')) }]);
  // ベータ manifest がまだ無い（404）→ 安定版 v36 で取り残されない
  s = server({ [DEFAULT_MANIFEST_URL]: manifestFor('36', z[36]) });
  r = await checkAndApplyAppUpdate({ fetchFn: s.fetchFn, invoke, currentVersion: '35', keys: KEYS, ...manifestUrlsForChannel('beta') });
  assert.equal(r.status, 'applying'); assert.equal(r.version, '36');
  // 安定版がベータを追い越した（promote 後に stable 直行等）→ 新しい安定版
  s = server({ [BETA_MANIFEST_URL]: manifestFor('35', z[35]), [DEFAULT_MANIFEST_URL]: manifestFor('36', z[36]) });
  r = await checkAndApplyAppUpdate({ fetchFn: s.fetchFn, invoke, currentVersion: '34', keys: KEYS, ...manifestUrlsForChannel('beta') });
  assert.equal(r.version, '36');
});

test('v34 ベータ manifest の署名が不正なら使わない（安定版が通ればそちら、どちらも駄目なら署名エラー）', async () => {
  const z35 = makeAppZip('35'), z34 = makeAppZip('34');
  const forged = { ...manifestFor('35', z35), signature: '0'.repeat(128) };
  let s = server({ [BETA_MANIFEST_URL]: forged, [DEFAULT_MANIFEST_URL]: manifestFor('34', z34) });
  let r = await checkAndApplyAppUpdate({ fetchFn: s.fetchFn, invoke: async () => { throw new Error('呼ばれてはいけない'); }, currentVersion: '34', keys: KEYS, ...manifestUrlsForChannel('beta') });
  assert.equal(r.status, 'up-to-date');
  s = server({ [BETA_MANIFEST_URL]: forged });
  r = await checkAndApplyAppUpdate({ fetchFn: s.fetchFn, currentVersion: '34', keys: KEYS, ...manifestUrlsForChannel('beta') });
  assert.equal(r.status, 'error'); assert.equal(r.reason, 'signature');
});

test('v34 ダウングレードしない: ベータ v36 を使用中に安定版へ戻しても安定版 v35 には下げない', async () => {
  const s = server({ [DEFAULT_MANIFEST_URL]: manifestFor('35', makeAppZip('35')), [BETA_MANIFEST_URL]: manifestFor('36', makeAppZip('36')) });
  const never = async () => { throw new Error('呼ばれてはいけない'); };
  for (const ch of ['stable', 'beta']) {
    const r = await checkAndApplyAppUpdate({ fetchFn: s.fetchFn, invoke: never, currentVersion: '36', keys: KEYS, ...manifestUrlsForChannel(ch) });
    assert.equal(r.status, 'up-to-date', ch); assert.equal(r.version, '36');
  }
});

test('v34 起動時の更新確認は端末内のチャンネル設定に従い、結果にチャンネルを残す', async () => {
  const orig = globalThis.fetch;
  for (const [stored, firstUrl, ch] of [[null, DEFAULT_MANIFEST_URL, 'stable'], ['beta', BETA_MANIFEST_URL, 'beta']]) {
    const seen = [];
    globalThis.fetch = async (url) => { seen.push(url); throw new TypeError('Load failed'); };
    try {
      const ls = memStorage(stored ? { mh_update_channel: stored } : {});
      const r = await runAppUpdate({ document: undefined, localStorage: ls });
      assert.equal(r.status, 'error');
      assert.equal(seen[0], firstUrl);
      if (ch === 'stable') assert.ok(!seen.includes(BETA_MANIFEST_URL));
      assert.equal(JSON.parse(ls.m.get('mh_update_last')).channel, ch);
    } finally { globalThis.fetch = orig; }
  }
});

test('v34 設定画面に更新チャンネル切替と版のチャンネル表示がある（www と site の両方）', () => {
  for (const p of ['../../site/static/app.js', '../www/app.js'].filter(has)) {
    const js = read(p);
    assert.match(js, /UPD_CHANNEL_KEY = "mh_update_channel"/, p);
    assert.match(js, /name="upd-channel" value="stable"/, p);
    assert.match(js, /name="upd-channel" value="beta"/, p);
    assert.match(js, /ベータ版（試行用）/, p);
    assert.match(js, /不安定な場合があります/, p);
    assert.match(js, /次回起動時の更新確認から有効/, p);
    assert.match(js, /版は下がらず/, p);
    assert.match(js, /localStorage\.setItem\(UPD_CHANNEL_KEY/, p);
    assert.match(js, /h\(u\.versions\.app\) \+ h\(updChannelSuffix\(\)\)/, p);
    assert.match(js, /"（ベータ）" : ""/, p); // 安定版は従来通り（接尾辞なし）
  }
  assert.match(read('../src/boot.js'), /（ベータ）/);
  assert.match(read('../www/src/app-updater.js'), /manifestUrlsForChannel/); // sync-www 済み
});

test('v34 sign-manifest: 引数なし・不明な引数は使い方だけ出して何も書かない', { skip: NO_DEV }, () => {
  assert.ok(parseArgs([]).error);
  assert.ok(parseArgs(['foo']).error);
  assert.ok(parseArgs(['35']).error); // v33 までの「版だけ＝安定版直行」は廃止
  assert.ok(parseArgs(['beta', 'x']).error);
  assert.ok(parseArgs(['beta', '35', 'extra']).error);
  assert.deepEqual(parseArgs(['beta']), { cmd: 'beta', version: null });
  assert.deepEqual(parseArgs(['promote', '35']), { cmd: 'promote', version: '35' });
  assert.deepEqual(parseArgs(['stable', '36']), { cmd: 'stable', version: '36' });
  assert.equal(OUT_PATHS.beta, 'publish/release/beta/manifest.json');
  assert.equal(OUT_PATHS.promote, 'publish/release/manifest.json');
  const before = { s: read('../../publish/release/manifest.json') };
  for (const args of [[], ['35'], ['delpoy']]) {
    const r = spawnSync(process.execPath, [join(ROOT, 'sign-manifest.mjs'), ...args], { encoding: 'utf8', timeout: 20000 });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /使い方/);
    assert.ok(r.stderr.includes(USAGE));
  }
  assert.equal(read('../../publish/release/manifest.json'), before.s); // 安定版 manifest に触れていない
});

test('v34 sign-manifest: 版は両チャンネル共通の単調増加', { skip: NO_DEV }, () => {
  const cur = { stable: { version: '34' }, beta: { version: '35' } };
  assert.equal(checkVersionOrder('beta', '36', cur), null);
  assert.match(checkVersionOrder('beta', '35', cur), /ベータで使った版は再利用しない/);
  assert.match(checkVersionOrder('beta', '34', cur), /ダウングレード禁止/);
  assert.equal(checkVersionOrder('beta', '35', { stable: { version: '34' }, beta: null }), null);
  assert.match(checkVersionOrder('stable', '35', cur), /再利用しない/);
  assert.equal(checkVersionOrder('stable', '36', cur), null);
  assert.equal(checkVersionOrder('promote', '35', cur), null);
  assert.match(checkVersionOrder('promote', '36', cur), /試していない版/);
  assert.match(checkVersionOrder('promote', '35', { stable: { version: '35' }, beta: { version: '35' } }), /新しくない/);
  assert.match(checkVersionOrder('promote', '35', { stable: { version: '34' }, beta: null }), /ベータ manifest がありません/);
});

test('v34 sign-manifest promote: 試したベータと同一の manifest（版・sha256・zip_url・署名）を安定版に書く', { skip: NO_DEV }, async () => {
  const sm = await import('../../sign-manifest.mjs');
  assert.equal(sm.zipUrlFor('35'), zipUrlFor('35'));
  const zip = makeAppZip('35');
  const beta = manifestFor('35', zip);
  assert.equal(await verifyBetaForPromote(beta, zip, { keys: KEYS }), null);
  const promoted = promotedManifest({ ...beta, note: '余計な項目' });
  assert.deepEqual(promoted, beta);
  assert.equal(JSON.stringify(promoted), JSON.stringify(beta)); // 並びも同じ
  assert.ok(await verifyManifest(promoted, KEYS)); // 再署名なしで安定版としてそのまま通る
  // 別物の zip（再ビルド）・改ざん・別の zip_url は拒否
  assert.match(await verifyBetaForPromote(beta, Buffer.concat([zip, Buffer.from('rebuilt')]), { keys: KEYS }), /sha256/);
  assert.match(await verifyBetaForPromote({ ...beta, signature: '0'.repeat(128) }, zip, { keys: KEYS }), /署名/);
  const other = manifestFor('35', zip); other.zip_url = 'https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/MagnetHub.app.zip';
  assert.match(await verifyBetaForPromote(other, zip, { keys: KEYS }), /zip_url/);
  const z36 = makeAppZip('36');
  assert.match(await verifyBetaForPromote(manifestFor('35', z36), z36, { keys: KEYS }), /Info\.plist/);
});

test('v34 ワークフロー: channel 入力・beta は prerelease・同じ版の作り直し禁止', { skip: NO_DEV }, () => {
  const wf = read('../../publish/docs/mac-app-workflow.yml.txt');
  assert.match(wf, /inputs:\s*\n\s*channel:/);
  assert.match(wf, /- beta\s*\n\s*- stable/);
  assert.match(wf, /--prerelease --latest=false/);
  assert.match(wf, /ベータ版（試行用）/);
  assert.match(wf, /release\/v\$\{V\}\/MagnetHub\.app\.zip" \]; then/);
  assert.match(wf, /mkdir -p "release\/v\$\{V\}"/); // zip の置き場所は従来通り
});

test('v34 文書: ベータ試行→全体配信の手順と、チャンネル既定の案内', { skip: NO_DEV }, () => {
  const rel = read('../../RELEASE.md');
  for (const s of ['sign-manifest.mjs beta', 'sign-manifest.mjs promote', 'release/beta/manifest.json', 'ダウングレードはしない', '配信して', '再ビルド']) assert.ok(rel.includes(s), s);
  assert.ok(!/`node sign-manifest\.mjs`/.test(rel)); // 無引数の手順は残さない
  for (const p of ['../../SETUP-GUIDE.md', '../../publish/SETUP-GUIDE.md']) assert.match(read(p), /既定は \*\*安定版\*\*/);
});
