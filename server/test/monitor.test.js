// Табло в офис — jetmobility.org/tv (решение владельца 30.12): три колонки, цвет по времени ожидания, карточка уходит
// сама. Адрес открытый, поэтому главное правило: ни имён, ни телефонов, ни цен, ни текста клиента наружу.
// Данные выдуманы.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const chats = await import('../src/botChats.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { dayStart, _forget } = await import('../src/gameDesk.js');
const m = await import('../src/monitor.js');
const { publicRoute } = await import('../src/publicApi.js');
const { handleSite } = await import('../src/site/index.js');
const { saysArrived, ARRIVED_TEXT } = await import('../src/botArrived.js');
const { handoverSaid, clock } = await import('../src/bookingWhen.js');
const { storeMessage } = await import('../src/journal/journal.js');

const BOSS = { email: 'boss790@test.dev', name: 'Zorro Boss', role: 'admin' };
const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// День теста — сегодня в 14:20 по Бангкоку: рабочее время, и до выдач, и до возвратов есть часы
const T = dayStart(Date.now()) + 14 * HOUR + 20 * MIN;
const today = new Date(T + 7 * HOUR).toISOString().slice(0, 10);
const plus = (n) => new Date(T + 7 * HOUR + n * DAY).toISOString().slice(0, 10);
const iso = (ms) => new Date(ms).toISOString();
const fresh = () => { invalidateFleet(); invalidateStatuses(); _forget(); };
// Часы на всё время теста стоят на T: иначе итог зависел бы от часа запуска (ночью возврат «ещё не просрочен»)
mock.timers.enable({ apis: ['Date'], now: T });
const board = async (now = T) => {
  mock.timers.setTime(now);
  fresh();
  try { return await m.boardNow(now); } finally { mock.timers.setTime(T); }
};
const find = (list, plate) => list.find((c) => c.plate === plate);

const add = (plate, type, model, color = '') => saveVehicle({ plate, type, brand: 'Test', model, clientModel: model, color }, BOSS.email);
const adv = add('7901', 'scooter', 'Test ADV 350', 'grey');
const jolion = add('7902', 'car', 'Test Jolion', 'белый');
const filano = add('7903', 'scooter', 'Test Filano');
const zs = add('7904', 'car', 'Test ZS', 'red');
const SECRET = { name: 'Zinaida Secret', phone: '+66 80 000 0790' };

test('цвет карточек: границы по таблице владельца', () => {
  assert.deepEqual([4, 5, 14, 15].map((n) => m.requestLevel('new', n)), [0, 1, 1, 2]);
  assert.deepEqual([0, 9, 10].map((n) => m.requestLevel('bot', n)), [1, 1, 2]);
  assert.deepEqual([0, 9, 10].map((n) => m.requestLevel('here', 0, n)), [1, 1, 2]);
  assert.deepEqual([61, 60, 21, 20, -30].map((n) => m.pickupLevel(n, false)), [0, 1, 1, 2, 2]);
  assert.deepEqual([10, -30].map((n) => m.pickupLevel(n, true)), [0, 0], 'готовая машина не горит');
  assert.equal(m.pickupLevel(null, false), 0, 'время не назвали — без цвета');
  assert.deepEqual([-5, 0, 1, 29, 30].map(m.returnLevel), [0, 0, 1, 1, 2]);
});

test('«готова» — только когда готова', () => {
  for (const s of ['7901 ready', 'ADV 350 #7901 ready 👍', '#7901 готова', 'Test ADV 350 7901 redy', '7901 พร้อมแล้ว', '7901 is already ready', 'Adv350 #7901 repair completed, ready for rent.']) assert.equal(m.saysReady(s), true, s);
  for (const s of ['7901 not ready', '7901 will be ready tomorrow', 'Is 7901 ready?', '7901 ещё не готова', 'Check and ready the bike tomorrow morning', 'The money was transferred already', '7901 будет готова вечером']) assert.equal(m.saysReady(s), false, s);
});

test('«я в офисе» понимает код, планы и вопросы — нет', () => {
  for (const s of [ARRIVED_TEXT, 'Мы уже в офисе', 'Я в вашем оффисе', 'пришли к офису', "I'm at your office", 'we are outside the ofice', 'ถึงออฟฟิศแล้ว', '我到你们办公室了']) assert.equal(saysArrived(s), true, s);
  for (const s of ['Буду в офисе в 15:00', 'Можно забрать в офисе?', 'We will be at the office in 20 min', 'We arrived today, but my wife forgot the license', '🔘 🏢 Заберу в офисе', 'я на месте', 'I was told at the office that he was busy']) assert.equal(saysArrived(s), false, s);
});

