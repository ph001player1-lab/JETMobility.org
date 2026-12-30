// Бот пишет клиенту сам в WhatsApp — пять правил, чтобы не словить бан номера (решение владельца 24.12):
// одно сообщение без ответа, только свежим (3 дня), не дошло за сутки — молчим, лимит 5 в час и 15 в день,
// «не пишите мне» — никогда. Данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
const sent = [];
let fail = null;
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    if (rq.url === '/send') sent.push({ ...JSON.parse(raw || '{}'), id: `au${sent.length + 1}` });
    rs.writeHead(fail ? fail[0] : 200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify(fail ? { error: fail[1] } : { id: `au${sent.length}` }));
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.TELEGRAM_BOT_TOKEN;
after(() => { stub.close(); stub.closeAllConnections?.(); });

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const chats = await import('../src/botChats.js');
const fu = await import('../src/requestFollowup.js');
const snatched = await import('../src/requestSnatched.js');
const auto = await import('../src/autoSend.js');
const { asksStop } = await import('../src/stopText.js');
const { upcomingReminders } = await import('../src/botReminders.js');
const { MIGRATIONS } = await import('../src/migrations.js');
const { deliveredIds } = await import('../../wabot/src/acks.js');
const { bangkokDay } = await import('../src/util.js');

const { Readable } = await import('node:stream');
const wabot = await import('../src/wabot.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { remindersTick } = await import('../src/botReminders.js');

/** Запрос от бота WhatsApp к серверу (внутренний адрес) */
async function fromBot(path, body) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json', 'x-internal-secret': 'test' } });
  let status = 0;
  const res = { headersSent: false, setHeader() {}, writeHead(c) { status = c; return res; }, end() {} };
  await wabot.handleWabotInternal(req, res, new URL(`http://x${path}`));
  return status;
}
db.setSetting('wabot_settings', JSON.stringify({ mode: 'on' }));
await fromBot('/internal/wabot/status', { connected: true, status: 'connected' });

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const now = Date.now();
const day = (n) => bangkokDay(now + n * DAY);
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const keyOf = (n) => `wa:1000000${n}`;
const chatOf = (n) => chats.chatByKey(keyOf(n));
const jid = (n) => `1000000${n}@s.whatsapp.net`;
const notes = (id) => db.raw.prepare("SELECT kind FROM request_notes WHERE request_id = ? AND kind LIKE 'fu_%' ORDER BY id").all(id).map((x) => x.kind);
const lostNote = (id) => db.raw.prepare('SELECT lost_note FROM request_stages WHERE request_id = ?').get(id)?.lost_note;
/** Сообщение бота в прошлом: at, доставлено ли */
const botSaid = (n, at, { kind = null, delivered = false, id = null } = {}) => {
  chats.logOut({ key: keyOf(n), text: 'test', who: 'bot', extId: id || `x${n}-${at}`, auto: kind });
  run('UPDATE bot_messages SET at = ?, delivered_at = ? WHERE id = (SELECT MAX(id) FROM bot_messages)', iso(at), delivered ? iso(at + 1000) : null);
};
function wrote(n, ago) {
  chats.logClientIn({ channel: 'whatsapp', key: keyOf(n), address: jid(n), name: 'Test Ann', phone: `1000000${n}`, text: 'хочу MG3' });
  run('UPDATE bot_chats SET last_at = ?, last_client_at = ? WHERE chat_key = ?', iso(now - ago), iso(now - ago), keyOf(n));
  db.setChatLanguage(keyOf(n), 'ru');
}
function quiet(n, ago = 25 * HOUR) {
  wrote(n, ago);
  const r = db.createRequest({ channel: 'whatsapp', clientChatId: jid(n), clientPhone: `+1000000${n}`, clientName: 'Test Ann', vehicleType: 'car', model: 'MG3 (2023)', dateFrom: day(5), dateTo: day(30), lang: 'ru' });
  run('UPDATE requests SET created_at = ? WHERE id = ?', iso(now - ago), r.id);
  return db.getRequest(r.id);
}
const reset = () => {
  for (const r of db.listActiveRequests()) run('UPDATE requests SET archived_at = ? WHERE id = ?', iso(now), r.id);
  run('DELETE FROM bot_messages');
  db.setSetting('wa.delivered_since', '');
  sent.length = 0;
};
const tick = (at = now) => fu.followupTick(at, { force: true });

