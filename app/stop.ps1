# 停止 Workbench：优先用 logs/server.pid，其次按 8765 端口查找。
$ErrorActionPreference = 'SilentlyContinue'
$AppDir = $PSScriptRoot
$LogDir = Join-Path $AppDir 'logs'
$PidFile = Join-Path $LogDir 'server.pid'

$serverPid = $null
if (Test-Path $PidFile) {
  $raw = (Get-Content $PidFile -Raw).Trim()
  if ($raw -match '^\d+$') { $serverPid = [int]$raw }
}

if (-not $serverPid) {
  $listener = Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($listener) { $serverPid = $listener.OwningProcess }
}

if (-not $serverPid) {
  Write-Host "Workbench 没有在运行。"
  exit 0
}

$process = Get-Process -Id $serverPid -ErrorAction SilentlyContinue
if (-not $process) {
  Write-Host "PID $serverPid 已不存在，清理记录。"
  Remove-Item $PidFile -ErrorAction SilentlyContinue
  exit 0
}

Stop-Process -Id $serverPid -Force
Remove-Item $PidFile -ErrorAction SilentlyContinue
Write-Host "Workbench 已停止（PID $serverPid）。"
exit 0
