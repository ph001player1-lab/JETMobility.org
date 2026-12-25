// Разовая правка #528: пять броней закрыли как «не выданы», а техника была в аренде — брони снова выданы, аренды
// внесены, деньги те же. И на чём она держится: прошлая аренда делает бронь того же клиента выданной, а даты
// отчёта о двух машинах исправляются у каждой отдельно. Клиенты выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { addPastRent, setStatusFix, invalidateStatuses, statusHistories } = await import('../src/vehicleStatus.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { dealsOfVehicle, invalidateDeals } = await import('../src/deals.js');
const { vehicleEvents } = await import('../src/vehicleMoney.js');
const fixes = await import('../src/oneOffFixes.js');

const admin = { email: 'admin@test.dev', name: 'Test Admin', role: 'admin' };
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const car = (plate) => saveVehicle({ plate, type: 'scooter', brand: 'Test', model: `Bike ${plate}`, clientModel: `Test ${plate}` }, 'admin@test.dev');
const report = (id, ts, kind, plates, fields) => {
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'm@c.us', 'Tester', ?, ?, 'ok', ?)",
    id, ts, `${kind} ${plates.map((p) => `#${p}`).join(' ')}`, kind, JSON.stringify({ plates: plates.map((plate, i) => ({ plate, role: kind === 'changed' ? ['from', 'to'][i] : 'main' })), fields }));
  plates.forEach((p, i) => run('INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, ?)', id, p, kind === 'changed' ? ['from', 'to'][i] : 'main'));
};
const cards = (v) => {
  invalidateStatuses(); invalidateDeals(); invalidateFleet();
  return dealsOfVehicle(v.id).cards.map((c) => [c.kind, c.state, bkk(c.span.from), bkk(c.span.to)]).sort((a, b) => a[2].localeCompare(b[2]) || a[0].localeCompare(b[0]));
};
const bkk = (x) => (x.length <= 10 ? x : new Date(Date.parse(x) + 7 * 3600e3).toISOString().slice(0, 10));
const of = (list, kind) => list.filter((c) => c[0] === kind);
/** Аналитик закрыл бронь как «не выдана» */
function closed(plate, from, to, msgId, vehicleId) {
  const cancelId = Number(run(`INSERT INTO booking_cancels (ref_key, refs, plate_key, plate, date_from, date_to, reason, comment, by_email, by_name, at)
    VALUES (?, '[]', ?, ?, ?, ?, 'other', 'Не выдана', 'ai:analyst', 'Аналитик', '2026-12-25T07:17:57.623Z')`, `group:${msgId}:${plate}`, plate, plate, from, to).lastInsertRowid);
  return Number(run(`INSERT INTO analyst_actions (at, rule, kind, state, target, key, data, confidence) VALUES ('2026-12-25T07:17:57.771Z', 'booking_unissued', 'bookans', 'applied', ?, ?, ?, 95)`,
    `car:${plate}`, `stale:${plate}:${from}:group:${msgId}`, JSON.stringify({ mode: 'stale', plate, vehicleId, from, to, dealId: null, undo: { ops: [], cancelIds: [cancelId], undone: [], gone: null } })).lastInsertRowid);
}

test('прошлая аренда с дня брони — бронь того же клиента выдана; у другого клиента — нет', () => {
  const [a, b] = [car('7601'), car('7602')];
  report('T1', '2026-11-01T05:00:00.000Z', 'booking', ['7601'], { from: '2026-11-05', to: '2026-11-10', contact: 'Test One +66 80 000 7601' });
  report('T2', '2026-11-01T05:00:00.000Z', 'booking', ['7602'], { from: '2026-11-05', to: '2026-11-10', contact: 'Test Two +66 80 000 7602' });
  addPastRent({ plate: '7601' }, { from: '2026-11-05', to: '2026-11-10', price: 5000, clientName: 'Test One', clientPhone: '+66 80 000 7601' }, admin);
  addPastRent({ plate: '7602' }, { from: '2026-11-05', to: '2026-11-07', price: 5000, clientName: 'Test Other', clientPhone: '+66 80 000 9999' }, admin);
  assert.deepEqual(of(cards(a), 'booking').map((c) => c[1]), ['issued']);
  assert.notEqual(of(cards(b), 'booking')[0]?.[1], 'issued');
});

