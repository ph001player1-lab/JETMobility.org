// Бот перед заявкой спрашивает, как и когда нужна техника: доставка (куда, к какому времени)
// или сам заберёт в офисе (во сколько); ответ — в карточке подтверждения и в заявке менеджеру
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
// Порядок загрузки — как у сервера (index.js → staffPortal.js): у модулей есть взаимные импорты
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { handleClientText, handleClientChoice } = await import('../src/client.js');
const { formatStaffRequest } = await import('../src/format.js');
const { ZONE_RULE } = await import('../src/deliveryZone.js');
const m = await import('../src/requestMerge.js');
// Тексты для менеджеров здесь проверяем по-русски (по умолчанию — английский, см. requestsLang.test.js)
(await import('../src/groupTexts.js')).useRequestsLang(() => 'ru');

/** Клиент в Telegram с записью всего, что ответил бот */
function fakeChat(id) {
  const out = [];
  const ui = {
    b: (s) => s, esc: (s) => s, restartHint: () => '',
    send: async (text) => { out.push({ text, options: [] }); },
    choices: async (text, options) => { out.push({ text, options: options.map((o) => o.id) }); },
    ack: async () => {}, closeChoices: async () => {}
  };
  return { chat: { channel: 'telegram', key: `tg:${id}`, id, name: 'Ann', ui }, out, last: () => out[out.length - 1] };
}

/** Тип → даты → (свободных моделей нет — подберёт менеджер); «откуда узнали» — после заявки */
async function upToModel(c) {
  db.setChatLanguage(c.chat.key, 'ru');
  await handleClientChoice(c.chat, 'type', 'scooter');
  await handleClientText(c.chat, '5.03 - 12.03');
}

const lastRequest = (chatId) => db.raw.prepare('SELECT * FROM requests WHERE client_chat_id = ? ORDER BY id DESC LIMIT 1').get(String(chatId));

test('перед подтверждением — «доставка / заберу в офисе», затем время; в карточке и в заявке', async () => {
  const c = fakeChat(901);
  await upToModel(c);
  // Вопрос «как и когда» — не в начале, а после выбора, перед карточкой заявки
  assert.equal(db.getSession(c.chat.key).step, 'when');
  assert.deepEqual(c.last().options, ['when:delivery', 'when:pickup', 'back:1']);
  assert.match(c.last().text, /доставка/i);

  await handleClientChoice(c.chat, 'when', 'delivery');
  assert.match(c.last().text, /Куда и примерно к какому времени/);

  await handleClientText(c.chat, 'отель Andaman, Патонг, к 14:00');
  const card = c.last();
  assert.equal(db.getSession(c.chat.key).step, 'confirm');
  assert.match(card.text, /🚚 Доставка: отель Andaman, Патонг, к 14:00/);
  assert.ok(card.options.includes('confirm:yes'));

  await handleClientChoice(c.chat, 'confirm', 'yes');
  const r = lastRequest(901);
  assert.equal(r.handover, 'delivery');
  assert.equal(r.handover_time, 'отель Andaman, Патонг, к 14:00');
  assert.match(formatStaffRequest(r), /🚚 Доставка: отель Andaman, Патонг, к 14:00/);
});

test('доставка за пределы Пхукета: правило сразу и вопрос о месте на Пхукете, заявки с Самуи не бывает', async () => {
  const c = fakeChat(931);
  await upToModel(c);
  await handleClientChoice(c.chat, 'when', 'delivery');
  await handleClientText(c.chat, 'отель на Самуи, к 14:00');
  assert.ok(c.last().text.includes(ZONE_RULE.ru), c.last().text);
  assert.match(c.last().text, /Куда на Пхукете/);
  assert.equal(db.getSession(c.chat.key).step, 'when');
  await handleClientText(c.chat, 'доставьте в отель Andaman, Патонг, к 14:00');
  assert.match(c.last().text, /🚚 Доставка: .*Andaman, Патонг, к 14:00/);
  assert.equal(db.getSession(c.chat.key).step, 'confirm');
});

test('ответ словами сразу: «заберу сам в офисе около 11» — самовывоз', async () => {
  const c = fakeChat(902);
  await upToModel(c);
  await handleClientText(c.chat, 'заберу сам в офисе около 11');
  assert.match(c.last().text, /🏢 Заберёте в офисе: заберу сам в офисе около 11/);
  await handleClientChoice(c.chat, 'confirm', 'yes');
  const r = lastRequest(902);
  assert.equal(r.handover, 'pickup');
  assert.equal(r.handover_time, 'заберу сам в офисе около 11');
});

test('«Назад» с вопроса времени — снова выбор «доставка / заберу в офисе»', async () => {
  const c = fakeChat(903);
  await upToModel(c);
  await handleClientChoice(c.chat, 'when', 'pickup');
  await handleClientChoice(c.chat, 'back', '1');
  assert.deepEqual(c.last().options, ['when:delivery', 'when:pickup', 'back:1']);
  assert.equal(db.getSession(c.chat.key).handover, null);
});

test('«Изменить» в карточке — время не спрашиваем второй раз', async () => {
  const c = fakeChat(904);
  await upToModel(c);
  await handleClientText(c.chat, 'доставка к 10 утра');
  await handleClientChoice(c.chat, 'confirm', 'edit');
  // Список моделей пуст — сразу снова карточка, уже с тем же временем
  const s = db.getSession(c.chat.key);
  assert.equal(s.step, 'confirm');
  assert.equal(s.handoverTime, 'доставка к 10 утра');
});

test('время доставки переходит в открытую заявку при замене брони и при «Объединить»', async () => {
  const who = { channel: 'telegram', chatId: 905 };
  const base = { channel: 'telegram', clientChatId: 905, clientName: 'Bob', vehicleType: 'car', lang: 'ru' };
  const a = await m.placeBooking(who, { ...base, model: 'MG ZS', dateFrom: '2027-04-01', dateTo: '2027-04-05' });
  assert.equal(a.request.handover_time, null);
  const b = await m.placeBooking(who, { ...base, model: 'Ford EcoSport', dateFrom: '2027-04-01', dateTo: '2027-04-05', handover: 'pickup', handoverTime: 'около 12:00' }, { mode: 'replace' });
  assert.equal(b.how, 'replaced');
  assert.equal(db.getRequest(a.request.id).handover, 'pickup');
  assert.equal(db.getRequest(a.request.id).handover_time, 'около 12:00');

  const q = db.createRequest({ channel: 'telegram', clientChatId: 906, clientName: 'Eve', kind: 'question' });
  const d = db.createRequest({ channel: 'telegram', clientChatId: 906, clientName: 'Eve', vehicleType: 'scooter', handover: 'delivery', handoverTime: 'к 9:00, Карон' });
  await m.mergeRequests(q.id, d.id, { email: 'boss@test', name: 'Boss' });
  assert.equal(db.getRequest(q.id).handover, 'delivery');
  assert.equal(db.getRequest(q.id).handover_time, 'к 9:00, Карон');
});
