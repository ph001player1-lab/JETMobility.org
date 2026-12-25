// Заявки одного клиента и его аренда (решение владельца 25.12): аренда нашлась — заявки на те же даты
// объединяются с той, у которой аренда; другие даты, вторая машина и заявка после выдачи — отдельно. Бот не
// спрашивает «ещё актуально?» у того, кто взял; «Маркетинг» не считает такого клиента потерянным. Данные выдуманные.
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
    tgSent.push({ method: req.url.split('/').pop(), ...JSON.parse(Buffer.concat(parts).toString() || '{}') });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: { message_id: tgSent.length } }));
  });
});
await new Promise((r) => tgServer.listen(0, '127.0.0.1', r));
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${tgServer.address().port}`;

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const chats = await import('../src/botChats.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const links = await import('../src/requestLinks.js');
const cr = await import('../src/clientRequests.js');
const an = await import('../src/analyst.js');
const fu = await import('../src/requestFollowup.js');
const mk = await import('../src/marketing.js');
const { bangkokDay } = await import('../src/util.js');

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const day = (offset) => bangkokDay(now + offset * DAY);
const admin = { email: 'admin@test.dev', name: 'Test Admin', role: 'admin' };
const stage = (id, s, by, why = null) => db.raw.prepare(`INSERT INTO request_stages (request_id, stage, stage_at, stage_by, lost_reason) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(request_id) DO UPDATE SET stage = excluded.stage, stage_at = excluded.stage_at, stage_by = excluded.stage_by, lost_reason = excluded.lost_reason`).run(id, s, iso(now), by, why);

db.setSetting('analyst.dry', '0');
saveVehicle({ plate: '9611', type: 'scooter', brand: 'Yamaha', model: 'XMAX 300', clientModel: 'Yamaha XMAX 300' }, admin.email);
saveVehicle({ plate: '9612', type: 'car', brand: 'MG', model: 'HS', clientModel: 'MG HS' }, admin.email);
invalidateFleet();

/** Заявка клиента chat (Telegram), создана ago назад */
function request(chat, ago, { taken = true, ...data } = {}) {
  const { id } = db.createRequest({ channel: 'telegram', clientChatId: chat, clientName: 'Test Rick', lang: 'ru', ...data });
  db.raw.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(iso(now - ago), id);
  if (taken) db.raw.prepare("UPDATE requests SET status = 'taken', taken_by_id = 'portal:lena@test.dev', taken_by_name = 'Test Lena', taken_at = ? WHERE id = ?").run(iso(now - ago + 600e3), id);
  return id;
}
/** Аренда или бронь (портал), привязана к заявке reqId */
function deal(reqId, plate, { kind = 'rent', from = day(-1), to = day(5), ago = 20 * HOUR } = {}) {
  const at = iso(now - ago);
  const info = db.raw.prepare(`INSERT INTO vehicle_events (plate_key, plate, kind, date_from, date_to, client_name, at, by_name, by_email)
    VALUES (?, ?, ?, ?, ?, 'Test Rick', ?, 'Test Lena', 'lena@test.dev')`).run(plate, plate, kind === 'rent' ? 'rent' : 'reserve', from, to, at);
  const ref = `portal:${info.lastInsertRowid}`;
  links.linkRequest(reqId, { ref, kind, plate, model: '', from, to, name: 'Test Rick' }, 'manual', admin);
  return ref;
}
const merged = (id) => db.getRequest(id).merged_into;

test('аренда нашлась: заявки клиента на те же даты и вопрос тех же дней — в одну; без сообщений в группы; «↩ Отменить» возвращает', async () => {
  const main = request(701, 30 * HOUR, { kind: 'question', comment: 'выбрал номер 6' });
  const other = request(701, 31 * HOUR, { taken: false, vehicleType: 'scooter', model: 'Yamaha XMAX', dateFrom: day(-1), dateTo: day(5) });
  const ask = request(701, 32 * HOUR, { kind: 'question' });
  db.raw.prepare('UPDATE requests SET archived_at = ?, archived_by = ? WHERE id = ?').run(iso(now - 25 * HOUR), admin.email, other);
  stage(ask, 'lost', 'Бот', 'changed_mind');
  // Не объединяем: другие даты; машина вместо мото; создана после выдачи; «Отказ» поставил сотрудник; чужой клиент
  const later = request(701, 29 * HOUR, { vehicleType: 'scooter', model: 'Honda PCX', dateFrom: day(20), dateTo: day(25) });
  const car = request(701, 29 * HOUR, { vehicleType: 'car', model: 'MG HS', dateFrom: day(-1), dateTo: day(5) });
  const after = request(701, 2 * HOUR, { kind: 'question' });
  const human = request(701, 33 * HOUR, { vehicleType: 'scooter', model: 'Honda PCX', dateFrom: day(-1), dateTo: day(5) });
  stage(human, 'lost', 'Test Lena', 'expensive');
  const stranger = request(702, 31 * HOUR, { vehicleType: 'scooter', model: 'Yamaha XMAX', dateFrom: day(-1), dateTo: day(5) });
  assert.deepEqual(await cr.mergeClientRequests(now), [], 'аренды ещё нет');
  deal(main, '9611');

  tgSent.length = 0;
  const done = await cr.mergeClientRequests(now);
  assert.deepEqual(done, [{ mainId: main, otherId: other }, { mainId: main, otherId: ask }]);
  assert.equal(merged(other), main);
  assert.equal(merged(ask), main);
  for (const id of [later, car, after, human, stranger]) assert.equal(merged(id), null, `#${id} отдельно`);
  const m = db.getRequest(main);
  assert.equal(m.model, 'Yamaha XMAX', 'модель и даты — из заявки, что ближе к аренде');
  assert.equal(m.date_from, day(-1));
  assert.equal(m.kind, null, 'это уже не просто вопрос');
  assert.equal(tgSent.filter((x) => x.method === 'sendMessage').length, 0, 'в группы ничего не ушло');
  assert.deepEqual(await cr.mergeClientRequests(now), [], 'второй раз нечего');

  const act = db.raw.prepare("SELECT * FROM analyst_actions WHERE key = ?").get(`clientmerge:${main}:${other}`);
  assert.equal(act.state, 'applied');
  assert.equal(act.kind, 'merge');
  an.undoAction(act.id, admin);
  assert.equal(merged(other), null);
  assert.equal(db.getRequest(other).archived_by, admin.email, 'в архиве, как и была');
  assert.equal(db.getRequest(main).model, null);
  assert.throws(() => an.undoAction(act.id, admin), /not_applied/);
  assert.deepEqual(await cr.mergeClientRequests(now), [], 'отменённое сам не повторяет');
  assert.equal(merged(other), null);
});