test('правило 1: один вопрос, второго нет; двое суток тишины — «Отказ» и архив; написал — снова в работе', async () => {
  reset();
  const r = quiet(2001);
  assert.equal((await tick()).asked, 1);
  assert.equal(sent.length, 1);
  assert.equal(chats.lastAuto(keyOf(2001)).kind, 'followup');
  assert.equal(auto.autoStop(chatOf(2001), 'offer', now + HOUR), 'unanswered', '«вариант заняли» вторым сообщением не уйдёт');
  assert.equal(snatched.botWillOffer(r), false);
  assert.deepEqual(await tick(now + 26 * HOUR), { asked: 0, archived: 0, passed: 0 });
  assert.equal((await tick(now + 49 * HOUR)).archived, 1);
  assert.equal(sent.length, 1);
  assert.match(lostNote(r.id), /не ответил на вопрос бота/);
  const out = [];
  await fu.followupText({ key: keyOf(2001), channel: 'whatsapp', ui: { send: async (x) => out.push(x) } }, 'машина ещё есть?');
  assert.equal(db.getRequest(r.id).archived_at, null);
});

test('правило 1: другой вопрос бота уже без ответа — «ещё актуальна?» не шлём, через двое суток — архив', async () => {
  reset();
  const fresh = quiet(2002, 30 * HOUR);
  botSaid(2002, now - 26 * HOUR, { kind: 'nudge' });
  const old = quiet(2003, 60 * HOUR);
  botSaid(2003, now - 50 * HOUR, { kind: 'offer' });
  const res = await tick();
  assert.equal(res.asked, 0);
  assert.equal(res.archived, 1);
  assert.equal(db.getRequest(fresh.id).archived_at, null);
  assert.ok(db.getRequest(old.id).archived_at);
});

test('один вопрос за разговор: ответил и замолчал — второй раз не спрашиваем, заявку не закрываем; отказался — не спрашиваем', async () => {
  reset();
  // Спросили, клиент ответил «ещё выбираю» и снова молчит двое суток (было 27–29.12: один вопрос три раза)
  const asked = quiet(2011, 50 * HOUR);
  botSaid(2011, now - 80 * HOUR, { kind: 'followup', delivered: true });
  // Уже нашёл — написал сам, до всякого вопроса
  const refused = quiet(2012, 30 * HOUR);
  run("UPDATE bot_messages SET text = 'Спасибо, уже нашол', at = ? WHERE chat_key = ? AND who = 'client'", iso(now - 30 * HOUR), keyOf(2012));
  const first = quiet(2013, 30 * HOUR);
  const res = await tick();
  assert.equal(res.asked, 1, 'спросили только того, кого ещё не спрашивали');
  assert.equal(chats.lastAuto(keyOf(2013))?.kind, 'followup');
  assert.equal(res.archived, 0);
  for (const r of [asked, refused, first]) assert.equal(db.getRequest(r.id).archived_at, null);
  assert.equal((await tick(now + 3 * HOUR)).asked, 0);
});

test('правило 2: клиент молчит больше 3 дней — не пишем и не закрываем', async () => {
  reset();
  const r = quiet(2004, 73 * HOUR);
  assert.deepEqual(await tick(), { asked: 0, archived: 0, passed: 0 });
  assert.equal(auto.autoStop(chatOf(2004), 'nudge', now), 'stale');
  assert.equal(auto.isStale(chatOf(2004), now), true);
  assert.equal(snatched.botWillOffer(r), false);
  assert.equal(db.getRequest(r.id).archived_at, null);
  assert.equal(auto.autoStop(chatOf(2004), 'return', now), null, 'напоминание о возврате — можно: клиент ждёт события');
});

