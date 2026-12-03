# =============================================================================
#  VP 跟榜模拟器 · 服务器控制面板（Windows 桌面窗口，零依赖）
#
#  功能：
#    - 查看服务状态（端口 / 比赛 / 进度 / 封榜 / 队伍数）
#    - 启动（后台守护 + 托盘）、停止、重启
#    - 开始 / 暂停 VP 计时
#    - 一键打开排行榜、投屏大屏、日志目录
#    - 选择 .srk.json 直接导入榜单
#    - 实时滚动显示服务日志
#
#  启动：双击 gui.bat（或 powershell -File tools\vp-gui.ps1 [-Port 5289]）
# =============================================================================

param(
    [int]$Port = 5289,
    [string]$Snapshot = ""
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# 刻意不做 DPI 感知声明：交给系统做 DPI 虚拟化缩放。
# 这样按 96 DPI 设计的绝对坐标在 125% / 150% 下保持等比例，不会互相重叠。

$toolsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $toolsDir
Set-Location $root

$logDir = Join-Path $root "data\logs"
$stopScript = Join-Path $root "tools\vp-stop.ps1"
$daemonScript = Join-Path $root "tools\vp-daemon.ps1"
$projectName = Split-Path -Leaf $root

# ------------------------------------------------------------------ 配色 -----
$C_BG = [System.Drawing.Color]::FromArgb(0x0a, 0x0d, 0x13)
$C_PANEL = [System.Drawing.Color]::FromArgb(0x12, 0x17, 0x20)
$C_PANEL2 = [System.Drawing.Color]::FromArgb(0x18, 0x1f, 0x2b)
$C_TEXT = [System.Drawing.Color]::FromArgb(0xe6, 0xeb, 0xf2)
$C_DIM = [System.Drawing.Color]::FromArgb(0x8a, 0x96, 0xa8)
$C_GREEN = [System.Drawing.Color]::FromArgb(0x2c, 0x9c, 0x5c)
$C_BLUE = [System.Drawing.Color]::FromArgb(0x22, 0x8b, 0xb4)
$C_RED = [System.Drawing.Color]::FromArgb(0xc0, 0x47, 0x3d)
$C_YELLOW = [System.Drawing.Color]::FromArgb(0xd1, 0xa0, 0x2c)

$fontUI = New-Object System.Drawing.Font("Microsoft YaHei UI", 9)
$fontSmall = New-Object System.Drawing.Font("Microsoft YaHei UI", 8)
$fontTitle = New-Object System.Drawing.Font("Microsoft YaHei UI", 16, [System.Drawing.FontStyle]::Bold)
$fontMono = New-Object System.Drawing.Font("Consolas", 8.5)

# ------------------------------------------------------------- 基础函数 -----
function Test-PortOpen {
    param([int]$P)
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $client.BeginConnect("127.0.0.1", $P, $null, $null)
        $ok = $iar.AsyncWaitHandle.WaitOne(180)
        if ($ok -and $client.Connected) { return $true }
        return $false
    } catch {
        return $false
    } finally {
        try { $client.Close() } catch { }
    }
}

function Get-BaseUrl {
    param([int]$P)
    return "http://127.0.0.1:$P"
}

function Invoke-VpApi {
    param(
        [string]$Path,
        [string]$Method = "GET",
        $Body = $null,
        [int]$TimeoutSec = 2
    )
    $url = (Get-BaseUrl -P $script:Port) + $Path
    try {
        if ($null -ne $Body) {
            $json = $Body | ConvertTo-Json -Depth 12 -Compress
            $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
            return Invoke-RestMethod -Uri $url -Method $Method -Body $bytes -ContentType "application/json; charset=utf-8" -TimeoutSec $TimeoutSec
        }
        return Invoke-RestMethod -Uri $url -Method $Method -TimeoutSec $TimeoutSec
    } catch {
        return $null
    }
}

function Format-Clock {
    param($ms)
    $total = [math]::Floor(([double]$ms) / 1000)
    if ($total -lt 0) { $total = 0 }
    $h = [math]::Floor($total / 3600)
    $m = [math]::Floor(($total % 3600) / 60)
    $s = [math]::Floor($total % 60)
    return ("{0:00}:{1:00}:{2:00}" -f $h, $m, $s)
}

