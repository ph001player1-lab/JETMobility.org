// Предоплата отменённой брони осталась у нас — выручка в день отмены, откуда бы ни была бронь (решение владельца 27.12):
// отчёт группы, приход бухгалтера, касса Автопроката, портал. Каждая сумма — один раз; вернули, перенесли, клиент всё-таки
// взял технику — не выручка; долга перед клиентом после отмены нет. Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const fin = await import('../src/finance.js');
const kept = await import('../src/keptPrepay.js');
const bc = await import('../src/bookingCancel.js');
const answer = await import('../src/analystBookingAnswer.js');
const cr = await import('../src/cancelReport.js');
const { countedPortalRows } = await import('../src/moneyTwins.js');
const { cancelOperation } = await import('../src/opsRegistry.js');
const { addCashMove } = await import('../src/cashMoves.js');
const { vehicleEvents } = await import('../src/vehicleMoney.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { dealsOfVehicle, dealById, invalidateDeals } = await import('../src/deals.js');
const { MIGRATIONS } = await import('../src/migrations.js');
const { todayIso } = await import('../src/dates.js');

const DAY = 86400e3;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const day = (offset) => todayIso(new Date(now + offset * DAY));
const dmy = (offset) => { const d = day(offset); return `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(2, 4)}`; };
const boss = { email: 'boss638@test.dev', name: 'Test Owner', role: 'owner' };
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: iso(now), rates: { THB: 1, USD: 33, EUR: 36, RUB: 0.4 } }));
db.setSetting('analyst.dry', '0');

