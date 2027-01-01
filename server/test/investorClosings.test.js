// Закрытая сверка с инвестором (решение владельца 01.01.2027): отчёт и остаток больше не меняются, новый расчёт — со следующего
// дня; в Google-таблице — новая вкладка, прежние не трогаем; пересадка туда и обратно — только парой. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;

/* Свой «Google»: вкладки и что в них записано */
const google = { tabs: [], calls: [], fail: 0 };
const server = http.createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (req.url === '/token') return send(200, { access_token: 't', expires_in: 3600 });
  if (google.fail) return send(google.fail, { error: { message: 'no' } });
  if (req.url.includes('/values:batchGet')) {
    const names = new URL(req.url, 'http://x').searchParams.getAll('ranges').map((x) => x.slice(1, -1).replace(/''/g, "'"));
    return send(200, { valueRanges: names.map((n) => ({ values: (google.tabs.find((t) => t.title === n)?.rows || []).map((r) => r.map((c) => c.numberValue ?? c.stringValue ?? '')) })) });
  }
  if (req.method === 'GET') return send(200, { properties: { locale: 'ru_RU' }, sheets: google.tabs.map((t) => ({ properties: { sheetId: t.id, title: t.title } })) });
  const { requests } = JSON.parse(raw);
  google.calls.push(requests);
  return send(200, { replies: requests.map((r) => {
    if (r.addSheet) { const t = { id: 100 + google.tabs.length, title: r.addSheet.properties.title, rows: [] }; google.tabs.push(t); return { addSheet: { properties: { sheetId: t.id, title: t.title } } }; }
    const title = r.updateSheetProperties?.properties.title;
    if (title) google.tabs.find((t) => t.id === r.updateSheetProperties.properties.sheetId).title = title;
    if (r.updateCells?.start?.rowIndex === 0) google.tabs.find((t) => t.id === r.updateCells.start.sheetId).rows = r.updateCells.rows.map((x) => x.values.map((c) => c.userEnteredValue || {}));
    if (r.deleteSheet) google.tabs = google.tabs.filter((t) => t.id !== r.deleteSheet.sheetId);
    return {};
  }) });
});
await new Promise((ok) => { server.listen(0, '127.0.0.1', ok); });
server.unref();
const base = `http://127.0.0.1:${server.address().port}`;
const saFile = path.join(process.env.DATA_DIR, 'sa.json');
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
fs.writeFileSync(saFile, JSON.stringify({ client_email: 'robot@test.dev', private_key: privateKey }));
Object.assign(process.env, { GOOGLE_SA_FILE: saFile, GOOGLE_TOKEN_URL: `${base}/token`, GOOGLE_SHEETS_BASE: `${base}/sheets` });

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { saveStaff, staffById } = await import('../src/access.js');
const { saveVehicle, listVehicles } = await import('../src/fleetStore.js');
const { saveLedger } = await import('../src/investorLedger.js');
const { swapMoves, pairedMoves } = await import('../src/swapShares.js');
const inv = await import('../src/investor.js');
const book = await import('../src/investorBook.js');
const closings = await import('../src/investorClosings.js');
const { readSheets } = await import('../src/xlsx.js');

