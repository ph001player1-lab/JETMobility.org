// «Когда фактически выдали»: выдали раньше, внесли позже — аренда с того времени; ответ «issued» в группе берёт время
// брони; разовое исправление прошлых выдач Аналитика (клиент «[object Object]», аренда с момента ответа). Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const vs = await import('../src/vehicleStatus.js');
const aq = await import('../src/analystQuestions.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { fixAnalystIssued } = await import('../src/oneOffFixes.js');
const { checkoutTime } = await import('../src/rentRules.js');

const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const DAY = 86400000;
const dayIso = (n) => new Date(Date.now() + n * DAY + 7 * 3600000).toISOString().slice(0, 10);

test('actualIssueAt: пусто — сейчас, прошлое — любое, будущее — ошибка', () => {
  const now = Date.parse('2026-12-13T15:00:00+07:00');
  assert.equal(vs.actualIssueAt('', now), null);
  assert.equal(vs.actualIssueAt(null, now), null);
  assert.equal(vs.actualIssueAt('2026-12-12T18:00:00+07:00', now), Date.parse('2026-12-12T18:00:00+07:00'));
  assert.equal(vs.actualIssueAt('2026-09-01T10:00:00+07:00', now), Date.parse('2026-09-01T10:00:00+07:00'), 'любая прошлая дата');
  assert.equal(vs.actualIssueAt('2026-12-13T14:58:00+07:00', now), null, 'пару минут назад — это «сейчас»');
  assert.equal(vs.actualIssueAt('2026-12-14T10:00:00+07:00', now), undefined, 'будущее — нельзя');
  assert.equal(vs.actualIssueAt('вчера', now), undefined);
});

test('ответ «issued 12.12» — день выдачи; время — из брони', () => {
  const at = Date.parse('2026-12-13T12:30:00+07:00');
  assert.deepEqual(aq.ruleAnswer('notissued', 'issued 12.12', at), { action: 'issued', date: '2026-12-12' });
  assert.deepEqual(aq.ruleAnswer('notissued', 'issued yesterday', at), { action: 'issued', date: null });
  const d = { from: '2026-12-12', to: '2026-12-13', pickupAt: '2026-12-12T11:00:00.000Z' };
  assert.equal(aq.issuedAtOf(d, null, at), Date.parse('2026-12-12T11:00:00.000Z'), 'в день брони — расчётный час брони');
  assert.equal(aq.issuedAtOf(d, '2026-12-12', at), Date.parse('2026-12-12T11:00:00.000Z'));
  assert.equal(aq.issuedAtOf(d, '2026-12-13', at), Date.parse('2026-12-13T12:00:00+07:00'), 'другой день — полдень');
  assert.equal(aq.issuedAtOf({ from: '2026-12-12' }, null, at), Date.parse('2026-12-12T12:00:00+07:00'));
  assert.equal(aq.issuedAtOf({ from: '2026-12-20' }, null, at), at, 'не позже сейчас');
});

test('выдача задним числом: аренда с того времени, в отчёте группы — «entered later»', () => {
  const v = saveVehicle({ plate: '7741', type: 'scooter', brand: 'Test', model: 'Scooter' }, 'boss@test');
  const at = Date.now() - 20 * 3600e3;
  const ev = vs.addStatusEvent(v, { kind: 'rent', to: dayIso(2), clientName: 'Test Client' }, boss, at);
  assert.equal(ev.at, new Date(at).toISOString());
  const text = vs.eventReport(ev, 'Test Scooter');
  assert.match(text, /^Issued: \d\d\.\d\d\.\d{4} \d\d:\d\d \(entered later\)$/m);
  const fresh = vs.addStatusEvent(v, { kind: 'rent', to: dayIso(2) }, boss);
  assert.doesNotMatch(vs.eventReport(fresh, 'Test Scooter'), /entered later/, 'выдали сейчас — строки нет');
});

test('клиент целиком ({ name, phone }) пишется именем и телефоном, не «[object Object]»', () => {
  const v = saveVehicle({ plate: '7742', type: 'scooter', brand: 'Test', model: 'Scooter' }, 'boss@test');
  const ev = vs.addStatusEvent(v, { kind: 'rent', to: dayIso(1), clientName: { name: 'Test Client', phone: '+66 80 000 0001' } }, boss);
  assert.equal(ev.client_name, 'Test Client');
  assert.equal(ev.client_phone, '+66 80 000 0001');
});

test('разовое исправление: выдача Аналитика — клиент из брони, аренда с часа выдачи брони', () => {
  const v = saveVehicle({ plate: '7743', type: 'scooter', brand: 'Test', model: 'Scooter' }, 'boss@test');
  const from = dayIso(-1);
  vs.addStatusEvent(v, { kind: 'reserve', from, to: dayIso(0), clientName: 'Test Client', clientPhone: '+66 80 000 0002' }, boss, Date.now() - 2 * DAY);
  const analyst = { email: 'ai:analyst', name: 'Аналитик' };
  const ev = vs.addStatusEvent(v, { kind: 'rent', to: dayIso(0), note: 'Issued · answer in the work group' }, analyst);
  db.raw.prepare('UPDATE vehicle_events SET client_name = ? WHERE id = ?').run('[object Object]', ev.id);
  fixAnalystIssued();
  const row = db.raw.prepare('SELECT * FROM vehicle_events WHERE id = ?').get(ev.id);
  assert.equal(row.client_name, 'Test Client');
  assert.equal(row.client_phone, '+66 80 000 0002');
  assert.equal(row.at, new Date(Date.parse(`${from}T${checkoutTime()}:00+07:00`)).toISOString(), 'аренда — с дня брони');
  assert.match(db.getSetting('fix:analyst-issued-1'), /moved 1, client 1/);
  // Второй запуск ничего не трогает
  db.raw.prepare('UPDATE vehicle_events SET client_name = ? WHERE id = ?').run('[object Object]', ev.id);
  fixAnalystIssued();
  assert.equal(db.raw.prepare('SELECT client_name FROM vehicle_events WHERE id = ?').get(ev.id).client_name, '[object Object]');
});
