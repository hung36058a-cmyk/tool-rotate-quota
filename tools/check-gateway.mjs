import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const origin = 'http://127.0.0.1:8787';
async function get(name) {
  const res = await fetch(origin + '/api/' + name, { redirect:'error', signal:AbortSignal.timeout(3000) });
  if (!res.ok) throw Error('HTTP ' + res.status);
  return res.json();
}
let ping = await get('ping').catch(() => null);
if (!ping) {
  const server = spawn(process.execPath, [fileURLToPath(new URL('../src/server.mjs', import.meta.url))], {
    detached: true, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, ROUTER_HOST: '127.0.0.1', ROUTER_PORT: '8787' },
  });
  server.unref();
  for (let i=0; i<24 && !ping; i++) {
    await sleep(250);
    ping = await get('ping').catch(() => null);
  }
}
if (!ping?.ok || !ping.shortcutVersion) throw Error('Quota Router offline.');
const desktop = process.argv.includes('--desktop');
if (ping.gatewayExternalOnly !== true) {
  if (desktop) throw Error('External-only gateway is required for Desktop.');
  const { config } = await get('state');
  if (config.routing.mode === 'claude_main' || !config.routing.blockMainFallback ||
      config.providers.some(p => p.enabled && p.isMainFallback)) {
    throw Error('Restart Quota Router to activate the external-only gateway.');
  }
}
console.log((desktop ? 'Claude Desktop' : 'Claude Code') + ' -> ' + origin + ' -> external providers');
