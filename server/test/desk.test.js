// 🤖 ИИ-диспетчер (решение владельца 01.01.2027): раз в минуту решает тревоги пульта. Мелочь — сам, крупное — «Решение, основание,
// согласны?»; пять «да» подряд или «решай сам» дают свободу, одно «нет» забирает. ИИ здесь поддельный, данные выдуманные.
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Середина рабочего дня: ночью диспетчер молчит, а тест должен проходить в любое время суток
const T0 = Date.parse('2027-03-10T14:00:00+07:00');
mock.timers.enable({ apis: ['Date'], now: T0 });
const MIN = 60000, DAY = 86400000;
const skip = (min) => mock.timers.setTime(Date.now() + min * MIN);

const serve = async (reply) => {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(reply(JSON.parse(raw || '{}'), req.url.split('/').pop()))); });
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
};
const tg = [], edits = [];
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = await serve((body, method) => {
  if (method === 'sendMessage') tg.push({ ...body, chat: String(body.chat_id), message_id: 100 + tg.length + 1 });
  if (method === 'editMessageText') edits.push({ ...body, chat: String(body.chat_id) });
  return { ok: true, result: { message_id: 100 + tg.length } };
});
process.env.INTERNAL_SECRET = 'test';
const phone = [];
process.env.WORKPHONE_URL = await serve((body, method) => { if (method === 'send') phone.push(body); return { id: 'W1', ok: true }; });
delete process.env.ANTHROPIC_API_KEY;

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const { saveVehicle, getVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent, getEvent } = await import('../src/vehicleStatus.js');
const { getFleet } = await import('../src/fleet.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { logClientIn, logOut, messagesOf } = await import('../src/botChats.js');
const { setLink, desk: link } = await import('../src/apRegistry.js');
const { bangkokDay } = await import('../src/util.js');
const ap = await import('../src/autopilot.js');
const tasks = await import('../src/apTasks.js');
const staffSay = await import('../src/apStaff.js');
const pult = await import('../src/pult.js');
const acts = await import('../src/pultActs.js');
const ev = await import('../src/apEvents.js');
const alerts = await import('../src/apAlerts.js');
const pickup = await import('../src/apPickup.js');
const ai = await import('../src/deskAi.js');
const desk = await import('../src/desk.js');
const dtg = await import('../src/deskTg.js');
const { handleUpdate } = await import('../src/telegram/handler.js');

const BOSS = { id: 1, email: 'owner@example.com', name: 'Owner Test', role: 'admin', roleId: 'owner', perms: [] };
const add = (name, roleId, whatsapp, more = {}) => access.saveStaff({ name, email: `${name.toLowerCase().replace(/\W+/g, '')}@example.com`, roleId, whatsapp, active: true, ...more }, 'test', { isAdminEmail: () => false });
const owner = add('Owner Test', 'owner', '66800000001', { telegramId: '700001' });
add('Test Mechanic', 'service', '66800000003');
ap.setRecipients([String(owner.id)], BOSS);

const sent = [], group = [], replays = [], asked = [];
setLink(() => ({ connected: true, group: '120363000000000009@g.us', me: '66800000099' }));
tasks.setClientSend(async (c, text, staff) => { sent.push({ to: c.address, text }); logOut({ key: c.chat, text, who: 'manager', staff, extId: `OUT${sent.length}` }); return `OUT${sent.length}`; });
staffSay.setStaffSend(async (to, text) => { sent.push({ to, text, staff: true }); return `OUT${sent.length}`; });
acts.setGroupPost(async (text) => { group.push(text); return { status: 'sent' }; });
pickup.setReplay(async (c, text) => { replays.push({ key: c.chat_key, text }); return true; });
let brain = () => ({});
const say = (result) => { brain = typeof result === 'function' ? result : () => result; };
ai.setDeskAi(async (req) => {
  asked.push(req);
  const text = req.content[0].text;
  const r = brain(text, req);
  db.raw.prepare("INSERT INTO ai_usage (at, model, usd, purpose) VALUES (?, 'test', ?, ?)").run(new Date().toISOString(), r.usd ?? 0.01, req.purpose);
  return { result: { decision: '', because: '', text: '', source: 'portal', from: '', to: '', minutes: 0, sure: 90, ...r }, usd: r.usd ?? 0.01 };
});
/** id варианта из того, что увидел ИИ */
const pick = (text, re) => (text.split('OPTIONS:')[1].match(/^\S+(?= — )/gm) || []).find((id) => re.test(id)) || 'нет такого';

const today = bangkokDay(Date.now());
const day = (o) => bangkokDay(Date.parse(`${today}T12:00:00+07:00`) + o * DAY);
const unit = (plate, model, type = 'scooter', brand = 'Honda') => saveVehicle({ plate, type, brand, model, clientModel: `${brand} ${model}`, taxUntil: '2028-12-01', cascoUntil: '2028-12-01' }, BOSS.email);
const book = (v, from, to, name, tel) => addStatusEvent(v, { kind: 'reserve', from: day(from), to: day(to), clientName: name, clientPhone: tel }, BOSS);
_setWsSnapshot({ updatedAt: new Date().toISOString(), windowFrom: new Date(Date.now() - 20 * DAY).toISOString(), windowTo: new Date(Date.now() + 60 * DAY).toISOString(), cars: [] });
const wrote = (tel, text, name) => logClientIn({ channel: 'whatsapp', key: `wa:${tel}`, address: `${tel}@s.whatsapp.net`, phone: tel, text, name });
const fresh = async () => { await acts.freshen(); await getFleet(); pult.dropPultCache(); };
const tick = async () => { await fresh(); return desk.deskTick(Date.now()); };
const event = (e) => ev.openEvent({ module: 'alerts', kind: 'promise', level: 'red', text: '', ...e });
const plain = (m) => String(m?.text || '').replace(/<[^>]+>/g, '').replace(/[\u00a0\u202f]/g, ' ');
const keys = (m) => (m.reply_markup?.inline_keyboard || []).flat().filter((b) => b.callback_data);
const press = (b, from = 700001, chat = from) => handleUpdate({ update_id: 1, callback_query: { id: 'cb', from: { id: from }, message: { chat: { id: chat, type: chat < 0 ? 'supergroup' : 'private' }, message_id: 1, text: 'x' }, data: b.callback_data } });
const answer = (text, to, from = 700001, chat = from) => handleUpdate({ update_id: 2, message: { message_id: 999, chat: { id: chat, type: chat < 0 ? 'supergroup' : 'private', title: 'Диспетчер' }, from: { id: from, first_name: 'Owner' }, text, reply_to_message: to ? { message_id: to } : undefined } });
const rows = () => db.raw.prepare('SELECT * FROM disp_cases ORDER BY id').all();
const last = () => rows().at(-1);
const reset = () => {
  for (const e of ev.liveEvents()) ev.closeEvent(e.id, { by: 'test' });
  db.raw.exec('DELETE FROM disp_cases; DELETE FROM disp_trust; DELETE FROM ai_usage; DELETE FROM ap_tasks');
  db.setSetting('dispatcher:review', new Date(Date.now()).toISOString());
  desk._quiet.clear(); tg.length = 0; edits.length = 0; sent.length = 0; group.length = 0; replays.length = 0; asked.length = 0; phone.length = 0;
  desk.setGroup(null); desk.setAway([]);
  desk.setDesk(true, BOSS, Date.now());
  say({});
};

test('выключен — тревоги идут прямо человеку; включён — разбирает сам; пять минут не проверял — снова прямо', async () => {
  reset();
  desk.setDesk(false, BOSS);
  const e = event({ key: 'p:off', title: 'Бот обещал менеджера' });
  assert.equal(link.covers(e), false);
  assert.deepEqual(await tick(), []);
  desk.setDesk(true, BOSS, Date.now());
  assert.equal(link.covers(e), true);
  assert.equal(await alerts.notify(e), 0, 'голый вопрос не уходит');
  assert.equal(tg.length, 0);
  skip(6);
  assert.equal(link.covers(e), false, 'диспетчер завис — человек узнаёт сам');
  await alerts.notify(e);
  assert.equal(tg.length, 1);
});

test('двойная бронь, такая же свободна: переносит сам, пишет одной строкой с основанием, можно вернуть', async () => {
  reset();
  const A = unit('7921', 'ADV 350'); unit('7922', 'ADV 350');
  book(A, 2, 6, 'Anna Test', '+66 80 000 0031'); const b2 = book(A, 4, 9, 'Boris Test', '+66 80 000 0032');
  await fresh(); await alerts.alertsTick();
  const e = ev.liveEvents().find((x) => x.kind === 'clash' && x.plate === '7921');
  assert.ok(e);
  assert.equal(tg.length, 0, 'сначала смотрит диспетчер');
  await tick();
  const row = last();
  assert.equal(row.state, 'done');
  assert.equal(row.trust, 'move_same');
  assert.equal(asked.length, 0, 'думать не о чем: правило, ИИ не нужен');
  assert.equal(getEvent(b2.id).plate, '7922', 'переехал тот, кто забронировал позже');
  assert.equal(group.length, 1, 'группа знает');
  assert.equal(tg.length, 1);
  assert.equal(tg[0].disable_notification, true, 'без звука');
  assert.match(plain(tg[0]), /Решил сам[\s\S]*Перенести бронь[\s\S]*7922[\s\S]*На основании: /);
  const undo = keys(tg[0])[0];
  assert.match(undo.text, /^↩ Вернуть/);
  await press(undo);
  assert.equal(last().state, 'undone');
  assert.equal(getEvent(b2.id).plate, '7921');
  assert.equal(desk.trustOf('move_same').free, false, 'вернули — такие снова согласует');
  skip(125);
  await tick();
  assert.equal(last().state, 'ask');
  assert.ok(tg.some((m) => /^🤖 Решение: Перенести бронь[\s\S]*На основании: [\s\S]*Согласны\?$/.test(plain(m))));
  for (const v of [A]) addStatusEvent(getVehicle(v.id), { kind: 'free' }, BOSS);
});

test('клиент ждёт менеджера: ИИ спрашивает механика, на ответ механика отвечает клиенту по фактам', async () => {
  reset();
  wrote('66800000003', 'ok', 'Test Mechanic');
  wrote('66800000033', 'Can I put a top box on the bike?', 'Carl Test');
  skip(5);
  event({ key: 'promise:carl', title: 'Бот обещал менеджера: Carl Test', text: 'Can I put a top box on the bike?', chatKey: 'wa:66800000033', data: { own: 'answer' } });
  say((t) => ({ option: pick(t, /^say:person/), decision: 'Спросить механика о кофре', because: 'Клиент спрашивает о кофре, в портале этого нет.', text: 'Можно ли поставить кофр на этот мотоцикл?' }));
  await tick();
  assert.equal(last().state, 'done');
  assert.equal(last().trust, 'ask_staff');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].staff || /66800000003/.test(sent[0].to), true);
  assert.match(asked[0].content[0].text, /<case>[\s\S]*top box[\s\S]*<\/case>/);
  assert.equal(/66800000033|80 000/.test(asked[0].content[0].text.split('OPTIONS:')[0]), false, 'телефонов ИИ не видит');
  await tick();
  assert.equal(asked.length, 1, 'ничего не изменилось — второй раз не думаем');
  skip(3);
  wrote('66800000003', 'Yes, we can install it, 30 min', 'Test Mechanic');
  assert.equal(tasks.heardStaff({ phone: '66800000003', chatKey: 'wa:66800000003', channel: 'bot', text: 'Yes, we can install it, 30 min', name: 'Test Mechanic' }, Date.now()), true);
  say((t) => ({ option: /answered/.test(t) ? 'reply' : 'wait', decision: 'ответить клиенту: кофр поставим', because: 'Механик подтвердил.', text: 'Да, кофр поставим, это займёт 30 минут.', source: 'staff' }));
  await tick();
  assert.equal(last().trust, 'reply', JSON.stringify(last()));
  assert.equal(last().state, 'done');
  assert.match(sent.at(-1).to, /66800000033/);
  assert.equal(ev.liveEvents().length, 0, 'тревога закрыта');
});

