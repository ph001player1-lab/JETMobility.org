// 👁 Аналитик проверяет Наблюдателя (решение 13.12): 4 раза в день ИИ сверяет записи Наблюдателя с текстом сообщений
// группы за 60 дней; уверен (90 % и больше) и всё сошлось — исправляет сам с «Отменить», иначе вопрос автору в группу
// (решение 24.12: владельцу не идёт); запись, исправленную человеком, не трогает; точность — в карточке Наблюдателя, у Кадровика и в недельном отчёте. Данные выдуманные, ИИ — подставной.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const an = await import('../src/analyst.js');
const ob = await import('../src/analystObserver.js');
const { factsOf, optionsOf, ruleReason } = await import('../src/analystReason.js');
const { dashboardTranslator } = await import('../src/dashboardTexts.js');
const { teamView } = await import('../src/team.js');
const { formatObserver } = await import('../src/dailyReports.js');

const admin = { email: 'admin323@test.dev', name: 'Test Admin', role: 'admin' };
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
let n = 0;
const msg = (text, ms = now - 3 * HOUR) => {
  const id = `T323_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000033', authorName: 'Test Writer', text, mediaCount: 0 });
  return id;
};
const row = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
const check = (id) => db.raw.prepare('SELECT * FROM analyst_obs_checks WHERE message_id = ?').get(id);

// Сообщения рабочей группы
const okId = msg('Rented Honda Click #1234\nFrom: 12.12\nTo: 15.12');
const day = (k) => new Date(now + 7 * HOUR + k * DAY).toISOString().slice(0, 10);
const dot = (d) => `${d.slice(8)}.${d.slice(5, 7)}`;
const sureId = msg(`Rented Honda Scoopy #4444\nFrom: ${dot(day(0))}\nTo: ${dot(day(7))}\nSorry, till ${dot(day(8))}`);
const doubtId = msg('Accepted Yamaha NMAX #8800, all good');
const unclearId = msg('Honda PCX #5555 ready, call me');
const humanId = msg('Rented Vespa #6666\nFrom: 13.12\nTo: 14.12');
const oldId = msg('Rented Haval H6 #7777\nFrom: 01.12\nTo: 05.12', now - 3 * DAY);
journal.fixMessage(humanId, { kind: 'extension', plate: '6666' }, admin);

// Подставной ИИ: по тексту сообщения — что «прочитал»
const seen = [];
const fakeAi = async (rows) => rows.map((r, i) => {
  seen.push(r.id);
  const id = `M${i + 1}`;
  const base = { id, verdict: 'ok', kind: r.kind, plate: '', plateFrom: '', plateTo: '', from: '', to: '', confidence: 95, why: '' };
  if (r.id === sureId) return { ...base, verdict: 'fix', kind: 'issue', plate: '4444', from: day(0), to: day(8), confidence: 96, why: 'Поправил сам: на день дольше' };
  if (r.id === doubtId) return { ...base, verdict: 'fix', kind: 'issue', plate: '8800', confidence: 60, why: 'Accepted — это возврат? Не уверен' };
  if (r.id === unclearId) return { ...base, verdict: 'unclear', confidence: 30 };
  return base;
});

test('разбор записи: версия ИИ — только отличия; замена — «откуда / куда»', () => {
  const rec = { kind: 'issue', status: 'ok', main: ['1234'], from: null, to: null, model: 'Honda Click', dFrom: '2026-12-12', dTo: '2026-12-15' };
  assert.deepEqual(ob.aiFix(rec, { kind: 'issue', plate: '1234', from: '2026-12-12', to: '2026-12-15' }).diff, []);
  const swap = ob.aiFix(rec, { kind: 'changed', plateFrom: '1234', plateTo: '4321' });
  assert.equal(swap.fix.kind, 'changed');
  assert.equal(swap.fix.from, '1234');
  assert.equal(swap.fix.to, '4321');
  assert.deepEqual(swap.fix.main, []);
  // Пустой госномер ИИ не стирает машину
  assert.deepEqual(ob.aiFix(rec, { kind: 'issue', plate: '' }).fix.main, ['1234']);
});

test('проверка: уверен — исправляет сам, не уверен — спрашивает, человеческое не трогает, старое тоже проверяет', async () => {
  // Задача «Статусы» у роли Аналитика включена по умолчанию, порог 90
  db.setSetting('analyst.dry', '0');
  const out = await ob.checkObserver({ now, propose: an.proposeNow, ask: fakeAi });
  assert.ok(!seen.includes(humanId), 'исправленное человеком ИИ не показывают');
  assert.ok(seen.includes(oldId), 'старше 2 дней тоже проверяет (60 дней)');
  assert.equal(out.fixed, 1);
  assert.equal(out.asked, 1);
  assert.equal(out.unclear, 1);
  assert.ok(out.ok >= 1);

  // Уверен: запись исправлена Аналитиком, в журнале — действие с «Почему так»
  const fixed = row(sureId);
  assert.equal(fixed.edited_by, 'ai:analyst');
  assert.equal(JSON.parse(fixed.data).fields.to, day(8));
  assert.equal(check(sureId).verdict, 'fixed');
  const act = db.raw.prepare("SELECT * FROM analyst_actions WHERE kind = 'obs'").get();
  assert.equal(act.rule, 'obs_fix');
  assert.equal(JSON.parse(act.data).aiWhy, 'Поправил сам: на день дольше');

  // Не уверен: вопрос автору, запись не тронута
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE kind = 'obs'").get();
  assert.ok(h, 'вопрос по записи');
  assert.equal(JSON.parse(h.data).messageId, doubtId);
  assert.equal(row(doubtId).edited_by, null);
  assert.equal(check(doubtId).verdict, 'asked');
  assert.equal(check(unclearId).verdict, 'unclear');
  assert.equal(check(okId).verdict, 'ok');

  // Повторная проверка — те же сообщения не берёт
  seen.length = 0;
  await ob.checkObserver({ now, propose: an.proposeNow, ask: fakeAi });
  assert.ok(!seen.includes(sureId) && !seen.includes(okId));
});

test('«Отменить» возвращает запись Наблюдателя', () => {
  const act = db.raw.prepare("SELECT * FROM analyst_actions WHERE kind = 'obs'").get();
  const before = JSON.parse(act.data).before;
  an.undoAction(act.id, admin);
  const r = row(sureId);
  assert.equal(r.edited_by, before.editedBy);
  assert.equal(r.data, before.data);
  assert.equal(check(sureId).verdict, 'kept');
});

test('вопрос: «Почему так», варианты и ответ «как прочитал ИИ» — запись исправлена от имени ответившего', async () => {
  const h = db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE kind = 'obs'").get();
  const hyp = { ...h, data: JSON.parse(h.data) };
  const options = optionsOf(hyp);
  assert.deepEqual(options.map((o) => o.key), ['fix', 'keep']);
  const facts = await factsOf(hyp);
  assert.ok(facts.some((f) => f.k === 'rec' && f.side === 'ai'));
  assert.ok(facts.some((f) => f.k === 'msg' && f.pinned), 'само сообщение — закреплено');
  const r = ruleReason(hyp, facts, options);
  assert.equal(r.pick, 'fix');
  assert.ok(r.against.length, 'против — запись Наблюдателя');

  // Владельцу такие вопросы не идут — их задают автору в группе (решение 24.12)
  assert.ok(!an.analystProblems(dashboardTranslator('ru')).some((x) => x.hyp === h.id));

  await an.decideHypothesis(h.id, 'fix', admin);
  const fixed = row(doubtId);
  assert.equal(fixed.kind, 'issue');
  assert.equal(fixed.edited_by, admin.email, 'исправил человек — Аналитик эту запись больше не трогает');
  assert.equal(check(doubtId).verdict, 'wrong');
});

test('расписание: 11, 14, 17 и 20 часов по Пхукету, один раз в слот', () => {
  const at = (h, m = 5) => Date.UTC(2026, 11, 14, h - 7, m);
  db.setSetting('analyst.obs_slot', '');
  assert.equal(ob.dueSlot(at(10, 59)), null, 'до 11:00 — рано');
  assert.equal(ob.dueSlot(at(11)), '2026-12-14T11');
  db.setSetting('analyst.obs_slot', '2026-12-14T11');
  assert.equal(ob.dueSlot(at(13)), null, 'слот 11 уже был');
  assert.equal(ob.dueSlot(at(14)), '2026-12-14T14');
  assert.equal(ob.dueSlot(at(23)), '2026-12-14T20');
});

test('точность: в карточке Наблюдателя (теперь у Кадровика) и в недельном отчёте', () => {
  const a = ob.observerAccuracy(iso(now - DAY), iso(now));
  assert.equal(a.wrong, 1, 'ошибка, которую исправил владелец');
  assert.ok(a.ok >= 2, 'верные и «оставить как есть»');
  assert.equal(a.pct, Math.round((a.ok / (a.ok + a.wrong + a.missed)) * 100));

  const view = teamView({ ...admin, roleId: 'admin' });
  const obs = view.ai.find((x) => x.id === 'observer');
  assert.equal(obs.dept, 'hr', 'Наблюдатель — в отделе Кадровика');
  // Сообщения — за 3 часа до «сейчас»: в первые 3 часа после полуночи по Бангкоку это вчера — смотрим неделю
  const sameDay = new Date(now - 3 * HOUR + 7 * HOUR).toISOString().slice(0, 10) === new Date(now + 7 * HOUR).toISOString().slice(0, 10);
  assert.ok((sameDay ? obs.accuracy.today : obs.accuracy.week).checked >= 4);

  // Недельный отчёт: строка Кадровика только когда точность ниже 90 % (10 и больше проверенных)
  const win = { kind: 'week', from: now - 7 * DAY, to: now, now };
  const low = { checked: 20, ok: 15, wrong: 5, asked: 0, unclear: 0, review: 1, pct: 75 };
  assert.ok(ob.accuracyLow(low));
  assert.ok(!ob.accuracyLow({ ...low, ok: 5, wrong: 1, pct: 83 }), 'мало проверенных — рано судить');
  assert.match(formatObserver(win, { observer: low }), /Наблюдатель ошибается/);
  assert.match(formatObserver(win, { observer: low }), /75 %/);
  assert.match(formatObserver(win, { observer: low }), /Обучение/);
  assert.doesNotMatch(formatObserver(win, { observer: low }), /задача/);
  assert.equal(formatObserver(win, { observer: { ...low, ok: 19, wrong: 1, pct: 95 } }), '', 'точность в норме — строки нет');
  assert.equal(formatObserver({ ...win, kind: 'day' }, { observer: low }), '', 'в дневном отчёте — нет');
});

test('«заплатил из своих»: бухгалтеру — один вопрос со статьёй и автором, ИИ и люди не нужны (решение 28.12)', async () => {
  const props = [];
  const asked = [];
  const ownId = msg("-2856\nI paid the agent's commission out of my own funds.", now - 2 * HOUR);
  const enteredId = msg('Paid for petrol 417 thb from my own mony', now - 2 * HOUR);
  const strangerId = msg('The client paid 3111 thb with his own money', now - 2 * HOUR);
  db.raw.prepare("INSERT INTO expenses (date, amount, currency, thb, category, created_at) VALUES (?, 417, 'THB', 417, 'fuel', ?)").run(new Date(now - 2 * HOUR + 7 * HOUR).toISOString().slice(0, 10), iso(now));
  await ob.checkObserver({ now, propose: async (p) => { props.push(p); }, ask: async (rows) => { asked.push(...rows.map((r) => r.id)); return fakeAi(rows); } });
  assert.equal(props.filter((p) => p.kind === 'cash').length, 1, 'внесённый расход и чужие деньги — без вопроса');
  const p = props.find((x) => x.data.messageId === ownId);
  assert.equal(p.rule, 'cash_msg');
  assert.deepEqual([p.data.amount, p.data.currency, p.data.dir, p.data.category, p.data.own, p.data.author], [2856, 'THB', 'out', 'agents', true, 'Test Writer']);
  assert.equal(check(ownId).verdict, 'ok');
  assert.equal(check(enteredId).verdict, 'ok');
  assert.ok(!asked.includes(ownId) && asked.includes(strangerId));
});

test('Кадровик задачу людям не ставит: неверно прочитанные отчёты — списком для «🧠 Обучения»', () => {
  assert.equal(ob.observerWeekTask, undefined);
  const w = ob.observerWeek(now);
  assert.equal(w.total, w.accuracy.wrong + w.accuracy.missed, 'в списке — ровно то, что снизило точность');
  assert.ok(w.list.every((x) => ['wrong', 'missed'].includes(x.what) && x.messageId && x.ts));
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM requests WHERE comment LIKE '%Наблюдатель%'").get().n, 0);
});
