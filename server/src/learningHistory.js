/**
 * ============================================================================
 * 🧠 Чему система научилась: было → стало (решение владельца 26.12)
 * ============================================================================
 *  - каждая новая версия после выкатки читает библиотеку проверенных отчётов (reportLibrary.js); итог остаётся в таблице
 *    learning_runs: сколько отчётов прочла с ошибкой, по каким темам и сколько ошибалась на них же прошлая версия;
 *  - журнал изменений (changes.js) получает итог: помогло, стало хуже, разобрать, пока не пригодилось;
 *  - словарь и выкатки, о которых в журнале нет строки, попадают в ленту сами.
 * «Помогло» пишем только там, где сравнение честное: одни и те же отчёты, разный код. Неуверенность в батах зависит и от ответов
 * людей, поэтому там — «стало меньше».
 * Прошлое до 26.12 восстановлено на копии базы (PAST_RUNS, миграция 89).
 * ============================================================================
 */
import * as db from './db.js';
import { bangkokDay, addDaysIso, nowIso } from './util.js';
import { CHANGES } from './changes.js';
import { dictionaryRules } from './dictionary.js';

const SEEN = 'learning.changes';
const HISTORY_DAYS = 90;
const EVENING = 18;
const parse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };

let Q = null;
const q = () => Q || (Q = {
  last: db.raw.prepare('SELECT * FROM learning_runs ORDER BY id DESC LIMIT 1'),
  all: db.raw.prepare('SELECT * FROM learning_runs ORDER BY id'),
  add: db.raw.prepare('INSERT INTO learning_runs (version, at, last_at, total, bad, topics, typo, was, now, compared) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  set: db.raw.prepare('UPDATE learning_runs SET last_at = ?, total = ?, bad = ?, topics = ?, typo = ? WHERE id = ?'),
  days: db.raw.prepare('SELECT day, thb FROM data_uncertainty WHERE day >= ? ORDER BY day'),
  dayBefore: db.raw.prepare('SELECT day, thb FROM data_uncertainty WHERE day < ? ORDER BY day DESC LIMIT 1'),
  dayOf: db.raw.prepare('SELECT day, thb FROM data_uncertainty WHERE day = ?'),
  dialogs: db.raw.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(bot_error IS NOT NULL AND bot_error != ''), 0) AS bad FROM dialog_verdicts WHERE upto >= ? AND upto < ? AND outcome != 'other'"),
  acts: db.raw.prepare("SELECT rule, SUM(state = 'applied') AS done, SUM(state = 'undone') AS undone FROM analyst_actions WHERE at >= ? AND state IN ('applied', 'undone') GROUP BY rule")
});

/* ------------------------------------------------------------ Итог версии */

/**
 * После прогона библиотеки. Новая версия — новая строка (вернулись на прежнюю — тоже), та же — обновляем цифры: отчётов
 * прибавляется каждый день. pair — { was, now, compared }: ошибки прошлой и этой версии на одних и тех же отчётах
 */
export function noteRun(version, run, pair, at = nowIso()) {
  const last = q().last.get();
  const bad = run.total - run.good;
  if (last && last.version === version) q().set.run(at, run.total, bad, JSON.stringify(run.topics), run.typo, last.id);
  else q().add.run(version, at, at, run.total, bad, JSON.stringify(run.topics), run.typo, pair?.was ?? null, pair?.now ?? null, pair?.compared ?? null);
  // Строки журнала без своей версии появились вместе с этой
  const seen = parse(db.getSetting(SEEN) || '{}', {});
  const fresh = CHANGES.filter((c) => !c.at && !seen[c.key]);
  if (!fresh.length) return;
  for (const c of fresh) seen[c.key] = { version, at };
  db.setSetting(SEEN, JSON.stringify(seen));
}

const runView = (r) => ({ version: r.version, at: r.at, total: r.total, bad: r.bad, topics: parse(r.topics, {}), typo: r.typo, was: r.was, now: r.now, compared: r.compared });

/* ------------------------------------------------------------ Итог изменения */

const compare = (was, now, words) => (now < was ? words[0] : now > was ? words[1] : 'same');

function libraryResult(c, runs) {
  const r = runs.find((x) => x.version === c.version);
  if (!r || r.was == null) return { verdict: 'soon' };
  const verdict = c.look && r.now > r.was ? 'look' : compare(r.was, r.now, ['helped', 'worse']);
  return { was: r.was, now: r.now, compared: r.compared, verdict, point: { chart: 'library', version: r.version } };
}

/** Вечернюю выкатку видно только на следующий день: цифра дня — последняя за сутки, но пересчёт к ночи уже прошёл */
function dayOfChange(at) {
  const ms = Date.parse(at);
  const day = bangkokDay(ms);
  return new Date(ms + 7 * 3600000).getUTCHours() >= EVENING ? addDaysIso(day, 1) : day;
}
function uncertaintyResult(c) {
  const day = dayOfChange(c.at);
  const was = q().dayBefore.get(day);
  const now = q().dayOf.get(day);
  if (!was || !now) return { verdict: 'soon' };
  return { was: was.thb, now: now.thb, verdict: compare(was.thb, now.thb, ['less', 'more']), point: { chart: 'uncertainty', day } };
}

