// Заявки «держат» машину своей модели на свои даты (сайт и бот вычитают её из свободных):
// только пока нет брони, договора и привязанной аренды; бронь отменили — не держит. Тестовая отмена
// брони из кабинета агента закрывает заявку сама, обычная — вопрос ведущему «Заявка ещё нужна?».
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const deals = await import('../src/requestDeals.js');
const { untakenNew } = await import('../src/leadRoute.js');

const post = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
function fakeRes() {
  const res = { status: 0, body: null };
  res.writeHead = (s) => { res.status = s; return res; };
  res.setHeader = () => {};
  res.end = (b) => { res.body = b ? JSON.parse(String(b)) : null; };
  return res;
}

const lena = { email: 'lena@test.dev', name: 'Lena', role: 'manager' };
const make = (extra = {}) => db.createRequest({ channel: 'whatsapp', clientName: 'Test Client', vehicleType: 'scooter', model: 'Test ADV', dateFrom: '2027-01-08', dateTo: '2027-01-29', ...extra });
/** Бронь по заявке, как из «＋ Операция»: строка op_drafts с form.requestId */
function booking(requestId, { state = null, reason = null, mode = null, doneAt = new Date().toISOString() } = {}) {
  const now = new Date().toISOString();
  const form = JSON.stringify({ kind: 'booking', requestId, bookFrom: '2027-01-08', bookTo: '2027-01-29', total: 13000 });
  const info = mode ? JSON.stringify({ mode }) : null;
  return Number(db.raw.prepare(`INSERT INTO op_drafts (staff_email, form, status, created_at, updated_at, done_at, state, state_at, state_reason, state_info)
    VALUES ('lena@test.dev', ?, 'done', ?, ?, ?, ?, ?, ?, ?)`).run(form, now, now, doneAt, state, state ? now : null, reason, info).lastInsertRowid);
}
const holds = () => new Set(deals.holdingRequests().map((r) => r.id));
const dealNow = async (id) => deals.dealOf(db.getRequest(id), await deals.dealContext());

test('держит машину только заявка без брони; вопрос, отказ и бронь — не держат', () => {
  const plain = make();
  const question = make({ kind: 'question' });
  const booked = make();
  booking(booked.id);
  const lost = make();
  db.raw.prepare("INSERT INTO request_stages (request_id, stage, stage_at, stage_by, lost_reason) VALUES (?, 'lost', ?, 'Lena', 'price')").run(lost.id, new Date().toISOString());
  const noDates = make({ dateFrom: null, dateTo: null });
  const h = holds();
  assert.ok(h.has(plain.id), 'новая заявка с моделью и датами держит');
  assert.ok(!h.has(question.id), 'вопрос не держит');
  assert.ok(!h.has(booked.id), 'бронь уже занимает машину в календаре — второй раз не держим');
  assert.ok(!h.has(lost.id), '«Отказ» не держит');
  assert.ok(!h.has(noDates.id), 'без дат не держит');
});

test('обычная отмена брони: заявка не держит, ведущему вопрос; «Оставить» — снова держит', async () => {
  const r = make();
  db.takeRequest(r.id, 'portal:lena@test.dev', 'Lena');
  const op = booking(r.id, { state: 'cancelled', reason: 'client changed plans' });
  assert.equal(await deals.afterBookingCancel({ requestId: r.id, opId: op, opAt: new Date(Date.now() - 3 * 86400e3).toISOString(), reason: 'client changed plans' }), 'asked');
  assert.ok(!holds().has(r.id), 'бронь отменили — заявка больше не держит');
  let d = await dealNow(r.id);
  assert.deepEqual([d.cancelAsk?.opId, d.cancelAsk?.reason], [op, 'client changed plans']);
  assert.equal(deals.dealActions(db.getRequest(r.id), d, lena).cancelAsk, true, 'ведущий видит «Закрыть / Оставить»');
  assert.equal(db.getRequest(r.id).archived_at, null, 'заявка открыта');

  // Чужой менеджер «Оставить» не нажмёт
  await assert.rejects(deals.requestCancelKeep({ email: 'other@test.dev', name: 'Other', role: 'manager' }, post({ id: r.id }), fakeRes()), { code: 'not_yours' });
  const res = fakeRes();
  await deals.requestCancelKeep(lena, post({ id: r.id }), res);
  assert.equal(res.status, 200);
  d = await dealNow(r.id);
  assert.equal(d.cancelAsk, null, 'вопрос снят');
  assert.ok(holds().has(r.id), 'клиент ещё хочет — заявка снова держит машину');
  const notes = db.raw.prepare('SELECT kind FROM request_notes WHERE request_id = ? ORDER BY id').all(r.id).map((n) => n.kind);
  assert.deepEqual(notes.filter((k) => k.startsWith('booking_')), ['booking_cancelled', 'booking_kept']);
});

