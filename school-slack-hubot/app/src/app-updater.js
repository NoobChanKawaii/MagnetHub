// アプリ単体自動更新（.app 内で完結。コマンド実行・再ダウンロード不要）。
// 起動時にマニフェストを確認し、Ed25519 署名と SHA-256 が両方合った新版だけを
// ホスト（Rust: apply_app_update）に渡して .app を入れ替え、再起動する。
// 個人情報は送らない（マニフェストと配布物の GET のみ）。失敗時は現行版のまま起動を続ける。
import { UPDATE_PUBLIC_KEYS, DEFAULT_MANIFEST_URL, BETA_MANIFEST_URL, APP_VERSION } from './update-keys.js';

// 更新チャンネル（端末内設定。localStorage は .app を入れ替えても残る＝mh_update_last と同じ置き場所）。
// stable（既定）: 全体向けの安定版 manifest だけを見る。beta: 試行用 manifest と安定版の両方を見て新しい方を使う
// （ベータが未公開・安定版が先行しても取り残されない）。どちらでも現行より新しい版だけ適用＝ダウングレードしない。
export const UPDATE_CHANNEL_KEY = 'mh_update_channel';
export function getUpdateChannel(storage) {
  try { return storage?.getItem?.(UPDATE_CHANNEL_KEY) === 'beta' ? 'beta' : 'stable'; } catch { return 'stable'; }
}
export function setUpdateChannel(storage, channel) {
  const ch = channel === 'beta' ? 'beta' : 'stable';
  storage.setItem(UPDATE_CHANNEL_KEY, ch);
  return ch;
}
/** チャンネル → checkAndApplyAppUpdate に渡す {manifestUrl, extraManifestUrls} */
export function manifestUrlsForChannel(channel) {
  return channel === 'beta'
    ? { manifestUrl: BETA_MANIFEST_URL, extraManifestUrls: [DEFAULT_MANIFEST_URL] }
    : { manifestUrl: DEFAULT_MANIFEST_URL, extraManifestUrls: [] };
}

export function versionGt(a, b) {
  const pa = String(a).split('.').map(x => parseInt(x, 10) || 0);
  const pb = String(b).split('.').map(x => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

const hexToBytes = (hex) => {
  if (!/^[0-9a-f]*$/i.test(hex) || hex.length % 2) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};
const bytesToHex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

// --- Ed25519 検証（WebCrypto の Ed25519 対応差を避けるため BigInt で実装。検証のみ・鍵生成なし） ---
const Q = (1n << 255n) - 19n;
const L = (1n << 252n) + 27742317777372353535851937790883648493n;
const mod = (a) => ((a % Q) + Q) % Q;
const modPow = (a, e) => { let r = 1n, b = mod(a); while (e > 0n) { if (e & 1n) r = mod(r * b); b = mod(b * b); e >>= 1n; } return r; };
const inv = (a) => modPow(a, Q - 2n);
const D = mod(-121665n * inv(121666n));
const I = modPow(2n, (Q - 1n) / 4n);
const BY = mod(4n * inv(5n));
function xRecover(y) {
  const xx = mod((y * y - 1n) * inv(D * y * y + 1n));
  let x = modPow(xx, (Q + 3n) / 8n);
  if (mod(x * x - xx) !== 0n) x = mod(x * I);
  if (mod(x * x - xx) !== 0n) return null;
  return x;
}
const BX0 = xRecover(BY);
const BX = (BX0 & 1n) === 0n ? BX0 : Q - BX0; // 基点の x は偶数（符号ビット0）
const B = [BX, BY];
function decodePoint(bytes) {
  if (bytes.length !== 32) return null;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(bytes[i]);
  const sign = Number(y >> 255n);
  y &= (1n << 255n) - 1n;
  if (y >= Q) return null;
  let x = xRecover(y);
  if (x === null) return null;
  if (Number(x & 1n) !== sign) x = Q - x;
  return [x, y];
}
// 拡張座標（X,Y,Z,T）で計算し、逆元は最後の比較でも使わない
const toExt = ([x, y]) => [x, y, 1n, mod(x * y)];
function pointAdd([x1, y1, z1, t1], [x2, y2, z2, t2]) {
  const a = mod((y1 - x1) * (y2 - x2)), b = mod((y1 + x1) * (y2 + x2));
  const c = mod(2n * D * t1 * t2), d = mod(2n * z1 * z2);
  const e = mod(b - a), f = mod(d - c), g = mod(d + c), h = mod(b + a);
  return [mod(e * f), mod(g * h), mod(f * g), mod(e * h)];
}
function pointDouble([x1, y1, z1]) {
  const a = mod(x1 * x1), b = mod(y1 * y1), c = mod(2n * z1 * z1), d = mod(-a);
  const e = mod((x1 + y1) * (x1 + y1) - a - b), g = mod(d + b), f = mod(g - c), h = mod(d - b);
  return [mod(e * f), mod(g * h), mod(f * g), mod(e * h)];
}
function scalarMult(point, e) {
  let r = [0n, 1n, 1n, 0n], p = toExt(point), k = e;
  while (k > 0n) { if (k & 1n) r = pointAdd(r, p); p = pointDouble(p); k >>= 1n; }
  return r;
}
const pointsEqual = (p, q) => mod(p[0] * q[2] - q[0] * p[2]) === 0n && mod(p[1] * q[2] - q[1] * p[2]) === 0n;
const leToBigInt = (bytes) => { let n = 0n; for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]); return n; };

