// WhatsApp без кнопок: как клиент выбирает модель из показанных фото.
// А — ответ (свайп) на фото модели: «хочу этот» = эта модель, без ИИ;
// Б — фото с номерами 1️⃣ 2️⃣ 3️⃣: цифра или название — точный выбор;
// В — «хочу этот» без ответа на фото: модель, о которой шёл разговор, иначе бот переспрашивает.
// Данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();

// Заглушка Claude: ответы ИИ по очереди (кончились — «answer» с пустым текстом)
const queue = [];
const blank = { language: 'ru', intent: 'answer', reply: '', outro: '', vehicleType: '', dateFrom: '', dateTo: '', wishes: '', options: [], model: '', heard: '', heardText: '', handover: '', handoverTime: '', managerNote: '', suspicion: '' };
const claude = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    const answer = { ...blank, ...(queue.shift() || { reply: 'Хорошо.' }) };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer) }], usage: { input_tokens: 10, output_tokens: 10 } }));
  });
});
await new Promise((r) => claude.listen(0, '127.0.0.1', r));
after(() => { claude.closeAllConnections(); claude.close(); });
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${claude.address().port}`;
process.env.ANTHROPIC_API_KEY = 'test-key';
delete process.env.ANTHROPIC_API_KEY_CLIENT_BOT;

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { handleClientText, handleClientChoice, isPickWords, modelOfCaption, pickByReply } = await import('../src/client.js');
const { wabotUi, pickChoice } = await import('../src/channels/wabot.js');
const { logOut, botPhotoCaption } = await import('../src/botChats.js');

const by = 'boss@test';
saveVehicle({ plate: '7101', type: 'car', brand: 'MG', model: '3', clientModel: 'MG3' }, by);
saveVehicle({ plate: '7102', type: 'car', brand: 'MG', model: 'ZS', clientModel: 'MG ZS' }, by);
saveVehicle({ plate: '7103', type: 'car', brand: 'Toyota', model: 'Yaris', clientModel: 'Toyota Yaris' }, by);

const iso = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const FROM = iso(20);
const TO = iso(26);

/** Клиент в WhatsApp: настоящий адаптер WhatsApp, всё, что ушло клиенту, — в out */
function waChat(n) {
  const key = `wa:6690000${n}`;
  const out = [];
  const mk = () => wabotUi(key, async (text) => { out.push(text); }, null);
  const chat = { channel: 'whatsapp', key, id: `6690000${n}@s.whatsapp.net`, name: 'Test Client', phone: `+6690000${n}`, ui: mk(), managerOption: true };
  const say = async (text, { repliedTo = null } = {}) => {
    chat.ui = mk();
    chat.repliedTo = repliedTo;
    try { await handleClientText(chat, text); } finally { await chat.ui.flush(); }
  };
  const pick = async (text) => {
    chat.ui = mk();
    try {
      const choice = pickChoice(key, text);
      if (choice) await handleClientChoice(chat, choice.action, choice.value);
      return choice;
    } finally { await chat.ui.flush(); }
  };
  const reply = async (model, text) => {
    chat.ui = mk();
    chat.repliedTo = model;
    try { return await pickByReply(chat, model, text); } finally { await chat.ui.flush(); }
  };
  return { chat, key, out, say, pick, reply, all: () => out.join('\n---\n') };
}

/** Тип и даты → поиск → показ трёх машин */
async function showThree(c) {
  db.setChatLanguage(c.key, 'ru');
  queue.push(
    { intent: 'search', vehicleType: 'car', dateFrom: FROM, dateTo: TO },
    { intent: 'show', vehicleType: 'car', dateFrom: FROM, dateTo: TO, reply: 'Вот что свободно:', outro: 'Какая нравится?', options: [{ model: 'MG3', pitch: 'экономичная' }, { model: 'MG ZS', pitch: 'просторная' }, { model: 'Toyota Yaris', pitch: 'надёжная' }] }
  );
  await c.say(`машину с ${FROM} по ${TO}`);
}

test('«хочу этот», «беру», 👍 — просто выбор; вопрос и другие слова — нет', () => {
  for (const s of ['Хочу этот', '✅ Хочу этот', 'беру!', 'Давайте его', 'вот эту машину', 'да', 'ок', '👍', 'I want this one', "I'll take it", 'this one please', 'เอาคันนี้ค่ะ', '就要这辆吧']) {
    assert.equal(isPickWords(s), true, s);
  }
  for (const s of ['а какой у него расход?', 'Сколько стоит этот', 'Ок, подумаю', 'хочу MG3', '2', 'хочу этот на неделю', 'is it automatic?', '', 'ราคาเท่าไหร่คะ']) {
    assert.equal(isPickWords(s), false, s);
  }
});

test('Б: на WhatsApp фото с номерами; цифра — точный выбор, без ИИ', async () => {
  const c = waChat(1);
  await showThree(c);
  const text = c.all();
  assert.match(text, /1️⃣ \*MG3\*/);
  assert.match(text, /2️⃣ \*MG ZS\*/);
  assert.match(text, /3️⃣ \*Toyota Yaris\*/);
  assert.match(text, /Какая нравится\?\nЧтобы выбрать, напишите номер \(1, 2 или 3\) или ответьте на фото 👆/);

  const before = queue.length;
  const choice = await c.pick('2');
  assert.deepEqual(choice, { action: 'pick', value: 'MG ZS' });
  assert.equal(queue.length, before, 'ИИ не спрашивали');
  assert.equal(db.getSession(c.key).model, 'MG ZS');
  assert.match(c.out.at(-1), /Вы выбрали: \*MG ZS\*/);
});

test('Б: название модели целиком — тоже выбор («mg 3» = MG3)', async () => {
  const c = waChat(2);
  await showThree(c);
  assert.deepEqual(await c.pick('mg 3'), { action: 'pick', value: 'MG3' });
  assert.equal(db.getSession(c.key).model, 'MG3');
});

test('А: ответ на фото модели — эта модель; вопрос про неё — не выбор', async () => {
  const c = waChat(3);
  await showThree(c);
  // Фото от бота с id сообщения в WhatsApp (так пишет журнал при отправке фото)
  logOut({ key: c.key, channel: 'whatsapp', text: '3️⃣ *Toyota Yaris*\nЗалог 5 000 ฿', media: 'photo', extId: 'BOTPHOTO3' });
  const caption = botPhotoCaption(c.key, 'BOTPHOTO3');
  assert.match(caption, /Toyota Yaris/);
  assert.equal(botPhotoCaption(c.key, 'NO-SUCH-ID'), null);
  assert.equal(modelOfCaption(c.key, caption), 'Toyota Yaris');

  assert.equal(await c.reply('Toyota Yaris', 'а какой у неё расход?'), false);
  assert.equal(db.getSession(c.key).model ?? null, null);

  const before = queue.length;
  assert.equal(await c.reply('Toyota Yaris', 'Хочу этот'), true);
  assert.equal(queue.length, before, 'ИИ не спрашивали');
  assert.equal(db.getSession(c.key).model, 'Toyota Yaris');
});

test('В: «хочу этот» без ответа на фото и без разговора об одной машине — бот спрашивает, какую', async () => {
  const c = waChat(4);
  await showThree(c);
  // ИИ угадал бы MG ZS — но клиент не сказал, какую
  queue.push({ intent: 'book', model: 'MG ZS', reply: 'Отлично, MG ZS!' });
  await c.say('Хочу этот');
  const last = c.out.at(-1);
  assert.match(last, /Уточните, пожалуйста, какой вариант вы выбрали\?/);
  assert.match(last, /1️⃣ MG3\n2️⃣ MG ZS\n3️⃣ Toyota Yaris/);
  assert.doesNotMatch(last, /Отлично, MG ZS/);
  assert.equal(db.getSession(c.key).model ?? null, null);
  // Ответ цифрой — точный выбор
  await c.pick('1');
  assert.equal(db.getSession(c.key).model, 'MG3');
});

test('В: разговор был про одну машину — «хочу этот» = она, даже если ИИ выбрал другую', async () => {
  const c = waChat(5);
  await showThree(c);
  // Клиент спросил про MG3, бот ответил про неё
  queue.push({ intent: 'answer', reply: 'У MG3 расход около 6 литров на 100 км.' });
  await c.say('А какой расход у MG3?');
  assert.equal(db.getSession(c.key).focus, 'MG3');
  // ИИ ошибся моделью — берём ту, о которой шёл разговор
  queue.push({ intent: 'book', model: 'MG ZS', reply: 'Отлично, MG ZS!' });
  await c.say('Хочу этот');
  assert.equal(db.getSession(c.key).model, 'MG3');
  assert.match(c.all(), /Вы выбрали: \*MG3\*/);
  assert.doesNotMatch(c.all(), /Отлично, MG ZS/);
});

test('номера фото действуют, пока разговор о них: бот ответил на другое — «2» уже не машина', async () => {
  const c = waChat(6);
  await showThree(c);
  queue.push({ intent: 'answer', reply: 'Да, доставка есть — 500 ฿ днём.' });
  await c.say('А доставка в отель есть?');
  assert.equal(pickChoice(c.key, '2'), null);
});

test('название модели в тексте с другими словами — выбор делает ИИ, как раньше', async () => {
  const c = waChat(7);
  await showThree(c);
  queue.push({ intent: 'book', model: 'Toyota Yaris', reply: 'Отлично, Toyota Yaris!' });
  await c.say('давайте тойоту ярис на эти даты');
  assert.equal(db.getSession(c.key).model, 'Toyota Yaris');
});
