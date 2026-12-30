// «✖ Отменить бронь» с причиной: бронь из отчёта группы остаётся в истории («отменена»), машину не занимает;
// «Клиент пропал» — заметка в CRM и метка «⚠ Только по предоплате»: такому клиенту бронь только с предоплатой.
// Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const { invalidateStatuses, statusHistories, cancelledBookings } = await import('../src/vehicleStatus.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { dealById, dealsOfVehicle, invalidateDeals } = await import('../src/deals.js');
const { cancelBooking, parseReason, reasonText } = await import('../src/bookingCancel.js');
const crm = await import('../src/crm.js');
const { prepayPlan, prepayCheck } = await import('../src/prepay.js');
const { bangkokDay } = await import('../src/util.js');

const manager = { email: 'manager@test', name: 'Manager', role: 'manager' };
const DAY = 86400000;
const today = bangkokDay(Date.now());
const dayAt = (offset, hm = '12:00') => Date.parse(`${today}T${hm}:00+07:00`) + offset * DAY;
const dayIso = (offset) => bangkokDay(dayAt(offset));
const run = (sql, ...args) => db.raw.prepare(sql).run(...args);

const unit = (plate) => ({ ...saveVehicle({ plate, type: 'car', brand: 'Test', model: `Car ${plate}`, clientModel: `Test ${plate}` }, 'admin@test'), status: 'Free' });
const cards = (u) => { invalidateStatuses(); invalidateDeals(); invalidateFleet(); return dealsOfVehicle(u.id, { now: Date.now() }); };
const cardOf = (u, kind) => cards(u).cards.find((c) => c.kind === kind);
const groupBooking = (id, plate, from, to, contact) => {
  const data = JSON.stringify({ fields: { from, to, contact } });
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'x@c.us', 'Tester', 'Booking', 'booking', 'parsed', ?)",
    id, new Date(dayAt(-3)).toISOString(), data);
  run("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, 'main')", id, plate);
};

test('причина: «Другое» без комментария — нельзя; текст причины на двух языках', () => {
  assert.throws(() => parseReason('other', ''), /comment_required/);
  assert.throws(() => parseReason('nope', 'x'), /reason_required/);
  assert.deepEqual(parseReason('gone', ''), { code: 'gone', comment: null });
  assert.equal(reasonText('gone', 'не отвечает 3 дня'), 'Клиент пропал (не вышел на связь) — не отвечает 3 дня');
  assert.equal(reasonText('refused', '', 'en'), 'Client refused');
});

test('бронь из группы: «Клиент пропал» — бронь отменена (в истории), машина свободна, клиенту метка и заметка', async () => {
  const u = unit('7501');
  groupBooking('test-booking-7501', '7501', dayIso(-2), dayIso(20), 'Test Silent +66 81 000 7501');
  const b = cardOf(u, 'booking');
  assert.ok(b, 'бронь видна');
  assert.equal(b.state, 'waiting', 'ждём клиента — бронь началась');
  assert.equal(statusHistories().get('7501').bookings.length, 1, 'машина занята бронью');

  const r = await cancelBooking(b.id, 'gone', '', manager);
  assert.match(r.no, /^Б-\d{4}$/);
  assert.ok(r.client?.crmId, 'клиент заведён в CRM');

  const after = cardOf(u, 'booking');
  assert.equal(after.state, 'cancelled', 'бронь осталась в истории — «отменена»');
  assert.equal(statusHistories().get('7501').bookings.length, 0, 'машину больше не занимает');
  assert.ok(cancelledBookings().has('group:test-booking-7501:7501'));

  // Повторно отменить нельзя
  await assert.rejects(() => cancelBooking(b.id, 'gone', '', manager), /already_cancelled/);

  // CRM: метка, заметка «🙈 Пропал», список пропаданий
  const id = r.client.crmId;
  assert.ok(crm.tagsOf(id).includes('prepay_only'), 'метка «Только по предоплате»');
  const gone = crm.goneOf(id);
  assert.equal(gone.length, 1);
  assert.equal(gone[0].card, r.no);
  const note = db.raw.prepare("SELECT text FROM crm_notes WHERE client_id = ? AND kind = 'gone'").get(id);
  assert.match(note.text, /^🙈 Пропал: бронь Б-\d{4}, Test 7501 7501, .*предоплаты не было\. Отметил: Manager$/);
  // По телефону клиент находится — для заявки, переписки, бота
  const hit = crm.prepayOnlyView('+66810007501');
  assert.equal(hit.times, 1);
  assert.equal(hit.last.card, r.no);
});