const fresh = () => { invalidateStatuses(); invalidateDeals(); invalidateFleet(); fin.resetPrepayRepeats(); };
const car = (plate) => { const v = saveVehicle({ plate, type: 'car', brand: 'Test', model: `Car ${plate}`, clientModel: `Test Car ${plate}` }, boss.email); fresh(); return v; };
let n = 0;
const say = (text, ms, quoted = null) => {
  const id = `T638_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000638', authorName: 'Test Manager', text, mediaCount: 0, quotedId: quoted });
  fresh();
  return id;
};
// Отчёты разнесены по времени: почти одинаковые тексты одного автора подряд портал считает повтором
let slot = 0;
const booking = (plate, phone, from, to, prepaid, ms = now - 5 * DAY - 7 * 3600e3 * slot++) => say(`Booking
Test Car #${plate}

From: ${dmy(from)}
To: ${dmy(to)}

Rent: 20,000 thb
Booking received: ${prepaid} (transfer)

Contact
Test Client ${phone}`, ms);
const bookingCard = (v) => { fresh(); return dealsOfVehicle(v.id, { now: Date.now() }).cards.find((c) => c.kind === 'booking'); };
const dealOf = (v) => dealById(bookingCard(v).id, Date.now());
const cancel = (v, refund, code = 'refused') => bc.cancelBooking(bookingCard(v).id, code, 'тест', boss, Date.now(), { quiet: true, refund });
/** Выручка из предоплат этой машины: [[день, сумма]] */
const earned = (plate) => { fresh(); return countedPortalRows().filter((r) => r.op === 'earned' && r.m.plates[0]?.plate === plate).map((r) => [todayIso(new Date(r.at)), r.m.revenue]); };
const owed = async (plate) => { fresh(); return (await fin.financeReport({ from: day(-20), to: day(0) }, Date.now())).prepaidFuture.list.filter((x) => x.plates.includes(plate)).length; };
const cashbook = (plate, client, thb, ms) => run("INSERT INTO fin_cashbook (ts, client, purpose, account, vehicle, plate, income, expense) VALUES (?, ?, 'Предоплата за заявку/бронь', 'Test RUB', 'T', ?, ?, 0)", iso(ms), client, plate, thb);

test('бронь из группы: осталась у нас — выручка в день отмены один раз, прихода нет, долга перед клиентом больше нет', async () => {
  const v = car('6101');
  booking('6101', '+66 80 000 6101', 5, 12, '3,000 thb');
  assert.deepEqual(earned('6101'), [], 'бронь в силе — ещё не выручка');
  assert.equal(await owed('6101'), 1, 'предоплата — наш долг перед клиентом');
  const before = (await fin.financeReport({ from: day(0), to: day(0) }, Date.now())).summary;
  await cancel(v, { mode: 'kept' });
  assert.deepEqual(earned('6101'), [[day(0), 3000]]);
  assert.equal(await owed('6101'), 0);
  const after = (await fin.financeReport({ from: day(0), to: day(0) }, Date.now())).summary;
  assert.equal(after.revenue - before.revenue, 3000);
  assert.equal(after.moneyIn - before.moneyIn, 0, 'деньги пришли раньше');
  // Отмену вернули — выручки нет
  bc.dropCancels([], null, boss, db.raw.prepare("SELECT id FROM booking_cancels WHERE plate = '6101'").all().map((r) => r.id));
  assert.deepEqual(earned('6101'), []);
});

test('вернули — не выручка; вернули часть — выручка остаток; не ответили — осталась по правилу компании', async () => {
  const back = car('6102');
  booking('6102', '+66 80 000 6102', 5, 12, '4,000 thb');
  await cancel(back, { mode: 'returned' });
  assert.deepEqual(earned('6102'), []);
  assert.equal(await owed('6102'), 0, 'вернули — не должны');
  const part = car('6103');
  booking('6103', '+66 80 000 6103', 5, 12, '5,000 thb');
  await cancel(part, { mode: 'partial', amount: 1500 });
  assert.deepEqual(earned('6103'), [[day(0), 3500]]);
  assert.deepEqual(bc.parseRefund(null, 5000), { mode: 'kept' });
  assert.deepEqual(bc.parseRefund({ mode: 'partial', amount: '1,500' }, 5000), { mode: 'partial', amount: 1500 });
  assert.throws(() => bc.parseRefund({ mode: 'partial', amount: 5000 }, 5000), /bad_refund_amount/);
});

test('та же предоплата и у бухгалтера — один раз; только у бухгалтера — тоже выручка', async () => {
  const both = car('6104');
  booking('6104', '+66 80 000 6104', 6, 12, '3,300 thb');
  const move = (plate, thb, ms) => run(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, plate, note, by_email, by_name)
    VALUES (?, 'in', 'income', 'other', ?, 'THB', ?, 'transfer', ?, 'Booking', 'acc@test', 'Test Accountant')`, iso(ms), thb, thb, plate);
  move('6104', 3300, now - 5 * DAY + 3600e3);
  await cancel(both, { mode: 'kept' });
  assert.equal(earned('6104').reduce((s, x) => s + x[1], 0), 3300);

  const desk = car('6105');
  say(`Booking\nTest Car #6105\n\nFrom: ${dmy(6)}\nTo: ${dmy(12)}\n\nRent: 9,000 thb\n\nContact\nTest Client +66 80 000 6105`, now - 5 * DAY);
  move('6105', 2200, now - 4 * DAY);
  fresh();
  assert.equal(countedPortalRows().find((r) => r.m.plates[0]?.plate === '6105' && r.op === 'income').m.prepaid, 2200, 'у бухгалтера — предоплата, не выручка');
  await cancel(desk, { mode: 'kept' });
  assert.deepEqual(earned('6105'), [[day(0), 2200]]);
});

