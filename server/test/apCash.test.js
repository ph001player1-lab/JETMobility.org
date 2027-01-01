// 🧾 Деньги словами и расходы по чекам (решение владельца 01.01.2027): сотруднику верим; переданное — сразу на руках у того, кому
// отдали; расход пишется в «Финансы» один раз; спрашиваем одно и коротко; на пульте — только то, что не сошлось
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { tempDataDir } from './helpers.js';

tempDataDir();
process.env.ANTHROPIC_API_KEY = 'key-test';
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9';
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const ap = await import('../src/autopilot.js');
const ev = await import('../src/apEvents.js');
const { actions } = await import('../src/apRegistry.js');
const staff = await import('../src/apStaff.js');
const cash = await import('../src/apCash.js');
const money = await import('../src/apMoney.js');
const { draftIntent } = await import('../src/apDraft.js');
const hand = await import('../src/cashOnHand.js');
const journal = await import('../src/journal/journal.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { fleetRows } = await import('../src/pultFacts.js');
const { currentRates } = await import('../src/finance.js');
const { bangkokDay } = await import('../src/util.js');

const BOSS = { email: 'owner@example.com', name: 'Owner Test', role: 'admin', roleId: 'owner', perms: [] };
const add = (name, roleId, whatsapp) => access.saveStaff({ name, email: `${name.toLowerCase().replace(/\W+/g, '')}@example.com`, roleId, whatsapp, active: true }, 'test', { isAdminEmail: () => false });
add('Owner Test', 'owner', '66800000001');
add('Bee Courier', 'courier', '66800000002');
add('Jay Manager', 'manager', '66800000003');
add('Fay Desk', 'finance', '66800000005');
add('Amy Partner', 'agent', '66800000007');
for (const [plate, model] of [['7032', 'ADV 350'], ['5145', 'CBR500R']]) saveVehicle({ plate, type: 'scooter', brand: 'Honda', model, clientModel: `Honda ${model}` }, BOSS.email);
invalidateFleet();
db.setSetting('cash_hand_since', '2026-01-01T00:00:00Z');

const GROUP = '120363000000000009@g.us';
staff.setStaffLink(() => ({ connected: true, group: GROUP, me: '66800000099' }));
const sent = [];
staff.setStaffSend(async (to, text, quote) => { sent.push({ to, text, quote }); return `BOT${sent.length}`; });
const thumbs = [];
cash.setCashReact(async (id) => { thumbs.push(id); });
const OWNER = '66800000001', BEE = '66800000002', JAY = '66800000003', FAY = '66800000005';

// Полдень в Бангкоке: не ночь и рабочее время
let now = Date.parse(`${bangkokDay(Date.now() - 86400000)}T10:30:00+07:00`);
let n = 0;
const write = (author, text, { quotedId = null, kind = null } = {}) => {
  n += 1; now += 60000;
  const id = `M${n}`;
  journal.storeMessage({ id, source: 'live', ts: new Date(now).toISOString(), author, authorName: 'Test', text, mediaCount: 0, quotedId });
  if (kind) db.raw.prepare('UPDATE wa_messages SET kind = ? WHERE id = ?').run(kind, id);
  return id;
};
/** Счетовод прочитал сообщение */
const read = (id, result, photos = []) => {
  const m = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
  db.raw.prepare(`INSERT INTO fin_ai (message_id, ts, author, author_name, kind, text, status, result, photo_ids, created_at, updated_at) VALUES (?, ?, ?, 'Test', ?, ?, 'done', ?, ?, ?, ?)`)
    .run(id, m.ts, m.author, m.kind, m.text, JSON.stringify({ relevant: true, summary: '', moves: [], balances: [], unsure: false, question: '', ...result }), JSON.stringify(photos), m.ts, new Date(now + 1).toISOString());
  now += 1000;
};
const mv = (from, to, amount, more = {}) => ({ from, fromName: '', to, toName: '', amount: String(amount), currency: 'THB', method: 'cash', purpose: 'other', category: '', plate: '', note: '', ...more });
const rowsOf = (id) => db.raw.prepare('SELECT * FROM ap_cash WHERE message_id = ? ORDER BY n').all(id);
const has = (name) => { hand.invalidateCash(); return Math.round(hand.cashOnHand(currentRates().rates).people.find((p) => p.name === name)?.thb || 0); };
const tick = (ms = 60000) => { now += ms; return cash.cashTick(now); };
const spent = () => db.raw.prepare('SELECT * FROM expenses WHERE deleted_at IS NULL ORDER BY id').all();
const press = (event, value, who = { name: 'Owner Test' }) => actions.get('cash')({ event, value, who });
const live = (key) => ev.liveEvents().find((e) => e.key === key);

test('выключен — ничего не пишет; включили — старое не трогает', async () => {
  read(write(BEE, 'fuel 7032 300'), { moves: [mv('staff', 'expense', 300, { category: 'fuel', plate: '7032', note: 'топливо' })] });
  assert.equal(await tick(), 0);
  assert.equal(spent().length, 0);
  ap.setModule('receipts', true, BOSS);
  await tick();
  assert.equal(spent().length, 0);
  assert.equal(sent.length, 0);
});

test('принял словами, отдал другому, тот ответил «ок»: деньги сразу у получателя, владельца не беспокоим', async () => {
  const got = write(BEE, 'got 30 000 cash from client 5145');
  read(got, { moves: [mv('client', 'staff', 30000, { purpose: 'rent', plate: '5145' })] });
  await tick();
  assert.equal(has('Bee Courier'), 30000);
  const gave = write(BEE, 'gave Jay 20 000');
  read(gave, { moves: [mv('staff', 'staff', 20000, { toName: 'Jay Manager', purpose: 'transfer' })] });
  await tick();
  assert.equal(has('Bee Courier'), 10000);
  assert.equal(has('Jay Manager'), 20000);
  assert.ok(thumbs.includes(gave));
  write(JAY, 'ok got it', { quotedId: gave });
  await tick();
  assert.equal(rowsOf(gave)[0].state, 'ok');
  assert.equal(rowsOf(gave)[0].done_by, 'Jay Manager');
  assert.equal(sent.length, 0);
  assert.equal(ev.liveEvents().filter((e) => e.module === 'receipts').length, 0);
});

test('получатель сам написал ту же сумму — подтверждение, второй раз не считаем; другую — на пульт, одной строкой', async () => {
  const a = write(BEE, 'gave Jay 3000');
  read(a, { moves: [mv('staff', 'staff', 3000, { toName: 'Jay Manager', purpose: 'transfer' })] });
  await tick();
  const b = write(JAY, 'received 3000 from Bee');
  read(b, { moves: [mv('staff', 'staff', 3000, { fromName: 'Bee Courier', toName: 'Jay Manager', purpose: 'transfer' })] });
  await tick();
  assert.equal(rowsOf(a)[0].state, 'ok');
  assert.equal(rowsOf(b)[0].state, 'off');
  assert.equal(has('Jay Manager'), 23000);
  const c = write(BEE, 'gave Jay 2000');
  read(c, { moves: [mv('staff', 'staff', 2000, { toName: 'Jay Manager', purpose: 'transfer' })] });
  await tick();
  write(JAY, 'only 1500', { quotedId: c });
  await tick();
  assert.equal(rowsOf(c)[0].state, 'differs');
  const e = live(`cash:move:${rowsOf(c)[0].id}`);
  assert.match(e.text, /1,500/);
  assert.match(await press(e, `ok:${rowsOf(c)[0].id}`), /передали/);
  assert.equal(has('Jay Manager'), 25000);
  assert.equal(live(`cash:move:${rowsOf(c)[0].id}`), undefined);
});

test('получатель молчит — один вопрос через два рабочих часа, больше не пишем; назавтра строка на пульте', async () => {
  const id = write(BEE, 'gave Jay 1000');
  read(id, { moves: [mv('staff', 'staff', 1000, { toName: 'Jay Manager', purpose: 'transfer' })] });
  await tick();
  assert.equal(sent.length, 0);
  await tick(2.2 * 3600000);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /^@66800000003 did you get 1\s?000 ฿ from Bee Courier\?/);
  assert.equal(sent[0].quote.id, id);
  await tick(3600000);
  assert.equal(sent.length, 1);
  await tick(20 * 3600000);
  assert.equal(sent.length, 1);
  const e = live(`cash:move:${rowsOf(id)[0].id}`);
  assert.match(e.title, /Jay Manager/);
  assert.match(await press(e, `no:${rowsOf(id)[0].id}`), /не передавали/);
  assert.equal(has('Bee Courier'), 5000);
});