test('даты отчёта о замене исправляются у одной машины: у другой остаются из отчёта', () => {
  car('7611'); car('7612');
  report('T3', '2026-11-08T05:00:00.000Z', 'issue', ['7611'], { from: '2026-11-08', to: '2026-11-20', contact: 'Test Three +66 80 000 7611' });
  report('T4', '2026-11-12T05:00:00.000Z', 'changed', ['7611', '7612'], { from: '2026-11-12', to: '2026-12-20', contact: 'Test Three +66 80 000 7611' });
  const endOf = () => { invalidateStatuses(); return statusHistories().get('7611').rents.at(-1).end; };
  const before = endOf();
  setStatusFix('group:T4:7612', { from: '2026-11-15', to: '2027-01-07' }, admin);
  assert.equal(endOf(), before, 'первая машина та же');
  invalidateStatuses();
  const h = statusHistories().get('7612');
  const rents = [...h.rents, h.rent].filter(Boolean);
  assert.equal(rents.at(-1).until, '2027-01-07');
  assert.equal(bkk(new Date(rents.at(-1).start).toISOString()), '2026-11-15');
});

test('разовая правка возвращает брони и вносит аренды; деньги те же; второй раз ничего не меняет', async () => {
  const [a, w] = [car('3961'), car('4039')];
  const one = 'x:801877675f652d07a7959a08';
  const two = 'x:5c0734c87844c41b9780b1dd';
  report(one, '2026-10-20T05:00:00.000Z', 'booking', ['3961'], { from: '2026-10-21', to: '2026-10-21', contact: 'Test Four +66 80 000 3961' });
  // У прошлого клиента технику забрали без отчёта о возврате: его аренда так и идёт
  report('T5', '2026-10-02T05:00:00.000Z', 'issue', ['4039'], { from: '2026-10-02', to: '2026-10-21', contact: 'Test Prev +66 80 000 4030' });
  report(two, '2026-10-28T05:00:00.000Z', 'booking', ['4039'], { from: '2026-10-29', to: '2026-11-05', contact: 'Test Five +66 80 000 4039' });
  const ids = [closed('3961', '2026-10-21', '2026-10-21', one, a.id), closed('4039', '2026-10-29', '2026-11-05', two, w.id)];
  const deal = async (id, v) => {
    invalidateStatuses(); invalidateDeals();
    const c = dealsOfVehicle(v.id).cards.find((x) => x.kind === 'booking');
    const row = JSON.parse(db.raw.prepare('SELECT data FROM analyst_actions WHERE id = ?').get(id).data);
    run('UPDATE analyst_actions SET data = ? WHERE id = ?', JSON.stringify({ ...row, dealId: c.id }), id);
  };
  await deal(ids[0], a);
  await deal(ids[1], w);
  assert.deepEqual([of(cards(a), 'rent').length, of(cards(w), 'rent').length], [0, 1], 'до правки аренд по броням нет');
  const money = () => JSON.stringify([vehicleEvents('3961'), vehicleEvents('4039')]);
  const was = money();
  await fixes.returnFiveRents528();
  assert.deepEqual(of(cards(a), 'rent'), [['rent', 'closed', '2026-10-21', '2026-11-03']]);
  assert.deepEqual(of(cards(w), 'rent'), [['rent', 'closed', '2026-10-02', '2026-10-21'], ['rent', 'closed', '2026-10-29', '2026-11-05']]);
  assert.deepEqual([...of(cards(a), 'booking'), ...of(cards(w), 'booking')].map((c) => c[1]), ['issued', 'issued']);
  assert.deepEqual(ids.map((id) => db.raw.prepare('SELECT state FROM analyst_actions WHERE id = ?').get(id).state), ['undone', 'undone']);
  assert.equal(money(), was);
  assert.match(db.getSetting('fix:five-rents-528'), /returned 3961, 4039, left 744, 1198, 1338/);
  const n = () => db.raw.prepare('SELECT count(*) n FROM vehicle_events').get().n;
  const events = n();
  await fixes.returnFiveRents528();
  db.setSetting('fix:five-rents-528', '');
  await fixes.returnFiveRents528();
  assert.equal(n(), events);
});
