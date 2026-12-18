// Telegram без ника (@…): после «Да, отправить» бот просит номер — кнопкой «📱 Отправить мой номер»
// (или словами), можно «Пропустить». С ником — как раньше, сразу заявка. Ник, заведённый позже, — в заявке
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
// Порядок загрузки — как у сервера (index.js → staffPortal.js): у модулей есть взаимные импорты
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { handleClientText, handleClientChoice } = await import('../src/client.js');

/** Клиент в Telegram (username — ник или null) с записью всего, что ответил бот */
function fakeChat(id, username = null) {
  const out = [];
  const ui = {
    b: (s) => s, esc: (s) => s, restartHint: () => '',
    send: async (text, opts = {}) => { out.push({ text, options: [], removeKeyboard: Boolean(opts.removeKeyboard) }); },
    choices: async (text, options) => { out.push({ text, options: options.map((o) => o.id) }); },
    askContact: async (text, { share, skip }) => { out.push({ text, contact: [share, skip] }); },
    ack: async () => {}, closeChoices: async () => {}
  };
  return { chat: { channel: 'telegram', key: `tg:${id}`, id, name: 'Ann', username, ui }, out, last: () => out[out.length - 1] };
}

/** Тип → даты → самовывоз — и карточка «Всё верно?» («откуда узнали» — после заявки) */
async function upToConfirm(c) {
  db.setChatLanguage(c.chat.key, 'ru');
  await handleClientChoice(c.chat, 'type', 'scooter');
  await handleClientText(c.chat, '5.03 - 12.03');
  await handleClientText(c.chat, 'заберу в офисе около 11');
  assert.equal(db.getSession(c.chat.key).step, 'confirm');
}

const requests = (chatId) => db.raw.prepare('SELECT * FROM requests WHERE client_chat_id = ? ORDER BY id').all(String(chatId));

test('без ника: после «Да» — просьба о номере; номер кнопкой Telegram — в заявке', async () => {
  const c = fakeChat(951);
  await upToConfirm(c);
  await handleClientChoice(c.chat, 'confirm', 'yes');
  assert.equal(requests(951).length, 0, 'заявки ещё нет');
  assert.equal(db.getSession(c.chat.key).step, 'phone');
  assert.match(c.last().text, /Последний шаг/);
  assert.deepEqual(c.last().contact, ['📱 Отправить мой номер', 'Пропустить']);
  await handleClientText(c.chat, '', { phone: '+66800000001', name: 'Ann' });
  const [r] = requests(951);
  assert.ok(r, 'заявка ушла');
  assert.equal(r.client_phone, '+66800000001');
  assert.equal(r.client_username, null);
  assert.equal(r.handover, 'pickup');
  assert.ok(c.out.some((x) => x.removeKeyboard), 'клавиатура с кнопкой номера убрана');
  // Заявка ушла — последним вопросом «откуда узнали»
  assert.equal(db.getSession(c.chat.key).step, 'heardAfter');
  assert.match(c.last().text, /последний вопрос: откуда вы о нас узнали/);
});

test('без ника: «Пропустить» — заявка без номера', async () => {
  const c = fakeChat(952);
  await upToConfirm(c);
  await handleClientChoice(c.chat, 'confirm', 'yes');
  await handleClientText(c.chat, 'Пропустить');
  const [r] = requests(952);
  assert.ok(r);
  assert.equal(r.client_phone, null);
  assert.ok(c.out.some((x) => x.removeKeyboard));
});

test('без ника: номер словами — в заявке', async () => {
  const c = fakeChat(953);
  await upToConfirm(c);
  await handleClientChoice(c.chat, 'confirm', 'yes');
  await handleClientText(c.chat, '+66 80 000 0002');
  assert.equal(requests(953)[0]?.client_phone, '+66 80 000 0002');
});

test('без ника: другое сообщение — та же просьба ещё раз, со второго — заявка и без номера', async () => {
  const c = fakeChat(954);
  await upToConfirm(c);
  await handleClientChoice(c.chat, 'confirm', 'yes');
  await handleClientText(c.chat, 'а зачем вам номер?');
  assert.equal(requests(954).length, 0);
  assert.match(c.last().text, /напишите номер или нажмите «Пропустить»/);
  // Старая кнопка «Да» — та же просьба, вторая заявка не появится
  await handleClientChoice(c.chat, 'confirm', 'yes');
  assert.equal(db.getSession(c.chat.key).step, 'phone');
  await handleClientText(c.chat, 'ну ладно');
  assert.equal(requests(954).length, 1);
  assert.equal(requests(954)[0].client_phone, null);
});

test('«Назад» с просьбы о номере — снова карточка «Всё верно?»', async () => {
  const c = fakeChat(955);
  await upToConfirm(c);
  await handleClientChoice(c.chat, 'confirm', 'yes');
  await handleClientText(c.chat, 'назад');
  assert.equal(db.getSession(c.chat.key).step, 'confirm');
  assert.ok(c.last().options.includes('confirm:yes'));
  assert.equal(requests(955).length, 0);
});

test('с ником — номер не спрашиваем, заявка сразу и с ником', async () => {
  const c = fakeChat(956, 'ann_test');
  await upToConfirm(c);
  await handleClientChoice(c.chat, 'confirm', 'yes');
  assert.equal(c.out.some((x) => x.contact), false);
  const [r] = requests(956);
  assert.equal(r.client_username, 'ann_test');
});

test('ник, заведённый или сменённый позже, — во всех заявках этого чата Telegram', () => {
  const a = db.createRequest({ channel: 'telegram', clientChatId: 957, clientName: 'Bob', vehicleType: 'car' });
  const b = db.createRequest({ channel: 'telegram', clientChatId: 957, clientName: 'Bob', kind: 'question' });
  const wa = db.createRequest({ channel: 'whatsapp', clientChatId: 957, clientName: 'Bob', vehicleType: 'car' });
  assert.equal(db.refreshRequestUsername(957, '@bob_new'), 2);
  assert.equal(db.refreshRequestUsername(957, 'bob_new'), 0, 'тот же ник — ничего не меняем');
  const nick = (id) => db.raw.prepare('SELECT client_username FROM requests WHERE id = ?').get(id).client_username;
  assert.equal(nick(a.id), 'bob_new');
  assert.equal(nick(b.id), 'bob_new');
  assert.equal(nick(wa.id), null, 'WhatsApp не трогаем');
  assert.equal(db.refreshRequestUsername(957, 'bob_2'), 2, 'сменил ник — свежий');
  assert.equal(db.refreshRequestUsername(957, ''), 0);
});
