// Разговор при аварии (решение владельца 02.01): отвечает код — все ли целы, место, фото, рабочий номер; торга,
// повторных вопросов о месте и пустого номера нет. Слова — с опечатками, на четырёх языках. Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const { saysAccident, accidentTurn, accidentReply, accidentOf, helpPhone } = await import('../src/accidentTalk.js');
const { asksDiscount } = await import('../src/apDiscount.js');
const { urgentWords } = await import('../src/botHandoff.js');
const { saysTrouble } = await import('../src/apAlerts.js');
const { withoutNumbers, strangeNumbers } = await import('../src/botOutgoing.js');
const { companyNumbers } = await import('../src/botAi.js');

test('авария: слова клиента на четырёх языках и с опечатками', () => {
  for (const t of ['There is a small car incident', 'We had an accident', 'we had an acident', 'A car hit me', 'I hit a parked car', 'Someone bumped into us', 'I crashed the scooter', 'We fell off the bike',
    'У нас авария', 'у меня авaрия', 'Попал в ДТП', 'попали в авраию', 'В нас врезалась машина', 'Въехал в меня скутер', 'мы упали с байка', 'Случилось дтп, залог вернёте?', 'We had an accident, what about my deposit?',
    'เกิดอุบัติเหตุ', 'โดนรถชน', '出车祸了', '我们撞车了']) assert.ok(saysAccident(t), t);
  for (const t of ['What if we have an accident?', 'Если будет авария, кто платит?', 'Is accident insurance included?', 'страховка от ДТП есть?', 'I booked it by accident', 'случайно нажал', 'Your site crashed', 'We never had any accidents',
    'I had an accident last year', 'въехали в отель, ждём скутер', 'We hit the road tomorrow', 'цена упала?', 'I am fine, thanks', 'Best price for Honda Forza 300?', 'ถ้าเกิดอุบัติเหตุต้องทำอย่างไร', '如果发生事故怎么办']) assert.ok(!saysAccident(t), t);
});

test('«deal with this» — не торг; «fine» — не беда', () => {
  for (const t of ['Will you deal with this?', "It's a deal", 'who deals with the police', 'There was an accident, give me a good price']) assert.ok(!asksDiscount(t), t);
  for (const t of ['best deal for 10 days?', 'can you give me a deal', 'any discount?', 'best price please', 'скидку дадите?']) assert.ok(asksDiscount(t), t);
  assert.ok(!urgentWords("I'm fine, thank you"));
  for (const t of ['I got a fine', 'police gave me a parking fine', 'fine from the police']) assert.ok(urgentWords(t), t);
  assert.ok(saysTrouble('There is a small car incident'));
  assert.ok(saysTrouble('Scooter is broken'));
});

const chatOf = (key) => { const out = []; return { out, chat: { key, ui: { send: async (t) => { out.push(t); }, esc: (t) => t } } }; };

test('весь разговор 02.01: одно «все целы?», место и фото один раз, номер на месте, без торга', async () => {
  const { chat, out } = chatOf('wa:66800000101');
  const told = [];
  let at = Date.now();
  const say = async (text, media = '') => { at += 60000; const before = out.length; const ok = await accidentReply(chat, { text, media }, { lang: 'en', tell: (n) => told.push(n), now: at }); return { ok, said: out.slice(before) }; };
  const phone = helpPhone();
  assert.ok(phone.replace(/\D/g, '').length >= 9);
  const first = await say('There is a small car incident');
  assert.equal(first.said.length, 1, 'одно сообщение');
  for (const re of [/everyone OK/, /1669/, /1155/, /location/, /photos/]) assert.match(first.said[0], re);
  assert.ok(first.said[0].includes(phone));
  assert.match((await say('Yes, everyone is fine')).said[0], /Good to hear.*location/s);
  const place = await say('https://maps.app.goo.gl/abc');
  assert.match(place.said[0], /we have your location/);
  assert.doesNotMatch(place.said[0], /send .*location/);
  assert.match((await say('', 'photo')).said[0], /we have the photos/);
  assert.deepEqual((await say('', 'photo')), { ok: true, said: [] }, 'второе фото — молча');
  const deal = await say('Will you deal with this?');
  assert.match(deal.said[0], /Yes, we are dealing with it/);
  assert.ok(deal.said[0].includes(phone));
  assert.match((await say('Can you call the police?')).said[0], /has your message.*call/s);
  assert.deepEqual((await say('The other car is red')).said, []);
  for (const m of out) { assert.doesNotMatch(m, /discount|on \.|will call you/i); assert.equal((m.match(/where are you/gi) || []).length, 0); }
  assert.equal(told.length, 6, 'менеджеру — каждый шаг, без повторов');
  assert.ok(told[0].includes('small car incident'));
  assert.equal(await accidentReply(chat, { text: 'How much to extend for 2 days?' }, { now: at + 1000 }), false, 'другой вопрос — ИИ');
  assert.equal((await say('All settled, thank you')).said.length, 1);
  assert.equal(accidentOf(chat.key, at), null);
});

test('пострадавшие — сразу 1669; место в первом сообщении второй раз не просим; через 3 часа — обычный разговор', () => {
  const now = Date.now();
  const a = accidentTurn({ text: 'ДТП, мы на месте https://maps.app.goo.gl/x', lang: 'ru', now });
  assert.doesNotMatch(a.reply, /местоположение/);
  assert.match(a.reply, /фото/);
  const hurt = accidentTurn({ text: 'Жена ранена, кровь', state: a.state, lang: 'ru', now });
  assert.match(hurt.reply, /1669/);
  assert.equal(accidentTurn({ text: 'Никто не пострадал', state: a.state, lang: 'ru', now }).reply.includes('целы'), true);
  assert.equal(accidentTurn({ text: 'Добрый день' , now }), null);
  db.setSetting('bot.accident:old', JSON.stringify({ at: new Date(now - 4 * 3600000).toISOString() }));
  assert.equal(accidentOf('old', now), null);
  for (const lang of ['th', 'zh', 'en', 'ru']) assert.ok(!accidentTurn({ text: 'accident', lang, now }).reply.includes('{'), lang);
});

test('номер компании сторож не вырезает; чужой номер — вместе с предложением', () => {
  assert.deepEqual(strangeNumbers(`You can also call our team now on ${helpPhone()}.`, [companyNumbers()]), []);
  const text = 'I passed it on. You can also call our team now on +66 80 000 8877. We are here.';
  const bad = strangeNumbers(text, [companyNumbers()]);
  assert.equal(bad.length, 1);
  assert.equal(withoutNumbers(text, bad), 'I passed it on. We are here.');
});