const NOW = Date.parse('2026-12-20T05:00:00.000Z');
const OWNER = { email: 'owner@test.dev', name: 'Владелец', role: 'owner' };
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const petr = saveStaff({ name: 'Test Petr', roleId: 'investor', investorPercent: '60' }, 'test', { isAdminEmail: () => false });
run('UPDATE access_staff SET investor_since = ?, investor_opening = ? WHERE id = ?', '2026-11', 500, petr.id);
saveVehicle({ plate: '8101', type: 'car', brand: 'Test', model: 'Cross', year: '2022', color: 'белый' }, 'admin@test');
run('UPDATE fleet_vehicles SET investor_id = ? WHERE id = ?', petr.id, listVehicles()[0].id);
const LEDGER = [
  { plate: '8101', day: '2026-11-05', type: 'rent', thb: 10000, from: '2026-11-05', to: '2026-11-12' },
  { plate: '8101', day: '2026-11-20', type: 'cost', cat: 'repair', thb: 1500, text: 'Замена шин', origin: 'own', was: 0 },
  { plate: '8101', day: '2026-12-05', type: 'rent', thb: 5000, from: '2026-12-05', to: '2026-12-08' }
];
const ledger = (rows) => saveLedger({ from: '2026-11-01', to: '2026-12-19', rows, by: 'тест' });
ledger(LEDGER);
const who = () => staffById(petr.id);
const call = async (fn, { body, url = 'http://x/', staff = OWNER } = {}) => {
  const req = new (await import('node:stream')).Readable({ read() { this.push(body ? JSON.stringify(body) : ''); this.push(null); } });
  Object.assign(req, { method: 'POST', headers: { 'content-type': 'application/json' } });
  const res = { status: 0, headers: {}, writeHead(s, h) { this.status = s; this.headers = h; }, setHeader() {}, end(x) { this.body = x; } };
  await fn(staff, req, res, new URL(url));
  return res;
};

test('что получится: остаток на начало, доля, расходы и выплаты — по последний день включительно', async () => {
  const x = await closings.previewClosing(petr.id, '2026-11-30', NOW);
  assert.deepEqual([x.from, x.opening, x.share, x.costs, x.paid, x.balance, x.excess], ['2026-11-01', 500, 6000, 1500, 0, 5000, []]);
  await assert.rejects(closings.previewClosing(petr.id, '2026-12-20', NOW), { code: 'day_not_over' }, 'сегодня ещё не кончилось');
  await assert.rejects(closings.previewClosing(petr.id, '2026-10-31', NOW), { code: 'day_closed' });
  await assert.rejects(closings.previewClosing(petr.id, 'вчера', NOW), { code: 'bad_day' });
  await assert.rejects(closings.previewClosing(999, '2026-11-30', NOW), { code: 'unknown_investor' });
});

let first;
test('закрыли: остаток перешёл, расчёт идёт со следующего дня, итог тот же; файл не меняется и после поздней записи', async () => {
  const before = inv.investorAccount(who(), NOW).balance;
  first = await closings.closeReconciliation({ id: petr.id, day: '2026-11-30' }, OWNER, NOW);
  assert.deepEqual([who().investorCheckedOn, who().investorOpening], ['2026-12-01', 5000]);
  const acc = inv.investorAccount(who(), NOW);
  assert.deepEqual([acc.start, acc.opening, acc.balance], ['2026-12-01', 5000, before], 'кто кому должен — не изменилось');
  const excel = () => db.raw.prepare('SELECT excel FROM investor_closings WHERE id = ?').get(first.id).excel;
  const was = Buffer.from(excel()).toString('base64');
  ledger([...LEDGER, { plate: '8101', day: '2026-11-25', type: 'cost', cat: 'repair', thb: 800, text: 'Поздний чек', origin: 'own', was: 0 }]);
  assert.equal(Buffer.from(excel()).toString('base64'), was);
  const [c] = closings.closingsOf(petr.id, { full: true, now: NOW });
  assert.deepEqual([c.balance, c.drift, c.last], [5000, -800, true], 'владелец видит, на сколько разошлось');
  assert.equal(closings.closingsOf(petr.id)[0].drift, undefined, 'инвестору — без этого');
  ledger(LEDGER);
  assert.equal(closings.closingsOf(petr.id, { full: true, now: NOW })[0].drift, 0);
});

test('Excel сверки: первый лист — итог одной страницей; открыть может владелец и сам инвестор, чужой — нет', async () => {
  const url = `http://x/?id=${first.id}`;
  const res = await call(closings.closingExcel, { url });
  const sheets = await readSheets(Buffer.from(res.body));
  const rows = JSON.stringify(sheets[0].rows || sheets[0]);
  assert.match(rows, /Сверка 30\.11\.2026/);
  for (const t of ['Остаток на 01.11.2026', 'Замена шин', 'Test Cross']) assert.ok(rows.includes(t), t);
  assert.equal((await call(closings.closingExcel, { url, staff: { role: 'investor', staffId: petr.id, investorPercent: 60 } })).status, 200);
  await assert.rejects(call(closings.closingExcel, { url, staff: { role: 'investor', staffId: petr.id + 1, investorPercent: 60 } }), { status: 403 });
  await assert.rejects(call(closings.closingRoute, { body: { id: petr.id, day: '2026-12-10' }, staff: { role: 'manager', email: 'm@test' } }), { status: 403 });
});

