// Возврат техники: удержания из залога и доплата клиента по статьям, отчёт в группу, деньги;
// статьи платежей из «Настроек»
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Бот WhatsApp — заглушка: запоминаем, что ушло в группы
const sent = [];
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    if (rq.url === '/send') sent.push(JSON.parse(raw || '{}'));
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify({ id: `w${sent.length}` }));
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
after(() => stub.close());

const db = await import('../src/db.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const ops = await import('../src/operations.js');
const cats = await import('../src/payCategories.js');
const { addCashMove, portalMoneyRows } = await import('../src/cashMoves.js');
const fd = await import('../src/finDaily.js');
const { todayIso } = await import('../src/dates.js');

const WORK = '111@g.us';
const MONEY = '222@g.us';
db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: WORK, financeGroup: MONEY }));
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: 33 } }));
const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const acc = { email: 'acc@test', name: 'Accountant', role: 'finance' };
db.raw.prepare(`INSERT INTO access_staff (name, email, telegram_id, whatsapp, role_id, active, created_at, updated_at) VALUES ('Accountant', 'acc@test', '', '', 'finance', 1, 'now', 'now')`).run();
const car = saveVehicle({ plate: '8001', type: 'car', brand: 'Test', model: 'Car', clientModel: 'Test Car' }, 'boss@test');

const req = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { 'content-type': 'application/json' } });
const res = () => {
  const r = { status: 0, body: null, writeHead(s) { r.status = s; return r; }, setHeader() {}, end(b) { r.body = b ? JSON.parse(String(b)) : null; } };
  return r;
};
const moves = () => db.raw.prepare('SELECT * FROM cash_moves WHERE deleted_at IS NULL ORDER BY id').all();
const toGroup = (group) => sent.filter((m) => m.to === group).map((m) => m.text);
const settle = () => new Promise((ok) => setTimeout(ok, 50));

async function newDraft() {
  const r = res();
  await ops.opDraftCreate(boss, req({ hint: 'return' }), r);
  return r.body.draft.id;
}
async function apply(form) {
  const id = await newDraft();
  const r = res();
  await ops.opDraftApply(boss, req({ id, form: { kind: 'return', vehicleId: car.id, ...form }, force: true }), r);
  await settle();
  return r.body;
}

test('статьи: по умолчанию, системные всегда, скрытая не предлагается, новая получает ключ', async () => {
  const keys = cats.payCategories().map((c) => c.key);
  assert.deepEqual(keys.slice(0, 3), ['rent', 'extension', 'delivery']);
  assert.ok(keys.includes('deposit') && keys.includes('other'));
  assert.ok(!cats.payCategoryKeys('charge').includes('deposit'), 'залог — не статья удержания');
  assert.ok(cats.payCategoryKeys('income').includes('deposit'));

  // Без ИИ: пустые EN/TH — русское название; системную скрыть нельзя
  const list = cats.payCategories().map((c) => ({ ...c, off: c.key === 'wash' || c.key === 'rent' }));
  list.push({ ru: 'Аренда шлема', en: '', th: '' });
  const out = await cats.savePayCategories(boss, { list });
  assert.equal(out.trError, 'ai_off');
  const fresh = cats.payCategories();
  const added = fresh.at(-1);
  assert.match(added.key, /^c[a-z0-9]+$/);
  assert.equal(added.en, 'Аренда шлема');
  assert.equal(fresh.find((c) => c.key === 'rent').off, false);
  assert.equal(fresh.find((c) => c.key === 'wash').off, true);
  assert.ok(!cats.payCategoryKeys('income').includes('wash'));
  assert.equal(cats.payCategoryName('wash', 'en'), 'Cleaning', 'у скрытой — старое название');
  // Системную статью без названия не сохранить
  await assert.rejects(cats.savePayCategories(boss, { list: [{ key: 'rent', ru: '' }] }), /name_required/);
  // Обратно к списку по умолчанию
  db.setSetting('money.payCategories', '');
});

