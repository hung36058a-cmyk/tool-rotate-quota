@echo off
if not exist "%LOCALAPPDATA%\ClaudeQuotaWatch\QuotaWatch.exe" goto install
start "" "%LOCALAPPDATA%\ClaudeQuotaWatch\QuotaWatch.exe"
exit /b
:install
call "%~dp0Cai-QuotaWatch.cmd"