test('клиент «Только по предоплате»: предоплата нужна даже на короткую аренду, 0 — «ниже правил»', () => {
  const plan = prepayPlan({ from: dayIso(1), to: dayIso(2), total: 3000, level: 'regular', prepayOnly: true });
  assert.equal(plan.required, true);
  assert.equal(plan.prepayOnly, true);
  assert.ok(plan.standard > 0);
  const check = prepayCheck(plan, 0);
  assert.equal(check.under, true, 'без предоплаты — только владелец или админ');
  assert.equal(prepayCheck(plan, plan.standard).below, false);
  // Обычный клиент на 2 дня — без предоплаты
  assert.equal(prepayPlan({ from: dayIso(1), to: dayIso(2), total: 3000, level: 'regular' }).required, false);
});

test('«Клиент отказался»: бронь отменена, клиенту метки нет', async () => {
  const u = unit('7502');
  groupBooking('test-booking-7502', '7502', dayIso(5), dayIso(8), 'Test Refused +66 81 000 7502');
  const b = cardOf(u, 'booking');
  assert.equal(b.state, 'planned');
  const r = await cancelBooking(b.id, 'refused', 'передумал', manager);
  assert.equal(r.client, null);
  assert.equal(cardOf(u, 'booking').state, 'cancelled');
  assert.equal(crm.prepayOnlyView('+66810007502'), null);
});

test('новая бронь на те же даты после отмены — отдельная бронь, машина снова занята', async () => {
  const u = unit('7503');
  groupBooking('test-booking-7503a', '7503', dayIso(4), dayIso(6), 'Test Again +66 81 000 7503');
  const b = cardOf(u, 'booking');
  await cancelBooking(b.id, 'ours', '', manager);
  groupBooking('test-booking-7503b', '7503', dayIso(4), dayIso(6), 'Test Again +66 81 000 7503');
  const all = cards(u).cards.filter((c) => c.kind === 'booking');
  assert.equal(all.length, 2, 'отменённая и новая');
  assert.deepEqual(all.map((c) => c.state).sort(), ['cancelled', 'planned']);
  assert.equal(statusHistories().get('7503').bookings.length, 1);
});

test('бронь из портала, которую внёс другой сотрудник: менеджер отменяет, пока её не выдали; агент, гость и бухгалтер — нет', async () => {
  const { addStatusEvent } = await import('../src/vehicleStatus.js');
  const { opsRights, cancelOperation } = await import('../src/opsRegistry.js');
  const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
  const u = unit('7504');
  // Внёс админ три дня назад: «свои первые сутки» здесь ни при чём
  addStatusEvent(u, { kind: 'reserve', from: dayIso(0), to: dayIso(4), clientName: 'Test Portal', clientPhone: '+66 80 000 7504' }, boss, Date.now() - 3 * DAY);
  const ref = (u2, kind) => { const p = dealById(cardOf(u2, kind).id).parts[0]; assert.equal(p.src, 'portal'); return p.ref; };
  const id = `ev${ref(u, 'booking')}`;
  assert.equal(opsRights(id, manager).canCancel, true, 'менеджер — может');
  assert.equal(opsRights(id, manager).canEdit, false, 'суммы чужой записи он не правит');
  for (const role of ['agent', 'guest', 'finance', 'delivery']) assert.ok(!opsRights(id, { email: `${role}@test`, name: role, role })?.canCancel, `${role} — нет`);
  const r = await cancelOperation(manager, { id, reasonCode: 'refused', reason: '' });
  assert.equal(r.ok, true);
  assert.equal(cardOf(u, 'booking').state, 'cancelled');
  assert.ok(!opsRights(id, manager).canCancel, 'второй раз отменять нечего');

  // Аренду, внесённую другим сотрудником, менеджер так не отменит
  const v = unit('7505');
  addStatusEvent(v, { kind: 'rent', from: dayIso(-1), to: dayIso(4), clientName: 'Test Rent', clientPhone: '+66 80 000 7505' }, boss, Date.now() - 3 * DAY);
  assert.ok(!opsRights(`ev${ref(v, 'rent')}`, manager).canCancel, 'аренду — нет');
});
