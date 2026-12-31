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
const { vehicleEvents, payerOf, rentedDays, rentalOf, vehicleCalendars } = await import('../src/vehicleMoney.js');
const { invalidateDeals } = await import('../src/deals.js');
const { invalidateStatuses } = await import('../src/vehicleStatus.js');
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
note('2026-11-08T05:00:00.000Z', 'Expense: 300 THB insurance #7001');
// Мойка — наша (решение владельца 29.12): в расчёт инвестора не входит
note('2026-12-09T05:00:00.000Z', 'Expense: 250 THB car wash #7002');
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

test('Кто платит расход: ремонт, запчасти, страховка, техосмотр, налог — инвестор; мойка — мы; топливо и такси — нигде', () => {
  for (const [cat, text] of [['repair', ''], ['insurance', ''], ['tax', ''], ['other', 'new battery'], ['other', 'техосмотр'], ['wash', 'New battery']]) assert.equal(payerOf(cat, text), 'investor', `${cat} ${text}`);
  assert.equal(payerOf('wash', 'car wash'), 'us');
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
  assert.equal(own.preview, false);
  assert.ok(!own.months.some((m) => m.status === 'compare'));
  const d = await inv.investorCabinetData({ staffId: igor.id, role: 'investor', investorPercent: 60 }, new URL('http://x/?month=2026-11'), NOW);
  assert.deepEqual([d.totals.rent, d.totals.share, d.totals.costs, d.totals.net], [20000, 12000, 2300, 9700]);
  const r = d.rows.find((x) => x.plate === '7001');
  assert.deepEqual(r.lines.map((x) => [x.day, x.type, x.cat || '', x.investor]), [['2026-11-05', 'rent', '', 12000], ['2026-11-06', 'cost', 'repair', -2000], ['2026-11-08', 'cost', 'insurance', -300]]);
  assert.ok(r.lines.every((x) => !('ours' in x) && !('text' in x) && !('cardId' in x)), 'наших денег, комментариев и карточек в ответе нет');
  assert.ok(r.spans.every((x) => !('id' in x)));
  assert.doesNotMatch(JSON.stringify(d), /fuel|delivery|Топливо|1500|contact|"ours"/);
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
  assert.deepEqual(r.costs.map((c) => [c.cat, c.payer, c.thb]).sort(), [['fuel', 'logistic', 500], ['insurance', 'investor', 300], ['repair', 'investor', 2000]]);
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

test('Франшиза страховой: инвестору не вычитается, а деньги клиента за неё не закрывают чужой ремонт', async () => {
  const v = listVehicles().find((x) => x.plate === '7003');
  const report = () => inv.vehicleReport('7003', '2026-12-01', '2026-12-31', NOW);
  const nums = (r) => [r.investor.net, r.investor.covered, r.profit];
  const before = nums(await report());
  const ex = expense('2026-12-08', 2000, 'repair', '7003', null, 'Insurance deductable');
  const [net, covered, profit] = nums(await report());
  assert.deepEqual([net, covered, profit], [before[0], before[1], before[2] - 2000], 'клиент ещё не заплатил — расход наш');
  // Копия готовой операции «Возврат»: клиент заплатил ровно франшизу
  const base = db.raw.prepare(`SELECT * FROM op_drafts WHERE form LIKE '%"damage"%' ORDER BY rowid DESC LIMIT 1`).get();
  const row = { ...base, form: JSON.stringify({ vehicleId: v.id, deductions: [{ cat: 'damage', thb: '2 000' }] }) };
  if (typeof row.id === 'number') delete row.id; else row.id = 'inv-return-2';
  const id = run(`INSERT INTO op_drafts (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`, ...Object.values(row)).lastInsertRowid;
  assert.deepEqual(nums(await report()), before, 'деньги клиента закрыли франшизу: ни мы, ни инвестор не платим');
  run('DELETE FROM op_drafts WHERE rowid = ?', id);
  run('DELETE FROM expenses WHERE id = ?', ex);
});

test('Загрузка: день выдачи и день возврата считаются, пересечения — один раз, брони и ремонты — не аренда', () => {
  const rent = (from, to) => ({ kind: 'rent', from, to });
  const list = [rent('2026-12-01', '2026-12-10'), rent('2026-12-08', '2026-12-12'), rent('2026-11-25', '2026-11-30'), { kind: 'booking', from: '2026-12-14', to: '2026-12-20' }, { kind: 'service', from: '2026-12-21', to: '2026-12-22' }];
  assert.equal(rentedDays(list, '2026-12-01', '2026-12-31'), 12);
  assert.equal(rentedDays(null, '2026-12-01', '2026-12-31'), 0);
});

test('Календарь машины — из карточек; из Автопроката — только аренды, которых в карточках нет', async () => {
  const v = listVehicles().find((x) => x.plate === '7001');
  const wsCols = db.raw.prepare('PRAGMA table_info(ws_rent_history)').all().filter((c) => c.notnull && c.dflt_value === null).map((c) => c.name);
  const ws = (from, to) => {
    const row = { plate_key: '7001', seg_from: `${from}T05:00:00.000Z`, seg_to: `${to}T05:00:00.000Z` };
    for (const c of wsCols) row[c] ??= `t${++n}`;
    run(`INSERT INTO ws_rent_history (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`, ...Object.values(row));
  };
  ws('2026-08-01', '2026-08-03'); // карточки нет — берём
  ws('2026-09-20', '2026-10-12'); // началась задолго до карточки — берём дни до неё
  ws('2026-11-03', '2026-11-14'); // та же аренда, разошлись на два дня — верим карточке
  invalidateStatuses(); invalidateDeals();
  const spans = await (await vehicleCalendars(NOW))({ id: v.id, plate: v.plate });
  assert.deepEqual(spans.filter((x) => x.ws).map((x) => [x.from, x.to]), [['2026-08-01', '2026-08-03'], ['2026-09-20', '2026-10-09']]);
  const own = spans.filter((x) => !x.ws && x.kind === 'rent');
  assert.deepEqual(own.map((x) => x.from), ['2026-10-10', '2026-11-05', '2026-12-01']);
  assert.ok(own.every((x) => x.id), 'у карточки есть номер');
  // Оплата привязывается к аренде рядом — и ведёт в её карточку
  assert.deepEqual(rentalOf({ day: '2026-11-04', from: null }, spans), { from: '2026-11-05', to: own[1].to, id: own[1].id });
  assert.equal(rentalOf({ day: '2026-12-01', from: '2026-12-01', to: '2026-12-10' }, spans).id, own[2].id);
  run("DELETE FROM ws_rent_history WHERE plate_key = '7001'");
});

test('«Финансы»: каждое движение — сколько инвестору и сколько нам; суммы строк сходятся с расчётом и с отчётом по машине', async () => {
  let d = null;
  const res = { writeHead() {}, setHeader() {}, end(b) { d = JSON.parse(b); } };
  await inv.investorsSummary(OWNER, {}, res, new URL(`http://x/?from=2026-10-01&to=2026-12-31`), NOW);
  let rows = 0;
  for (const p of d.investors) {
    for (const r of p.rows) {
      const rep = await inv.vehicleReport(r.plate, '2026-10-01', '2026-12-31', NOW);
      assert.equal(r.lines.reduce((s, x) => s + x.investor, 0), r.net, `${r.plate}: инвестору`);
      assert.equal(r.lines.reduce((s, x) => s + x.ours, 0), r.ours, `${r.plate}: нам`);
      assert.deepEqual([rep.profit, rep.investor.net, rep.rentedDays], [r.ours, r.net, r.rentedDays], `${r.plate}: отчёт по машине`);
      rows += 1;
    }
  }
  assert.ok(rows >= 3);
  const r = d.investors.find((p) => p.id === igor.id).rows.find((x) => x.plate === '7001');
  const day = r.lines.filter((x) => x.day === '2026-11-05').map((x) => [x.type, x.investor, x.ours]);
  assert.deepEqual(day, [['rent', 12000, 8000], ['extras', 0, 1500]]);
  assert.deepEqual(r.lines.filter((x) => x.cat === 'fuel').map((x) => [x.investor, x.ours]), [[0, -500]], 'топливо — наше');
  // Ремонт, часть которого оплатил клиент: инвестору — остаток, клиентское прошло через нас
  const fix = d.investors.find((p) => p.id === olga.id).rows[0].lines;
  assert.deepEqual(fix.filter((x) => x.type === 'damage' || x.cat === 'repair').map((x) => [x.type, x.investor, x.ours]), [['damage', 0, 3000], ['cost', -500, -3000]]);
});

test('Минус обнуляем (условие) — он наш: «нам» меньше на эту сумму', async () => {
  const z = investor('Test Zero', 50);
  run("UPDATE access_staff SET investor_negative = 'zero' WHERE id = ?", z.id);
  car('7401', z.id);
  expense('2026-12-04', 700, 'repair', '7401');
  let d = null;
  await inv.investorsSummary(OWNER, {}, { writeHead() {}, setHeader() {}, end(b) { d = JSON.parse(b); } }, new URL('http://x/?month=2026-12'), NOW);
  const r = d.investors.find((p) => p.id === z.id).rows[0];
  assert.deepEqual([r.net, r.amount, r.ours], [-700, 0, -700]);
  assert.equal((await inv.vehicleReport('7401', '2026-12-01', '2026-12-31', NOW)).profit, -700);
  run('UPDATE fleet_vehicles SET investor_id = NULL WHERE plate = ?', '7401');
});

test('Прибыль компании: доля инвестора вычтена, расходы инвестора — не наши; остальным — без этой строки', () => {
  const [d] = profitByDay({ from: '2026-11-05', to: '2026-11-05' }, NOW);
  assert.deepEqual([d.revenue, d.expenses, d.investors, d.profit], [21500, 0, 12000, 9500]);
  const [ins] = profitByDay({ from: '2026-11-08', to: '2026-11-08' }, NOW);
  assert.deepEqual([ins.expenses, ins.investors, ins.profit], [300, -300, 0], 'страховку оплатил инвестор');
  const [wash] = profitByDay({ from: '2026-12-09', to: '2026-12-09' }, NOW);
  assert.deepEqual([wash.expenses, wash.investors, wash.profit], [250, 0, -250], 'мойка — наш расход');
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

test('Комментарий расхода: в «Финансах» виден, инвестору — нет; «Глазами инвестора» — ровно его кабинет', async () => {
  expense('2026-12-12', 900, 'repair', '7102', null, 'Client John +66000000000');
  const url = new URL('http://x/?month=2026-12');
  const mine = await inv.investorCabinetData({ staffId: vera.id, role: 'investor', investorPercent: 70 }, url, NOW);
  assert.equal(mine.totals.costs, 900);
  assert.doesNotMatch(JSON.stringify(mine), /John|66000000000/);
  const eye = await inv.investorCabinetData({ ...OWNER, staffId: 1 }, new URL(`http://x/?month=2026-12&staff=${vera.id}`), NOW);
  assert.equal(eye.preview, true);
  assert.deepEqual({ ...eye, preview: false }, mine);
  let d = null;
  await inv.investorsSummary(OWNER, {}, { writeHead() {}, setHeader() {}, end(b) { d = JSON.parse(b); } }, url, NOW);
  assert.match(JSON.stringify(d.investors.find((p) => p.id === vera.id)), /John/);
});

test('Разовая правка: аренда 744 в ноябре — по брони, забрали 21.11; второй запуск и чужая правка ничего не меняют', async () => {
  const id = 'x:94d6eb2faccf69188a5032b1';
  const v = listVehicles().find((x) => x.plate === '744') || car('744');
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', '2026-11-21T03:36:53.000Z', 'm@c.us', 'Tester', 'To pick up the car', 'pickup_task', 'ok', ?)", id, JSON.stringify({ plates: [{ plate: '744', role: 'main' }], fields: { contact: '+66000000001' } }));
  run("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, '744', 'main')", id);
  issue('744', '2026-11-30T11:01:00.000Z', { rent: 10780 }, '2026-11-30', '2026-12-11');
  const rents = async () => {
    invalidateStatuses(); invalidateDeals();
    return (await (await vehicleCalendars(NOW))({ id: v.id, plate: '744' })).filter((x) => x.kind === 'rent').map((x) => [x.from, x.to]);
  };
  const income = JSON.stringify(vehicleEvents('744'));
  assert.deepEqual((await rents())[0], ['2026-11-21', '2026-11-30'], 'задание забрать машину стало началом аренды');
  await fixes.rent744November525();
  assert.deepEqual((await rents()).slice(0, 2), [['2026-11-08', '2026-11-21'], ['2026-11-30', (await rents())[1][1]]]);
  assert.equal(JSON.stringify(vehicleEvents('744')), income, 'деньги те же');
  const events = () => db.raw.prepare("SELECT count(*) n FROM vehicle_events WHERE plate = '744'").get().n;
  const was = events();
  await fixes.rent744November525();
  assert.equal(events(), was);
});

test('Разовая правка: две аренды 276, записанные одной, — отдельно; бронь второй снова выдана, деньги те же', async () => {
  const v = listVehicles().find((x) => x.plate === '276') || car('276');
  const wa = (id, ts, kind, text, fields) => {
    run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'm@c.us', 'Tester', ?, ?, 'ok', ?)", id, ts, text, kind, JSON.stringify({ plates: [{ plate: '276', role: 'main' }], fields }));
    run("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, '276', 'main')", id);
  };
  const [first, second] = ['+66 80 000 0001', '+66 80 000 0002'];
  wa('x:a16abb01aea7cbbac5b7346f', '2026-10-08T06:45:06.000Z', 'issue', `Rented\n${first}`, { from: '2026-10-08', to: '2026-10-11', contact: first });
  wa('x:7a31824efaf36b16aaf8b513', '2026-10-11T04:45:45.000Z', 'pickup_task', `To pick up the car\n${first}`, { contact: first });
  wa('x:ca56221be16590707e996935', '2026-11-08T11:23:07.000Z', 'booking', `Booking & self pick up\nContact\n${second}`, { from: '2026-11-09', to: '2026-11-12', contact: second });
  wa('x:aa81ac5544d0cb1ab18a158e', '2026-11-12T10:39:50.000Z', 'return', `Accepted\n${second}`, { contact: second });
  const cancelId = Number(run(`INSERT INTO booking_cancels (ref_key, refs, plate_key, plate, date_from, date_to, reason, comment, by_email, by_name, at)
    VALUES ('group:x:ca56221be16590707e996935:276', '[]', '276', '276', '2026-11-09', '2026-11-12', 'other', 'Не выдана', 'ai:analyst', 'Аналитик', '2026-12-25T07:17:57.623Z')`).lastInsertRowid);
  const cards = async () => {
    invalidateStatuses(); invalidateDeals();
    const { dealsOfVehicle } = await import('../src/deals.js');
    return dealsOfVehicle(v.id).cards.map((c) => [c.kind, c.state, c.span.from.slice(0, 10), c.span.to.slice(0, 10)]).sort((a, b) => a[2].localeCompare(b[2]) || a[0].localeCompare(b[0]));
  };
  const rents = (list) => list.filter((c) => c[0] === 'rent');
  assert.deepEqual(rents(await cards()), [['rent', 'closed', '2026-10-08', '2026-11-12']], 'до правки — одна аренда');
  const actionId = Number(run(`INSERT INTO analyst_actions (at, rule, kind, state, target, key, data, confidence) VALUES ('2026-12-25T07:17:57.771Z', 'booking_unissued', 'bookans', 'applied', 'car:276', ?, ?, 95)`,
    'stale:276:2026-11-09:group:x:ca56221be16590707e996935', JSON.stringify({ mode: 'stale', plate: '276', vehicleId: v.id, from: '2026-11-09', to: '2026-11-12', undo: { ops: [], cancelIds: [cancelId], undone: [], gone: null } })).lastInsertRowid);
  const income = JSON.stringify(vehicleEvents('276'));
  await fixes.splitRent276On527();
  const after = await cards();
  assert.deepEqual(rents(after), [['rent', 'closed', '2026-10-08', '2026-10-11'], ['rent', 'closed', '2026-11-09', '2026-11-12']]);
  assert.deepEqual(after.filter((c) => c[0] === 'booking').map((c) => c[1]), ['issued'], 'бронь выдана');
  assert.equal(db.raw.prepare('SELECT state FROM analyst_actions WHERE id = ?').get(actionId).state, 'undone');
  assert.equal(JSON.stringify(vehicleEvents('276')), income, 'деньги те же');
  await fixes.splitRent276On527();
  db.setSetting('fix:split-rent-276-527', '');
  await fixes.splitRent276On527();
  assert.deepEqual(await cards(), after, 'уже разделили — ничего не меняем');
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

test('Счёт с середины месяца: деньги и расходы до этого дня не входят ни в долг, ни в кабинет, ни в прибыль', async () => {
  const mid = investor('Test Mid', 65);
  run("UPDATE access_staff SET investor_since = '2026-11-15' WHERE id = ?", mid.id);
  const before = [...(await inv.investorShareByDay('2026-11-01', '2026-12-31', NOW)).entries()];
  car('7050', mid.id);
  issue('7050', '2026-11-10T05:00:00.000Z', { rent: 9000 }, '2026-11-10', '2026-11-14');
  note('2026-11-14T05:00:00.000Z', 'Expense: 700 THB repair #7050');
  issue('7050', '2026-11-15T05:00:00.000Z', { rent: 10000 }, '2026-11-15', '2026-11-20');
  note('2026-11-20T05:00:00.000Z', 'Expense: 500 THB insurance #7050');
  issue('7050', '2026-12-01T05:00:00.000Z', { rent: 2000 }, '2026-12-01', '2026-12-02');
  const acc = account(mid);
  assert.deepEqual([acc.since, acc.start, acc.compare], ['2026-11', '2026-11-15', '2026-10']);
  assert.deepEqual(month(acc, '2026-11'), [10000, 6500, 500, 6000, 6000, 'debt']);
  assert.deepEqual([acc.debt, acc.openAmount], [6000, 1300]);
  // Кабинет: ноябрь — с 15-го, раньше инвестор не видит
  const me = { staffId: mid.id, role: 'agent', investorPercent: 65 };
  const d = await inv.investorCabinetData(me, new URL('http://x/?month=2026-11'), NOW);
  assert.deepEqual([d.period.from, d.period.to, d.period.month, d.period.days, d.first, d.investor.start], ['2026-11-15', '2026-11-30', '2026-11', 16, '2026-11', '2026-11-15']);
  assert.deepEqual([d.totals.rent, d.totals.costs, d.totals.net], [10000, 500, 6000]);
  const year = await inv.investorCabinetData(me, new URL('http://x/?from=2026-01-01&to=2026-12-31'), NOW);
  assert.deepEqual([year.period.from, year.totals.rent], ['2026-11-15', 12000]);
  // Прибыль компании: доля вычитается с 15 ноября
  const after = inv.investorShareByDay('2026-11-01', '2026-12-31', NOW);
  const was = new Map(before);
  assert.equal(after.get('2026-11-10') || 0, was.get('2026-11-10') || 0);
  assert.equal(after.get('2026-11-14') || 0, was.get('2026-11-14') || 0);
  assert.equal((after.get('2026-11-15') || 0) - (was.get('2026-11-15') || 0), 6500);
  // Закрытие месяца запоминает суммы с того же дня; выплата, отданная до начала, долг не гасит
  await inv.accrueInvestors(NOW);
  assert.deepEqual({ ...db.raw.prepare("SELECT revenue, share, amount FROM investor_accruals WHERE staff_id = ? AND month = '2026-11'").get(mid.id) }, { revenue: 10000, share: 6500, amount: 6000 });
  run("INSERT INTO investor_payouts (staff_id, amount, paid_on, by_email, by_name, created_at) VALUES (?, 1000, '2026-11-14', 't', 't', '2026-11-14T00:00:00.000Z')", mid.id);
  assert.equal(account(mid).debt, 6000);
  run("INSERT INTO investor_payouts (staff_id, amount, paid_on, by_email, by_name, created_at) VALUES (?, 1000, '2026-12-05', 't', 't', '2026-12-05T00:00:00.000Z')", mid.id);
  assert.equal(account(mid).debt, 5000);
});

/* ---- Начало расчётов в будущем (решение владельца 26.12: машины отметили заранее, считаем с 1 января) */

let pavel = null;
const JAN = Date.parse('2027-01-20T05:00:00.000Z');

test('Запись бухгалтера о выплате по день сверки включительно — уже в остатке: второй раз выплатой не считается', () => {
  run("UPDATE access_staff SET investor_checked_on = '2026-12-19' WHERE id = ?", igor.id);
  const old = expense('2026-12-19', 2345, 'owners', '7001');
  assert.deepEqual(scan().props.filter((p) => p.data.pay.src === `expense:${old}`), []);
  // После сверки — выплата, даже в том же месяце и за прошлый
  const fresh = expense('2026-12-20', 2346, 'owners', '7001', null, 'November');
  assert.deepEqual(scan().props.filter((p) => p.data.staffId === igor.id).map((p) => p.data.pay.src), [`expense:${fresh}`]);
  run('DELETE FROM expenses WHERE id IN (?, ?)', old, fresh);
  run('UPDATE access_staff SET investor_checked_on = NULL WHERE id = ?', igor.id);
});

test('Начало впереди: до него машина наша — доли, долга и вычета из прибыли нет, в кабинете только машины и дата', async () => {
  pavel = investor('Test Pavel', 65);
  run("UPDATE access_staff SET investor_since = '2027-01', created_at = '2026-12-18T05:00:00.000Z' WHERE id = ?", pavel.id);
  car('7020', pavel.id);
  issue('7020', '2026-12-10T05:00:00.000Z', { rent: 10000, delivery: 1000 }, '2026-12-10', '2026-12-14');
  note('2026-12-11T05:00:00.000Z', 'Expense: 700 THB repair #7020');
  invalidateDeals(); invalidateStatuses();
  const p = staffById(pavel.id);
  assert.equal(p.createdAt, '2026-12-18T05:00:00.000Z');
  assert.deepEqual(inv.investorBrief(p.id, NOW), { id: p.id, name: 'Test Pavel', percent: 65, start: '2027-01-01', checked: null, upcoming: true, month: '2026-12', rent: 10000, expected: 0, debt: 0, debtFrom: null, advance: 0 });
  const d = await inv.investorCabinetData({ staffId: p.id, role: 'investor', investorPercent: 65 }, new URL('http://x/'), NOW);
  assert.deepEqual([d.upcoming, d.rows.length, d.fleet.map((x) => x.plate), d.totals.rent], [true, 0, ['7020'], 0]);
  const shares = inv.investorShareByDay('2026-12-10', '2026-12-10', NOW);
  assert.equal(JSON.stringify(shares instanceof Map ? [...shares.values()] : shares).includes('6500'), false);
  // Отчёт по машине за декабрь: всё наше, инвестор — строкой с датой начала
  const r = await inv.vehicleReport('7020', '2026-12-01', '2026-12-31', NOW);
  assert.equal(r.investor, null);
  assert.deepEqual(r.investorFrom, { name: 'Test Pavel', percent: 65, start: '2027-01-01' });
  assert.equal(r.profit, 10000 + 1000 - 700);
});

test('Расчёты начались: декабрь остаётся нашим, январь — по доле', async () => {
  issue('7020', '2027-01-05T05:00:00.000Z', { rent: 20000 }, '2027-01-05', '2027-01-09');
  note('2027-01-06T05:00:00.000Z', 'Expense: 1000 THB repair #7020');
  invalidateDeals(); invalidateStatuses();
  const b = inv.investorBrief(pavel.id, JAN);
  assert.deepEqual([b.upcoming, b.month, b.rent, b.expected, b.debt], [false, '2027-01', 20000, 12000, 0]);
  const d = await inv.investorCabinetData({ staffId: pavel.id, role: 'investor', investorPercent: 65 }, new URL('http://x/'), JAN);
  assert.deepEqual([d.upcoming, d.totals.rent, d.totals.share, d.totals.costs], [false, 20000, 13000, 1000]);
  assert.ok(!d.months.some((m) => m.month < '2027-01' && m.amount), 'декабрьской аренды в кабинете нет');
  const both = await inv.vehicleReport('7020', '2026-12-01', '2027-01-31', JAN);
  assert.equal(both.profit, 10000 + 1000 - 700 + 7000, 'декабрь целиком наш, из января — 35 %');
  // У инвесторов, которых завели после начала, отчёт прежний
  assert.equal((await inv.vehicleReport('7001', '2026-11-01', '2026-11-30', NOW)).investorFrom ?? null, null);
});

test('Строка инвестора в «Парке» — только владельцу и админу', () => {
  const res = { writeHead(s) { this.status = s; }, setHeader() {}, end(b) { this.body = b; } };
  for (const role of ['manager', 'finance', 'investor', 'agent', 'guest', 'service', 'courier']) assert.throws(() => inv.investorBriefRoute({ role }, {}, res, new URL(`http://x/?id=${pavel.id}`)), { status: 403 }, role);
  inv.investorBriefRoute(OWNER, {}, res, new URL(`http://x/?id=${pavel.id}`));
  assert.equal(JSON.parse(res.body).name, 'Test Pavel');
  assert.throws(() => inv.investorBriefRoute(OWNER, {}, res, new URL('http://x/?id=9999')), { status: 404 });
});
