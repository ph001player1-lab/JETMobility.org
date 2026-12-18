// 📥 Перенос броней из Автопроката по скриншотам (решение владельца 17.12): скриншот «Редактор брони» →
// совпали госномер и даты → Аналитик сам ставит бронь портала без отчёта в группу и без новых денег;
// места выдачи нет — «❓ уточнить»; «Отменить» тихо снимает бронь; «Оплаты» — предоплата ищется в «Финансах»;
// те же даты у другой машины — «тот же клиент?». Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const wi = await import('../src/wsImport.js');
const an = await import('../src/analyst.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet, getPortalSnapshot } = await import('../src/fleet.js');
const { invalidateStatuses } = await import('../src/vehicleStatus.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { activeBookings } = await import('../src/opsRegistry.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const admin = { email: 'admin375@test.dev', name: 'Test Admin', role: 'admin' };
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const now = Date.now();
const FROM = iso(now + 20 * DAY);
const TO = iso(now + 54 * DAY);
const SOON = iso(now + DAY);
const SOON_TO = iso(now + 5 * DAY);
const at16 = (day) => `${day}T09:00:00.000Z`;
const fresh = () => { invalidateStatuses(); invalidateFleet(); };
db.setSetting('analyst.dry', '0');

saveVehicle({ plate: '7376', type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350' }, admin.email);
saveVehicle({ plate: '7377', type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350' }, admin.email);
saveVehicle({ plate: '5101', type: 'car', brand: 'MG', model: 'ZS', clientModel: 'MG ZS' }, admin.email);
saveVehicle({ plate: '5102', type: 'scooter', brand: 'Yamaha', model: 'NMAX', clientModel: 'Yamaha NMAX' }, admin.email);

const seg = (from, to) => ({ kind: 'reserve', from: at16(from), to: at16(to) });
const setWs = () => _setWsSnapshot({
  updatedAt: new Date().toISOString(), windowFrom: new Date(now - 30 * DAY).toISOString(), windowTo: new Date(now + 90 * DAY).toISOString(),
  cars: [
    { id: 'w1', plate: '7376', model: 'Honda ADV 350', status: 'free', segments: [seg(FROM, TO)] },
    { id: 'w2', plate: '7377', model: 'Honda ADV 350', status: 'free', segments: [seg(FROM, TO)] },
    { id: 'w3', plate: '5101', model: 'MG ZS', status: 'free', segments: [seg(SOON, SOON_TO)] },
    { id: 'w4', plate: '5102', model: 'Yamaha NMAX', status: 'free', segments: [seg(FROM, TO)] }
  ]
});
setWs();
fresh();

const SHOT = {
  screen: 'booking', clientName: 'Test Client', clientPhone: '+7 900 000 00 01', clientEmail: '', start: FROM, startTime: '16:00', end: TO, endTime: '16:00',
  days: 34, model: 'HONDA ADV 350', plate: '7376', tariff: '28+', perDay: 550, rent: 18700, total: 18700, deposit: 6000, depositCurrency: 'THB',
  extras: [], issuePlace: '', returnPlace: '', prepaid: 0, payments: [], note: '', unsure: []
};

let fileN = 0;
function addShot(by = admin, sig = null) {
  fs.mkdirSync(wi.DIR, { recursive: true });
  const file = `t-${++fileN}.jpg`;
  fs.writeFileSync(path.join(wi.DIR, file), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
  return Number(run("INSERT INTO ws_import_shots (file, state, by_email, by_name, sig, at) VALUES (?, 'reading', ?, ?, ?, ?)", file, by.email, by.name, sig, new Date().toISOString()).lastInsertRowid);
}
const reader = (data) => async () => ({ data, usd: 0 });
const wsRow = async (plate) => (await wi.wsOnlyList()).find((r) => r.plate === plate) || null;
const formOf = (opId) => JSON.parse(db.raw.prepare('SELECT form FROM op_drafts WHERE id = ?').get(opId).form);

test('форма из скриншота: офис, доставка, шлемы, кресло', () => {
  const bike = { id: 1, plate: '7376', type: 'scooter' };
  const plain = wi.formFromShot(SHOT, bike);
  assert.deepEqual(plain.ask, ['place', 'helmets']);
  assert.equal(plain.form.handover, 'pickup');
  assert.equal(plain.form.helmets, '0');
  assert.equal(plain.form.total, '18700');
  assert.equal(plain.form.perDay, '550');
  assert.equal(plain.form.deposit, '6000');
  assert.equal(plain.form.deliveryTime, '16:00');
  assert.match(plain.form.note, /тариф 28\+/);

  const helm = wi.formFromShot({ ...SHOT, extras: [{ name: 'Шлем', qty: 2, thb: 1000 }], issuePlace: 'Hotel Test, Rawai' }, bike);
  assert.deepEqual(helm.ask, []);
  assert.equal(helm.form.handover, 'delivery');
  assert.equal(helm.form.deliveryAddress, 'Hotel Test, Rawai');
  assert.equal(helm.form.helmets, '2');
  assert.equal(helm.form.helmetMode, '500');

  const office = wi.formFromShot({ ...SHOT, issuePlace: 'Офис' }, { id: 2, plate: '5101', type: 'car' });
  assert.deepEqual(office.ask, []);
  assert.equal(office.form.handover, 'pickup');
  assert.equal(office.form.helmets, undefined);

  const seat = wi.formFromShot({ ...SHOT, extras: [{ name: 'Детское кресло', qty: 1, thb: 300 }] }, { id: 2, plate: '5101', type: 'car' });
  assert.equal(seat.form.childSeat, '1');

  // Место нашлось в переписке — без «❓ уточнить», с цитатой
  const found = wi.formFromShot(SHOT, bike, { handover: 'delivery', address: 'Villa Test', time: '15:00', helmets: 1, source: 'chat', quote: 'deliver to Villa Test' });
  assert.deepEqual(found.ask, []);
  assert.equal(found.form.deliveryAddress, 'Villa Test');
  assert.equal(found.form.helmets, '1');
  assert.equal(found.placeFrom, 'chat');
});

test('совпадение с бронью Автопроката по госномеру и датам', async () => {
  const rows = await wi.wsOnlyList();
  assert.ok(rows.some((r) => r.plate === '7376' && r.from === FROM && r.to === TO));
  assert.ok(wi.matchRow(rows, SHOT));
  assert.equal(wi.matchRow(rows, { ...SHOT, end: iso(now + 50 * DAY) }), null);
  assert.equal(wi.matchRow(rows, { ...SHOT, plate: '9999' }), null);
});

test('Аналитик сам ставит бронь: без группы, без денег, «❓ уточнить», в «Сделал сам»; «Отменить» снимает тихо', async () => {
  // Отчёты в группу, пока бот WhatsApp не на связи, копятся в очереди — в неё ничего не должно попасть
  const { outboxSize } = await import('../src/waOutbox.js');
  const before = outboxSize();
  const sig = (await wsRow('7376')).sig;
  const id = addShot(admin, sig);
  const imp = await wi.readShot(id, reader(SHOT));
  assert.equal(imp.state, 'done', imp.why);
  assert.ok(imp.op_id);
  assert.ok(imp.action_id, 'запись Аналитика в «Сделал сам»');
  const form = formOf(imp.op_id);
  assert.deepEqual(form.wsImport.ask, ['place', 'helmets']);
  assert.equal(form.handover, 'pickup');
  assert.equal(form.prepay.imported, true);
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM cash_moves WHERE deleted_at IS NULL').get().n, 0, 'новых денег нет');
  assert.equal(outboxSize(), before, 'в группу ничего не ушло');
  const action = db.raw.prepare('SELECT * FROM analyst_actions WHERE id = ?').get(imp.action_id);
  assert.equal(action.kind, 'wsimport');
  assert.equal(action.rule, 'ws_import');
  fresh();
  assert.equal(await wsRow('7376'), null, 'предупреждение «только в Автопрокате» ушло');
  const b = activeBookings().find((x) => x.opId === imp.op_id);
  assert.ok(b);
  assert.deepEqual(b.ws.ask, ['place', 'helmets']);
  // Тот же клиент на 7377 и 5102 (те же даты) — вопрос
  const d = JSON.parse(db.raw.prepare('SELECT data FROM ws_imports WHERE id = ?').get(imp.id).data);
  assert.deepEqual(d.siblings.map((x) => x.plate).sort(), ['5102', '7377']);

  // «Отменить» в «Сделал сам» — бронь портала отменена тихо, перенос «отменён», предупреждение вернулось
  await an.undoAction(imp.action_id, admin);
  assert.equal(db.raw.prepare('SELECT state FROM op_drafts WHERE id = ?').get(imp.op_id).state, 'cancelled');
  assert.equal(db.raw.prepare('SELECT state FROM ws_imports WHERE id = ?').get(imp.id).state, 'undone');
  fresh();
  assert.ok(await wsRow('7376'));
});

test('без имени и телефона — «Проверить»; «Внести как на скриншоте» после правки нельзя без клиента', async () => {
  const id = addShot(admin);
  const imp = await wi.readShot(id, reader({ ...SHOT, clientName: '', clientPhone: '' }));
  assert.equal(imp.state, 'check');
  assert.equal(imp.why, 'no_client');
  await assert.rejects(() => wi.applyImport(imp.id, admin), /no_client/);
  assert.equal(wi.dropImport(imp.id, admin), true);
});

test('скриншот не из Автопроката и «Оплаты» без брони — ошибка у скриншота', async () => {
  const a = addShot(admin);
  await wi.readShot(a, reader({ ...SHOT, screen: 'other' }));
  assert.equal(db.raw.prepare('SELECT error FROM ws_import_shots WHERE id = ?').get(a).error, 'not_ws');
  const other = { email: 'manager375@test.dev', name: 'Test Manager', role: 'manager' };
  const b = addShot(other);
  await wi.readShot(b, reader({ ...SHOT, screen: 'payments', payments: [{ date: SOON, thb: 3000, method: 'cash', note: '' }] }));
  assert.equal(db.raw.prepare('SELECT error FROM ws_import_shots WHERE id = ?').get(b).error, 'pay_unmatched');
});

test('предоплата: нашли в «Финансах» — привязка; не нашли — вопрос «Внести»; «Да» по тем же датам переносит другие машины', async () => {
  run(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, plate, party, note) VALUES (?, 'in', 'income', 'rent', 4000, 'THB', 4000, 'transfer', '7376', 'Test Client', 'prepay')`,
    new Date(now - 3 * DAY).toISOString());
  const sig = (await wsRow('7376')).sig;
  const imp = await wi.readShot(addShot(admin, sig), reader(SHOT));
  assert.equal(imp.state, 'done', imp.why);
  // Вкладка «Оплаты» тем же сотрудником — к этому переносу
  await wi.readShot(addShot(admin, sig), reader({ ...SHOT, screen: 'payments', payments: [{ date: SOON, thb: 4000, method: 'transfer', note: '' }] }));
  let d = JSON.parse(db.raw.prepare('SELECT data FROM ws_imports WHERE id = ?').get(imp.id).data);
  assert.equal(d.prepaid.amount, 4000);
  assert.equal(d.prepaid.found?.src, 'portal');
  assert.equal(formOf(imp.op_id).wsImport.prepaid, 4000);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM cash_moves WHERE deleted_at IS NULL").get().n, 1, 'новых денег нет');

  // Другая сумма — в «Финансах» нет: вопрос Аналитика с «Внести»
  await wi.readShot(addShot(admin, sig), reader({ ...SHOT, screen: 'payments', payments: [{ date: SOON, thb: 2500, method: 'cash', note: '' }] }));
  d = JSON.parse(db.raw.prepare('SELECT data FROM ws_imports WHERE id = ?').get(imp.id).data);
  assert.equal(d.prepaid.found, null);
  const hyp = db.raw.prepare('SELECT * FROM analyst_hypotheses WHERE key = ?').get(`wsprepay:${imp.id}`);
  assert.ok(hyp, 'вопрос про предоплату');
  assert.equal(hyp.kind, 'cash');
  assert.equal(JSON.parse(hyp.data).amount, 2500);

  // «Тот же клиент?» — «Да»: 7377 и 5102 с тем же клиентом и ценой
  const r = await wi.answerSame(imp.id, true, admin);
  assert.equal(r.done, 2);
  fresh();
  assert.equal(await wsRow('7377'), null);
  const kids = db.raw.prepare('SELECT * FROM ws_imports WHERE parent_id = ?').all(imp.id);
  assert.equal(kids.length, 2);
  for (const k of kids) {
    assert.equal(k.state, 'done');
    const f = formOf(k.op_id);
    assert.equal(f.clientName, 'Test Client');
    assert.equal(f.total, '18700');
    assert.equal(f.wsImport.prepaid, 0);
  }
  await assert.rejects(() => wi.answerSame(imp.id, true, admin), /already_answered/);
});

test('«❓ уточнить» за 2 дня до выдачи — в «Мой день»; «✓ Уточнили» убирает', async () => {
  const sig = (await wsRow('5101')).sig;
  const imp = await wi.readShot(addShot(admin, sig), reader({ ...SHOT, plate: '5101', model: 'MG ZS', start: SOON, end: SOON_TO, days: 4, perDay: 1500, rent: 6000, total: 6000 }));
  assert.equal(imp.state, 'done', imp.why);
  const items = await wi.wsAskItems(Date.now());
  const it = items.find((x) => x.opId === imp.op_id);
  assert.ok(it);
  assert.deepEqual(it.ask, ['place']);
  const { clearWsAsk } = await import('../src/opsRegistry.js');
  assert.deepEqual(clearWsAsk(imp.op_id, 'place', admin), []);
  assert.equal((await wi.wsAskItems(Date.now())).some((x) => x.opId === imp.op_id), false);
});

test('права: владелец, админ, менеджер — да; механик — нет', () => {
  assert.equal(wi.mayImport({ email: 'a@test.dev', role: 'admin' }), true);
  assert.equal(wi.mayImport({ email: 'm@test.dev', role: 'manager' }), true);
  assert.equal(wi.mayImport({ email: 'x@test.dev', role: 'mechanic' }), false);
});

test('окно Автопроката — 180 дней вперёд (решение 18.12)', async () => {
  const sync = fs.readFileSync(new URL('../src/ws/sync.js', import.meta.url), 'utf8');
  assert.match(sync, /WINDOW_DAYS = 180/);
  const snap = await getPortalSnapshot();
  assert.ok(snap.cars.length >= 4);
});

// Хватает одного телефона; чего нет на скриншоте — сотрудник дописывает в карточке «❓ Проверить» (17.12)
saveVehicle({ plate: '8801', type: 'scooter', brand: 'Honda', model: 'PCX 160', clientModel: 'Honda PCX 160' }, admin.email);
saveVehicle({ plate: '8802', type: 'scooter', brand: 'Honda', model: 'Click 160', clientModel: 'Honda Click 160' }, admin.email);
saveVehicle({ plate: '8803', type: 'scooter', brand: 'Honda', model: 'Scoopy', clientModel: 'Honda Scoopy' }, admin.email);
saveVehicle({ plate: '8804', type: 'scooter', brand: 'Honda', model: 'Lead 125', clientModel: 'Honda Lead 125' }, admin.email);
const F2 = iso(now + 30 * DAY);
const T2 = iso(now + 37 * DAY);
const setWs2 = () => _setWsSnapshot({
  updatedAt: new Date().toISOString(), windowFrom: new Date(now - 30 * DAY).toISOString(), windowTo: new Date(now + 90 * DAY).toISOString(),
  cars: ['8801', '8802', '8804'].map((plate, i) => ({ id: `x${i}`, plate, model: 'Honda', status: 'free', segments: [seg(F2, T2)] }))
});
const SHOT2 = { ...SHOT, start: F2, end: T2, days: 7, perDay: 300, rent: 2100, total: 2100 };
const { getVehicle, vehicleByPlate } = await import('../src/fleetStore.js');

test('shotContact: номер в поле имени — это телефон; меньше 6 цифр — телефона нет', () => {
  assert.deepEqual(wi.shotContact({ clientName: '+66 81 000 0009', clientPhone: '' }), { name: '', phone: '+66 81 000 0009' });
  assert.deepEqual(wi.shotContact({ clientName: 'Test Client', clientPhone: '12-34' }), { name: 'Test Client', phone: '' });
  assert.deepEqual(wi.shotContact({ clientName: '', clientPhone: '+66 81 000 0008' }), { name: '', phone: '+66 81 000 0008' });
});

test('только телефон: Аналитик вносит сам, клиент по номеру, «❓ имя» в «уточнить»', async () => {
  setWs2();
  fresh();
  const sig = (await wsRow('8801')).sig;
  const imp = await wi.readShot(addShot(admin, sig), reader({ ...SHOT2, plate: '8801', model: 'HONDA PCX 160', clientName: '+66 81 000 0009', clientPhone: '' }));
  assert.equal(imp.state, 'done', imp.why);
  const form = formOf(imp.op_id);
  assert.equal(form.clientPhone, '+66 81 000 0009');
  assert.equal(form.wsImport.ask[0], 'name', 'имя уточнить у клиента');
  const d = JSON.parse(db.raw.prepare('SELECT data FROM ws_imports WHERE id = ?').get(imp.id).data);
  assert.equal(d.shot.clientName, '', 'в карточке переноса имя пустое, а не номер');
});

test('нет телефона — поле в карточке: «Внести бронь» с телефоном и именем', async () => {
  const sig = (await wsRow('8802')).sig;
  const imp = await wi.readShot(addShot(admin, sig), reader({ ...SHOT2, plate: '8802', model: 'HONDA CLICK 160', clientName: 'Test Walker', clientPhone: '' }));
  assert.deepEqual([imp.state, imp.why], ['check', 'no_client']);
  await assert.rejects(() => wi.applyImport(imp.id, admin, { fix: { phone: '', name: '' } }), /no_client/);
  const done = await wi.applyImport(imp.id, admin, { fix: { phone: '+66 81 000 0007', name: '' } });
  assert.equal(done.state, 'done');
  const form = formOf(done.op_id);
  assert.deepEqual([form.clientName, form.clientPhone], ['Test Walker', '+66 81 000 0007']);
  assert.ok(!form.wsImport.ask.includes('name'), 'имя есть на скриншоте — не уточнять');
});

test('нет машины с таким госномером — выбрать из парка; даты наоборот — ошибка', async () => {
  const imp = await wi.readShot(addShot(admin), reader({ ...SHOT2, plate: '9990', model: 'HONDA SCOOPY', clientPhone: '+66 81 000 0006' }));
  assert.deepEqual([imp.state, imp.why], ['check', 'no_car']);
  const car = vehicleByPlate('8803');
  await assert.rejects(() => wi.applyImport(imp.id, admin, { fix: { vehicleId: car.id, from: T2, to: F2 } }), /date_order/);
  const done = await wi.applyImport(imp.id, admin, { fix: { vehicleId: car.id } });
  assert.equal(done.state, 'done');
  assert.equal(done.plate, '8803', 'госномер переноса — выбранной машины');
  assert.equal(getVehicle(car.id).plate, '8803');
  assert.equal(formOf(done.op_id).vehicleId, car.id);
});

test('старый перенос «нет имени», а телефон есть — Аналитик вносит его при следующем открытии', async () => {
  const sig = (await wsRow('8804')).sig;
  const imp = await wi.readShot(addShot(admin, sig), reader({ ...SHOT2, plate: '8804', model: 'HONDA LEAD 125', clientName: '', clientPhone: '' }));
  assert.equal(imp.why, 'no_client');
  // Как было до 17.12: телефон прочитан, а перенос остановился без имени
  const d = JSON.parse(db.raw.prepare('SELECT data FROM ws_imports WHERE id = ?').get(imp.id).data);
  d.shot.clientPhone = '+66 81 000 0005';
  run('UPDATE ws_imports SET data = ? WHERE id = ?', JSON.stringify(d), imp.id);
  assert.equal(await wi.recheckNoClient(), 1);
  const after = db.raw.prepare('SELECT * FROM ws_imports WHERE id = ?').get(imp.id);
  assert.equal(after.state, 'done');
  assert.ok(after.action_id, 'в «Сделал сам» Аналитика');
});
