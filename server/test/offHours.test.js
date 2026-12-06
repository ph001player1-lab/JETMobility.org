// Автоответ ночью: только в нерабочее время, один раз за ночь, на языке клиента
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const { offHoursNotice } = await import('../src/client.js');

const chat = (key) => {
  const sent = [];
  return { sent, c: { channel: 'whatsapp', key, id: key, name: '', ui: { send: async (text) => { sent.push(text); } } } };
};
const ms = (iso) => Date.parse(iso);

test('днём автоответа нет', async () => {
  const { sent, c } = chat('wa:day');
  assert.equal(await offHoursNotice(c, 'Привет', ms('2026-12-06T05:00:00Z')), false);   // 12:00
  assert.equal(sent.length, 0);
});

test('ночью — один раз за ночь, следующей ночью — снова', async () => {
  const { sent, c } = chat('wa:night');
  db.setChatLanguage('wa:night', 'ru');
  assert.equal(await offHoursNotice(c, 'Есть скутер?', ms('2026-12-06T12:30:00Z')), true);    // 19:30
  assert.match(sent[0], /с 10:00 до 19:00 по времени Таиланда/);
  assert.equal(await offHoursNotice(c, 'Ау', ms('2026-12-06T16:00:00Z')), false);             // 23:00
  assert.equal(await offHoursNotice(c, 'Доброе утро', ms('2026-12-07T01:00:00Z')), false);    // 08:00
  assert.equal(await offHoursNotice(c, 'Спасибо', ms('2026-12-07T05:00:00Z')), false);        // 12:00 — день
  assert.equal(await offHoursNotice(c, 'Ещё вопрос', ms('2026-12-07T13:00:00Z')), true);      // 20:00 — новая ночь
  assert.equal(sent.length, 2);
});

test('язык: выбранный в чате, иначе по письму, иначе английский', async () => {
  const th = chat('wa:th');
  await offHoursNotice(th.c, 'สวัสดีค่ะ', ms('2026-12-06T14:00:00Z'));
  assert.match(th.sent[0], /ขอบคุณ/);
  const en = chat('wa:en');
  await offHoursNotice(en.c, 'ok', ms('2026-12-06T14:00:00Z'));
  assert.match(en.sent[0], /^Thank you for your message! We work daily from 10:00 to 19:00 Thailand time/);
});
