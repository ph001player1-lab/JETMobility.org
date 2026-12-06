/**
 * ============================================================================
 * Счётчики станций для вкладки «Схема» (карта метро в портале)
 * ============================================================================
 * Каждая станция схемы отмечает здесь каждый свой вызов: сколько раз, сколько
 * с ошибкой, сколько времени занял. Только настоящие замеры — ничего не
 * досчитываем и не угадываем: нет вызовов — нет цифры.
 *
 * Ключи станций (имя — «откуда.что»):
 *   tg.in.client / tg.in.group     — обновления от Telegram (личка / группы)
 *   tg.out.client / tg.out.group   — запросы к Telegram с сообщением в личку / в группу
 *   tg.out                         — остальные запросы к Telegram (кнопки, файлы, вебхук)
 *   wa.in.client / wa.in.group / wa.in.manual — сообщения от WhatsApp-бота (wabot)
 *   wa.out.client / wa.out.group   — отправка через WhatsApp-бот
 *   wa.call                        — прочие запросы к WhatsApp-боту (фото, вход)
 *   obs.msg / obs.media / obs.fin  — наблюдатель: сообщения рабочей группы, фото, группа бухгалтера
 *   ai.bot / ai.portal / ai.fin    — запросы к Claude: ответы клиентам / портал / деньги
 *   ai.tr                          — переводчик переписки (сообщения клиентов и ответы менеджеров)
 *   stt                            — голос → текст
 *   portal.api                     — запросы портала (/api/staff/*), ошибка — ответ 5xx
 *   site.page / site.api           — страницы сайта и открытое API, ошибка — 5xx
 *   caddy.bot / caddy.staff / caddy.site — запросы через Caddy по журналу (ошибка — 5xx)
 *   push                           — уведомления на телефоны
 *   mail                           — письма через Resend
 *   ws                             — запросы к WS.Автопрокат
 *   backup                         — резервные копии базы
 *   morning                        — утренняя сводка
 *
 * В памяти — текущие минуты; раз в 30 секунд они дописываются в базу:
 *   metrics_minute — по минутам, хранится 2 часа  («за час»)
 *   metrics_hour   — по часам, хранится 35 дней   («за день», «за неделю»)
 *   metrics_error  — последняя ошибка станции (без телефонов, почты и ключей)
 * ============================================================================
 */

import { performance } from 'node:perf_hooks';
import * as db from './db.js';
import { HttpError, sendJson } from './http.js';
import { can } from './roles.js';

const FLUSH_MS = 30 * 1000;
const KEEP_MINUTES = 120;
const KEEP_HOURS = 35 * 24;
const KEY = /^[a-z][a-z0-9_.-]{0,39}$/;
export const RANGES = { hour: 60, day: 24 * 60, week: 7 * 24 * 60 };

// `${key}|${minute}` → сумма за минуту, ещё не записанная в базу
const live = new Map();
// key → последняя ошибка, ещё не записанная в базу
const pendingErrors = new Map();
// key → сколько вызовов с запуска сервера: портал по разнице видит каждый новый вызов
const totals = new Map();
const BOOT = new Date().toISOString();

/** Текст ошибки без личного и секретного: ключ бота, почта, телефоны, длинные числа */
export function cleanError(value) {
  return String(value ?? 'error')
    .replace(/bot\d+:[\w-]+/g, 'bot•••')
    .replace(/(sk-[\w-]{6})[\w-]+/g, '$1•••')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '•@•')
    .replace(/\+?\d[\d\s()-]{6,}\d/g, '•••')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200) || 'error';
}

/** Что случилось: код ошибки и пояснение (ошибка ИИ, HTTP), иначе текст */
function errorText(error) {
  if (error == null) return 'error';
  if (typeof error !== 'object') return String(error);
  const parts = [error.code, error.detail, error.code ? null : error.message].filter(Boolean);
  return parts.length ? parts.join(': ') : String(error);
}

/**
 * Отметить вызов станции.
 * ok — без ошибки; ms — сколько длился (если меряли); error — что случилось;
 * at — когда (по умолчанию сейчас; журнал Caddy читается с опозданием).
 */
