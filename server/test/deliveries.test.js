// 🛵 Доставки броней на пульте (решение владельца 01.01.2027). Владелец увидел в группе «Booking & delivery … Time: now», а на
// пульте — «заданий нет». Теперь доставка — задание курьеру: место и время из отчёта или формы, «сейчас» без курьера
// 15 минут — красное. Смена курьера начинается утром, а не в полночь. Данные выдуманные.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-03-10T12:00:00+07:00') });
const skip = (min) => mock.timers.setTime(Date.now() + min * 60000);
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const fleet = await import('../src/fleet.js');
const { storeMessage } = await import('../src/journal/journal.js');
const { fleetNow, forgetFleetNow, dayPlan, withPlaces } = await import('../src/gameDesk.js');
const { couriersNow, fleetRows, setTaskOff, shiftFrom } = await import('../src/pultFacts.js');
const { bookedReport, whereTo } = await import('../src/deliveries.js');
const alerts = await import('../src/apAlerts.js');
const cards = await import('../src/pultCard.js');
const pult = await import('../src/pult.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { bangkokDay, addDaysIso } = await import('../src/util.js');

const BOSS = { id: 1, email: 'owner@example.com', name: 'Owner Test', role: 'admin', roleId: 'owner', perms: [] };
const add = (name, roleId, whatsapp) => access.saveStaff({ name, email: `${name.toLowerCase().replace(/\W+/g, '')}@example.com`, roleId, whatsapp, active: true }, 'test', { isAdminEmail: () => false });
add('Owner Test', 'owner', '66800000001');
add('Rider One', 'courier', '66800000061');
add('Rider Two', 'courier', '66800000062');
_setWsSnapshot({ updatedAt: new Date().toISOString(), windowFrom: '2027-02-01T00:00:00Z', windowTo: '2027-05-01T00:00:00Z', cars: [] });

const day = (o) => addDaysIso(bangkokDay(Date.parse('2027-03-10T12:00:00+07:00')), o);
const dot = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(2, 4)}`;
const unit = (plate, model = 'Scoot') => saveVehicle({ plate, type: 'scooter', brand: 'Test', model: `${model} ${plate}`, clientModel: `Test ${model} ${plate}` }, BOSS.email);
let n = 0;
const write = (text, { who = 'Jay Manager', author = '66800000003', quoted = null } = {}) => {
  const id = `DL${n += 1}`;
  storeMessage({ id, source: 'live', ts: new Date().toISOString(), author, authorName: who, text, mediaCount: 0, quotedId: quoted });
  invalidateStatuses(); fleet.invalidateFleet(); forgetFleetNow();
  return id;
};
const booking = (plate, from, lines, head = 'Booking & delivery') => write(`${head}\nTest Scoot ${plate} #${plate}\n\nFrom: ${dot(day(from))}\nTo: ${dot(day(from + 4))}\n\nRent: 3,000 thb\n${lines}\n\nContact\n+66 80 001 ${plate}`);
const fresh = () => { invalidateStatuses(); fleet.invalidateFleet(); forgetFleetNow(); pult.dropPultCache(); };
const now = async () => { fresh(); return couriersNow(await fleetNow(), Date.now()); };
const taskOf = async (plate) => (await now()).tasks.find((t) => t.plate === plate) || null;
const red = async (plate) => {
  fresh();
  const list = await alerts.conditions(Date.now(), { rows: await fleetRows(Date.now()), board: { requests: [], pickups: [], returns: [], done: 0 }, tasks: (await couriersNow(await fleetNow(), Date.now())).tasks });
  return list.find((c) => c.kind === 'courier' && c.plate === plate) || null;
};

test('«Booking & delivery … Time: now» – задание курьеру сразу: место, деньги, «сейчас»', async () => {
  const v = unit('7811');
  booking('7811', 0, 'Delivery: 500 thb\nTime: now\nLocation: https://maps.example/abc');
  const t = await taskOf('7811');
  assert.ok(t, 'задание есть');
  assert.deepEqual([t.task, t.day, t.now, t.nobody, t.location, t.vehicleId], ['deliver', 0, true, true, 'https://maps.example/abc', v.id]);
  // Карточка выдачи знает то же самое
  const c = cards.cardView(await cards.cardOf({ task: t.id }, BOSS, Date.now()));
  const facts = Object.fromEntries(c.facts.map((f) => [f[0], f[1]]));
  assert.match(facts['Как получит'], /доставка: .*maps\.example/);
  assert.match(facts['Кто везёт'], /никто не назначен/);
});

test('везут по часам, с курьером, завтра; сами приедут – не задание', async () => {
  for (const p of ['7812', '7813', '7814', '7815']) unit(p);
  booking('7812', 0, 'Delivery time: 3:30pm\nLocation: Test Hotel\n@66800000061');
  booking('7813', 1, `Delivery: 500 thb\nTime: 11am (${dot(day(1)).slice(0, 5)})\nLocation: Test Villa`);
  booking('7814', 0, 'Pickup at the office, 4pm', 'Booking');
  booking('7815', 1, 'Time: now\nLocation: Test Villa');
  const { tasks, people } = await now();
  const by = Object.fromEntries(tasks.map((t) => [t.plate, t]));
  assert.deepEqual([by['7812'].time, by['7812'].location, by['7812'].who, by['7812'].nobody, by['7812'].now], ['15:30', 'Test Hotel', ['Rider One'], false, false]);
  assert.deepEqual([by['7813'].day, by['7813'].time], [1, '11:00']);
  assert.equal(by['7814'], undefined, 'клиент приедет в офис сам');
  assert.deepEqual([by['7815'].day, by['7815'].now, by['7815'].time], [1, false, ''], '«now» в брони на завтра – не «прямо сейчас»');
  assert.deepEqual(people.find((p) => p.name === 'Rider One').tasks.length, 1);
  assert.deepEqual(tasks.map((t) => t.day), [...tasks.map((t) => t.day)].sort(), 'сегодняшние – первыми');
});

