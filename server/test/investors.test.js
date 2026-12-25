// Инвесторы (решение владельца 24.12): доля — % от аренды минус расходы инвестора; допы, топливо и такси
// в расчёт не входят; счёт с месяца начала, месяц до него — для сравнения; минус переходит дальше;
// выплаты — кнопкой и по записям бухгалтера, но один раз; права; отчёт по машине. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { saveStaff, staffById } = await import('../src/access.js');
const { saveVehicle, listVehicles } = await import('../src/fleetStore.js');
const { vehicleEvents, payerOf, rentedDays } = await import('../src/vehicleMoney.js');
const inv = await import('../src/investor.js');
const pay = await import('../src/investorPayouts.js');
const { profitByDay, plainProfit } = await import('../src/finance.js');
const fixes = await import('../src/oneOffFixes.js');

const NOW = Date.parse('2026-12-20T05:00:00.000Z'); // 20.12, 12:00 по Пхукету
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const OWNER = { email: 'owner@test.dev', name: 'Владелец', role: 'owner' };

const car = (plate, investorId = null) => {
  const v = saveVehicle({ plate, type: 'car', brand: 'Test', model: `Cross ${plate}`, year: '2022' }, 'admin@test');
  if (investorId) run('UPDATE fleet_vehicles SET investor_id = ? WHERE id = ?', investorId, v?.id || listVehicles().find((x) => x.plate === plate).id);
  return listVehicles().find((x) => x.plate === plate);
};
const investor = (name, percent) => {
  const p = saveStaff({ name, roleId: 'investor', investorPercent: String(percent) }, 'test', { isAdminEmail: () => false });
  run("UPDATE access_staff SET investor_since = '2026-11' WHERE id = ?", p.id);
  return staffById(p.id);
};
const igor = investor('Test Igor', 60);
const olga = investor('Test Olga', 65);
car('7001', igor.id); car('7002', igor.id); car('7003', olga.id); car('7009');

let n = 0;
/** Отчёт рабочей группы о выдаче */
const issue = (plate, ts, money, from, to, kind = 'issue') => {
  const id = `INV_${++n}`;
  const data = { plates: [{ plate, role: 'main' }], fields: { from, to, money: Object.entries(money).map(([key, thb]) => ({ key, label: key, amounts: [{ amount: thb, currency: 'THB' }], text: `${key}: ${thb} thb` })) } };
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'm@c.us', 'Tester', ?, ?, 'parsed', ?)", id, ts, `Issued #${plate}`, kind, JSON.stringify(data));
  run("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, 'main')", id, plate);
  return id;
};
const note = (ts, text) => { const id = `INVN_${++n}`; run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status) VALUES (?, 'test', ?, 'Anna', 'Anna', ?, 'note', 'new')", id, ts, text); return id; };
const expense = (date, thb, category, plate = null, vendor = null, text = null) => Number(run(`INSERT INTO expenses (date, amount, currency, thb, category, plate, vendor, note, method, by_email, by_name, created_at)
  VALUES (?, ?, 'THB', ?, ?, ?, ?, ?, 'cash', 'fin@test.dev', 'Test', ?)`, date, thb, thb, category, plate, vendor, text, `${date}T05:00:00.000Z`).lastInsertRowid);

issue('7001', '2026-10-10T05:00:00.000Z', { rent: 10000 }, '2026-10-10', '2026-10-14');
issue('7001', '2026-11-05T05:00:00.000Z', { rent: 20000, delivery: 1500 }, '2026-11-05', '2026-11-14');
note('2026-11-06T05:00:00.000Z', 'Expense: 2000 THB repair #7001');
note('2026-11-07T05:00:00.000Z', 'Expense: 500 THB fuel #7001');
note('2026-11-08T05:00:00.000Z', 'Expense: 300 THB car wash #7001');
// 30.11 23:30 UTC — это уже 1 декабря по Пхукету
issue('7001', '2026-11-30T18:30:00.000Z', { rent: 30000 }, '2026-12-01', '2026-12-10');
expense('2026-12-03', 20000, 'insurance', '7002');
expense('2026-11-20', 5000, 'tax', '7003');
issue('7003', '2026-12-05T05:00:00.000Z', { rent: 10000 }, '2026-12-05', '2026-12-08');
issue('7009', '2026-12-06T05:00:00.000Z', { rent: 4000, delivery: 600 }, '2026-12-06', '2026-12-07');
note('2026-12-06T06:00:00.000Z', 'Expense: 200 THB taxi #7009');
note('2026-12-06T07:00:00.000Z', 'Expense: 700 THB repair #7009');

