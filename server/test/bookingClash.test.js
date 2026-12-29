// Новая бронь попала на чужую (решение владельца 29.12, вопрос №609). Бот спросил «номер не подходит к модели?», хотя номер был
// верный, а про то, что байк уже забронирован другим клиентом, промолчал. Теперь: у каждого номера своя модель,
// «поменяем на … #номер 1 января» код понимает сам, а о чужой брони автор отчёта узнаёт сразу. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const an = await import('../src/analyst.js');
const bk = await import('../src/analystBookings.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet, getPortalSnapshot } = await import('../src/fleet.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { resetProblemsCache } = await import('../src/dashboard.js');
const { hypQuestionText, plateAnswer } = await import('../src/analystQuestions.js');
const { askClash, senseOf } = await import('../src/groupReader.js');
const { storeMessage } = await import('../src/journal/journal.js');
const { parseMessage } = await import('../src/journal/parse.js');
const { recordOf } = await import('../src/reportRecord.js');
const deals = await import('../src/deals.js');
const { bangkokDay } = await import('../src/util.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const get = (sql, ...args) => db.raw.prepare(sql).get(...args);
const admin = { email: 'admin751@test.dev', name: 'Test Admin', role: 'admin' };
const DAY = 86400e3;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const dayIso = (n) => bangkokDay(now + n * DAY);
const dmy = (d) => d.split('-').reverse().join('.').replace(/\.20(\d\d)$/, '.$1');
db.setSetting('analyst.dry', '0');
_setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 60 * DAY), cars: [] });

