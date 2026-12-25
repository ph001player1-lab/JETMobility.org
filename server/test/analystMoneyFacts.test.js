// 🔎 Аналитик — деньги как факты (решение владельца 16.12): аренда в портале открыта и срок прошёл, а залог уже
// вернули — «вернули» (сам, если и Автопрокат «свободна»; иначе вопрос владельцу), группу «вернули?» не спрашивает.
// Оплатили продление, а в Автопрокате срок позже — «продлили». Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const an = await import('../src/analyst.js');
const st = await import('../src/analystStatus.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet, getPortalSnapshot, plateKey } = await import('../src/fleet.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { addCashMove, cancelMove } = await import('../src/cashMoves.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { bangkokDay } = await import('../src/util.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const admin = { email: 'admin355@test.dev', name: 'Test Admin', role: 'admin' };
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const dayIso = (offset) => bangkokDay(now + offset * DAY);
const fresh = () => { invalidateStatuses(); invalidateFleet(); };
const reset = () => { for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_questions']) run(`DELETE FROM ${t}`); };
db.setSetting('analyst.dry', '0');

/** Машина в аренде с 6 дней назад до позавчера (срок прошёл) */
function overdueCar(plate) {
  const v = saveVehicle({ plate, type: 'car', brand: 'Test', model: `Car ${plate}`, clientModel: `Test Car ${plate}` }, admin.email);
  addStatusEvent(v, { kind: 'rent', to: dayIso(-2), clientName: 'Test Client' }, admin, now - 6 * DAY);
  fresh();
  return v;
}
const carOf = async (plate) => (await getPortalSnapshot()).cars.find((c) => plateKey(c.plate) === plateKey(plate));

test('залог вернули в конце аренды — закрывает сам и без сверки с Автопрокатом (решение 25.12); продлили после этого — вопрос', async () => {
  reset();
  _setWsSnapshot(null);
  const v = overdueCar('3557');
  const refundAt = now - DAY;
  const m = addCashMove({ at: iso(refundAt), dir: 'out', kind: 'deposit_refund', category: 'deposit', amount: 4000, currency: 'THB', method: 'cash', vehicleId: v.id }, admin);
  const f = st.moneyFact(await carOf('3557'), now);
  assert.deepEqual([f.rule, f.confidence, f.data.returnAt], ['money_return', 92, iso(refundAt)]);
  await an.scanAnalyst(now);
  fresh();
  assert.notEqual((await carOf('3557')).portalStatus, 'rent', 'аренда закрыта сама');
  assert.equal(db.raw.prepare("SELECT state FROM analyst_actions WHERE rule = 'money_return'").get().state, 'applied');
  cancelMove(m.id, admin);
});

test('в Автопрокате закрыли раньше, чем продлили в портале, — возврат не раньше продления, аренда не остаётся открытой', async () => {
  reset();
  const v = saveVehicle({ plate: '3561', type: 'car', brand: 'Test', model: 'Car 3561', clientModel: 'Test Car 3561' }, admin.email);
  addStatusEvent(v, { kind: 'rent', to: dayIso(-2), clientName: 'Test Client' }, admin, now - 9 * DAY);
  const extended = now - 2 * DAY - 2 * HOUR;
  addStatusEvent(v, { kind: 'rent', to: dayIso(-1), clientName: 'Test Client', note: 'Extension 1 day' }, admin, extended);
  _setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 30 * DAY),
    cars: [{ id: 'w3561', plate: '3561', model: 'Test', status: 'free', segments: [{ kind: 'rent', from: iso(now - 9 * DAY), to: iso(now - 3 * DAY) }] }] });
  const refundAt = now - DAY;
  addCashMove({ at: iso(refundAt), dir: 'out', kind: 'deposit_refund', category: 'deposit', amount: 4000, currency: 'THB', method: 'cash', vehicleId: v.id }, admin);
  fresh();
  const f = st.moneyFact(await carOf('3561'), now);
  assert.equal(f.rule, 'money_return');
  assert.ok(Date.parse(f.data.returnAt) > extended, 'после продления');
  await an.scanAnalyst(now);
  fresh();
  assert.notEqual((await carOf('3561')).portalStatus, 'rent');
  _setWsSnapshot(null);
});

