@echo off
chcp 65001 >nul
rem MagnetHub を Windowsアプリにしてデスクトップにショートカットを置きます。以後はアイコンをクリックだけ。
setlocal
cd /d "%~dp0"
set "APP="
for %%D in ("%~dp0app" "%~dp0school-slack-hubot\app") do if not defined APP if exist "%%~D\package.json" set "APP=%%~D"
if not defined APP ( echo appフォルダが見つかりません。 & pause & exit /b 1 )
cd /d "%APP%"
where node >nul 2>nul || ( echo Node.js が必要です: https://nodejs.org & pause & exit /b 1 )
where cargo >nul 2>nul || if exist "%USERPROFILE%\.cargo\bin\cargo.exe" set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
where cargo >nul 2>nul || ( echo Rust が必要です: https://rustup.rs & pause & exit /b 1 )
if not exist node_modules call npm install || ( echo npm install 失敗 & pause & exit /b 1 )
call npm run sync-www || ( echo sync-www 失敗 & pause & exit /b 1 )
echo アプリを作っています（初回は数分）…
call npm run tauri build -- --bundles nsis || ( echo ビルド失敗。上のエラーを共有してください。 & pause & exit /b 1 )
for /r "src-tauri\target\release\bundle" %%F in (*setup*.exe) do set "SETUP=%%F"
if defined SETUP ( echo インストーラを開きます: %SETUP% & start "" "%SETUP%" ) else ( echo インストーラが見つかりません。 & pause )
echo インストール後はデスクトップ／スタートメニューの MagnetHub アイコンから開けます（コード署名は未実施）。
pause
endlocal
