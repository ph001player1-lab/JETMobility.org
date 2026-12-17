// Сообщения портала в рабочую группу как у людей («Status update» с причиной, «Service», «Ready for rent»),
// обязательная причина у исправления статуса и задания курьеру «To pick up / To change» с @курьером
// для «🏠 Мой маршрут». Все данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();

const db = await import('../src/db.js');
const access = await import('../src/access.js');
const { parseMessage } = await import('../src/journal/parse.js');
const { statusChangeText, statusNeedsReason, carWords } = await import('../src/vehicleStatus.js');
const { statusWords } = await import('../src/groupReport.js');
const { courierTasks, taskTime, assignedTo } = await import('../src/courierTasks.js');

const by = 'boss@test';
const noAdmin = { isAdminEmail: () => false };
access.saveStaff({ name: 'Test Rider One', email: 'rider1@test.dev', roleId: 'courier', active: true, whatsapp: '66800000041' }, by, noAdmin);
access.saveStaff({ name: 'Test Rider Two', email: 'rider2@test.dev', roleId: 'courier', active: true, whatsapp: '66800000042' }, by, noAdmin);

const CRV = { brand: 'Honda', model: 'CR-V', parkingId: null, repair: 'ok' };
const ev = (x) => ({ id: 47, plate: '7323', by_name: 'Test Boss', date_from: null, date_to: null, note: '', client_name: null, client_phone: null, ...x });

test('исправление с причиной — «Status update»: сейчас, было, причина, метка портала', () => {
  const before = { portalStatus: 'rent', until: '2026-12-09', holder: { kind: 'rent', client: 'Test Client', to: '2026-12-09' } };
  const text = statusChangeText(ev({ kind: 'free' }), CRV, before, 'returned earlier, no report in the group');
  assert.equal(text, [
    'Status update', 'Honda CR-V #7323', '',
    'Now: free (office)', 'Was: rented to Test Client until 09.12.26', 'Reason: returned earlier, no report in the group', '',
    '[portal #47 · Test Boss]'
  ].join('\n'));
});

