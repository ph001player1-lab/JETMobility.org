// Аренда, спрятанная за «Верно: Автопрокат»: отметка закрывает аренду в портале (Б), возврат из «＋ Операция»
// закрывает её и при такой отметке (А), бронь на будущие даты не ставит «Верно: портал» на то, что сейчас (В),
// разовое исправление закрывает старые случаи датой отметки или временем возврата (Г)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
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
const { addStatusEvent, addCheck, invalidateStatuses, confirmAfterEvent } = await import('../src/vehicleStatus.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { getPortalSnapshot, invalidateFleet } = await import('../src/fleet.js');
const ops = await import('../src/operations.js');
const { fixHiddenRents } = await import('../src/statusRepair.js');

const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const dayIso = (n) => new Date(Date.now() + n * DAY + 7 * 3600000).toISOString().slice(0, 10);
db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));

/** WS: эти машины свободны, без записей */
function wsFree(plates) {
  const now = Date.now();
  _setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 30 * DAY),
    cars: plates.map((plate) => ({ id: `w${plate}`, plate, model: 'Test', status: 'free', segments: [] })) });
  invalidateStatuses();
}
async function car(v) {
  invalidateStatuses();
  invalidateFleet();
  return (await getPortalSnapshot()).cars.find((c) => c.vehicleId === v.id);
}
/** Старая отметка «Верно: Автопрокат», как до исправления: аренду в портале не закрывала, только прятала */
const oldWsCheck = (c, at) => db.raw.prepare(`INSERT INTO vehicle_checks (plate_key, status, choice, portal_sig, ws_sig, note, by_email, by_name, at)
  VALUES (?, 'free', 'ws', ?, ?, NULL, 'mgr@test', 'Mgr', ?)`).run(c.plate.replace(/\D/g, ''), c.portalSig, c.wsSig, iso(at));
/** Аренда из прошлого, срок прошёл (как отчёт группы без возврата) */
const oldRent = (v) => addStatusEvent(v, { kind: 'rent', to: dayIso(-25) }, boss, Date.now() - 45 * DAY);
const vehicle = (plate) => saveVehicle({ plate, type: 'scooter', brand: 'Test', model: 'Scooter', clientModel: 'Test Scooter' }, 'boss@test');
const req = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { 'content-type': 'application/json' } });
const mk = { writeHead() {}, setHeader() {}, end(t) { this.body = JSON.parse(t || 'null'); } };

test('Б: «Верно: Автопрокат — свободна» закрывает аренду в портале; бронь потом её не «воскрешает»', async () => {
  const v = vehicle('9501');
  oldRent(v);
  wsFree(['9501']);
  let c = await car(v);
  assert.equal(c.portalStatus, 'rent');
  assert.equal(c.needsCheck, true);
  addCheck(c, 'ws', boss);
  c = await car(v);
  assert.equal(c.portalStatus, 'free', 'аренда в портале закрыта');
  assert.equal(c.status, 'free');
  assert.equal(c.overdue, false);
  assert.equal(c.needsCheck, false);
  // Бронь на будущие даты — старая аренда не возвращается
  addStatusEvent(v, { kind: 'reserve', from: dayIso(2), to: dayIso(3) }, boss);
  c = await car(v);
  assert.equal(c.status, 'free');
  assert.equal(c.overdue, false);
  assert.ok(!c.segments.some((x) => x.late), 'нет полосы «после срока»');
  // В группу закрытие не уходит
  assert.equal(sent.length, 0);
});

test('А: возврат из «＋ Операция» закрывает аренду, даже если старая отметка «Верно: Автопрокат» показывала «свободна»', async () => {
  const v = vehicle('9502');
  oldRent(v);
  wsFree(['9501', '9502']);
  let c = await car(v);
  oldWsCheck(c, Date.now() - 8 * DAY);
  c = await car(v);
  assert.equal(c.status, 'free', 'отметка прячет аренду');
  assert.equal(c.holder, null);
  assert.equal(c.portalStatus, 'rent');
  await ops.opDraftCreate(boss, req({ hint: 'return' }), mk);
  await ops.opDraftApply(boss, req({ id: mk.body.draft.id, form: { kind: 'return', vehicleId: v.id }, force: true }), mk);
  c = await car(v);
  assert.equal(c.portalStatus, 'free', 'возврат закрыл аренду в портале');
  // Бронь на будущее из «＋ Операция» — аренда не возвращается, просрочки нет
  addStatusEvent(v, { kind: 'reserve', from: dayIso(2), to: dayIso(3) }, boss);
  c = await car(v);
  assert.equal(c.status, 'free');
  assert.equal(c.overdue, false);
});

