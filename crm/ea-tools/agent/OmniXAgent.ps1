<#
  OmniX MT5 agent (ADR 0031, docs/integrations/mt5-agent.md).

  Runs on our Windows MT5 server. Every few seconds it asks the CRM for work:
    install  copy a portable MT5 terminal for the client's account, put the EA and its preset in it,
             sign in to the account and start the EA with the client's licence key;
    stop     close that account's terminal.
  It reports each account's state back and sends a heartbeat every minute with the accounts whose
  terminal is running, so the CRM can set up again any terminal that died.

  Usage:  powershell -NoProfile -ExecutionPolicy Bypass -File OmniXAgent.ps1 -Config C:\OmniX\agent\config.json
  The agent token (omxa_...) lives in its own file (config "tokenFile"), never in this script.
  Passwords are written only to the start-up file MT5 needs, which is deleted once the terminal
  has signed in, and never to the log.
#>
[CmdletBinding()]
param(
  [string]$Config = (Join-Path $PSScriptRoot 'config.json'),
  # Do one round of work and exit (for testing the set-up).
  [switch]$Once
)

Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$cfg = Get-Content -Raw -LiteralPath $Config | ConvertFrom-Json
$api = $cfg.apiUrl.TrimEnd('/') + '/api/v1'
$token = (Get-Content -Raw -LiteralPath $cfg.tokenFile).Trim()
if (-not $token.StartsWith('omxa_')) { throw "The token in $($cfg.tokenFile) does not look like an agent token (omxa_...)." }
$headers = @{ Authorization = "Bearer $token" }
$root = $cfg.root
$terminals = Join-Path $root 'terminals'
$cache = Join-Path $root 'agent\files'
$statePath = Join-Path $root 'agent\state.json'
$logPath = Join-Path $root 'agent\agent.log'
New-Item -ItemType Directory -Force -Path $terminals, $cache | Out-Null

function Write-Log([string]$msg) {
  $line = '{0:u}  {1}' -f (Get-Date).ToUniversalTime(), $msg
  Write-Host $line
  if ((Test-Path $logPath) -and (Get-Item $logPath).Length -gt 5MB) {
    Move-Item -Force $logPath "$logPath.1"
  }
  Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8
}

# accountId -> login, so the heartbeat knows which terminal belongs to which account.
function Get-State {
  if (Test-Path $statePath) {
    $s = @{}
    (Get-Content -Raw -LiteralPath $statePath | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $s[$_.Name] = $_.Value }
    return $s
  }
  return @{}
}
function Save-State($s) { $s | ConvertTo-Json | Set-Content -LiteralPath $statePath -Encoding UTF8 }

function Invoke-Api([string]$method, [string]$path, $body = $null) {
  $req = @{ Method = $method; Uri = "$api$path"; Headers = $headers; UseBasicParsing = $true; TimeoutSec = 60 }
  if ($null -ne $body) {
    $req.ContentType = 'application/json'
    $req.Body = [Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Depth 5 -Compress))
  }
  return Invoke-RestMethod @req
}

function Send-Status([string]$accountId, [string]$status, [string]$note) {
  $body = @{ status = $status }
  if ($note) { $body.note = $note.Substring(0, [Math]::Min(500, $note.Length)) }
  try { Invoke-Api 'POST' "/agent/accounts/$accountId/status" $body | Out-Null }
  catch { Write-Log "could not report $status for ${accountId}: $($_.Exception.Message)" }
}

function Get-TerminalDir([string]$login) { Join-Path $terminals $login }

function Get-TerminalProcess([string]$login) {
  $exe = Join-Path (Get-TerminalDir $login) 'terminal64.exe'
  Get-Process -Name terminal64 -ErrorAction SilentlyContinue | Where-Object {
    try { $_.Path -eq $exe } catch { $false }
  }
}

function Stop-Terminal([string]$login) {
  $p = Get-TerminalProcess $login
  if (-not $p) { return }
  foreach ($x in $p) {
    $null = $x.CloseMainWindow()
    if (-not $x.WaitForExit(15000)) { Stop-Process -Id $x.Id -Force }
  }
}

# Downloads a file once; returns its local path.
function Get-AgentFile([string]$fileId) {
  $path = Join-Path $cache $fileId
  if (-not (Test-Path $path)) {
    $tmp = "$path.part"
    Invoke-WebRequest -Uri "$api/agent/files/$fileId" -Headers $headers -OutFile $tmp -UseBasicParsing -TimeoutSec 300
    Move-Item -Force $tmp $path
  }
  return $path
}

function Test-Zip([string]$path) {
  $fs = [IO.File]::OpenRead($path)
  try { $b = New-Object byte[] 2; $null = $fs.Read($b, 0, 2); return ($b[0] -eq 0x50 -and $b[1] -eq 0x4B) }
  finally { $fs.Dispose() }
}

# Puts the EA in MQL5\Experts\OmniX\<slug>.ex5. A zip may also carry MQL5\Include, Libraries, etc.
function Install-Ea([string]$mql5, [string]$slug, [string]$file) {
  $dest = Join-Path $mql5 'Experts\OmniX'
  New-Item -ItemType Directory -Force -Path $dest | Out-Null
  $target = Join-Path $dest "$slug.ex5"
  if (Test-Zip $file) {
    $tmp = Join-Path $env:TEMP ("omnix-" + [guid]::NewGuid())
    Expand-Archive -LiteralPath $file -DestinationPath $tmp -Force
    try {
      $inner = Get-ChildItem -Path $tmp -Directory -Recurse | Where-Object Name -eq 'MQL5' | Select-Object -First 1
      if ($inner) { Copy-Item -Recurse -Force (Join-Path $inner.FullName '*') $mql5 }
      $ex5 = Get-ChildItem -Path $tmp -Filter *.ex5 -Recurse | Select-Object -First 1
      if (-not $ex5) { throw 'The EA zip has no .ex5 file.' }
      Copy-Item -Force $ex5.FullName $target
    } finally { Remove-Item -Recurse -Force $tmp }
  } else {
    Copy-Item -Force $file $target
  }
}

