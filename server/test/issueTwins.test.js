// Выдачу, бронь или продление оформил сотрудник в портале, а бухгалтер внесла те же деньги своим приходом: считаем
// один раз, по её записям. Не склеиваются: другая сумма, другой день, другая машина, другая услуга. «Это разные деньги» действует.
// Номер операции портала в метке «[portal #51 · …]» — не госномер. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/access.js');
const tw = await import('../src/moneyTwins.js');
const fin = await import('../src/finance.js');
const pay = await import('../src/vehiclePay.js');
const coh = await import('../src/cashOnHand.js');
const { parseMessage } = await import('../src/journal/parse.js');
const { portalTagPlates568 } = await import('../src/oneOffFixes.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const at = (day, hm = '10:00') => new Date(Date.parse(`${day}T${hm}:00+07:00`)).toISOString();
const NOW = Date.parse('2026-12-20T12:00:00+07:00');
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: 33, EUR: 36, RUB: 0.4 } }));
if (!db.raw.prepare("SELECT 1 FROM access_staff WHERE role_id = 'finance' AND lower(email) = 'acc@test'").get()) {
  const cols = db.raw.prepare('PRAGMA table_info(access_staff)').all().map((c) => c.name);
  const row = { name: 'Test Accountant', email: 'acc@test', role_id: 'finance', created_at: at('2026-11-01'), updated_at: at('2026-11-01') };
  const keys = Object.keys(row).filter((k) => cols.includes(k));
  run(`INSERT INTO access_staff (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map((k) => row[k]));
}

function move(ts, kind, plate, amount, { category = 'rent', currency = 'THB', thb = amount, desk = false, contract = null } = {}) {
  return Number(run(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, plate, note, by_email, by_name, contract_id)
    VALUES (?, 'in', ?, ?, ?, ?, ?, 'cash', ?, NULL, ?, ?, ?)`, ts, kind, category, amount, currency, thb, plate, desk ? 'acc@test' : 'man@test', desk ? 'Test Accountant' : 'Kim Manager', contract).lastInsertRowid);
}
const issue = (ts, plate, amount, x = {}) => move(ts, 'issue', plate, amount, x);
const income = (ts, plate, amount, x = {}) => move(ts, 'income', plate, amount, { ...x, desk: true });
const day = (d) => fin.moneyByDay({ from: d, to: d }, NOW)[0];
const of = (id) => tw.twinMap().issueByDesk.get(id)?.groupId || null;

// 01: аренда 13 470 и залог; бухгалтер внесла аренду и доставку отдельно, немного меньше
const a = { rent: issue(at('2026-12-01', '18:00'), '7301', 13470, { contract: 1 }), dep: issue(at('2026-12-01', '18:00'), '7301', 15000, { category: 'deposit', contract: 1 }),
  d1: income(at('2026-12-01', '12:00'), '7301', 12630), d2: income(at('2026-12-01', '12:00'), '7301', 500, { category: 'delivery' }) };
// 03: бухгалтер внесла и залог; аренда с услугой двумя строками выдачи — одна сумма у неё
const b = { rent: issue(at('2026-12-03', '18:00'), '7302', 4000, { contract: 2 }), del: issue(at('2026-12-03', '18:00'), '7302', 500, { category: 'delivery', contract: 2 }),
  dep: issue(at('2026-12-03', '18:00'), '7302', 200, { category: 'deposit', currency: 'USD', thb: 6600, contract: 2 }),
  d1: income(at('2026-12-04', '12:00'), '7302', 4500), d2: income(at('2026-12-04', '12:00'), '7302', 200, { category: 'deposit', currency: 'USD', thb: 6700 }) };
// 06: у бухгалтера совсем другая сумма, другая машина, другой день — разные деньги
const c = { rent: issue(at('2026-12-06', '18:00'), '7303', 10000), d1: income(at('2026-12-06', '12:00'), '7303', 4000), d2: income(at('2026-12-06', '12:00'), '7304', 10000), d3: income(at('2026-12-09', '12:00'), '7303', 10000) };
// 11: продление тем же днём — отдельные деньги, к выдаче не относится
const e = { rent: issue(at('2026-12-11', '10:00'), '7305', 3000), d1: income(at('2026-12-11', '12:00'), '7305', 3000), d2: income(at('2026-12-11', '19:00'), '7305', 1800) };
// Бронь и продление в портале
const op = (kind) => (ts, plate, amount, x = {}) => move(ts, kind, plate, amount, x);
const booking = op('booking');
const extension = op('extension');
const note = (id, text) => { run('UPDATE cash_moves SET note = ? WHERE id = ?', text, id); return id; };
// 14: предоплата у бухгалтера — в «Прочем» с пометкой Booking, на следующий день; в тот же день за машину платит её нынешний клиент
const g = { book: booking(at('2026-12-14', '18:00'), '7310', 5000), d1: note(income(at('2026-12-15', '12:00'), '7310', 5000, { category: 'other' }), 'Booking'), d2: income(at('2026-12-14', '12:00'), '7310', 4600) };
run('UPDATE cash_moves SET op_id = 901 WHERE id = ?', g.book);
// 16: предоплата близкая, но не та же; доставка и шлем той же суммы — не предоплата
const h = { b1: booking(at('2026-12-16', '10:00'), '7311', 3000), d1: income(at('2026-12-16', '12:00'), '7311', 3200), b2: booking(at('2026-12-16', '10:00'), '7312', 500),
  d2: income(at('2026-12-16', '12:00'), '7312', 500, { category: 'delivery' }), d3: note(income(at('2026-12-16', '13:00'), '7312', 500, { category: 'other' }), 'Helmet') };
