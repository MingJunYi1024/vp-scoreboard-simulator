# =============================================================================
#  VP 跟榜模拟器 · 交题窗口（Windows 桌面窗口，零依赖）
#
#  功能：
#    - 选源码文件（可拖进来），自动识别题号与语言
#    - 选择题目 / 语言 / 平台（多队伍比赛自动出现「队伍」下拉）
#    - 一键提交，窗口内实时显示评测结果（AC / WA / TLE …）
#
#  启动：双击 submit-gui.bat（或 powershell -File tools\submit-gui.ps1）
# =============================================================================

param(
    [string]$Server = "http://127.0.0.1:5289",
    [string]$File = ""
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# 注意：这里刻意不做 DPI 感知声明。系统会对窗口做 DPI 虚拟化缩放，
# 布局坐标（按 96 DPI 设计）在 125% / 150% 缩放下依然等比例，不会挤压。

$toolsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $toolsDir
Set-Location $root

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
$fontBig = New-Object System.Drawing.Font("Microsoft YaHei UI", 14, [System.Drawing.FontStyle]::Bold)
$fontMono = New-Object System.Drawing.Font("Consolas", 9)

$EXT_TO_LANG = @{
    ".cpp" = "cpp"; ".cc" = "cpp"; ".cxx" = "cpp"; ".c++" = "cpp"; ".cp" = "cpp"
    ".c"   = "c"
    ".py"  = "py"; ".pyw" = "py"
    ".java" = "java"; ".rs" = "rs"; ".kt" = "kt"; ".kts" = "kt"; ".go" = "go"
}

# ------------------------------------------------------------- 基础函数 -----
function Format-Clock {
    param($ms)
    $total = [math]::Floor(([double]$ms) / 1000)
    if ($total -lt 0) { $total = 0 }
    return ("{0:00}:{1:00}:{2:00}" -f [math]::Floor($total / 3600), [math]::Floor(($total % 3600) / 60), [math]::Floor($total % 60))
}

function Normalize-Server {
    param([string]$Url)
    $u = ([string]$Url).Trim()
    if (-not $u) { return "http://127.0.0.1:5289" }
    if ($u -notmatch '^https?://') { $u = "http://$u" }
    return $u.TrimEnd("/")
}

function Invoke-Api {
    param([string]$Path, [string]$Method = "GET", $Body = $null, [int]$TimeoutSec = 15)
    $url = (Normalize-Server $txtServer.Text) + $Path
    if ($null -ne $Body) {
        $json = $Body | ConvertTo-Json -Depth 8 -Compress
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
        return Invoke-RestMethod -Uri $url -Method $Method -Body $bytes -ContentType "application/json; charset=utf-8" -TimeoutSec $TimeoutSec
    }
    return Invoke-RestMethod -Uri $url -Method $Method -TimeoutSec $TimeoutSec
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
}

function Set-ComboStyle {
    param($Combo)
    $Combo.BackColor = $C_PANEL2
    $Combo.ForeColor = $C_TEXT
    $Combo.FlatStyle = "Flat"
    $Combo.Font = $fontUI
}

# --------------------------------------------------------- 题号/语言推断 ----
function Get-InferredLanguage {
    param([string]$FilePath)
    $ext = [System.IO.Path]::GetExtension($FilePath).ToLowerInvariant()
    if ($EXT_TO_LANG.ContainsKey($ext)) { return $EXT_TO_LANG[$ext] }
    return ""
}

function Get-InferredProblem {
    param([string]$FilePath, $Aliases)
    $base = [System.IO.Path]::GetFileName($FilePath)
    if (-not $base) { return "" }
    $dot = $base.IndexOf(".")
    $stem = if ($dot -ge 0) { $base.Substring(0, $dot).Trim() } else { $base.Trim() }
    if (-not $stem) { return "" }

    $valid = $null
    if ($Aliases -and $Aliases.Count -gt 0) {
        $valid = New-Object 'System.Collections.Generic.HashSet[string]'
        foreach ($a in $Aliases) { [void]$valid.Add(([string]$a).ToUpperInvariant()) }
    }
    $accept = {
        param($candidate)
        $upper = ([string]$candidate).ToUpperInvariant()
        if (-not $upper) { return "" }
        if (-not $valid -or $valid.Contains($upper)) { return $upper }
        $letter = $upper -replace '\d+$', ''
        if ($letter -and $valid.Contains($letter)) { return $letter }
        return ""
    }

    if ($stem -match '^[A-Za-z]\d?$' -and $stem.Length -le 3) {
        $hit = & $accept $stem
        if ($hit) { return $hit }
    }
    if ($stem -match '^([A-Za-z]\d?)[_\-\s\.]+') {
        $hit = & $accept $Matches[1]
        if ($hit) { return $hit }
    }
    if ($stem -match '^(?:cf|qoj|gym)?\d+([A-Za-z]\d?)$') {
        $hit = & $accept $Matches[1]
        if ($hit) { return $hit }
    }
    if ($stem -match '^prob(?:lem)?[_\-\s]*([A-Za-z]\d?)$') {
        $hit = & $accept $Matches[1]
        if ($hit) { return $hit }
    }
    return ""
}

# ------------------------------------------------------------------ 窗体 -----
$form = New-Object System.Windows.Forms.Form
$form.Text = "VP 交题"
$form.Size = New-Object System.Drawing.Size(700, 600)
$form.StartPosition = "CenterScreen"
$form.BackColor = $C_BG
$form.ForeColor = $C_TEXT
$form.Font = $fontUI
$form.FormBorderStyle = "FixedSingle"
$form.MaximizeBox = $false
$form.AutoScaleMode = "None"
$form.AllowDrop = $true

$script:Info = $null
$script:Aliases = @()
$script:LangIds = @()
$script:Participants = @()
$script:WatchingId = ""
$script:Submitting = $false

# ---- 顶部：服务与比赛 ----
$topPanel = New-Object System.Windows.Forms.Panel
$topPanel.Location = New-Object System.Drawing.Point(14, 12)
$topPanel.Size = New-Object System.Drawing.Size(660, 96)
$topPanel.BackColor = $C_PANEL
$form.Controls.Add($topPanel)

$lblServer = New-Object System.Windows.Forms.Label
$lblServer.Text = "服务"
$lblServer.AutoSize = $false
$lblServer.Location = New-Object System.Drawing.Point(14, 15)
$lblServer.Size = New-Object System.Drawing.Size(36, 20)
$lblServer.ForeColor = $C_DIM
$topPanel.Controls.Add($lblServer)

$txtServer = New-Object System.Windows.Forms.TextBox
$txtServer.Location = New-Object System.Drawing.Point(52, 12)
$txtServer.Size = New-Object System.Drawing.Size(300, 24)
$txtServer.Text = $Server
$txtServer.BackColor = $C_PANEL2
$txtServer.ForeColor = $C_TEXT
$txtServer.BorderStyle = "FixedSingle"
$topPanel.Controls.Add($txtServer)

$btnConnect = New-Object System.Windows.Forms.Button
$btnConnect.Text = "连接"
$btnConnect.Location = New-Object System.Drawing.Point(360, 10)
$btnConnect.Size = New-Object System.Drawing.Size(76, 28)
Set-ButtonStyle $btnConnect $C_BLUE
$topPanel.Controls.Add($btnConnect)

$lblContest = New-Object System.Windows.Forms.Label
$lblContest.AutoSize = $false
$lblContest.Location = New-Object System.Drawing.Point(14, 42)
$lblContest.Size = New-Object System.Drawing.Size(632, 22)
$lblContest.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 10)
$lblContest.Text = "未连接"
$lblContest.ForeColor = $C_DIM
$topPanel.Controls.Add($lblContest)

