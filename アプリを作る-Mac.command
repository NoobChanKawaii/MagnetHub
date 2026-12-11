#!/bin/bash
# MagnetHub を Macアプリ(.app)にして、アプリケーションフォルダとデスクトップに置きます。
# 以後は Launchpad / Dock / デスクトップのアイコンをクリックするだけ（コマンド不要）。
set -u
cd "$(dirname "$0")" || exit 1
ROOT="$(pwd)"
APP=""
for cand in "$ROOT/app" "$ROOT/school-slack-hubot/app" "$HOME/Downloads/MagnetHub-PC/school-slack-hubot/app"; do
  [ -f "$cand/package.json" ] && APP="$cand" && break
done
[ -n "$APP" ] || { echo "appフォルダが見つかりません。zipを解凍し直してください。"; read -r _; exit 1; }
cd "$APP" || exit 1
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
command -v node >/dev/null || { echo "Node.js が必要です: https://nodejs.org"; read -r _; exit 1; }
command -v cargo >/dev/null || { echo "Rustをインストールします…"; curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y; . "$HOME/.cargo/env"; }
xcode-select -p >/dev/null 2>&1 || { xcode-select --install; echo "Xcode Command Line Tools の完了後にもう一度ダブルクリックしてください。"; read -r _; exit 1; }
[ -x node_modules/.bin/tauri ] || npm install || { echo "npm install 失敗"; read -r _; exit 1; }
npm run sync-www || { echo "sync-www 失敗"; read -r _; exit 1; }
echo "アプリを作っています（初回は数分）…"
npm run tauri build -- --bundles app || { echo "ビルド失敗。上のエラーを共有してください。"; read -r _; exit 1; }
BUILT="src-tauri/target/release/bundle/macos/MagnetHub.app"
[ -d "$BUILT" ] || { echo ".app が見つかりません: $BUILT"; read -r _; exit 1; }
mkdir -p "$HOME/Applications"
rm -rf "$HOME/Applications/MagnetHub.app"
cp -R "$BUILT" "$HOME/Applications/MagnetHub.app"
# デスクトップにエイリアス（ホーム画面代わり）。失敗しても本体は使える
osascript -e "tell application \"Finder\" to make alias file to POSIX file \"$HOME/Applications/MagnetHub.app\" at POSIX file \"$HOME/Desktop\"" >/dev/null 2>&1 || cp -R "$BUILT" "$HOME/Desktop/MagnetHub.app" 2>/dev/null || true
echo "できました。デスクトップ／Launchpadの MagnetHub アイコンから開けます。Dockにドラッグすれば固定できます。"
echo "初回だけ右クリック→「開く」が必要な場合があります（署名・公証は未実施）。"
open "$HOME/Applications/MagnetHub.app" || true
