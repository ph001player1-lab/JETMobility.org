// История кассы Автопроката (решение владельца 30.12): строки — справка для Аналитика, «Финансы» от них не меняются;
// деньги и расход без машины Аналитик узнаёт по той же сумме в тот же день; в вопросе видно, что было в кассе.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const push = await import('../src/push.js');
const { addStatusEvent, addPastRent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const recon = await import('../src/rentRecon.js');
const an = await import('../src/analyst.js');
const { factsOf, ruleReason, optionsOf } = await import('../src/analystReason.js');
const { importCashbook, cashbookMeta, cashbookRows, fixCashIncome, setCashVehicle } = await import('../src/cashbook.js');
const { cashHistoryMeta, cashHistoryOf, cashHistoryDays, sameSum, saveCashHistory } = await import('../src/cashHistory.js');
const { cashHistory778, batteryVehicle817 } = await import('../src/oneOffFixes.js');
const { writeXlsx } = await import('../src/xlsxWrite.js');

const admin = { email: 'admin@test.dev', name: 'Test Admin', role: 'admin' };
const at = (day, hm = '10:00') => Date.parse(`${day}T${hm}:00+07:00`);
const iso = (ms) => new Date(ms).toISOString();
const NOW = at('2026-12-10', '12:00');
const file = path.join(process.env.DATA_DIR, 'sealed.txt');
const FIELDS = ['ts', 'booking', 'client', 'purpose', 'account', 'vehicle', 'plate', 'income', 'expense', 'description'];
const row = (day, purpose, plate, income, expense, description = '', client = 'Test Client') => ({ ts: iso(at(day, '15:00')), booking: '900', client, purpose, account: 'Cash', vehicle: `TEST (${plate})`, plate, income, expense, description });
const seal = (rows) => {
  const text = zlib.gzipSync(JSON.stringify({ fields: FIELDS, rows: rows.map((r) => FIELDS.map((k) => r[k])) })).toString('base64');
  const pub = Buffer.from(push.vapidKeys().pub, 'base64url');
  const e = crypto.createECDH('prime256v1');
  e.generateKeys();
  const eph = e.getPublicKey();
  const key = Buffer.from(crypto.hkdfSync('sha256', e.computeSecret(pub), Buffer.concat([eph, pub]), 'kokon one-off sealed', 32));
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(text), c.final()]);
  return Buffer.concat([eph, iv, c.getAuthTag(), ct]).toString('base64url');
};
const xlsx = (rows) => writeXlsx([{ name: 'Касса', cols: ['н/д', 'Дата', 'Клиент', 'Назначение платежа', 'Счет', 'Автомобиль', 'Приход', 'Расход', 'Описание', 'Статус утверждения'].map((title) => ({ title, width: 12, type: 'text' })),
  rows: rows.map(([day, purpose, plate, income, expense]) => ['901', `${day} 15:00`, 'Test', purpose, 'Cash', `TEST (${plate})`, String(income), String(expense), '', '']) }]);

const HISTORY = [
  row('2025-03-06', 'Оплата за аренду', '8301', 2750, 0),
  row('2026-12-04', 'Оплата за аренду', '8301', 2750, 0, 'call +66 80 000 0001'),
  row('2026-12-05', 'Оплата за аренду', '8302', 3000, 0),
  row('2026-12-06', 'Fuel', '8303', 0, 437, 'fuel'),
  row('2026-12-06', 'TAXI', '8302', 0, 437),
  row('2026-12-07', 'Workshop expences', '8303', 0, 1500, 'oil'),
  row('2026-12-07', 'Предоплата за заявку/бронь', '8301', 4150, 0),
  row('2026-12-07', 'Предоплата за заявку/бронь', '8301', 4160, 0),
  row('2026-12-08', 'Оплата за аренду', '8304', 5250, 0)
];

