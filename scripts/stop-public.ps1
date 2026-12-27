$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$logs = Join-Path $root 'logs'
$statePath = Join-Path $logs 'public-state.json'
$urlPath = Join-Path $logs 'public-url.txt'
$stopMarker = Join-Path $logs 'public-stop.flag'

function Test-SameProcess([int]$ProcessId, [string]$StartedAt) {
  $p = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
  if (-not $p) { return $false }
  try {
    $actual = $p.StartTime.ToUniversalTime()
    $expected = [datetime]::Parse($StartedAt, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime()
    return [math]::Abs(($actual - $expected).TotalSeconds) -lt 2
  } catch {
    return $false
  }
}

if (-not (Test-Path -LiteralPath $statePath)) {
  Write-Host 'No public tunnel state file was found. Nothing to stop.'
  exit 0
}

try {
  $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
} catch {
  Write-Host 'The public tunnel state file is unreadable. Remove logs\public-state.json if the tunnel is already closed.'
  exit 1
}

Set-Content -LiteralPath $stopMarker -Value 'stopping' -Encoding ASCII -ErrorAction SilentlyContinue

if ($state.serverStartedByScript -and $state.serverPid) {
  if (Test-SameProcess ([int]$state.serverPid) ([string]$state.serverStartedAt)) {
    Write-Host "Stopping local Anubis Live server (PID $($state.serverPid))..."
    Stop-Process -Id ([int]$state.serverPid) -Force -ErrorAction SilentlyContinue
  }
}
if ($state.tunnelPid) {
  if (Test-SameProcess ([int]$state.tunnelPid) ([string]$state.tunnelStartedAt)) {
    Write-Host "Stopping public tunnel (PID $($state.tunnelPid))..."
    Stop-Process -Id ([int]$state.tunnelPid) -Force -ErrorAction SilentlyContinue
  }
}

Remove-Item -LiteralPath $statePath, $urlPath -ErrorAction SilentlyContinue
Write-Host 'Public tunnel stopped.'
