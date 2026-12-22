// Отмена брони по заявке (решение владельца 22.12): машину держит только бронь, заявка — нет.
// Тестовая отмена брони из кабинета агента закрывает заявку сама; причина «клиент пропал / отказался» —
// заявка в «Отказ» с этой причиной; другая причина — заявка снова «В работе», без вопроса ведущему.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const deals = await import('../src/requestDeals.js');
const { untakenNew } = await import('../src/leadRoute.js');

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
const dealNow = async (id) => deals.dealOf(db.getRequest(id), await deals.dealContext());

test('обычная отмена брони — заявка «В работе», вопроса ведущему нет', async () => {
  const r = make();
  db.takeRequest(r.id, 'portal:lena@test.dev', 'Lena');
  const op = booking(r.id, { state: 'cancelled', reason: 'client changed plans' });
  assert.equal(await deals.afterBookingCancel({ requestId: r.id, opId: op, opAt: new Date(Date.now() - 3 * 86400e3).toISOString(), reason: 'client changed plans', code: 'ours' }), 'work');
  const d = await dealNow(r.id);
  assert.equal(d.stage, 'work');
  assert.ok(!('cancelAsk' in d) && !('staleAsk' in d), 'старых вопросов ведущему больше нет');
  const acts = deals.dealActions(db.getRequest(r.id), d, lena);
  assert.ok(!('cancelAsk' in acts) && !('stale' in acts));
  assert.equal(db.getRequest(r.id).archived_at, null, 'заявка открыта');
  const notes = db.raw.prepare('SELECT kind FROM request_notes WHERE request_id = ? ORDER BY id').all(r.id).map((n) => n.kind);
  assert.ok(notes.includes('booking_cancelled'));
});

test('отмена «клиент отказался» / «клиент пропал» — заявка в «Отказ» с этой причиной', async () => {
  for (const [code, lost] of [['refused', 'changed_mind'], ['gone', 'no_answer']]) {
    const r = make();
    db.takeRequest(r.id, 'portal:lena@test.dev', 'Lena');
    const op = booking(r.id, { state: 'cancelled', reason: 'не отвечает' });
    assert.equal(await deals.afterBookingCancel({ requestId: r.id, opId: op, opAt: new Date(Date.now() - 86400e3).toISOString(), reason: 'не отвечает', code }), 'lost');
    const st = db.raw.prepare('SELECT stage, lost_reason, lost_note FROM request_stages WHERE request_id = ?').get(r.id);
    assert.deepEqual([st.stage, st.lost_reason], ['lost', lost], code);
    assert.match(st.lost_note, /не отвечает/);
    assert.equal((await dealNow(r.id)).stage, 'lost');
    assert.equal(db.getRequest(r.id).archived_at, null, 'архив — по общему правилу, не сразу');
  }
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
  // Повторно — ничего (заявка уже закрыта)
  assert.equal(await deals.afterBookingCancel({ requestId: r.id, opId: op, reason: 'Тест агентом' }), null);
});

test('«тест» в причине, но заявка клиента старше брони — не закрываем: «В работе»', async () => {
  const r = make();
  db.raw.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 2 * 86400e3).toISOString(), r.id);
  const op = booking(r.id, { state: 'cancelled', reason: 'test booking by mistake' });
  assert.equal(await deals.afterBookingCancel({ requestId: r.id, opId: op, opAt: new Date().toISOString(), reason: 'test booking by mistake' }), 'work');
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

test('заявка машину не держит: старых «держателей» в модуле нет', () => {
  assert.equal(deals.holdingRequests, undefined);
  assert.equal(deals.pickupPassed, undefined);
  assert.equal(deals.requestCancelKeep, undefined);
});
