// 📋 Инвентаризация парка по фото (решение владельца 25.12): номера с фото ↔ техника, которая должна стоять у нас;
// сомнение — вопрос с вариантами; расхождения Аналитик ищет в отчётах, остальное — одним сообщением в группу.
// Данные выдуманные
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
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
await import('../src/journal/journal.js');
const m = await import('../src/inventoryMatch.js');
const inv = await import('../src/inventory.js');
const ai = await import('../src/analystInventory.js');
const aq = await import('../src/analystQuestions.js');
const { saveVehicle, setVehicleParking } = await import('../src/fleetStore.js');
const { saveParking } = await import('../src/parkings.js');
const { addStatusEvent, invalidateStatuses, setEventWa } = await import('../src/vehicleStatus.js');
const { getPortalSnapshot, invalidateFleet } = await import('../src/fleet.js');
const { todayIso } = await import('../src/dates.js');
const access = await import('../src/access.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));
db.setSetting('analyst.dry', '0');
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const iso = (ms) => new Date(ms).toISOString();
const day = (n) => todayIso(new Date(Date.now() + n * DAY));
access.saveStaff({ name: 'Test Nick', email: 'nick537@test.dev', whatsapp: '66800000537', roleId: 'manager' }, 'test', { isAdminEmail: () => false });
// Как в портале после входа (staffUsers.js, findStaff)
const card = access.staffByEmail('nick537@test.dev');
const staff = { email: card.email, name: card.name, role: card.roleId, staffId: card.id, sourceId: null, investorPercent: null };

const bikes = {};
const add = (plate, model, type = 'scooter') => { bikes[plate] = saveVehicle({ plate, type, brand: model.split(' ')[0], model: model.split(' ').slice(1).join(' '), clientModel: model, vin: `VIN${plate}00000`, year: '2024' }, 'test'); return bikes[plate]; };
add('9564', 'Lambretta V200'); add('9565', 'Lambretta V200'); add('1174', 'Honda ADV 350'); add('5811', 'Deepal S07', 'car');
add('276', 'Toyota Veloz', 'car'); add('43', 'Ducati XDiavel 1260', 'motorcycle'); add('7032', 'Honda ADV 350');
const reset = () => { invalidateFleet(); invalidateStatuses(); };
const by = { email: 'a@test.dev', name: 'Test Admin' };
const rent = (plate, to = day(5), at = Date.now() - 2 * DAY) => { const e = addStatusEvent(bikes[plate], { kind: 'rent', to, clientName: 'Test Client', clientPhone: '66810000001' }, by, at); setEventWa(e.id, 'off'); reset(); };
rent('276'); rent('9564');

/* ------------------------------------------------------------ Правила сверки */

const F = [
  { vehicleId: 1, key: '9564', keys: ['9564'], plate: '9564', model: 'Lambretta V200', type: 'scooter' },
  { vehicleId: 2, key: '9565', keys: ['9565'], plate: '9565', model: 'Lambretta V200', type: 'scooter' },
  { vehicleId: 3, key: '1174', keys: ['1174', '1170'], plate: '1174', model: 'Honda ADV 350', type: 'scooter' },
  { vehicleId: 4, key: '5811', keys: ['5811'], plate: '5811', model: 'Deepal S07', type: 'car' },
  { vehicleId: 5, key: '43', keys: ['43'], plate: '43', model: 'Ducati XDiavel 1260', type: 'motorcycle' }
];
const read = (number, model = '', more = {}) => ({ number, plate: number, legible: number ? 'clear' : 'no', kind: 'scooter', brand: model.split(' ')[0] || '', model, ...more });

test('номер и модель совпали — наша; старый номер машины — тоже она', () => {
  assert.equal(m.matchRead(read('1174', 'Honda ADV 350'), F).vehicle.vehicleId, 3);
  assert.equal(m.matchRead(read('1170', 'Honda ADV 350'), F).vehicle.vehicleId, 3);
  // Модель не видно — хватает чёткого номера
  assert.equal(m.matchRead(read('43', '', { kind: 'unknown' }), F).vehicle.vehicleId, 5);
});

test('номер наш, а на фото другая марка или вид — спросить, а не считать нашей', () => {
  const r = m.matchRead(read('5811', 'Toyota Yaris', { kind: 'car' }), F);
  assert.deepEqual([r.status, r.why, r.candidates[0].plate], ['unsure', 'model', '5811']);
  assert.equal(m.matchRead(read('5811', 'Honda Click 160'), F).why, 'model');
});

test('чужой номер — не наша, даже если отличается одной цифрой, а модель другая', () => {
  assert.equal(m.matchRead(read('9999', 'Honda ADV 350'), F).status, 'not_ours');
  assert.equal(m.matchRead(read('1175', 'Yamaha Aerox'), F).status, 'not_ours');
  assert.equal(m.matchRead(read('8888', 'Honda ADV 350'), F, { sold: () => true }).why, 'sold');
});

test('одна цифра не та, а модель наша — вопрос с вариантами; нечёткий номер — тоже', () => {
  const r = m.matchRead(read('1175', 'Honda ADV 350'), F);
  assert.deepEqual([r.status, r.why, r.candidates.map((x) => x.plate)], ['unsure', 'digit', ['1174']]);
  assert.equal(m.matchRead(read('9564', 'Lambretta V200', { legible: 'partly' }), F).why, 'digit');
  assert.equal(m.matchRead(read('', 'Honda ADV 350'), F).why, 'unread');
});

test('по порталу в аренде, а соседний номер той же модели не найден — уточнить', () => {
  const r = m.matchRead(read('9564', 'Lambretta V200'), F, { rented: new Set([1]), missing: new Set([2]) });
  assert.deepEqual([r.status, r.candidates.map((x) => x.plate)], ['unsure', ['9564', '9565']]);
  // Соседний уже найден — значит, это правда она
  assert.equal(m.matchRead(read('9564', 'Lambretta V200'), F, { rented: new Set([1]), missing: new Set() }).status, 'ours');
});

test('вторник и пятница', () => {
  assert.equal(m.lastPlannedDay('2026-12-25'), '2026-12-25');
  assert.equal(m.lastPlannedDay('2026-12-28'), '2026-12-25');
  assert.equal(m.lastPlannedDay('2026-12-29'), '2026-12-29');
});

test('вернули или выдали уже после фото — не расхождение', () => {
  const cars = [
    { vehicleId: 1, plate: '1', status: 'free', last: { kind: 'return', at: '2026-12-25T06:00:00.000Z' } },
    { vehicleId: 2, plate: '2', status: 'rent', last: { kind: 'issue', at: '2026-12-25T06:00:00.000Z' } },
    { vehicleId: 3, plate: '3', status: 'free', parking: { id: 1, name: 'Old Town' } },
    { vehicleId: 4, plate: '4', status: 'service', last: null }
  ];
  const r = m.compare({ cars, seen: new Map([[2, [7]], [4, [7]]]), since: '2026-12-25T05:00:00.000Z' });
  assert.deepEqual([r.expected, r.found, r.missing.length, r.rentHere.length, r.late.length, r.external.length, r.open], [2, 2, 0, 0, 1, 1, 0]);
});

test('номер виден не полностью: не «не наша»; одна такая модель и она уже найдена — повтор; других нет — вариант', () => {
  const cut = { legible: 'partly', kind: 'car', brand: 'Deepal', model: 'Deepal S07' };
  const r = m.matchRead(read('5', '', cut), F);
  assert.deepEqual([r.status, r.why, r.candidates.map((x) => x.plate)], ['unsure', 'cut', ['5811']]);
  assert.deepEqual([m.matchRead(read('8808', '', { legible: 'partly', kind: 'unknown' }), F).why, m.matchRead(read('7', 'MG ZS', { legible: 'partly', kind: 'car' }), F).why], ['cut', 'cut']);
  // Чёткий чужой номер и проданная — как раньше
  assert.equal(m.matchRead(read('77', 'MG ZS', { kind: 'car' }), F).status, 'not_ours');
  assert.equal(m.matchRead(read('8808', '', { legible: 'partly', kind: 'unknown' }), F, { sold: () => true }).why, 'sold');
  const out = m.captionPhotos([{ id: 1, plates: [read('5811', 'Deepal S07', { kind: 'car' })] }, { id: 2, plates: [read('5', '', cut)] }], F, new Set([4]), new Set(), () => false);
  assert.deepEqual([out.captions[2][0].status, out.captions[2][0].vehicle.plate, out.seen.get(4)], ['ours', '5811', [1]]);
});

test('сняли спереди, а потом сзади: вся эта модель найдена — первое фото больше не спрашиваем', () => {
  const photos = [{ id: 1, plates: [read('', 'Lambretta V200')] }, { id: 2, plates: [read('9564', 'Lambretta V200')] }];
  assert.equal(m.captionPhotos(photos, F, new Set([1, 2]), new Set(), () => false).captions[1][0].why, 'unread');
  // Вторая в аренде и её не видели — вдруг это она
  assert.equal(m.captionPhotos(photos, F, new Set([1]), new Set([2]), () => false).captions[1][0].why, 'unread');
  photos.push({ id: 3, plates: [read('9565', 'Lambretta V200')] });
  assert.equal(m.captionPhotos(photos, F, new Set([1, 2]), new Set(), () => false).captions[1][0].status, 'skip');
});

test('в ремонте и не на фото — не пропала; срок аренды вышел, а стоит здесь — не оформлен возврат', () => {
  const cars = [
    { vehicleId: 1, plate: '1', status: 'service' }, { vehicleId: 2, plate: '2', status: 'service' }, { vehicleId: 3, plate: '3', status: 'free' },
    { vehicleId: 4, plate: '4', status: 'rent', until: '2026-12-25' }, { vehicleId: 5, plate: '5', status: 'rent', until: '2027-01-11' }, { vehicleId: 6, plate: '6', status: 'rent', until: null }
  ];
  const r = m.compare({ cars, seen: new Map([[2, [7]], [4, [7]], [5, [7]], [6, [7]]]), day: '2026-12-25' });
  assert.deepEqual([r.repair.map((x) => x.plate), r.missing.map((x) => x.plate), r.ok.map((x) => x.plate)], [['1'], ['3'], ['2']]);
  assert.deepEqual([r.expected, r.found, r.open], [2, 1, 4]);
  assert.deepEqual(r.rentHere.map((x) => `${x.plate}:${x.over}`), ['4:true', '5:false', '6:false']);
});

/* ------------------------------------------------------------ Загрузка и итог */

const call = async (fn, { path = '/x', body = null, raw = null, who = staff } = {}) => {
  const req = Readable.from(raw ? [raw] : body ? [Buffer.from(JSON.stringify(body))] : []);
  req.headers = { 'content-type': raw ? 'image/jpeg' : 'application/json' };
  const out = { status: 0, body: null };
  const res = { writeHead: (s) => { out.status = s; return res; }, end: (t) => { out.body = t ? JSON.parse(t) : null; }, setHeader() {}, getHeader() {} };
  await fn(who, req, res, new URL(path, 'http://x'));
  return out.body;
};
const jpeg = (n) => Buffer.concat([Buffer.from([0xff, 0xd8, n]), Buffer.alloc(2000, n)]);
const PLATES = {};
inv._setReader(async (image) => { const n = Buffer.from(image.data, 'base64')[2]; const p = PLATES[n]; if (p instanceof Error) throw p; return p; });
const upload = async (n, plates, sha = '') => { PLATES[n] = plates; const r = await call(inv.inventoryPhotoAdd, { path: `/x?sha=${sha}`, raw: jpeg(n) }); await inv.whenRead(); return r; };
const view = async (id = '') => (await call(inv.inventoryGet, { path: `/x?id=${id}` })).view;
const act = (body) => call(inv.inventoryAct, { body });
let first = 0;

test('фото частями: повторы один раз, несколько машин на фото, группы', async () => {
  const a = await upload(1, [read('1174', 'Honda ADV 350'), read('5811', 'Deepal S07', { kind: 'car' })], 'a'.repeat(64));
  first = a.inv;
  // Тот же файл ещё раз — не читаем
  assert.equal((await upload(2, [], 'a'.repeat(64))).same, true);
  await upload(3, [read('1174', 'Honda ADV 350'), read('276', 'Toyota Veloz', { kind: 'car' })]);
  await upload(4, [read('9999', 'Honda Click 160')]);
  await upload(5, [read('', 'Honda ADV 350')]);
  const v = await view();
  assert.equal(v.id, first);
  // Должны стоять: 9565, 1174, 5811, 43, 7032; в аренде — 276 и 9564
  assert.deepEqual([v.expected, v.found, v.photos.length], [5, 2, 4]);
  assert.deepEqual(v.missing.map((x) => x.plate).sort(), ['43', '7032', '9565']);
  assert.deepEqual(v.rentHere.map((x) => x.plate), ['276']);
  assert.deepEqual(v.strangers.map((x) => x.number), ['9999']);
  // Номер не прочитан — предлагаем ту же модель, которой не хватает, первой
  assert.deepEqual([v.unsure.length, v.unsure[0].why, v.unsure[0].candidates[0].plate], [1, 'unread', '7032']);
  assert.equal(v.partial, true);
});

test('ответы человека: выбрать машину, «не наша», где стоит', async () => {
  const v = await view();
  const un = v.unsure[0];
  let r = await act({ act: 'pick', photo: un.photo, i: un.i, vehicleId: bikes['7032'].id });
  assert.deepEqual([r.view.found, r.view.unsure.length], [3, 0]);
  r = await act({ act: 'clear', photo: un.photo, i: un.i });
  assert.equal(r.view.unsure.length, 1);
  await act({ act: 'pick', photo: un.photo, i: un.i, vehicleId: bikes['7032'].id });
  r = await act({ act: 'answer', id: first, vehicleId: bikes['43'].id, a: 'other_service', note: 'Test workshop' });
  assert.equal(r.view.missing.find((x) => x.plate === '43').answer.a, 'other_service');
  // Не хватает 9565 без объяснения и 276 стоит здесь
  assert.equal(r.view.openCount, 2);
  await assert.rejects(act({ act: 'answer', id: first, vehicleId: 1, a: 'whatever' }), /bad_answer/);
});

test('сбой ИИ — фото с ошибкой, машину можно указать руками', async () => {
  const r = await upload(6, Object.assign(new Error('off'), { code: 'ai_limit' }));
  let v = await view();
  const p = v.photos.find((x) => x.id === r.id);
  assert.deepEqual([p.state, p.error, v.failed], ['error', 'ai_limit', 1]);
  // Не прочиталось — в списке «уточните», машину выбирают руками; правку можно отменить
  assert.deepEqual(v.unsure.map((x) => [x.photo, x.why]), [[r.id, 'failed']]);
  v = (await act({ act: 'pick', photo: r.id, i: null, vehicleId: bikes['9565'].id })).view;
  assert.deepEqual([v.unsure.length, v.missing.some((x) => x.plate === '9565')], [0, false]);
  v = (await act({ act: 'undo', photo: r.id })).view;
  assert.equal(v.unsure.length, 1);
  await act({ act: 'remove', photo: r.id });
  v = await view();
  assert.equal(v.photos.length, 4);
});

test('кто может: свой сотрудник — да, гость, агент и инвестор — нет', async () => {
  assert.equal(inv.mayInventory(staff), true);
  // Фото без техники показываем, но расхождением не считаем
  const was = (await view()).openCount;
  const e = await upload(7, []);
  const v = await view();
  assert.deepEqual([v.unsure.map((x) => x.why), v.openCount], [['empty'], was]);
  await act({ act: 'remove', photo: e.id });
  assert.equal(inv.mayInventory({ ...staff, role: 'agent', sourceId: 5 }), false);
  assert.equal(inv.mayInventory({ ...staff, role: 'investor', investorPercent: 60 }), false);
  // Владелец с долей инвестора — можно
  assert.equal(inv.mayInventory({ ...staff, role: 'owner', investorPercent: 60 }), true);
  assert.equal(inv.mayInventory({ ...staff, role: 'courier' }), true);
  assert.equal(inv.mayInventory({ email: 'g@test.dev', role: 'guest', permissions: [] }), false);
});

/* ------------------------------------------------------------ Аналитик */

const cars = async () => (await getPortalSnapshot()).cars;
const NOON = Date.parse(`${todayIso()}T12:00:00+07:00`);
const qOf = (id) => db.raw.prepare('SELECT * FROM analyst_questions WHERE key = ?').get(`inventory:${id}`);

test('по умолчанию в группу не спрашивает: расхождения остаются в окне инвентаризации', async () => {
  const r = await act({ act: 'finish', id: first });
  assert.equal(r.view.openCount, 2);
  run('UPDATE inventories SET finished_at = ? WHERE id = ?', iso(NOON - HOUR), first);
  sent.length = 0;
  await aq.scanQuestions(NOON);
  assert.equal(sent.filter((x) => /Stock check/.test(x.text)).length, 0);
  assert.equal(qOf(first), undefined);
  assert.equal((await view(first)).question, null);
  await act({ act: 'reopen', id: first });
});

test('включили настройку: полчаса ждём, потом одно сообщение с отметкой @ и номерами', async () => {
  db.setSetting(ai.ASK_KEY, '1');
  assert.deepEqual(inv.inventoryDue(NOON)?.going, true);
  const r = await act({ act: 'finish', id: first });
  assert.deepEqual([r.view.open, r.view.partial, r.view.openCount], [false, false, 2]);
  assert.equal(inv.inventoryDue(Date.now()), null);
  assert.equal(await ai.inventoryCandidate(await cars(), Date.now(), async () => ({ items: [] })), null);
  run('UPDATE inventories SET finished_at = ? WHERE id = ?', iso(NOON - HOUR), first);
  sent.length = 0;
  db.setSetting('inventory.clues', String(first));
  await aq.scanQuestions(NOON);
  await aq.scanQuestions(NOON + 60000);
  const msg = sent.filter((x) => /Stock check/.test(x.text));
  assert.equal(msg.length, 1);
  assert.match(msg[0].text, /@66800000537 Stock check \d\d\.\d\d: 3 of 5 vehicles found/);
  assert.match(msg[0].text, /1\. Lambretta V200 #9565 — free/);
  assert.match(msg[0].text, /2\. Toyota Veloz #276 — rented until/);
  assert.match(msg[0].text, /«1 at Yamaha service, 2 returned»/);
  assert.equal(qOf(first).state, 'asked');
  assert.deepEqual([(await view(first)).question.state, (await view(first)).question.left], ['asked', 2]);
});

const reply = (id, text, at) => run(`INSERT INTO wa_messages (id, source, ts, author, author_name, text, media_count, quoted_id, kind, status)
  VALUES (?, 'live', ?, '66800000537', 'Nick', ?, 0, ?, 'other', 'ok')`, id, iso(at), text, qOf(first).sent_id);

test('отвечают частями: «returned» закрывает аренду, место — пояснение; вопрос закрыт, когда ответили на всё', async () => {
  const asked = Date.parse(qOf(first).asked_at);
  reply('r1', '2 returned', asked + 60000);
  await aq.scanQuestions(NOON + 10 * 60000);
  reset();
  assert.equal((await cars()).find((c) => c.plate === '276').status, 'free');
  assert.equal(qOf(first).state, 'asked');
  let v = await view(first);
  assert.deepEqual([v.rentHere[0].answer.a, v.rentHere[0].answer.src, v.question.left], ['returned', 'group', 1]);
  reply('r2', '1 parked at Old Town', asked + 120000);
  await aq.scanQuestions(NOON + 20 * 60000);
  v = await view(first);
  assert.deepEqual([v.missing.find((x) => x.plate === '9565').answer.note, v.openCount, qOf(first).state], ['parked at Old Town', 0, 'answered']);
});

test('разбор ответа словами: номера, госномера, сомнение — оставляем ИИ', () => {
  const items = [{ n: 1, plate: '1174', type: 'missing' }, { n: 2, plate: '7032', type: 'missing' }, { n: 3, plate: '276', type: 'rent' }];
  const p = (t) => { const r = ai.parseReply(t, items); return [[...r.got].map(([n, x]) => `${n}:${x.a}`).join(' '), r.rest]; };
  assert.deepEqual(p('1 at Yamaha service, 2 rented to Anna\n276 returned'), ['1:other_service 2:rented 3:returned', false]);
  assert.deepEqual(p('1174 в сервисе; 3 вернули'), ['1:other_service 3:returned', false]);
  assert.deepEqual(p('3 not returned yet'), ['', true]);
  assert.deepEqual(p('3 will be returned tomorrow'), ['', true]);
  assert.deepEqual(p('all fine'), ['', true]);
});

test('статус поменялся после проверки — Аналитик закрывает сам, в группу не пишет; сообщение группы читает ИИ', async () => {
  // Две недостающие: 43 выдали, про 5811 в группе написали, где она. А 276 увезли на внешнюю стоянку — её тут не ждём
  const spot = saveParking({ name: 'Test Old Town' }, 'test');
  setVehicleParking(bikes['276'].id, spot.id, 'test');
  reset();
  run('UPDATE inventories SET finished_at = ?, at = ? WHERE id = ?', iso(NOON - 5 * DAY), iso(NOON - 5 * DAY), first);
  const a = await upload(11, [read('1174', 'Honda ADV 350'), read('7032', 'Honda ADV 350')]);
  await upload(12, [read('9565', 'Lambretta V200')]);
  assert.notEqual(a.inv, first);
  const r = await act({ act: 'finish', id: a.inv });
  assert.deepEqual(r.view.missing.map((x) => x.plate).sort(), ['43', '5811']);
  assert.deepEqual(r.view.external.map((x) => `${x.plate}:${x.parking}`), ['276:Test Old Town']);
  rent('43', day(3), Date.now());
  run(`INSERT INTO wa_messages (id, source, ts, author, author_name, text, media_count, kind, status)
    VALUES ('loc1', 'live', ?, '66800000537', 'Nick', 'Deepal S07 #5811 is at Deepal service center until Monday', 0, 'other', 'ok')`, iso(Date.now() - HOUR));
  run('INSERT OR IGNORE INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, ?)', 'loc1', '5811', 'main');
  let seen = '';
  const got = await ai.inventoryCandidate(await cars(), Date.now() + HOUR, async (text) => { seen = text; return { items: [{ n: 1, where: 'service', place: 'Deepal service center', message: 1, confidence: 95 }] }; });
  assert.equal(got, null);
  assert.match(seen, /1\. Deepal S07 #5811/);
  const v = await view(a.inv);
  assert.deepEqual(v.missing.map((x) => `${x.plate}:${x.answer.a}:${x.answer.src}`).sort(), ['43:rented:report', '5811:other_service:report']);
  // Подпись — только дата, без служебных слов
  assert.match(v.missing.find((x) => x.plate === '43').answer.note, /^\d\d\.\d\d$/);
  assert.equal(v.openCount, 0);
});

test('дополнить завершённую можно в течение суток; забытая завершается сама, неполная — без вопросов в группу', async () => {
  const last = (await view()).id;
  let r = await act({ act: 'reopen', id: last });
  assert.equal(r.view.open, true);
  await assert.rejects(act({ act: 'reopen', id: first }), /too_late/);
  await act({ act: 'finish', id: last });
  const b = await upload(21, [read('1174', 'Honda ADV 350')]);
  await inv.tickInventory(Date.now() + 3 * HOUR);
  r = await view(b.inv);
  assert.deepEqual([r.open, r.partial, r.finishedBy], [false, true, null]);
  assert.equal(inv.lastFinished(), null);
  const h = (await call(inv.inventoryGet)).history;
  assert.deepEqual(h.map((x) => x.id), [b.inv, last, first]);
});

test('фото не ушли с телефона — причина в журнале сервера; лишнего туда не пишем; гостю нельзя', async () => {
  const lines = [];
  const warn = console.warn;
  console.warn = (x) => lines.push(String(x));
  try {
    await call(inv.inventoryTrouble, { body: { lost: 3, count: { read: 2, 'net<b>': 1 }, error: 'NotReadableError\n<script>', mb: 9 } });
  } finally { console.warn = warn; }
  assert.equal(lines.length, 1);
  assert.match(lines[0], /3 photos not uploaded from the phone \(read 2, net b 1\) — NotReadableError script, up to 9 MB/);
  assert.doesNotMatch(lines[0], /[<>\n]/);
  await assert.rejects(call(inv.inventoryTrouble, { body: {}, who: { email: 'g@test.dev', role: 'guest' } }), (e) => e.status === 403);
});

test('разовая правка: вопрос закрыт без напоминаний, сообщение удалено из группы; бот не подключён — пробует ещё', async () => {
  const { inventoryQuestion550 } = await import('../src/oneOffFixes.js');
  run("DELETE FROM analyst_questions WHERE key = 'inventory:1'");
  run("INSERT INTO analyst_questions (at, key, deal, fresh, question, state, asked_at, sent_id, data) VALUES (?, 'inventory:1', 'inventory', 0, 'Stock check', 'asked', ?, 'MSG1', '{}')", iso(Date.now()), iso(Date.now() - HOUR));
  const calls = [];
  await inventoryQuestion550({ wait: 1, remove: async (to, id) => { calls.push([to.endsWith('@g.us'), id]); if (calls.length < 3) throw new Error('not_connected'); } });
  assert.deepEqual(calls, [[true, 'MSG1'], [true, 'MSG1'], [true, 'MSG1']]);
  assert.equal(db.raw.prepare("SELECT state FROM analyst_questions WHERE key = 'inventory:1'").get().state, 'gone');
  await inventoryQuestion550({ remove: async () => calls.push('again') });
  assert.equal(calls.length, 3, 'второй раз не удаляет');
});

test('прошлые итоги — по новым правилам один раз: ремонт, обрезанный номер, срок аренды; ответы остаются', () => {
  const at = '2026-12-25T10:50:38.246Z';
  const old = { ok: [], external: [], moved: [], late: [], expected: 3, found: 1, partial: false,
    missing: [{ vehicleId: 1, plate: '1', status: 'service' }, { vehicleId: 2, plate: '2', status: 'free' }],
    rentHere: [{ vehicleId: 3, plate: '3', status: 'rent', until: '2026-12-21' }] };
  const id = Number(run('INSERT INTO inventories (at, by_name, last_at, finished_at, result, answers) VALUES (?, ?, ?, ?, ?, ?)', at, 'T', at, at, '{}', '{"2":{"a":"other_place"}}').lastInsertRowid);
  const photo = Number(run("INSERT INTO inventory_photos (inv_id, at, file, state, plates) VALUES (?, ?, 'x.jpg', 'done', ?)", id, at, JSON.stringify([read('8808', '', { legible: 'partly' }), read('9999', 'Honda Click 160')])).lastInsertRowid);
  const cap = (i, number) => ({ i, number, status: 'not_ours', why: null, candidates: [] });
  run('UPDATE inventories SET result = ? WHERE id = ?', JSON.stringify({ ...old, unsure: [], strangers: [{ photo, ...cap(0, '8808') }, { photo, ...cap(1, '9999') }], captions: { [photo]: [cap(0, '8808'), cap(1, '9999')] } }), id);
  assert.ok(inv.refreshOldResults() >= 1);
  assert.equal(inv.refreshOldResults(), 0);
  const r = JSON.parse(db.raw.prepare('SELECT result FROM inventories WHERE id = ?').get(id).result);
  assert.deepEqual([r.expected, r.repair.length, r.missing.length, r.rentHere[0].over], [2, 1, 1, true]);
  assert.deepEqual([r.strangers.map((x) => x.number), r.unsure.map((x) => `${x.why}:${x.number}`), r.captions[photo].map((x) => x.status)], [['9999'], ['cut:8808'], ['unsure', 'not_ours']]);
  assert.deepEqual(inv.openOf(id).map((x) => x.plate), ['3']);
});