test('обещание, скидка или число не из портала — только с согласия; «нет» → варианты; «решай сам» → больше не спрашивает', async () => {
  reset();
  wrote('66800000034', 'How much for a week?', 'Dan Test');
  skip(5);
  event({ key: 'promise:dan', title: 'Бот обещал менеджера: Dan Test', text: 'How much for a week?', chatKey: 'wa:66800000034', data: { own: 'answer' } });
  say({ option: 'reply', decision: 'назвать цену', because: 'Клиент спросил цену.', text: 'Неделя стоит 4321 бат.', source: 'portal' });
  await tick();
  assert.equal(last().state, 'ask');
  assert.equal(last().trust, 'reply_risky');
  assert.equal(sent.length, 0);
  const m = tg.at(-1);
  assert.match(plain(m), /Решение: Назвать цену[\s\S]*На основании: Клиент спросил цену\. Почему спрашиваю: в тексте число, которого нет в портале: 4321\.[\s\S]*Клиенту уйдёт: «Неделя стоит 4321 бат\.»[\s\S]*Согласны\?/);
  // Другие варианты видны сразу, с последствиями, и нажимаются цифрой
  assert.deepEqual(keys(m).map((b) => b.text).filter((t) => !/^Вариант \d$/.test(t)), ['✅ Согласен', '❌ Не согласен', '🔎 Мало данных', '🤖 Дальше решай сам']);
  assert.ok(keys(m).some((b) => b.text === 'Вариант 1'));
  assert.match(plain(m), /Аналитик проверил: [\s\S]*Другие варианты:\n1\. /);
  for (const b of keys(m)) assert.ok(Buffer.byteLength(b.callback_data) <= 64);
  assert.equal(m.disable_notification, false, 'вопрос со звуком');
  await press(keys(m)[0], 555);
  assert.equal(last().state, 'ask', 'чужой нажать не может');
  // Не согласен → другие варианты
  await press(keys(m)[1]);
  assert.equal(last().state, 'no');
  assert.ok(keys(edits.at(-1)).some((b) => /Вернуть разговор боту/.test(b.text)));
  assert.equal(keys(edits.at(-1)).at(-1).text, 'Ничего не делать');
  await press(keys(edits.at(-1)).find((b) => /боту/.test(b.text)));
  assert.equal(last().state, 'done');
  assert.deepEqual(replays.map((r) => r.text), ['How much for a week?'], 'бот отвечает на последние слова клиента');
  // «Дальше решай сам» — делает предложенное и больше о таких не спрашивает
  reset();
  event({ key: 'promise:dan2', title: 'Бот обещал менеджера: Dan Test', text: 'How much?', chatKey: 'wa:66800000034', data: { own: 'answer' } });
  say({ option: 'reply', decision: 'назвать цену', because: 'Клиент спросил цену.', text: 'Неделя стоит 4321 бат.', source: 'portal' });
  await tick();
  await press(keys(tg.at(-1)).find((b) => /решай сам/.test(b.text)));
  assert.equal(last().state, 'done');
  assert.match(sent.at(-1).text, /4321/);
  assert.equal(desk.trustOf('reply_risky').free, true);
  event({ key: 'promise:dan3', title: 'Бот обещал менеджера: Dan Test', text: 'And two weeks?', chatKey: 'wa:66800000034', data: { own: 'answer' } });
  await tick();
  assert.equal(last().state, 'done', 'второй раз не спросил');
});

