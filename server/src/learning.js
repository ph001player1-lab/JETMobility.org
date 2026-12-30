/**
 * ============================================================================
 * 🧠 Обучение (решение владельца 25.12: «чтобы система сама обучалась на них… во что-то твёрдое на сервере»)
 * ============================================================================
 * Собирает вместе шесть частей:
 *  - errorLog.js      журнал ошибок: что было, что стало, повторилась ли;
 *  - reportLibrary.js библиотека проверенных отчётов: каждая новая версия читает их заново;
 *  - dictionary.js    словарь, который пополняется сам;
 *  - sanityCheck.js   ночная проверка здравого смысла;
 *  - selfcheck.js     замок на выкатку (запускает deploy/update.sh);
 *  - learningHistory.js, changes.js  что поменяли и что это дало: было → стало по версиям, дням и темам.
 * Расписание: словарь подключается сразу при запуске; журнал, библиотека и словарь пересчитываются раз в час, ночная
 * проверка — в 03:30 по Пхукету. Клиентам и в группы отсюда ничего не отправляется.
 * Видят владелец и админ — «Настройки → 🧠 Обучение»; включать и выключать правила словаря могут они же.
 * ============================================================================
 */
import fs from 'node:fs';
import path from 'node:path';
import * as db from './db.js';
import { config } from './config.js';
import { bangkokDay } from './util.js';
import { HttpError, sendJson, readJson } from './http.js';
import { version } from './serverStats.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { portalOnlySnapshot } from './fleet.js';
import { collectErrors, byWeek, byType, lastErrors, logLost } from './errorLog.js';
import { newEvents } from './newEvents.js';
import { observerWeek } from './analystObserver.js';
import { rememberRun, lastRun } from './reportLibrary.js';
import { loadDictionary, rebuildDictionary, dictionaryRules, switchRule } from './dictionary.js';
import { runSanity, openOddities, closedOddities } from './sanityCheck.js';
import { noteRun, learningHistory } from './learningHistory.js';
import { dialogErrors } from './dialogLibrary.js';

const HOUR_MS = 3600000;
const NIGHT = { hour: 3, minute: 30 };
const STATES = 'learning.states';
const NIGHT_KEY = 'learning.night';
const parse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };

/* ------------------------------------------------------------ Статусы для самопроверки */

// Только портал и группа (решение владельца 27.12): на копии базы данных Автопроката нет, и отличия из-за него — ложные
const statesOf = (snap) => Object.fromEntries((snap?.cars || []).map((c) => [c.plate, c.status]));
/**
 * Чем статусы отличаются от тех, что час назад посчитала работающая версия: { total, changed: ['4407 rent→free'] }.
 * null — сравнивать не с чем: версия до 27.12 записывала статусы вместе с Автопрокатом
 */
export function statesChanged(snap) {
  const was = parse(db.getSetting(STATES) || 'null', null);
  if (!was?.portalOnly) return null;
  const now = statesOf(snap);
  const plates = Object.keys(was.states);
  return { total: plates.length, changed: plates.filter((p) => now[p] !== was.states[p]).map((p) => `${p} ${was.states[p]}→${now[p] || '—'}`) };
}

/* ------------------------------------------------------------ Проход */

/** Раз в час: чему научились отчёты, что нового в журнале, читаем ли по-прежнему верно */
export async function learnPass() {
  const step = async (name, fn) => { try { return await fn(); } catch (err) { console.error(`Learning (${name}) failed:`, err); return null; } };
  const dict = await step('dictionary', () => rebuildDictionary());
  const run = await step('library', () => {
    const r = rememberRun(version.commit);
    if (r.lost.length) logLost(r.lost, version.commit);
    noteRun(version.commit, r, r.pair, r.at);
    return r;
  });
  const errors = await step('errors', () => collectErrors());
  await step('states', async () => {
    const snap = await portalOnlySnapshot();
    if (snap) db.setSetting(STATES, JSON.stringify({ at: new Date().toISOString(), version: version.commit, portalOnly: true, states: statesOf(snap) }));
  });
  if (errors?.fresh || run?.lost.length) console.log(`Learning: ${errors?.fresh || 0} new errors, library ${run?.good}/${run?.total}, lost ${run?.lost.length || 0}, dictionary ${dict?.on?.length ?? '—'} on`);
  return { dict, run, errors };
}

