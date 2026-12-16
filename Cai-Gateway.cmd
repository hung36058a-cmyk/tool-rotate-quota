@echo off
setlocal
powershell.exe -NoProfile -File "%~dp0tools\Start-Gateway.ps1"
if errorlevel 1 (
  echo Unable to restart the router. Wait for current requests to finish and retry.
  pause
  exit /b 1
)
call "%~dp0Bat-Gateway-CLI.cmd"