function Set-ButtonStyle {
    param($Button, $Back, $Fore = $null)
    $Button.FlatStyle = "Flat"
    $Button.FlatAppearance.BorderSize = 1
    $Button.FlatAppearance.BorderColor = [System.Drawing.Color]::FromArgb(0x30, 0x3a, 0x4b)
    $Button.BackColor = $Back
    $Button.ForeColor = if ($Fore) { $Fore } else { $C_TEXT }
    $Button.Font = $fontUI
    $Button.Cursor = "Hand"
    $Button.Tag = $Back
}

function Set-BtnEnabled {
    param($Button, [bool]$On)
    $Button.Enabled = $On
    if ($On) {
        if ($Button.Tag -is [System.Drawing.Color]) { $Button.BackColor = $Button.Tag }
        $Button.ForeColor = $C_TEXT
        $Button.Cursor = "Hand"
    } else {
        $Button.BackColor = $C_PANEL2
        $Button.ForeColor = [System.Drawing.Color]::FromArgb(0x4c, 0x57, 0x69)
        $Button.Cursor = "Default"
    }
}

# ------------------------------------------------------------------ 窗体 -----
$form = New-Object System.Windows.Forms.Form
$form.Text = "VP 跟榜模拟器 · 控制面板"
$form.Size = New-Object System.Drawing.Size(780, 620)
$form.StartPosition = "CenterScreen"
$form.BackColor = $C_BG
$form.ForeColor = $C_TEXT
$form.Font = $fontUI
$form.FormBorderStyle = "FixedSingle"
$form.MaximizeBox = $false
$form.AutoScaleMode = "None"

# ---- 状态卡 ----
$statusPanel = New-Object System.Windows.Forms.Panel
$statusPanel.Location = New-Object System.Drawing.Point(14, 12)
$statusPanel.Size = New-Object System.Drawing.Size(740, 118)
$statusPanel.BackColor = $C_PANEL
$form.Controls.Add($statusPanel)

$lblState = New-Object System.Windows.Forms.Label
$lblState.AutoSize = $false
$lblState.Location = New-Object System.Drawing.Point(16, 12)
$lblState.Size = New-Object System.Drawing.Size(420, 34)
$lblState.Font = $fontTitle
$lblState.Text = "检测中…"
$lblState.ForeColor = $C_DIM
$statusPanel.Controls.Add($lblState)

$lblProject = New-Object System.Windows.Forms.Label
$lblProject.AutoSize = $false
$lblProject.TextAlign = "MiddleRight"
$lblProject.Location = New-Object System.Drawing.Point(430, 14)
$lblProject.Size = New-Object System.Drawing.Size(290, 20)
$lblProject.Font = $fontSmall
$lblProject.ForeColor = $C_DIM
$lblProject.Text = $projectName
$statusPanel.Controls.Add($lblProject)

$lblContest = New-Object System.Windows.Forms.Label
$lblContest.AutoSize = $false
$lblContest.Location = New-Object System.Drawing.Point(16, 48)
$lblContest.Size = New-Object System.Drawing.Size(704, 24)
$lblContest.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 10)
$lblContest.Text = "—"
$lblContest.ForeColor = $C_TEXT
$statusPanel.Controls.Add($lblContest)

$lblDetail = New-Object System.Windows.Forms.Label
$lblDetail.AutoSize = $false
$lblDetail.Location = New-Object System.Drawing.Point(16, 76)
$lblDetail.Size = New-Object System.Drawing.Size(704, 32)
$lblDetail.Font = $fontSmall
$lblDetail.Text = "端口 $Port"
$lblDetail.ForeColor = $C_DIM
$statusPanel.Controls.Add($lblDetail)

# ---- 启停 ----
$ctrlPanel = New-Object System.Windows.Forms.Panel
$ctrlPanel.Location = New-Object System.Drawing.Point(14, 138)
$ctrlPanel.Size = New-Object System.Drawing.Size(740, 56)
$ctrlPanel.BackColor = $C_PANEL
$form.Controls.Add($ctrlPanel)

$lblPort = New-Object System.Windows.Forms.Label
$lblPort.Text = "端口"
$lblPort.AutoSize = $false
$lblPort.Location = New-Object System.Drawing.Point(16, 18)
$lblPort.Size = New-Object System.Drawing.Size(36, 20)
$lblPort.ForeColor = $C_DIM
$ctrlPanel.Controls.Add($lblPort)

