@echo off
powershell.exe -NoProfile -Command "Remove-Item (Join-Path ([Environment]::GetFolderPath('Startup')) 'AI Router Companion.lnk') -ErrorAction SilentlyContinue"
echo Startup removed. Right-click companion tray icon and choose Exit.
pause
