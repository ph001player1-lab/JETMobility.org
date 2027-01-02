// Договоры из отчётов рабочей группы: что берём из отчёта, бронь → договор, выдача дополняет его,
// продление → дополнение, возврат закрывает, правка в портале не перезаписывается, разовое создание
// кнопкой. Данные выдуманные.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

// В отчётах ниже — точные даты: «сегодня» закреплено, иначе после 26.12.2026 продление окажется раньше самой брони
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T02:00:00.000Z') });

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const { parseMessage } = await import('../src/journal/parse.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateStatuses } = await import('../src/vehicleStatus.js');
const { invalidateFleet } = await import('../src/fleet.js');
const docs = await import('../src/documents.js');
const gc = await import('../src/groupContracts.js');

const boss = { email: 'boss@test.dev', name: 'Test Boss', role: 'admin' };
const manager = { email: 'manager@test.dev', name: 'Test Manager', role: 'manager' };
db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '111@g.us', financeGroup: '222@g.us' }));

const scooter = saveVehicle({ plate: '7711', type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350' }, boss.email);
saveVehicle({ plate: '7712', type: 'car', brand: 'Toyota', model: 'Yaris', clientModel: 'Toyota Yaris' }, boss.email);
saveVehicle({ plate: '7713', type: 'scooter', brand: 'Honda', model: 'Click', clientModel: 'Honda Click' }, boss.email);

// Настройка включается до отчётов: всё, что пришло после, — договоры сами
gc.groupSettings();

const BOOKING = `BOOKING\n\nHonda ADV 350 #7711\n\nDate: 20.12.26\nReturn: 27.12.26\nDay: 7\nTime: 11am (20.12)\nContact: Test Client +66 81 555 0101\nLocation: Test Hotel Kata\nPrice: 500 * 7 = 3,500 thb\nDelivery: 300 thb\nDeposit: 9,000 thb / 300 usd\nHelmets: 2\nBooking received: 1,000 thb`;
const RENT = `RENT\n\nHonda ADV 350 #7711\n\nDate: 20.12.26\nReturn: 27.12.26\nDay: 7\nContact: Test Client +66 81 555 0101\nPrice: 500 * 7 = 3,500 thb\nDeposit received: 300 usd (cash)\nReceived: 2,800 thb (cash)`;
const EXTENSION = `EXTENSION\n\nHonda ADV 350 #7711\n\nReturn: 30.12.26\nExtension: 3 days * 500 = 1,500 thb (received by transfer)`;
const ACCEPTED = `ACCEPTED\n\nHonda ADV 350 #7711\n\nContact: Test Client +66 81 555 0101\nReturn deposit: 300 usd`;

let n = 0;
let clock = Date.now() + 60 * 1000;
const store = (text, ts = null) => {
  const id = `T281_${++n}`;
  clock += 60 * 1000;
  journal.storeMessage({ id, source: 'live', ts: ts || new Date(clock).toISOString(), author: '66800000009', authorName: 'Test Writer', text, mediaCount: 0 });
  return id;
};
const rowOf = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
const scan = () => { invalidateStatuses(); invalidateFleet(); return gc.scanGroupContracts(); };
const markOf = (id) => db.raw.prepare('SELECT * FROM group_contracts WHERE ref = ?').get(`group:${id}`);
const req = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body || {}))]), { headers: { 'content-type': 'application/json' } });
const mk = () => ({ writeHead() {}, setHeader() {}, end(t) { this.body = JSON.parse(t || 'null'); } });

test('время из отчёта: «11am (20.12)», «14:30»; без времени — нет', () => {
  assert.equal(gc.timeOf('11am (20.12)'), '11:00');
  assert.equal(gc.timeOf('around 2 pm'), '14:00');
  assert.equal(gc.timeOf('14:30'), '14:30');
  assert.equal(gc.timeOf('tomorrow'), null);
});