$txtPort = New-Object System.Windows.Forms.TextBox
$txtPort.Location = New-Object System.Drawing.Point(54, 15)
$txtPort.Size = New-Object System.Drawing.Size(64, 24)
$txtPort.Text = "$Port"
$txtPort.BackColor = $C_PANEL2
$txtPort.ForeColor = $C_TEXT
$txtPort.BorderStyle = "FixedSingle"
$ctrlPanel.Controls.Add($txtPort)

$btnStart = New-Object System.Windows.Forms.Button
$btnStart.Text = "启动服务"
$btnStart.Location = New-Object System.Drawing.Point(132, 12)
$btnStart.Size = New-Object System.Drawing.Size(96, 32)
Set-ButtonStyle $btnStart $C_GREEN
$ctrlPanel.Controls.Add($btnStart)

$btnStop = New-Object System.Windows.Forms.Button
$btnStop.Text = "停止"
$btnStop.Location = New-Object System.Drawing.Point(236, 12)
$btnStop.Size = New-Object System.Drawing.Size(80, 32)
Set-ButtonStyle $btnStop $C_RED
$ctrlPanel.Controls.Add($btnStop)

$btnRestart = New-Object System.Windows.Forms.Button
$btnRestart.Text = "重启"
$btnRestart.Location = New-Object System.Drawing.Point(324, 12)
$btnRestart.Size = New-Object System.Drawing.Size(80, 32)
Set-ButtonStyle $btnRestart $C_PANEL2
$ctrlPanel.Controls.Add($btnRestart)

$btnSession = New-Object System.Windows.Forms.Button
$btnSession.Text = "开始计时"
$btnSession.Location = New-Object System.Drawing.Point(412, 12)
$btnSession.Size = New-Object System.Drawing.Size(100, 32)
Set-ButtonStyle $btnSession $C_BLUE
$ctrlPanel.Controls.Add($btnSession)

# ---- 快捷入口 ----
$actPanel = New-Object System.Windows.Forms.Panel
$actPanel.Location = New-Object System.Drawing.Point(14, 202)
$actPanel.Size = New-Object System.Drawing.Size(740, 56)
$actPanel.BackColor = $C_PANEL
$form.Controls.Add($actPanel)

$btnBoard = New-Object System.Windows.Forms.Button
$btnBoard.Text = "打开榜单"
$btnBoard.Location = New-Object System.Drawing.Point(16, 12)
$btnBoard.Size = New-Object System.Drawing.Size(104, 32)
Set-ButtonStyle $btnBoard $C_PANEL2
$actPanel.Controls.Add($btnBoard)

$btnBig = New-Object System.Windows.Forms.Button
$btnBig.Text = "投屏大屏"
$btnBig.Location = New-Object System.Drawing.Point(128, 12)
$btnBig.Size = New-Object System.Drawing.Size(104, 32)
Set-ButtonStyle $btnBig $C_PANEL2
$actPanel.Controls.Add($btnBig)

$btnLogs = New-Object System.Windows.Forms.Button
$btnLogs.Text = "日志目录"
$btnLogs.Location = New-Object System.Drawing.Point(240, 12)
$btnLogs.Size = New-Object System.Drawing.Size(104, 32)
Set-ButtonStyle $btnLogs $C_PANEL2
$actPanel.Controls.Add($btnLogs)

$btnImport = New-Object System.Windows.Forms.Button
$btnImport.Text = "导入榜单…"
$btnImport.Location = New-Object System.Drawing.Point(352, 12)
$btnImport.Size = New-Object System.Drawing.Size(120, 32)
Set-ButtonStyle $btnImport $C_PANEL2
$actPanel.Controls.Add($btnImport)

$btnRefresh = New-Object System.Windows.Forms.Button
$btnRefresh.Text = "刷新"
$btnRefresh.Location = New-Object System.Drawing.Point(632, 12)
$btnRefresh.Size = New-Object System.Drawing.Size(92, 32)
Set-ButtonStyle $btnRefresh $C_PANEL2
$actPanel.Controls.Add($btnRefresh)