export function count(key, { ok = true, ms = null, error = null, at = Date.now() } = {}) {
  if (!KEY.test(key)) return;
  const minute = Math.floor(at / 60000);
  const id = `${key}|${minute}`;
  let b = live.get(id);
  if (!b) live.set(id, (b = { key, minute, calls: 0, errors: 0, msSum: 0, msN: 0, msMax: 0 }));
  b.calls++;
  if (!ok) b.errors++;
  totals.set(key, (totals.get(key) || 0) + 1);
  if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) {
    b.msSum += ms;
    b.msN++;
    if (ms > b.msMax) b.msMax = ms;
  }
  if (!ok) {
    const prev = pendingErrors.get(key);
    const iso = new Date(at).toISOString();
    if (!prev || prev.at <= iso) pendingErrors.set(key, { at: iso, message: cleanError(errorText(error)) });
  }
}

/** Выполнить fn и отметить вызов: время, ошибка — если fn бросил исключение */
export async function timed(key, fn) {
  const started = performance.now();
  try {
    const result = await fn();
    count(key, { ms: performance.now() - started });
    return result;
  } catch (err) {
    count(key, { ok: false, ms: performance.now() - started, error: err });
    throw err;
  }
}

/** Секундомер: const done = stopwatch('key'); … done(ok, error) */
export function stopwatch(key) {
  const started = performance.now();
  return (ok = true, error = null) => count(key, { ok, ms: performance.now() - started, error });
}

/* ------------------------------------------------------------ База */

let stmts = null;
function prepared() {
  if (stmts) return stmts;
  const upsert = (table, col) => db.raw.prepare(`
    INSERT INTO ${table} (key, ${col}, calls, errors, ms_sum, ms_n, ms_max) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (key, ${col}) DO UPDATE SET calls = calls + excluded.calls, errors = errors + excluded.errors,
      ms_sum = ms_sum + excluded.ms_sum, ms_n = ms_n + excluded.ms_n, ms_max = MAX(ms_max, excluded.ms_max)`);
  stmts = {
    minute: upsert('metrics_minute', 'minute'),
    hour: upsert('metrics_hour', 'hour'),
    error: db.raw.prepare(`INSERT INTO metrics_error (key, at, message) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET at = excluded.at, message = excluded.message WHERE excluded.at >= metrics_error.at`),
    pruneMinutes: db.raw.prepare('DELETE FROM metrics_minute WHERE minute < ?'),
    pruneHours: db.raw.prepare('DELETE FROM metrics_hour WHERE hour < ?'),
    sumMinutes: db.raw.prepare(`SELECT key, SUM(calls) calls, SUM(errors) errors, SUM(ms_sum) ms_sum, SUM(ms_n) ms_n, MAX(ms_max) ms_max
      FROM metrics_minute WHERE minute > ? GROUP BY key`),
    sumHours: db.raw.prepare(`SELECT key, SUM(calls) calls, SUM(errors) errors, SUM(ms_sum) ms_sum, SUM(ms_n) ms_n, MAX(ms_max) ms_max
      FROM metrics_hour WHERE hour > ? GROUP BY key`),
    errors: db.raw.prepare('SELECT key, at, message FROM metrics_error')
  };
  return stmts;
}

/** Записать накопленное в базу (раз в 30 секунд и при остановке) */
export function flush(now = Date.now()) {
  if (!live.size && !pendingErrors.size) return;
  const s = prepared();
  const buckets = [...live.values()];
  const errors = [...pendingErrors];
  live.clear();
  pendingErrors.clear();
  const nowMinute = Math.floor(now / 60000);
  db.raw.exec('BEGIN');
  try {
    for (const b of buckets) {
      const row = [b.calls, b.errors, b.msSum, b.msN, b.msMax];
      // Старые минуты (журнал Caddy за прошлые часы) — только в часы
      if (b.minute > nowMinute - KEEP_MINUTES) s.minute.run(b.key, b.minute, ...row);
      s.hour.run(b.key, Math.floor(b.minute / 60), ...row);
    }
    for (const [key, e] of errors) s.error.run(key, e.at, e.message);
    s.pruneMinutes.run(nowMinute - KEEP_MINUTES);
    s.pruneHours.run(Math.floor(nowMinute / 60) - KEEP_HOURS);
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    console.error('Metrics flush failed:', err.message);
  }
}

