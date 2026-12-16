@echo off
setlocal
node "%~dp0tools\check-gateway.mjs" && node "%~dp0tools\add-cli-gateway.mjs"
if errorlevel 1 (
  echo Setup stopped. Use Claude-Code-Gateway.cmd instead.
  pause
  exit /b 1
)
echo Gateway ready. Open a new Claude Code session.
pause