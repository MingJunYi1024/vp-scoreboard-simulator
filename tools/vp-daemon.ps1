# =============================================================================
#  VP 跟榜模拟器 · 后台守护 + 托盘程序
#
#  作用：
#   1. 在后台隐藏运行 node server.js，关闭浏览器不会停服；
#   2. 进程意外退出时自动重启（带退避，避免疯狂重启）；
#   3. 托盘图标提供 打开排行榜 / 重启 / 查看日志 / 退出；
#   4. 日志写入 data/logs/。
#
#  启动方式：双击 start-daemon.vbs（不弹窗），或
#            powershell -ExecutionPolicy Bypass -File tools\vp-daemon.ps1
# =============================================================================

param(
    [int]$Port = 5289,
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

$logDir = Join-Path $root "data\logs"
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
$stamp = Get-Date -Format "yyyyMMdd"
$outLog = Join-Path $logDir "server-$stamp.log"
$errLog = Join-Path $logDir "server-$stamp.err.log"
$pidFile = Join-Path $root "data\daemon.pid"

$script:proc = $null
$script:stopping = $false
$script:startedAt = Get-Date
$script:restarts = 0
$script:recentFailures = @()

function Write-Log {
    param([string]$Message)
    $line = "[{0}] {1}" -f (Get-Date -Format "HH:mm:ss"), $Message
    Add-Content -Path (Join-Path $logDir "daemon-$stamp.log") -Value $line -Encoding UTF8
}

function Test-PortBusy {
    param([int]$P)
    try {
        $conn = Get-NetTCPConnection -LocalPort $P -State Listen -ErrorAction SilentlyContinue
        return [bool]$conn
    } catch {
        return $false
    }
}

function Find-Node {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = @(
        "$env:ProgramFiles\nodejs\node.exe",
        "${env:ProgramFiles(x86)}\nodejs\node.exe",
        "$env:LOCALAPPDATA\Programs\nodejs\node.exe"
    )
    foreach ($path in $candidates) {
        if ($path -and (Test-Path $path)) { return $path }
    }
    return $null
}

function Open-Board {
    Start-Process "http://127.0.0.1:$Port"
}

function Start-Server {
    $node = Find-Node
    if (-not $node) { throw "未找到 Node.js，请先安装 Node.js 20 或更高版本。" }

    # 直接使用 .NET ProcessStartInfo：
    #  - 不经过 cmd.exe，中文路径 / 引号都不需要额外转义；
    #  - 不使用 Start-Process 的 -RedirectStandardOutput（它在环境变量里同时存在
    #    HTTP_PROXY 与 http_proxy 时会抛 “已添加项” 异常）；
    #  - 端口与日志通过命令行参数传给 server.js，日志由 server.js 自己落盘。
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $node
    $psi.Arguments = 'server.js --port {0} --log "{1}"' -f $Port, $outLog
    $psi.WorkingDirectory = $root
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden

    $script:proc = [System.Diagnostics.Process]::Start($psi)
    $script:startedAt = Get-Date
    Write-Log "启动 node (PID $($script:proc.Id))，端口 $Port"
}

function Stop-Server {
    if ($script:proc -and -not $script:proc.HasExited) {
        try {
            $script:proc.Kill()
            $script:proc.WaitForExit(5000) | Out-Null
            Write-Log "已停止 node (PID $($script:proc.Id))"
        } catch {
            Write-Log "停止 node 失败：$($_.Exception.Message)"
        }
    }
}

function Restart-Server {
    Write-Log "手动重启服务"
    Stop-Server
    Start-Sleep -Milliseconds 600
    Start-Server
}

# ---------------------------------------------------------------- 单实例检查 --
if (Test-PortBusy -P $Port) {
    Write-Log "端口 $Port 已被占用，可能已有实例在运行。"
    Open-Board
    exit 0
}

try {
    Set-Content -Path $pidFile -Value $PID -Encoding ASCII
} catch {
    Write-Log "写入 PID 文件失败：$($_.Exception.Message)"
}

# ------------------------------------------------------------------ 托盘图标 --
$bitmap = New-Object System.Drawing.Bitmap 32, 32
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$graphics.Clear([System.Drawing.Color]::FromArgb(255, 29, 170, 29))
$font = New-Object System.Drawing.Font("Segoe UI", 17, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$graphics.DrawString("V", $font, [System.Drawing.Brushes]::White, 7, 3)
$graphics.Dispose()
$icon = [System.Drawing.Icon]::FromHandle($bitmap.GetHicon())

$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Icon = $icon
$notify.Text = "VP 跟榜模拟器 · 运行中"
$notify.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$itemOpen = $menu.Items.Add("打开排行榜")
$itemRestart = $menu.Items.Add("重启服务")
$itemLogs = $menu.Items.Add("打开日志目录")
$menu.Items.Add("-") | Out-Null
$itemExit = $menu.Items.Add("退出")

$itemOpen.add_Click({ Open-Board })
$itemRestart.add_Click({ Restart-Server })
$itemLogs.add_Click({ Start-Process explorer.exe $logDir })
$itemExit.add_Click({
    $script:stopping = $true
    $notify.Visible = $false
    [System.Windows.Forms.Application]::Exit()
})
$notify.ContextMenuStrip = $menu
$notify.add_DoubleClick({ Open-Board })

# ------------------------------------------------------------------- 主循环 --
try {
    Start-Server
    if (-not $NoBrowser) { Start-Sleep -Milliseconds 900; Open-Board }
    $notify.ShowBalloonTip(3000, "VP 跟榜模拟器", "已在后台运行：http://127.0.0.1:$Port", [System.Windows.Forms.ToolTipIcon]::Info)
} catch {
    Write-Log "启动失败：$($_.Exception.Message)"
    $notify.ShowBalloonTip(6000, "启动失败", $_.Exception.Message, [System.Windows.Forms.ToolTipIcon]::Error)
    Start-Sleep -Seconds 4
    $notify.Visible = $false
    # 启动失败时清掉 PID 文件，避免 stop.bat 去杀一个已经被回收的 PID。
    try { Remove-Item $pidFile -Force -ErrorAction SilentlyContinue } catch { }
    exit 1
}

while (-not $script:stopping) {
    try {
        [System.Windows.Forms.Application]::DoEvents()

        if ($script:proc -and $script:proc.HasExited -and -not $script:stopping) {
            $code = $script:proc.ExitCode
            $alive = (New-TimeSpan -Start $script:startedAt -End (Get-Date)).TotalSeconds
            Write-Log "node 退出（code=$code，存活 $([math]::Round($alive,1))s）"

            if ($alive -lt 10) {
                $script:recentFailures = @($script:recentFailures) + @(Get-Date)
            }
            # 只统计最近 2 分钟内的快速失败
            $cutoff = (Get-Date).AddMinutes(-2)
            $script:recentFailures = @($script:recentFailures | Where-Object { $_ -gt $cutoff })

            if ($script:recentFailures.Count -ge 5) {
                Write-Log "短时间内反复退出，停止自动重启。"
                $notify.ShowBalloonTip(8000, "服务反复退出", "请查看 data/logs 下的日志，修复后从托盘菜单重启。", [System.Windows.Forms.ToolTipIcon]::Error)
            } else {
                $delay = [math]::Min(15, [math]::Max(2, $script:restarts * 2))
                $script:restarts += 1
                Start-Sleep -Seconds $delay
                if (-not $script:stopping) {
                    Start-Server
                }
            }
        }
    } catch {
        Write-Log "守护循环异常：$($_.Exception.Message)"
    }

    Start-Sleep -Milliseconds 400
}

# --------------------------------------------------------------------- 退出 --
$script:stopping = $true
Stop-Server
$notify.Visible = $false
$notify.Dispose()
try { Remove-Item $pidFile -Force -ErrorAction SilentlyContinue } catch { }
Write-Log "守护进程退出"
exit 0
