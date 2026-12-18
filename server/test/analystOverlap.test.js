// 🔎 Аналитик: аренда главнее брони (решение 18.12). Аренда с отчётом и фото — факт; при пересечении
// с бронью Аналитик решает только, что стало с бронью: тот же клиент — выполнена, клиент брони на другой
// машине — снять здесь, клиент не пришёл — спросить. Арендатор в «Парке» — только из договора этой аренды.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const an = await import('../src/analyst.js');
const bk = await import('../src/analystBookings.js');
const { contractOfSpan } = await import('../src/documents.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet, getPortalSnapshot } = await import('../src/fleet.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { collectProblems, resetProblemsCache } = await import('../src/dashboard.js');
const { hypQuestionText } = await import('../src/analystQuestions.js');
const { bangkokDay } = await import('../src/util.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const admin = { email: 'admin383@test.dev', name: 'Test Admin', role: 'admin' };
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const dayIso = (offset) => bangkokDay(now + offset * DAY);
db.setSetting('analyst.dry', '0');

const fresh = () => { invalidateStatuses(); invalidateFleet(); resetProblemsCache(); };
_setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 30 * DAY), cars: [] });
const car = (plate) => {
  const v = saveVehicle({ plate, type: 'scooter', brand: 'Test', model: `Bike ${plate}`, clientModel: `Test Bike ${plate}` }, admin.email);
  fresh();
  return v;
};
const snapOf = async (plate) => { fresh(); return (await getPortalSnapshot()).cars.find((c) => c.plate === plate); };
const reset = () => { for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_questions']) run(`DELETE FROM ${t}`); };
const A = { clientName: 'Test Renter', clientPhone: '+66 80 000 1201' };
const B = { clientName: 'Other Client', clientPhone: '+66 80 000 1302' };
const other = (tail) => ({ clientName: `Client ${tail}`, clientPhone: `+66 80 001 ${tail}` });
/** Бронь клиента B, потом аренда клиента rentBy (выдали раньше брони, аренда закрывает её дни) */
function pair(v, { bookFrom, bookTo, rentTo, rentBy = A, bookBy = B }) {
  const book = addStatusEvent(v, { kind: 'reserve', from: bookFrom, to: bookTo, ...bookBy }, admin, now - 9 * DAY);
  const rent = addStatusEvent(v, { kind: 'rent', to: rentTo, ...rentBy }, admin, now - 7 * DAY);
  fresh();
  return { book, rent };
}

test('договор аренды — только тот, что начинается в день аренды: договор, подготовленный на бронь, арендатора не подменяет', () => {
  const doc = (number, from, to, phone) => run(`INSERT INTO documents (kind, number, data, created_at, updated_at) VALUES ('contract', ?, ?, ?, ?)`,
    number, JSON.stringify({ plate: '7390', model: 'Test', from, to, renter: { name: 'Test', phone } }), iso(now), iso(now)).lastInsertRowid;
  doc('T383-1', dayIso(-3), dayIso(5), '+66800001302');
  assert.equal(contractOfSpan('7390', dayIso(-7), dayIso(9)), null, 'договор на бронь (с −3) к аренде с −7 не относится');
  const id = doc('T383-2', dayIso(-7), dayIso(9), '+66800001201');
  // Кэш договоров живёт несколько секунд — ищем по ссылке и по дню начала (±1 день)
  assert.equal(contractOfSpan('7390', dayIso(-7), dayIso(9), id)?.phone, '+66800001201', 'по ссылке из события');
  assert.equal(contractOfSpan('7390', dayIso(-3), dayIso(5))?.number, 'T383-1', 'день в день — договор брони');
});

test('тот же клиент: телефон, имя; разные; не понять', () => {
  assert.equal(bk.sameClientOf({ phone: '+66 80 000 1201' }, { phone: '0800001201' }), true, 'телефон в разной записи');
  assert.equal(bk.sameClientOf({ phone: '+66800001201', name: 'Test Renter' }, { phone: '+66800001302', name: 'Test Renter' }), false, 'телефоны у обоих — решает телефон');
  assert.equal(bk.sameClientOf({ name: 'Test Renter' }, { name: 'test renter' }), true);
  assert.equal(bk.sameClientOf({ name: 'Test Renter' }, { name: 'Test Other' }), null, 'общее слово — не понять');
  assert.equal(bk.sameClientOf({ name: 'Alpha Beta' }, { name: 'Gamma Delta' }), false);
  assert.equal(bk.sameClientOf({ phone: '+66800001201' }, {}), null, 'у брони нет клиента');
});

test('разные клиенты, день выдачи брони прошёл, клиента брони нигде нет — вопрос «не пришёл»; ответ снимает бронь, «Отменить» возвращает', async () => {
  reset();
  const v = car('7381');
  pair(v, { bookFrom: dayIso(-3), bookTo: dayIso(5), rentTo: dayIso(9) });
  let c = await snapOf('7381');
  assert.equal(c.conflicts.length, 1, 'бронь и аренда пересекаются');
  const pr = (await collectProblems(now, 'ru')).find((p) => p.code === 'booking_overlap' && p.plate === '7381');
  assert.match(pr.detail, /Аренда — факт/);
  await an.scanAnalyst(now);
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE target = 'car:7381' AND state = 'open'").get();
  assert.ok(h, 'вопрос есть');
  assert.equal(h.rule, 'booking_noshow');
  const d = JSON.parse(h.data);
  assert.deepEqual([d.v, d.case, d.best, d.late], [2, 'noshow', 'noshow', true]);
  assert.match(h.key, /^bover2:/);
  assert.deepEqual(bk.bookingOptions(d).map((o) => o.key), ['noshow', 'other', 'done']);
  assert.match(hypQuestionText({ kind: 'status', data: d }), /did not come/, 'в группу — вопрос о брони, аренду не трогает');
  assert.equal(await an.decideHypothesis(h.id, 'noshow', admin), true);
  c = await snapOf('7381');
  assert.equal(c.conflicts.length, 0, 'бронь снята — пересечения нет');
  assert.ok(!c.plan.some((p) => p.kind === 'reserve'), 'бронь не занимает машину');
  assert.equal(c.status, 'rent', 'аренда как была');
  const row = db.raw.prepare("SELECT * FROM booking_cancels WHERE client_phone LIKE '%1302'").get();
  assert.ok(row, 'отмена записана с клиентом брони');
  assert.match(row.comment, /не пришёл/);
  const applied = JSON.parse(db.raw.prepare('SELECT data FROM analyst_hypotheses WHERE id = ?').get(h.id).data).applied;
  bk.undoBooking(applied, admin);
  c = await snapOf('7381');
  assert.equal(c.conflicts.length, 1, '«Отменить» вернул бронь');
});

test('тот же клиент (телефон) — бронь уже ушла в аренду, пересечения нет; правило «тот же клиент» — выполнена сам', async () => {
  reset();
  const v = car('7382');
  pair(v, { bookFrom: dayIso(-3), bookTo: dayIso(5), rentTo: dayIso(9), bookBy: { clientName: 'T R', clientPhone: '0800001201' } });
  const c = await snapOf('7382');
  assert.equal(c.conflicts.length, 0, 'бронь того же клиента входит в аренду (как раньше)');
  assert.equal(c.status, 'rent');
  // Если пересечение всё же есть (бронь из группы), правило: тот же клиент — бронь выполнена, без вопроса
  const fake = { plate: '7382', model: 'Test', conflicts: [[0, 1]], plan: [
    { kind: 'rent', src: 'portal', ref: 1, from: dayIso(-7), to: dayIso(9), at: iso(now - 7 * DAY), client: { name: 'X', phone: '+66800001201' } },
    { kind: 'reserve', src: 'group', ref: 'm1', from: dayIso(-3), to: dayIso(5), at: iso(now - 9 * DAY), client: { name: 'Y', phone: '0800001201' } }] };
  const out = [];
  const hyps = [];
  bk.bookingRuleProposals(fake, now, out, hyps, [fake]);
  assert.equal(hyps.length, 0);
  assert.deepEqual([out[0].rule, out[0].data.auto, out[0].data.rentMsg, out[0].data.bookMsg], ['booking_same_client', 'done', null, 'm1']);
});

test('клиент брони уже записан на другую машину — бронь здесь снимает сам с причиной «перенесли»', async () => {
  reset();
  const v = car('7383');
  const w = car('7384');
  addStatusEvent(w, { kind: 'reserve', from: dayIso(-2), to: dayIso(6), ...other('3830') }, admin, now - 6 * DAY);
  pair(v, { bookFrom: dayIso(-3), bookTo: dayIso(5), rentTo: dayIso(9), bookBy: other('3830') });
  await an.scanAnalyst(now);
  const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE target = 'car:7383'").get();
  assert.ok(a);
  assert.deepEqual([a.rule, a.state], ['booking_moved', 'applied']);
  assert.equal(JSON.parse(a.data).elsewhere.plate, '7384');
  const c = await snapOf('7383');
  assert.equal(c.conflicts.length, 0);
  const row = db.raw.prepare("SELECT comment FROM booking_cancels WHERE comment LIKE '%7384%'").get();
  assert.ok(row, 'причина — куда перенесли');
  assert.ok((await snapOf('7384')).plan.some((p) => p.kind === 'reserve'), 'бронь на другой машине не тронута');
});

test('разные клиенты, выдача брони впереди — ничего не снимает, предупреждение остаётся менеджеру', async () => {
  reset();
  const v = car('7385');
  pair(v, { bookFrom: dayIso(3), bookTo: dayIso(6), rentTo: dayIso(9), bookBy: other('3850') });
  await an.scanAnalyst(now);
  const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE target = 'car:7385'").get();
  assert.deepEqual([a.rule, a.state], ['booking_ahead', 'applied']);
  const c = await snapOf('7385');
  assert.equal(c.conflicts.length, 1, 'бронь осталась — менеджер подберёт другую машину');
});

test('клиента не понять — как раньше: вопрос; прошлый день выдачи добавляет «не пришёл»', async () => {
  reset();
  const v = car('7386');
  pair(v, { bookFrom: dayIso(-3), bookTo: dayIso(5), rentTo: dayIso(9), bookBy: {} });
  await an.scanAnalyst(now);
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE target = 'car:7386' AND state = 'open'").get();
  assert.ok(h);
  const d = JSON.parse(h.data);
  assert.equal(d.case, 'unknown');
  assert.deepEqual(bk.bookingOptions(d).map((o) => o.key), ['done', 'other', 'noshow']);
});

test('старый вопрос о пересечении с арендой (до 18.12) закрывается, вместо него — новый', () => {
  assert.equal(bk.bookingRuleValid({ mode: 'book_overlap', type: 'rent', plate: '7381', a: {}, b: {} }, { plate: '7381', plan: [] }), false);
});
