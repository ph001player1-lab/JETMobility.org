// «⛔ Вариант заняли» (решение владельца 22.12): последнюю свободную машину модели на даты открытой заявки
// забронировали — у заявки отметка с похожими свободными вариантами и готовым текстом, ведущему push и
// сообщение в группу заявок с @; ведёт агент — только портал. 2 рабочих часа без действий — бот предлагает
// клиенту сам (не при «ведут с личного номера»). Освободилась машина — отметка снимается. Бронь старше суток —
// отметка тихая (без уведомлений). Форма брони: «заявка останется без машины». Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
const tgSent = [];
const tgServer = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (ch) => parts.push(ch));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    tgSent.push({ method: req.url.split('/').pop(), ...body });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: { message_id: tgSent.length } }));
  });
});
await new Promise((r) => tgServer.listen(0, '127.0.0.1', r));
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${tgServer.address().port}`;

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const chats = await import('../src/botChats.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const price = await import('../src/price.js');
const fleet = await import('../src/fleet.js');
const { addStatusEvent } = await import('../src/vehicleStatus.js');
const sn = await import('../src/requestSnatched.js');
const deals = await import('../src/requestDeals.js');
const { setDirect } = await import('../src/requestDirect.js');
const { bangkokDay } = await import('../src/util.js');
const { todayIso } = await import('../src/dates.js');

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const shift = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const FROM = shift(todayIso(), 30);
const TO = shift(FROM, 9);
// Завтра 14:00 по Пхукету: позже всего, что тест вносит «сейчас», и внутри рабочего дня
const T = Date.parse(`${bangkokDay(Date.now())}T14:00:00+07:00`) + DAY;

const admin = { email: 'admin458@test.dev', name: 'Test Admin', role: 'admin' };
const BY = { email: admin.email, name: admin.name };
const CARS = [
  { plate: '7441', model: 'Test MG3', day: 1200 },
  { plate: '7442', model: 'Test MG ZS', day: 1580 },
  { plate: '7443', model: 'Test EcoSport', day: 1380 },
  { plate: '7444', model: 'Test Jolion', day: 1590 },
  { plate: '7445', model: 'Test Haval H6', day: 3000 },
  { plate: '7446', model: 'Test Vios', day: 3200 },
  { plate: '7447', model: 'Test Sonet', day: 5000 },
  { plate: '7449', model: 'Test Yaris', day: 6000 }
];
CARS.forEach((c) => saveVehicle({ plate: c.plate, type: 'car', brand: 'Test', model: c.model.replace(/^Test /, ''), clientModel: c.model }, BY.email));
price.applyChanges({ seasons: [{ name: 'Весь год', color: '#2e86c1', periods: [{ from: '01.01', to: '31.12' }] }] }, BY);
const [season] = price.listSeasons();
price.applyChanges({ rates: CARS.map((c) => ({ seasonId: season.id, scope: 'model', key: c.model, model: c.model, tiers: [c.day, c.day, c.day, c.day, c.day], deposit: 5000, overKm: 5 })) }, BY);

const opts = { isAdminEmail: () => false };
access.saveStaff({ name: 'Test Nic', email: 'nic458@test.dev', roleId: 'manager', whatsapp: '66812345678' }, admin.email, opts);
const agentRole = access.saveRole({ name: 'Test outside agent 458', perms: { agent_mode: 'on', op_booking: 'edit', calendar: 'view' } }, admin.email);
access.saveStaff({ name: 'Test Agent K', email: 'agentk458@test.dev', roleId: agentRole.id, whatsapp: '66810004580' }, admin.email, opts);

/** Клиент писал в Telegram сам; по нему заявка на модель и даты, внесена за 3 часа до T (или раньше) */
function request(chatId, model, { ago = 3 * HOUR, taker = 'portal:nic458@test.dev', takerName = 'Test Nic' } = {}) {
  const key = `tg:${chatId}`;
  chats.logClientIn({ channel: 'telegram', key, address: String(chatId), name: 'Test Ann', text: `хочу ${model}` });
  db.raw.prepare('UPDATE bot_chats SET last_at = ?, last_client_at = ? WHERE chat_key = ?').run(iso(T - ago - HOUR), iso(T - ago - HOUR), key);
  db.setChatLanguage(key, 'ru');
  const r = db.createRequest({ channel: 'telegram', clientChatId: chatId, clientName: 'Test Ann', vehicleType: 'car', model, dateFrom: FROM, dateTo: TO, lang: 'ru' });
  db.raw.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(iso(T - ago), r.id);
  db.setStaffMessage(r.id, '-100458', 900 + r.id);
  if (taker) db.takeRequest(r.id, taker, takerName);
  return db.getRequest(r.id);
}

/** Снимок парка, где у брони машины своё время внесения (тест управляет «когда забронировали») */
async function snapWith(times) {
  fleet.invalidateFleet();
  const snap = await fleet.getPortalSnapshot();
  for (const car of snap.cars) {
    const at = times[car.plate];
    if (at) for (const p of car.plan || []) if (p.kind === 'reserve') { p.at = at; p.madeAt = at; }
  }
  return snap;
}

const groupMsgs = (chatId) => tgSent.filter((m) => m.method === 'sendMessage' && String(m.chat_id) === chatId);

test('вариант заняли: отметка, варианты, группа с ведущим; через 2 рабочих часа бот предлагает; машина освободилась — снято', async () => {
  const r = request(4581, 'Test MG3');
  addStatusEvent({ plate: '7441' }, { kind: 'reserve', from: shift(FROM, -2), to: shift(TO, 3), clientName: 'Test Jacky', clientPhone: '+66 81 000 4581' }, BY);
  let snap = await snapWith({ 7441: T - HOUR });

  // Форма брони: эта бронь забрала бы последнюю MG ZS у заявки на MG ZS; EcoSport — нет
  assert.equal(sn.takesLast({ model: 'Test MG ZS', from: FROM, to: TO }, '7442', snap), true);
  assert.equal(sn.takesLast({ model: 'Test MG ZS', from: FROM, to: TO }, '7443', snap), false);

  tgSent.length = 0;
  let res = await sn.snatchedTick(T, { force: true, snap });
  assert.equal(res.marked, 1, JSON.stringify(res));
  assert.equal(res.quiet, 0);
  const mark = sn.snatchedMap().get(r.id);
  assert.equal(mark.plate, '7441');
  assert.equal(mark.by.kind, 'booking');
  assert.ok(mark.told, 'уведомление ушло');
  const alts = mark.alts.map((a) => a.model);
  assert.ok(alts.includes('Test MG ZS') && alts.includes('Test EcoSport'), alts.join(', '));
  assert.ok(!alts.includes('Test MG3'), 'занятая модель — не вариант');
  assert.ok(mark.alts.every((a) => a.perDay > 0 && a.total > 0), 'с ценой за сутки и за срок');
  assert.match(mark.offer, /только что забронировал другой клиент/);
  assert.match(mark.offer, /Test MG ZS — /);

  // Группа заявок (Telegram — ответом на карточку): ведущий по имени, варианты, «бот предложит сам»
  const note = groupMsgs('-100458').at(-1);
  assert.ok(note, 'сообщение в группу');
  assert.equal(note.reply_to_message_id, 900 + r.id);
  assert.match(note.text, /⛔/);
  assert.match(note.text, /Test Nic/);
  assert.match(note.text, /Test MG ZS/);
  assert.doesNotMatch(note.text, /@\d/, 'в Telegram @номер заменён на имя');
  // WhatsApp-группа: тот же текст с @номером ведущего (номер из карточки сотрудника)
  const lead = sn.leaderOf(db.getRequest(r.id));
  assert.equal(lead.wa, '66812345678');
  assert.equal(lead.agent, false);
  assert.match(sn.groupText(r, mark, lead), /@66812345678/);
  assert.match(sn.groupText(r, mark, null), /nobody|никто/i, 'заявку никто не взял — без @');

  // Карточка заявки и «Мой день» видят отметку
  const deal = deals.lightDeals([db.getRequest(r.id)], T).get(r.id);
  assert.equal(deal.snatched?.plate, '7441');

  // Второй обход — без повторного сообщения; полчаса — бот ещё ждёт
  const before = tgSent.length;
  res = await sn.snatchedTick(T + HOUR / 2, { force: true, snap });
  assert.deepEqual([res.marked, res.offered], [0, 0]);
  assert.equal(tgSent.length, before);

  // 3 рабочих часа без действий — бот пишет клиенту сам и сообщает в группу
  res = await sn.snatchedTick(T + 3 * HOUR, { force: true, snap });
  assert.equal(res.offered, 1, JSON.stringify(res));
  const toClient = tgSent.filter((m) => m.method === 'sendMessage' && String(m.chat_id) === '4581').at(-1);
  assert.match(toClient.text, /только что забронировал другой клиент/);
  assert.ok(sn.snatchedMap().get(r.id).bot, 'отмечено: бот предложил');
  assert.match(groupMsgs('-100458').at(-1).text, /🤖/);
  res = await sn.snatchedTick(T + 4 * HOUR, { force: true, snap });
  assert.equal(res.offered, 0, 'второй раз бот не пишет');

  // Появилась вторая MG3 — отметка снимается
  saveVehicle({ plate: '7451', type: 'car', brand: 'Test', model: 'MG3', clientModel: 'Test MG3' }, BY.email);
  snap = await snapWith({ 7441: T - HOUR });
  res = await sn.snatchedTick(T + 5 * HOUR, { force: true, snap });
  assert.equal(res.cleared, 1);
  assert.equal(sn.snatchedMap().get(r.id), undefined);
});

test('бронь старше суток — отметка тихая: без группы и без бота', async () => {
  const r = request(4582, 'Test Jolion', { ago: 3 * DAY });
  addStatusEvent({ plate: '7444' }, { kind: 'reserve', from: FROM, to: TO, clientName: 'Test Old', clientPhone: '+66 81 000 4582' }, BY);
  const snap = await snapWith({ 7441: T - HOUR, 7444: T - 2 * DAY });
  tgSent.length = 0;
  const res = await sn.snatchedTick(T, { force: true, snap });
  assert.equal(res.quiet, 1, JSON.stringify(res));
  const mark = sn.snatchedMap().get(r.id);
  assert.equal(mark.quiet, true);
  assert.equal(mark.told, null);
  assert.equal(groupMsgs('-100458').length, 0, 'в группу не пишем');
  assert.equal((await sn.snatchedTick(T + 5 * HOUR, { force: true, snap })).offered, 0, 'бот по тихой отметке не пишет');
});

test('ведёт агент — только портал (в группу не пишем, бот не предлагает); «ведут с личного номера» — бот молчит', async () => {
  // Jolion занята «давно» (прошлый тест); делаем свежую бронь EcoSport
  const ag = request(4583, 'Test EcoSport', { taker: 'portal:agentk458@test.dev', takerName: 'Test Agent K' });
  const dir = request(4584, 'Test EcoSport');
  setDirect(dir.id, { channel: 'whatsapp', contact: '+66 81 000 4584' }, { email: 'nic458@test.dev', name: 'Test Nic' });
  addStatusEvent({ plate: '7443' }, { kind: 'reserve', from: FROM, to: TO, clientName: 'Test New', clientPhone: '+66 81 000 4585' }, BY);
  const snap = await snapWith({ 7441: T - HOUR, 7444: T - 2 * DAY, 7443: T - HOUR / 2 });
  assert.equal(sn.leaderOf(db.getRequest(ag.id)).agent, true);

  tgSent.length = 0;
  let res = await sn.snatchedTick(T, { force: true, snap });
  assert.equal(res.marked, 2, JSON.stringify(res));
  const notes = groupMsgs('-100458');
  assert.ok(!notes.some((m) => m.reply_to_message_id === 900 + ag.id), 'заявку агента — только в портал');
  assert.ok(notes.some((m) => m.reply_to_message_id === 900 + dir.id), 'заявка менеджера — в группу');
  assert.doesNotMatch(notes.find((m) => m.reply_to_message_id === 900 + dir.id).text, /🤖/, '«бот предложит сам» не пишем, если ведут с личного номера');

  res = await sn.snatchedTick(T + 3 * HOUR, { force: true, snap });
  assert.equal(res.offered, 0, JSON.stringify(res));
  assert.equal(tgSent.filter((m) => ['4583', '4584'].includes(String(m.chat_id))).length, 0, 'клиентам ничего не ушло');
});

test('бронь сделал сам клиент заявки — это его сделка, а не «вариант заняли»', async () => {
  const r = request(4586, 'Test MG ZS');
  addStatusEvent({ plate: '7442' }, { kind: 'reserve', from: FROM, to: TO, clientName: 'Test Ann', clientPhone: '' }, BY);
  const snap = await snapWith({ 7441: T - HOUR, 7444: T - 2 * DAY, 7443: T - HOUR / 2, 7442: T - HOUR / 4 });
  await sn.snatchedTick(T, { force: true, snap });
  assert.equal(sn.snatchedMap().get(r.id), undefined, 'своя бронь клиента — без отметки');
});

const EARLIER = { 7441: T - HOUR, 7444: T - 2 * DAY, 7443: T - HOUR / 2, 7442: T - HOUR / 4 };

test('аренда по брони, внесённой до заявки, — не «вариант заняли»: время — когда пообещали машину, а не выдача', async () => {
  const r = request(4587, 'Test Haval H6');
  addStatusEvent({ plate: '7445' }, { kind: 'reserve', from: todayIso(), to: TO, clientName: 'Test Early', clientPhone: '+66 81 000 4587' }, BY);
  addStatusEvent({ plate: '7445' }, { kind: 'rent', to: TO, clientName: 'Test Early' }, BY);
  const snap = await snapWith(EARLIER);
  const rent = snap.cars.find((c) => c.plate === '7445').plan.find((p) => p.kind === 'rent');
  assert.ok(rent, 'аренда в плане');
  rent.at = T - HOUR; // выдали после заявки…
  assert.ok(rent.madeAt < Date.parse(r.created_at), '…но машину пообещали по брони ещё до заявки');
  tgSent.length = 0;
  await sn.snatchedTick(T, { force: true, snap });
  assert.equal(sn.snatchedMap().get(r.id), undefined, 'без отметки');
  assert.equal(groupMsgs('-100458').length, 0, 'в группу не пишем');
});

test('в заявке сменили даты или модель — старая отметка снимается и считается заново', async () => {
  const r = request(4588, 'Test Vios');
  addStatusEvent({ plate: '7446' }, { kind: 'reserve', from: FROM, to: TO, clientName: 'Test Other', clientPhone: '+66 81 000 4588' }, BY);
  const snap = await snapWith({ ...EARLIER, 7446: T - HOUR });
  await sn.snatchedTick(T, { force: true, snap });
  assert.equal(sn.snatchedMap().get(r.id)?.to, TO);

  db.raw.prepare('UPDATE requests SET date_to = ? WHERE id = ?').run(shift(TO, -2), r.id);
  let res = await sn.snatchedTick(T + 60000, { force: true, snap });
  assert.ok(res.cleared >= 1, JSON.stringify(res));
  assert.equal(sn.snatchedMap().get(r.id)?.to, shift(TO, -2), 'отметка на новые даты');

  db.raw.prepare('UPDATE requests SET model = ? WHERE id = ?').run('Test No Such Model', r.id);
  res = await sn.snatchedTick(T + 120000, { force: true, snap });
  assert.equal(sn.snatchedMap().get(r.id), undefined, 'такой модели в парке нет — отметка снята');
});

test.after(() => tgServer.close());

test('«заняли» — машина, ставшая занятой последней: поздняя двойная запись на уже занятую машину не в счёт; старую отметку пересчитываем', async () => {
  saveVehicle({ plate: '7448', type: 'car', brand: 'Test', model: 'Sonet', clientModel: 'Test Sonet' }, BY.email);
  const r = request(4589, 'Test Sonet', { ago: 3 * DAY });
  addStatusEvent({ plate: '7447' }, { kind: 'reserve', from: FROM, to: TO, clientName: 'Test First', clientPhone: '+66 81 000 4591' }, BY);
  addStatusEvent({ plate: '7448' }, { kind: 'reserve', from: FROM, to: TO, clientName: 'Test Second', clientPhone: '+66 81 000 4592' }, BY);
  const snap = await snapWith({ ...EARLIER, 7447: T - 2 * DAY, 7448: T - 2 * DAY + HOUR });
  // Сегодня на 7447 внесли ещё аренду поверх брони — машина и так была занята с позавчера
  snap.cars.find((c) => c.plate === '7447').plan.push({ kind: 'rent', from: FROM, to: TO, at: T - HOUR, madeAt: T - HOUR, client: { name: 'Test Double', phone: '+66810004593' } });
  const c = sn.culpritOf(['7447', '7448'], db.getRequest(r.id), snap);
  assert.equal(c.plate, '7448', 'последней заняли 7448 (позавчера), а не свежая запись на 7447');
  assert.equal(c.at, T - 2 * DAY + HOUR);

  tgSent.length = 0;
  let res = await sn.snatchedTick(T, { force: true, snap });
  assert.equal(res.quiet, 1, JSON.stringify(res));
  assert.equal(groupMsgs('-100458').length, 0, 'заняли больше суток назад — без уведомлений');

  // Отметка по старому правилу (виновник — свежая запись, уже уведомили): пересчитываем — тихая, бот не пишет
  db.raw.prepare("UPDATE request_snatched SET plate = '7447', by_kind = 'rent', by_no = NULL, by_at = ?, quiet = 0, told_at = ? WHERE request_id = ?").run(iso(T - HOUR), iso(T), r.id);
  res = await sn.snatchedTick(T + 3 * HOUR, { force: true, snap });
  const mark = sn.snatchedMap().get(r.id);
  assert.equal(mark.plate, '7448');
  assert.equal(mark.quiet, true);
  assert.equal(res.offered, 0, 'по тихой отметке бот клиенту не пишет');
  assert.equal(tgSent.filter((m) => String(m.chat_id) === '4589').length, 0);

  // Машину до заявки заняли все — свободной не было вовсе: отметка снимается
  const old = await snapWith({ ...EARLIER, 7447: T - 4 * DAY, 7448: T - 4 * DAY });
  res = await sn.snatchedTick(T + 4 * HOUR, { force: true, snap: old });
  assert.equal(sn.snatchedMap().get(r.id), undefined, 'обе машины заняты ещё до заявки — не «вариант заняли»');
});

test('ночью не пишем: отметка в портале сразу, ведущему и в группу — в рабочее время', async () => {
  const r = request(4590, 'Test Yaris');
  addStatusEvent({ plate: '7449' }, { kind: 'reserve', from: FROM, to: TO, clientName: 'Test Night', clientPhone: '+66 81 000 4594' }, BY);
  const times = { ...EARLIER, 7447: T - 4 * DAY, 7448: T - 4 * DAY, 7449: T + 10 * HOUR };
  const snap = await snapWith(times);
  tgSent.length = 0;
  const night = T + 11 * HOUR; // 01:00 по Пхукету
  let res = await sn.snatchedTick(night, { snap });
  assert.equal(res.marked, 1, JSON.stringify(res));
  assert.equal(sn.snatchedMap().get(r.id).told, null, 'ночью не уведомили');
  assert.equal(groupMsgs('-100458').length, 0, 'ночью в группу не пишем');
  res = await sn.snatchedTick(night + HOUR, { snap });
  assert.equal(groupMsgs('-100458').length, 0);

  const morning = T + 20 * HOUR + HOUR / 2; // 10:30
  res = await sn.snatchedTick(morning, { snap });
  assert.ok(sn.snatchedMap().get(r.id).told, 'утром уведомили');
  const notes = groupMsgs('-100458').filter((m) => m.reply_to_message_id === 900 + r.id);
  assert.equal(notes.length, 1, 'одно сообщение в группу');
  await sn.snatchedTick(morning + HOUR / 2, { snap });
  assert.equal(groupMsgs('-100458').filter((m) => m.reply_to_message_id === 900 + r.id).length, 1, 'без повтора');
});

test('«вариант заняли» не уходит: менеджер уже ответил; бронь с теми же днями; бронь этого же клиента', async () => {
  const cars = [['7461', 'Test Alfa'], ['7462', 'Test Bravo'], ['7463', 'Test Charlie'], ['7464', 'Test Delta']];
  for (const [plate, model] of cars) saveVehicle({ plate, type: 'car', brand: 'Test', model: model.replace(/^Test /, ''), clientModel: model }, BY.email);
  const busy = (plate, from, to, phone) => addStatusEvent({ plate }, { kind: 'reserve', from, to, clientName: { 7461: 'Oleg', 7462: 'Boris', 7463: 'Marta', 7464: 'Denis' }[plate], clientPhone: phone }, BY);
  const others = { ...EARLIER, 7447: T - 4 * DAY, 7448: T - 4 * DAY, 7449: T - 4 * DAY };

  // 1. Менеджер написал клиенту ДО отметки (как по заявке 153): группу просим, но бот клиенту молчит
  const a = request(4601, 'Test Alfa');
  chats.logOut({ key: 'tg:4601', text: 'Hi, the car is yours', who: 'manager', staff: BY });
  db.raw.prepare("UPDATE bot_chats SET last_human_at = ? WHERE chat_key = 'tg:4601'").run(iso(T - 2 * HOUR));
  busy('7461', shift(FROM, -1), TO, '+66 81 000 4611');
  // 2. Бронь день в день с заявкой, телефон другой: подсказка «проверьте, не этот ли клиент», бот молчит
  const b = request(4602, 'Test Bravo');
  busy('7462', FROM, TO, '+66 81 000 4612');
  // 3. Бронь на телефон из присоединённой заявки — его же сделка, отметки нет
  const c = request(4603, 'Test Charlie');
  const twin = db.createRequest({ channel: 'whatsapp', clientChatId: '4613@lid', clientPhone: '+66 81 000 4613', clientName: 'Test Friend', kind: 'question', comment: '?' });
  db.raw.prepare('UPDATE requests SET merged_into = ?, archived_at = ? WHERE id = ?').run(c.id, iso(T), twin.id);
  busy('7463', shift(FROM, -1), TO, '081 000 4613');
  // 4. Бронь на чужой телефон, но уже привязана к другой заявке этого же клиента
  const d = request(4604, 'Test Delta');
  db.raw.prepare("UPDATE requests SET client_phone = '+66 81 000 4614' WHERE id = ?").run(d.id);
  const own = db.createRequest({ channel: 'whatsapp', clientChatId: '4614@lid', clientPhone: '081 000 4614', clientName: 'Test D', vehicleType: 'car', model: 'Test Delta', dateFrom: FROM, dateTo: TO });
  db.raw.prepare("INSERT INTO request_links (request_id, ref, kind, plate, date_from, date_to, state, at) VALUES (?, 'portal:x', 'booking', '7464', ?, ?, 'linked', ?)").run(own.id, shift(FROM, -1), TO, iso(T));
  busy('7464', shift(FROM, -1), TO, '+66 81 000 4699');

  const snap = await snapWith({ ...others, 7461: T - HOUR, 7462: T - HOUR, 7463: T - HOUR, 7464: T - HOUR });
  tgSent.length = 0;
  await sn.snatchedTick(T, { force: true, snap });
  const marks = sn.snatchedMap();
  assert.ok(marks.get(a.id)?.told, 'ведущего просим');
  assert.equal(marks.get(a.id).sameTrip, false);
  assert.equal(marks.get(b.id)?.sameTrip, true);
  assert.equal(marks.get(c.id), undefined, 'бронь на телефон присоединённой заявки');
  assert.equal(marks.get(d.id), undefined, 'бронь привязана к заявке этого же клиента');
  const text = (id) => groupMsgs('-100458').find((x) => x.reply_to_message_id === 900 + id)?.text || '';
  assert.doesNotMatch(text(a.id), /бот предложит|bot will offer/i, 'в группе не обещаем лишнего');
  assert.match(text(b.id), /совпадают|same dates/i);
  assert.doesNotMatch(text(b.id), /бот предложит|bot will offer/i);
  const view = deals.lightDeals([db.getRequest(a.id), db.getRequest(b.id)], T);
  assert.equal(view.get(a.id).snatched.botCan, false);
  assert.equal(view.get(b.id).snatched.botCan, false);

  await sn.snatchedTick(T + 3 * HOUR, { force: true, snap });
  for (const id of ['4601', '4602', '4603', '4604']) assert.equal(tgSent.filter((x) => String(x.chat_id) === id).length, 0, `клиенту ${id} бот не писал`);
});
