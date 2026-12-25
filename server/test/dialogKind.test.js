// Какие диалоги не входят в долю «диалог → заявка» (решение владельца 25.12). Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/staffPortal.js');
const { isEmptyText, outOfCount, HAD_DAYS } = await import('../src/dialogKind.js');

const DAY = 86400000;
const TO = Date.parse('2026-12-21T00:00:00+07:00');
const FROM = TO - 7 * DAY;
const iso = (ms) => new Date(ms).toISOString();
const chat = (key, channel, address, ...texts) => {
  db.raw.prepare("INSERT INTO bot_chats (chat_key, channel, address, name, created_at, last_at) VALUES (?, ?, ?, '', ?, ?)").run(key, channel, address, iso(FROM), iso(FROM));
  for (const t of texts) db.raw.prepare("INSERT INTO bot_messages (chat_key, at, who, text) VALUES (?, ?, 'client', ?)").run(key, iso(FROM + DAY), t);
  return { chat_key: key };
};
const request = (ms, { chatId = null, phone = null, sender = null, channel = 'whatsapp' } = {}) => Number(db.raw.prepare(
  "INSERT INTO requests (created_at, channel, client_chat_id, client_name, client_phone, status, sender) VALUES (?, ?, ?, 'Клиент', ?, 'new', ?)").run(iso(ms), channel, chatId, phone, sender).lastInsertRowid);

test('пустой запуск — «Старт», ссылка источника и выбор языка; бронь с сайта, слова и фото — нет', () => {
  for (const s of ['/start', ' /start ', '/start ref_k7m', '/lang', '/language', '🔘 🇷🇺 Русский', '🇬🇧 English']) assert.equal(isEmptyText(s), true, s);
  for (const s of ['', null, 'Hi', '1', '/start bk_4K7QX', '🔘 Скутер', 'Русский', 'start']) assert.equal(isEmptyText(s), false, String(s));
});

test('не в счёт: заявка уже была (по чату и по телефону), партнёр, пустой запуск; старая заявка и новая за период — в счёте', () => {
  const list = [
    chat('tg:1', 'telegram', '1', '/start', '🔘 🇷🇺 Русский', 'Уже не нужно'),
    chat('wa:66800000011', 'whatsapp', '66800000011@s.whatsapp.net', 'Когда привезёте?'),
    chat('wa:66800000012', 'whatsapp', '66800000012@s.whatsapp.net', 'Предлагаем свои машины'),
    chat('tg:2', 'telegram', '2', '/start', '🔘 🇬🇧 English'),
    chat('tg:3', 'telegram', '3', '/start', 'Сколько стоит скутер?'),
    chat('wa:66800000013', 'whatsapp', '66800000013@s.whatsapp.net', 'Нужна машина'),
    chat('wa:66800000014', 'whatsapp', '66800000014@s.whatsapp.net', 'Хочу ещё раз взять скутер')
  ];
  const first = request(FROM - 3 * DAY, { chatId: '1', channel: 'telegram' });
  const second = request(FROM - 20 * DAY, { phone: '+66800000011' });
  const partner = request(FROM + 2 * DAY, { phone: '+66800000012', sender: 'b2b' });
  request(FROM - (HAD_DAYS + 5) * DAY, { phone: '+66800000013' });
  request(FROM - 10 * DAY, { phone: '+66800000014' });
  request(FROM - DAY, { chatId: '3', channel: 'test' });
  const out = outOfCount(list, new Set(['wa:66800000014']), { from: FROM, to: TO });
  assert.deepEqual(Object.fromEntries(out), {
    'tg:1': { kind: 'had', ids: [first] },
    'wa:66800000011': { kind: 'had', ids: [second] },
    'wa:66800000012': { kind: 'had', ids: [partner] },
    'tg:2': { kind: 'empty', ids: [] }
  });
});
