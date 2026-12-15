$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Desktop = [Environment]::GetFolderPath("Desktop")
$ShortcutPath = Join-Path $Desktop "SJTU 场馆预约.lnk"
$CmdTarget = Join-Path $Root "start-desktop.cmd"
$ElectronExe = Join-Path $Root "node_modules\electron\dist\electron.exe"

$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut($ShortcutPath)
if (Test-Path $ElectronExe) {
  $Shortcut.TargetPath = $ElectronExe
  $Shortcut.Arguments = "src\electron-main.cjs"
  $Shortcut.IconLocation = "$ElectronExe,0"
} else {
  $Shortcut.TargetPath = $CmdTarget
}
$Shortcut.WorkingDirectory = $Root
$Shortcut.Description = "SJTU 场馆下单与长期预定助手"
$Shortcut.Save()

Write-Host "已在桌面创建快捷方式：$ShortcutPath" -ForegroundColor Green