$lblMeta = New-Object System.Windows.Forms.Label
$lblMeta.AutoSize = $false
$lblMeta.Location = New-Object System.Drawing.Point(14, 66)
$lblMeta.Size = New-Object System.Drawing.Size(632, 20)
$lblMeta.Font = $fontSmall
$lblMeta.Text = ""
$lblMeta.ForeColor = $C_DIM
$topPanel.Controls.Add($lblMeta)

# ---- 中部：选择 ----
$selPanel = New-Object System.Windows.Forms.Panel
$selPanel.Location = New-Object System.Drawing.Point(14, 116)
$selPanel.Size = New-Object System.Drawing.Size(660, 152)
$selPanel.BackColor = $C_PANEL
$form.Controls.Add($selPanel)

$lblTeam = New-Object System.Windows.Forms.Label
$lblTeam.Text = "队伍"
$lblTeam.AutoSize = $false
$lblTeam.Location = New-Object System.Drawing.Point(14, 17)
$lblTeam.Size = New-Object System.Drawing.Size(36, 20)
$lblTeam.ForeColor = $C_DIM
$selPanel.Controls.Add($lblTeam)

$cboTeam = New-Object System.Windows.Forms.ComboBox
$cboTeam.Location = New-Object System.Drawing.Point(52, 14)
$cboTeam.Size = New-Object System.Drawing.Size(250, 24)
$cboTeam.DropDownStyle = "DropDownList"
Set-ComboStyle $cboTeam
$selPanel.Controls.Add($cboTeam)

