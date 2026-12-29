// 📉 Ошибки и обучение (решение владельца 25.12): журнал ошибок, словарь, ночная проверка, самопроверка новой версии.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/analyst.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const journal = await import('../src/journal/journal.js');
const { parseMessage, parsePlain } = await import('../src/journal/parse.js');
const { recordOf } = await import('../src/reportRecord.js');
const lib = await import('../src/reportLibrary.js');
const { collectErrors, byWeek, byType, lastErrors, logLost } = await import('../src/errorLog.js');
const { rebuildDictionary, dictionaryRules, switchRule, mayWork } = await import('../src/dictionary.js');
const { findOddities, runSanity, openOddities } = await import('../src/sanityCheck.js');
const { lostLevel, statesLevel, serverFiles, selfCheck, OK, WARN, BLOCK } = await import('../src/selfcheck.js');
const { learningRoute, learningRuleRoute } = await import('../src/learning.js');

const HOUR = 3600000;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const admin = { email: 'boss@test.dev', name: 'Test Boss', role: 'admin' };

for (const [plate, brand, model] of [['1111', 'Test', 'Bike One'], ['2222', 'Test', 'Bike Two'], ['3333', 'Test', 'Car Three']]) {
  saveVehicle({ plate, type: 'scooter', brand, model, clientModel: `${brand} ${model}` }, admin.email);
}

let seq = 0;
/** Отчёт группы. ok — запись проверена; right — исправленные человеком поля */
function report(text, { ago = 5 * DAY, right = null, checked = true } = {}) {
  seq += 1;
  const id = `L${seq}`;
  journal.storeMessage({ id, source: 'live', ts: iso(now - ago + seq * 1000), author: '66800000033', authorName: 'Test Writer', text, mediaCount: 0 });
  if (right) {
    const row = db.raw.prepare('SELECT data FROM wa_messages WHERE id = ?').get(id);
    const data = JSON.parse(row.data);
    data.fields = { ...data.fields, ...right };
    run('UPDATE wa_messages SET data = ?, edited_by = ?, edited_at = ? WHERE id = ?', JSON.stringify(data), admin.email, iso(now), id);
  } else if (checked) run("INSERT INTO analyst_obs_checks (message_id, ts, at, verdict) VALUES (?, ?, ?, 'ok')", id, iso(now - ago), iso(now));
  return id;
}
const day = (k) => iso(now + 7 * HOUR + k * DAY).slice(0, 10);
const dot = (k) => `${day(k).slice(8)}.${day(k).slice(5, 7)}.${day(k).slice(2, 4)}`;
const fakeRes = () => {
  const r = { status: 0, body: null };
  r.writeHead = (s) => { r.status = s; };
  r.end = (b) => { r.body = JSON.parse(b); };
  return r;
};
const post = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { 'content-type': 'application/json' }, method: 'POST' });

// Выдача с пробегом, который подписали непонятным коду словом
// Каждый раз свой срок: два одинаковых отчёта портал считает повтором и второй не учитывает
let term = 0;
const odd = (plate, km) => { term += 1; return `Rented\nTest Bike #${plate}\nFrom: ${dot(-5)}\nTo: ${dot(term)}\nRent: ${term},000 thb\nDistance on clock: ${km}`; };
const wrote = (km) => ({ mileage: [{ km, plate: null }] });

test('журнал ошибок: каждая правка один раз, было → стало, на 100 отчётов', () => {
  const id = report(odd('1111', 12001), { right: wrote(12001) });
  for (const plate of ['1111', '2222', '3333']) report(`Accepted\nTest Bike #${plate}\nFuel: 100%\nMileage: 12100`, { ago: 4 * DAY });
  const first = collectErrors();
  assert.equal(first.fresh, 1);
  assert.equal(collectErrors().fresh, 0, 'повторный проход ничего не добавляет');
  const [e] = lastErrors(5);
  assert.deepEqual([e.area, e.type, e.messageId, e.was, e.now, e.cured, e.source], ['report', 'km', id, null, '12001', false, 'human']);
  const weeks = byWeek();
  assert.equal(weeks.reduce((s, w) => s + w.reports, 0), 4);
  assert.equal(weeks.reduce((s, w) => s + w.wrong, 0), 1);
});

