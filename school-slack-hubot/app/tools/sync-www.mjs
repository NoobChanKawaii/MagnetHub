#!/usr/bin/env node
// site/static/ をアプリ用 www/ に同期し、絶対パスを相対パス化する（デザイン資産はそのまま）。
import { cpSync, existsSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '../../site/static'), dst = join(here, '../www');
if (existsSync(src)) {
  cpSync(src, dst, { recursive: true });
  // 削除した画面・カタログ（ミニゲーム・長尺背景等）が www に残って復活しないよう、元に無いファイルは消す
  const keep = new Set(readdirSync(src));
  for (const f of readdirSync(dst)) if (!keep.has(f) && f !== 'src') rmSync(join(dst, f), { recursive: true, force: true });
} else if (!existsSync(join(dst, 'index.html'))) {
  throw new Error('site/static も既存の www/index.html もありません');
} else {
  // app/ だけをリポジトリ／zipにした場合（GitHub Actions等）は同梱済み www/ を使う。
  console.log('site/static がないため同梱済み www/ を使用します');
}
for (const f of readdirSync(dst)) {
  if (!/\.(html|css|js)$/.test(f)) continue;
  const p = join(dst, f);
  writeFileSync(p, readFileSync(p, 'utf8').replace(/"\/(?=[A-Za-z])/g, '"./').replace(/'\/(?=[A-Za-z])/g, "'./").replaceAll('url(/', 'url(./'));
}
// 背景画像（バイナリ）は公開リポジトリへの同期で落ちるため、テキスト（www-images.json: base64＋SHA-256）から復元する。
// これが無いと CI でビルドした .app に画像が入らない（v31 の配布物で実際に欠落）。
{
  const imgJson = join(here, '../www-images.json');
  if (existsSync(imgJson)) {
    const { createHash } = await import('node:crypto');
    for (const [name, { sha256, base64 }] of Object.entries(JSON.parse(readFileSync(imgJson, 'utf8')))) {
      if (!/^nature-\d+\.jpg$/.test(name)) throw new Error('www-images.json に想定外の名前: ' + name);
      const p = join(dst, name);
      if (existsSync(p)) continue;
      const buf = Buffer.from(base64, 'base64');
      if (createHash('sha256').update(buf).digest('hex') !== sha256) throw new Error('www-images.json の画像が壊れています: ' + name);
      writeFileSync(p, buf);
    }
  }
}
// 端末内処理（src/）を同梱し、app.js の前に初期化（鍵→暗号化ストア→local-api）を挟む。見た目は変えない。
cpSync(join(here, '../src'), join(dst, 'src'), { recursive: true });
const indexPath = join(dst, 'index.html');
const html = readFileSync(indexPath, 'utf8');
const BOOT = '<script type="module" src="./src/boot-web.js"></script>';
if (!html.includes(BOOT)) {
  if (!html.includes('<script src="./app.js"></script>')) throw new Error('index.html に app.js の script がありません');
  writeFileSync(indexPath, html.replace('<script src="./app.js"></script>', BOOT));
}
console.log('synced www/', readdirSync(dst).length, 'files');