$lblHintDrop = New-Object System.Windows.Forms.Label
$lblHintDrop.Text = "把源码文件拖到窗口里"
$lblHintDrop.AutoSize = $false
$lblHintDrop.TextAlign = "MiddleRight"
$lblHintDrop.Location = New-Object System.Drawing.Point(330, 16)
$lblHintDrop.Size = New-Object System.Drawing.Size(314, 20)
$lblHintDrop.Font = $fontSmall
$lblHintDrop.ForeColor = [System.Drawing.Color]::FromArgb(0x55, 0x62, 0x73)
$selPanel.Controls.Add($lblHintDrop)

$lblFile = New-Object System.Windows.Forms.Label
$lblFile.Text = "文件"
$lblFile.AutoSize = $false
$lblFile.Location = New-Object System.Drawing.Point(14, 53)
$lblFile.Size = New-Object System.Drawing.Size(36, 20)
$lblFile.ForeColor = $C_DIM
$selPanel.Controls.Add($lblFile)

$txtFile = New-Object System.Windows.Forms.TextBox
$txtFile.Location = New-Object System.Drawing.Point(52, 50)
$txtFile.Size = New-Object System.Drawing.Size(438, 24)
$txtFile.BackColor = $C_PANEL2
$txtFile.ForeColor = $C_TEXT
$txtFile.BorderStyle = "FixedSingle"
$txtFile.ReadOnly = $true
$selPanel.Controls.Add($txtFile)

$btnBrowse = New-Object System.Windows.Forms.Button
$btnBrowse.Text = "浏览…"
$btnBrowse.Location = New-Object System.Drawing.Point(498, 48)
$btnBrowse.Size = New-Object System.Drawing.Size(76, 28)
Set-ButtonStyle $btnBrowse $C_PANEL2
$selPanel.Controls.Add($btnBrowse)

$btnClear = New-Object System.Windows.Forms.Button
$btnClear.Text = "清除"
$btnClear.Location = New-Object System.Drawing.Point(580, 48)
$btnClear.Size = New-Object System.Drawing.Size(64, 28)
Set-ButtonStyle $btnClear $C_PANEL2
$selPanel.Controls.Add($btnClear)

$lblProblem = New-Object System.Windows.Forms.Label
$lblProblem.Text = "题目"
$lblProblem.AutoSize = $false
$lblProblem.Location = New-Object System.Drawing.Point(14, 89)
$lblProblem.Size = New-Object System.Drawing.Size(36, 20)
$lblProblem.ForeColor = $C_DIM
$selPanel.Controls.Add($lblProblem)