// 17: продление: у бухгалтера статья «Продление», сумма чуть меньше
const x = { ext: extension(at('2026-12-17', '18:00'), '7313', 4600), d1: income(at('2026-12-18', '12:00'), '7313', 4500, { category: 'extension' }) };
// 19: выдача и продление одной машины в соседние дни — у каждой своя запись бухгалтера
const y = { rent: issue(at('2026-12-18', '10:00'), '7314', 6000), ext: extension(at('2026-12-19', '10:00'), '7314', 6000), d1: income(at('2026-12-18', '12:00'), '7314', 6000), d2: income(at('2026-12-19', '12:00'), '7314', 6000, { category: 'extension' }) };
// 13: выдачу оформила сама бухгалтер — второй записи нет
const f = issue(at('2026-12-13', '10:00'), '7306', 5000, { desk: true });

test('аренда и доставка у бухгалтера — та же выдача: посчитаны её записи, залог остаётся', () => {
  assert.equal(of(a.d1), `pm${a.rent}`);
  assert.equal(of(a.d2), `pm${a.rent}`);
  const d = day('2026-12-01');
  assert.equal(Math.round(d.revenue), 13130);
  assert.equal(Math.round(d.depositsIn), 15000);
  assert.equal(tw.twinMap().deskByIssue.has(a.dep), false);
});

test('несколько строк выдачи против одной записи, залог в долларах с другим курсом — один раз', () => {
  const m = tw.twinMap();
  for (const id of [b.rent, b.del, b.dep]) assert.equal(m.deskByIssue.has(id), true);
  assert.equal(day('2026-12-03')?.revenue || 0, 0);
  const d = day('2026-12-04');
  assert.equal(Math.round(d.revenue), 4500);
  assert.equal(Math.round(d.depositsIn), 6700);
});

test('другая сумма, машина или день — разные деньги', () => {
  for (const id of [c.d1, c.d2, c.d3]) assert.equal(of(id), null);
  assert.equal(Math.round(day('2026-12-06').revenue), 24000);
});

test('продление в тот же день не трогаем; выдача самой бухгалтера считается', () => {
  assert.equal(of(e.d1), `pm${e.rent}`);
  assert.equal(of(e.d2), null);
  assert.equal(Math.round(day('2026-12-11').revenue), 4800);
  assert.equal(Math.round(day('2026-12-13').revenue), 5000);
  assert.equal(tw.twinMap().deskByIssue.has(f), false);
});

test('предоплата брони: точная сумма, «Прочее» с пометкой Booking — один раз и остаётся предоплатой аренды', () => {
  assert.equal(of(g.d1), `pm${g.book}`);
  assert.equal(of(g.d2), null);
  assert.equal(Math.round(day('2026-12-14').revenue), 4600);
  // Предоплата — не выручка, пока машину не выдали
  assert.deepEqual([Math.round(day('2026-12-15').revenue), Math.round(day('2026-12-15').prepaid)], [0, 5000]);
  const row = tw.countedPortalRows().find((r) => r.id === `pm${g.d1}`);
  assert.deepEqual([row.category, row.m.rent, row.m.extras, row.m.prepaid], ['rent', 0, 0, 5000]);
  // В карточке деньги бухгалтера относятся к той же брони
  const item = pay.vehiclePayments({ id: -1, plate: '7310' }).find((i) => i.moveId === g.d1);
  assert.deepEqual([item.kind, item.category, item.opId, item.viaIssue, item.dealAt], ['booking', 'rent', 901, true, at('2026-12-14', '18:00')]);
});

test('предоплата другой суммы, доставка и шлем — разные деньги', () => {
  for (const id of [h.d1, h.d2, h.d3]) assert.equal(of(id), null);
  const d = day('2026-12-16');
  assert.deepEqual([Math.round(d.revenue), Math.round(d.prepaid)], [4200, 3500]);
});