test('«у меня на руках»: сошлось — тишина; не сошлось — пульт, «верить сотруднику» ставит его сумму', async () => {
  const same = write(BEE, 'I have 5100 cash');
  read(same, { balances: [{ account: 'staff', name: '', amount: '5100', currency: 'THB' }] });
  await tick();
  assert.equal(rowsOf(same)[0].state, 'ok');
  const other = write(BEE, 'on hand 9000');
  read(other, { balances: [{ account: 'staff', name: '', amount: '9000', currency: 'THB' }] });
  await tick();
  const e = live('cash:have:bee courier');
  assert.match(e.text, /9\s?000 ฿, по отчётам 5\s?000 ฿/);
  assert.match(await press(e, `trust:${rowsOf(other)[0].id}`), /как сказал/);
  assert.equal(has('Bee Courier'), 9000);
});

test('расход с номером машины записан сам, от имени сотрудника; второй раз (и бухгалтером) — нет', async () => {
  const id = write(JAY, 'fuel 7032 500');
  read(id, { moves: [mv('staff', 'expense', 500, { category: 'fuel', plate: '7032', note: 'топливо' })] });
  await tick();
  const [e] = spent().slice(-1);
  assert.deepEqual([e.thb, e.category, e.plate, e.by_name, e.method], [500, 'fuel', '7032', 'Jay Manager', 'cash']);
  assert.equal(has('Jay Manager'), 24500);
  const again = write(FAY, 'fuel ADV 7032 500 thb');
  read(again, { moves: [mv('op', 'expense', 500, { category: 'fuel', plate: '7032', note: 'топливо' })] });
  await tick();
  assert.equal(spent().length, 1);
  assert.equal(rowsOf(again)[0].ref, `twin:${e.id}`);
  assert.equal(sent.length, 1);
});

