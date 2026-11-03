@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"
set PORT=5289
if not "%~1"=="" set PORT=%~1

echo 正在停止 VP 跟榜模拟器（端口 %PORT%）...

rem 1) Stop the daemon first, otherwise it restarts node immediately.
if not exist "data\daemon.pid" goto no_daemon_file
set /p DPID=<"data\daemon.pid"
if "!DPID!"=="" goto no_daemon_file

rem Only kill it when the PID still belongs to powershell (avoid killing a recycled PID).
rem Uses tasklist /NH instead of find/findstr, which may be shadowed on some PATHs.
set "DAEMON_IMAGE="
for /f "tokens=1" %%A in ('tasklist /FI "PID eq !DPID!" /FI "IMAGENAME eq powershell.exe" /NH 2^>nul') do set "DAEMON_IMAGE=%%A"
if /I not "!DAEMON_IMAGE!"=="powershell.exe" goto daemon_gone

echo 停止守护进程 PID !DPID!
taskkill /PID !DPID! /F >nul 2>nul
goto no_daemon_file

:daemon_gone
echo 守护进程已不在运行（PID !DPID!）。

:no_daemon_file
del /q "data\daemon.pid" >nul 2>nul

rem 2) Then stop whatever listens on the port.
set FOUND=0
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /R /C:":%PORT% .*LISTENING"') do call :kill_port %%P
goto summary

:kill_port
set FOUND=1
echo 停止服务进程 PID %1
taskkill /PID %1 /T /F >nul 2>nul
goto :eof

:summary
if "%FOUND%"=="0" goto nothing
echo 已停止。数据已保存在 data 目录。
goto end

:nothing
echo 没有找到正在运行的 VP 跟榜模拟器（端口 %PORT%）。

:end
echo.
pause
