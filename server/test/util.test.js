// Общие помощники (util.js): цифры, даты Бангкока, сдвиг дат, экранирование
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digits, nowIso, bangkokDay, addDaysIso, escapeHtml } from '../src/util.js';
import { escapeHtml as fromFormat } from '../src/format.js';

test('digits: только цифры', () => {
  assert.equal(digits('+66 81-234 (5)'), '66812345');
  assert.equal(digits(null), '');
  assert.equal(digits(undefined), '');
});

test('nowIso: ISO-время сейчас', () => {
  assert.match(nowIso(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('bangkokDay: дата в UTC+7', () => {
  assert.equal(bangkokDay(Date.parse('2026-12-05T16:59:59Z')), '2026-12-05');
  assert.equal(bangkokDay(Date.parse('2026-12-05T17:00:00Z')), '2026-12-06');
  assert.equal(bangkokDay(), new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10));
});

test('addDaysIso: через месяц и год, назад', () => {
  assert.equal(addDaysIso('2026-12-30', 3), '2027-01-02');
  assert.equal(addDaysIso('2028-03-01', -1), '2028-02-29');
  assert.equal(addDaysIso('2026-12-05', 0), '2026-12-05');
});

test('escapeHtml: & < > и тот же из format.js', () => {
  assert.equal(escapeHtml('a & <b> "c"'), 'a &amp; &lt;b&gt; "c"');
  assert.equal(escapeHtml(null), '');
  assert.equal(fromFormat, escapeHtml);
});