# ---- 日志 ----
$lblLog = New-Object System.Windows.Forms.Label
$lblLog.Text = "服务日志（自动滚动）"
$lblLog.AutoSize = $false
$lblLog.Location = New-Object System.Drawing.Point(16, 268)
$lblLog.Size = New-Object System.Drawing.Size(300, 18)
$lblLog.Font = $fontSmall
$lblLog.ForeColor = $C_DIM
$form.Controls.Add($lblLog)

$txtLog = New-Object System.Windows.Forms.TextBox
$txtLog.Location = New-Object System.Drawing.Point(14, 288)
$txtLog.Size = New-Object System.Drawing.Size(740, 262)
$txtLog.Multiline = $true
$txtLog.ReadOnly = $true
$txtLog.ScrollBars = "Vertical"
$txtLog.WordWrap = $false
$txtLog.BackColor = [System.Drawing.Color]::FromArgb(0x07, 0x0a, 0x0f)
$txtLog.ForeColor = [System.Drawing.Color]::FromArgb(0x9f, 0xb0, 0xc4)
$txtLog.BorderStyle = "FixedSingle"
$txtLog.Font = $fontMono
$form.Controls.Add($txtLog)

# --------------------------------------------------------------- 状态刷新 ---
$script:Port = [int]$Port
$script:Running = $false
$script:LastPhase = ""
$script:LastLogBytes = -1
$script:Busy = $false

function Update-LogView {
    $file = Get-ChildItem -Path (Join-Path $logDir "server-*.log") -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $file) {
        $txtLog.Text = "（还没有日志；服务启动后会写入 data\logs）"
        return
    }

    $text = ""
    try {
        # node 正在写这个文件，必须用 ReadWrite 共享方式打开，否则读不到新内容
        $fs = [System.IO.File]::Open($file.FullName, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $sr = New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::UTF8)
        $text = $sr.ReadToEnd()
        $sr.Dispose()
        $fs.Dispose()
    } catch {
        return
    }

    $lines = @($text -split "`n" | ForEach-Object { $_.TrimEnd("`r") } | Where-Object { $_.Trim() -ne "" })
    if ($lines.Count -gt 60) { $lines = $lines[($lines.Count - 60)..($lines.Count - 1)] }
    $txtLog.Lines = @(("# " + $file.Name)) + $lines
    $txtLog.SelectionStart = $txtLog.TextLength
    $txtLog.ScrollToCaret()
}

function Update-Status {
    $script:Port = [int]$txtPort.Text
    $alive = Test-PortOpen -P $script:Port

    if (-not $alive) {
        $script:Running = $false
        $lblState.Text = "已停止"
        $lblState.ForeColor = $C_RED
        $lblContest.Text = "服务未运行"
        $lblContest.ForeColor = $C_DIM
        $lblDetail.Text = "端口 $($script:Port) 空闲 · 点「启动服务」后台运行（含托盘图标）"
        $lblDetail.ForeColor = $C_DIM
        $btnStart.Enabled = $true
        Set-BtnEnabled $btnStart $true
        Set-BtnEnabled $btnStop $false
        Set-BtnEnabled $btnRestart $false
        Set-BtnEnabled $btnSession $false
        Set-BtnEnabled $btnBoard $false
        Set-BtnEnabled $btnBig $false
        Set-BtnEnabled $btnImport $false
        Set-BtnEnabled $btnLogs $true
        $txtPort.Enabled = $true
        return
    }

    $script:Running = $true
    $lblState.Text = "运行中"
    $lblState.ForeColor = $C_GREEN
    Set-BtnEnabled $btnStart $false
    Set-BtnEnabled $btnStop $true
    Set-BtnEnabled $btnRestart $true
    Set-BtnEnabled $btnBoard $true
    Set-BtnEnabled $btnBig $true
    Set-BtnEnabled $btnImport $true
    Set-BtnEnabled $btnLogs $true
    $txtPort.Enabled = $false

    $health = Invoke-VpApi -Path "/api/health"
    $info = Invoke-VpApi -Path "/api/submit/info"
    $clock = Invoke-VpApi -Path "/api/clock"

    $ver = if ($health -and $health.version) { $health.version } else { "" }
    $lblProject.Text = "$projectName" + $(if ($ver) { " · v$ver" } else { "" })

    if ($info -and $info.hasSession) {
        $mode = if ($info.scoreboardMode -eq "ccpc") { "CCPC 新榜" } else { "ICPC 经典" }
        $lblContest.Text = "$($info.contestTitle)  ·  $mode"
        $lblContest.ForeColor = $C_TEXT

        $elapsed = 0
        $duration = [double]$info.durationMs
        $freezeTxt = ""
        if ($clock -and $clock.session) {
            $elapsed = [double]$clock.session.elapsedMs
            $duration = [double]$clock.session.durationMs
            if ($clock.session.freezeActive) { $freezeTxt = " · 封榜中" }
        }
        $phaseTxt = switch ([string]$info.phase) {
            "ready" { "未开始" }
            "running" { "进行中" }
            "paused" { "已暂停" }
            "finished" { "已结束" }
            default { [string]$info.phase }
        }
        $teamTxt = if ($info.multiTeam) { "多队伍" } else { "队伍：$($info.teamName)" }
        $lblDetail.Text = ("{0} · {1} / {2} · {3}{4} · 端口 {5}" -f $phaseTxt, (Format-Clock $elapsed), (Format-Clock $duration), $teamTxt, $freezeTxt, $script:Port)
        $lblDetail.ForeColor = if ($freezeTxt) { $C_YELLOW } else { $C_DIM }

        Set-BtnEnabled $btnSession $true
        $script:LastPhase = [string]$info.phase
        $btnSession.Text = switch ($script:LastPhase) {
            "running" { "暂停计时" }
            "paused" { "继续计时" }
            "finished" { "已结束" }
            default { "开始计时" }
        }
        Set-BtnEnabled $btnSession ($script:LastPhase -ne "finished")
    } else {
        $lblContest.Text = "已连接，但还没有导入榜单"
        $lblContest.ForeColor = $C_YELLOW
        $lblDetail.Text = "端口 $($script:Port) · 点「导入榜单…」选择 .srk.json 开始"
        $lblDetail.ForeColor = $C_DIM
        Set-BtnEnabled $btnSession $false
    }
}

