/** Разовые правки 29.12: зашифрованный расчёт инвесторов, поправка кассы, перенесённый залог. Данные выдуманы. */
import test from 'node:test';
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
const { saveStaff, staffById } = await import('../src/access.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { importCashbook } = await import('../src/cashbook.js');
const { writeXlsx } = await import('../src/xlsxWrite.js');
const { ledgerInfo } = await import('../src/investorLedger.js');
const { investorLedger716, deposit9321Reread715, investorSheets747 } = await import('../src/oneOffFixes.js');
const J = await import('../src/journal/journal.js');

const seal = (text) => {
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
const file = path.join(process.env.DATA_DIR, 'sealed.txt');
const cashFile = (income) => writeXlsx([{ name: 'Касса', cols: ['н/д', 'Дата', 'Клиент', 'Назначение платежа', 'Счет', 'Автомобиль', 'Приход', 'Расход', 'Описание', 'Статус утверждения'].map((title) => ({ title, width: 12, type: 'text' })),
  rows: [['901', '03.08.2026 14:38', 'Test', 'Оплата за аренду', 'Cash', 'TEST CAR (7701)', String(income), '0', '', ''], ['902', '04.08.2026 10:00', 'Test', 'Оплата за аренду', 'Cash', 'TEST CAR (7701)', '70000', '0', '', '']] }]);
const cash = () => db.raw.prepare('SELECT income FROM fin_cashbook ORDER BY ts').all().map((r) => r.income);

const person = saveStaff({ name: 'Test Investor', roleId: 'investor', investorPercent: '50' }, 'test', { isAdminEmail: () => false });
saveVehicle({ plate: '7701', type: 'car', brand: 'TEST', model: 'CAR', clientModel: 'Test Car', investorId: person.id }, 'test');
const data = { ledger: { from: '2026-01-01', to: '2026-11-30', rows: [{ plate: '7701', day: '2026-08-03', type: 'rent', thb: 7000, from: '2026-08-03', to: '2026-08-09' }], by: 'Сверка' },
  people: [{ plates: ['7701'], since: '2026-01-01', debtFrom: '2027-01-01', inBalance: true, checked: '2026-02-01', opening: -500, payouts: [{ day: '2026-09-01', thb: 1000, method: 'переводом' }] }],
  cash: [{ ts: '2026-08-03T07:38:00.000Z', booking: '901', plate: '7701', was: 70000, now: 7000 }] };

test('чужой сервер файл не откроет и ничего не меняет', async () => {
  fs.writeFileSync(file, 'AAAA');
  await investorLedger716(file);
  assert.equal(ledgerInfo(), null);
  assert.equal(db.getSetting('fix:investor-ledger-716'), null);
});

test('свой — записывает расчёт, срок, остаток, выплаты и поправку кассы; второй раз не повторяет', async () => {
  importCashbook(await cashFile(70000), 'test');
  assert.deepEqual(cash(), [70000, 70000]);
  fs.writeFileSync(file, seal(zlib.gzipSync(JSON.stringify(data)).toString('base64')));
  await investorLedger716(file);
  db.setSetting('fix:investor-ledger-716', '');
  await investorLedger716(file);
  assert.equal(ledgerInfo().from, '2026-01-01');
  const p = staffById(person.id);
  assert.deepEqual([p.investorSince, p.investorDebtFrom, p.investorCheckedOn, p.investorOpening, p.investorInBalance], ['2026-01-01', '2027-01-01', '2026-02-01', -500, true]);
  assert.deepEqual(db.raw.prepare('SELECT amount, paid_on, method FROM investor_payouts').all().map((r) => ({ ...r })), [{ amount: 1000, paid_on: '2026-09-01', method: 'переводом' }]);
  assert.deepEqual(cash(), [7000, 70000], 'соседняя строка с той же суммой цела');
});

test('файл поменялся — расчёт ставится заново, выплаты не повторяются; план кредита виден и в списке кредитов', async () => {
  const next = { ...data, ledger: { ...data.ledger, rows: [...data.ledger.rows, { plate: '7701', day: '2026-08-01', type: 'cost', cat: 'loan', thb: 900 }] }, loans: { 7701: { monthly: 900, from: '2027-01' } } };
  fs.writeFileSync(file, seal(zlib.gzipSync(JSON.stringify(next)).toString('base64')));
  await investorLedger716(file);
  await investorLedger716(file);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM investor_ledger').get().n, 2);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM investor_payouts').get().n, 1);
  assert.deepEqual(JSON.parse(db.getSetting('investors.loans')), { 7701: [{ from: '2027-01', to: null, monthly: 900 }] });
  assert.equal(JSON.parse(db.getSetting('fin_loans'))['7701'].monthly, 900);
});

