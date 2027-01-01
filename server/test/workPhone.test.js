// 📱 Рабочий телефон на автопилоте (решение владельца 01.01.2027): вторая линия WhatsApp. Ответ уходит с того же номера;
// выключен — ни слова, только память; человек взял телефон — бот молчит; поставщику и личным не пишет; в группе — только
// после «Так и отвечай». Имена, номера и модели выдуманные.
import fs from 'node:fs';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';
import { packHistory, historyRow } from '../../wabot/src/history.js';
import { unlinkReason } from '../../wabot/src/unlinked.js';
import { unfinished, isLinked, codeAlive, refusal, CODE_MS, CODE_QR_MS } from '../../wabot/src/pairing.js';

tempDataDir();
const json = (rq) => new Promise((ok) => { let raw = ''; rq.on('data', (c) => { raw += c; }); rq.on('end', () => { try { ok(JSON.parse(raw || '{}')); } catch { ok({}); } }); });
const serve = async (reply) => {
  const server = http.createServer(async (rq, rs) => {
    const [code, data] = await reply(rq.url, await json(rq));
    rs.writeHead(code, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify(data));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
};
const COMPANY = '66800000100';
const PHONE = '66800000200';
const OURS = '111@g.us';
/** Два модуля WhatsApp: номер компании и рабочий телефон. calls — что просил сервер */
const line = (name, status) => {
  const calls = [];
  return { calls, sent: () => calls.filter((c) => c.path === '/send'), url: serve(async (path, body) => {
    calls.push({ path, ...body });
    if (path === '/status') return [200, status()];
    if (path === '/media') return [200, { mime: 'image/jpeg', data: Buffer.from('jpg').toString('base64') }];
    if (path === '/pair') return [200, { code: 'ABCD1234' }];
    return [200, { id: `${name}${calls.length}`, ok: true }];
  }) };
};
let groups = [];
const main = line('main', () => ({ status: 'connected', groupId: OURS, me: { id: COMPANY }, members: [] }));
const work = line('work', () => ({ status: 'qr', qrSvg: '<svg/>', groups }));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = await main.url;
process.env.WORKPHONE_URL = await work.url;
const BLANK = { language: 'en', intent: 'answer', reply: '', outro: '', vehicleType: '', dateFrom: '', dateTo: '', wishes: '', options: [], model: '', heard: '', heardText: '',
  handover: '', handoverTime: '', handoverClient: '', managerNote: '', handoffReason: '', unknownQuestion: '', suspicion: '' };
const asked = [];
process.env.ANTHROPIC_BASE_URL = await serve(async (path, body) => {
  asked.push(body.messages?.[0]?.content?.map((c) => c.text || '').join('\n') || '');
  return [200, { id: 'msg', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 },
    content: [{ type: 'text', text: JSON.stringify({ ...BLANK, reply: `Hello from the bot ${asked.length}` }) }] }];
});
process.env.ANTHROPIC_API_KEY = 'key-test';

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const wabot = await import('../src/wabot.js');
const phone = await import('../src/workPhone.js');
const groupsMod = await import('../src/apGroups.js');
const ap = await import('../src/autopilot.js');
const ev = await import('../src/apEvents.js');
const { actions } = await import('../src/apRegistry.js');
const staffAnswers = await import('../src/apStaff.js');
const chats = await import('../src/botChats.js');
const access = await import('../src/access.js');
const { routeOf, tagged, lineKey } = await import('../src/waLine.js');
const { _burstTiming } = await import('../src/burst.js');
_burstTiming(5, 20);
db.setSetting('wabot_settings', JSON.stringify({ mode: 'on' }));

const BOSS = { email: 'owner@example.com', name: 'Owner Test', role: 'admin', roleId: 'owner', perms: [] };
access.saveStaff({ name: 'Test Courier', email: 'courier@example.com', roleId: 'courier', whatsapp: '66800000002', active: true }, 'test', { isAdminEmail: () => false });
let whoSays = async () => ({ kind: 'unclear', name: '', why: '' });
let whoAsked = [];
phone.setWho(async (text) => { whoAsked.push(text); return whoSays(text); });
let study = async () => ({ ours: true, about: 'Команда вилл, просит скутеры для гостей.', rule: 'Сразу наличие и цена.' });
groupsMod.setStudy(async (text) => study(text));
let answer = async () => ({ text: 'SKIP' });
const prompts = [];
staffAnswers.setStaffAi(async (args) => { prompts.push(args); return answer(args); });

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await pause(20); } return false; }
let answered = null;
async function from(path, body) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
  let status = 0;
  const res = { headersSent: false, setHeader() {}, writeHead(c) { status = c; return res; }, end(b) { answered = b ? JSON.parse(b) : null; } };
  await wabot.handleWabotInternal(req, res, new URL(`http://x/internal/wabot${path}`));
  return status;
}
let n = 0;
const jid = (p) => `${p}@s.whatsapp.net`;
const write = (p, text, more = {}) => from('/message', { line: 'work', kind: 'client', id: `W${++n}`, ts: new Date().toISOString(), jid: jid(p), phone: p, name: 'Test Guest', text, ...more });
const hand = (p, text, more = {}) => from('/message', { line: 'work', kind: 'manual', id: `H${++n}`, ts: new Date().toISOString(), jid: jid(p), phone: p, text, ...more });
const say = (g, text, more = {}) => from('/message', { line: 'work', kind: 'chatgroup', groupId: g, subject: 'Test Villas', id: `G${++n}`, ts: new Date().toISOString(), own: false, author: '66800000077', authorJid: jid('66800000077'), authorName: 'Test Ann', text, ...more });
const status = (more = {}) => from('/status', { line: 'work', connected: true, status: 'connected', me: { id: PHONE, lid: '555' }, groups, skip: [OURS], ...more });
const row = (sql, ...a) => db.raw.prepare(sql).get(...a);
const fresh = () => { main.calls.length = 0; work.calls.length = 0; asked.length = 0; whoAsked = []; prompts.length = 0; };
await from('/status', { connected: true, status: 'connected', groupId: OURS, me: { id: COMPANY }, members: [] });

