// Заявки: опечатка в номере при объединении и лишние сообщения клиенту (решение владельца 30.12).
// 1) «Объединить»: клиент, техника или даты разные — сервер не объединит без подтверждения; 2) «Разъединить» возвращает
// обе заявки; 3) «Аренда ещё актуальна?» — один вопрос за разговор, после «нет» — тишина; 4) «вариант заняли» — не своему
// клиенту и не тому, кому менеджер уже ответил. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
const { staffRoute } = await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const chats = await import('../src/botChats.js');
const m = await import('../src/requestMerge.js');
const { nudgeDone } = await import('../src/botReminders.js');
const { refusalOf } = await import('../src/refusalText.js');
const { splitRequest756 } = await import('../src/oneOffFixes.js');
const { mergeSeen } = await import('../src/analyst.js');

const DAY = 86400000;
const HOUR = 3600000;
const iso = (ms) => new Date(ms).toISOString();
const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const notes = (id) => db.raw.prepare('SELECT id, kind, text FROM request_notes WHERE request_id = ? ORDER BY id').all(id);
const addNote = (id, text) => run('INSERT INTO request_notes (request_id, at, by_email, by_name, kind, text) VALUES (?, ?, NULL, ?, ?, ?)', id, iso(Date.now()), 'Бот', 'bot', text);

access.saveStaff({ name: 'Test Manager', email: 'manager757@test.dev', roleId: 'manager', whatsapp: '+66 81 000 7570' }, 'test', { isAdminEmail: () => false });
const token = crypto.randomBytes(16).toString('hex');
db.createStaffSession(crypto.createHash('sha256').update(token).digest('hex'), 'manager757@test.dev', iso(Date.now() + DAY));

async function call(method, path, body = {}) {
  const url = new URL(path, 'http://localhost');
  const res = { status: 0, body: null, setHeader() {} };
  res.writeHead = (s) => { res.status = s; return res; };
  res.end = (b) => { res.body = b == null ? null : String(b); };
  const headers = { cookie: `jr_staff=${token}`, 'content-type': 'application/json' };
  const req = Object.assign(method === 'GET' ? {} : Readable.from([Buffer.from(JSON.stringify(body))]), { method, url: path, headers, socket: { remoteAddress: '203.0.113.57' } });
  try {
    await staffRoute(method, url.pathname)(req, res, url);
  } catch (err) {
    res.status = err.status || 500;
    res.body = JSON.stringify({ error: err.code || err.message });
  }
  return { status: res.status, ...JSON.parse(res.body) };
}

// Как было 29.12: поездка на остров в Telegram, она же вопросом в WhatsApp и чужая заявка с соседним номером
const trip = (extra = {}) => db.createRequest({ channel: 'telegram', clientChatId: 7501, clientName: 'Asya', clientUsername: 'asya_t', vehicleType: 'car', model: 'Test Ranger 4WD', dateFrom: '2027-01-04', dateTo: '2027-01-14', lang: 'ru', ...extra });
const stranger = () => db.createRequest({ channel: 'whatsapp', clientChatId: '7502@lid', clientPhone: '+66 81 000 7502', clientName: 'Tom', vehicleType: 'car', model: 'Test Ranger Ultra', dateFrom: '2026-12-29', dateTo: '2027-01-04', lang: 'en', comment: 'Call me' });

test('объединение: разные клиент, техника и даты — сервер показывает обе заявки и ждёт подтверждения', async () => {
  const wrong = stranger();
  const a = trip();
  assert.deepEqual(m.mergeDiffs(wrong, a), ['client', 'vehicle', 'dates']);

  const both = await call('GET', `/api/staff/requests/merge?id=${wrong.id}&other=${a.id}`);
  assert.equal(both.status, 200);
  assert.deepEqual(both.diffs, ['client', 'vehicle', 'dates']);
  assert.equal(both.main.model, 'Test Ranger Ultra');
  assert.equal(both.other.from, '2027-01-04');
  assert.equal(both.other.name, 'Asya');
  run('UPDATE requests SET comment = ? WHERE id = ?', 'Нужна доставка на остров. '.repeat(10), a.id);
  assert.match((await m.mergeCompare(wrong.id, a.id)).other.comment, /(остров\.|доставка|Нужна|на)…$/, 'комментарий — до целого слова');

  // Старая вкладка портала или случайное нажатие: подтверждения нет — ничего не объединили
  const no = await call('POST', '/api/staff/requests/merge', { id: wrong.id, other: a.id });
  assert.equal(no.status, 409);
  assert.equal(no.error, 'need_confirm');
  assert.deepEqual(no.diffs, ['client', 'vehicle', 'dates']);
  assert.equal(db.getRequest(a.id).merged_into, null);

  // Увидел и подтвердил — решение человека, объединяем
  const yes = await call('POST', '/api/staff/requests/merge', { id: wrong.id, other: a.id, confirm: true });
  assert.equal(yes.status, 200);
  assert.equal(db.getRequest(a.id).merged_into, wrong.id);
});

