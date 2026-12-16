@echo off
setlocal
set "desktop=%LOCALAPPDATA%\Microsoft\WindowsApps\claude-desktop.exe"
if not exist "%desktop%" (
  echo Claude Desktop app alias not found. Check Windows App execution aliases.
  exit /b 1
)
node "%~dp0tools\check-gateway.mjs" --desktop
if errorlevel 1 (
  echo Gateway unavailable. Claude Desktop was not started.
  exit /b 1
)
if /i "%~1"=="--check" exit /b 0
start "" "%desktop%"
exit /b %errorlevel%