test('адреса рабочего телефона помечены и уходят на свой модуль без пометки; номер компании — как раньше', () => {
  const t = tagged({ jid: jid('66800000010'), id: 'A1', quotedId: 'B1', text: 'work' });
  assert.deepEqual([t.jid, t.id, t.quotedId, t.text], [`work/${jid('66800000010')}`, 'work/A1', 'work/B1', 'work']);
  assert.equal(lineKey('66800000010', t.jid), 'wa:work:66800000010');
  assert.equal(lineKey('66800000010', jid('66800000010')), 'wa:66800000010');
  assert.deepEqual(routeOf({ to: t.jid, text: 'x', quoted: { id: 'work/B1' } }), { work: true, body: { to: jid('66800000010'), text: 'x', quoted: { id: 'B1' } } });
  assert.deepEqual(routeOf({ to: jid('66800000010'), text: 'x' }), { work: false, body: { to: jid('66800000010'), text: 'x' } });
});

test('прошлые переписки: конец каждого чата, старые первыми, без повторов и служебных', () => {
  const now = Date.now();
  const m = (chat, i, days, more = {}) => historyRow({ key: { remoteJid: chat, id: `${chat}${i}`, fromMe: i % 2 === 0 } }, { text: `t${i}`, ts: now - days * 86400000 + i * 1000, ...more });
  const rows = [...Array.from({ length: 50 }, (_, i) => m('a@s.whatsapp.net', i, 1)).reverse(), m('b@g.us', 1, 2), m('b@g.us', 1, 2), m('old@s.whatsapp.net', 1, 90)];
  assert.equal(historyRow({ key: { remoteJid: 'a@s.whatsapp.net', id: 'x' } }, { text: ' ', ts: now }), null);
  const packs = packHistory(rows, now, { days: 60, perChat: 40, batch: 100 });
  assert.equal(packs.length, 1);
  const a = packs[0].filter((x) => x.jid);
  assert.equal(a.length, 40);
  assert.deepEqual([a[0].text, a.at(-1).text], ['t10', 't49']);
  assert.equal(packs[0].filter((x) => x.groupId === 'b@g.us').length, 1);
  assert.equal(packHistory(rows, now, { days: 60, perChat: 40, batch: 15 }).length, 3);
});