test('залог: «на выбор», составной и «Deposit received» важнее «Deposit»', () => {
  const pick = gc.depositFrom(parseMessage('BOOKING\nDeposit: 9,000 thb / 300 usd').fields);
  assert.equal(pick.deposit, 9000);
  assert.equal(pick.depositCur, 'THB');
  assert.deepEqual(pick.options, [{ amount: 9000, cur: 'THB' }, { amount: 300, cur: 'USD' }]);
  const both = gc.depositFrom(parseMessage('RENT\nDeposit: 500 usd + 164 thb').fields);
  assert.equal(both.deposit, 500);
  assert.equal(both.depositCur, 'USD');
  assert.equal(both.options, null);
  assert.match(both.note, /500 usd \+ 164 thb/);
  const real = gc.depositFrom(parseMessage('RENT\nDeposit: 9,000 thb / 300 usd\nDeposit received: 300 usd (transfer)').fields);
  assert.deepEqual([real.deposit, real.depositCur, real.depositMethod, real.options], [300, 'USD', 'transfer', null]);
  const usdt = gc.depositFrom(parseMessage('RENT\nDeposit: 300 usdt').fields);
  assert.equal(usdt.depositCur, 'USDT');
});

test('что берём из отчёта брони: клиент, даты со временем, цена, доставка, залог, предоплата, шлемы, место', () => {
  const id = `probe_${++n}`;
  journal.storeMessage({ id, source: 'history', ts: new Date().toISOString(), author: '66800000009', authorName: 'Test Writer', text: BOOKING, mediaCount: 0 });
  const { data, meta } = gc.fromReport(rowOf(id), scooter);
  assert.equal(data.renter.phone.replace(/\D/g, ''), '66815550101');
  assert.equal(data.from, '2026-12-20T11:00');
  assert.match(data.to, /^2026-12-27T\d\d:\d\d$/);
  assert.equal(data.baseTotal, 3500);
  assert.deepEqual(data.extras.map((x) => [x.key, x.thb]), [['delivery', 300]]);
  assert.equal(data.deposit, 9000);
  assert.equal(data.prepaid, 1000);
  assert.equal(data.pickupPlace, 'Test Hotel Kata');
  assert.equal(data.equipment.find((e) => e.key === 'helmets').count, 2);
  assert.equal(meta.depositOptions.length, 2);
  assert.deepEqual(gc.missingOf(data, meta), ['deposit_choice']);
  db.raw.prepare('DELETE FROM wa_messages WHERE id = ?').run(id);
});

let contractId;
test('В: бронь в группе → договор «из группы» (ничего никуда не уходит); выдача дополняет тот же договор', () => {
  const b = store(BOOKING);
  scan();
  assert.equal(markOf(b).state, 'created');
  contractId = markOf(b).doc_id;
  let c = docs.contractById(contractId);
  assert.equal(c.source, 'group');
  assert.equal(c.data.group.kind, 'booking');
  assert.equal(c.issued, false);
  assert.equal(c.data.deposit, 9000);
  assert.equal(c.data.group.depositOptions.length, 2);
  // Повторный проход — ничего нового
  assert.equal(scan().done, 0);

  const r = store(RENT);
  scan();
  assert.equal(markOf(r).state, 'filled');
  assert.equal(markOf(r).doc_id, contractId, 'тот же договор');
  c = docs.contractById(contractId);
  assert.equal(c.data.group.kind, 'rent');
  assert.ok(c.data.group.issuedAt);
  // Залог — тот, что взяли при выдаче; «на выбор» больше нет
  assert.deepEqual([c.data.deposit, c.data.depositCur, c.data.depositMethod], [300, 'USD', 'cash']);
  assert.equal(c.data.group.depositOptions, null);
  assert.ok(!c.data.group.missing.includes('deposit_choice'));
  // Из брони осталось то, чего нет в отчёте выдачи
  assert.equal(c.data.prepaid, 1000);
  assert.equal(c.data.pickupPlace, 'Test Hotel Kata');
  // «Выдать» в портале для такого договора закрыто: выдача уже была в группе
  assert.equal(docs.contractById(contractId).returned, false);
});

