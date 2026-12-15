@echo off
setlocal
set "ANTHROPIC_BASE_URL=http://127.0.0.1:8787"
set "ANTHROPIC_AUTH_TOKEN=quota-router-local-only"
set "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1"
node "%~dp0tools\check-gateway.mjs"
if errorlevel 1 (
  echo Gateway unavailable. Claude Code was not started.
  pause
  exit /b 1
)
claude --settings "%~dp0Claude-Code-Gateway.json" %*
exit /b %errorlevel%