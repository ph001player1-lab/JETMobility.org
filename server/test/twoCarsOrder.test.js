// 🔁 Заказ на две машины (решение владельца 27.12, случай 26 декабря): у каждой машины своя сумма, будущая аренда —
// предоплата; «Booking» и «Rented» об одной аренде — одна выручка; ответ на вопрос не делает из брони вторую выдачу;
// запись бухгалтера в рублях — та же аренда; ночная проверка исправляет повтор сама. Отчёты настоящие, без личных
// данных: test/fixtures/order-two-cars.json. День в тесте стоит на 27.12.2026.
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
const NOW = Date.parse('2026-12-27T12:00:00+07:00');
mock.timers.enable({ apis: ['Date'], now: NOW });
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_API_KEY_ANALYST;
// Бот WhatsApp — заглушка: что ушло в группу
const sent = [];
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    if (rq.url === '/send') sent.push({ ...JSON.parse(raw || '{}'), id: `tc${sent.length + 1}` });
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify({ id: `tc${sent.length}` }));
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
after(() => stub.close());

const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const an = await import('../src/analyst.js');
const journal = await import('../src/journal/journal.js');
const { parseMessage } = await import('../src/journal/parse.js');
const { foldSameRents, secondIssue, sameRentProposals } = await import('../src/analystSameRent.js');
const { bookedAsRent, sameRent } = await import('../src/rentTwins.js');
const { recordOf, obsDecide, sigOf, sig2Of } = await import('../src/analystObserver.js');
const { isList, orderPlates, askHypNow, scanQuestions } = await import('../src/analystQuestions.js');
const { moneyByDay, moneyOf, prepaidLedger, resetPrepayRepeats, receiverOf } = await import('../src/finance.js');
const { accountRows } = await import('../src/accounts.js');
const { twinMap, invalidateTwins } = await import('../src/moneyTwins.js');
const { nightPass } = await import('../src/learning.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { invalidateDeals } = await import('../src/deals.js');
const { twoCarsOrder660 } = await import('../src/oneOffFixes.js');

const FX = JSON.parse(fs.readFileSync(new URL('./fixtures/order-two-cars.json', import.meta.url), 'utf8'));
const RATES = { THB: 1, RUB: 0.365, USD: 34, EUR: 38 };
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date(NOW).toISOString(), rates: RATES }));
db.setSetting('analyst.dry', '0');
db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '660@g.us' }));
db.setSetting('analyst.dry_exit', '1');

const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const get = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
const dataOf = (id) => JSON.parse(get(id).data);
const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const cars = Object.fromEntries([...FX.plates, ['9801', 'Honda', 'ADV 350'], ['9802', 'Honda', 'ADV 350']].map(([plate, brand, model]) => [plate,
  saveVehicle({ plate, type: 'car', brand, model, clientModel: `${brand} ${model}` }, boss.email)]));
const fresh = () => { invalidateStatuses(); invalidateFleet(); invalidateDeals(); invalidateTwins(); resetPrepayRepeats(); };
const say = (id, ts, text) => { journal.storeMessage({ id, source: 'live', ts: new Date(Date.parse(ts)).toISOString(), author: '66800000031', authorName: 'Test Manager', text, mediaCount: 0 }); fresh(); return id; };
const start = () => { for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_questions', 'cash_moves', 'wa_message_plates', 'wa_messages', 'vehicle_events', 'group_contracts', 'documents', 'settings']) {
  run(t === 'settings' ? "DELETE FROM settings WHERE key LIKE 'fix:%'" : `DELETE FROM ${t}`); } fresh(); };
