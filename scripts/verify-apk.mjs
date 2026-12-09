/**
 * Fail unless the built debug APK actually contains the current web app.
 * assembleDebug copies www/ first; this checks the zip, not the source tree.
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const apk = path.join(root, 'android/app/build/outputs/apk/debug/app-debug.apk');
const needles = ['清除記錄', '已全部允許', '全螢幕提醒', '12.10-rewind', '時間回推位置', '請輸入 1 到 120 的整數', '否則鎖屏後問不到'];

if (!fs.existsSync(apk)) {
  console.error(`missing apk: ${apk}`);
  process.exit(1);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parking-apk-'));
execSync(`unzip -q -o ${JSON.stringify(apk)} "assets/public/*" -d ${JSON.stringify(dir)}`, { stdio: 'inherit' });

const hits = [];
function walk(folder) {
  for (const name of fs.readdirSync(folder)) {
    const full = path.join(folder, name);
    if (fs.statSync(full).isDirectory()) {
      walk(full);
      continue;
    }
    const text = fs.readFileSync(full);
    const asText = text.toString('utf8');
    for (const needle of needles) {
      if (asText.includes(needle)) {
        const rel = path.relative(dir, full);
        hits.push(`${rel}: ${needle}`);
      }
    }
  }
}
walk(path.join(dir, 'assets/public'));

console.log(hits.join('\n'));
const missing = needles.filter((needle) => !hits.some((line) => line.endsWith(needle)));
if (missing.length) {
  console.error(`APK is missing web text: ${missing.join(', ')}`);
  process.exit(1);
}