test('правило 3: не дошло за сутки — молчим; если доставка не работает у всех или дошло — это не отказ клиента', async () => {
  reset();
  const r = quiet(2005, 40 * HOUR);
  wrote(2006, 40 * HOUR);
  botSaid(2005, now - 30 * HOUR, { id: 'lost1' });
  assert.equal(chats.quietOf(chatOf(2005), now), null, 'бот ещё не сообщал о доставке — судить рано');
  db.setSetting('wa.delivered_since', iso(now - 60 * HOUR));
  assert.equal(chats.quietOf(chatOf(2005), now), null, 'никому не дошло — дело в связи');
  botSaid(2006, now - 20 * HOUR, { delivered: true });
  assert.equal(chats.quietOf(chatOf(2005), now).why, 'undelivered');
  assert.equal(chats.chatView(chatOf(2005)).quiet.why, 'undelivered', 'сотрудник видит');
  assert.deepEqual(await tick(), { asked: 0, archived: 0, passed: 0 });
  assert.equal(auto.autoStop(chatOf(2005), 'pickup', now), 'undelivered');
  assert.equal(await fromBot('/internal/wabot/delivered', { ids: ['lost1', 'нет такого'] }), 200);
  assert.equal(chats.quietOf(chatOf(2005), now), null, 'дошло — отметка снята');
  assert.equal(chats.markDelivered(['lost1']), 0);
  assert.equal((await tick()).asked, 1);
  assert.equal(notes(r.id).length, 1);
});

test('правило 3: спросили, а вопрос не дошёл — заявку не закрываем как «не ответил»', async () => {
  reset();
  const r = quiet(2007, 60 * HOUR);
  botSaid(2007, now - 50 * HOUR, { kind: 'followup' });
  run("INSERT INTO request_notes (request_id, at, kind, text) VALUES (?, ?, 'fu_ask', '1')", r.id, iso(now - 50 * HOUR));
  db.setSetting('wa.delivered_since', iso(now - 80 * HOUR));
  botSaid(2006, now - 20 * HOUR, { delivered: true });
  assert.equal((await tick()).archived, 0);
  assert.equal(db.getRequest(r.id).archived_at, null);
});

test('правило 4: не больше 5 в час и 15 в день, напоминания о выдаче в счёт не идут', async () => {
  reset();
  for (let i = 0; i < 7; i += 1) quiet(2100 + i);
  assert.equal((await tick()).asked, 5);
  assert.equal(sent.length, 5);
  assert.equal(auto.autoStop(chatOf(2106), 'followup', now), 'limit');
  assert.equal(auto.autoAllowed(chatOf(2106), 'offer', now), true, 'лимит на час пройдёт — сотруднику говорим «бот напишет»');
  assert.equal(auto.autoStop(chatOf(2106), 'return', now), null);
  // День: 15 вопросов с начала суток по Пхукету
  run('DELETE FROM bot_messages');
  const noon = Date.parse(`${bangkokDay(now)}T18:00:00+07:00`);
  for (let i = 0; i < 14; i += 1) botSaid(2006, noon - 5 * HOUR + i * 60000, { kind: 'nudge' });
  botSaid(2006, noon - 5 * HOUR, { kind: 'return' });
  botSaid(2006, noon - 25 * HOUR, { kind: 'nudge' });
  wrote(2200, 0);
  run('UPDATE bot_chats SET last_client_at = ? WHERE chat_key = ?', iso(noon - 2 * HOUR), keyOf(2200));
  assert.equal(auto.autoStop(chatOf(2200), 'followup', noon), null);
  botSaid(2006, noon - 4 * HOUR, { kind: 'offer' });
  assert.equal(auto.autoStop(chatOf(2200), 'followup', noon), 'limit');
});