/* ------------------------------------------------------------ Отчёт */

const add = (into, key, r) => {
  let x = into.get(key);
  if (!x) into.set(key, (x = { calls: 0, errors: 0, msSum: 0, msN: 0, msMax: 0 }));
  x.calls += Number(r.calls) || 0;
  x.errors += Number(r.errors) || 0;
  x.msSum += Number(r.ms_sum ?? r.msSum) || 0;
  x.msN += Number(r.ms_n ?? r.msN) || 0;
  x.msMax = Math.max(x.msMax, Number(r.ms_max ?? r.msMax) || 0);
};

/**
 * Суммы станций за срок: hour — последние 60 минут (по минутам),
 * day / week — последние 24 / 168 часов (по часам, текущий час — целиком).
 */
export function metricsSummary(range = 'hour', now = Date.now()) {
  const minutes = RANGES[range] || RANGES.hour;
  const s = prepared();
  const nowMinute = Math.floor(now / 60000);
  const sums = new Map();
  let fromMinute;
  if (range === 'hour' || !RANGES[range]) {
    fromMinute = nowMinute - 60;
    for (const r of s.sumMinutes.all(fromMinute)) add(sums, r.key, r);
  } else {
    const fromHour = Math.floor(nowMinute / 60) - minutes / 60;
    fromMinute = fromHour * 60 + 59;
    for (const r of s.sumHours.all(fromHour)) add(sums, r.key, r);
  }
  for (const b of live.values()) if (b.minute > fromMinute) add(sums, b.key, b);
  const lastErrors = new Map(s.errors.all().map((e) => [e.key, { at: e.at, message: e.message }]));
  for (const [key, e] of pendingErrors) lastErrors.set(key, e);
  const stations = {};
  for (const [key, x] of sums) {
    stations[key] = {
      calls: x.calls,
      errors: x.errors,
      avgMs: x.msN ? Math.round(x.msSum / x.msN) : null,
      maxMs: x.msN ? Math.round(x.msMax) : null,
      lastError: lastErrors.get(key) || null
    };
  }
  // Ошибки станций, у которых за срок вызовов не было, — тоже видны (когда случились)
  for (const [key, e] of lastErrors) if (!stations[key]) stations[key] = { calls: 0, errors: 0, avgMs: null, maxMs: null, lastError: e };
  return { range: RANGES[range] ? range : 'hour', from: new Date((fromMinute + 1) * 60000).toISOString(), to: new Date(now).toISOString(), since: countingSince(), stations };
}

/** Вызовы с запуска сервера (boot — когда запущен: после перезапуска счёт с нуля) */
export function metricsTotals() {
  return { boot: BOOT, counts: Object.fromEntries(totals) };
}

/** С какого момента сервер считает (первый запуск с этим модулем) */
function countingSince() {
  let since = db.getSetting('metrics_since');
  if (!since) {
    since = new Date().toISOString();
    db.setSetting('metrics_since', since);
  }
  return since;
}

/* ------------------------------------------------------- API портала */

/** GET /api/staff/metrics?range=hour|day|week — только владелец и админ */
export function metricsRoute(staff, req, res, url) {
  if (!can(staff, 'server.view')) throw new HttpError(403, 'admin_only');
  sendJson(res, 200, metricsSummary(url.searchParams.get('range') || 'hour'));
}

let timer = null;
export function startMetrics() {
  if (timer) return;
  countingSince();
  timer = setInterval(() => flush(), FLUSH_MS);
  timer.unref();
  // Docker останавливает контейнер — дописываем последние минуты
  process.once('SIGTERM', () => flush());
}

/** Для тестов: забыть несохранённое */
export function _resetLive() {
  live.clear();
  pendingErrors.clear();
  totals.clear();
}