$cboProblem = New-Object System.Windows.Forms.ComboBox
$cboProblem.Location = New-Object System.Drawing.Point(52, 86)
$cboProblem.Size = New-Object System.Drawing.Size(96, 24)
Set-ComboStyle $cboProblem
$cboProblem.AutoCompleteMode = "SuggestAppend"
$cboProblem.AutoCompleteSource = "ListItems"
$selPanel.Controls.Add($cboProblem)

$lblLang = New-Object System.Windows.Forms.Label
$lblLang.Text = "语言"
$lblLang.AutoSize = $false
$lblLang.Location = New-Object System.Drawing.Point(164, 89)
$lblLang.Size = New-Object System.Drawing.Size(36, 20)
$lblLang.ForeColor = $C_DIM
$selPanel.Controls.Add($lblLang)

$cboLang = New-Object System.Windows.Forms.ComboBox
$cboLang.Location = New-Object System.Drawing.Point(202, 86)
$cboLang.Size = New-Object System.Drawing.Size(180, 24)
Set-ComboStyle $cboLang
$selPanel.Controls.Add($cboLang)

$lblSource = New-Object System.Windows.Forms.Label
$lblSource.Text = "平台"
$lblSource.AutoSize = $false
$lblSource.Location = New-Object System.Drawing.Point(398, 89)
$lblSource.Size = New-Object System.Drawing.Size(36, 20)
$lblSource.ForeColor = $C_DIM
$selPanel.Controls.Add($lblSource)

$cboSource = New-Object System.Windows.Forms.ComboBox
$cboSource.Location = New-Object System.Drawing.Point(436, 86)
$cboSource.Size = New-Object System.Drawing.Size(110, 24)
$cboSource.DropDownStyle = "DropDownList"
Set-ComboStyle $cboSource
[void]$cboSource.Items.Add("QOJ")
[void]$cboSource.Items.Add("Codeforces")
$cboSource.SelectedIndex = 0
$selPanel.Controls.Add($cboSource)

$lblProbTitle = New-Object System.Windows.Forms.Label
$lblProbTitle.AutoSize = $false
$lblProbTitle.Location = New-Object System.Drawing.Point(14, 118)
$lblProbTitle.Size = New-Object System.Drawing.Size(632, 20)
$lblProbTitle.Font = $fontSmall
$lblProbTitle.Text = ""
$lblProbTitle.ForeColor = $C_DIM
$selPanel.Controls.Add($lblProbTitle)

# ---- 提交按钮与结果 ----
$btnSubmit = New-Object System.Windows.Forms.Button
$btnSubmit.Text = "提 交"
$btnSubmit.Location = New-Object System.Drawing.Point(14, 278)
$btnSubmit.Size = New-Object System.Drawing.Size(132, 42)
$btnSubmit.Font = New-Object System.Drawing.Font("Microsoft YaHei UI", 11, [System.Drawing.FontStyle]::Bold)
Set-ButtonStyle $btnSubmit $C_BLUE
$form.Controls.Add($btnSubmit)

$lblResult = New-Object System.Windows.Forms.Label
$lblResult.AutoSize = $false
$lblResult.Location = New-Object System.Drawing.Point(158, 278)
$lblResult.Size = New-Object System.Drawing.Size(516, 42)
$lblResult.Font = $fontBig
$lblResult.TextAlign = "MiddleLeft"
$lblResult.Text = ""
$form.Controls.Add($lblResult)

$txtOut = New-Object System.Windows.Forms.TextBox
$txtOut.Location = New-Object System.Drawing.Point(14, 328)
$txtOut.Size = New-Object System.Drawing.Size(660, 222)
$txtOut.Multiline = $true
$txtOut.ReadOnly = $true
$txtOut.ScrollBars = "Vertical"
$txtOut.WordWrap = $true
$txtOut.BackColor = [System.Drawing.Color]::FromArgb(0x07, 0x0a, 0x0f)
$txtOut.ForeColor = [System.Drawing.Color]::FromArgb(0x9f, 0xb0, 0xc4)
$txtOut.BorderStyle = "FixedSingle"
$txtOut.Font = $fontMono
$form.Controls.Add($txtOut)

