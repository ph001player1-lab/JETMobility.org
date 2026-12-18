// Передача менеджеру — проверка в коде (решение владельца 18.12): сразу — только просьба о человеке,
// текущая аренда или бронь, жалоба; остальное — «Передать?» и заявка только после «да». Торг — заявка
// с пометкой «💸 Торг». Вопросы, на которые бот не знал ответа, — в заявку и в список Консультанта.
// «🎯 Техника продаж» — текст владельца с журналом; Продажник предлагает правки, решают владелец и админ.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const h = await import('../src/botHandoff.js');
const sales = await import('../src/botSales.js');
const { pendingReply } = await import('../src/client.js');
const { weekOf, reviewDue, reviewSales } = await import('../src/salesReview.js');
(await import('../src/groupTexts.js')).useRequestsLang(() => 'ru');

const admin = { email: 'admin400@test.dev', name: 'Test Admin', role: 'admin' };

function fakeChat(id) {
  const out = [];
  const ui = {
    b: (s) => s, esc: (s) => s, restartHint: () => '',
    send: async (text) => { out.push(text); },
    choices: async (text) => { out.push(text); },
    ack: async () => {}, closeChoices: async () => {}
  };
  return { chat: { channel: 'telegram', key: `tg:${id}`, id, name: 'Test Client', ui }, out };
}
const lastRequest = (chatId) => db.raw.prepare('SELECT * FROM requests WHERE client_chat_id = ? ORDER BY id DESC LIMIT 1').get(String(chatId));

test('ответ на «Передать?»: да / нет словами; цифры и вопросы — не ответ', () => {
  for (const s of ['да', 'Да!', 'Yes', 'ok', 'Да, передайте, пожалуйста', 'ใช่', '好的']) assert.equal(h.handoffAnswer(s), 'yes', s);
  for (const s of ['нет', 'Нет, продолжим', 'no thanks', 'не надо', 'ไม่ต้อง', '不用']) assert.equal(h.handoffAnswer(s), 'no', s);
  for (const s of ['1', '2', '1️⃣', 'а сколько залог?', 'Honda ADV', '']) assert.equal(h.handoffAnswer(s), null, s);
});

test('сразу к менеджеру — только когда код это подтверждает', () => {
  assert.equal(h.handoffGate({ reason: 'client_asked', text: 'позовите менеджера' }), 'now');
  assert.equal(h.handoffGate({ reason: 'client_asked', text: 'сколько стоит?' }), 'offer', 'ИИ решил «просит человека», а слов нет');
  assert.equal(h.handoffGate({ reason: 'current_rental', text: 'хочу продлить', ownBooking: true }), 'now');
  assert.equal(h.handoffGate({ reason: 'current_rental', text: 'скутер сломался' }), 'now');
  assert.equal(h.handoffGate({ reason: 'current_rental', text: 'хочу продлить' }), 'offer', 'брони нет, беды нет — спросить');
  assert.equal(h.handoffGate({ reason: 'complaint', text: 'ужасно' }), 'now');
  assert.equal(h.handoffGate({ reason: 'bargain', text: 'дорого, скинете?' }), 'offer');
  assert.equal(h.handoffGate({ reason: 'other', text: 'есть ли детское кресло' }), 'offer');
  assert.equal(h.handoffGate({ reason: '', text: 'can I talk to a real person' }), 'now');
  assert.equal(h.handoffGate({ reason: 'bargain', pending: true }), 'now', 'клиент уже видел «Передать?»');
  assert.equal(h.handoffGate({ button: true }), 'now', 'кнопка «Позвать менеджера»');
  assert.equal(h.priorityOf('current_rental'), 'urgent');
  assert.equal(h.priorityOf('complaint'), 'urgent');
  assert.equal(h.priorityOf('bargain'), 'bargain');
  assert.equal(h.priorityOf('other'), 'question');
});

