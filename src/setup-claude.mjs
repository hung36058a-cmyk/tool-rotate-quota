import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./mcp-stdio.mjs', import.meta.url));
const key = 'ai-quota-router';

function sameFile(a, b) {
  try {
    return path.isAbsolute(a) && fs.realpathSync(a) === fs.realpathSync(b);
  } catch { return false; }
}

// Only inspect known Desktop locations. Never accept a path or executable from the browser.
export function scanClaude({ repair = false, env = process.env } = {}) {
  const profiles = [];
  const targets = [];
  const { APPDATA, LOCALAPPDATA } = env;
  if (APPDATA) targets.push(['Claude Desktop', path.join(APPDATA, 'Claude')]);
  if (LOCALAPPDATA) {
    for (const folder of ['Claude-Data', 'Packages']) {
      const root = path.join(LOCALAPPDATA, folder);
      try {
        for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
          if (!entry.isDirectory() || !/^claude[_-]/i.test(entry.name)) continue;
          const dir = path.join(root, entry.name);
          if (folder === 'Packages') {
            targets.push(['Microsoft Store', path.join(dir, 'LocalCache', 'Roaming', 'Claude')]);
          } else targets.push(['Claude-Data', dir]);
        }
      } catch (err) {
        if (err.code !== 'ENOENT') profiles.push({ label: folder, status: 'unreadable' });
      }
    }
  }
  const installed = targets.filter(([, dir]) => fs.existsSync(dir));
  if (!installed.length && APPDATA) installed.push(targets[0]);
  for (const [label, dir] of installed) {
    const file = path.join(dir, 'claude_desktop_config.json');
    const item = { label, status: 'missing' };
    profiles.push(item);
    try {
      const exists = fs.existsSync(file);
      const cfg = exists ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {};
      if (!isObject(cfg) || (cfg.mcpServers !== undefined && !isObject(cfg.mcpServers))) {
        throw new SyntaxError();
      }
      const old = cfg.mcpServers?.[key];
      if (old && sameFile(old.command, process.execPath) && Array.isArray(old.args)
          && old.args.length === 1 && sameFile(old.args[0], script) && old.disabled !== true) {
        item.status = 'configured';
        continue;
      }
      if (old) item.status = 'mismatch';
      if (!repair) continue;
      fs.mkdirSync(dir, { recursive: true });
      cfg.mcpServers ??= {};
      cfg.mcpServers[key] = { command: process.execPath, args: [script] };
      if (exists) fs.copyFileSync(file, file + '.bak.' + Date.now(), fs.constants.COPYFILE_EXCL);
      const tmp = file + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { flag: 'wx' });
      fs.renameSync(tmp, file);
      item.status = 'repaired';
    } catch (err) {
      item.status = err instanceof SyntaxError ? 'invalid' : 'unreadable';
    }
  }
  return profiles;
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

if (process.argv[1] && sameFile(process.argv[1], fileURLToPath(import.meta.url))) {
  const profiles = scanClaude({ repair: true });
  console.table(profiles);
  if (profiles.some(p => p.status === 'repaired')) console.log('Hãy thoát hẳn rồi mở lại Claude Desktop để kết nối.');
  if (!profiles.some(p => ['configured', 'repaired'].includes(p.status))) process.exitCode = 1;
}
