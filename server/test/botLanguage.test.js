// Смена языка командой /language (меню Telegram): посреди разговора бот продолжает с того же шага,
// при открытой заявке не здоровается заново — пишет «язык сменён, заявка #N у менеджера».
// Первый выбор языка — как раньше (приветствие). Команды не переводятся в переписке портала. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { handleClientText, handleClientChoice } = await import('../src/client.js');
(await import('../src/groupTexts.js')).useRequestsLang(() => 'ru');

function fakeChat(id) {
  const out = [];
  const ui = {
    b: (s) => s, esc: (s) => s, restartHint: () => '',
    send: async (text) => { out.push({ text, options: [] }); },
    choices: async (text, options) => { out.push({ text, options: options.map((o) => o.id) }); },
    ack: async () => {}, closeChoices: async () => {}
  };
  return { chat: { channel: 'telegram', key: `tg:${id}`, id, name: 'Test', ui }, out, last: () => out[out.length - 1] };
}

test('/language посреди разговора: меню языков, после выбора — тот же шаг, без приветствия', async () => {
  const c = fakeChat(7701);
  db.setChatLanguage(c.chat.key, 'en');
  await handleClientChoice(c.chat, 'type', 'scooter');
  assert.equal(db.getSession(c.chat.key).step, 'dates');

  await handleClientText(c.chat, '/language');
  assert.equal(db.getSession(c.chat.key).step, 'lang');
  assert.ok(c.last().options.some((o) => String(o).includes('ru')), 'показано меню языков');

  await handleClientChoice(c.chat, 'lang', 'ru');
  const s = db.getSession(c.chat.key);
  assert.equal(s.step, 'dates');
  assert.equal(s.vehicleType, 'scooter');
  assert.match(c.last().text, /Язык: 🇷🇺 Русский\. Продолжаем/);
  assert.equal(db.getChatLanguage(c.chat.key), 'ru');
});

test('старое /lang и «/language@бот» тоже работают; повтор меню не теряет шаг', async () => {
  const c = fakeChat(7702);
  db.setChatLanguage(c.chat.key, 'en');
  await handleClientChoice(c.chat, 'type', 'car');
  await handleClientText(c.chat, '/lang');
  await handleClientText(c.chat, '/language@JetTestBot');
  assert.equal(db.getSession(c.chat.key).back.step, 'dates');
  await handleClientChoice(c.chat, 'lang', 'th');
  assert.equal(db.getSession(c.chat.key).step, 'dates');
  assert.match(c.last().text, /ภาษา: 🇹🇭 ไทย/);
});

test('открытая заявка: после смены языка — «заявка #N у менеджера», не новое приветствие', async () => {
  const c = fakeChat(7703);
  db.setChatLanguage(c.chat.key, 'en');
  const id = Number(db.raw.prepare(`INSERT INTO requests (created_at, channel, client_chat_id, client_name, vehicle_type, model, date_from, date_to, lang, status)
    VALUES (?, 'telegram', '7703', 'Test', 'scooter', 'Test Scoot', '2026-12-20', '2026-12-23', 'en', 'new')`).run(new Date().toISOString()).lastInsertRowid);
  await handleClientText(c.chat, '/language');
  await handleClientChoice(c.chat, 'lang', 'ru');
  assert.match(c.last().text, new RegExp(`Ваша заявка #${id} у менеджера`));
  assert.ok(!c.out.some((m) => /Здравствуйте/.test(m.text)), 'не здоровается заново');
});

test('первый выбор языка — приветствие, как раньше', async () => {
  const c = fakeChat(7704);
  await handleClientText(c.chat, '/start');
  assert.equal(db.getSession(c.chat.key).step, 'lang');
  await handleClientChoice(c.chat, 'lang', 'ru');
  assert.ok(!/Продолжаем/.test(c.last().text));
  assert.notEqual(db.getSession(c.chat.key).step, 'lang');
});