test('пять «согласен» подряд — свобода; «нет» — снова спрашивает; снятие оплаченной брони — всегда', () => {
  reset();
  const yes = () => { db.raw.prepare("INSERT INTO disp_cases (at, event_id, kind, title, state, trust, option, decision, steps) VALUES (?, 0, 'clash', 'x', 'ask', 'cancel_free', '{}', 'x', '[]')").run(new Date().toISOString()); return last().id; };
  return (async () => {
    for (let i = 0; i < 5; i += 1) { assert.equal(desk.trustOf('cancel_free').free, false); await desk.answerCase(yes(), 'yes', BOSS); }
    assert.equal(desk.trustOf('cancel_free').free, true);
    await desk.answerCase(yes(), 'no', BOSS);
    assert.deepEqual([desk.trustOf('cancel_free').free, desk.trustOf('cancel_free').yes], [false, 0]);
    desk.setTrust('cancel_paid', true, 'x');
    assert.equal(desk.trustOf('cancel_paid').free, false);
  })();
});

test('ответ своими словами: понял — сделал; непонятно — переспросил, ничего не трогая', async () => {
  reset();
  wrote('66800000034', 'Is it possible to come tomorrow?', 'Dan Test');
  skip(5);
  event({ key: 'promise:dan4', title: 'Бот обещал менеджера: Dan Test', text: 'Is it possible to come tomorrow?', chatKey: 'wa:66800000034', data: { own: 'answer' } });
  say({ option: 'reply', decision: 'ответить', because: 'Клиент ждёт.', text: 'Приходите завтра.', source: 'none' });
  await tick();
  const m = tg.at(-1);
  say((t, req) => (req.purpose === 'desk_words' ? { option: '', sure: 20 } : {}));
  await answer('а что там вообще?', m.message_id);
  assert.equal(last().state, 'ask');
  assert.match(plain(tg.at(-1)), /^Не понял/);
  say({ option: 'reply', decision: 'Сказать, что ждём завтра в 11:30', text: 'Ждём вас завтра в 11:30.', sure: 95 });
  await answer('скажи что ждём завтра в 11:30', m.message_id);
  assert.equal(last().state, 'done');
  assert.match(sent.at(-1).text, /11:30/, 'число из слов владельца — не выдумка');
  assert.match(last().because, /Вы написали: «скажи что ждём/);
  assert.equal(rows().at(-2).state, 'no');
});

test('группа «Диспетчер»: привязалась по названию, вопросы и сводки — туда; бота убрали — снова лично', async () => {
  reset();
  await handleUpdate({ update_id: 3, my_chat_member: { chat: { id: -1001, type: 'supergroup', title: 'Диспетчер JM' }, from: { id: 700001 }, new_chat_member: { status: 'member' } } });
  assert.equal(desk.settings().group.id, '-1001');
  assert.match(plain(tg.at(-1)), /Подключился/);
  event({ key: 'promise:g', title: 'Бот обещал менеджера: Dan Test', text: 'x', chatKey: 'wa:66800000034', data: { own: 'answer' } });
  say({ option: 'reply', decision: 'ответить', because: 'Ждёт.', text: 'Дадим скидку.', source: 'portal' });
  await tick();
  assert.equal(tg.at(-1).chat, '-1001');
  await answer('да', tg.at(-1).message_id, 700001, -1001);
  assert.equal(last().state, 'done');
  await handleUpdate({ update_id: 4, my_chat_member: { chat: { id: -1001, type: 'supergroup', title: 'Диспетчер JM' }, from: { id: 700001 }, old_chat_member: { status: 'member' }, new_chat_member: { status: 'left' } } });
  assert.equal(desk.settings().group, null);
  // Чужой привязать не может
  await handleUpdate({ update_id: 5, my_chat_member: { chat: { id: -1002, type: 'group', title: 'Диспетчер' }, from: { id: 42 }, old_chat_member: { status: 'left' }, new_chat_member: { status: 'member' } } });
  assert.equal(desk.settings().group, null);
});

