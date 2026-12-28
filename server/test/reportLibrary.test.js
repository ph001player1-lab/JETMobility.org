/**
 * Библиотека настоящих отчётов группы без личных данных (test/fixtures/reports.json, решение владельца 25.12): код читает
 * их так же верно, как раньше. Красный тест — правка разучила читать отчёт, на котором уже проверено.
 * known — чего код не читает (опечатка автора и т. п.): это читают ИИ и люди. Обновить файл: src/tools/reportFixture.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kokon-library-'));
const { worse } = await import('../src/reportLibrary.js');
const { parsePlain } = await import('../src/journal/parse.js');
const { recordOf } = await import('../src/reportRecord.js');

// reports-cancel.json — отмены броней (настоящие, обезличенные) и первые строки с опечатками: пополняется руками (решение 27.12)
const load = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const cancels = load('reports-cancel.json');
// reports-rules.json — срок днями, «Chenge» между машинами, «Pick up» без «To», «из своих денег» (решение 28.12)
const reports = [...load('reports.json'), ...cancels, ...load('reports-rules.json')];
const read = (x) => {
  const p = parsePlain(x.text, new Date(x.ts));
  return recordOf({ kind: p.kind, status: p.status, data: JSON.stringify({ plates: p.plates, fields: p.fields }) });
};

test('отчёты из библиотеки читаются не хуже прежнего', () => {
  assert.ok(reports.length >= 100, 'библиотека не пустая');
  const empty = Object.fromEntries(['main', 'parts'].map((k) => [k, []]));
  const lost = reports.map((x) => ({ x, fields: worse({ ...empty, ...x.right }, read(x)).filter((k) => !(x.known || []).includes(k)) })).filter((r) => r.fields.length);
  assert.deepEqual(lost.map((r) => `${r.fields.join(', ')} — ${r.x.text.slice(0, 80).replace(/\s+/g, ' ')}`), []);
});

test('в библиотеке нет телефонов, ников, ссылок и почты: репозиторий публичный', () => {
  for (const { text } of reports) {
    for (const m of text.match(/\+?\d[\d\s()\-\p{Pd}\p{Cf}]{7,}\d/gu) || []) {
      if ((m.match(/\d/g) || []).length >= 9) assert.equal(m, '+66 80 000 0000');
    }
    assert.deepEqual((text.match(/@\S+/g) || []).filter((m) => !/^@staff\b/.test(m)), []);
    assert.deepEqual((text.match(/https?:\/\/\S+/g) || []).filter((m) => m !== 'https://maps.app.goo.gl/xxx'), []);
  }
});

test('отмена брони — точно тот вид, что надо: ни отмена бронью, ни бронь отменой', () => {
  assert.ok(cancels.filter((x) => x.right.kind === 'cancel').length >= 9);
  assert.deepEqual(cancels.filter((x) => read(x).kind !== x.right.kind).map((x) => x.text.slice(0, 60)), []);
});
