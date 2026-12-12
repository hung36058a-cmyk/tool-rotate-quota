@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ====================================================
echo   Dang khoi dong Tool Rotate Quota (Mini Widget ben phai)...
echo   Dashboard: http://127.0.0.1:8787
echo ====================================================
start "" /b node src/server.mjs
timeout /t 1 /nobreak >nul
powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0src\widget-window.ps1" -Action open -Url "http://127.0.0.1:8787/?mini=1" -ProfileDir "%~dp0data\edge-widget"
echo Mini Widget da duoc mo va ghim sat mep PHAI man hinh!
pause