test('журнал ошибок: отменённое решение и «нет» на догадку — ошибки Аналитика', () => {
  const at = iso(now - DAY);
  run("INSERT INTO analyst_actions (key, at, rule, kind, target, data, confidence, state, undone_at, undone_by) VALUES ('t:km', ?, 'photo_km', 'field', 'x', '{\"plate\":\"1111\"}', 95, 'undone', ?, 'Test Boss')", at, at);
  run("INSERT INTO analyst_hypotheses (at, key, rule, kind, data, confidence, state, decided_at) VALUES (?, 't:1', 'pay_amount', 'pay', '{\"plate\":\"2222\"}', 60, 'no', ?)", at, at);
  collectErrors();
  const types = byType().map((x) => `${x.area}:${x.type}:${x.n}`);
  assert.ok(types.includes('analyst:photo_km:1') && types.includes('guess:pay_amount:1'), types.join(', '));
  // Решение вернули — это больше не ошибка
  run("UPDATE analyst_actions SET state = 'applied', undone_at = NULL, undone_by = NULL WHERE rule = 'photo_km'");
  collectErrors();
  assert.equal(byType().some((x) => x.type === 'photo_km'), false);
});

test('словарь: три проверенных отчёта — правило включилось, дальше читает код без ИИ', () => {
  assert.equal(mayWork(2, 0), false);
  assert.equal(mayWork(3, 0), true);
  assert.equal(mayWork(9, 1), true);
  assert.equal(mayWork(5, 1), false);
  report(odd('2222', 22002), { right: wrote(22002) });
  assert.equal(rebuildDictionary().on.filter((r) => r.field === 'km').length, 0, 'двух отчётов мало');
  report(odd('3333', 33003), { right: wrote(33003) });
  assert.ok(rebuildDictionary().on.some((r) => r.field === 'km'));
  const fresh = odd('1111', 14444);
  assert.equal(recordOf({ kind: 'issue', status: 'ok', data: JSON.stringify(parsePlain(fresh, new Date(now))) }).km, null, 'сам код этого не читает');
  const p = parseMessage(fresh, new Date(now));
  assert.equal(p.fields.mileage[0].km, 14444);
  assert.equal(p.fields.learned.length > 0, true);
  // Прочитанное кодом словарь не меняет
  assert.equal(parseMessage(`${fresh}\nMileage: 15555`, new Date(now)).fields.mileage[0].km, 15555);
  // В журнале эти ошибки теперь вылечены
  collectErrors();
  assert.equal(byType().find((x) => x.area === 'report' && x.type === 'km').cured, 3);
});

test('словарь: человек выключил — не включается само; вернул — снова работает', async () => {
  const rules = () => dictionaryRules().filter((r) => r.field === 'km');
  for (const r of rules()) switchRule(r.id, false, admin);
  assert.equal(parseMessage(odd('1111', 14444), new Date(now)).fields.mileage?.length || 0, 0);
  rebuildDictionary();
  assert.deepEqual([...new Set(rules().map((r) => `${r.state}:${r.offBy}`))], ['off:Test Boss']);
  for (const r of rules()) {
    const res = fakeRes();
    await learningRuleRoute(admin, post({ id: r.id, on: true }), res);
    assert.equal(res.body.ok, true);
  }
  assert.equal(parseMessage(odd('1111', 14444), new Date(now)).fields.mileage[0].km, 14444);
});

test('словарь: правило начало ошибаться — выключилось само', () => {
  // Та же подпись, а верный пробег другой: подпись больше ничего не доказывает
  report(odd('1111', 16000), { right: wrote(26000) });
  report(odd('2222', 17000), { right: wrote(27000) });
  const out = rebuildDictionary();
  assert.ok(out.off.some((r) => r.field === 'km'));
  assert.equal(parseMessage(odd('3333', 14444), new Date(now)).fields.mileage?.length || 0, 0);
});

test('библиотека: новая версия разучилась читать — видно, какой отчёт и какое поле', () => {
  const rows = lib.trustedRows();
  const good = lib.runLibrary(rows);
  assert.ok(good.good > 0 && good.good <= good.total);
  const id = rows.find((r) => !good.bad[r.id]).id;
  const prev = { ...good, at: iso(now + DAY) };
  const lost = lib.regressions(prev, { ...good, bad: { ...good.bad, [id]: ['km'] } }, rows);
  assert.deepEqual(lost.map((x) => [x.id, x.fields]), [[id, ['km']]]);
  assert.equal(lib.regressions(prev, good, rows).length, 0);
  // Отчёт исправили уже после прогона: изменился ответ, а не код
  assert.equal(lib.regressions({ ...good, at: iso(now - 30 * DAY) }, { ...good, bad: { [id]: ['km'] } }, rows).length, 0);
  logLost(lost, 'test');
  collectErrors();
  assert.equal(byType().find((x) => x.type === 'library').n, 1);
});

