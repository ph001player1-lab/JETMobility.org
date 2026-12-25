// Пробелы между порталом и Автопрокатом (решение владельца 18.12). Данные выдуманные.
// А — край окна Автопроката сдвигается при каждой синхронизации; это не изменение в Автопрокате,
//     и 3 рабочих часа ожидания проверки не начинаются заново.
// Б — аренда в портале без даты возврата, а в Автопрокате срок есть: Аналитик спрашивает «до этой даты?»,
//     «Да» вносит срок исправлением отчёта группы, «Отменить» возвращает как было.
// В — аренда сейчас только в Автопрокате: Аналитик спрашивает «Внести аренду?» и вносит по скриншоту
//     (без отчёта в группу и без денег); «Аренды нет» — «Верно: портал».
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const an = await import('../src/analyst.js');
const wi = await import('../src/wsImport.js');
const { statusRuleProposals, statusOptions, applyStatusOption, undoRentUntil } = await import('../src/analystStatus.js');
const { recordWsSnapshot, sameWsSignature, wsSignature } = await import('../src/journal/wsHistory.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet, getPortalSnapshot } = await import('../src/fleet.js');
const vs = await import('../src/vehicleStatus.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { bangkokDay } = await import('../src/util.js');
const dash = await import('../src/dashboard.js');
const wm = await import('../src/wsMissing.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const admin = { email: 'admin388@test.dev', name: 'Test Admin', role: 'admin' };
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const day = (offset) => bangkokDay(now + offset * DAY);
const at16 = (offset) => `${day(offset)}T09:00:00.000Z`;
const dm = (offset) => { const [, m, d] = day(offset).split('-'); return `${d}.${m}`; };
const fresh = () => { vs.invalidateStatuses(); invalidateFleet(); };
const reset = () => { for (const t of ['analyst_actions', 'analyst_hypotheses', 'analyst_questions']) run(`DELETE FROM ${t}`); };
db.setSetting('analyst.dry', '0');

saveVehicle({ plate: '6301', type: 'scooter', brand: 'Honda', model: 'Click', clientModel: 'Honda Click' }, admin.email);
saveVehicle({ plate: '6401', type: 'scooter', brand: 'Honda', model: 'ADV 350', clientModel: 'Honda ADV 350' }, admin.email);

const WIN_FROM = now - 20 * DAY;
const WIN_TO = now + 180 * DAY;
_setWsSnapshot({
  updatedAt: iso(now), windowFrom: iso(WIN_FROM), windowTo: iso(WIN_TO),
  cars: [
    // Б: аренда с выдачи 3 дня назад до 16:00 через 5 дней
    { id: 'n1', plate: '6301', model: 'Honda Click', status: 'rent', segments: [{ kind: 'rent', from: iso(now - 3 * DAY), to: at16(5) }] },
    // В: аренда началась раньше окна Автопроката (начало у края окна), возврат через 30 дней
    { id: 'n2', plate: '6401', model: 'Honda ADV 350', status: 'rent', segments: [{ kind: 'rent', from: iso(WIN_FROM), to: at16(30) }] }
  ]
});
fresh();
const carOf = async (plate) => (await getPortalSnapshot()).cars.find((c) => c.plate === plate);
const props = async () => {
  const out = [];
  const hyps = [];
  statusRuleProposals(await getPortalSnapshot(), Date.now(), out, hyps, new Set());
  return { out, hyps };
};

/* --------------------------------------------------------------------- А */

test('А: край окна Автопроката сдвинулся — время изменения и история не меняются; продление — изменение', () => {
  const t0 = Date.parse('2026-06-01T03:00:00.000Z');
  const END = '2026-06-30T09:00:00.000Z';
  const snap = (t, end) => ({ windowFrom: iso(t - 20 * DAY), windowTo: iso(t + 180 * DAY),
    cars: [{ id: 'a1', plate: '6267', status: 'service', segments: [{ kind: 'service', from: iso(t - 20 * DAY), to: end }] }] });
  const st = () => db.raw.prepare("SELECT * FROM ws_car_state WHERE car_id = 'a1'").get();
  const hist = () => db.raw.prepare("SELECT COUNT(*) AS n FROM ws_history WHERE car_id = 'a1'").get().n;

  recordWsSnapshot(snap(t0, END), t0);
  const first = st().updated_at;
  assert.equal(hist(), 1);
  assert.match(st().signature, /^service\|open\|/, 'начало у края окна — «open»');
  // Синхронизация через 10 минут и через сутки: начало периода — снова край окна
  recordWsSnapshot(snap(t0 + 10 * 60e3, END), t0 + 10 * 60e3);
  recordWsSnapshot(snap(t0 + DAY, END), t0 + DAY);
  assert.equal(st().updated_at, first, 'время изменения то же');
  assert.equal(hist(), 1, 'новой строки истории нет');
  // В Автопрокате продлили сервис — это изменение
  recordWsSnapshot(snap(t0 + DAY + 60e3, '2026-07-15T09:00:00.000Z'), t0 + DAY + 60e3);
  assert.notEqual(st().updated_at, first);
  assert.equal(hist(), 2);
});

test('А: подписи старого вида сравниваются с новыми', () => {
  const t = Date.parse('2026-06-10T03:00:00.000Z');
  const winFrom = t - 20 * DAY;
  const winTo = t + 180 * DAY;
  const end = '2026-06-30T09:00:00.000Z';
  // Старая подпись: начало, обрезанное прошлым окном (раньше нынешнего края)
  const old = `service|${iso(winFrom - DAY)}|${end}`;
  const next = wsSignature('service', { from: iso(winFrom), to: end }, winFrom, winTo);
  assert.equal(next, `service|open|${end}`);
  assert.equal(sameWsSignature(old, next, winFrom, winTo), true);
  // Другое окончание — изменение
  assert.equal(sameWsSignature(old, `service|open|2026-07-01T09:00:00.000Z`, winFrom, winTo), false);
  // Другой статус — изменение
  assert.equal(sameWsSignature(old, `rent|open|${end}`, winFrom, winTo), false);
  // Конец дальше окна: подпись «open» и сравнение с концом у края прошлого окна
  const far = wsSignature('rent', { from: '2026-06-01T09:00:00.000Z', to: iso(winTo) }, winFrom, winTo);
  assert.equal(far, 'rent|2026-06-01T09:00:00.000Z|open');
  assert.equal(sameWsSignature(`rent|2026-06-01T09:00:00.000Z|${iso(winTo - HOUR)}`, far, winFrom, winTo), true);
});

/* --------------------------------------------------------------------- Б */

test('Б: аренда без даты возврата — вопрос «до даты Автопроката?», «Да» вносит срок, «Отменить» возвращает', async () => {
  reset();
  journal.storeMessage({ id: 'T388_1', source: 'live', ts: iso(now - 3 * DAY), author: '66800000088', authorName: 'Test Writer',
    text: `Rented\nHonda Click #6301\nFrom: ${dm(-3)}`, mediaCount: 0 });
  fresh();
  let car = await carOf('6301');
  assert.equal(car.portalStatus, 'rent');
  assert.equal(car.until || null, null, 'в портале срока нет');
  assert.ok(car.noDate, 'срок есть только в Автопрокате');
  assert.equal(car.noDate.wsUntil, day(5));
  assert.equal(car.noDate.open, false);
  assert.equal(car.noDate.src, 'group');

  const { hyps } = await props();
  const h = hyps.find((x) => x.rule === 'rent_nodate' && x.data.plate === '6301');
  assert.ok(h, 'гипотеза есть');
  assert.equal(h.data.wsUntil, day(5));
  const opts = statusOptions(h.data, car);
  assert.deepEqual(opts.map((o) => o.act), ['rent_until', 'card']);

  const done = applyStatusOption(opts[0], { car, d: h.data, by: admin });
  assert.ok(done?.fixRef);
  assert.equal(vs.getStatusFix(done.fixRef).date_to, day(5));
  fresh();
  car = await carOf('6301');
  assert.equal(car.until, day(5), 'срок внесён');
  assert.equal(car.noDate, null, 'вопрос снят');

  undoRentUntil({ ...h.data, ...done });
  fresh();
  car = await carOf('6301');
  assert.equal(vs.getStatusFix(done.fixRef), null);
  assert.equal(car.noDate?.wsUntil, day(5), 'снова без срока');
});

/* --------------------------------------------------------------------- В */

test('В: аренда только в Автопрокате — вопрос «Внести аренду?»; «Аренды нет» — «Верно: портал», снимается', async () => {
  reset();
  let car = await carOf('6401');
  assert.equal(car.needsCheck, true, 'без проверки — сначала обычная «нужна проверка»');
  vs.addCheck(car, 'ws', admin, 'Верно: Автопрокат');
  fresh();
  car = await carOf('6401');
  assert.equal(car.needsCheck, false);
  assert.ok(car.wsRent, 'аренда только в Автопрокате');
  assert.equal(car.wsRent.fromOpen, true, 'начало раньше окна');
  assert.equal(car.wsRent.to, day(30));
  assert.equal(car.wsRent.sig, 'wsrent:6401:open');
  // «Обзор»: начало раньше окна — «аренда началась раньше …», без кривого «аренда раньше … – …»
  dash.resetProblemsCache();
  const w = (await dash.problemsCached('ru')).find((x) => x.code === 'ws_rent_only' && x.plate === '6401');
  assert.ok(w, 'предупреждение в «Обзоре»');
  assert.match(w.detail, /аренда началась раньше \d\d\.\d\d и идёт до \d\d\.\d\d, в портале её нет/);

  const { hyps } = await props();
  const h = hyps.find((x) => x.rule === 'ws_only_rent');
  assert.ok(h);
  assert.equal(h.key, 'wsrent:6401:open');
  const opts = statusOptions(h.data, car);
  assert.deepEqual(opts.map((o) => [o.key, o.act]), [['rent', 'shot'], ['none', 'no_rent']]);
  assert.equal(opts[0].from, null, 'дня выдачи не видно');
  assert.equal(opts[0].to, day(30));

  const done = applyStatusOption(opts[1], { car, d: h.data, by: admin });
  assert.ok(done?.checkId);
  fresh();
  car = await carOf('6401');
  assert.equal(car.wsRent, null, '«Аренды нет» — вопрос снят');
  assert.ok(wm.unmarkWsMistake(done.wsMistake), '«Вернуть» снимает и отметку, и проверку');
  fresh();
  car = await carOf('6401');
  assert.ok(car.wsRent, 'отменили — снова спрашивает');
});

const SHOT_RENT = {
  screen: 'booking', clientName: 'Test Renter', clientPhone: '+7 900 000 00 88', clientEmail: '', start: day(-40), startTime: '14:00', end: day(30), endTime: '16:00',
  days: 70, model: 'HONDA ADV 350', plate: '6401', tariff: '28+', perDay: 400, rent: 28000, total: 28000, deposit: 5000, depositCurrency: 'THB',
  extras: [], issuePlace: '', returnPlace: '', prepaid: 0, payments: [], note: '', unsure: []
};
let fileN = 0;
function addShot(sig = null) {
  fs.mkdirSync(wi.DIR, { recursive: true });
  const file = `g-${++fileN}.jpg`;
  fs.writeFileSync(path.join(wi.DIR, file), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
  return Number(run("INSERT INTO ws_import_shots (file, state, by_email, by_name, sig, at) VALUES (?, 'reading', ?, ?, ?, ?)", file, admin.email, admin.name, sig, iso(Date.now())).lastInsertRowid);
}
const reader = (data) => async () => ({ data, usd: 0 });

test('В: перенос аренды по скриншоту — событие аренды без группы и без денег, проверка снята; «Отменить» возвращает', async () => {
  reset();
  const rows = await wi.wsOnlyList();
  const row = rows.find((r) => r.plate === '6401');
  assert.ok(row, 'аренда в списке переноса');
  assert.equal(row.kind, 'rent');
  assert.equal(row.fromOpen, true);
  assert.ok(wi.matchRow(rows, SHOT_RENT), 'выдача раньше окна — совпадает');
  assert.equal(wi.matchRow(rows, { ...SHOT_RENT, start: day(1) }), null, 'выдача позже начала окна — нет');
  assert.equal(wi.matchRow(rows, { ...SHOT_RENT, end: day(31) }), null, 'другой возврат — нет');

  const { outboxSize } = await import('../src/waOutbox.js');
  const outBefore = outboxSize();
  const moneyBefore = db.raw.prepare('SELECT COUNT(*) AS n FROM cash_moves').get().n;
  const imp = await wi.readShot(addShot(row.sig), reader(SHOT_RENT));
  assert.equal(imp.state, 'done', imp.why);
  const d = JSON.parse(imp.data);
  assert.equal(d.kind, 'rent');
  assert.ok(d.eventId);
  const ev = vs.getEvent(d.eventId);
  assert.equal(ev.kind, 'rent');
  assert.equal(ev.date_to, day(30));
  assert.equal(ev.at, iso(wi.rentStartMs(day(-40), '14:00')), 'аренда с часа выдачи');
  assert.equal(outboxSize(), outBefore, 'в группу не пишем');
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM cash_moves').get().n, moneyBefore, 'денег не добавляем');
  assert.equal(vs.lastCheckOf('6401')?.choice !== 'ws', true, '«Верно: Автопрокат» больше не нужна');
  fresh();
  let car = await carOf('6401');
  assert.equal(car.portalStatus, 'rent');
  assert.equal(car.wsRent, null);
  assert.equal(car.until, day(30));
  assert.equal((await wi.wsOnlyList()).some((r) => r.plate === '6401'), false, 'из списка переноса ушла');

  // В «Сделал сам» — с текстом про аренду; «Отменить» снимает аренду и возвращает проверку
  const a = db.raw.prepare("SELECT * FROM analyst_actions WHERE kind = 'wsimport'").get();
  assert.ok(a);
  assert.equal(JSON.parse(a.data).kind, 'rent');
  await an.undoAction(a.id, admin);
  assert.ok(vs.getEvent(d.eventId).undone_at, 'аренда снята');
  assert.equal(vs.lastCheckOf('6401')?.choice, 'ws', 'проверка вернулась');
  fresh();
  car = await carOf('6401');
  assert.ok(car.wsRent, 'снова только в Автопрокате');
});

test('В: аренда по скриншоту уже кончилась или ещё не началась — не вносим, «Проверить»', async () => {
  reset();
  const rows = await wi.wsOnlyList();
  const row = rows.find((r) => r.plate === '6401');
  // Возврат в прошлом: такая аренда со скриншота не сходится с текущей — «Проверить»
  const over = await wi.readShot(addShot(row.sig), reader({ ...SHOT_RENT, end: day(-2) }));
  assert.notEqual(over.state, 'done');
  fresh();
  const car = await carOf('6401');
  assert.equal(car.portalStatus === 'rent' && !car.wsRent, false, 'аренда не внесена');
});
