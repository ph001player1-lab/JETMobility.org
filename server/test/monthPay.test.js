// 🔁 Помесячная оплата (авиационная система, 01.01.2027): «Payment next month … Next payment: 1.02» продлевает аренду после «ок» владельца;
// пока ждём — «вернули?» не спрашиваем и машину никому не предлагаем; деньги не пришли — срок прежний и красное на пульте
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Полдень в Бангкоке: время суток на проверку не влияет; парк в памяти живёт 15 секунд — между шагами проматываем
mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-03-10T12:00:00+07:00') });
const skip = (ms = 20000) => mock.timers.setTime(Date.now() + ms);
const wa = [];
const server = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', () => { if (req.url === '/send') wa.push(JSON.parse(Buffer.concat(parts).toString())); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ id: `WA${wa.length}`, ok: true })); });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
after(() => { server.closeAllConnections(); server.close(); });
process.env.INTERNAL_SECRET = 'test-secret';
process.env.WABOT_URL = `http://127.0.0.1:${server.address().port}`;

const { nextPayIn, kindOf } = await import('../src/journal/parse.js');
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const ev = await import('../src/apEvents.js');
const { actions, monthHooks } = await import('../src/apRegistry.js');
const money = await import('../src/apMoney.js');
const journal = await import('../src/journal/journal.js');
const status = await import('../src/vehicleStatus.js');
const fleet = await import('../src/fleet.js');
const facts = await import('../src/pultFacts.js');
const alerts = await import('../src/apAlerts.js');
const { overdueWhy } = await import('../src/analystQuestions.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { collectErrors } = await import('../src/errorLog.js');
const { bangkokDay, addDaysIso } = await import('../src/util.js');

const FIN = '120363000000000011@g.us';
db.setSetting('wabot_settings', JSON.stringify({ financeGroup: FIN }));
access.saveStaff({ name: 'Owner Test', email: 'owner@example.com', roleId: 'owner', whatsapp: '66800000001', active: true }, 'test', { isAdminEmail: () => false });
const MODEL = 'Honda Click Test';
for (const plate of ['8331', '8332', '8333', '8334', '8335', '8336', '8337']) saveVehicle({ plate, type: 'scooter', brand: 'Honda', model: 'Click Test', clientModel: MODEL }, 'owner@example.com');
fleet.invalidateFleet();

const TODAY = bangkokDay(Date.now());
const day = (n) => addDaysIso(TODAY, n);
const dot = (iso) => iso.split('-').reverse().map((x, i) => (i === 2 ? x.slice(2) : x)).join('.');
const at = (n, hhmm) => Date.parse(`${day(n)}T${hhmm}:00+07:00`);
const NOON = at(0, '12:00');
let n = 0;
const write = (ts, text, id = `MP${n += 1}`) => { journal.storeMessage({ id, source: 'live', ts: new Date(ts).toISOString(), author: '66800000003', authorName: 'Jay Manager', text, mediaCount: 0 }); status.invalidateStatuses(); skip(1000); return id; };
const issue = (plate, from, to) => write(at(from, '11:00'), `Rented\nHonda Click Test #${plate}\n\nFrom: ${dot(day(from))}\nTo: ${dot(day(to))}\n\nRent: 5,000 thb (transferred to company account)\n\nContact\n+66 80 000 04${plate.slice(2)}`);
const pays = (plate, when, next, got = '5,000 thb (Thai card)', head = 'Payment next month:') => write(when, `${head}\n\n🚘Honda Click Test #${plate}\n\nDate: ${dot(bangkokDay(when))}\nDay: month\nPrice: 5.000 thb\n\nReceived (получено): ${got}\n____________________\n❗️Next payment: ${dot(next)}`);
const rowOf = (plate) => db.raw.prepare('SELECT * FROM month_pays WHERE plate = ? ORDER BY id DESC').get(plate);
const until = (plate) => status.statusHistories().get(plate)?.rent?.until || null;
const car = async (plate) => (await fleet.getPortalSnapshot()).cars.find((c) => c.plate === plate);
const freeFor = async (from, to, staff = false) => (await fleet.findAvailableModels('scooter', day(from), day(to), { staff })).find((m) => m.model === MODEL)?.freePlates || [];
const question = (plate) => ev.liveEvents().find((e) => e.kind === 'money' && e.data.month && e.plate === plate);
const press = (event, value) => actions.get('money')({ event, value, who: { name: 'Owner Test' } });

test('дата следующей оплаты: значок, опечатки, русский, старый год; чужие даты не берём', () => {
  const ref = new Date('2026-12-25T10:00:00Z');
  for (const [text, want] of [
    ['Payment next month:\n🚘Haval #1\n❗️Next payment: 1.02.27', '2027-02-01'],
    ['Payment received\nNext payment: 17.01.26', '2027-01-17'],
    ['(extension)\nNext pay: 15.01.27‼️', '2027-01-15'],
    ['Payment received\nNex paymnt - 15.01.27', '2027-01-15'],
    ['Payment received\nNext pyment date: Jan 15', '2027-01-15'],
    ['Оплата за следующий месяц\nСледующая оплата: 15.01', '2027-01-15'],
    ['Помесячная оплата\n➡️ След. платёж 15.01.27', '2027-01-15'],
    ['Payment received\nDate: 15.01.27\nReceived: 6,200 thb', null],
    ['Payment received\nNext payment: 31.02.27', null],
    ['Payment received\nNext payment: later', null],
    ['Payment received\nNext payment: 15.11.27', null],
    ['Payment for next booking: 15.01.27', null]
  ]) assert.equal(nextPayIn(text, ref), want, text);
  for (const t of ['Оплата за следующий месяц\nHonda #4650\nПолучено: 4000', 'Ежемесячная оплата\nHonda #4650\nПолучено: 4000', 'Monthly payment received\nHonda #4650\nReceived: 4,000']) assert.equal(kindOf(t), 'payment', t);
  assert.notEqual(kindOf('Оплата пришла, спасибо'), 'payment');
});

test('перевод: спрашиваем владельца в финансовой группе, пока ждём — машина занята и не просрочена', async () => {
  issue('8331', -31, -1);
  assert.equal((await car('8331')).overdue, true, 'до оплаты срок прошёл');
  pays('8331', at(-1, '12:43'), day(30));
  await money.moneyTick(NOON);
  const e = question('8331');
  assert.ok(e, 'вопрос на пульте');
  assert.match(e.title, /Помесячная оплата: 5 000 ฿/);
  assert.match(e.text, new RegExp(`Honda Click Test 8331: 5 000 ฿, помесячная оплата до ${dot(day(30)).slice(0, 5)}`));
  const m = wa.at(-1);
  assert.equal(m.to, FIN);
  assert.match(m.text, /^@66800000001 помесячная оплата, деньги пришли\?/);
  assert.deepEqual([until('8331'), (await car('8331')).overdue], [day(30), false]);
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM status_fixes').get().n, 0, 'без «ок» срок в базе не меняем');
  // Второй раз не спрашиваем
  const before = wa.length;
  await money.moneyTick(NOON + 60000);
  assert.equal(wa.length, before);
});

test('«ок» продлевает аренду; для клиентов машина занята ещё месяц, сотрудники видят как есть', async () => {
  const said = [];
  assert.equal(await money.payFinReply(question('8331').data.sentIds[0], 'ок', async (t) => said.push(t), NOON), true);
  assert.match(said[0], /Записал/);
  assert.equal(rowOf('8331').state, 'ok');
  assert.equal(until('8331'), day(30));
  assert.equal(question('8331'), undefined);
  assert.deepEqual(monthHooks.of('8331'), { next: day(30), state: 'ok' });
  assert.ok(!(await freeFor(35, 40)).includes('8331'), 'клиентам не предлагаем');
  assert.ok((await freeFor(35, 40, true)).includes('8331'), 'сотруднику видно, что дальше свободна');
  assert.ok((await freeFor(70, 75)).includes('8331'), 'через месяц после следующей оплаты — свободна');
  const rows = await facts.fleetRows();
  const other = rows.find((r) => r.plate === '8337');
  assert.ok(!facts.insteadOf(rows, other, 35, 40, 10).some((x) => x.plate === '8331'), 'помесячную машину на замену не предлагаем');
  // Это не исправление ошибки чтения
  collectErrors();
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM error_log WHERE type = 'fix_dates'").get().n, 0);
});

test('«не пришло» — срок прежний, на пульте красное; деньги нашлись — продлеваем кнопкой', async () => {
  issue('8332', -31, -1);
  pays('8332', at(-1, '13:00'), day(29));
  await money.moneyTick(NOON);
  assert.equal(await press(question('8332'), `no:m${rowOf('8332').id}`), 'Аренду не продлеваю');
  assert.deepEqual([until('8332'), (await car('8332')).overdue], [day(-1), true]);
  const red = ev.eventByKey(`nomonth:${rowOf('8332').id}`);
  assert.equal(red.level, 'red');
  assert.match(red.title, /Помесячная оплата не пришла: Honda Click Test 8332/);
  assert.equal(await press(red, red.data.acts[0].value), 'Аренда продлена');
  assert.equal(until('8332'), day(29));
  assert.equal(ev.eventByKey(`nomonth:${rowOf('8332').id}`), null);
});

test('спрашивать не о чем: наличные в руках, запись бухгалтера, старый отчёт', async () => {
  const before = wa.length;
  issue('8333', -31, -1);
  pays('8333', at(-1, '14:00'), day(28), '5,000 thb in cash');
  issue('8334', -31, -1);
  db.raw.prepare("INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, plate, by_email, by_name) VALUES (?, 'in', 'income', 'rent', 5000, 'THB', 5000, '8334', 'fay@example.com', 'Fay Desk')").run(new Date(at(-1, '16:00')).toISOString());
  pays('8334', at(-1, '15:00'), day(27));
  issue('8335', -45, -15);
  pays('8335', at(-15, '15:00'), day(15));
  await money.moneyTick(NOON);
  assert.equal(wa.length, before);
  assert.deepEqual(['8333', '8334', '8335'].map((p) => [rowOf(p).state, rowOf(p).how, until(p)]), [['ok', 'hand', day(28)], ['ok', 'book', day(27)], ['ok', 'old', day(15)]]);
});

test('договор на полгода с оплатой по месяцам не трогаем; дату, исправленную в карточке, старый отчёт не меняет', async () => {
  issue('8336', -20, 120);
  pays('8336', at(-1, '15:30'), day(29));
  await money.moneyTick(NOON);
  assert.equal(rowOf('8336'), undefined);
  assert.equal(until('8336'), day(120));
  // Сотрудник поправил срок в карточке после продления: верно то, что он поставил
  const opener = status.statusHistories().get('8333').rent.ref;
  skip();
  status.setStatusFix(`group:${opener}`, { to: day(10) }, { name: 'Jay Manager' });
  assert.equal(until('8333'), day(10));
  assert.equal(monthHooks.of('8333'), null);
});

test('дату в сообщении исправили — срок за ней; следующая оплата сменяет прошлую', async () => {
  const id = rowOf('8335').message_id;
  const text = db.raw.prepare('SELECT text FROM wa_messages WHERE id = ?').get(id).text;
  db.raw.prepare('UPDATE wa_messages SET text = ? WHERE id = ?').run(text.replace(dot(day(15)), dot(day(16))), id);
  await money.moneyTick(NOON + 120000);
  assert.equal(until('8335'), day(16));
  pays('8335', at(0, '09:00'), day(46), '5,000 thb cash', 'Monthly payment received');
  await money.moneyTick(NOON + 180000);
  assert.equal(until('8335'), day(46));
  assert.deepEqual(db.raw.prepare("SELECT state FROM month_pays WHERE plate = '8335' ORDER BY id").all().map((x) => x.state), ['ok', 'ok']);
  assert.deepEqual(monthHooks.of('8335'), { next: day(46), state: 'ok' });
});

test('день оплаты прошёл: не «не вернули», а «оплата не записана»; Аналитик называет помесячного клиента', async () => {
  issue('8337', -61, -31);
  pays('8337', at(-31, '12:00'), day(-1));
  await money.moneyTick(NOON);
  assert.equal(until('8337'), day(-1));
  skip();
  const list = (await alerts.conditions(NOON)).filter((c) => c.plate === '8337');
  assert.deepEqual(list.filter((c) => ['late', 'noreturn'].includes(c.kind)).map((c) => [c.kind, c.title]), [['noreturn', 'Помесячная оплата не записана: Honda Click Test 8337']]);
  assert.match(overdueWhy({ plate: '8337' }, null), /^monthly rent, the next payment was due/);
});

test('молчат до следующего дня — красное, и про ключи ни слова; машину вернули — вопрос снят', async () => {
  const id = pays('8336', at(0, '10:00'), day(150), '5,000 thb (Thai card)');
  assert.equal(nextPayIn(db.raw.prepare('SELECT text FROM wa_messages WHERE id = ?').get(id).text, new Date(at(0, '10:00'))), null, 'дальше ста дней — не помесячная оплата');
  issue('8331', -5, 1);
  pays('8331', at(0, '10:30'), day(31));
  await money.moneyTick(NOON);
  const e = question('8331');
  await money.moneyTick(NOON + 26 * 3600000);
  const red = ev.eventById(e.id);
  assert.equal(red.level, 'red');
  assert.match(red.title, /^Помесячная оплата не подтверждена: Honda Click Test/);
  write(at(0, '11:00'), 'Accepted\nHonda Click Test #8331\n\nReturned deposit: 2,000 thb');
  monthHooks.collect(NOON);
  assert.equal(rowOf('8331').state, 'old');
  assert.ok(ev.eventById(e.id).doneAt, 'вопрос закрылся сам');
});
