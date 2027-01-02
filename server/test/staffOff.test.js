// 🏖 Кто сегодня выходной (решение владельца 02.01.2027, авиационная система). Случай: менеджер написал «all the drivers and mechanic
// off today», а диспетчер до вечера спрашивал курьера о налогах. Фразы взяты из переписок, имена выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const { offSaid, peopleOff, isOff, nextMorning } = await import('../src/staffOff.js');
const { setDayOff } = await import('../src/daysOff.js');
const { personKey } = await import('../src/apPeople.js');
const { storeMessage } = await import('../src/journal/journal.js');
const { bangkokDay } = await import('../src/util.js');

const who = (text) => offSaid(text).map((s) => [s.day, [...s.roles].sort().join('+'), s.names.join('+'), s.me ? 'me' : ''].join('|'));

test('слова о выходном: роли, имена, «я»; русский, английский, тайский, опечатки', () => {
  const is = {
    'Since all the drivers and mechanic off today, its only me sir.': ['0|courier+delivery+service||'],
    'And we are trying to help, all staff off today and Im the only one online for today': ['0|*||'],
    'Ford 4039 available. But we off tomorrow.': ['1|*||'], "We're off tomorrow": ['1|*||'],
    'Hello Jay off today': ['0||jay|'], 'Yes sir, today Jay off\nRob intuc with you now': ['0||jay|'], 'Jay off': ['0||jay|'],
    "Jay off today he'll check it tomorrow": ['0||jay|'], 'Jay and Rob are off today': ['0||rob+jay|'], 'Ask the driver, Jay is off today': ['0||jay|'],
    'Hello\nI dont think so, account off today.': ['0|finance||'], 'We cannot do it today, mechanic off day.': ['0|service||'], 'mechanik off tody': ['0|service||'],
    'My off day is on Monday boss, so tomorrow.': ['1|||me'], 'Pls update the delivery to Rob for tomorrow.\nIm off 🤗': ['1|||me'], 'Om off tomorrow, I will let a driver take care of this.': ['1|||me'],
    "Good night 🌉. I'm off tomorrow": ['1|||me'], 'I am sick today': ['0|||me'], 'Jay is on holiday tomorrow': ['1||jay|'], 'Jay off today and tomorrow': ['0||jay|', '1||jay|'],
    'Its me, I will deliver the bike. We dont have drivers today': ['0|courier+delivery||'], 'Starting today? We have no driver available today': ['0|courier+delivery||'],
    'The mechanic is not working today': ['0|service||'], "drivers aren't working tomorrow": ['1|courier+delivery||'],
    'у механика сегодня выходной': ['0|service||'], 'Сегодня выходной у Джея': ['0||джея|'], 'водители сегодня не работают': ['0|courier+delivery||'], 'Роб завтра не работает': ['1||роб|'],
    'курьеров сегодня нет': ['0|courier+delivery||'], 'Мы завтра не работаем': ['1|*||'], 'นิค หยุดวันนี้ค่ะ': ['0||นิค|'], 'วันนี้ไม่มีคนขับ': ['0|courier+delivery||']
  };
  for (const [text, want] of Object.entries(is)) assert.deepEqual(who(text), want, text);
});

test('не выходной: «drop off», скидки, вчера, вопрос, один водитель из нескольких', () => {
  for (const text of ['We already gave you good price for the bike sir.\nIts already 1,200 thb off.', 'The actual price is 16,000 thb and we gave you 10% off sir.', 'Today we have 20% off', 'скидка 10% сегодня',
    'If so, I will drop off myself after work, 200 thb, ok?', 'We need to drop the driver off today', 'Can you pls turn off the light ?', "Please take it off, he'll come by tomorrow. Thanks", 'The car will be off the road today',
    'Sry, I was off yesterday and office was in chaos', 'Yes, yesterday was her day off.', 'I was off and away from office yesterday.', 'вчера был выходной', 'Are you off today?', 'Understood Mam, have a nice holiday trip.',
    'One driver off today.', 'One of the drivers is off today', 'You dont have driver license today?', 'Клиент завтра выезжает']) assert.deepEqual(who(text), [], text);
});

