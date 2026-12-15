param(
  [ValidateSet('open', 'dock', 'pin', 'unpin', 'minimize')]
  [string]$Action = 'open',
  [string]$Url = 'http://127.0.0.1:8787/?mini=1',
  [string]$ProfileDir = '',
  [string]$BrowserExe = ''
)

$logFile = Join-Path $PSScriptRoot '..\data\popup.log'
function Write-PopupLog([string]$Message) {
  Add-Content -LiteralPath $logFile -Encoding UTF8 -Value "$(Get-Date -Format o) pid=$PID $Action $Message" -ErrorAction SilentlyContinue
}
trap {
  Write-PopupLog "Error at line $($_.InvocationInfo.ScriptLineNumber): $($_.Exception.Message)"
  exit 1
}
Write-PopupLog 'Starting'
$ErrorActionPreference = 'Stop'
if ($Action -eq 'open') {
  # Claude may start multiple MCP sessions while the tray also requests the popup.
  $first = $false
  $launchLock = [Threading.Mutex]::new($true, 'Local\QuotaRouterMiniLaunch', [ref]$first)
  if (!$first) { Write-PopupLog 'Launch already in progress'; exit 0 }
}
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class QRWinApi {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@

$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$w = 430
$h = [Math]::Min(745, $wa.Height - 16)
$x = $wa.Right - $w - 8
$y = $wa.Top + 8

function Dock-QuotaRouterWindow {
  param([bool]$TopMost = $true, [bool]$MoveRight = $true)
  $z = if ($TopMost) { [IntPtr](-1) } else { [IntPtr](-2) }
  $flags = if ($MoveRight) { [uint32]0x0040 } else { [uint32](0x0001 -bor 0x0002 -bor 0x0040) }
  $script:count = 0
  [QRWinApi]::EnumWindows({
    param($hwnd, $lp)
    $sb = New-Object System.Text.StringBuilder 256
    [QRWinApi]::GetWindowText($hwnd, $sb, 256) | Out-Null
    $title = $sb.ToString()
    if ($title -like '*Quota Router Mini*') {
      if ($Action -eq 'minimize') {
        [QRWinApi]::ShowWindowAsync($hwnd, 6) | Out-Null
        $script:count++
        return $true
      }
      [QRWinApi]::ShowWindowAsync($hwnd, 5) | Out-Null
      [QRWinApi]::ShowWindowAsync($hwnd, 9) | Out-Null
      [QRWinApi]::SetWindowPos($hwnd, $z, $x, $y, $w, $h, $flags) | Out-Null
      [QRWinApi]::SetForegroundWindow($hwnd) | Out-Null
      $script:count++
    }
    return $true
  }, [IntPtr]::Zero) | Out-Null
  return $script:count
}

if ($Action -eq 'minimize') {
  Dock-QuotaRouterWindow
  exit 0
}

if ($Action -eq 'pin') {
  $n = Dock-QuotaRouterWindow -TopMost $true -MoveRight $false
  Write-Output "PINNED:$n"
  exit 0
}

if ($Action -eq 'unpin') {
  $n = Dock-QuotaRouterWindow -TopMost $false -MoveRight $false
  Write-Output "UNPINNED:$n"
  exit 0
}

if ($Action -eq 'dock') {
  $n = Dock-QuotaRouterWindow -TopMost $true -MoveRight $true
  Write-Output "DOCKED:$n"
  exit 0
}

# Action -eq 'open'
$already = Dock-QuotaRouterWindow -TopMost $true -MoveRight $true
if ($already -gt 0) {
  Write-Output "FOCUSED:$already"
  exit 0
}

if (-not $BrowserExe -or -not (Test-Path $BrowserExe)) {
  foreach ($cand in @(
    'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
    'C:\Program Files\Microsoft\Edge\Application\msedge.exe',
    'C:\Program Files\Google\Chrome\Application\chrome.exe',
    'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe'
  )) {
    if (Test-Path $cand) { $BrowserExe = $cand; break }
  }
}

if (-not $BrowserExe) {
  Start-Process $Url
  Write-Output "OPENED_DEFAULT"
  exit 0
}

if ($ProfileDir) {
  New-Item -ItemType Directory -Force -Path $ProfileDir | Out-Null
}

$argsList = @(
  "--app=$Url",
  "--window-size=$w,$h",
  "--window-position=$x,$y",
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check'
)
if ($ProfileDir) {
  $argsList = @("--user-data-dir=$ProfileDir") + $argsList
}

$escapedArgs = $argsList | ForEach-Object { '"' + $_ + '"' }
Write-PopupLog "Launching $BrowserExe screen=$($wa.Width)x$($wa.Height)"
$browser = Start-Process -FilePath $BrowserExe -ArgumentList $escapedArgs -WindowStyle Normal -PassThru

for ($i = 0; $i -lt 25; $i++) {
  Start-Sleep -Milliseconds 400
  $docked = Dock-QuotaRouterWindow -TopMost $true -MoveRight $true
  if ($docked -gt 0) {
    Write-PopupLog "Docked $docked"
    Write-Output "OPENED_AND_DOCKED:$docked rect=${x},${y},${w}x${h}"
    exit 0
  }
}
Write-PopupLog "Timeout pid=$($browser.Id) exited=$($browser.HasExited) code=$($browser.ExitCode)"
if ($browser.HasExited -and $browser.ExitCode -ne 0) {
  Write-PopupLog 'App window crashed, opening the mini view in the default browser.'
  Start-Process -FilePath $Url
  Write-Output 'OPENED_DEFAULT'
  exit 0
}
Write-Output "OPENED_WAIT_TIMEOUT"
exit 1
