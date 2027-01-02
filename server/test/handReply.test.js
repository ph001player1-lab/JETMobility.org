// ✋ Ответ с рабочего телефона закрывает старые тревоги (решение владельца 02.01.2027, авиационная система). Случай: телефон был
// отвязан полдня, менеджер отвечал клиентам руками, а пульт держал «клиент ждёт ответа» и спрашивал механика. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const { logClientIn, logOut, holdChat, chatByKey } = await import('../src/botChats.js');
const { handAt, answeredByHand, workKeyOf } = await import('../src/handReply.js');
const { openPromises } = await import('../src/promises.js');
const lead = await import('../src/leadRoute.js');
const tasks = await import('../src/apTasks.js');
const ev = await import('../src/apEvents.js');
const { setLink } = await import('../src/apRegistry.js');

const NOW = Date.now(), MIN = 60000, HOUR = 60 * MIN;
const iso = (ms) => new Date(ms).toISOString();
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
let n = 0;
const phone = (tel, who, text, at) => { n += 1; run('INSERT INTO wp_messages (id, chat, at, who, text) VALUES (?, ?, ?, ?, ?)', `H${n}`, `wa:work:${tel}`, iso(at), who, text); return `H${n}`; };
const client = (key, text, at) => {
  const tel = key.split(':').pop();
  logClientIn({ channel: 'whatsapp', key, address: `${key.includes(':work:') ? 'work/' : ''}${tel}@s.whatsapp.net`, name: 'Test Ann', phone: tel, text });
  run('UPDATE bot_messages SET at = ? WHERE id = (SELECT MAX(id) FROM bot_messages WHERE chat_key = ?)', iso(at), key);
};
const question = (key, at) => {
  const tel = key.split(':').pop();
  const r = db.createRequest({ channel: 'whatsapp', kind: 'question', clientChatId: `${key.includes(':work:') ? 'work/' : ''}${tel}@s.whatsapp.net`, clientName: 'Test Ann', clientPhone: tel, lang: 'en', priority: 'urgent' });
  run('UPDATE requests SET created_at = ? WHERE id = ?', iso(at), r.id);
};
access.saveStaff({ name: 'Test Mechanic', email: 'mech@example.com', roleId: 'service', whatsapp: '66800000002', active: true }, 'test', { isAdminEmail: () => false });
access.saveStaff({ name: 'Jay Manager', email: 'jay@example.com', roleId: 'manager', whatsapp: '66800000003', active: true }, 'test', { isAdminEmail: () => false });
setLink(() => ({ connected: true, group: '120363000000000009@g.us', me: '66800000099' }));

test('ответ человека — по истории телефона, сообщения бота с него же не считаются', () => {
  const key = 'wa:66800000071';
  client(key, 'Hello, scooter please', NOW - 3 * HOUR);
  assert.equal(handAt(key), '');
  const id = phone('66800000071', 'we', 'Hello! Which dates?', NOW - 2 * HOUR);
  assert.equal(handAt(key), iso(NOW - 2 * HOUR));
  assert.equal(handAt('wa:work:66800000071'), iso(NOW - 2 * HOUR), 'ключ рабочей линии — та же переписка');
  logOut({ key: 'wa:work:66800000071', text: 'Hello! Which dates?', who: 'bot', extId: id });
  assert.equal(handAt(key), '', 'это писал бот');
  assert.equal(workKeyOf('tg:5'), null);
});

test('обещание закрыто, когда менеджер ответил с телефона; клиент написал снова — открыто', () => {
  const key = 'wa:work:66800000072';
  client(key, 'Can you deliver today?', NOW - 5 * HOUR);
  question(key, NOW - 5 * HOUR);
  assert.ok(openPromises(NOW).has(key));
  phone('66800000072', 'we', 'Ok. No problem.', NOW - 4 * HOUR);
  assert.equal(openPromises(NOW).has(key), false);
  question(key, NOW - HOUR);
  assert.ok(openPromises(NOW).has(key), 'новый вопрос — новое обещание');
});