const fresh = () => { invalidateStatuses(); invalidateFleet(); resetProblemsCache(); };
const car = (plate, model = `Bike ${plate}`) => { const v = saveVehicle({ plate, type: 'scooter', brand: 'Test', model, clientModel: `Test ${model}` }, admin.email); fresh(); return v; };
const snap = async () => { fresh(); return (await getPortalSnapshot()).cars; };
const snapOf = async (plate) => (await snap()).find((c) => c.plate === plate);
const reset = () => { for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_questions']) run(`DELETE FROM ${t}`); };
const person = (tail) => ({ clientName: `Client ${tail}`, clientPhone: `+66 80 002 ${tail}` });
let n = 0;
/** Бронь из группы; живое сообщение от сотрудника */
function report({ plate, model = `Test Bike ${plate}`, from, to, phone, extra = '' }) {
  n += 1;
  const id = `T751-${n}`;
  const text = `Booking\n${model} #${plate}\n\nFrom: ${dmy(from)}\nTo: ${dmy(to)}\n\nRent: 3,000 thb\nDeposit: 3,000 thb\n\nContact\n${phone}${extra ? `\n\nNote!\n${extra}` : ''}`;
  storeMessage({ id, source: 'live', ts: iso(now - 5 * 60000), author: '66810000077', authorName: 'Staff One', text, mediaCount: 0 });
  fresh();
  return id;
}
/** Чтение отчёта: вопрос ложится в базу настоящим путём, отправка в группу подменена */
const put = async (p) => {
  run(`INSERT INTO analyst_hypotheses (key, at, rule, kind, target, confidence, data, state) VALUES (?, ?, ?, ?, ?, ?, ?, 'open') ON CONFLICT(key) DO NOTHING`,
    p.key, iso(Date.now()), p.rule, p.kind, p.target, p.confidence, JSON.stringify(p.data));
  return 'asked';
};
const hypOf = (plate) => { const h = get("SELECT * FROM analyst_hypotheses WHERE target = ? AND state = 'open'", `car:${plate}`); return h ? { ...h, data: JSON.parse(h.data) } : null; };

test('«поменяем на … #номер 1 января»: фразы с опечатками, по-русски и по-английски; похожие фразы планом не считаются', () => {
  const plan = (line) => {
    const f = parseMessage(`Booking\nTest Bike #7701\nFrom: 29.12.26\nTo: 05.01.27\nRent: 3,000 thb\n${line}`, new Date('2026-12-29T05:00:00Z')).fields;
    return f.blocks?.length ? { plate: f.blocks[0].plate, day: f.blocks[0].from } : null;
  };
  for (const s of ['We will change with Xmax300 #4596 on 01 Jan.', 'will chnage to Xmax300 #4596 01.01', 'Change to Xmax #4596 on 1 January', 'Поменяем на Xmax300 #4596 1 января',
    'поменям на Xmax300 № 4596 01.01.27', 'Замена на Xmax #4596 01.01']) {
    const p = plan(s);
    assert.equal(p?.plate, '4596', s);
    assert.equal(p.day, '2027-01-01', s);
  }
  const two = parseMessage('Booking\nTest Bike #7701\nFrom: 29.12.26\nTo: 05.01.27\nRent: 3,000 thb\nПоменяли на #4596 01.01', new Date('2026-12-29T05:00:00Z'));
  assert.deepEqual(two.plates.map((x) => x.plate), ['7701'], 'рассказ о замене — не вторая бронь');
  for (const s of ['Changed with Xmax300 #4596 on 01 Jan', 'Do not change with #4596 on 01 Jan', 'Maybe change to #4596 on 01 Jan?', 'если клиент захочет, поменяем на #4596 01.01',
    'We will change with #4596', 'We will change on 01 Jan', 'We will change with #4596 on 01 Mar', 'Поменяли на #4596 01.01']) assert.equal(plan(s), null, s);
});

test('отчёт с планом замены: две части, у каждой своя машина и свои дни, деньги не удваиваются', () => {
  const p = parseMessage('Booking & delivery\nHonda ADV350 #7032\n\nFrom: 29.12.26\nTo: 05.01.27\n8 days\n\nRent: 7,840 thb\nDeposit: 9,000 thb\n\nContact\n+66 80 000 0001\n\nNote!\nWe will change with Xmax300 #4596 on 01 Jan.', new Date('2026-12-29T11:40:00Z'));
  assert.equal(p.kind, 'booking');
  assert.equal(p.fields.to, '2027-01-01');
  assert.deepEqual(p.fields.blocks.map((b) => [b.plate, b.from, b.to]), [['4596', '2027-01-01', '2027-01-05']]);
  assert.equal(p.fields.money.filter((m) => m.key === 'rent').length, 1);
  assert.equal(p.fields.contact, '+66 80 000 0001');
});

test('номер второй машины сверяется со своей моделью, а не с моделью из заголовка', () => {
  car('7711', 'Honda ADV350');
  car('7712', 'Yamaha Xmax300');
  const text = 'Booking\nHonda ADV350 #7711\nFrom: 29.12.26\nTo: 05.01.27\nRent: 7,840 thb\nWe will change with Xmax300 #7712 on 01 Jan.';
  const row = { id: 'T751-S', ts: '2026-12-29T11:40:00.000Z', kind: 'booking', status: 'ok', text };
  const data = { plates: [{ plate: '7711', model: 'Honda ADV350', role: 'main' }], fields: { from: '2026-12-29', to: '2027-01-05' } };
  const rec = recordOf({ ...row, data: JSON.stringify(data) });
  const parts = (model) => [{ plate: '7711', model: 'Honda ADV350', from: '2026-12-29', to: '2027-01-01' }, { plate: '7712', model, from: '2027-01-01', to: '2027-01-05' }];
  const fix = (model) => ({ ...rec, main: ['7711', '7712'], dTo: '2027-01-01', parts: parts(model) });
  assert.ok(!senseOf({ ...row, data: JSON.stringify(data) }, fix('Xmax300'), ['parts']).includes('plate'), 'номер верный — вопроса нет');
  const bad = senseOf({ ...row, data: JSON.stringify(data) }, fix('Honda PCX160'), ['parts']);
  assert.ok(bad.includes('plate'), 'модель второй машины другая — сомнение');
  assert.equal(bad.odd?.plate, '7712', 'называем ту машину, у которой не сошлось');
});

test('новая бронь из группы легла на бронь другого клиента — вопрос сразу, с датами и свободными машинами', async () => {
  reset();
  const v = car('7721');
  for (const p of ['7722', '7723', '7724']) car(p);
  addStatusEvent(v, { kind: 'reserve', from: dayIso(4), to: dayIso(12), ...person('3140') }, admin, now - 5 * DAY);
  const id = report({ plate: '7721', from: dayIso(2), to: dayIso(7), phone: '+66 80 002 0170' });
  const asked = [];
  assert.equal(await askClash(id, put, async (hyp) => { asked.push(hyp); return true; }), true);
  const h = hypOf('7721');
  assert.ok(h, 'вопрос');
  assert.deepEqual(asked, [h.id], 'один вопрос');
  assert.equal(h.rule, 'booking_clash');
  assert.equal(h.data.msgId, id, 'ответом на новый отчёт');
  const text = hypQuestionText({ kind: 'status', data: h.data });
  assert.match(text, /booked for two clients on the same days/);
  assert.match(text, /Which booking gets another vehicle\?/);
  assert.doesNotMatch(text + JSON.stringify(bk.bookingOptions(h.data).map(bk.bookingLabel)), /3140|0170|Client/, 'без имён и телефонов');
  const keys = bk.bookingOptions(h.data).map((o) => o.key);
  assert.ok(keys.length <= 6);
  assert.equal(keys.filter((k) => k.startsWith('to:')).length, 2);
  assert.equal(keys.filter((k) => k.startsWith('a:')).length, 1);
  assert.deepEqual(keys.slice(-3), ['dropA', 'cancel', 'other']);
});

test('ответ номером: новой брони — другая машина, «↩ Отменить» возвращает; слова «first booking» — про прежнюю', async () => {
  const h = hypOf('7721');
  assert.deepEqual(await plateAnswer(h, 'give #7722'), { key: 'to:7722', pct: 95, how: 'plate' });
  assert.deepEqual(await plateAnswer(h, 'move the first booking to #7723'), { key: 'a:7723', pct: 95, how: 'plate' });
  assert.deepEqual(await plateAnswer(h, 'прежнюю бронь на 7723'), { key: 'a:7723', pct: 95, how: 'plate' });
  await an.decideHypothesis(h.id, 'to:7722', admin);
  assert.equal((await snapOf('7721')).conflicts.length, 0);
  assert.equal((await snapOf('7722')).plan.find((p) => p.kind === 'reserve')?.from, dayIso(2));
  assert.equal((await snapOf('7721')).plan.find((p) => p.kind === 'reserve')?.from, dayIso(4), 'прежняя бронь на месте');
  const a = get('SELECT * FROM analyst_actions WHERE key = ?', `bahead-done:${h.id}`);
  assert.ok(a, 'в «Сделал сам»');
  an.undoAction(a.id, admin);
  assert.equal((await snapOf('7721')).conflicts.length, 1, 'отмена вернула');
});

test('другую машину получает прежний клиент; прежний клиент отменил', async () => {
  reset();
  const v = car('7731');
  car('7732');
  addStatusEvent(v, { kind: 'reserve', from: dayIso(4), to: dayIso(12), ...person('3141') }, admin, now - 5 * DAY);
  const id = report({ plate: '7731', from: dayIso(2), to: dayIso(7), phone: '+66 80 002 0171' });
  await askClash(id, put, async () => true);
  let h = hypOf('7731');
  await an.decideHypothesis(h.id, 'a:7732', admin);
  const moved = (await snapOf('7732')).plan.find((p) => p.kind === 'reserve');
  assert.equal(moved?.from, dayIso(4), 'переехала прежняя бронь');
  assert.equal((await snapOf('7731')).plan.find((p) => p.kind === 'reserve')?.from, dayIso(2));
  const act = JSON.parse(get('SELECT data FROM analyst_actions WHERE key = ?', `bahead-done:${h.id}`).data);
  assert.equal(act.b.from, dayIso(4), '«Сделал сам» говорит о той брони, которую перенёс');

  reset();
  const w = car('7733');
  addStatusEvent(w, { kind: 'reserve', from: dayIso(4), to: dayIso(12), ...person('3142') }, admin, now - 5 * DAY);
  await askClash(report({ plate: '7733', from: dayIso(2), to: dayIso(7), phone: '+66 80 002 0172' }), put, async () => true);
  h = hypOf('7733');
  await an.decideHypothesis(h.id, 'dropA', admin);
  const plan = (await snapOf('7733')).plan.filter((p) => p.kind === 'reserve');
  assert.deepEqual(plan.map((p) => p.from), [dayIso(2)], 'осталась новая бронь');
});

test('план замены: вторая машина занята другим клиентом — тоже вопрос; два пересечения — вопрос один', async () => {
  reset();
  const a = car('7741');
  const b = car('7742');
  car('7743');
  addStatusEvent(a, { kind: 'reserve', from: dayIso(3), to: dayIso(10), ...person('3143') }, admin, now - 5 * DAY);
  addStatusEvent(b, { kind: 'reserve', from: dayIso(7), to: dayIso(14), ...person('3144') }, admin, now - 5 * DAY);
  const id = report({ plate: '7741', from: dayIso(2), to: dayIso(9), phone: '+66 80 002 0173', extra: `We will change with Test Bike 7742 #7742 on ${dmy(dayIso(5))}` });
  const asked = [];
  assert.equal(await askClash(id, put, async (h) => { asked.push(h); return true; }), true);
  assert.equal(asked.length, 1, 'сразу спрашиваем об одной — самой срочной');
  assert.equal(asked[0], hypOf('7741').id);
  assert.ok(hypOf('7742'), 'вторая — в обычной очереди');

  // Часть брони переехала: на прежней машине она отменена и ни с кем не пересекается, на второй — действует
  await an.decideHypothesis(hypOf('7741').id, 'to:7743', admin);
  await snap();
  const bookings = (v) => deals.dealsOfVehicle(v.id, { contacts: true }).cards.filter((c) => c.kind === 'booking');
  const old = bookings(a).find((c) => c.from === dayIso(2));
  assert.equal(old.state, 'cancelled');
  const other = bookings(a).find((c) => c.from === dayIso(3));
  assert.equal(other.state, 'planned');
  assert.deepEqual(other.problems.map((x) => x.code), [], 'пересечения больше нет');
  assert.equal(bookings(b).find((c) => c.from === dayIso(5)).state, 'planned', 'вторая часть на месте');
  assert.deepEqual(deals.vehicleSpans(a.id).map((x) => x.from), [dayIso(3)], 'в календаре — только чужая бронь');
});

test('тот же клиент, клиент без телефона, свободная машина — нового вопроса нет', async () => {
  reset();
  const v = car('7751');
  addStatusEvent(v, { kind: 'reserve', from: dayIso(4), to: dayIso(12), ...person('3145') }, admin, now - 5 * DAY);
  assert.equal(await askClash(report({ plate: '7751', from: dayIso(2), to: dayIso(7), phone: '+66 80 002 3145' }), put, async () => true), false, 'тот же телефон');
  const w = car('7752');
  addStatusEvent(w, { kind: 'reserve', from: dayIso(4), to: dayIso(12), clientName: 'Only Name' }, admin, now - 5 * DAY);
  assert.equal(await askClash(report({ plate: '7752', from: dayIso(2), to: dayIso(7), phone: '+66 80 002 0174' }), put, async () => true), false, 'у прежней брони нет телефона');
  car('7753');
  assert.equal(await askClash(report({ plate: '7753', from: dayIso(2), to: dayIso(7), phone: '+66 80 002 0175' }), put, async () => true), false, 'машина свободна');
  assert.equal(get('SELECT COUNT(*) AS n FROM analyst_hypotheses').n, 0);
});

test('отчёт прочитали, а спросить сразу не вышло: обход спросит через 15 минут, а не через три рабочих часа', async () => {
  reset();
  const v = car('7756');
  addStatusEvent(v, { kind: 'reserve', from: dayIso(4), to: dayIso(12), ...person('3147') }, admin, now - 5 * DAY);
  report({ plate: '7756', from: dayIso(2), to: dayIso(7), phone: '+66 80 002 0177' });
  const cars = await snap();
  const c = cars.find((x) => x.plate === '7756');
  const at = (ms) => { const hyps = []; bk.bookingRuleProposals(c, ms, [], hyps, cars, [], false); return hyps.map((h) => h.rule); };
  assert.deepEqual(at(now), [], 'минут пять — ещё читаем отчёт');
  assert.deepEqual(at(now + 20 * 60000), ['booking_clash']);
});

test('об этой паре уже спрашивали по-старому — второй раз не спрашиваем; об отчёте уже ждём ответа — тоже', async () => {
  reset();
  const v = car('7761');
  addStatusEvent(v, { kind: 'reserve', from: dayIso(4), to: dayIso(12), ...person('3146') }, admin, now - 5 * DAY);
  const id = report({ plate: '7761', from: dayIso(2), to: dayIso(7), phone: '+66 80 002 0176' });
  const pair = bk.overlapPairs(await snapOf('7761'))[0];
  await put({ key: `bover:7761:${pair.key}`, rule: 'booking_overlap', kind: 'status', target: 'car:7761', confidence: 60, data: { mode: 'book_overlap', type: 'book', pair: pair.key } });
  assert.equal(await askClash(id, put, async () => true), false);
  reset();
  run(`INSERT INTO analyst_questions (at, key, deal, msg_id, plate, fresh, question, state, data) VALUES (?, 'x751', 'group:x', ?, '7761', 1, '', 'asked', '{}')`, iso(now), id);
  assert.equal(await askClash(id, put, async () => true), false);
});
