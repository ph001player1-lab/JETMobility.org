// Одна сделка агента — одна заявка: повторный отчёт о брони и выдача с номером самого агента в «Contact»
// прикрепляются к первой заявке, аренда видна (и идёт в комиссию), бронь в «Маркетинге» считается один раз;
// разовое объединение дублей. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/documents.js');
const access = await import('../src/access.js');
const { saveSource, marketingSource } = await import('../src/marketing.js');
const journal = await import('../src/journal/journal.js');
const marks = await import('../src/agentMarks.js');
const crm = await import('../src/crm.js');
const { mergeAgentDuplicates75 } = await import('../src/oneOffFixes.js');
const { linksByRequest } = await import('../src/requestLinks.js');

const admin = { email: 'admin@test.dev', name: 'Test Admin', role: 'admin' };
const role = access.saveRole({ name: 'Test outside agent', perms: { agent_mode: 'on', op_booking: 'edit', calendar: 'view' } }, admin.email);
const src = saveSource({ name: 'Test Wave Desk', kind: 'agent', code: 'testwavedup' });
access.saveStaff({ name: 'Test Wave', email: 'wave@test.dev', roleId: role.id, sourceId: src, whatsapp: '66810009001' }, admin.email, { isAdminEmail: () => false });
const wave = marks.agentsList().find((a) => a.email === 'wave@test.dev');
const by = { email: null, name: 'Test Bot' };

const OWN = '+66 81 000 9001';   // номер самого агента
const report = (head, plate, contact, extra = '') => `${head}\n\nToyota C-HR #${plate}\n\nDate: 2.1.27\nReturn: 5.1.27\nDay: 3\nContact: ${contact}${extra ? `\n${extra}` : ''}`;
let n = 0;
const store = (text, ts) => {
  const id = `T418_${++n}`;
  journal.storeMessage({ id, source: 'live', ts, author: '66800000019', authorName: 'Test Writer', text, mediaCount: 0 });
  return id;
};
const agentRequests = () => db.raw.prepare("SELECT * FROM requests WHERE source_ref = 'testwavedup' AND merged_into IS NULL ORDER BY id").all();

test('бронь, её повтор и выдача с номером агента в «Contact» — одна заявка, аренда видна', async () => {
  // Сканер смотрит назад от «сейчас» — время передаём явно, чтобы тест не зависел от дня запуска
  const at = (iso) => Date.parse(iso) + 3600e3;
  store(report('BOOKING', '7731', OWN), '2026-12-20T05:00:00.000Z');
  await marks.scanAgentReports(at('2026-12-20T05:00:00.000Z'));
  store(report('BOOKING', '7731', OWN), '2026-12-28T05:00:00.000Z');   // повтор того же отчёта
  await marks.scanAgentReports(at('2026-12-28T05:00:00.000Z'));
  store(report('RENT', '7731', OWN, 'Price: 1.000 * 3 = 3.000 thb'), '2027-01-02T05:00:00.000Z');
  await marks.scanAgentReports(at('2027-01-02T05:00:00.000Z'));
  const set = db.raw.prepare("SELECT * FROM agent_marks WHERE state = 'set' AND plates = '7731' ORDER BY id").all();
  assert.equal(set.length, 3);
  assert.deepEqual(set.map((m) => m.kind), ['booking', 'booking', 'issue']);
  assert.equal(new Set(set.map((m) => m.request_id)).size, 1, 'одна заявка на всю сделку');
  assert.deepEqual(set.map((m) => m.request_made), [1, 0, 0]);
  assert.equal(agentRequests().length, 1);

  // Аренду, где клиентом записан сам агент, CRM не теряет: она у заявки агента
  const out = await crm.requestRentals(Date.parse('2027-01-03T05:00:00.000Z'));
  const entry = out.get(set[0].request_id);
  assert.deepEqual(entry.rentals.map((r) => r.key), ['7731|2027-01-02']);
  assert.equal(entry.rentals[0].rent, 3000);
  assert.equal(entry.rentals[0].clientPhone, null, 'номер агента — не клиент');
  assert.equal(entry.booked, true);

  // «Маркетинг»: бронь стала арендой — отдельно не считается
  const s = await marketingSource(src, 'r:2026-12-01:2027-01-10', Date.parse('2027-01-03T06:30:00.000Z'));
  assert.equal(s.total.leads, 1);
  assert.equal(s.total.rentals, 1);
  assert.equal(s.total.bookings, 0);
  assert.equal(s.total.booked, 1);
  assert.equal(s.total.rent, 3000);
});

