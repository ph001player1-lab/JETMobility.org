// В контейнере сервера лежат только src и assets, а папка web подключена отдельно (SITE_DIR). Путь «от этого файла к web»
// работает у разработчика и не работает на сервере: так с декабря молча пропадал код в памятке договора, а 30.12 — на табло.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('..', import.meta.url));
const SRC = path.join(SERVER, 'src');

test('код сервера не ищет файлы за пределами своей папки: только через SITE_DIR в config.js', () => {
  for (const f of fs.readdirSync(SRC, { recursive: true }).map(String).filter((x) => x.endsWith('.js'))) {
    if (f === 'config.js') continue;
    const file = path.join(SRC, f);
    for (const [, rel] of fs.readFileSync(file, 'utf8').matchAll(/new URL\(\s*['"`](\.[^'"`]*)['"`]\s*,\s*import\.meta\.url/g)) {
      const at = path.resolve(path.dirname(file), rel);
      assert.ok([SRC, path.join(SERVER, 'assets')].some((d) => at === d || at.startsWith(d + path.sep)) || at === path.join(SERVER, 'package.json'), `${f}: ${rel}`);
    }
  }
});

test('код рисуется, когда сервер и web лежат отдельно, как в контейнере', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'image-'));
  fs.cpSync(SRC, path.join(dir, 'app', 'src'), { recursive: true });
  fs.copyFileSync(path.join(SERVER, 'package.json'), path.join(dir, 'app', 'package.json'));
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', "const { qrSvg } = await import('./src/docs/qr.js'); console.log(qrSvg('https://example.com').slice(0, 4));"],
    { cwd: path.join(dir, 'app'), env: { PATH: process.env.PATH, SITE_DIR: path.join(SERVER, '..', 'web', 'site'), DATA_DIR: dir }, encoding: 'utf8' });
  assert.equal(out.trim(), '<svg');
  fs.rmSync(dir, { recursive: true, force: true });
});
