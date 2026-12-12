@echo off
setlocal
cd /d "%USERPROFILE%\.gemini\antigravity\scratch\ai-quota-router" || exit /b 1
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop'; $url='http://127.0.0.1:8787/api'; try{$s=Invoke-RestMethod ($url+'/state') -TimeoutSec 2}catch{Start-Process node.exe -ArgumentList 'src/server.mjs' -WindowStyle Hidden;Start-Sleep 3;$s=Invoke-RestMethod ($url+'/state')};foreach($p in $s.config.providers){if($p.type -eq 'agy-cli'){$n=20000}elseif($p.type -eq 'codex-cli'){$n=35000}else{continue};if($p.timeoutMs -gt $n){$body=@{id=$p.id;timeoutMs=$n}|ConvertTo-Json;$result=Invoke-RestMethod ($url+'/providers') -Method Post -ContentType application/json -Body $body;if(!$result.ok){throw 'Save failed'}}};(Invoke-RestMethod ($url+'/state')).config.providers | Where-Object {$_.type -in 'agy-cli','codex-cli'} | Format-Table type,timeoutMs"
pause
