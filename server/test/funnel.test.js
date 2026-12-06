// Воронка в игре — накопительно за период: сколько пришло, взяли, забронировали, выдали, отказов
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const { funnelOf } = await import('../src/gameDesk.js');

const now = Date.parse('2026-12-06T09:00:00Z');
const from = Date.parse('2026-12-05T17:00:00Z'); // начало суток на Пхукете
const y = '2026-12-04T05:00:00Z';                 // позавчера — вне периода
const t = (h) => `2026-12-06T0${h}:00:00Z`;       // сегодня

const deal = (stage, extra = {}) => ({ stage, booking: null, issue: null, confirmed: null, lost: null, stageAt: null, ...extra });
const list = [
  // Новая сегодня, ещё не взяли
  { r: { kind: 'request', created_at: t(1), taken_at: null }, deal: deal('new') },
  // Пришла позавчера, взяли и забронировали сегодня — в «взяли» и «брони», но не в «новые»
  { r: { kind: 'request', created_at: y, taken_at: t(2) }, deal: deal('booked', { booking: { at: t(3) } }) },
  // Пришла сегодня, взяли, бронь, подтвердили и выдали сегодня — во всех этапах
  { r: { kind: 'request', created_at: t(1), taken_at: t(1) }, deal: deal('rent', { booking: { at: t(2) }, confirmed: { at: t(3) }, issue: { kind: 'rent', at: t(4), to: '2026-12-10T05:00:00Z' } }) },
  // Отказ сегодня по заявке позавчерашней
  { r: { kind: 'request', created_at: y, taken_at: y }, deal: deal('lost', { stageAt: t(5), lost: { reason: 'expensive' } }) },
  // Вопрос — не заявка
  { r: { kind: 'question', created_at: t(1), taken_at: t(1) }, deal: deal('work') }
];

test('считает события за период, а не «сколько сейчас на этапе»', () => {
  const f = funnelOf(list, from, now);
  assert.deepEqual(f.counts, { new: 2, work: 2, booked: 2, confirmed: 1, rent: 1, done: 0, lost: 1 });
  assert.equal(f.all, 2);
  assert.equal(f.conv, 50);
  assert.deepEqual(f.lost, { expensive: 1 });
});

test('за неделю попадает и позавчерашнее', () => {
  const f = funnelOf(list, now - 7 * 86400000, now);
  assert.equal(f.counts.new, 4);
  assert.equal(f.counts.work, 3);
});

test('«Брони и аренды сегодня» — по фактам: брони «＋ Операция» без отменённых, выданные договоры; продление не считаем', async () => {
  const db = await import('../src/db.js');
  const { dealsToday } = await import('../src/gameDesk.js');
  const op = db.raw.prepare("INSERT INTO op_drafts (staff_email, form, status, created_at, updated_at, done_at, state) VALUES (?, ?, 'done', ?, ?, ?, ?)");
  const booking = JSON.stringify({ kind: 'booking' });
  op.run('nic@test', booking, t(3), t(3), t(3), null);          // бронь сегодня
  op.run('nic@test', booking, t(4), t(4), t(4), 'issued');      // бронь сегодня, уже выдана — тоже бронь дня
  op.run('nic@test', booking, t(5), t(5), t(5), 'cancelled');   // отменена — не считаем
  op.run('nic@test', booking, y, y, y, null);                   // позавчера
  op.run('bo@test', booking, t(6), t(6), t(6), null);           // бронь другого менеджера
  op.run('nic@test', JSON.stringify({ kind: 'extend' }), t(6), t(6), t(6), null);
  const ev = db.raw.prepare("INSERT INTO vehicle_events (plate_key, plate, kind, by_email, at, undone_at) VALUES ('1', '1', ?, ?, ?, ?)");
  const doc = db.raw.prepare("INSERT INTO documents (kind, number, created_at, updated_at, event_id) VALUES ('contract', ?, ?, ?, ?)");
  doc.run('C-1', t(3), t(3), Number(ev.run('rent', 'nic@test', t(3), null).lastInsertRowid));   // выдал сегодня
  doc.run('C-2', t(4), t(4), Number(ev.run('rent', 'nic@test', t(4), t(5)).lastInsertRowid));   // выдачу отменили
  doc.run('C-3', y, y, Number(ev.run('rent', 'bo@test', t(5), null).lastInsertRowid));       // выдал другой
  ev.run('rent', 'nic@test', t(6), null);                                                   // продление: событие без своего договора
  assert.deepEqual(dealsToday(from, 'nic@test'), { bookings: 2, rents: 1 });
  assert.deepEqual(dealsToday(from), { bookings: 3, rents: 2 }, '«смотреть как менеджер» — все');
});
