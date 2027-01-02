// «Поменяем 1 января», день прошёл, отчёта о пересадке нет (решение владельца 02.01): план — ещё не факт.
// Клиент едет на первой машине до конца аренды, вторую не показываем как выдачу и не закрываем как «не выдана»,
// автору отчёта — один вопрос; «да» записывает пересадку, «нет» убирает вторую машину. Данные выдуманные
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
const sent = [];
let wid = 0;
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    const id = `sw${++wid}`;
    if (rq.url === '/send' || rq.url === '/event') sent.push({ ...JSON.parse(raw || '{}'), id });
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify({ id, status: 'sent' }));
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
after(() => stub.close());

const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const aq = await import('../src/analystQuestions.js');
const { swapSteps } = await import('../src/journal/swapPlan.js');
const { swapWaits, swapSaid } = await import('../src/swapWait.js');
const { staleQuestions } = await import('../src/analystStale.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateStatuses, statusHistories } = await import('../src/vehicleStatus.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { dealsOfVehicle, invalidateDeals } = await import('../src/deals.js');
const { moneyOf, moneyPlates } = await import('../src/finance.js');
const { todayIso } = await import('../src/dates.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));
db.setSetting('analyst.dry', '0');
const DAY = 86400e3;
const NOON = Date.parse(`${todayIso()}T12:00:00+07:00`);
const day = (n) => todayIso(new Date(NOON + n * DAY));
const dot = (n) => day(n).split('-').reverse().join('.');
const iso = (ms) => new Date(ms).toISOString();
const refresh = () => { invalidateStatuses(); invalidateDeals(); invalidateFleet(); };
const unit = (plate, model) => saveVehicle({ plate, type: 'scooter', brand: 'Honda', model, status: 'Free' }, 'test');
let n = 0;
/** «Rented»: выдали 3 дня назад, вчера должны были поменять, аренда ещё 4 дня */
function rented(a, b, phone) {
  const id = `SW${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(NOON - 3 * DAY), author: '66800000044', authorName: 'Test Manager', mediaCount: 0,
    text: `Rented\nHonda ADV350 #${a}\nFrom: ${dot(-3)}\nTo: ${dot(4)}\nRent: 7000 thb\nDeposit: 5000 thb\n\nWe will change with Xmax300 #${b} on ${dot(-1)}\n\nContact: ${phone}` });
  refresh();
  return id;
}
const rent = (plate) => { refresh(); return statusHistories().get(plate)?.rent || null; };
const booked = (plate) => { refresh(); return statusHistories().get(plate)?.bookings || []; };
const questions = () => db.raw.prepare("SELECT * FROM analyst_questions WHERE key LIKE 'swap:%' ORDER BY id").all();
const reply = (quotedId, text, ms = NOON + 60e3) => journal.storeMessage({ id: `SWr${++n}`, source: 'live', ts: iso(ms), author: '66800000044', authorName: 'Test Manager', text, mediaCount: 0, quotedId });

test('пары пересадок: подряд — да, две машины на одни дни или второй заказ — нет', () => {
  const plates = [{ plate: '7901', role: 'main' }, { plate: '7902', role: 'later' }];
  const f = (b) => ({ from: '2027-03-01', to: '2027-03-05', blocks: [b] });
  assert.deepEqual(swapSteps(f({ plate: '7902', from: '2027-03-05', to: '2027-03-09', same: true }), plates).map((s) => [s.from, s.to, s.day, s.end]), [['7901', '7902', '2027-03-05', '2027-03-09']]);
  assert.equal(swapSteps(f({ plate: '7902', from: '2027-03-06', to: '2027-03-09' }), plates).length, 1, 'со следующего дня');
  assert.equal(swapSteps(f({ plate: '7902', from: '2027-03-01', to: '2027-03-09' }), plates).length, 0);
  assert.equal(swapSteps(f({ plate: '7902', from: '2027-03-05', to: '2027-03-09', own: true }), plates).length, 0, 'другой клиент');
  // 1 → 2 → снова 1
  const back = swapSteps({ from: '2027-03-01', to: '2027-03-05', blocks: [{ plate: '7902', from: '2027-03-05', to: '2027-03-09' }, { plate: '7901', from: '2027-03-09', to: '2027-03-12', again: true }] }, plates);
  assert.deepEqual(back.map((s) => `${s.from}>${s.to}`), ['7901>7902', '7902>7901']);
});

test('ответ: «yes», «нет, ещё на старой», «ещё не», перенос, вопрос', () => {
  const d = { day: '2027-03-05', end: '2027-03-09' };
  const say = (t, date = null) => swapSaid(t, date, d, '2027-03-06')?.action || null;
  for (const t of ['yes', 'Yess', 'Changed', 'yeah we did', 'да', 'поменяли вчера', 'ใช่']) assert.equal(say(t), 'yes', t);
  for (const t of ['no', 'No, still on #7901', 'not yet', "didn't change", 'нет', 'ещё не поменяли', 'остался на старой', 'ยังไม่เปลี่ยน']) assert.equal(say(t), 'no', t);
  assert.deepEqual(swapSaid('we will change on 08.03', '2027-03-08', d, '2027-03-06'), { action: 'later', date: '2027-03-08' });
  for (const t of ['which one?', '👍👍', 'he is a good guy']) assert.equal(say(t), null, t);
});

test('день пересадки прошёл, отчёта нет: первая — в аренде до конца, вторая не «не выдана»; вопрос один', async () => {
  const a = unit('7901', 'ADV 350'); const b = unit('7902', 'XMAX 300');
  rented('7901', '7902', '+66 80 000 7901');
  assert.equal(rent('7901').until, day(4), 'не просрочена и не ждём назад');
  assert.equal(booked('7902').length, 1);
  assert.equal(swapWaits(NOON).length, 1);
  assert.deepEqual(dealsOfVehicle(a.id, { now: NOON }).cards.find((c) => c.kind === 'rent').overdueDays, 0);
  const snap = { cars: [{ vehicleId: b.id, plate: '7902' }] };
  assert.equal(staleQuestions(snap, NOON + 2 * DAY).length, 0, 'обычного «issued?» нет');
  assert.equal(swapWaits(Date.parse(`${day(0)}T09:00:00+07:00`)).length, 0, 'раньше 10:00 не спрашиваем');
  sent.length = 0;
  await aq.scanQuestions(NOON);
  await aq.scanQuestions(NOON + 60e3);
  const asks = sent.filter((s) => /Did it happen/.test(s.text || ''));
  assert.equal(asks.length, 1);
  assert.match(asks[0].text, /#7901 to .*#7902/);
});

test('«no»: вторая машина свободна, деньги — только первой; перепроверка прежний план не вернёт', async () => {
  const q = questions()[0];
  reply(q.sent_id, 'No, still on 7901', NOON + 2 * 60e3);
  await aq.scanQuestions(NOON + 3 * 60e3);
  assert.equal(JSON.parse(questions()[0].data).result, 'done');
  assert.equal(booked('7902').length, 0);
  assert.equal(rent('7901').until, day(4));
  assert.equal(swapWaits(NOON).length, 0);
  const row = db.raw.prepare("SELECT * FROM wa_messages WHERE id = 'SW1'").get();
  assert.deepEqual(moneyPlates(moneyOf(row)), ['7901']);
  assert.equal(row.edited_by, 'swap-answer');
});

test('«yes»: первая вернулась, вторая у клиента до конца, аренда одна', async () => {
  const a = unit('7903', 'ADV 350'); const b = unit('7904', 'XMAX 300');
  rented('7903', '7904', '+66 80 000 7903');
  await aq.scanQuestions(NOON + 3 * 3600e3);
  const q = questions().at(-1);
  assert.equal(q.state, 'asked');
  reply(q.sent_id, 'yes', NOON + 3 * 3600e3 + 60e3);
  await aq.scanQuestions(NOON + 3 * 3600e3 + 2 * 60e3);
  assert.equal(rent('7903'), null, 'первая свободна');
  assert.equal(rent('7904').until, day(4));
  assert.equal(booked('7904').length, 0, 'бронь выполнена');
  const cards = (u) => dealsOfVehicle(u.id, { now: NOON + 4 * 3600e3 }).cards.filter((c) => c.kind === 'rent');
  assert.equal(cards(a).length, 1);
  assert.equal(cards(a)[0].id, cards(b)[0].id, 'одна аренда на двух машинах');
});

test('перенесли на послезавтра: сегодня не спрашиваем, план — на новый день', async () => {
  unit('7905', 'ADV 350'); unit('7906', 'XMAX 300');
  rented('7905', '7906', '+66 80 000 7905');
  await aq.scanQuestions(NOON + 6 * 3600e3);
  const q = questions().at(-1);
  if (q.state !== 'asked') return;   // ночью вопросы не задаём
  reply(q.sent_id, `Not yet, will change on ${dot(2)}`, NOON + 6 * 3600e3 + 60e3);
  await aq.scanQuestions(NOON + 6 * 3600e3 + 2 * 60e3);
  assert.equal(rent('7905').until, day(2));
  assert.equal(booked('7906')[0].from, day(2));
  assert.equal(swapWaits(NOON + DAY).length, 0);
});

test('отчёт о пересадке пришёл сам: ни ожидания, ни вопроса', () => {
  unit('7907', 'ADV 350'); unit('7908', 'XMAX 300');
  rented('7907', '7908', '+66 80 000 7907');
  journal.storeMessage({ id: `SW${++n}`, source: 'live', ts: iso(NOON - DAY + 3600e3), author: '66800000044', authorName: 'Test Manager', mediaCount: 0,
    text: 'Changed the bikes\nFrom: ADV350 #7907\nTo: Xmax300 #7908\n\nContact: +66 80 000 7907' });
  assert.equal(rent('7907'), null);
  assert.equal(rent('7908').until, day(4));
  assert.equal(swapWaits(NOON).filter((w) => w.from === '7907').length, 0);
});
