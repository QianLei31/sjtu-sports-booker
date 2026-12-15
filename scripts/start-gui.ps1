$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$PreferredPort = 4317
$ServerStatePath = Join-Path $Root "output\gui\server.json"
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"

function Test-SjtuGuiPort {
  param([int]$CandidatePort)
  if ($CandidatePort -le 0) { return $false }
  try {
    $response = Invoke-WebRequest -Uri "http://127.0.0.1:$CandidatePort/api/config" -UseBasicParsing -TimeoutSec 2
    if ($response.StatusCode -ne 200) { return $false }
    $json = $response.Content | ConvertFrom-Json
    return ($json.app -eq "sjtu-sports-booking") -or ($null -ne $json.config.baseUrl)
  } catch {
    return $false
  }
}

function Find-ExistingGuiPort {
  $candidates = @($PreferredPort)
  if (Test-Path $ServerStatePath) {
    try {
      $saved = Get-Content $ServerStatePath -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($saved.port -and ($candidates -notcontains [int]$saved.port)) {
        $candidates += [int]$saved.port
      }
    } catch {}
  }
  foreach ($p in $candidates) {
    if (Test-SjtuGuiPort $p) { return $p }
  }
  return 0
}

function Find-FreeLoopbackPort {
  param([int]$StartPort = 4317)
  for ($offset = 0; $offset -lt 15; $offset++) {
    $candidate = $StartPort + $offset
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $candidate)
    try {
      $listener.Start()
      $listener.Stop()
      return $candidate
    } catch {}
  }
  $ephemeral = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
  $ephemeral.Start()
  $assigned = ([System.Net.IPEndPoint]$ephemeral.LocalEndpoint).Port
  $ephemeral.Stop()
  return $assigned
}

Set-Location $Root

$ExistingPort = Find-ExistingGuiPort
if ($ExistingPort -gt 0) {
  $ExistingUrl = "http://127.0.0.1:$ExistingPort/"
  Write-Host "网页端已在运行，正在打开 $ExistingUrl"
  Start-Process $ExistingUrl
  exit 0
}

if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
  Write-Host "未检测到 Node.js (npm)，请先安装 Node.js LTS 版本：https://nodejs.org/" -ForegroundColor Red
  exit 1
}

if (-not (Test-Path (Join-Path $Root "node_modules"))) {
  Write-Host "首次运行：正在自动安装依赖包 (npm install)..." -ForegroundColor Cyan
  & npm.cmd install
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$PlaywrightCache = Join-Path $env:LOCALAPPDATA "ms-playwright"
$HasChromium = (Test-Path $PlaywrightCache) -and (
  @(Get-ChildItem -Path $PlaywrightCache -Filter "chromium*" -Directory -ErrorAction SilentlyContinue).Count -gt 0
)

if (-not $HasChromium) {
  Write-Host "首次运行：正在自动下载内置抢场浏览器内核 (Playwright Chromium)..." -ForegroundColor Cyan
  & npx.cmd playwright install chromium
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$Port = Find-FreeLoopbackPort $PreferredPort
$env:GUI_PORT = "$Port"
$Url = "http://127.0.0.1:$Port/"

Write-Host "正在启动本地服务 ($Url)..."
Start-Process -FilePath "node.exe" -ArgumentList @("src\gui.js") -WorkingDirectory $Root -WindowStyle Hidden

$deadline = (Get-Date).AddSeconds(30)
$ready = $false
while ((Get-Date) -lt $deadline) {
  if (Test-SjtuGuiPort $Port) {
    $ready = $true
    break
  }
  Start-Sleep -Milliseconds 300
}

if (-not $ready) {
  Write-Host "服务在 30 秒内未就绪，请尝试在终端运行: npm run gui" -ForegroundColor Red
  exit 1
}

Start-Process $Url