test('вопрос модуля (оплата): не кнопки, а решение с основанием; ответ исполняет модуль; «решай сам» нет', async () => {
  reset();
  let did = null;
  (await import('../src/apRegistry.js')).onAction('desk-test', ({ value }) => { did = value; return 'Сделано'; });
  const e = ev.openEvent({ module: 'pay', kind: 'receipt', level: 'red', key: 'r:1', title: 'Чек от Dan Test', text: 'Пришло 5 000 ฿, сумма сходится.', data: { acts: [{ act: 'desk-test', value: 'take', label: 'Принять чек', main: true }, { act: 'desk-test', value: 'wrong', label: 'Чек не тот' }] } });
  assert.equal(await alerts.notify(e), 1);
  assert.match(plain(tg.at(-1)), /^🤖 Решение: Принять чек[\s\S]*На основании: Пришло 5 000 ฿, сумма сходится\.[\s\S]*Согласны\?/);
  assert.deepEqual(keys(tg.at(-1)).map((b) => b.text), ['✅ Согласен', '❌ Не согласен', 'Вариант 1', '🔎 Мало данных']);
  assert.match(plain(tg.at(-1)), /Другие варианты:\n1\. Чек не/);
  await alerts.notify(e);
  assert.match(plain(tg.at(-1)), /^Напоминаю/, 'второй раз тот же вопрос не присылаем');
  await press(keys(tg[0])[0]);
  assert.equal(did, 'take');
  assert.equal(last().state, 'done');
});

test('сотруднику писать некуда: зовёт человека с готовым текстом и ссылкой; написал — продолжает сам', async () => {
  reset();
  const { workLine } = await import('../src/waLine.js');
  workLine.connected = () => true;
  add('Test Driver', 'courier', '66800000006');
  add('Test Jay', 'manager', '66800000007');
  desk.setAway([{ name: 'Test Mechanic' }]);
  event({ key: 'promise:call', title: 'Бот обещал менеджера: Dan Test', text: 'Where is my bike?', chatKey: 'wa:66800000034', data: { own: 'answer' } });
  say((t) => ({ option: pick(t, /^call:/), decision: 'попросить менеджера выйти на связь', because: 'Клиент ждёт менеджера.' }));
  await tick();
  const row = last();
  assert.equal(row.state, 'call', JSON.stringify([row, asked.at(-1)?.content[0].text.split('OPTIONS:')[1]]));
  const view = desk.deskView().now;
  assert.match(view.call.link, /^https:\/\/wa\.me\/66800000007\?text=/);
  assert.match(decodeURIComponent(view.call.link.split('text=')[1]), /Jet Mobility/);
  assert.match(plain(tg.at(-1)), /Напишите, пожалуйста, с рабочего телефона: Test Jay/);
  assert.equal(sent.length, 0, 'сами первыми не пишем');
  assert.doesNotMatch(asked.at(-1).content[0].text.split('OPTIONS:')[1], /Test Driver/, 'курьера о клиенте не спрашиваем');
  wrote('66800000007', 'Hi, I am here', 'Test Jay');
  await tick();
  assert.equal(db.raw.prepare('SELECT state FROM disp_cases WHERE id = ?').get(row.id).state, 'done');
});

test('предел на день: дальше правила и один раз — сообщение; ИИ не ответил — безопасный вариант', async () => {
  reset();
  db.raw.prepare("INSERT INTO ai_usage (at, model, usd, purpose) VALUES (?, 'test', ?, 'desk_decide')").run(new Date().toISOString(), desk.DAY_USD + 0.1);
  event({ key: 'promise:lim', title: 'Бот обещал менеджера: Dan Test', text: 'hello?', chatKey: 'wa:66800000034', data: { own: 'answer' } });
  await tick();
  assert.equal(asked.length, 0);
  assert.equal(last().by, 'rule');
  assert.equal(JSON.parse(last().option).type, 'bot');
  assert.equal(tg.filter((m) => /предел/.test(m.text)).length, 1);
  await tick();
  assert.equal(tg.filter((m) => /предел/.test(m.text)).length, 1);
});

test('не ответили 15 минут — одно напоминание; решилось само — вопрос снят', async () => {
  reset();
  const e = event({ key: 'promise:rem', title: 'Бот обещал менеджера: Dan Test', text: 'price?', chatKey: 'wa:66800000034', data: { own: 'answer' } });
  say({ option: 'reply', decision: 'дать скидку', because: 'Просит.', text: 'Дадим скидку.', source: 'portal' });
  await tick();
  for (let i = 0; i < 40; i += 1) { skip(1); await tick(); }
  assert.equal(tg.filter((m) => /^Напоминаю/.test(m.text)).length, 1);
  ev.closeEvent(e.id, { by: 'Owner Test' });
  await tick();
  await new Promise((r) => { setTimeout(r, 60); });
  assert.equal(last().state, 'gone');
  assert.match(plain(edits.at(-1)), /Ответ уже не нужен/);
});

test('красная тревога, а сделать нечего — человек узнаёт обычной тревогой, один раз', async () => {
  reset();
  event({ key: 'promise:none', title: 'Бот обещал менеджера, переписки нет', text: 'x' });
  say({ option: 'нет' });
  desk.setAway([{ name: 'Test' }]);
  await tick(); await tick();
  assert.equal(tg.length, 1);
  assert.match(plain(tg[0]), /^🔴 Бот обещал менеджера/);
});

