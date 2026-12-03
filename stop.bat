@echo off
rem ===========================================================================
rem  VP scoreboard - stop everything running in the background.
rem  Kills: tray daemon (vp-daemon.ps1), node server.js, and whatever holds
rem  the port. Also clears data\daemon.pid. Optional arg: port (default 5289).
rem  NOTE: this file MUST keep CRLF line endings; cmd.exe mis-parses LF-only
rem  batch files, which silently skipped every command.
rem ===========================================================================
setlocal
chcp 65001 >nul
cd /d "%~dp0"

set "PORT=5289"
if not "%~1"=="" set "PORT=%~1"

set "PS=powershell.exe"
where pwsh.exe >nul 2>nul && set "PS=pwsh.exe"

"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\vp-stop.ps1" -Port %PORT%
set "RC=%ERRORLEVEL%"

echo.
if not "%RC%"=="0" goto failed
echo   Done. You can close this window.
echo.
pause
exit /b 0

:failed
echo   [WARN] Something is still running. See the messages above,
echo          or end node.exe manually in Task Manager.
echo.
pause
exit /b 1
