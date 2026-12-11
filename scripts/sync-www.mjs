/**
 * Copy the static app into www/ for Capacitor.
 * The site itself keeps serving the files at the repo root.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const www = path.join(root, 'www');

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dest);
    else copyFile(src, dest);
  }
}

fs.rmSync(www, { recursive: true, force: true });
fs.mkdirSync(www, { recursive: true });
copyFile(path.join(root, 'index (1).html'), path.join(www, 'index.html'));
copyFile(path.join(root, 'style.css'), path.join(www, 'style.css'));
copyFile(path.join(root, 'app.js'), path.join(www, 'app.js'));
copyDir(path.join(root, 'js'), path.join(www, 'js'));
copyDir(path.join(root, 'vendor'), path.join(www, 'vendor'));
console.log('copied web app to www/');
