// テスト版ワンボタン起動用の自動更新チェック（起動-Mac.command / 起動-Windows.bat から呼ばれる）。
// 方針（updater.js と同じ安全側）:
// - 更新先URL（起動ファイル横の「更新先URL.txt」1行目）が未設定なら何もしない。
// - 信頼する公開鍵（src/update-keys.js）が空の間は取得も適用もしない。
// - マニフェスト {version, zip_url, sha256, signature} の Ed25519 署名
//   （署名対象は "version\nsha256"）と zip の SHA-256 が両方合った時だけ zip を置く。
// - 失敗はすべて「更新なし」として現行版で起動を続ける（止まらない）。
// - ユーザーデータはフォルダ外（WebView保管領域＋OS鍵保管）なので置き換えで消えない。
// 出力: 更新zipのパス1行、または空行。ログは stderr。
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { join } from 'node:path';
import { UPDATE_PUBLIC_KEYS, DEFAULT_MANIFEST_URL } from '../src/update-keys.js';

const root = process.argv[2] || '.';
const log = (...a) => console.error('[更新]', ...a);
const done = (p = '') => { console.log(p); process.exit(0); };

function allowed(u) {
  try { const x = new URL(u); return x.protocol === 'https:' || (x.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(x.hostname)); }
  catch { return false; }
}
export function versionGt(a, b) {
  const pa = String(a).split('.').map(x => parseInt(x, 10) || 0), pb = String(b).split('.').map(x => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}
export function verifyManifest(m, keys = UPDATE_PUBLIC_KEYS) {
  if (!m || !/^\d+(\.\d+)*$/.test(m.version || '') || !/^[0-9a-f]{64}$/.test(m.sha256 || '') || !allowed(m.zip_url || '')) return false;
  const sig = /^[0-9a-f]{128}$/i.test(m.signature || '') ? Buffer.from(m.signature, 'hex')
    : (() => { try { const b = Buffer.from(m.signature || '', 'base64'); return b.length === 64 ? b : null; } catch { return null; } })();
  if (!sig) return false;
  const msg = Buffer.from(`${m.version}\n${m.sha256}`);
  return keys.some(hex => {
    if (!/^[0-9a-f]{64}$/i.test(hex)) return false;
    try {
      // raw 32byte 公開鍵を SPKI DER に包む
      const der = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(hex, 'hex')]);
      return verify(null, msg, createPublicKey({ key: der, format: 'der', type: 'spki' }), sig);
    } catch { return false; }
  });
}

async function main() {
  const cfgPath = join(root, '更新先URL.txt');
  const url = (existsSync(cfgPath) ? readFileSync(cfgPath, 'utf8').split(/\r?\n/).map(s => s.trim()).find(s => s && !s.startsWith('#')) : '') || DEFAULT_MANIFEST_URL;
  if (!url) { log('更新先未設定のためスキップ'); return done(); }
  if (!UPDATE_PUBLIC_KEYS.length) { log('公開鍵未設定のため自動更新しません（安全側）'); return done(); }
  if (!allowed(url)) { log('更新先URLが https でないためスキップ'); return done(); }
  const cur = existsSync(join(root, 'version.txt')) ? readFileSync(join(root, 'version.txt'), 'utf8').trim() : '0';
  const m = await (await fetch(url, { signal: AbortSignal.timeout(10000) })).json();
  if (!verifyManifest(m)) { log('署名検証に失敗したため更新しません'); return done(); }
  if (!versionGt(m.version, cur)) { log(`最新版です（${cur}）`); return done(); }
  log(`新しい版 ${m.version} を取得します…`);
  let buf = Buffer.from(await (await fetch(m.zip_url, { signal: AbortSignal.timeout(120000) })).arrayBuffer());
  if (m.zip_url.endsWith('.b64')) buf = Buffer.from(buf.toString('utf8').replace(/\s/g, ''), 'base64');
  if (createHash('sha256').update(buf).digest('hex') !== m.sha256) { log('SHA-256不一致のため更新しません'); return done(); }
  const out = join(root, '.magnethub-update.zip');
  writeFileSync(out, buf);
  writeFileSync(join(root, '.magnethub-update.version'), m.version);
  done(out);
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { log('更新チェック失敗（現行版で起動）:', e.message); done(); });