# --------------------------------------------------------------- 输出辅助 ---
function Write-Out {
    param([string]$Text)
    $txtOut.AppendText($Text + "`r`n") | Out-Null
}

function Set-Result {
    param([string]$Text, $Color)
    $lblResult.Text = $Text
    $lblResult.ForeColor = $Color
}

# --------------------------------------------------------------- 连接逻辑 ---
function Update-ProblemTitle {
    if (-not $script:Info) { return }
    $alias = [string]$cboProblem.Text
    $p = $script:Info.problems | Where-Object { $_.alias -eq $alias } | Select-Object -First 1
    if ($p -and $p.title) {
        $lblProbTitle.Text = "$($p.alias) — $($p.title)"
    } elseif ($alias) {
        $lblProbTitle.Text = "$alias"
    } else {
        $lblProbTitle.Text = ""
    }
}

function Load-Context {
    $btnConnect.Enabled = $false
    $form.Cursor = "WaitCursor"
    try {
        $info = Invoke-Api -Path "/api/submit/info" -TimeoutSec 4
        if (-not $info) {
            $lblContest.Text = "连不上服务"
            $lblContest.ForeColor = $C_RED
            $lblMeta.Text = "请确认已启动：双击 gui.bat / start-daemon.vbs"
            Set-Result "未连接" $C_DIM
            return
        }
        $script:Info = $info
        if (-not $info.hasSession) {
            $lblContest.Text = "服务已连接，但还没有导入榜单"
            $lblContest.ForeColor = $C_YELLOW
            $lblMeta.Text = "先在浏览器打开榜单页面导入 .srk.json，或运行 gui.bat 里的「导入榜单」"
            Set-Result "待导入榜单" $C_YELLOW
            $btnSubmit.Enabled = $false
            return
        }

        $mode = if ($info.scoreboardMode -eq "ccpc") { "CCPC 新榜" } else { "ICPC 经典" }
        $lblContest.Text = "$($info.contestTitle)  ·  $mode"
        $lblContest.ForeColor = $C_TEXT

        $phaseTxt = switch ([string]$info.phase) {
            "ready" { "未开始（提交时自动开赛）" }
            "running" { "进行中" }
            "paused" { "已暂停" }
            "finished" { "已结束" }
            default { [string]$info.phase }
        }
        $teamTxt = if ($info.multiTeam) { "多队伍" } else { "队伍：$($info.teamName)" }
        $lblMeta.Text = ("{0} · {1} / {2} · {3}" -f $phaseTxt, (Format-Clock $info.elapsedMs), (Format-Clock $info.durationMs), $teamTxt)
        $btnSubmit.Enabled = $true

        # 队伍下拉（多队伍比赛）
        $script:Participants = @()
        $cboTeam.Items.Clear()
        if ($info.multiTeam) {
            $state = Invoke-Api -Path "/api/state" -TimeoutSec 8
            if ($state -and $state.participants) { $script:Participants = @($state.participants) }
            foreach ($t in $script:Participants) { [void]$cboTeam.Items.Add([string]$t.name) }
            $cboTeam.Visible = $true
            $lblTeam.Visible = $true
            if ($cboTeam.Items.Count -gt 0) {
                # 默认选中当前浏览器身份对应的队伍，避免把自己交成别人队
                $idx = 0
                if ($info.participantId) {
                    for ($i = 0; $i -lt $script:Participants.Count; $i++) {
                        if ([string]$script:Participants[$i].id -eq [string]$info.participantId) { $idx = $i; break }
                    }
                }
                $cboTeam.SelectedIndex = $idx
            }
            $cboSource.Enabled = $false
        } else {
            $cboTeam.Visible = $false
            $lblTeam.Visible = $false
            $cboSource.Enabled = $true
        }
        $lblHintDrop.Location = if ($info.multiTeam) { New-Object System.Drawing.Point(330, 16) } else { New-Object System.Drawing.Point(330, 16) }

        # 题目
        $script:Aliases = @($info.problems | ForEach-Object { [string]$_.alias })
        $cboProblem.Items.Clear()
        foreach ($a in $script:Aliases) { [void]$cboProblem.Items.Add($a) }

        # 语言预设
        $script:LangIds = @()
        $cboLang.Items.Clear()
        $presets = @()
        if ($info.readiness -and $info.readiness.presets) { $presets = @($info.readiness.presets) }
        foreach ($p in $presets) {
            $script:LangIds += [string]$p.id
            [void]$cboLang.Items.Add("$($p.label)")
        }
        if ($cboLang.Items.Count -gt 0) { $cboLang.SelectedIndex = 0 } else { $cboLang.Text = "cpp" }

        # 平台
        $rec = "qoj"
        if ($info.readiness -and $info.readiness.recommendedSource) { $rec = [string]$info.readiness.recommendedSource }
        if ($info.multiTeam -and $info.platform) { $rec = [string]$info.platform }
        $cboSource.SelectedIndex = if ($rec -eq "cf") { 1 } else { 0 }

        if ($info.phase -eq "ready") { Set-Result "准备就绪" $C_DIM } else { Set-Result "" $C_DIM }
    } catch {
        $lblContest.Text = "连接失败：$($_.Exception.Message)"
        $lblContest.ForeColor = $C_RED
        try {
            $logPath = Join-Path $env:TEMP "vp-submit-gui.log"
            [System.IO.File]::AppendAllText($logPath, ("[{0}] {1}`r`n{2}`r`n" -f (Get-Date -Format "s"), $_.Exception.ToString(), $_.ScriptStackTrace))
        } catch { }
    } finally {
        $btnConnect.Enabled = $true
        $form.Cursor = "Default"
    }
}

