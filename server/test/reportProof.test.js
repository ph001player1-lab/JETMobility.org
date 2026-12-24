// 📑 «Это уже написано в самом отчёте» (решение владельца 24.12, #494): залог и доставку, номер при замене и «поменяли
// место» Аналитик исправляет сам — и в старом сообщении, и когда ИИ сомневается. Доходы и расходы не меняет: спрашивает.
// Понятные слова в вопросах (#495). ИИ — подставной, данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_API_KEY_ANALYST;
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const { parseMessage, kindOf } = await import('../src/journal/parse.js');
const an = await import('../src/analyst.js');
const ob = await import('../src/analystObserver.js');
const aq = await import('../src/analystQuestions.js');
const ask = await import('../src/analystAsk.js');
const rp = await import('../src/reportProof.js');
const dt = await import('../src/analystDateTypos.js');
const fin = await import('../src/finance.js');
const { provenReports494 } = await import('../src/oneOffFixes.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet, getPortalSnapshot } = await import('../src/fleet.js');
const { invalidateStatuses } = await import('../src/vehicleStatus.js');

db.setSetting('analyst.dry', '0');
db.setSetting('analyst.dry_exit', '1');
const DAY = 24 * 3600e3;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const day = (k) => new Date(now + 7 * 3600e3 + k * DAY).toISOString().slice(0, 10);
const dot = (d) => `${d.slice(8)}.${d.slice(5, 7)}.${d.slice(2, 4)}`;
let n = 0;
const msg = (text, ms = now - 5 * DAY) => {
  const id = `T494_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000494', authorName: 'Test Writer', text, mediaCount: 0 });
  invalidateFleet(); invalidateStatuses();
  return id;
};
const row = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
const money = (id) => Object.fromEntries((JSON.parse(row(id).data).fields.money || []).map((m) => [m.key, m.amounts.map((a) => `${a.amount} ${a.currency}`)]));
const acts = () => db.raw.prepare("SELECT * FROM analyst_actions WHERE kind = 'obs' ORDER BY id").all().map((a) => ({ ...a, data: JSON.parse(a.data) }));
const hyps = () => db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE kind = 'obs' ORDER BY id").all().map((h) => ({ ...h, data: JSON.parse(h.data) }));
const answer = (over) => ({ id: 'M1', verdict: 'ok', kind: '', plate: '', plateFrom: '', plateTo: '', from: '', to: '', confidence: 75, why: 'test', ...over });
const read = async (id, over) => {
  await getPortalSnapshot();
  return ob.checkObserver({ now, propose: an.proposeNow, ids: [id], ask: async () => [answer(over)] });
};
for (const [plate, brand, model] of [['8801', 'Honda', 'CR-V'], ['8802', 'Royal Enfield', 'Meteor 350'], ['8803', 'Kawasaki', 'Vulcan S 650'], ['8804', 'Yamaha', 'Grand Filano'], ['8805', 'Yamaha', 'Grand Filano']]) {
  saveVehicle({ plate, type: 'motorcycle', brand, model, clientModel: `${brand} ${model}` }, 'admin@test');
}
const dates = `From: ${dot(day(5))}\nTo: ${dot(day(8))}`;

test('две подписи в одной строке: залог отдельно, доставка отдельно', () => {
  const m = (t) => Object.fromEntries(parseMessage(`Booking Honda CR-V #8801\n${dates}\n${t}`).fields.money.map((x) => [x.key, x.amounts.map((a) => `${a.amount} ${a.currency}`)]));
  assert.deepEqual(m('Deposit: 15,000 thb/ 500 usd Delivery: 900 thb'), { deposit: ['15000 THB', '500 USD'], delivery: ['900 THB'] });
  assert.deepEqual(m('Rent: 40,960 thb/ 1,280 usdt Deposit: 500 usdt'), { rent: ['40960 THB', '1280 USDT'], deposit: ['500 USDT'] });
  assert.deepEqual(m('Deposit: 300 euro Delivery + pick up: 27 euro'), { deposit: ['300 EUR'], delivery: ['27 EUR'] });
  assert.deepEqual(m('Rent + delivery: 8,400 thb'), { rent_delivery: ['8400 THB'] });
});

test('«Changed the location» — не операция; «Changed the bike» — замена, как раньше', () => {
  assert.equal(kindOf('Changed the location\nYamaha #8804\nhttps://maps.example/x'), null);
  assert.equal(kindOf('Changed the bikes\nFrom: #8804\nTo: #8805'), 'changed');
  assert.equal(kindOf('Changed the location and the bike\nFrom: #8804\nTo: #8805'), 'changed');
});

