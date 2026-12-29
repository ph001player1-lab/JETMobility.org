// Пояснение к приходу (решение владельца 29.12): «Что произошло» с первого шага «＋ Операции» не теряется, но хранится
// отдельно от «За что»; чей перевод — по пояснению; «Booki» — предоплата; валютная предоплата считается один раз.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
const db = await import('../src/db.js');
const ops = await import('../src/operations.js');
const reg = await import('../src/opsRegistry.js');
const tw = await import('../src/moneyTwins.js');
const fin = await import('../src/finance.js');
const { accountSaid } = await import('../src/moneyWays.js');
const { accountRows } = await import('../src/accounts.js');
const { incomeNature, saysBooking } = await import('../src/incomeNature.js');
const { findOddities } = await import('../src/sanityCheck.js');
const { MIGRATIONS } = await import('../src/migrations.js');
const { addCashMove } = await import('../src/cashMoves.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { vehiclePayments } = await import('../src/vehiclePay.js');
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: 33, EUR: 36, RUB: 0.41 } }));

const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const now = () => new Date().toISOString();
const DAY = 86400000;
const NOW = Date.now();
const iso = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
const at = (day, hm = '10:00') => new Date(Date.parse(`${day}T${hm}:00+07:00`)).toISOString();
const D5 = iso(NOW - 5 * DAY);
const D3 = iso(NOW - 3 * DAY);
const req = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
const res = () => ({ status: 0, body: null, headersSent: false, setHeader() {}, writeHead(s) { this.status = s; return this; }, end(b) { this.body = b ? JSON.parse(String(b)) : null; } });
let sum = 700;
/** Приход из черновика: note — что написано на первом шаге */
async function earn(note, income, sent) {
  const id = Number(run("INSERT INTO op_drafts (staff_email, hint, note, status, created_at, updated_at) VALUES (?, 'income', ?, 'open', ?, ?)", boss.email, note, now(), now()).lastInsertRowid);
  const r = res();
  await ops.opDraftApply(boss, req({ id, form: { kind: 'income', income: { amount: String(++sum), method: 'transfer', category: 'other', ...income } }, ...(sent === undefined ? {} : { note: sent }) }), r);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return db.raw.prepare('SELECT * FROM cash_moves WHERE op_id = ?').get(id);
}
/** Отчёт группы; money — [[ключ, текст]] */
function report(id, kind, ts, plate, money, text) {
  const data = { fields: { money: money.map(([key, t]) => ({ key, text: t })) }, plates: [{ plate, model: 'Test Scooter' }] };
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'man@test', 'Test Manager', ?, ?, 'parsed', ?)", id, ts, text, kind, JSON.stringify(data));
}
const move = (day, m) => Number(addCashMove({ dir: 'in', kind: 'income', category: 'other', currency: 'RUB', method: 'transfer', at: at(day, '12:00'), ...m }, { email: 'acc@test', name: 'Test Accountant' }).id);
const glued = (id) => tw.twinMap().byPortal.get(id) || null;

test('приход: «Что произошло» сохраняется отдельно и видно в «Финансах», «Счетах» и карточке операции', async () => {
  const m = await earn('Transferred to Alexy card', { note: 'Helmet' });
  assert.equal(m.note, 'Helmet', '«За что» остаётся как написали');
  assert.equal(m.said, 'Transferred to Alexy card');
  const today = iso(Date.now());
  const day = fin.moneyByDay({ from: today, to: today }, Date.now(), { ways: true })[0];
  const op = day.ops.find((o) => o.id === `pm${m.id}`);
  assert.equal(op.revenue, m.thb, 'рассказ не меняет выручку');
  const row = accountRows(today, today, Date.now()).find((r) => r.id.startsWith(`pm${m.id}`));
  assert.equal(row.account, 'alexey_thb', 'перевод Алексею больше не стоит на счёте компании');
  assert.match(row.note, /Helmet · Transferred to Alexy card/);
  const r = res();
  await reg.opsList(boss, {}, r, new URL('http://x/ops'));
  assert.equal(r.status, 200);
  assert.match(JSON.stringify(r.body), /Helmet · Transferred to Alexy card/, 'в карточке операции — и «За что», и «Что произошло»');
});

test('слово «booking» в рассказе не превращает доход в предоплату, а в «За что» — превращает', async () => {
  const told = await earn('Client from booking paid for a helmet', { note: 'Helmet' });
  assert.equal(incomeNature(told.note, told.plate), null);
  assert.equal(told.said, 'Client from booking paid for a helmet');
  const pre = await earn('', { note: 'Booki' });
  assert.equal(pre.said, null);
  assert.equal(incomeNature(pre.note, pre.plate)?.nature, 'booking');
});

test('старым приходам пояснение возвращено, суммы и «За что» не тронуты', async () => {
  const m = await earn('на счёт компании\nот клиента', { note: 'Box' });
  run('UPDATE cash_moves SET said = NULL WHERE id = ?', m.id);
  const step = MIGRATIONS.find((x) => x.version === 96);
  step.up(db.raw);
  const after = db.raw.prepare('SELECT * FROM cash_moves WHERE id = ?').get(m.id);
  assert.equal(after.said, 'на счёт компании от клиента');
  assert.deepEqual([after.note, after.thb, after.category], [m.note, m.thb, m.category]);
});

