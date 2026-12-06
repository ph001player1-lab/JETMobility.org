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