function Set-SelectedFile {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $txtFile.Text = $Path
    $name = [System.IO.Path]::GetFileName($Path)

    $lang = Get-InferredLanguage -FilePath $Path
    if ($lang) {
        $idx = $script:LangIds.IndexOf($lang)
        if ($idx -ge 0) { $cboLang.SelectedIndex = $idx } else { $cboLang.Text = $lang }
    }

    $prob = Get-InferredProblem -FilePath $Path -Aliases $script:Aliases
    if ($prob) { $cboProblem.Text = $prob }
    Update-ProblemTitle

    $size = (Get-Item -LiteralPath $Path).Length
    $sizeTxt = if ($size -lt 1024) { "$size B" } else { "{0:N1} KB" -f ($size / 1KB) }
    Write-Out ("选中 $name （$sizeTxt）")
}

# --------------------------------------------------------------- 交互逻辑 ---
$btnConnect.Add_Click({ Load-Context })

$txtServer.Add_KeyDown({
        if ($_.KeyCode -eq "Return") { $_.SuppressKeyPress = $true; Load-Context }
    })

$btnBrowse.Add_Click({
        $dlg = New-Object System.Windows.Forms.OpenFileDialog
        $dlg.Title = "选择源码文件"
        $dlg.Filter = "源码 (*.cpp;*.cc;*.cxx;*.c;*.py;*.java;*.rs;*.kt;*.go)|*.cpp;*.cc;*.cxx;*.c;*.py;*.java;*.rs;*.kt;*.go|所有文件 (*.*)|*.*"
        if ($dlg.ShowDialog() -eq "OK") { Set-SelectedFile -Path $dlg.FileName }
    })

$btnClear.Add_Click({
        $txtFile.Text = ""
        Set-Result "" $C_DIM
    })

$cboProblem.Add_SelectedIndexChanged({ Update-ProblemTitle })
$cboProblem.Add_TextChanged({ Update-ProblemTitle })