test('история при привязке: берём всё, что отдал WhatsApp за год, и режем на пачки, которые сервер примет', () => {
  const now = Date.now();
  const m = (i, days, text) => historyRow({ key: { remoteJid: 'a@s.whatsapp.net', id: `m${i}`, fromMe: false } }, { text, ts: now - days * 86400000 + i });
  const rows = [m(1, 390, 'самое старое'), ...Array.from({ length: 1200 }, (_, i) => m(i + 2, 100, `длинный отчёт ${'ж'.repeat(1900)}`))];
  const packs = packHistory(rows, now);
  assert.equal(packs.flat().length, 1201);
  assert.equal(packs[0][0].text, 'самое старое');
  assert.ok(packs.every((p) => p.length <= 200 && Buffer.byteLength(JSON.stringify({ line: 'work', items: p })) < 256 * 1024));
});

test('код привязки: незаконченная запись стирается, готовая — нет; просроченный код не показываем', () => {
  const now = Date.parse('2027-01-01T05:00:00Z');
  assert.equal(unfinished({ me: { id: 'x', name: '~' } }), true);
  assert.equal(isLinked({ me: { id: 'x', name: '~' } }), false);
  assert.equal(isLinked({ me: { id: 'x', name: '~' }, account: {} }), true);
  assert.equal(isLinked({ me: { id: 'x', name: 'Jet Mobility' } }), true);
  assert.equal(isLinked(null), false);
  assert.equal(codeAlive(new Date(now + 1000).toISOString(), now), true);
  assert.equal(codeAlive(new Date(now - 1000).toISOString(), now), false);
  assert.equal(codeAlive(null, now), false);
  // Код живёт дольше, чем одно старое соединение со сменой QR раз в 20 секунд (160 с)
  assert.ok(CODE_MS <= 180 * 1000 && CODE_QR_MS * 6 > CODE_MS * 2);
});

test('не привязан — автопилот не включается; привязали номер компании — отвязываем и зовём человека', async () => {
  assert.throws(() => ap.setModule('phone', true, BOSS), (e) => e.code === 'not_ready');
  await status({ me: { id: COMPANY } });
  assert.ok(work.calls.some((c) => c.path === '/logout'));
  assert.ok(ev.eventByKey('phone:same'));
  assert.equal(phone.linked(), false);
  await status();
  assert.equal(phone.linked(), true);
  assert.equal(ev.eventByKey('phone:same'), null);
});

test('группы номера компании телефон не слушает: список уходит в модуль', async () => {
  fresh();
  await status({ skip: [] });
  assert.deepEqual(work.calls.find((c) => c.path === '/skip')?.groups, [OURS]);
  await say(OURS, 'ADV 350 available?');
  assert.equal(row('SELECT COUNT(*) n FROM wp_messages').n, 0);
});

test('автопилот выключен: сообщения только запоминаем, никому не пишем и в диалоги не добавляем', async () => {
  fresh();
  await from('/history', { line: 'work', items: [{ id: 'OLD1', ts: new Date(Date.now() - 3 * 86400000).toISOString(), own: false, jid: jid('66800000011'), phone: '66800000011', name: 'Parts Shop', text: 'Brake pads are ready' },
    { id: 'OLD2', ts: new Date(Date.now() - 3 * 86400000 + 1000).toISOString(), own: true, jid: jid('66800000011'), phone: '66800000011', text: 'Ok, how much?' }] });
  await write('66800000010', 'Hi, is a scooter free?');
  assert.deepEqual(answered, { ok: true, read: false });
  await hand('66800000010', 'Yes, come today');
  await pause(80);
  assert.equal(main.sent().length + work.sent().length, 0);
  assert.equal(chats.chatByKey('wa:work:66800000010'), null);
  assert.equal(row('SELECT COUNT(*) n FROM wp_messages').n, 4);
});