test('«Клиент ждёт ответа»: ответ с телефона снимает ожидание, новое сообщение ждёт с себя; сотрудник — не клиент', () => {
  const key = 'wa:work:66800000073';
  client(key, 'Any news?', NOW - 2 * HOUR);
  holdChat(key, { email: 'jay@example.com', name: 'Jay Manager' });
  const waits = () => lead.clientsWaiting(NOW).find((w) => w.chat_key === key);
  lead.markWaiting(key, null, iso(NOW - 2 * HOUR));
  assert.ok(waits());
  phone('66800000073', 'we', 'Yes, at 5 pm', NOW - HOUR);
  assert.equal(waits(), undefined);
  lead.markWaiting(key, null, iso(NOW - 10 * MIN));
  assert.equal(waits()?.since, iso(NOW - 10 * MIN), 'старое ожидание не мешает новому');
  const mech = 'wa:work:66800000002';
  client(mech, 'Fuel 25% left', NOW - 5 * MIN);
  holdChat(mech, { email: 'jay@example.com', name: 'Jay Manager' });
  lead.markWaiting(mech, null, iso(NOW - 5 * MIN));
  assert.equal(lead.clientsWaiting(NOW).some((w) => w.chat_key === mech), false);
  assert.ok(chatByKey(mech));
});

test('последнее слово за человеком, клиент поблагодарил — отвечено; задал вопрос — нет', () => {
  const key = 'wa:work:66800000074';
  client(key, 'Where is the key?', NOW - 5 * HOUR);
  phone('66800000074', 'them', 'Where is the key?', NOW - 5 * HOUR);
  phone('66800000074', 'we', 'Key will be in the car', NOW - 4 * HOUR);
  phone('66800000074', 'them', 'Ok', NOW - 4 * HOUR + MIN);
  phone('66800000074', 'them', 'Thank you', NOW - 4 * HOUR + 2 * MIN);
  assert.equal(answeredByHand(key), iso(NOW - 4 * HOUR));
  phone('66800000074', 'them', 'And which floor is it on?', NOW - 3 * HOUR);
  assert.equal(answeredByHand(key), null);
  assert.equal(answeredByHand('wa:66800000079'), null, 'никто не писал');
});

test('вопрос ИИ-диспетчера сотруднику снят, когда клиенту уже ответили; вопрос человека ждёт дальше', async () => {
  const ask = (card, by, at) => Number(run(`INSERT INTO ap_tasks (at, kind, card, title, target, who, name, channel, address, chat_key, lang, text, text_ru, state, by_email, by_name)
    VALUES (?, 'ask', ?, 'Вопрос', 'person', '800000002', 'Test Mechanic', 'work', 'x', 'y', 'en', 'Please answer him', 'Ответьте ему', 'wait', ?, 'Test')`, iso(at), card, by).lastInsertRowid);
  const done = 'wa:work:66800000075', open = 'wa:work:66800000076';
  for (const k of [done, open]) { client(k, 'Are you there?', NOW - 3 * HOUR); phone(k.split(':').pop(), 'them', 'Are you there?', NOW - 3 * HOUR); }
  phone('66800000075', 'we', 'Yes sir, all ready', NOW - HOUR);
  const a = ask(`c:${done}`, 'ai-dispatcher', NOW - 2 * HOUR), b = ask(`c:${open}`, 'ai-dispatcher', NOW - 5 * MIN), c = ask(`c:${done}`, 'owner@example.com', NOW - 5 * MIN);
  ev.openEvent({ module: 'base', kind: 'noanswer', key: `noanswer:${a}`, level: 'red', title: 'Нет ответа', data: { taskId: a } });
  await tasks.tasksTick(NOW);
  const state = (id) => db.raw.prepare('SELECT state FROM ap_tasks WHERE id = ?').get(id).state;
  assert.equal(state(a), 'done');
  assert.equal(ev.liveEvents().some((e) => e.key === `noanswer:${a}`), false, 'красное погасло само');
  assert.equal(state(b), 'wait');
  assert.equal(state(c), 'wait', 'вопрос человека бот не закрывает');
});