test('супервизор: ошибки видны в сводке и забирают свободу у этого вида решений', async () => {
  reset();
  desk.setTrust('reply_risky', true, 'x');
  for (let i = 0; i < 3; i += 1) db.raw.prepare("INSERT INTO disp_cases (at, event_id, kind, title, state, trust, option, decision, steps) VALUES (?, 0, 'promise', 'x', 'done', 'reply_risky', '{}', 'назвать цену', '[]')").run(new Date().toISOString());
  const id = last().id;
  db.setSetting('dispatcher:review', new Date(Date.now() - 3 * 3600000).toISOString());
  say((t, req) => (req.purpose === 'desk_review' ? { summary: 'В целом верно.', mistakes: [{ id, what: 'Назвал цену, которой нет в портале.', ask: true }] } : {}));
  await tick();
  assert.match(plain(tg.at(-1)), /Проверка решений: 3, ошибок: 1[\s\S]*Назвал цену/);
  assert.equal(desk.trustOf('reply_risky').free, false);
  await tick();
  assert.equal(tg.filter((m) => /Проверка решений/.test(m.text)).length, 1, 'не чаще раза в два часа');
});

test('текст клиенту: ссылка и чужой номер не уходят никому; даты из дела — можно', () => {
  const known = 'Бронь 4 января, 9 800 ฿, +66 80 000 0031';
  assert.ok(ai.checkText('Напишите на https://x.io', known).bad);
  assert.ok(ai.checkText('Звоните +66 80 111 2233', known).bad);
  assert.deepEqual(ai.checkText('Бронь с 4 января, 9 800 бат.', known), {});
  assert.ok(ai.checkText('Вернём вам предоплату', known).risky);
  assert.ok(ai.checkText('We will refund you', known).risky);
  assert.ok(ai.checkText('Итого 9 900', known).risky);
});

test('вчерашнее «завтра» превращается в дату, сегодняшние слова не трогаем', () => {
  const now = Date.parse('2027-03-10T14:00:00+07:00');
  assert.equal(desk.datedWords('Давайте завтра поменяем, послезавтра не могу', '2027-03-09T10:00:00Z', now), 'Давайте 10 марта поменяем, 11 марта не могу');
  assert.equal(desk.datedWords('Can we change it tommorow? Not today', '2027-03-09T10:00:00Z', now), 'Can we change it 10 March? Not 9 March');
  assert.equal(desk.datedWords('завтра в 12', '2027-03-10T03:00:00Z', now), 'завтра в 12');
});
test('экран: кто решил, основание, счётчики; изменить может только владелец или админ', async () => {
  const v = desk.deskView();
  assert.equal(v.on, true);
  assert.ok(v.feed.length && v.feed[0].steps.length);
  assert.deepEqual(Object.keys(v.counts).sort(), ['asked', 'called', 'self', 'undone']);
  assert.ok(v.always.includes('Снять оплаченную бронь'));
  assert.equal((await pult.pultView(BOSS)).desk.limit, desk.DAY_USD);
  await assert.rejects(desk.deskRoute({ ...BOSS, role: 'manager', roleId: 'manager' }, {}, {}), (e) => e.status === 403);
  assert.equal(typeof dtg.sayDone, 'function');
  assert.ok(messagesOf);
});

test('ошибки диспетчера попадают в «Обучение»: «нет», «вернуть как было» и находки супервизора', async () => {
  const { collectErrors, lastErrors, byWeek } = await import('../src/errorLog.js');
  const put = (state, steps, answer = null) => Number(db.raw.prepare("INSERT INTO disp_cases (at, event_id, kind, title, state, trust, option, decision, answer, steps) VALUES (?, 0, 'promise', 'x', ?, 'reply', '{}', 'ответить клиенту', ?, ?)")
    .run(new Date().toISOString(), state, answer, JSON.stringify(steps)).lastInsertRowid);
  const no = put('no', [], 'нет, сначала спроси механика');
  const back = put('undone', []);
  const seen = put('done', [{ at: new Date().toISOString(), text: 'Супервизор: клиенту назвали не ту дату', st: 'ok' }]);
  const fine = put('done', [{ at: new Date().toISOString(), text: 'Сделал: ответ ушёл', st: 'ok' }]);
  collectErrors();
  const of = (id) => lastErrors(200).find((e) => e.area === 'desk' && e.case === id);
  assert.match(of(no).now, /спроси механика/);
  assert.match(of(back).now, /вернули/);
  assert.equal(of(seen).now, 'клиенту назвали не ту дату');
  assert.equal(of(fine), undefined);
  assert.ok(byWeek()[0].desk >= 3);
});

test('разовая правка: диспетчер включается только вместе с автопилотом, лимиты растут на его долю, уехавшего не спрашивает', async () => {
  const { deskOn893 } = await import('../src/oneOffFixes.js');
  const now = Date.now();
  desk.setDesk(false); desk.setAway([]);
  db.setSetting('ai.bot.dispatcher.budget_usd', '10'); db.setSetting('ai_limit_usd', '109');
  await deskOn893(now);
  assert.equal(desk.isOnDesk(), false, 'автопилот на этом сервере не включали');
  db.setSetting('fix:autopilot-on-884', 'done');
  await deskOn893(now);
  assert.equal(desk.isOnDesk(), true);
  assert.equal(db.getSetting('ai.bot.dispatcher.budget_usd'), '90');
  assert.equal(db.getSetting('ai_limit_usd'), '189');
  assert.deepEqual(desk.settings().away.map((a) => a.name), ['Nic']);
  // Второй раз – ничего: владелец мог уже остановить и поменять лимит
  desk.setDesk(false); db.setSetting('ai_limit_usd', '150');
  await deskOn893(now);
  assert.equal(desk.isOnDesk(), false);
  assert.equal(db.getSetting('ai_limit_usd'), '150');
  desk.setAway([]);
});

