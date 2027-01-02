// 🗺 Доставка и забор — только по Пхукету (решение владельца 02.01.2027): слова ответов, сторож, правило компании, диспетчер
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { zoneFlaws, asksFarDelivery, farDelivery, farPlace, ZONE_RULE, ZONE_ASK } = await import('../src/deliveryZone.js');
const { draftFlaws, fixNote } = await import('../src/botOutgoing.js');
const { kbByKey, kbText } = await import('../src/kb.js');
const { zoneRule906 } = await import('../src/oneOffFixes.js');

const why = (s, more) => zoneFlaws(s, more).map((x) => x.why).join();

test('обещание привезти или забрать за пределами Пхукета: языки, опечатки, «по запросу», «уточню у менеджера»', () => {
  for (const s of ['По запросу привезём вам скутер прямо на Самуи.', 'Дастовка на Самуй возможна, 8 000 ฿.', 'Наш водитель заберёт машину с Самуи.',
    'Привезти технику на другой остров или забрать её там можем по запросу.', '39 490 ฿ + доставка на Панган 8 000 ฿ + возврат оттуда 8 000 ฿.',
    'Поезжайте на Самуи, а машину заберём там.', 'We can deliever to Samui for 8,000 THB.', 'We can drive the car to Krabi for you.',
    'Drive to Samui and we will pick it up there.', 'We can arrange pick-up on Koh Phangan.', 'Забрать машину можно будет в Чавенге.',
    'ส่งรถที่เกาะสมุยได้ค่ะ', '可以送车到苏梅岛。']) assert.equal(why(s), 'said', s);
  for (const s of ['On request we can collect the car from Koh Samui, a manager calculates the exact price.', 'Передать менеджеру, чтобы он проверил, возможны ли выдача и возврат на Пангане?',
    'Доставка у нас по Пхукету, поэтому возможность и стоимость для Пангана должен подтвердить менеджер.', 'Мы выдаём машины на Пхукете, а возможность сделать это в Бангкоке я уточню у менеджера.']) assert.equal(why(s), 'manager', s);
});

test('верные ответы не трогаем: поездка самому, отказ, возврат на Пхукете, деньги, паром', () => {
  for (const s of [...Object.values(ZONE_RULE), ...Object.values(ZONE_ASK), 'Yes, you can take the car to Koh Samui, as long as you bring it back to us.', 'На Пангане, к сожалению, передать машину не сможем.',
    "We're based in Phuket only, so we don't rent or deliver on Koh Samui.", 'Drive to Krabi, then take the car ferry to Koh Samui (you pay the ferry).', 'Вы забираете машину в офисе и едете на Самуи.',
    'Доставка в отель на Патонге 500 ฿, а потом можно поехать на Самуи.', 'Залог вернём, когда приедете с Самуи.', 'The deposit is returned when you come back from Krabi.',
    'Доставим в отель к 11:00.', 'Можем доставить в любую точку острова.', 'Про зарядки на Пангане уточню у менеджера.', 'Хорошей вам поездки на Панган!', 'We do not deliver to Samui, sorry.',
    'Самое раннее доставим к 10:00.', 'Вернуть машину нужно на Пхукете, на Самуи мы её не заберём.']) assert.equal(why(s), '', s);
});

test('клиент спросил о доставке туда: «да» и «уточню» — ошибка, отказ — нет; вопрос о поездке — не о доставке', () => {
  assert.equal(why('Да, конечно!', { client: 'Вы доставите на Самуи?' }), 'agreed');
  assert.equal(why('Уточню у менеджера и напишу.', { client: 'можно вернуть машину в Краби?' }), 'manager');
  assert.equal(why('Да, на Пхукете доставим.', { client: 'Вы доставите на Самуи?' }), '');
  assert.equal(why('Да, можно, паром оплачиваете вы.', { client: 'можно поехать на Самуи?' }), '');
  for (const s of ['Can you deliver to koh samui', 'can i leave the car on Samui?', 'Привезите на Панган, отель Haad Rin']) assert.equal(asksFarDelivery(s), true, s);
  for (const s of ['заберу в офисе, потом едем на Самуи', 'We stay in Patong, deliver to hotel please', 'можно поехать на Самуи?']) assert.equal(asksFarDelivery(s), false, s);
  assert.equal(asksFarDelivery('можем там вернуть?', 'Ехать на Самуи можно.'), true);
  for (const s of ['отель на Самуи, к 14:00', 'Chaweng beach', 'Koh Phangan, Thong Sala pier', 'เกาะสมุย']) assert.equal(farDelivery(s), true, s);
  for (const s of ['Патонг, потом едем на Самуи', 'Rawai', 'аэропорт', 'Kata Beach']) assert.equal(farDelivery(s), false, s);
  for (const s of ['самую красивую', 'самый дешёвый', 'Bangkok Bank', 'Bang Tao']) assert.equal(farPlace(s), false, s);
});

test('сторож ответов просит ИИ переписать и называет причину', () => {
  const flaws = draftFlaws('wa:66800000306', { reply: 'По запросу привезём скутер на Самуи.' }, 'ru', {});
  assert.deepEqual(flaws.map((f) => f.rule), ['zone']);
  assert.match(fixNote('…', flaws, 'ru'), /outside Phuket.*not possible at all/);
  assert.deepEqual(draftFlaws('wa:66800000306', { reply: 'Да, конечно.' }, 'ru', { client: 'привезёте на Самуи?' }).map((f) => f.rule), ['zone']);
});

test('правило компании: прежний текст заменяем, поправленный дополняем без старого обещания, второй раз не трогаем', async () => {
  const OLD = 'На острова можно поехать на пароме. Привезти технику на другой остров или забрать её там можем только по запросу: сумму считает менеджер.';
  const reset = (body, by) => {
    db.raw.prepare("DELETE FROM settings WHERE key = 'fix:delivery-zone-906'").run();
    db.raw.prepare("UPDATE kb_items SET body = ?, updated_by = ? WHERE key = 'islands_terms'").run(body, by);
  };
  assert.equal(why(kbByKey('islands_terms').body), '', 'новый сервер получает верный текст сразу');
  reset(OLD, 'система');
  await zoneRule906();
  const now = kbByKey('islands_terms');
  for (const text of [now.body, now.tr.en.body, now.tr.th.body, now.tr.zh.body]) assert.equal(why(text), '', text);
  assert.match(now.body, /только на Пхукете/);
  assert.ok(kbText('client').includes(now.body) && kbText('staff').includes(now.body), 'правило видят бот и «Помощник»');
  await zoneRule906();
  assert.equal(kbByKey('islands_terms').body, now.body);

  reset(OLD, 'Test Owner');
  await zoneRule906();
  assert.equal(kbByKey('islands_terms').body, `На острова можно поехать на пароме. ${ZONE_RULE.ru}`);
});