test('«ещё одна машина» и только бронь — не объединяем', async () => {
  const first = request(711, 40 * HOUR, { vehicleType: 'scooter', model: 'Yamaha XMAX', dateFrom: day(1), dateTo: day(6) });
  const two = request(711, 39 * HOUR, { vehicleType: 'scooter', model: 'Yamaha XMAX', dateFrom: day(1), dateTo: day(6), comment: `Ещё одна заявка этого клиента; первая — #${first}` });
  deal(first, '9611', { from: day(1), to: day(6) });
  assert.deepEqual(await cr.mergeClientRequests(now), []);
  assert.equal(merged(two), null);
  const b1 = request(712, 40 * HOUR, { vehicleType: 'scooter', model: 'Yamaha XMAX', dateFrom: day(8), dateTo: day(9) });
  const b2 = request(712, 39 * HOUR, { vehicleType: 'scooter', model: 'Honda PCX', dateFrom: day(8), dateTo: day(9) });
  deal(b1, '9611', { kind: 'booking', from: day(8), to: day(9) });
  assert.deepEqual(await cr.mergeClientRequests(now), [], 'по брони — не объединяем: её ещё могут отменить');
  assert.equal(merged(b2), null);
});

test('бот не спрашивает клиента, у которого есть бронь по другой заявке; бронь отменили — спрашивает', async () => {
  const chat = 721;
  const key = `tg:${chat}`;
  chats.logClientIn({ channel: 'telegram', key, address: String(chat), name: 'Test Rick', text: 'хочу скутер' });
  db.raw.prepare('UPDATE bot_chats SET last_at = ?, last_client_at = ? WHERE chat_key = ?').run(iso(now - 60 * HOUR), iso(now - 60 * HOUR), key);
  db.setChatLanguage(key, 'ru');
  const quiet = request(chat, 60 * HOUR, { vehicleType: 'scooter', model: 'Honda PCX', dateFrom: day(3), dateTo: day(9) });
  const booked = request(chat, 59 * HOUR, { vehicleType: 'scooter', model: 'Yamaha XMAX', dateFrom: day(3), dateTo: day(9) });
  const ref = deal(booked, '9611', { kind: 'booking', from: day(3), to: day(9), ago: 50 * HOUR });
  const asks = () => db.raw.prepare("SELECT COUNT(*) AS n FROM request_notes WHERE request_id = ? AND kind = 'fu_ask'").get(quiet).n;
  await fu.followupTick(now, { force: true });
  assert.equal(asks(), 0);
  // Даты прошли, бронь жива — это не «Отказ»
  await fu.followupTick(now + 12 * DAY, { force: true });
  assert.equal(db.getRequest(quiet).archived_at, null);

  links.unlinkRequest(booked, ref, admin);
  db.raw.prepare('UPDATE vehicle_events SET undone_at = ? WHERE id = ?').run(iso(now), Number(ref.slice(7)));
  await fu.followupTick(now, { force: true });
  assert.equal(asks(), 1);
});

