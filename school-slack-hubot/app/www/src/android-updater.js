// Android版の自動更新（画面ファイル一式＝www の入れ替え。コマンド操作・再ダウンロード不要）。
// 起動時に Android 用 manifest を確認し、Ed25519 署名（PC版と同じ公開鍵）と SHA-256 が両方合った新版だけを
// ネイティブ（UpdaterPlugin.java）に取得・展開させ、新しい画面一式で読み直す。
// 署名の対象は "android\n<version>\n<sha256>"（PC版 manifest の署名を Android 用に流用できないよう区別する）。
// APK 本体の入れ替えはしない（Android は利用者の確認なしにアプリ本体を更新できない）。
// 個人情報は送らない（manifest と配布物の GET のみ）。失敗時は現行版のまま起動を続け、次回起動時に再試行する。
import { UPDATE_PUBLIC_KEYS, APP_VERSION } from './update-keys.js';
import { verifyEd25519, versionGt, zipUrlAllowed, describeUpdateError, UPDATE_REASON_TEXT } from './app-updater.js';
import { androidPlugin } from './android-host.js';

export const ANDROID_MANIFEST_URL = 'https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/android/manifest.json';
export const ANDROID_BETA_MANIFEST_URL = 'https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/beta/android/manifest.json';

export function androidManifestUrlsForChannel(channel) {
  return channel === 'beta'
    ? { manifestUrl: ANDROID_BETA_MANIFEST_URL, extraManifestUrls: [ANDROID_MANIFEST_URL] }
    : { manifestUrl: ANDROID_MANIFEST_URL, extraManifestUrls: [] };
}

/** Android 用の署名対象（PC版の "version\nsha256" と区別する） */
export function androidSignedMessage(m) {
  return new TextEncoder().encode(`android\n${m.version}\n${m.sha256}`);
}

/** Android 用 manifest {version, zip_url, sha256, signature} の形と署名を検証 */
export async function verifyAndroidManifest(m, keys = UPDATE_PUBLIC_KEYS, subtle) {
  if (!m || !/^\d+(\.\d+)*$/.test(m.version || '') || !/^[0-9a-f]{64}$/.test(m.sha256 || '')) return false;
  let url;
  try { url = new URL(m.zip_url || ''); } catch { return false; }
  if (url.protocol !== 'https:') return false;
  const msg = androidSignedMessage(m);
  for (const key of keys) if (await verifyEd25519(key, m.signature || '', msg, subtle)) return true;
  return false;
}

function withTimeout(p, ms) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => { const e = new Error('timeout'); e.code = 'timeout'; rej(e); }, ms); })])
    .finally(() => clearTimeout(t));
}
/** ネイティブの拒否（コードのみ）→ 画面に出す固定文 */
function nativeFail(e, version) {
  const code = typeof e?.code === 'string' && /^[a-z0-9-]{1,24}$/.test(e.code) ? e.code : (typeof e?.message === 'string' && /^[a-z0-9-]{1,24}$/.test(e.message) ? e.message : 'error');
  const text = { ...UPDATE_REASON_TEXT, apply: '更新データを展開できませんでした', bundle: '更新データの中身が正しくありませんでした' };
  return { status: 'error', reason: code, message: text[code] ?? '更新に失敗しました', ...(version ? { version } : {}) };
}

/**
 * 戻り値は PC版 checkAndApplyAppUpdate と同じ形:
 * {status: 'up-to-date'|'applying'|'unsupported'|'error', version?, reason?, message?}
 */
export async function checkAndApplyAndroidUpdate({
  fetchFn = globalThis.fetch?.bind(globalThis),
  plugin = androidPlugin('MagnetUpdater'),
  currentVersion = APP_VERSION,
  manifestUrl = ANDROID_MANIFEST_URL,
  extraManifestUrls = [],
  keys = UPDATE_PUBLIC_KEYS,
  onStatus = () => {},
  timeouts = {},
} = {}) {
  const T = { manifest: 30000, download: 240000, apply: 180000, ...timeouts };
  if (typeof fetchFn !== 'function' || typeof plugin?.download !== 'function' || typeof plugin?.apply !== 'function') return { status: 'unsupported' };
  let m = null, firstFail = null;
  const urls = [manifestUrl, ...extraManifestUrls.filter((u) => u && u !== manifestUrl)];
  for (let i = 0; i < urls.length; i++) {
    let c;
    try {
      const res = await withTimeout(fetchFn(urls[i], { credentials: 'omit', cache: 'no-store' }), T.manifest);
      // Android 用 manifest がまだ公開されていない（404）＝新版なし。失敗表示にしない
      if (res && res.status === 404) continue;
      c = await res.json();
    } catch (e) {
      if (i === 0) firstFail = { status: 'error', ...describeUpdateError(e?.code === 'timeout' ? Object.assign(new Error('timeout'), { code: 'timeout' }) : Object.assign(new Error('network'), { code: 'network' })) };
      continue;
    }
    if (!(await verifyAndroidManifest(c, keys))) { if (i === 0) firstFail = { status: 'error', reason: 'signature', message: UPDATE_REASON_TEXT.signature }; continue; }
    if (!m || versionGt(c.version, m.version)) m = c;
  }
  if (!m) return firstFail ?? { status: 'up-to-date', version: currentVersion };
  if (!versionGt(m.version, currentVersion)) return { status: 'up-to-date', version: currentVersion };
  if (!zipUrlAllowed(m.zip_url)) return { status: 'error', reason: 'zip-url', message: UPDATE_REASON_TEXT['zip-url'], version: m.version };
  onStatus(m.version);
  let d;
  try { d = await withTimeout(plugin.download({ url: m.zip_url }), T.download); }
  catch (e) { return nativeFail(e?.code === 'timeout' ? e : { code: 'download' }, m.version); }
  if (d?.sha256 !== m.sha256) return nativeFail({ code: 'sha256' }, m.version);
  try { await withTimeout(plugin.apply({ version: m.version, sha256: m.sha256 }), T.apply); }
  catch (e) { return nativeFail(e, m.version); }
  return { status: 'applying', version: m.version };
}

/** 新しい画面一式が起動できたことをネイティブへ伝える（伝えないまま2回失敗すると同梱版へ戻る）。 */
export async function confirmAndroidBoot(plugin = androidPlugin('MagnetUpdater')) {
  if (typeof plugin?.confirm !== 'function') return false;
  try { await plugin.confirm(); return true; } catch { return false; }
}