test('«Передать?» ждёт ответа 6 часов', () => {
  const t0 = Date.now();
  h.setPending('tg:4001', { reason: 'other', note: 'Детское кресло' }, t0);
  assert.equal(h.pendingOf('tg:4001', t0 + 3600000).note, 'Детское кресло');
  assert.equal(h.pendingOf('tg:4001', t0 + h.PENDING_MS + 1), null);
  h.clearPending('tg:4001');
  assert.equal(h.pendingOf('tg:4001', t0), null);
});

test('«нет» — предложение снято, заявки нет; «да» — вопрос менеджеру с заметкой и вопросами без ответа', async () => {
  const since = new Date(Date.now() - 60000).toISOString();
  const c = fakeChat(4002);
  db.setChatLanguage(c.chat.key, 'ru');
  h.setPending(c.chat.key, { reason: 'other', note: 'Спрашивает про детское кресло' });
  assert.equal(await pendingReply(c.chat, 'нет'), false, 'разговор идёт дальше');
  assert.equal(c.chat.offered, undefined, 'после «нет» сразу не передаём');
  assert.equal(lastRequest(4002), undefined);
  assert.equal(await pendingReply(c.chat, 'да'), false, 'предложения уже нет');

  h.logUnknown(c.chat.key, 'Есть ли кресло для ребёнка 2 лет?', 'ru');
  h.setPending(c.chat.key, { reason: 'other', note: 'Спрашивает про детское кресло' });
  assert.equal(await pendingReply(c.chat, 'Да, передайте'), true);
  const r = lastRequest(4002);
  assert.equal(r.kind, 'question');
  assert.equal(r.priority, 'question');
  assert.match(r.comment, /Спрашивает про детское кресло/);
  assert.match(r.comment, /Есть ли кресло для ребёнка 2 лет\?/);
  assert.deepEqual(h.unknownFor(c.chat.key), [], 'вопрос привязан к заявке');
  assert.equal(h.unknownQuestions(since)[0].requestId, r.id);

  const s = h.handoffStats(since);
  assert.equal(s.declined, 1);
  assert.equal(s.accepted, 1);
  assert.equal(s.unknown, 1);
  assert.deepEqual(s.byReason, { other: 1 }, 'в «причинах» — только то, что дошло до менеджера');
});

test('«продлить» без найденной брони: после «да» заявка всё равно 🆘', async () => {
  const c = fakeChat(4006);
  db.setChatLanguage(c.chat.key, 'ru');
  h.setPending(c.chat.key, { reason: 'current_rental', note: 'Хочет продлить' });
  assert.equal(await pendingReply(c.chat, 'да'), true);
  const r = lastRequest(4006);
  assert.equal(r.priority, 'urgent');
  assert.match(r.comment, /Хочет продлить/);
});

test('ответ не «да» и не «нет» — предложение остаётся в этом ходе (ИИ может передать по согласию)', async () => {
  const c = fakeChat(4003);
  db.setChatLanguage(c.chat.key, 'ru');
  h.setPending(c.chat.key, { reason: 'bargain', note: 'Хочет дешевле' });
  assert.equal(await pendingReply(c.chat, 'а можно со скидкой на неделю?'), false);
  assert.equal(c.chat.offered?.reason, 'bargain');
  assert.equal(h.pendingOf(c.chat.key), null);
});

test('торг: «да» с известными типом и датами — бронь с пометкой «💸 Торг»', async () => {
  const c = fakeChat(4004);
  db.setChatLanguage(c.chat.key, 'ru');
  const from = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
  const to = new Date(Date.now() + 27 * 86400000).toISOString().slice(0, 10);
  db.saveSession(c.chat.key, { step: 'ai', vehicleType: 'scooter', dateFrom: from, dateTo: to, model: 'Test Bargain 150', at: new Date().toISOString() });
  h.setPending(c.chat.key, { reason: 'bargain', note: 'Готов взять за 250 в день' });
  assert.equal(await pendingReply(c.chat, 'да'), true);
  const r = lastRequest(4004);
  assert.equal(r.priority, 'bargain');
  assert.notEqual(r.kind, 'question', 'это заявка на бронь, а не вопрос');
  assert.equal(r.date_from, from);
  assert.match(r.comment || '', /Готов взять за 250 в день/);
  assert.match(c.out.join('\n'), new RegExp(`№?${r.id}`));
});

