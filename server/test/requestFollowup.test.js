// Бот сам спрашивает клиента по тихой заявке (решение владельца 22.12): сутки тишины — «аренда ещё
// актуальна?» с вариантами 1–4, сутки без ответа — второй вопрос, ещё сутки — «Отказ» и архив; клиент
// написал снова — заявка опять «В работе». Агентам, B2B и без переписки не пишем. Данные выдуманные.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
const tgSent = [];
const tgServer = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (ch) => parts.push(ch));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    tgSent.push({ method: req.url.split('/').pop(), ...body });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: { message_id: tgSent.length } }));
  });
});
await new Promise((r) => tgServer.listen(0, '127.0.0.1', r));
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${tgServer.address().port}`;

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const chats = await import('../src/botChats.js');
const fu = await import('../src/requestFollowup.js');
const { handleClientChoice } = await import('../src/client.js');
const { directOf, setDirect } = await import('../src/requestDirect.js');
const { bangkokDay } = await import('../src/util.js');

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
// 14:00 по Пхукету сегодня — внутри окна 10–19
const noon = Date.parse(`${bangkokDay(Date.now())}T14:00:00+07:00`);
const day = (offset) => bangkokDay(noon + offset * DAY);
const stageOf = (id) => db.raw.prepare('SELECT * FROM request_stages WHERE request_id = ?').get(id) || {};
const notesOf = (id) => db.raw.prepare("SELECT kind, text FROM request_notes WHERE request_id = ? AND kind LIKE 'fu_%' ORDER BY id").all(id);
const asked = () => tgSent.filter((m) => m.method === 'sendMessage' && /fu:/.test(JSON.stringify(m.reply_markup || '')));

/** Клиент писал в Telegram (давно), по нему заявка — тоже давно */
function quietRequest(chatId, { ago = 25 * HOUR, at = noon, ...extra } = {}) {
  const key = `tg:${chatId}`;
  chats.logClientIn({ channel: 'telegram', key, address: String(chatId), name: 'Test Ann', text: 'хочу MG3' });
  db.raw.prepare('UPDATE bot_chats SET last_at = ?, last_client_at = ? WHERE chat_key = ?').run(iso(at - ago), iso(at - ago), key);
  db.setChatLanguage(key, 'ru');
  const r = db.createRequest({ channel: 'telegram', clientChatId: chatId, clientName: 'Test Ann', vehicleType: 'car', model: 'MG3 (2023)',
    dateFrom: day(3), dateTo: day(30), lang: 'ru', ...extra });
  db.raw.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(iso(at - ago), r.id);
  return db.getRequest(r.id);
}

function fakeChat(chatId) {
  const out = [];
  const ui = { send: async (text) => { out.push(text); }, ack: async () => {}, closeChoices: async () => {}, choices: async (text) => { out.push(text); } };
  return { chat: { channel: 'telegram', key: `tg:${chatId}`, id: chatId, name: 'Test Ann', ui }, out };
}

test('порядок шагов: сутки тишины — вопрос, сутки — второй, ещё сутки — архив; «выбираю» — 2 дня, «да» — 5 дней', () => {
  const t0 = noon - 30 * HOUR;
  assert.equal(fu.nextStep([], t0, noon), 'ask1');
  assert.equal(fu.nextStep([], noon - 5 * HOUR, noon), null, 'меньше суток тишины');
  const a1 = { kind: 'fu_ask', at: iso(noon - 2 * HOUR) };
  assert.equal(fu.nextStep([a1], t0, noon), null, 'спросили недавно');
  assert.equal(fu.nextStep([a1], t0, noon + 23 * HOUR), 'ask2');
  const a2 = { kind: 'fu_ask', at: iso(noon + 23 * HOUR) };
  assert.equal(fu.nextStep([a1, a2], t0, noon + 2 * DAY), 'archive');
  const choosing = { kind: 'fu_choosing', at: iso(noon) };
  assert.equal(fu.nextStep([a1, choosing], noon, noon + 30 * HOUR), null, '«выбираю» — ждём 2 дня');
  assert.equal(fu.nextStep([a1, choosing], noon, noon + 49 * HOUR), 'ask1');
  const yes = { kind: 'fu_yes', at: iso(noon) };
  assert.equal(fu.nextStep([a1, yes], noon, noon + 3 * DAY), null, '«да, жду» — 5 дней не спрашиваем');
});

test('тихая заявка: вопрос с вариантами, второй вопрос, потом «Отказ» и архив; клиент написал — снова «В работе»', async () => {
  const r = quietRequest(9101);
  tgSent.length = 0;
  let res = await fu.followupTick(noon, { force: true });
  assert.equal(res.asked, 1, JSON.stringify(res));
  const q1 = asked().at(-1);
  assert.equal(String(q1.chat_id), '9101');
  assert.match(q1.text, /аренда MG3 на \d\d\.\d\d–\d\d\.\d\d ещё актуальна/);
  const buttons = q1.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
  assert.deepEqual(buttons, [1, 2, 3, 4].map((n) => `fu:${r.id}.${n}`));
  assert.equal((await fu.followupTick(noon + 60000, { force: true })).asked, 0, 'тот же вопрос дважды не уходит');
  const logged = db.raw.prepare("SELECT text FROM bot_messages WHERE chat_key = 'tg:9101' AND who = 'bot' ORDER BY id DESC").get();
  assert.match(logged.text, /ещё актуальна/, 'вопрос — в журнале переписки');

  res = await fu.followupTick(noon + 25 * HOUR, { force: true });
  assert.equal(res.asked, 1);
  assert.match(asked().at(-1).text, /Ещё раз здравствуйте.*ещё нужна/);

  res = await fu.followupTick(noon + 50 * HOUR, { force: true });
  assert.equal(res.archived, 1);
  const after = db.getRequest(r.id);
  assert.equal(after.archived_by, fu.ARCHIVED_SILENT);
  assert.equal(stageOf(r.id).stage, 'lost');
  assert.equal(stageOf(r.id).lost_reason, 'no_answer');
  assert.match(stageOf(r.id).lost_note, /не ответил на 2 вопроса/);
  assert.deepEqual(notesOf(r.id).map((n) => n.kind), ['fu_ask', 'fu_ask', 'fu_archive']);

  // Клиент написал через пару дней — заявка вернулась «В работу», разговор идёт как обычно
  const c = fakeChat(9101);
  assert.equal(await fu.followupText(c.chat, 'а машина ещё есть?'), false);
  assert.equal(db.getRequest(r.id).archived_at, null);
  assert.equal(stageOf(r.id).stage, 'work');
  assert.equal(notesOf(r.id).at(-1).kind, 'fu_reopen');
});

test('ответы кнопками: «да» — заметка и «передал менеджеру», «напрямую» — отметка, «не нужно» — «Отказ», причина «дорого»', async () => {
  const yes = quietRequest(9201);
  const direct = quietRequest(9202);
  const no = quietRequest(9203);
  await fu.followupTick(noon, { force: true });
  const now = Date.now();
  // Вопросы ушли «сейчас» — ответ на них ловим (для текста считаем от настоящего времени)
  db.raw.prepare("UPDATE request_notes SET at = ? WHERE kind = 'fu_ask' AND request_id IN (?, ?, ?)").run(iso(now - HOUR), yes.id, direct.id, no.id);

  const c1 = fakeChat(9201);
  await handleClientChoice(c1.chat, 'fu', `${yes.id}.1`);
  assert.equal(notesOf(yes.id).at(-1).kind, 'fu_yes');
  assert.match(c1.out.at(-1), fu.nextOpen() ? /Офис откроется .+ в \d+:00/ : /менеджер/i);

  const c2 = fakeChat(9202);
  await handleClientChoice(c2.chat, 'fu', `${direct.id}.2`);
  assert.ok(directOf(direct.id), '📱 ведут с личного номера');
  assert.equal(notesOf(direct.id).at(-1).kind, 'fu_direct');

  const c3 = fakeChat(9203);
  await handleClientChoice(c3.chat, 'fu', `${no.id}.4`);
  assert.equal(stageOf(no.id).stage, 'lost');
  assert.equal(stageOf(no.id).lost_reason, 'changed_mind');
  assert.equal(await fu.followupText(c3.chat, 'слишком дорого для меня'), false, 'причину разбирает обычный бот (предложит дешевле)');
  assert.equal(stageOf(no.id).lost_reason, 'expensive');
  assert.match(stageOf(no.id).lost_note, /слишком дорого/);

  // Чужой чат не может ответить за заявку
  const stranger = fakeChat(9299);
  await handleClientChoice(stranger.chat, 'fu', `${yes.id}.4`);
  assert.notEqual(stageOf(yes.id).stage, 'lost');
});

test('ответ текстом: «да», «уже взял» (ищем бронь, нет — вопрос в группу), другое — разговор дальше', async () => {
  const a = quietRequest(9301);
  const b = quietRequest(9302);
  const c = quietRequest(9303);
  await fu.followupTick(noon, { force: true });
  db.raw.prepare("UPDATE request_notes SET at = ? WHERE kind = 'fu_ask' AND request_id IN (?, ?, ?)").run(iso(Date.now() - HOUR), a.id, b.id, c.id);

  const ca = fakeChat(9301);
  assert.equal(await fu.followupText(ca.chat, 'Да!'), true);
  assert.equal(notesOf(a.id).at(-1).kind, 'fu_yes');

  const cb = fakeChat(9302);
  assert.equal(await fu.followupText(cb.chat, 'я уже взял машину, спасибо'), true);
  assert.equal(notesOf(b.id).at(-1).kind, 'fu_took');
  assert.ok(cb.out.length, 'клиенту ответили');

  const cc = fakeChat(9303);
  assert.equal(await fu.followupText(cc.chat, 'а можно с детским креслом?'), false);
  assert.equal(notesOf(c.id).at(-1).kind, 'fu_text');
  assert.equal(await fu.followupText(cc.chat, 'да'), false, 'после своего ответа «да» уже не ловим как ответ на вопрос');
});

test('кому не пишем: агент, B2B, без переписки, «ведут с личного номера», ночь; даты прошли — тихо в архив', async () => {
  const agent = quietRequest(9401, { sender: 'agent' });
  const b2b = quietRequest(9402, { sender: 'b2b' });
  const direct = quietRequest(9403);
  setDirect(direct.id, { channel: 'whatsapp', contact: '' }, { email: null, name: 'Test Nic' });
  // Только телефон с сайта: переписки нет — первыми не пишем
  const phoneOnly = db.createRequest({ channel: 'site', clientName: 'Test Bob', clientPhone: '+10000009404', model: 'MG3', dateFrom: day(3), dateTo: day(9) });
  db.raw.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(iso(noon - 2 * DAY), phoneOnly.id);
  const passed = quietRequest(9405, { dateFrom: day(-2), dateTo: day(5), ago: 3 * DAY });

  tgSent.length = 0;
  const res = await fu.followupTick(noon, { force: true });
  const to = asked().map((m) => String(m.chat_id));
  for (const id of ['9401', '9402', '9403']) assert.ok(!to.includes(id), `не пишем ${id}`);
  for (const r of [agent, b2b, direct, phoneOnly]) assert.equal(notesOf(r.id).length, 0, `заявка #${r.id} без вопросов`);
  assert.equal(res.passed >= 1, true);
  assert.equal(db.getRequest(passed.id).archived_by, fu.ARCHIVED_DATES);
  assert.match(stageOf(passed.id).lost_note, /даты прошли/);

  // Ночь (03:00 по Пхукету) — вопросы не уходят
  const night = Date.parse(`${bangkokDay(Date.now())}T03:00:00+07:00`);
  const late = quietRequest(9406, { at: night });
  assert.equal((await fu.followupTick(night)).asked, 0);
  assert.equal(notesOf(late.id).length, 0);

  // Выключено в настройках — ничего
  db.setSetting('bots.reminders', JSON.stringify({ followup: false }));
  assert.equal((await fu.followupTick(noon + DAY, { force: true })).asked, 0);
  db.setSetting('bots.reminders', JSON.stringify({}));
});

