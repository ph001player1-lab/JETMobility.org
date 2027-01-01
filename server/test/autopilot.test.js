// 🧭 Автопилот — основа (решение владельца 01.01.2027): у каждого модуля своя кнопка; без данных не включается;
// «Остановить» выключает всё сразу; реквизиты — только в портале, опечатку в них сервер не примет. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const ap = await import('../src/autopilot.js');
const ev = await import('../src/apEvents.js');
const { promptPayPayload, shopQrOk, shopQrWithSum, crc16 } = await import('../src/docs/promptpay.js');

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

// QR магазина выдуманный: те же поля, что у настоящих, номера — единицы
const shopCode = (() => {
  const f = (id, v) => `${id}${String(v.length).padStart(2, '0')}${v}`;
  const body = [f('00', '01'), f('01', '11'), f('30', f('00', 'A000000677010112') + f('01', '111111111111111') + f('02', 'TESTSHOP000001') + f('03', 'TESTREF0000000000001')), f('53', '764'), f('58', 'TH')].join('');
  return `${body}6304${crc16(`${body}6304`)}`;
})();

test('QR магазина с суммой: получатель тот же до знака, сумма внутри, опечатка в коде не проходит', () => {
  const code = shopQrWithSum(shopCode, 3650);
  assert.equal(shopQrOk(code), true);
  assert.match(code, /^000201010212/, 'код одноразовый');
  assert.match(code, /530376454073650\.005802TH6304/);
  const payee = shopCode.slice(shopCode.indexOf('30', 12), shopCode.indexOf('5303764'));
  assert.ok(payee.length > 60 && code.includes(payee));
  // Сумма уже была — заменяется, а не дописывается вторая
  assert.equal(shopQrWithSum(code, 1), shopQrWithSum(shopCode, 1));
  for (const bad of [0, -5, NaN, 99999999]) assert.equal(shopQrWithSum(shopCode, bad), null);
  assert.equal(shopQrWithSum(shopCode.replace('TESTSHOP', 'TESTSHOB'), 100), null);
});

test('сумма в QR включается после проверочной оплаты; сменили QR – проверка заново', async () => {
  const call = async (body) => {
    let out = '';
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' } });
    await ap.autopilotRoute({ ...boss, role: 'owner' }, req, { writeHead() {}, setHeader() {}, end(x) { out += x || ''; } });
    return JSON.parse(out);
  };
  ap.saveRequisites('thb', { name: 'Test Shop', qr: shopCode }, boss);
  assert.deepEqual(ap.shopQr(shopCode, 3650), { text: shopCode, sum: false }, 'не проверено – прежний код');
  const before = await call();
  assert.equal(before.qrSum.ok, false);
  assert.match(before.qrSum.test, /^data:image\/svg/);
  assert.equal(ap.autopilotView(boss).qrSum.test, undefined, 'на пульт каждую минуту картинка не уходит');
  assert.equal((await call({ qrSum: true })).qrSum.ok, true);
  assert.equal(ap.shopQr(shopCode, 3650).sum, true);
  const other = shopQrWithSum(shopCode, 7);
  ap.saveRequisites('thb', { name: 'Test Shop', qr: other }, boss);
  assert.equal(ap.autopilotView(boss).qrSum.ok, false);
  assert.equal(ap.shopQr(other, 3650).sum, false);
  ap.saveRequisites('thb', {}, boss);
  await assert.rejects(call({ qrSum: true }), (e) => e.code === 'not_ready');
});
