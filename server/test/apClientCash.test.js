// 💵 Наличные: слова клиента (решение владельца 01.01.2027). Бот спрашивает клиента, сколько он отдал, — только в переписке,
// которую клиент начал сам; сошлось — молчим, не сошлось — владельцу три стороны рядом и две кнопки
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
process.env.ANTHROPIC_API_KEY = 'key-test';
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9';
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const ap = await import('../src/autopilot.js');
const ev = await import('../src/apEvents.js');
const { actions } = await import('../src/apRegistry.js');
const staff = await import('../src/apStaff.js');
await import('../src/apCash.js');
const cc = await import('../src/apClientCash.js');
const hand = await import('../src/cashOnHand.js');
const chats = await import('../src/botChats.js');
const journal = await import('../src/journal/journal.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { currentRates } = await import('../src/finance.js');
const { bangkokDay } = await import('../src/util.js');

const BOSS = { email: 'owner@example.com', name: 'Owner Test', role: 'admin', roleId: 'owner', perms: [] };
const add = (name, roleId, whatsapp) => access.saveStaff({ name, email: `${name.toLowerCase().replace(/\W+/g, '')}@example.com`, roleId, whatsapp, active: true }, 'test', { isAdminEmail: () => false });
add('Owner Test', 'owner', '66800000001');
add('Bee Courier', 'courier', '66800000002');
add('Amy Partner', 'agent', '66800000007');
for (const plate of ['8321', '8322', '8323', '8324', '8325', '8326', '8327', '8328', '8329']) saveVehicle({ plate, type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350' }, BOSS.email);
invalidateFleet();
db.setSetting('cash_hand_since', '2026-01-01T00:00:00Z');
staff.setStaffLink(() => ({ connected: true, group: '120363000000000009@g.us', me: '66800000099' }));
ap.setModule('receipts', true, BOSS);

const sent = [];
cc.setClientCashSend(async (chat, text) => { sent.push({ key: chat.chat_key, text }); chats.logOut({ key: chat.chat_key, text, who: 'bot', auto: 'cash' }); });
const BEE = '66800000002';
// Вчерашний полдень в Бангкоке
const NOON = Date.parse(`${bangkokDay(Date.now() - 86400000)}T12:00:00+07:00`);
let n = 0;
// Похожие отчёты одного автора за 6 часов считаются повтором: у каждого своя заметка
const NOTES = ['client has two helmets and a phone holder', 'left the passport copy in the office safe', 'wants a child seat on Sunday morning', 'small scratch on the left mirror, photo attached', 'asked about the ferry to Samui', 'full tank, return it full', 'rain coat under the seat, blue one', 'second key is with the wife', 'will call before the pick up', 'hotel reception knows the parking place', 'speaks French and a little English', 'needs the invoice by email'];
const day = (shift) => { const d = bangkokDay(NOON + shift * 86400000); return `${d.slice(8)}.${d.slice(5, 7)}.${d.slice(0, 4)}`; };
/** Отчёт группы о выдаче: sum — строка «Received», when — за сколько минут до полудня */
const report = (plate, phone, received, { author = BEE, rent = null, deposit = '300 usd', head = 'Rented', minutes = null } = {}) => {
  n += 1;
  rent ||= received.split(' thb')[0].concat(' thb');
  minutes ||= 60 + n * 7;
  const id = `CC${n}`;
  const text = [head, `Honda ADV 350 #${plate}`, `${day(0)} - ${day(7)} (7 days)`, rent ? `Rent: ${rent}` : '', deposit ? `Deposit: ${deposit}` : '', `Received: ${received}`, `Contact: ${phone}`, `Note: ${NOTES[n % NOTES.length]}`].filter(Boolean).join('\n');
  journal.storeMessage({ id, source: 'live', ts: new Date(NOON - minutes * 60000).toISOString(), author, authorName: 'Bee', text, mediaCount: 0, quotedId: null });
  hand.invalidateCash();
  return id;
};
/** Клиент когда-то сам написал боту */
const client = (phone, name, lang, { channel = 'whatsapp', address = null } = {}) => {
  const key = channel === 'telegram' ? `tg:${address}` : `wa:${phone}`;
  chats.logClientIn({ channel, key, address: address || `${phone}@s.whatsapp.net`, name, phone: channel === 'telegram' ? null : phone, text: 'hi' });
  db.raw.prepare('UPDATE bot_chats SET last_at = ?, last_client_at = ? WHERE chat_key = ?').run(new Date(NOON - 5 * 3600000).toISOString(), new Date(NOON - 5 * 3600000).toISOString(), key);
  db.raw.prepare('UPDATE bot_messages SET at = ? WHERE chat_key = ?').run(new Date(NOON - 5 * 3600000).toISOString(), key);
  if (lang) db.setChatLanguage(key, lang);
  return key;
};
const rowOf = (id) => db.raw.prepare("SELECT * FROM ap_cash WHERE message_id = ?").get(`c:${id}`);
const says = [];
const chatOf = (key) => ({ key, channel: key.startsWith('tg:') ? 'telegram' : 'whatsapp', ui: { send: async (t) => { says.push(t); chats.logOut({ key, text: t, who: 'bot' }); } } });
const press = (event, value) => actions.get('cash')({ event, value, who: { name: 'Owner Test' } });
const has = (name) => { hand.invalidateCash(); return Math.round(hand.cashOnHand(currentRates().rates).people.find((p) => p.name === name)?.thb || 0); };

test('ответ клиента: да, другая сумма, не платил, переводил — словами и с опечатками, на четырёх языках', () => {
  const asked = { cur: [{ currency: 'THB', amount: 3650 }, { currency: 'USD', amount: 300 }], thb: 13550, plate: '8321' };
  const is = (t, a = asked) => cc.readCash(t, a)?.is ?? null;
  for (const t of ['Да', 'да, всё верно', 'Все верно!', 'верно', '👍', 'Yes', 'Yes, that is right', 'correct', 'ok', 'ใช่ค่ะ', 'ถูกต้องครับ', '对', '没错', 'да, 3650 и 300 долларов', '3650 бат и 300$', 'Yes 3,650 baht and 300 usd', 'да 3650', 'Да. А когда вернёте залог?']) assert.equal(is(t), 'ok', t);
  const other = (t, a = asked) => { const x = cc.readCash(t, a); assert.equal(x?.is, 'other', t); return x.sums.map((s) => `${s.amount} ${s.currency}`).join(' + '); };
  assert.equal(other('нет, я отдал 3000 бат и 300 долларов'), '3000 THB + 300 USD');
  assert.equal(other('No, I gave 3650 baht and 200 usd'), '3650 THB + 200 USD');
  assert.equal(other('отдал 2 тыс и 300$'), '2000 THB + 300 USD');
  assert.equal(other('5000', { cur: [{ currency: 'THB', amount: 3650 }], thb: 3650 }), '5000 THB');
  assert.equal(other('ไม่ใช่ จ่าย 3,000 บาท', { cur: [{ currency: 'THB', amount: 3650 }], thb: 3650 }), '3000 THB');
  assert.equal(is('13500 бат всего'), 'ok', 'посчитал всё в батах');
  assert.equal(is('3600', { cur: [{ currency: 'THB', amount: 3650 }], thb: 3650 }), 'ok', 'округлил — не расхождение');
  for (const t of ['Я ничего не платил', 'я ещё не платила', "I didn't pay yet", 'I have not paid', 'ยังไม่ได้จ่ายค่ะ', '还没付']) assert.equal(is(t), 'none', t);
  for (const t of ['Я переводил на карту', 'нет, перевела по СБП переводом', 'I transferred it', 'paid by card', 'โอนแล้ว']) assert.deepEqual(cc.readCash(t, asked), { is: 'none', moved: true }, t);
  for (const t of ['Нет', 'no', 'неверно', 'not correct', 'ไม่ใช่']) assert.equal(is(t), 'no', t);
  // Это не о деньгах: разговор идёт дальше
  for (const t of ['А можно продлить ещё на 5 дней?', 'Где можно заправиться?', 'Сколько будет стоить доставка на 15 января?', 'Can I extend until 20 January?', 'Привет', 'Приеду в 18:30', '']) assert.equal(is(t), null, t);
});

test('суммы клиента: даты, время, номера машин и телефоны — не деньги', () => {
  const s = (t, p) => cc.saidSums(t, p).map((x) => `${x.amount}${x.currency ? ` ${x.currency}` : ''}`).join(' + ');
  assert.equal(s('3650'), '3650');
  assert.equal(s('3 650 бат + 300$'), '3650 THB + 300 USD');
  assert.equal(s('$300 и 12,500 thb'), '300 USD + 12500 THB');
  assert.equal(s('15к рублей'), '15000 RUB');
  assert.equal(s('5 января в 18:30, 7 дней'), '');
  assert.equal(s('8321', ['8321']), '');
  assert.equal(s('#8321'), '');
});

test('бот спрашивает в переписке клиента; «да» — сошлось, владельцу ничего', async () => {
  const key = client('66800000301', 'Иван', 'ru');
  const id = report('8321', '+66 80 000 0301', '3,650 thb + 300 usd in cash');
  assert.equal(await cc.clientCashTick(NOON), 1);
  assert.equal(sent.at(-1).key, key);
  assert.match(sent.at(-1).text, /Honda ADV 350\. У нас записано, что вы отдали наличными 3 650 ฿ и 300 USD вместе с залогом\. Всё верно\?/);
  assert.equal(rowOf(id).state, 'asked');
  assert.equal(await cc.clientCashTick(NOON + 60000), 0, 'второй раз не спрашиваем');
  assert.equal(await cc.clientCashReply(chatOf(key), 'Да, всё верно', NOON + 120000), true);
  assert.equal(says.at(-1), 'Спасибо, всё сошлось.');
  assert.equal(rowOf(id).state, 'ok');
  assert.equal(ev.eventByKey(`cash:client:${rowOf(id).id}`), null);
  assert.equal(await cc.clientCashReply(chatOf(key), 'да', NOON + 180000), false, 'больше не наш вопрос');
  assert.match(cc.confirmedToday(new Date(NOON - 86400000).toISOString()), /^Клиенты подтвердили наличные: 1 на/);
});

test('другая сумма — владельцу три стороны; «верно у клиента» меняет деньги на руках у того, кто принял', async () => {
  const key = client('66800000302', 'John', 'en');
  const id = report('8322', '+66800000302', '3,650 thb in cash', { deposit: '' });
  await cc.clientCashTick(NOON);
  assert.match(sent.at(-1).text, /Our records say you paid 3 650 ฿ in cash\. Is that right\?/);
  const before = has('Bee Courier');
  assert.equal(await cc.clientCashReply(chatOf(key), 'No, I gave 2500 baht', NOON + 60000), true);
  assert.equal(says.at(-1), 'Thank you for telling us. We will check our records.');
  const r = rowOf(id), e = ev.eventByKey(`cash:client:${r.id}`);
  assert.equal(r.state, 'differs');
  assert.match(e.title, /^Клиент отдал меньше на 1.150\s?฿: John$/);
  assert.match(e.text, /Honda ADV 350 #8322/);
  assert.match(e.text, /Клиент: 2 500 ฿ \(«No, I gave 2500 baht»\)/);
  assert.match(e.text, /Сотрудник Bee Courier: 3 650 ฿\./);
  assert.match(e.text, /В кассу пока не сдано\./);
  assert.match(await press(e, `cclient:${r.id}`), /На руках у Bee Courier теперь на 1.150\s?฿ меньше/);
  assert.equal(before - has('Bee Courier'), 1150);
  assert.ok(ev.eventById(e.id).doneAt);
});

test('«нет» без суммы: бот спрашивает, сколько; сумму не назвал — владелец узнаёт через полчаса', async () => {
  const key = client('66800000303', 'Пётр', 'ru');
  const id = report('8323', '+66800000303', '4,000 thb in cash', { deposit: '' });
  await cc.clientCashTick(NOON);
  assert.equal(await cc.clientCashReply(chatOf(key), 'Нет', NOON + 60000), true);
  assert.match(says.at(-1), /сколько наличных вы отдали и в какой валюте/);
  assert.equal(rowOf(id).state, 'no');
  db.raw.prepare('UPDATE ap_cash SET done_at = ? WHERE id = ?').run(new Date(NOON + 60000).toISOString(), rowOf(id).id);
  await cc.clientCashTick(NOON + 10 * 60000);
  assert.equal(rowOf(id).state, 'no');
  await cc.clientCashTick(NOON + 40 * 60000);
  const r = rowOf(id), e = ev.eventByKey(`cash:client:${r.id}`);
  assert.match(e.title, /^Клиент не согласен с суммой: Пётр$/);
  assert.deepEqual(e.data.acts.map((a) => a.label), ['Верно у сотрудника', 'Разобрался']);
  assert.equal(await press(e, `cstaff:${r.id}`), 'Записал: верно у сотрудника.');
  assert.equal(rowOf(id).state, 'ok');
});

test('первыми не пишем: нет переписки, писал только на рабочий телефон, говорит человек, ночь, агент', async () => {
  const before = sent.length;
  const none = report('8324', '+66800000304', '5,100 thb in cash', { deposit: '' });
  client('66800000305', 'Work Only', 'en');
  db.raw.prepare("UPDATE bot_chats SET chat_key = 'wa:work:66800000305' WHERE chat_key = 'wa:66800000305'").run();
  const work = report('8325', '+66800000305', '5,000 thb in cash', { deposit: '' });
  const busy = client('66800000306', 'Busy', 'en');
  chats.holdChat(busy, { name: 'Jay', email: 'jay@example.com' });
  const held = report('8326', '+66800000306', '5,300 thb in cash', { deposit: '' });
  client('66800000308', 'Agents Client', 'en');
  const agent = report('8327', '+66800000308', '6,000 thb in cash', { deposit: '', author: '66800000007' });
  await cc.clientCashTick(NOON);
  assert.equal(sent.length, before);
  for (const id of [none, work, held, agent]) assert.equal(rowOf(id), undefined);
  // Отсканировал QR из договора и написал сам — теперь можно
  client('66800000304', 'QR', 'en');
  await cc.clientCashTick(NOON + 9.5 * 3600000);
  assert.equal(sent.length, before, 'поздно вечером не пишем');
  await cc.clientCashTick(NOON + 60000);
  assert.equal(rowOf(none).state, 'asked');
});

test('ответил человеку, а не боту — «да» всё равно учтено; «да» на другой вопрос бота — не про деньги', async () => {
  const key = client('66800000311', 'Анна', 'ru');
  const id = report('8321', '+66800000311', '7,000 thb in cash', { deposit: '', head: 'Extension', minutes: 50 });
  await cc.clientCashTick(NOON);
  assert.equal(rowOf(id).state, 'asked');
  const at = (ms) => new Date(ms).toISOString();
  chats.logClientIn({ channel: 'whatsapp', key, address: '66800000311@s.whatsapp.net', name: 'Анна', phone: '66800000311', text: 'да, верно' });
  db.raw.prepare("UPDATE bot_messages SET at = ? WHERE chat_key = ? AND text = 'да, верно'").run(at(NOON + 60000), key);
  await cc.clientCashTick(NOON + 5 * 60000);
  assert.equal(rowOf(id).state, 'ok');

  const two = client('66800000312', 'Олег', 'ru');
  const other = report('8322', '+66800000312', '8,000 thb in cash', { deposit: '', head: 'Extension', minutes: 45 });
  await cc.clientCashTick(NOON + 60000);
  assert.equal(rowOf(other).state, 'asked');
  chats.logOut({ key: two, text: 'Передать менеджеру?', who: 'bot' });
  assert.equal(await cc.clientCashReply(chatOf(two), 'да', NOON + 120000), false);
  assert.equal(rowOf(other).state, 'asked');
  await cc.clientCashTick(NOON + 3 * 86400000);
  assert.equal(rowOf(other).state, 'off', 'двое суток тишины — забыли');
});

test('отдал только залог — так и спрашиваем', async () => {
  const key = client('66800000313', 'Иван', 'ru');
  const id = report('8329', '+66800000313', '300 usd in cash (Deposit)', { rent: '4,200 thb, already paid' });
  await cc.clientCashTick(NOON + 2 * 60000);
  assert.equal(rowOf(id)?.state, 'asked');
  assert.equal(sent.at(-1).key, key);
  assert.match(sent.at(-1).text, /отдали наличными 300 USD \(это залог\)\. Всё верно/);
});

test('не поняли, какие деньги в отчёте, — не спрашиваем', () => {
  const r = { thb: 18861, dep: 0, cur: [] };
  assert.equal(cc.givenCash({ ts: new Date(NOON).toISOString(), kind: 'issue', text: 'Received 8,640 thb + 300 usd', data: '{"fields":{"money":[]},"plates":[]}' }, r), null);
  assert.deepEqual(cc.givenCash({ ts: new Date(NOON).toISOString(), kind: 'issue', text: 'Received 8,640', data: '{"fields":{"money":[]},"plates":[]}' }, { ...r, thb: 8640 }), [{ currency: 'THB', amount: 8640 }]);
});
