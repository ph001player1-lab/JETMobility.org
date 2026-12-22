// Отметка «от агента» не забирает чужую аренду (решение 22.12, случай тестовой брони Б-0110):
// бронь из портала отменена — ни брони, ни аренды; бронь живая — аренда той же машины в её датах
// засчитывается агенту, только если клиент тот же или бронь выдана. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/documents.js');
const access = await import('../src/access.js');
const { saveSource } = await import('../src/marketing.js');
const journal = await import('../src/journal/journal.js');
const marks = await import('../src/agentMarks.js');
const crm = await import('../src/crm.js');

const admin = { email: 'admin@test.dev', name: 'Test Admin', role: 'admin' };
const role = access.saveRole({ name: 'Test outside agent', perms: { agent_mode: 'on', op_booking: 'edit', calendar: 'view' } }, admin.email);
const src = saveSource({ name: 'Test Coral Desk', kind: 'agent', code: 'testcoral' });
access.saveStaff({ name: 'Test Coral', email: 'coral@test.dev', roleId: role.id, sourceId: src, whatsapp: '66810007499' }, admin.email, { isAdminEmail: () => false });
const coral = marks.agentsList().find((a) => a.email === 'coral@test.dev');
const by = { email: 'coral@test.dev', name: 'Test Coral' };

const rentReport = (plate, contact) => `RENT\n\nHonda ADV 350 #${plate}\n\nDate: 2.1.27\nReturn: 9.1.27\nDay: 7\nPrice: 1.000 * 7 = 7.000 thb\nContact: ${contact}`;
let n = 0;
const store = (text, ts) => journal.storeMessage({ id: `T447_${++n}`, source: 'live', ts, author: '66800000019', authorName: 'Test Writer', text, mediaCount: 0 });

/** Бронь агента из портала (operation + отметка op:N), клиент — номер и имя */
function agentBooking(plate, contact, clientName, state = null) {
  const form = { bookFrom: '2027-01-01', bookTo: '2027-01-10', total: '9000', vehicle: { plate } };
  const opId = Number(db.raw.prepare("INSERT INTO op_drafts (staff_email, status, state, form, created_at, updated_at) VALUES (?, 'done', ?, ?, ?, ?)")
    .run(by.email, state, JSON.stringify(form), '2026-12-28T05:00:00.000Z', '2026-12-28T05:00:00.000Z').lastInsertRowid);
  const m = marks.setMark({ ref: `op:${opId}`, kind: 'booking', plates: [plate], model: 'Honda ADV 350', from: '2027-01-01', to: '2027-01-10', contact, clientName },
    coral, by, 'portal');
  return { opId, requestId: m.request_id };
}
// Индекс CRM кэшируется по времени — каждый раз «сейчас» на час позже
let hour = 0;
const rentalsOf = async (requestId) => {
  const out = await crm.requestRentals(Date.parse('2027-01-03T05:00:00.000Z') + (++hour) * 3600e3);
  return out.get(requestId) || { booked: false, rentals: [] };
};

test('живая бронь агента: аренда другого клиента той же машины агенту не засчитывается', async () => {
  const { requestId } = agentBooking('1811', '+66 81 000 7401', 'Test Rayane');
  store(rentReport('1811', '+66 81 000 7402'), '2027-01-02T05:00:00.000Z');
  const entry = await rentalsOf(requestId);
  assert.deepEqual(entry.rentals, [], 'чужой клиент — не аренда агента');
  assert.equal(entry.booked, true, 'бронь агента остаётся');
});

test('живая бронь агента: аренда того же клиента засчитывается', async () => {
  const { requestId } = agentBooking('1812', '+66 81 000 7403', 'Test Mira');
  store(rentReport('1812', '+66 81 000 7403'), '2027-01-02T05:10:00.000Z');
  const entry = await rentalsOf(requestId);
  assert.deepEqual(entry.rentals.map((r) => r.key), ['1812|2027-01-02']);
  assert.equal(entry.rentals[0].rent, 7000);
});

test('отменённая бронь агента: ни брони, ни аренды, когда машину сдали другому', async () => {
  const { requestId } = agentBooking('1813', '+66 81 000 7404', 'Test Lina', 'cancelled');
  store(rentReport('1813', '+66 81 000 7408'), '2027-01-02T05:20:00.000Z');   // машину сдали другому клиенту
  const entry = await rentalsOf(requestId);
  assert.deepEqual(entry.rentals, []);
  assert.equal(entry.booked, false);
});

test('выданная бронь агента: аренда засчитывается, даже если в отчёте другой номер', async () => {
  const { requestId } = agentBooking('1814', '+66 81 000 7405', 'Test Noor', 'issued');
  store(rentReport('1814', '+66 81 000 7406'), '2027-01-02T05:30:00.000Z');
  const entry = await rentalsOf(requestId);
  assert.deepEqual(entry.rentals.map((r) => r.key), ['1814|2027-01-02']);
});