test('два обхода сразу — одному клиенту одно сообщение; сбой отправки — повтор не раньше чем через сутки', async () => {
  reset();
  wrote(2300, HOUR);
  let free;
  const wait = new Promise((ok) => { free = ok; });
  const first = auto.autoSend(keyOf(2300), 'followup', () => wait, now);
  assert.equal(await auto.autoSend(keyOf(2300), 'offer', () => assert.fail('второе не уходит'), now), 'busy');
  free();
  assert.equal(await first, null);

  const r = quiet(2301);
  fail = [500, 'boom'];
  assert.equal((await tick()).asked, 0);
  fail = null;
  assert.equal((await tick(now + 600000)).asked, 0, 'могло и уйти — сразу не повторяем');
  assert.equal(auto.autoStop(chatOf(2301), 'followup', now + 25 * HOUR), null);
  assert.equal(notes(r.id).length, 0);

  quiet(2302);
  fail = [409, 'not_connected'];
  await tick();
  fail = null;
  assert.equal((await tick(now + 600000)).asked, 1, 'бот был не на связи — точно не ушло, повторяем');
});

test('правило 5: «не пишите мне» — один короткий ответ, заметка в заявке, дальше бот сам не пишет никогда', async () => {
  reset();
  const r = quiet(2401);
  await tick();
  chats.logClientIn({ channel: 'whatsapp', key: keyOf(2401), address: jid(2401), name: 'Test Ann', phone: '10000002401', text: 'Не пишите мне больше' });
  const out = [];
  const chat = { key: keyOf(2401), channel: 'whatsapp', ui: { send: async (x) => out.push(x) } };
  assert.equal(await fu.followupText(chat, 'Не пишите мне больше'), true);
  assert.equal(out.length, 1);
  assert.match(out[0], /больше не будем писать вам первыми/);
  assert.equal(notes(r.id).at(-1), 'fu_stop');
  assert.equal(chats.quietOf(chatOf(2401)).why, 'stop');
  for (const kind of ['nudge', 'followup', 'offer', 'pickup', 'return']) assert.equal(auto.autoStop(chatOf(2401), kind), 'stop');
  // Клиент написал снова — отвечаем, но сами не начинаем
  chats.logClientIn({ channel: 'whatsapp', key: keyOf(2401), address: jid(2401), name: 'Test Ann', phone: '10000002401', text: 'есть скутер?' });
  assert.equal(chats.quietOf(chatOf(2401)).why, 'stop');
  assert.equal(await fu.followupText(chat, 'есть скутер?'), false);
  // Telegram — тоже
  chats.logClientIn({ channel: 'telegram', key: 'tg:2402', address: '2402', name: 'Test', text: 'stop' });
  assert.equal(auto.autoStop(chats.chatByKey('tg:2402'), 'followup'), 'stop');
});

test('напоминание о выдаче: молчащему — уходит, просил не писать — нет, и в списке «Завтра» видно почему', async () => {
  reset();
  const BY = { email: 'adm@test.dev', name: 'Test Admin' };
  for (const [i, n] of [[1, 2601], [2, 2602]]) {
    saveVehicle({ plate: `799${i}`, type: 'scooter', brand: 'Test', model: 'Test PCX', clientModel: 'Test PCX' }, 'test');
    addStatusEvent({ plate: `799${i}` }, { kind: 'reserve', from: day(1), to: day(6), clientName: 'Test Ann', clientPhone: `+1000000${n}` }, BY);
    wrote(n, 10 * DAY);
  }
  run('UPDATE bot_chats SET no_auto_at = ? WHERE chat_key = ?', iso(now), keyOf(2602));
  invalidateStatuses();
  invalidateFleet();
  const list = (await upcomingReminders(now)).filter((x) => /^799/.test(x.plate));
  assert.deepEqual(list.map((x) => [x.plate, x.status]).sort(), [['7991', 'planned'], ['7992', 'stop']]);
  db.setSetting('bots.reminders', JSON.stringify({ pickup: true, nudge: false }));
  assert.equal(await remindersTick(now, { force: true }), 1);
  assert.deepEqual(sent.map((m) => m.to), [jid(2601)]);
  assert.equal(chats.lastAuto(keyOf(2601)).kind, 'pickup');
  assert.equal(await remindersTick(now, { force: true }), 0, 'на одну выдачу — одно напоминание');
});

