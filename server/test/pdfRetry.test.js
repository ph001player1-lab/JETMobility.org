// Chromium изредка зависает на старте: документ печатаем со второй попытки, а не отдаём ошибку.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-retry-'));
const bin = path.join(dir, 'chromium');
const runs = path.join(dir, 'runs');
const mode = path.join(dir, 'mode');
// Подставной Chromium: hang — висит всегда, once — висит в первый раз, late — напечатал и повис
fs.writeFileSync(bin, `#!/bin/sh
echo x >> "${runs}"
n=$(wc -l < "${runs}")
m=$(cat "${mode}")
for a in "$@"; do case "$a" in --print-to-pdf=*) out="\${a#--print-to-pdf=}";; esac; done
if [ "$m" = hang ] || { [ "$m" = once ] && [ "$n" -eq 1 ]; }; then exec sleep 20; fi
printf '%%PDF-1.4 test %%%%EOF' > "$out"
if [ "$m" = late ]; then exec sleep 20; fi
`, { mode: 0o755 });
process.env.CHROMIUM_PATH = bin;
const { htmlToPdf } = await import('../src/docs/pdf.js');

const start = (m) => { fs.writeFileSync(mode, m); fs.writeFileSync(runs, ''); };
const count = () => fs.readFileSync(runs, 'utf8').split('\n').filter(Boolean).length;

test('первый запуск завис — второй печатает документ', async () => {
  start('once');
  assert.match((await htmlToPdf('<p>1</p>', [700, 5000])).toString(), /%%EOF/);
  assert.equal(count(), 2);
});

test('документ напечатан, но Chromium не закрылся — отдаём документ, второй раз не печатаем', async () => {
  start('late');
  assert.match((await htmlToPdf('<p>2</p>', [1500, 5000])).toString(), /%%EOF/);
  assert.equal(count(), 1);
});

test('завис оба раза — понятная ошибка, следующий документ печатается', async () => {
  start('hang');
  await assert.rejects(htmlToPdf('<p>3</p>', [400, 400]), { code: 'pdf_timeout' });
  assert.equal(count(), 2);
  start('ok');
  assert.match((await htmlToPdf('<p>4</p>', [5000])).toString(), /%%EOF/);
});
