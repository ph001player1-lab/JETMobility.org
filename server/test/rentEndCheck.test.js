// Дата возврата: портал и Автопрокат (WS) — аренда в обоих, а конец разный.
// В WS продлили → не «Не вернули в срок», а «внесите продление»; в WS короче → проверка (3 рабочих часа);
// «Верно: Автопрокат» → аренда до даты из WS. Продление без договора в портале — из «＋ Операция»
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Бот WhatsApp — заглушка: запоминаем, что ушло в группы
const sent = [];
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    if (rq.url === '/send') sent.push(JSON.parse(raw || '{}'));
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify({ id: `w${sent.length}` }));
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
after(() => stub.close());

const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const { addStatusEvent, portalSnapshot, addCheck, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { checkWaiting } = await import('../src/dashboard.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const ops = await import('../src/operations.js');
const { todayIso } = await import('../src/dates.js');

const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const at = (day, hm) => Date.parse(`${day}T${hm}:00+07:00`);
const iso = (ms) => new Date(ms).toISOString();
db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));

/** WS: машина в аренде с from по to (мс) */
function wsRent(plate, from, to, now) {
  _setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * 86400000), windowTo: iso(now + 30 * 86400000),
    cars: [{ id: `w${plate}`, plate, model: 'Test', status: from <= now && now < to ? 'rent' : 'free', segments: [{ kind: 'rent', from: iso(from), to: iso(to) }] }] });
  invalidateStatuses();
}
const snap = (unit, now) => { invalidateStatuses(); return portalSnapshot([unit], now).cars[0]; };

test('в Автопрокате продлили: не просрочка, «внесите продление», техника занята до даты из WS', () => {
  const unit = { id: 1, plate: '9101', model: 'Test', status: 'Free' };
  addStatusEvent(unit, { kind: 'rent', to: '2026-12-09' }, boss, at('2026-12-07', '16:00'));
  const now = at('2026-12-10', '12:00');
  wsRent('9101', at('2026-12-07', '16:00'), at('2026-12-11', '16:00'), now);
  const car = snap(unit, now);
  assert.equal(car.needsCheck, true);
  assert.deepEqual(car.dateCheck, { kind: 'ws_longer', portalUntil: '2026-12-09', wsUntil: '2026-12-11', wsEnd: iso(at('2026-12-11', '16:00')) });
  assert.equal(car.overdue, false, 'не «Не вернули в срок»');
  assert.ok(!car.segments.some((s) => s.late), 'нет полосы «после срока»');
  assert.equal(car.freeFrom, iso(at('2026-12-11', '16:00')), 'свободна — после конца аренды в WS');
  assert.equal(car.wsSig, 'rent@2026-12-11');
});

test('«Верно: Автопрокат» — аренда до даты из WS; «Верно: портал» — просрочка остаётся, «в Автопрокате другое»', () => {
  const unit = { id: 2, plate: '9102', model: 'Test', status: 'Free' };
  addStatusEvent(unit, { kind: 'rent', to: '2026-12-09' }, boss, at('2026-12-07', '16:00'));
  const now = at('2026-12-10', '12:00');
  wsRent('9102', at('2026-12-07', '16:00'), at('2026-12-11', '16:00'), now);
  addCheck(snap(unit, now), 'ws', boss);
  let car = snap(unit, now);
  assert.equal(car.needsCheck, false);
  assert.equal(car.until, '2026-12-11');
  assert.equal(car.returnAt, iso(at('2026-12-11', '16:00')));
  assert.equal(car.overdue, false);
  assert.equal(car.wsMismatch, false);

  addCheck(car, 'portal', boss);
  car = snap(unit, now);
  assert.equal(car.needsCheck, false);
  assert.equal(car.until, '2026-12-09');
  assert.equal(car.overdue, true, 'верно: портал — срок прошёл');
  assert.equal(car.wsMismatch, true, 'в Автопрокате другая дата — исправить там');
  assert.equal(car.dateCheck.kind, 'ws_longer');
});