test('«Аренда» с причиной — клиент в Contact; «Was» — бронь словами', () => {
  const before = { portalStatus: 'reserve', holder: { kind: 'reserve', client: 'Test Guest', from: '2026-12-20', to: '2026-12-25' } };
  const text = statusChangeText(ev({ kind: 'rent', date_from: '2026-12-16', date_to: '2026-12-20', client_name: 'Test Guest', client_phone: '+66 80 000 0099' }), CRV, before, 'issued yesterday, entered late');
  assert.match(text, /^Status update\nHonda CR-V #7323\n\nNow: rented to Test Guest until 20\.12\.26\nWas: booked for Test Guest 20\.12\.26 – 25\.12\.26\nReason: issued yesterday, entered late/);
  assert.match(text, /\nContact\n\+66 80 000 0099\nTest Guest\n\n\[portal #47 · Test Boss\]$/);
});

test('без причины: ремонт — «Service», из ремонта — «Ready for rent», не «Accepted»', () => {
  assert.equal(statusChangeText(ev({ kind: 'service', date_to: '2026-12-20' }), CRV, { portalStatus: 'free' }),
    'Service\nHonda CR-V #7323\n\nUntil: 20.12.26\n\n[portal #47 · Test Boss]');
  const ready = statusChangeText(ev({ kind: 'free' }), { ...CRV, repair: 'in_repair' }, { portalStatus: 'service' });
  assert.match(ready, /^Ready for rent\nHonda CR-V #7323/);
  assert.doesNotMatch(ready, /Accepted/);
  // Аналитик подписывается по-английски
  assert.match(statusChangeText(ev({ kind: 'free' }), CRV, { portalStatus: 'rent' }, 'deposit returned', 'Analyst'), /\[portal #47 · Analyst\]$/);
});

test('причина нужна: «Свободна» у машины в аренде или брони, «Аренда» и «Бронь»; ремонт и «готова» — нет', () => {
  assert.equal(statusNeedsReason('free', { portalStatus: 'rent' }), true);
  assert.equal(statusNeedsReason('free', { portalStatus: 'reserve' }), true);
  assert.equal(statusNeedsReason('rent', { portalStatus: 'free' }), true);
  assert.equal(statusNeedsReason('reserve', null), true);
  assert.equal(statusNeedsReason('free', { portalStatus: 'service' }), false);
  assert.equal(statusNeedsReason('free', { portalStatus: 'free' }), false);
  assert.equal(statusNeedsReason('service', { portalStatus: 'rent' }), false);
});

test('«Was:» — имя клиента и когда в снимке он записан объектом { name, phone }', () => {
  assert.equal(carWords({ portalStatus: 'rent', until: '2026-12-18', holder: { client: { name: 'Test Renter', phone: '+66 81 000 0001' } } }, CRV), 'rented to Test Renter until 18.12.26');
  assert.equal(carWords({ portalStatus: 'reserve', holder: { client: { phone: '+66 81 000 0002' }, from: '2026-12-20' } }, CRV), 'booked for +66 81 000 0002 20.12.26');
  // Арендатор только контактом-объектом («@ник» из отчёта группы)
  assert.equal(carWords({ portalStatus: 'rent', until: '2026-12-18', holder: { client: '', contact: { name: '@test_nick', phone: '' } } }, CRV), 'rented to @test_nick until 18.12.26');
  assert.equal(carWords({ portalStatus: 'rent', until: '2026-12-18', holder: { contact: { name: '', phone: '' } } }, CRV), 'rented until 18.12.26');
});

test('статус словами для «Was:»', () => {
  assert.equal(carWords({ portalStatus: 'service' }, { repairUntil: '2026-12-31' }), 'in service until 31.12.26');
  assert.equal(carWords({ portalStatus: 'free' }, { parkingId: null }), 'free (office)');
  assert.equal(carWords(null, CRV), '');
  assert.equal(statusWords({ kind: 'reserve', from: '2026-12-20' }), 'booked 20.12.26');
});

/* ------------------------------------------------------------------ Задания курьеру */

const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const NOW = Date.parse('2026-12-16T12:00:00+07:00');
const ago = (h) => new Date(NOW - h * 3600000).toISOString();
let n = 0;
function msg(ts, text) {
  const p = parseMessage(text);
  const mid = `t${++n}`;
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, media_count, kind, status, data) VALUES (?, 'test', ?, '66800000050', 'Test Manager', ?, 0, ?, 'parsed', ?)",
    mid, ts, text, p.kind, JSON.stringify({ plates: p.plates, fields: p.fields }));
  return mid;
}

test('время из «Time:» — для порядка в маршруте', () => {
  assert.equal(taskTime('2pm'), '14:00');
  assert.equal(taskTime('14.30'), '14:30');
  assert.equal(taskTime('9:05 please'), '09:05');
  assert.equal(taskTime('12 am'), '00:00');
  assert.equal(taskTime('asap'), '');
});

test('задание с @номером — курьеру из «Доступов»; деньги, место, шлемы, время', async () => {
  msg(ago(3), 'To pick up\nHonda ADV 350 #5951\nTime: 2pm\nLocation: https://maps.example/abc\nTo receive: 500 thb for pick up\nTo return: 300 USDT by transfer\nHelmets: 2\n@66800000041 pls now');
  msg(ago(2), 'To pick up\nYamaha NMAX #5952\nTime: 10:00\n@66800000042');
  msg(ago(1), 'To change\nFrom: Honda Click #5953\nTo: Honda PCX #5960\nTime: 16:00');
  const mine = await courierTasks({ who: 'Test Rider One', now: NOW });
  assert.deepEqual(mine.map((x) => x.plate), ['5951', '5953'], 'своё и никому не поручённое, чужое — нет');
  const t = mine[0];
  assert.equal(t.task, 'pickup');
  assert.equal(t.at, '14:00');
  assert.equal(t.mine, true);
  assert.equal(t.location, 'https://maps.example/abc');
  assert.equal(t.helmets, 2);
  assert.deepEqual(t.money, ['To receive: 500 thb for pick up', 'To return: 300 USDT by transfer']);
  assert.deepEqual(t.assignees, ['Test Rider One'], 'номер WhatsApp → имя из «Доступов»');
  assert.equal(t.contact, '', 'без права на клиентов — без контакта');
  const swap = mine[1];
  assert.equal(swap.task, 'change');
  assert.equal(swap.plateTo, '5960');
  assert.equal(swap.nobody, true);
  // Владелец и админ («смотреть как») — все задания, по времени
  const all = await courierTasks({ who: null, now: NOW });
  assert.deepEqual(all.map((x) => x.plate), ['5952', '5951', '5953']);
  assert.equal(assignedTo(all[0], 'Test Rider Two'), true);
});

test('задание закрывается: «Accepted» в группе после него, возврат в портале; старше 2 дней — нет', async () => {
  msg(ago(5), 'To pick up\nHonda Scoopy #5971\n@66800000041');
  msg(ago(4), 'Accepted\nHonda Scoopy #5971\nFuel: 50%');
  msg(ago(60), 'To pick up\nHonda Wave #5972\n@66800000041');
  msg(ago(5), 'To pick up\nHonda Zoomer #5973\n@66800000041');
  msg(ago(5), 'To pick up\nHonda Forza #5974\n@66800000041');
  const cars = [
    { plate: '5973', status: 'free', last: { kind: 'p_free', at: ago(1) } },
    { plate: '5974', status: 'rent', last: { kind: 'payment', at: ago(1) } }
  ];
  const plates = (await courierTasks({ who: 'Test Rider One', now: NOW, cars })).map((x) => x.plate);
  assert.ok(!plates.includes('5971'), '«Accepted» после задания закрывает его');
  assert.ok(!plates.includes('5972'), 'старше 2 дней');
  assert.ok(!plates.includes('5973'), 'возврат в портале после задания');
  assert.ok(plates.includes('5974'), 'оплата — не возврат: задание остаётся');
});
