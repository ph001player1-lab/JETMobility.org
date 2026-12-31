// Синтаксис всех .js проекта (node --check): сломанный файл не дойдёт до сервера
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOTS = ['server/src', 'server/test', 'observer/src', 'wabot/src', 'web/staff', 'web/site', 'tools', 'tv'];
const files = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && e.name !== 'node_modules') walk(p);
    else if (e.isFile() && e.name.endsWith('.js')) files.push(p);
  }
};
for (const r of ROOTS) if (fs.existsSync(r)) walk(r);
let bad = 0;
for (const f of files) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  } catch (err) {
    bad++;
    console.error(`✗ ${f}\n${String(err.stderr || err.message).trim()}\n`);
  }
}
console.log(`${files.length - bad} of ${files.length} files OK`);
process.exit(bad ? 1 : 0);