test('чужой сервер файл не откроет; свой записывает все строки один раз и мимо расчётов', async () => {
  fs.writeFileSync(file, 'AAAA');
  await cashHistory778(file);
  assert.equal(cashHistoryMeta(), null);
  assert.deepEqual(cashHistoryDays('2025-01-01', '2026-12-31'), [], 'пока не загружена — пусто');
  fs.writeFileSync(file, seal(HISTORY));
  await cashHistory778(file);
  await cashHistory778(file);
  db.setSetting('fix:cash-history-778', '');
  await cashHistory778(file);
  assert.equal(cashHistoryMeta().rows, HISTORY.length, 'повтор не задваивает');
  assert.equal(cashHistoryMeta().from.slice(0, 10), '2025-03-06');
  assert.equal(cashbookMeta(), null, '«Финансы» считают без неё');
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM fin_cashbook').get().n, 0);
});

test('касса одной машины — за нужные дни, по дням Бангкока', () => {
  assert.deepEqual(cashHistoryOf('8301', '2026-12-04', '2026-12-04').map((r) => [r.day, r.income]), [['2026-12-04', 2750]]);
  assert.deepEqual(cashHistoryOf('8301', '2026-12-05', '2026-12-06'), []);
  assert.deepEqual(cashHistoryOf('', '2025-01-01', '2026-12-31'), []);
});

test('та же сумма: одна машина — улика, две — нет; день и сторона важны', () => {
  const rows = cashHistoryDays('2026-12-01', '2026-12-10');
  assert.deepEqual([...sameSum(rows, { thb: 2750, day: '2026-12-05', side: 'income' }).keys], ['8301']);
  assert.equal(sameSum(rows, { thb: 2750, day: '2026-12-07', side: 'income' }).only, false);
  assert.equal(sameSum(rows, { thb: 437, day: '2026-12-06', side: 'expense' }).only, false, 'бензин одной и такси другой');
  assert.equal(sameSum(rows, { thb: 437, day: '2026-12-06', side: 'expense', fits: (r) => r.purpose === 'Fuel' }).only, true);
  assert.equal(sameSum(rows, { thb: 3000, day: '2026-12-05', side: 'income' }).round, true);
  assert.equal(sameSum(rows, { thb: 2750, day: '2026-12-05', side: 'income' }).round, false);
});