test('объединение: тот же клиент, вопрос без модели и дат — без лишнего подтверждения', async () => {
  const main = trip({ clientChatId: 7511, clientUsername: 'kate_x' });
  const q = db.createRequest({ channel: 'whatsapp', clientChatId: '7512@lid', clientUsername: 'kate_x', clientName: 'Kate', kind: 'question', comment: 'Паром?' });
  assert.deepEqual(m.mergeDiffs(main, q), []);
  assert.equal((await call('POST', '/api/staff/requests/merge', { id: main.id, other: q.id })).status, 200);
  assert.equal(db.getRequest(q.id).merged_into, main.id);

  // Скутер и мотоцикл — один вид; «Ranger 4WD» и «ranger  4wd» — одна модель; другие даты — отличие
  const base = { channel: 'telegram', client_chat_id: '1', client_username: 'x', vehicle_type: 'scooter', model: 'Honda PCX' };
  assert.deepEqual(m.mergeDiffs(base, { ...base, vehicle_type: 'motorcycle', model: 'honda  pcx (2)' }), []);
  assert.deepEqual(m.mergeDiffs(base, { ...base, vehicle_type: 'car', model: '' }), ['vehicle']);
  assert.deepEqual(m.mergeDiffs({ ...base, date_from: '2027-01-01', date_to: '2027-01-05' }, { ...base, date_from: '2027-01-01', date_to: '2027-01-06' }), ['dates']);
});

test('«Разъединить»: обе заявки как были, записи — на месте; повторно сам Аналитик пару не объединит', async () => {
  const wrong = stranger();
  const a = trip({ clientChatId: 7521, clientUsername: 'asya_b' });
  addNote(a.id, 'Паром в 13:30?');
  addNote(wrong.id, 'Просит позвонить');
  const was = db.getRequest(wrong.id);
  await m.mergeRequests(wrong.id, a.id, { name: 'Test Manager' });
  assert.equal(db.getRequest(wrong.id).client_username, 'asya_b', 'пустое поле дополнили');
  addNote(wrong.id, 'Записали уже после объединения');

  const list = (await call('GET', '/api/staff/requests')).requests;
  assert.equal(list.find((r) => r.id === a.id).canSplit, true);
  assert.deepEqual(list.find((r) => r.id === wrong.id).joined.map((x) => x.id), [a.id]);

  const res = await call('POST', '/api/staff/requests/split', { id: a.id });
  assert.equal(res.status, 200);
  assert.equal(res.mainId, wrong.id);
  const back = db.getRequest(a.id);
  assert.equal(back.merged_into, null);
  assert.equal(back.archived_at, null);
  const main = db.getRequest(wrong.id);
  for (const k of ['client_username', 'client_phone', 'model', 'date_from', 'date_to', 'comment', 'status']) assert.equal(main[k], was[k], k);
  assert.ok(notes(a.id).some((n) => n.text === 'Паром в 13:30?'));
  assert.ok(notes(wrong.id).some((n) => n.text === 'Просит позвонить'));
  assert.ok(notes(wrong.id).some((n) => n.text === 'Записали уже после объединения'));
  assert.ok(!notes(wrong.id).some((n) => n.text === 'Паром в 13:30?'));
  assert.equal(mergeSeen(wrong.id, a.id), true, 'эту пару уже разъединил человек');

  assert.equal((await call('POST', '/api/staff/requests/split', { id: a.id })).error, 'not_merged');
  // Объединили до этого обновления — снимка нет, честно говорим
  run('UPDATE requests SET merged_into = ? WHERE id = ?', wrong.id, a.id);
  assert.equal((await call('POST', '/api/staff/requests/split', { id: a.id })).error, 'no_snapshot');
});

test('разовая правка: 152 уходит из чужой заявки 153 в 155 молча', async () => {
  const put = (id, r) => run('UPDATE requests SET id = ? WHERE id = ?', id, r.id);
  put(152, trip({ clientChatId: 7531, clientUsername: 'asya_c' }));
  put(153, stranger());
  put(155, db.createRequest({ channel: 'whatsapp', clientChatId: '7533@lid', clientPhone: '+66 81 000 7533', clientName: 'Asya', kind: 'question', comment: 'Доставка на остров?', lang: 'ru' }));
  run("UPDATE requests SET merged_into = 153, archived_at = ?, archived_by = 'x', priority = 'urgent' WHERE id = 152", iso(Date.now()));
  run("UPDATE requests SET client_username = 'asya_c', priority = 'booking' WHERE id = 153");
  run("UPDATE requests SET priority = 'question' WHERE id = 155");
  for (const [id, text] of [[409, 'с сайта'], [411, 'вопрос 1'], [413, 'его вопрос'], [454, 'вопрос 2']]) {
    run("INSERT INTO request_notes (id, request_id, at, by_name, kind, text) VALUES (?, 153, ?, 'Бот', 'bot', ?)", id, iso(Date.now()), text);
  }
  await splitRequest756();
  const [r152, r153, r155] = [152, 153, 155].map((id) => db.getRequest(id));
  assert.equal(r152.merged_into, 155);
  assert.equal(r153.client_username, null);
  assert.equal(r153.model, 'Test Ranger Ultra');
  assert.deepEqual(notes(153).filter((n) => n.kind === 'bot').map((n) => n.id), [413]);
  assert.equal(r155.kind, null, 'вопрос стал заявкой');
  assert.equal(r155.model, 'Test Ranger 4WD');
  assert.equal(r155.date_from, '2027-01-04');
  assert.equal(r155.client_username, 'asya_c');
  assert.equal(r155.priority, 'urgent');
  assert.ok([409, 411, 454].every((id) => notes(155).some((n) => n.id === id)));
  const before = JSON.stringify([152, 153, 155].map(notes));
  await splitRequest756();
  assert.equal(JSON.stringify([152, 153, 155].map(notes)), before, 'второй раз — ничего');
});

