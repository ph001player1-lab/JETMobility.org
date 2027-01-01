// Денежные вопросы Аналитика — админу в Telegram, а не бухгалтеру (решение владельца 01.01.2027): по-русски, с кнопками, по одному,
// в рабочее время, без напоминаний; мелочь не спрашиваем; старые вопросы бухгалтеру переходят к админу. Данные выдуманные
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
const serve = async (reply) => {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(reply(JSON.parse(raw || '{}'), req))); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
};
const tg = [];      // ушло в Telegram
const wa = [];      // ушло в WhatsApp
let down = false;   // Telegram не отвечает
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = await serve((body, req) => {
  const method = req.url.split('/').pop();
  if (method === 'sendMessage' && down) return { ok: false, error_code: 403, description: 'Forbidden' };
  if (method === 'sendMessage') tg.push({ ...body, message_id: 500 + tg.length + 1 });
  return { ok: true, result: { message_id: 500 + tg.length } };
});
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = await serve((body, req) => { const id = `w${wa.length + 1}`; if (req.url === '/send') wa.push({ ...body, id }); return { id }; });
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_API_KEY_ANALYST;

const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const aq = await import('../src/analystQuestions.js');
const oa = await import('../src/ownerAsk.js');
const alerts = await import('../src/apAlerts.js');
const ev = await import('../src/apEvents.js');
const access = await import('../src/access.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { todayIso } = await import('../src/dates.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));
db.setSetting('analyst.dry', '0');
const staff = (s) => access.saveStaff({ active: true, ...s }, 'test', { isAdminEmail: () => false });
staff({ name: 'Test Accountant', email: 'fin861@test.dev', whatsapp: '66800000077', roleId: 'finance' });
staff({ name: 'Test Admin', email: 'adm861@test.dev', roleId: 'admin', telegramId: '700861' });
staff({ name: 'Test Admin Two', email: 'adm862@test.dev', roleId: 'admin', telegramId: '700861' });   // тот же человек, вторая запись
staff({ name: 'Test Owner', email: 'own861@test.dev', roleId: 'owner', telegramId: '700001' });

const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const get = (sql, ...a) => db.raw.prepare(sql).get(...a);
const H = 3600e3;
const NOON = Date.parse(`${todayIso()}T12:00:00+07:00`);
const iso = (ms) => new Date(ms).toISOString();
const row = (hypId) => get('SELECT * FROM analyst_questions WHERE deal = ? ORDER BY id DESC', `hyp:${hypId}`);
const dataOf = (r) => JSON.parse(r.data);
const plain = (m) => String(m.text).replace(/<[^>]+>/g, '').replace(/[\u00a0\u202f]/g, ' ');
const buttons = (m) => (m.reply_markup?.inline_keyboard || []).flat();
const fin = () => wa.filter((m) => m.to === '222@g.us');
const press = (b) => alerts.alertsCallback({ id: 'cb', from: { id: 700861 }, message: { chat: { id: 700861 }, message_id: 1, text: 'x' } }, b.callback_data.slice(3));
const write = (text, to, from = 700861) => alerts.alertsTelegram({ chat: { id: from }, from: { id: from }, text, reply_to_message: to ? { message_id: to } : undefined });
const reset = () => {
  run('DELETE FROM analyst_questions'); run('DELETE FROM ap_events'); run("UPDATE analyst_hypotheses SET state = 'no' WHERE state = 'open'");
  for (const k of ['analyst.q_last', 'analyst.q_last_fin', 'analyst.q_day', 'accountant.ask']) db.setSetting(k, '');
  tg.length = 0; wa.length = 0;
};