test('касса Автопроката: предоплата того же клиента — выручка; чужая и ушедшая в аренду — нет; по машине — один раз', async () => {
  db.setSetting('cashbook_import', JSON.stringify({ coveredFrom: iso(now - 90 * DAY), coveredTo: iso(now - 20 * DAY) }));
  const reserve = (v, phone) => addStatusEvent(v, { kind: 'reserve', from: day(4), to: day(9), clientName: 'Test Island', clientPhone: phone }, boss, now - 30 * DAY);
  const mine = car('6106');
  cashbook('6106', '+66800006106', 7000, now - 30 * DAY);
  reserve(mine, '+66 80 000 6106');
  await answer.closeBooking(dealOf(mine), { code: 'refused', comment: 'тест', refund: { mode: 'kept' } }, { staff: boss });
  assert.deepEqual(earned('6106'), [[day(0), 7000]]);
  assert.equal(vehicleEvents('6106').income.reduce((s, x) => s + x.thb, 0), 7000, 'касса Автопроката уже в деньгах машины');

  const alien = car('6107');
  cashbook('6107', '+66800009999', 4400, now - 30 * DAY);
  reserve(alien, '+66 80 000 6107');
  await answer.closeBooking(dealOf(alien), { code: 'refused', comment: 'тест', refund: { mode: 'kept' } }, { staff: boss });
  assert.deepEqual(earned('6107'), [], 'предоплата другого клиента');

  const took = car('6108');
  car('6109');
  cashbook('6108', '+66800006108', 5000, now - 30 * DAY);
  reserve(took, '+66 80 000 6108');
  await answer.closeBooking(dealOf(took), { code: 'refused', comment: 'тест', refund: { mode: 'kept' } }, { staff: boss });
  assert.equal(earned('6108').length, 1);
  addStatusEvent({ plate: '6109' }, { kind: 'rent', from: day(0), to: day(9), clientName: 'Test Island', clientPhone: '+66 80 000 6108' }, boss, Date.now());
  assert.deepEqual(earned('6108'), [], 'клиент взял другую машину — предоплата в той аренде');
});

test('перенесли на другую машину — не выручка: деньги ушли с бронью', async () => {
  const a = car('6110');
  car('6111');
  booking('6110', '+66 80 000 6110', 5, 12, '6,000 thb', now - 5 * DAY);
  booking('6111', '+66 80 000 6110', 5, 12, '6,000 thb', now - 3 * DAY);
  await cancel(a, { mode: 'moved' });
  assert.deepEqual([...earned('6110'), ...earned('6111')], []);
  assert.equal(kept.fateOf({ comment: 'Бронь перенесена на #6111 (Аналитик)' }), 'moved');
  assert.equal(kept.fateOf({ comment: 'Не выдана: клиент взял #6111' }), 'moved');
  assert.equal(kept.fateOf({ comment: 'дубль' }), 'none');
  assert.equal(kept.fateOf({ comment: 'Клиент отказался' }), 'kept');
});

test('бронь портала с деньгами: считается один раз, вместе с её отчётом группы', async () => {
  const v = car('6112');
  const op = Number(run("INSERT INTO op_drafts (status, form, result, staff_email, staff_name, created_at, updated_at, done_at) VALUES ('done', ?, '[]', ?, ?, ?, ?, ?)",
    JSON.stringify({ kind: 'booking', vehicleId: v.id, clientName: 'Test Client', clientPhone: '+66 80 000 6112', bookFrom: day(5), bookTo: day(12), paid: '2500' }), boss.email, boss.name, iso(now - 5 * DAY), iso(now - 5 * DAY), iso(now - 5 * DAY)).lastInsertRowid);
  const e = addStatusEvent(v, { kind: 'reserve', from: day(5), to: day(12), clientName: 'Test Client', clientPhone: '+66 80 000 6112', opId: op }, boss, now - 5 * DAY);
  run('UPDATE vehicle_events SET op_id = ? WHERE id = ?', op, e.id);
  addCashMove({ dir: 'in', kind: 'booking', category: 'rent', amount: 2500, currency: 'THB', method: 'transfer', vehicleId: v.id, party: 'Test Client', note: 'предоплата', opId: op }, boss);
  booking('6112', '+66 80 000 6112', 5, 12, '2,500 thb', now - 5 * DAY + 3600e3);
  fresh();
  await cancelOperation(boss, { id: `op${op}`, reasonCode: 'refused', reason: 'тест', refund: { mode: 'kept' } }, { quiet: true });
  const list = dealsOfVehicle(v.id, { now: Date.now() }).cards.filter((c) => c.kind === 'booking' && c.state !== 'cancelled');
  for (const c of list) await bc.cancelBooking(c.id, 'refused', 'тест', boss, Date.now(), { quiet: true, refund: { mode: 'kept' } });
  assert.equal(earned('6112').reduce((s, x) => s + x[1], 0), 2500);
});