test('новый человек: отвечает бот — с рабочего телефона, и помнит прошлый разговор', async () => {
  fresh();
  ap.setModule('phone', true, BOSS);
  // Разговор из прошлого теста вёл человек только что — это другой номер, новый
  await write('66800000012', 'Hello, how much is a scooter?');
  assert.equal(answered.read, true);
  assert.ok(await until(() => work.sent().length === 1), 'ответ ушёл');
  assert.equal(main.sent().length, 0, 'номер компании молчит');
  assert.equal(work.sent()[0].to, jid('66800000012'), 'адрес без пометки');
  assert.equal(whoAsked.length, 0, 'новому человеку ИИ-разбор не нужен');
  const c = chats.chatByKey('wa:work:66800000012');
  assert.equal(c.address, `work/${jid('66800000012')}`);
  assert.equal(chats.chatView(c).line, 'work');
});

test('поставщик и личное: один раз читает ИИ, бот молчит, на пульте — вопрос; «Это клиент» — отвечает', async () => {
  fresh();
  whoSays = async () => ({ kind: 'supplier', name: 'Parts Shop', why: 'Продаёт нам запчасти.' });
  await write('66800000011', '1,200 thb, when do you pay?', { name: 'Parts Shop' });
  assert.equal(answered.read, false);
  await write('66800000011', 'Hello?');
  await pause(80);
  assert.equal(work.sent().length, 0);
  assert.equal(whoAsked.length, 1, 'второй раз не спрашиваем');
  assert.match(whoAsked[0], /They: Brake pads[\s\S]*We: Ok, how much/);
  const e = ev.eventByKey('phone:who:wa:work:66800000011');
  assert.match(e.title, /поставщик/);
  await actions.get('phonewho')({ event: e, value: 'client', who: { name: 'Owner Test' } });
  await write('66800000011', 'Do you have a car for tomorrow?');
  assert.ok(await until(() => work.sent().length === 1));
  assert.match(asked.join('\n'), /Brake pads/, 'бот видит разговор до него');
});

const waitOf = (p) => ev.liveEvents().find((e) => e.kind === 'phone_wait' && e.chatKey === `wa:work:${p}`) || null;
const soon = () => Date.now() + phone.HUMAN_MS + 1000;

test('человек ответил с телефона — бот молчит; промолчал 20 минут — вопрос диспетчеру, а не ответ бота', async () => {
  fresh();
  const p = '66800000012';
  await hand(p, 'I am Jack, I will check for you');
  assert.equal(chats.heldBy(`wa:work:${p}`)?.email, 'work-phone');
  await write(p, 'Thank you, and the deposit?');
  await pause(80);
  assert.equal(work.sent().length, 0);
  assert.equal(await phone.humanTick(Date.now() + 5 * 60000), 0, 'рано');
  assert.equal(await phone.humanTick(soon()), 1);
  await pause(80);
  assert.equal(work.sent().length, 0, 'сам бот не влезает');
  const e = waitOf(p);
  assert.match(e.text, /I am Jack[\s\S]*and the deposit/);
  assert.deepEqual(e.data.acts.map((x) => x.act), ['phonebot', 'noreply']);
  assert.equal(await phone.humanTick(soon()), 0, 'второй раз не спрашиваем');
  // «Пусть ответит бот»: ответил, дальше разговор за ним
  asked.length = 0;
  assert.match(await actions.get('phonebot')({ event: e, value: '1', who: { name: 'Owner Test' } }), /Отвечает бот/);
  assert.ok(await until(() => work.sent().length === 1));
  assert.match(asked.join('\n'), /deposit/);
  assert.equal(chats.heldBy(`wa:work:${p}`), null);
  assert.equal(waitOf(p), null);
  await write(p, 'And is a helmet included?');
  assert.ok(await until(() => work.sent().length === 2), 'бот продолжает сам');
  // Человек снова взял телефон — снова ведёт он
  await hand(p, 'Helmets are free');
  await write(p, 'Can I get two helmets?');
  await pause(80);
  assert.equal(work.sent().length, 2);
  assert.equal(await phone.humanTick(soon()), 1);
  // Человек ответил сам — вопрос снялся
  await hand(p, 'Sure, two');
  assert.equal(await phone.humanTick(soon()), 0);
  assert.equal(waitOf(p), null);
});

