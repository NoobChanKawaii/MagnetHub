# MagnetHub Android版（Capacitor）

PC版（Tauri）と同じ画面・同じ端末内処理（`src/`）・同じ収集スクリプト（`src-tauri/src/collect.js`）を使う Android 版。
配布・公開はしていない（ブランチ上の実装のみ）。

## しくみ

| 仕様 | Android での実装 |
| --- | --- |
| ログイン一度で Slack・Gmail・N Lobby | 初回ログイン画面の「ログイン」→ アプリ内の公式ログイン画面を Google → Slack → N Lobby の順に自動で案内（`CollectPlugin.openLogin`）。各段階が終わるとその場で収集 |
| 自動収集 | 見えない WebView で公式サイトを開き、PC版と同じ `collect.js` で抽出（`CollectPlugin.fetch`）。起動時・復帰時・アプリ表示中は30秒ごとの心拍で定期チェック（Android は最短15分） |
| 読み取り専用 | `collect.js` は画面を読むだけ。送信・既読化などの操作はしない |
| 個人情報は端末内のみ | データ鍵は Android Keystore（AES-GCM）で包んで保存（`KeyVaultPlugin`）。バックアップ・端末移行の対象外、平文通信禁止、ログ出力なし |
| コンシェルジュはローカル絶対 | アプリ本体の WebView は、端末内の画面・背景の自然映像（assets.mixkit.co）・更新の配布元（本リポジトリ）以外への通信を遮断（`NetworkPolicy` / `GuardedWebViewClient`） |
| ログイン維持 | 公式サイトの Cookie は WebView の端末内領域に保存し、ログイン・収集・中断のたびに確定保存。ログアウト／完全削除時のみ消す |
| 自動更新 | 起動時に Android 用 manifest を確認し、Ed25519 署名＋SHA-256 が合った画面一式（www）だけを入れ替え（`UpdaterPlugin` / `src/android-updater.js`）。新版で2回続けて起動できなければ同梱版へ自動で戻す |

## 自動更新の配布物（公開は所有者が行う）

- manifest: `release/android/manifest.json`（ベータは `release/beta/android/manifest.json`）
- 形式: `{"version":"44","zip_url":"https://github.com/NoobChanKawaii/MagnetHub/releases/download/...","sha256":"<zipのSHA-256>","signature":"<Ed25519署名>"}`
- 署名対象: `"android\n" + version + "\n" + sha256`（PC版 manifest の署名を流用できないよう区別）。鍵は `src/update-keys.js` の公開鍵に対応する秘密鍵
- zip の中身: `www/` 直下と同じ構成（`index.html`, `app.js`, `src/boot-web.js` 必須）
- manifest が無い（404）間は「最新」として扱い、何も表示しない

APK 本体（ネイティブ部分）の更新は Android の仕組み上、利用者の確認なしにはできないため対象外。

## ビルド

```
npm ci
npm run sync-www
npx cap sync android
cd android && ./gradlew assembleDebug testDebugUnitTest
```

Android SDK（API 34）と JDK 17 以上が必要。minSdk は 23（Android 6.0）。Keystore の鍵生成 API が 23 からのため。

## 既知の制約

- アプリを閉じている間は収集しない（WorkManager は「次に開いた時にすぐ確認する」印を付けるだけ）
- Google が埋め込み WebView でのログインを拒む場合がある（PC版と同じくデスクトップ Chrome の UA を名乗って回避を試みる）
- 公式サイトの画面構成が変わると `collect.js` の更新が必要（PC版と共通）