test('«Booking cancelled» в группе: день отмены — день сообщения, бронь без номера машины — тоже', async () => {
  const id = say(`Booking\nTest Scooter\n\nFrom: ${dmy(6)}\nTo: ${dmy(12)}\n\nRent: 9,000 thb\nBooking received: 1,700 thb (transfer)\n\nContact\nTest Loose +66 80 000 6113`, now - 6 * DAY);
  say('Booking cancelled. We keep the booking payment.', now - 600e3, id);
  await cr.scanCancels(Date.now());
  const data = JSON.parse(db.raw.prepare('SELECT data FROM wa_messages WHERE id = ?').get(id).data);
  assert.ok(data.cancelledBy, 'бронь снята');
  fresh();
  const row = kept.keptPrepaidRows().find((r) => r.id === `earned:msg:${id}`);
  assert.equal(row?.m.revenue, 1700);
  assert.equal(todayIso(new Date(row.at)), todayIso(new Date(now - 600e3)));
});

test('отказ сказали раньше, чем закрыли бронь: день отказа — но не в прошлом, уже посчитанном месяце', async () => {
  const v = car('6114');
  booking('6114', '+66 80 000 6114', 5, 12, '1,100 thb');
  await bc.cancelBooking(bookingCard(v).id, 'refused', 'тест', boss, Date.now(), { quiet: true, refund: { mode: 'kept' } });
  const set = (at, said) => { run("UPDATE booking_cancels SET at = ?, kept_at = ? WHERE plate = '6114'", at, said); return earned('6114')[0][0]; };
  assert.equal(set('2026-12-25T05:00:00.000Z', '2026-12-03T05:00:00.000Z'), '2026-12-03');
  assert.equal(set('2026-12-02T05:00:00.000Z', '2026-11-28T05:00:00.000Z'), '2026-12-02');
});

test('прежние отмены: что с предоплатой — берём из ленты Аналитика', () => {
  const m = MIGRATIONS.find((x) => x.version === 91);
  const add = (key) => Number(run("INSERT INTO booking_cancels (ref_key, plate, reason, at) VALUES (?, '6115', 'other', ?)", key, iso(now)).lastInsertRowid);
  const a = add('group:old1:6115');
  const b = add('portal:990638');
  const act = (data) => run("INSERT INTO analyst_actions (at, key, rule, kind, target, data, confidence, state, applied_at) VALUES (?, ?, 'booking_unissued', 'bookans', 'car:6115', ?, 95, 'applied', ?)", iso(now), `stale638:${n++}`, JSON.stringify(data), iso(now));
  act({ refund: 'kept', why: 'freed', freedAt: '2026-12-03T05:00:00.000Z', undo: { cancelIds: [a] } });
  act({ refund: 'kept', why: 'took', undo: { cancelIds: [], ops: [{ refKeys: ['portal:990638'] }] } });
  m.up(db.raw);
  const row = (id) => ({ ...db.raw.prepare('SELECT refund, kept_at FROM booking_cancels WHERE id = ?').get(id) });
  assert.deepEqual(row(a), { refund: 'kept', kept_at: '2026-12-03T05:00:00.000Z' });
  assert.deepEqual(row(b), { refund: 'moved', kept_at: null });
});