test('ответ бота долетел уже после новых слов клиента: слова всё равно ждут ответа; настоящий ответ позже — не ждут', async () => {
  fresh();
  const p = '66800000016', key = `wa:work:${p}`;
  phone.setKind(key, 'client');
  await hand(p, 'Helmets are free');
  await write(p, 'Can I get two helmets?');
  assert.ok(await until(() => row("SELECT 1 FROM bot_messages WHERE chat_key = ? AND who = 'client'", key)));
  chats.logOut({ key, text: 'Hello from the bot' });
  assert.equal(row('SELECT last_who FROM bot_chats WHERE chat_key = ?', key).last_who, 'bot');
  assert.equal(await phone.humanTick(soon()), 1);
  assert.match(waitOf(p).text, /two helmets/);
  db.raw.prepare("INSERT INTO bot_messages (chat_key, at, who, text) VALUES (?, ?, 'bot', 'Yes, two helmets are free')").run(key, new Date(Date.now() + 90000).toISOString());
  assert.equal(await phone.humanTick(soon()), 0);
  assert.equal(waitOf(p), null);
});

test('«Ok sir», «Thank you» после человека ответа не ждут; «ok» на его вопрос — ждёт', async () => {
  fresh();
  const p = '66800000013';
  await write(p, 'Hello, is the bike ready?');
  await until(() => work.sent().length === 1);
  await hand(p, 'We will bring it at 5 pm');
  await write(p, 'Ok sir');
  await write(p, 'Thank you');
  await pause(80);
  assert.equal(await phone.humanTick(soon()), 0);
  assert.equal(waitOf(p), null);
  await hand(p, 'Is 6 pm fine for you?');
  await write(p, 'ok sir');
  assert.equal(await phone.humanTick(soon()), 1);
  assert.ok(waitOf(p));
  await actions.get('noreply')({ event: waitOf(p), value: '1', who: { name: 'Owner Test' } });
  assert.equal(await phone.humanTick(soon()), 0, 'ответ не нужен — больше не спрашиваем');
  assert.equal(work.sent().length, 1);
});

test('человек писал днём, клиент ответил через три часа: бот всё равно сначала спрашивает; вчера — отвечает сам', async () => {
  fresh();
  const p = '66800000014', key = `wa:work:${p}`;
  const noon = Date.parse(`${new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10)}T12:00:00+07:00`);
  const put = (at) => db.raw.prepare("INSERT INTO wp_messages (id, chat, at, who, text) VALUES (?, ?, ?, 'we', 'See you later')").run(`x${at}`, key, new Date(at).toISOString());
  put(noon);
  assert.ok(phone.humanLeads(key, noon + 5 * 3600000), 'тот же день');
  assert.ok(phone.humanLeads(key, noon + 90 * 60000));
  assert.equal(phone.humanLeads(key, noon + 13 * 3600000), null, 'уже следующий день');
  assert.equal(phone.humanLeads(key, noon + 5 * 3600000, 0), null, 'коллеге — два часа');
});

test('после человека бот не здоровается, не представляется и не пишет «офис закрыт»', async () => {
  const { talking, humanTalk } = await import('../src/botOutgoing.js');
  const { hoursNote } = await import('../src/client.js');
  const p = '66800000015', key = `wa:work:${p}`;
  const night = Date.parse('2027-03-10T22:30:00+07:00');
  assert.ok(hoursNote(key, 'en', '', { now: night }));
  db.raw.prepare("INSERT INTO wp_messages (id, chat, at, who, text) VALUES ('hb1', ?, ?, 'we', 'I will check')").run(key, new Date().toISOString());
  assert.equal(humanTalk(key), true);
  assert.equal(talking(key), true);
  assert.equal(humanTalk(`wa:${p}`), false, 'номер компании — как раньше');
  // Человек писал за полчаса до этого вечера (не «сегодня в 22:30»: после полуночи это был бы завтрашний разговор)
  db.raw.prepare("INSERT INTO wp_messages (id, chat, at, who, text) VALUES ('hb2', ?, ?, 'we', 'See you tomorrow')").run(key, new Date(night - 30 * 60000).toISOString());
  assert.equal(hoursNote(key, 'en', '', { now: night }), '');
});