test('сумма доказана, только если стоит у своего слова и одна; валюта — из текста', () => {
  assert.deepEqual(rp.sumByLabel('deposit', 500, 'Rent: 40,960 thb/ 1,280 usdt Deposit: 500 usdt'), { amount: 500, currency: 'USDT' });
  assert.deepEqual(rp.sumByLabel('deposit', 500, 'Left amount: deposit (500 usd/ 400 euro)'), { amount: 500, currency: 'USD' });
  assert.deepEqual(rp.sumByLabel('delivery', 900, 'Deposit: 15,000 thb/ 500 usd Delivery: 900 thb'), { amount: 900, currency: 'THB' });
  assert.equal(rp.sumByLabel('delivery', 8400, 'Rent + delivery: 8,400 thb'), null, 'аренда с доставкой — не доставка');
  assert.equal(rp.sumByLabel('deposit', 5000, 'Deposit: 5,000 thb + 100 usd'), null, 'составная сумма');
  assert.equal(rp.sumByLabel('deposit', 5000, 'Deposit: 5,000 thb\nDeposit: 9,000 thb'), null, 'в отчёте две разные');
  assert.equal(rp.sumByLabel('deposit', 5000, 'Return deposit: 5,000 thb'), null, 'возврат залога');
});

test('доставка с опечаткой — из итога; с другими допами или без строки доставки — нет', () => {
  const t = 'Rent: 14,340 thb\nDelivery + pick up; 1,00 thb\nTotal: 15,340 thb';
  assert.deepEqual(rp.deliveryByTotal(1000, t), { amount: 1000, currency: 'THB' });
  assert.equal(rp.deliveryByTotal(900, t), null);
  assert.equal(rp.deliveryByTotal(1000, `${t}\nHelmets: 500 thb`), null);
  assert.equal(rp.deliveryByTotal(1000, 'Rent: 14,340 thb\nTotal: 15,340 thb'), null);
});

test('старое сообщение, ИИ уверен на 75%: доставка по итогу отчёта — сам, «Отменить» возвращает', async () => {
  const id = msg(`Booking Honda CR-V #8801\n${dates}\nRent: 14,340 thb\nDelivery + pick up; 1,00 thb\nTotal: 15,340 thb`);
  const before = JSON.parse(row(id).data).fields.money;
  await read(id, { verdict: 'fix', plate: '8801', delivery: '1000' });
  const a = acts().at(-1);
  assert.deepEqual([a.rule, a.state, a.data.diff], ['obs_text', 'applied', ['delivery']]);
  assert.deepEqual(money(id).delivery.at(-1), '1000 THB');
  assert.equal(hyps().length, 0, 'в группе не спрашивает');
  an.undoAction(a.id, { email: 'admin@test' });
  assert.deepEqual(JSON.parse(row(id).data).fields.money, before);
});

test('исправление меняет доход в «Финансах» — не сам, а вопрос', async () => {
  // Отчёт о выдаче: сумма доставки доказана текстом, но в записи её нет — с ней доход стал бы больше
  const id = msg(`Rented Honda CR-V #8801\n${dates}\nRent: 14,340 thb\nDelivery fee 700 thb`);
  const { rates } = fin.currentRates();
  const was = fin.moneyOf(row(id), rates).revenue;
  await read(id, { verdict: 'fix', plate: '8801', delivery: '700' });
  assert.equal(fin.moneyOf(row(id), rates).revenue, was);
  assert.equal(row(id).edited_by, null);
  const h = hyps().find((x) => x.data.messageId === id);
  assert.deepEqual([h?.rule, h?.data.diff], ['obs_fix', ['delivery']]);
});

test('замена: номер в строке «To» и модель той самой машины — сам; модель от другой машины не мешает', async () => {
  const id = msg(`Changed the bikes\nFrom: R.E Meteor350 #8802\nTo: vulcan 650: 8803\n${dates}`);
  await read(id, { verdict: 'fix', kind: 'changed', plateFrom: '8802', plateTo: '8803' });
  const plates = JSON.parse(row(id).data).plates;
  assert.ok(plates.some((p) => p.role === 'to' && p.plate === '8803'), JSON.stringify(plates));
  assert.ok(!hyps().some((h) => h.data.messageId === id));
});

test('номер, которого нет в отчёте, — только вопрос автору', async () => {
  const id = msg(`Extension Yamaha Filano #8805\nTo: ${dot(day(9))}`);
  await read(id, { verdict: 'fix', plate: '8804', confidence: 95 });
  const h = hyps().find((x) => x.data.messageId === id);
  assert.equal(h?.rule, 'obs_fix');
  assert.equal(h.state, 'open');
});