$form.Add_DragEnter({
        if ($_.Data.GetDataPresent([System.Windows.Forms.DataFormats]::FileDrop)) {
            $_.Effect = [System.Windows.Forms.DragDropEffects]::Copy
        } else {
            $_.Effect = [System.Windows.Forms.DragDropEffects]::None
        }
    })

$form.Add_DragDrop({
        $files = $_.Data.GetData([System.Windows.Forms.DataFormats]::FileDrop)
        if ($files -and $files.Count -gt 0) { Set-SelectedFile -Path $files[0] }
    })

# ---- 提交与结果轮询 ----
$watchTimer = New-Object System.Windows.Forms.Timer
$watchTimer.Interval = 1500

$watchTimer.Add_Tick({
        if (-not $script:WatchingId) { $watchTimer.Stop(); return }
        try {
            $res = Invoke-Api -Path ("/api/submissions/" + [System.Uri]::EscapeDataString($script:WatchingId)) -TimeoutSec 5
        } catch {
            return
        }
        if (-not $res -or -not $res.submission) { return }
        $sub = $res.submission
        if ($sub.pending) {
            Set-Result "评测中…" $C_YELLOW
            return
        }

        $watchTimer.Stop()
        $script:WatchingId = ""
        $verdict = ([string]$sub.verdict).ToUpperInvariant()
        $suffix = ""
        if ($sub.rawVerdict -and ([string]$sub.rawVerdict) -ne $verdict) { $suffix = " ($($sub.rawVerdict))" }

        if ($verdict -eq "AC") {
            Set-Result "✓ Accepted（$($sub.problem) · $(Format-Clock $sub.contestTimeMs)）" $C_GREEN
        } elseif ($verdict -eq "CE") {
            Set-Result "! Compile Error（不计罚时）" $C_YELLOW
        } else {
            Set-Result "✗ $verdict$suffix" $C_RED
        }
        Write-Out ("结果：$verdict$suffix  题号 $($sub.problem)  时刻 $(Format-Clock $sub.contestTimeMs)")
        $script:Submitting = $false
        $btnSubmit.Enabled = $true
        $btnSubmit.Text = "提 交"
    })