/** Решения Аналитика: отменили каждое четвёртое или чаще — правило ошибается; меньше трёх — судить рано */
export function actionsVerdict(done, undone) {
  const all = done + undone;
  if (!all) return 'idle';
  if (undone >= 2 && undone / all >= 0.25) return 'worse';
  if (all < 3) return 'soon';
  return undone / all <= 0.1 ? 'helped' : 'look';
}
function actionsResult(c) {
  let done = 0;
  let undone = 0;
  for (const r of q().acts.all(c.at)) if (c.rules.includes(r.rule)) { done += r.done; undone += r.undone; }
  return { done, undone, verdict: actionsVerdict(done, undone) };
}

/** Диалоги клиентского бота с ошибкой на 100: три недели до изменения и всё, что после (метки ИИ-Продажника) */
const BOT_BEFORE_MS = 21 * 86400000;
const BOT_ENOUGH = 15;   // меньше диалогов — доля ничего не говорит
function botResult(c) {
  const share = (from, to) => {
    const r = q().dialogs.get(from, to);
    return { n: r.n, per: r.n ? Math.round((100 * r.bad) / r.n) : 0 };
  };
  const before = share(new Date(Date.parse(c.at) - BOT_BEFORE_MS).toISOString(), c.at);
  const after = share(c.at, '9999');
  if (before.n < BOT_ENOUGH || after.n < BOT_ENOUGH) return { compared: after.n, verdict: 'soon' };
  return { was: before.per, now: after.per, compared: after.n, verdict: compare(before.per, after.per, ['helped', 'worse']) };
}

/** Доделано после перезапусков (inbox.js) */
function inboxResult() {
  const s = parse(db.getSetting('inbox.saved') || '{}', {});
  const done = (s.again || 0) + (s.people || 0);
  return { done, verdict: done ? 'helped' : 'idle' };
}

const RESULT = { bot: botResult, library: libraryResult, uncertainty: uncertaintyResult, actions: actionsResult, inbox: inboxResult };

/** Словарь: что включилось и выключилось, по дням */
function dictionaryChanges() {
  const groups = new Map();
  for (const r of dictionaryRules()) {
    if (r.state === 'learning') continue;
    const day = bangkokDay(Date.parse(r.at));
    const k = `${day}|${r.state}|${r.kind === 'model' ? 'model' : 'label'}|${r.offBy || ''}`;
    const g = groups.get(k) || { key: `dict:${k}`, at: r.at, kind: 'self', metric: 'dictionary', on: r.state === 'on', model: r.kind === 'model', by: r.offBy, n: 0, used: 0 };
    groups.set(k, g);
    g.n += 1;
    g.used += r.used;
    if (r.at > g.at) g.at = r.at;
  }
  return [...groups.values()].map((g) => ({ ...g, verdict: g.on ? (g.used ? 'helped' : 'idle') : g.by ? 'off' : 'look' }));
}

/** Лента: сначала новые. Версия, после которой отчёты читаются иначе, а строки в журнале нет, — тоже строка */
export function changesFeed(runs = q().all.all().map(runView)) {
  const seen = parse(db.getSetting(SEEN) || '{}', {});
  const own = CHANGES.map((c) => (c.at ? c : { ...c, ...seen[c.key] })).filter((c) => c.at);
  const named = new Set(own.filter((c) => c.metric === 'library').map((c) => c.version));
  const silent = runs.filter((r) => r.was != null && r.was !== r.now && !named.has(r.version))
    .map((r) => ({ key: `run:${r.version}:${r.at}`, version: r.version, at: r.at, kind: 'version', metric: 'library', title: null }));
  const list = [...own, ...silent].map((c) => {
    const shared = c.metric === 'library' && own.filter((x) => x.metric === 'library' && x.version === c.version).length > 1;
    return { key: c.key, at: c.at, version: c.version || null, kind: c.kind, metric: c.metric, title: c.title, note: c.note || null, shared, ...RESULT[c.metric](c, runs) };
  });
  return [...list, ...dictionaryChanges()].sort((a, b) => b.at.localeCompare(a.at));
}

/* ------------------------------------------------------------ Для портала */

export const TOPICS = ['dates', 'plate', 'deposit', 'delivery', 'rent', 'parts', 'km', 'kind'];

/** Чему научились по темам: первая версия и сегодняшняя, с пояснением из журнала */
function topicsView(runs) {
  if (!runs.length) return null;
  const first = runs[0];
  const last = runs[runs.length - 1];
  const helped = (c) => { const r = runs.find((x) => x.version === c.version); return !r || r.was == null || r.now < r.was; };
  return {
    first: { at: first.at, total: first.total }, last: { at: last.at, total: last.total },
    list: TOPICS.map((k) => ({
      key: k, was: first.topics[k] || 0, now: last.topics[k] || 0, typo: k === 'plate' ? last.typo : 0,
      hints: [...new Set(CHANGES.filter((c) => c.topics?.[k] && helped(c)).map((c) => c.topics[k]))]
    }))
  };
}

/** Всё для «Настройки → 🧠 Обучение»: дни неуверенности, версии, лента, темы */
export function learningHistory(now = Date.now()) {
  const runs = q().all.all().map(runView);
  return { uncertainty: q().days.all(addDaysIso(bangkokDay(now), -(HISTORY_DAYS - 1))), runs, changes: changesFeed(runs), topics: topicsView(runs) };
}