test('отказ клиента: настоящие ответы, опечатки, четыре языка; согласие и другие просьбы — не отказ', () => {
  for (const text of ['Уже оформил аренду через менеджера', 'Здравствуйте не, спасибо', 'Нет\nЯ в патайе', 'Its okay you dont have bike i want', 'No', 'Здравствуйте уже сняли спасибо',
    'I got a car already maybe next time thanks', 'Я буду на пхангане. На Пхукет не буду заезжать.', 'Нет, спасибо. Нашел', 'I just checking', 'I already have a motor', 'уже нашол', 'не актульно',
    'We alredy rented', 'Нашли в другом месте', 'No, I dont need', 'I don’t need it anymore', 'ไม่ต้องการแล้ว', 'เช่าแล้วค่ะ', '不用了']) {
    assert.ok(refusalOf(text), text);
  }
  for (const text of ['Да', 'Yes still looking', 'Подберите', 'Да, жду все варианты', 'Жду когда со мной свяжется менеджер', 'Актуально, но на другие даты', 'Нет, мне нужен другой байк',
    'No, I need it from 5 Jan', 'У меня уже есть права', 'I already have a license', 'Шлем не нужен', 'не подскажете цену?', 'No problem', 'Not yet, still looking', 'Нет, покажите ещё', '']) {
    assert.equal(refusalOf(text), null, text);
  }
});

test('«Аренда ещё актуальна?»: один вопрос за разговор, после отказа — тишина, вернулся через неделю — можно', () => {
  const now = Date.now();
  const talk = (id, list) => {
    const key = `tg:${id}`;
    chats.logClientIn({ channel: 'telegram', key, address: String(id), name: 'Ann', text: '…' });
    run('DELETE FROM bot_messages WHERE chat_key = ?', key);
    for (const [ago, who, text, auto = null] of list) run('INSERT INTO bot_messages (chat_key, at, who, text, auto) VALUES (?, ?, ?, ?, ?)', key, iso(now - ago), who, text, auto);
    return nudgeDone(key, now);
  };
  assert.equal(talk(7601, [[5 * HOUR, 'client', 'Сколько стоит PCX?'], [5 * HOUR, 'bot', 'Вот варианты']]), null, 'ещё не спрашивали');
  // Ответил и снова замолчал — второй раз в том же разговоре не спрашиваем
  const asked = [[30 * HOUR, 'client', 'Нужен скутер'], [26 * HOUR, 'bot', 'Аренда ещё актуальна?', 'nudge'], [5 * HOUR, 'client', 'Да'], [5 * HOUR, 'bot', 'Какие даты?']];
  assert.equal(talk(7602, asked), 'asked');
  assert.equal(talk(7603, asked.map(([a, w, t, auto]) => [a, w, t, auto && 'followup'])), 'asked', 'вопрос по заявке — тот же вопрос');
  // Клиент вернулся через 8 дней — это новый разговор
  assert.equal(talk(7604, [[9 * DAY, 'client', 'Нужен скутер'], [8.5 * DAY, 'bot', 'Аренда ещё актуальна?', 'nudge'], [4 * HOUR, 'client', 'Здравствуйте, есть Click?'], [4 * HOUR, 'bot', 'Есть']]), null);
  // «Нет» в ответ на вопрос бота и «уже взяли» в любом месте — месяц тишины; «нет» менеджеру отказом не считаем
  assert.equal(talk(7605, [[9 * DAY, 'client', 'Нужен скутер'], [8.9 * DAY, 'bot', 'Аренда ещё актуальна?', 'nudge'], [8.8 * DAY, 'client', 'Нет, спасибо'], [4 * HOUR, 'client', 'А шлемы есть?'], [4 * HOUR, 'bot', 'Есть']]), 'refused');
  assert.equal(talk(7606, [[6 * HOUR, 'client', 'Здравствуйте, уже сняли, спасибо'], [6 * HOUR, 'bot', 'Хорошо!']]), 'refused');
  assert.equal(talk(7607, [[6 * HOUR, 'bot', 'Нужна доставка?'], [5 * HOUR, 'client', 'Нет'], [5 * HOUR, 'bot', 'Хорошо, какие даты?']]), null);
});