test('залог вернули раньше, чем написали отчёт о выдаче на сутки, — возврат сразу после отчёта', async () => {
  reset();
  const v = saveVehicle({ plate: '3562', type: 'car', brand: 'Test', model: 'Car 3562', clientModel: 'Test Car 3562' }, admin.email);
  const issued = now - DAY;
  addStatusEvent(v, { kind: 'rent', to: dayIso(-1), clientName: 'Test Client' }, admin, issued);
  fresh();
  // Старый вопрос с временем раньше выдачи: ответ «свободна» всё равно закрывает аренду
  const car = await carOf('3562');
  const h = { ref: null, vehicleId: v.id, plate: '3562', returnAt: iso(issued - HOUR), mode: 'money_return', refund: { id: 1, at: iso(issued - HOUR), amount: 1, currency: 'THB' } };
  const r = st.applyStatusOption({ act: 'return' }, { car, d: h, by: admin });
  assert.equal(Date.parse(r.freeAt), issued + 60000);
  fresh();
  assert.notEqual((await carOf('3562')).portalStatus, 'rent');
});

test('просрочка больше двух недель, продления нет, в Автопрокате свободна — закрывает сам последним днём аренды; «Отменить» возвращает', async () => {
  reset();
  const v = saveVehicle({ plate: '3558', type: 'car', brand: 'Test', model: 'Car 3558', clientModel: 'Test Car 3558' }, admin.email);
  addStatusEvent(v, { kind: 'rent', to: dayIso(-15), clientName: 'Test Client' }, admin, now - 20 * DAY);
  fresh();
  const ws = (status) => _setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 30 * DAY),
    cars: [{ id: 'w3558', plate: '3558', model: 'Test', status, segments: [] }] });
  ws('rent');
  fresh();
  assert.equal(st.moneyFact(await carOf('3558'), now), null, 'в Автопрокате ещё в аренде — не трогаем');
  ws('free');
  fresh();
  const f = st.moneyFact(await carOf('3558'), now);
  assert.deepEqual([f.rule, f.confidence, f.data.days], ['rent_stale', 92, 15]);
  assert.equal(f.data.returnAt.slice(0, 10), dayIso(-15), 'возврат — последним днём аренды');
  await an.scanAnalyst(now);
  fresh();
  const after = await carOf('3558');
  assert.notEqual(after.portalStatus, 'rent');
  const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE rule = 'rent_stale'").get();
  assert.equal(a.state, 'applied');
  an.undoAction(a.id, admin);
  fresh();
  assert.equal((await carOf('3558')).portalStatus, 'rent', '«Отменить» — снова аренда');
  addStatusEvent(v, { kind: 'free' }, admin, now - HOUR);
  fresh();
  _setWsSnapshot(null);
});

test('залог вернули в начале аренды — это ещё не возврат техники: вопрос «свободна с …» (💰), «Да» закрывает аренду; группу не спрашивает', async () => {
  reset();
  _setWsSnapshot(null);
  const v = overdueCar('3551');
  const car0 = await carOf('3551');
  assert.equal(car0.portalStatus, 'rent');
  assert.equal(car0.overdue, true);
  assert.equal(st.moneyFact(car0, now), null, 'без денег — фактов нет');
  const refundAt = now - 5 * DAY;
  const m = addCashMove({ at: iso(refundAt), dir: 'out', kind: 'deposit_refund', category: 'deposit', amount: 4000, currency: 'THB', method: 'cash', vehicleId: v.id }, admin);
  const car = await carOf('3551');
  const f = st.moneyFact(car, now);
  assert.equal(f.rule, 'money_return');
  assert.equal(f.confidence, 85, 'только деньги — спросить владельца');
  assert.equal(f.data.returnAt, iso(refundAt), 'вернули — во время возврата залога');
  assert.equal(st.moneyReturnKey(car, now), f.key, 'вопрос «вернули?» в группу не нужен');
  const opts = st.statusOptions(f.data, car, now);
  assert.deepEqual(opts.map((o) => [o.key, o.srcs, o.act]), [['free', ['money'], 'return'], ['rent', ['portal'], 'keep']]);

  await an.scanAnalyst(now);
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE rule = 'money_return'").get();
  assert.ok(h, 'вопрос владельцу есть');
  assert.equal(h.state, 'open');
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM analyst_actions WHERE rule = 'money_return'").get().n, 0, 'сам не закрывает');
  assert.equal(await an.decideHypothesis(h.id, 'free', admin), true);
  fresh();
  const after = await carOf('3551');
  assert.notEqual(after.portalStatus, 'rent', 'аренда закрыта');
  assert.equal(after.overdue, false);
  const ev = db.raw.prepare("SELECT kind, at FROM vehicle_events WHERE plate_key = '3551' ORDER BY id DESC LIMIT 1").get();
  assert.equal(ev.kind, 'free');
  assert.equal(ev.at, iso(refundAt), '«свободна» — со времени возврата залога');
  cancelMove(m.id, admin);
});

