$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $root
$url = 'http://127.0.0.1:8787/api'
$node = (Get-Command node.exe -CommandType Application).Source
$listener = Get-NetTCPConnection -State Listen | Where-Object { $_.LocalAddress -eq '127.0.0.1' -and $_.LocalPort -eq 8787 }
if ($listener) {
    $ping = Invoke-RestMethod "$url/ping" -TimeoutSec 4
    if (!$ping.ok -or !$ping.shortcutVersion) { throw 'Unexpected service on port 8787.' }
    if ($ping.gatewayExternalOnly) { return }
    $service = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
    if ($service.Name -ne 'node.exe' -or $service.CommandLine -notmatch 'src[\\/]server\.mjs("?[ ]*)$') { throw 'Cannot verify running router.' }
    $running = Get-Process -Id $listener.OwningProcess
    $state = Invoke-RestMethod "$url/state" -TimeoutSec 5
    if (!$state.config.routing -or $state.activeRequests.Count) { throw 'Router busy. Retry when idle.' }
    $snapshot = Join-Path $root ('data\gateway-session-' + [guid]::NewGuid().ToString('N') + '.json')
    $state | Select-Object stats,history,health | ConvertTo-Json -Depth 18 | Out-File -LiteralPath $snapshot -Encoding utf8 -NoClobber
    if ((Invoke-RestMethod "$url/state" -TimeoutSec 4).activeRequests.Count) { throw 'Router busy. Retry when idle.' }
    Stop-Process -InputObject $running -ErrorAction Stop
    if (!$running.WaitForExit(5000)) { throw 'Router still busy.' }
}
Start-Process -FilePath $node -ArgumentList 'src/server.mjs' -WindowStyle Hidden -WorkingDirectory $root
for ($i=0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 350
    try { if ((Invoke-RestMethod "$url/ping" -TimeoutSec 2).gatewayExternalOnly) { return } } catch {}
}
throw 'Could not verify external-only gateway.'