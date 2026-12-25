// После первой инвентаризации (решение владельца 25.12): «changed from …» закрывает аренду прежней машины; чужой номер
// в отчёте о заборе или продлении находится по телефону клиента; разовая правка #554 освобождает технику, которая
// стоит у нас, и ничего не трогает на чужих данных. Клиенты и суммы выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const { parseMessage } = await import('../src/journal/parse.js');
const an = await import('../src/analyst.js');
const { strangerProposals, strangerValid } = await import('../src/analystPlates.js');
const { recordOf, obsDecide } = await import('../src/analystObserver.js');
const { hypQuestionText } = await import('../src/analystQuestions.js');
const { saveVehicle, getVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { addStatusEvent, invalidateStatuses, statusHistories } = await import('../src/vehicleStatus.js');
const { vehiclePayments } = await import('../src/vehiclePay.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { bangkokDay } = await import('../src/util.js');
const { stockCheck554 } = await import('../src/oneOffFixes.js');

const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const admin = { email: 'admin554@test.dev', name: 'Test Admin', role: 'admin' };
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const dm = (offset) => { const [, m, d] = bangkokDay(now + offset * DAY).split('-'); return `${d}.${m}`; };
const fresh = () => { invalidateStatuses(); invalidateFleet(); };
const hist = (plate) => { fresh(); return { rent: null, rents: [], ...statusHistories().get(plate) }; };
const car = (plate, brand, model) => saveVehicle({ plate, type: 'motorcycle', brand, model, clientModel: `${brand} ${model}` }, admin.email);
let n = 0;
const msg = (text, ms = now - 2 * HOUR, id = `T554_${++n}`) => {
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000054', authorName: 'Test Writer', text, mediaCount: 0 });
  fresh();
  return id;
};
const row = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
const rented = (name, phone, from, to) => `Rented\n${name}\nFrom: ${dm(from)}\nTo: ${dm(to)}\nRent: 5,000 thb\nDeposit: 3,000 thb\nTotal: 8,000 thb received in cash\nContact: ${phone}`;
const find = (id) => { const out = []; strangerProposals(now, out); return out.find((x) => x.data.messageId === id); };
db.setSetting('analyst.dry', '0');
_setWsSnapshot(null);

test('«changed from Rebel300 #4401» — прежняя машина с ролью from; «time changed from 12:00» — нет', () => {
  const roles = (text) => parseMessage(text, new Date(now)).plates.map((p) => `${p.plate}:${p.role}`);
  assert.deepEqual(roles('Accepted\nHonda CBR500R #5141 (changed from Rebel300 #4401)\nMileage: 100').sort(), ['4401:from', '5141:main']);
  assert.deepEqual(roles('Accepted\nHonda CBR500R #5141\nChanged from Rebel300 #4401').sort(), ['4401:from', '5141:main']);
  assert.deepEqual(roles('Accepted\nHonda CBR500R #5141\nReturn time changed from 12:00 to 14:00'), ['5141:main']);
});

test('приняли вторую машину «changed from …» — аренда первой закрыта; деньги возврата — только у принятой', () => {
  const a = car('4401', 'Honda', 'Rebel300');
  const b = car('5141', 'Honda', 'CBR500R');
  msg(rented('Honda Rebel300 #4401', '+7 900 000-00-41', -12, -4), now - 12 * DAY);
  assert.ok(hist('4401').rent, 'в аренде');
  const was = vehiclePayments(a).length;
  msg('Accepted\nHonda CBR500R #5141 (changed from Rebel300 #4401)\nReturned: 3,000 thb in cash\nMileage: 100');
  const h = hist('4401');
  assert.equal(h.rent, null, 'аренда закрыта');
  assert.ok(Date.parse(iso(h.rents.at(-1).end)) <= now - 3 * DAY, 'концом срока, а не временем отчёта о второй');
  assert.equal(vehiclePayments(a).length, was);
  assert.equal(vehiclePayments(b).length, 1);
});

test('«changed from», но прежнюю уже выдали другому клиенту — его аренду не трогаем', () => {
  car('4402', 'Honda', 'Rebel300');
  car('5142', 'Honda', 'CBR500R');
  msg(rented('Honda Rebel300 #4402', '+7 900 000-00-42', -2, 5), now - 2 * DAY);
  msg('Accepted\nHonda CBR500R #5142 (changed from Rebel300 #4402)\nMileage: 100\nContact: +7 900 000-00-99');
  assert.ok(hist('4402').rent);
});

test('забрать не тот номер, модель та же — исправляет сам; продление без аренды у названной — тоже', async () => {
  car('1761', 'Yamaha', 'Grand Filano');
  car('1762', 'Yamaha', 'Grand Filano');
  msg(rented('Yamaha Grand Filano #1761', '+7 900 000-00-61', -10, -1), now - 10 * DAY);
  const id = msg(`Extension of the rental\nYamaha Grand Filano #1762\nFrom: ${dm(0)}\nTo: ${dm(20)}\n4,950 thb\nContact: +7 900 000-00-61`);
  const p = find(id);
  assert.deepEqual([p.rule, p.kind, p.data.fix.main, p.data.typo.swap || false], ['plate_other', 'obs', ['1761'], false]);
  assert.ok(p.confidence >= 90);
  assert.equal(strangerValid(p.data, now), true);
  await an.scanAnalyst(now);
  assert.deepEqual(recordOf(row(id)).main, ['1761']);
  assert.equal(hist('1762').rent, null, 'названная машина свободна');
  assert.equal(hist('1761').rent.until, bangkokDay(now + 20 * DAY));
  const a = db.raw.prepare("SELECT id FROM analyst_actions WHERE rule = 'plate_other'").get();
  await an.undoAction(a.id, admin);
  assert.deepEqual(recordOf(row(id)).main, ['1762'], '«Отменить» — номер как в сообщении');
});

test('модель другая — вопрос простыми словами; «пересел» закрывает прежнюю аренду', () => {
  car('3131', 'Honda', 'CB150R');
  car('6161', 'Yamaha', 'XSR155');
  msg(rented('Honda CB150R #3131', '+7 900 000-00-31', -8, 10), now - 8 * DAY);
  const id = msg('To pick up\nYamaha XSR155 #6161\nTime: now\nLocation: Test Hotel\nContact: +7 900 000-00-31');
  const p = find(id);
  assert.deepEqual([p.confidence, p.data.typo.swap, p.data.typo.now, p.data.typo.was], [80, true, '3131', '6161']);
  assert.match(hypQuestionText({ kind: 'obs', rule: p.rule, data: p.data }), /says Yamaha XSR155 #6161, but this client rented Honda CB150R #3131\. Which one was it\?/);
  obsDecide({ data: structuredClone(p.data) }, 'keep', { email: 'ai:analyst' });
  const rec = recordOf(row(id));
  assert.deepEqual([rec.main, rec.from], [['6161'], '3131']);
  assert.equal(strangerValid(p.data, now), false, 'вопрос больше не нужен');
});

test('не срабатывает: клиент недавно был на названной машине; клиент неизвестен; телефон не совпал ни с кем', () => {
  car('5951', 'Honda', 'ADV350');
  car('2841', 'Honda', 'ADV350');
  msg(rented('Honda ADV350 #5951', '+7 900 000-00-51', -20, -10), now - 20 * DAY);
  msg('Accepted\nHonda ADV350 #5951\nMileage: 100\nContact: +7 900 000-00-51', now - 10 * DAY);
  msg(rented('Honda ADV350 #2841', '+7 900 000-00-51', -9, 5), now - 9 * DAY);
  assert.equal(find(msg('Accepted\nHonda ADV350 #5951\nMileage: 120\nContact: +7 900 000-00-51')), undefined);
  assert.equal(find(msg('To pick up\nHonda ADV350 #5951\nTime: now')), undefined);
  assert.equal(find(msg('To pick up\nHonda ADV350 #5951\nTime: now\nContact: +7 900 000-00-77')), undefined);
});

test('#554: на чужих данных — ничего; на своих освобождает по одной, деньги те же; второй раз — ничего', async () => {
  const FLAG = 'fix:stock-check-554';
  await stockCheck554();
  assert.match(db.getSetting(FLAG), /^done .*: —$/);
  db.setSetting(FLAG, '');

  const T = (s) => Date.parse(s);
  const v = { late: car('8209', 'Honda', 'CBR650R'), cb: car('3136', 'Honda', 'CB150R'), xsr: car('6164', 'Yamaha', 'XSR155'), gold: car('1765', 'Yamaha', 'Grand Filano'), green: car('1764', 'Yamaha', 'Grand Filano') };
  // 8209: продлили позже, чем Аналитик поставил возврат
  addStatusEvent(v.late, { kind: 'rent', to: '2026-12-21', clientName: 'Test' }, admin, T('2026-12-20T14:16:00.000Z'));
  addStatusEvent(v.late, { kind: 'free' }, admin, T('2026-12-20T09:00:00.000Z'));
  const free = db.raw.prepare("SELECT id FROM vehicle_events WHERE plate_key = '8209' AND kind = 'free'").get().id;
  run('UPDATE vehicle_events SET id = 84 WHERE id = ?', free);
  // 3136 и задача забрать #6164 с повтором
  msg('Rented\nHonda CB150R #3136\nFrom: 12.12.26\nTo: 11.01.27\nRent: 6,500 thb\nContact: +7 900 000-00-36', T('2026-12-12T11:18:00.000Z'), 'ACDA4566EEE8B534B343B78FED46F654');
  for (const id of ['AC88D8BFD01E5FF7F8A42D3708BBA125', 'AC8E006F5CF50C5FF1AECDA27B0DD279']) msg('To pick up\nYamaha XSR155 #6164\nTime: now\nLocation: Test', T('2026-12-24T05:21:49.000Z'), id);
  run("INSERT INTO cash_moves (id, at, dir, kind, category, amount, currency, thb, method, plate, vehicle_id) VALUES (145, '2026-12-24T06:15:56.394Z', 'out', 'deposit_refund', 'deposit', 6000, 'THB', 6000, 'cash', '3136', ?)", v.cb.id);
  // Продление 1764, записанное на 1765
  msg('Rented\nYamaha Grand Filano #1764\nFrom: 03.12.26\nTo: 13.12.26\nRent: 3,000 thb', T('2026-12-03T09:33:00.000Z'));
  msg('Extension of the rental\nYamaha Grand Filano #1765\nFrom: 13.12.26\nTo: 12.01.27\n4,950 thb', T('2026-12-15T04:55:58.000Z'), 'ACA68F3E8940725D673933BE6D99AF19');
  for (const p of ['8209', '3136', '6164', '1765']) assert.ok(hist(p).rent, `${p} в аренде`);
  const money = () => ({ ...db.raw.prepare('SELECT COUNT(*) AS n, SUM(thb) AS s FROM cash_moves').get() });
  const was = money();
  const posts = db.raw.prepare("SELECT COUNT(*) AS n FROM vehicle_events WHERE wa_status NOT IN ('off') OR wa_status IS NULL").get().n;

  await stockCheck554();
  for (const p of ['8209', '3136', '6164', '1765']) assert.equal(hist(p).rent, null, `${p} свободна`);
  assert.equal(hist('1764').rent.until, '2027-01-12', 'продление — у 1764');
  assert.deepEqual(money(), was);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM vehicle_events WHERE wa_status NOT IN ('off') OR wa_status IS NULL").get().n, posts, 'в группу ничего');
  assert.match(db.getSetting(FLAG), /8209, 6164, 3136, 1765 → 1764/);
  const events = db.raw.prepare('SELECT COUNT(*) AS n FROM vehicle_events').get().n;
  await stockCheck554();
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM vehicle_events').get().n, events);
  assert.equal(getVehicle(v.cb.id).repair, 'ok');
});