test('выплата закрытым днём не записывается: в остаток она бы не попала', async () => {
  await assert.rejects(call(inv.investorPayout, { body: { staffId: petr.id, amount: 100, date: '2026-11-15' } }), { code: 'day_closed' });
  assert.equal((await call(inv.investorPayout, { body: { staffId: petr.id, amount: 1000, date: '2026-12-10', force: true } })).status, 200);
});

test('таблица инвестора: прежние вкладки подписаны днём сверки и больше не меняются, сверка — своя вкладка', async () => {
  const names = () => google.tabs.map((t) => t.title);
  // До сверки в таблице уже были листы обычного отчёта
  google.tabs = [{ id: 1, title: 'Итог', rows: [] }, { id: 2, title: 'Моя вкладка', rows: [] }];
  book.setInvestorSheet('1'.repeat(44), petr.id);
  db.setSetting(`investors.sheet.${petr.id}`, JSON.stringify({ id: '1'.repeat(44), tabs: ['Итог'] }));
  assert.equal((await book.writeInvestorSheet(NOW, petr.id)).added, 1);
  assert.ok(names().includes('Итог 30.11.26'), names().join());
  assert.ok(names().includes('Сверка 30.11.2026') && names().includes('Моя вкладка'));
  assert.ok(!names().includes('Итог'));
  assert.match(closings.closingsOf(petr.id)[0].sheet, /#gid=\d+$/);
  assert.equal(book.investorSheetInfo(petr.id).frozen, true);
  // Второй раз — ничего не переписываем
  const calls = google.calls.length;
  const shot = JSON.stringify(google.tabs);
  assert.equal((await book.writeInvestorSheet(NOW, petr.id)).added, 0);
  assert.equal(google.calls.length, calls);
  assert.equal(JSON.stringify(google.tabs), shot);
});

test('рассчитались: выплата записана последним днём, остаток — ноль; отменить можно только последнюю, и всё возвращается', async () => {
  const x = await closings.previewClosing(petr.id, '2026-12-15', NOW);
  assert.deepEqual([x.from, x.opening, x.share, x.paid, x.balance], ['2026-12-01', 5000, 3000, 1000, 7000]);
  const second = await closings.closeReconciliation({ id: petr.id, day: '2026-12-15', settle: 'paid' }, OWNER, NOW);
  assert.deepEqual([who().investorCheckedOn, who().investorOpening, inv.investorAccount(who(), NOW).balance], ['2026-12-16', 0, 0]);
  const pays = () => db.raw.prepare('SELECT paid_on, amount FROM investor_payouts WHERE staff_id = ? ORDER BY id').all(petr.id).map((p) => [p.paid_on, p.amount]);
  assert.deepEqual(pays(), [['2026-12-10', 1000], ['2026-12-15', 7000]]);
  assert.equal(closings.closingsOf(petr.id, { full: true, now: NOW })[0].drift, 0, 'своя выплата — не расхождение');
  await book.writeInvestorSheet(NOW, petr.id);
  assert.throws(() => closings.undoClosing(first.id, OWNER), { code: 'not_last' });
  closings.undoClosing(second.id, OWNER);
  assert.deepEqual([who().investorCheckedOn, who().investorOpening, pays().length], ['2026-12-01', 5000, 1]);
  await book.writeInvestorSheet(NOW, petr.id);
  assert.ok(google.tabs.some((t) => t.title.startsWith('Сверка 15.12.2026 – отменена')));
  assert.throws(() => closings.undoClosing(second.id, OWNER), { code: 'unknown_closing' });
});

/* ---- Пересадка туда и обратно ---- */
const pay = { id: 'p1', type: 'rent', day: '2026-12-23', from: '2026-12-23', to: '2027-01-02', thb: 11000 };
const cards = [{ id: 'c1', segments: [{ key: '8201', from: '2026-12-23', to: '2026-12-23' }, { key: '8364', from: '2026-12-24', to: '2026-12-31' }, { key: '8201', from: '2027-01-01', to: '2027-01-02' }] }];
const events = (key) => ({ income: key === '8201' ? [pay] : [] });
const inLedger = (x) => x.day <= '2026-12-28';

test('пересадку в сверенные дни сверка не знала — обратную не прибавляем: оплата там уже вся', () => {
  const moves = swapMoves('8201', cards, events);
  assert.deepEqual(moves.map((x) => [x.day, x.thb < 0]), [['2026-12-24', true], ['2027-01-01', false]]);
  assert.equal(new Set(moves.map((x) => x.chain)).size, 1, 'одна оплата — одна цепочка');
  assert.deepEqual(pairedMoves(moves, inLedger, () => false, '2027-01-01').rows, [], 'лишних дней нет');
  assert.deepEqual(pairedMoves(moves, inLedger, () => true, '2027-01-01').rows.map((x) => x.day), ['2027-01-01'], 'сверка знала — обратная засчитана');
  assert.equal(pairedMoves(moves, () => false, () => false).rows.length, 2, 'сверенных дней нет — обе');
});

test('обратная пересадка до начала правила остаётся в прежнем отчёте, но видна как лишняя', () => {
  const old = structuredClone(cards);
  old[0].segments[1].to = '2026-12-29'; old[0].segments[2].from = '2026-12-30';
  const r = pairedMoves(swapMoves('8201', old, events), inLedger, () => false, '2027-01-01');
  assert.deepEqual([r.rows.map((x) => x.day), r.extra.map((x) => x.day)], [['2026-12-30'], ['2026-12-30']]);
});

test('разовое закрытие: остаток сдвинулся на курс валюты — закрываем вторым заходом, разошёлся заметно — не трогаем', async () => {
  const push = await import('../src/push.js');
  const { investorClosings868, investorClosings886 } = await import('../src/oneOffFixes.js');
  const seal = (text) => {
    const e = crypto.createECDH('prime256v1');
    e.generateKeys();
    const eph = e.getPublicKey();
    const pub = Buffer.from(push.vapidKeys().pub, 'base64url');
    const key = Buffer.from(crypto.hkdfSync('sha256', e.computeSecret(pub), Buffer.concat([eph, pub]), 'kokon one-off sealed', 32));
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ct = Buffer.concat([c.update(text), c.final()]);
    return Buffer.concat([eph, iv, c.getAuthTag(), ct]).toString('base64url');
  };
  const made = (name, plate, opening) => {
    const p = saveStaff({ name, roleId: 'investor', investorPercent: '60' }, 'test', { isAdminEmail: () => false });
    run('UPDATE access_staff SET investor_since = ?, investor_opening = ? WHERE id = ?', '2026-11', opening, p.id);
    saveVehicle({ plate, type: 'car', brand: 'Test', model: 'Cross', year: '2022', color: 'белый' }, 'admin@test');
    run('UPDATE fleet_vehicles SET investor_id = ? WHERE id = ?', p.id, listVehicles().find((v) => v.plate === plate).id);
    return p.id;
  };
  const near = made('Test Near', '8111', -1013);
  const far = made('Test Far', '8112', -5000);
  const file = new URL(`file://${path.join(process.env.DATA_DIR, 'closings.txt')}`);
  fs.writeFileSync(file, seal(JSON.stringify([{ plate: '8111', day: '2026-11-30', balance: -1000 }, { plate: '8112', day: '2026-11-30', balance: -1000 }])));
  const days = (id) => closings.closingsOf(id).map((c) => [c.day, c.balance]);
  await investorClosings868(file);
  assert.deepEqual([days(near), days(far)], [[], []], 'первый заход: только точное совпадение');
  await investorClosings886(file);
  assert.deepEqual([days(near), days(far)], [[['2026-11-30', -1013]], []]);
  await investorClosings886(file);
  assert.equal(days(near).length, 1, 'второй раз не закрывает');
});
