@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Update.ps1"
if errorlevel 1 (
  echo Cap nhat that bai.
  pause
  exit /b 1
)
