@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

rem 常见安装位置补进 PATH，避免刚装完 Node 但当前窗口环境变量还没刷新。
if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "PATH=%LOCALAPPDATA%\Programs\nodejs;%PATH%"
if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"

where node >nul 2>nul
if errorlevel 1 goto no_node

echo.
echo   正在启动 VP 跟榜模拟器...
echo   浏览器关闭后，重新打开 http://127.0.0.1:5289 即可继续。
echo   关闭本窗口会停止服务；数据已经保存，不会丢。
echo.

node server.js --open
if errorlevel 1 goto failed
exit /b 0

:no_node
echo.
echo [ERROR] 未找到 Node.js。
echo 请先安装 Node.js 20 或更高版本：https://nodejs.org/
echo.
pause
exit /b 1

:failed
echo.
echo [ERROR] 服务启动失败。若端口 5289 被占用，请先运行 stop.bat 或关闭旧窗口。
echo.
pause
exit /b 1
