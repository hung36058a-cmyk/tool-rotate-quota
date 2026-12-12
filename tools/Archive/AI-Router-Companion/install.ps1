param([string]$RouterRoot = "$env:USERPROFILE\.gemini\antigravity\scratch\ai-quota-router")
$ErrorActionPreference='Stop'
if (-not (Test-Path (Join-Path $RouterRoot 'start.bat'))) { throw "Router not found: $RouterRoot. Run install.ps1 -RouterRoot with correct path." }
$dest=Join-Path $env:LOCALAPPDATA 'AI-Router-Companion'
New-Item -ItemType Directory -Path $dest -Force | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'companion.ps1'),(Join-Path $PSScriptRoot 'router-events.mjs') -Destination $dest -Force
$startup=[Environment]::GetFolderPath('Startup')
$shell=New-Object -ComObject WScript.Shell
$link=$shell.CreateShortcut((Join-Path $startup 'AI Router Companion.lnk'))
$link.TargetPath=Join-Path $PSHOME 'powershell.exe'
$link.Arguments='-NoProfile -WindowStyle Hidden -STA -File "'+(Join-Path $dest 'companion.ps1')+'" -RouterRoot "'+$RouterRoot+'"'
$link.WorkingDirectory=$dest; $link.Save()
Start-Process $link.TargetPath -ArgumentList $link.Arguments
Write-Host "Installed to $dest. Companion starts at Windows sign-in."