let n = 0;
/** Расход без машины: чья это техника, понять не удалось */
function expense(thb, plate) {
  n += 1;
  const v = saveVehicle({ plate, type: 'scooter', brand: 'Test', model: 'Test PCX', clientModel: 'Test PCX', vin: `TESTVIN${plate}`, year: '2024', taxUntil: '2028-12-01', cascoUntil: '2028-12-01' }, 'test');
  invalidateFleet();
  const day = todayIso();
  const id = Number(run("INSERT INTO expenses (date, amount, currency, thb, category, method, note, by_name, created_at) VALUES (?, ?, 'THB', ?, 'repair', 'cash', 'brake pads', 'Test Shop', ?)", day, thb, thb, iso(NOON)).lastInsertRowid);
  const data = { expense: { id, key: `exp:${id}`, thb, date: day, category: 'repair', who: 'Test Shop', text: 'brake pads' },
    cars: [{ vehicleId: v.id, plate, model: 'Test PCX' }, { vehicleId: 0, plate: '0000', model: 'Test Other' }], best: String(v.id) };
  const h = Number(run("INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state) VALUES (?, ?, 'money_expense', 'expense', ?, ?, 60, 'open')",
    iso(NOON), `expense:test861:${n}`, `expense:${id}`, JSON.stringify(data)).lastInsertRowid);
  run('INSERT OR IGNORE INTO fin_daily (day, data, at, created_at) VALUES (?, ?, ?, ?)', day, '{}', iso(NOON), iso(NOON));
  return { h, id, v };
}

test('вопрос о деньгах — админу в Telegram по-русски с кнопками; бухгалтеру ни слова; кнопка вносит', async () => {
  reset();
  const x = expense(3200, '8611');
  await aq.scanQuestions(NOON - 4 * H);
  assert.equal(tg.length, 0, 'до 10:00 не пишем');
  await aq.scanQuestions(NOON);
  assert.equal(tg.length, 1, 'один человек — одно сообщение, владельцу не шлём');
  assert.equal(String(tg[0].chat_id), '700861');
  assert.match(plain(tg[0]), /^💰 За какую технику расход 3 200 ฿\?\n\d\d\.\d\d\.\d{4}, статья «Ремонт и мастерская»\. «brake pads» Записал\(а\): Test Shop\./);
  assert.match(plain(tg[0]), /ответьте на это сообщение своими словами/);
  const b = buttons(tg[0]);
  assert.deepEqual(b.filter((q) => q.callback_data).map((q) => q.text), ['Test PCX 8611', 'Test Other 0000', 'Ни за одну из них', 'Не знаю']);
  for (const q of b) assert.ok(Buffer.byteLength(q.callback_data || '') <= 64, 'предел Telegram');
  assert.equal(fin().length, 0);
  assert.equal(row(x.h).state, 'asked');
  // Он же — на «Пульте», с теми же кнопками
  const e = ev.liveEvents().find((q) => q.kind === 'money');
  assert.equal(e.level, 'yellow');
  assert.equal(e.data.acts.length, 4);

  await press(b[0]);
  assert.equal(get('SELECT plate FROM expenses WHERE id = ?', x.id).plate, '8611');
  assert.equal(row(x.h).state, 'answered');
  assert.equal(get('SELECT state FROM analyst_hypotheses WHERE id = ?', x.h).state, 'yes');
  assert.equal(ev.liveEvents().length, 0);
  assert.equal(fin().length, 0);
});

test('по одному: следующий — через полчаса после ответа, без ответа — через сутки; напоминаний нет, не больше 6 в день', async () => {
  reset();
  const small = expense(1500, '8621'); const big = expense(9000, '8622'); expense(2500, '8623');
  await aq.scanQuestions(NOON);
  assert.match(plain(tg[0]), /9 000 ฿/, 'сначала где больше денег');
  await aq.scanQuestions(NOON + 3 * H);
  assert.equal(tg.length, 1, 'ждём ответа');
  await press(buttons(tg[0])[0]);
  run('UPDATE analyst_questions SET answered_at = ? WHERE id = ?', iso(NOON + 3 * H), row(big.h).id);
  await aq.scanQuestions(NOON + 3 * H + 10 * 60e3);
  assert.equal(tg.length, 1, 'не сразу следующий');
  await aq.scanQuestions(NOON + 3 * H + 31 * 60e3);
  assert.equal(tg.length, 2);
  assert.match(plain(tg[1]), /2 500 ฿/);
  // Сутки молчания: не напоминаем, а присылаем следующий; прежний ждёт на пульте
  await aq.scanQuestions(NOON + 24 * H);
  assert.equal(tg.length, 2);
  await aq.scanQuestions(NOON + 27.6 * H);
  assert.equal(tg.length, 3);
  assert.match(plain(tg[2]), /1 500 ฿/);
  assert.equal(ev.liveEvents().length, 2);
  await aq.scanQuestions(NOON + 20 * 24 * H);
  assert.equal(tg.length, 3, 'больше ничего и никогда о том же');
  assert.equal(row(small.h).state, 'asked', 'не «истекает»');
  for (let i = 0; i < oa.DAY_MAX; i += 1) run("INSERT INTO analyst_questions (at, key, deal, fresh, question, state, asked_at, answered_at, data) VALUES (?, ?, 'x', 0, 'q', 'answered', ?, ?, '{\"boss\":true}')", iso(NOON), `t:${i}`, iso(NOON - H), iso(NOON - H));
  run("DELETE FROM analyst_questions WHERE state = 'asked'");
  assert.equal(oa.bossFree(NOON), false, 'предел дня');
  assert.equal(oa.bossFree(NOON + 24 * H), true);
});

