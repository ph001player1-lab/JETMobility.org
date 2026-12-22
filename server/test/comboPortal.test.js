// Бронь-комбо в портале (решение владельца 22.12): одна бронь — куски на 2–3 машинах подряд.
// Бронь ставится на каждую машину на её дни, в группу — один отчёт «(combo)»; выдача снимает бронь только
// первой машины; курьеру — задание на день замены; «Замена» снимает бронь следующего куска. Данные выдуманные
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
const reg = await import('../src/opsRegistry.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const ops = await import('../src/operations.js');
const { comboCheck } = await import('../src/comboBooking.js');

const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const agent = { email: 'agent@test', name: 'Agent', role: 'agent' };
const DAY = 86400000;
const dayIso = (n) => new Date(Date.now() + n * DAY + 7 * 3600000).toISOString().slice(0, 10);
db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));

const vehicle = (plate, model) => saveVehicle({ plate, type: 'scooter', brand: 'Honda', model, clientModel: `Honda ${model}` }, 'boss@test');
const req = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { 'content-type': 'application/json' } });
const mk = () => ({ writeHead() {}, setHeader() {}, end(t) { this.body = JSON.parse(t || 'null'); } });
const fresh = () => { invalidateStatuses(); invalidateFleet(); };
const liveReserves = (opId) => db.raw.prepare("SELECT plate, date_from, date_to FROM vehicle_events WHERE op_id = ? AND kind = 'reserve' AND undone_at IS NULL ORDER BY date_from").all(opId);

const A = vehicle('8801', 'ADV 350');
const B = vehicle('8802', 'PCX 160');
const C = vehicle('8803', 'Click 160');

const form = (extra = {}) => ({
  kind: 'booking', vehicleId: A.id, bookFrom: dayIso(0), bookTo: dayIso(5), clientName: 'Test Combo', clientPhone: '+66 81 000 8801',
  total: '4200', deposit: '3000', clientPay: 'cash', handover: 'pickup', paid: '0', prepayReason: 'onsite',
  combo: [{ from: dayIso(0), to: dayIso(2), vehicleId: A.id }, { from: dayIso(3), to: dayIso(5), vehicleId: B.id }], ...extra
});
async function book(staff, f) {
  const res = mk();
  await ops.opDraftCreate(staff, req({ hint: 'booking' }), res);
  const out = mk();
  try {
    await ops.opDraftApply(staff, req({ id: res.body.draft.id, form: f, force: true }), out);
  } catch (err) {
    return { id: res.body.draft.id, body: { error: err.code || err.message } };
  }
  return { id: res.body.draft.id, body: out.body };
}

test('куски: подряд и на весь срок; дыра, чужой срок, одна машина подряд — нельзя; занятая машина — free: false', async () => {
  fresh();
  const ok = await comboCheck([{ from: dayIso(0), to: dayIso(2), vehicleId: A.id }, { from: dayIso(3), to: dayIso(5), plate: '8802' }], dayIso(0), dayIso(5));
  assert.deepEqual(ok.segments.map((s) => [s.plate, s.days]), [['8801', 3], ['8802', 3]]);
  assert.equal(ok.free, true);
  await assert.rejects(comboCheck([{ from: dayIso(0), to: dayIso(1), vehicleId: A.id }, { from: dayIso(3), to: dayIso(5), vehicleId: B.id }], dayIso(0), dayIso(5)), /combo_bad/);
  await assert.rejects(comboCheck([{ from: dayIso(0), to: dayIso(2), vehicleId: A.id }, { from: dayIso(3), to: dayIso(4), vehicleId: B.id }], dayIso(0), dayIso(5)), /combo_bad/);
  await assert.rejects(comboCheck([{ from: dayIso(0), to: dayIso(2), vehicleId: A.id }, { from: dayIso(3), to: dayIso(5), vehicleId: A.id }], dayIso(0), dayIso(5)), /combo_bad/);
  await assert.rejects(comboCheck([{ from: dayIso(0), to: dayIso(2), vehicleId: A.id }, { from: dayIso(3), to: dayIso(5), plate: '0000' }], dayIso(0), dayIso(5)), /combo_vehicle/);
  // C занята на 4-й день — кусок на ней не свободен
  addStatusEvent(C, { kind: 'reserve', from: dayIso(4), to: dayIso(4) }, boss);
  fresh();
  const busy = await comboCheck([{ from: dayIso(0), to: dayIso(2), vehicleId: A.id }, { from: dayIso(3), to: dayIso(5), vehicleId: C.id }], dayIso(0), dayIso(5));
  assert.equal(busy.free, false);
  assert.equal(busy.segments[1].free, false);
});

