import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mcpScriptPath = path.resolve(__dirname, 'mcp-stdio.mjs');

const appData = process.env.APPDATA;
const localAppData = process.env.LOCALAPPDATA;

if (!appData) {
  console.error('Không tìm thấy biến môi trường APPDATA (chỉ hỗ trợ Windows).');
  process.exit(1);
}

const mcpEntry = {
  command: process.execPath,
  args: [mcpScriptPath],
};

function findClaudeConfigTargets() {
  const targets = [];

  // 1. Standard Installer (NSIS / Squirrel) path
  const standardDir = path.join(appData, 'Claude');
  targets.push({
    label: 'Claude Desktop (Bản chuẩn)',
    dir: standardDir,
    configPath: path.join(standardDir, 'claude_desktop_config.json'),
  });

  // 2. Claude Desktop v19+ Local\Claude-Data\claude_* path
  if (localAppData) {
    const claudeDataDir = path.join(localAppData, 'Claude-Data');
    if (fs.existsSync(claudeDataDir)) {
      for (const entry of fs.readdirSync(claudeDataDir)) {
        if (entry.toLowerCase().startsWith('claude')) {
          const dir = path.join(claudeDataDir, entry);
          if (fs.statSync(dir).isDirectory()) {
            targets.push({
              label: `Claude Desktop (Claude-Data: ${entry})`,
              dir,
              configPath: path.join(dir, 'claude_desktop_config.json'),
            });
          }
        }
      }
    }

    // 3. Legacy Microsoft Store (MSIX) sandboxed path
    const packagesDir = path.join(localAppData, 'Packages');
    if (fs.existsSync(packagesDir)) {
      for (const entry of fs.readdirSync(packagesDir)) {
        if (entry.toLowerCase().startsWith('claude_')) {
          const msixDir = path.join(packagesDir, entry, 'LocalCache', 'Roaming', 'Claude');
          targets.push({
            label: `Claude Desktop (MSIX LocalCache: ${entry})`,
            dir: msixDir,
            configPath: path.join(msixDir, 'claude_desktop_config.json'),
          });
        }
      }
    }
  }

  return targets;
}

function patchConfigFile(target) {
  fs.mkdirSync(target.dir, { recursive: true });
  let existing = {};

  if (fs.existsSync(target.configPath)) {
    const raw = fs.readFileSync(target.configPath, 'utf8').trim();
    if (raw) {
      existing = JSON.parse(raw);
    }
    const backupPath = `${target.configPath}.bak.${Date.now()}`;
    fs.copyFileSync(target.configPath, backupPath);
    console.log(`  • Sao lưu bản cũ: ${backupPath}`);
  }

  if (!existing.mcpServers || typeof existing.mcpServers !== 'object') {
    existing.mcpServers = {};
  }
  existing.mcpServers['ai-quota-router'] = mcpEntry;

  fs.writeFileSync(target.configPath, JSON.stringify(existing, null, 2), 'utf8');
  console.log(`  ✓ Đã cài thành công vào: ${target.configPath}`);
}

console.log('====================================================');
console.log('  Cài đặt MCP AI Quota Router cho Claude Desktop');
console.log('====================================================');
console.log(`MCP Server: ${mcpScriptPath}\n`);

const targets = findClaudeConfigTargets();
let okCount = 0;
for (const target of targets) {
  console.log(`-> ${target.label}`);
  try {
    patchConfigFile(target);
    okCount += 1;
  } catch (err) {
    console.error(`  ✕ Lỗi: ${err.message}`);
  }
}

console.log(`\nHoàn tất cài đặt cho ${okCount}/${targets.length} bản Claude Desktop!`);
console.log('Hãy thoát hẳn Claude Desktop (chuột phải icon góc phải Taskbar -> Quit) rồi mở lại.');