const account = (p) => inv.investorAccount(staffById(p.id), NOW);
const month = (acc, m) => { const x = acc.months.find((y) => y.month === m); return [x.rent, x.share, x.costs, x.amount, x.left, x.status]; };

test('Кто платит расход: ремонт, запчасти, мойка, страховка, техосмотр, налог — инвестор; топливо и такси — нигде', () => {
  for (const [cat, text] of [['repair', ''], ['wash', ''], ['insurance', ''], ['tax', ''], ['other', 'new battery'], ['other', 'техосмотр']]) assert.equal(payerOf(cat, text), 'investor', `${cat} ${text}`);
  assert.equal(payerOf('fuel'), 'logistic');
  assert.equal(payerOf('delivery'), 'logistic');
  assert.equal(payerOf('other', 'office paper'), 'us');
  assert.equal(payerOf('vehicles'), 'capital');
});

test('Счёт инвестора: % от аренды минус расходы; октябрь — для сравнения; граница месяца — по Пхукету', () => {
  const a = account(igor);
  assert.equal(a.since, '2026-11');
  assert.deepEqual(month(a, '2026-10'), [10000, 6000, 0, 6000, 0, 'compare']);
  assert.deepEqual(month(a, '2026-11'), [20000, 12000, 2300, 9700, 9700, 'debt'], 'доставка 1 500 и топливо 500 не входят');
  assert.deepEqual(month(a, '2026-12'), [30000, 18000, 20000, -2000, 0, 'open']);
  assert.equal(a.debt, 9700, 'октябрь в задолженность не идёт');
  assert.equal(a.expected, -2000);
});

test('Расходы больше доли — минус переходит на следующий месяц', () => {
  const a = account(olga);
  assert.deepEqual(month(a, '2026-11'), [0, 0, 5000, -5000, 0, 'minus']);
  assert.equal(a.debt, 0);
  assert.equal(a.openAmount, 6500);
  assert.equal(a.expected, 1500);
});

test('Кабинет: инвестор видит только себя, без допов, топлива, клиентов и месяца для сравнения', async () => {
  const me = { staffId: olga.id, role: 'investor', investorPercent: 65, email: null };
  const own = await inv.investorCabinetData(me, new URL(`http://x/?staff=${igor.id}&month=2026-12`), NOW);
  assert.equal(own.investor.id, olga.id, 'чужой кабинет по ссылке не открыть');
  assert.equal(own.canPay, false);
  assert.ok(!own.months.some((m) => m.status === 'compare'));
  const d = await inv.investorCabinetData({ staffId: igor.id, role: 'investor', investorPercent: 60 }, new URL('http://x/?month=2026-11'), NOW);
  assert.deepEqual([d.totals.rent, d.totals.share, d.totals.costs, d.totals.net], [20000, 12000, 2300, 9700]);
  assert.deepEqual(d.rows.find((r) => r.plate === '7001').costItems.map((x) => x.cat).sort(), ['repair', 'wash']);
  assert.doesNotMatch(JSON.stringify(d), /fuel|delivery|Топливо|1500|contact/);
  await assert.rejects(inv.investorCabinetData({ staffId: 999, role: 'manager', investorPercent: null }, new URL('http://x/'), NOW), { status: 403 });
});

