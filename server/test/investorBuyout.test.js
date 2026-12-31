// Компания выкупила машину у инвестора (решение владельца 31.12): прошлые месяцы остаются в его расчёте, аренда и расходы — до своих
// последних дней, цена — отдельной строкой; дальше машина наша. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tempDataDir } from './helpers.js';

const dir = tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { saveStaff, staffById } = await import('../src/access.js');
const { saveVehicle, listVehicles } = await import('../src/fleetStore.js');
const { saveLedger } = await import('../src/investorLedger.js');
const inv = await import('../src/investor.js');
const book = await import('../src/investorBook.js');
const { ownValues, fleetValue } = await import('../src/vehicleValues.js');
const { investorBuyout806 } = await import('../src/oneOffFixes.js');
const push = await import('../src/push.js');

const NOW = Date.parse('2026-12-20T05:00:00.000Z');
const NEW_YEAR = Date.parse('2027-01-05T05:00:00.000Z');
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const OWNER = { email: 'owner@test.dev', name: 'Владелец', role: 'owner' };
const petr = saveStaff({ name: 'Test Petr', roleId: 'investor', investorPercent: '65' }, 'test', { isAdminEmail: () => false });
run("UPDATE access_staff SET investor_since = '2026-09-01' WHERE id = ?", petr.id);
const car = (plate, model, own) => {
  saveVehicle({ plate, type: 'car', brand: 'Test', model, year: '2020', color: 'белый' }, 'admin@test');
  if (own) run('UPDATE fleet_vehicles SET investor_id = ? WHERE plate = ?', petr.id, plate);
};
car('8201', 'Pickup', true); car('8202', 'Cross', true); car('8203', 'Ours', false);

const rent = (plate, day, thb, from, to) => ({ plate, day, type: 'rent', thb, from, to, origin: 'acc' });
const cost = (plate, day, thb, text) => ({ plate, day, type: 'cost', cat: 'repair', thb, text, origin: 'acc' });
saveLedger({
  from: '2026-09-01', to: '2026-12-15', by: 'тест', rows: [
    rent('8201', '2026-09-05', 10000, '2026-09-05', '2026-09-15'), cost('8201', '2026-10-03', 2000, 'Замена шин'),
    rent('8201', '2026-10-29', 6000, '2026-10-29', '2026-11-05'), rent('8201', '2026-11-10', 8000, '2026-11-10', '2026-11-20'),
    cost('8201', '2026-11-15', 3000, 'Тормозные колодки'), cost('8201', '2026-12-02', 1000, 'Замена масла'), rent('8202', '2026-11-02', 4000, '2026-11-02', '2026-11-05')
  ]
});
const BUYOUT = { plate: '8201', day: '2026-11-01', thb: 100000, rentTo: '2026-10-28', costsTo: '2026-11-30' };
const account = (now = NOW) => inv.investorAccount(staffById(petr.id), now);
const month = (acc, m) => acc.months.find((x) => x.month === m);
const url = (from, to) => new URL(`http://x/?from=${from}&to=${to}`);
const summary = async (from, to, now = NOW) => {
  let body = '';
  await inv.investorsSummary(OWNER, {}, { writeHead() {}, end(x) { body = x; }, setHeader() {} }, url(from, to), now);
  return JSON.parse(body).investors[0];
};

// Прошлые месяцы закрыты ещё с машиной — как и было на сервере
await inv.accrueInvestors(NOW);
const before = account();

test('Ошибочный выкуп не записываем: чужая машина, пустая цена, перепутанные даты', () => {
  for (const x of [{ ...BUYOUT, plate: '8203' }, { ...BUYOUT, thb: 0 }, { ...BUYOUT, rentTo: '2026-12-01' }, { ...BUYOUT, day: 'вчера' }]) assert.throws(() => inv.buyFromInvestor(x, OWNER));
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM investor_exits').get().n, 0);
  assert.ok(listVehicles().find((v) => v.plate === '8201').investorId);
});

test('Выкуп: аренда и расходы до своих дней, цена — сверху; прошлые месяцы не меняются', () => {
  assert.equal(before.balance, 6500 - 2000 + 3900 + 5200 - 3000 + 2600, 'до выкупа — как раньше');
  assert.equal(before.openAmount, -1000);
  inv.buyFromInvestor(BUYOUT, OWNER);
  const acc = account();
  assert.deepEqual([month(acc, '2026-09').amount, month(acc, '2026-10').amount], [6500, -2000], 'аренда от 29.10 — уже наша');
  assert.deepEqual([month(acc, '2026-11').share, month(acc, '2026-11').costs, month(acc, '2026-11').sale, month(acc, '2026-11').amount], [2600, 3000, 100000, 99600]);
  assert.equal(acc.openAmount, 0, 'декабрьский расход — наш');
  assert.equal(acc.balance, 6500 - 2000 - 3000 + 2600 + 100000);
  assert.throws(() => inv.buyFromInvestor(BUYOUT, OWNER), 'второй раз — нельзя');
});