test('бронь-комбо: бронь на каждой машине на её дни, в группу один отчёт «(combo)» с кусками', async () => {
  fresh();
  sent.length = 0;
  const { id, body } = await book(boss, form());
  assert.equal(body.ok, true, JSON.stringify(body));
  assert.deepEqual(liveReserves(id).map((e) => [e.plate, e.date_from, e.date_to]), [['8801', dayIso(0), dayIso(2)], ['8802', dayIso(3), dayIso(5)]]);
  const reports = sent.filter((m) => /Booking/.test(m.text || m.message || ''));
  assert.equal(reports.length, 1, 'один отчёт в группу');
  const text = reports[0].text || reports[0].message;
  assert.match(text, /Booking \(combo\)/);
  assert.match(text, /1\) .* · Honda ADV 350 #8801/);
  assert.match(text, /2\) .* · Honda PCX 160 #8802/);
  assert.match(text, /Swaps: 1, free/);
  const saved = JSON.parse(db.raw.prepare('SELECT form FROM op_drafts WHERE id = ?').get(id).form);
  assert.deepEqual(saved.combo.map((s) => [s.plate, s.from, s.to, s.days]), [['8801', dayIso(0), dayIso(2), 3], ['8802', dayIso(3), dayIso(5), 3]]);
  assert.deepEqual(reg.bookingCombo(id).map((s) => s.plate), ['8801', '8802']);

  // Для договора: бронь видна у первой машины, срок — весь, куски — с ней
  const forA = reg.activeBookings(A.id).find((b) => b.opId === id);
  assert.ok(forA, 'бронь видна у первой машины');
  assert.equal(forA.from, dayIso(0));
  assert.equal(forA.to, dayIso(5));
  assert.equal(forA.combo.length, 2);

  // Курьеру — «To change» в день замены (сегодня+3): отвезти PCX, забрать ADV
  assert.equal(reg.comboSwapTasks(Date.now()).length, 0, 'день замены ещё не близко');
  const tasks = reg.comboSwapTasks(Date.now() + 2 * DAY, true).filter((t) => t.opId === id);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].task, 'change');
  assert.equal(tasks[0].day, dayIso(3));
  assert.equal(tasks[0].plate, '8801');
  assert.equal(tasks[0].plateTo, '8802');
  assert.match(tasks[0].contact, /Test Combo/);

  // Выдача по договору снимает бронь только первой машины; бронь замены стоит до дня замены
  assert.equal(reg.markBookingIssued(id, { id: 1, number: 'A-0001' }, boss), true);
  assert.deepEqual(liveReserves(id).map((e) => e.plate), ['8802']);
  assert.equal(reg.comboSwapTasks(Date.now() + 2 * DAY).filter((t) => t.opId === id).length, 1, 'задание замены остаётся после выдачи');
  reg.unmarkBookingIssued(id);
  assert.deepEqual(liveReserves(id).map((e) => e.plate), ['8801', '8802'], 'отмена выдачи — бронь первой машины снова стоит');
  reg.markBookingIssued(id, { id: 1, number: 'A-0001' }, boss);

  // Замена в день замены: кусок PCX — до конца срока, его бронь снимается, задания больше нет
  const seg = reg.comboSegmentFor(id, B.id, dayIso(3));
  assert.equal(seg.to, dayIso(5));
  reg.comboSwapDone(id, B.id, dayIso(3), boss);
  assert.equal(liveReserves(id).length, 0);
  assert.equal(reg.comboSwapTasks(Date.now() + 2 * DAY).filter((t) => t.opId === id).length, 0);
});