test('оплата продления — один раз; выдача и продление рядом не путаются', () => {
  assert.equal(of(x.d1), `pm${x.ext}`);
  assert.equal(day('2026-12-17')?.revenue || 0, 0);
  assert.equal(of(y.d1), `pm${y.rent}`);
  assert.equal(of(y.d2), `pm${y.ext}`);
  assert.equal(Math.round(day('2026-12-18').revenue), 10500);
  assert.equal(Math.round(day('2026-12-19').revenue), 6000);
  assert.equal(pay.vehiclePayments({ id: -1, plate: '7313' }).find((i) => i.moveId === x.d1).kind, 'extension');
});

test('списки «Финансов» называют операцию: бронь, продление, выдача', () => {
  const ops = Object.fromEntries([...tw.twinMap().issueByDesk.values()].map((t) => [t.portalId, t.op]));
  assert.deepEqual([ops[a.d1], ops[g.d1], ops[x.d1]], ['issue', 'booking', 'extension']);
});

test('деньги машины и строки «Закрытия дня» — те же суммы', () => {
  const items = pay.vehiclePayments({ id: -1, plate: '7301' }).filter((x) => x.src === 'portal');
  const sum = items.filter((x) => !x.twin?.counted).reduce((s, x) => s + x.thb, 0);
  assert.equal(sum, 28130);
  assert.equal(items.find((x) => x.moveId === a.rent).twin.part, 'issue');
  assert.deepEqual(items.filter((x) => x.viaIssue).map((x) => x.moveId).sort(), [a.d1, a.d2].sort());
  const rows = fin.moneyRowsBetween(Date.parse(at('2026-12-01', '00:00')), Date.parse(at('2026-12-02', '00:00')));
  assert.equal(rows.reduce((s, r) => s + (r.m?.revenue || 0), 0), 13130);
});

test('наличные: деньги у того, кто выдал, и сданы, когда бухгалтер их внесла', () => {
  const book = coh.cashBook({ THB: 1, USD: 33, EUR: 36, RUB: 0.4 }, at('2026-12-01', '00:00'));
  const r = book.receipts.find((x) => x.id === `pm${a.rent}`);
  assert.equal(r.thb, 13470);
  assert.equal(r.left, 0);
  assert.equal(r.conf.every((x) => x.how === 'twin'), true);
  assert.equal(book.receipts.find((x) => x.id === `pm${a.dep}`).left, 15000);
});

test('«Это разные деньги» — снова считаются обе, «Отменить» возвращает', () => {
  tw.splitTwin(a.d1, `pm${a.rent}`, 'Тест');
  assert.equal(of(a.d1), null);
  assert.equal(of(a.d2), null);
  assert.equal(Math.round(day('2026-12-01').revenue), 26600);
  tw.clearTwin(a.d1, `pm${a.rent}`, true);
  assert.equal(Math.round(day('2026-12-01').revenue), 13130);
});

const TEXT = 'Rented to customer\nHonda Test #7301\n\nFrom: 01.12.2026\nTo: 10.12.2026\nRent: 13,470 thb\nReceived: 13,470 thb in cash\n\n[portal #51 · JM-2026-0001 · Test Manager]';

test('номер операции портала — не госномер', () => {
  assert.deepEqual(parseMessage(TEXT, new Date(at('2026-12-01'))).plates.map((p) => p.plate), ['7301']);
  assert.deepEqual(parseMessage('To collect at the office #7302\n[portal #43 · Test Manager]', new Date(at('2026-12-01'))).plates.map((p) => p.plate), ['7302']);
  // Машина с таким же номером в самом отчёте остаётся
  assert.deepEqual(parseMessage(TEXT.replace('#7301', '#51'), new Date(at('2026-12-01'))).plates.map((p) => p.plate), ['51']);
});

test('старые сообщения с номером операции вместо машины чистятся один раз, остальное не меняется', async () => {
  const p = parseMessage(TEXT, new Date(at('2026-12-01')));
  const put = (id, text, data) => {
    run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'man@test', 'Test Manager', ?, 'issue', 'ok', ?)", id, at('2026-12-01'), text, JSON.stringify(data));
    for (const x of data.plates) run('INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, ?)', id, x.plate, x.role);
  };
  const tag = { plate: '51', model: '[portal', role: 'main' };
  put('t1', TEXT, { plates: [...p.plates, tag], fields: { ...p.fields, blocks: [{ plate: '51' }] }, seen: 1 });
  put('t2', TEXT.replace('#7301', '#51'), { plates: [{ plate: '51', model: 'Honda Test', role: 'main' }], fields: {} });
  await portalTagPlates568();
  const data = (id) => JSON.parse(db.raw.prepare('SELECT data FROM wa_messages WHERE id = ?').get(id).data);
  assert.deepEqual(data('t1'), JSON.parse(JSON.stringify({ plates: p.plates, fields: p.fields, seen: 1 })));
  assert.deepEqual(db.raw.prepare("SELECT plate FROM wa_message_plates WHERE message_id = 't1'").all().map((x) => x.plate), ['7301']);
  assert.equal(data('t2').plates.length, 1);
});