/* ------------------------------------------------------------ Кто именно */

const NOW = Date.parse('2027-03-10T14:00:00+07:00'), HOUR = 3600000;
const iso = (ms) => new Date(ms).toISOString();
const add = (name, roleId, whatsapp) => access.saveStaff({ name, email: `${name.toLowerCase().replace(/\W+/g, '')}@example.com`, roleId, whatsapp, active: true }, 'test', { isAdminEmail: () => false });
const people = { jay: add('Jay Manager', 'manager', '66800000003'), rider: add('Rider One', 'courier', '66800000061'), second: add('Rider Two', 'courier', '66800000062'), mech: add('Test Mechanic', 'service', '66800000002'), nic: add('Nic', 'manager', '66800000004'), boss: add('Owner Test', 'owner', '66800000001') };
let n = 0;
const phone = (who2, text, at, tel = '66800000077') => { n += 1; db.raw.prepare('INSERT INTO wp_messages (id, chat, at, who, text) VALUES (?, ?, ?, ?, ?)').run(`F${n}`, `wa:work:${tel}`, iso(at), who2, text); };
const off = (now = NOW) => Object.entries(people).filter(([, p]) => isOff(p.id, now)).map(([k]) => k);
const clear = () => db.raw.exec('DELETE FROM wp_messages; DELETE FROM wa_messages');

test('рабочий телефон: роли целиком; написал сам после этого — на связи; завтра — снова работают', () => {
  phone('we', 'Since all the drivers and mechanic off today, its only me sir.', NOW - 3 * HOUR);
  assert.deepEqual(off(), ['rider', 'second', 'mech']);
  assert.equal(isOff(personKey('66800000061'), NOW), true, 'и по ключу человека');
  phone('them', 'I am at the office', NOW - HOUR, '66800000061');
  assert.deepEqual(off(), ['second', 'mech']);
  assert.deepEqual(off(NOW + 24 * HOUR), []);
});

test('клиенту и чужому не верим; «завтра» действует завтра; имя на слух', () => {
  clear();
  phone('them', 'I think drivers off today', NOW - HOUR);
  assert.deepEqual(off(), [], 'это написал клиент');
  phone('we', 'Nick off tomorrow', NOW - 2 * HOUR);
  assert.deepEqual(off(), []);
  assert.deepEqual(off(NOW + 20 * HOUR), ['nic']);
});

test('«Im off» в группе — про автора; отметка диспетчера сильнее слов', () => {
  clear();
  storeMessage({ id: 'GOFF1', source: 'live', ts: iso(NOW - HOUR), author: '66800000062', authorName: 'Rider Two', text: 'Im off today boss', mediaCount: 0 });
  assert.deepEqual(off(), ['second']);
  db.setSetting('pult_shifts', JSON.stringify({ day: '2027-03-10', on: { [people.second.id]: true, [people.rider.id]: false } }));
  assert.deepEqual(off(), ['rider']);
  db.setSetting('pult_shifts', '{}');
  assert.equal(peopleOff(NOW).get(`id:${people.second.id}`).text, 'Im off today boss');
});

test('утро рабочего дня: 9:00, закрытый день пропускаем', () => {
  const now = Date.now(), first = nextMorning(now);
  assert.equal(iso(first).slice(11, 16), '02:00', '9:00 в Бангкоке');
  assert.ok(first > now && first - now <= 15 * 24 * HOUR);
  setDayOff(bangkokDay(first), true, now);
  assert.equal(nextMorning(now) - first >= 24 * HOUR, true);
  setDayOff(bangkokDay(first), false, now);
  assert.equal(nextMorning(now), first);
});
