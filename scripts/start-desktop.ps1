$ErrorActionPreference = "Stop"

$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $Root
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"

if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
  Write-Host "npm.cmd was not found. Please install Node.js first."
  exit 1
}

if (-not (Test-Path (Join-Path $Root "node_modules"))) {
  Write-Host "node_modules is missing. Running npm install once..."
  npm.cmd install
}

if (-not (Test-Path (Join-Path $Root "node_modules\electron"))) {
  Write-Host "Electron is missing. Installing it once..."
  npm.cmd install --save-dev electron
}

Write-Host "Starting desktop app..."
Start-Process -FilePath "npm.cmd" -ArgumentList @("run", "desktop") -WorkingDirectory $Root -WindowStyle Hidden
