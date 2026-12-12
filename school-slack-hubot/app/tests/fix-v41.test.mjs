// 正式版1（内部41）: 表示版の振り直しと、既存版（安定v34/ベータv40）からの更新到達
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION, DISPLAY_VERSION, displayVersion } from '../src/update-keys.js';
import { versionGt } from '../src/app-updater.js';

test('版: 正式版1（内部41）一式', () => {
  assert.ok(Number(APP_VERSION) >= 41);
  assert.equal(DISPLAY_VERSION, String(Number(APP_VERSION) - 40));
  assert.equal(displayVersion('41'), '1');
  assert.equal(displayVersion('42'), '2');
  assert.equal(displayVersion('40'), '40'); // 振り直し前はそのまま
  assert.equal(readFileSync(new URL('../../version.txt', import.meta.url), 'utf8').trim(), APP_VERSION);
  assert.equal(JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8')).version, APP_VERSION + '.0.0');
  assert.match(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts.test, /tests\/fix-v41\.test\.mjs/);
});

test('既存アプリが正式版を受け取れる（内部番号は単調増加）', () => {
  assert.ok(versionGt(APP_VERSION, '34')); // 安定版利用者
  assert.ok(versionGt(APP_VERSION, '40')); // ベータ利用者
});
