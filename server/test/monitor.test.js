// Табло в офис — jetmobility.org/tv (решение владельца 30.12): три колонки, цвет по времени ожидания, карточка уходит
// сама. Адрес открытый, поэтому главное правило: ни имён, ни телефонов, ни цен, ни текста клиента наружу.
// Данные выдуманы.
import { test } from 'node:test';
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
const board = async (now = T) => { fresh(); return m.boardNow(now); };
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

test('страница /tv: короткий адрес без входа, закрыта от поисковиков, поднимется на старом телевизоре', async () => {
  for (const path of ['/tv', '/TV', '/Tv/']) {
    const r = await call(path);
    assert.equal(r.status, 200, path);
    assert.match(r.headers['X-Robots-Tag'], /noindex/);
    assert.match(r.body, /<script src="\/tv\.js\?v=[0-9a-f]{10}"/);
    assert.match(r.body, /<svg/, 'код «вы в офисе?»');
    assert.doesNotMatch(r.body, /<form|<button|<a /, 'нажать на табло нечего');
  }
  const js = fs.readFileSync(new URL('../../web/site/tv.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.doesNotMatch(js.replace(/'(?:[^'\\\n]|\\.)*'/g, "''"), /=>|`|\b(?:const|let|class|async|await)\b|\?\.|\?\?|\bfetch\(|\.\.\./, 'только ES5: браузеры телевизоров старые');
  const css = fs.readFileSync(new URL('../../web/site/tv.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /display:\s*grid|var\(--|clamp\(|cqw|aspect-ratio|\bgap:|\binset:/, 'стили — без новых возможностей');
});
