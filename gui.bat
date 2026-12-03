@echo off
rem VP scoreboard simulator - server control panel (desktop GUI, no dependencies).
rem Requires CRLF line endings (cmd.exe breaks on LF-only batch files).
setlocal
cd /d "%~dp0"
start "" powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0tools\vp-gui.ps1" %*
exit /b 0
