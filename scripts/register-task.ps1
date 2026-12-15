param(
  [string]$TaskName = "SJTU Badminton Booking",
  [string]$At = "11:55:00",
  [string]$ConfigPath = ""
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$PowerShell = (Get-Command powershell.exe).Source
$Runner = Join-Path $Root "scripts\run-scheduled-task.ps1"
$Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$Runner`" -At `"$At`""

if ($ConfigPath) {
  $ResolvedConfigPath = (Resolve-Path -LiteralPath $ConfigPath).Path
  $Arguments += " -ConfigPath `"$ResolvedConfigPath`""
}

$Action = New-ScheduledTaskAction `
  -Execute $PowerShell `
  -Argument $Arguments `
  -WorkingDirectory $Root

$CurrentUser = "$env:USERDOMAIN\$env:USERNAME"
$LocalZone = [System.TimeZoneInfo]::Local
$ChinaZone = [System.TimeZoneInfo]::FindSystemTimeZoneById("China Standard Time")
$NowShanghai = [System.TimeZoneInfo]::ConvertTimeFromUtc([DateTime]::UtcNow, $ChinaZone)
$TargetShanghai = $NowShanghai.Date.Add([TimeSpan]::Parse($At))
if ($TargetShanghai -le $NowShanghai) {
  $TargetShanghai = $TargetShanghai.AddDays(1)
}
$TargetUtc = [System.TimeZoneInfo]::ConvertTimeToUtc(
  [DateTime]::SpecifyKind($TargetShanghai, [DateTimeKind]::Unspecified),
  $ChinaZone
)
$TargetLocal = [System.TimeZoneInfo]::ConvertTimeFromUtc($TargetUtc, $LocalZone)
$Triggers = @(
  (New-ScheduledTaskTrigger -Daily -At $TargetLocal),
  (New-ScheduledTaskTrigger -AtLogOn -User $CurrentUser)
)
$Settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -WakeToRun `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 30) `
  -MultipleInstances IgnoreNew

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $Action `
  -Trigger $Triggers `
  -Settings $Settings `
  -Description "Run SJTU sports booking automation." `
  -Force | Out-Null

Write-Host "Registered task '$TaskName' at $At daily."
Write-Host "A logon trigger can catch up within 15 minutes if the daily trigger was missed."
Write-Host "This user-level task still requires a Windows login session before it can run."
if ($ConfigPath) {
  Write-Host "Config: $ResolvedConfigPath"
}