test('Сводка, отчёт по машине и выплаты — только владелец и админ', async () => {
  const res = { writeHead() {}, setHeader() {}, end() {} };
  for (const role of ['manager', 'finance', 'investor', 'agent', 'guest', 'service', 'courier']) {
    const s = { staffId: 500, role, email: 'x@test.dev', investorPercent: role === 'investor' ? 50 : null };
    await assert.rejects(inv.investorsSummary(s, {}, res, new URL('http://x/')), { status: 403 }, role);
    await assert.rejects(inv.vehicleReportRoute(s, {}, res, new URL('http://x/?plate=7001')), { status: 403 }, role);
    await assert.rejects(inv.investorPayout(s, {}, res), { status: 403 }, role);
    await assert.rejects(inv.investorPayoutDelete(s, {}, res), { status: 403 }, role);
  }
});

test('Отчёт по машине: все статьи видны, топливо и такси вычтены из допов одной строкой', async () => {
  const r = await inv.vehicleReport('7001', '2026-11-01', '2026-11-30', NOW);
  assert.deepEqual([r.rent, r.extras, r.logistic, r.extrasNet, r.ours], [20000, 1500, 500, 1000, 0]);
  assert.deepEqual([r.investor.share, r.investor.costs, r.investor.net], [12000, 2300, 9700]);
  assert.equal(r.profit, 8000 + 1000, 'наши 40 % аренды и допы без топлива');
  assert.deepEqual(r.costs.map((c) => [c.cat, c.payer, c.thb]).sort(), [['fuel', 'logistic', 500], ['repair', 'investor', 2000], ['wash', 'investor', 300]]);
  assert.equal(r.costsTotal, 2800);
  // Своя машина: ремонт платим мы, инвестора нет
  const own = await inv.vehicleReport('7009', '2026-12-01', '2026-12-31', NOW);
  assert.equal(own.investor, null);
  assert.equal(own.profit, 4000 + 600 - 200 - 700);
  // Машина без записей — нули, а не ошибка
  const none = await inv.vehicleReport('0000', '2026-12-01', '2026-12-31', NOW);
  assert.deepEqual([none.rent, none.profit, none.costs.length, none.firstDay], [0, 0, 0, null]);
});

test('Клиент оплатил повреждение — ремонт не за счёт инвестора', () => {
  const v = listVehicles().find((x) => x.plate === '7003');
  const cols = db.raw.prepare('PRAGMA table_info(op_drafts)').all().filter((c) => c.notnull && c.dflt_value === null && !c.pk).map((c) => c.name);
  const row = { id: 'inv-return-1', status: 'done', form: JSON.stringify({ vehicleId: v.id, deductions: [{ cat: 'damage', thb: '3 000' }] }), done_at: '2026-12-09T05:00:00.000Z' };
  for (const c of cols) row[c] ??= /_at$/.test(c) ? '2026-12-09T05:00:00.000Z' : 'test';
  if (db.raw.prepare('PRAGMA table_info(op_drafts)').all().find((c) => c.name === 'id').type === 'INTEGER') delete row.id;
  run(`INSERT INTO op_drafts (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`, ...Object.values(row));
  expense('2026-12-11', 3500, 'repair', '7003');
  const fix = vehicleEvents('7003').costs.find((c) => c.cat === 'repair');
  assert.deepEqual([fix.thb, fix.covered], [3500, 3000]);
  assert.equal(account(olga).openAmount, 6500 - 500);
});

test('Загрузка: день выдачи и день возврата считаются, пересечения — один раз, закрытая без даты — один день', () => {
  const list = [{ from: '2026-12-01', to: '2026-12-10' }, { from: '2026-12-08', to: '2026-12-12' }, { from: '2026-12-20', to: null }, { from: '2026-11-25', to: '2026-11-30' }];
  assert.equal(rentedDays(list, '2026-12-01', '2026-12-31', '2026-12-24'), 13);
  assert.equal(rentedDays([{ from: '2026-12-22', to: null, active: true }], '2026-12-01', '2026-12-31', '2026-12-24'), 3);
  assert.equal(rentedDays(null, '2026-12-01', '2026-12-31'), 0);
});