test('в Автопрокате аренда короче: проверка, первые 3 рабочих часа — «ждём Автопрокат»', () => {
  const unit = { id: 3, plate: '9103', model: 'Test', status: 'Free' };
  addStatusEvent(unit, { kind: 'rent', to: '2026-12-15' }, boss, at('2026-12-10', '11:00'));
  const now = at('2026-12-10', '12:00');
  wsRent('9103', at('2026-12-09', '16:00'), at('2026-12-12', '16:00'), now);
  const car = snap(unit, now);
  assert.equal(car.needsCheck, true);
  assert.equal(car.dateCheck.kind, 'portal_longer');
  assert.equal(car.dateCheck.wsUntil, '2026-12-12');
  assert.equal(car.overdue, false);
  assert.equal(checkWaiting(car, now), true, 'час после изменения в портале — ждём');
  assert.equal(checkWaiting(car, at('2026-12-10', '14:30')), false, '3 рабочих часа прошли — ошибка');
});

test('даты совпали (конец в WS в тот же день) — проверки нет', () => {
  const unit = { id: 4, plate: '9104', model: 'Test', status: 'Free' };
  addStatusEvent(unit, { kind: 'rent', to: '2026-12-12' }, boss, at('2026-12-08', '10:00'));
  const now = at('2026-12-10', '12:00');
  wsRent('9104', at('2026-12-08', '10:00'), at('2026-12-12', '16:00'), now);
  const car = snap(unit, now);
  assert.equal(car.needsCheck, false);
  assert.equal(car.dateCheck, null);
  assert.equal(car.wsSig, 'rent');
});

test('продление без договора в портале: новая дата возврата, оплата в «Финансах», отчёт в группу', async () => {
  _setWsSnapshot(null);
  const v = saveVehicle({ plate: '9105', type: 'car', brand: 'Test', model: 'Car', clientModel: 'Test Car' }, 'boss@test');
  const today = todayIso();
  const day = (n) => new Date(Date.parse(`${today}T12:00:00+07:00`) + n * 86400000 + 7 * 3600000).toISOString().slice(0, 10);
  addStatusEvent(v, { kind: 'rent', to: day(1), clientName: 'Test Client' }, boss, Date.now() - 2 * 86400000);
  invalidateStatuses();
  const mk = { status: 0, body: null, writeHead(s) { mk.status = s; return mk; }, setHeader() {}, end(b) { mk.body = b ? JSON.parse(String(b)) : null; } };
  const req = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { 'content-type': 'application/json' } });
  await ops.opDraftCreate(boss, req({ hint: 'extend' }), mk);
  const id = mk.body.draft.id;
  await ops.opDraftApply(boss, req({ id, form: { kind: 'extend', vehicleId: v.id, newTo: day(3), paid: '1000', payMethod: 'cash' }, force: true }), mk);
  await new Promise((ok) => setTimeout(ok, 50));
  assert.equal(mk.status, 200, JSON.stringify(mk.body));
  assert.ok(mk.body.done.some((x) => x.type === 'extension' && x.to === day(3)));
  const money = db.raw.prepare("SELECT * FROM cash_moves WHERE kind = 'extension' AND deleted_at IS NULL").all();
  assert.equal(money.length, 1);
  assert.equal(money[0].amount, 1000);
  assert.equal(money[0].category, 'rent');
  invalidateStatuses();
  const car = portalSnapshot([{ id: v.id, plate: '9105', model: 'Test Car', status: 'Free' }]).cars[0];
  assert.equal(car.status, 'rent');
  assert.equal(car.until, day(3));
  assert.ok(sent.some((m) => m.to === '111@g.us' && /^Extension of the rental/.test(m.text) && /Received: 1,000 thb/.test(m.text)), 'отчёт о продлении в рабочую группу');

  // Не в аренде — продлевать нечего
  const free = saveVehicle({ plate: '9106', type: 'car', brand: 'Test', model: 'Car', clientModel: 'Test Car' }, 'boss@test');
  await ops.opDraftCreate(boss, req({ hint: 'extend' }), mk);
  await assert.rejects(() => ops.opDraftApply(boss, req({ id: mk.body.draft.id, form: { kind: 'extend', vehicleId: free.id, newTo: day(3) }, force: true }), mk),
    (err) => err.code === 'not_rented');
});