test('В: продление → дополнение к договору; возврат → договор закрыт', () => {
  const e = store(EXTENSION, '2026-12-26T03:00:00.000Z');
  scan();
  assert.equal(markOf(e).state, 'extended');
  const add = db.raw.prepare("SELECT * FROM documents WHERE id = ?").get(markOf(e).doc_id);
  assert.equal(add.kind, 'addendum');
  assert.equal(add.contract_id, contractId);
  const ext = JSON.parse(add.data).extension;
  assert.match(ext.newReturn, /^2026-12-30T/);
  assert.equal(ext.extraPrice, 1500);
  assert.equal(ext.paid, 1500);

  const a = store(ACCEPTED, '2026-12-30T08:00:00.000Z');
  scan();
  assert.equal(markOf(a).state, 'closed');
  const c = docs.contractById(contractId);
  assert.ok(c.data.group.closedAt);
  assert.equal(c.returned, true);
});

test('правка в WhatsApp обновляет договор; правка в портале — нет', () => {
  const text = BOOKING.replace(/#7711/g, '#7713').replace('20.12.26', '5.1.27').replace('27.12.26', '9.1.27').replace('Day: 7', 'Day: 4');
  const id = store(text);
  scan();
  const docId = markOf(id).doc_id;
  assert.equal(docs.contractById(docId).data.baseTotal, 3500);
  // Сотрудник исправил сообщение в группе — договор следом
  db.raw.prepare('UPDATE wa_messages SET text = ?, data = ?, edited_at = ? WHERE id = ?')
    .run(text.replace('3,500', '3,000'), JSON.stringify(parseMessage(text.replace('3,500', '3,000'))), new Date().toISOString(), id);
  scan();
  assert.equal(docs.contractById(docId).data.baseTotal, 3000);
  // Менеджер поправил договор в портале — отчёт его больше не трогает
  const c = docs.contractById(docId);
  docs.saveDocument({ id: docId, kind: 'contract', lang: 'en', data: { ...c.data, baseTotal: 2800 } }, manager);
  const after = docs.contractById(docId);
  assert.equal(after.source, 'group', 'метка «из группы» остаётся');
  assert.equal(after.data.group.manual, true);
  db.raw.prepare('UPDATE wa_messages SET data = ?, edited_at = ? WHERE id = ?')
    .run(JSON.stringify(parseMessage(text.replace('3,500', '3,900'))), new Date(Date.now() + 5000).toISOString(), id);
  scan();
  assert.equal(docs.contractById(docId).data.baseTotal, 2800);
});

test('Г: договор портала на те же даты — отчёт только связывается, второго договора нет', () => {
  const before = db.raw.prepare("SELECT COUNT(*) AS n FROM documents WHERE kind = 'contract'").get().n;
  const own = docs.saveDocument({ kind: 'contract', lang: 'en', data: {
    plate: '7712', model: 'Toyota Yaris', renter: { name: 'Test Renter', phone: '+66 81 555 0303' },
    from: '2027-01-10T12:00', to: '2027-01-15T12:00', baseTotal: 5000, deposit: 5000
  } }, manager);
  const id = store('BOOKING\n\nToyota Yaris #7712\n\nDate: 10.1.27\nReturn: 15.1.27\nDay: 5\nContact: +66 81 555 0303\nPrice: 1,000 * 5 = 5,000 thb');
  scan();
  assert.equal(markOf(id).state, 'linked');
  assert.equal(markOf(id).doc_id, own.id ?? own);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM documents WHERE kind = 'contract'").get().n, before + 1);
});

test('Б: список и разовое создание — только владелец и админ; настройка выключается', async () => {
  const resM = mk();
  await assert.rejects(() => gc.docsGroupList(manager, req(), resM), (e) => e.status === 403);
  const res = mk();
  await gc.docsGroupList(boss, req(), res);
  assert.equal(res.body.settings.auto, true);
  assert.ok(Array.isArray(res.body.items));
  const off = mk();
  await gc.docsGroupSettings(boss, req({ auto: false }), off);
  assert.equal(gc.groupSettings().auto, false);
  const id = store(BOOKING.replace(/#7711/g, '#7713').replace('20.12.26', '1.3.27').replace('27.12.26', '3.3.27'));
  assert.equal(scan().done, 0, 'выключено — новые отчёты не трогаем');
  assert.equal(markOf(id), undefined);
  await gc.docsGroupSettings(boss, req({ auto: true }), mk());
  assert.equal(gc.groupSettings().auto, true);
});

test('Д: залог «на выбор» в договоре и метка «из группы» в списке документов', async () => {
  const id = store(BOOKING.replace(/#7711/g, '#7713').replace('20.12.26', '1.4.27').replace('27.12.26', '3.4.27').replace('Day: 7', 'Day: 2'));
  scan();
  const c = docs.contractById(markOf(id).doc_id);
  assert.deepEqual(c.data.group.depositOptions, [{ amount: 9000, cur: 'THB' }, { amount: 300, cur: 'USD' }]);
  // В списке «Документов» — метка «из группы» и чего не хватает
  const res = mk();
  await docs.docsList(boss, req(), res, new URL('http://x/api/staff/docs'));
  const item = res.body.contracts.find((x) => x.id === c.id);
  assert.equal(item.group.from, 'group');
  assert.deepEqual(item.group.missing, ['deposit_choice']);
  assert.equal(res.body.canGroup, true);
  // Бронь уже стоит по отчёту группы — вторую бронь по договору не ставим; выданный в группе — не выдаём
  await assert.rejects(() => docs.docsIssue(boss, req({ id: c.id }), mk()), (e) => e.status === 409 && e.message === 'booked_in_group');
  await assert.rejects(() => docs.docsIssue(boss, req({ id: contractId }), mk()), (e) => e.status === 409 && e.message === 'issued_in_group');
});

test('Б: «Создать все» — договоры текущих броней и аренд из отчётов, что пришли до включения; второй раз не создаёт', async () => {
  const { getPortalSnapshot } = await import('../src/fleet.js');
  saveVehicle({ plate: '7714', type: 'scooter', brand: 'Yamaha', model: 'NMAX', clientModel: 'Yamaha NMAX' }, boss.email);
  // Отчёт брони пришёл до включения настройки — сам договор не создаётся
  const day = (k) => { const d = new Date(Date.now() + k * 86400000 + 7 * 3600000); return `${d.getUTCDate()}.${d.getUTCMonth() + 1}.${String(d.getUTCFullYear()).slice(2)}`; };
  const old = new Date(Date.parse(gc.groupSettings().since) - 3600000).toISOString();
  const id = store(`BOOKING\n\nYamaha NMAX #7714\n\nDate: ${day(3)}\nReturn: ${day(6)}\nDay: 3\nContact: +66 81 555 0404\nPrice: 400 * 3 = 1,200 thb\nDeposit: 3,000 thb`, old);
  assert.equal(scan().done, 0);
  assert.equal(markOf(id), undefined);
  await getPortalSnapshot();
  const list = mk();
  await gc.docsGroupList(boss, req(), list);
  assert.equal(list.body.ready, true);
  const item = list.body.items.find((x) => x.plate === '7714');
  assert.ok(item, 'бронь в списке «Договоры из группы»');
  assert.equal(item.src, 'group');
  // Менеджеру кнопка не положена
  await assert.rejects(() => gc.docsGroupCreate(manager, req({ all: true }), mk()), (e) => e.status === 403);
  const res = mk();
  await gc.docsGroupCreate(boss, req({ refs: [item.ref] }), res);
  assert.equal(res.body.created, 1);
  assert.deepEqual(res.body.failed, []);
  const c = docs.contractById(markOf(id).doc_id);
  assert.equal(c.source, 'group');
  assert.equal(c.data.baseTotal, 1200);
  assert.equal(c.data.deposit, 3000);
  // Повторно: в списке её больше нет, второго договора не будет
  invalidateFleet();
  await getPortalSnapshot();
  const again = mk();
  await gc.docsGroupList(boss, req(), again);
  assert.ok(!again.body.items.some((x) => x.plate === '7714'));
});

/* ---------------- 02.01.2027: бронь перенесли на другую машину и продлили, а договор остался со старым номером и сроком */

test('бронь переехала и стала длиннее — договор-черновик следует за ней; повтор ничего не меняет', async () => {
  saveVehicle({ plate: '7721', type: 'car', brand: 'Toyota', model: 'Yaris', clientModel: 'Toyota Yaris' }, boss.email);
  const other = saveVehicle({ plate: '7722', type: 'car', brand: 'Toyota', model: 'Yaris White', clientModel: 'Toyota Yaris' }, boss.email);
  const { addStatusEvent, editEvent } = await import('../src/vehicleStatus.js');
  const now = clock;
  const id = store('BOOKING\n\nToyota Yaris #7721\n\nDate: 06.01.27\nReturn: 10.01.27\nTime: 12:00\nContact: Test Mover +66 80 000 0177\nPrice: 900 * 4 = 3,600 thb\nDeposit: 5,000 thb');
  scan();
  const doc = markOf(id).doc_id;
  assert.equal(docs.contractById(doc).data.plate, '7721');
  assert.deepEqual(gc.draftsFollow(now), [], 'бронь на месте — договор не трогаем');

  const e = addStatusEvent({ plate: '7722' }, { kind: 'reserve', from: '2027-01-06', to: '2027-01-24', clientPhone: '+66800000177', note: '↪ с #7721 (ИИ-диспетчер)' }, boss);
  assert.deepEqual(gc.draftsFollow(now), [doc]);
  let d = docs.contractById(doc).data;
  assert.equal(d.plate, '7722');
  assert.equal(d.vehicleId, other.id);
  assert.match(d.model, /Yaris/);
  assert.equal(d.from.slice(0, 10), '2027-01-06');
  assert.equal(d.to.slice(0, 10), '2027-01-24');
  assert.equal(d.renter.name, 'Test Mover', 'клиент остался');
  assert.equal(d.deposit, 5000);
  assert.deepEqual(gc.draftsFollow(now), [], 'второй раз менять нечего');

  // Сдвинули возврат ещё раз — договор тоже
  editEvent(e.id, { to: '2027-01-26' });
  assert.deepEqual(gc.draftsFollow(now), [doc]);
  assert.equal(docs.contractById(doc).data.to.slice(0, 10), '2027-01-26');
});

test('договор не трогаем: его правил человек, бронь другого клиента, две похожие брони', async () => {
  const { addStatusEvent } = await import('../src/vehicleStatus.js');
  for (const plate of ['7731', '7732', '7733', '7734', '7735', '7736']) saveVehicle({ plate, type: 'car', brand: 'Toyota', model: 'Yaris', clientModel: 'Toyota Yaris' }, boss.email);
  const book = (plate, phone) => `BOOKING\n\nToyota Yaris #${plate}\n\nDate: 12.01.27\nReturn: 15.01.27\nContact: Test Client ${phone}\nPrice: 900 * 3 = 2,700 thb\nDeposit: 5,000 thb`;
  const edited = store(book('7731', '+66 80 000 0181'));
  const foreign = store(book('7733', '+66 80 000 0183'));
  const twice = store(book('7735', '+66 80 000 0185'));
  scan();
  const doc = (id) => markOf(id).doc_id;
  docs.saveGroupContract({ id: doc(edited), group: { manual: true } });
  addStatusEvent({ plate: '7732' }, { kind: 'reserve', from: '2027-01-12', to: '2027-01-15', clientPhone: '+66800000181', note: '↪ с #7731 (Test Boss)' }, boss);
  addStatusEvent({ plate: '7734' }, { kind: 'reserve', from: '2027-01-12', to: '2027-01-15', clientPhone: '+66800000999', note: '↪ с #7733 (Test Boss)' }, boss);
  addStatusEvent({ plate: '7736' }, { kind: 'reserve', from: '2027-01-12', to: '2027-01-15', clientPhone: '+66800000185', note: '↪ с #7735 (Test Boss)' }, boss);
  addStatusEvent({ plate: '7734' }, { kind: 'reserve', from: '2027-01-13', to: '2027-01-16', clientPhone: '+66800000185', note: '↪ с #7735 (Test Boss)' }, boss);
  assert.deepEqual(gc.draftsFollow(clock), []);
  for (const [id, plate] of [[edited, '7731'], [foreign, '7733'], [twice, '7735']]) assert.equal(docs.contractById(doc(id)).data.plate, plate);
});
