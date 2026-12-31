// Отчёт инвесторов (решение владельца 29.12): сверенные месяцы — из таблицы, дальше — сами; Excel для владельца и
// отдельный файл инвестору без лишнего; долг за прошлое виден, но в баланс не входит; Google-таблица. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

const dir = tempDataDir();

/* Свой «Google» на этой машине: запоминает вкладки и запросы, отвечает как Sheets API */
const google = { tabs: [{ properties: { sheetId: 7, title: 'Моя вкладка', index: 0 } }], locale: 'ru_RU', calls: [], fail: 0, files: {} };
const server = http.createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (req.url === '/token') return send(200, { access_token: 't', expires_in: 3600 });
  if (google.fail) return send(google.fail, { error: { message: 'no' } });
  // Отдельные файлы инвесторов (google.files[id]) — со своими вкладками; остальные адреса — общая таблица
  const own = google.files[/\/sheets\/([\w-]+)/.exec(req.url)?.[1]];
  if (own?.fail) return send(own.fail, { error: { message: 'no' } });
  if (req.url.includes('/values:batchGet')) {
    // Прочитать обратно: сломанная формула — «#REF!», остальные посчитаны верно, кроме тех, что испортил сам тест (google.wrong)
    const f = own || google;
    const names = new URL(req.url, 'http://x').searchParams.getAll('ranges').map((x) => x.slice(1, -1).replace(/''/g, "'"));
    const file = Object.keys(google.files).find((k) => google.files[k] === own);
    const sheets = await google.book(file && Number(Object.entries(book.investorSheets()).find(([, x]) => x.link?.includes(file))[0]));
    return send(200, { valueRanges: names.map((n) => ({ values: sheets.find((s) => s.name === n).grid.map((r, i) => (r || []).map((c, k) => {
      const at = `${n}!${i}:${k}`;
      const typed = f.cells?.get(at);
      if (typed?.numberValue !== undefined) return typed.numberValue;
      return typed?.broken ? '#REF!' : f.wrong?.[at] ?? cellValue(c && typeof c === 'object' ? c : { v: c }) ?? '';
    })) })) });
  }
  if (req.method === 'GET') return send(200, { properties: { locale: google.locale }, sheets: (own || google).tabs });
  const { requests } = JSON.parse(raw);
  (own || google).calls.push(requests);
  const replies = requests.map((r) => {
    const f = own || google;
    if (r.addSheet) { const p = { sheetId: 100 + f.tabs.length, title: r.addSheet.properties.title }; f.tabs.push({ properties: p }); return { addSheet: { properties: p } }; }
    const tab = (key, v) => f.tabs.find((t) => t.properties[key] === v)?.properties;
    if (r.updateSheetProperties) Object.assign(tab('sheetId', r.updateSheetProperties.properties.sheetId), { cols: r.updateSheetProperties.properties.gridProperties.columnCount });
    if (r.updateCells?.start) {
      const { sheetId, rowIndex, columnIndex } = r.updateCells.start;
      f.cells ||= new Map();
      r.updateCells.rows.forEach((row, i) => row.values.forEach((c, k) => {
        // Как настоящий Google: ссылка на столбец, которого в том листе сейчас нет, ломается навсегда
        const broken = [...(c.userEnteredValue?.formulaValue || '').matchAll(/'((?:[^']|'')+)'!\$?[A-Z]+\$?\d+(?::\$?([A-Z]+)\$?\d+)?/g)]
          .some(([, name, last]) => last && [...last].reduce((n, x) => n * 26 + x.charCodeAt(0) - 64, 0) > (tab('title', name.replace(/''/g, "'"))?.cols ?? 26));
        f.cells.set(`${tab('sheetId', sheetId).title}!${rowIndex + i}:${columnIndex + k}`, { ...c.userEnteredValue, broken });
      }));
    }
    if (r.deleteSheet) f.tabs = f.tabs.filter((t) => t.properties.sheetId !== r.deleteSheet.sheetId);
    return {};
  });
  return send(200, { replies });
});
await new Promise((ok) => { server.listen(0, '127.0.0.1', ok); });
server.unref();
const base = `http://127.0.0.1:${server.address().port}`;
const saFile = path.join(dir || process.env.DATA_DIR, 'sa.json');
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
fs.writeFileSync(saFile, JSON.stringify({ client_email: 'robot@test.dev', private_key: privateKey }));
Object.assign(process.env, { GOOGLE_SA_FILE: saFile, GOOGLE_TOKEN_URL: `${base}/token`, GOOGLE_SHEETS_BASE: `${base}/sheets` });

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { saveStaff, staffById } = await import('../src/access.js');
const { saveVehicle, listVehicles } = await import('../src/fleetStore.js');
const { saveLedger, moneyEvents, reportStart, ledgerInfo } = await import('../src/investorLedger.js');
const { payerOf, costCat, depositBack, rentFromDeposit, knownSince } = await import('../src/vehicleMoney.js');
const { swapMoves } = await import('../src/swapShares.js');
const inv = await import('../src/investor.js');
const book = await import('../src/investorBook.js');
const { cellValue } = await import('../src/xlsxBook.js');
/** Та же книга, что сервер записывает в таблицу (id — чья; без него — общая) */
google.book = (id = null) => book.bookSheets({ from: reportStart(), to: inv.lastDay(new Date().toISOString().slice(0, 7)), id }, Date.now());
const { readSheets } = await import('../src/xlsx.js');
const { writeBook } = await import('../src/xlsxBook.js');
const { unzip } = await import('../src/zip.js');
const { PURPOSE_GROUP } = await import('../src/cashbook.js');

const NOW = Date.parse('2026-12-20T05:00:00.000Z');
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const OWNER = { email: 'owner@test.dev', name: 'Владелец', role: 'owner' };
const person = (name, percent, since, debtFrom = null) => {
  const p = saveStaff({ name, roleId: 'investor', investorPercent: String(percent) }, 'test', { isAdminEmail: () => false });
  run('UPDATE access_staff SET investor_since = ?, investor_debt_from = ? WHERE id = ?', since, debtFrom, p.id);
  return staffById(p.id);
};
const car = (plate, model, color, investorId) => {
  saveVehicle({ plate, type: 'car', brand: 'Test', model, year: '2022', color }, 'admin@test');
  run('UPDATE fleet_vehicles SET investor_id = ? WHERE id = ?', investorId, listVehicles().find((x) => x.plate === plate).id);
};
const petr = person('Test Petr', 65, '2025-06-10', '2027-01-01');
const inna = person('Test Inna', 60, '2026-11');
car('8101', 'Cross', 'белый', petr.id); car('8102', 'Cross', 'синий', petr.id); car('8103', 'Sedan', 'красный', inna.id);

let n = 0;
const note = (ts, text) => { const id = `IR_${++n}`; run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status) VALUES (?, 'test', ?, 'Anna', 'Anna', ?, 'note', 'new')", id, ts, text); };
const issue = (plate, ts, thb, from, to) => {
  const id = `IR_${++n}`;
  const data = { plates: [{ plate, role: 'main' }], fields: { from, to, money: Object.entries({ rent: thb }).map(([key, thb]) => ({ key, label: key, amounts: [{ amount: thb, currency: 'THB' }], text: `${key}: ${thb} thb` })) } };
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'm@c.us', 'Tester', ?, 'issue', 'parsed', ?)", id, ts, `Issued #${plate}`, JSON.stringify(data));
  run("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, 'main')", id, plate);
};
// Отчёт с опечаткой в сверенном месяце: в расчёте — только сверенная строка
issue('8101', '2026-12-02T05:00:00.000Z', 98000, '2026-12-02', '2026-12-11');
note('2026-12-03T05:00:00.000Z', 'Expense: 700 THB fuel #8101');
// После последнего сверенного дня — как обычно
issue('8101', '2026-12-16T05:00:00.000Z', 5000, '2026-12-16', '2026-12-18');
issue('8103', '2026-12-05T05:00:00.000Z', 10000, '2026-12-05', '2026-12-08');

const ROWS = [
  { plate: '8101', day: '2025-06-12', type: 'rent', thb: 10000, from: '2025-06-12', to: '2025-06-20', note: 'клиент Test Client' },
  { plate: '8101', day: '2025-07-01', type: 'cost', cat: 'repair', thb: 3000, text: 'Замена шин', origin: 'own', was: 0 },
  { plate: '8101', day: '2025-07-02', type: 'loan', thb: 20000, text: 'Взнос за машину' },
  { plate: '8101', day: '2026-12-02', type: 'rent', thb: 9800, from: '2026-12-02', to: '2026-12-11', note: 'в отчёте 98 000 — лишний ноль', mark: 'fix', origin: 'acc', was: 98000 },
  { plate: '8102', day: '2026-01-10', type: 'rent', thb: 4000, from: '2026-01-10', to: '2026-01-12' },
  { plate: '8102', day: '2026-01-11', type: 'cost', cat: 'insurance', thb: 1000, text: 'Страховка', mark: 'split', note: 'поделено на две машины' }
];
const SKIPPED = [{ plate: '8101', day: '2025-08-01', cat: 'repair', thb: 700, text: 'Покраска двери', why: 'Повтор: уже есть в списке владельца' }];
saveLedger({ from: '2025-06-10', to: '2026-12-15', rows: ROWS, questions: ['Проверить страховку'], skipped: SKIPPED, by: 'тест' });

const FULL = { from: '2025-06-10', to: '2026-12-31' };
const text = (sheets) => JSON.stringify(sheets);
const flat = (sheet) => sheet.grid.map((r) => (r || []).map((c) => (c && typeof c === 'object' ? c.v : c)));
const account = (p) => inv.investorAccount(staffById(p.id), NOW);

test('Сверенные месяцы — из таблицы: опечатка отчёта в расчёт не попадает, наши расходы остаются, после — как обычно', () => {
  assert.equal(reportStart(), '2025-06-10');
  const e = moneyEvents('8101');
  assert.deepEqual(e.income.filter((r) => r.type === 'rent' && r.day >= '2026-12-01').map((r) => [r.day, r.thb, r.src === 'ledger']).sort(), [['2026-12-02', 9800, true], ['2026-12-16', 5000, false]]);
  assert.ok(e.costs.some((c) => c.cat === 'fuel' && c.payer === 'logistic'), 'топливо — наше и на месте');
  assert.ok(e.costs.some((c) => c.payer === 'capital' && c.thb === 20000), 'взнос — отдельно, не расход инвестора');
});