test('ремонт без слов: записан сразу, один вопрос про машину и работы; ответы, даже без цитаты, дописываются', async () => {
  const id = write(JAY, 'paid 1200 for repair');
  read(id, { moves: [mv('staff', 'expense', 1200, { category: 'repair', note: 'ремонт' })] });
  await tick();
  assert.deepEqual([spent().length, spent().at(-1).thb, spent().at(-1).plate], [2, 1200, null], 'ответа запись не ждёт');
  await tick();
  assert.equal(sent.length, 2);
  assert.match(sent.at(-1).text, /which vehicle and what was done/);
  write(JAY, '5145');
  await tick();
  assert.deepEqual([spent().at(-1).category, spent().at(-1).plate], ['repair', '5145']);
  assert.equal(sent.length, 3);
  assert.match(sent.at(-1).text, /CBR500R #5145: what was done/);
  write(JAY, 'new chain and oil');
  await tick(); await tick();
  assert.match(spent().at(-1).note, /new chain and oil/);
  assert.equal(rowsOf(id)[0].state, 'ok');
  assert.equal(spent().length, 2);
  assert.equal(sent.length, 3);
});

test('из кассы офиса и из денег владельца — с рук сотрудника не снимаем', async () => {
  const was = has('Jay Manager');
  read(write(JAY, 'paid from office cash 700 for water'), { moves: [mv('op', 'expense', 700, { category: 'office', note: 'вода' })] });
  read(write(OWNER, 'оплатил интернет 900'), { moves: [mv('staff', 'expense', 900, { fromName: 'Owner Test', category: 'it', note: 'интернет' })] });
  await tick();
  assert.equal(spent().length, 4);
  assert.equal(spent().at(-2).by_name, 'Office');
  assert.equal(spent().at(-1).owner_money, 1);
  assert.equal(has('Jay Manager'), was);
});

test('отчёт о выдаче и возврате сюда не попадает: его деньги считает сам отчёт', async () => {
  const id = write(BEE, 'Rented\nHonda ADV350 #7032\nReceived 6000 thb', { kind: 'issue' });
  read(id, { moves: [mv('client', 'staff', 6000, { purpose: 'rent', plate: '7032' })] });
  await tick();
  assert.equal(rowsOf(id).length, 0);
});

test('задание забрать деньги и сообщения агента — не деньги на руках', async () => {
  const task = write(BEE, 'Pick up at 11:00\nVulcan #6907\nDeposit: 10.000 thb (cash)\nDelivery: 500 thb');
  read(task, { moves: [mv('client', 'staff', 10000, { purpose: 'deposit', plate: '6907' }), mv('client', 'staff', 500, { purpose: 'delivery', plate: '6907' })] });
  const agent = write('66800000007', 'Deposit: 20 300 thb, tips 300');
  read(agent, { moves: [mv('client', 'staff', 20300, { purpose: 'deposit', plate: '7032' })] });
  await tick();
  assert.equal(rowsOf(task).length, 0);
  assert.equal(rowsOf(agent).length, 0);
});

test('фото чека без слов: читаем фото; не хватает — один вопрос; перевод клиента расходом не станет', async () => {
  const picture = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#432' } }).jpeg().toBuffer();
  const photo = () => {
    const id = write(JAY, '');
    journal.saveMedia(id, picture, 'image/jpeg');
    const media = db.raw.prepare('SELECT id FROM wa_media WHERE message_id = ?').get(id).id;
    db.raw.prepare("INSERT OR REPLACE INTO analyst_photo_reads (media_id, message_id, ts, kind, sorted_at) VALUES (?, ?, ?, 'receipt', ?)").run(media, id, new Date(now).toISOString(), new Date(now).toISOString());
    return id;
  };
  let answer = { moves: [mv('staff', 'expense', 350, { category: 'other', note: '' })] };
  let looks = 0;
  cash.setCashAi(async ({ images }) => { looks += images.length; return { result: { relevant: true, balances: [], ...answer } }; });
  const before = sent.length, had = spent().length;
  const id = photo();
  await tick(7 * 60000);
  assert.equal(looks, 1);
  assert.equal(spent().length, had + 1, 'записан до ответа');
  assert.equal(sent.length, before + 1);
  assert.match(sent.at(-1).text, /What was 350 ฿ for, and which vehicle/);
  write(JAY, 'parking at the pier', { quotedId: `BOT${sent.length}` });
  await tick();
  assert.equal(spent().length, had + 1);
  assert.match(spent().at(-1).note, /parking/);
  assert.ok(spent().at(-1).receipt, 'фото чека приложено');
  assert.equal(rowsOf(id)[0].state, 'ok');
  answer = { moves: [mv('client', 'bank', 5000, { purpose: 'rent', method: 'transfer' })] };
  photo();
  await tick(7 * 60000);
  await tick();
  assert.equal(looks, 2, 'второй раз то же фото не читаем');
  assert.equal(spent().length, had + 1);
  assert.equal(sent.length, before + 1);
});

test('вечером одно сообщение владельцу: переданные ему деньги, у кого сколько на руках; «ок» закрывает', async () => {
  const id = write(BEE, 'gave 4000 to the owner');
  read(id, { moves: [mv('staff', 'owner', 4000, { purpose: 'handover' })] });
  await tick();
  assert.equal(has('Bee Courier'), 9000 + 6000 - 4000);
  const evening = Date.parse(`${bangkokDay(now)}T20:05:00+07:00`);
  await money.moneyTick(evening);
  await money.moneyTick(evening + 60000);
  const asked = ev.liveEvents().filter((e) => e.kind === 'money');
  assert.equal(asked.length, 1);
  assert.match(asked[0].text, /Bee Courier передал\(а\) вам 4\s?000 ฿/);
  assert.equal(asked[0].data.items.length, 1);
  await actions.get('money')({ event: asked[0], value: 'all', who: { name: 'Owner Test' } });
  assert.equal(rowsOf(id)[0].state, 'ok');
  assert.equal(ev.liveEvents().filter((e) => e.kind === 'money').length, 0);
});

test('личный чат: записал и ответил словами; недостающее спросил тут же; английский по умолчанию', async () => {
  now = Date.parse(`${bangkokDay(now + 86400000)}T11:00:00+07:00`);
  const replies = [];
  const send = (text, more = {}) => staff.staffDirect({ key: 'wa:bee', jid: `${BEE}@s.whatsapp.net`, phone: BEE, name: 'Bee' }, { id: `D${n += 1}`, text, ...more }, { kind: 'staff', name: 'Bee Courier' }, { reply: async (t) => { replies.push(t); return `R${replies.length}`; }, now: now += 60000 });
  let answer = { moves: [mv('staff', 'expense', 450, { category: 'repair', note: 'лампа' })] };
  cash.setCashAi(async () => ({ result: { relevant: true, balances: [], ...answer } }));
  const had = spent().length;
  assert.equal(await send('paid 450 baht for a lamp'), true);
  assert.match(replies.at(-1), /450 ฿, repair: which vehicle/);
  assert.equal(await send('7032'), true);
  assert.match(replies.at(-1), /Recorded the expense: 450 ฿, Honda ADV 350 #7032/);
  assert.equal(spent().length, had + 1);
  answer = { moves: [], balances: [{ account: 'staff', name: 'Bee Courier', amount: '10500', currency: 'THB' }] };
  assert.equal(await send('I have 10500 baht cash'), true);
  assert.match(replies.at(-1), /same/);
  assert.equal(await send('good morning'), false);
});

test('«принял 12 500» — про деньги, а не возврат техники; «принял 7032» — возврат', async () => {
  const rows = await fleetRows(now);
  for (const t of ['принял 12 500 от клиента 7032', 'collected 5000 from 7032', 'received 6k from 7032', 'отдал Джеки 20 000 за 7032', 'got 5000 baht from 7032']) assert.equal(draftIntent(t, rows), null, t);
  assert.equal(draftIntent('принял 7032', rows)?.kind, 'return');
  assert.equal(draftIntent('accepted 7032 15 234 km', rows)?.kind, 'return');
});