const desk = (x) => run(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, plate, note, by_email, by_name)
  VALUES (?, 'in', 'income', 'rent', ?, ?, ?, 'transfer', ?, NULL, 'acc@test', 'Test Accountant')`, new Date(Date.parse(x.ts)).toISOString(), x.amount, x.currency, x.thb, x.plate).lastInsertRowid;
const dayOf = (day) => { fresh(); const d = moneyByDay({ from: day, to: day }, NOW).find((x) => x.day === day); return { revenue: Math.round(d?.revenue || 0), prepaid: Math.round(d?.prepaid || 0) }; };
/** Заказ целиком: бронь 5.12, та же бронь утром 26.12, выдача днём; машина второго заказа забронирована в портале */
const order = (ids = ['TC_F', 'TC_B', 'TC_R']) => {
  start();
  addStatusEvent(cars['1193'], { kind: 'reserve', from: FX.right.next.from, to: FX.right.next.to, clientName: 'Test Client', clientPhone: '+66 80 000 0001' }, boss, Date.parse('2026-12-05T10:00:00Z'));
  say(ids[0], FX.first.ts, FX.first.text);
  say(ids[1], FX.booking.ts, FX.booking.text);
  say(ids[2], FX.rented.ts, FX.rented.text);
  return ids;
};
/** Догадка «это не бронь, а выдача» по отчёту */
const asIssue = (id) => { const row = get(id); const rec = recordOf(row); return { messageId: id, ts: row.ts, text: row.text.slice(0, 600), plate: '276', model: 'Toyota Veloz', record: rec, fix: { ...rec, kind: 'issue' }, diff: ['kind'], sig: sigOf(rec), sig2: sig2Of(rec) }; };
/** Как было 26.12: на вопрос ответили «1», и бронь записали второй выдачей, приклеив к ней отчёт о выдаче */
const spoil = (id) => {
  const data = { ...dataOf(id), analystAdd: FX.rented.text };
  journal.setRecord(id, { kind: 'issue', status: 'ok', data: { ...data, plates: [{ plate: '276', role: 'main', model: 'Toyota Veloz' }] }, editedBy: 'ai:analyst', editedAt: new Date(NOW).toISOString() });
  fresh();
};

test('чтение: у каждой машины заказа свои даты и своя сумма, общее — отдельно', () => {
  for (const k of ['first', 'booking', 'rented']) {
    const p = parseMessage(FX[k].text, new Date(FX[k].ts));
    assert.equal(p.kind, k === 'rented' ? 'issue' : 'booking', k);
    assert.deepEqual([p.fields.from, p.fields.to], [FX.right.from, FX.right.to], k);
    assert.deepEqual(p.fields.blocks.map((b) => [b.model, b.from, b.to, b.own]), [[FX.right.next.model, FX.right.next.from, FX.right.next.to, true]], k);
    const rents = p.fields.money.filter((m) => m.key === 'rent');
    assert.deepEqual(rents.map((m) => [m.amounts[0].amount, m.order || 1]), [[FX.right.rent, 1], [FX.right.next.rent, 2]], k);
  }
  assert.deepEqual(parseMessage(FX.rented.text, new Date(FX.rented.ts)).plates.filter((p) => p.role === 'main').map((p) => p.plate), ['276']);
});

test('деньги: выручка — только выданной машины, вторая — предоплата до её выдачи', () => {
  const p = parseMessage(FX.rented.text, new Date(FX.rented.ts));
  const m = moneyOf({ kind: 'issue', ts: FX.rented.ts, text: FX.rented.text, data: JSON.stringify({ plates: p.plates, fields: p.fields }) }, RATES);
  assert.equal(m.revenue, FX.right.rent);
  assert.equal(Math.round(m.ahead), FX.right.next.rent);
  assert.equal(m.deposit, FX.right.deposit, 'залог один на обе машины — не складываем');
  assert.deepEqual(m.next.map((n) => [n.model, n.from]), [[FX.right.next.model, FX.right.next.from]]);
});

test('26 декабря: одна выручка, предоплата 27 000 ₽ — один раз, запись бухгалтера в рублях — та же аренда', () => {
  const [first, booking, rented] = order();
  const pm = desk(FX.accountant);
  assert.equal(dayOf('2026-12-26').revenue, FX.right.rent);
  const twin = twinMap().byPortal.get(Number(pm));
  assert.deepEqual([twin?.groupId, twin?.part, twin?.cover.revenue], [rented, 'rent', true]);
  const got = prepaidLedger().got;
  assert.deepEqual(got.map((g) => g.ids), [[first, booking], [rented]], 'бронь прислали дважды — деньги одни');
  assert.equal(Math.round(got[1].left), FX.right.next.rent);
  assert.equal(dayOf('2026-12-26').prepaid, FX.right.next.rent);
  // На счёт рублями — ровно то, что перевели: 48 830 ₽ записала бухгалтер, остальное — из строки отчёта
  const rub = accountRows('2026-12-26', '2026-12-26', NOW).filter((r) => r.cur === 'RUB' && !String(r.id).includes('RUB27000'));
  assert.deepEqual([rub.length, Math.round(rub.reduce((sum, r) => sum + r.amount, 0)), new Set(rub.map((r) => r.account)).size], [2, 108140, 1]);
  // Другая сумма или другая машина — другие деньги
  for (const x of [{ ...FX.accountant, amount: 40000, thb: 16400 }, { ...FX.accountant, plate: '9801' }]) {
    run('DELETE FROM cash_moves');
    const other = desk(x);
    fresh();
    assert.equal(twinMap().byPortal.get(Number(other)), undefined, `${x.amount} ${x.plate}`);
  }
});

test('номер второй машины заказа код берёт из её брони, без вопроса', () => {
  const [, , rented] = order();
  assert.equal(orderPlates(rented), true);
  assert.deepEqual(dataOf(rented).fields.blocks.map((b) => b.plate), ['1193']);
  assert.equal(orderPlates(rented), false, 'второй раз делать нечего');
  // Бронь другого клиента на те же дни — не подсказка
  const [, , again] = order();
  run("UPDATE vehicle_events SET client_phone = '+66 80 000 0077'");
  fresh();
  assert.equal(orderPlates(again), false);
});

test('бронь, записанная выдачей: выручка одна сразу; Аналитик возвращает бронь сам, второй раз — ничего', async () => {
  const [, booking, rented] = order();
  spoil(booking);
  assert.equal(get(booking).kind, 'issue');
  assert.equal(dayOf('2026-12-26').revenue, FX.right.rent, 'расчёт не ждёт исправления записи');
  assert.equal(await foldSameRents(an.proposeNow, NOW), 1);
  assert.equal(get(booking).kind, 'booking');
  assert.equal(dataOf(booking).analystAdd, undefined, 'чужой отчёт отклеен');
  assert.equal(get(rented).kind, 'issue');
  assert.equal(await foldSameRents(an.proposeNow, NOW), 0);
  const act = db.raw.prepare("SELECT * FROM analyst_actions WHERE rule = 'same_rent'").all();
  assert.equal(act.length, 1);
  await an.undoAction(act[0].id, boss);
  assert.equal(get(booking).kind, 'issue', '«Отменить» возвращает как было');
});

test('ночная проверка сама убирает повтор из записи', async () => {
  const [, booking] = order();
  spoil(booking);
  await nightPass(NOW);
  assert.equal(get(booking).kind, 'booking');
});

test('ответ «это выдача» не делает из брони вторую выдачу, если «Rented» уже есть', () => {
  const [, booking, rented] = order();
  const row = get(booking);
  assert.equal(secondIssue(row)?.id, rented);
  assert.equal(obsDecide({ kind: 'obs', data: asIssue(booking) }, 'fix', { email: 'ai:analyst' }), null);
  assert.equal(get(booking).kind, 'booking');
  // Выдачи ещё нет — ответ «это выдача» записываем как обычно
  run('DELETE FROM wa_messages WHERE id = ?', rented);
  fresh();
  assert.equal(secondIssue(row), null);
  obsDecide({ kind: 'obs', data: asIssue(booking) }, 'fix', { email: 'ai:analyst' });
  assert.equal(get(booking).kind, 'issue');
});

/** Вопрос «бронь или выдача?» в группе и ответ на него */
const askKind = async (id, text, replyId) => {
  sent.length = 0;
  const h = Number(run(`INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state) VALUES (?, ?, 'obs_fix', 'obs', ?, ?, 70, 'open')`,
    new Date(NOW).toISOString(), `obs:${id}:t`, `msg:${id}`, JSON.stringify(asIssue(id))).lastInsertRowid);
  await askHypNow(h, NOW);
  assert.equal(sent.length, 1, 'вопрос ушёл');
  journal.storeMessage({ id: replyId, source: 'live', ts: new Date(NOW + 5 * 60e3).toISOString(), author: '66800000031', authorName: 'Test Manager', text, mediaCount: 0, quotedId: sent[0].id });
  fresh();
  await scanQuestions(NOW + 6 * 60e3);
  return db.raw.prepare('SELECT state FROM analyst_hypotheses WHERE id = ?').get(h).state;
};

test('на вопрос о брони ответили отчётом «Rented» — это выдача, к брони её не приклеиваем', async () => {
  const [, booking, rented] = order();
  run('DELETE FROM wa_messages WHERE id = ?', rented);
  fresh();
  assert.equal(await askKind(booking, FX.rented.text, 'TC_ANS'), 'gone');
  assert.equal(get(booking).kind, 'booking');
  assert.equal(dataOf(booking).analystAdd, undefined);
  assert.equal(sent.filter((x) => /#276/.test(x.text)).length, 1, 'об этом отчёте больше не спрашиваем');
});

test('ответ «1. Veloz #276 2. Staria #1193» — номера машин, а не вариант 1', async () => {
  const [, booking, rented] = order();
  run('DELETE FROM wa_messages WHERE id = ?', rented);
  fresh();
  await askKind(booking, '1. Toyota Veloz #276\n2. Hyundai Staria #1193', 'TC_LIST');
  assert.equal(get(booking).kind, 'booking', 'бронь не стала выдачей');
});

test('исправленное человеком, другой клиент, другие дни и другая машина — не повтор', async () => {
  const [, booking] = order();
  spoil(booking);
  run('UPDATE wa_messages SET edited_by = ? WHERE id = ?', boss.email, booking);
  assert.equal((await sameRentProposals(NOW)).length, 0, 'человек решил сам');
  start();
  const rent = (id, head, plate, from, to, phone, ts = '2026-12-20T05:00Z') => say(id, ts, `${head}\nHonda ADV350 #${plate}\nFrom: ${from}\nTo: ${to}\nRent: 5,000 thb\nContact\n${phone}`);
  const a = rent('TC_1', 'Rented', '9801', '20.12.26', '25.12.26', '+66 80 000 0002');
  const pair = (id, ...x) => { rent(id, 'Booking', ...x); run("UPDATE wa_messages SET kind = 'issue' WHERE id = ?", id); return bookedAsRent([get(a), get(id)]).get(id); };
  assert.equal(pair('TC_2', '9801', '20.12.26', '25.12.26', '+66 80 000 0002'), a);
  assert.equal(pair('TC_3', '9801', '20.12.26', '25.12.26', '+66 80 000 0003'), undefined, 'другой клиент');
  assert.equal(pair('TC_4', '9801', '26.12.26', '30.12.26', '+66 80 000 0002'), undefined, 'следующая аренда того же клиента');
  // Комбо: клиент едет сначала на одной машине, потом на другой
  assert.equal(pair('TC_5', '9802', '20.12.26', '25.12.26', '+66 80 000 0002'), undefined, 'другая машина');
});

