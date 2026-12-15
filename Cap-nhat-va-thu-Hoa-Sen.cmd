@echo off
setlocal
cd /d "%~dp0" || goto wrongfolder
if not exist "tools\QuotaWatch\Update.ps1" goto wrongfolder
if not exist "test\hoa-sen.mjs" goto wrongfolder
if not exist "data" mkdir "data"
set "QR_UPDATE_LOG=%CD%\data\hoa-sen-update.log"
>"%QR_UPDATE_LOG%" echo start
echo [1/2] Cap nhat QuotaWatch va router. Giu nguyen cau hinh.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "tools\QuotaWatch\Update.ps1" -LogStages
if errorlevel 1 goto updatefailed
>>"%QR_UPDATE_LOG%" echo installed
echo [2/2] Thu mot luot voi Antigravity CLI...
node.exe "test\hoa-sen.mjs" --live
if errorlevel 1 goto testfailed
>>"%QR_UPDATE_LOG%" echo recall-ok
echo OK - Antigravity nho Hoa Sen. Da giu nguyen nguon dang ghim.
pause
exit /b 0
:wrongfolder
echo Khong tim thay thu muc du an. Mo file nay ngay trong thu muc tool-rotate-quota.
pause
exit /b 1
:updatefailed
>>"%QR_UPDATE_LOG%" echo install-failed
echo Cap nhat that bai. Chua gui lenh thu.
pause
exit /b 1
:testfailed
>>"%QR_UPDATE_LOG%" echo recall-failed
echo Da cap nhat. Bai thu Antigravity chua dat. Khong chuyen sang nguon khac.
pause
exit /b 1