test('библиотека: новая сумма, которая есть в самом отчёте, — улучшение; чужая строка — ошибка (решение 27.12)', () => {
  const text = `Rented\nTest Bike #1111\nFrom: ${dot(-5)}\nTo: ${dot(8)}\nRenr: 14,170 thb\nDelivery: 800 thb\nTotal: 304 usd`;
  const money = [{ key: 'other', label: 'renr', amounts: [{ amount: 14170, currency: 'THB' }] }, { key: 'delivery', label: 'delivery', amounts: [{ amount: 800, currency: 'THB' }] }];
  const id = report(text, { right: { money } });
  const set = (list, by = null) => {
    const d = JSON.parse(db.raw.prepare('SELECT data FROM wa_messages WHERE id = ?').get(id).data);
    d.fields.money = list;
    run('UPDATE wa_messages SET data = ?, edited_by = ? WHERE id = ?', JSON.stringify(d), by, id);
    return db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
  };
  const sum = (amount, currency = 'THB') => ({ rent: { amount, currency } });
  // Строку «Renr» старая версия не поняла — новая прочла верно
  assert.equal(lib.betterSum(set(money), 'rent', sum(14170)), true);
  // Такой суммы в отчёте нет, валюта другая, сумма уже стояла под другим названием, запись исправлял человек — это ошибка
  assert.equal(lib.betterSum(set(money), 'rent', sum(15170)), false);
  assert.equal(lib.betterSum(set([{ key: 'total', label: 'total', amounts: [{ amount: 14170, currency: 'THB' }] }]), 'rent', sum(14170)), false);
  assert.equal(lib.betterSum(set(money, admin.email), 'rent', sum(14170)), false);
  assert.equal(lib.betterSum(set(money), 'rent', { rent: null }), false);
  run('DELETE FROM wa_messages WHERE id = ?', id);
});

test('статусы версий сравниваем только по порталу и группе: Автопрокат отличий не даёт', async () => {
  const { statesChanged } = await import('../src/learning.js');
  const { portalOnlySnapshot } = await import('../src/fleet.js');
  const { _setWsSnapshot } = await import('../src/ws/sync.js');
  const snap = await portalOnlySnapshot();
  const states = Object.fromEntries(snap.cars.map((c) => [c.plate, c.status]));
  // Прежняя версия записала статусы вместе с Автопрокатом — сравнивать не с чем
  db.setSetting('learning.states', JSON.stringify({ states: { ...states, 1111: 'service' } }));
  assert.equal(statesChanged(snap), null);
  db.setSetting('learning.states', JSON.stringify({ portalOnly: true, states }));
  _setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - DAY), windowTo: iso(now + 30 * DAY),
    cars: [{ id: 'w1', plate: '1111', model: 'Test', status: 'service', segments: [{ kind: 'service', from: iso(now - DAY), to: iso(now + DAY) }] }] });
  assert.deepEqual(statesChanged(await portalOnlySnapshot()).changed, []);
  _setWsSnapshot(null);
  db.setSetting('learning.states', JSON.stringify({ portalOnly: true, states: { ...states, 1111: 'service' } }));
  assert.equal(statesChanged(snap).changed.length, 1);
});

test('ночная проверка: чего не бывает — в списке; исправили — ушло само', () => {
  const bad = report(`Booking\nTest Bike #1111\nFrom: ${dot(10)}\nTo: ${dot(5)}\nRent: 3,000 thb`, { ago: DAY });
  report(`Booking\nTest Bike #2222\nFrom: ${dot(10)}\nTo: ${dot(14)}\n10 days\nRent: 3,000 thb`, { ago: DAY });
  report(`Booking\nTest Bike #2222\nFrom: ${dot(20)}\nTo: ${dot(23)}\nRent: 3,000 thb\nDelivery: 500 thb\nTotal: 4,900 thb`, { ago: DAY });
  report('Accepted\nTest Bike #1119\nMileage: 5000', { ago: DAY });
  // Обычная бронь, где всё сходится, — не находка
  const fine = report(`Booking\nTest Car #3333\nFrom: ${dot(10)}\nTo: ${dot(13)}\n4 days\nRent: 3,000 thb\nDelivery: 500 thb\nTotal: 3,500 thb`, { ago: DAY });
  const list = findOddities(now);
  const types = list.map((x) => x.type);
  for (const t of ['dates', 'days', 'total', 'unknown']) assert.ok(types.includes(t), `${t}: ${types.join(', ')}`);
  assert.equal(list.some((x) => x.messageId === fine), false);
  const a = runSanity(now);
  assert.equal(a.open, a.fresh);
  assert.equal(runSanity(now).fresh, 0);
  run("UPDATE wa_messages SET status = 'ignored' WHERE id = ?", bad);
  assert.equal(runSanity(now).closed > 0, true);
  assert.equal(openOddities().some((x) => x.messageId === bad), false);
});