/** Ed25519 署名検証。publicKeyHex: raw 32byte hex、signatureHex: 64byte hex、message: Uint8Array。 */
export async function verifyEd25519(publicKeyHex, signatureHex, message, subtle = globalThis.crypto?.subtle) {
  try {
    const pub = hexToBytes(publicKeyHex || ''), sig = hexToBytes(signatureHex || '');
    if (!pub || pub.length !== 32 || !sig || sig.length !== 64 || !subtle) return false;
    const A = decodePoint(pub), R = decodePoint(sig.slice(0, 32));
    const S = leToBigInt(sig.slice(32));
    if (!A || !R || S >= L) return false;
    const h = new Uint8Array(await subtle.digest('SHA-512', new Uint8Array([...sig.slice(0, 32), ...pub, ...message])));
    const k = leToBigInt(h) % L;
    const left = scalarMult(B, S);
    const right = pointAdd(toExt(R), scalarMult(A, k));
    return pointsEqual(left, right);
  } catch { return false; }
}

/** マニフェスト {version, zip_url, sha256, signature} の形と署名（"version\nsha256"）を検証。 */
export async function verifyManifest(m, keys = UPDATE_PUBLIC_KEYS, subtle) {
  if (!m || !/^\d+(\.\d+)*$/.test(m.version || '') || !/^[0-9a-f]{64}$/.test(m.sha256 || '')) return false;
  let url;
  try { url = new URL(m.zip_url || ''); } catch { return false; }
  if (url.protocol !== 'https:') return false;
  const msg = new TextEncoder().encode(`${m.version}\n${m.sha256}`);
  for (const key of keys) if (await verifyEd25519(key, m.signature || '', msg, subtle)) return true;
  return false;
}

export async function sha256Hex(buf, subtle = globalThis.crypto?.subtle) {
  return bytesToHex(await subtle.digest('SHA-256', buf));
}

export function base64Encode(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// zip 取得先は配布リポジトリのみ（署名検証と二重に絞る）。
const ZIP_URL_PREFIXES = [
  'https://github.com/NoobChanKawaii/MagnetHub/',
  'https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/',
];
export const zipUrlAllowed = (u) => ZIP_URL_PREFIXES.some(x => String(u || '').startsWith(x));

export function base64DecodeToBuffer(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

// 時間切れ付き fetch（無期限に「更新しています…」で止まらないため）。
async function fetchWithTimeout(fetchFn, url, opts, ms) {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), ms) : null;
  try { return await fetchFn(url, { ...opts, ...(ctl ? { signal: ctl.signal } : {}) }); }
  finally { if (timer) clearTimeout(timer); }
}
function withTimeout(p, ms, code) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(updErr(code, '時間切れ')), ms); })]).finally(() => clearTimeout(t));
}
function updErr(code, message) { const e = new Error(code); e.code = code; e.userMessage = message; return e; }

/** 失敗理由（固定文）。Rust は "コード|理由" で返す。理由の文はアプリ同梱の固定文だけなので画面に出してよい。 */
export const UPDATE_REASON_TEXT = {
  network: '更新情報を取得できませんでした（通信を確認してください）',
  signature: '更新情報の署名を確認できませんでした',
  'zip-url': '更新データの取得先が許可されていません',
  sha256: '更新データが署名と一致しませんでした',
  download: '更新データを取得できませんでした（通信を確認してください）',
  timeout: '更新が時間内に終わりませんでした',
  unsupported: 'このOSではアプリ単体更新に未対応です',
  'app-management': 'macOSの「アプリの管理」でMagnetHubが許可されていないため入れ替えできません。システム設定 → プライバシーとセキュリティ → アプリの管理 で MagnetHub をオンにしてから、アプリを開き直してください',
};
const CODE_RE = /^[a-z0-9-]{1,24}$/;
/** invoke の失敗（文字列 "code|理由" 等）→ {reason, message}。想定外の文は出さない。 */
export function describeUpdateError(e) {
  if (e && typeof e === 'object' && typeof e.code === 'string' && CODE_RE.test(e.code)) {
    return { reason: e.code, message: UPDATE_REASON_TEXT[e.code] ?? e.userMessage ?? '更新に失敗しました' };
  }
  if (typeof e === 'string') {
    const m = /^([a-z0-9-]{1,24})\|([^<>\n]{1,200})$/.exec(e);
    if (m) return { reason: m[1], message: m[2] };
    // v31 以前の Rust の固定文（コードなし）
    if (/^[^<>\n]{1,80}$/.test(e) && /[ぁ-んァ-ン一-龥]/.test(e)) return { reason: 'host', message: e };
    return { reason: 'host', message: '更新に失敗しました' };
  }
  const name = e?.name === 'AbortError' ? 'timeout' : e?.name === 'TypeError' ? 'network' : 'error';
  return { reason: name, message: UPDATE_REASON_TEXT[name] ?? '更新に失敗しました' };
}