test('Прибыль компании: доля инвестора вычтена, расходы инвестора — не наши; остальным — без этой строки', () => {
  const [d] = profitByDay({ from: '2026-11-05', to: '2026-11-05' }, NOW);
  assert.deepEqual([d.revenue, d.expenses, d.investors, d.profit], [21500, 0, 12000, 9500]);
  const [wash] = profitByDay({ from: '2026-11-08', to: '2026-11-08' }, NOW);
  assert.deepEqual([wash.expenses, wash.investors, wash.profit], [300, -300, 0], 'мойку оплатил инвестор');
  const plain = plainProfit(d);
  assert.deepEqual([plain.revenue, plain.expenses, plain.profit, 'investors' in plain], [21500, 0, 21500, false]);
  assert.equal(profitByDay({ from: '2026-10-10', to: '2026-10-10' }, NOW)[0].investors, 0, 'октябрь — до начала расчётов');
});

const scan = () => { const props = []; const hyps = []; pay.invPayProposals(NOW, props, (x) => hyps.push(x.hyp)); return { props, hyps }; };
const post = async (route, body) => {
  let sent = null;
  await route(OWNER, Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } }), { writeHead() {}, setHeader() {}, end(b) { sent = JSON.parse(b); } });
  return sent;
};

test('Выплата из записей бухгалтера: находится сама, в прибыли второй раз не вычитается, отменяется', () => {
  assert.deepEqual(scan(), { props: [], hyps: [] }, 'обычные расходы — не выплаты');
  const before = db.raw.prepare('SELECT count(*) n FROM expenses').get().n;
  const id = expense('2026-12-15', 9700, 'owners', '7001', null, 'November');
  const { props, hyps } = scan();
  assert.equal(hyps.length, 0);
  assert.deepEqual(props.map((p) => [p.rule, p.data.staffId, p.data.pay.thb, p.data.pay.src]), [['inv_plate', igor.id, 9700, `expense:${id}`]]);
  assert.equal(profitByDay({ from: '2026-12-15', to: '2026-12-15' }, NOW)[0].profit, -9700);
  assert.ok(pay.invPayValid(props[0].data));
  assert.ok(pay.invPayApply(props[0].data, { email: null, name: '🔎' }));
  assert.equal(account(igor).debt, 0);
  assert.equal(profitByDay({ from: '2026-12-15', to: '2026-12-15' }, NOW)[0].profit, 0, 'доля уже вычтена — выплата прибыль не уменьшает');
  assert.deepEqual(scan().props, [], 'второй раз не предлагается');
  assert.equal(db.raw.prepare('SELECT count(*) n FROM expenses').get().n, before + 1, 'новых расходов Аналитик не создаёт');
  assert.ok(pay.invPayUndo(props[0].data));
  assert.equal(account(igor).debt, 9700);
  assert.deepEqual(scan().props, [], 'отменили — эту запись больше не предлагаем');
});

test('Кнопка и запись бухгалтера — одна выплата; повтор кнопкой — только с подтверждением', async () => {
  assert.deepEqual(await post(inv.investorPayout, { staffId: igor.id, amount: '4 000', date: '2026-12-16' }), { ok: true });
  const src = expense('2026-12-17', 4000, 'owners', '7002');
  const [p] = scan().props;
  assert.ok(pay.invPayApply(p.data, { name: '🔎' }));
  assert.equal(inv.payoutsOf(igor.id).length, 1, 'связали с внесённой кнопкой');
  assert.equal(inv.payoutBySrc(`expense:${src}`).amount, 4000);
  assert.equal(account(igor).debt, 5700);
  const again = await post(inv.investorPayout, { staffId: igor.id, amount: 4000, date: '2026-12-18' });
  assert.deepEqual(again, { ok: false, same: { date: '2026-12-16', amount: 4000 } });
  await post(inv.investorPayout, { staffId: igor.id, amount: 4000, date: '2026-12-18', force: true });
  assert.equal(inv.payoutsOf(igor.id).length, 2);
  await assert.rejects(post(inv.investorPayout, { staffId: igor.id, amount: 'сто' }), { status: 400 });
});