test('выдача и возврат сегодня: номер, цвет, госномер, время; карточка уходит сама', async () => {
  addStatusEvent(jolion, { kind: 'reserve', from: today, to: plus(5), clientName: SECRET.name, clientPhone: SECRET.phone }, BOSS, T - 2 * DAY);
  addStatusEvent(zs, { kind: 'rent', to: today, clientName: 'Zahar Hidden', clientPhone: '+66 80 000 0791' }, BOSS, T - 4 * DAY);
  addStatusEvent(filano, { kind: 'reserve', from: plus(1), to: plus(3), clientName: 'Zoya Later', clientPhone: '+66 80 000 0792' }, BOSS, T - DAY);
  let b = await board();
  const pick = find(b.pickups, '7902');
  assert.equal(pick.model, 'Test Jolion');
  assert.equal(pick.colour, 'white', 'цвет словом «белый» — кружок и подпись');
  assert.match(pick.code, /^B-\d+$/);
  assert.equal(pick.at, null);
  assert.equal(pick.level, 0);
  const back = find(b.returns, '7904');
  assert.match(back.code, /^A-\d+$/);
  assert.equal(back.level, back.at < T ? (T - back.at >= 30 * MIN ? 2 : 1) : 0);
  assert.equal(find(b.pickups, '7903'), undefined, 'завтрашняя бронь — не сегодня');
  // Срок вышел, отчёта нет: красная; к полуночи карточка не пропадает
  b = await board(back.at + 31 * MIN);
  assert.equal(find(b.returns, '7904').level, 2);
  const next = dayStart(T) + DAY + 10 * HOUR;
  b = await board(next);
  assert.deepEqual(find(b.returns, '7904')?.say[0], 'since yesterday');
  // Отчёты пришли — карточек нет, выдача посчитана
  addStatusEvent(jolion, { kind: 'rent', to: plus(5), clientName: SECRET.name, clientPhone: SECRET.phone }, BOSS, T - 5 * MIN);
  addStatusEvent(zs, { kind: 'free' }, BOSS, T - 5 * MIN);
  b = await board();
  assert.equal(find(b.pickups, '7902'), undefined);
  assert.equal(find(b.returns, '7904'), undefined);
  assert.equal(b.done, 1);
});

test('заявки: новая желтеет, взятая уходит; бот зовёт человека — сразу; ждёт ответа — пока не ответили', async () => {
  const r = db.createRequest({ channel: 'whatsapp', kind: null, clientChatId: '66800000793@s.whatsapp.net', clientName: 'Zlata Client', clientPhone: '+66800000793', model: 'Test ADV 350', comment: 'secret words of the client' });
  db.raw.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(iso(T - 6 * MIN), r.id);
  chats.logClientIn({ channel: 'whatsapp', key: 'wa:66800000793', address: '66800000793@s.whatsapp.net', name: 'Zlata Client', phone: '+66800000793', text: 'secret words of the client' });
  let b = await board();
  const code = `R-${r.id}`;
  let card = b.requests.find((c) => c.code === code);
  assert.deepEqual([card.level, card.model, card.plate, card.say[0], card.since], [1, 'Test ADV 350', '', 'new request', T - 6 * MIN]);
  b = await board(T + 10 * MIN);
  assert.equal(b.requests.find((c) => c.code === code).level, 2);
  // Ночью заявка не мигает: минуты ожидания — рабочие
  db.raw.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(iso(dayStart(T) + 2 * HOUR), r.id);
  assert.equal((await board(dayStart(T) + 9 * HOUR)).requests.find((c) => c.code === code).level, 0);
  // Бот споткнулся дважды и позвал менеджера
  db.raw.prepare("INSERT INTO bot_stumbles (chat_key, kind, note, called, request_id, at) VALUES ('wa:66800000793', 'repeat', NULL, 1, ?, ?)").run(r.id, iso(T - 2 * MIN));
  card = (await board()).requests.find((c) => c.code === code);
  assert.deepEqual([card.level, card.say[0], card.since], [1, 'bot calls a manager', T - 2 * MIN]);
  // Менеджер взял заявку — карточки нет
  db.raw.prepare("UPDATE requests SET status = 'taken', taken_by_name = 'Zorro Manager', taken_at = ? WHERE id = ?").run(iso(T - MIN), r.id);
  assert.equal((await board()).requests.find((c) => c.code === code), undefined);
});