test('Декабрь закрыли вместе с выкупленной машиной — в расчёт она всё равно не вернётся', async () => {
  run("INSERT INTO investor_accruals (staff_id, month, plate, model, revenue, repair, other, loan, profit, percent, amount, at, share, rule) VALUES (?, '2026-12', '8201', 'Test Pickup', 0, 1000, 0, 0, -1000, 65, -1000, '2027-01-01', 0, 'carry')", petr.id);
  assert.ok(!inv.termsOf(staffById(petr.id), '2026-12').some((t) => t.plate === '8201'));
  assert.equal(month(account(NEW_YEAR), '2026-12').amount, 0);
  assert.equal(month(account(NEW_YEAR), '2027-01').amount, 0);
  run("DELETE FROM investor_accruals WHERE month = '2026-12'");
});

test('«Финансы»: строка выкупа и наша аренда видны; инвестору — только его дни', async () => {
  const p = await summary('2026-10-01', '2026-11-30');
  const pick = p.rows.find((r) => r.plate === '8201');
  assert.deepEqual([pick.rent, pick.costs, pick.sale, pick.net], [0, 5000, 100000, 95000]);
  assert.deepEqual(pick.lines.filter((x) => x.type === 'sale').map((x) => [x.day, x.investor, x.ours, x.rentTo, x.costsTo]), [['2026-11-01', 100000, 0, '2026-10-28', '2026-11-30']]);
  assert.deepEqual(pick.lines.filter((x) => x.bought).map((x) => [x.day, x.investor, x.ours]), [['2026-10-29', 0, 6000], ['2026-11-10', 0, 8000]]);
  assert.equal(p.totals.amount, 2600 + 95000);
  assert.equal(p.months.find((m) => m.month === '2026-11').sale, 100000);

  const own = await inv.investorCabinetData({ staffId: petr.id, investorPercent: 65, role: 'investor' }, url('2026-10-01', '2026-11-30'), NOW);
  assert.ok(!own.fleet.some((v) => v.plate === '8201'), 'в «моих машинах» её больше нет');
  const row = own.rows.find((r) => r.plate === '8201');
  assert.deepEqual(row.lines.map((x) => [x.type, x.investor]), [['cost', -2000], ['sale', 100000], ['cost', -3000]]);
  assert.ok(row.spans.every((s) => s.from <= '2026-10-28' && s.to <= '2026-10-28'));
  assert.doesNotMatch(JSON.stringify(own), /2026-10-29|2026-11-10|"ours"/, 'наших аренд он не видит');
  assert.ok(!(await summary('2026-12-01', '2026-12-20')).rows.some((r) => r.plate === '8201'));
});

test('Отчёт по машине: до выкупа — с инвестором, после — вся наша; цена не входит в прибыль', async () => {
  const autumn = await inv.vehicleReport('8201', '2026-09-01', '2026-11-30', NOW);
  assert.deepEqual([autumn.investor.share, autumn.investor.costs, autumn.rent], [6500, 5000, 24000]);
  assert.equal(autumn.profit, 24000 - 6500);
  assert.deepEqual(autumn.capital.map((c) => [c.cat, c.thb]), [['buyout', 100000]]);
  assert.equal(autumn.bought.day, '2026-11-01');
  const december = await inv.vehicleReport('8201', '2026-12-01', '2026-12-20', NOW);
  assert.equal(december.investor, null);
  assert.equal(december.profit, -1000);
});

test('Баланс: машина наша с дня выкупа, раньше — инвестора', () => {
  assert.ok(!inv.investorPlateKeys().has('8201') && !inv.investorPlateKeys('2026-11-01').has('8201'));
  assert.ok(inv.investorPlateKeys('2026-10-31').has('8201') && inv.investorPlateKeys().has('8202'));
  assert.ok(fleetValue(NOW, '2026-10').investors.count > fleetValue(NOW, '2026-12').investors.count);
});