test('Кому выплата — непонятно: вопрос бухгалтеру; чужая машина и аренда офиса — не выплата инвестору', () => {
  expense('2026-12-18', 1200, 'owners', null, null, 'partner');
  expense('2026-12-18', 5250, 'owners', '7009', null, '70%');
  expense('2026-12-18', 35000, 'owners', null, null, 'office rental');
  expense('2026-12-18', 8000, 'salary', null, 'Igor');
  const { props, hyps } = scan();
  assert.deepEqual(props, []);
  assert.deepEqual(hyps.map((h) => [h.rule, h.data.pay.thb, h.data.best, h.data.people.length]), [['inv_ask', 1200, null, 2]]);
  expense('2026-12-19', 1500, 'owners', null, 'Olga');
  assert.deepEqual(scan().props.map((p) => [p.rule, p.data.staffId]), [['inv_name', olga.id]]);
});

test('Закрытый месяц помнит условия: новый процент прошлые месяцы не меняет', async () => {
  await inv.accrueInvestors(NOW);
  await inv.accrueInvestors(NOW);
  const rows = db.raw.prepare('SELECT month, plate, percent FROM investor_accruals WHERE staff_id = ? ORDER BY plate').all(igor.id).map((r) => ({ ...r }));
  assert.deepEqual(rows, [{ month: '2026-11', plate: '7001', percent: 60 }, { month: '2026-11', plate: '7002', percent: 60 }]);
  saveStaff({ id: igor.id, name: 'Test Igor', roleId: 'investor', investorPercent: '50' }, 'test', { isAdminEmail: () => false });
  const a = account(igor);
  assert.equal(a.since, '2026-11', 'месяц начала остаётся');
  assert.equal(month(a, '2026-11')[1], 12000);
  assert.equal(month(a, '2026-12')[1], 15000);
});

test('Писем и уведомлений инвесторам нет', () => {
  for (const f of ['investor.js', 'investorPayouts.js', 'vehicleMoney.js']) {
    const imports = fs.readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8').split('\n').filter((l) => /^import|await import/.test(l)).join('\n');
    assert.doesNotMatch(imports, /mail|push|notif|telegram|whatsapp|wabot/i, f);
  }
});

test('Разовая правка: счёт с ноября, вторая машина — новому инвестору без почты, повторный запуск ничего не меняет', async () => {
  const third = investor('Test Third', 60);
  run("UPDATE access_staff SET investor_since = '2026-09' WHERE id = ?", third.id);
  car('276', third.id); car('1839', third.id); car('744');
  await fixes.investorsFromNovember499();
  assert.equal(staffById(third.id).investorSince, '2026-11');
  const owner = staffById(listVehicles().find((v) => v.plate === '744').investorId);
  assert.deepEqual([owner.investorPercent, owner.investorSince, owner.email || null], [65, '2026-11', null]);
  const count = () => db.raw.prepare('SELECT count(*) n FROM access_staff').get().n;
  const was = count();
  await fixes.investorsFromNovember499();
  assert.equal(count(), was);
});

/* ---- Ошибки, найденные независимой проверкой: каждая — отдельный случай */

const finReport = (day, ts, expenses) => {
  const cols = db.raw.prepare('PRAGMA table_info(fin_reports)').all().filter((c) => c.notnull && c.dflt_value === null && !c.pk).map((c) => c.name);
  const row = { message_id: `FT_${++n}`, ts, day, status: 'parsed', source: 'test', data: JSON.stringify({ expenses }) };
  for (const c of cols) row[c] ??= 'test';
  return Number(run(`INSERT INTO fin_reports (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`, ...Object.values(row)).lastInsertRowid);
};
const applyAll = () => { const { props, hyps } = scan(); for (const p of props) if (pay.invPayValid(p.data)) pay.invPayApply(p.data, { name: '🔎' }); return { props, hyps }; };
let vera = null;
const paidTo = (p) => inv.payoutsOf(p.id).map((x) => x.amount).sort((a, b) => a - b);