/**
 * 起動時チェック→適用。戻り値 {status: 'up-to-date'|'applying'|'unsupported'|'error', version?, reason?, message?}
 * 'applying' の後はホストが .app を入れ替え、この MagnetHub の終了を待って新版を開く（この画面は終了する）。
 * 取得はホスト（Rust: download_update_file）を優先し、SHA-256 だけを受け取って署名済みの値と照合する
 * （WebView fetch は GitHub Releases に CORS ヘッダが無く失敗し、大きな base64 を画面⇔ホストで往復させないため）。
 * ホスト取得が無い/失敗した場合は旧方式（download_update_zip → fetch）へ順に落とす。
 */
export async function checkAndApplyAppUpdate({
  fetchFn = globalThis.fetch?.bind(globalThis),
  invoke = globalThis.__TAURI__?.core?.invoke,
  currentVersion = APP_VERSION,
  manifestUrl = DEFAULT_MANIFEST_URL,
  extraManifestUrls = [],
  keys = UPDATE_PUBLIC_KEYS,
  onStatus = () => {},
  timeouts = {},
} = {}) {
  const T = { manifest: 30000, download: 240000, apply: 180000, ...timeouts };
  let foundVersion;
  const fail = (e) => ({ status: 'error', ...describeUpdateError(e), ...(foundVersion ? { version: foundVersion } : {}) });
  try {
    if (typeof fetchFn !== 'function') return { status: 'unsupported' };
    // 主 manifest（＋ベータ時は安定版）を取得・署名検証し、検証が通った中で最も新しい版を使う。
    // 主 manifest が取れない/署名NGでも、追加分が通ればそれで進む（どれも駄目なら主の失敗理由を返す）。
    let m = null, firstFail = null;
    const urls = [manifestUrl, ...extraManifestUrls.filter((u) => u && u !== manifestUrl)];
    for (let i = 0; i < urls.length; i++) {
      let c;
      try { c = await (await fetchWithTimeout(fetchFn, urls[i], { credentials: 'omit', cache: 'no-store' }, T.manifest)).json(); }
      catch (e) { if (i === 0) firstFail = fail(e?.name === 'AbortError' ? updErr('timeout') : updErr('network')); continue; }
      if (!(await verifyManifest(c, keys))) { if (i === 0) firstFail = { status: 'error', reason: 'signature', message: UPDATE_REASON_TEXT.signature }; continue; }
      if (!m || versionGt(c.version, m.version)) m = c;
    }
    if (!m) return firstFail ?? fail(updErr('network'));
    if (!versionGt(m.version, currentVersion)) return { status: 'up-to-date', version: currentVersion };
    if (typeof invoke !== 'function') return { status: 'unsupported', version: m.version };
    if (!zipUrlAllowed(m.zip_url)) return { status: 'error', reason: 'zip-url', message: UPDATE_REASON_TEXT['zip-url'], version: m.version };
    foundVersion = m.version;
    onStatus(m.version);
    // 1) ホスト取得（ファイルのまま。SHA-256 だけ受け取る）。取得の失敗だけ旧方式へ落とし、
    //    入替段階の失敗（アプリの管理・権限など）は旧方式でも同じなので理由をそのまま返す。
    let d = null, hostErr = null;
    try { d = await withTimeout(invoke('download_update_file', { url: m.zip_url }), T.download, 'timeout'); }
    catch (e) { hostErr = e; }
    if (d) {
      if (d.sha256 !== m.sha256) return fail(updErr('sha256'));
      try { await withTimeout(invoke('apply_app_update', { version: m.version, sha256: m.sha256 }), T.apply, 'timeout'); }
      catch (e) { return fail(e); }
      return { status: 'applying', version: m.version };
    }
    // 2) 旧方式: base64（v31 のホスト） → 3) WebView fetch（raw URL なら CORS 可）
    let buf = null;
    try {
      const b64 = await withTimeout(invoke('download_update_zip', { url: m.zip_url }), T.download, 'timeout');
      if (typeof b64 === 'string' && b64.length > 0) buf = base64DecodeToBuffer(b64);
    } catch { /* fetch へ */ }
    if (!buf) {
      try { buf = await (await fetchWithTimeout(fetchFn, m.zip_url, { credentials: 'omit' }, T.download)).arrayBuffer(); }
      catch (e) { return fail(hostErr ?? updErr('download')); }
    }
    if ((await sha256Hex(buf)) !== m.sha256) return fail(updErr('sha256'));
    await withTimeout(invoke('apply_app_update', { zipBase64: base64Encode(buf), version: m.version, sha256: m.sha256 }), T.apply, 'timeout');
    return { status: 'applying', version: m.version };
  } catch (e) {
    return fail(e);
  }
}
