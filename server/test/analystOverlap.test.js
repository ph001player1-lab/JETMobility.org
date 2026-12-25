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
const { addCashMove } = await import('../src/cashMoves.js');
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

test('разные клиенты, день выдачи прошёл, технику взял другой, предоплаты не было — закрывает сам без вопроса (решение 25.12); «Отменить» возвращает', async () => {
  reset();
  const v = car('7380');
  pair(v, { bookFrom: dayIso(-3), bookTo: dayIso(5), rentTo: dayIso(9) });
  await an.scanAnalyst(now);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_hypotheses WHERE target = 'car:7380' AND rule = 'booking_noshow'").get().n, 0, 'вопроса нет');
  const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE target = 'car:7380'").get();
  assert.deepEqual([a.rule, a.state, JSON.parse(a.data).why], ['booking_unissued', 'applied', 'other']);
  let c = await snapOf('7380');
  assert.equal(c.conflicts.length, 0);
  assert.equal(c.status, 'rent', 'аренда как была');
  await an.undoAction(a.id, admin);
  c = await snapOf('7380');
  assert.equal(c.conflicts.length, 1, '«Отменить» вернул бронь');
  run("DELETE FROM vehicle_events WHERE plate_key = '7380'");
  fresh();
});

test('то же, но за бронь платили — вопрос «не пришёл»; ответ снимает бронь, «Отменить» возвращает', async () => {
  reset();
  const v = car('7381');
  const { book } = pair(v, { bookFrom: dayIso(-3), bookTo: dayIso(5), rentTo: dayIso(9) });
  addCashMove({ at: iso(now - 9 * DAY), dir: 'in', kind: 'booking', category: 'rent', amount: 2000, currency: 'THB', method: 'cash', vehicleId: v.id, eventId: book.id }, admin);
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

test('случай 3961: по паре уже было решение «нужна другая машина», вопрос «куда переносим?» висит; клиента брони выдали на другой машине — бронь снята сам, вопрос закрыт', async () => {
  reset();
  const v = car('7396');
  const w = car('7397');
  const { book } = pair(v, { bookFrom: dayIso(2), bookTo: dayIso(20), rentTo: dayIso(18), bookBy: other('3940') });
  // Старое решение до 22.12 под общим ключом пары и вопрос «куда переносим?»
  const pr = bk.overlapPairs(await snapOf('7396'))[0];
  assert.ok(pr);
  run(`INSERT INTO analyst_actions (at, key, rule, kind, target, data, confidence, state, applied_at) VALUES (?, ?, 'booking_ahead', 'status', 'car:7396', ?, 60, 'applied', ?)`,
    iso(now - 2 * DAY), `bover2:7396:${pr.key}`, JSON.stringify({ mode: 'book_overlap', v: 2, type: 'rent', plate: '7396', pair: pr.key, case: 'ahead', auto: 'other', a: pr.a, b: pr.b }), iso(now - 2 * DAY));
  await an.scanAnalyst(now);
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE target = 'car:7396' AND state = 'open'").get();
  assert.ok(h, 'висит вопрос «куда переносим?»');
  assert.equal(JSON.parse(h.data).case, 'ahead');
  // Клиента брони выдали на другой машине
  addStatusEvent(w, { kind: 'rent', to: dayIso(20), ...other('3940') }, admin, now - HOUR);
  fresh();
  await an.scanAnalyst(now);
  const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE target = 'car:7396' AND rule = 'booking_moved'").get();
  assert.ok(a, 'старое решение по паре не мешает');
  assert.equal(a.state, 'applied');
  assert.match(a.key, /^bmoved:/);
  const row = db.raw.prepare("SELECT comment FROM booking_cancels WHERE plate_key = '7396'").get();
  assert.match(row.comment, /перенесена на #7397/);
  assert.equal((await snapOf('7396')).conflicts.length, 0);
  assert.notEqual(db.raw.prepare('SELECT state FROM analyst_hypotheses WHERE id = ?').get(h.id).state, 'open', 'вопрос закрыт');
  assert.ok(book);
});

test('разные клиенты, выдача брони впереди — вопрос «куда переносим?» со свободными машинами, сам не решает', async () => {
  reset();
  const v = car('7385');
  car('7387');
  car('7388');
  pair(v, { bookFrom: dayIso(3), bookTo: dayIso(6), rentTo: dayIso(9), bookBy: other('3850') });
  await an.scanAnalyst(now);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_actions WHERE target = 'car:7385'").get().n, 0, 'сам ничего не делает');
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE target = 'car:7385' AND state = 'open'").get();
  assert.ok(h, 'вопрос');
  const d = JSON.parse(h.data);
  assert.equal(d.case, 'ahead');
  assert.ok(d.alts.some((x) => x.plate === '7387') && d.alts.some((x) => x.plate === '7388'), 'свободные машины того же вида');
  assert.ok(!d.alts.some((x) => x.plate === '7385'), 'не сама машина');
  assert.equal(d.combo, null, 'аренда до конца брони — комбо нет');
  const keys = bk.bookingOptions(d).map((o) => o.key);
  assert.ok(keys.includes('to:7387') && keys.includes('other') && keys.includes('cancel'));
  const text = hypQuestionText({ kind: 'status', data: d });
  assert.match(text, /Where do we move the booking\?/);
  assert.doesNotMatch(text, /Client 3850|3850/, 'без имени и телефона клиента');
  assert.equal((await snapOf('7385')).conflicts.length, 1, 'пока не ответили — предупреждение есть');
});

test('ответ «#7387» переносит бронь на эту машину, «↩ Отменить» возвращает', async () => {
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE target = 'car:7385' AND state = 'open'").get();
  // Ответ в группе номером машины — 95%
  const { plateAnswer } = await import('../src/analystQuestions.js');
  const hh = { ...h, data: JSON.parse(h.data) };
  assert.deepEqual(await plateAnswer(hh, 'move it to #7387 please'), { key: 'to:7387', pct: 95, how: 'plate' });
  assert.equal(await plateAnswer(hh, '2'), null, 'номер пункта — не машина');
  assert.equal(await plateAnswer(hh, '#7385'), null, 'сама машина вопроса — не ответ');
  assert.deepEqual(await plateAnswer(hh, 'to 7387'), { key: 'to:7387', pct: 95, how: 'plate' }, 'номер без # — тоже');
  assert.equal(await plateAnswer(hh, 'client cancelled, #7387 not needed'), null, 'слова отмены — номер не толкуем');
  assert.equal(await plateAnswer(hh, 'клиент отказался от 7387'), null);
  // Число сразу после названия модели («Bike 7387» — модель машины 7387 в тестовом парке) — модель, не номер
  assert.equal(await plateAnswer(hh, 'Bike 7387 is fine'), null, 'число из названия модели — не номер машины');
  await an.decideHypothesis(h.id, 'to:7387', { email: 'ai:analyst', name: 'Аналитик по ответу Nic' }, 'ответ в группе');
  assert.equal((await snapOf('7385')).conflicts.length, 0, 'пересечения больше нет');
  const moved = (await snapOf('7387')).plan.find((p) => p.kind === 'reserve');
  assert.ok(moved, 'бронь на 7387');
  assert.equal(moved.from, dayIso(3));
  assert.equal(moved.client?.name, 'Client 3850');
  const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE key = ?").get(`bahead-done:${h.id}`);
  assert.ok(a, 'в «Сделал сам»');
  an.undoAction(a.id, admin);
  fresh();
  assert.ok(!(await snapOf('7387')).plan.some((p) => p.kind === 'reserve'), 'отмена: с 7387 убрана');
  assert.equal((await snapOf('7385')).conflicts.length, 1, 'отмена: бронь снова на 7385');
});

test('занятая машина — «busy» (вопрос переспросит); «клиент отменил» — отмена брони', async () => {
  reset();
  const v = car('7391');
  const busy = car('7392');
  addStatusEvent(busy, { kind: 'reserve', from: dayIso(4), to: dayIso(5), ...other('3920') }, admin, now - 9 * DAY);
  pair(v, { bookFrom: dayIso(3), bookTo: dayIso(6), rentTo: dayIso(9), bookBy: other('3910') });
  await an.scanAnalyst(now);
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE target = 'car:7391' AND state = 'open'").get();
  assert.ok(!JSON.parse(h.data).alts.some((x) => x.plate === '7392'), 'занятую не предлагает');
  await assert.rejects(an.decideHypothesis(h.id, 'to:7392', admin), (e) => e.code === 'busy');
  await an.decideHypothesis(h.id, 'cancel', admin);
  assert.equal((await snapOf('7391')).conflicts.length, 0, 'бронь отменена');
  const row = db.raw.prepare("SELECT comment FROM booking_cancels WHERE plate = '7391'").get();
  assert.match(row.comment, /Клиент отменил/);
});

test('аренда кончается раньше брони — комбо: другая машина до конца аренды, дальше эта', async () => {
  reset();
  const v = car('7393');
  car('7394');
  pair(v, { bookFrom: dayIso(3), bookTo: dayIso(8), rentTo: dayIso(4), bookBy: other('3930') });
  await an.scanAnalyst(now);
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE target = 'car:7393' AND state = 'open'").get();
  const d = JSON.parse(h.data);
  assert.ok(d.combo, 'комбо есть');
  assert.deepEqual(d.combo.segs.map((x) => [x.from, x.to]), [[dayIso(3), dayIso(4)], [dayIso(5), dayIso(8)]]);
  assert.equal(d.combo.segs[1].plate, '7393');
  await an.decideHypothesis(h.id, 'combo', admin);
  const here = (await snapOf('7393')).plan.filter((p) => p.kind === 'reserve');
  assert.deepEqual(here.map((p) => [p.from, p.to]), [[dayIso(5), dayIso(8)]], 'вторая часть — на этой машине');
  assert.equal((await snapOf('7393')).conflicts.length, 0);
  const sub = (await snapOf(d.combo.segs[0].plate)).plan.find((p) => p.kind === 'reserve');
  assert.deepEqual([sub.from, sub.to], [dayIso(3), dayIso(4)], 'первая часть — на подмене');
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