# --------------------------------------------------------------- 行为实现 ---
function Wait-Port {
    param([int]$P, [bool]$WantOpen, [int]$TimeoutMs = 15000)
    $deadline = (Get-Date).AddMilliseconds($TimeoutMs)
    while ((Get-Date) -lt $deadline) {
        if ((Test-PortOpen -P $P) -eq $WantOpen) { return $true }
        Start-Sleep -Milliseconds 250
    }
    return $false
}

$btnStart.Add_Click({
        if ($script:Busy) { return }
        $script:Busy = $true
        $form.Cursor = "WaitCursor"
        try {
            $p = [int]$txtPort.Text
            if (Test-PortOpen -P $p) {
                Update-Status
                return
            }
            Start-Process -FilePath "powershell.exe" `
                -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", $daemonScript, "-Port", "$p") `
                -WorkingDirectory $root -WindowStyle Hidden | Out-Null
            Wait-Port -P $p -WantOpen $true -TimeoutMs 20000 | Out-Null
        } finally {
            $script:Busy = $false
            $form.Cursor = "Default"
            Update-Status
            Update-LogView
        }
    })

$btnStop.Add_Click({
        if ($script:Busy) { return }
        $script:Busy = $true
        $form.Cursor = "WaitCursor"
        try {
            $p = [int]$txtPort.Text
            Start-Process -FilePath "powershell.exe" `
                -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $stopScript, "-Port", "$p") `
                -WorkingDirectory $root -WindowStyle Hidden -Wait | Out-Null
            Wait-Port -P $p -WantOpen $false -TimeoutMs 8000 | Out-Null
        } finally {
            $script:Busy = $false
            $form.Cursor = "Default"
            Update-Status
            Update-LogView
        }
    })

$btnRestart.Add_Click({
        if ($script:Busy) { return }
        $script:Busy = $true
        $form.Cursor = "WaitCursor"
        try {
            $p = [int]$txtPort.Text
            Start-Process -FilePath "powershell.exe" `
                -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $stopScript, "-Port", "$p") `
                -WorkingDirectory $root -WindowStyle Hidden -Wait | Out-Null
            Wait-Port -P $p -WantOpen $false -TimeoutMs 8000 | Out-Null
            Start-Sleep -Milliseconds 500
            Start-Process -FilePath "powershell.exe" `
                -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", $daemonScript, "-Port", "$p") `
                -WorkingDirectory $root -WindowStyle Hidden | Out-Null
            Wait-Port -P $p -WantOpen $true -TimeoutMs 20000 | Out-Null
        } finally {
            $script:Busy = $false
            $form.Cursor = "Default"
            Update-Status
            Update-LogView
        }
    })

