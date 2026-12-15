param(
  [string]$At = "11:55:00",
  [string]$ConfigPath = "",
  [int]$LateWindowMinutes = 15,
  [switch]$CheckOnly
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$env:TZ = "Asia/Shanghai"
$Zone = [System.TimeZoneInfo]::FindSystemTimeZoneById("China Standard Time")
$UtcNow = [DateTime]::UtcNow
$ShanghaiNow = [System.TimeZoneInfo]::ConvertTimeFromUtc($UtcNow, $Zone)
$ScheduledTime = $ShanghaiNow.Date.Add([TimeSpan]::Parse($At))
$LatestStart = $ScheduledTime.AddMinutes([Math]::Max(0, $LateWindowMinutes))

if ($ShanghaiNow -lt $ScheduledTime.AddSeconds(-30)) {
  Write-Host "Skipped: login/startup trigger arrived before today's Shanghai scheduled time $At."
  exit 0
}

if ($ShanghaiNow -gt $LatestStart) {
  Write-Host "Skipped: current Shanghai time is outside the late-start window ending at $($LatestStart.ToString('HH:mm:ss'))."
  exit 0
}

if ($CheckOnly) {
  Write-Host "Ready: current time is inside the scheduled execution window."
  exit 0
}

$Npm = (Get-Command npm.cmd).Source
$Arguments = @("run", "book")

if ($ConfigPath) {
  $ResolvedConfigPath = (Resolve-Path -LiteralPath $ConfigPath).Path
  $Arguments += @("--", "--config", $ResolvedConfigPath)
}

Push-Location $Root

try {
  & $Npm @Arguments
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