test('срочность заявки только повышается', () => {
  const r = db.createRequest({ channel: 'telegram', clientName: 'Test', kind: 'question', priority: 'question' });
  assert.equal(db.raiseRequestPriority(r.id, 'urgent'), true);
  assert.equal(db.raiseRequestPriority(r.id, 'question'), false);
  assert.equal(db.getRequest(r.id).priority, 'urgent');
});

test('техника продаж: своя версия, журнал, «вернуть стандартный»', () => {
  assert.equal(sales.salesTechnique().custom, false);
  assert.equal(sales.saveSalesTechnique(`${sales.SALES_DEFAULT}\n11. Тестовое правило.`, 'Test Admin'), true);
  assert.equal(sales.saveSalesTechnique(`${sales.SALES_DEFAULT}\n11. Тестовое правило.`, 'Test Admin'), false, 'тот же текст — без новой версии');
  assert.match(sales.salesText(), /Тестовое правило/);
  assert.equal(sales.saveSalesTechnique('', 'Test Admin'), true);
  assert.equal(sales.salesTechnique().custom, false);
  const log = sales.salesVersions(5);
  assert.equal(log.length, 2);
  assert.equal(log[0].reset, true);
  assert.equal(log[1].by, 'Test Admin');
});

test('предложение Продажника: заменяет прежнее, «Принять» — новая версия, «Отклонить» — без изменений', () => {
  const text = `${sales.SALES_DEFAULT}\n11. Если клиент спрашивает про кресло — сразу предложи модели с креслом.`;
  const first = sales.proposeSales({ text: `${text} (1)`, reason: 'Неделя: 3 вопроса про кресла' });
  const second = sales.proposeSales({ text, reason: 'Неделя: 5 вопросов про кресла' });
  assert.equal(sales.openSalesProposal().id, second.id, 'открыто только последнее');
  assert.throws(() => sales.decideSalesProposal(first.id, 'apply', admin), /already_decided/);
  assert.equal(sales.proposeSales({ text: sales.salesText() }), null, 'тот же текст — не предложение');
  assert.throws(() => sales.proposeSales({ text: 'коротко' }), /too_short/);

  sales.decideSalesProposal(second.id, 'apply', admin);
  assert.equal(sales.openSalesProposal(), null);
  assert.match(sales.salesText(), /сразу предложи модели с креслом/);
  assert.match(sales.salesVersions(1)[0].by, /Test Admin.*Продажника/);

  const third = sales.proposeSales({ text: `${text}\n12. Ещё правило.`, reason: 'тест' });
  sales.decideSalesProposal(third.id, 'reject', admin);
  assert.doesNotMatch(sales.salesText(), /Ещё правило/);
  assert.throws(() => sales.decideSalesProposal(third.id, 'apply', admin), /already_decided/);
  sales.saveSalesTechnique('', 'Test Admin');
});

test('разбор недели: по понедельникам с 11:00, раз в неделю; мало разговоров — выводов нет, ИИ не зовём', async () => {
  const mon = Date.parse('2026-12-21T11:30:00+07:00');
  assert.equal(weekOf(mon), '2026-12-21');
  assert.equal(weekOf(Date.parse('2026-12-27T23:00:00+07:00')), '2026-12-21', 'воскресенье — та же неделя');
  assert.equal(reviewDue(mon), true);
  assert.equal(reviewDue(Date.parse('2026-12-21T10:30:00+07:00')), false, 'до 11:00');
  assert.equal(reviewDue(Date.parse('2026-12-22T12:00:00+07:00')), false, 'вторник');
  db.setSetting('sales.review.week', '2026-12-21');
  assert.equal(reviewDue(mon), false, 'неделя уже разобрана');
  const r = await reviewSales(Date.now());
  assert.equal(r.state, 'thin', 'без ключа ИИ и без разговоров — до ИИ не доходит');
});
