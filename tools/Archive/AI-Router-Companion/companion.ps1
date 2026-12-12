param([string]$RouterRoot = "$env:USERPROFILE\.gemini\antigravity\scratch\ai-quota-router")
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$mutex = New-Object System.Threading.Mutex($false, 'Local\AIRouterCompanion')
if (-not $mutex.WaitOne(0)) { exit }
$homeDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$url = 'http://127.0.0.1:8787/'
$eventFile = Join-Path $homeDir 'events.jsonl'
$logFile = Join-Path $homeDir 'companion.log'
function Log($msg) { Add-Content -LiteralPath $logFile -Value "$(Get-Date -Format o) $msg" -ErrorAction SilentlyContinue }
$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = [System.Drawing.SystemIcons]::Information
$tray.Text = 'AI Router Companion'
$tray.Visible = $true
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$open = $menu.Items.Add('Open dashboard')
$mute = $menu.Items.Add('Notifications enabled')
$mute.CheckOnClick = $true; $mute.Checked = $true
$exitItem = $menu.Items.Add('Exit companion')
$tray.ContextMenuStrip = $menu
$script:form = $null
$script:label = $null
$script:status = 'No verified provider activity'
$script:wasOpen = $false
$script:pending = $false
$script:started = $false
$script:deadline = [datetime]::MinValue
$script:offset = 0L
$script:carry = ''
if (Test-Path -LiteralPath $eventFile) { $script:offset = (Get-Item -LiteralPath $eventFile).Length }
function Notify($message) {
  $script:status = $message
  if ($script:label -and -not $script:label.IsDisposed) { $script:label.Text = $message }
  if ($mute.Checked) { $tray.ShowBalloonTip(4000,'AI Router Companion',$message,[System.Windows.Forms.ToolTipIcon]::Info) }
}
function OpenDashboard {
  if ($script:form -and -not $script:form.IsDisposed) { Start-Process $url; $script:form.Activate(); return }
  Start-Process $url
  $script:form = New-Object System.Windows.Forms.Form
  $script:form.Text = 'AI Router Companion'; $script:form.TopMost = $true
  $script:form.Size = New-Object System.Drawing.Size(400,155)
  $script:form.StartPosition = 'Manual'
  $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
  $script:form.Location = New-Object System.Drawing.Point(($area.Right-410),($area.Top+20))
  $script:label = New-Object System.Windows.Forms.Label
  $script:label.Dock = 'Fill'; $script:label.Padding = New-Object System.Windows.Forms.Padding(12)
  $script:label.Text = $script:status
  $button = New-Object System.Windows.Forms.Button
  $button.Text = 'Open router dashboard'; $button.Dock = 'Bottom'; $button.Height = 32
  $button.Add_Click({ Start-Process $url })
  $script:form.Controls.Add($script:label); $script:form.Controls.Add($button)
  $script:form.Show()
}
function TestRouter {
  try { $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 1; return ($r.StatusCode -eq 200) } catch { return $false }
}
function StartRouter {
  $bat = Join-Path $RouterRoot 'start.bat'
  if (-not (Test-Path -LiteralPath $bat)) { Notify "Router start.bat not found: $RouterRoot"; return }
  Start-Process -FilePath $env:ComSpec -ArgumentList @('/d','/c',('"'+$bat+'"')) -WorkingDirectory $RouterRoot -WindowStyle Minimized
}
function ReadEvents {
  if (-not (Test-Path -LiteralPath $eventFile)) { return }
  $fs = [System.IO.File]::Open($eventFile,[System.IO.FileMode]::Open,[System.IO.FileAccess]::Read,[System.IO.FileShare]::ReadWrite)
  try {
    if ($fs.Length -lt $script:offset) { $script:offset=0; $script:carry='' }
    if ($fs.Length -eq $script:offset) { return }
    $null=$fs.Seek($script:offset,[System.IO.SeekOrigin]::Begin)
    $reader=New-Object System.IO.StreamReader($fs)
    $chunk=$reader.ReadToEnd(); $script:offset=$fs.Position
    $lines=($script:carry+$chunk) -split "`n"
    $script:carry=$lines[-1]
    for($i=0;$i -lt $lines.Length-1;$i++) {
      try { $e=$lines[$i] | ConvertFrom-Json; if ($e.provider -and $e.type -in @('start','complete','error','fallback')) { Notify "$($e.type): $($e.provider) $($e.model)" } } catch { Log 'Invalid event ignored' }
    }
  } finally { $fs.Dispose() }
}
$open.Add_Click({ OpenDashboard }); $tray.Add_DoubleClick({ OpenDashboard })
$exitItem.Add_Click({ [System.Windows.Forms.Application]::Exit() })
$timer=New-Object System.Windows.Forms.Timer; $timer.Interval=2000
$timer.Add_Tick({
  try {
    $running = @(Get-Process -Name 'Claude' -ErrorAction SilentlyContinue).Count -gt 0
    if ($running -and -not $script:wasOpen) {
      $script:pending=$true; $script:started=$false; $script:deadline=(Get-Date).AddSeconds(30)
      Notify 'Claude opened. Provider not yet verified.'
    }
    if (-not $running) { $script:pending=$false }
    $script:wasOpen=$running
    if ($script:pending) {
      if (TestRouter) { $script:pending=$false; OpenDashboard }
      elseif (-not $script:started) { $script:started=$true; StartRouter }
      elseif ((Get-Date) -gt $script:deadline) { $script:pending=$false; Notify 'Router unavailable. Check start.bat and port 8787.'; OpenDashboard }
    }
    ReadEvents
  } catch { Log $_.Exception.Message }
})
$timer.Start()
try { [System.Windows.Forms.Application]::Run() } finally { $timer.Stop(); $tray.Visible=$false; $tray.Dispose(); $mutex.ReleaseMutex(); $mutex.Dispose() }
