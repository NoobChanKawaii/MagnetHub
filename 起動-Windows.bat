@echo off
chcp 65001 >nul
rem MagnetHub PC版 一発起動（Windows）ダブルクリックで実行
setlocal
cd /d "%~dp0"
echo MagnetHub PC版を起動します…

rem --- app フォルダ自動判定 ---
set "APP="
for %%D in ("%~dp0app" "%~dp0school-slack-hubot\app" "%USERPROFILE%\Downloads\school-slack-hubot\app" "%USERPROFILE%\Downloads\MagnetHub-PC\school-slack-hubot\app") do (
if not defined APP if exist "%%~D\package.json" set "APP=%%~D"
)
if not defined APP (
echo appフォルダが見つかりません。
echo zipを解凍し直し、解凍直下の「起動-Windows.bat」をダブルクリックしてください。フォルダを移動・改名しないでください。
pause & exit /b 1
)
echo 場所: %APP%
cd /d "%APP%"

rem --- 前提チェック ---
where node >nul 2>nul || (
echo Node.js が入っていません。
echo https://nodejs.org から LTS版をインストールし、このファイルをもう一度ダブルクリックしてください。
pause & exit /b 1
)
rem --- テスト版の自動更新（ワンボタン）: 更新先URL.txt 設定時のみ。失敗しても現行版で起動 ---
rem ユーザーデータはフォルダ外（WebView保管＋DPAPI）なので置き換えで消えません。
if exist "%APP%\tools\self-update.mjs" if not "%MAGNETHUB_NO_UPDATE%"=="1" (
for /f "usebackq delims=" %%Z in (`node "%APP%\tools\self-update.mjs" "%~dp0" 2^>nul`) do set "UPD_ZIP=%%Z"
)
if defined UPD_ZIP if exist "%UPD_ZIP%" (
echo 新しい版に置き換えます…
powershell -NoProfile -Command "Expand-Archive -Force '%UPD_ZIP%' '%TEMP%\magnethub-update'" && robocopy "%TEMP%\magnethub-update\MagnetHub-PC" "%~dp0" /E /XD node_modules target /XF 更新先URL.txt >nul
if exist "%~dp0.magnethub-update.version" move /y "%~dp0.magnethub-update.version" "%~dp0version.txt" >nul
del "%UPD_ZIP%" 2>nul
)
where cargo >nul 2>nul || (
if exist "%USERPROFILE%\.cargo\bin\cargo.exe" set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
)
where cargo >nul 2>nul || (
echo Rust が入っていません。
echo https://rustup.rs から rustup-init.exe を実行してインストールし、このファイルをもう一度ダブルクリックしてください。Microsoft C++ Build Tools も必要です。
pause & exit /b 1
)

if "%MAGNETHUB_DRY_RUN%"=="1" ( echo 前提OK（dry-run: ここで終了） & exit /b 0)

if not exist node_modules (
echo 初回セットアップ中（npm install）…
call npm install || ( echo npm install に失敗しました。ネット接続を確認してください。 & pause & exit /b 1)
)
call npm run sync-www || ( echo sync-www に失敗しました。エラー文をそのまま共有してください。 & pause & exit /b 1)
echo 起動中…（初回はコンパイルで数分かかります）
call npm run tauri dev || ( echo 起動に失敗しました。上のエラー文をそのまま共有してください。 & pause & exit /b 1)
endlocal