/* ---- «Ещё актуально?» только когда ход за клиентом (решение владельца 01.01.2027) ---- */

const { addStatusEvent } = await import('../src/vehicleStatus.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { setDayOff } = await import('../src/daysOff.js');
const { remindersTick, saveReminderSettings } = await import('../src/botReminders.js');

test('ход за нами: клиент задал вопрос и ждёт менеджера — «ещё актуальна?» не спрашиваем и «не ответил» не ставим', async () => {
  const r = quietRequest(9401, { kind: 'question', model: null, dateFrom: null, dateTo: null, comment: 'Client wants to swap the bike', priority: 'urgent' });
  tgSent.length = 0;
  for (const h of [0, 25, 50]) await fu.followupTick(noon + h * HOUR, { force: true });
  assert.equal(asked().filter((m) => String(m.chat_id) === '9401').length, 0);
  assert.deepEqual(notesOf(r.id), []);
  assert.equal(db.getRequest(r.id).archived_at, null);
  // Спросили ещё старой версией: молчание клиента — не отказ, ждёт он нас
  db.raw.prepare("INSERT INTO request_notes (request_id, at, by_name, kind, text) VALUES (?, ?, 'Бот', 'fu_ask', '1')").run(r.id, iso(noon - 3 * DAY));
  await fu.followupTick(noon + 51 * HOUR, { force: true });
  assert.equal(db.getRequest(r.id).archived_at, null);
  // Менеджер ответил, клиент замолчал: ни модели, ни дат — спросить не о чем, общего вопроса «аренда техники» нет
  chats.logOut({ key: 'tg:9401', text: 'Сделаем завтра', who: 'manager', by: { email: 'm@example.com', name: 'Test Manager' } });
  const at = Date.now() + 26 * HOUR;
  await fu.followupTick(at, { force: true });
  assert.equal(asked().filter((m) => String(m.chat_id) === '9401').length, 0);
});

test('клиент уже с нашей техникой: аренда оформлена до заявки — не спрашиваем ни по заявке, ни по чату', async () => {
  const BOSS = { email: 'owner@example.com', name: 'Owner Test' };
  const v = saveVehicle({ plate: '9402', type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350' }, BOSS.email);
  addStatusEvent(v, { kind: 'rent', from: day(-1), to: day(4), clientName: 'Test Dan', clientPhone: '+66 80 000 9402' }, BOSS);
  const r = quietRequest(9402, { clientPhone: '+66 80 000 9402', clientName: 'Test Dan' });
  db.raw.prepare('UPDATE bot_chats SET phone = ? WHERE chat_key = ?').run('66800009402', 'tg:9402');
  // Заявка новее аренды
  db.raw.prepare('UPDATE vehicle_events SET at = ? WHERE plate_key = ?').run(iso(noon - 3 * DAY), '9402');
  tgSent.length = 0;
  for (const h of [0, 25, 50]) await fu.followupTick(noon + h * HOUR, { force: true });
  assert.equal(asked().filter((m) => String(m.chat_id) === '9402').length, 0);
  assert.equal(db.getRequest(r.id).archived_at, null);
  // То же в чате без заявки: бот показал варианты, клиент замолчал — но он уже катается
  saveReminderSettings({ nudge: true });
  for (const [id, phone] of [[9403, '66800009402'], [9404, '66800009404']]) {
    const key = `tg:${id}`;
    chats.logClientIn({ channel: 'telegram', key, address: String(id), name: 'Test Dan', text: 'а кофр есть?' });
    chats.logOut({ key, text: 'Вот варианты', who: 'bot' });
    db.raw.prepare('UPDATE bot_chats SET last_at = ?, last_client_at = ?, phone = ? WHERE chat_key = ?').run(iso(noon - 5 * HOUR), iso(noon - 5 * HOUR), phone, key);
    db.saveSession(key, { step: 'dates', vehicleType: 'scooter' });
  }
  tgSent.length = 0;
  await remindersTick(noon, { force: true });
  assert.deepEqual(tgSent.filter((m) => m.method === 'sendMessage').map((m) => String(m.chat_id)), ['9404'], 'спросили только того, кто без техники');
});

test('«жду ответа» в закрытый день: называем день, когда откроемся, а не «в ближайшее время»', () => {
  const t0 = Date.parse(`${day(5)}T11:22:00+07:00`);
  assert.equal(fu.nextOpen(t0), null, 'рабочий день, рабочее время');
  assert.equal(fu.nextOpen(Date.parse(`${day(5)}T20:00:00+07:00`)), day(6), 'вечером — завтра');
  assert.equal(fu.nextOpen(Date.parse(`${day(5)}T07:00:00+07:00`)), day(5), 'рано утром — сегодня');
  setDayOff(day(5)); setDayOff(day(6));
  assert.equal(fu.nextOpen(t0), day(7), 'два выходных подряд');
  assert.equal(fu.nextOpen(Date.parse(`${day(4)}T21:00:00+07:00`)), day(7), 'вечер накануне выходных');
  setDayOff(day(5), false); setDayOff(day(6), false);
});

after(() => tgServer.close());