test('второй «Rented» с теми же деньгами — повтор; сумма другая — оставляем', async () => {
  start();
  const rent = (id, ts, sum) => say(id, ts, `Rented\nHonda ADV350 #9801\nFrom: 20.12.26\nTo: 25.12.26\nRent: ${sum} thb\nReceived: ${sum} thb in cash\nContact\n+66 80 000 0002`);
  rent('TC_A', '2026-12-20T05:00Z', '5,000');
  rent('TC_B2', '2026-12-20T11:00Z', '5,500');
  assert.equal(sameRent(get('TC_A'), get('TC_B2')), true, 'аренда одна');
  assert.equal(await foldSameRents(an.proposeNow, NOW), 0, 'но деньги другие — не решаем сами');
  // Те же деньги второй раз: журнал сам видит точный повтор; если не увидел — Аналитик
  rent('TC_C2', '2026-12-21T11:00Z', '5,000');
  run("UPDATE wa_messages SET status = 'ok', repeat_of = NULL WHERE id = 'TC_C2'");
  fresh();
  assert.equal(await foldSameRents(an.proposeNow, NOW), 1);
  assert.deepEqual([get('TC_C2').status, get('TC_C2').repeat_of], ['ignored', 'TC_A']);
  const act = db.raw.prepare("SELECT id FROM analyst_actions WHERE rule = 'same_rent' AND state = 'applied'").get();
  await an.undoAction(act.id, boss);
  assert.deepEqual([get('TC_C2').status, get('TC_C2').repeat_of], ['ok', null], '«Отменить» возвращает отчёт');
});