test('Аналитик: деньги и расход без машины — по кассе; круглая сумма — только со второй уликой, вопросов не прибавляет', async () => {
  db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: 33 } }));
  db.setSetting('analyst.dry', '0');
  db.raw.prepare('UPDATE access_roles SET perms = ? WHERE id = ?').run(JSON.stringify({ links: 'none', status: 'none', fields: 'none', questions: 'none', money: 'on' }), 'ai_analyst');
  const cars = {};
  for (const [plate, model] of [['8301', 'Zoomer'], ['8302', 'Scoopy'], ['8303', 'Click']]) {
    cars[plate] = { ...saveVehicle({ plate, type: 'scooter', brand: 'Honda', model, clientModel: `Honda ${model}` }, 'boss@test'), status: 'Free' };
  }
  for (const [plate, client] of [['8301', 'Test Ivanova'], ['8302', 'Test Petrov']]) {
    addStatusEvent(cars[plate], { kind: 'rent', to: '2026-12-09', clientName: client }, admin, at('2026-12-04', '09:00'));
    addStatusEvent(cars[plate], { kind: 'free' }, admin, at('2026-12-09'));
  }
  invalidateFleet(); invalidateStatuses();
  const move = (day, thb) => Number(db.raw.prepare(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, note, by_email, by_name)
    VALUES (?, 'in', 'issue', 'rent', ?, 'THB', ?, 'cash', 'cash', 'man@test', 'Test Manager')`).run(iso(at(day, '15:10')), thb, thb).lastInsertRowid);
  const spend = (day, thb, category) => Number(db.raw.prepare(`INSERT INTO expenses (date, amount, currency, thb, category, method, note, by_email, by_name, created_at)
    VALUES (?, ?, 'THB', ?, ?, 'cash', 'paid', 'man@test', 'Test Manager', ?)`).run(day, thb, thb, category, iso(at(day))).lastInsertRowid);
  const own = move('2026-12-04', 2750);
  const even = move('2026-12-05', 3000);
  const fuel = spend('2026-12-06', 437, 'fuel');
  const oil = spend('2026-12-07', 1500, 'repair');
  recon.invalidateRentRecon();
  await an.scanAnalyst(NOW);
  const act = (key) => db.raw.prepare('SELECT rule, data FROM analyst_actions WHERE key = ?').get(key);
  assert.equal(act(`pay:m${own}`)?.rule, 'pay_cash');
  assert.equal(JSON.parse(act(`pay:m${own}`).data).rental.plate, '8301');
  assert.equal(act(`pay:m${even}`), undefined, 'круглая сумма могла совпасть');
  const asked = (key) => db.raw.prepare('SELECT * FROM analyst_hypotheses WHERE key = ?').get(key);
  assert.equal(asked(`pay:m${even}`), undefined, 'и ради неё одной не спрашивает');
  assert.equal(act(`exp:${fuel}`)?.rule, 'exp_cash');
  assert.equal(db.raw.prepare('SELECT plate FROM expenses WHERE id = ?').get(fuel).plate, '8303');
  assert.equal(act(`exp:${oil}`), undefined);
  assert.equal(asked(`exp:${oil}`), undefined);
  // Появилась вторая улика (машина в тот день была в ремонте) — относит сам
  db.raw.prepare(`INSERT INTO service_jobs (vehicle_id, plate, kind, title, stage, stage_at, created_at, created_by_email, created_by_name, updated_at)
    VALUES (?, '8303', 'repair', 'Test repair', 'work', ?, ?, 'mech@test', 'Test Mechanic', ?)`).run(cars['8303'].id, ...Array(3).fill(iso(at('2026-12-06'))));
  // и по деньгам, о которых уже спрашивали: ответ нашёлся — вопрос закрыт
  const open = db.raw.prepare('INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence) VALUES (?, ?, ?, ?, ?, ?, 80)');
  open.run(iso(NOW), `exp:${oil}`, 'exp_service', 'expense', `exp:${oil}`, JSON.stringify({ expense: { id: oil, date: '2026-12-07', thb: 1500, category: 'repair' }, cars: [] }));
  await an.scanAnalyst(NOW);
  assert.equal(act(`exp:${oil}`)?.rule, 'exp_cash');
  assert.equal(db.raw.prepare('SELECT plate FROM expenses WHERE id = ?').get(oil).plate, '8303');
  assert.notEqual(asked(`exp:${oil}`).state, 'open');
});

test('предоплата за новую бронь — не за прошлую аренду той же машины; оплаченной аренде те же деньги второй раз не нужны', async () => {
  const report = (id, thb, from, to) => db.raw.prepare(`INSERT INTO wa_messages (id, source, ts, author, author_name, kind, text, status, data)
    VALUES (?, 'test', ?, 'a@test', 'Test Manager', 'booking', ?, 'ok', ?)`).run(id, iso(at('2026-12-07', '14:00')), `Booking\nBooking received: ${thb} thb`,
    JSON.stringify({ plates: [], fields: { from, to, money: [{ key: 'booking_received', label: 'booking received', amounts: [{ amount: thb, currency: 'THB' }], text: `Booking received: ${thb} thb` }] } }));
  report('NEWBOOK', 4150, '2026-12-10', '2026-12-20');
  report('SAMERENT', 4160, '2026-12-04', '2026-12-09');
  // Об этой предоплате уже спрашивали, и вариантом была прошлая аренда — вопрос закрывается сам
  const old = { key: 'd1', plate: '8301', fromDay: '2026-12-04', toDay: '2026-12-09', pct: 78 };
  db.raw.prepare("INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence) VALUES (?, 'pay:gNEWBOOK', 'pay_amount', 'pay', 'pay:gNEWBOOK', ?, 80)")
    .run(iso(NOW), JSON.stringify({ pay: { key: 'gNEWBOOK', day: '2026-12-07', thb: 4150, kind: 'booking' }, rentals: [old], best: 'd1' }));
  // Аренда на 5 250 ฿ уже оплачена, и пришла ещё одна запись на ту же сумму без машины
  const paid = saveVehicle({ plate: '8304', type: 'scooter', brand: 'Honda', model: 'Wave', clientModel: 'Honda Wave' }, 'boss@test');
  addPastRent(paid, { from: '2026-12-07', to: '2026-12-08', price: 5250, reason: '', clientName: 'Test Sidorov' }, admin, NOW);
  const move = (plate, id) => Number(db.raw.prepare(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, note, vehicle_id, plate, by_email, by_name)
    VALUES (?, 'in', 'issue', 'rent', 5250, 'THB', 5250, 'cash', 'cash', ?, ?, 'man@test', 'Test Manager')`).run(iso(at('2026-12-08', '15:10')), id, plate).lastInsertRowid);
  move('8304', paid.id);
  const again = move(null, null);
  invalidateFleet(); invalidateStatuses(); recon.invalidateRentRecon();
  await an.scanAnalyst(NOW);
  const act = (key) => db.raw.prepare('SELECT rule, data FROM analyst_actions WHERE key = ?').get(key);
  assert.equal(act('pay:gNEWBOOK'), undefined);
  assert.notEqual(db.raw.prepare("SELECT state FROM analyst_hypotheses WHERE key = 'pay:gNEWBOOK'").get().state, 'open');
  assert.equal(act('pay:gSAMERENT')?.rule, 'pay_cash');
  const row = (await recon.rentRecon('2026-12', NOW)).rows.find((x) => x.plate === '8304');
  assert.deepEqual([row.expected.thb, row.received], [5250, 5250]);
  assert.equal(act(`pay:m${again}`), undefined);
});

