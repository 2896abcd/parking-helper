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
const needles = ['清除記錄', '已全部允許', '彈出通知', '全螢幕通知', '12.13-return', '時間回推位置', '請輸入 1 到 120 的整數', '停下約 3 分鐘', 'park-popup', '記住', '剛才停下的位置', '還缺：'];
const forbidden = ['停下約 2 分鐘'];

if (!fs.existsSync(apk)) {
  console.error(`missing apk: ${apk}`);
  process.exit(1);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parking-apk-'));
execSync(`unzip -q -o ${JSON.stringify(apk)} "assets/public/*" "*.dex" -d ${JSON.stringify(dir)}`, { stdio: 'inherit' });

const hits = [];
const stale = [];
function scan(rel, asText) {
  for (const needle of needles) {
    if (asText.includes(needle)) hits.push(`${rel}: ${needle}`);
  }
  for (const old of forbidden) {
    if (asText.includes(old)) stale.push(`${rel}: ${old}`);
  }
}
function walk(folder) {
  for (const name of fs.readdirSync(folder)) {
    const full = path.join(folder, name);
    if (fs.statSync(full).isDirectory()) {
      walk(full);
      continue;
    }
    scan(path.relative(dir, full), fs.readFileSync(full).toString('utf8'));
  }
}
walk(path.join(dir, 'assets/public'));
for (const name of fs.readdirSync(dir).filter((entry) => entry.endsWith('.dex'))) {
  scan(name, fs.readFileSync(path.join(dir, name)).toString('utf8'));
}

console.log(hits.join('\n'));
const missing = needles.filter((needle) => !hits.some((line) => line.endsWith(needle)));
if (missing.length || stale.length) {
  if (missing.length) console.error(`APK is missing text: ${missing.join(', ')}`);
  if (stale.length) console.error(`APK still has the two-minute reminder:\n${stale.join('\n')}`);
  process.exit(1);
}