test('«1. Veloz #276 2. Staria #1193» — перечислили машины, а не выбрали вариант 1', () => {
  for (const t of ['1. Toyota Veloz #276\n2. Hyundai Staria #1193', '1) Veloz 2) Staria', '1 . Veloz\n2 . Staria']) assert.equal(isList(t), true, t);
  for (const t of ['1', '1.', '1. yes', '31.01 – 13.02', '2) dates 5-9 Jan', '2. Staria']) assert.equal(isList(t), false, t);
});

test('«(to collect)», «to recieve» — не имя сотрудника', () => {
  for (const t of ['Left amount: 5,000 thb in cash (to collect)', 'Booking received by transfer\nLeft: 5,000 thb (to colect)', 'Rest: 3,000 thb cash to receive', '5,000 thb cash to recieve on delivery']) assert.equal(receiverOf(t), null, t);
  assert.ok(receiverOf('Received: 5,000 thb in cash by @Tester'), 'имя сотрудника читается');
});

test('разовая правка 26 декабря: бронь — бронь, второй машине — номер, повторный запуск ничего не меняет', async () => {
  const [BOOKED, RENTED] = ['ACC92D424FDC63D83386040817E335CF', 'AC1AEF288B8591CE1234F7B6FDCE7B14'];
  order(['TC_F', BOOKED, RENTED]);
  desk(FX.accountant);
  spoil(BOOKED);
  // Отчёт о выдаче записан прежним чтением: одна машина и сумма второй
  const old = dataOf(RENTED);
  delete old.fields.blocks;
  old.fields.money = old.fields.money.filter((m) => m.order === 2 || m.key !== 'rent').map(({ order: _o, common: _c, ...m }) => m);
  journal.setRecord(RENTED, { kind: 'issue', status: 'ok', data: old, editedBy: null, editedAt: null });
  fresh();
  assert.equal(dayOf('2026-12-26').revenue > FX.right.rent, true, 'сначала неверно');
  await twoCarsOrder660();
  assert.equal(get(BOOKED).kind, 'booking');
  assert.deepEqual(dataOf(RENTED).fields.blocks.map((b) => b.plate), ['1193']);
  assert.deepEqual(dayOf('2026-12-26'), { revenue: FX.right.rent, prepaid: FX.right.next.rent });
  assert.match(db.getSetting('fix:two-cars-660'), /^done/);
  const before = [get(BOOKED).data, get(RENTED).data];
  run("DELETE FROM settings WHERE key = 'fix:two-cars-660'");
  await twoCarsOrder660();
  assert.deepEqual([get(BOOKED).data, get(RENTED).data], before);
});
