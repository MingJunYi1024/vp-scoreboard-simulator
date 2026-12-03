Option Explicit
' Launch the server hidden in the background (no tray icon).
' The browser still opens. To stop: run stop.bat.
' NOTE: keep this file pure ASCII (see start-daemon.vbs for the reason).
Dim shell, fso, baseDir
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = baseDir
shell.Run "cmd /c node server.js --open", 0, False
