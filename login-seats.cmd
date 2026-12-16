@echo off
chcp 65001 >nul
setlocal
set "ROOT=%~dp0"

echo.
echo  ============================================================
echo   DANG NHAP 3 SEAT ChatGPT Business (codex CLI)
echo  ------------------------------------------------------------
echo   Moi lan se mo trinh duyet. Dang nhap DUNG email cua seat
echo   do, xong dong tab lai. Neu trinh duyet tu dang nhap acc cu,
echo   bam "Log out" tren trang chatgpt.com truoc khi dang nhap
echo   acc moi.
echo  ============================================================
echo.

echo  [1/3] Dang nhap Seat 1 ...
set "CODEX_HOME=%ROOT%data\codex-seats\seat-1"
call codex login
if errorlevel 1 (
  echo  LOI khi dang nhap Seat 1.
  goto :end
)

echo.
echo  [2/3] Dang nhap Seat 2 ...
set "CODEX_HOME=%ROOT%data\codex-seats\seat-2"
call codex login
if errorlevel 1 (
  echo  LOI khi dang nhap Seat 2.
  goto :end
)

echo.
echo  [3/3] Dang nhap Seat 3 ...
set "CODEX_HOME=%ROOT%data\codex-seats\seat-3"
call codex login
if errorlevel 1 (
  echo  LOI khi dang nhap Seat 3.
  goto :end
)

echo.
echo  ------------------------------------------------------------
echo   Kiem tra trang thai tung seat:
echo  ------------------------------------------------------------
set "CODEX_HOME=%ROOT%data\codex-seats\seat-1"
call codex login status
set "CODEX_HOME=%ROOT%data\codex-seats\seat-2"
call codex login status
set "CODEX_HOME=%ROOT%data\codex-seats\seat-3"
call codex login status

echo.
echo  Xong. Tat cua so nay va mo Dashboard de dung.

:end
echo.
pause
endlocal