test('заявку закрыли этапом, хотя её никто не брал: с табло уходит, автопилот её не подхватывает', async () => {
  const { closeRequestQuiet } = await import('../src/requestDeals.js');
  const { closedAt } = await import('../src/leadRoute.js');
  const r = db.createRequest({ channel: 'whatsapp', kind: null, clientChatId: '66800000794@s.whatsapp.net', clientName: 'Zlata Second', clientPhone: '+66800000794', model: 'Test ADV 350', comment: '' });
  db.raw.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(iso(T - 6 * MIN), r.id);
  const code = `R-${r.id}`;
  assert.ok((await board()).requests.find((c) => c.code === code));
  assert.ok(!closedAt(r.id));
  closeRequestQuiet(r.id, { stage: 'lost', reason: 'other', note: 'клиент отказался', by: BOSS.name });
  assert.ok(closedAt(r.id));
  assert.equal((await board()).requests.find((c) => c.code === code), undefined);
});

test('клиент в офисе: карточка его выдачи загорается, без брони — карточка заявки', async () => {
  addStatusEvent(adv, { kind: 'reserve', from: today, to: plus(4), clientName: SECRET.name, clientPhone: '+66 80 000 0794' }, BOSS, T - DAY);
  chats.logClientIn({ channel: 'whatsapp', key: 'wa:66800000794', address: '66800000794@s.whatsapp.net', name: SECRET.name, phone: '+66800000794', text: ARRIVED_TEXT });
  chats.logClientIn({ channel: 'whatsapp', key: 'wa:66800000795', address: '66800000795@s.whatsapp.net', name: 'Zena Walkin', phone: '+66800000795', text: 'Я в офисе' });
  db.raw.prepare("UPDATE bot_messages SET at = ? WHERE chat_key IN ('wa:66800000794', 'wa:66800000795')").run(iso(T - 3 * MIN));
  let b = await board();
  assert.deepEqual([find(b.pickups, '7901').say[0], find(b.pickups, '7901').level, find(b.pickups, '7901').since], ['client is here', 1, T - 3 * MIN]);
  assert.equal(b.pickups[0].plate, '7901', 'пришедший — первым');
  assert.equal(b.requests.filter((c) => c.say[0] === 'client is here').length, 1, 'пришёл без брони — в заявках');
  assert.equal((await board(T + 8 * MIN)).pickups[0].level, 2);
  // Выдали — карточка ушла и не вернулась в заявки
  addStatusEvent(adv, { kind: 'rent', to: plus(4), clientName: SECRET.name, clientPhone: '+66 80 000 0794' }, BOSS, T - MIN);
  b = await board();
  assert.equal(find(b.pickups, '7901'), undefined);
  assert.equal(b.requests.filter((c) => c.say[0] === 'client is here').length, 1);
  assert.equal((await board(T + 2 * HOUR)).requests.filter((c) => c.say[0] === 'client is here').length, 0, 'через полтора часа — уже не «сейчас»');
});

test('время и место выдачи — словами отчёта группы, с опечатками', () => {
  const said = (text, fields = {}) => { const x = handoverSaid(text, fields, '2026-12-30'); return [x.time, x.delivery]; };
  assert.deepEqual(['3:30 pm', '9am', '12 am', '14:00', '25:00', '500', ''].map(clock), ['15:30', '09:00', '12:00', '14:00', '', '', '']);
  for (const [text, want] of [
    ['Delivery time: 3:30pm (30.12)', ['15:30', true]], ['Dwlivery time: 9:30am (30.12)', ['09:30', true]], ['Delivery: 12pm (30.12)', ['12:00', true]],
    ['Time; 15:30 (30.12)', ['15:30', null]], ['Time: now', ['now', null]], ['Time: ASAP', ['now', null]], ['Time: can go now (30.12)', ['now', null]],
    ['Date: 30.12.26, at 16:00', ['16:00', null]], ['Время доставки: 18:00', ['18:00', null]], ['Доставка: 18:00', ['18:00', null]],
    ['Pickup at the office', ['', false]], ['Location: ofice\nTime: 11am', ['11:00', false]],
    ['Customer will come get the bike tomorrow around 10:30am at the office, pls get ready the bike.', ['10:30', false]],
    ['Costumer will come pick up the bike in the morning', ['', false]], ['Клиент заберёт сам в 15:00', ['15:00', false]],
    // Цена, конец аренды, другой день, наличные в офисе — не про эту выдачу
    ['Delivery: 500 thb', ['', null]], ['Pick up: 500 thb', ['', null]], ['Return: 11am (10.01)', ['', null]], ['We pick up the vehicle: 10.01.27 11:00', ['', null]],
    ['Pick-up at return: 500 thb', ['', null]], ['Delivery time: 11am (05.01)', ['', true]], ['Booking received: 5,000 thb (cash at office, 19.12)', ['', null]], ['Time: TBD', ['', null]]
  ]) assert.deepEqual(said(text, /Location: ofice/.test(text) ? { location: 'ofice' } : {}), want, text);
  assert.deepEqual(said('Booking', { location: 'https://maps.app.goo.gl/x' }), ['', true]);
});

