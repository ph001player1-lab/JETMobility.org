// Аренды, которые есть только в Автопрокате (решение владельца 25.12): законченная не пропадает из списка, пока её не
// внесут или не отметят ошибкой; вопрос в рабочей группе — сразу, со свежими датами и отметкой @; по ответу «клиент,
// телефон, сумма» Аналитик вносит аренду сам. Данные выдуманные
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
    const id = `wm${++wid}`;
    if (rq.url === '/send') sent.push({ ...JSON.parse(raw || '{}'), id });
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
const an = await import('../src/analyst.js');
const aq = await import('../src/analystQuestions.js');
const wm = await import('../src/wsMissing.js');
const wr = await import('../src/analystWsRent.js');
const wi = await import('../src/wsImport.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const vs = await import('../src/vehicleStatus.js');
const { invalidateFleet, getPortalSnapshot } = await import('../src/fleet.js');
const { invalidateDeals } = await import('../src/deals.js');
const { invalidateRentRecon } = await import('../src/rentRecon.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { todayIso } = await import('../src/dates.js');
const access = await import('../src/access.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));
db.setSetting('analyst.dry', '0');
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const iso = (ms) => new Date(ms).toISOString();
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const REAL = Date.now();
const NOON = Date.parse(`${todayIso()}T12:00:00+07:00`);
const day = (offset) => todayIso(new Date(NOON + offset * DAY));
const at16 = (offset) => iso(Date.parse(`${day(offset)}T16:00:00+07:00`));
const staff = { email: 'nick532@test.dev', name: 'Test Nick' };
access.saveStaff({ name: 'Test Nick', email: staff.email, whatsapp: '66800000532', roleId: 'manager' }, 'test', { isAdminEmail: () => false });
let n = 0;
const cars = [];
const setWs = () => {
  _setWsSnapshot({ updatedAt: iso(REAL), windowFrom: iso(REAL - 20 * DAY), windowTo: iso(REAL + 180 * DAY),
    cars: cars.map((c) => ({ ...c, segments: [...c.segments], status: c.segments.some((s) => Date.parse(s.from) <= REAL && REAL < Date.parse(s.to)) ? 'rent' : 'free' })) });
  vs.invalidateStatuses(); invalidateDeals(); invalidateFleet(); invalidateRentRecon(); wm.invalidateWsMissing();
};
/** Машина парка и её аренда в Автопрокате: дни от сегодня */
const car = (plate, ...rents) => {
  const v = saveVehicle({ plate, type: 'car', brand: 'Test', model: `Car ${plate}`, clientModel: `Test Car ${plate}`, vin: `VIN${plate}00000000`, year: '2024' }, 'test');
  cars.push({ id: `w${plate}`, plate, model: `Test Car ${plate}`, segments: rents.map(([a, b]) => ({ kind: 'rent', from: at16(a), to: at16(b) })) });
  setWs();
  return v;
};
const only = async (plate) => (await wi.wsOnlyList()).find((r) => r.plate === plate) || null;
const reply = (quotedId, text, ms) => journal.storeMessage({ id: `T532r_${++n}`, source: 'live', ts: iso(ms), author: '66800000044', authorName: 'Test Manager', text, mediaCount: 0, quotedId });
const question = (plate) => { const r = db.raw.prepare('SELECT * FROM analyst_questions WHERE plate = ? ORDER BY id DESC').get(plate); return r ? { ...r, d: JSON.parse(r.data) } : null; };
const events = (plate) => db.raw.prepare('SELECT * FROM vehicle_events WHERE plate_key = ? AND undone_at IS NULL ORDER BY id').all(plate);
const reset = () => { cars.length = 0; for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_questions', 'booking_checks', 'vehicle_checks']) run(`DELETE FROM ${t}`); run("DELETE FROM settings WHERE key LIKE 'analyst%q_last%'"); sent.length = 0; };

test('сумма и имя из ответа: баты, «k», без телефона и другой валюты', () => {
  assert.equal(wr.amountIn('Ivan Petrov, +66 81 234 5678, 11520 THB'), 11520);
  assert.equal(wr.amountIn('paid 11,520'), 11520);
  assert.equal(wr.amountIn('11.5k'), 11500);
  assert.equal(wr.amountIn('Ivan +66812345678 11 520'), 11520);
  assert.equal(wr.amountIn('Ivan, +7 900 000 00 01'), null, 'телефон — не сумма');
  assert.equal(wr.amountIn('paid 300 usd'), null, 'доллары — не баты');
  assert.equal(wr.amountIn('1. John, 0812345678, 4500', '7101'), 4500);
  assert.equal(wr.amountIn('it is #7101', '7101'), null, 'номер машины — не сумма');
  assert.equal(wr.nameIn('Ivan Petrov, +66 81 234 5678, 11520 THB'), 'Ivan Petrov');
  assert.equal(wr.nameIn('1. John +66812345678'), 'John');
  assert.equal(wr.nameIn('client: Анна, 0812345678'), 'Анна');
  assert.equal(wr.nameIn('+66812345678 paid 5000'), null);
  assert.equal(wr.splitPhone('Ivan +66812345678 11 520').phone, '+66812345678');
  assert.equal(wr.splitPhone('Ivan, +7 900 000 00 01, 5000').phone, '+7 900 000 00 01');
  assert.equal(wr.splitPhone('John 081 234 5678 4500 thb').phone, '081 234 5678');
  assert.equal(wr.splitPhone('rented 22.12-25.12, paid 11520').phone, null);
  assert.equal(wr.splitPhone('5000 3000 1000').phone, null);
  assert.equal(wr.splitPhone('11520 0812345678').phone, '0812345678');
});

test('законченная аренда остаётся в списке; внесённая, бронь и отмеченная ошибкой — нет', async () => {
  reset();
  const v = car('7101', [-4, -1]);
  car('7102', [-2, 3]);
  const a = await only('7101');
  assert.equal(a.ended, true);
  assert.deepEqual([a.from, a.to], [day(-4), day(-1)]);
  const b = await only('7102');
  assert.equal(b.kind, 'rent');
  assert.ok(!b.ended, 'идёт — как раньше');
  // Внесли в портал — ушла; сняли — вернулась
  const r = wm.enterWsRent({ vehicle: v, from: day(-4), to: day(-1), startMs: Date.parse(at16(-4)), endMs: Date.parse(at16(-1)), contact: { name: 'Test Client', phone: '+66 80 000 7101' }, sum: 6000 }, staff);
  assert.equal(r.kind, 'past');
  assert.equal(await only('7101'), null);
  assert.throws(() => wm.enterWsRent({ vehicle: v, from: day(-4), to: day(-1), contact: { name: 'X' }, sum: 1 }, staff), { code: 'in_portal' });
  wm.undoWsRent(r, staff);
  assert.ok(await only('7101'));
  // «Ошибка в Автопрокате» и «Вернуть»
  const m = wm.markWsMistake(await only('7101'), staff);
  assert.equal(await only('7101'), null);
  assert.equal(wm.wsMistakes()[0].plate, '7101');
  assert.equal(wm.wsMistakes()[0].from, day(-4));
  assert.equal(wm.unmarkWsMistake(m.sig), true);
  assert.ok(await only('7101'));
});

test('идущая аренда — ошибка: статус «Верно: портал», «Вернуть» снимает и его', async () => {
  reset();
  car('7103', [-2, 3]);
  const snap = await getPortalSnapshot();
  const c = snap.cars.find((x) => x.plate === '7103');
  const m = wm.markWsMistake(await only('7103'), staff, c);
  assert.ok(m.checkId);
  assert.equal(await only('7103'), null);
  assert.equal(vs.lastCheckOf('7103').choice, 'portal');
  wm.unmarkWsMistake(m.sig);
  assert.equal(vs.lastCheckOf('7103'), null);
  // Отметили ошибкой, а потом подтвердили «Верно: Автопрокат» — отметка больше не действует
  const again = wm.markWsMistake(await only('7103'), staff, (await getPortalSnapshot()).cars.find((x) => x.plate === '7103'));
  assert.equal(wm.isWsMistake('7103', Date.parse(at16(-2))), true);
  vs.addCheck((await getPortalSnapshot()).cars.find((x) => x.plate === '7103'), 'ws', staff);
  assert.equal(wm.isWsMistake('7103', Date.parse(at16(-2))), false);
  assert.equal(wm.unmarkWsMistake(again.sig), false);
  assert.ok((await getPortalSnapshot()).cars.find((x) => x.plate === '7103').wsRent, 'снова в списке «только в Автопрокате»');
});

test('когда появилась и как менялся срок — из истории Автопроката', async () => {
  reset();
  car('7104', [-3, -1]);
  const h = (at, to) => run("INSERT INTO ws_history (at, car_id, plate, status, seg_from, seg_to) VALUES (?, 'w7104', '7104', 'rent', ?, ?)", iso(at), at16(-3), to);
  run("INSERT INTO ws_history (at, car_id, plate, status, seg_from, seg_to) VALUES (?, 'w0', '0000', 'free', NULL, NULL)", iso(REAL - 60 * DAY));
  h(Date.parse(at16(-3)) + 27 * HOUR, at16(4));
  h(Date.parse(at16(-1)) - 4 * HOUR, at16(-1));
  const s = wm.wsRentStory(await only('7104'));
  assert.equal(s.seenAt, iso(Date.parse(at16(-3)) + 27 * HOUR));
  assert.equal(s.changes.length, 1);
  assert.deepEqual([s.changes[0].from, s.changes[0].to], [at16(4), at16(-1)]);
});

test('вопрос — сразу, без перерыва 2 часа; ответ «клиент, телефон, сумма» — внёс сам, «Отменить» возвращает в список', async () => {
  reset();
  car('7105', [-4, -1]);
  db.setSetting('analyst.q_last', iso(NOON - 60e3));
  await an.scanAnalyst(NOON);
  await aq.scanQuestions(NOON + 60e3);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /#7105: Avtoprokat had a rental \d\d\.\d\d–\d\d\.\d\d, it is over, but there is no issue report, client or payment/);
  assert.match(sent[0].text, /2\. there was no such rental — a mistake in Avtoprokat/);
  const q1 = question('7105');
  assert.equal(q1.state, 'asked');
  sent.length = 0;
  reply(q1.sent_id, 'Ivan Petrov, +66 80 000 7105, 11520 THB', NOON + 5 * 60e3);
  await aq.scanQuestions(NOON + 6 * 60e3);
  assert.equal(question('7105').state, 'answered');
  const [e] = events('7105');
  assert.equal(e.kind, 'past');
  assert.deepEqual([e.date_from, e.date_to, e.price, e.client_name], [day(-4), day(-1), 11520, 'Ivan Petrov']);
  assert.match(e.client_phone, /7105/);
  assert.match(sent[0].text, /✅ Thanks! Entered in the portal: Test Car 7105 #7105, rented .*11,520 THB/);
  assert.doesNotMatch(sent[0].text, /Ivan/, 'имени клиента бот в группу не пишет');
  assert.equal(await only('7105'), null);
  const act = db.raw.prepare("SELECT * FROM analyst_actions WHERE kind = 'bookans'").get();
  assert.equal(JSON.parse(act.data).mode, 'ws_rent');
  await an.undoAction(act.id, staff);
  assert.equal(events('7105').length, 0);
  assert.ok(await only('7105'));
});

test('без суммы — спрашивает только сумму; без клиента — только клиента', async () => {
  reset();
  car('7106', [-3, -1]);
  await an.scanAnalyst(NOON);
  await aq.scanQuestions(NOON + 60e3);
  sent.length = 0;
  reply(question('7106').sent_id, '1', NOON + 2 * 60e3);
  await aq.scanQuestions(NOON + 3 * 60e3);
  assert.match(sent[0].text, /Who is the client\?/);
  reply(sent[0].id, 'Anna, +66 80 000 7106', NOON + 4 * 60e3);
  await aq.scanQuestions(NOON + 5 * 60e3);
  assert.match(sent[1].text, /how much was paid/);
  assert.equal(events('7106').length, 0);
  reply(sent[1].id, '4500', NOON + 6 * 60e3);
  await aq.scanQuestions(NOON + 7 * 60e3);
  assert.equal(events('7106')[0].price, 4500);
  assert.equal(events('7106')[0].client_name, 'Anna');
});

test('«2» — ошибка в Автопрокате: из списка ушла, вопрос закрыт', async () => {
  reset();
  car('7107', [-3, -1]);
  await an.scanAnalyst(NOON);
  await aq.scanQuestions(NOON + 60e3);
  sent.length = 0;
  reply(question('7107').sent_id, '2', NOON + 2 * 60e3);
  await aq.scanQuestions(NOON + 3 * 60e3);
  assert.match(sent[0].text, /mistake in Avtoprokat/);
  assert.equal(question('7107').state, 'answered');
  assert.equal(await only('7107'), null);
  assert.equal(wm.wsMistakes().length, 1);
});

test('срок поменяли, пока вопрос ждал: уходит с новыми датами; закрытая, но не спрошенная — открывается снова', async () => {
  reset();
  car('7108', [-3, 5]);
  vs.addCheck((await getPortalSnapshot()).cars.find((x) => x.plate === '7108'), 'ws', staff);
  setWs();
  await an.scanAnalyst(NOON);
  const hyp = () => db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE target = 'car:7108'").get();
  assert.equal(JSON.parse(hyp().data).to, day(5));
  // Вопрос в очереди, не задан; старая версия закрыла догадку, когда аренда кончилась
  run("INSERT INTO analyst_questions (at, key, deal, plate, fresh, question, state, data) VALUES (?, ?, ?, '7108', 0, 'old', 'gone', ?)",
    iso(NOON), `hyp:${hyp().id}:1`, `hyp:${hyp().id}`, JSON.stringify({ kind: 'hyp', hypId: hyp().id, plate: '7108', body: 'old', opts: [{ key: 'rent', label: 'a' }, { key: 'none', label: 'b' }], prio: 2 }));
  run("UPDATE analyst_hypotheses SET state = 'gone' WHERE id = ?", hyp().id);
  cars[0].segments = [{ kind: 'rent', from: at16(-3), to: at16(-1) }];
  setWs();
  await an.scanAnalyst(NOON + 60e3);
  assert.equal(hyp().state, 'open');
  assert.equal(JSON.parse(hyp().data).to, day(-1));
  assert.equal(JSON.parse(hyp().data).ended, true);
  await aq.scanQuestions(NOON + 2 * 60e3);
  const dm = (d) => `${d.slice(8)}.${d.slice(5, 7)}`;
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.includes(`${dm(day(-3))}–${dm(day(-1))}`), sent[0].text);
  assert.match(sent[0].text, /Reply like: «John/, 'вопрос из очереди старой версии — тоже с примером ответа');
  assert.deepEqual(sent[0].mentions, ['66800000532'], 'отметка @ того, кто нажал «Верно: Автопрокат»');
  assert.match(sent[0].text, /@66800000532/);
});

test('ночью не спрашивает; закончилась больше 3 дней назад — в общей очереди с перерывом', async () => {
  reset();
  car('7109', [-3, -1]);
  const night = NOON - 9 * HOUR;
  await an.scanAnalyst(NOON);
  await aq.scanQuestions(night);
  assert.equal(sent.length, 0);
  assert.equal(wr.askNow({ kind: 'status', data: { mode: 'ws_rent', ended: true, endAt: iso(NOON - 5 * DAY) } }, NOON), false);
  assert.equal(wr.askNow({ kind: 'status', data: { mode: 'ws_rent', ended: true, endAt: iso(NOON - DAY) } }, NOON), true);
  assert.equal(wr.askNow({ kind: 'status', data: { mode: 'ws_rent' } }, NOON), true);
});