test('«Не знаю» — больше не спрашиваем, деньги не тронуты; мелочь не спрашиваем вовсе', async () => {
  reset();
  const x = expense(4000, '8631'); const tiny = expense(350, '8632');
  await aq.scanQuestions(NOON);
  await press(buttons(tg[0]).find((b) => b.text === 'Не знаю'));
  assert.equal(get('SELECT plate FROM expenses WHERE id = ?', x.id).plate, null);
  assert.equal(dataOf(row(x.h)).result, 'unknown');
  assert.equal(get('SELECT state FROM analyst_hypotheses WHERE id = ?', x.h).state, 'open', 'остаётся во вкладке «Аналитик»');
  await aq.scanQuestions(NOON + 25 * H);
  assert.equal(tg.length, 1);
  assert.equal(row(tiny.h), undefined);
});

test('ответ своими словами: номер машины — понял и внёс; непонятное — сохранил и просит кнопку', async () => {
  reset();
  const x = expense(5000, '8641');
  await aq.scanQuestions(NOON);
  const id = tg[0].message_id;
  assert.equal(await write('привет', id, 700001), false, 'не тому, кому прислали');
  assert.equal(await write('спрошу у механика вечером', id), true);
  assert.match(plain(tg.at(-1)), /Нажмите кнопку под вопросом/);
  assert.equal(row(x.h).state, 'asked');
  assert.equal(await write('1', id), true);
  assert.match(plain(tg.at(-1)), /^✅ Записал: Test PCX 8641/);
  assert.equal(get('SELECT plate FROM expenses WHERE id = ?', x.id).plate, '8641');
  assert.equal(await write('ещё раз', id), false, 'вопрос закрыт');
});

test('вопросы, которые уже ждали бухгалтера, переходят к админу; если она всё-таки ответила — принимаем', async () => {
  reset();
  const x = expense(6000, '8651');
  db.setSetting('accountant.ask', '1');
  await aq.scanQuestions(NOON);
  assert.equal(fin().length, 1, 'прежний порядок по настройке');
  assert.equal(tg.length, 0);
  db.setSetting('accountant.ask', '');
  await aq.scanQuestions(NOON + H);
  assert.equal(fin().length, 1, 'ни напоминаний, ни новых вопросов');
  assert.equal(tg.length, 1);
  assert.equal(row(x.h).sent_id, fin()[0].id, 'прежний вопрос помним');
  assert.equal(await aq.financeReply({ id: 'F861', ts: iso(NOON + 2 * H), author: '66800000077', authorName: 'Test Accountant', text: '1', quotedId: fin()[0].id }, NOON + 2 * H), true);
  assert.equal(get('SELECT plate FROM expenses WHERE id = ?', x.id).plate, '8651');
  assert.equal(ev.liveEvents().length, 0, 'с пульта ушло');
});

test('решили в портале — вопрос снят и с пульта; Telegram не дошёл — вопрос не потерян', async () => {
  reset();
  const x = expense(7000, '8671');
  down = true;
  await aq.scanQuestions(NOON);
  assert.equal(row(x.h).state, 'queued');
  assert.equal(ev.liveEvents().length, 0);
  down = false;
  await aq.scanQuestions(NOON + 60e3);
  assert.equal(tg.length, 1);
  run("UPDATE analyst_hypotheses SET state = 'yes' WHERE id = ?", x.h);
  await aq.scanQuestions(NOON + H);
  assert.equal(row(x.h).state, 'gone');
  assert.equal(ev.liveEvents().length, 0);
});