test('другая машина или даты вне брони — отдельная сделка', () => {
  const marksNow = db.raw.prepare("SELECT * FROM agent_marks WHERE state = 'set'").all();
  assert.equal(marks.sameDealRequest({ ref: 'group:X', plates: ['7799'], from: '2027-01-02' }, src, marksNow), null);
  assert.equal(marks.sameDealRequest({ ref: 'group:X', plates: ['7731'], from: '2027-02-02' }, src, marksNow), null);
  assert.equal(marks.sameDealRequest({ ref: 'group:X', plates: ['7731'], from: '2027-01-02' }, src + 1000, marksNow), null);
  assert.ok(marks.sameDealRequest({ ref: 'group:X', plates: ['ก 7731'], from: '2027-01-04' }, src, marksNow));
});

test('одна бронь у двух старых заявок — её держит первая, вторая без брони; в «Маркетинге» — один раз', async () => {
  const r1 = db.createRequest({ channel: 'agent', clientName: 'Test Twin', model: 'Honda PCX', dateFrom: '2027-01-10', dateTo: '2027-01-12', sourceRef: 'testwavedup' });
  const r2 = db.createRequest({ channel: 'agent', clientName: 'Test Twin', model: 'Honda PCX', dateFrom: '2027-01-10', dateTo: '2027-01-12', sourceRef: 'testwavedup' });
  const info = (ref) => ({ ref, kind: 'booking', plates: ['7742'], model: 'Honda PCX', from: '2027-01-10', to: '2027-01-12' });
  marks.setMark(info('group:L1'), wave, by, 'phone', { id: r1.id, made: 1 });
  marks.setMark(info('group:L2'), wave, by, 'phone', { id: r2.id, made: 1 });
  const out = await crm.requestRentals(Date.parse('2027-01-05T05:00:00.000Z'));
  assert.equal(out.get(r1.id).bookings.length, 1);
  assert.equal(out.get(r1.id).booked, true);
  assert.equal(out.get(r2.id).bookings.length, 0);
  assert.equal(out.get(r2.id).booked, false);
  const s = await marketingSource(src, 'r:2026-12-01:2027-01-10', Date.parse('2027-01-05T06:30:00.000Z'));
  const shown = s.rows.flatMap((r) => r.bookings.map((b) => `${r.id}:${b.plate}|${b.from}`));
  assert.deepEqual(shown, [`${r1.id}:7742|2027-01-10`]);
  assert.equal(s.total.bookings, 1);
});

test('снять отметку повтора не отвязывает общую заявку от агента', () => {
  const first = db.raw.prepare("SELECT * FROM agent_marks WHERE state = 'set' AND plates = '7731' ORDER BY id").get();
  marks.clearMark(first.ref, { email: admin.email, name: admin.name });
  assert.equal(db.getRequest(first.request_id).source_ref, 'testwavedup', 'по заявке остались повтор и выдача');
});

test('разовое объединение: отметки к первой заявке, аренда привязана, дубли — в неё; второй раз не запускается', async () => {
  const mk = () => db.createRequest({ channel: 'agent', clientName: 'Test Merge', model: 'Toyota C-HR', dateFrom: '2027-02-01', dateTo: '2027-02-05', sourceRef: 'testwavedup' });
  const [a, b, c] = [mk(), mk(), mk()];
  const ids = { main: a.id, dups: [b.id, c.id] };
  const refs = {};
  const rows = [['BOOKING', a.id, '2027-01-20T05:00:00.000Z'], ['BOOKING', b.id, '2027-01-25T05:00:00.000Z'], ['RENT', c.id, '2027-02-01T05:00:00.000Z']];
  for (const [head, id, ts] of rows) {
    const msg = store(`${head}\n\nToyota C-HR #7750\n\nDate: 1.2.27\nReturn: 5.2.27\nDay: 4\nContact: ${OWN}`, ts);
    refs[id] = `group:${msg}`;
    marks.setMark({ ...marks.infoOfReport(db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(msg)), ref: refs[id] }, wave, by, 'phone', { id, made: 1 });
  }
  await mergeAgentDuplicates75({ sourceId: src, ...ids, plate: '7750', from: '2027-02-01', refs });
  assert.match(db.getSetting('fix:agent-dup-75'), /^done/);
  for (const id of ids.dups) {
    assert.equal(db.getRequest(id).merged_into, a.id);
    assert.equal(db.raw.prepare('SELECT request_id, request_made FROM agent_marks WHERE ref = ?').get(refs[id]).request_id, a.id);
  }
  assert.ok((linksByRequest().get(a.id) || []).some((l) => l.ref === refs[c.id] && l.kind === 'rent'), 'аренда привязана к первой заявке');
  // Второй запуск ничего не трогает
  const before = db.raw.prepare('SELECT COUNT(*) AS n FROM request_notes').get().n;
  await mergeAgentDuplicates75({ sourceId: src, ...ids, plate: '7750', from: '2027-02-01', refs });
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM request_notes').get().n, before);
});