test('человек начал разговор раньше, чем клиент написал боту: в свежий разговор бот не влезает', async () => {
  fresh();
  const p = '66800000010';
  await hand(p, 'Your bike is ready, see you at 5');
  assert.equal(chats.chatByKey(`wa:work:${p}`), null, 'сам бот чат не заводит');
  whoSays = async () => ({ kind: 'client', name: '', why: '' });
  await write(p, 'Great, where is the office?');
  await pause(80);
  assert.equal(work.sent().length, 0);
  assert.equal(chats.heldBy(`wa:work:${p}`)?.email, 'work-phone');
});

test('сотрудник пишет на рабочий телефон: отвечаем как коллеге; заявки и «передал команде» нет; два бота не переписываются', async () => {
  fresh();
  answer = async () => ({ text: 'UNSURE: нет данных о чехле' });
  await write('66800000002', 'Do we have a phone holder for tomorrow?', { name: 'Courier' });
  assert.ok(await until(() => prompts.length === 1));
  await pause(60);
  assert.equal(work.sent().length, 0);
  assert.equal(row('SELECT COUNT(*) n FROM requests').n, 0);
  assert.ok(ev.liveEvents().some((e) => e.kind === 'staff_ask'), 'вопрос на пульте');
  await write(COMPANY, 'Hello! How can I help?');
  await pause(60);
  assert.equal(work.sent().length, 0);
  assert.equal(chats.chatByKey(`wa:work:${COMPANY}`), null);
});

const G = '222@g.us';
const W = `work/${G}`;
test('новая группа: до «Так и отвечай» — ни слова; потом отвечает по указанию, без госномеров', async () => {
  fresh();
  groups = [{ id: G, subject: 'Test Villas', size: 4 }];
  await status();
  await say(G, 'Good morning');
  await say(G, 'Any scooter free on 5 January?');
  const t0 = Date.now();
  assert.equal(await groupsMod.groupsTick(t0 + 60000), 0);
  assert.equal(work.sent().length, 0);
  const e = ev.eventByKey(`phone:group:${W}`);
  assert.match(e.title, /«Test Villas», людей: 4/);
  assert.match(e.text, /Предлагаю отвечать так/);
  await actions.get('phonegroup')({ event: e, value: 'own:Отвечай по-английски, цену сразу', who: { name: 'Owner Test' } });
  assert.equal(row('SELECT state, rule FROM wp_groups WHERE id = ?', W).rule, 'Отвечай по-английски, цену сразу');
  // Вопрос, заданный до решения, уже прошёл: отвечаем только на новое
  assert.equal(await groupsMod.groupsTick(t0 + 120000), 0);
  answer = async () => ({ text: 'Yes, we have scooters. For which dates?' });
  await say(G, 'Do you have a scooter for my guest?');
  assert.equal(await groupsMod.groupsTick(Date.now() + 10000), 0, 'ждём, пока договорят');
  assert.equal(await groupsMod.groupsTick(Date.now() + 60000), 1);
  assert.equal(work.sent()[0].to, G);
  assert.match(prompts.at(-1).system, /«Test Villas»[\s\S]*Отвечай по-английски/);
  assert.match(prompts.at(-1).system, /Never show plate numbers/);
  // Вопрос пришёл, пока бот отвечал: не теряется
  await say(G, 'And a helmet included?');
  assert.equal(await groupsMod.groupsTick(Date.now() + 60000), 1);
});