test('комбо: первая машина брони — первый кусок; занятая замена — нельзя; агент — можно, если все куски свободны', async () => {
  fresh();
  const wrongFirst = await book(boss, form({ vehicleId: B.id, bookFrom: dayIso(10), bookTo: dayIso(15),
    combo: [{ from: dayIso(10), to: dayIso(12), vehicleId: A.id }, { from: dayIso(13), to: dayIso(15), vehicleId: B.id }] }));
  assert.equal(wrongFirst.body.error, 'combo_bad');
  const busy = await book(boss, form({ bookFrom: dayIso(1), bookTo: dayIso(6),
    combo: [{ from: dayIso(1), to: dayIso(3), vehicleId: A.id }, { from: dayIso(4), to: dayIso(6), vehicleId: C.id }] }));
  assert.equal(busy.body.error, 'combo_busy');
  // Агент (решение 22.12): комбо можно, но только когда свободен каждый кусок (C занята на 24-й день)
  addStatusEvent(C, { kind: 'reserve', from: dayIso(24), to: dayIso(24) }, boss);
  fresh();
  const agentBusy = await book(agent, form({ bookFrom: dayIso(20), bookTo: dayIso(25),
    combo: [{ from: dayIso(20), to: dayIso(22), vehicleId: A.id }, { from: dayIso(23), to: dayIso(25), vehicleId: C.id }] }));
  assert.equal(agentBusy.body.error, 'combo_busy');
  const byAgent = await book(agent, form({ bookFrom: dayIso(20), bookTo: dayIso(25),
    combo: [{ from: dayIso(20), to: dayIso(22), vehicleId: A.id }, { from: dayIso(23), to: dayIso(25), vehicleId: B.id }] }));
  assert.equal(byAgent.body.error, undefined, JSON.stringify(byAgent.body));
  assert.deepEqual(liveReserves(byAgent.id).map((e) => [e.plate, e.date_from, e.date_to]),
    [['8801', dayIso(20), dayIso(22)], ['8802', dayIso(23), dayIso(25)]]);
});

test('правка брони-комбо: машину и даты не меняем — отменить и оформить заново', async () => {
  fresh();
  const { id } = await book(boss, form({ bookFrom: dayIso(30), bookTo: dayIso(35),
    combo: [{ from: dayIso(30), to: dayIso(32), vehicleId: A.id }, { from: dayIso(33), to: dayIso(35), vehicleId: B.id }] }));
  const res = mk();
  await assert.rejects(reg.opsEdit(boss, req({ id: `op${id}`, changes: { to: dayIso(36) } }), res), /combo_edit/);
});

test('правка брони-комбо (шлемы, сумма): срок и расчёт — весь срок, отчёт с кусками; у агента правка проходит', async () => {
  fresh();
  const ddmm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
  const formOf = (id) => JSON.parse(db.raw.prepare('SELECT form FROM op_drafts WHERE id = ?').get(id).form);
  const { id } = await book(boss, form({ bookFrom: dayIso(40), bookTo: dayIso(45),
    combo: [{ from: dayIso(40), to: dayIso(42), vehicleId: A.id }, { from: dayIso(43), to: dayIso(45), vehicleId: B.id }] }));
  sent.length = 0;
  await reg.opsEdit(boss, req({ id: `op${id}`, changes: { helmets: '2', helmetMode: '500' } }), mk());
  const f = formOf(id);
  assert.deepEqual([f.bookFrom, f.bookTo, f.combo.length], [dayIso(40), dayIso(45), 2]);
  const rep = sent.map((m) => m.text || m.message || '').find((t) => /Booking changed/.test(t)) || '';
  assert.match(rep, /6 days/);
  assert.ok(rep.includes(`To: ${ddmm(dayIso(45))}`), rep);
  assert.match(rep, /#8801[\s\S]*#8802/);
  assert.deepEqual(liveReserves(id).map((e) => [e.plate, e.date_from, e.date_to]),
    [['8801', dayIso(40), dayIso(42)], ['8802', dayIso(43), dayIso(45)]]);
  // Агент меняет сумму своей брони-комбо: проверка свободы — по всем кускам на весь срок
  const byAgent = await book(agent, form({ bookFrom: dayIso(50), bookTo: dayIso(55),
    combo: [{ from: dayIso(50), to: dayIso(52), vehicleId: A.id }, { from: dayIso(53), to: dayIso(55), vehicleId: B.id }] }));
  assert.equal(byAgent.body.error, undefined, JSON.stringify(byAgent.body));
  await reg.opsEdit(agent, req({ id: `op${byAgent.id}`, changes: { total: '4500' } }), mk());
  const fa = formOf(byAgent.id);
  assert.deepEqual([fa.bookFrom, fa.bookTo, fa.total], [dayIso(50), dayIso(55), 4500]);
});