test('В: бронь на будущие даты не ставит «Верно: портал» на то, что сейчас; прежняя проверка сохраняется', async () => {
  // Без прежней проверки: расхождение ждёт проверки, как и до брони
  const v = vehicle('9503');
  oldRent(v);
  wsFree(['9501', '9502', '9503']);
  let before = await car(v);
  const input = { kind: 'reserve', from: dayIso(2), to: dayIso(3) };
  addStatusEvent(v, input, boss);
  let afterCar = await car(v);
  assert.equal(confirmAfterEvent(before, afterCar, input, boss, 'тест'), null);
  afterCar = await car(v);
  assert.equal(afterCar.needsCheck, true, 'проверка нужна, «Верно: портал» не поставлено');
  // С прежней проверкой «Верно: портал» — тот же выбор и после брони
  addCheck(afterCar, 'portal', boss);
  before = await car(v);
  assert.equal(before.needsCheck, false);
  const input2 = { kind: 'reserve', from: dayIso(5), to: dayIso(6) };
  addStatusEvent(v, input2, boss);
  afterCar = await car(v);
  assert.equal(afterCar.needsCheck, true, 'новое событие сменило подпись портала');
  confirmAfterEvent(before, afterCar, input2, boss, 'тест');
  afterCar = await car(v);
  assert.equal(afterCar.needsCheck, false);
  assert.equal(afterCar.source.choice, 'portal');
  // Событие «сейчас» (бронь с сегодня) — как раньше: «Верно: портал»
  assert.equal(confirmAfterEvent(null, { ...afterCar, needsCheck: true, portalStatus: 'reserve' }, { kind: 'reserve', from: dayIso(0), to: dayIso(1) }, boss, 'тест'), 'reserve');
});

test('Г: разовое исправление — датой старой отметки и временем возврата из «＋ Операция»', async () => {
  // Старая отметка «Верно: Автопрокат» прячет аренду
  const a = vehicle('9504');
  oldRent(a);
  // Аренда с отметкой «Верно: портал» (как поставила бронь), а возврат из «＋ Операция» её не закрыл
  const b = vehicle('9505');
  oldRent(b);
  wsFree(['9504', '9505']);
  const checkAt = Date.now() - 8 * DAY;
  oldWsCheck(await car(a), checkAt);
  const retAt = Date.now() - 2 * DAY;
  db.raw.prepare(`INSERT INTO op_drafts (staff_email, hint, note, created_at, updated_at, status, form, done_at)
    VALUES ('boss@test', 'return', '', ?, ?, 'done', ?, ?)`).run(iso(retAt), iso(retAt), JSON.stringify({ kind: 'return', vehicleId: b.id }), iso(retAt));
  addCheck(await car(b), 'portal', boss, 'статус поставлен из «＋ Операция»');
  const fixed = await fixHiddenRents();
  assert.deepEqual(fixed.map((f) => [f.plate, f.why]).sort(), [['9504', 'check'], ['9505', 'return']]);
  const ca = await car(a);
  const cb = await car(b);
  for (const c of [ca, cb]) {
    assert.equal(c.portalStatus, 'free');
    assert.equal(c.status, 'free');
    assert.equal(c.overdue, false);
  }
  // Закрыто задним числом: аренда кончилась в момент отметки / возврата
  const ev = (plate) => db.raw.prepare("SELECT * FROM vehicle_events WHERE plate_key = ? AND kind = 'free' ORDER BY id DESC").get(plate);
  assert.equal(Date.parse(ev('9504').at), checkAt);
  assert.equal(Date.parse(ev('9505').at), retAt);
  assert.ok(ev('9505').edited_at, 'помечено как исправление');
  // Повторный запуск ничего не трогает
  assert.deepEqual(await fixHiddenRents(), []);
  assert.equal(sent.filter((m) => /9504|9505/.test(m.text || '')).length, 0, 'в группу ничего');
});