test('слова «не пишите»: просьба — да, обычная речь — нет', () => {
  for (const s of ['Стоп', 'stop', 'STOP!', 'Stop, please', 'не пишите мне', 'Больше не пишите, пожалуйста', 'не надо мне писать', 'Мне больше не пишите', 'перестаньте мне писать!',
    'please stop messaging me', "don't text me", 'Don’t message me again', 'unsubscribe', 'отпишите меня', 'หยุดส่งข้อความ', 'อย่าทักมาอีก', '别再给我发消息', '退订']) assert.equal(asksStop(s), true, s);
  for (const s of ['', 'Stop Bar, Patong', 'non-stop 24h?', 'стоп-сигнал не горит', '100 км хватит', 'Хватит', 'не нужно присылать нам скутер, заберём сами', 'ไม่ต้องส่งมา เดี๋ยวไปรับเอง',
    'не пишите сумму в договоре', 'напишите мне', 'why did you stop?', 'не беспокойтесь, всё ок', 'больше не нужно']) assert.equal(asksStop(s), false, s);
});

test('бот WhatsApp: «доставлено» — только наши сообщения в личных чатах, две галочки и больше', () => {
  const u = (status, key = {}) => ({ key: { id: `m${status}`, fromMe: true, remoteJid: '1@s.whatsapp.net', ...key }, update: { status } });
  assert.deepEqual(deliveredIds([u(2), u(3), u(4), u(5, { remoteJid: '9@lid' }), u(3, { fromMe: false }), u(3, { remoteJid: '1@g.us' }), { key: { id: 'e', fromMe: true, remoteJid: '1@lid' }, update: {} }]), ['m3', 'm4', 'm5']);
  assert.deepEqual(deliveredIds(undefined), []);
});

test('миграция 79: прошлые вопросы бота помечены — на них правило «одно без ответа» тоже действует', () => {
  reset();
  const r = quiet(2501, 40 * HOUR);
  wrote(2502, 40 * HOUR);
  const at = now - 30 * HOUR;
  const say = (n, text, ms) => { chats.logOut({ key: keyOf(n), text, who: 'bot' }); run('UPDATE bot_messages SET at = ? WHERE id = (SELECT MAX(id) FROM bot_messages)', iso(ms)); };
  say(2501, 'Здравствуйте! 1️⃣ Да 2️⃣ Нет', at + 1500);
  say(2501, 'Ответ бота', at + 20 * 60000);
  run("INSERT INTO request_notes (request_id, at, kind, text) VALUES (?, ?, 'fu_ask', '1')", r.id, iso(at));
  say(2502, 'Подскажите, аренда ещё актуальна?', at);
  run("INSERT INTO bot_reminders (at, kind, ref, status) VALUES (?, 'nudge', ?, 'sent')", iso(at + 500), `nudge:${keyOf(2502)}:${iso(now - 40 * HOUR)}`);
  run('UPDATE bot_messages SET auto = NULL');
  MIGRATIONS.find((m) => m.version === 79).up(db.raw);
  const kinds = (n) => db.raw.prepare("SELECT auto FROM bot_messages WHERE chat_key = ? AND who = 'bot' ORDER BY id").all(keyOf(n)).map((x) => x.auto);
  assert.deepEqual(kinds(2501), ['followup', null]);
  assert.deepEqual(kinds(2502), ['nudge']);
  assert.equal(auto.unanswered(chatOf(2502)).kind, 'nudge');
});