test('решение без повторов: текст сообщения отдельно, вместо «жду» – ответ владельца', async () => {
  reset();
  const A = unit('7931', 'Forza 350'); unit('7932', 'XMAX', 'scooter', 'Yamaha');
  wrote('66800000042', 'Здравствуйте, бронирую', 'Boris Test');
  book(A, 2, 6, 'Anna Test', '+66 80 000 0041'); book(A, 4, 9, 'Boris Test', '+66 80 000 0042');
  await fresh(); await alerts.alertsTick();
  await tick();
  const c = desk.deskView().waiting.find((x) => x.plate === '7931');
  assert.ok(c, 'другая модель – решает владелец');
  assert.match(c.decision, /^предложить замену клиенту Boris Test$/);
  assert.match(c.words, /Здравствуйте![\s\S]*Вам подойдёт\?/);
  assert.deepEqual([c.steps.at(-1).text, c.steps.at(-1).st], ['Жду вашего ответа', 'wait']);
  assert.equal(plain(tg.at(-1)).match(/Вам подойдёт/g).length, 1, 'и в Telegram один раз');
  await desk.answerCase(c.id, 'no', BOSS);
  const done = desk.deskView().feed.find((x) => x.id === c.id);
  assert.equal(done.steps.some((s) => s.st === 'wait'), false);
  assert.equal(done.steps.some((s) => s.st === 'you' && /^Owner Test: /.test(s.text)), true);
});

/* ------------------------------------------------------------ «Аналитик проверил» и жёсткие правила (01.01.2027) */
const check = await import('../src/deskCheck.js');
let gid = 0;
const groupSaid = (kind, plate, text, minutesAgo = 0) => {
  const id = `desk-g${gid += 1}`;
  db.raw.prepare("INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status, data) VALUES (?, 'test', ?, 'x@c.us', 'Test Driver', ?, ?, 'ok', '{}')").run(id, new Date(Date.now() - minutesAgo * MIN).toISOString(), text, kind);
  db.raw.prepare("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, 'main')").run(id, plate);
};

test('другая модель в тексте: номер, название с опечаткой, RU/EN/TH; вопрос о состоянии и та же модель — не предложение', () => {
  const rows = [{ plate: '7941', model: 'Yamaha Tracer 9 GT', type: 'motorcycle' }, { plate: '7942', model: 'Ducati Hypermotard 950', type: 'motorcycle' }, { plate: '7943', model: 'Honda ADV 350', type: 'scooter' }, { plate: '7944', model: 'Honda ADV 350', type: 'scooter' }, { plate: '7945', model: 'Lambretta V200', type: 'scooter' }];
  const card = { plate: '7941' };
  const ask = (t, c = card, said = '') => check.otherModel(t, { card: c, rows, said });
  assert.equal(ask('Предложи клиенту Ducati Hypermotard 950 7942 вместо Tracer'), 'power');
  assert.equal(ask('Can you offer him the Ducati Hypermotar 950 instead?'), 'power');
  assert.equal(ask('Предложите Lambretta V200'), 'offer_other');
  assert.equal(ask('Замени на 7945, пожалуйста'), 'offer_other');
  assert.equal(ask('เปลี่ยนเป็น Lambretta V200 ได้ไหม'), 'offer_other');
  // Предложение вопросом: «согласен ли», «устроит ли», «is he OK with»
  assert.equal(ask('Свяжитесь с ним и спросите, согласен ли он на Ducati Hypermotard 950 7942'), 'power');
  assert.equal(ask("Please contact him and ask if he's OK with the Ducati Hypermotard 950 7942"), 'power');
  assert.equal(ask('Устроит ли его Lambretta V200?'), 'offer_other');
  assert.equal(ask('Ask if he wants the Lambretta V200'), 'offer_other');
  // Клиент просит сам: это его слова, а не наше предложение
  assert.equal(ask('Клиент просит заменить Yamaha Tracer 9 GT 7941 на Lambretta V200 7945 2 января. Можем так сделать?'), null);
  assert.equal(ask('The client asks to swap the Tracer 9 GT 7941 for the Lambretta V200 7945 on January 2; can we do that?'), null);
  assert.equal(ask('Клиент просит заменить мотоцикл, поменяйте на Lambretta V200'), 'offer_other');
  assert.equal(ask('Клиент хочет другой скутер, предложите Lambretta V200'), 'offer_other');
  assert.equal(ask('Какая резина на Ducati Hypermotard 950?'), null, 'вопрос о состоянии');
  assert.equal(ask('Заменить масло на Yamaha Tracer 9 GT 7941'), null, 'своя техника');
  assert.equal(ask('Поменяем на такой же, 7944', { plate: '7943' }), null, 'та же модель');
  assert.equal(ask('Можем предложить Lambretta V200', {}, 'Is Lambretta V200 free?'), null, 'клиент сам её назвал');
  assert.equal(ask('Можем предложить Lambretta V200', {}, 'Is ADV 350 free?'), 'offer_other');
});

test('ИИ просит механика предложить клиенту другую модель — без владельца не уходит', async () => {
  reset();
  const A = unit('7951', 'ADV 350'); unit('7952', 'V200', 'scooter', 'Lambretta');
  wrote('66800000003', 'ok', 'Test Mechanic');
  wrote('66800000045', 'My scooter has a problem', 'Eve Test');
  addStatusEvent(A, { kind: 'rent', from: day(-2), to: day(5), clientName: 'Eve Test', clientPhone: '+66 80 000 0045' }, BOSS);
  skip(5);
  event({ key: 'promise:eve', title: 'Бот обещал менеджера: Eve Test', text: 'My scooter has a problem', plate: '7951', chatKey: 'wa:66800000045', data: { own: 'answer' } });
  say((t) => ({ option: pick(t, /^say:person/), story: 'У Eve Test проблема со скутером, она ждёт ответа.', decision: 'Попросить механика предложить Lambretta', because: 'Скутер сломан.', text: 'Предложи клиенту Lambretta V200 7952 вместо ADV.' }));
  await tick();
  assert.equal(last().state, 'ask');
  assert.equal(last().trust, 'offer_other');
  assert.equal(sent.length, 0, 'механику ничего не ушло');
  assert.match(plain(tg.at(-1)), /Что произошло: У Eve Test проблема[\s\S]*Аналитик проверил: календарь[\s\S]*это другая модель/);
  assert.match(asked[0].content[0].text, /ANALYST CHECKED:[\s\S]*Календарь:[\s\S]*7951: аренда/);
});