test('Плохая строка — не записываем ничего: прежний расчёт цел', () => {
  const before = text(ledgerInfo().questions);
  for (const bad of [{ type: 'other' }, { day: '2024-01-01' }, { thb: 0 }, { thb: NaN }, { plate: '' }, { type: 'cost', cat: 'wash' }, { origin: 'other' }, { was: NaN }]) {
    assert.throws(() => saveLedger({ from: '2025-06-10', to: '2026-12-15', rows: [...ROWS, { ...ROWS[0], ...bad }] }), /bad ledger/, text(bad));
  }
  assert.throws(() => saveLedger({ from: '2026-12-15', to: '2025-06-10', rows: ROWS }), /bad ledger/);
  for (const bad of [{ day: '2024-01-01' }, { thb: 0 }, { cat: 'wash' }, { plate: '' }]) assert.throws(() => saveLedger({ from: '2025-06-10', to: '2026-12-15', rows: ROWS, skipped: [{ ...SKIPPED[0], ...bad }] }), /bad ledger/, text(bad));
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM investor_ledger').get().n, ROWS.length);
  assert.equal(text(ledgerInfo().questions), before);
});

test('Мойка — наша; запчасть или ремонт, записанные «Мойкой», — инвестора', () => {
  assert.equal(payerOf('wash', 'car wash'), 'us');
  assert.equal(payerOf('wash', 'New battery'), 'investor');
});

test('Долг за время до даты «в балансе с…» виден, но в баланс компании не входит', async () => {
  const acc = account(petr);
  assert.equal(acc.debtFrom, '2027-01-01');
  // 6 500 − 3 000 + 2 600 − 1 000 + 6 370 + 3 250
  assert.equal(Math.round(acc.months.filter((m) => m.status !== 'compare').reduce((s, m) => s + m.amount, 0)), 14720);
  const res = { body: '', writeHead() {}, setHeader() {}, end(x) { this.body = String(x || ''); } };
  await inv.investorsSummary(OWNER, {}, res, new URL('http://x/?from=2000-01-01&to=2026-12-31'), NOW);
  const d = JSON.parse(res.body);
  assert.deepEqual([d.period.from, d.period.to, d.first], ['2025-06-10', '2026-12-31', '2025-06'], '«Всё время» — с первого сверенного дня');
  const p = d.investors.find((x) => x.id === petr.id);
  assert.equal(p.debtFrom, '2027-01-01');
  assert.equal(p.totals.amount, 14720);
  const other = d.investors.find((x) => x.id === inna.id);
  assert.equal(d.totals.debt, other.debt, 'в задолженность вошёл только тот, у кого расчёты уже в балансе');
  assert.equal(Math.round(d.totals.pastDebt), 6500, 'долг за закрытые месяцы; минус июля и плюс января перешли в декабрь');
  assert.equal(Math.round(p.expected + 6500), 14720, 'долг и ожидаемое вместе — весь расчёт');
});

test('Инвестор остался должен компании: долг — в дебиторке баланса, прибыль прошлых месяцев та же', async () => {
  const { computeBalance } = await import('../src/balance.js');
  const day = '2026-12-20';
  const share = () => [...inv.investorShareByDay('2025-06-01', '2026-12-31', NOW)];
  const before = await computeBalance(day, NOW);
  const was = share();
  // Расчёт за прошлое ещё не в балансе — и долг инвестора тоже
  run('UPDATE access_staff SET investor_opening = -50000 WHERE id = ?', petr.id);
  assert.equal((await computeBalance(day, NOW)).recv.investors, 0);
  run('UPDATE access_staff SET investor_in_balance = 1 WHERE id = ?', petr.id);
  assert.equal(account(staffById(petr.id)).debtFrom, null);
  const b = await computeBalance(day, NOW);
  // 50 000 − 14 720: что он заработал, включая текущий месяц, долг уже уменьшило
  assert.equal(b.recv.investors, 35280);
  assert.deepEqual(b.recv.investorList.map((x) => x.owes), [35280]);
  assert.equal(b.recv.total - before.recv.total, 35280);
  assert.equal(b.equity - before.equity, 35280);
  assert.equal(b.free, before.free, 'долг инвестора — ещё не деньги');
  assert.equal(b.liab.investors, before.liab.investors, 'наш долг другим инвесторам прежний');
  assert.ok(b.liab.investorList.every((x) => x.id !== petr.id));
  assert.deepEqual(share(), was, 'доля вычитается из прибыли с прежнего дня');
  // Остались должны мы — это пассив, как у всех
  run('UPDATE access_staff SET investor_opening = NULL WHERE id = ?', petr.id);
  const c = await computeBalance(day, NOW);
  assert.equal(c.recv.investors, 0);
  assert.equal(c.liab.investors - before.liab.investors, 6500);
  run('UPDATE access_staff SET investor_in_balance = NULL WHERE id = ?', petr.id);
});

test('Остаток до начала и прошлые выплаты: прежний долг инвестора гасится первыми месяцами, в файле видно, сколько осталось', async () => {
  const before = account(petr);
  run('UPDATE access_staff SET investor_opening = -2000 WHERE id = ?', petr.id);
  run("INSERT INTO investor_payouts (staff_id, amount, paid_on, method, created_at, found) VALUES (?, 1500, '2025-07-15', 'Наличными', '2025-07-15T00:00:00Z', 0)", petr.id);
  const acc = account(petr);
  assert.equal(acc.opening, -2000);
  assert.equal(Math.round(before.debt + before.expected - acc.debt - acc.expected), 3500, 'к выплате меньше на прежний долг и на выплату');
  // Расчёты с ним ещё не в балансе: за прошлое — только расчёт, долга из него не делаем
  const totals = async () => flat((await book.bookSheets(FULL, NOW)).find((s) => s.name === 'Итог')).find((r) => r[0] === 'Test Petr');
  assert.deepEqual((await totals()).slice(-5), [14720, -2000, 1500, 0, 0], '… к выплате, остаток на начало, выплачено, мы должны, должен нам');
  run('UPDATE access_staff SET investor_in_balance = 1 WHERE id = ?', petr.id);
  const row = await totals();
  assert.deepEqual(row.slice(-5), [14720, -2000, 1500, 11220, 0]);
  const own = await book.bookSheets({ ...FULL, id: petr.id }, NOW);
  assert.match(text(own.find((s) => s.name === 'Выплаты')), /Наличными/);
  // «Выплачено» раскрывается: в примечании — каждая выплата, по нажатию — ровно её строки; откуда запись — только нам
  run("INSERT INTO investor_payouts (staff_id, amount, paid_on, method, note, by_email, by_name, created_at, found) VALUES (?, 500, '2025-08-02', 'Переводом', 'Пометка для нас', 'test@test.dev', 'Test Boss', '2025-08-02T05:00:00Z', 0)", petr.id);
  run("INSERT INTO investor_payouts (staff_id, amount, paid_on, method, created_at, found) VALUES (?, 900, '2025-09-03', 'Наличными', '2025-09-03T05:00:00Z', 0)", inna.id);
  for (const id of [null, petr.id]) {
    const sheets = await book.bookSheets({ ...FULL, id }, NOW);
    const paid = opened(sheets).filter((x) => x.cell.to?.sheet === 'Выплаты');
    assert.deepEqual(paid.map((x) => [x.sheet.name, x.cell.v]), id ? [['Итог', -2000]] : [['Итог', 900], ['Итог', 2000], ['Итог', 2900], ['Test Inna', -900], ['Test Petr', -2000]]);
    for (const { cell, target } of paid) {
      const [, a, b] = /^A(\d+):[DF](\d+)$/.exec(cell.to.ref);
      assert.equal(flat({ grid: target.grid.slice(a - 1, b) }).reduce((s, r) => s + r[2], 0), Math.abs(cell.v));
    }
    assert.match(paid.find((x) => Math.abs(x.cell.v) === 2000).cell.note, /^15\.07\.2025 – 1.500 ฿ – Наличными\n02\.08\.2025 – 500 ฿ – Переводом/);
    const seen = text(sheets);
    if (id) assert.doesNotMatch(seen, /Пометка для нас|Test Boss|Записать выплату|Откуда запись/, 'инвестору — без наших пометок');
    else for (const re of [/Кнопка «Записать выплату» 02\.08\.2025 \(Test Boss\)/, /Список владельца, сверка 03\.09\.2025/]) assert.match(seen, re);
  }
  run("DELETE FROM investor_payouts WHERE amount IN (500, 900)");
  // Файл за один месяц: прежнего долга и кто кому должен в нём нет — выплата бывает за прошлые месяцы
  const month = await book.bookSheets({ from: '2026-12-01', to: '2026-12-31', id: petr.id }, NOW);
  assert.doesNotMatch(text(month), /Долг инвестора|должен компании|должна инвестору/);
  assert.match(text(month), /К выплате за период/);
  // Мы были должны инвестору — долг больше на эту сумму
  run('UPDATE access_staff SET investor_opening = 700 WHERE id = ?', petr.id);
  const plus = account(petr);
  assert.equal(Math.round(plus.debt + plus.expected - before.debt - before.expected), 700 - 1500);
  run('UPDATE access_staff SET investor_in_balance = NULL WHERE id = ?', petr.id);
  run('UPDATE access_staff SET investor_opening = NULL WHERE id = ?', petr.id);
  run('DELETE FROM investor_payouts WHERE staff_id = ?', petr.id);
});

