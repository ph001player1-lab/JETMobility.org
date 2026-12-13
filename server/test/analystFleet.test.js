// 🔎 Аналитик — карточки «Парка» и Автопроката (решение 13.12): ищет машину в рабочей группе (по госномеру, без номера —
// по модели), в портале и Автопрокате, ставит вопрос владельцу (сам карточки не правит), кнопка делает выбранное,
// решённое уходит в «🔄 Ждём Автопрокат» или из предупреждений. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const an = await import('../src/analyst.js');
const fl = await import('../src/analystFleet.js');
const { analystNotes } = await import('../src/analystOverview.js');
const { factsOf, optionsOf, ruleReason } = await import('../src/analystReason.js');
const { saveVehicle, vehicleByPlate } = await import('../src/fleetStore.js');
const { getFleet, invalidateFleet } = await import('../src/fleet.js');
const { isSold } = await import('../src/sold.js');
const { matchProblems } = await import('../src/dashboard.js');
const { dashboardTranslator } = await import('../src/dashboardTexts.js');
const { _setWsSnapshot, getWsSnapshot } = await import('../src/ws/sync.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const admin = { email: 'admin322@test.dev', name: 'Test Admin', role: 'admin' };
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
let n = 0;
const report = (text, ms = now - 2 * DAY) => {
  const id = `T322_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000032', authorName: 'Test Writer', text, mediaCount: 0 });
  return id;
};
const wsCar = (id, plate, wsModel, segments = []) => ({ id, plate, wsModel, model: '', type: null, status: 'free', freeFrom: null, freeWeek: true, deposit: null, tariffs: [], segments });

// Парк портала
saveVehicle({ plate: '5437', type: 'motorcycle', brand: 'Royal Enfield', model: 'Meteor 350', clientModel: 'Royal Enfield Meteor 350' }, admin.email);
saveVehicle({ plate: '1234', type: 'scooter', brand: 'Honda', model: 'Click 160', clientModel: 'Honda Click 160' }, admin.email);
saveVehicle({ plate: '4444', type: 'scooter', brand: 'Honda', model: 'Scoopy', clientModel: 'Honda Scoopy' }, admin.email);
saveVehicle({ plate: '7777', type: 'car', brand: 'Haval', model: 'H6', clientModel: 'Haval H6' }, admin.email);
saveVehicle({ plate: '8800', type: 'scooter', brand: 'Yamaha', model: 'NMAX', clientModel: 'Yamaha NMAX' }, admin.email);
invalidateFleet();
// Автопрокат: 1243 — опечатка в номере 1234; CB500 X без номера; NMAX 9001 — новая, в аренде впереди; Haval — другое название
const ahead = [{ kind: 'rent', from: iso(now + DAY), to: iso(now + 5 * DAY) }];
_setWsSnapshot({ updatedAt: iso(now), cars: [
  wsCar(101, '1243', 'Honda Click 160 (1243)'),
  wsCar(102, '', 'Honda CB500 X', ahead),
  wsCar(103, '9001', 'YAMAHA NMAX', ahead),
  wsCar(104, '7777', 'Haval Jolion (7777)'),
  wsCar(105, '8800', 'Yamaha NMAX (8800)')
] });
// Рабочая группа: Meteor работает, CB500X упоминают без номера, Haval называют H6
report('Royal Enfield Meteor 350 #5437\nDate: 10.12\nReturn: 20.12\nDay: 10');
report('CB500X ready, client will take it tomorrow');
report('Haval H6 #7777 washed and ready');
report('Haval H6 #7777 returned, all good', now - 5 * DAY);

const hyps = () => db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE kind = 'fleet' ORDER BY id").all().map((h) => ({ ...h, data: JSON.parse(h.data) }));
const byMode = (mode, pred = () => true) => hyps().find((h) => h.data.mode === mode && pred(h.data));
const tx = dashboardTranslator('ru');
const problems = async () => matchProblems(tx, getWsSnapshot(), await getFleet());

test('обход: вопросы по карточкам — только владельцу, ничего не меняет сам', async () => {
  await getFleet();
  const out = await an.scanAnalyst(now);
  assert.ok(out.asked >= 5, `asked ${out.asked}`);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM analyst_actions WHERE rule LIKE 'fleet_%'").get().n, 0, 'сам карточки не правит');

  const meteor = byMode('nows', (d) => d.plate === '5437');
  assert.equal(meteor.data.best, 'keep', 'в группе есть свежий отчёт — работает');
  assert.equal(meteor.confidence, 85);
  assert.ok(meteor.data.msgs.n30 >= 1);

  const click = byMode('nows', (d) => d.plate === '1234');
  assert.equal(click.data.best, 'same:101', 'номер отличается одной цифрой — та же машина');
  assert.ok(click.data.similar[0].typo);
  assert.ok(!byMode('nosheet', (d) => d.wsId === 101), 'пара «та же машина» — один вопрос, не два');

  const scoopy = byMode('nows', (d) => d.plate === '4444');
  assert.equal(scoopy.data.best, 'archive', 'ни сообщений, ни событий, ни аренды — в архив');
  assert.equal(scoopy.confidence, 70);

  const cb = byMode('nosheet', (d) => d.wsId === 102);
  assert.equal(cb.target, 'ws:102', 'без номера — по машине Автопроката');
  assert.equal(cb.data.msgs.by, 'model');
  assert.ok(cb.data.msgs.n30 >= 1, 'нашёл сообщение по модели CB500X');
  assert.equal(cb.data.best, 'wsfix', 'занята в Автопрокате, номера нет — внести номер туда');
  assert.ok(!cb.data.options.includes('add'), 'без госномера карточку не добавить');

  const nmax = byMode('nosheet', (d) => d.wsId === 103);
  assert.equal(nmax.data.best, 'add');
  assert.equal(nmax.data.card.type, 'scooter', 'вид — как у NMAX в «Парке»');
  assert.equal(nmax.data.card.clientModel, 'Yamaha NMAX');

  const haval = byMode('model', (d) => d.plate === '7777');
  assert.equal(haval.data.best, 'portal', 'группа называет модель портала');
  assert.equal(haval.data.said.portal, 2);
  assert.ok(!byMode('model', (d) => d.plate === '8800'), 'одинаковое название — вопроса нет');

  // Повторный обход — без новых вопросов
  const before = hyps().length;
  await an.scanAnalyst(now);
  assert.equal(hyps().length, before);
});

test('«Обзор»: под предупреждением — вопрос Аналитика, у машины без номера — по id Автопроката', async () => {
  const list = analystNotes(await problems(), 'ru', now);
  const nows = list.find((p) => p.type === 'not_in_ws' && p.target.q === '5437');
  assert.equal(nows.an.state, 'waiting');
  assert.match(nows.an.text, /работает — внести в Автопрокат/);
  const noPlate = list.find((p) => p.type === 'not_in_sheet' && p.wsId === 102);
  assert.equal(noPlate.an.state, 'waiting');
  const pair = list.find((p) => p.type === 'not_in_sheet' && p.wsId === 101);
  assert.equal(pair.an.state, 'waiting', 'вторая сторона пары — тот же вопрос');
  assert.match(pair.an.text, /та же машина/);
  const model = list.find((p) => p.type === 'model_diff');
  assert.match(model.an.text, /модель портала верна/);
});

test('вывод по правилам: факты с источником, варианты словами', async () => {
  const h = byMode('nosheet', (d) => d.wsId === 102);
  const facts = await factsOf(h);
  assert.ok(facts.some((f) => f.k === 'card' && f.src === 'ws'));
  assert.ok(facts.some((f) => f.k === 'count' && f.by === 'model'));
  assert.ok(facts.some((f) => f.k === 'msg' && /CB500X/.test(f.text)), 'сообщение, найденное по модели');
  const options = optionsOf(h);
  assert.deepEqual(options.map((o) => o.key), h.data.options);
  const r = ruleReason(h, facts, options);
  assert.equal(r.pick, 'wsfix');
  assert.ok(r.why.length >= 1);
});

test('ответы: делают выбранное, предупреждение уходит в «Ждём Автопрокат» или пропадает', async () => {
  // Meteor работает → блок «Ждём Автопрокат»
  await an.decideHypothesis(byMode('nows', (d) => d.plate === '5437').id, 'keep', admin);
  let list = await problems();
  assert.ok(!list.some((p) => p.type === 'not_in_ws' && p.target.q === '5437'));
  const wait = list.find((p) => p.code === 'ws_wait' && p.plate === '5437');
  assert.ok(wait.quiet, 'не в счётчике ⚠');
  assert.match(wait.detail, /Внесите её в Автопрокат/);

  // Опечатка 1234 / 1243 → одна строка ожидания, оба предупреждения ушли
  await an.decideHypothesis(byMode('nows', (d) => d.plate === '1234').id, 'same:101', admin);
  list = await problems();
  assert.ok(!list.some((p) => p.type === 'not_in_sheet' && p.wsId === 101));
  assert.match(list.find((p) => p.code === 'ws_wait' && p.plate === '1234').detail, /1243/);

  // NMAX 9001 → новая карточка в «Парке»
  await an.decideHypothesis(byMode('nosheet', (d) => d.wsId === 103).id, 'add', admin);
  const v = vehicleByPlate('9001');
  assert.equal(v.type, 'scooter');
  assert.equal(v.clientModel, 'Yamaha NMAX');
  invalidateFleet();
  list = await problems();
  assert.ok(!list.some((p) => p.type === 'not_in_sheet' && p.wsId === 103));

  // CB500 X без номера → внести номер в Автопрокат
  await an.decideHypothesis(byMode('nosheet', (d) => d.wsId === 102).id, 'wsfix', admin);
  list = await problems();
  assert.ok(!list.some((p) => p.type === 'not_in_sheet' && p.wsId === 102));
  assert.ok(list.some((p) => p.code === 'ws_wait' && /без госномера/.test(p.detail)));

  // Haval: верна модель портала → ждём Автопрокат
  await an.decideHypothesis(byMode('model').id, 'portal', admin);
  list = await problems();
  assert.ok(!list.some((p) => p.type === 'model_diff'));
  assert.match(list.find((p) => p.code === 'ws_wait' && p.plate === '7777').detail, /Haval H6/);

  // Scoopy — «по-другому»: ничего не меняется, строка Аналитика — «правите вы»
  await an.decideHypothesis(byMode('nows', (d) => d.plate === '4444').id, 'none', admin);
  assert.equal(isSold('4444'), false);
  const notes = analystNotes(await problems(), 'ru', now);
  const scoopy = notes.find((p) => p.type === 'not_in_ws' && p.target.q === '4444');
  assert.equal(scoopy.an.state, 'needs');
  assert.match(scoopy.an.text, /по-другому/);
  assert.equal(hyps().find((h) => h.data.plate === '4444').state, 'no');
});

test('в архив — по кнопке; решённое не спрашивает снова; неверный ответ — 400', async () => {
  saveVehicle({ plate: '6060', type: 'scooter', brand: 'Honda', model: 'Lead', clientModel: 'Honda Lead' }, admin.email);
  invalidateFleet();
  await getFleet();
  await an.scanAnalyst(now);
  const h = byMode('nows', (d) => d.plate === '6060');
  assert.equal(h.data.best, 'archive');
  await assert.rejects(an.decideHypothesis(h.id, 'add', admin), (e) => e.status === 400);
  await an.decideHypothesis(h.id, 'archive', admin);
  assert.equal(isSold('6060'), true);
  invalidateFleet();
  const list = await problems();
  assert.ok(!list.some((p) => p.target?.q === '6060'), 'архивная машина ушла из предупреждений');
  const count = hyps().length;
  await an.scanAnalyst(now);
  assert.equal(hyps().length, count, 'решённое не спрашивает снова');
  // Без сравнения с Автопрокатом — вопросов нет, открытые уходят
  run("UPDATE analyst_hypotheses SET state = 'open' WHERE id = ?", h.id);
  assert.equal(fl.fleetStillValid(h.data), false, 'карточка в архиве — вопрос не в силе');
});

test('похожие госномера: одна цифра или две соседние переставлены', () => {
  assert.equal(fl.nearPlate('1234', '1243'), true);
  assert.equal(fl.nearPlate('1234', '1235'), true);
  assert.equal(fl.nearPlate('1234', '123'), true);
  assert.equal(fl.nearPlate('1234', '4321'), false);
  assert.equal(fl.nearPlate('1234', '1234'), false);
  assert.equal(fl.nearPlate('', '1234'), false);
});
