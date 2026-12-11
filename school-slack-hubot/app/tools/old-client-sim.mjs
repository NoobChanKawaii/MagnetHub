#!/usr/bin/env node
// 旧版アプリ（v29/v30/v31）の「画面側の自動更新コード」を、配布された実物のまま動かして
// 今のマニフェストと zip で「取得→署名検証→ハッシュ検証→ホストへの入替依頼」まで届くかを確かめる。
// 旧版のコード（tests/fixtures/old-clients/vNN/ = 公開リポジトリの当時のコミットから取り出したもの）は変えられないので、
// 新しい配布物の側が旧版の経路（CSP の connect-src、WebView fetch の CORS、zip の形）に合わせる必要がある。
//
//  node tools/old-client-sim.mjs --live            公開中のマニフェスト・zip で v29/v30/v31 を試す
//  node tools/old-client-sim.mjs --manifest m.json --zip a.zip   手元の候補で試す（公開前の確認）
//
// WebView の fetch を再現: ①CSP connect-src に無いホストは拒否 ②転送の各段で Access-Control-Allow-Origin が
// 無ければ TypeError（WKWebView は tauri://localhost 起点なので常にクロスオリジン）。
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
export const OLD_CLIENTS = ['v29', 'v30', 'v31'];
const FIXTURES = join(HERE, '../tests/fixtures/old-clients');

export function cspAllows(csp, url) {
  const m = /connect-src([^;]*)/.exec(csp || '');
  if (!m) return false;
  const u = new URL(url);
  return m[1].trim().split(/\s+/).some((src) => {
    if (src === "'self'" || src === 'ipc:') return false;
    const s = new URL(src.replace('*.', 'wildcard.'));
    if (s.protocol !== u.protocol) return false;
    return src.includes('*.') ? u.hostname.endsWith(s.hostname.replace(/^wildcard/, '')) : u.hostname === s.hostname;
  });
}

/**
 * WebView 相当の fetch を作る。transport(url) → {status, headers:{lower-case}, location?, body:Buffer}
 * （実ネットワークでも、テスト用の作り物でもよい）。
 */
export function webviewFetch(csp, transport) {
  return async (url, opts = {}) => {
    let cur = url;
    for (let hop = 0; hop < 6; hop++) {
      if (!cspAllows(csp, cur)) throw new TypeError('Refused to connect (CSP connect-src)');
      const r = await transport(cur, opts);
      if (r.headers['access-control-allow-origin'] !== '*') throw new TypeError('Load failed (CORS)');
      if (r.status >= 300 && r.status < 400 && r.location) { cur = new URL(r.location, cur).href; continue; }
      const body = r.body ?? Buffer.alloc(0);
      return {
        ok: r.status >= 200 && r.status < 300, status: r.status,
        json: async () => JSON.parse(body.toString('utf8')),
        arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
      };
    }
    throw new TypeError('too many redirects');
  };
}

/** 実ネットワークの transport（転送は1段ずつ見る＝ブラウザと同じく各段の CORS を確認） */
export async function liveTransport(url) {
  const res = await fetch(url, { redirect: 'manual', headers: { Origin: 'tauri://localhost' } });
  const headers = Object.fromEntries([...res.headers].map(([k, v]) => [k.toLowerCase(), v]));
  const body = res.status >= 300 && res.status < 400 ? Buffer.alloc(0) : Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers, location: res.headers.get('location'), body };
}

/** zip の中身が旧版 Rust（apply_app_update）の前提を満たすか: MagnetHub.app/Contents/MacOS/magnethub と版数 */
export function inspectAppZip(buf, version) {
  const dir = mkdtempSync(join(tmpdir(), 'mh-zip-'));
  try {
    const f = join(dir, 'a.zip');
    writeFileSync(f, buf);
    const list = execFileSync('unzip', ['-Z1', f], { encoding: 'utf8' }).split('\n');
    const hasExe = list.includes('MagnetHub.app/Contents/MacOS/magnethub');
    let plistVersion = null;
    if (list.includes('MagnetHub.app/Contents/Info.plist')) {
      const plist = execFileSync('unzip', ['-p', f, 'MagnetHub.app/Contents/Info.plist'], { encoding: 'utf8' });
      plistVersion = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]*)<\/string>/.exec(plist)?.[1] ?? null;
    }
    const rootOnly = list.filter(Boolean).every((p) => p.startsWith('MagnetHub.app/'));
    return { hasExe, plistVersion, rootOnly, versionMatches: plistVersion != null && plistVersion.split('.')[0] === String(version).split('.')[0] };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** 旧版1つ分を動かす。戻り値 {client, status, reason, applied?:{sha256, zip}} */