test('бронь из группы: на табло время и «доставка»; место и время, которые Автопрокат поставил сам, не показываем', async () => {
  const day = `${today.slice(8, 10)}.${today.slice(5, 7)}`;
  const d = (n) => { const x = plus(n); return `${x.slice(8, 10)}.${x.slice(5, 7)}.${x.slice(2, 4)}`; };
  add('7905', 'scooter', 'Test Click');
  add('7906', 'scooter', 'Test Aerox');
  storeMessage({ id: 'tv-book-1', ts: iso(T - 3 * HOUR), author: '66800000797', authorName: 'Zorro Manager', source: 'live', text: `Booking & delivery\nTest Click #7905\n\nFrom: ${d(0)}\nTo: ${d(6)}\n7 days\n\nRent: 2,800 thb\nDeposit: 6,000 thb\nDelivery: 500 thb\n\nDelivery time: 3:15pm (${day})\nLocation:\nhttps://maps.app.goo.gl/test\n\nContact\n+66 80 000 0798` });
  let c = find((await board()).pickups, '7905');
  assert.ok(c, 'бронь из группы — на табло');
  assert.deepEqual([c.at, c.say[0], c.level], [dayStart(T) + 15 * HOUR + 15 * MIN, 'delivery', 1], 'за 55 минут до доставки — оранжевая');
  assert.equal(find((await board(T + 40 * MIN)).pickups, '7905').level, 2);
  // Перенос из Автопроката: «в офисе» и 12:00 стоят по умолчанию — это не время, красной карточки нет
  const form = { bookFrom: today, bookTo: plus(5), handover: 'pickup', deliveryTime: '12:00', wsImport: { startTime: '12:00', placeFrom: null } };
  const op = Number(db.raw.prepare("INSERT INTO op_drafts (staff_email, hint, photos, form, status, version, created_at, updated_at) VALUES ('ai:analyst', 'booking', '[]', ?, 'done', 2, ?, ?)").run(JSON.stringify(form), iso(T - DAY), iso(T - DAY)).lastInsertRowid);
  const e = addStatusEvent({ plate: '7906' }, { kind: 'reserve', from: today, to: plus(5), clientName: SECRET.name, clientPhone: '+66 80 000 0799' }, BOSS, T - DAY);
  db.raw.prepare('UPDATE vehicle_events SET op_id = ? WHERE id = ?').run(op, e.id);
  c = find((await board()).pickups, '7906');
  assert.deepEqual([c.at, c.say[0], c.level], [null, 'pick-up', 0]);
  // Человек поправил время и место в портале — верим ему
  db.raw.prepare('UPDATE op_drafts SET form = ? WHERE id = ?').run(JSON.stringify({ ...form, handover: 'delivery', deliveryTime: '14:30' }), op);
  c = find((await board()).pickups, '7906');
  assert.deepEqual([c.at, c.say[0], c.level], [dayStart(T) + 14 * HOUR + 30 * MIN, 'delivery', 2]);
});

const call = async (path, host = 'jetmobility.org') => {
  const out = { status: 0, headers: {}, body: '' };
  const res = { headersSent: false, setHeader() {}, writeHead(s, h) { out.status = s; out.headers = h || {}; }, end(b) { out.body = String(b || ''); } };
  const req = { method: 'GET', url: path, headers: { host }, socket: { remoteAddress: '127.0.0.1' } };
  const url = new URL(path, 'http://x');
  const route = publicRoute('GET', url.pathname);
  if (route) await route(req, res, url); else await handleSite(req, res, url);
  return out;
};

