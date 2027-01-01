// 📱 Клиенты с рабочего телефона на пульте (решение владельца 01.01.2027): кому не ответили, кому обещали, кто получил
// цену и пропал. Правила в коде, с опечатками и на двух языках. Данные выдуманные; даты — от текущего дня.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { addStatusEvent } = await import('../src/vehicleStatus.js');
const { getFleet } = await import('../src/fleet.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { setLink } = await import('../src/apRegistry.js');
const { bangkokDay } = await import('../src/util.js');
const { fleetRows } = await import('../src/pultFacts.js');
const pult = await import('../src/pult.js');
const acts = await import('../src/pultActs.js');
const card = await import('../src/pultCard.js');
const W = await import('../src/workLeads.js');

const BOSS = { id: 1, email: 'owner@example.com', name: 'Owner Test', role: 'admin', roleId: 'owner', perms: [] };
const add = (name, roleId, whatsapp) => access.saveStaff({ name, email: `${name.toLowerCase().replace(/\W+/g, '')}@example.com`, roleId, whatsapp, active: true }, 'test', { isAdminEmail: () => false });
add('Owner Test', 'owner', '66800000001');
add('Test Courier', 'courier', '66800000002');

const HOUR = 3600000, DAY = 24 * HOUR;
const now = Date.now();
const today = bangkokDay(now);
const day = (o) => bangkokDay(Date.parse(`${today}T12:00:00+07:00`) + o * DAY);
const dm = (o) => day(o).split('-').reverse().join('.');
setLink(() => ({ connected: true, group: '120363000000000009@g.us', me: '66800000099' }));
_setWsSnapshot({ updatedAt: new Date().toISOString(), windowFrom: new Date(now - 20 * DAY).toISOString(), windowTo: new Date(now + 60 * DAY).toISOString(), cars: [] });
const A = saveVehicle({ plate: '2801', type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350' }, BOSS.email);
const B = saveVehicle({ plate: '2802', type: 'scooter', brand: 'Yamaha', model: 'XMAX', clientModel: 'Yamaha XMAX' }, BOSS.email);
addStatusEvent(B, { kind: 'reserve', from: day(3), to: day(20), clientName: 'Booked Test', clientPhone: '+66 80 000 0039' }, BOSS);

let n = 0;
const ins = db.raw.prepare('INSERT INTO wp_messages (id, chat, at, who, author, name, text, media) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
/** [кто, сколько часов назад, текст или { media }] */
const chat = (tail, lines, name = null) => {
  const key = `wa:work:668000000${tail}`;
  for (const [who, ago, text] of lines) ins.run(`work/T${++n}`, key, new Date(now - ago * HOUR).toISOString(), who, null, who === 'them' ? name : null, typeof text === 'string' ? text : '', typeof text === 'string' ? null : text.media);
  return key;
};
const offer = (model, from, to, sum = '9,600') => `${model}\nFrom: ${dm(from)}\nTo: ${dm(to)}\nRent: ${sum} thb\nDeposit: 6,000 thb`;
const list = async () => { await acts.freshen(); await getFleet(); W.dropLeads(); return W.workLeads(await fleetRows(now), now); };
const of = (rows, key) => rows.find((x) => x.key === key) || null;

test('ждут ответа: вопрос и просьба — да, «спасибо», «Happy New Year» и стикер — нет', async () => {
  const ask = chat(20, [['we', 30, 'Hello sir'], ['them', 5, 'Is the scooter still free for next week?']], 'Anna Test');
  const thanks = chat(21, [['we', 6, 'The bike is ready'], ['them', 5, 'Ok, thank you so much!'], ['them', 4.9, 'Happy New Year to you too']]);
  const sticker = chat(22, [['we', 6, 'The bike is ready'], ['them', 5, { media: 'sticker' }]]);
  const now5 = chat(23, [['we', 6, 'The bike is ready'], ['them', 0.05, 'Where is your office?']]);
  const old = chat(24, [['we', 80, 'The bike is ready'], ['them', 75, { media: 'photo' }]]);
  const rows = await list();
  assert.deepEqual([of(rows, ask)?.kind, of(rows, ask)?.name, of(rows, ask)?.tail], ['wait', 'Anna Test', '020']);
  assert.equal(of(rows, thanks), null);
  assert.equal(of(rows, sticker), null);
  assert.equal(of(rows, now5), null, 'десять минут ещё не прошло');
  assert.equal(of(rows, old), null, 'фото двухдневной давности — уже не вопрос');
});

test('обещали и не вернулись: по-русски, по-английски и с опечаткой; выполнили обещание — строки нет', async () => {
  const typo = chat(25, [['them', 9, 'Can I change the bike?'], ['we', 8, 'Let me chek sir'], ['them', 7.9, 'ok']]);
  const ru = chat(26, [['them', 9, 'Можно поменять байк?'], ['we', 8, 'Уточню и напишу вам'], ['we', 7.5, '👍']]);
  const kept = chat(27, [['them', 9, 'Can I change the bike?'], ['we', 8, 'I will get back to you'], ['we', 6, 'Yes, come tomorrow at 11, the bike is ready']]);
  const rows = await list();
  assert.equal(of(rows, typo)?.kind, 'promised');
  assert.equal(of(rows, ru)?.kind, 'promised');
  assert.equal(of(rows, kept), null);
});

test('получил цену и пропал: модель, даты и сумма из текста, свободна ли сейчас', async () => {
  const free = chat(28, [['them', 40, 'Hi, scooter for next week'], ['we', 39, offer('Honda ADV350', 5, 12)]], 'Carl Test');
  const taken = chat(29, [['them', 40, 'Hi'], ['we', 39, offer('Yamaha Xmax', 5, 12)]]);
  const past = chat(30, [['them', 90, 'Hi'], ['we', 89, offer('Honda ADV 350', -2, 4)]]);
  const again = chat(31, [['them', 60, 'Hi'], ['we', 59, offer('Honda ADV 350', 5, 12)], ['we', 20, 'Hello sir, are you still interested?']]);
  const deal = chat(39, [['them', 60, 'Hi'], ['we', 59, offer('Yamaha XMAX', 3, 20)]]);
  const rows = await list();
  const x = of(rows, free);
  assert.deepEqual([x.kind, x.offer.models, x.offer.sum, x.offer.cur, x.offer.from, x.offer.to, x.offer.free, x.offer.unit], ['priced', ['Honda ADV 350'], 9600, 'THB', 5, 12, 1, A.id]);
  assert.equal(of(rows, taken).offer.free, 0);
  assert.equal(of(rows, past), null, 'аренда уже должна была начаться');
  assert.equal(of(rows, again), null, 'уже напоминали');
  assert.equal(of(rows, deal), null, 'у клиента есть бронь');
  assert.deepEqual(rows.map((r) => r.kind), [...rows.map((r) => r.kind)].sort((a, b) => ['wait', 'promised', 'priced'].indexOf(a) - ['wait', 'promised', 'priced'].indexOf(b)), 'срочные выше');
});

test('сотрудник и тот, кто сам не писал, в список не попадают', async () => {
  const staff = chat('02', [['we', 9, 'hello'], ['them', 8, 'What time should I deliver the scooter?']]);
  const cold = chat(32, [['we', 40, offer('Honda ADV 350', 5, 12)]]);
  const rows = await list();
  assert.equal(of(rows, staff), null);
  assert.equal(of(rows, cold), null);
});

test('цена и даты в тексте', () => {
  assert.deepEqual(W.priceIn('9 days: 16,920 thb'), { sum: 16920, cur: 'THB' });
  assert.deepEqual(W.priceIn('Аренда 12 600 бат'), { sum: 12600, cur: 'THB' });
  assert.equal(W.priceIn('To pick up\nRent: 9,600 thb'), null, 'задание курьеру — не цена клиенту');
  assert.deepEqual(W.datesIn('from 28.12 to 05.01', '2026-12-20T05:00:00Z'), ['2026-12-28', '2027-01-05']);
  assert.equal(W.datesIn('from 31.02 to 05.03', '2026-12-20T05:00:00Z'), null);
});

test('карточка: предложение, последние слова и «Забронировать»; «Ответ не нужен» и «Это не клиент» можно вернуть', async () => {
  const key = 'wa:work:66800000028';
  const look = async () => { await acts.freshen(); await getFleet(); pult.dropPultCache(); W.dropLeads(); return card.cardOf({ chat: key }, BOSS); };
  const c = card.cardView(await look());
  assert.equal(c.title, 'Carl Test');
  const fact = (k) => c.facts.find((f) => f[0] === k)?.[1];
  assert.equal(fact('Предложили'), 'Honda ADV 350');
  assert.match(fact('Цена'), /9\s600 ฿, назвали .+ назад/);
  assert.deepEqual(c.said.map((m) => m.client), [true, false]);
  const leak = Object.entries(c).filter(([k, v]) => !['ask', 'open', 'key', 'acts'].includes(k) && /66800000|80 000 00/.test(JSON.stringify(v) || '')).map(([k, v]) => `${k}: ${JSON.stringify(v).slice(0, 200)}`);
  assert.deepEqual(leak, [], 'телефона в карточке нет');
  assert.ok(c.acts.some((a) => /Забронировать/.test(a.label)));

  const post = async (body) => {
    await look();
    const req = Readable.from([Buffer.from(JSON.stringify({ ref: { chat: key }, ...body }))]);
    req.headers = { 'content-type': 'application/json' };
    let out = '';
    const res = { statusCode: 0, writeHead(s) { this.statusCode = s; return this; }, setHeader() {}, end(x) { out += x || ''; } };
    await card.pultCardDoRoute(BOSS, req, res);
    return JSON.parse(out);
  };
  const there = async () => Boolean(of(await list(), key));
  for (const id of ['noreply', 'notclient']) {
    assert.equal(await there(), true);
    const done = await post({ act: id });
    assert.equal(await there(), false, `${id}: строки нет`);
    const undo = (done.done || []).find((x) => x.undo) || done.card?.done?.find((x) => x.undo);
    assert.ok(undo, `${id}: можно вернуть`);
    await post({ undo: undo.undo === true ? undo.id : undo.undo });
  }
  assert.equal(await there(), true);
});
