// 🔎 Какая это машина: по модели, цвету и датам (решение владельца 26.12). Модель в парке одна, цвет назван или свободна
// одна — ставит сам; несколько — короткий вопрос автору «номер · цвет»; номер от другой модели — исправляет или спрашивает.
// WhatsApp-бот — подставной, данные выдуманные.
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
    const id = `av${++wid}`;
    if (rq.url === '/send') sent.push({ ...JSON.parse(raw || '{}'), id });
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify({ id }));
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_API_KEY_ANALYST;
after(() => stub.close());

const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const an = await import('../src/analyst.js');
const aq = await import('../src/analystQuestions.js');
const av = await import('../src/analystVehicle.js');
const { recordOf } = await import('../src/analystObserver.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet, getPortalSnapshot } = await import('../src/fleet.js');
const { invalidateStatuses, addStatusEvent } = await import('../src/vehicleStatus.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '606@g.us' }));
db.setSetting('analyst.dry', '0');
db.setSetting('analyst.dry_exit', '1');

const DAY = 864e5;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const day = (k) => new Date(now + 7 * 3600e3 + k * DAY).toISOString().slice(0, 10);
const dot = (d) => `${d.slice(8)}.${d.slice(5, 7)}.${d.slice(2, 4)}`;
const admin = { email: 'admin@test', name: 'Admin', role: 'admin' };
const AUTHOR = '66800000606';
const fresh = () => { invalidateFleet(); invalidateStatuses(); };
// Вопрос «допишите в отчёт» именно об этом отчёте (просьбы о техпаспортах и прочее — не считаем)
const about = (id) => sent.filter((s) => s.quoted?.id === id);
let n = 0;
const msg = (text, extra = {}) => {
  const id = `T606_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(now - 5 * 60e3), author: AUTHOR, authorName: 'Test Writer', text, mediaCount: 0, ...extra });
  fresh();
  return id;
};
const row = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
const plateOf = (id) => recordOf(row(id)).main[0] || null;
const booking = (model, from = 20, to = 25, phone = '+66 80 000 6060') => `Booking\n${model}\n\nFrom: ${dot(day(from))}\nTo: ${dot(day(to))}\n${to - from + 1} days\n\nRent: 9,000 thb\nContact: ${phone}`;
const car = (plate, brand, model, extra = {}) => saveVehicle({ plate, type: 'scooter', brand, model, clientModel: `${brand} ${model}`, ...extra }, admin.email);

car('6061', 'Yamaha', 'Tracer 9 GT');
car('6062', 'Honda', 'ADV 350', { color: 'Grey' });
car('6063', 'Honda', 'ADV 350', { color: 'Black' });
car('6064', 'Honda', 'ADV 350', { color: 'Red' });
car('6065', 'Honda', 'CB500F');
car('6066', 'Honda', 'Forza 300', { color: 'Black' });
car('6166', 'Honda', 'Forza 300', { color: 'White' });
fresh();

test('модель в парке одна — ставит сам, вопроса нет; «Отменить» возвращает и больше не навязывает', async () => {
  sent.length = 0;
  const id = msg(booking('Tracer900'));
  await aq.scanQuestions(now);
  assert.equal(plateOf(id), '6061');
  assert.equal(about(id).length, 0, 'автора не спрашивает');
  const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE target = ? AND state = 'applied'").get(`msg:${id}`);
  assert.equal(a.rule, 'plate_model');
  assert.deepEqual(JSON.parse(a.data).typo.why, ['model', 'single']);
  await an.undoAction(a.id, admin);
  assert.equal(plateOf(id), null);
  await an.scanAnalyst(now);
  assert.equal(plateOf(id), null, 'отменили — второй раз сам не ставит');
});

test('цвет назван («серая адвшка») — та, что этого цвета', async () => {
  sent.length = 0;
  const id = msg(booking('серая адвшка', 30, 35, '+66 80 000 6061'));
  await aq.scanQuestions(now);
  assert.equal(plateOf(id), '6062');
  assert.equal(about(id).length, 0);
});

test('машин несколько, цвета нет — короткий вопрос «номер · цвет»; ответ «the black one» ставит её', async () => {
  sent.length = 0;
  const id = msg(booking('Honda ADV350', 40, 45, '+66 80 000 6062'));
  await aq.scanQuestions(now);
  assert.equal(plateOf(id), null, 'не гадает');
  assert.equal(about(id).length, 1);
  const [ask] = about(id);
  assert.match(ask.text, /#6062 grey/);
  assert.match(ask.text, /#6063 black/);
  journal.storeMessage({ id: 'T606_ans', source: 'live', ts: iso(Date.now() + 1000), author: AUTHOR, authorName: 'Test Writer', text: 'The black one', mediaCount: 0, quotedId: ask.id });
  await aq.scanQuestions(Date.now() + 2000);
  assert.equal(plateOf(id), '6063');
});

test('нужный цвет занят — не подставляет другую; единственная занята — тоже вопрос', async () => {
  addStatusEvent(saveVehicleOf('6064'), { kind: 'rent', to: day(60), clientName: 'Test Client' }, admin, now - DAY);
  fresh();
  const snap = await getPortalSnapshot();
  const red = av.vehicleFor({ model: 'ADV 350 red', from: day(50), to: day(52) }, snap);
  assert.equal(red.ask, true);
  assert.ok(!red.cars.some((c) => c.plate === '6064'));
  addStatusEvent(saveVehicleOf('6061'), { kind: 'rent', to: day(60), clientName: 'Test Client' }, admin, now - DAY);
  fresh();
  assert.equal(av.vehicleFor({ model: 'Tracer', from: day(50), to: day(52) }, await getPortalSnapshot()).ask, true);
  assert.equal(av.vehicleFor({ model: 'PCX', from: day(50), to: day(52) }, await getPortalSnapshot()), null, 'такой модели нет');
  assert.equal(av.vehicleFor({ model: 'ADV 150', from: day(50), to: day(52) }, await getPortalSnapshot()), null, 'другой объём — не наша');
});

test('номер от машины другой модели: похожий один — исправляет, похожего нет — спрашивает автора', async () => {
  const id = msg(`Rented\nHonda Forza 300 #6065\nFrom: ${dot(day(0))}\nTo: ${dot(day(4))}\nContact: +66 80 000 6063`);
  const out = [];
  await av.vehicleProposals(now, out);
  const p = out.find((x) => x.target === `msg:${id}`);
  assert.ok(p, '#6065 — CB500F, а Forza 300 похожа одна: #6066');
  assert.deepEqual(p.data.fix.main, ['6066']);
  assert.ok(p.confidence >= 90);
  db.raw.prepare("UPDATE wa_messages SET status = 'ignored' WHERE id = ?").run(id);

  const far = msg(`Rented\nHonda Forza 300 #6061\nFrom: ${dot(day(0))}\nTo: ${dot(day(4))}\nContact: +66 80 000 6064`);
  const asks = [];
  const out2 = [];
  await av.vehicleProposals(now, out2, { ask: async (r, t) => asks.push([r.id, t]) });
  // #6061 отличается от #6066 и #6166: одна цифра — только 6066
  const q = out2.find((x) => x.target === `msg:${far}`);
  if (q) assert.deepEqual(q.data.fix.main, ['6066']);
  else assert.match(asks.find(([x]) => x === far)[1], /#6061 is Yamaha Tracer 9 GT/);
});

test('бронь на две машины и отчёт, где номер назван в тексте, — не угадываем', async () => {
  const snap = await getPortalSnapshot();
  const ctx = { ...await av.vehicleCtx(now), snap };
  assert.equal(av.pickProposal(row(msg(booking('X2 Honda CB500F', 70, 75, '+66 80 000 6065'))), ctx, now), null);
  const one = msg(booking('Honda CB500F', 70, 75, '+66 80 000 6066'));
  assert.equal(av.pickProposal(row(one), ctx, now)?.data.plate, '6065');
  assert.equal(av.pickProposal({ ...row(one), text: `${row(one).text}\nnot #6066` }, ctx, now), null);
  assert.equal(av.pickProposal({ ...row(one), edited_by: 'manager@test' }, ctx, now), null, 'запись правил человек');
});

test('в брони названы две разные машины без номеров — одну из них сам не ставит', async () => {
  const text = `Booking\n\n1. Yamaha Tracer 9 GT\n2. Honda CB500F\n\nYamaha Tracer 9 GT\nFrom: ${dot(day(60))}\nTo: ${dot(day(65))}\nRent: 9,000 thb\n\nHonda CB500F\nFrom: ${dot(day(66))}\nTo: ${dot(day(70))}\nRent: 5,000 thb`;
  const id = msg(text);
  await aq.scanQuestions(now);
  await an.scanAnalyst(now);
  assert.equal(plateOf(id), null);
});

test('ответ цветом: только если такая одна', () => {
  const cars = [{ plate: '1', colours: ['grey'] }, { plate: '2', colours: ['black'] }, { plate: '3', colours: ['black'] }, { plate: '4', colours: [] }];
  assert.equal(av.plateByColour('серая', cars), '1');
  assert.equal(av.plateByColour('black', cars), null);
  assert.equal(av.plateByColour('ok', cars), null);
  assert.equal(av.plateByColour('grey #7032', cars), null, 'назван номер — читаем номер');
});

function saveVehicleOf(plate) {
  return db.raw.prepare('SELECT id, plate FROM fleet_vehicles WHERE plate = ?').get(plate);
}