/** Ночью один раз за сутки, после 03:30 */
export async function nightPass(now = Date.now()) {
  const t = new Date(now + 7 * HOUR_MS);
  if (t.getUTCHours() < NIGHT.hour || (t.getUTCHours() === NIGHT.hour && t.getUTCMinutes() < NIGHT.minute)) return;
  const day = bangkokDay(now);
  if (db.getSetting(NIGHT_KEY) === day) return;
  db.setSetting(NIGHT_KEY, day);
  // Двойную выдачу одной аренды проверка сначала исправляет, а не только записывает (решение 27.12)
  try {
    const [{ foldSameRents }, { proposeNow }] = [await import('./analystSameRent.js'), await import('./analyst.js')];
    await foldSameRents(proposeNow, now);
  } catch (err) { console.error('Sanity check: same rentals failed:', err.message); }
  try { runSanity(now); } catch (err) { console.error('Sanity check failed:', err); }
}

export function startLearning() {
  try { loadDictionary(); } catch (err) { console.error('Dictionary failed:', err); }
  setTimeout(() => {
    learnPass().then(() => nightPass());
    setInterval(() => learnPass(), HOUR_MS).unref();
    setInterval(() => nightPass(), 10 * 60000).unref();
  }, 90000).unref();
}

/* ------------------------------------------------------------ Портал */

/** Последняя выкатка глазами замка: { at, version, code, lines } или null */
function lastCheck() {
  try { return parse(fs.readFileSync(path.join(config.dataDir, 'selfcheck.json'), 'utf8'), null); } catch { return null; }
}

/** К ошибкам и находкам — сам отчёт группы: видно, о чём речь */
function withText(list) {
  const get = db.raw.prepare('SELECT text FROM wa_messages WHERE id = ?');
  return list.map((x) => {
    const text = x.messageId ? get.get(x.messageId)?.text : null;
    return text ? { ...x, text: text.slice(0, 900) } : x;
  });
}

/** Неделя глазами проверки: точность и сами отчёты */
function misread() {
  const w = observerWeek();
  return { ...w, list: withText(w.list) };
}

const guard = (staff) => { if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'no_section_access'); };

/** GET /api/staff/learning — владелец и админ */
export function learningRoute(staff, req, res) {
  guard(staff);
  const run = lastRun();
  return sendJson(res, 200, {
    weeks: byWeek(),
    types: byType(),
    last: withText(lastErrors(40)),
    // Что за неделю прочитали неверно или не поняли: раньше об этом Кадровик ставил задачу админу (решение 28.12)
    week: misread(),
    // Клиентский бот: диалоги с ошибкой по неделям (dialogLibrary.js)
    bot: dialogErrors(),
    // О чём пишут в группе, а правила для этого ещё нет (newEvents.js)
    events: newEvents(),
    rules: dictionaryRules(),
    library: run && { at: run.at, total: run.total, good: run.good },
    odd: withText(openOddities()),
    oddClosed: closedOddities(),
    night: db.getSetting(NIGHT_KEY) || null,
    deploy: lastCheck(),
    history: learningHistory()
  });
}

/** POST /api/staff/learning/rule { id, on } — включить или выключить правило словаря */
export async function learningRuleRoute(staff, req, res) {
  guard(staff);
  const { id, on } = await readJson(req);
  const rule = switchRule(Number(id), Boolean(on), staff);
  if (!rule) throw new HttpError(404, 'not_found');
  return sendJson(res, 200, { ok: true, rules: dictionaryRules() });
}