test('Пересадка: аренда делится по дням, обратная возвращает дни, в последний день — ничего', () => {
  const pay = (thb, from, to) => ({ income: [{ type: 'rent', thb, from, to, day: from, id: 'p1' }], costs: [] });
  const none = { income: [], costs: [] };
  const go = (segments, key, events) => swapMoves(key, [{ id: 'c1', segments: segments.map(([k, from, to]) => ({ key: k, from, to })) }], (k) => events[k] || none).map((x) => [x.day, x.thb, x.days, x.all, x.other]);
  const ev = { a: pay(10000, '2026-12-01', '2026-12-10') };
  // Пересел 5-го: дни 5–10 — шесть из десяти — заработала вторая машина
  const two = [['a', '2026-12-01', '2026-12-04'], ['b', '2026-12-05', '2026-12-10']];
  assert.deepEqual(go(two, 'a', ev), [['2026-12-05', -6000, 6, 10, 'b']]);
  assert.deepEqual(go(two, 'b', ev), [['2026-12-05', 6000, 6, 10, 'a']]);
  // Вернулся 8-го: дни 8–10 снова у первой, в сумме ничего не потерялось
  const back = [['a', '2026-12-01', '2026-12-04'], ['b', '2026-12-05', '2026-12-07'], ['a', '2026-12-08', '2026-12-10']];
  assert.equal(go(back, 'a', ev).reduce((s, x) => s + x[1], 0), -3000);
  assert.equal(go(back, 'b', ev).reduce((s, x) => s + x[1], 0), 3000);
  assert.deepEqual(go([['a', '2026-12-01', '2026-12-09'], ['b', '2026-12-10', '2026-12-10']], 'b', ev), []);
  assert.deepEqual(go([['a', '2026-12-01', '2026-12-10']], 'a', ev), [], 'не пересаживался');
  // «Комбо»: у каждой машины свои даты и своя оплата — делить нечего
  assert.deepEqual(go(two, 'b', { a: pay(4000, '2026-12-01', '2026-12-04'), b: pay(6000, '2026-12-05', '2026-12-10') }), []);
});

test('«Vehicle buy/deposit» по номеру, за который брали залог, — возврат залога; покупка и взнос — отдельно', () => {
  const took = { ts: '2026-10-01T05:00:00.000Z', plate: '8101', purpose: 'Deposit received', income: 5000, expense: 0 };
  const row = (x) => ({ ts: '2026-10-20T05:00:00.000Z', plate: '8101', purpose: 'Vehicle buy/deposit', income: 0, expense: 5000, description: '', ...x });
  const rows = (r, list = [took]) => depositBack(r, [...list, r]);
  const kind = Object.keys(PURPOSE_GROUP).find((k) => PURPOSE_GROUP[k] === 'depositIn');
  took.purpose = kind;
  for (const description of ['', ' ', 'deposit', 'Return deposit', 'deposite refund', 'возврат залога', 'залог']) assert.equal(rows(row({ description })), true, description);
  for (const x of [{ description: 'loan payment' }, { description: 'last payment' }, { plate: '' }, { purpose: 'Repair' }, { ts: '2026-09-01T05:00:00.000Z' }, { ts: '2027-08-01T05:00:00.000Z' }]) assert.equal(rows(row(x)), false, text(x));
  assert.equal(rows(row({}), []), false, 'залога не брали — это покупка');
});

test('Аренда, оплаченная залогом: понимаем по-русски и по-английски, с опечатками; ремонт и мойка — не аренда', () => {
  for (const [line, thb] of [
    ['2 days: 1,680 thb (deducted from deposit)', 1680], ['Extra 1 day 840 baht dedacted from deposit', 840], ['Rent 2.500 thb from the depposit', 2500],
    ['Deposit 5,000 thb - 2 days 1,680 thb deducted, returned 3,320 thb', 1680], ['800 thb x 2 days = 1,600 thb withheld from deposit', 1600],
    ['Аренда 2 дня 1 600 бат удержали из залога', 1600], ['зачет аренды 3 дн 2400 бат из депозита', 2400],
    ['Scratch 500 thb deducted from deposit', 0], ['Washing 100 thb deducted from deposit', 0], ['Deposit returned 5,000 thb', 0], ['Rent 5,000 thb', 0], ['', 0]
  ]) assert.equal(rentFromDeposit(line), thb, line);
});