test('открытый адрес: только разрешённые поля, ни имён, ни телефонов, ни слов клиента, ни сотрудников', async () => {
  // Настоящее время маршрута может быть ночью — карточки кладём от «сейчас»
  db.createRequest({ channel: 'whatsapp', kind: 'question', clientChatId: '66800000796@s.whatsapp.net', clientName: 'Zlata Client', clientPhone: '+66800000796', comment: 'secret words of the client' });
  fresh();
  const r = await call('/api/public/board');
  assert.equal(r.status, 200);
  assert.match(r.headers['X-Robots-Tag'], /noindex/);
  const body = JSON.parse(r.body);
  assert.deepEqual(Object.keys(body).sort(), ['done', 'now', 'pickups', 'requests', 'returns', 'v']);
  for (const c of [...body.requests, ...body.pickups, ...body.returns]) assert.deepEqual(Object.keys(c).sort(), ['at', 'code', 'colour', 'level', 'model', 'modelRu', 'photo', 'plate', 'ready', 'say', 'since']);
  assert.ok(body.requests.length >= 1);
  assert.doesNotMatch(JSON.stringify(await board()) + r.body, /Zinaida|Zahar|Zoya|Zlata|Zena|Zorro|secret words|66\s?80|0000079|thb|฿|test\.dev/i);
  for (const c of body.requests) assert.equal(c.plate, '');
});

/* ------------------------------------------------------------ Вкладка «📺 ТВ» в портале: те же карточки, но их можно нажать */

const { staffRoute } = await import('../src/staffPortal.js');
const access = await import('../src/access.js');
const crypto = await import('node:crypto');
const session = (role) => {
  const email = `tv-${role}@test.dev`;
  access.saveStaff({ name: `Tv ${role}`, email, roleId: role }, BOSS.email, { isAdminEmail: () => false });
  const token = crypto.randomBytes(24).toString('hex');
  db.createStaffSession(crypto.createHash('sha256').update(token).digest('hex'), email, iso(Date.now() + DAY));
  return `jr_staff=${token}`;
};
const COOKIE = Object.fromEntries(['admin', 'owner', 'manager', 'service', 'delivery', 'agent', 'investor', 'finance', 'guest'].filter((r) => r === 'admin' || access.getRole(r)).map((r) => [r, session(r)]));
const portal = async (role, method, path, body) => {
  const out = { status: 0, body: null };
  const res = { headersSent: false, setHeader() {}, writeHead(st) { out.status = st; }, end(b) { try { out.body = JSON.parse(String(b || '{}')); } catch { out.body = String(b); } } };
  const { Readable } = await import('node:stream');
  const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method, url: path, headers: { cookie: COOKIE[role], 'content-type': 'application/json', origin: 'https://staff.jetmobility.org', host: 'staff.jetmobility.org' }, socket: { remoteAddress: '203.0.113.79' } });
  const url = new URL(path, 'http://x');
  await staffRoute(method, url.pathname)(req, res, url).catch((err) => { out.status = err.status || 500; out.body = { error: err.code || err.message }; });
  return out;
};

test('вкладка «ТВ»: владелец, админ и менеджер; остальным закрыта; у карточки есть, что открыть', async () => {
  fresh();
  assert.ok(Object.keys(COOKIE).length >= 8, 'роли проверены');
  for (const role of Object.keys(COOKIE)) {
    const allowed = ['admin', 'owner', 'manager'].includes(role);
    const got = await portal(role, 'GET', '/api/staff/board');
    assert.equal(got.status, allowed ? 200 : 403, role);
    if (!allowed) assert.equal((await portal(role, 'POST', '/api/staff/board/ready', { plate: '7903', on: true })).status, 403, role);
  }
  addStatusEvent(filano, { kind: 'reserve', from: today, to: plus(2), clientName: SECRET.name, clientPhone: '+66 80 000 0787' }, BOSS, T - DAY);
  fresh();
  const b = await m.staffBoard(T);
  const pick = find(b.pickups, '7903');
  assert.ok(pick.link.deal, 'карточка брони');
  assert.equal(pick.say, 'pickup', 'слово статуса — ключом, переводит портал');
  for (const c of b.requests) assert.ok(c.link.request || c.link.chat, 'заявка или переписка');
  const open = await board();
  assert.deepEqual([open.requests.length, open.pickups.length, open.returns.length], [b.requests.length, b.pickups.length, b.returns.length], 'карточки те же, что на телевизоре');
  assert.equal(JSON.stringify(open).includes('"link"'), false, 'на телевизор номера заявок и переписок не уходят');
});