test('Excel: колонка «Выкуп машины», формулы и сравнение с бухгалтером сходятся', async () => {
  for (const id of [null, petr.id]) {
    const sheets = await book.bookSheets({ from: '2026-09-01', to: '2026-12-31', id }, NOW);
    const by = (name) => sheets.find((s) => s.name === name);
    const flat = (s) => s.grid.map((r) => (r || []).map((c) => (c && typeof c === 'object' ? c.v : c)));
    const months = by('По месяцам');
    const heads = flat(months)[3];
    assert.deepEqual(heads.slice(-3), ['Расходы', 'Выкуп машины', 'К выплате']);
    const november = months.grid.find((r) => r?.[3] && /8201/.test(r[3]) && r[2].v === '2026-11-01');
    assert.deepEqual([november[12].v, november[13].v], [100000, 97000]);
    assert.match(november[13].f, /^G\d+-L\d+\+M\d+$/);
    assert.equal(flat(months).slice(4).reduce((s, r) => s + r[13], 0), 104100);
    const at = (h) => flat(by('Все операции'))[3].indexOf(h);
    const ops = flat(by('Все операции')).slice(4);
    assert.equal(ops.reduce((s, r) => s + r[at('К выплате')], 0), 104100, 'строки операций дают ту же сумму');
    assert.ok(ops.some((r) => r[at('Вид')] === 'Выкуп машины' && r[at('Расход')] === null));
    assert.ok(!ops.some((r) => /8201/.test(r[at('Машина')]) && r[0] > '2026-10-28' && r[at('Вид')] === 'Аренда'));
    if (id) { assert.doesNotMatch(JSON.stringify(sheets), /бухгалтер|29\.10|выкупили: /i); continue; }
    const cmp = flat(by('Сравнение с бухгалтером'));
    // Аренда у бухгалтера 24 000, в расчёте 10 000; расходы 6 000 и 5 000: выкуп — не расход
    assert.deepEqual(cmp.find((r) => /8201/.test(r[0])).slice(2, 8), [24000, -14000, 10000, 6000, -1000, 5000]);
    assert.ok(cmp.some((r) => /аренда после 28\.10\.2026 – наша/.test(r[8] || '')));
  }
});

test('«Выплачено» — только про деньги: месяц в счёт долга так не называем', async () => {
  // Октябрь −2 000: ноябрь сначала закрывает его, остальное — ещё должны
  const acc = account();
  assert.deepEqual([month(acc, '2026-09').offset, month(acc, '2026-10').offset, month(acc, '2026-11').offset], [0, 0, 0], 'сентябрь перекрыл минус октября');
  run('UPDATE access_staff SET investor_opening = -150000 WHERE id = ?', petr.id);
  const debt = account();
  assert.deepEqual([month(debt, '2026-09').offset, month(debt, '2026-09').status], [6500, 'paid']);
  assert.deepEqual([month(debt, '2026-11').offset, month(debt, '2026-11').status], [99600, 'paid']);
  assert.equal(debt.balance, 104100 - 150000);
  const seen = (await summary('2026-11-01', '2026-11-30')).months.find((m) => m.month === '2026-11');
  assert.deepEqual([seen.status, seen.offset], ['paid', 99600], '«Финансы» знают, что это не деньги');
  run('UPDATE access_staff SET investor_opening = NULL WHERE id = ?', petr.id);
  // Заплатили деньгами после месяца — это выплата; заплатили вперёд — месяц идёт в счёт уже полученного
  const pay = (thb, day) => run("INSERT INTO investor_payouts (staff_id, amount, paid_on, by_name, created_at, found) VALUES (?, ?, ?, 'тест', ?, 0)", petr.id, thb, day, day);
  pay(6500, '2026-10-05');
  assert.deepEqual([month(account(), '2026-09').offset, month(account(), '2026-09').status], [0, 'paid']);
  pay(50000, '2026-10-20');
  assert.deepEqual([month(account(), '2026-11').offset, month(account(), '2026-11').status], [52000, 'debt']);
  run('DELETE FROM investor_payouts WHERE staff_id = ?', petr.id);
});

test('Машину снова отдали этому же инвестору — она опять его', () => {
  const id = listVehicles().find((v) => v.plate === '8201').id;
  run('UPDATE fleet_vehicles SET investor_id = ? WHERE id = ?', petr.id, id);
  assert.equal(account().balance, before.balance);
  run('UPDATE fleet_vehicles SET investor_id = NULL WHERE id = ?', id);
  assert.equal(account().balance, 104100);
});

/** Зашифровать открытым ключом сервера — как готовим файл для него */
const seal = (text) => {
  const pub = Buffer.from(push.vapidKeys().pub, 'base64url');
  const e = crypto.createECDH('prime256v1'); e.generateKeys();
  const eph = e.getPublicKey();
  const key = Buffer.from(crypto.hkdfSync('sha256', e.computeSecret(pub), Buffer.concat([eph, pub]), 'kokon one-off sealed', 32));
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(text), c.final()]);
  return Buffer.concat([eph, iv, c.getAuthTag(), ct]).toString('base64url');
};

test('Разовая правка из зашифрованного файла: выкуп и наша оценка, один раз; чужой файл — молча мимо', async () => {
  const file = path.join(dir || process.env.DATA_DIR, 'buyout.txt');
  fs.writeFileSync(file, 'AAAA');
  await investorBuyout806(file);
  assert.equal(db.getSetting('fix:investor-buyout-806'), null);
  fs.writeFileSync(file, seal(JSON.stringify([{ ...BUYOUT, plate: '8202', value: { thb: 90000, note: 'тест' } }])));
  await investorBuyout806(file);
  await investorBuyout806(file);
  assert.equal(listVehicles().find((v) => v.plate === '8202').investorId, null);
  assert.equal(ownValues().get('8202').thb, 90000);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM investor_exits WHERE plate_key = '8202'").get().n, 1);
});