test('Книга владельца: все инвесторы, фильтр, взносы и сверка; суммы сходятся', async () => {
  const sheets = await book.bookSheets(FULL, NOW);
  const names = sheets.map((s) => s.name);
  for (const x of ['Итог', '2025', '2026', 'По месяцам', 'Все операции', 'Test Petr', 'Test Inna', 'Кредиты в кассе', 'Сверка']) assert.ok(names.includes(x), x);
  assert.equal(new Set(names.map((x) => x.toLowerCase())).size, names.length);
  const months = sheets.find((s) => s.name === 'По месяцам');
  assert.ok(months.filter.last >= months.filter.row && /SUBTOTAL\(109/.test(text(months.grid[2])));
  const rows = flat(months).slice(4);
  assert.ok(rows.every((r) => /^Test (Cross|Sedan)/.test(r[3]) && /810\d$/.test(r[3])), 'в каждой строке — марка, модель и номер');
  assert.ok(rows.some((r) => /белый 8101/.test(r[3])) && rows.some((r) => /синий 8102/.test(r[3])), 'две одинаковые модели — ещё и цвет');
  assert.equal(rows.filter((r) => r[0] === 'Test Petr').reduce((s, r) => s + r[12], 0), 14720);
  assert.match(text(sheets), /лишний ноль/);
  assert.match(text(sheets), /Взнос за машину/);
});

test('Файл инвестора: только его машины — ни других инвесторов, ни допов, ни взносов, ни клиентов, ни пометок', async () => {
  const sheets = await book.bookSheets({ ...FULL, id: petr.id }, NOW);
  const all = text(sheets);
  assert.match(all, /Отчёт инвестора: Test Petr/);
  assert.doesNotMatch(all, /Inna|8103|Test Client|лишний ноль|поделено|Сверка|Исправлено|Касса|Рабочая группа|Взнос|топлив|fuel|\+66|Проверить страховку/i);
  assert.match(all, /Замена шин/, 'за что заплатили — видно');
  const one = await book.bookSheets({ from: '2026-12-01', to: '2026-12-31', id: petr.id }, NOW);
  assert.ok(!one.some((s) => s.name === '2025'), 'за месяц — только этот месяц');
  assert.equal(flat(one.find((s) => s.name === 'По месяцам')).slice(4).reduce((s, r) => s + r[12], 0), 9620);
  const empty = await book.bookSheets({ from: '2025-09-01', to: '2025-09-30', id: petr.id }, NOW);
  assert.match(text(empty), /не было/);
});

/** Все ячейки с переходом или примечанием: { sheet, cell, target } */
const opened = (sheets) => {
  const by = new Map(sheets.map((s) => [s.name, s]));
  return sheets.flatMap((s) => s.grid.flatMap((r) => (r || []).filter((c) => c?.to || c?.note).map((cell) => ({ sheet: s, cell, target: cell.to && by.get(cell.to.sheet) }))));
};

test('Любая сумма раскрывается: переход открывает ровно те строки, из которых она сложилась', async () => {
  for (const id of [null, petr.id]) {
    const sheets = await book.bookSheets({ ...FULL, id }, NOW);
    let exact = 0;
    for (const { sheet, cell, target } of opened(sheets).filter((x) => x.cell.to)) {
      const [, a, b] = /^A(\d+)(?::[A-Z]+(\d+))?$/.exec(cell.to.ref);
      const where = `${sheet.name}: ${cell.v} → ${cell.to.sheet}!${cell.to.ref}`;
      assert.ok(target && Number(b || a) <= target.grid.length, where);
      if (typeof cell.v !== 'number' || !cell.to.exact || target.name === 'Выплаты') continue;
      // Где «Аренда» и «Расход» — по шапке над строками
      const [rent, cost] = ['Аренда', 'Расход'].map((h) => flat(target).slice(0, a - 1).findLast((r) => r[0] === 'Дата оплаты').indexOf(h));
      const rows = flat({ grid: target.grid.slice(a - 1, b) });
      assert.equal(Math.round(rows.reduce((s, r) => s + (r[rent] || 0) + (r[cost] || 0), 0) * 100) / 100, cell.v, where);
      exact += 1;
    }
    assert.ok(exact > 30, `раскрывается сумм: ${exact}`);
  }
});

test('Лист инвестора: сверху все машины вместе и остаток, ниже — каждая; в примечании — за что заплатили', async () => {
  run('UPDATE access_staff SET investor_opening = -2000, investor_in_balance = 1 WHERE id = ?', petr.id);
  const s = (await book.bookSheets(FULL, NOW)).find((x) => x.name === 'Test Petr');
  run('UPDATE access_staff SET investor_opening = NULL, investor_in_balance = NULL WHERE id = ?', petr.id);
  const rows = flat(s);
  const at = (t) => rows.findIndex((r) => r[0] === t);
  assert.ok(at('Все машины') < at('Все машины по месяцам') && at('Все машины по месяцам') < rows.findIndex((r, i) => /8102/.test(r[0]) && i > at('Все машины по месяцам')));
  assert.equal(rows[at('Компания должна инвестору')][8], 12720, '14 720 к выплате минус долг 2 000');
  assert.equal(rows[at('Долг инвестора до 10.06.2025')][8], -2000);
  assert.equal(rows[at('Всего')][8], 14720);
  const tyres = s.grid.flat().find((c) => c?.v === 3000 && /Замена шин/.test(c.note || ''));
  assert.match(tyres.note, /^01\.07\.2025 – 3.000 ฿ – Замена шин$/);
  assert.doesNotMatch(s.grid.flat().map((c) => c?.note || '').join('\n'), /Test Client|лишний ноль|поделено/, 'в примечаниях — ни клиентов, ни пометок');
});

test('«Итог» инвестору — столбиком: от аренды до того, кто кому должен, словами и без минуса', async () => {
  const total = async () => {
    const s = (await book.bookSheets({ ...FULL, id: petr.id }, NOW)).find((x) => x.name === 'Итог');
    const rows = s.grid.slice(4, s.grid.findIndex((r) => r?.[0]?.v === 'По годам') - 1);
    return { s, rows: rows.map((r) => [r[0].v, r[1].v]), cells: rows };
  };
  run('UPDATE access_staff SET investor_opening = -50000, investor_in_balance = 1 WHERE id = ?', petr.id);
  const { s, rows, cells } = await total();
  assert.deepEqual(rows.map((r) => r[0]), ['Аренда', 'Доля инвестора, 65 %', 'Расходы инвестора', 'К выплате', 'Долг инвестора до 10.06.2025', 'Инвестор должен компании']);
  const by = Object.fromEntries(rows);
  assert.equal(by['К выплате'], 14720);
  assert.equal(by['Инвестор должен компании'], 35280, 'долг — положительным числом');
  assert.equal(Math.round(by['Доля инвестора, 65 %'] + by['Расходы инвестора']), by['К выплате'], 'строки складываются');
  assert.match(cells[5][1].f, /^-\(SUM\(B\d+:B\d+\)\)$/);
  assert.doesNotMatch(text(s), /Осталось|Минус в/);
  assert.ok(s.grid.every((r) => (r || []).every((c) => (c?.v ?? c) !== 'Инвестор')), 'он один — колонки с его именем нет');
  // Долга до начала нет — должны мы
  run('UPDATE access_staff SET investor_opening = 1000 WHERE id = ?', petr.id);
  assert.deepEqual((await total()).rows.slice(-2), [['Долг компании до 10.06.2025', 1000], ['Компания должна инвестору', 15720]]);
  run('UPDATE access_staff SET investor_opening = NULL, investor_in_balance = NULL WHERE id = ?', petr.id);
});

test('Прошлые выплаты не внесены: «Мы должны» — с начала расчётов, ровно столько, сколько в портале', async () => {
  const JAN = Date.parse('2027-01-03T05:00:00.000Z'); // декабрь закрыт — весь долг уже в счёте
  issue('8103', '2026-11-10T05:00:00.000Z', 4000, '2026-11-10', '2026-11-12');
  issue('8103', '2026-10-05T05:00:00.000Z', 7000, '2026-10-05', '2026-10-09');
  run("INSERT INTO investor_payouts (staff_id, amount, paid_on, method, created_at, found) VALUES (?, 900, '2026-12-05', 'Наличными', '2026-12-05T05:00:00Z', 0)", inna.id);
  // Начали с первого числа и с середины месяца: аренда до начала — только в расчёте
  for (const [since, owes, where] of [['2026-11', 7500, 'По месяцам'], ['2026-11-15', 5100, 'Все операции']]) {
    run('UPDATE access_staff SET investor_since = ? WHERE id = ?', since, inna.id);
    assert.equal(inv.investorAccount(staffById(inna.id), JAN).balance, owes, since);
    const sheets = await book.bookSheets(FULL, NOW);
    const row = sheets.find((s) => s.name === 'Итог').grid.find((r) => r?.[0]?.v === 'Test Inna');
    const [ours, theirs] = row.slice(-2);
    assert.deepEqual([ours.v, theirs.v], [owes, 0], since);
    assert.ok(ours.f.startsWith(`MAX(0,ROUND(SUMIFS('${where}'!`) && ours.f.includes("-SUMIFS('Выплаты'!"), ours.f);
    const left = flat(sheets.find((s) => s.name === 'Test Inna')).find((r) => r[0] === 'Компания должна инвестору');
    assert.equal(left.at(-1), owes);
    const own = (await book.bookSheets({ ...FULL, id: inna.id }, NOW)).find((s) => s.name === 'Итог').grid.find((r) => r?.[0]?.v === 'Компания должна инвестору');
    assert.equal(own[1].v, owes);
    assert.match(own[2].v, /^расчёты – с \d\d\.11\.2026$/);
  }
  run("UPDATE access_staff SET investor_since = '2026-11' WHERE id = ?", inna.id);
  run('DELETE FROM investor_payouts WHERE staff_id = ?', inna.id);
  run("DELETE FROM wa_messages WHERE ts IN ('2026-11-10T05:00:00.000Z', '2026-10-05T05:00:00.000Z')");
});

test('Остаток на начало: отчёт везде с первого дня расчёта, раньше — только этот остаток, второй раз не считается', async () => {
  const JAN = Date.parse('2027-01-03T05:00:00.000Z');
  issue('8103', '2026-11-10T05:00:00.000Z', 4000, '2026-11-10', '2026-11-12');
  issue('8103', '2026-10-05T05:00:00.000Z', 7000, '2026-10-05', '2026-10-09');
  const usual = account(petr);
  const old = inv.investorAccount(staffById(inna.id), JAN).balance;
  run("UPDATE access_staff SET investor_since = '2026-11-13', investor_opening = 1000 WHERE id = ?", inna.id);
  const acc = (now = JAN) => inv.investorAccount(staffById(inna.id), now);
  const dec = acc().balance - 1000;
  assert.equal(dec, old - 2400, 'аренда 10 ноября — уже в остатке');
  assert.deepEqual([acc().debt, acc().openingLeft, acc().advance, acc().minus], [dec + 1000, 1000, 0, 0]);
  assert.deepEqual(acc().months.map((m) => m.month), ['2026-11', '2026-12', '2027-01'], 'месяца «для сравнения» нет');
  // Общая книга: у неё — с 13 ноября, у остальных — как было
  const sheets = await book.bookSheets(FULL, NOW);
  const ops = flat(sheets.find((s) => s.name === 'Все операции')).slice(4).filter((r) => r[3] === 'Test Inna');
  assert.ok(ops.length && !/4000|7000/.test(JSON.stringify(ops)), JSON.stringify(ops));
  const row = flat(sheets.find((s) => s.name === 'Итог')).find((r) => r[0] === 'Test Inna');
  assert.deepEqual(row.slice(-5), [dec, 1000, 0, dec + 1000, 0], 'к выплате, остаток, выплачено, мы должны, должен нам');
  assert.match(text(sheets.find((s) => s.name === 'Итог')), /Test Inna: последняя сверка – 13\.11\.2026, остаток 1.000 ฿ в пользу инвестора\. Аренда и расходы до этого дня в неё вошли/);
  assert.match(text(sheets.find((s) => s.name === 'Сравнение с бухгалтером')), /Test Inna – с 13\.11\.2026/);
  const year = sheets.find((s) => s.name === '2026');
  const head = year.grid.findIndex((r) => r?.[0]?.v === 'Инвестор');
  const cells = year.grid.slice(head).find((r) => r?.[0] === 'Test Inna').map((c) => c?.v);
  assert.deepEqual([cells[11], cells[12], cells[13]], [null, 0, dec], 'октябрь — пусто, ноябрь — 0, декабрь — сумма');
  assert.deepEqual(account(petr), usual);
  // Свой файл: с первого дня, и в нём — кто кому должен
  const own = book.parseBookId(`${inna.id}.2000-01-01.2026-12-31`, NOW);
  assert.deepEqual(own, { id: inna.id, from: '2026-11-13', to: '2026-12-31' });
  const total = flat((await book.bookSheets(own, NOW)).find((s) => s.name === 'Итог'));
  assert.match(total[1][0], /^С 13\.11\.2026 по 31\.12\.2026/);
  assert.equal(total.find((r) => r[0] === 'Долг компании до 13.11.2026')[1], 1000);
  assert.equal(total.find((r) => r[0] === 'Компания должна инвестору')[1], dec + 1000);
  // Период целиком раньше — файл открывается и говорит, с какого дня расчёт
  const early = await book.bookSheets(book.parseBookId(`${inna.id}.2026-10-01.2026-10-31`, NOW), NOW);
  assert.match(text(early), /Последняя сверка – 13\.11\.2026, отчёт – с этого дня\. До 13\.11\.2026 компания была должна инвестору 1.000 ฿/);
  // Блок «Инвесторы»: аренды до начала нет, хотя период шире
  const summary = async (q) => {
    let out = '';
    const res = { writeHead() {}, setHeader() {}, end(x) { out = String(x || ''); } };
    await inv.investorsSummary(OWNER, {}, res, new URL(`http://x/?${q}`), NOW);
    return JSON.parse(out);
  };
  const d = await summary('from=2026-10-01&to=2026-12-31');
  const card = d.investors.find((x) => x.id === inna.id);
  assert.deepEqual([card.totals.amount, card.openingLeft, card.rows[0].from], [dec, 1000, '2026-11-13']);
  assert.ok(card.rows[0].lines.every((x) => x.day >= '2026-11-13'));
  assert.ok(card.months.every((m) => m.status !== 'compare'));
  assert.deepEqual((await summary('month=2026-10')).investors.find((x) => x.id === inna.id).rows, []);
  // В балансе компании остаток — наш долг отдельной строкой
  const debt = () => inv.investorsDebt(JAN).list.find((x) => x.id === inna.id);
  assert.deepEqual([debt().debt, debt().before, debt().start, debt().months.map((m) => m.left)], [dec + 1000, 1000, '2026-11-13', [dec]]);
  // Выплаты гасят остаток первым, лишнее — месяцы; минус месяца остаток не съедает
  const pay = (sum) => run("INSERT INTO investor_payouts (staff_id, amount, paid_on, method, created_at, found) VALUES (?, ?, '2026-12-05', 'Наличными', '2026-12-05T05:00:00Z', 0)", inna.id, sum);
  pay(400);
  assert.deepEqual([acc().openingLeft, acc().debt, acc().balance], [600, dec + 600, dec + 600]);
  pay(900);
  assert.deepEqual([acc().openingLeft, acc().debt, debt().before], [0, dec - 300, undefined]);
  run('DELETE FROM investor_payouts WHERE staff_id = ?', inna.id);
  run("UPDATE access_staff SET investor_since = '2026-11-13', investor_opening = 1000 WHERE id = ?", inna.id);
  run("INSERT INTO expenses (date, category, amount, currency, thb, plate, note, by_email, by_name, created_at) VALUES ('2026-11-20', 'repair', 300, 'THB', 300, '8103', 'Test', 'test@test.dev', 'Test', '2026-11-20T05:00:00Z')");
  assert.deepEqual([acc().openingLeft, acc().balance, acc().months[0].status], [1000, dec + 700, 'minus']);
  run("DELETE FROM expenses WHERE note = 'Test' AND plate = '8103'");
  run("UPDATE access_staff SET investor_since = '2026-11', investor_opening = NULL WHERE id = ?", inna.id);
  run("DELETE FROM wa_messages WHERE ts IN ('2026-11-10T05:00:00.000Z', '2026-10-05T05:00:00.000Z')");
});

test('Листы помещаются на экран при 100 %: вправо листать не надо', async () => {
  // Единица ширины в Google при открытии файла — 8 точек. Экран ноутбука — около 1 260 точек под ячейки, экран владельца — 1 420
  const wide = (s) => s.widths.reduce((a, b) => a + b, 0) * 8;
  run('UPDATE access_staff SET investor_opening = -2000 WHERE id = ?', petr.id);
  for (const s of await book.bookSheets({ ...FULL, id: petr.id }, NOW)) assert.ok(wide(s) <= 1260, `${s.name}: ${wide(s)}`);
  for (const s of await book.bookSheets(FULL, NOW)) {
    // У нас в «Все операции» правее описания — ещё пояснение, откуда и отметка
    const main = s.name === 'Все операции' ? { widths: s.widths.slice(0, 13) } : s;
    assert.ok(wide(main) <= 1420, `${s.name}: ${wide(main)}`);
  }
  run('UPDATE access_staff SET investor_opening = NULL WHERE id = ?', petr.id);
});

test('У каждой аренды — с какого по какое число: колонки, примечания; у прошлогодней конец — из истории аренд', async () => {
  const rows = [...ROWS,
    // Две оплаты одной аренды; в кассе виден только день выдачи — конец в истории аренд
    { plate: '8102', day: '2025-08-02', type: 'rent', thb: 3000, from: '2025-08-02', text: 'Аренда' },
    { plate: '8102', day: '2025-08-09', type: 'rent', thb: 2000, from: '2025-08-02', text: 'Аренда' },
    // Рядом с этим днём аренды в истории нет — конец не выдумываем
    { plate: '8102', day: '2025-10-05', type: 'rent', thb: 1500, from: '2025-10-05', text: 'Аренда' },
    { plate: '8102', day: '2025-12-30', type: 'rent', thb: 1700, from: '2025-12-30', to: '2026-01-03', text: 'Аренда' }];
  saveLedger({ from: '2025-06-10', to: '2026-12-15', rows, by: 'тест' });
  const older = await import('../src/oneOffFixes.js');
  const at = (day) => Date.parse(`${day}T10:00:00+07:00`);
  const RENTS = [[at('2025-08-03'), at('2025-08-14')], [at('2025-10-20'), at('2025-10-25')]];
  let asked = [];
  const opts = { now: NOW, api: { getCars: async () => [{ car_id: 'w1', number: '8102' }, { car_id: 'w2', number: '9999' }] },
    segmentsOf: async (id, a, b) => { asked.push(id); if (opts.down) throw new Error('timeout'); return RENTS.filter(([x, y]) => x < b && y > a).map(([x, y]) => ({ kind: 'rent', from: Math.max(x, a), to: Math.min(y, b) })); }, down: true };
  // Автопрокат не ответил — спросим при следующем запуске; ответил — больше не спрашиваем
  await older.olderRents828(opts);
  assert.equal(db.getSetting('fix:older-rents-828') || null, null);
  opts.down = false;
  await older.olderRents828(opts);
  assert.ok(db.getSetting('fix:older-rents-828') && asked.every((x) => x === 'w1'), 'только машины из сверенного расчёта');
  asked = [];
  await older.olderRents828(opts);
  assert.equal(asked.length, 0);
  // Выданная машина, дату возврата не назвали: конца нет, сегодняшний день за него не выдаём
  issue('8102', '2026-12-18T05:00:00.000Z', 900, '2026-12-18', null);
  (await import('../src/deals.js')).invalidateDeals();
  const want = [['2025-08-02', '2025-08-03', '2025-08-14', 3000], ['2025-08-09', '2025-08-03', '2025-08-14', 2000], ['2025-10-05', '2025-10-05', '', 1500], ['2025-12-30', '2025-12-30', '2026-01-03', 1700], ['2026-01-10', '2026-01-10', '2026-01-12', 4000], ['2026-12-18', '2026-12-18', '', 900]];
  for (const id of [null, petr.id]) {
    const sheets = await book.bookSheets({ ...FULL, id }, NOW);
    for (const name of ['Все операции', ...(id ? sheets.map((s) => s.name).filter((x) => /8102/.test(x)) : [])]) {
      const all = flat(sheets.find((s) => s.name === name));
      const top = all.findIndex((r) => r[0] === 'Дата оплаты');
      const k = (h) => all[top].indexOf(h);
      const got = all.slice(top + 1).filter((r) => (name !== 'Все операции' || /8102/.test(r[k('Машина')])) && r[k('Вид')] === 'Аренда');
      assert.deepEqual(got.map((r) => [r[0], r[k('Начало аренды')], r[k('Конец аренды')], r[k('Аренда')]]), want, name);
      const cost = all.slice(top + 1).find((r) => r[k('Вид')] === 'Страховка');
      assert.deepEqual([cost[k('Начало аренды')], cost[k('Конец аренды')]], ['', ''], 'у расходов дат аренды нет');
    }
    const notes = sheets.flatMap((s) => s.grid.flat()).map((c) => c?.note || '').join('\n');
    assert.match(notes, /^09\.08\.2025 – 2.000 ฿ – Аренда 03\.08–14\.08\.2025/m);
    assert.match(notes, /^30\.12\.2025 – 1.700 ฿ – Аренда 30\.12\.2025–03\.01\.2026/m);
    assert.match(notes, /^05\.10\.2025 – 1.500 ฿ – Аренда с 05\.10\.2025/m);
  }
  run("DELETE FROM wa_messages WHERE ts = '2026-12-18T05:00:00.000Z'");
  run("DELETE FROM ws_rent_history WHERE plate_key = '8102'");
  (await import('../src/deals.js')).invalidateDeals();
  saveLedger({ from: '2025-06-10', to: '2026-12-15', rows: ROWS, questions: ['Проверить страховку'], skipped: SKIPPED, by: 'тест' });
});

test('Сравнение с бухгалтером: что исправлено, добавлено и не вошло; суммы сходятся с расчётом', async () => {
  const sheets = await book.bookSheets(FULL, NOW);
  const rows = flat(sheets.find((s) => s.name === 'Сравнение с бухгалтером'));
  const first = rows.find((r) => /8101/.test(r[0]));
  // Аренда: у бухгалтера 10 000 + 98 000; расходы: у него взнос 20 000 и покраска 700, у нас — шины 3 000
  assert.deepEqual(first.slice(2, 8), [108000, -88200, 19800, 20700, -17700, 3000]);
  const list = rows.slice(rows.findIndex((r) => r[0] === 'Что отличается') + 2).map((r) => [r[1].split(',')[0], r[5], r[6], r[7]]);
  assert.deepEqual(list, [['Аренда', 98000, -88200, 9800], ['Замена шин', 0, 3000, 3000], ['Взнос за машину', 20000, -20000, 0], ['Покраска двери', 700, -700, 0]]);
  assert.match(text(rows), /уже есть в списке владельца/);
  const own = text(await book.bookSheets({ ...FULL, id: petr.id }, NOW));
  assert.doesNotMatch(own, /бухгалтер|Покраска двери|списк/i, 'инвестору сравнение не показываем');
});

test('Excel открывается: листы, числа и формулы на месте', async () => {
  const sheets = await book.bookSheets(FULL, NOW);
  const file = await writeBook(sheets, NOW);
  assert.equal(file.subarray(0, 2).toString(), 'PK');
  const back = readSheets(file);
  const list = Array.isArray(back) ? back : Object.values(back);
  assert.equal(list.length, sheets.length);
  assert.match(JSON.stringify(back), /белый 8101/);
  // Примечания и переходы: у каждого листа с примечаниями — текст, рамки и связь с ними
  const parts = unzip(file);
  const xml = (name) => parts.get(name)().toString('utf8');
  sheets.forEach((s, i) => {
    const cells = s.grid.flat();
    const [notes, links] = [cells.filter((c) => c?.note).length, cells.filter((c) => c?.to).length];
    const page = xml(`xl/worksheets/sheet${i + 1}.xml`);
    assert.equal((page.match(/<hyperlink /g) || []).length, links, s.name);
    assert.equal(page.includes('<legacyDrawing'), notes > 0, s.name);
    if (!notes) return;
    assert.equal((xml(`xl/comments${i + 1}.xml`).match(/<comment /g) || []).length, notes, s.name);
    assert.equal((xml(`xl/drawings/vmlDrawing${i + 1}.vml`).match(/<v:shape /g) || []).length, notes, s.name);
    assert.match(xml(`xl/worksheets/_rels/sheet${i + 1}.xml.rels`), new RegExp(`vmlDrawing${i + 1}\\.vml.*comments${i + 1}\\.xml`));
  });
  // Google при открытии затирает ячейку со ссылкой: число переживает это только формулой, текст – только с display (случай 29.12)
  const strings = [...xml('xl/sharedStrings.xml').matchAll(/<t [^>]*>([^<]*)<\/t>/g)].map((m) => m[1]);
  const seen = { number: 0, text: 0 };
  sheets.forEach((s, i) => {
    const page = xml(`xl/worksheets/sheet${i + 1}.xml`);
    for (const [, ref, display] of page.matchAll(/<hyperlink ref="([A-Z]+\d+)" location="[^"]+"(?: display="([^"]*)")?\/>/g)) {
      const [, attrs, body] = new RegExp(`<c r="${ref}"([^>]*)>(.*?)</c>`).exec(page);
      const v = /<v>([^<]*)<\/v>/.exec(body)[1];
      if (/t="s"/.test(attrs)) { seen.text++; assert.equal(display, strings[Number(v)], `${s.name} ${ref}: название пропадёт`); }
      else { seen.number++; assert.ok(/^<f>[^<]+<\/f>/.test(body) && display === undefined, `${s.name} ${ref}: сумма пропадёт`); }
    }
  });
  assert.ok(seen.number > 20 && seen.text > 2, JSON.stringify(seen));
  const ids = [...parts.keys()].filter((k) => k.endsWith('.vml')).flatMap((k) => xml(k).match(/_x0000_s\d+/g));
  assert.equal(new Set(ids).size, ids.length, 'номера рамок не повторяются');
  assert.match(xml('xl/worksheets/sheet1.xml'), /location="'Все операции'!A\d+:P\d+"/);
});

const call = async (staff, id) => {
  const res = { status: 0, head: {}, writeHead(s, h) { this.status = s; this.head = h; }, setHeader() {}, end(b) { this.body = b; } };
  await book.investorExcel(staff, {}, res, new URL(`http://x/?id=${encodeURIComponent(id)}`));
  return res;
};
const post = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { 'content-type': 'application/json' }, method: 'POST' });
const sheet = async (staff, body = {}) => {
  const res = { writeHead() {}, setHeader() {}, end(b) { this.body = String(b); } };
  await book.investorSheetRoute(staff, post(body), res);
  return JSON.parse(res.body);
};