# Writes MQL5\Presets\omnix-<slug>.set: the product preset (if any) with the licence key filled in.
function Write-Preset([string]$mql5, [string]$slug, [string]$presetFile, [string]$key) {
  $dir = Join-Path $mql5 'Presets'
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $name = "omnix-$slug.set"
  $lines = @()
  if ($presetFile) { $lines = @(Get-Content -LiteralPath $presetFile) }
  $inputName = $cfg.licenceInput
  if ($key) {
    $found = $false
    $lines = @($lines | ForEach-Object {
        if ($_ -match "^\s*$([regex]::Escape($inputName))\s*=") { $found = $true; "$inputName=$key" } else { $_ }
      })
    if (-not $found) { $lines += "$inputName=$key" }
  }
  # MT5 writes .set files as UTF-16 LE; it reads that best.
  Set-Content -LiteralPath (Join-Path $dir $name) -Value $lines -Encoding Unicode
  return $name
}

function Get-Chart([string]$slug) {
  $s = $cfg.symbols.PSObject.Properties[$slug]
  if ($s) { return @{ symbol = $s.Value.symbol; period = $s.Value.period } }
  return @{ symbol = $cfg.defaultSymbol; period = $cfg.defaultPeriod }
}

function Install-Account($job, $state) {
  $login = [string]$job.login
  if ($login -notmatch '^\d{3,20}$') { throw "Unexpected account number '$login'." }
  if (-not $job.product) { throw 'The job has no EA.' }
  if (-not $job.product.eaFileId) { throw "No EA file has been uploaded for $($job.product.name) yet." }
  Send-Status $job.accountId 'installing' $null
  Stop-Terminal $login
  $dir = Get-TerminalDir $login
  if (-not (Test-Path (Join-Path $dir 'terminal64.exe'))) {
    Write-Log "creating terminal for $login"
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    Copy-Item -Recurse -Force (Join-Path $cfg.templateTerminal '*') $dir
  }
  $mql5 = Join-Path $dir 'MQL5'
  $slug = [string]$job.product.slug
  Install-Ea $mql5 $slug (Get-AgentFile $job.product.eaFileId)
  $presetFile = $null
  if ($job.product.presetFileId) { $presetFile = Get-AgentFile $job.product.presetFileId }
  $preset = Write-Preset $mql5 $slug $presetFile $job.licenceKey
  $chart = Get-Chart $slug

  $ini = Join-Path $dir 'omnix-start.ini'
  @(
    '[Common]'
    "Login=$login"
    "Password=$($job.password)"
    "Server=$($job.server)"
    'KeepPrivate=1'
    'NewsEnable=0'
    '[Experts]'
    'AllowLiveTrading=1'
    'AllowDllImport=0'
    'Enabled=1'
    '[StartUp]'
    "Expert=OmniX\$slug"
    "ExpertParameters=$preset"
    "Symbol=$($chart.symbol)"
    "Period=$($chart.period)"
  ) | Set-Content -LiteralPath $ini -Encoding Unicode

  Write-Log "starting $($job.product.name) on $login ($($job.server))"
  $p = Start-Process -FilePath (Join-Path $dir 'terminal64.exe') -ArgumentList '/portable', "/config:`"$ini`"" -WorkingDirectory $dir -PassThru
  try {
    Start-Sleep -Seconds 45
    if ($p.HasExited) { throw "MT5 closed straight away (exit code $($p.ExitCode)). Check the server name and password." }
  } finally {
    # MT5 has read it by now; the password must not stay on disk.
    Remove-Item -Force -ErrorAction SilentlyContinue $ini
  }
  $state[$job.accountId] = $login
  Save-State $state
  Send-Status $job.accountId 'running' $null
  Write-Log "running on $login"
}

function Invoke-Jobs {
  $state = Get-State
  $jobs = @(Invoke-Api 'GET' '/agent/jobs')
  foreach ($job in $jobs) {
    try {
      if ($job.action -eq 'install') {
        Install-Account $job $state
      } elseif ($job.action -eq 'stop') {
        Write-Log "stopping $($job.login)"
        Stop-Terminal ([string]$job.login)
        $state.Remove($job.accountId)
        Save-State $state
        Send-Status $job.accountId 'stopped' $null
      }
    } catch {
      $msg = $_.Exception.Message
      Write-Log "job for $($job.login) failed: $msg"
      Send-Status $job.accountId 'error' $msg
    }
  }
}

function Send-Heartbeat {
  $state = Get-State
  $running = @($state.Keys | Where-Object { Get-TerminalProcess $state[$_] })
  Invoke-Api 'POST' '/agent/heartbeat' @{ running = $running } | Out-Null
}

Write-Log "agent started; CRM $api"
$lastBeat = [datetime]::MinValue
while ($true) {
  try {
    Invoke-Jobs
    if (((Get-Date) - $lastBeat).TotalSeconds -ge 60) {
      Send-Heartbeat
      $lastBeat = Get-Date
    }
  } catch {
    Write-Log "round failed: $($_.Exception.Message)"
  }
  if ($Once) { break }
  Start-Sleep -Seconds ([int]$cfg.pollSeconds)
}
