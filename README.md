# MagnetHub

非公式の学校情報ハブ（Slack / Gmail / N Lobby）、正式版 v5（Mac／Android）。個人情報は端末内のみで保管し、外部送信しません。読み取り専用です。コンシェルジュも端末内のみで処理します（ローカル絶対、外部AI・Gemini接続なし）。

- 紹介ページ: https://noobchankawaii.github.io/MagnetHub/
- 仕様書: https://noobchankawaii.github.io/MagnetHub/spec.html

- プライバシー: [PRIVACY.md](PRIVACY.md)
- 安全性確認: [SAFETY.md](SAFETY.md)
- セットアップ: [SETUP-GUIDE.md](SETUP-GUIDE.md)
- 自動更新: 起動時に release/manifest.json を確認し、Ed25519署名とSHA-256が合う場合のみ置き換えます。


注: 背景画像・アイコン等のバイナリは release/MagnetHub-PC.zip.b64 内のzipに含まれます。

## ダウンロード（重要）

**Mac**: [Releases](https://github.com/NoobChanKawaii/MagnetHub/releases) の **MagnetHub.app.zip** を
解凍し、MagnetHub.app を「アプリケーション」フォルダへ入れて開くだけです。
以後の更新はアプリ単体で自動（起動時に確認→入替→再起動）。コマンド実行・再ダウンロードは不要です。

**Windows / ソースから**: Releases の **MagnetHub-PC.zip** を使ってください。
GitHubの「Code → Download ZIP」は実行権限が落ちて `permission denied` になるため使わないでください。

解凍したら、**コマンドプロンプト（Windows）／ターミナル（Mac）を開き、`起動-Windows.bat`（Mac は `起動-Mac.command`）を画面へドラッグ&ドロップして Enter** を押します。
動かないときは先に `call `（Mac は `bash `）と半角スペースを入力してから、ドラッグ&ドロップ→Enter。詳しくは [BUILD-PC.md](BUILD-PC.md)。