test('цена за день: лишний и пропущенный ноль — в списке, сезон и одна дорогая аренда — нет', () => {
  const rent = (from, days, sum) => report(`Rented\nTest Bike Two #2222\nFrom: ${dot(from)}\nTo: ${dot(from + days)}\n${days} days\nRent: ${sum} thb`, { ago: DAY });
  rent(100, 10, '9,800');
  rent(120, 5, '6,000');
  rent(140, 20, '16,000');
  const season = rent(170, 4, '12,000');
  const extra = rent(200, 10, '98,000');
  const lost = rent(230, 10, '980');
  const list = findOddities(now).filter((x) => x.type === 'price_day');
  assert.deepEqual(list.map((x) => x.messageId).sort(), [extra, lost].sort());
  assert.equal(list.find((x) => x.messageId === extra).vars.per, 9800);
  assert.equal(list.some((x) => x.messageId === season), false);
});

test('самопроверка: единицы — замечание, десятки — стоп', () => {
  assert.deepEqual([lostLevel(0, 383), lostLevel(3, 383), lostLevel(149, 383)], [OK, WARN, BLOCK]);
  assert.deepEqual([statesLevel(4, 100), statesLevel(20, 100), statesLevel(60, 100)], [OK, WARN, BLOCK]);
});

test('самопроверка не загружает отдельные команды: они меняют базу', () => {
  const files = serverFiles();
  assert.ok(files.length > 100);
  assert.deepEqual(files.filter((f) => /[\\/]tools[\\/]/.test(f)), []);
});

test('самопроверка этой версии на базе теста проходит, база не меняется', async () => {
  const before = db.raw.prepare('SELECT COUNT(*) n FROM error_log').get().n;
  const r = await selfCheck({ dataDir: process.env.DATA_DIR });
  assert.ok([OK, WARN].includes(r.code), r.lines.join('\n'));
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM error_log').get().n, before);
});

test('вкладка: владелец и админ видят всё, остальным закрыто', async () => {
  const misread = report(odd('2222', 7), { ago: DAY, checked: false });
  run("INSERT INTO analyst_obs_checks (message_id, ts, at, verdict, rec_status) VALUES (?, ?, ?, 'fixed', 'ok')", misread, iso(now - DAY), iso(now));
  for (const role of ['owner', 'admin']) {
    const res = fakeRes();
    learningRoute({ role, email: `${role}@test.dev` }, {}, res);
    assert.equal(res.status, 200);
    for (const k of ['weeks', 'types', 'last', 'rules', 'odd']) assert.ok(Array.isArray(res.body[k]), k);
    assert.ok(res.body.last.some((e) => e.text), 'с текстом отчёта');
    // Неверно прочитанные за неделю — здесь, а не задачей людям (решение 28.12)
    const w = res.body.week;
    assert.equal(w.total, w.accuracy.wrong + w.accuracy.missed);
    assert.ok(w.list.some((e) => e.messageId === misread && e.what === 'wrong' && e.text.includes('Rented')), 'с текстом отчёта');
  }
  for (const role of ['manager', 'finance', 'agent', 'guest', 'mechanic']) {
    assert.throws(() => learningRoute({ role, email: 'x@test.dev' }, {}, fakeRes()), (e) => e.status === 403);
    await assert.rejects(learningRuleRoute({ role, email: 'x@test.dev' }, post({ id: 1, on: false }), fakeRes()), (e) => e.status === 403);
  }
  await assert.rejects(learningRuleRoute(admin, post({ id: 99999, on: false }), fakeRes()), (e) => e.status === 404);
});