test('Общий отчёт скачивает и обновляет таблицы только владелец и админ; инвестор — только свой отчёт', async () => {
  for (const role of ['manager', 'finance', 'investor', 'agent', 'guest', 'service', 'courier']) {
    const s = { staffId: petr.id, role, email: 'x@test.dev', investorPercent: role === 'investor' ? 65 : null };
    await assert.rejects(call(s, 'all.2025-06-10.2026-12-31'), { status: 403 }, role);
    // Свой отчёт инвестор скачивает сам, чужой — нет
    if (role === 'investor') { assert.equal((await call(s, `${petr.id}.2025-06-10.2026-12-31`)).status, 200); await assert.rejects(call(s, `${inna.id}.2025-06-10.2026-12-31`), { status: 403 }); }
    else await assert.rejects(call(s, `${petr.id}.2025-06-10.2026-12-31`), { status: 403 }, role);
    await assert.rejects(sheet(s), { status: 403 }, role);
  }
  const res = await call(OWNER, `${petr.id}.2025-01-01.2026-12-31`);
  assert.equal(res.status, 200);
  assert.match(decodeURIComponent(res.head['Content-Disposition']), /Test Petr – 06\.2025–12\.2026\.xlsx/);
  for (const bad of ['', 'all', 'all.2026-13-01.2026-12-31', 'all.2026-12-31.2026-01-01', '0.2026-01-01.2026-12-31', '../x.2026-01-01.2026-12-31']) await assert.rejects(call(OWNER, bad), { status: 400 }, bad);
  await assert.rejects(call(OWNER, '99999.2026-01-01.2026-12-31'), { status: 404 });
});

