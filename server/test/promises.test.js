// 🤝 Бот обещал менеджера – кто-то ответил? 🔁 Замена и перенос: день проверяет код. 🏖 Напоминание знает, что офис закрыт
// (решение владельца 01.01.2027, авиационная система). Случай: клиент просил поменять мотоцикл, бот передал вопрос и назвал день
// наугад, пульт написал «делать ничего не нужно». Имена, номера и даты выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { logClientIn, logOut, chatByKey } = await import('../src/botChats.js');
const { logHandoff } = await import('../src/botHandoff.js');
const { openPromises } = await import('../src/promises.js');
const { checkChange, changeNote, changeForAi } = await import('../src/rentChange.js');
const { setDayOff } = await import('../src/daysOff.js');
const alerts = await import('../src/apAlerts.js');
const ev = await import('../src/apEvents.js');
const facts = await import('../src/pultFacts.js');
const { upcomingReminders } = await import('../src/botReminders.js');
const { bookingsBlock } = await import('../src/aiClientData.js');
const { t } = await import('../src/i18n.js');
const { draftFlaws, fixNote } = await import('../src/botOutgoing.js');
const { todayIso } = await import('../src/dates.js');

const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const BY = { email: 'adm@test.dev', name: 'Test Admin' };
const NOW = Date.now();
const HOUR = 3600000;
const iso = (ms) => new Date(ms).toISOString();
const day = (n) => new Date(Date.parse(`${todayIso()}T00:00:00Z`) + n * 24 * HOUR).toISOString().slice(0, 10);
const NO_BOARD = { requests: [], pickups: [], returns: [], done: 0 };
const wrote = (n, text, at = NOW) => {
  const key = `wa:1000000${n}`;
  logClientIn({ channel: 'whatsapp', key, address: `1000000${n}@s.whatsapp.net`, name: 'Test Ann', phone: `1000000${n}`, text });
  run('UPDATE bot_messages SET at = ? WHERE id = (SELECT MAX(id) FROM bot_messages WHERE chat_key = ?)', iso(at), key);
  run('UPDATE bot_chats SET last_at = ?, last_client_at = ? WHERE chat_key = ?', iso(at), iso(at), key);
  return key;
};
const botSaid = (key, text, at) => {
  logOut({ key, text, who: 'bot' });
  run('UPDATE bot_messages SET at = ? WHERE id = (SELECT MAX(id) FROM bot_messages WHERE chat_key = ?)', iso(at), key);
  run('UPDATE bot_chats SET last_at = ? WHERE chat_key = ?', iso(at), key);
};
const ask = (n, { priority = 'urgent', kind = 'question', at = NOW } = {}) => {
  const r = db.createRequest({ channel: 'whatsapp', kind, clientChatId: `1000000${n}@s.whatsapp.net`, clientName: 'Test Ann', clientPhone: `1000000${n}`, lang: 'ru', priority });
  run('UPDATE requests SET created_at = ? WHERE id = ?', iso(at), r.id);
  return r.id;
};

test('бот обещал менеджера, последнее слово за ботом, у клиента аренда: разговор красный, пока не ответил человек', async () => {
  const at = NOW - 2 * HOUR;
  const key = wrote(3101, 'Давайте завтра поменяем байк', at);
  const old = ask(3101, { kind: 'booking', priority: 'booking', at: NOW - 48 * HOUR });
  run("UPDATE requests SET status = 'taken', taken_by_name = 'Test Ben' WHERE id = ?", old);
  const id = ask(3101, { at: at + 1000 });
  botSaid(key, 'Передаю менеджеру.', at + 2000);

  const x = openPromises(NOW).get(key);
  assert.deepEqual([x.requestId, x.kind, x.urgent], [id, 'question', true]);
  const list = (await alerts.conditions(NOW, { rows: [], board: NO_BOARD })).filter((c) => c.kind === 'promise');
  assert.equal(list.length, 1);
  assert.equal(list[0].level, 'red');
  assert.match(list[0].text, /Ждёт с \d\d:\d\d/);
  // В списке разговоров — впереди всех и не «делать ничего не нужно»
  const talks = facts.talksNow(facts.talkContext(NOW), NOW);
  assert.equal(talks[0].key, key);
  assert.equal(talks[0].owed.requestId, id);

  // Человек ответил клиенту — обещание выполнено
  logOut({ key, text: 'Добрый день, поменяем послезавтра', who: 'manager', by: { name: 'Test Ben' } });
  assert.equal(openPromises(Date.now() + 1000).has(key), false);
});

