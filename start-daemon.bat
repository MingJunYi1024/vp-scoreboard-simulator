@echo off
rem Launch the VP scoreboard daemon (hidden, with a tray icon).
rem Fallback for start-daemon.vbs in case Windows Script Host is disabled.
rem Keep this file ASCII-only so it works under any console code page.
cd /d "%~dp0"
start "" powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0tools\vp-daemon.ps1"