test('Последняя сверка: отчёт и счёт — с неё, ноль — тоже остаток; доля за прошлые дни по-прежнему не в прибыли компании', async () => {
  issue('8103', '2026-12-09T05:00:00.000Z', 5000, '2026-12-09', '2026-12-17');
  const acc = () => inv.investorAccount(staffById(inna.id), NOW);
  const shares = () => [...inv.investorShareByDay('2026-11-01', '2026-12-31', NOW)].filter(([, v]) => v).map(([d, v]) => [d, typeof v === 'number' ? v : { ...v }]);
  const [before, was] = [acc(), JSON.stringify(shares())];
  assert.equal(before.checked, null);
  run("UPDATE access_staff SET investor_checked_on = '2026-12-10', investor_opening = 0 WHERE id = ?", inna.id);
  assert.deepEqual([acc().checked, acc().start, acc().compare, acc().months.map((m) => m.month)], ['2026-12-10', '2026-12-10', null, ['2026-12']]);
  assert.equal(before.openAmount - acc().openAmount, 9000, 'обе аренды, оплаченные до сверки (10 000 и 5 000), — уже в остатке');
  assert.equal(JSON.stringify(shares()), was, 'сверка прибыль компании за прошлые дни не меняет');
  const own = book.parseBookId(`${inna.id}.2000-01-01.2026-12-31`, NOW);
  assert.deepEqual(own, { id: inna.id, from: '2026-12-10', to: '2026-12-31' });
  const sheets = await book.bookSheets(own, NOW);
  const total = flat(sheets.find((s) => s.name === 'Итог'));
  assert.match(total[1][0], /^С 10\.12\.2026 по 31\.12\.2026\. Последняя сверка – 10\.12\.2026/);
  assert.equal(total.find((r) => r[0] === 'Остаток на 10.12.2026, по сверке')[1], 0);
  // Оплатили до сверки, ездят после — сказано, почему суммы нет
  assert.match(text(sheets), /аренда 09\.12–17\.12\.2026, 5.000 ฿, оплачена 09\.12\.2026, до сверки, и в неё вошла/);
  assert.doesNotMatch(text(sheets), /Test Client|Test Petr|8101/);
  // Кабинет: с того же дня
  const cab = await inv.investorCabinetData({ staffId: inna.id, role: 'investor', investorPercent: 60 }, new URL('http://x/?month=2026-12'), NOW);
  assert.deepEqual([cab.investor.checked, cab.investor.start, cab.rows[0].from], ['2026-12-10', '2026-12-10', '2026-12-10']);
  run('UPDATE access_staff SET investor_checked_on = NULL, investor_opening = NULL WHERE id = ?', inna.id);
  run("DELETE FROM wa_messages WHERE ts = '2026-12-09T05:00:00.000Z'");
});

test('Сверка с выплатой в тот же день: никто никому не должен; движений после нет — отчёт с нулями, а не ошибка', async () => {
  run("UPDATE access_staff SET investor_checked_on = '2026-12-19', investor_opening = 1500 WHERE id = ?", inna.id);
  run("INSERT INTO investor_payouts (staff_id, amount, paid_on, method, created_at, found) VALUES (?, 1500, '2026-12-19', '', '2026-12-19T05:00:00Z', 0)", inna.id);
  const acc = inv.investorAccount(staffById(inna.id), NOW);
  assert.deepEqual([acc.debt, acc.openingLeft, acc.advance, acc.balance], [0, 0, 0, 0]);
  const sheets = await book.bookSheets(book.parseBookId(`${inna.id}.2000-01-01.2026-12-31`, NOW), NOW);
  const total = flat(sheets.find((s) => s.name === 'Итог'));
  assert.deepEqual([total.find((r) => r[0] === 'Выплачено')[1], total.find((r) => r[0] === 'Никто никому не должен')[1]], [-1500, 0]);
  assert.match(text(sheets), /остаток 1.500 ฿ в пользу инвестора, в тот же день выплачено 1.500 ฿/);
  assert.ok(total.some((r) => /8103/.test(r[0] || '') && r[1] === 0), 'машина — строкой с нулём');
  assert.ok(sheets.some((s) => s.name === 'Выплаты'));
  assert.ok((await writeBook(sheets, NOW)).length > 1000);
  run('DELETE FROM investor_payouts WHERE staff_id = ?', inna.id);
  run('UPDATE access_staff SET investor_checked_on = NULL, investor_opening = NULL WHERE id = ?', inna.id);
});

test('Кабинет инвестора: ссылка на его Google-таблицу — только своя; пока таблицы нет — ссылки нет', async () => {
  const cab = (p) => inv.investorCabinetData({ staffId: p.id, role: 'investor', investorPercent: 60 }, new URL('http://x/'), NOW);
  assert.equal((await cab(inna)).sheet, null);
  assert.equal((await cab(petr)).sheet, null);
});

test('Формула — под язык таблицы: «;» вместо «,», имя листа и текст не трогаем', () => {
  assert.equal(book.localFormula("SUMIFS('Лист, 1'!A:A,B1,\"а,б\")", 'ru_RU'), "=SUMIFS('Лист, 1'!A:A;B1;\"а,б\")");
  assert.equal(book.localFormula('SUBTOTAL(109,F5:F9)', 'en_US'), '=SUBTOTAL(109,F5:F9)');
  assert.equal(book.localFormula('ROUND(A1,2)', null), '=ROUND(A1,2)');
});

