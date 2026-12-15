import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from './config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WIDGET_PS1 = path.join(__dirname, 'widget-window.ps1');

function runWidgetScript(args) {
  if (process.platform !== 'win32') return false;
  try {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', WIDGET_PS1, ...args],
      {
        // Windows PowerShell can exit 0 before -File when detached or when
        // both output streams have null handles. Keep real pipes until exit.
        detached: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      }
    );
    child.stdout.resume();
    child.stderr.on('data', chunk => process.stderr.write(chunk));
    child.on('error', err => console.error('Quota Router popup:', err.message));
    return true;
  } catch {
    return false;
  }
}

export function setMiniWindowAlwaysOnTop(topMost) {
  return runWidgetScript(['-Action', topMost ? 'pin' : 'unpin']);
}

export function focusMiniDashboardWindow() {
  return runWidgetScript(['-Action', 'dock']);
}

export function openMiniDashboardWindow(url) {
  const miniUrl = url.includes('?') ? `${url}&mini=1` : `${url}/?mini=1`;
  const profileDir = path.join(DATA_DIR, 'edge-widget');
  return runWidgetScript(['-Action', 'open', '-Url', miniUrl, '-ProfileDir', profileDir]);
}

export function minimizeMiniDashboardWindow() {
  return runWidgetScript(['-Action', 'minimize']);
}