test('«сейчас» без курьера: 15 минут ждём, потом красное; «ok» в ответ или задание с пульта – снимает', async () => {
  for (const p of ['7821', '7822', '7823']) unit(p);
  const first = booking('7821', 0, 'Time: now\nLocation: Test Hotel');
  const second = booking('7822', 0, 'Time: now\nLocation: Test Hotel');
  booking('7823', 0, 'Delivery time: 1pm\nLocation: Test Hotel');
  skip(14);
  assert.equal(await red('7821'), null, 'ещё ждём');
  skip(2);
  const e = await red('7821');
  assert.equal(e.level, 'red');
  assert.match(e.title, /Нужно сейчас, а курьера нет: Test Scoot 7821 7821/);
  assert.match(e.text, /Отвезти клиенту.*никто не взял.*Test Hotel/);
  assert.equal(e.data.deliver, true);
  assert.equal(await red('7823'), null, 'есть время – не срочно');
  write('ok', { who: 'Rider One', author: '66800000061', quoted: first });
  assert.equal(await red('7821'), null, 'курьер ответил «ok»');
  write('how much?', { who: 'Rider One', author: '66800000061', quoted: second });
  assert.ok(await red('7822'), 'вопрос – не согласие');
  // Забрать у клиента «сейчас» – то же правило
  unit('7824');
  write('To pick up\nTest Scoot 7824 #7824\nTime: now\nLocation: Test Beach');
  skip(16);
  const p = await red('7824');
  assert.match(p.text, /Забрать у клиента/);
  assert.equal(p.data.deliver, false);
});

test('выдали, отменили, сняли с пульта – задания нет', async () => {
  for (const p of ['7831', '7832', '7833']) unit(p);
  for (const p of ['7831', '7832', '7833']) booking(p, 0, 'Time: now\nLocation: Test Hotel');
  write(`Rented\nTest Scoot 7831 #7831\n\nFrom: ${dot(day(0))}\nTo: ${dot(day(4))}\n\nRent: 3,000 thb\n\nContact\n+66 80 001 7831`);
  assert.equal(await taskOf('7831'), null, 'выдали');
  setTaskOff((await taskOf('7832')).id, true);
  assert.equal(await taskOf('7832'), null, 'сняли');
  const t = await taskOf('7833');
  const again = booking('7833', 0, 'Time: now\nLocation: Test Hotel');
  assert.equal((await taskOf('7833')).id, t.id, 'второй отчёт о той же брони задание не удваивает');
  assert.ok(again);
});

test('бронь перенесли на другую технику – место и время берём из отчёта о прежней', async () => {
  const a = unit('7841'), b = unit('7842');
  const id = booking('7841', 1, `Delivery: 500 thb\nTime: 10am (${dot(day(1)).slice(0, 5)})\nLocation: Test Pier`);
  db.raw.prepare(`INSERT INTO booking_cancels (ref_key, refs, plate_key, plate, date_from, date_to, reason, comment, prepaid, at) VALUES (?, '[]', '7841', '7841', ?, ?, 'other', 'Бронь перенесена на #7842 (Аналитик)', 0, ?)`)
    .run(`group:${id}`, day(1), day(5), new Date().toISOString());
  addStatusEvent(b, { kind: 'reserve', from: day(1), to: day(5), clientName: 'Moved Client', clientPhone: '+66 80 001 7841' }, BOSS);
  const r = bookedReport('7842', day(1));
  assert.deepEqual([r.time, r.delivery], ['10:00', true]);
  const t = await taskOf('7842');
  assert.deepEqual([t.day, t.time, t.location], [1, '10:00', 'Test Pier']);
  assert.ok(a);
});

test('табло и «Мой маршрут» читают место там же', async () => {
  fresh();
  const plan = withPlaces(dayPlan(await fleetNow(), Date.now(), false, 1)).map(whereTo);
  const x = plan.find((p) => p.plate === '7813');
  assert.deepEqual([x.place.delivery, x.place.time], [true, '11:00']);
  assert.ok(x.report.row.id);
});

test('смена начинается в 06:00: кто писал ночью, утром ещё не вышел', async () => {
  mock.timers.setTime(Date.parse('2027-03-11T00:30:00+07:00'));
  write('Accepted tomorrow', { who: 'Rider Two', author: '66800000062' });
  const on = async () => (await now()).people.find((p) => p.name === 'Rider Two').shift;
  assert.equal(await on(), true, 'ночью писал только что – ещё на смене');
  mock.timers.setTime(Date.parse('2027-03-11T04:00:00+07:00'));
  assert.equal(await on(), false);
  mock.timers.setTime(Date.parse('2027-03-11T09:00:00+07:00'));
  assert.equal(await on(), false, 'утром не вышел');
  write('Good morning', { who: 'Rider Two', author: '66800000062' });
  assert.equal(await on(), true);
  assert.equal(new Date(shiftFrom(Date.now())).toISOString(), '2027-03-10T23:00:00.000Z');
});
