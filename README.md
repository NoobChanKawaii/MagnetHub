# MagnetHub

非公式の学校情報ハブ（Slack / Gmail / N Lobby）。個人情報は端末内のみで保管し、外部送信しません。読み取り専用です。

- プライバシー: [PRIVACY.md](PRIVACY.md)
- 安全性確認: [SAFETY.md](SAFETY.md)
- セットアップ: [SETUP-GUIDE.md](SETUP-GUIDE.md)
- 自動更新: 起動時に release/manifest.json を確認し、Ed25519署名とSHA-256が合う場合のみ置き換えます。


注: 背景画像・アイコン等のバイナリは release/MagnetHub-PC.zip.b64 内のzipに含まれます。

## ダウンロード（重要）

[Releases](https://github.com/NoobChanKawaii/MagnetHub/releases) の **MagnetHub-PC.zip** をダウンロードしてください。
GitHubの「Code → Download ZIP」は実行権限が落ちて `アプリを作る-Mac.command` が
`permission denied` になるため、使わないでください。Release版zipは実行権限付きで、
解凍してダブルクリックするだけで開けます（chmod不要）。
