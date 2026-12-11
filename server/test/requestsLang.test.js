// Язык сообщений о заявках для менеджеров — настройка портала (по умолчанию английский);
// отчёты владельцу и админу остаются на языке отчётов (по умолчанию русский)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const { wabotSettings, saveWabotSettings } = await import('../src/wabot.js');
const { formatStaffRequest } = await import('../src/format.js');
const { g, gReport, requestsLang } = await import('../src/groupTexts.js');

// Выдуманная заявка
const request = {
  id: 7, kind: 'question', channel: 'whatsapp', lang: 'ru', status: 'new',
  vehicle_type: 'car', model: 'Test Car', date_from: '2027-02-01', date_to: '2027-02-03',
  client_name: 'Test Client', comment: 'wants a discount', handover: 'delivery', handover_time: 'around 10:00, Test Hotel'
};

test('по умолчанию — английский: карточка, подсказка «взять», язык клиента словом', () => {
  assert.equal(wabotSettings().requestsLang, 'en');
  assert.equal(requestsLang(), 'en');
  const card = formatStaffRequest(request);
  assert.match(card, /Question #7<\/b> — a client asks to be contacted/);
  assert.match(card, /🚗 Car · <b>Test Car<\/b>/);
  assert.match(card, /\(3 days\)/);
  assert.match(card, /🚚 Delivery: around 10:00, Test Hotel/);
  assert.match(card, /💬 Client comment: wants a discount/);
  assert.match(card, /client language 🇷🇺 Russian/);
  assert.match(g('wa.takeHint', { id: 7 }), /To take it, write “\+7”/);
});

test('отчёты владельцу — по-прежнему на языке отчётов', () => {
  assert.equal(gReport('card.title', { id: 7 }), '🆕 <b>Заявка #7</b>');
});

test('в портале переключили на русский — карточка по-русски; неизвестный язык не меняет настройку', () => {
  assert.equal(saveWabotSettings({ requestsLang: 'ru' }).requestsLang, 'ru');
  const card = formatStaffRequest(request);
  assert.match(card, /Вопрос #7<\/b> — клиент просит связаться/);
  assert.match(card, /язык клиента 🇷🇺 Русский/);
  assert.equal(saveWabotSettings({ requestsLang: 'de' }).requestsLang, 'ru');
  assert.equal(saveWabotSettings({ requestsLang: 'en' }).requestsLang, 'en');
  assert.match(formatStaffRequest(request), /Question #7/);
});