test('залог вернули и Автопрокат «свободна» — закрывает сам со времени конца аренды в Автопрокате; «Отменить» — аренда как была', async () => {
  reset();
  const v = overdueCar('3552');
  const wsEnd = now - 2 * DAY + 2 * HOUR;
  _setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 30 * DAY),
    cars: [{ id: 'w3552', plate: '3552', model: 'Test', status: 'free', segments: [{ kind: 'rent', from: iso(now - 6 * DAY), to: iso(wsEnd) }] }] });
  addCashMove({ at: iso(now - DAY), dir: 'out', kind: 'deposit_refund', category: 'deposit', amount: 4000, currency: 'THB', method: 'cash', vehicleId: v.id }, admin);
  fresh();
  const car = await carOf('3552');
  const f = st.moneyFact(car, now);
  assert.equal(f.confidence, 92);
  assert.equal(f.data.returnAt, iso(wsEnd), 'конец аренды в Автопрокате раньше возврата залога');
  await an.scanAnalyst(now);
  const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE rule = 'money_return'").get();
  assert.ok(a, 'действие Аналитика есть');
  assert.equal(a.state, 'applied');
  fresh();
  assert.notEqual((await carOf('3552')).portalStatus, 'rent', 'аренда закрыта сама');
  an.undoAction(a.id, admin);
  fresh();
  const back = await carOf('3552');
  assert.equal(back.portalStatus, 'rent', 'после «Отменить» — снова аренда');
  assert.equal(back.repair?.from || null, null, 'в ремонт не ставит');
  _setWsSnapshot(null);
});

test('оплатили продление, в Автопрокате срок позже — «продлили до даты Автопроката» (💰 + 🟧)', async () => {
  const car = { plate: '3553', vehicleId: 1, portalStatus: 'rent', overdue: false, until: dayIso(1), holder: { kind: 'rent', from: iso(now - 3 * DAY) },
    needsCheck: true, dateCheck: { kind: 'ws_longer', wsUntil: dayIso(5), portalUntil: dayIso(1) }, wsStatus: 'rent' };
  const v = saveVehicle({ plate: '3553', type: 'car', brand: 'Test', model: 'Car 3553', clientModel: 'Test Car 3553' }, admin.email);
  car.vehicleId = v.id;
  assert.equal(st.moneyFact(car, now, true), null, 'без оплаты продления — нет');
  addCashMove({ at: iso(now - HOUR), dir: 'in', kind: 'income', category: 'extension', amount: 4500, currency: 'THB', method: 'cash', vehicleId: v.id }, admin);
  const f = st.moneyFact(car, now, true);
  assert.equal(f.rule, 'money_extend');
  assert.equal(f.confidence, 90);
  const opts = st.statusOptions(f.data, car, now);
  assert.deepEqual(opts.map((o) => [o.key, o.to, o.act]), [['rent_ws', dayIso(5), 'ws'], ['rent_portal', dayIso(1), 'portal']]);
  assert.equal(st.bestKey(f.data, opts), 'rent_ws');
  assert.equal(st.moneyFact(car, now, false), null, 'Автопрокат не сверяется — не решает');
});
