<#
  Installs the OmniX MT5 agent on the Windows MT5 server. Run once, in PowerShell as Administrator:

    powershell -NoProfile -ExecutionPolicy Bypass -File .\Install-OmniXAgent.ps1

  It copies the agent to C:\OmniX\agent, asks for the agent token (typed here, saved only in
  C:\OmniX\agent\token.txt, readable by this Windows user and Administrators), and registers a
  scheduled task that starts the agent when this user signs in. MT5 terminals need a signed-in
  desktop, so set Windows to sign this user in automatically after a restart.
#>
#Requires -RunAsAdministrator
$ErrorActionPreference = 'Stop'
$dest = 'C:\OmniX\agent'
New-Item -ItemType Directory -Force -Path $dest, 'C:\OmniX\terminals', 'C:\OmniX\template' | Out-Null
Copy-Item -Force (Join-Path $PSScriptRoot 'OmniXAgent.ps1') $dest
if (-not (Test-Path "$dest\config.json")) {
  Copy-Item (Join-Path $PSScriptRoot 'config.example.json') "$dest\config.json"
  Write-Host "Created $dest\config.json. Check apiUrl and the chart symbols in it."
}

$secure = Read-Host 'Paste the agent token from CRM > Store settings > MT5 server agents' -AsSecureString
$token = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
if (-not $token.StartsWith('omxa_')) { throw 'That does not look like an agent token (it starts with omxa_).' }
Set-Content -LiteralPath "$dest\token.txt" -Value $token -NoNewline -Encoding ASCII
$user = "$env:USERDOMAIN\$env:USERNAME"
icacls "$dest\token.txt" /inheritance:r /grant:r "${user}:(R,W)" "Administrators:(F)" | Out-Null

if (-not (Test-Path 'C:\OmniX\template\terminal64.exe')) {
  Write-Warning @'
C:\OmniX\template has no MT5 yet. Copy a clean MetaTrader 5 installation folder there
(terminal64.exe, MQL5, Config ...). Start it once with /portable, then under Tools > Options >
Expert Advisors tick "Allow algorithmic trading" and add the CRM address under
"Allow WebRequest for listed URL", so every client terminal copied from it has the same settings.
'@
}

$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$dest\OmniXAgent.ps1`" -Config `"$dest\config.json`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'OmniX MT5 agent' -Action $action -Trigger $trigger -Settings $settings `
  -User $user -RunLevel Highest -Force | Out-Null
Start-ScheduledTask -TaskName 'OmniX MT5 agent'
Write-Host 'The OmniX MT5 agent is running. Its log is C:\OmniX\agent\agent.log.'