test('факты вопроса: строки кассы этой машины и та же сумма у других; телефон скрыт', async () => {
  const facts = await factsOf({ kind: 'expense', data: { expense: { id: 1, date: '2026-12-05', thb: 2750, category: 'other', text: '' }, cars: [] } });
  const book = facts.filter((f) => f.src === 'book');
  assert.deepEqual(book.map((f) => [f.plate, f.income, f.same]), [['8301', 2750, true]]);
  assert.match(book[0].text, /\[phone\]/);
  const pre = await factsOf({ kind: 'cash', data: { plate: '8302', amount: 3000, currency: 'THB', dir: 'in', day: '2026-12-06' } });
  assert.ok(pre.some((f) => f.src === 'book' && f.same && f.at === '2026-12-05'), 'предоплата нашлась в кассе');
  const own = await factsOf({ kind: 'money', data: { rental: { plate: '8303', fromDay: '2026-12-05', toDay: '2026-12-07' } } });
  assert.deepEqual(own.filter((f) => f.src === 'book').map((f) => f.expense).sort((a, b) => a - b), [437, 1500]);
});

test('новая выгрузка: всё — в историю, а период расчётов по кассе не сдвигается', async () => {
  importCashbook(await xlsx([['30.11.2026', 'Оплата за аренду', '8301', 1000, 0], ['02.12.2026', 'Fuel', '8301', 0, 100], ['20.12.2026', 'Fuel', '8301', 0, 900]]), 'test');
  assert.equal(cashbookMeta().coveredTo.slice(0, 10), '2026-12-02', 'расчёт — по 2 декабря');
  const was = cashbookMeta();
  const r = importCashbook(await xlsx([['10.03.2025', 'Оплата за аренду', '8301', 5000, 0], ['30.11.2026', 'Оплата за аренду', '8301', 1000, 0], ['25.12.2026', 'Fuel', '8301', 0, 700]]), 'test');
  assert.equal(r.all, 3);
  assert.deepEqual([cashbookMeta().coveredFrom, cashbookMeta().coveredTo], [was.coveredFrom, was.coveredTo]);
  assert.equal(cashbookRows('2026-12-03T00:00:00.000Z', '2027-01-01T00:00:00.000Z').length, 0, 'декабрь считают портал и группа');
  assert.deepEqual(cashHistoryOf('8301', '2026-12-20', '2026-12-31').map((x) => x.expense), [700], 'за тот же период строки заменились');
  const late = importCashbook(await xlsx([['05.01.2027', 'Fuel', '8301', 0, 50]]), 'test');
  assert.equal(late.rows, 0);
  assert.equal(cashHistoryOf('8301', '2027-01-05', '2027-01-05').length, 1);
});

