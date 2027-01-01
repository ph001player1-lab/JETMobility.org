// Залог рублёвым переводом не принимаем (решение владельца 01.01.2027): правило компании, ответ бота, целый разговор
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { depositFlaws, asksRubDeposit, DEPOSIT_RULE } = await import('../src/depositRule.js');
const { draftFlaws, fixNote } = await import('../src/botOutgoing.js');
const { kbByKey, kbText } = await import('../src/kb.js');
const { depositRule900 } = await import('../src/oneOffFixes.js');
const { wholeText } = await import('../src/ai/claude.js');

const said = (s) => depositFlaws(s).map((x) => x.why).join();

test('обещание залога рублёвым переводом: по-русски и по-английски, с опечатками, в перечне и без слова «залог»', () => {
  for (const s of ['Залог можно перевести рублями на Сбер.', 'Залок 10 000 ฿ можно перевисти в рублях', 'Да, дипозит можно переводом в рублях.', 'Залог 10 000 ฿. Можно наличными или переводом в рублях.',
    'Банковские карты не принимаем, залог можно перевести рублями.', 'You can transfer the depozit in rubles.', 'The deposit is 10,000 THB, you can pay it by tranfer in RUB or THB.', 'Залог можно оплатить по СБП.',
    'Рублёвым переводом можно внести аренду и залог.', 'Deposit by transfer in any currency is fine.', 'Переводом или наличными в рублях можно внести залог.', 'Залог рублями переводом, аренду наличными.', 'Перевод в рублях подойдёт и для залога.',
    'Rent, delivery and the deposit can be paid in Thai baht, US dollars, roubles or USDT — in cash or by transfer.']) assert.equal(said(s), 'said', s);
});

test('верные ответы не трогаем: наличные рубли, перевод в другой валюте, аренда рублями, отказ, возврат', () => {
  for (const s of [...Object.values(DEPOSIT_RULE), 'По этой брони залог можно внести наличными при получении. Перевод в рублях доступен для оплаты аренды. Залог вернём после проверки техники.',
    'Аренду можно перевести рублями, а залог — наличными при получении.', 'Залог 10 000 ฿, аренду можно перевести рублями.', 'Предоплату 2 000 ฿ можно перевести рублями на Сбер. Остаток и залог — при получении.',
    'К сожалению, залог рублёвым переводом мы больше не принимаем.', 'Залог переводом в рублях — нельзя, только наличными.', 'Залог наличными в любой валюте, включая рубли, или переводом в USDT.',
    'Deposit: cash in any currency including rubles, USDT, or bank transfer in baht.', 'Залог только наличными, рублёвый перевод — только за аренду.', 'We can accept payment in THB, USD and RUB in cash or transfer.',
    'Залог вернём переводом в рублях сегодня.', 'We will return the deposit by transfer in rubles.']) assert.equal(said(s), '', s);
});

test('клиент спросил, бот ответил «да»: обещание; наличными, отказ и «уточню» — нет', () => {
  const ask = (client, before, text) => depositFlaws(text, { client, before }).map((x) => x.why).join();
  assert.equal(ask('Можно залог рублями переводом?', '', 'Да, можно.'), 'agreed');
  assert.equal(ask('Можно рублями на сбер?', 'Залог 10 000 ฿.', 'Да, конечно!'), 'agreed');
  assert.equal(ask('Can I transfer the deposit in rubles?', '', 'Sure, no problem!'), 'agreed');
  assert.equal(ask('Можно рублями на сбер?', 'Предоплата 2 000 ฿.', 'Да, конечно!'), '');
  assert.equal(ask('Можно залог рублями переводом?', '', 'Залог — только наличными.'), '');
  assert.equal(ask('Can I transfer the deposit in rubles?', '', 'A manager will check and reply.'), '');
  assert.equal(ask('Можно залог наличными рублями?', '', 'Да, можно.'), '');
  assert.equal(asksRubDeposit('Сколько стоит доставка?', 'Залог 10 000 ฿.'), false);
});

test('сторож ответов просит ИИ переписать и называет причину', () => {
  const flaws = draftFlaws('wa:66800000301', { reply: 'Залог можно перевести рублями на Сбер.' }, 'ru', {});
  assert.deepEqual(flaws.map((f) => f.rule), ['deposit']);
  assert.match(fixNote('…', flaws, 'ru'), /rouble bank transfer.*not allowed/);
  assert.deepEqual(draftFlaws('wa:66800000301', { reply: 'Да, можно.' }, 'ru', { client: 'залог рублями переводом можно?' }).map((f) => f.rule), ['deposit']);
});

test('правило «Чем можно платить»: прежний текст заменяем, поправленный — дополняем, второй раз не трогаем', async () => {
  const reset = () => db.raw.prepare("DELETE FROM settings WHERE key = 'fix:deposit-rub-900'").run();
  const before = kbByKey('payment_terms');
  assert.equal(said(before.body), 'said', 'прежнее правило разрешало');
  await depositRule900();
  const now = kbByKey('payment_terms');
  for (const text of [now.body, now.tr.en.body, now.tr.th.body, now.tr.zh.body]) assert.equal(said(text), '', text);
  assert.match(now.body, /Рублёвым банковским переводом залог не принимаем/);
  assert.match(now.tr.en.body, /do not accept the deposit as a rouble/);
  assert.deepEqual([now.client, now.staff, now.site, now.section, now.title], [before.client, before.staff, before.site, before.section, before.title]);
  assert.ok(kbText('client').includes(now.body) && kbText('staff').includes(now.body), 'правило видят бот и «Помощник»');
  await depositRule900();
  assert.equal(kbByKey('payment_terms').body, now.body);

  reset();
  db.raw.prepare("UPDATE kb_items SET body = 'Платить можно как удобно.' WHERE key = 'payment_terms'").run();
  await depositRule900();
  assert.equal(kbByKey('payment_terms').body, `Платить можно как удобно. ${DEPOSIT_RULE.ru}`);
});

test('половинка эмодзи в тексте не ломает запрос к ИИ', () => {
  const cut = 'Отлично 👍'.slice(0, -1);
  assert.equal(cut.isWellFormed(), false);
  const [text, image] = wholeText([{ type: 'text', text: cut }, { type: 'image', source: { data: 'AA==' } }]);
  assert.equal(text.text.isWellFormed(), true);
  assert.deepEqual(image, { type: 'image', source: { data: 'AA==' } });
  assert.equal(wholeText('Всё в порядке 👍'), 'Всё в порядке 👍');
});