test('обычный вопрос краснеет через 15 минут; «Ответ не нужен» убирает строку, новое обещание – возвращает', async () => {
  const key = wrote(3102, 'А кофр можно поставить?', NOW - 5 * 60000);
  ask(3102, { priority: 'question', at: NOW - 5 * 60000 });
  const level = async (now) => (await alerts.conditions(now, { rows: [], board: NO_BOARD })).find((c) => c.kind === 'promise' && c.chatKey === key)?.level;
  assert.equal(await level(NOW), 'yellow');
  assert.equal(await level(NOW + 11 * 60000), 'red');
  const c = (await alerts.conditions(NOW, { rows: [], board: NO_BOARD })).find((x) => x.chatKey === key);
  const e = ev.openEvent({ module: 'alerts', ...c });
  const said = await alerts.decideOnPult(e.id, { act: 'noreply', value: '1' }, BY);
  assert.match(said.text, /не нужен/);
  assert.equal(openPromises(NOW).has(key), false);
  ask(3102, { priority: 'urgent', at: Date.now() + 2000 });
  assert.equal(openPromises(Date.now() + 5000).has(key), true);
});

test('невзятая заявка сама по себе не обещание, переданный в неё вопрос – обещание; сотрудник и присоединённая – нет', () => {
  const at = NOW - HOUR;
  const key = wrote(3103, 'Хочу скутер', at);
  const id = ask(3103, { kind: 'booking', priority: 'booking', at });
  assert.equal(openPromises(NOW).has(key), false);
  logHandoff(key, 'client_asked', 'now');
  assert.deepEqual([openPromises(Date.now() + 1000).get(key)?.requestId, openPromises(Date.now() + 1000).get(key)?.kind], [id, 'request']);
  run("UPDATE requests SET sender = 'staff' WHERE id = ?", id);
  assert.equal(openPromises(Date.now() + 1000).has(key), false);
});

/* ------------------------------------------------------------ Замена */

const AT = Date.parse('2027-03-10T07:00:00Z'); // 14:00 в Бангкоке
const PHONE = '+66 80 000 0001';
const row = (id, model, plan, more = {}) => facts.vehicleRow({ vehicleId: id, plate: `31${id}`, model, type: 'scooter', status: more.status || 'rent', plan }, more.v || null, AT);
const seg = (kind, from, to, phone, ref) => ({ kind, from, to, client: { name: phone === PHONE ? 'Test Ann' : 'Test Bob', phone }, src: 'portal', ref });
const chat = { key: 'wa:66800000001', id: '66800000001@s.whatsapp.net', channel: 'whatsapp', phone: '+66800000001' };
const OTHER = '+66 80 000 0002';
const own = row(11, 'Honda ADV 350', [seg('rent', '2027-03-08', '2027-03-11', PHONE, 1)]);

