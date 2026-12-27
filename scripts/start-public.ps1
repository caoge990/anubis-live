$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$logs = Join-Path $root 'logs'
$tools = Join-Path $root 'tools'
$statePath = Join-Path $logs 'public-state.json'
$urlPath = Join-Path $logs 'public-url.txt'
$stopMarker = Join-Path $logs 'public-stop.flag'
$tunnelEntry = Join-Path $tools 'tunnelmole-client\node_modules\tunnelmole\dist\bin\tunnelmole.js'
$tunnelHome = Join-Path $tools 'tunnelmole-home'

New-Item -ItemType Directory -Force -Path $logs, $tunnelHome | Out-Null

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

function Get-ListenerPid([int]$PortToCheck) {
  $line = netstat -ano -p tcp | Where-Object { $_ -match 'LISTENING' -and $_ -match (':' + $PortToCheck + '\s') } | Select-Object -First 1
  if (-not $line) { return $null }
  $parts = $line.Trim() -split '\s+'
  if ($parts.Length -ge 5) { return [int]$parts[4] }
  return $null
}

function Test-AnubisHealth([int]$PortToCheck) {
  try {
    $health = Invoke-RestMethod -Uri "http://127.0.0.1:$PortToCheck/api/health" -TimeoutSec 3
    return ($null -ne $health -and $health.ok -eq $true)
  } catch {
    return $false
  }
}

# Do not start a second tunnel if this script already has one running.
if (Test-Path -LiteralPath $statePath) {
  try {
    $existing = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    if ($existing.tunnelPid -and (Test-SameProcess ([int]$existing.tunnelPid) ([string]$existing.tunnelStartedAt))) {
      Write-Host ''
      Write-Host 'A public tunnel is already running.' -ForegroundColor Cyan
      Write-Host ("  Mobile: " + $existing.mobileUrl)
      Write-Host ("  Public: " + $existing.publicUrl)
      Write-Host 'Run stop-public.cmd first if you want to restart it.'
      exit 0
    }
  } catch {
    # Ignore a stale/corrupt state file and continue.
  }
}
Remove-Item -LiteralPath $statePath, $urlPath, $stopMarker -ErrorAction SilentlyContinue

$port = 8787
if ($env:PORT) {
  try { $port = [int]$env:PORT } catch { Write-Host "Invalid PORT value: $env:PORT" -ForegroundColor Red; exit 1 }
}
if ($port -lt 1 -or $port -gt 65535) { Write-Host "PORT must be between 1 and 65535." -ForegroundColor Red; exit 1 }

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Write-Host 'Node.js was not found in PATH.' -ForegroundColor Red; exit 1 }
if (-not (Test-Path -LiteralPath $tunnelEntry)) { Write-Host "Tunnelmole client not found: $tunnelEntry" -ForegroundColor Red; exit 1 }

$server = $null
$tunnel = $null
$serverStarted = $false
$tunnelOut = Join-Path $logs 'public-tunnel.out.log'
$tunnelErr = Join-Path $logs 'public-tunnel.err.log'
$serverOut = Join-Path $logs 'public-server.out.log'
$serverErr = Join-Path $logs 'public-server.err.log'

