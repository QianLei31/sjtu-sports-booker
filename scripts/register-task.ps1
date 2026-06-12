param(
  [string]$TaskName = "SJTU Badminton Booking",
  [string]$At = "11:55:00",
  [string]$ConfigPath = ""
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$Npm = (Get-Command npm.cmd).Source
$Arguments = "run book"

if ($ConfigPath) {
  $ResolvedConfigPath = (Resolve-Path -LiteralPath $ConfigPath).Path
  $Arguments = "run book -- --config `"$ResolvedConfigPath`""
}

$Action = New-ScheduledTaskAction `
  -Execute $Npm `
  -Argument $Arguments `
  -WorkingDirectory $Root

$Trigger = New-ScheduledTaskTrigger -Daily -At $At
$Settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $Action `
  -Trigger $Trigger `
  -Settings $Settings `
  -Description "Run SJTU sports booking automation." `
  -Force | Out-Null

Write-Host "Registered task '$TaskName' at $At daily."
if ($ConfigPath) {
  Write-Host "Config: $ResolvedConfigPath"
}
