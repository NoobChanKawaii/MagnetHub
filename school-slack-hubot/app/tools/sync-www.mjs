#!/usr/bin/env node
// site/static/ をアプリ用 www/ に同期し、絶対パスを相対パス化する（デザイン資産はそのまま）。
import { cpSync, existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '../../site/static'), dst = join(here, '../www');
if (existsSync(src)) {
  cpSync(src, dst, { recursive: true });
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
