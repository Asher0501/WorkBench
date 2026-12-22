# Workbench 一键启动：后台启动 serve.mjs，等健康检查通过后打开浏览器。
param([switch]$NoBrowser)

$ErrorActionPreference = 'Stop'
$AppDir = $PSScriptRoot
$Url = 'http://127.0.0.1:8765'
$Serve = Join-Path $AppDir 'serve.mjs'
$LogDir = Join-Path $AppDir 'logs'
$PidFile = Join-Path $LogDir 'server.pid'
$OutLog = Join-Path $LogDir 'serve.out.log'
$ErrLog = Join-Path $LogDir 'serve.err.log'

function Test-Workbench {
  try {
    $response = Invoke-WebRequest -UseBasicParsing -Uri "$Url/api/health" -TimeoutSec 1
    return $response.StatusCode -eq 200
  } catch {
    return $false
  }
}

function Open-Workbench {
  if (-not $NoBrowser) {
    Start-Process $Url | Out-Null
  }
}

if (Test-Workbench) {
  Write-Host "Workbench 已在运行：$Url"
  Open-Workbench
  exit 0
}

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Host "未找到 node.exe。请确认 Node.js 已安装，并且 node 在 PATH 里。" -ForegroundColor Red
  exit 1
}

$listener = Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($listener) {
  Write-Host "端口 8765 已被 PID $($listener.OwningProcess) 占用，但不是 Workbench（健康检查失败）。" -ForegroundColor Red
  Write-Host "请先关闭占用程序，或检查 app/logs/serve.err.log。" -ForegroundColor Yellow
  exit 1
}

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
Set-Content -Path $OutLog -Value '' -Encoding UTF8
Set-Content -Path $ErrLog -Value '' -Encoding UTF8

Write-Host "正在启动 Workbench..."
$process = Start-Process -FilePath $node.Source -ArgumentList @($Serve) -WorkingDirectory $AppDir `
  -WindowStyle Hidden -RedirectStandardOutput $OutLog -RedirectStandardError $ErrLog -PassThru
Set-Content -Path $PidFile -Value $process.Id -Encoding ASCII

$ready = $false
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 500
  if (Test-Workbench) { $ready = $true; break }
}

if (-not $ready) {
  Write-Host "启动失败。错误日志：$ErrLog" -ForegroundColor Red
  if (Get-Process -Id $process.Id -ErrorAction SilentlyContinue) {
    Stop-Process -Id $process.Id -Force
  }
  Remove-Item $PidFile -ErrorAction SilentlyContinue
  exit 1
}

Write-Host "Workbench 已启动：$Url"
Open-Workbench
exit 0
