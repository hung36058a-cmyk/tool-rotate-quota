@echo off
if not exist "%~dp0..\..\data\QuotaWatch.exe" goto install
start "" "%~dp0..\..\data\QuotaWatch.exe" show
exit /b
:install
call "%~dp0Cai-QuotaWatch.cmd"