test('в группе ответили с телефона или говорят между собой — бот молчит; не знает — пульт, ответ владельца уходит в группу', async () => {
  fresh();
  answer = async () => ({ text: 'Yes' });
  await say(G, 'Is the car clean?');
  await say(G, 'Yes, all good', { own: true, author: null, authorJid: null });
  await say(G, '@66800000055 are you coming?');
  await say(G, 'ok thanks');
  assert.equal(await groupsMod.groupsTick(Date.now() + 60000), 0);
  assert.equal(prompts.length, 0);
  // Отметили наш телефон (по внутреннему номеру WhatsApp) — это к нам
  await say(G, '@555 can you hold a scooter for us?');
  answer = async () => ({ text: 'UNSURE: просят придержать скутер' });
  assert.equal(await groupsMod.groupsTick(Date.now() + 60000), 0);
  assert.equal(prompts.length, 1);
  const e = ev.liveEvents().find((x) => x.key?.startsWith('phone:ask:'));
  assert.match(e.text, /придержать/);
  const r = await actions.get('phonesay')({ event: e, value: 'own:Yes, until 6 pm', who: { name: 'Owner Test' } });
  assert.equal(r, 'Отправил.');
  assert.equal(work.sent().at(-1).to, G);
  assert.equal(ev.liveEvents().some((x) => x.id === e.id), false);
});

test('посторонняя группа: бот молчит и никого не спрашивает; в списке её видно, включить можно', async () => {
  fresh();
  study = async () => ({ ours: false, about: 'Чат соседей по дому.', rule: '' });
  groups = [...groups, { id: '333@g.us', subject: 'Neighbours', size: 40 }];
  await status();
  await say('333@g.us', 'Who took my parking?', { subject: 'Neighbours' });
  await say('333@g.us', 'Not me', { subject: 'Neighbours' });
  await groupsMod.groupsTick(Date.now() + 60000);
  assert.equal(ev.eventByKey('phone:group:work/333@g.us'), null);
  const list = groupsMod.groupsView(groups.map((g) => ({ ...g, id: `work/${g.id}` })));
  assert.deepEqual(list.map((g) => [g.subject, g.state]), [['Test Villas', 'on'], ['Neighbours', 'off']]);
  groupsMod.groupSet({ id: 'work/333@g.us', state: 'on', rule: 'Только про аренду' }, BOSS);
  assert.equal(row("SELECT state FROM wp_groups WHERE id = 'work/333@g.us'").state, 'on');
  assert.throws(() => groupsMod.groupSet({ id: '333@g.us', state: 'on' }, BOSS), (x) => x.code === 'unknown_group');
});

test('номер отвязали на самом телефоне: автопилот перестаёт работать, на пульте — красное; остановили автопилот — молчим', async () => {
  fresh();
  ap.setStopped(true, BOSS);
  await write('66800000012', 'Are you there? Need a car today');
  await pause(80);
  assert.equal(work.sent().length, 0);
  ap.setStopped(false, BOSS);
  await status({ connected: false, status: 'idle', me: null });
  assert.equal(phone.linked(), false);
  assert.equal(ap.isOn('phone'), false);
  assert.equal(ev.eventByKey('phone:down').level, 'red');
  await write('66800000012', 'Hello?');
  await pause(80);
  assert.equal(work.sent().length, 0);
});

test('почему отвязался: код и слова WhatsApp доходят до пульта, номеров в них нет', async () => {
  fresh();
  await status();
  const off = (type) => unlinkReason({ message: 'Stream Errored (conflict)', output: { statusCode: 401 }, data: { tag: 'stream:error', content: [{ tag: 'conflict', attrs: { type } }] } });
  assert.deepEqual([off('device_removed').code, off('device_removed').type], [401, 'device_removed']);
  const login = unlinkReason({ message: 'Connection Failure', output: { statusCode: 401 }, data: { reason: '401', location: 'atn', phone: '66800000200' } });
  assert.match(login.reason, /Connection Failure.*reason 401.*location atn/);
  assert.ok(!JSON.stringify(login).includes('66800000200'), 'номера в причине нет');
  assert.equal(unlinkReason(undefined).code, null, 'причины нет — не падаем');
  await status({ connected: false, status: 'idle', me: null, unlinked: off('device_removed') });
  assert.equal(phone.linked(), false);
  const view = await phone.phoneView();
  assert.equal(view.unlink.type, 'device_removed');
  assert.ok(view.unlink.why.length > 20 && !/device_removed|conflict/.test(view.unlink.why), view.unlink.why);
  assert.ok(ev.eventByKey('phone:down').text.startsWith(view.unlink.why), 'та же причина в тревоге');
  await status();
  assert.equal((await phone.phoneView()).unlink, null, 'подключили — причина больше не нужна');
  await status({ connected: false, status: 'idle', me: null });
});