test('разовая правка: открытый вопрос, на который отвечает отчёт, закрыт; остальные остались', async () => {
  const id = msg(`Booking Honda CR-V #8801\n${dates}\nRent: 7,500 thb\nLeft amount: deposit (500 usd/ 400 euro)`, now - 6 * DAY);
  const rec = ob.recordOf(row(id));
  // Вопрос, заданный до правила: ИИ записал валюту неверно
  const fix = { ...rec, deposit: { amount: 500, currency: 'EUR' } };
  const put = db.raw.prepare(`INSERT INTO analyst_hypotheses (key, rule, kind, target, confidence, data, state, at) VALUES (?, 'obs_fix', 'obs', ?, 75, ?, 'open', ?)`);
  const hid = Number(put.run(`obs:${id}`, `msg:${id}`, JSON.stringify({ messageId: id, ts: row(id).ts, text: row(id).text, plate: '8801', record: rec, fix, diff: ['deposit'], sig: ob.sigOf(rec), sig2: ob.sig2Of(rec), aiConf: 75 }), iso(now)).lastInsertRowid);
  const open = hyps().filter((h) => h.state === 'open' && h.id !== hid).map((h) => h.id);
  await provenReports494(now);
  const state = (x) => hyps().find((h) => h.id === x).state;
  assert.equal(state(hid), 'gone');
  assert.deepEqual(acts().at(-1).data.fix.deposit, { amount: 500, currency: 'USD' }, 'валюта — из текста');
  for (const x of open) assert.equal(state(x), 'open');
  const count = acts().length;
  await provenReports494(now);
  assert.equal(acts().length, count, 'второй раз не выполняется');
});

test('«Rented», а начало через месяц — ошибка в месяце начала; число дней сходится — сам', () => {
  const c = dt.typoCandidate('issue', '2026-12-30', '2026-12-09', '2026-11-30');
  assert.deepEqual(c, { from: '2026-11-30', to: '2026-12-09', why: 'start_after_report' });
  assert.equal(dt.typoConfidence({ days: true, sum: null, cont: null, ws: null }, c, '2026-11-30'), 95);
  assert.equal(dt.typoConfidence({ days: null, sum: null, cont: null, ws: null }, c, '2026-11-30'), 80, 'дней в отчёте нет — вопрос');
  assert.equal(dt.typoConfidence({ days: false, sum: null, cont: null, ws: null }, c, '2026-11-30'), 80);
  // Бронь на месяц вперёд — не выдача: прежнее правило
  assert.equal(dt.typoCandidate('booking', '2026-12-30', '2026-12-09', '2026-11-30').why, 'to_before_from');
});

const text = async (h) => `${aq.hypQuestionText(h)}\n${(await ask.groupOptions(h)).map((o, i) => `${i + 1}. ${o.label}`).join('\n')}`;
test('вопросы в группу — словами, без кодов', async () => {
  const car = { plate: '8801', model: 'Honda CR-V' };
  const list = [
    await text({ kind: 'field', data: { ...car, field: 'cascoUntil', old: '2026-12-11', values: [{ value: '2027-12-11', from: 'expense:60', note: 'insurance 20,701 ฿ · 2026-12-11 · Test' }] } }),
    await text({ kind: 'field', data: { ...car, field: 'mileage', old: '20028', values: [{ value: '20028', from: 'card' }, { value: '23776', from: 'dash:none' }] } }),
    await text({ kind: 'status', data: { ...car, portalStatus: 'rent', wsStatus: 'free' } }),
    await text({ kind: 'status', data: { ...car, mode: 'ws_rent', from: '2026-12-22', to: '2026-12-30', wsRent: { from: '2026-12-22', to: '2026-12-30' }, options: [{ key: 'ws', status: 'rent', from: '2026-12-22', to: '2026-12-30' }, { key: 'none', status: 'r_none' }] } }),
    await text({ kind: 'obs', data: { ...car, ts: iso(now), typo: { was: '8811', now: '8801' }, record: { main: ['8811'], model: 'Honda CR-V' }, fix: { main: ['8801'] }, diff: ['plate'] } })
  ];
  assert.match(list[0], /is the insurance valid until 11\.12\.2027\? We have: paid 20,701 ฿ on 11\.12\.\n1\. yes, valid until 11\.12\.2027\n2\. no, not renewed or another date/);
  assert.match(list[1], /which mileage is right — 20,028 km or 23,776 km\?\n1\. 20,028 km \(in the portal now\)\n2\. 23,776 km \(dashboard photo\)\n3\. none of these/);
  assert.match(list[2], /what is its status now — rented or free\?\n1\. rented\n2\. free/);
  assert.match(list[3], /1\. rented from 22\.12 until 30\.12\n2\. not rented now/);
  assert.match(list[4], /says #8811, but we have no such plate\. Is it #8801\?\n1\. #8801\n2\. #8811/);
  for (const t of list) assert.doesNotMatch(t, /r_none|cascoUntil|expense:|card\)|dash:|portal is right|AI version|Test$/m);
});
