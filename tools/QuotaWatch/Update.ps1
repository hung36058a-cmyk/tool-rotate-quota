param([switch]$BuildOnly, [switch]$LogStages)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
Set-Location -LiteralPath $root
function Write-RouterUpdateStage([string]$Stage) {
    if ($LogStages) {
        Add-Content -LiteralPath (Join-Path $root 'data\hoa-sen-update.log') -Value $Stage -Encoding Ascii
    }
}
Write-RouterUpdateStage 'locate-node'
$node = (Get-Command node.exe -CommandType Application).Source
$compiler = Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$dest = Join-Path $root 'data\QuotaWatch.exe'
$old = Join-Path $env:LOCALAPPDATA 'ClaudeQuotaWatch\QuotaWatch.exe'
$stage = Join-Path $root 'data\QuotaWatch.build.exe'
if (!(Test-Path -LiteralPath (Join-Path $root 'data'))) { New-Item -ItemType Directory -Path (Join-Path $root 'data') | Out-Null }
$wpf = Join-Path (Split-Path -Parent $compiler) 'WPF'
Write-RouterUpdateStage 'compile'
& $compiler /nologo /target:winexe /codepage:65001 "/out:$stage" /r:System.Web.Extensions.dll "/r:$wpf\UIAutomationClient.dll" "/r:$wpf\UIAutomationTypes.dll" "/r:$wpf\WindowsBase.dll" (Join-Path $PSScriptRoot 'QuotaWatch.cs') (Join-Path $PSScriptRoot 'Shortcut.cs')
if ($LASTEXITCODE) { throw 'Khong bien dich duoc QuotaWatch.' }
$check = Start-Process -FilePath $stage -ArgumentList 'test' -WindowStyle Hidden -Wait -PassThru
if ($check.ExitCode) { throw 'Khong tim thay ma nguon router.' }
if ($BuildOnly) { return }

Write-RouterUpdateStage 'check-watcher'
$baseUrl = 'http://127.0.0.1:8787/api'
$watchers = @(Get-Process -Name QuotaWatch -ErrorAction SilentlyContinue | Where-Object { $_.Path -in @($old, $dest) })
# Check access before stopping any part of the desktop session.
foreach ($watcher in $watchers) {
    try { $null = $watcher.get_Handle() }
    catch { throw 'Khong co quyen cap nhat QuotaWatch. Hay mo file CMD bang tai khoan Windows dang chay Claude.' }
}
Write-RouterUpdateStage 'check-router'
$listener = Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $_.LocalAddress -eq '127.0.0.1' -and $_.LocalPort -eq 8787 }
if ($listener) {
    $service = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
    $state = Invoke-RestMethod "$baseUrl/state" -TimeoutSec 12
    if ($service.Name -ne 'node.exe' -or $service.CommandLine -notmatch 'src[\\/]server\.mjs' -or !$state.config.routing) {
        throw 'Cong 8787 dang do ung dung khac su dung.'
    }
    if ($state.activeRequests.Count) { throw 'Router dang xu ly lenh. Hay thu lai khi da chay xong.' }
    $routerProcess = Get-Process -Id $listener.OwningProcess -ErrorAction Stop
    try { $null = $routerProcess.get_Handle() }
    catch { throw 'Khong co quyen cap nhat router. Hay mo file CMD bang tai khoan Windows dang chay Claude.' }
}
Write-RouterUpdateStage 'replace-watcher'
$watchers | ForEach-Object {
    Stop-Process -InputObject $_ -ErrorAction Stop
    $_.WaitForExit(3000) | Out-Null
}
Copy-Item -LiteralPath $stage -Destination $dest -Force
Write-RouterUpdateStage 'startup-link'
$startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'Claude Quota Watch.lnk'
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($startup)
$link.TargetPath = $dest
$link.WorkingDirectory = $root
$link.Save()
Write-RouterUpdateStage 'restart-router'
if ($listener) {
    Stop-Process -InputObject $routerProcess -ErrorAction Stop
    if (!$routerProcess.WaitForExit(5000)) { throw 'Router cu chua thoat.' }
}
Start-Process -FilePath $node -ArgumentList 'src/server.mjs' -WorkingDirectory $root -WindowStyle Hidden
for ($i = 0; $i -lt 15; $i++) {
    Start-Sleep -Milliseconds 400
    try { $status = Invoke-RestMethod "$baseUrl/ping" -TimeoutSec 2; if ($status.shortcutVersion) { break } } catch {}
}
if (!$status.shortcutVersion) { throw 'Khong khoi dong duoc router moi.' }
Write-RouterUpdateStage 'start-watcher'
Start-Process -FilePath $dest -ArgumentList 'show' -WindowStyle Hidden
Write-Host 'Da cap nhat. Hay thoat han roi mo lai Claude Desktop de nap MCP moi.'
