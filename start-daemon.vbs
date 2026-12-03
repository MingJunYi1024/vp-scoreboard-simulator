Option Explicit
' Launch the VP scoreboard daemon (hidden) with a system tray icon.
' Double-click to start. To stop: right-click the tray icon -> Quit, or run stop.bat.
' NOTE: keep this file pure ASCII. WSH reads .vbs as ANSI, so UTF-8 Chinese
' comments can swallow the line break and break the next statement.
Dim shell, fso, baseDir, ps1, cmd
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = baseDir
ps1 = fso.BuildPath(baseDir, "tools\vp-daemon.ps1")
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & ps1 & """"
shell.Run cmd, 0, False