test('«Маркетинг»: не взятая заявка из архива — «взял в аренду», «клиент отказался», «ответили в #N»; через 5 дней — потеряли', async () => {
  const src = mk.saveSource({ name: 'Test Client Desk', kind: 'site', code: 'testclient' });
  const lostOne = (chat, ago, extra = {}) => {
    const id = request(chat, ago, { taken: false, vehicleType: 'scooter', model: 'Yamaha XMAX', dateFrom: day(-1), dateTo: day(4), sourceRef: 'testclient', ...extra });
    db.raw.prepare('UPDATE requests SET archived_at = ? WHERE id = ?').run(iso(now), id);
    return id;
  };
  const rented = lostOne(731, 30 * HOUR);
  const withRent = request(731, 29 * HOUR, { vehicleType: 'scooter', model: 'Yamaha XMAX', comment: `Ещё одна заявка этого клиента; первая — #${rented}` });
  deal(withRent, '9611', { from: day(0), to: day(4) });
  const refused = lostOne(732, 30 * HOUR);
  stage(refused, 'lost', 'Бот', 'changed_mind');
  const answered = lostOne(733, 30 * HOUR);
  const taken = request(733, 29 * HOUR, { vehicleType: 'scooter', model: 'Honda PCX' });
  const lost = lostOne(734, 9 * DAY, { dateFrom: day(-8), dateTo: day(-7) });
  request(734, 3 * DAY, { vehicleType: 'scooter', model: 'Honda PCX' });

  const saved = await cr.notLost([rented, refused, answered, lost], now);
  assert.deepEqual(saved.get(refused), { how: 'no' });
  assert.deepEqual(saved.get(answered), { how: 'answered', req: taken });
  assert.equal(saved.has(lost), false);
  // Вторая машина того же клиента: аренда — по другой заявке, но ответили ему в те же дни
  assert.deepEqual(saved.get(rented), { how: 'answered', req: withRent });
  db.raw.prepare('UPDATE requests SET comment = NULL WHERE id = ?').run(withRent);
  assert.deepEqual((await cr.notLost([rented], now)).get(rented), { how: 'rent' });

  const rows = [...(await mk.marketingSource(src, 'month', now)).rows, ...(await mk.marketingSource(src, 'prev', now)).rows];
  const of = (id) => { const r = rows.find((x) => x.id === id); return [r.status, r.statusReq, r.state]; };
  assert.deepEqual(of(rented), ['взял в аренду', null, 'answered']);
  assert.deepEqual(of(refused), ['клиент отказался', null, 'answered']);
  assert.deepEqual(of(answered), ['ответили в', taken, 'answered']);
  assert.deepEqual(of(lost), ['без ответа, ушла в архив', null, 'lost']);
});

test('сделка достаётся заявке, которой подходит: машина — заявке на машину, а не последней', () => {
  const c = { type: 'car', model: 'MG HS (2024)', from: day(1), to: day(5) };
  const auto = { vehicle_type: 'car', model: 'MG HS', date_from: day(1), date_to: day(5) };
  const moto = { vehicle_type: 'scooter', model: 'Honda Forza 300', date_from: day(1), date_to: day(5) };
  assert.ok(links.fitScore(c, auto) > links.fitScore(c, moto));
  assert.ok(links.fitScore({ ...c, type: null, model: '' }, { ...auto, date_from: day(20), date_to: day(25) }) < 0, 'другие даты');
  assert.equal(links.sameTrip(c, { ...auto, date_from: null }), null);
});

test('на «Объединить?» ответили «нет» — сам не объединяет; пробный режим — тоже', async () => {
  await cr.mergeClientRequests(now);               // заявки прошлых тестов
  const main = request(741, 30 * HOUR, { vehicleType: 'scooter', model: 'Yamaha XMAX', dateFrom: day(-1), dateTo: day(5) });
  const other = request(741, 31 * HOUR, { vehicleType: 'scooter', model: 'Honda PCX', dateFrom: day(-1), dateTo: day(5) });
  db.raw.prepare(`INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state, answer) VALUES (?, ?, 'link_latest', 'merge', ?, ?, 70, 'no', 'no')`)
    .run(iso(now), `merge:${main}:${other}`, `req:${main}`, JSON.stringify({ mainId: main, others: [other] }));
  deal(main, '9611');
  assert.deepEqual(await cr.mergeClientRequests(now), []);
  assert.equal(merged(other), null);
  // Пробный режим: Аналитик сам ничего не делает
  db.raw.prepare("DELETE FROM analyst_hypotheses WHERE kind = 'merge'").run();
  db.setSetting('analyst.dry', '1');
  assert.deepEqual(await cr.mergeClientRequests(now), []);
  db.setSetting('analyst.dry', '0');
  assert.deepEqual(await cr.mergeClientRequests(now), [{ mainId: main, otherId: other }]);
});

test.after(() => tgServer.close());
