$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $Root

if (-not (Test-Path (Join-Path $Root "src\electron-main.cjs"))) {
  Write-Host "未找到程序核心文件，请先将压缩包完整解压到普通文件夹后再双击运行！" -ForegroundColor Red
  exit 1
}

Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"

if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
  Write-Host "未检测到 Node.js (npm)，请先安装 Node.js LTS 版本：https://nodejs.org/" -ForegroundColor Red
  exit 1
}

if (-not (Test-Path (Join-Path $Root "node_modules"))) {
  Write-Host "首次运行：正在自动安装依赖包 (npm install)，请稍候..." -ForegroundColor Cyan
  & npm.cmd install
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if (-not (Test-Path (Join-Path $Root "node_modules\electron\dist\electron.exe"))) {
  Write-Host "正在补装桌面端组件 (Electron)..." -ForegroundColor Cyan
  & npm.cmd install --save-dev electron
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$PlaywrightCache = Join-Path $env:LOCALAPPDATA "ms-playwright"
$HasChromium = (Test-Path $PlaywrightCache) -and (
  @(Get-ChildItem -Path $PlaywrightCache -Filter "chromium*" -Directory -ErrorAction SilentlyContinue).Count -gt 0
)

if (-not $HasChromium) {
  Write-Host "首次运行：正在自动下载内置抢场浏览器内核 (Playwright Chromium)，只需一次，请稍候..." -ForegroundColor Cyan
  & npx.cmd playwright install chromium
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

Write-Host "正在打开 SJTU 场馆下单与预定桌面端..." -ForegroundColor Green
$ElectronExe = Join-Path $Root "node_modules\electron\dist\electron.exe"
Start-Process -FilePath $ElectronExe -ArgumentList @("src\electron-main.cjs") -WorkingDirectory $Root