test('слова вопросов: суммы, машины и даты по-русски; одинаковые суммы — одна кнопка', () => {
  const rental = { plate: '8671', model: 'Test Bike', fromDay: '2026-12-19', toDay: '2026-12-20' };
  const h = { kind: 'money', data: { rental, contract: 6500, group: 3250, received: 4000, acc: 3250 } };
  assert.equal(oa.bossText(h).text.replace(/\u00a0/g, ' '), 'Аренда 19.12 – 20.12. Суммы разные: договор – 6 500 ฿, отчёт в группе – 3 250 ฿, портал – 4 000 ฿, бухгалтер – 3 250 ฿.');
  const keys = ['contract', 'group', 'portal', 'acc', 'ok'].map((key) => ({ key, label: key }));
  assert.deepEqual(oa.bossOptions(h, keys).map((o) => o.label), ['6 500 ฿ (договор)', '3 250 ฿ (отчёт в группе, бухгалтер)', '4 000 ฿ (портал)', 'Всё верно, ничего не менять']);
  // Деньги без аренды: показываем сам отчёт, без телефона клиента и ссылок
  run("INSERT INTO wa_messages (id, source, ts, author, text, kind, data, status) VALUES ('M8672', 'live', ?, '66800000031', 'Booking\nTest Bike\nRent: 5,000 thb\nContact: +66 80 000 8672\nhttps://maps.app.goo.gl/x', 'booking', '{}', 'ok')", iso(NOON));
  const pay = oa.bossText({ kind: 'pay', data: { pay: { key: 'gM8672', day: '2026-12-02', thb: 5000, src: 'group', note: 'Booking' } } });
  assert.equal(pay.text.replace(/\u00a0/g, ' '), 'Деньги получены 02.12.2026, а чья это аренда, не понятно.\nОткуда: отчёт в рабочей группе «Booking Test Bike Rent: 5,000 thb Contact: …».');
  assert.match(oa.bossText({ kind: 'cash', data: { mode: 'repair_cost', plate: '8671', model: 'Test Bike', from: '2026-12-10', to: '2026-12-10' } }).title, /Был ли расход на ремонт: Test Bike 8671\?/);
  assert.match(oa.bossText({ kind: 'twin', data: { portals: [{ thb: 1800, day: '2026-12-16', what: 'rent' }], group: { plate: '8671', model: 'Test Bike', day: '2026-12-16' }, part: 'booking_received', partThb: 1800 } }).text, /предоплата 1 800 ฿/);
});

test('вопрос без разумного ответа не задаём: аренды другой модели, с другого дня или уже оплаченные — не варианты', () => {
  for (const [plate, model] of [['8681', 'Test Jolion'], ['8682', 'Test Ranger']]) saveVehicle({ plate, type: 'car', brand: 'Test', model: model.slice(5), clientModel: model }, 'test');
  invalidateFleet();
  run("UPDATE wa_messages SET kind = 'booking', data = ? WHERE id = 'M8672'", JSON.stringify({ plates: [], fields: { model: 'Test jolian', from: '2026-12-05' } }));
  const rent = (key, model, fromDay, expected = 9000, received = 500) => ({ key, model, fromDay, toDay: '2026-12-20', expected, received });
  const fit = (rentals, src = 'group') => oa.fitRentals({ pay: { key: 'gM8672', src }, rentals }).map((r) => r.key);
  assert.deepEqual(fit([rent('a', 'Test Ranger', '2026-12-05'), rent('b', 'Test Jolion', '2026-12-05'), rent('c', 'Test Jolion', '2026-11-20'), rent('d', 'Test Jolion', '2026-12-05', 9000, 9500)]), ['b']);
  assert.deepEqual(fit([rent('a', 'Test Ranger', '2026-12-05')]), [], 'спрашивать не о чем');
  assert.deepEqual(fit([rent('a', 'Test Ranger', '2026-11-01'), rent('d', 'Test Jolion', '2026-12-05', 100, 100)], 'portal'), ['a'], 'не из отчёта — только неоплаченные');
});