$btnSession.Add_Click({
        if (-not $script:Running) { return }
        $path = switch ($script:LastPhase) {
            "running" { "/api/session/pause" }
            "paused" { "/api/session/start" }
            "finished" { "" }
            default { "/api/session/start" }
        }
        if (-not $path) { return }
        Invoke-VpApi -Path $path -Method "POST" -Body @{} -TimeoutSec 5 | Out-Null
        Start-Sleep -Milliseconds 300
        Update-Status
    })

$btnBoard.Add_Click({
        if ($script:Running) { Start-Process ("http://127.0.0.1:$($script:Port)/") | Out-Null }
    })

$btnBig.Add_Click({
        if ($script:Running) { Start-Process ("http://127.0.0.1:$($script:Port)/bigscreen") | Out-Null }
    })

$btnLogs.Add_Click({
        if (Test-Path $logDir) { Start-Process explorer.exe $logDir | Out-Null }
    })

$btnImport.Add_Click({
        if (-not $script:Running) {
            [System.Windows.Forms.MessageBox]::Show("请先点击「启动服务」。", "提示", "OK", "Information") | Out-Null
            return
        }
        $dlg = New-Object System.Windows.Forms.OpenFileDialog
        $dlg.Title = "选择 .srk.json 榜单"
        $dlg.Filter = "SRK 榜单 (*.srk.json;*.json)|*.srk.json;*.json|所有文件 (*.*)|*.*"
        if ($dlg.ShowDialog() -ne "OK") { return }
        $form.Cursor = "WaitCursor"
        try {
            $bytes = [System.IO.File]::ReadAllBytes($dlg.FileName)
            $name = [System.Uri]::EscapeDataString([System.IO.Path]::GetFileName($dlg.FileName))
            $url = (Get-BaseUrl -P $script:Port) + "/api/ranklist/import"
            $res = Invoke-RestMethod -Uri $url -Method "POST" -Body $bytes `
                -ContentType "application/octet-stream" -Headers @{ "x-file-name" = $name } -TimeoutSec 60
            $titleTxt = $res.title
            [System.Windows.Forms.MessageBox]::Show("已导入：$titleTxt", "导入成功", "OK", "Information") | Out-Null
        } catch {
            [System.Windows.Forms.MessageBox]::Show("导入失败：$($_.Exception.Message)", "错误", "OK", "Error") | Out-Null
        } finally {
            $form.Cursor = "Default"
            Update-Status
        }
    })

$btnRefresh.Add_Click({
        Update-Status
        Update-LogView
    })

$txtPort.Add_TextChanged({
        $text = $txtPort.Text
        if ($text -match '^\d{2,5}$') { $script:Port = [int]$text }
    })

# ------------------------------------------------------------------ 定时 -----
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1000
$tickCount = 0
$timer.Add_Tick({
        $tickCount += 1
        try {
            if (-not $script:Busy) { Update-Status }
            if (($tickCount % 2) -eq 0) { Update-LogView }
        } catch { }
    })

$form.Add_Shown({
        Update-Status
        Update-LogView
        $timer.Start()

        # 开发用：-Snapshot <png> 自绘一张窗口截图后退出（便于离线核对像素布局）
        if ($Snapshot) {
            $snapTimer = New-Object System.Windows.Forms.Timer
            $snapTimer.Interval = 2000
            $snapTimer.Add_Tick({
                    $snapTimer.Stop()
                    try {
                        $bmp = New-Object System.Drawing.Bitmap($form.Width, $form.Height)
                        $form.DrawToBitmap($bmp, (New-Object System.Drawing.Rectangle(0, 0, $form.Width, $form.Height)))
                        $bmp.Save($Snapshot, [System.Drawing.Imaging.ImageFormat]::Png)
                        $bmp.Dispose()
                    } catch {
                        try { [System.IO.File]::WriteAllText("$Snapshot.err", $_.Exception.ToString()) } catch { }
                    }
                    $form.Close()
                })
            $snapTimer.Start()
        }
    })

$form.Add_FormClosed({ $timer.Stop() })

[void]$form.ShowDialog()
