// Тот же ли номер: местный — по последним 9 цифрам, оба с кодом страны — целиком. Номера выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { samePhone, phoneKey } from '../src/phoneMatch.js';

test('местный и международный — по последним 9 цифрам', () => {
  assert.equal(samePhone('081 234 5678', '+66 81 234 5678'), true);
  assert.equal(samePhone('8 900 123 45 67', '79001234567', { bIntl: true }), true);
  assert.equal(samePhone('081 234 5678', '081 234 5679'), false);
});

test('оба с кодом страны — целиком: разные страны с одинаковым хвостом — разные люди', () => {
  assert.equal(samePhone('+7 900 123 4567', '+66 9 0012 34567'), false);
  assert.equal(samePhone('+7 900 123 4567', '66900123467', { bIntl: true }), false);
  assert.equal(samePhone('+66 81 234 5678', '66812345678', { bIntl: true }), true);
  assert.equal(samePhone('0066 81 234 5678', '+66812345678'), true);
});

test('короткий или пустой — не номер', () => {
  assert.equal(phoneKey('12345'), null);
  assert.equal(samePhone('', ''), false);
});