test('вопрос Аналитика и вечерний список оплат — разные вопросы, хотя оба «money»: проверка оплат чужой не трогает', async () => {
  const am = await import('../src/apMoney.js');
  const e = ev.openEvent({ module: 'analyst', kind: 'money', level: 'yellow', key: 'money:863', title: 'Test', text: '', data: { question: 863, reply: true, sentIds: ['q863'] }, again: true });
  run("INSERT INTO fin_reports (message_id, source, ts, author, text, kind, status) VALUES ('f863', 'live', ?, '66800000001', 'ок', 'note', 'ok')", iso(NOON));
  const errors = [];
  const old = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try { await am.moneyTick(NOON); } finally { console.error = old; }
  assert.deepEqual(errors, []);
  assert.equal(am.moneyQuestion(Date.parse(ev.eventById(e.id).at)), null, 'на пульте это не вечерний список');
  assert.equal(await am.payFinReply('q863', 'ок', async () => 'x', NOON), false, 'ответ в группе — не про чеки');
  const now = ev.eventById(e.id);
  assert.ok(!now.doneAt && now.level === 'yellow' && !now.data.free, 'вопрос не тронут');
  ev.closeEvent(e.id, { answer: 'тест' });
});

/* ------------------------------------------------------------ ИИ-диспетчер: решение с основанием вместо вопроса */

const { desk } = await import('../src/apRegistry.js');
const withDesk = async (fn) => {
  const was = { alive: desk.alive, told: desk.told, takes: desk.takes };
  const lines = [];
  Object.assign(desk, { alive: () => true, told: (x) => lines.push(x), takes: () => false });
  try { await fn(lines); } finally { Object.assign(desk, was); }
};

test('диспетчер работает: мелочь решается без вопроса, сразу вся; запись не тронута, в ленте — решение с основанием', () => withDesk(async (lines) => {
  reset();
  const a = expense(3200, '8691'); const b = expense(4050, '8692');
  await aq.scanQuestions(NOON);
  assert.equal(tg.length, 0, 'человека не отвлекаем');
  assert.equal(lines.length, 2);
  assert.match(lines[0].decision, /оставить как есть/);
  assert.match(lines[0].because, /Ни один вариант не подтверждён/);
  for (const x of [a, b]) { assert.equal(row(x.h).state, 'answered'); assert.equal(get('SELECT plate FROM expenses WHERE id = ?', x.id).plate, null); }
  assert.equal(oa.bossFree(NOON), true, 'свои решения не занимают очередь человека');
}));

test('диспетчер работает: крупная сумма — владельцу, но с решением и основанием', () => withDesk(async (lines) => {
  reset();
  const x = expense(25000, '8693');
  await aq.scanQuestions(NOON);
  assert.equal(lines.length, 0);
  assert.equal(tg.length, 1);
  const e = ev.liveEvents().find((q) => q.kind === 'money');
  assert.ok(e.data.decision && e.data.because);
  assert.equal(e.data.acts.filter((q) => q.main).length, 1, 'склоняется к одному ответу');
  assert.ok(e.data.acts.some((q) => q.label === 'Оставить как есть'));
  assert.equal(row(x.h).state, 'asked');
}));

test('к чему склоняется: две совпавшие суммы из трёх верны; одинаковые суммы — одни деньги; выплата инвестору — только владелец', () => {
  const money = oa.leanOf({}, { h: { kind: 'money', data: { contract: 3250, group: 3250, received: 4000 } }, opts: [{ key: 'contract', label: '3 250 ฿' }, { key: 'ok', label: '4 000 ฿' }] });
assert.equal(money.o.key, 'contract'); assert.equal(money.sure, true);
  assert.match(money.because.replace(/[\u00a0\u202f]/g, ' '), /Совпали договор и отчёт в группе: 3 250 ฿\. Отличается: портал – 4 000 ฿/);
  const twin = oa.leanOf({ money: 5000 }, { h: { kind: 'twin', data: { portals: [{ thb: 5000 }], group: { total: 5000 } } }, opts: [{ key: 'same', label: 'Одни' }, { key: 'other', label: 'Разные' }] });
  assert.equal(twin.o.key, 'same'); assert.equal(twin.sure, true);
  const inv = oa.leanOf({ money: 500 }, { h: { kind: 'invpay', data: { best: 'a' } }, opts: [{ key: 'a', label: 'А' }] });
  assert.equal(inv.sure, false, 'даже маленькую');
});