test('замена: день подходит, только когда свободны обе машины до конца срока', async () => {
  const free = row(12, 'Yamaha XMAX', [seg('rent', '2027-03-01', '2027-03-11', OTHER, 2), seg('reserve', '2027-03-11', '2027-03-15', PHONE, 3)]);
  const c = await checkChange(chat, 'Давайте послезавтра поменяем байк', { now: AT, rows: [own, free] });
  assert.deepEqual([c.current.plate, c.target.plate, c.end], ['3111', '3112', '2027-03-15']);
  assert.equal(c.days.find((d) => d.day === '2027-03-11').ok, false, 'в этот день вторую только возвращают');
  assert.equal(c.ok[0], '2027-03-12');
  assert.deepEqual(c.asked, ['2027-03-12']);
  // Её ждёт другой клиент раньше конца срока — не подходит ни один день, и менеджер видит почему
  const busy = row(12, 'Yamaha XMAX', [seg('reserve', '2027-03-11', '2027-03-15', PHONE, 3), seg('reserve', '2027-03-14', '2027-03-20', OTHER, 4)], { status: 'free' });
  const no = await checkChange(chat, 'можно заменить мотоцикл?', { now: AT, rows: [own, busy] });
  assert.deepEqual(no.ok, []);
  assert.match(changeNote(no, 'ru', AT), /3112 с 14\.03 ждёт другой клиент/);
  assert.match(changeNote(no, 'en', AT), /#3112 is booked by another client from 14\.03/);
  const ai = changeForAi(no);
  assert.match(ai, /do NOT name or suggest any day/);
  assert.doesNotMatch(ai, /3111|3112|Test Bob|14\.03/, 'номеров и чужих броней ИИ не видит');
});

test('замена: закрытый день не подходит; «завтра» считаем от дня, когда это написали; без аренды проверки нет', async () => {
  setDayOff('2027-03-11', true, AT);
  try {
    const free = row(12, 'Yamaha XMAX', [seg('reserve', '2027-03-11', '2027-03-15', PHONE, 3)], { status: 'free' });
    const key = wrote('66800000001'.slice(7) + '', 'x'); // чужой чат — не мешает
    assert.ok(key);
    logClientIn({ channel: 'whatsapp', key: chat.key, address: chat.id, name: 'Test Ann', phone: chat.phone, text: 'Завтра поменяем байк?' });
    run('UPDATE bot_messages SET at = ? WHERE chat_key = ?', iso(AT - 15 * HOUR), chat.key); // вчера вечером: «завтра» — это сегодня, 10-е
    const c = await checkChange(chat, '', { now: AT, rows: [own, free], talk: 24 * HOUR });
    assert.deepEqual(c.asked, ['2027-03-10']);
    assert.equal(c.ok.includes('2027-03-11'), false);
    assert.equal(c.ok.includes('2027-03-12'), true);
    assert.equal(await checkChange(chat, 'спасибо', { now: AT, rows: [own, free] }), null, 'о замене давно не говорили');
    assert.equal(await checkChange({ ...chat, phone: '+66800000009', key: 'wa:66800000009' }, 'поменяйте байк', { now: AT, rows: [own, free] }), null, 'у этого клиента аренды нет');
  } finally { setDayOff('2027-03-11', false, AT); }
});

test('ответ ИИ с непроверенным днём не уходит: правило «day» и просьба переписать', () => {
  const change = { ok: [], asked: ['2027-03-11'] };
  const draft = { reply: 'Передаю менеджеру. Подойдёт ли вам 12 марта?' };
  const flaws = draftFlaws('wa:none', draft, 'ru', { change, now: AT });
  assert.deepEqual(flaws.map((f) => f.rule), ['day']);
  assert.match(fixNote(draft.reply, flaws, 'ru'), /12 March.*calendar does not confirm/s);
  assert.deepEqual(draftFlaws('wa:none', draft, 'ru', { now: AT }), [], 'не о замене — дат не касаемся');
});

/* ------------------------------------------------------------ Напоминания */

test('напоминание: завтра офис закрыт — пишем за оба закрытых дня и не зовём клиента в офис', async () => {
  for (const [plate, n, to] of [['3191', 3191, day(1)], ['3192', 3192, day(2)], ['3193', 3193, day(3)]]) {
    saveVehicle({ plate, type: 'scooter', brand: 'Test', model: 'Test PCX', clientModel: 'Test PCX' }, 'test');
    addStatusEvent({ plate }, { kind: 'rent', from: day(-3), to, clientName: 'Test Ann', clientPhone: `+1000000${n}` }, BY);
    wrote(n, 'Спасибо');
  }
  invalidateStatuses(); invalidateFleet();
  const plates = async () => (await upcomingReminders(NOW)).filter((x) => /^319/.test(x.plate)).map((x) => x.plate).sort();
  assert.deepEqual(await plates(), ['3191'], 'обычный день: только завтрашние');
  setDayOff(day(1)); setDayOff(day(2));
  try {
    assert.deepEqual(await plates(), ['3191', '3192']);
    assert.match(bookingsBlock([{ stage: 'rent', model: 'Test PCX', from: day(-3), to: day(1) }]), /OFFICE IS CLOSED THAT DAY/);
  } finally { setDayOff(day(1), false); setDayOff(day(2), false); }
  for (const lang of ['ru', 'en', 'th', 'zh']) for (const k of ['remind_return_closed', 'remind_pickup_closed']) {
    const text = t(lang, k, { date: 'D1', what: 'W1', open: 'D2' });
    assert.match(text, /D1/); assert.match(text, /W1/); assert.match(text, /D2/);
  }
  assert.match(t('ru', 'remind_return_closed', {}), /не приезжайте/);
  assert.ok(chatByKey('wa:10000003191'));
});

test('разговор взяли, а ведущий молчит больше трёх часов: приходит «Клиент ждёт ответа менеджера», раньше – нет', async () => {
  const at = NOW - 4 * HOUR;
  const key = wrote(3190, 'А переводом куда можно внести оплату?', at);
  const id = ask(3190, { kind: 'booking', priority: 'booking', at: at - HOUR });
  run("UPDATE requests SET status = 'taken', taken_by_id = 'portal:ben@test.dev', taken_by_name = 'Test Ben', taken_at = ? WHERE id = ?", iso(at - HOUR / 2), id);
  run('INSERT INTO lead_waits (chat_key, request_id, since) VALUES (?, ?, ?)', key, id, iso(at));
  const mine = async (now) => (await alerts.conditions(now, { rows: [], board: NO_BOARD })).find((c) => c.kind === 'promise' && c.chatKey === key);
  assert.equal(await mine(at + 2 * HOUR), undefined);
  const c = await mine(NOW);
  assert.match(c.title, /Клиент ждёт ответа менеджера/);
  assert.match(c.text, /куда можно внести оплату/);
  assert.equal(c.data.reply, true);
});