test('Исправленная таблица бухгалтера за тот же день — та же выплата; расход о ней — тоже она, прибыль не меняется дважды', () => {
  vera = investor('Test Vera', 70);
  car('7101', vera.id); car('7102', vera.id);
  const profit = () => profitByDay({ from: '2026-12-10', to: '2026-12-10' }, NOW)[0].profit;
  const was = profit();
  finReport('2026-12-10', '2026-12-10T12:00:00.000Z', [{ amount: 6100, currency: 'THB', plate: '7101', category: 'Partnership' }]);
  assert.equal(applyAll().props.filter((p) => p.data.staffId === vera.id).length, 1);
  finReport('2026-12-10', '2026-12-10T14:00:00.000Z', [{ amount: 90, currency: 'THB', plate: '', category: 'Water' }, { amount: 6100, currency: 'THB', plate: '7101', category: 'Partnership' }]);
  assert.deepEqual(applyAll().props, [], 'та же строка в исправленной таблице');
  assert.equal(profit(), was, 'таблица расходом в «Финансах» не считается');
  const id = expense('2026-12-10', 6100, 'owners', '7101');
  assert.equal(profit(), was - 6100);
  assert.deepEqual(applyAll().props, []);
  assert.deepEqual(paidTo(vera), [6100]);
  assert.equal(inv.payoutBySrc(`expense:${id}`)?.amount, 6100, 'расход связан с выплатой');
  assert.equal(profit(), was, 'доля уже вычтена — выплата прибыль не уменьшает');
});

test('Отмена держится: та же сумма из другого места снова не записывается; удаление — так же', async () => {
  const [p] = inv.payoutsOf(vera.id);
  await post(inv.investorPayoutDelete, { id: p.id });
  assert.deepEqual(paidTo(vera), []);
  assert.ok(!scan().props.some((x) => x.data.staffId === vera.id), 'ни таблица, ни расход больше не предлагаются');
  note('2026-12-11T05:00:00.000Z', 'Expense: 6100 THB owner #7101');
  assert.ok(!scan().props.some((x) => x.data.staffId === vera.id), 'и новое сообщение о тех же деньгах');
});

test('Запись исчезла — через 6 часов убираем и выплату; раньше — нет', () => {
  const id = expense('2026-12-14', 7300, 'owners', '7102');
  applyAll();
  assert.deepEqual(paidTo(vera), [7300]);
  run('DELETE FROM expenses WHERE id = ?', id);
  pay.invPayProposals(NOW, [], () => {});
  assert.deepEqual(paidTo(vera), [7300]);
  pay.invPayProposals(NOW + 7 * 3600000, [], () => {});
  assert.deepEqual(paidTo(vera), []);
});

test('Деньги, отданные в первый месяц, — за время до начала расчётов; назван месяц — решает он', () => {
  const since = '2026-11';
  assert.equal(pay.beforeStart({ day: '2026-11-03', text: 'owner share' }, since), true);
  assert.equal(pay.beforeStart({ day: '2026-11-28', text: 'for November' }, since), false);
  assert.equal(pay.beforeStart({ day: '2026-12-02', text: 'October rest' }, since), true);
  assert.equal(pay.beforeStart({ day: '2026-12-02', text: 'за октябрь и ноябрь' }, since), false);
  assert.equal(pay.beforeStart({ day: '2026-12-02', text: 'you may check' }, since), false);
  assert.equal(pay.beforeStart({ day: '2027-01-04', text: 'December' }, since), false);
  expense('2026-11-04', 5200, 'owners', '7101');
  assert.ok(!scan().props.some((x) => x.data.pay.thb === 5200));
});

test('Два номера одного инвестора — ему; с чужой машиной — вопрос', () => {
  finReport('2026-12-16', '2026-12-16T12:00:00.000Z', [{ amount: 8200, currency: 'THB', plate: '7101, 7102', category: 'Partnership' }, { amount: 8900, currency: 'THB', plate: '7101, 7009', category: 'Partnership' }]);
  const { props, hyps } = scan();
  assert.deepEqual(props.filter((p) => p.data.pay.thb === 8200).map((p) => p.data.staffId), [vera.id]);
  assert.deepEqual(hyps.filter((h) => h.data.pay.thb === 8900).map((h) => h.data.best), [String(vera.id)]);
});

