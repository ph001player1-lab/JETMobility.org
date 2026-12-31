// День, когда офис не работает (решение владельца 31.12): бот говорит об этом клиенту сам, один раз за день, на его
// языке, и не обещает выдачу на сегодня. На следующий день в 00:00 по Бангкоку всё снова как обычно
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const { daysOff, dayOffNow, setDayOff, isDayOff, dayName, saysDayOff, officeForAi, firstDayOff } = await import('../src/daysOff.js');
const { tWork, hoursNote, withHours } = await import('../src/client.js');
const { t } = await import('../src/i18n.js');

const ms = (iso) => Date.parse(iso);
const NOON = ms('2026-12-31T05:00:00Z');      // 12:00 по Бангкоку, 31 декабря
const EVENING = ms('2026-12-31T14:00:00Z');   // 21:00
const NEXT = ms('2026-12-31T17:00:00Z');      // 00:00, 1 января
const NEXT_NOON = ms('2027-01-01T05:00:00Z');

test('31 декабря 2026 закрыто сразу после выкатки: с полуночи до полуночи по Бангкоку', () => {
  assert.equal(firstDayOff(NOON), true);
  assert.equal(firstDayOff(NOON), false, 'второй запуск ничего не меняет');
  assert.deepEqual(daysOff(NOON), ['2026-12-31']);
  assert.equal(dayOffNow(ms('2026-12-30T16:59:00Z')), null);
  assert.equal(dayOffNow(ms('2026-12-30T17:00:00Z')), '2026-12-31');
  assert.equal(dayOffNow(NOON), '2026-12-31');
  assert.equal(dayOffNow(EVENING), '2026-12-31');
  assert.equal(dayOffNow(NEXT), null);
  assert.deepEqual(daysOff(NEXT), [], 'прошедший день из списка уходит');
});

test('вместо «скоро свяжется» и «работаем с 10 до 19» — «сегодня офис не работает», на четырёх языках', () => {
  const says = { ru: /^Сегодня, 31 декабря, наш офис не работает — менеджер свяжется/, en: /^Today, 31 December, our office is closed — a manager/, th: /^วันนี้ 31 ธันวาคม สำนักงานของเราปิดทำการ/, zh: /^今天（12月31日）我们的办公室休息/ };
  for (const [lang, re] of Object.entries(says)) {
    for (const [i, now] of [NOON, EVENING].entries()) {
      const line = hoursNote(`wa:h${lang}${i}`, lang, '', { now });
      assert.match(line, re);
      assert.doesNotMatch(line, /10:00/);
      for (const key of ['request_next', 'manager_soon', 'status_new', 'status_manager']) {
        const text = tWork(`wa:${lang}`, lang, key, { restart: '0', id: 5, what: 'x' }, now);
        assert.doesNotMatch(text, /10:00|\{/, `${lang} ${key}`);
        assert.ok(saysDayOff(text), `${lang} ${key}: ${text}`);
      }
    }
  }
  assert.match(tWork('wa:n', 'ru', 'request_next', { restart: '0' }, NEXT_NOON), /^Менеджер скоро свяжется/);
  assert.match(tWork('wa:n', 'ru', 'request_next', { restart: '0' }, NEXT), /ежедневно с 10:00 до 19:00/);
});

test('клиенту говорим один раз за день; ИИ уже сказал — не повторяем', () => {
  assert.notEqual(hoursNote('wa:1', 'ru', 'Передал', { now: NOON }), '');
  assert.equal(hoursNote('wa:1', 'ru', 'Передал', { now: NOON + 3600000 }), '');
  assert.equal(withHours('wa:2', 'ru', 'Сегодня офис закрыт, менеджер ответит завтра.', { now: NOON }), 'Сегодня офис закрыт, менеджер ответит завтра.');
  assert.equal(withHours('wa:3', 'en', 'Our office is closed today.', { now: NOON }), 'Our office is closed today.');
  // «С 10:00» в закрытый день — ещё не ответ: про выходной всё равно говорим
  assert.match(withHours('wa:4', 'ru', 'Менеджер ответит после 10:00.', { now: NOON }), /31 декабря, наш офис не работает/);
});

test('ИИ знает, что офис закрыт весь день: не зовёт в офис и не обещает выдачу на сегодня', () => {
  const line = officeForAi(true, NOON);
  assert.match(line, /CLOSED ALL DAY TODAY, 31 December/);
  assert.match(line, /never promise a delivery, hand-over or return for today/);
  assert.equal(officeForAi(true, NEXT_NOON), 'Office now: open.');
  assert.match(officeForAi(false, NEXT), /managers answer from 10:00/);
});

test('список дней: добавить, убрать, неверная дата и прошедший день — ошибка', () => {
  assert.deepEqual(setDayOff('2027-01-01', true, NOON), ['2026-12-31', '2027-01-01']);
  assert.deepEqual(setDayOff('2027-01-01', true, NOON), ['2026-12-31', '2027-01-01']);
  assert.ok(isDayOff('2027-01-01'));
  for (const bad of ['2026-12-30', '2027-02-30', '31.12.2026', '', null]) assert.throws(() => setDayOff(bad, true, NOON), { code: 'bad_date' });
  assert.deepEqual(setDayOff('2027-01-01', false, NOON), ['2026-12-31']);
  db.setSetting('office.days_off', 'не список');
  assert.deepEqual(daysOff(NOON), [], 'испорченная настройка не роняет бота');
  assert.equal(dayName('2026-12-31', 'zh'), '12月31日');
});

test('все тексты есть на четырёх языках и заполняются датой', () => {
  for (const key of ['day_off_hello', 'day_off_start', 'day_off_part', 'at_office_off']) {
    for (const lang of ['en', 'ru', 'th', 'zh']) {
      const text = t(lang, key, { date: dayName('2026-12-31', lang) });
      assert.doesNotMatch(text, /\{|undefined/, `${key} ${lang}`);
      assert.match(text, /31/);
    }
  }
  // Начало ночных текстов совпадает с hours_part — иначе замена в закрытый день не сработает
  for (const lang of ['en', 'ru', 'th', 'zh']) {
    for (const key of ['hours_line', 'request_next_night', 'manager_soon_night', 'status_new_night', 'status_manager_night']) {
      assert.ok(t(lang, key, {}).includes(t(lang, 'hours_part')), `${lang} ${key}`);
    }
  }
});