test('технику уже забрали: клиента не спрашиваем, когда вернёт; новая выдача это отменяет', async () => {
  reset();
  const A = unit('7953', 'XMAX 300', 'scooter', 'Yamaha');
  wrote('66800000003', 'ok', 'Test Mechanic');
  wrote('66800000046', 'Thank you', 'Fay Test');
  addStatusEvent(A, { kind: 'rent', from: day(-5), to: day(0), clientName: 'Fay Test', clientPhone: '+66 80 000 0046' }, BOSS);
  assert.equal(check.pickedUp('7953', Date.now()), null);
  groupSaid('pickup_task', '7953', 'To pick up\nYamaha XMAX #7953\nTime: 11am', 60);
  assert.equal(check.pickedUp('7953', Date.now()), null, 'час назад отправили — ещё едут');
  skip(70);
  assert.ok(check.pickedUp('7953', Date.now()).task);
  event({ key: 'late:7953', kind: 'late', title: 'Yamaha XMAX 300 7953: возврат не записан', text: 'Аренда закончилась.', plate: '7953', card: `v:${A.id}` });
  await tick();
  const c = rows().find((r) => r.event_key === 'late:7953');
  assert.ok(c, JSON.stringify([...desk._quiet.values()]));
  assert.equal(JSON.parse(c.option).key, 'returned', 'спрашиваем своих, вернулся ли');
  assert.match(c.because, /уже отправляли|уже у нас/);
  assert.equal(sent.some((m) => /66800000046/.test(m.to)), false);
  for (const t of ['Когда вы вернёте скутер?', 'Во сколько сможете вернуть?', 'When will you return the bike?', 'What time can you bring the scooter back?']) {
    assert.equal(check.asksReturn(t), true, t);
    assert.ok(desk.inspect({ id: 'say:c1', type: 'ask', trust: 'ask_client', text: t }, {}, '', { back: { text: 'x' } }).bad, t);
  }
  assert.equal(check.asksReturn('Вернём вам залог сегодня'), false);
  groupSaid('issue', '7953', 'Rented Yamaha XMAX #7953', 1);
  assert.equal(check.pickedUp('7953', Date.now()), null);
});

