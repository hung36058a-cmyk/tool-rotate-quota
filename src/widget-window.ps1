param(
  [ValidateSet('open', 'dock', 'pin', 'unpin')]
  [string]$Action = 'open',
  [string]$Url = 'http://127.0.0.1:8787/?mini=1',
  [string]$ProfileDir = '',
  [string]$BrowserExe = ''
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class QRWinApi {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@

$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$w = 430
$h = $wa.Height - 16
$x = $wa.Right - $w - 8
$y = $wa.Top + 8

function Dock-QuotaRouterWindow {
  param([bool]$TopMost = $true, [bool]$MoveRight = $true)
  $z = if ($TopMost) { [IntPtr](-1) } else { [IntPtr](-2) }
  $flags = if ($MoveRight) { [uint32]0x0040 } else { [uint32](0x0001 -bor 0x0002 -bor 0x0040) }
  $count = 0
  [QRWinApi]::EnumWindows({
    param($hwnd, $lp)
    $sb = New-Object System.Text.StringBuilder 256
    [QRWinApi]::GetWindowText($hwnd, $sb, 256) | Out-Null
    $title = $sb.ToString()
    if ($title -like '*Quota Router*') {
      [QRWinApi]::ShowWindowAsync($hwnd, 5) | Out-Null
      [QRWinApi]::ShowWindowAsync($hwnd, 9) | Out-Null
      [QRWinApi]::SetWindowPos($hwnd, $z, $x, $y, $w, $h, $flags) | Out-Null
      [QRWinApi]::SetForegroundWindow($hwnd) | Out-Null
      $script:count++
    }
    return $true
  }, [IntPtr]::Zero) | Out-Null
  return $count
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
  '--no-first-run',
  '--no-default-browser-check'
)
if ($ProfileDir) {
  $argsList = @("--user-data-dir=$ProfileDir") + $argsList
}

Start-Process -FilePath $BrowserExe -ArgumentList $argsList -WindowStyle Normal

for ($i = 0; $i -lt 12; $i++) {
  Start-Sleep -Milliseconds 400
  $docked = Dock-QuotaRouterWindow -TopMost $true -MoveRight $true
  if ($docked -gt 0) {
    Write-Output "OPENED_AND_DOCKED:$docked rect=${x},${y},${w}x${h}"
    exit 0
  }
}
Write-Output "OPENED_WAIT_TIMEOUT"