test('кнопка «Готова» в портале меняет и табло; последнее слово — за тем, кто сказал позже', async () => {
  const day = Date.now();
  addStatusEvent(filano, { kind: 'reserve', from: new Date(day + 7 * HOUR).toISOString().slice(0, 10), to: plus(3), clientName: SECRET.name, clientPhone: '+66 80 000 0787' }, BOSS, day - DAY);
  const now = async () => { fresh(); return find((await m.boardNow(day + 1000)).pickups, '7903'); };
  assert.equal((await now()).ready, false);
  assert.equal((await portal('manager', 'POST', '/api/staff/board/ready', { plate: '7903', on: true })).status, 200);
  assert.deepEqual([(await now()).ready, (await now()).level], [true, 0]);
  assert.equal((await portal('manager', 'POST', '/api/staff/board/ready', { plate: '7903', on: false })).status, 200);
  assert.equal((await now()).ready, false);
  // Механик позже написал в группу
  storeMessage({ id: 'tv-ready-1', ts: iso(Date.now() + 500), author: '66800000798', authorName: 'Zorro Mechanic', source: 'live', text: '7903 ready' });
  assert.equal((await now()).ready, true);
  assert.equal((await portal('manager', 'POST', '/api/staff/board/ready', { plate: '0000', on: true })).status, 404);
});

test('клиент в офисе без заявки: менеджер открывает его переписку с карточки, чужие диалоги — нет', async () => {
  const hi = (key, text) => { chats.logClientIn({ channel: 'whatsapp', key, address: `${key.slice(3)}@s.whatsapp.net`, name: 'Zena Walkin', phone: `+${key.slice(3)}`, text }); };
  hi('wa:66800000785', ARRIVED_TEXT);
  hi('wa:66800000786', 'hello');
  const open = async (role, key) => (await portal(role, 'GET', `/api/staff/bots/chat?key=${encodeURIComponent(key)}`)).status;
  assert.equal(await open('manager', 'wa:66800000785'), 403, 'пока карточку не показали');
  fresh();
  const card = (await portal('manager', 'GET', '/api/staff/board')).body.requests.find((c) => c.link.chat === 'wa:66800000785');
  assert.deepEqual([card.say, card.link.request], ['here', null]);
  assert.equal(await open('manager', 'wa:66800000785'), 200);
  assert.equal(await open('manager', 'wa:66800000786'), 403, 'диалог без заявки, которого нет на табло');
  assert.equal(await open('service', 'wa:66800000785'), 403);
});

test('страница /tv: короткий адрес без входа, закрыта от поисковиков, поднимется на старом телевизоре', async () => {
  for (const path of ['/tv', '/TV', '/Tv/']) {
    const r = await call(path);
    assert.equal(r.status, 200, path);
    assert.match(r.headers['X-Robots-Tag'], /noindex/);
    assert.match(r.body, /<script src="\/tv\.js\?v=[0-9a-f]{10}"[\s\S]*<script src="\/tvplay\.js\?v=[0-9a-f]{10}"/);
    assert.match(r.headers['Content-Security-Policy'], /media-src 'self' blob:/, 'ролик и музыка играют из памяти телевизора');
    assert.match(r.body, /<svg/, 'код «вы в офисе?»');
    const icons = [...r.body.matchAll(/<link rel="(?:icon|apple-touch-icon)" href="\/([^"]+)"/g)].map((x) => x[1]);
    assert.equal(icons.length, 3, 'значок Jet Mobility на вкладке браузера');
    for (const f of icons) assert.ok(fs.existsSync(new URL(`../../web/site/${f}`, import.meta.url)), f);
    assert.doesNotMatch(r.body, /<form|<button|<a /, 'нажать на табло нечего');
  }
  const js = fs.readFileSync(new URL('../../web/site/tv.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.doesNotMatch(js.replace(/'(?:[^'\\\n]|\\.)*'/g, "''"), /=>|`|\b(?:const|let|class|async|await)\b|\?\.|\?\?|\bfetch\(|\.\.\./, 'только ES5: браузеры телевизоров старые');
  const css = fs.readFileSync(new URL('../../web/site/tv.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /display:\s*grid|var\(--|clamp\(|cqw|aspect-ratio|\bgap:|\binset:/, 'стили — без новых возможностей');
});