test('другой вариант сразу из вопроса: выбран цифрой — сделан, прошлый ответ стал уроком', async () => {
  reset();
  wrote('66800000034', 'How much for a month?', 'Dan Test');
  skip(5);
  event({ key: 'promise:dan5', title: 'Бот обещал менеджера: Dan Test', text: 'How much for a month?', chatKey: 'wa:66800000034', data: { own: 'answer' } });
  say({ option: 'reply', decision: 'дать скидку', because: 'Просит.', text: 'Дадим скидку.', source: 'portal', others: [{ option: 'bot', effect: 'бот сам назовёт цену из прайса' }, { option: 'нет такого', effect: 'x' }] });
  await tick();
  const view = desk.deskView().waiting[0];
  assert.match(view.alts[0].label, /боту/i);
  assert.equal(view.alts[0].effect, 'бот сам назовёт цену из прайса');
  assert.ok(view.checked.length);
  await press(keys(tg.at(-1)).find((b) => b.text === 'Вариант 1'));
  assert.equal(last().state, 'done');
  assert.equal(replays.length, 1);
  assert.match(replays[0].text, /How much for a month\?$/);
  const first = rows().at(-2);
  assert.match(first.answer, /^выбрал другое: /);
  assert.equal(desk.trustOf('reply_risky').free, false);
  event({ key: 'promise:dan6', title: 'Бот обещал менеджера: Dan Test', text: 'And a year?', chatKey: 'wa:66800000034', data: { own: 'answer' } });
  wrote('66800000034', 'And a year?', 'Dan Test'); skip(5);
  await tick();
  assert.match(asked.at(-1).content[0].text, /OWNER'S PAST ANSWERS:[\s\S]*предложил «дать скидку», владелец: «выбрал другое: /);
});

test('одно дело — один вопрос: вторая тревога о той же технике ждёт ответа на первую', async () => {
  reset();
  event({ key: 'promise:tw1', title: 'Бот обещал менеджера: Dan Test', text: 'x?', chatKey: 'wa:66800000034', data: { own: 'answer' } });
  say({ option: 'reply', decision: 'дать скидку', because: 'Просит.', text: 'Дадим скидку.', source: 'portal' });
  await tick();
  event({ key: 'promise:tw2', title: 'Dan Test ждёт ответа', text: 'y?', chatKey: 'wa:66800000034', data: { own: 'answer' } });
  await tick(); await tick();
  assert.equal(rows().filter((r) => r.state === 'ask').length, 1);
  assert.equal(tg.filter((m) => /Решение:/.test(m.text)).length, 1);
  await desk.answerCase(last().id, 'yes', BOSS);
  skip(1);
  await tick();
  assert.equal(rows().length, 2, 'ответили — второе дело пошло дальше');
});

test('разовая правка: предел диспетчера 90 → 30, общий меньше на столько же; своё число владельца не трогаем', async () => {
  const { deskBudget896 } = await import('../src/oneOffFixes.js');
  db.setSetting('ai.bot.dispatcher.budget_usd', '90'); db.setSetting('ai_limit_usd', '189');
  await deskBudget896();
  assert.deepEqual([db.getSetting('ai.bot.dispatcher.budget_usd'), db.getSetting('ai_limit_usd')], ['30', '129']);
  db.raw.prepare("DELETE FROM settings WHERE key = 'fix:desk-budget-896'").run();
  db.setSetting('ai.bot.dispatcher.budget_usd', '50');
  await deskBudget896();
  assert.deepEqual([db.getSetting('ai.bot.dispatcher.budget_usd'), db.getSetting('ai_limit_usd')], ['50', '129']);
});

test('выходной: сотрудника не спрашиваем; несрочное ждёт его рабочего дня, срочное — сразу другому; красное в очереди первым', async () => {
  reset();
  const { workLine } = await import('../src/waLine.js');
  workLine.connected = () => true;
  for (const tel of ['66800000003', '66800000006', '66800000007']) wrote(tel, 'ok', 'Test');
  skip(5);
  const note = (text) => db.raw.prepare("INSERT INTO wp_messages (id, chat, at, who, text) VALUES (?, 'wa:work:66800000078', ?, 'we', ?)").run(`OFF${Math.random()}`, new Date().toISOString(), text);
  const v = unit('7981', 'Click 160');
  const soft = event({ key: 'tax:7981', kind: 'tax', level: 'yellow', title: 'Налог кончается: Honda Click 160 7981', text: 'Налог до 15 марта', plate: '7981', vehicleId: v.id, data: { days: 5 } });
  await tick();
  const first = last();
  assert.equal(first.event_id, soft.id);
  const asks = JSON.parse(first.option);
  assert.equal(asks.trust, 'ask_staff');
  // Предложил спросить — и тут стало известно, что у всех, кроме менеджера, выходной
  db.raw.prepare("UPDATE disp_cases SET state = 'ask' WHERE id = ?").run(first.id);
  db.raw.exec('DELETE FROM ap_tasks');
  const before = sent.length;
  note('Since all the drivers and mechanic off today, its only me sir.');
  await tick();
  const row = rows().find((c) => c.id === first.id);
  assert.equal(row.state, 'gone');
  assert.match(row.result, /сегодня выходной, спрошу в рабочий день/);
  assert.ok(Date.parse(row.next_at) > Date.now() + 10 * 3600000, 'до утра');
  skip(70); await tick();
  assert.equal(sent.length, before, 'никого не дёргаем: налог подождёт');
  // Срочное — тому, кто работает
  wrote('66800000035', 'Where is my bike?', 'Dan Test');
  const red = event({ key: 'promise:off', title: 'Бот обещал менеджера: Dan Test', text: 'Where is my bike?', chatKey: 'wa:66800000035', data: { own: 'answer' } });
  let seen = '';
  say((t) => { seen = t.split('OPTIONS:')[1]; return { option: pick(t, /^say:person/), decision: 'спросить менеджера', because: 'Клиент ждёт.', text: 'Где сейчас мотоцикл клиента?' }; });
  await tick();
  assert.equal(last().event_id, red.id);
  assert.equal(JSON.parse(last().option).who, 'Test Jay');
  assert.doesNotMatch(seen, /Test Mechanic|Test Driver/);
  // В очереди сначала красное, даже если жёлтое спросили раньше
  db.raw.prepare("UPDATE disp_cases SET state = 'ask', option = json_set(option, '$.trust', 'reply') WHERE id IN (?, ?)").run(first.id, last().id);
  const view = desk.deskView();
  assert.deepEqual(view.waiting.map((c) => c.event), [red.id, soft.id]);
  assert.equal(view.now.event, red.id);
  db.raw.exec('DELETE FROM wp_messages');
});

test('вопрос о клиенте — менеджеру: курьеру только поездки, его не спрашивают, даже если открыт чат только с ним', async () => {
  reset();
  db.raw.exec("DELETE FROM wp_messages");
  const { workLine } = await import('../src/waLine.js');
  workLine.connected = () => true;
  const roles = { manager: ['66800000007', 'Test Jay'], courier: ['66800000006', 'Test Driver'], service: ['66800000003', 'Test Mechanic'] };
  wrote('66800000036', 'Hello? Any news about my booking?', 'Eve Test');
  for (const [tel, name] of Object.values(roles)) wrote(tel, 'ok', name);
  skip(5);
  const red = event({ key: 'promise:duty', title: 'Бот обещал менеджера: Eve Test', text: 'Any news about my booking?', chatKey: 'wa:66800000036', data: { own: 'answer' } });
  let seen = '';
  say((t) => { seen = t.split('OPTIONS:')[1]; return { option: pick(t, /^ask:person.*answer_client/), decision: 'попросить менеджера ответить', because: 'Клиент ждёт.' }; });
  await tick();
  assert.equal(last().event_id, red.id);
  assert.equal(JSON.parse(last().option).who, 'Test Jay', seen);
  assert.doesNotMatch(seen, /Test Driver/);
  assert.doesNotMatch(seen.split('\n').filter((l) => /Test Mechanic/.test(l)).join('\n'), /ответ\S* ему|ждёт ответа/, 'механику — только о технике');
  // Механику своими словами: о технике можно, «напишите клиенту» — нельзя
  const mech = { type: 'say', trust: 'ask_staff', staff: true, roleId: 'service', who: 'Test Mechanic' };
  assert.ok(desk.inspect(mech, { text: 'Клиент спрашивает, можно ли поставить кофр?' }, '').option);
  assert.match(desk.inspect(mech, { text: 'Свяжитесь с ним, пожалуйста, сегодня' }, '').bad || '', /менеджера/);

  // Прежние вопросы, ушедшие не тому: снимаются сами, молча; дело получает менеджер
  db.raw.exec('DELETE FROM ap_tasks; DELETE FROM disp_cases');
  const key = tasks.roster().find((p) => p.name === 'Test Driver').key;
  const put = (text, by = 'ИИ-диспетчер') => Number(db.raw.prepare(`INSERT INTO ap_tasks (at, kind, card, target, who, name, channel, address, lang, text, text_ru, state, red_at, by_email, by_name)
    VALUES (?, 'ask', 'c:wa:66800000036', 'person', ?, 'Test Driver', 'bot', 'x', 'en', ?, ?, 'wait', ?, 'ai-dispatcher', ?)`).run(new Date().toISOString(), key, text, text, new Date().toISOString(), by).lastInsertRowid);
  const wrong = put('Клиент Eve Test ждёт ответа. Ответьте ему, пожалуйста, сейчас и напишите мне, что решили.'), free = put('Свяжитесь с ним, пожалуйста, и спросите, подходит ли другой день.');
  const ride = put('Honda Click 160 7981: где сейчас стоит?'), asked2 = put('Свяжитесь с клиентом, вы его знаете.', 'Owner Test');
  ev.openEvent({ module: 'base', kind: 'noanswer', level: 'red', key: `noanswer:${wrong}`, title: 'Нет ответа: Test Driver', text: '', data: { taskId: wrong } });
  const before = sent.length;
  await tasks.tasksTick(Date.now());
  const state = (id) => db.raw.prepare('SELECT state FROM ap_tasks WHERE id = ?').get(id).state;
  assert.deepEqual([wrong, free, ride, asked2].map(state), ['off', 'off', 'wait', 'wait'], 'поездку и то, что спросил сам владелец, не трогаем');
  assert.equal(ev.liveEvents().some((e) => e.key === `noanswer:${wrong}`), false, 'красная строка закрыта');
  assert.equal(sent.length, before, 'курьеру ничего не пишем');
  await tick();
  assert.equal(JSON.parse(last().option).who, 'Test Jay');
});
