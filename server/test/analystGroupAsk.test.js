// 🔎 Аналитик — догадки сами вопросом в группу (решение владельца 22.12): по одному вопросу, варианты с номерами,
// ответ «3» Аналитик вносит сам; непонятно — переспрашивает номером; нет ответа — 3 напоминания с отметкой @,
// потом «без ответа» в «Обзоре»; деньги — бухгалтеру по-тайски в финансовой группе и только после её отчёта за день;
// одна причина — одна строка «Обзора»; счёт дня. Данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Бот WhatsApp — заглушка: что ушло в группы и кого отметили
const sent = [];
let wid = 0;
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    const id = `ga${++wid}`;
    if (rq.url === '/send') sent.push({ ...JSON.parse(raw || '{}'), id });
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify({ id }));
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
// Без ИИ: ответы понимают правила (номер, «да / нет», значение варианта)
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_API_KEY_ANALYST;
after(() => stub.close());

const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const aq = await import('../src/analystQuestions.js');
const access = await import('../src/access.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { isSold } = await import('../src/sold.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { todayIso } = await import('../src/dates.js');
const { ruleAnswer, dayScore } = await import('../src/analystAsk.js');
const { resetProblemsCache } = await import('../src/dashboard.js');
const { analystNotes, mergeSameCause } = await import('../src/analystOverview.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));
db.setSetting('analyst.dry', '0');
// Прежний порядок: деньги — бухгалтеру. По умолчанию выключен (решение 01.01), новый порядок — ownerAsk.test.js
db.setSetting('accountant.ask', '1');
const admin = { email: 'admin449@test.dev', name: 'Test Admin', role: 'admin' };
access.saveStaff({ name: 'Test Manager', email: 'mgr449@test.dev', whatsapp: '66800000031', roleId: 'manager' }, admin.email, { isAdminEmail: () => false });
access.saveStaff({ name: 'Test Accountant', email: 'fin449@test.dev', whatsapp: '66800000077', roleId: 'finance' }, admin.email, { isAdminEmail: () => false });

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const iso = (ms) => new Date(ms).toISOString();
const MIN = 60e3;
const HOUR = 60 * MIN;
// «Сейчас» — сегодня 12:00 по Бангкоку (рабочее время)
const NOON = Date.parse(`${todayIso()}T12:00:00+07:00`);
const rowOf = (hypId) => db.raw.prepare('SELECT * FROM analyst_questions WHERE deal = ? ORDER BY id DESC').get(`hyp:${hypId}`);
const dataOf = (row) => JSON.parse(row.data);
let n = 0;
const reply = (quotedId, text, ms, author = '66800000031') => {
  const id = `T449r_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author, authorName: 'Test Writer', text, mediaCount: 0, quotedId });
  return id;
};
const reset = () => {
  run('DELETE FROM analyst_questions');
  run("UPDATE analyst_hypotheses SET state = 'no' WHERE state = 'open'");
  db.setSetting('analyst.q_last', '');
  db.setSetting('analyst.q_last_fin', '');
  db.setSetting('analyst.q_day', '');
  // «Сейчас» в тестах идёт и назад — список предупреждений считать заново
  resetProblemsCache();
  sent.length = 0;
};
// Машины тестов — с VIN, годом и датами налога: других вопросов (техпаспорт, налог) нет
const DOCS = { vin: 'TESTVIN0000000001', year: '2024', taxUntil: '2027-12-01', cascoUntil: '2027-12-01' };

/** Карточка «Парка», которой нет в Автопрокате, — догадка «нет в Автопрокате» */
function nowsHyp(plate, model = 'Test Forza 350') {
  const unit = saveVehicle({ plate, type: 'scooter', brand: 'Test', model, clientModel: model, ...DOCS }, 'test');
  invalidateFleet();
  const data = { mode: 'nows', plate, model, vehicleId: unit.id, portalStatus: 'free', msgs: { n30: 0, n90: 0 }, portal: {}, similar: [],
    why: ['portal_events'], best: 'keep', options: ['keep', 'rented', 'archive', 'none'] };
  const info = run(`INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state) VALUES (?, ?, 'fleet_nows', 'fleet', ?, ?, 70, 'open')`,
    iso(Date.now()), `fleet:nows:${plate}:`, `car:${plate}`, JSON.stringify(data));
  return { id: Number(info.lastInsertRowid), unit };
}
// В Автопрокате — только другая машина
_setWsSnapshot({ updatedAt: iso(Date.now()), cars: [{ id: 501, plate: '1111', wsModel: 'Other Bike (1111)', model: '', type: null, status: 'free', freeFrom: null, freeWeek: true, deposit: null, tariffs: [], segments: [] }] });

test('правила ответа: номер, значение ровно одного варианта; два значения — не понял', () => {
  const opts = [{ key: 'VINAAA111', label: 'VINAAA111' }, { key: 'VINBBB222', label: 'VINBBB222' }];
  assert.equal(ruleAnswer({ kind: 'field' }, opts, '2').key, 'VINBBB222');
  assert.deepEqual(ruleAnswer({ kind: 'field' }, opts, 'the plate says vinaaa111'), { key: 'VINAAA111', pct: 93, how: 'value' });
  assert.equal(ruleAnswer({ kind: 'field' }, opts, 'VINAAA111 or VINBBB222, not sure'), null);
  assert.equal(ruleAnswer({ kind: 'field' }, opts, 'no idea'), null);
});

test('догадка сама — вопросом в группу с номерами; «3» Аналитик вносит сам (в архив) и отвечает «Done»', async () => {
  reset();
  const { id } = nowsHyp('7920');
  await aq.scanQuestions(NOON);
  assert.equal(sent.length, 1, 'один вопрос');
  const q1 = sent[0];
  assert.equal(q1.to, '111@g.us');
  assert.match(q1.text, /Test Forza 350 #7920 is not in Avtoprokat\. Is it still ours\?/);
  assert.match(q1.text, /1\. yes, ours and free now/);
  assert.match(q1.text, /2\. yes, ours and rented now/);
  assert.match(q1.text, /3\. no: sold or returned to the owner/);
  assert.match(q1.text, /Reply with the number/);
  assert.match(q1.text, /\[portal #an\d+\]/, 'метка бота — чтобы ответы на него не читались как отчёт');
  assert.equal(dataOf(rowOf(id)).opts.length, 3, '«none» людям не предлагаем у этой догадки');

  reply(q1.id, '3', NOON + 5 * MIN);
  await aq.scanQuestions(NOON + 6 * MIN);
  const row = rowOf(id);
  assert.equal(row.state, 'answered');
  const d = dataOf(row);
  assert.equal(d.result, 'applied');
  assert.deepEqual(d.picked, { key: 'archive', pct: 97, how: 'number' });
  assert.ok(d.verifyAt, 'после внесения — проверить «Обзор»');
  const h = db.raw.prepare('SELECT state FROM analyst_hypotheses WHERE id = ?').get(id);
  assert.equal(h.state, 'yes');
  assert.ok(isSold('7920'), 'машина в архиве');
  const thanks = sent.at(-1);
  assert.match(thanks.text, /✅ Thanks! Done: no: sold or returned to the owner/);
  assert.equal(thanks.quoted?.id, `T449r_${n}`, '«спасибо» — ответом на ответ');

  // Через 10 минут — проверка: предупреждения по машине больше нет
  await aq.scanQuestions(NOON + 20 * MIN);
  assert.equal(dataOf(rowOf(id)).verified?.gone, true);
});

test('непонятный ответ — «ответьте номером» (до 2 раз), потом «не понял»', async () => {
  reset();
  const { id } = nowsHyp('7921');
  await aq.scanQuestions(NOON);
  const q1 = sent[0];
  reply(q1.id, 'hmm, let me check with Nic', NOON + 5 * MIN);
  await aq.scanQuestions(NOON + 6 * MIN);
  assert.equal(rowOf(id).state, 'asked');
  const again = sent.at(-1);
  assert.match(again.text, /not sure which one you mean\. Please reply with the number:\n1\. /);
  // Ответ на «не понял» — тоже ответ на вопрос
  reply(again.id, 'still checking', NOON + 10 * MIN);
  await aq.scanQuestions(NOON + 11 * MIN);
  assert.equal(dataOf(rowOf(id)).reasks, 2);
  reply(again.id, 'whatever', NOON + 15 * MIN);
  await aq.scanQuestions(NOON + 16 * MIN);
  assert.equal(rowOf(id).state, 'unclear');
  assert.equal(db.raw.prepare('SELECT state FROM analyst_hypotheses WHERE id = ?').get(id).state, 'open', 'сам ничего не поменял');
});

test('нет ответа: одно напоминание с отметкой @ в 12:00 завтра, потом «без ответа» в «Обзоре» (решение 01.01)', async () => {
  reset();
  const { id, unit } = nowsHyp('7922');
  // Последним машину менял менеджер — его и отметить
  addStatusEvent(unit, { kind: 'free' }, { email: 'mgr449@test.dev', name: 'Test Manager' }, NOON - 3 * 86400e3);
  invalidateStatuses();
  await aq.scanQuestions(NOON);
  const q1 = sent[0];
  assert.ok(q1);
  await aq.scanQuestions(NOON + 2 * HOUR);
  await aq.scanQuestions(NOON + 6.5 * HOUR);
  assert.equal(sent.length, 1, 'в тот же день не напоминает');

  const tomorrow = NOON + 24 * HOUR;
  await aq.scanQuestions(tomorrow);
  const p1 = sent.at(-1);
  assert.match(p1.text, /^🔔 @66800000031 Reminder: please answer the question above/);
  assert.deepEqual(p1.mentions, ['66800000031']);
  assert.equal(p1.quoted?.id, q1.id, 'ответом на свой вопрос');
  assert.equal(dataOf(rowOf(id)).pings, 1);

  // Ответ на напоминание — тоже ответ… но его нет: через 2 рабочих часа — «без ответа»
  await aq.scanQuestions(tomorrow + 2 * HOUR + MIN);
  const row = rowOf(id);
  assert.equal(row.state, 'expired');
  assert.equal(dataOf(row).noAnswer, true);
  assert.equal(sent.length, 2, 'больше не пишет');
  const note = analystNotes([{ code: 'not_in_ws', plate: '7922', title: 'Test Forza 350 #7922', level: 'warning' }], 'ru', tomorrow + 3 * HOUR);
  assert.match(note[0].an?.text || '', /без ответа: вопрос и напоминание/);
  assert.equal(dayScore(tomorrow + 3 * HOUR).noAnswer, 1);
});

test('клиент скоро приедет, а машина занята — такой вопрос раньше напоминания и раньше остальной очереди', async () => {
  reset();
  nowsHyp('7931');
  await aq.scanQuestions(NOON);
  assert.equal(sent.length, 1);
  // Пока ждём ответа, появилось пересечение: аренда над бронью, которая начинается через 5 дней
  const v = saveVehicle({ plate: '7932', type: 'scooter', brand: 'Test', model: 'Test Forza 350', clientModel: 'Test Forza 350', ...DOCS, wsIgnore: true }, 'test');
  invalidateFleet();
  const day = (n) => todayIso(new Date(NOON + n * 86400e3));
  const data = { mode: 'book_overlap', v: 2, type: 'rent', case: 'ahead', plate: '7932', model: 'Test Forza 350', vehicleId: v.id, pair: 't', why: [], alts: [], best: 'other',
    a: { kind: 'rent', from: day(-2), to: day(12) }, b: { kind: 'reserve', from: day(5), to: day(9) } };
  const id = Number(run(`INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state) VALUES (?, 'bover2:7932:t', 'booking_ahead', 'status', 'car:7932', ?, 60, 'open')`,
    iso(Date.now()), JSON.stringify(data)).lastInsertRowid);
  await aq.scanQuestions(NOON + 2 * HOUR);
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /Where do we move the booking\?/);
  assert.equal(rowOf(id).state, 'asked');
  // Следующим — отложенное напоминание
  await aq.scanQuestions(NOON + 24 * HOUR);
  assert.match(sent.at(-1).text, /Reminder: please/);
});

test('о прошлых делах — не больше 3 сообщений в день, в закрытый день офиса — ни одного (решение 01.01)', async () => {
  reset();
  for (const plate of ['8941', '8942', '8943', '8944', '8945']) nowsHyp(plate);
  const TEN = NOON - 2 * HOUR;
  for (let h = 0; h < 9; h += 1) await aq.scanQuestions(TEN + h * HOUR);
  assert.equal(sent.length, 3, 'четвёртый ждёт завтра, хотя перерыв в 2 часа прошёл');
  db.setSetting('office.days_off', JSON.stringify([todayIso(new Date(NOON + 24 * HOUR))]));
  for (let h = 0; h < 9; h += 2) await aq.scanQuestions(TEN + (24 + h) * HOUR);
  assert.equal(sent.length, 3, 'офис закрыт — не отвлекаем');
  db.setSetting('office.days_off', '[]');
  await aq.scanQuestions(TEN + 50 * HOUR);
  assert.equal(sent.length, 4);
});

test('решили в портале — не напоминает', async () => {
  reset();
  const { id } = nowsHyp('7923');
  await aq.scanQuestions(NOON);
  assert.equal(sent.length, 1);
  run("UPDATE analyst_hypotheses SET state = 'yes' WHERE id = ?", id);
  await aq.scanQuestions(NOON + 2 * HOUR);
  assert.equal(sent.length, 1);
  assert.equal(rowOf(id).state, 'gone');
});

test('деньги: сначала отчёт бухгалтера за тот день, потом — ей в финансовую группу по-тайски с @; ответ «1» вносит Аналитик', async () => {
  reset();
  const day = todayIso(new Date(NOON));
  const unit = saveVehicle({ plate: '7930', type: 'scooter', brand: 'Test', model: 'Test PCX', clientModel: 'Test PCX', ...DOCS }, 'test');
  const data = { expense: { id: 99999, key: 'exp:test:1', thb: 3200, date: day, category: 'Repair', who: 'Test Shop' },
    cars: [{ vehicleId: unit.id, plate: '7930', model: 'Test PCX' }], best: String(unit.id) };
  const info = run(`INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state) VALUES (?, ?, 'money_expense', 'expense', ?, ?, 60, 'open')`,
    iso(Date.now()), 'expense:test:1', 'expense:exp:test:1', JSON.stringify(data));
  const id = Number(info.lastInsertRowid);
  await aq.scanQuestions(NOON);
  assert.equal(sent.length, 0, 'отчёта бухгалтера за день ещё нет — сначала сверяем с ним');

  run('INSERT INTO fin_daily (day, data, at, created_at) VALUES (?, ?, ?, ?)', day, '{}', iso(NOON), iso(NOON));
  await aq.scanQuestions(NOON + 10 * MIN);
  assert.equal(sent.length, 1);
  const q1 = sent[0];
  assert.equal(q1.to, '222@g.us', 'в финансовую группу');
  assert.deepEqual(q1.mentions, ['66800000077']);
  assert.match(q1.text, /^@66800000077 🔎 ค่าใช้จ่าย 3[ ,]?200 บาท/);
  assert.match(q1.text, /1\. รถ Test PCX #7930/);
  assert.match(q1.text, /ตอบเป็นตัวเลข/);
  // Рабочая группа свой перерыв не потратила
  assert.equal(db.getSetting('analyst.q_last') || '', '');

  // Ответ бухгалтера в финансовой группе (wabot → handleGroupReply → financeReply)
  const ok = await aq.financeReply({ id: 'F449_1', ts: iso(NOON + 20 * MIN), author: '66800000077', authorName: 'Test Accountant', text: '1', quotedId: q1.id }, NOON + 20 * MIN);
  assert.equal(ok, true);
  const d = dataOf(rowOf(id));
  assert.deepEqual(d.picked, { key: String(unit.id), pct: 97, how: 'number' });
  assert.equal(rowOf(id).state, 'answered');
  assert.equal(await aq.financeReply({ id: 'F449_1', ts: iso(NOON + 21 * MIN), text: '1', quotedId: q1.id }, NOON + 21 * MIN), false, 'тот же ответ дважды не читает');
});

test('деньги не сошлись: ответ бухгалтера «2» закрывает вопрос, сразу — что внести; заявки нет; «не нужно» — не напоминает', async () => {
  reset();
  const day = todayIso(new Date(NOON - 2 * 86400e3));
  run('INSERT OR REPLACE INTO fin_daily (day, data, at, created_at) VALUES (?, ?, ?, ?)', day, '{}', iso(NOON), iso(NOON));
  const unit = saveVehicle({ plate: '7941', type: 'scooter', brand: 'Test', model: 'Test Click', clientModel: 'Test Click', ...DOCS }, 'test');
  invalidateFleet();
  addStatusEvent({ ...unit, status: 'Free' }, { kind: 'rent', to: day, clientName: 'Test Client' }, admin, NOON - 5 * 86400e3);
  addStatusEvent({ ...unit, status: 'Free' }, { kind: 'free' }, admin, NOON - 2 * 86400e3);
  invalidateStatuses();
  const { rentRecon, invalidateRentRecon } = await import('../src/rentRecon.js');
  invalidateRentRecon();
  const rental = (await rentRecon(day.slice(0, 7), NOON)).rows.find((r) => r.plate === '7941');
  const data = { rental, contract: null, group: 3000, received: 3000, acc: 5000, slack: 0, accLines: [], accDays: [{ day, thb: 2000 }], diffs: ['acc_portal'], best: null };
  const id = Number(run(`INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state) VALUES (?, 'money:test:1', 'money_diff', 'money', ?, ?, 80, 'open')`,
    iso(Date.now()), rental.key, JSON.stringify(data)).lastInsertRowid);
  await aq.scanQuestions(NOON);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, '222@g.us');
  const n5 = /(\d)\. [^\n]*5[ ,\u00a0]?000/.exec(sent[0].text)?.[1];
  assert.ok(n5, sent[0].text);
  await aq.financeReply({ id: 'F484_1', ts: iso(NOON + 20 * MIN), author: '66800000077', authorName: 'Test Accountant', text: n5, quotedId: sent[0].id }, NOON + 20 * MIN);
  // Ответ собирается с паузой — довести обходом
  if (sent.length < 2) await aq.scanQuestions(NOON + 40 * MIN);
  const ok = sent.find((x) => /✅/.test(x.text));
  assert.ok(ok, 'ответ принят');
  assert.match(ok.text, /ในพอร์ทัลยังขาดเงิน/, 'сразу — что внести');
  assert.match(ok.text, /Test Click #7941/);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM internal_requests').get().n, 0, 'заявки нет');
  const count = sent.length;
  assert.equal(await aq.financeReply({ id: 'F484_2', ts: iso(NOON + 50 * MIN), author: '66800000077', authorName: 'Test Accountant', text: 'ไม่ต้องค่ะ', quotedId: ok.id }, NOON + 50 * MIN), true);
  assert.equal(sent.length, count + 1);
  assert.equal(JSON.parse(db.raw.prepare('SELECT data FROM analyst_hypotheses WHERE id = ?').get(id).data).need.stop, 'reply');
  await aq.scanQuestions(NOON + 24 * HOUR);
  assert.ok(!sent.slice(count + 1).some((x) => /เตือน/.test(x.text) && /7941/.test(x.text)), 'больше не напоминает');
});

test('одна причина — одна строка: предупреждения одной догадки сливаются, ошибка поднимает уровень', () => {
  const list = mergeSameCause([
    { title: 'A', level: 'warning', an: { state: 'asked', hyp: 5, q: 9 } },
    { title: 'B', level: 'error', an: { state: 'asked', hyp: 5, q: 9 } },
    { title: 'C', level: 'warning', an: { state: 'asked', q: 11 } },
    { title: 'D', level: 'warning' }
  ]);
  assert.equal(list.length, 3);
  assert.equal(list[0].title, 'A');
  assert.equal(list[0].level, 'error');
  assert.deepEqual(list[0].same.map((x) => x.title), ['B']);
  assert.equal(list[2].title, 'D');
});