export async function simulateOldClient(client, { manifestUrl, transport, hostDownload = false }) {
  const src = join(FIXTURES, client);
  const dir = mkdtempSync(join(tmpdir(), `mh-old-${client}-`));
  try {
    cpSync(src, dir, { recursive: true });
    // 旧版のコードは一切書き換えない（取得先 URL は呼び出し引数で渡す）
    const mod = await import(pathToFileURL(join(dir, 'app-updater.js')).href + `?t=${Date.now()}`);
    const csp = readFileSync(join(src, 'csp.txt'), 'utf8');
    const fetchFn = webviewFetch(csp, transport);
    let applied = null;
    const invoke = async (cmd, args) => {
      if (cmd === 'download_update_zip') {
        // v31 のホスト（curl）。CORS は関係なく、転送も追う
        if (!hostDownload) throw 'command download_update_zip not found';
        let cur = args.url;
        for (let i = 0; i < 6; i++) { const r = await transport(cur); if (r.location) { cur = new URL(r.location, cur).href; continue; } return r.body.toString('base64'); }
        throw '更新データの取得に失敗しました';
      }
      if (cmd === 'apply_app_update') {
        const zip = Buffer.from(args.zipBase64, 'base64');
        applied = { version: args.version, sha256: createHash('sha256').update(zip).digest('hex'), zip };
        return undefined;
      }
      throw `command ${cmd} not found`;
    };
    const r = await mod.checkAndApplyAppUpdate({ fetchFn, invoke, manifestUrl });
    return { client, ...r, applied };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

async function main() {
  const args = process.argv.slice(2);
  const live = args.includes('--live');
  const mi = args.indexOf('--manifest'), zi = args.indexOf('--zip');
  const MANIFEST_URL = 'https://raw.githubusercontent.com/NoobChanKawaii/MagnetHub/main/release/manifest.json';
  let transport, manifest;
  if (live) {
    transport = liveTransport;
    manifest = JSON.parse((await liveTransport(MANIFEST_URL)).body.toString('utf8'));
  } else if (mi >= 0 && zi >= 0) {
    manifest = JSON.parse(readFileSync(args[mi + 1], 'utf8'));
    const zip = readFileSync(args[zi + 1]);
    // 公開後と同じ応答（raw.githubusercontent.com は ACAO:* を返す。Releases の転送先は返さない）
    transport = async (url) => {
      const h = { 'access-control-allow-origin': '*' };
      if (url === MANIFEST_URL) return { status: 200, headers: h, body: Buffer.from(JSON.stringify(manifest)) };
      if (url === manifest.zip_url && url.startsWith('https://raw.githubusercontent.com/')) return { status: 200, headers: h, body: zip };
      if (url === manifest.zip_url) return { status: 302, headers: {}, location: 'https://objects.githubusercontent.com/x' };
      return { status: 404, headers: h, body: Buffer.from('404') };
    };
  } else {
    console.error('使い方: --live か --manifest <file> --zip <file>');
    process.exit(2);
  }
  console.log(`manifest v${manifest.version} zip_url=${manifest.zip_url}`);
  let bad = 0;
  for (const c of OLD_CLIENTS) {
    for (const hostDownload of c === 'v31' ? [true, false] : [false]) {
      const r = await simulateOldClient(c, { manifestUrl: MANIFEST_URL, transport, hostDownload });
      let line = `${c}${c === 'v31' ? (hostDownload ? '(host curl)' : '(fetch only)') : ''}: ${r.status}${r.reason ? ' reason=' + r.reason : ''}`;
      const current = Number(c.slice(1));
      const expectUpdate = Number(manifest.version) > current;
      if (r.applied) {
        const z = inspectAppZip(r.applied.zip, manifest.version);
        line += ` → apply_app_update(version=${r.applied.version}, sha256一致=${r.applied.sha256 === manifest.sha256}, 実行ファイル=${z.hasExe}, Info.plist版=${z.plistVersion})`;
        if (r.applied.sha256 !== manifest.sha256 || !z.hasExe || !z.rootOnly || !z.versionMatches) bad++;
      } else if (expectUpdate) bad++;
      console.log(line);
    }
  }
  console.log(bad ? `NG: ${bad} 件の旧版が新版に届きません` : 'OK: すべての旧版が新版の入替依頼まで届きます');
  process.exit(bad ? 1 : 0);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
