// Деньги: скидки, способ оплаты из текста, расход на ИИ (цена Claude) и бюджет клиентского бота
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Порядок как при запуске сервера: documents.js и discounts.js ссылаются друг на друга
await import('../src/documents.js');
const { computeDiscount } = await import('../src/discounts.js');
const { methodFromText } = await import('../src/cashMoves.js');
const { recordAiUsage, aiMonth, aiMonthOf } = await import('../src/itSettings.js');
const { formatThb } = await import('../src/format.js');

test('computeDiscount: процент, сумма, итоговая цена', () => {
  assert.deepEqual(computeDiscount(1000, 'percent', 10), { final: 900, off: 100, percent: 10 });
  assert.deepEqual(computeDiscount(1000, 'amount', 150), { final: 850, off: 150, percent: 15 });
  assert.deepEqual(computeDiscount(2400, 'price', 2000), { final: 2000, off: 400, percent: 16.7 });
  assert.deepEqual(computeDiscount(999.6, 'percent', 33), { final: 670, off: 330, percent: 33 });
});

test('computeDiscount: не скидка — ошибка', () => {
  const code = (fn) => { try { fn(); return null; } catch (err) { return err.code; } };
  assert.equal(code(() => computeDiscount(0, 'percent', 10)), 'no_base_price');
  assert.equal(code(() => computeDiscount(1000, 'percent', 101)), 'bad_discount');
  assert.equal(code(() => computeDiscount(1000, 'amount', 0)), 'bad_discount');
  assert.equal(code(() => computeDiscount(1000, 'percent', -5)), 'bad_discount');
  assert.equal(code(() => computeDiscount(1000, 'bonus', 5)), 'bad_discount');
  assert.equal(code(() => computeDiscount(1000, 'price', 1000)), 'not_a_discount');
  assert.equal(code(() => computeDiscount(1000, 'amount', 1200)), 'not_a_discount');
});

test('methodFromText: наличные, карта, перевод на трёх языках', () => {
  assert.equal(methodFromText('Наличными'), 'cash');
  assert.equal(methodFromText('cash'), 'cash');
  assert.equal(methodFromText('เงินสด'), 'cash');
  assert.equal(methodFromText('картой'), 'card');
  assert.equal(methodFromText('Bank transfer'), 'transfer');
  assert.equal(methodFromText('QR PromptPay'), 'transfer');
  assert.equal(methodFromText('потом'), null);
});

test('formatThb: разряды и знак бата', () => {
  assert.match(formatThb(12500), /12[\s,.  ]?500/);
  assert.match(formatThb(12500), /฿|THB|бат/);
});

test('recordAiUsage: цена Claude за миллион токенов (вход / выход)', () => {
  assert.equal(recordAiUsage({ model: 'claude-opus-5-5', inputTokens: 1e6, outputTokens: 0, purpose: 'op' }), 4);
  assert.equal(recordAiUsage({ model: 'claude-opus-5-5', inputTokens: 0, outputTokens: 1e6, purpose: 'op' }), 20);
  assert.equal(recordAiUsage({ model: 'claude-sonnet-5-6', inputTokens: 1e6, outputTokens: 1e6, purpose: 'client_bot' }), 12);
  assert.equal(recordAiUsage({ model: 'claude-sonnet-5-5', inputTokens: 1e5, outputTokens: 1e5, purpose: 'client_bot' }), 1.2);
  // Неизвестная модель — считаем по самой дорогой
  assert.equal(recordAiUsage({ model: 'claude-x', inputTokens: 1e6, outputTokens: 0, purpose: 'assistant' }), 4);
});

test('aiMonth / aiMonthOf: расход за месяц всего и по задаче', () => {
  assert.equal(aiMonth().usd, 41.2);
  assert.equal(aiMonth().requests, 5);
  assert.equal(aiMonthOf('client_bot').usd, 13.2);
  assert.equal(aiMonthOf('op').usd, 24);
  assert.equal(aiMonthOf('nothing').usd, 0);
});