test('тестовая бронь из кабинета агента отменена — заявка закрывается сама (отказ + архив)', async () => {
  const r = make({ channel: 'agent' });
  db.takeRequest(r.id, 'portal:agent@test.dev', 'Agent');
  const op = booking(r.id, { state: 'cancelled', reason: 'Тест агентом', mode: 'mistake' });
  assert.equal(await deals.afterBookingCancel({ requestId: r.id, opId: op, opAt: new Date().toISOString(), reason: 'Тест агентом', mode: 'mistake' }), 'closed');
  const row = db.getRequest(r.id);
  assert.ok(row.archived_at, 'в архиве');
  const stage = db.raw.prepare('SELECT stage, lost_note FROM request_stages WHERE request_id = ?').get(r.id);
  assert.equal(stage.stage, 'lost');
  assert.match(stage.lost_note, /Тест агентом/);
  assert.ok(!holds().has(r.id));
  // Повторно — ничего (заявка уже закрыта)
  assert.equal(await deals.afterBookingCancel({ requestId: r.id, opId: op, reason: 'Тест агентом' }), null);
});

test('«тест» в причине, но заявка клиента старше брони — не закрываем, спрашиваем ведущего', async () => {
  const r = make();
  db.raw.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 2 * 86400e3).toISOString(), r.id);
  const op = booking(r.id, { state: 'cancelled', reason: 'test booking by mistake' });
  assert.equal(await deals.afterBookingCancel({ requestId: r.id, opId: op, opAt: new Date().toISOString(), reason: 'test booking by mistake' }), 'asked');
  assert.equal(db.getRequest(r.id).archived_at, null);
});

test('у заявки есть другая действующая бронь — отмена одной ничего не меняет', async () => {
  const r = make();
  const old = booking(r.id, { state: 'cancelled', reason: 'wrong dates' });
  // Действующая бронь: без статуса и с событием «бронь» на машине
  const live = booking(r.id);
  db.raw.prepare(`INSERT INTO vehicle_events (plate_key, plate, kind, date_from, date_to, by_email, by_name, at, op_id)
    VALUES ('7001', '7001', 'reserve', '2027-01-08', '2027-01-29', 'lena@test.dev', 'Lena', ?, ?)`).run(new Date().toISOString(), live);
  assert.equal(await deals.afterBookingCancel({ requestId: r.id, opId: old, reason: 'wrong dates' }), null);
});

test('новая невзятая заявка: untakenNew — только клиентская, не тест, не сотрудник', () => {
  const r = make();
  assert.equal(untakenNew(db.getRequest(r.id)), true);
  assert.equal(untakenNew(db.getRequest(make({ channel: 'test' }).id)), false);
  assert.equal(untakenNew(db.getRequest(make({ sender: 'staff' }).id)), false);
  db.takeRequest(r.id, 'portal:lena@test.dev', 'Lena');
  assert.equal(untakenNew(db.getRequest(r.id)), false, 'взятая — уже не «новая»');
});

test('заявка сотрудника (и его «🧪 Тест») машину не держит', () => {
  const staff = make({ sender: 'staff', senderNote: '🧪 Тест · Test Rider' });
  const client = make();
  const set = holds();
  assert.equal(set.has(staff.id), false);
  assert.equal(set.has(client.id), true);
});

test('дата выдачи прошла, брони нет: ведущему «❌ Отказ / 📅 Внести бронь»; через сутки заявка не держит; бронь — вопроса нет', async () => {
  const { todayIso } = await import('../src/dates.js');
  const shift = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
  const today = todayIso();
  assert.equal(deals.pickupPassed({ date_from: shift(today, -1) }, today), true);
  assert.equal(deals.pickupPassed({ date_from: today }, today), false, 'день выдачи сегодня — ещё ждём');
  assert.equal(deals.holdExpired({ date_from: shift(today, -1) }, today), false, 'сутки запаса');
  assert.equal(deals.holdExpired({ date_from: shift(today, -2) }, today), true);

  const old = make({ dateFrom: shift(today, -3), dateTo: shift(today, 4) });
  const fresh = make({ dateFrom: shift(today, -1), dateTo: shift(today, 4) });
  db.takeRequest(old.id, 'portal:lena@test.dev', 'Lena');
  const h = holds();
  assert.ok(!h.has(old.id), 'клиент не пришёл больше суток — машину не держит');
  assert.ok(h.has(fresh.id), 'вчерашняя ещё держит');
  let d = await dealNow(old.id);
  assert.deepEqual([d.staleAsk?.from, d.staleAsk?.expired], [shift(today, -3), true]);
  assert.equal(deals.dealActions(db.getRequest(old.id), d, lena).stale, true, 'ведущий видит кнопки');
  assert.equal(deals.dealActions(db.getRequest(old.id), d, { email: 'other@test.dev', name: 'Other', role: 'manager' }).stale, false, 'чужой — нет');
  assert.equal((await dealNow(fresh.id)).staleAsk?.expired, false);
  assert.ok(deals.LOST_REASONS.includes('no_show'), 'причина отказа «не пришёл»');

  booking(old.id);
  d = await dealNow(old.id);
  assert.equal(d.staleAsk, null, 'бронь есть — вопроса нет');
  const later = make({ dateFrom: shift(today, 2), dateTo: shift(today, 4) });
  assert.equal((await dealNow(later.id)).staleAsk, null, 'дата выдачи впереди — вопроса нет');
});
