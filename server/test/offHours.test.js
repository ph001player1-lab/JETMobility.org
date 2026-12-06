// Ночью (19:00–10:00 по Бангкоку) бот консультирует как обычно; при передаче менеджеру и после
// заявки — «работаем с 10 до 19, свяжемся в рабочее время» вместо «скоро свяжемся»
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const { tWork, hoursNote, withHours } = await import('../src/client.js');

const ms = (iso) => Date.parse(iso);
const DAY = ms('2026-12-06T05:00:00Z');     // 12:00 по Бангкоку
const NIGHT = ms('2026-12-06T14:00:00Z');   // 21:00

test('днём — обычные тексты, без часов работы', () => {
  assert.match(tWork('wa:1', 'ru', 'request_next', { restart: '0' }, DAY), /^Менеджер скоро свяжется/);
  assert.match(tWork('wa:1', 'ru', 'manager_soon', {}, DAY), /как только освободится/);
  assert.equal(hoursNote('wa:1', 'ru', 'Передал менеджеру', { now: DAY }), '');
  assert.equal(withHours('wa:1', 'ru', 'Передал менеджеру', { now: DAY }), 'Передал менеджеру');
});

test('ночью заявка и «нужен менеджер» — свяжемся в рабочее время, на языке клиента', () => {
  assert.match(tWork('wa:2', 'ru', 'request_next', { restart: '0' }, NIGHT), /ежедневно с 10:00 до 19:00 по времени Таиланда — менеджер свяжется с вами и подтвердит бронь, как только начнётся рабочий день\. Новая заявка: 0$/);
  assert.match(tWork('wa:2', 'en', 'manager_soon', {}, NIGHT), /^Got it! We work daily from 10:00 to 19:00 Thailand time/);
  assert.match(tWork('wa:2', 'th', 'status_new', { id: 5, what: 'x' }, NIGHT), /10:00–19:00/);
  assert.match(tWork('wa:2', 'zh', 'status_manager', {}, NIGHT), /10:00 至 19:00/);
});

test('ответ ИИ при передаче менеджеру: ночью добавляем часы, если их нет; в открытой заявке — раз за ночь', () => {
  assert.equal(withHours('wa:3', 'ru', 'Передал вопрос менеджеру.', { now: NIGHT }),
    'Передал вопрос менеджеру.\n\nМы работаем ежедневно с 10:00 до 19:00 по времени Таиланда — менеджер свяжется с вами, как только начнётся рабочий день.');
  // ИИ сам сказал про 10:00 — не повторяем
  assert.equal(withHours('wa:4', 'en', 'A manager will contact you tomorrow after 10:00.', { now: NIGHT }), 'A manager will contact you tomorrow after 10:00.');
  // открытая заявка: первое сообщение ночью — с часами, следующие — без; следующей ночью — снова
  assert.notEqual(hoursNote('wa:5', 'ru', '', { once: true, now: NIGHT }), '');
  assert.equal(hoursNote('wa:5', 'ru', '', { once: true, now: NIGHT + 3600000 }), '');
  assert.equal(hoursNote('wa:5', 'ru', '', { once: true, now: ms('2026-12-07T02:00:00Z') }), '');   // 09:00 той же ночи
  assert.notEqual(hoursNote('wa:5', 'ru', '', { once: true, now: ms('2026-12-07T13:00:00Z') }), ''); // 20:00 следующего дня
});