test('поправленная опечатка исправлена и в истории', async () => {
  const x = { ts: iso(at('2026-08-03', '15:00')), booking: '901', plate: '8301', was: 98000, now: 9800 };
  fixCashIncome(x);
  importCashbook(await xlsx([['03.08.2026', 'Оплата за аренду', '8301', 98000, 0]]), 'test');
  assert.deepEqual(cashHistoryOf('8301', '2026-08-03', '2026-08-03').map((r) => r.income), [9800]);
  assert.equal(saveCashHistory([], 'test'), null);
});

test('расход без машины записан на свою машину: сумма та же, новая выгрузка его не теряет', async () => {
  const file = async () => importCashbook(await xlsx([['01.12.2026', 'Workshop expences', '', 0, 1450], ['01.12.2026', 'Workshop expences', '', 0, 1460], ['01.12.2026', 'Workshop expences', '8302', 0, 1450]]), 'test');
  const day = () => cashbookRows(iso(at('2026-12-01', '00:00')), iso(at('2026-12-02', '00:00'))).map((r) => [r.expense, r.plate]).sort((a, b) => a[0] - b[0] || String(a[1]).localeCompare(String(b[1])));
  await file();
  const x = { ts: iso(at('2026-12-01', '15:00')), purpose: 'Workshop expences', description: null, expense: 1450, plate: '8303', vehicle: 'TEST (8303)' };
  assert.equal(setCashVehicle(x), 2, 'в кассе и в истории');
  assert.equal(setCashVehicle(x), 0, 'повтор ничего не меняет');
  const want = [[1450, '8302'], [1450, '8303'], [1460, null]];
  assert.deepEqual(day(), want, 'чужая строка и другая сумма не тронуты');
  assert.deepEqual(cashHistoryOf('8303', '2026-12-01', '2026-12-01').map((r) => r.expense), [1450]);
  await file();
  assert.deepEqual(day(), want);
  assert.deepEqual(cashHistoryOf('8303', '2026-12-01', '2026-12-01').map((r) => r.expense), [1450]);
});

test('аккумулятор 21.09.2026 – на Ford Ranger 6109, один раз', () => {
  for (const t of ['fin_cashbook', 'cash_history']) db.raw.prepare(`INSERT INTO ${t} (ts, purpose, account, income, expense, description) VALUES ('2026-09-21T11:52:00.000Z', 'Workshop expences', 'Office', 0, 7300, 'battery')`).run();
  assert.equal(batteryVehicle817(), 2);
  assert.equal(batteryVehicle817(), 0);
  assert.deepEqual(cashbookRows('2026-09-21T00:00:00.000Z', '2026-09-22T00:00:00.000Z').map((r) => [r.plate, r.expense]), [['6109', 7300]]);
});

test('карточка вопроса: сумма в кассе у этой машины — «почему», у другой — «против»', async () => {
  saveCashHistory(HISTORY, 'test');
  const ask = async (plate) => {
    const h = { kind: 'pay', confidence: 80, data: { pay: { key: 'm1', day: '2026-12-04', thb: 2750, note: '' }, best: 'd1', rentals: [{ key: 'd1', plate, model: 'Honda', fromDay: '2026-12-03', toDay: '2026-12-09', pct: 78, why: ['gap'] }] } };
    const facts = await factsOf(h);
    const r = ruleReason(h, facts, optionsOf(h));
    const id = facts.find((f) => f.k === 'cash' && f.same).id;
    return [r.why.some((x) => x.fact === id), r.against.some((x) => x.fact === id)];
  };
  assert.deepEqual(await ask('8301'), [true, false]);
  assert.deepEqual(await ask('8302'), [false, true]);
});
