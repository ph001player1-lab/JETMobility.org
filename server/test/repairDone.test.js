// Ремонт закончен — Аналитик снимает его сам (решение владельца 22.12): машину выдали клиенту и получили деньги,
// в группе написали «repaired / ready / back in office», механик закрыл заявку, а отметка «в ремонте» осталась —
// вопрос ему в группе. Аренда от этого не закрывается, «Отменить» возвращает ремонт. Данные выдуманные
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
    const id = `wr${++wid}`;
    if (rq.url === '/send' || rq.url === '/event') sent.push({ url: rq.url, ...JSON.parse(raw || '{}'), id });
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
const { serviceDoneOf, serviceDoneFor } = await import('../src/journal/parse.js');
const an = await import('../src/analyst.js');
const aq = await import('../src/analystQuestions.js');
const st = await import('../src/analystStatus.js');
const { saveVehicle, getVehicle, setRepair } = await import('../src/fleetStore.js');
const { invalidateFleet, getPortalSnapshot } = await import('../src/fleet.js');
const { invalidateStatuses, addStatusEvent, statusHistories } = await import('../src/vehicleStatus.js');
const { invalidateDeals, rentsSince } = await import('../src/deals.js');
const { addCashMove } = await import('../src/cashMoves.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { todayIso } = await import('../src/dates.js');
const { syncJobs } = await import('../src/serviceJobs.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));
db.setSetting('analyst.dry', '0');
_setWsSnapshot(null);

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const dayIso = (offset) => todayIso(new Date(now + offset * DAY));
const dm = (offset) => { const d = dayIso(offset); return `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(2, 4)}`; };
const admin = { email: 'admin466@test.dev', name: 'Test Admin', role: 'admin' };
const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const get = (sql, ...args) => db.raw.prepare(sql).get(...args);
const fresh = () => { invalidateStatuses(); invalidateFleet(); invalidateDeals(); };
const reset = () => { for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_questions']) run(`DELETE FROM ${t}`); };

let n = 0;
const say = (text, ms, mediaCount = 0) => {
  const id = `T466_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000031', authorName: 'Test Mechanic', text, mediaCount });
  return id;
};
const rented = (plate, ms, { from = 0, to = 7, price = '7000 thb', deposit = '5000 thb', client = 'Test Client +66 81 555 0101' } = {}) =>
  say(`Rented\n\nHaval Jolion #${plate}\n\nDate: ${dm(from)}\nReturn: ${dm(to)}\nDay: ${to - from}\n${client ? `Contact: ${client}\n` : ''}Price: ${price}\nDeposit received: ${deposit}`, ms);
const inRepair = (plate, startMs, until = dayIso(-1)) => {
  const v = saveVehicle({ plate, type: 'car', brand: 'Haval', model: 'Jolion', clientModel: 'Haval Jolion' }, admin.email);
  setRepair(v.id, 'in_repair', admin.email, until, iso(startMs));
  return v;
};
const job = (v, stageAt, by = 'Test Mechanic', email = 'mech466@test.dev') => {
  const id = Number(run(`INSERT INTO service_jobs (kind, vehicle_id, plate, title, stage, stage_at, stage_by, priority, created_at, updated_at)
    VALUES ('repair', ?, ?, 'Repair', 'done', ?, ?, 'normal', ?, ?)`, v.id, v.plate, iso(stageAt), by, iso(stageAt - DAY), iso(stageAt)).lastInsertRowid);
  if (by) run("INSERT INTO service_job_notes (job_id, at, by_email, by_name, kind) VALUES (?, ?, ?, ?, 'stage_done')", id, iso(stageAt), email, by);
  return id;
};
const scan = async () => { fresh(); await an.scanAnalyst(now); fresh(); };
const act = (rule) => { const a = get('SELECT * FROM analyst_actions WHERE rule = ? ORDER BY id DESC LIMIT 1', rule); return a ? { ...a, data: JSON.parse(a.data) } : null; };
const rentOf = (plate) => { fresh(); return statusHistories().get(plate)?.rent || null; };

test('«repaired / ready / back in the office» — ремонт закончен; вопрос, «будет», «с поломкой», «отдать в ремонт» — нет', () => {
  for (const s of ['HAVAL #1891 The damaged parts have been repaired.', 'HAVAL #1891 is back in the office.', 'Honda 7387 repaired', '1891 ready', '#1891 is ready ✅',
    'Ready: Haval #1891', '#1891 has been fixed, tested ok', 'The bike was repaired and back at the office']) assert.equal(serviceDoneOf(s), true, s);
  for (const s of ['1891 ready in 3 days', 'Is 1891 repaired?', 'must be repaired #1891', '1891 to be repaired tomorrow', '#1891 back in the office with damaged bumper',
    'back in the garage #1891', '#1891 will be back in the office tomorrow', '1891 not ready', 'send it to get repaired', 'Please get it fixed', '#1891 cannot be fixed',
    '#1891 needs to be fixed', 'Client #1891 is back in the office?']) assert.equal(serviceDoneOf(s), false, s);
  // Едет в офис, приехала с поломкой или на ремонт, готово не всё, спрашивают или просят — не «закончен»
  for (const s of ['#1891 on the way back to office', '1891 going back to office', '#1891 bring back to office', '#1891 back in office for repair', '#1891 back in office, take to garage',
    '#1891 back in office, brakes are bad', '#1891 is back in office, engine noise', '#1891 is back at office. Mirror is cracked', '#1891 returned, back in office. Flat battery',
    '#1891 back at the office. Please check the engine', 'Client is back in office with #1891', '#1891 almost repaired', '#1891 half repaired', '#1891 partially repaired', '#1891 cant be repaired',
    '#1891 repair 50% done', '#1891 almost done repair', '#1891 next week repaired', 'who repaired #1891', 'Prepare 1891 ready', '1891 bumper repaired, engine in progress',
    '#1891 has been repaired but same noise', '#1891 has been repaired before, same problem again', 'Price 1500\nready']) assert.equal(serviceDoneOf(s), false, s);
  for (const s of ['#1891 ready for rent again', '#1891 back from garage', '#1891 oil changed, back in base', '#1891\nready', 'Repaired today: #1891', '#1891 готова к аренде']) assert.equal(serviceDoneOf(s), true, s);
  // Несколько машин в одном сообщении — каждая по своей строке
  assert.equal(serviceDoneFor('#1891 repaired\n#7387 in garage', '1891'), true);
  assert.equal(serviceDoneFor('#1891 repaired\n#7387 in garage', '7387'), false);
  assert.equal(serviceDoneFor('#1891, #7387 repaired', '7387'), true);
  for (const [text, plate, want] of [
    // Заголовок без номера — ко всем номерам под ним, но сказанное о машине важнее
    ['Ready for rent:\n#1891 Haval\n#7387 Honda', '1891', true], ['Ready for rent:\n#1891 Haval\n#7387 Honda', '7387', true], ['Repaired today:\n#1891\n#7387', '1891', true],
    ['Repair finished\nHaval #1891\nHonda #7387', '7387', true], ['Repaired today:\n#1891\n#7387 in garage', '7387', false], ['Not ready:\n#1891\n#7387', '1891', false],
    ['#1891 and #7387\nboth repaired', '1891', true], ['#1891\n#7387\nboth repaired', '1891', true],
    // В одной строке через запятую
    ['#7387 in garage, 1891 repaired', '7387', false], ['#7387 in garage, 1891 repaired', '1891', true], ['#1891, #7387 to garage', '1891', false],
    ['#1891 repaired, cost 7,000 thb, #7387 repaired', '7387', true],
    // Номер из трёх цифр без «#» — номер, объём двигателя — нет
    ['Forza 891 repaired\nHaval #7387 in garage', '7387', false], ['Forza 891 repaired\nHaval #7387 in garage', '891', true],
    ['Forza 350 #7387 repaired\nHaval #1891 waiting parts', '7387', true], ['Forza 350 #7387 repaired\nHaval #1891 waiting parts', '1891', false],
    ['#1891\nClient took #7387\nrepaired', '1891', false]
  ]) assert.equal(serviceDoneFor(text, plate), want, `${plate}: ${text}`);
});

test('выдали клиенту и получили деньги — ремонт снят сам днём сообщения группы, аренда идёт дальше; «Отменить» возвращает', async () => {
  reset();
  const v = inRepair('4661', now - 23 * DAY);
  const doneAt = now - 13 * DAY;
  say('HAVAL #4661 The damaged parts have been repaired.', doneAt);
  say('HAVAL #4661 is back in the office.', doneAt + 10 * 60e3);
  rented('4661', now - 5 * HOUR);
  await scan();
  const a = act('rent_ends_repair');
  assert.ok(a, 'сделал сам, не спросил');
  assert.equal(a.state, 'applied');
  assert.equal(a.data.endSrc, 'group');
  assert.equal(a.data.freeAt, iso(doneAt), 'ремонт закончился днём сообщения');
  assert.equal(a.data.rent.paid, 7000, 'оплата аренды — без залога');
  assert.equal(getVehicle(v.id).repair, 'ok');
  assert.ok(rentOf('4661'), 'аренда клиента не закрылась');
  assert.equal(get("SELECT COUNT(*) n FROM analyst_hypotheses WHERE target = 'car:4661' AND state = 'open'").n, 0, 'вопросов нет');
  const car = (await getPortalSnapshot()).cars.find((c) => c.plate === '4661');
  assert.equal(car.portalStatus, 'rent');
  assert.equal(car.repair || null, null);
  assert.equal((car.conflicts || []).length, 0, 'ремонт больше не задевает аренду');
  an.undoAction(a.id, admin);
  assert.equal(getVehicle(v.id).repair, 'in_repair');
  assert.ok(rentOf('4661'), 'и после отмены аренда на месте');
  await scan();
  assert.equal(getVehicle(v.id).repair, 'in_repair', 'отменённое снова не делает');
  setRepair(v.id, 'ok', admin.email);
});

test('сообщения нет — днём, когда механик закрыл заявку; нет и её — днём перед выдачей', async () => {
  reset();
  const a1 = inRepair('4662', now - 10 * DAY);
  const jobId = job(a1, now - 6 * DAY);
  rented('4662', now - 4 * HOUR);
  const a2 = inRepair('4663', now - 10 * DAY);
  rented('4663', now - 4 * HOUR);
  // Заявка закрылась сама (без имени) — не подсказка, когда кончился ремонт
  job(a2, now - 3 * DAY, null);
  await scan();
  const rows = db.raw.prepare("SELECT data FROM analyst_actions WHERE rule = 'rent_ends_repair' AND state = 'applied'").all().map((r) => JSON.parse(r.data));
  const byPlate = Object.fromEntries(rows.map((d) => [d.plate, d]));
  assert.equal(byPlate[4662].endSrc, 'job');
  assert.equal(byPlate[4662].jobId, jobId);
  assert.equal(byPlate[4662].freeAt, iso(now - 6 * DAY));
  assert.equal(byPlate[4663].endSrc, 'issue');
  assert.equal(byPlate[4663].freeAt, iso(rentOf('4663').start - DAY));
  assert.equal(getVehicle(a1.id).repair, 'ok');
  assert.equal(getVehicle(a2.id).repair, 'ok');
});

test('без денег, без клиента, только залог или ремонт продлили после выдачи — сам не закрывает', async () => {
  reset();
  const noMoney = inRepair('4664', now - 9 * DAY);
  rented('4664', now - 4 * HOUR, { price: '0 thb', deposit: '0' });
  const noClient = inRepair('4665', now - 9 * DAY);
  rented('4665', now - 4 * HOUR, { client: '' });
  const again = inRepair('4666', now - 9 * DAY);
  rented('4666', now - 4 * HOUR);
  setRepair(again.id, 'in_repair', admin.email, dayIso(5), iso(now - HOUR));
  const portal = inRepair('4667', now - 9 * DAY);
  addStatusEvent(portal, { kind: 'rent', to: dayIso(5), clientName: 'Test Client', clientPhone: '+66 81 555 0199' }, admin, now - 4 * HOUR);
  addCashMove({ dir: 'in', kind: 'deposit', category: 'deposit', amount: 5000, currency: 'THB', method: 'cash', plate: '4667', vehicleId: portal.id }, admin, iso(now - 4 * HOUR));
  await scan();
  assert.equal(act('rent_ends_repair'), null);
  for (const v of [noMoney, noClient, again, portal]) assert.equal(getVehicle(v.id).repair, 'in_repair', v.plate);
  assert.equal(rentsSince(portal.id, now - 9 * DAY, now)[0].paid, 0, 'залог — не оплата аренды');
  // Пришла оплата аренды в портале — ремонт закрывается
  addCashMove({ dir: 'in', kind: 'income', category: 'rent', amount: 9000, currency: 'THB', method: 'cash', plate: '4667', vehicleId: portal.id }, admin, iso(now - 3 * HOUR));
  await scan();
  assert.equal(act('rent_ends_repair')?.data.plate, '4667');
  assert.equal(getVehicle(portal.id).repair, 'ok');
  assert.ok(rentOf('4667'));
  for (const v of [noMoney, noClient, again]) setRepair(v.id, 'ok', admin.email);
});

test('ответ «ready» после выдачи: ремонт снят, аренда не закрывается; сломалась во время аренды — тоже', () => {
  const before = inRepair('4668', now - 9 * DAY);
  rented('4668', now - 6 * HOUR);
  fresh();
  const by = { email: 'ai:analyst', name: 'Аналитик' };
  const res = st.applyStatusOption({ act: 'end_service' }, { car: null, d: { vehicleId: before.id, msgAt: iso(now - HOUR) }, by, note: 'test' });
  assert.ok(Date.parse(res.freeAt) < now - 6 * HOUR, 'конец ремонта — до выдачи');
  assert.ok(rentOf('4668'));
  assert.equal(getVehicle(before.id).repair, 'ok');
  // Сломалась у клиента: аренда началась раньше ремонта
  const v = saveVehicle({ plate: '4669', type: 'car', brand: 'Haval', model: 'Jolion', clientModel: 'Haval Jolion' }, admin.email);
  rented('4669', now - 5 * DAY, { from: -5, to: 5 });
  setRepair(v.id, 'in_repair', admin.email, dayIso(2), iso(now - 2 * DAY));
  fresh();
  const r2 = st.applyStatusOption({ act: 'end_service' }, { car: null, d: { vehicleId: v.id, msgAt: iso(now - HOUR) }, by, note: 'test' });
  assert.equal(r2.eventId, null, '«свободна» не ставим');
  assert.equal(getVehicle(v.id).repair, 'ok');
  assert.ok(rentOf('4669'), 'аренда идёт дальше');
});

test('«back in the office» в группе — снимает ремонт сам; вопрос «какая запись верна» по этому сообщению закрывается', async () => {
  reset();
  const v = inRepair('4671', now - 6 * DAY, dayIso(3));
  const id = say('HAVAL #4671 is back in the office.', now - 2 * HOUR);
  const h = Number(run(`INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence, state) VALUES (?, ?, 'obs_fix', 'obs', ?, ?, 75, 'open')`,
    iso(now), `obs:${id}`, `msg:${id}`, JSON.stringify({ messageId: id, plate: '4671', text: 'HAVAL #4671 is back in the office.', record: { kind: 'note', main: [] },
      fix: { kind: 'note', main: ['4671'] }, diff: ['plate'] })).lastInsertRowid);
  await scan();
  assert.equal(act('group_service_done')?.data.msgId, id);
  assert.equal(getVehicle(v.id).repair, 'ok');
  assert.notEqual(get('SELECT state FROM analyst_hypotheses WHERE id = ?', h).state, 'open');
});

test('заявка на ремонт закрыта, а машина «в ремонте»: на следующий день в 12:00 — вопрос механику с @, «yes» снимает днём закрытия', async () => {
  reset();
  (await import('../src/access.js')).saveStaff({ name: 'Test Mechanic', email: 'mech466@test.dev', roleId: 'service', whatsapp: '66800000031' }, admin.email, { isAdminEmail: () => false });
  const NOON = Date.parse(`${todayIso()}T12:30:00+07:00`);
  const doneAt = NOON - DAY - HOUR;
  const v = inRepair('4672', NOON - 8 * DAY, dayIso(6));
  const jobId = job(v, doneAt);
  fresh();
  await aq.scanQuestions(Date.parse(`${todayIso()}T11:00:00+07:00`));
  assert.equal(get("SELECT COUNT(*) n FROM analyst_questions WHERE key LIKE 'repair_ready:%'").n, 0, 'до 12:00 не спрашиваем');
  sent.length = 0;
  db.setSetting('analyst.q_last', '');
  await aq.scanQuestions(NOON);
  const row = get("SELECT * FROM analyst_questions WHERE key = ?", `repair_ready:4672:${jobId}`);
  assert.equal(row.state, 'asked');
  const msg = sent.find((s) => /4672/.test(String(s.text)));
  assert.match(msg.text, /@66800000031/);
  assert.match(msg.text, new RegExp(`S-${jobId}`));
  assert.deepEqual(aq.ruleAnswer('repair_ready', 'yes', now), { action: 'done', date: null });
  assert.equal(aq.ruleAnswer('repair_ready', 'yes but not today', now), null);
  journal.storeMessage({ id: 'T466_ans', source: 'live', ts: iso(NOON + 60e3), author: '66800000031', authorName: 'Test Mechanic', text: 'yes', mediaCount: 0, quotedId: row.sent_id });
  fresh();
  await aq.scanQuestions(NOON + 120e3);
  assert.equal(get('SELECT state FROM analyst_questions WHERE id = ?', row.id).state, 'answered');
  assert.equal(getVehicle(v.id).repair, 'ok');
  const log = get("SELECT at FROM fleet_log WHERE plate = '4672' ORDER BY id DESC LIMIT 1");
  assert.equal(log.at, iso(doneAt), 'ремонт закончился днём закрытия заявки');
});

/** Аренда клиента через портал: событие и, если надо, оплата аренды */
const TEST_CLIENT = { clientName: 'Test Client', clientPhone: '+66 81 555 0199' };
const portalRent = (v, ms, to, extra = {}) => addStatusEvent(v, { kind: 'rent', to: dayIso(to), ...TEST_CLIENT, ...extra }, admin, ms);
const paid = (v, ms) => addCashMove({ dir: 'in', kind: 'income', category: 'rent', amount: 9000, currency: 'THB', method: 'cash', plate: v.plate, vehicleId: v.id }, admin, iso(ms));
const carOf = (plate) => saveVehicle({ plate, type: 'car', brand: 'Haval', model: 'Jolion', clientModel: 'Haval Jolion' }, admin.email);
const rentsOf = (plate) => { fresh(); const h = statusHistories().get(plate); return [...h.rents.map((r) => [iso(r.start), iso(r.end), r.closedBy?.kind]), ...(h.rent ? [[iso(h.rent.start), null, null]] : [])]; };

test('продление в портале — не новая выдача: сломалась у клиента, аренду продлили — ремонт остаётся, аренда цела', async () => {
  reset();
  const v = carOf('4673');
  portalRent(v, now - 10 * DAY, 1);
  paid(v, now - 10 * DAY);
  setRepair(v.id, 'in_repair', admin.email, dayIso(3), iso(now - 4 * DAY));
  portalRent(v, now - 3 * HOUR, 6, { note: 'Extension · test' });
  const before = rentsOf('4673');
  assert.equal(before.length, 2, 'в хронологии — две записи');
  assert.equal(rentsSince(v.id, now - 4 * DAY, now).length, 0, 'после начала ремонта машину не выдавали');
  await scan();
  assert.equal(act('rent_ends_repair'), null);
  assert.equal(getVehicle(v.id).repair, 'in_repair');
  assert.deepEqual(rentsOf('4673'), before);
  // «repaired» в группе — отметку снимает, аренду клиента не режет
  say('HAVAL #4673 repaired', now - HOUR);
  await scan();
  assert.equal(act('group_service_done')?.data.plate, '4673');
  assert.equal(getVehicle(v.id).repair, 'ok');
  assert.deepEqual(rentsOf('4673'), before);
});

test('выдали после ремонта и продлили в портале — ремонт кончился до выдачи, а не до продления', async () => {
  reset();
  const v = inRepair('4674', now - 12 * DAY);
  portalRent(v, now - 5 * DAY, 1);
  paid(v, now - 5 * DAY);
  portalRent(v, now - 2 * HOUR, 8, { note: 'Extension · test' });
  const before = rentsOf('4674');
  await scan();
  const a = act('rent_ends_repair');
  assert.equal(a?.data.plate, '4674');
  assert.equal(a.data.freeAt, iso(now - 6 * DAY));
  assert.deepEqual(rentsOf('4674'), before);
});

test('ремонт кончился внутри аренды, которую уже вернули, — срок этой аренды не укорачивается', () => {
  const v = carOf('4675');
  portalRent(v, now - 10 * DAY, -1);
  setRepair(v.id, 'in_repair', admin.email, dayIso(3), iso(now - 6 * DAY));
  addStatusEvent(v, { kind: 'free', note: 'returned' }, admin, now - 5 * HOUR);
  const before = rentsOf('4675');
  const res = st.applyStatusOption({ act: 'end_service' }, { car: null, d: { vehicleId: v.id, msgAt: iso(now - 3 * DAY) }, by: { email: 'ai:analyst', name: 'Аналитик' }, note: 'test' });
  assert.equal(res.eventId, null);
  assert.equal(getVehicle(v.id).repair, 'ok');
  assert.deepEqual(rentsOf('4675'), before);
});

test('после выдачи написали «Service» в группе или ответили «until» — ремонт идёт, сам не закрывает', async () => {
  reset();
  const v = inRepair('4676', now - 9 * DAY, dayIso(1));
  portalRent(v, now - 6 * HOUR, 5);
  say(`Service\n\nHaval Jolion #4676\n\nDate: ${dm(0)}\nUntil: ${dm(5)}\nProblem: engine noise, still in repair`, now - 4 * HOUR);
  paid(v, now - 3 * HOUR);
  // Ответ человека на вопрос «готова?» записывает сам Аналитик — только новое «до»
  const w = inRepair('4677', now - 9 * DAY, dayIso(-2));
  portalRent(w, now - 6 * HOUR, 5);
  setRepair(w.id, 'in_repair', 'ai:analyst', dayIso(5), iso(now - 2 * HOUR));
  paid(w, now - HOUR);
  await scan();
  assert.equal(act('rent_ends_repair'), null);
  assert.equal(getVehicle(v.id).repair, 'in_repair');
  assert.equal(getVehicle(w.id).repair, 'in_repair');
  for (const x of [v, w]) setRepair(x.id, 'ok', admin.email);
});

test('«Отменить» помнит: машину вернули — старое сообщение ремонт снова не снимает; новое — снимает', async () => {
  reset();
  const v = inRepair('4678', now - 23 * DAY);
  say('HAVAL #4678 The damaged parts have been repaired.', now - 13 * DAY);
  rented('4678', now - 5 * HOUR);
  await scan();
  an.undoAction(act('rent_ends_repair').id, admin);
  addStatusEvent(v, { kind: 'free', note: 'returned' }, admin, now - HOUR);
  await scan();
  assert.equal(getVehicle(v.id).repair, 'in_repair');
  assert.equal(act('group_service_done'), null);
  run("UPDATE analyst_actions SET undone_at = ? WHERE rule = 'rent_ends_repair'", iso(now - 40 * 60e3));
  say('HAVAL #4678 repaired', now - 20 * 60e3);
  await scan();
  assert.equal(act('group_service_done')?.data.plate, '4678');
  assert.equal(getVehicle(v.id).repair, 'ok');
});

test('прежняя выдача не мешает: вернули, «repaired» написали позже — ремонт снят временем сообщения', async () => {
  reset();
  const v = inRepair('4679', now - 23 * DAY, dayIso(3));
  portalRent(v, now - 15 * DAY, -13);
  addStatusEvent(v, { kind: 'free', note: 'returned' }, admin, now - 13 * DAY);
  say('HAVAL #4679 has been repaired.', now - 2 * HOUR);
  await scan();
  assert.equal(act('group_service_done')?.data.freeAt, iso(now - 2 * HOUR));
  assert.equal(getVehicle(v.id).repair, 'ok');
});

test('«Отменить»: заявка, закрытая вместе с ремонтом, снова в работе у того же механика — пустая новая не появляется', async () => {
  reset();
  run('DELETE FROM service_jobs');
  // Отмены из прошлых тестов снизили точность правила — с такой Аналитик спрашивает, а не делает сам
  run('DELETE FROM analyst_rules');
  const v = inRepair('4680', now - 9 * DAY);
  const id = Number(run(`INSERT INTO service_jobs (kind, vehicle_id, plate, title, stage, stage_at, assignee_email, assignee_name, priority, created_at, updated_at)
    VALUES ('repair', ?, ?, 'Gearbox', 'work', ?, 'mech466@test.dev', 'Test Mechanic', 'high', ?, ?)`, v.id, v.plate, iso(now - 8 * DAY), iso(now - 9 * DAY), iso(now - 8 * DAY)).lastInsertRowid);
  rented('4680', now - 5 * HOUR);
  await scan();
  const jobs = () => db.raw.prepare("SELECT id, title, stage, assignee_email FROM service_jobs WHERE vehicle_id = ? AND kind = 'repair'").all(v.id).map((r) => ({ ...r }));
  syncJobs((await getPortalSnapshot()).cars);
  assert.equal(jobs()[0].stage, 'done');
  an.undoAction(act('rent_ends_repair').id, admin);
  fresh();
  syncJobs((await getPortalSnapshot()).cars);
  assert.deepEqual(jobs(), [{ id, title: 'Gearbox', stage: 'work', assignee_email: 'mech466@test.dev' }]);
});
