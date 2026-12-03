# =============================================================================
#  VP 跟榜模拟器 · 停止后台服务
#
#  由 stop.bat 调用。负责把下面这些进程全部结束掉：
#    - 托盘守护 vp-daemon.ps1（含它拉起的 node 子进程）
#    - node server.js（--port / --open / 本目录日志 三种启动方式的都能认出来）
#    - 占用目标端口的进程
#  最后清理 data/daemon.pid，并验证端口确实被释放。
#
#  用法： powershell -NoProfile -ExecutionPolicy Bypass -File tools\vp-stop.ps1 [-Port 5289]
# =============================================================================

param(
    [int]$Port = 5289
)

$ErrorActionPreference = "SilentlyContinue"

$toolsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $toolsDir
Set-Location $root

try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$pidFile = Join-Path $root "data\daemon.pid"
$stopped = New-Object System.Collections.Generic.List[string]
$failed = New-Object System.Collections.Generic.List[string]

function Get-ProcTable {
    return @(Get-CimInstance Win32_Process)
}

function Stop-Tree {
    param([int]$TargetId, [string]$Label)

    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$TargetId"
    if (-not $proc) { return $false }

    & taskkill.exe /PID $TargetId /T /F 2>&1 | Out-Null
    Start-Sleep -Milliseconds 250

    if (Get-Process -Id $TargetId) {
        # 第一次没杀掉再补一刀
        & taskkill.exe /PID $TargetId /T /F 2>&1 | Out-Null
        Start-Sleep -Milliseconds 400
    }

    if (Get-Process -Id $TargetId) {
        $failed.Add("$Label (PID $TargetId)")
        Write-Host "      结束失败：$Label (PID $TargetId)" -ForegroundColor Red
        return $false
    }

    $stopped.Add("$Label (PID $TargetId)")
    Write-Host "      已结束 $Label (PID $TargetId)" -ForegroundColor Green
    return $true
}

Write-Host ""
Write-Host "  VP 跟榜模拟器 · 停止后台服务" -ForegroundColor Cyan
Write-Host "  端口：$Port" -ForegroundColor DarkGray
Write-Host ""

$procs = Get-ProcTable

# ------------------------------------------------------ 1. 托盘守护进程 -----
Write-Host "[1/3] 结束后台守护进程..." -ForegroundColor Yellow

$daemonIds = New-Object System.Collections.Generic.List[int]

# 1.1 PID 文件里记录的（只有确认它真是 vp-daemon.ps1 才动手，避免 PID 复用误杀）
if (Test-Path -LiteralPath $pidFile) {
    $raw = Get-Content -LiteralPath $pidFile -Raw
    if ($raw -match '(\d+)') {
        $recorded = [int]$Matches[1]
        $hit = $procs | Where-Object { $_.ProcessId -eq $recorded }
        if ($hit -and ($hit.CommandLine -like "*vp-daemon.ps1*")) {
            $daemonIds.Add($recorded)
        }
    }
}

# 1.2 兜底：命令行里带 vp-daemon.ps1 的宿主（PID 文件丢了也能找到）
$procs | Where-Object {
    $_.CommandLine -like "*vp-daemon.ps1*" -and
    $_.Name -in @("powershell.exe", "pwsh.exe", "wscript.exe", "cscript.exe", "cmd.exe")
} | ForEach-Object {
    if (-not $daemonIds.Contains([int]$_.ProcessId)) { $daemonIds.Add([int]$_.ProcessId) }
}

if ($daemonIds.Count -eq 0) {
    Write-Host "      没有发现守护进程" -ForegroundColor DarkGray
} else {
    foreach ($targetId in $daemonIds) {
        $p = $procs | Where-Object { $_.ProcessId -eq $targetId }
        Stop-Tree -TargetId $targetId -Label "后台守护 $($p.Name)" | Out-Null
    }
}

# ---------------------------------------------------------- 2. node 服务 ----
Write-Host "[2/3] 结束 node 服务进程..." -ForegroundColor Yellow

$procs = Get-ProcTable
$rootPath = $root.TrimEnd("\")

$nodeIds = @($procs | Where-Object {
        $_.Name -eq "node.exe" -and
        $_.CommandLine -match "server\.js" -and (
            $_.CommandLine -like "*--port $Port*" -or
            $_.CommandLine -like "*--open*" -or
            $_.CommandLine -like "*$rootPath*"
        )
    })

if ($nodeIds.Count -eq 0) {
    Write-Host "      没有发现 node server.js" -ForegroundColor DarkGray
} else {
    foreach ($p in $nodeIds) {
        Stop-Tree -TargetId ([int]$p.ProcessId) -Label "node server.js" | Out-Null
    }
}

# ---------------------------------------------------------- 3. 端口占用 -----
Write-Host "[3/3] 检查端口 $Port..." -ForegroundColor Yellow

$conns = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
if ($conns.Count -eq 0) {
    Write-Host "      端口 $Port 空闲" -ForegroundColor DarkGray
} else {
    foreach ($conn in $conns) {
        $ownerId = [int]$conn.OwningProcess
        $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$ownerId"
        $name = if ($owner) { $owner.Name } else { "PID $ownerId" }
        Stop-Tree -TargetId $ownerId -Label "占用端口的 $name" | Out-Null
    }
}

# ---------------------------------------------------------------- 收尾 ------
if (Test-Path -LiteralPath $pidFile) {
    Remove-Item -LiteralPath $pidFile -Force
    Write-Host "      已清理 data\daemon.pid" -ForegroundColor DarkGray
}

# 等端口真正释放（进程退出到套接字回收有一点延迟）
for ($i = 0; $i -lt 20; $i++) {
    if (-not (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 250
}

$stillListening = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
$leftNodes = @(Get-CimInstance Win32_Process | Where-Object {
        $_.Name -eq "node.exe" -and $_.CommandLine -match "server\.js" -and (
            $_.CommandLine -like "*--port $Port*" -or
            $_.CommandLine -like "*--open*" -or
            $_.CommandLine -like "*$rootPath*"
        )
    })

Write-Host ""

if ($stopped.Count -gt 0) {
    Write-Host "  共结束 $($stopped.Count) 个进程。" -ForegroundColor Green
}

if ($failed.Count -gt 0 -or $stillListening.Count -gt 0 -or $leftNodes.Count -gt 0) {
    if ($failed.Count -gt 0) {
        Write-Host "  结束失败：" -ForegroundColor Red
        foreach ($f in $failed) { Write-Host "    - $f" -ForegroundColor Red }
    }
    if ($stillListening.Count -gt 0) {
        Write-Host "  端口 $Port 仍被占用（可能是权限不足，请用管理员身份重试）。" -ForegroundColor Red
    }
    if ($leftNodes.Count -gt 0) {
        Write-Host "  仍有 node server.js 未退出：$($leftNodes.ProcessId -join ', ')" -ForegroundColor Red
    }
    Write-Host ""
    Write-Host "  未完全停止。" -ForegroundColor Red
    exit 1
}

if ($stopped.Count -eq 0) {
    Write-Host "  当前没有在运行的实例（端口 $Port 空闲）。" -ForegroundColor DarkGray
} else {
    Write-Host "  服务已全部停止，端口 $Port 已释放。" -ForegroundColor Green
}

exit 0
