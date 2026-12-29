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

test('Залог «перенесли» с другой машины: она в отчёте только названа — ни аренды, ни второго залога; ИИ её тоже не вернёт', async () => {
  const { depositOnlyPlates, parseMessage } = await import('../src/journal/parse.js');
  await import('../src/staffPortal.js');
  const { keepDeposit } = await import('../src/analystObserver.js');
  const text = (line) => `Rented\nYamaha Xmax300 #4596\n\nFrom: 19.12.26\nTo: 01.01.27\n\nRent: 9,190 thb\nDeposit: 5,000 thb\n\n${line}`;
  for (const line of ['Deposit 5,000 thb was transferred for BYD #9321', 'Deposit: 5,000 thb was transferred for BYD #9321', 'Deposite tranfered to BYD Atto #9321', 'Deposit from #9321',
    '#9321 deposit moved', 'The same deposit as for BYD #9321', 'Залог перенесён на BYD #9321', 'залог 5000 с BYD #9321', 'Дипозит пиревели с #9321', 'Депозит переведен на #9321', 'มัดจำจาก BYD #9321']) {
    const p = parseMessage(text(line), new Date('2026-12-19T11:33Z'));
    assert.deepEqual(p.plates.map((x) => x.plate), ['4596'], line);
    assert.equal(p.fields.money.filter((m) => m.key === 'deposit').length, 1, line);
    assert.deepEqual([...depositOnlyPlates(text(line))], ['9321'], line);
  }
  // Вторая машина отчёта остаётся: своя строка, залог — после номера или по её подписи
  for (const [line, plates] of [['Honda Forza #3303\nDeposit: 5,000 thb', ['4596', '3303']], ['Honda Forza #3303, deposit 5,000 thb', ['4596', '3303']]]) {
    assert.deepEqual(parseMessage(text(line), new Date('2026-12-19T11:33Z')).plates.map((x) => x.plate), plates, line);
    assert.equal(depositOnlyPlates(text(line)).size, 0, line);
  }
  const row = { text: text('Deposit 5,000 thb was transferred for BYD #9321') };
  const rec = { main: ['4596'], parts: [] };
  assert.deepEqual(keepDeposit(row, rec, { fix: { main: ['9321'], parts: [] }, diff: ['plate', 'dTo'] }), { fix: { main: ['4596'], parts: [] }, diff: ['dTo'] });
  assert.deepEqual(keepDeposit(row, rec, { fix: { main: ['4596', '9321'], parts: [{ plate: '4596' }, { plate: '9321' }] }, diff: ['parts'] }), { fix: { main: ['4596'], parts: [] }, diff: [] });
});
