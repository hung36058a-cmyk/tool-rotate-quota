import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const dest = path.join(dir, 'settings.json');
const original = fs.readFileSync(dest, 'utf8');
const cfg = JSON.parse(original.replace(/^\uFEFF/, ''));
const {env} = JSON.parse(fs.readFileSync(new URL('../Claude-Code-Gateway.json', import.meta.url), 'utf8'));
if (!cfg || Array.isArray(cfg) || typeof cfg !== 'object' ||
    ('env' in cfg && (!cfg.env || Array.isArray(cfg.env) || typeof cfg.env !== 'object'))) throw Error('Invalid settings format.');
if (cfg.apiKeyHelper || cfg.env?.ANTHROPIC_API_KEY || cfg.env?.CLAUDE_CODE_OAUTH_TOKEN) throw Error('Existing custom credentials. Settings unchanged.');
const merged = structuredClone(cfg);
merged.env ??= {};
for (const [key,value] of Object.entries(env)) {
  if (key in merged.env && merged.env[key] !== value) throw Error('Conflict on ' + key + '. Settings unchanged.');
  merged.env[key] = value;
}
if (isDeepStrictEqual(cfg, merged)) {
  console.log('Gateway already configured.');
} else {
  const backup = dest + '.before-gateway-' + Date.now();
  fs.copyFileSync(dest, backup, fs.constants.COPYFILE_EXCL);
  const tmp = backup + '.new';
  fs.writeFileSync(tmp, JSON.stringify(merged, null, 2) + '\n', {flag:'wx', mode:0o600});
  if (fs.readFileSync(dest, 'utf8') !== original || fs.readFileSync(backup,'utf8') !== original ||
      !isDeepStrictEqual(JSON.parse(fs.readFileSync(tmp, 'utf8')),merged)) throw Error('Settings changed during setup. Stopped.');
  fs.renameSync(tmp, dest);
  console.log('Gateway added. Backup: ' + backup);
}