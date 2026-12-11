#!/bin/bash
# MagnetHub PC版 一発起動（Mac）
# ダブルクリックで実行。場所を自動判定し、前提不足を案内してから起動します。
set -u
cd "$(dirname "$0")" || exit 1
ROOT="$(pwd)"

pause_exit() { if [ -t 0 ]; then echo; echo "Enterキーで閉じます。"; read -r _ || true; fi; exit "$1"; }
fail() { echo; echo "[エラー] $1"; echo "[対処] $2"; pause_exit 1;}

echo "MagnetHub PC版を起動します…"
# アプリ化済みでも、先に自動更新を確認する（.app の中身はビルド時点のまま古くなるため。
# 更新があれば .app を作り直してから開く。更新がなければそのまま開く）
BUILT_APP=""
for built in "$HOME/Applications/MagnetHub.app" "$HOME/Desktop/MagnetHub.app" "/Applications/MagnetHub.app"; do
  if [ -d "$built" ] && [ "${MAGNETHUB_DEV:-}" != "1" ]; then BUILT_APP="$built"; break; fi
done

# --- app フォルダ自動判定 ---
APP=""
for cand in "$ROOT/app" "$ROOT/school-slack-hubot/app" "$ROOT/MagnetHub-PC/school-slack-hubot/app" "$HOME/Downloads/school-slack-hubot/app" "$HOME/Downloads/MagnetHub-PC/school-slack-hubot/app"; do
if [ -f "$cand/package.json" ]; then APP="$cand"; break; fi
done
if [ -z "$APP" ]; then
  # フォルダが無くてもアプリ本体があれば開く（更新確認だけできない）
  if [ -n "$BUILT_APP" ]; then open "$BUILT_APP"; exit 0; fi
  fail "appフォルダが見つかりません（場所: $ROOT）。" "zipを解凍し直し、解凍直下の「起動-Mac.command」をダブルクリックしてください。フォルダを移動・改名しないでください。"
fi
echo "場所: $APP"
cd "$APP" || fail "appフォルダに入れません。" "フォルダの権限を確認してください。"

# --- 前提チェック ---
if ! command -v node >/dev/null 2>&1; then
  if [ -n "$BUILT_APP" ]; then open "$BUILT_APP"; exit 0; fi
  fail "Node.js が入っていません。" "https://nodejs.org から LTS版をインストールし、このファイルをもう一度ダブルクリックしてください。"
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
[ "$NODE_MAJOR" -ge 18 ] 2>/dev/null || fail "Node.js が古すぎます（現在 $(node -v 2>/dev/null)）。" "https://nodejs.org から LTS版（18以上）をインストールし直してください。"
command -v npm >/dev/null 2>&1 || fail "npm が見つかりません。" "Node.js LTS版をインストールし直してください。"

# --- テスト版の自動更新（ワンボタン）: 更新先URL.txt 設定時のみ。失敗しても現行版で起動 ---
# ユーザーデータはフォルダ外（WebView保管＋Keychain）なので置き換えで消えません。
UPDATED=""
if [ -f "$APP/tools/self-update.mjs" ] && [ "${MAGNETHUB_NO_UPDATE:-}" != "1" ]; then
UPD_ZIP="$(node "$APP/tools/self-update.mjs" "$ROOT" 2>/dev/null || true)"
if [ -n "$UPD_ZIP" ] && [ -f "$UPD_ZIP" ]; then
echo "新しい版に置き換えます…"
TMPD="$(mktemp -d)"
if unzip -q -o "$UPD_ZIP" -d "$TMPD" && [ -d "$TMPD/MagnetHub-PC" ]; then
if rsync -a --exclude node_modules --exclude target --exclude '更新先URL.txt' "$TMPD/MagnetHub-PC/" "$ROOT/"; then
UPDATED="1"
[ -f "$ROOT/.magnethub-update.version" ] && mv "$ROOT/.magnethub-update.version" "$ROOT/version.txt"
else echo "[警告] 置き換えに失敗。現行版で起動します。"; fi
else echo "[警告] 更新zipの展開に失敗。現行版で起動します。"; fi
rm -rf "$TMPD" "$UPD_ZIP"
fi
fi

# アプリ化済み: 更新が無ければそのまま開く。更新があれば .app を作り直してから開く
if [ -n "$BUILT_APP" ]; then
  if [ -z "$UPDATED" ]; then open "$BUILT_APP"; exit 0; fi
  echo "新しい版でアプリを作り直します（数分かかります）…"
  [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
  if command -v cargo >/dev/null 2>&1 && [ -x node_modules/.bin/tauri ] && npm run sync-www && npm run tauri build -- --bundles app; then
    NEWAPP="src-tauri/target/release/bundle/macos/MagnetHub.app"
    if [ -d "$NEWAPP" ]; then
      mkdir -p "$HOME/Applications"
      rm -rf "$HOME/Applications/MagnetHub.app"
      cp -R "$NEWAPP" "$HOME/Applications/MagnetHub.app"
      echo "更新が完了しました。"
      open "$HOME/Applications/MagnetHub.app"; exit 0
    fi
  fi
  echo "[警告] アプリの作り直しに失敗しました。フォルダの「アプリを作る-Mac.command」を実行してください。"
  open "$BUILT_APP"; exit 0
fi

# Rust（cargo）は ~/.cargo/env 経由で読み込む
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
if ! command -v cargo >/dev/null 2>&1; then
echo "Rust が入っていません。インストールします（数分かかります）…"
if [ "${MAGNETHUB_DRY_RUN:-}" = "1" ]; then fail "Rust未導入（dry-runのため自動導入しません）。" "通常実行では自動でインストールします。"; fi
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y \
|| fail "Rustのインストールに失敗しました。" "ネット接続を確認し、もう一度ダブルクリックしてください。手動: https://rustup.rs"
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
command -v cargo >/dev/null 2>&1 || fail "Rust導入後も cargo が見つかりません。" "ターミナルを開き直して、もう一度ダブルクリックしてください。"
fi

# Xcode Command Line Tools
if ! xcode-select -p >/dev/null 2>&1; then
echo "Xcode Command Line Tools が必要です。インストール画面を開きます…"
xcode-select --install || true
fail "Xcode Command Line Tools のインストール待ちです。" "表示された画面でインストールを完了してから、このファイルをもう一度ダブルクリックしてください。"
fi

if [ "${MAGNETHUB_DRY_RUN:-}" = "1" ]; then echo "前提OK（dry-run: ここで終了） node=$(node -v) cargo=$(cargo --version)"; exit 0; fi

# --- 依存導入（初回のみ）・同期・起動 ---
if [ ! -x node_modules/.bin/tauri ]; then
echo "初回セットアップ中（npm install）…"
npm install || fail "npm install に失敗しました。" "ネット接続を確認し、もう一度ダブルクリックしてください。"
fi
npm run sync-www || fail "sync-www に失敗しました。" "エラー文をそのまま共有してください。"
echo "起動中…（初回はコンパイルで数分かかります。ウィンドウが開くまで待ってください）"
npm run tauri dev || fail "起動に失敗しました。" "上のエラー文をそのまま共有してください。"