test('Google-таблица: свои вкладки пишем и убираем, чужие не трогаем; ошибки — понятным словом', async (t) => {
  const LINK = 'https://docs.google.com/spreadsheets/d/TEST_sheet_id_0123456789abc/edit#gid=0';
  assert.deepEqual(await sheet(OWNER).then((r) => [r.ok, r.error]), [false, 'no_sheet']);
  await assert.rejects(sheet(OWNER, { link: 'https://example.com/x' }), { status: 400 });
  const r = await sheet(OWNER, { link: LINK });
  assert.equal(r.ok, true);
  assert.match(r.sheet.link, /TEST_sheet_id_0123456789abc/);
  assert.equal(r.sheet.robot, 'robot@test.dev');
  const titles = () => google.tabs.map((t) => t.properties.title);
  assert.ok(titles().includes('Моя вкладка') && titles().includes('По месяцам') && titles().includes('Test Inna'));
  const sent = JSON.stringify(google.calls);
  assert.match(sent, /SUBTOTAL\(109;/, 'таблица на русском — формулы с «;»');
  const cells = google.calls.flat().flatMap((x) => x.updateCells?.rows || []).flatMap((x) => x.values);
  const gids = new Set(google.tabs.map((t) => String(t.properties.sheetId)));
  const uris = cells.flatMap((c) => [c.userEnteredFormat?.textFormat?.link?.uri, /^=HYPERLINK\("([^"]+)";/.exec(c.userEnteredValue?.formulaValue || '')?.[1]]).filter(Boolean);
  assert.ok(uris.length > 30 && uris.every((u) => gids.has(/^#gid=(\d+)&range=A\d+(:[A-Z]\d+)?$/.exec(u)?.[1])), 'переход — на вкладку, которая есть');
  assert.ok(cells.some((c) => /Замена шин/.test(c.note || '')), 'за что заплатили — примечанием');
  assert.ok(!google.calls.flat().some((x) => x.updateCells && (x.updateCells.range || x.updateCells.start).sheetId === 7), 'чужая вкладка не изменена');
  // Инвестора убрали — его вкладка исчезает, чужая остаётся; второй раз лишних вкладок не появляется
  run('UPDATE fleet_vehicles SET investor_id = NULL WHERE plate = ?', '8103');
  run('UPDATE access_staff SET active = 0 WHERE id = ?', inna.id);
  const count = titles().length;
  assert.equal((await sheet(OWNER)).ok, true);
  assert.deepEqual([titles().includes('Test Inna'), titles().includes('Моя вкладка'), titles().length], [false, true, count - 1]);
  for (const [status, code] of [[403, 'no_access'], [404, 'not_found'], [500, 'failed']]) {
    google.fail = status;
    const x = await sheet(OWNER);
    assert.deepEqual([x.ok, x.error, x.sheet.error], [false, code, code]);
  }
  google.fail = 0;
  assert.equal((await sheet(OWNER)).sheet.error, null, 'починили доступ — ошибка ушла');
  // Обрыв связи: таблица дописывается сама, кнопку нажимать не надо; нет доступа – повтор не поможет, ждём владельца
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const real = globalThis.fetch;
  const calls = google.calls.length;
  globalThis.fetch = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }); };
  assert.equal((await book.refreshInvestorSheet()).error, 'failed');
  t.mock.timers.tick(book.SHEET_RETRY[0] * 60000);
  assert.equal((await book.refreshInvestorSheet()).error, 'failed', 'связи всё ещё нет');
  globalThis.fetch = real;
  t.mock.timers.tick(book.SHEET_RETRY[1] * 60000);
  t.mock.timers.reset();
  // Ошибка уходит, когда запись закончена вместе со сверкой: иначе следующий тест попал бы в эту же запись
  for (let i = 0; i < 100 && book.investorSheetInfo().error; i++) await new Promise((ok) => { setTimeout(ok, 20); });
  assert.deepEqual([google.calls.length, book.investorSheetInfo().error], [calls + 1, null], 'записалась сама после обрыва');
});

test('Google-таблица: новый столбец в соседнем листе не ломает суммы, а неверную сумму сервер сам заменяет числом', async () => {
  const broken = () => [...google.cells].filter(([, c]) => c.broken).map(([at]) => at);
  // Лист стоял узким, как до появления нового столбца
  google.tabs.find((t) => t.properties.title === 'По месяцам').properties.cols = 9;
  let before = google.calls.length;
  assert.equal((await sheet(OWNER)).ok, true);
  assert.deepEqual(broken(), [], 'ни одной ссылки на столбец, которого ещё нет');
  assert.equal(google.calls.length, before + 1, 'всё сошлось — второй записи нет');
  // Google посчитал не то: одна сумма неверна, вместо другой — ошибка
  const sums = (await google.book()).find((s) => s.name === 'Итог').grid.flatMap((r, i) => (r || []).flatMap((c, k) => (c?.f && typeof c.v === 'number' ? [{ at: `Итог!${i}:${k}`, i, k, v: c.v }] : [])));
  assert.ok(sums.length > 10);
  const [a, b] = [sums[0], sums.at(-1)];
  google.wrong = { [a.at]: a.v + 419, [b.at]: '#N/A' };
  before = google.calls.length;
  assert.equal((await sheet(OWNER)).ok, true);
  google.wrong = null;
  assert.equal(google.calls.length, before + 2);
  const id = google.tabs.find((t) => t.properties.title === 'Итог').properties.sheetId;
  assert.deepEqual(google.calls.at(-1).map((x) => [x.updateCells.start, x.updateCells.rows[0].values[0].userEnteredValue.numberValue, x.updateCells.fields]),
    [a, b].map((x) => [{ sheetId: id, rowIndex: x.i, columnIndex: x.k }, x.v, 'userEnteredValue']), 'только две эти ячейки, вид не тронут');
});

test('Своя таблица инвестора: только его машины; чужой или общий файл не подключить', async () => {
  const id = (x) => `TEST_own_${x}_0123456789abcdef`;
  const link = (x) => `https://docs.google.com/spreadsheets/d/${id(x)}/edit`;
  run('UPDATE fleet_vehicles SET investor_id = ? WHERE plate = ?', inna.id, '8103');
  run('UPDATE access_staff SET active = 1 WHERE id = ?', inna.id);
  for (const x of ['petr', 'inna', 'wrong']) google.files[id(x)] = { calls: [], tabs: [{ properties: { sheetId: 0, title: 'Итог', index: 0 } }] };
  const { petr: P, inna: I, wrong: W } = Object.fromEntries(['petr', 'inna', 'wrong'].map((x) => [x, google.files[id(x)]]));
  const titles = (f) => f.tabs.map((t) => t.properties.title);
  const common = google.calls.length;
  const r = await sheet(OWNER, { link: link('petr'), id: petr.id });
  assert.equal(r.ok, true);
  assert.match(r.sheets[petr.id].link, /TEST_own_petr/);
  assert.deepEqual([r.sheets[inna.id].link, google.calls.length], [null, common], 'подключили одну — остальные не тронуты');
  // Те же листы, что в его Excel, и ничего сверх
  assert.deepEqual(titles(P).sort(), (await book.bookSheets({ from: reportStart(), to: '2027-01-31', id: petr.id }, NOW)).map((s) => s.name).filter((t, i, a) => a.indexOf(t) === i).sort());
  const text = JSON.stringify(P.calls);
  assert.match(text, /8101/);
  for (const alien of ['8103', 'Test Inna', 'Сверка', 'Сравнение с бухгалтером', 'Кредиты в кассе', 'Мойка']) assert.ok(!text.includes(alien), `в файле инвестора – «${alien}»`);
  // Инвестор видит ссылку на свою таблицу в кабинете; у кого своей нет — кнопки нет, чужую не отдаём
  const cab = (p) => inv.investorCabinetData({ staffId: p.id, role: 'investor', investorPercent: 60 }, new URL('http://x/'), NOW);
  assert.match((await cab(petr)).sheet, /docs\.google\.com/);
  assert.ok(!JSON.stringify(await cab(inna)).includes((await cab(petr)).sheet));
  // Занятый файл не берём ни для кого: данные смешались бы
  await assert.rejects(sheet(OWNER, { link: link('petr'), id: inna.id }), { status: 400, code: 'sheet_taken' });
  await assert.rejects(sheet(OWNER, { link: link('petr') }), { status: 400, code: 'sheet_taken' });
  await assert.rejects(sheet(OWNER, { link: 'https://docs.google.com/spreadsheets/d/TEST_sheet_id_0123456789abc/edit', id: inna.id }), { status: 400, code: 'sheet_taken' });
  await assert.rejects(sheet(OWNER, { link: link('inna'), id: 99999 }), { status: 404 });
  // Копия общей таблицы: в ней листы других инвесторов — не пишем и говорим почему
  W.tabs.push({ properties: { sheetId: 5, title: 'Test Petr' } });
  assert.deepEqual(await sheet(OWNER, { link: link('wrong'), id: inna.id }).then((x) => [x.ok, x.error, W.calls.length]), [false, 'mixed', 0]);
  // Кнопка «Обновить таблицы» — общая и все инвесторы; у одного нет доступа — остальные обновились
  await sheet(OWNER, { link: link('inna'), id: inna.id });
  const before = [google.calls.length, P.calls.length];
  I.fail = 403;
  const all = await sheet(OWNER);
  assert.deepEqual([all.ok, all.error, all.sheet.error, all.sheets[petr.id].error, all.sheets[inna.id].error], [false, 'no_access', null, null, 'no_access']);
  assert.ok(google.calls.length > before[0] && P.calls.length > before[1]);
  I.fail = 0;
  assert.equal((await sheet(OWNER)).sheets[inna.id].error, null);
  assert.ok(titles(I).some((t) => t.includes('8103')) && !titles(I).some((t) => /8101|8102/.test(t)));
  // Экран инвестора ссылок не получает
  const view = inv.investorAccount(staffById(inna.id), NOW);
  assert.ok(!JSON.stringify(view).includes('TEST_own'));
});

test('Дни без дат аренд: «нет данных», а не «свободна», и в загрузку не идут', async () => {
  run("INSERT INTO fin_cashbook (ts, purpose, income) VALUES ('2025-01-10T05:00:00.000Z', 'Оплата за аренду', 0)");
  assert.equal(knownSince([]), '2025-01-10');
  assert.equal(knownSince([{ from: '2025-01-04' }]), '2025-01-04', 'аренда раньше кассы — знаем с неё');
  const plate = listVehicles()[0].plate;
  const part = await inv.vehicleReport(plate, '2025-01-01', '2025-01-31', NOW);
  assert.deepEqual([part.noData, part.days], ['2025-01-09', 22]);
  const none = await inv.vehicleReport(plate, '2024-12-01', '2024-12-31', NOW);
  assert.deepEqual([none.noData, none.days, none.utilization], ['2024-12-31', 0, 0]);
  assert.equal((await inv.vehicleReport(plate, '2026-10-01', '2026-10-31', NOW)).noData, null);
});

/* ---------------------------------------------------------------- Кредит */

const { isLoanPayment, loanPlan, bankCosts, planPayments, savePlans } = await import('../src/loanPlan.js');
const { saveLoans, loans } = await import('../src/finance.js');

test('Платёж по кредиту узнаём в любой статье, с опечатками, по-русски и по-английски', () => {
  for (const x of ['pay Installment', 'CAR LOAN PAYMENT - TEST # 8101', 'loan payment[x2]', 'Instalment', 'instalmet', 'instllment', 'кредит за октябрь', 'кридит', 'рассрочка', 'ค่างวดรถ']) assert.ok(isLoanPayment('personal', x), x);
  for (const x of ['last payment', 'credit card fee', 'install box', 'New battery installed', 'instant noodles', 'Installation of camera', 'personal loan', '']) assert.ok(!isLoanPayment('personal', x), x);
  assert.ok(isLoanPayment('loan', ''));
});

test('Химчистка — инвестора, мойка — наша: любая статья, опечатки, по-русски, по-английски и по-тайски', () => {
  for (const x of ['химчистка', 'Хим чистка салона', 'хим.чиска', 'химчитска', 'хмчистка', 'чистка салона', 'dry cleaning', 'Dry-cleening', 'deep clean', 'interior cleaning', 'cleaning of the seats', 'car detailing', 'ซักเบาะ']) {
    for (const cat of ['wash', 'other', 'office']) assert.equal(payerOf(costCat(cat, x), x), 'investor', `${cat}: ${x}`);
  }
  for (const x of ['car wash', 'cleaning', 'wash and clean', 'мойка', 'чистка', 'car interior', 'helmet wash', 'chemical', '']) assert.equal(payerOf(costCat('wash', x), x), 'us', x);
  assert.equal(costCat('fuel', 'dry cleaning trip'), 'fuel');
  assert.equal(costCat('personal', 'химчистка'), 'personal', 'личные владельца — не расход машины');
});

test('Франшиза страховой — за счёт клиента: инвестору не вычитаем, какой бы статьёй и с какими опечатками её ни записали', () => {
  for (const x of ['Insurance deductible', 'Deductible', 'insurance deductables', 'Deductble', 'dedactible', 'Deduct mittare insurance', 'insurance deduct', 'Insurance excess', 'excess', 'Франшиза', 'франшыза страховой', 'franchise', 'ค่าเสียหายส่วนแรก']) {
    for (const cat of ['repair', 'insurance', 'other', 'office']) assert.equal(payerOf(costCat(cat, x), x), 'us', `${cat}: ${x}`);
  }
  for (const x of ['Insurance 1 year', 'Insurance, deducted from deposit', 'Deduction of repair', 'excess km', 'brake pads', '']) assert.equal(payerOf(costCat('repair', x), x), 'investor', x);
  assert.equal(payerOf('personal', 'Deductible'), 'capital');
});

test('Банковские расходы: чуть больше целых платежей или так и написано; аванс и ровный платёж — не они', () => {
  savePlans({ 9905: 10000 }, '2026-01');
  const of = (thb, text = 'pay Installment', day = '2026-05-10') => bankCosts('9905', { thb, text, day });
  assert.deepEqual([of(10000), of(30000), of(31800), of(10300), of(15000), of(4000), of(9999.6)], [0, 0, 1800, 300, 0, 0, 0]);
  assert.deepEqual([of(500, 'пеня по кредиту'), of(12500, 'loan + penalti'), of(700, 'late payment fee, loan'), of(300, 'комисия банка, кредит')], [500, 2500, 700, 300]);
  assert.equal(of(10300, 'loan', '2025-12-10'), 0, 'раньше плана — чек вычитается целиком, отдельной строки нет');
  assert.equal(bankCosts('9906', { thb: 10300, text: 'loan', day: '2026-05-10' }), 0);
  assert.ok(isLoanPayment('other', 'Пени за просрочку'));
  savePlans({}, '2026-01');
});

test('План: поменяли или убрали платёж — прошлые месяцы остаются как были', () => {
  savePlans({ 9901: 1000 }, '2026-03');
  savePlans({ 9901: 1500 }, '2026-06');
  assert.deepEqual(loanPlan('9901'), [{ from: '2026-03', to: '2026-05', monthly: 1000 }, { from: '2026-06', to: null, monthly: 1500 }]);
  savePlans({ 9901: 1700 }, '2026-06');
  assert.equal(loanPlan('9901').length, 2, 'поправка в том же месяце — не новый период');
  savePlans({}, '2026-08');
  assert.deepEqual(planPayments('9901', '2026-12-20').map((x) => [x.day, x.thb]), [['2026-03-01', 1000], ['2026-04-01', 1000], ['2026-05-01', 1000], ['2026-06-01', 1700], ['2026-07-01', 1700]]);
  assert.deepEqual(planPayments('9901', '2026-04-30').length, 2, 'будущие месяцы не вычитаем');
});

test('Кредит уменьшает долю инвестора один раз за месяц: запись кассы о том же платеже — только для сверки', async () => {
  // Предыдущий тест отключил этого инвестора
  run('UPDATE fleet_vehicles SET investor_id = ? WHERE plate = ?', inna.id, '8103');
  run('UPDATE access_staff SET active = 1 WHERE id = ?', inna.id);
  const month = (m, plate = '8103') => inv.vehicleReport(plate, `${m}-01`, inv.lastDay(m), NOW);
  const before = await month('2026-12');
  note('2026-12-07T05:00:00.000Z', 'Expense: 9000 THB personal — pay Installment #8103');
  const paid = await month('2026-12');
  assert.equal(paid.investor.net, before.investor.net - 9000, 'плана нет — вычитаем записанный платёж');
  assert.equal(paid.profit, before.profit, 'кредит инвестора нашу прибыль по машине не меняет');
  const share = (list) => Math.round([...list.values()].reduce((a, b) => a + b, 0));
  const dec = share(inv.investorShareByDay('2026-12-01', '2026-12-20', NOW));
  savePlans({ 8103: 3000 }, '2026-12');
  const plan = await month('2026-12');
  assert.equal(plan.investor.net, before.investor.net - 3000, 'есть план — платёж за месяц, а чек за три месяца второй раз не вычитается');
  assert.deepEqual(plan.capital.map((c) => c.thb), [9000], 'чек виден отдельно');
  assert.equal(share(inv.investorShareByDay('2026-12-01', '2026-12-20', NOW)), dec, 'прибыль компании от кредита инвестора не растёт');
  const sheets = await book.bookSheets(FULL, NOW);
  const row = flat(sheets.find((s) => s.name === 'По месяцам')).slice(4).find((r) => /8103/.test(r[3]));
  assert.deepEqual([row[10], row[11]], [3000, 3000]);
  assert.match(text(sheets.find((s) => s.name === 'Кредиты в кассе')), /Installment/);
  note('2026-12-08T05:00:00.000Z', 'Expense: 3200 THB personal — pay Installment #8103');
  note('2026-12-09T05:00:00.000Z', 'Expense: 700 THB car wash — dry cleening #8103');
  note('2026-12-09T06:00:00.000Z', 'Expense: 150 THB car wash — car wash #8103');
  const more = await month('2026-12');
  assert.equal(more.investor.net, plan.investor.net - 200 - 700, 'сверх платежа 200 и химчистка — его, мойка — наша');
  const mine = flat((await book.bookSheets(FULL, NOW)).find((s) => s.name === 'Все операции')).filter((r) => /8103/.test(r.join(' '))).map((r) => r.join('|')).join('\n');
  assert.match(mine, /Кредит за машину\|.*Банковские расходы/);
  assert.match(mine, /Химчистка/);
  savePlans({}, '2026-12');
});

test('Сверенный месяц: платёж по кредиту из таблицы вычитается, у нашей машины кредит — не расход её работы', async () => {
  saveLedger({ from: '2025-06-10', to: '2026-12-15', rows: [...ROWS, { plate: '8101', day: '2026-12-01', type: 'cost', cat: 'loan', thb: 2500, text: 'Кредит за машину' }], by: 'тест' });
  const x = await inv.vehicleReport('8101', '2026-12-01', '2026-12-31', NOW);
  assert.equal(x.investor.costs, 2500);
  assert.equal(x.costs.find((c) => c.cat === 'loan').payer, 'investor');
  car('8104', 'Own', 'чёрный', null);
  note('2026-12-08T05:00:00.000Z', 'Expense: 4000 THB office — Installment #8104');
  const own = await inv.vehicleReport('8104', '2026-12-01', '2026-12-31', NOW);
  assert.deepEqual([own.profit, own.costsTotal, own.capital[0].thb], [0, 0, 4000]);
  saveLedger({ from: '2025-06-10', to: '2026-12-15', rows: ROWS, by: 'тест' });
});

test('Кредит, у которого известен только месяц: в отчётах месяц и год, а не 1-е число', async () => {
  saveLedger({ from: '2025-06-10', to: '2026-12-15', by: 'тест', rows: [...ROWS,
    { plate: '8101', day: '2026-11-01', type: 'cost', cat: 'loan', thb: 2500, text: 'Кредит за машину', note: 'Платёж за 11.2026, день в списке не указан · Оплатил владелец' },
    { plate: '8101', day: '2026-12-01', type: 'cost', cat: 'loan', thb: 2600, text: 'Кредит за машину', note: 'Чек от 01.12.2026' }] });
  const x = await inv.vehicleReport('8101', '2026-11-01', '2026-12-31', NOW);
  assert.deepEqual(x.costs.find((c) => c.cat === 'loan').items.map((i) => [i.thb, Boolean(i.monthly)]), [[2500, true], [2600, false]]);
  const ops = (await book.bookSheets(FULL, NOW)).find((s) => s.name === 'Все операции').grid.filter((r) => [2500, 2600].includes(r[10]?.v));
  assert.deepEqual(ops.map((r) => [r[0].s, r[10].v]), [['month', 2500], ['day', 2600]]);
  const notes = (await book.bookSheets(FULL, NOW)).flatMap((s) => s.grid.flat()).map((c) => c?.note || '').join('\n');
  assert.match(notes, /^11\.2026 – 2.500 ฿/m);
  assert.match(notes, /^01\.12\.2026 – 2.600 ฿/m);
  // Платёж по плану (вносит админ) — тоже без выдуманного дня
  saveLedger({ from: '2025-06-10', to: '2026-12-15', rows: ROWS, by: 'тест' });
  savePlans({ 8103: 3000 }, '2026-12');
  assert.equal((await inv.vehicleReport('8103', '2026-12-01', '2026-12-31', NOW)).costs.find((c) => c.cat === 'loan').items[0].monthly, true);
  savePlans({}, '2026-12');
});

test('Список «Кредиты по машинам» и план — одно и то же', () => {
  saveLoans('8103 — 3 000', 'test', NOW);
  assert.deepEqual([loans()['8103'], loanPlan('8103')], [3000, [{ from: '2026-12', to: null, monthly: 3000 }]]);
  saveLoans('', 'test', NOW);
  assert.deepEqual(loanPlan('8103'), []);
});
