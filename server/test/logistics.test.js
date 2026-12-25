// Диспетчер ⑥ и «⚙ Правила»: отчёт по курьерам во вкладке «🚚 Логистика» — поездки (группа и портал),
// вне рабочего времени, смена и переработка, забытые отметки, отчёты без фото, сообщения курьеров,
// которые читает ИИ. ИИ в тестах подменяется. Все данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
process.env.ANTHROPIC_API_KEY = 'key-test';

const db = await import('../src/db.js');
const access = await import('../src/access.js');
const it = await import('../src/itSettings.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const rules = await import('../src/teamRules.js');
const lg = await import('../src/logistics.js');

const by = 'boss@test';
const noAdmin = { isAdminEmail: () => false };
access.saveStaff({ name: 'Test Kolya', email: 'kolya@test.dev', roleId: 'courier', active: true, whatsapp: '66800000021' }, by, noAdmin);
access.saveStaff({ name: 'Test Petya', email: 'petya@test.dev', roleId: 'courier', active: true, whatsapp: '66800000022' }, by, noAdmin);
access.saveStaff({ name: 'Test Masha', email: 'masha@test.dev', roleId: 'manager', active: true, whatsapp: '66800000023' }, by, noAdmin);
const KOLYA = '66800000021@c.us';
const MASHA = '66800000023@c.us';
const kolyaId = access.allStaff().find((s) => s.email === 'kolya@test.dev').id;

const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const at = (day, hhmm) => new Date(`${day}T${hhmm}:00+07:00`).toISOString();
const D = '2026-12-07';           // вчера
const NEXT = '2026-12-08';        // сегодня
const NOW = Date.parse(`${NEXT}T12:00:00+07:00`);
let n = 0;
function msg(author, ts, kind, text, { plate = null, media = 0 } = {}) {
  const id = `m${++n}`;
  run("INSERT INTO wa_messages (id, source, ts, author, author_name, text, media_count, kind, status) VALUES (?, 'test', ?, ?, 'X', ?, ?, ?, 'parsed')", id, ts, author, text, media, kind);
  if (plate) run("INSERT INTO wa_message_plates (message_id, plate, role) VALUES (?, ?, 'main')", id, plate);
  return id;
}

const car = saveVehicle({ plate: '5009', type: 'car', brand: 'Toyota', model: 'Yaris', clientModel: 'Toyota Yaris' }, by);

// Вчерашний день Коли
msg(KOLYA, at(D, '08:40'), 'shift_start', 'пришёл');
msg(KOLYA, at(D, '09:10'), 'issue', 'Issued #5001 delivery to Patong', { plate: '5001', media: 2 });            // до 10:00 — вне рабочего времени
const noPhoto = msg(KOLYA, at(D, '13:00'), 'return', 'Accepted #5002', { plate: '5002' });                      // без фото
msg(KOLYA, at(D, '15:00'), 'note', 'Задержусь на 20 минут, пробка на Патонге');
msg(KOLYA, at(D, '15:05'), 'note', 'спасибо');
const late = msg(KOLYA, at(D, '20:30'), 'changed', 'Changed #5003 → #5004', { plate: '5003' });                 // после 19:00
run("INSERT INTO wa_media (message_id, report_id, file, mime, bytes, created_at) VALUES ('mx', ?, 'f.jpg', 'image/jpeg', 4, ?)", late, at(D, '20:31'));
msg(KOLYA, at(D, '20:40'), 'return', 'Accepted #5005 [portal #77]', { plate: '5005' });                          // копия отчёта портала — не поездка
msg(KOLYA, at(NEXT, '01:30'), 'note', 'Еду домой, всё сдал');                                                    // до 5 утра — ещё вчера
// Операция портала: возврат, который провёл Коля, с фото в архиве техники
const opAt = at(D, '17:00');
run(`INSERT INTO op_drafts (staff_email, staff_name, form, status, done_at, created_at, updated_at) VALUES ('kolya@test.dev', 'Test Kolya', ?, 'done', ?, ?, ?)`,
  JSON.stringify({ kind: 'return', vehicleId: car.id }), opAt, opAt, opAt);
run("INSERT INTO vehicle_media (vehicle_id, plate, at, kind, file, by_name) VALUES (?, '5009', ?, 'return', 'v.jpg', 'Test Kolya')", car.id, at(D, '17:01'));
// Сообщения менеджера — не курьер
msg(MASHA, at(D, '11:00'), 'issue', 'Issued #5006', { plate: '5006' });
msg(MASHA, at(D, '12:00'), 'note', 'Кто едет на Карон?');

const report = (from = D, to = D) => lg.logisticsReport({ from, to }, NOW);
const kolya = (r) => r.couriers.find((c) => c.name === 'Test Kolya');

test('правила: по умолчанию 10:00–19:00 и 9 часов; ошибки — 400', () => {
  const r = rules.teamRules();
  assert.deepEqual({ ...r }, { dayFrom: '10:00', dayTo: '19:00', overtimeHours: 9, dayHours: 9 });
  assert.throws(() => rules.saveTeamRules({ dayFrom: '25:00' }), (e) => e.status === 400);
  assert.throws(() => rules.saveTeamRules({ dayFrom: '19:00', dayTo: '10:00' }), (e) => e.status === 400);
  assert.throws(() => rules.saveTeamRules({ overtimeHours: 0 }), (e) => e.status === 400);
  assert.equal(rules.saveTeamRules({ overtimeHours: '8,5' }).overtimeHours, 8.5);
  rules.saveTeamRules({ overtimeHours: 9 });
  assert.equal(rules.offHours(at(D, '09:59')), true);
  assert.equal(rules.offHours(at(D, '10:00')), false);
  assert.equal(rules.offHours(at(D, '19:00')), true);
});

test('курьер за день: поездки из группы и портала, вне рабочего времени, смена до 5 утра, переработка', async () => {
  const r = await report();
  assert.deepEqual(r.couriers.map((c) => c.name), ['Test Kolya'], 'менеджер — не курьер; у Пети нет дел');
  assert.deepEqual(r.idle, ['Test Petya']);
  const k = kolya(r);
  const day = k.dayList[0];
  assert.equal(day.day, D);
  assert.deepEqual(day.trips.map((x) => [x.kind, x.src, x.off]), [
    ['issue', 'wa', true], ['return', 'wa', false], ['return', 'op', false], ['changed', 'wa', true]
  ]);
  assert.equal(day.trips.find((x) => x.src === 'op').plate, '5009');
  assert.equal(k.trips, 4);
  assert.equal(k.offHours, 2);
  // 08:40 «пришёл» → 01:30 (до 5 утра — ещё вчера) = 16 ч 50 мин; переработка сверх 9 ч
  assert.equal(day.start, at(D, '08:40'));
  assert.equal(day.end, at(NEXT, '01:30'));
  assert.equal(day.hours, 16.8);
  assert.equal(day.overtime, 7.8);
  assert.equal(day.noStart, false);
  assert.equal(day.noEnd, true, '«ушёл» забыли');
  assert.equal(k.marks, 1);
  assert.equal(r.totals.trips, 4);
});

test('отчёты без фото: группа и портал; свежий отчёт (фото ещё идут) не считается', async () => {
  const k = kolya(await report());
  assert.equal(k.noPhoto, 1);
  assert.equal(k.dayList[0].trips.find((x) => x.plate === '5002').photos, 0);
  assert.equal(k.dayList[0].trips.find((x) => x.plate === '5003').photos, 1);
  assert.equal(k.dayList[0].trips.find((x) => x.src === 'op').photos, 1);
  // Сегодня, 11:50 — отчёт 10 минут назад без фото: ещё ждём
  msg(KOLYA, at(NEXT, '11:50'), 'return', 'Accepted #5010', { plate: '5010' });
  const today = kolya(await report(NEXT, NEXT));
  assert.equal(today.noPhoto, 0);
  assert.equal(today.dayList[0].noEnd, false, 'сегодня «ушёл» ещё впереди');
  assert.ok(noPhoto);
});

test('правила меняют расчёт: рабочий день с 8:00 — утренняя выдача уже не «вне рабочего времени»', async () => {
  rules.saveTeamRules({ dayFrom: '08:00', dayTo: '21:00', overtimeHours: 12 });
  const k = kolya(await report());
  assert.equal(k.offHours, 0);
  assert.equal(k.dayList[0].overtime, 4.8);
  rules.saveTeamRules({ dayFrom: '10:00', dayTo: '19:00', overtimeHours: 9 });
});

test('сообщения курьеров: ИИ читает только непонятые, без «спасибо», один раз', async () => {
  const seen = [];
  const ai = async ({ text, model }) => {
    seen.push({ text, model });
    if (/Задержусь/.test(text)) return { result: { relevant: true, kind: 'delay', ru: 'Задержится на 20 минут — пробка', en: 'Running 20 min late — traffic', th: 'สาย 20 นาที — รถติด' }, model, usd: 0.0005 };
    return { result: { relevant: false, kind: 'other', ru: '', en: '', th: '' }, model, usd: 0.0005 };
  };
  const r1 = await lg.scanNotes(ai, NOW);
  assert.equal(r1.read, 2, '«задержусь» и «еду домой»; «спасибо» — нет; менеджер — нет');
  assert.ok(seen.every((x) => x.model === 'claude-sonnet-5-6'), 'по умолчанию Диспетчер — Sonnet 5.6');
  assert.ok(!seen.some((x) => /спасибо|Карон/.test(x.text)));
  assert.equal((await lg.scanNotes(ai, NOW)).read, 0, 'второй раз — ничего');
  const r = await report();
  assert.deepEqual(r.notes.map((x) => [x.kind, x.ru, x.name]), [['delay', 'Задержится на 20 минут — пробка', 'Test Kolya']]);
  assert.equal(kolya(r).notes, 1);
  assert.equal(r.unread, 0);
  // Старые (старше 2 дней) сообщения ИИ не читает
  msg(KOLYA, at('2026-12-01', '12:00'), 'note', 'Сломался скутер на трассе');
  assert.equal((await lg.scanNotes(ai, NOW)).read, 0);
});

test('ошибка ИИ: лимит — ждём; другая ошибка — 3 попытки', async () => {
  msg(KOLYA, at(NEXT, '11:00'), 'note', 'Клиент не берёт трубку, жду у отеля');
  const wait = async () => { const e = new Error('limit'); e.code = 'ai_limit'; throw e; };
  await lg.scanNotes(wait, NOW);
  const row = () => db.raw.prepare("SELECT status, tries FROM dispatcher_notes WHERE msg_id = ?").get(`m${n}`);
  assert.deepEqual({ ...row() }, { status: 'queued', tries: 0 });
  const r = await report(NEXT, NEXT);
  assert.equal(r.unread, 1, 'видно, что ИИ ещё не прочитал');
  for (let i = 0; i < 3; i += 1) await lg.scanNotes(async () => { throw new Error('bad'); }, NOW);
  assert.deepEqual({ ...row() }, { status: 'failed', tries: 3 });
});

test('роль Диспетчера: снять части отчёта; бот выключен — ИИ не читает', async () => {
  access.saveRole({ id: access.AI_DISPATCHER_ROLE, perms: { trips: 'on', shifts: 'none', photos: 'none', notes: 'none' } }, by);
  const r = await report();
  const k = kolya(r);
  assert.equal(k.overtime, null);
  assert.equal(k.marks, null);
  assert.equal(k.noPhoto, null);
  assert.deepEqual(r.notes, []);
  assert.equal(k.trips, 4, 'поездки остаются');
  assert.equal(it.aiAllowed('dispatcher_note').code, 'ai_task_off');
  access.saveRole({ id: access.AI_DISPATCHER_ROLE, perms: { trips: 'on', shifts: 'on', photos: 'on', notes: 'on' } }, by);
  it.saveAiBot('dispatcher', { on: false });
  assert.equal(lg.dispatcherOn(), false);
  msg(KOLYA, at(NEXT, '11:40'), 'note', 'Еду на Карон за скутером');
  let called = 0;
  await lg.scanNotes(async () => { called += 1; return { result: { relevant: false } }; }, NOW);
  assert.equal(called, 0);
  it.saveAiBot('dispatcher', { on: true });
  assert.equal(it.aiBotOf('dispatcher_note'), 'dispatcher');
});

test('курьер — по роли из отдела «Логистика»', () => {
  assert.deepEqual(lg.couriers().map((s) => s.name).sort(), ['Test Kolya', 'Test Petya']);
  assert.ok(kolyaId);
  assert.equal(lg.SKIP_RE.test('Спасибо!'), true);
  assert.equal(lg.SKIP_RE.test('ok 👍'), false, '«ok 👍» — смайл после слова, но короткое: отсекается длиной');
});