test('возврат: удержания и доплата по статьям — в группе, в деньгах, копией бухгалтеру', async () => {
  sent.length = 0;
  const before = moves().length;
  const r = await apply({
    mileage: '69997', fuel: '7',
    deductions: [{ cat: 'fuel', thb: '430', text: 'tank not full' }, { cat: 'wash', thb: '200', text: '' }],
    extras: [{ cat: 'late', thb: '500', method: 'cash', text: '2 h late' }],
    refundAmount: '4370', refundPay: 'transfer'
  });
  assert.equal(r.ok, true);
  const [report] = toGroup(WORK);
  const lines = report.split('\n');
  assert.equal(lines[0], 'Accepted');
  // Шаблон людей: «Model #plate», топливо в процентах, пробег без km, деньги «thb in cash», метка — после пустой строки
  assert.equal(lines[1], 'Test Car #8001');
  assert.equal(lines[2], '');
  assert.ok(lines.includes('Fuel: 88%'), report);
  assert.ok(lines.includes('Mileage: 69,997'), report);
  assert.ok(lines.includes('Received: 500 thb in cash (Late return: 2 h late)'), report);
  assert.ok(lines.includes('Kept from deposit: 630 thb'), report);
  assert.ok(lines.includes('• 430 thb (Fuel: tank not full)'), report);
  assert.ok(lines.includes('• 200 thb (Cleaning)'), report);
  assert.ok(lines.includes('Returned: 4,370 thb by transfer (deposit)'), report);
  assert.equal(lines.at(-2), '');
  assert.match(lines.at(-1), /^\[portal #op\d+ · Boss\]$/);

  const m = moves().slice(before);
  assert.equal(m.length, 2);
  assert.deepEqual([m[0].dir, m[0].kind, m[0].category, m[0].thb, m[0].method], ['in', 'return_extra', 'late', 500, 'cash']);
  assert.equal(m[0].note, 'доплата при возврате: 2 h late');
  assert.deepEqual([m[1].dir, m[1].kind, m[1].category, m[1].thb, m[1].method], ['out', 'deposit_refund', 'deposit', 4370, 'transfer']);
  assert.match(m[1].note, /удержано: Топливо 430 ฿ \(tank not full\), Мойка и уборка 200 ฿$|удержано: .*430.*200/);

  const copies = toGroup(MONEY);
  assert.ok(copies.some((t) => t.startsWith('Extra paid: 500 THB — #8001 — Late return (cash)')), copies.join('\n---\n'));
  assert.ok(copies.some((t) => t.startsWith('Deposit returned: 4,370 THB — #8001 — kept: ')), copies.join('\n---\n'));

  // Доплата — доп. услуги (не аренда); «Продление» — аренда
  const row = portalMoneyRows().find((x) => x.id === `pm${m[0].id}`);
  assert.equal(row.m.extras, 500);
  assert.equal(row.m.rent, 0);
});

test('возврат: без суммы или статьи не проводим, ничего не записано', async () => {
  sent.length = 0;
  const before = moves().length;
  await assert.rejects(apply({ deductions: [{ cat: '', thb: '430', text: '' }] }), /deduction_category/);
  await assert.rejects(apply({ deductions: [{ cat: 'fuel', thb: '', text: 'fuel' }] }), /deduction_amount/);
  await assert.rejects(apply({ extras: [{ cat: 'late', thb: '300', method: '', text: '' }] }), /extra_method/);
  await assert.rejects(apply({ extras: [{ cat: 'deposit', thb: '300', method: 'cash', text: '' }] }), /extra_category/);
  // Пустая строка (статью не выбрали, суммы нет) — просто пропускаем
  const r = await apply({ deductions: [{ cat: '', thb: '', text: '' }], extras: [] });
  assert.equal(r.ok, true);
  assert.equal(moves().length, before);
  assert.equal(toGroup(WORK).length, 1, 'отчёт только от проведённого возврата');
});

test('Daily Report: доплата при возврате — статьёй и комментарием; удержания — у возврата залога', () => {
  const day = todayIso(); // день по Бангкоку, как в Daily Report (по UTC тест падал с 00:00 до 07:00)
  const extra = addCashMove({ dir: 'in', kind: 'return_extra', category: 'fine', amount: 1000, currency: 'THB', method: 'cash', vehicleId: car.id, note: 'доплата при возврате: parking ticket' }, acc);
  const back = addCashMove({ dir: 'out', kind: 'deposit_refund', category: 'deposit', amount: 2500, currency: 'THB', method: 'cash', vehicleId: car.id,
    note: 'возврат залога при возврате техники · удержано: Fuel 430' }, acc);
  const v = fd.dailyView(day, acc, Date.now());
  const all = [...v.report.income, ...v.report.returned].flatMap((g) => g.lines);
  assert.equal(all.find((l) => l.ref === `m${extra.id}`).text, 'Fine · parking ticket');
  assert.equal(all.find((l) => l.ref === `m${back.id}`).text, 'Deposit · kept: Fuel 430');
});

test('возврат: залог в $ — возвращается полностью в $, удержаний в ฿ из него нет, ฿ клиент доплачивает отдельно', async () => {
  const docs = await import('../src/documents.js');
  const usdCar = saveVehicle({ plate: '8002', type: 'scooter', brand: 'Test', model: 'Bike', clientModel: 'Test Bike' }, 'boss@test');
  const contractId = docs.saveDocument({ kind: 'contract', lang: 'en', data: {
    vehicleId: usdCar.id, model: 'Test Bike', plate: '8002', from: '2026-12-01T12:00', to: '2026-12-05T12:00', perDay: '500', total: '2000',
    deposit: '300', depositCur: 'USD', depositMethod: 'cash', renter: { name: 'Test Renter', phone: '+66 80 000 0000' } } }, boss);

  // Форма подставит валюту и способ: сервер отдаёт их в договоре
  const v = res();
  await ops.opVehicle(boss, {}, v, new URL(`http://x/api/staff/op/vehicle?id=${usdCar.id}&contractId=${contractId}&lang=ru`));
  assert.deepEqual([v.body.contract.deposit, v.body.contract.depositCur, v.body.contract.depositMethod], [300, 'USD', 'cash']);

  const applyUsd = async (form) => {
    const id = await newDraft();
    const r = res();
    await ops.opDraftApply(boss, req({ id, form: { kind: 'return', vehicleId: usdCar.id, contractId, ...form }, force: true }), r);
    await settle();
    return r.body;
  };
  // Удержать ฿ из залога в $ нельзя — ничего не записано
  const before = moves().length;
  await assert.rejects(applyUsd({ deductions: [{ cat: 'delivery', thb: '500', text: '' }], refundAmount: '300', refundPay: 'cash' }), /deduct_foreign_deposit/);
  assert.equal(moves().length, before);

  sent.length = 0;
  const r = await applyUsd({ extras: [{ cat: 'delivery', thb: '500', method: 'cash', text: '' }, { cat: 'fuel', thb: '200', method: 'transfer', text: '' }],
    refundAmount: '300', refundPay: 'cash' });
  assert.equal(r.ok, true);
  const m = moves().slice(before);
  assert.deepEqual(m.map((x) => [x.kind, x.currency, x.amount, x.method]), [
    ['return_extra', 'THB', 500, 'cash'], ['return_extra', 'THB', 200, 'transfer'], ['deposit_refund', 'USD', 300, 'cash']]);
  assert.equal(m[2].thb, 9900, 'в «Финансах» — по курсу 33');
  const report = toGroup(WORK).at(-1);
  assert.ok(report.includes('Returned: 300 usd in cash (deposit)'), report);
  assert.ok(!report.includes('Kept from deposit'), report);
  assert.ok(toGroup(MONEY).some((t) => t.startsWith('Deposit returned: 300 USD')), toGroup(MONEY).join('\n---\n'));
  // В акте возврата — 300 USD и способ
  const act = db.raw.prepare("SELECT data FROM documents WHERE kind = 'return' ORDER BY id DESC").get();
  assert.match(JSON.parse(act.data).refundMethod, /^300 USD/);
});