test('Кабинет инвестора: текста расхода нет, владельцу он виден', async () => {
  expense('2026-12-12', 900, 'repair', '7102', null, 'Client John +66000000000');
  const url = new URL('http://x/?month=2026-12');
  const mine = await inv.investorCabinetData({ staffId: vera.id, role: 'investor', investorPercent: 70 }, url, NOW);
  assert.equal(mine.totals.costs, 900);
  assert.doesNotMatch(JSON.stringify(mine), /John|66000000000/);
  const boss = await inv.investorCabinetData({ ...OWNER, staffId: 1 }, new URL(`http://x/?month=2026-12&staff=${vera.id}`), NOW);
  assert.match(JSON.stringify(boss), /John/);
});

test('Остаток аренды — в день доплаты и один раз; не доплатили — не считается; возврат уменьшает аренду', () => {
  const v = investor('Test Late', 50);
  car('7201', v.id); car('7202', v.id);
  const rent = (plate, m) => vehicleEvents(plate).income.filter((x) => x.type === 'rent' && x.day.startsWith(m)).reduce((s, x) => s + x.thb, 0);
  const debtIssue = (plate, ts) => {
    const id = issue(plate, ts, { rent: 20000 }, ts.slice(0, 10), '2026-12-20');
    const row = JSON.parse(db.raw.prepare('SELECT data FROM wa_messages WHERE id = ?').get(id).data);
    row.fields.money.push({ key: 'left', label: 'Left amount', amounts: [{ amount: 10000, currency: 'THB' }], text: 'Left amount: 10000 thb' });
    run('UPDATE wa_messages SET data = ? WHERE id = ?', JSON.stringify(row), id);
  };
  debtIssue('7201', '2026-11-25T05:00:00.000Z');
  assert.equal(rent('7201', '2026-11'), 10000, 'получили половину');
  assert.equal(rent('7201', '2026-12'), 0);
  issue('7201', '2026-12-03T05:00:00.000Z', { rent: 10000 }, '2026-11-25', '2026-12-20', 'payment');
  assert.deepEqual([rent('7201', '2026-11'), rent('7201', '2026-12')], [10000, 10000], 'остаток — в декабре, всего 20 000');
  expense('2026-12-08', 1500, 'refunds', '7201', null, 'returned earlier');
  assert.equal(rent('7201', '2026-12'), 8500);
  assert.ok(!vehicleEvents('7201').costs.some((c) => c.cat === 'refunds'));
});

test('Баланс компании: долг инвесторам — пассив, уменьшает капитал и свободные деньги; текущий месяц — ещё не долг', async () => {
  const { computeBalance, snapshotYesterday } = await import('../src/balance.js');
  const p = investor('Test Debt', 60);
  car('7301', p.id);
  const before = await computeBalance('2026-12-20', NOW);
  issue('7301', '2026-11-12T05:00:00.000Z', { rent: 10000 }, '2026-11-12', '2026-11-15');
  issue('7301', '2026-12-12T05:00:00.000Z', { rent: 20000 }, '2026-12-12', '2026-12-18');
  const b = await computeBalance('2026-12-20', NOW);
  assert.equal(b.liab.investors - before.liab.investors, 6000, 'только закрытый ноябрь');
  const mine = b.liab.investorList.find((x) => x.name === 'Test Debt');
  assert.deepEqual([mine.debt, mine.open, mine.months], [6000, 12000, [{ month: '2026-11', left: 6000 }]]);
  assert.equal(b.liab.total, b.liab.deposits + b.liab.prepaid + b.liab.agents + b.liab.investors + b.liab.loans);
  assert.equal(b.free, b.money.total - b.liab.deposits - b.liab.prepaid - b.liab.agents - b.liab.investors);
  assert.equal(b.equity, b.money.total + b.recv.total - b.recv.old + b.vehicles.total - b.liab.total);
  await post(inv.investorPayout, { staffId: p.id, amount: 6000, date: '2026-12-19' });
  assert.equal((await computeBalance('2026-12-20', NOW)).liab.investors, before.liab.investors, 'выплатили — долга нет');
  // Снимок последнего дня месяца делается уже в новом месяце: декабрь в нём — долг
  const slim = await snapshotYesterday(Date.parse('2027-01-01T01:00:00+07:00'));
  assert.equal(slim.day, '2026-12-31');
  assert.ok(slim.liab.investors >= 12000);
  assert.deepEqual(slim.liab.investorList, []);
});