test('чей счёт — по пояснению: опечатки, русский, английский, тайский; «от Алексея» — это клиент', () => {
  for (const s of ['Transferred to Alexey', 'trasfered to Alexy', 'Tranfered to alexsey thai card', 'Перевели на карту Алексея', 'Перевод Алексею', 'перевёл Алексею', 'โอนเข้าบัญชีอเล็กซ์', 'paid to boss']) assert.equal(accountSaid(s), 'alexey', s);
  for (const s of ['Transferred to Jet mobility Account', 'transfer to compny account', 'เข้าบัญชีธนาคาร บ.เจ็ทโมบิลิตี้ จำกัด', 'перевод от Алексея на счёт компании', 'transferred from client card to company']) assert.equal(accountSaid(s), 'company', s);
  for (const s of ['', null, 'Transfer from Alexey (client)', 'Client Alexey paid by bank', 'клиент Алексей перевёл на счёт', 'โอนจากบัญชีลูกค้า Alexey', 'Delivery to Alexey villa', 'Change from 375 USD', 'received by transfer', 'Transfer to Nick']) assert.equal(accountSaid(s), null, String(s));
});

test('«Booking» с опечатками и недописанное — предоплата; похожие слова — нет', () => {
  for (const s of ['Booki', 'Boking', 'Bokin', 'Вooking', 'bookng', 'Booking', 'Prepiad', 'борнь', 'броня', 'предоплта', 'จองรถ']) assert.equal(saysBooking(s), true, s);
  for (const s of ['boxing', 'Box', 'boots', 'brake', 'broken', 'prepare', 'bonus', 'back', 'balance', 'block', 'Helmet', 'Over mileage', 'пробег', 'быстро', '', null]) assert.equal(saysBooking(s), false, String(s));
});

test('предоплата в рублях: бухгалтер на два дня раньше и по другому курсу — деньги посчитаны один раз', () => {
  // Отчёт считает 13 440 ₽ как 4 800 ฿, бухгалтер — по своему курсу 5 510 ฿
  report('b1', 'booking', at(D3, '13:00'), '8401', [['rent', 'Rent: 4,800 thb'], ['deposit', 'Deposit: 6,000 thb'], ['booking_received', 'Booking received: 13,440 rub (~4,800 thb)']],
    'Booking\nTest Scooter #8401\nRent: 4,800 thb\nDeposit: 6,000 thb\nBooking received: 13,440 rub (transferred to bank) (~4,800 thb)');
  const car = saveVehicle({ plate: '8401', type: 'scooter', brand: 'Test', model: 'Scooter' }, 'test');
  const id = move(D5, { amount: 13440, plate: '8401', note: 'Booki', said: 'Transferred to Alexey' });
  tw.invalidateTwins();
  assert.equal(glued(id)?.groupId, 'b1');
  assert.equal(glued(id).note, 'Booki · Transferred to Alexey', 'пояснение видно и у склеенной записи');
  assert.equal(vehiclePayments(car).find((x) => x.src === 'portal')?.note, 'Booki · Transferred to Alexey', 'и в оплатах карточки машины');
  const days = fin.moneyByDay({ from: D5, to: D3 }, NOW, { ways: true });
  const total = (k) => days.reduce((n, d) => n + d.ops.filter((o) => o.plates.includes('8401')).reduce((x, o) => x + (o[k] || 0), 0), 0);
  assert.equal(total('revenue'), 0, 'до выдачи выручки нет');
  assert.equal(total('prepaid'), 4800, 'предоплата — один раз, по отчёту группы');
  assert.equal(total('moneyIn'), 4800);
});

test('другая сумма валюты, чужая машина или «ещё не получили» — это не та же предоплата', () => {
  report('b2', 'booking', at(D3, '14:00'), '8402', [['booking_received', 'Booking received: 9,000 rub (~3,300 thb)']], 'Booking\nTest Scooter #8402\nBooking received: 9,000 rub (~3,300 thb)');
  report('b3', 'booking', at(D3, '15:00'), '8403', [['booking_received', 'Booking received: 3,300 thb']], 'Booking\nTest Scooter #8403\nBooking received: 3,300 thb\nClient will transfer 7,000 rub prepayment later');
  const other = move(D3, { amount: 12000, plate: '8402', note: 'Booking' });
  const later = move(D3, { amount: 7000, plate: '8403', note: 'Booking' });
  tw.invalidateTwins();
  assert.equal(glued(other), null);
  assert.notEqual(glued(later)?.part, 'booking_received');
});

test('ночная проверка находит одну сумму в валюте, записанную дважды, и молчит, когда записи склеены', () => {
  report('i1', 'issue', at(D3, '16:00'), '8404', [['rent', 'Rent: 21,000 thb'], ['received', 'Received: 51,000 rub']], 'Rented\nTest Scooter #8404\nRent: 21,000 thb\nReceived: 51,000 rub');
  const id = move(iso(NOW - 6 * DAY), { amount: 51000, plate: '8404', category: 'rent' });
  tw.invalidateTwins();
  assert.equal(glued(id), null, 'три дня между записями — правило аренды само не склеивает');
  const odd = findOddities(NOW).filter((x) => x.type === 'money_cur');
  assert.deepEqual(odd.map((x) => [x.key, x.plate, x.vars.amount, x.vars.currency]), [[`money_cur:${id}`, '8404', 51000, 'RUB']]);
});