try {
  $listenerPid = Get-ListenerPid $port
  if ($listenerPid) {
    if (-not (Test-AnubisHealth $port)) {
      Write-Host "Port $port is already used by another program (PID $listenerPid)." -ForegroundColor Red
      Write-Host 'Close that program, or set PORT to another port before starting.'
      exit 1
    }
    Write-Host "Reusing the running Anubis Live server on port $port."
  } else {
    Remove-Item -LiteralPath $serverOut, $serverErr -ErrorAction SilentlyContinue
    $env:HOST = '127.0.0.1'
    $env:PORT = [string]$port
    Write-Host "Starting Anubis Live on http://127.0.0.1:$port ..."
    $server = Start-Process -FilePath $node -ArgumentList @('server\index.js') -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $serverOut -RedirectStandardError $serverErr -PassThru
    $serverStarted = $true
    $ready = $false
    for ($i = 0; $i -lt 120; $i++) {
      Start-Sleep -Milliseconds 500
      if ($server.HasExited) { break }
      if (Test-AnubisHealth $port) { $ready = $true; break }
    }
    if (-not $ready) {
      Write-Host 'The local Anubis Live server did not become ready.' -ForegroundColor Red
      if (Test-Path -LiteralPath $serverErr) { Get-Content -LiteralPath $serverErr -ErrorAction SilentlyContinue | Select-Object -Last 8 }
      exit 1
    }
    Write-Host 'Local server is ready.'
  }

  Remove-Item -LiteralPath $tunnelOut, $tunnelErr -ErrorAction SilentlyContinue
  $oldUserProfile = $env:USERPROFILE
  $oldHome = $env:HOME
  $oldTelemetry = $env:TUNNELMOLE_TELEMETRY
  try {
    $env:USERPROFILE = $tunnelHome
    $env:HOME = $tunnelHome
    $env:TUNNELMOLE_TELEMETRY = '0'
    $tunnel = Start-Process -FilePath $node -ArgumentList @($tunnelEntry, [string]$port) -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $tunnelOut -RedirectStandardError $tunnelErr -PassThru
  } finally {
    $env:USERPROFILE = $oldUserProfile
    $env:HOME = $oldHome
    $env:TUNNELMOLE_TELEMETRY = $oldTelemetry
  }

  $url = $null
  Write-Host 'Requesting the public URL (this can take a little while)...'
  for ($i = 0; $i -lt 240; $i++) {
    Start-Sleep -Milliseconds 500
    if ($tunnel.HasExited) { break }
    $text = ''
    if (Test-Path -LiteralPath $tunnelOut) { $text += (Get-Content -LiteralPath $tunnelOut -Raw -ErrorAction SilentlyContinue) }
    if (Test-Path -LiteralPath $tunnelErr) { $text += (Get-Content -LiteralPath $tunnelErr -Raw -ErrorAction SilentlyContinue) }
    $match = [regex]::Match([string]$text, 'https://[A-Za-z0-9-]+\.tunnelmole\.net')
    if ($match.Success) { $url = $match.Value; break }
  }
  if (-not $url) {
    Write-Host 'Could not create the public tunnel. The tunnel client output was:' -ForegroundColor Red
    if (Test-Path -LiteralPath $tunnelOut) { Get-Content -LiteralPath $tunnelOut -ErrorAction SilentlyContinue | Select-Object -Last 12 }
    if (Test-Path -LiteralPath $tunnelErr) { Get-Content -LiteralPath $tunnelErr -ErrorAction SilentlyContinue | Select-Object -Last 12 }
    exit 1
  }

  $publicUrl = "$url/?poll=1"
  $mobileUrl = "$url/mobile?poll=1"
  $state = [ordered]@{
    port = $port
    tunnelPid = [int]$tunnel.Id
    tunnelStartedAt = $tunnel.StartTime.ToUniversalTime().ToString('o')
    serverPid = $(if ($serverStarted -and $server) { [int]$server.Id } else { $null })
    serverStartedAt = $(if ($serverStarted -and $server) { $server.StartTime.ToUniversalTime().ToString('o') } else { $null })
    serverStartedByScript = $serverStarted
    tunnelUrl = $url
    publicUrl = $publicUrl
    mobileUrl = $mobileUrl
    startedAt = (Get-Date).ToUniversalTime().ToString('o')
  }
  $state | ConvertTo-Json | Set-Content -LiteralPath $statePath -Encoding UTF8
  @(
    "mobile_url=$mobileUrl"
    "public_url=$publicUrl"
    "tunnel_url=$url"
    "local_url=http://127.0.0.1:$port/mobile"
    "started_at=" + $state.startedAt
  ) | Set-Content -LiteralPath $urlPath -Encoding UTF8

  Write-Host ''
  Write-Host 'Public mobile URL is ready (works on cellular / another Wi-Fi):' -ForegroundColor Green
  Write-Host "  $mobileUrl" -ForegroundColor Cyan
  Write-Host ''
  Write-Host 'General public URL (desktop stays desktop, phone opens /mobile):'
  Write-Host "  $publicUrl"
  Write-Host ''
  Write-Host "Saved to: $urlPath"
  Write-Host 'The URL is temporary and changes every time the tunnel restarts.'
  Write-Host 'Keep this window open. Press Ctrl+C, or run stop-public.cmd, to stop.'
  Write-Host ''

  while (-not $tunnel.HasExited) {
    Start-Sleep -Seconds 1
  }
  if (Test-Path -LiteralPath $stopMarker) {
    Remove-Item -LiteralPath $stopMarker -ErrorAction SilentlyContinue
    Write-Host 'Public tunnel stopped.'
    exit 0
  } else {
    Write-Host 'Tunnel client exited unexpectedly. Check logs\public-tunnel.err.log.' -ForegroundColor Red
    exit 1
  }
} finally {
  if ($tunnel -and -not $tunnel.HasExited) {
    try { Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue } catch {}
  }
  if ($serverStarted -and $server -and -not $server.HasExited) {
    try { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue } catch {}
  }
  if (Test-Path -LiteralPath $statePath) {
    try {
      $current = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
      if ($tunnel -and $current.tunnelPid -eq [int]$tunnel.Id) {
        Remove-Item -LiteralPath $statePath, $urlPath -ErrorAction SilentlyContinue
      }
    } catch {}
  }
}
