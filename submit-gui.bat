@echo off
rem VP scoreboard simulator - submission window (desktop GUI, no dependencies).
rem Optional args: -Server http://127.0.0.1:5289
rem Requires CRLF line endings (cmd.exe breaks on LF-only batch files).
setlocal
cd /d "%~dp0"
start "" powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0tools\submit-gui.ps1" %*
exit /b 0
