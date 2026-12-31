// 🧭 Автопилот — основа (решение владельца 01.01.2027): у каждого модуля своя кнопка; без данных не включается;
// «Остановить» выключает всё сразу; реквизиты — только в портале, опечатку в них сервер не примет. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const ap = await import('../src/autopilot.js');
const ev = await import('../src/apEvents.js');
const { promptPayPayload, crc16 } = await import('../src/docs/promptpay.js');

const owner = access.saveStaff({ name: 'Owner Test', email: 'owner@example.com', roleId: 'owner', telegramId: '700001', active: true }, 'test', { isAdminEmail: () => false });
const boss = { email: 'owner@example.com', name: 'Owner Test', roleId: 'owner', perms: [] };

test('модуль, который не собран, включить нельзя', () => {
  assert.deepEqual(ap.missingOf('couriers'), ['building']);
  assert.throws(() => ap.setModule('couriers', true, boss), (e) => e.status === 409 && e.code === 'not_ready');
  assert.equal(ap.isOn('couriers'), false);
  // Собран, но без модели принтера печать не включить
  assert.deepEqual(ap.missingOf('print'), ['printer']);
  assert.throws(() => ap.setModule('print', true, boss), /not ready: printer/);
});

test('нет данных – ждёт; данные есть – включается одной кнопкой; пропали – сам остановился', () => {
  let missing = ['requisites'];
  ap.registerModule('pay', () => missing);
  assert.throws(() => ap.setModule('pay', true, boss), /not ready: requisites/);
  missing = [];
  assert.equal(ap.isOn('pay'), false, 'данные есть, но кнопку не нажимали – ручной режим');
  assert.equal(ap.setModule('pay', true, boss).mode, 'auto');
  assert.equal(ap.isOn('pay'), true);
  missing = ['requisites'];
  assert.equal(ap.isOn('pay'), false, 'реквизиты удалили – модуль не работает');
  assert.equal(ap.autopilotView(boss).modules.find((m) => m.key === 'pay').mode, 'wait');
  missing = [];
  assert.equal(ap.isOn('pay'), true, 'реквизиты вернули – кнопку второй раз нажимать не надо');
});

test('«Остановить автопилот» выключает всё, «продолжить» возвращает прежний выбор', () => {
  ap.setStopped(true, boss);
  assert.equal(ap.isOn('pay'), false);
  ap.setStopped(false, boss);
  assert.equal(ap.isOn('pay'), true);
});

test('тревоги получает тот, кто включил; чужие – нет', () => {
  assert.equal(owner.name, 'Owner Test');
  assert.deepEqual(ap.recipients().map((c) => c.name), ['Owner Test'], 'включил оплату – решения приходят ему');
  assert.deepEqual(ap.telegramMissing({ email: 'nobody@example.com' }), []);
  ap.setRecipients([], boss);
  assert.deepEqual(ap.telegramMissing({ email: 'nobody@example.com' }), ['telegram']);
  assert.deepEqual(ap.telegramMissing(boss), []);
});

test('реквизиты: опечатка не проходит, в журнале – только последние 4 знака', () => {
  const rulesBefore = db.raw.prepare('SELECT COUNT(*) AS n FROM rules_log').get().n;
  assert.throws(() => ap.saveRequisites('rub', { bank: 'Bank', card: '4000 0000 0000 0003', name: 'Test' }, boss), (e) => e.code === 'bad_card');
  assert.throws(() => ap.saveRequisites('thb', { bank: 'Bank', account: '123', name: 'Test' }, boss), (e) => e.code === 'bad_account');
  assert.throws(() => ap.saveRequisites('usdt', { network: 'TRC20', address: 'T123' }, boss), (e) => e.code === 'bad_address');
  assert.equal(ap.saveRequisites('rub', { bank: 'Bank', card: '4000 0000 0000 0002', name: 'Test' }, boss).now, '…0002');
  assert.equal(ap.saveRequisites('rub', { bank: 'Bank', card: '4000000000000002', name: 'Test' }, boss), null, 'то же самое – не изменение');
  assert.deepEqual(ap.payWays(), ['rub']);
  const log = ev.eventsSince('2000-01-01').map((e) => e.title).join('\n');
  assert.match(log, /Реквизиты RUB: нет → …0002/);
  assert.doesNotMatch(log, /4000/);
  const rules = db.raw.prepare('SELECT COUNT(*) AS n FROM rules_log').get().n;
  assert.equal(rules, rulesBefore, 'сотрудники и агенты в «Правилах компании» этого не видят');
});

test('одно событие – одно сообщение: повтор не тревожит, решённое не открывается снова', () => {
  const a = ev.openEvent({ module: 'alerts', kind: 'late', level: 'red', key: 'late:1', title: 'Опоздание' });
  assert.equal(a.fresh, true);
  assert.equal(ev.openEvent({ module: 'alerts', kind: 'late', level: 'red', key: 'late:1', title: 'Опоздание 2 часа' }).fresh, false);
  assert.equal(ev.liveEvents()[0].title, 'Опоздание 2 часа');
  assert.equal(ev.closeEvent('late:1', { by: 'Owner Test' }), true);
  assert.equal(ev.openEvent({ module: 'alerts', kind: 'late', level: 'red', key: 'late:1', title: 'Опоздание' }).fresh, false);
  ev.openEvent({ module: 'alerts', kind: 'late', level: 'yellow', key: 'late:2', title: 'x' });
  assert.equal(ev.keepOnly('alerts', 'late', []), 1);
  assert.equal(ev.liveEvents().length, 0);
});

test('QR PromptPay: известные коды совпали, сумма внутри', () => {
  assert.equal(promptPayPayload('000-000-0000'), '00020101021129370016A000000677010111011300660000000005802TH530376463048956');
  const p = promptPayPayload('080-000-0001', 9800);
  assert.match(p, /54079800\.00/);
  assert.equal(p.slice(-4), crc16(p.slice(0, -4)));
});