$btnSubmit.Add_Click({
        if ($script:Submitting) { return }
        Set-Result "" $C_DIM

        $file = [string]$txtFile.Text
        if (-not $file -or -not (Test-Path -LiteralPath $file)) {
            [System.Windows.Forms.MessageBox]::Show("请先选择源码文件（也可以直接把文件拖进窗口）。", "提示", "OK", "Information") | Out-Null
            return
        }
        $stat = Get-Item -LiteralPath $file
        if ($stat.Length -eq 0) {
            [System.Windows.Forms.MessageBox]::Show("源码文件是空的。", "提示", "OK", "Warning") | Out-Null
            return
        }
        if ($stat.Length -gt 512KB) {
            [System.Windows.Forms.MessageBox]::Show("源码文件超过 512 KB 限制。", "提示", "OK", "Warning") | Out-Null
            return
        }
        if (-not $script:Info -or -not $script:Info.hasSession) {
            Load-Context
            if (-not $script:Info -or -not $script:Info.hasSession) {
                [System.Windows.Forms.MessageBox]::Show("还没有连接比赛或导入榜单。", "提示", "OK", "Warning") | Out-Null
                return
            }
        }

        $problem = ([string]$cboProblem.Text).Trim().ToUpperInvariant()
        if (-not $problem) {
            [System.Windows.Forms.MessageBox]::Show("请选择题号（如 A、B、C）。", "提示", "OK", "Warning") | Out-Null
            return
        }
        if ($script:Aliases.Count -gt 0 -and ($script:Aliases -notcontains $problem)) {
            [System.Windows.Forms.MessageBox]::Show("当前比赛没有题号「$problem」，可选：$($script:Aliases -join ', ')。", "提示", "OK", "Warning") | Out-Null
            return
        }

        $source = if ($cboSource.SelectedIndex -eq 1) { "cf" } else { "qoj" }
        $sourceLabel = if ($source -eq "cf") { "Codeforces" } else { "QOJ" }
        $readiness = $null
        if ($script:Info.readiness) { $readiness = $script:Info.readiness.$source }
        if ($readiness -and -not $readiness.ready) {
            [System.Windows.Forms.MessageBox]::Show("$sourceLabel 还没配置好：$($readiness.reason)`r`n`r`n请在浏览器打开榜单页面 →「在线交题 / 提交检测」填写链接与 Cookie。", "$sourceLabel 未就绪", "OK", "Warning") | Out-Null
            return
        }

        $language = ([string]$cboLang.Text).Trim()
        if ($script:LangIds.Count -gt 0 -and $cboLang.SelectedIndex -ge 0) {
            $language = $script:LangIds[$cboLang.SelectedIndex]
            if (-not $language) { $language = ([string]$cboLang.Text).Trim() }
        }
        if (-not $language) { $language = "cpp" }

        $participantId = $null
        if ($script:Info.multiTeam) {
            if ($cboTeam.SelectedIndex -lt 0 -or $script:Participants.Count -eq 0) {
                [System.Windows.Forms.MessageBox]::Show("这是多队伍比赛，请先选择你的队伍。", "提示", "OK", "Warning") | Out-Null
                return
            }
            $participantId = [string]$script:Participants[$cboTeam.SelectedIndex].id
        }

        $script:Submitting = $true
        $btnSubmit.Enabled = $false
        $btnSubmit.Text = "提交中"
        Set-Result "正在提交…" $C_YELLOW
        $form.Cursor = "WaitCursor"
        try {
            $bytes = [System.IO.File]::ReadAllBytes($file)
            $code = [System.Text.Encoding]::UTF8.GetString($bytes)

            $body = @{
                source     = $source
                problem    = $problem
                language   = $language
                code       = $code
                fileName   = [System.IO.Path]::GetFileName($file)
                autoStart  = $true
            }
            if ($participantId) { $body["participantId"] = $participantId }

            $res = Invoke-Api -Path "/api/submit" -Method "POST" -Body $body -TimeoutSec 60
            if (-not $res -or -not $res.submission) { throw "服务端没有返回提交记录。" }

            $sub = $res.submission
            $remote = $res.remote
            $label = if ($remote -and $remote.languageLabel) { $remote.languageLabel } else { $language }
            Write-Out ("已提交 #$($remote.submissionId) · $problem · $label · 比赛时间 $(Format-Clock $sub.contestTimeMs)")
            if ($res.autoStarted) { Write-Out "（VP 计时已随本次提交自动开始）" }
            if ($remote -and $remote.submissionUrl) { Write-Out "链接：$($remote.submissionUrl)" }

            $script:WatchingId = [string]$sub.id
            Set-Result "已提交，等待评测…" $C_YELLOW
            $watchTimer.Start()
        } catch {
            $msg = $_.Exception.Message
            Set-Result "提交失败" $C_RED
            Write-Out "提交失败：$msg"
            [System.Windows.Forms.MessageBox]::Show($msg, "提交失败", "OK", "Error") | Out-Null
            $script:Submitting = $false
            $btnSubmit.Enabled = $true
            $btnSubmit.Text = "提 交"
        } finally {
            $form.Cursor = "Default"
        }
    })

$form.Add_Shown({
        Load-Context
        if ($File -and (Test-Path -LiteralPath $File)) {
            Set-SelectedFile -Path (Resolve-Path -LiteralPath $File).Path
        }
        if (-not $script:Info -or -not $script:Info.hasSession) {
            # 服务可能还没起来，给个明确提示而不是空白
            if (-not $lblContest.Text -or $lblContest.Text -eq "未连接") {
                $lblContest.Text = "未连接"
                $lblContest.ForeColor = $C_DIM
                $lblMeta.Text = "先启动服务（gui.bat），再点「连接」"
            }
            $btnSubmit.Enabled = $false
        }
    })

$form.Add_FormClosed({ $watchTimer.Stop() })

[void]$form.ShowDialog()