test('новая загрузка кассы опечатку не возвращает; исправили в самом Автопрокате — берём оттуда', async () => {
  importCashbook(await cashFile(70000), 'test');
  assert.deepEqual(cash(), [7000, 70000]);
  importCashbook(await cashFile(7500), 'test');
  assert.deepEqual(cash(), [7500, 70000]);
});

test('залог перенесён на другую машину: старая запись отчёта перечитана, аренда — у выданной', async () => {
  const text = 'Rented\nYamaha XMAX 300 #4596\n\nFrom: 19.12.26\nTo: 24.12.26\n5 days\n\nRent: 5,000 thb\nDeposit: 15,000 rub\n\nDeposit 15,000 rub was transferred for BYD #9321';
  const id = 'AC44A99B71E0C2F036573CA465C2A4D5';
  J.storeMessage({ id, source: 'live', ts: '2026-12-19T05:00:00.000Z', author: 'a', authorName: 'Test', text, mediaCount: 0 });
  const row = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
  const was = JSON.parse(row.data);
  J.setRecord(id, { kind: row.kind, status: row.status, data: { ...was, plates: [...was.plates, { plate: '9321', model: 'Deposit for BYD', role: 'main' }], fields: { ...was.fields, blocks: [{ plate: '9321' }] } } });
  await deposit9321Reread715();
  const now = JSON.parse(db.raw.prepare('SELECT data FROM wa_messages WHERE id = ?').get(id).data);
  assert.deepEqual(now.plates.map((p) => p.plate), ['4596']);
  assert.equal(now.fields.blocks, undefined);
  assert.deepEqual(now.fields.money, was.fields.money);
});

test('гугл-таблицы инвесторов: чужой файл пропускаем, свой подключает каждому его таблицу; подключённую руками не меняем', async () => {
  const book = await import('../src/investorBook.js');
  const link = (x) => `https://docs.google.com/spreadsheets/d/TEST_fix_${x}_0123456789abcdef/edit`;
  const other = saveStaff({ name: 'Test Second', roleId: 'investor', investorPercent: '50' }, 'test', { isAdminEmail: () => false });
  saveVehicle({ plate: '7702', type: 'car', brand: 'TEST', model: 'CAR', clientModel: 'Test Car', investorId: other.id }, 'test');
  fs.writeFileSync(file, 'AAAA');
  await investorSheets747(file);
  assert.equal(db.getSetting('fix:investor-sheets-747'), null);
  book.setInvestorSheet(link('own'), other.id);
  fs.writeFileSync(file, seal(JSON.stringify([{ plate: '7701', sheet: link('a') }, { plate: '7702', sheet: link('b') }])));
  await investorSheets747(file);
  assert.match(book.investorSheetInfo(person.id).link, /TEST_fix_a/);
  assert.match(book.investorSheetInfo(other.id).link, /TEST_fix_own/);
  assert.match(db.getSetting('fix:investor-sheets-747'), /: 1$/);
  assert.ok(book.investorSheetInfo(person.id).error, 'робота нет — в портале видно, что таблица не обновилась');
});
