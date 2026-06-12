$ErrorActionPreference = "Stop"

$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$Port = 4317
$Url = "http://127.0.0.1:$Port/"
$ConfigUrl = "http://127.0.0.1:$Port/api/config"

function Test-GuiReady {
  try {
    $response = Invoke-WebRequest -Uri $ConfigUrl -UseBasicParsing -TimeoutSec 5
    return $response.StatusCode -eq 200
  } catch {
    return $false
  }
}

function Wait-GuiReady {
  param([int]$TimeoutSeconds = 30)

  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)

  while ((Get-Date) -lt $deadline) {
    if (Test-GuiReady) {
      return $true
    }

    Start-Sleep -Milliseconds 500
  }

  return $false
}

Set-Location $Root

if (Test-GuiReady) {
  Write-Host "GUI is already running. Opening $Url"
  Start-Process $Url
  exit 0
}

$listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1

if ($listener) {
  Write-Host "Port $Port is already in use, but the booking GUI did not respond at $Url."
  Write-Host "Close the program using port $Port, then run start-gui.cmd again."
  exit 1
}

if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
  Write-Host "npm.cmd was not found. Please install Node.js first."
  exit 1
}

if (-not (Test-Path (Join-Path $Root "node_modules"))) {
  Write-Host "node_modules is missing. Running npm install once..."
  npm.cmd install
}

Write-Host "Starting GUI in the background..."
Start-Process -FilePath "npm.cmd" -ArgumentList @("run", "gui") -WorkingDirectory $Root -WindowStyle Hidden

if (-not (Wait-GuiReady 30)) {
  Write-Host "GUI did not become ready within 30 seconds."
  Write-Host "Try running: npm run gui"
  exit 1
}

Write-Host "Opening $Url"
Start-Process $Url
