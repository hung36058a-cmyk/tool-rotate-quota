import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
export function routerEvent(type, provider, model = '') {
  if (!['start','complete','error','fallback'].includes(type) || !provider) throw new TypeError('Invalid router event');
  const dir = join(process.env.LOCALAPPDATA || process.cwd(), 'AI-Router-Companion');
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'events.jsonl'), JSON.stringify({time: new Date().toISOString(),type,provider,model})+'\n', 'utf8');
}