test('портал: код и группы — только владельцу и админу; номер компании без второй линии работает как раньше', async () => {
  fresh();
  const view = await phone.phoneView();
  assert.ok(work.calls.some((c) => c.path === '/wake'), 'открыли форму — модуль просит код');
  assert.match(view.qr, /^data:image\/svg\+xml;base64,/);
  assert.equal(view.linked, false);
  assert.equal(view.groups.length, 2);
  await assert.rejects(() => phone.workPhoneRoute({ email: 'x@example.com', role: 'staff', roleId: 'manager', perms: [] }, { method: 'GET' }, {}), (e) => e.status === 403);
  await from('/message', { kind: 'client', id: 'M1', ts: new Date().toISOString(), jid: jid('66800000060'), phone: '66800000060', name: 'Test Main', text: 'Hello' });
  assert.ok(await until(() => main.sent().length === 1));
  assert.equal(work.sent().length, 0);
});

test('номер для привязки: местный, с лишним нулём, с плюсом и пробелами — один и тот же; обрывок не проходит', () => {
  for (const raw of ['66800000200', '+66 80 000 0200', '0800000200', '080-000-0200', '660800000200', '+66 (0)80 000 0200', '0066800000200']) {
    assert.equal(phone.fullPhone(raw), '66800000200', raw);
  }
  assert.equal(phone.fullPhone('8 900 000-00-01'), '79000000001');
  assert.equal(phone.fullPhone('+7 900 000-00-01'), '79000000001');
  for (const raw of ['', null, '12345', '800000200', '+0800000200', '1234567890123456']) assert.equal(phone.fullPhone(raw), null, String(raw));
});

test('WhatsApp отказал в коде: причина видна, а не «код готов»', () => {
  assert.equal(refusal({ message: 'rate-overlimit', output: { statusCode: 429 } }), 'code_limit');
  assert.equal(refusal({ message: 'bad-request', output: { statusCode: 400 } }), 'code_refused');
  assert.equal(refusal({ message: 'Connection Closed', output: { statusCode: 428 } }), 'not_connected');
});

test('рабочий телефон собирается на своей версии библиотеки: старая не привязывает по коду; номер компании не затронут', () => {
  const read = (f) => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
  const pkg = JSON.parse(read('wabot/work/package.json')), lock = JSON.parse(read('wabot/work/package-lock.json'));
  const version = pkg.dependencies.baileys;
  assert.match(version, /^\d+\.\d+\.\d+$/, 'точная готовая версия, не черновая');
  const [major, minor, patch] = version.split('.').map(Number);
  assert.ok(major > 7 || (major === 7 && (minor > 2 || (minor === 2 && patch >= 4))), 'с исправленной привязкой по коду');
  assert.equal(lock.packages['node_modules/baileys'].version, version);
  for (const [name, p] of Object.entries(lock.packages)) if (p.resolved) assert.match(p.resolved, /^https:\/\/registry\.npmjs\.org\//, name);
  assert.match(read('wabot/Dockerfile'), /ARG LIB=\.\n(.*\n)*COPY \$\{LIB\}\/package\.json \$\{LIB\}\/package-lock\.json/);
  const compose = read('deploy/docker-compose.yml');
  assert.match(compose, /\n {2}workphone:\n {4}build:\n {6}context: \.\.\/wabot\n {6}args:\n {8}LIB: work\n/);
  assert.match(compose, /\n {2}wabot:\n {4}build: \.\.\/wabot\n/);
});
