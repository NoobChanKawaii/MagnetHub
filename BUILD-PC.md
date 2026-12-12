# MagnetHub PC版（Tauri / Mac・Windows）起動・ビルド手順

非公式アプリ。個人情報は端末保管が絶対（サーバーに預けない）。読み取り専用。
鍵は macOS Keychain / Windows DPAPI のみに保管し、連絡内容・設定は端末内で
AES-256-GCM 暗号化保存。公開・配布はしない（自分用ビルド）。

> 実機未確認: 開発VMに Rust/WebKitGTK が無く、コンパイル・起動は未検証。
> 以下は Tauri 2 の通常手順。詰まったらエラー文をそのまま共有してください。

## 一発起動（推奨）

zipを解凍し、解凍直下の起動ファイルを実行するだけです。**ターミナル（Mac）／コマンドプロンプト（Windows）を開き、ファイルを画面へドラッグ&ドロップして Enter** を押してください（手順の詳細は下の「起動ファイル（.command / .bat）の実行のしかた」）。
- Mac: `起動-Mac.command`
- Windows: `起動-Windows.bat`

### 起動ファイル（.command / .bat）の実行のしかた
ターミナル（Mac）またはコマンドプロンプト（Windows）を開いてから、ファイルをドラッグ&ドロップして Enter を押します。実行権限が落ちていても動き、エラーが出ても画面に残るので、この方法をおすすめします。
- **Mac**
  1. ターミナルを開く（Spotlight〔⌘+スペース〕で「ターミナル」と入力して Enter。または Launchpad →「その他」→「ターミナル」）。
  2. Finder で `起動-Mac.command` をつかみ、ターミナルの画面へドラッグ&ドロップする（ファイルの場所が入力されます）。
  3. Enter を押す。
  - `permission denied` と出たときは、先に `bash `（bash と半角スペース）を入力してから、同じようにドラッグ&ドロップ→Enter。
- **Windows**
  1. コマンドプロンプトを開く（スタートで「cmd」と入力し「コマンド プロンプト」を開く）。
  2. エクスプローラーで `起動-Windows.bat` をつかみ、コマンドプロンプトの画面へドラッグ&ドロップする。
  3. Enter を押す。
  - 動かないときは、先に `call `（call と半角スペース）を入力してから、同じようにドラッグ&ドロップ→Enter。
- ダブルクリックで開ける環境ならそれでも構いません（Mac は初回だけ右クリック→「開く」が要ることがあります）。

場所の自動判定、前提チェック（Node 18+ / Rust / Xcode CLT）、不足時の案内（RustはMacで自動導入）、初回のみ `npm install`、`sync-www`、`tauri dev` まで一括実行します。エラー時は原因と対処を表示します。

## Macで起動確認（開発モード・手動）

前提: Node.js 18+ / Rust（rustup）/ Xcode Command Line Tools

```sh
xcode-select --install        # 未導入なら
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh   # 未導入なら
cd school-slack-hubot/app
npm install
npm run sync-www              # site UI + src/ を www/ へ同期（デザイン無変更）
npm run tauri dev             # ウィンドウが開けば起動成功
```

確認ポイント:
1. 大自然背景＋Liquid Glass UI が表示される
2. 初回起動で Keychain に `MagnetHub / data-key` が作られる
   （キーチェーンアクセス.appで確認可。鍵の中身は見ない・共有しない）
3. 設定画面末尾の完全削除で、データと Keychain の鍵が両方消える
4. 再起動してもデータが読める（暗号化ストア＋鍵の往復）

## Mac用アプリを作る

```sh
cd school-slack-hubot/app
npm run tauri build           # src-tauri/target/release/bundle/ に .app / .dmg
```

- 署名なしのため初回は右クリック→「開く」で起動（Gatekeeper）。
  自分用ならこれで十分。配布する場合は Apple Developer 署名＋公証が必要（未実施）。
- アイコンは仮置き（1x1 PNG）。正式アイコンに差し替えてから build すること。

## Windows

前提: Node.js 18+ / Rust（MSVC）/ Microsoft C++ Build Tools / WebView2（Win11標準）

```powershell
cd school-slack-hubot\app
npm install
npm run sync-www
npm run tauri dev
npm run tauri build           # NSIS インストーラ生成
```

鍵は DPAPI（CurrentUser）で暗号化し、暗号文だけをアプリデータフォルダに保管。

## セキュリティ上の注意

- 権限は最小（自前コマンド4つのみ。ファイル・シェル・外部送信の権限なし）。
  CSPで外部接続を遮断（connect-src は self と IPC のみ）。
- macOS の鍵保存は `security` CLI の `-w` 引数経由（同一ユーザーのプロセス一覧で
  一瞬見える可能性）。将来 Security.framework 直結への置換を推奨。
- 安全領域が使えないOSでは起動失敗する（平文保存に逃げない）。

## 未実装・未確認

- 実機（Mac/Windows）でのコンパイル・起動・Keychain/DPAPI 往復
- PC定期チェック（pc-timer.js）の Tauri 常駐への結線（現状は起動時チェックのみ）
- 実収集（Slack/Gmail/N Lobby WebView）のPC結線、通知のOS結線
- 正式アイコン、署名・公証、遠隔アップデート配信先・署名鍵

## テスト版の自動更新（ワンボタン起動）
起動ファイル横の `更新先URL.txt` に更新マニフェスト（JSON: version / zip_url / sha256 / signature）のURLを1行書くと、起動ファイルの実行時に自動でチェック→署名（Ed25519、署名対象は「version\nsha256」）とSHA-256を検証→置き換え→起動します。未設定・公開鍵未設定（app/src/update-keys.js）・検証失敗・通信失敗のときは現行版でそのまま起動します。ユーザーデータはフォルダ外保管のため置き換えで消えません。


## ホーム画面／アイコンから開く（v24）
- Mac: `アプリを作る-Mac.command` を一度実行（ターミナルを開いてファイルをドラッグ&ドロップ→Enter。上の「起動ファイルの実行のしかた」）すると `.app` を作り、`~/Applications` とデスクトップに置きます。以後はデスクトップ／Launchpadのアイコンをクリックだけ。Dockへドラッグで固定。署名・公証は未実施のため初回のみ右クリック→「開く」の場合あり。
- Windows: `アプリを作る-Windows.bat` を実行（コマンドプロンプトを開いてファイルをドラッグ&ドロップ→Enter）するとインストーラを作って開きます。インストール後はデスクトップ／スタートメニューのアイコンから。コード署名は未実施。
- Android: APKをインストールするとホーム画面にMagnetHubアイコンが追加されます（出ない場合はアプリ一覧から長押し→ホーム画面に追加）。
- 安全性: `PRIVACY.md`（プライバシーポリシー）、`SAFETY.md`（ハッシュ・署名・ウイルススキャン結果欄）を同梱。スキャン結果と署名は未実施・未設定であることを明記しています。
