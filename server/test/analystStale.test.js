// 🔎 Аналитик сам закрывает брони, которые так и не выдали (решение владельца 25.12): сначала факты (клиент взял
// другую технику, её выдали другому, отметили свободной), потом один вопрос на второй день без напоминаний, нет
// ответа до конца третьего дня — «не выдана». С предоплатой — до конца седьмого, вопрос с @. Аренда есть в Автопрокате
// или технику у клиента забирали — бронь выдана: вносит аренду (#529). Данные выдуманные
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
const sent = [];
let wid = 0;
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    const id = `wb${++wid}`;
    if (rq.url === '/send') sent.push({ ...JSON.parse(raw || '{}'), id });
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify({ id, status: 'sent' }));
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
after(() => stub.close());

const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
await import('../src/journal/journal.js');
const an = await import('../src/analyst.js');
const aq = await import('../src/analystQuestions.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent, invalidateStatuses, statusHistories } = await import('../src/vehicleStatus.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { dealsOfVehicle, invalidateDeals } = await import('../src/deals.js');
const { addCashMove, movesOfEvent } = await import('../src/cashMoves.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const crm = await import('../src/crm.js');
const { todayIso } = await import('../src/dates.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));
db.setSetting('analyst.dry', '0');
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const iso = (ms) => new Date(ms).toISOString();
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const NOON = Date.parse(`${todayIso()}T12:00:00+07:00`);
const day = (offset) => todayIso(new Date(NOON + offset * DAY));
const manager = { email: 'm@test.dev', name: 'Test Manager' };
const boss = { email: 'boss@test.dev', name: 'Test Owner', role: 'owner' };
let n = 0;
_setWsSnapshot({ updatedAt: iso(NOON), windowFrom: iso(NOON - 20 * DAY), windowTo: iso(NOON + 60 * DAY), cars: [] });

const refresh = () => { invalidateStatuses(); invalidateDeals(); invalidateFleet(); };
const car = (plate) => { const v = saveVehicle({ plate, type: 'scooter', brand: 'Test', model: `Bike ${plate}`, clientModel: `Test Bike ${plate}` }, 'test'); refresh(); return v; };
const booking = (v, now = Date.now()) => { refresh(); return dealsOfVehicle(v.id, { now }).cards.find((c) => c.kind === 'booking'); };
const report = (kind, plate, fields, atMs, author = '66800000055@c.us') => {
  const id = `T516_${++n}`;
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'live', ?, ?, 'Tester', ?, ?, 'ok', ?)",
    id, iso(atMs), author, `${kind} #${plate}`, kind, JSON.stringify({ plates: [{ plate, role: 'main' }], fields }));
  run("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, 'main')", id, plate);
  refresh();
  return id;
};
const book = (plate, from, to, contact) => report('booking', plate, { from, to, contact }, NOON - 5 * DAY);
const act = (plate) => db.raw.prepare("SELECT * FROM analyst_actions WHERE rule = 'booking_unissued' AND target = ? ORDER BY id DESC").get(`car:${plate}`);
const dataOf = (a) => JSON.parse(a.data);
const tick = async (now) => { refresh(); await an.scanAnalyst(now); refresh(); await aq.scanQuestions(now); refresh(); };
const reset = () => { for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_questions']) run(`DELETE FROM ${t}`); run("DELETE FROM settings WHERE key LIKE 'analyst%last%' OR key = 'analyst.q_day'"); sent.length = 0; };
const asksOf = (plate) => sent.filter((s) => String(s.text).includes(`#${plate}`) && /issued\?/.test(s.text));

test('ответ есть в данных — бронь закрыта без вопроса: взял другую технику, выдали другому, отметили свободной', async () => {
  reset();
  const took = car('8101'); car('8102'); const other = car('8103'); const freed = car('8104'); const calm = car('8105');
  book('8101', day(-1), day(5), 'Test Took +66 80 002 8101');
  report('issue', '8102', { from: day(-1), to: day(5), contact: 'Test Took +66 80 002 8101' }, NOON - DAY);
  book('8103', day(-1), day(5), 'Test Late +66 80 002 8103');
  report('issue', '8103', { from: day(-1), to: day(3), contact: 'Test Another +66 80 002 9103' }, NOON - DAY + HOUR);
  book('8104', day(-1), day(5), 'Test Freed +66 80 002 8104');
  addStatusEvent(freed, { kind: 'free' }, manager, NOON - 4 * HOUR);
  book('8105', day(-1), day(5), 'Test Calm +66 80 002 8105');
  await tick(NOON + 60e3);
  assert.equal(dataOf(act('8101')).why, 'took');
  assert.equal(dataOf(act('8101')).other.plate, '8102');
  assert.equal(booking(took).state, 'cancelled');
  assert.equal(dataOf(act('8103')).why, 'other');
  assert.equal(dataOf(act('8104')).why, 'freed');
  assert.equal(act('8105'), undefined, 'фактов нет — на следующий день ещё не закрывает');
  assert.equal(asksOf('8105').length, 0, 'и не спрашивает: вопрос — на второй день');
  assert.equal(sent.filter((s) => /Cancelled/.test(String(s.text))).length, 0, 'в группу об отмене не пишет');
  assert.equal(crm.prepayOnlyView('+66800028103'), null, 'метки «⚠ Только по предоплате» нет');
  assert.ok(['waiting', 'missed'].includes(booking(calm).state));
  assert.ok(other);
});

test('раньше 12:00 следующего дня не решает: на выдачу есть весь день', async () => {
  reset();
  car('8111'); car('8112');
  book('8111', day(-1), day(5), 'Test Early +66 80 002 8111');
  report('issue', '8112', { from: day(-1), to: day(5), contact: 'Test Early +66 80 002 8111' }, NOON - DAY);
  await tick(NOON - 2 * HOUR);
  assert.equal(act('8111'), undefined);
  await tick(NOON + 60e3);
  assert.equal(dataOf(act('8111')).why, 'took');
});

test('один вопрос на второй день, без напоминаний; нет ответа до конца третьего — «не выдана», техника свободна; «↩ Отменить»', async () => {
  reset();
  const v = car('8121');
  book('8121', day(-2), day(8), 'Test Silent +66 80 002 8121');
  await tick(NOON + 60e3);
  assert.equal(asksOf('8121').length, 1);
  assert.match(asksOf('8121')[0].text, /Bike 8121 #8121: booking .* — issued\?/);
  assert.match(asksOf('8121')[0].text, /I'll close this booking as not issued/);
  await tick(NOON + 4 * HOUR);
  await tick(NOON + DAY);
  assert.equal(sent.filter((s) => /Reminder/.test(s.text)).length, 0, 'не напоминает');
  assert.equal(asksOf('8121').length, 1);
  assert.equal(act('8121'), undefined, 'третий день ещё идёт');
  await tick(NOON + DAY + 13 * HOUR);
  const a = act('8121');
  assert.equal(dataOf(a).why, 'time');
  assert.equal(booking(v).state, 'cancelled');
  assert.equal(statusHistories().get('8121').bookings.length, 0, 'дни брони свободны');
  assert.equal(crm.prepayOnlyView('+66800028121'), null);
  await an.undoAction(a.id, boss);
  assert.notEqual(booking(v).state, 'cancelled', 'бронь вернулась');
  await tick(NOON + 2 * DAY);
  assert.notEqual(booking(v).state, 'cancelled', 'отменили решение — второй раз сам не закрывает');
});

test('отчёт о выдаче пришёл уже после закрытия — бронь открывается снова, аренда записана как обычно', async () => {
  reset();
  const v = car('8131');
  book('8131', day(-4), day(8), 'Test Back +66 80 002 8131');
  run("INSERT INTO analyst_questions (at, key, deal, plate, fresh, question, state, asked_at, data) VALUES (?, ?, 'car:8131', '8131', 0, 'q', 'expired', ?, '{\"kind\":\"notissued\"}')",
    iso(NOON - 3 * DAY), `notissued:8131:${day(-4)}`, iso(NOON - 2 * DAY));
  await tick(NOON + 60e3);
  assert.equal(booking(v).state, 'cancelled');
  const closedAt = Date.parse(act('8131').applied_at);
  report('issue', '8131', { from: day(-1), to: day(8), contact: 'Test Back +66 80 002 8131' }, Math.max(closedAt, Date.now()) + 1000);
  await tick(Math.max(closedAt, NOON) + 10 * 60e3);
  assert.equal(act('8131').state, 'undone');
  refresh();
  const cards = dealsOfVehicle(v.id, { now: Math.max(closedAt, NOON) + 10 * 60e3 }).cards;
  assert.ok(cards.some((c) => c.kind === 'rent' && c.state !== 'cancelled'), 'аренда есть');
  assert.ok(!cards.some((c) => c.kind === 'booking' && c.state === 'cancelled'), 'бронь больше не «отменена»');
});

test('предоплата: вопрос с суммой, закрывает только после седьмого дня, деньги остаются в «Финансах»', async () => {
  reset();
  const v = car('8141');
  const ev = addStatusEvent(v, { kind: 'reserve', from: day(-2), to: day(20), clientName: 'Test Paid', clientPhone: '+66 80 002 8141' }, manager, NOON - 5 * DAY);
  addCashMove({ dir: 'in', kind: 'booking', category: 'rent', amount: 2000, currency: 'THB', method: 'cash', vehicleId: v.id, party: 'Test Paid', note: 'предоплата', eventId: ev.id }, manager);
  await tick(NOON + 60e3);
  assert.equal(asksOf('8141').length, 1);
  assert.match(asksOf('8141')[0].text, /prepayment 2,000 THB/);
  await tick(NOON + 3 * DAY);
  assert.equal(act('8141'), undefined, 'пятый день — ждём');
  await tick(NOON + 5 * DAY + 13 * HOUR);
  assert.equal(dataOf(act('8141')).why, 'time');
  assert.equal(booking(v).state, 'cancelled');
  const live = movesOfEvent(ev.id).filter((m) => !m.deleted_at);
  assert.deepEqual(live.map((m) => [m.dir, m.amount]), [['in', 2000]], 'возврата сам не пишет');
});

test('«will pay in cash» — деньги обещаны, а не получены: предоплатой брони не считаются', async () => {
  reset();
  const v = car('8171'); const w = car('8172');
  const money = (id, text, list) => { run('UPDATE wa_messages SET text = ?, data = json_set(data, \'$.fields.money\', json(?)) WHERE id = ?', text, JSON.stringify(list), id); refresh(); };
  const total = (text) => ({ key: 'total', label: 'total', amounts: [{ amount: 6780, currency: 'THB' }], text, cash: true });
  money(book('8171', day(-2), day(5), 'Test Promise +66 80 002 8171'), 'Booking #8171\nTotal: 6,780 thb (customer will pay in cash)', [total('Total: 6,780 thb (customer will pay in cash)')]);
  money(book('8172', day(-2), day(5), 'Test Prepaid +66 80 002 8172'), 'Booking #8172\nTotal: 6,780 thb\nBooking received: 1,000 thb in cash\nLeft amount: 5,780 thb (to collect)',
    [total('Total: 6,780 thb'), { key: 'booking_received', label: 'booking received', amounts: [{ amount: 1000, currency: 'THB' }], text: 'Booking received: 1,000 thb in cash', cash: true }]);
  const { bookingPaidThb, unissuedBookings } = await import('../src/deals.js');
  const paid = (x) => bookingPaidThb(unissuedBookings(NOON).find((c) => c.parts.some((q) => q.v.id === x.id)), NOON);
  assert.equal(paid(v), 0);
  assert.equal(paid(w), 1000);
});

const ws = (cars = []) => _setWsSnapshot({ updatedAt: iso(NOON), windowFrom: iso(NOON - 20 * DAY), windowTo: iso(NOON + 60 * DAY), cars });
const wsRent = (plate, from, to) => ({ id: Number(plate), plate, model: 'Test', status: 'free', segments: [{ kind: 'rent', from: iso(from), to: iso(to) }] });
const issued = (plate) => db.raw.prepare("SELECT * FROM analyst_actions WHERE rule = 'booking_issued' AND target = ? ORDER BY id DESC").get(`car:${plate}`);
const cardsOf = (v, now = NOON + 60e3) => { refresh(); return dealsOfVehicle(v.id, { now }).cards; };
const rentsOf = (v, now) => cardsOf(v, now).filter((c) => c.kind === 'rent' && c.state !== 'cancelled').map((c) => [c.state, c.span.from.slice(0, 10), c.span.to.slice(0, 10)]);

test('отчёта о выдаче нет, а в Автопрокате аренда с дня брони — бронь не закрывает, а вносит аренду; «↩ Отменить» убирает её', async () => {
  reset();
  const v = car('8151'); const w = car('8152');
  book('8151', day(-5), day(-1), 'Test Ws +66 80 002 8151');
  book('8152', day(-3), day(8), 'Test Ws Open +66 80 002 8152');
  ws([wsRent('8151', NOON - 5 * DAY + 2 * HOUR, NOON - 2 * DAY), wsRent('8152', NOON - 3 * DAY + 2 * HOUR, NOON + 8 * DAY)]);
  await tick(NOON + 60e3);
  assert.equal(act('8151'), undefined, 'не закрыл как «не выдана»');
  const a = issued('8151');
  assert.equal(a.state, 'applied');
  assert.equal(dataOf(a).src, 'ws');
  assert.deepEqual(rentsOf(v), [['closed', day(-5), day(-2)]], 'дни — как в Автопрокате');
  assert.equal(cardsOf(v).find((c) => c.kind === 'booking').state, 'issued');
  assert.equal(statusHistories().get('8151').rents.at(-1).client?.phone?.replace(/\D/g, ''), '66800028151', 'клиент — из брони');
  assert.equal(asksOf('8151').length, 0, 'и не спрашивает');
  assert.deepEqual([issued('8152'), act('8152')], [undefined, undefined], 'аренда ещё идёт, бронь свежая — сам не решает');
  assert.deepEqual(rentsOf(w), []);
  const asked = db.raw.prepare("SELECT state FROM analyst_questions WHERE key LIKE 'notissued:8152:%'").all();
  assert.equal(asked.length, 1, 'спрашивает «выдали?»');
  const n1 = db.raw.prepare('SELECT count(*) n FROM vehicle_events').get().n;
  await tick(NOON + HOUR);
  assert.equal(db.raw.prepare('SELECT count(*) n FROM vehicle_events').get().n, n1, 'второй раз не вносит');
  await an.undoAction(a.id, boss);
  assert.deepEqual(rentsOf(v), []);
  await tick(NOON + 2 * HOUR);
  assert.deepEqual(rentsOf(v), [], 'отменили — сам больше не вносит');
  assert.equal(act('8151'), undefined, 'и сам не закрывает');
  ws();
});

test('возврат от клиента брони без отчёта о выдаче — значит, техника у него была: аренда до дня возврата', async () => {
  reset();
  const v = car('8153'); const other = car('8154');
  book('8153', day(-6), day(-2), 'Test Return +66 80 002 8153');
  report('return', '8153', { contact: 'Test Return +66 80 002 8153' }, NOON - 2 * DAY);
  book('8154', day(-6), day(-2), 'Test Mine +66 80 002 8154');
  report('return', '8154', { contact: 'Test Stranger +66 80 002 9154' }, NOON - 2 * DAY);
  await tick(NOON + 60e3);
  assert.equal(dataOf(issued('8153')).src, 'group');
  assert.deepEqual(rentsOf(v).map((r) => [r[0], r[2]]), [['closed', day(-2)]]);
  assert.equal(cardsOf(v).find((c) => c.kind === 'booking').state, 'issued');
  assert.equal(issued('8154'), undefined, 'вернул другой клиент — это не выдача по брони');
  assert.deepEqual(rentsOf(other), []);
});

test('внесённая аренда задела бы другую — сам не вносит и не закрывает', async () => {
  reset();
  const v = car('8155');
  book('8155', day(-8), day(-4), 'Test Clash +66 80 002 8155');
  report('issue', '8155', { from: day(-6), to: day(6), contact: 'Test Now +66 80 002 9155' }, NOON - 6 * DAY);
  ws([wsRent('8155', NOON - 8 * DAY + 2 * HOUR, NOON - 4 * DAY)]);
  const before = rentsOf(v);
  await tick(NOON + 60e3);
  assert.equal(issued('8155'), undefined);
  assert.equal(act('8155'), undefined);
  assert.deepEqual(rentsOf(v), before, 'текущая аренда не тронута');
  // Прошлый клиент вернул технику уже после дня брони — у него она и была, даже если в Автопрокате аренда с этого дня
  const w = car('8158');
  report('issue', '8158', { from: day(-15), to: day(-6), contact: 'Test Earlier +66 80 002 9158' }, NOON - 15 * DAY);
  report('return', '8158', { contact: 'Test Earlier +66 80 002 9158' }, NOON - 2 * DAY);
  book('8158', day(-5), day(-1), 'Test Next +66 80 002 8158');
  ws([wsRent('8158', NOON - 5 * DAY + 2 * HOUR, NOON - 2 * DAY)]);
  const was = rentsOf(w);
  await tick(NOON + HOUR);
  assert.deepEqual([issued('8158'), act('8158')], [undefined, undefined]);
  assert.deepEqual(rentsOf(w), was);
  ws();
});

test('на дни брони клиент взял другую технику, а эта потом у другого клиента в Автопрокате — бронь закрывает', async () => {
  reset();
  const v = car('8156'); car('8157');
  book('8156', day(-5), day(4), 'Test Swap +66 80 002 8156');
  report('issue', '8157', { from: day(-5), to: day(4), contact: 'Test Swap +66 80 002 8156' }, NOON - 5 * DAY);
  ws([wsRent('8156', NOON - 5 * DAY + 2 * HOUR, NOON + 4 * DAY)]);
  await tick(NOON + 60e3);
  assert.equal(issued('8156'), undefined);
  assert.equal(dataOf(act('8156')).why, 'took');
  assert.equal(booking(v).state, 'cancelled');
  ws();
});

test('старая бронь (больше двух недель) закрывается без вопроса', async () => {
  reset();
  const v = car('8161');
  book('8161', day(-20), day(-10), 'Test Old +66 80 002 8161');
  await tick(NOON + 60e3);
  assert.equal(dataOf(act('8161')).why, 'time');
  assert.equal(booking(v).state, 'cancelled');
  assert.equal(asksOf('8161').length, 0);
});
