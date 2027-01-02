/**
 * ============================================================================
 * 📉 Журнал ошибок (решение владельца 25.12)
 * ============================================================================
 * Каждая ошибка — одна строка: что было, что стало, кто ошибся, повторилась ли. Ничего не записываем «по ходу дела»:
 * раз в час и ночью collectErrors() проходит по тому, что портал уже хранит, — поэтому в журнале и прошлое, с 25 октября,
 * и ни одна правка не теряется. Повторный проход ничего не задваивает (key).
 *
 * area:
 *  - report   отчёт группы прочли неверно: исправил Аналитик, автор или человек. type — поле (plate, dates, deposit…);
 *             cured — нынешний код (со словарём) читает его верно;
 *  - author   в самом отчёте опечатка (номер машины, месяц): код прочёл, как написано;
 *  - analyst  Аналитик сделал сам и ошибся: отменил человек, он сам или проверка. type — его правило;
 *  - guess    на вопрос Аналитика ответили «нет»: догадка неверна, но сам он ничего не сделал;
 *  - status   человек поправил в портале статус машины или даты аренды и брони;
 *  - release  данные исправлены разовой правкой при выкатке, или новая версия разучилась читать отчёт;
 *  - question вопрос людям не ушёл: вместо слов код, пустые или одинаковые варианты (askGuard.js);
 *  - desk     решение ИИ-диспетчера отменил человек или забраковал супервизор (desk.js). type — вид решения;
 *  - sanity   ночная проверка здравого смысла (sanityCheck.js) — своя запись, здесь её не трогаем.
 *
 * Главная цифра — ошибок чтения на 100 рабочих отчётов за неделю (report): её и снижаем.
 * ============================================================================
 */
import * as db from './db.js';
import { DAY_MS, nowIso } from './util.js';
import { parsePlain } from './journal/parse.js';
import { patternAt } from './journal/learned.js';
import { recordOf } from './reportRecord.js';
import { REPORT_KINDS, trustedRows, readNow, worse } from './reportLibrary.js';
import { dateInText } from './reportProof.js';
import { canonKey } from './plateAlias.js';

const BKK_MS = 7 * 3600000;
const ANALYST = 'ai:analyst';
const BOT = /исправление|^бот|^портал|🔎/i;
// Разовые выкатки, которые ничего не исправляли: новые люди, настройки, оценки
const NOT_FIX = /avatars|ads-agent|staff|investors|investor-start|shared-cabinet|ai-limit|partners|test|questions|autopilot-on|desk-on/;

let Q = null;
const q = () => Q || (Q = {
  obs: db.raw.prepare("SELECT id, at, applied_at, rule, state, data FROM analyst_actions WHERE kind = 'obs' AND state = 'applied'"),
  wrong: db.raw.prepare("SELECT id, at, undone_at, checked_at, rule, kind, state, verdict, undone_by, data FROM analyst_actions WHERE state = 'undone' OR verdict = 'wrong'"),
  no: db.raw.prepare("SELECT id, at, decided_at, rule, kind, data FROM analyst_hypotheses WHERE state = 'no'"),
  // Срок по помесячной оплате (monthPay.js) — не исправление ошибки
  fixes: db.raw.prepare(`SELECT ref, date_from, date_to, client_name, client_phone, by_name, at FROM status_fixes f
    WHERE NOT EXISTS (SELECT 1 FROM month_pays m WHERE f.ref = 'group:' || m.message_id AND m.next_day = f.date_to)`),
  checks: db.raw.prepare("SELECT id, plate_key, status, choice, by_email, by_name, at FROM vehicle_checks WHERE choice = 'ws'"),
  badText: db.raw.prepare("SELECT id, at, msg_id, plate, data FROM analyst_questions WHERE sent_id IS NULL AND instr(data, '\"badText\"') > 0"),
  oneOff: db.raw.prepare("SELECT key, value FROM settings WHERE key LIKE 'fix:%'"),
  desk: db.raw.prepare("SELECT id, at, answered_at, answered_by, trust, title, plate, state, decision, answer, steps FROM disp_cases WHERE state IN ('no', 'undone') OR instr(steps, 'Супервизор: ') > 0"),
  row: db.raw.prepare('SELECT id, ts, text, kind, status, data, edited_by, edited_at FROM wa_messages WHERE id = ?'),
  all: db.raw.prepare('SELECT * FROM error_log'),
  put: db.raw.prepare(`INSERT INTO error_log (key, at, ts, area, type, source, message_id, plate, was, now, pattern, cured, data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET ts = excluded.ts, area = excluded.area, type = excluded.type, source = excluded.source, plate = excluded.plate,
      was = excluded.was, now = excluded.now, pattern = excluded.pattern, cured = excluded.cured, data = excluded.data, gone_at = NULL`),
  gone: db.raw.prepare('UPDATE error_log SET gone_at = ? WHERE id = ? AND gone_at IS NULL'),
  reports: db.raw.prepare(`SELECT ts FROM wa_messages WHERE source = 'live' AND repeat_of IS NULL AND status != 'ignored' AND kind IN (${REPORT_KINDS.map(() => '?').join(', ')})`)
});
const parse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };

/* ------------------------------------------------------------ Поля отчёта */

// Поле записи → вид ошибки: «откуда» и «куда» — тот же номер, «с» и «по» — те же даты
const TYPE = { kind: 'kind', plate: 'plate', main: 'plate', plateFrom: 'plate', plateTo: 'plate', from: 'plate', to: 'plate', parts: 'parts',
  dFrom: 'dates', dTo: 'dates', rent: 'rent', deposit: 'deposit', delivery: 'delivery', km: 'km', fuel: 'fuel' };
const money = (m) => `${m.amount} ${m.currency || 'THB'}`;
const partsText = (list) => (list || []).map((p) => `${p.plate || '?'} ${p.from}…${p.to}`).join(', ');
const FIELD = { plate: 'main', plateFrom: 'from', plateTo: 'to' };
/** Значение поля записи словами: '#4407', '2026-12-27', '500 USD'; пусто — null */
function say(rec, k) {
  const v = rec?.[FIELD[k] || k];
  if (v === null || v === undefined || v === '') return null;
  if (k === 'parts') return partsText(v) || null;
  if (TYPE[k] === 'plate') return [].concat(v).filter(Boolean).map((p) => `#${p}`).join(', ') || null;
  return typeof v === 'object' ? money(v) : String(v);
}
/** Записано ровно то, что написал автор, а верного в тексте нет: ошибся он, а не чтение */
function authorSlip(k, was, now, text) {
  const inText = (p) => new RegExp(`(^|\\D)${p}(\\D|$)`).test(text);
  if (TYPE[k] === 'plate') {
    const a = [].concat(was?.[FIELD[k] || k] || []).filter(Boolean);
    const b = [].concat(now?.[FIELD[k] || k] || []).filter(Boolean);
    return a.length > 0 && a.some(inText) && b.length > 0 && !b.some(inText);
  }
  if (TYPE[k] === 'dates') return Boolean(was?.[k] && now?.[k]) && !dateInText(now[k], text) && dateInText(was[k], text);
  return false;
}

/* ------------------------------------------------------------ Сборщики */

/** Ошибки чтения: каждое исправленное поле каждого отчёта */
function reportErrors(put) {
  const done = new Set();
  const one = (row, k, was, now, at, source, seen) => {
    const key = `report:${row.id}:${k}`;
    if (done.has(key)) return;
    const a = say(was, k);
    const b = say(now, k);
    if (a === b) return;
    done.add(key);
    const slip = authorSlip(k, was, now, row.text);
    const plate = now?.main?.[0] || now?.to || now?.from || null;
    put({ key, at, ts: row.ts, area: slip ? 'author' : 'report', type: TYPE[k] || k, source, messageId: row.id, plate, was: a, now: b,
      pattern: slip ? null : patternAt(k, now?.[k] ?? null, row.text, new Date(row.ts)), cured: !slip && !seen.includes(FIELD[k] || k) });
  };
  for (const a of q().obs.all()) {
    const d = parse(a.data, {});
    const row = d.messageId ? q().row.get(d.messageId) : null;
    if (!row || row.status === 'ignored' || !d.record || !d.fix) continue;
    // Что нынешний код всё ещё не читает: запись сравниваем с исправленной, а не с тем, что стало потом
    const seen = worse({ ...recordOf(row), ...d.fix }, readNow(row));
    for (const k of d.diff || []) one(row, k, d.record, d.fix, a.applied_at || a.at, 'analyst', seen);
  }
  // Исправил человек в «Журнале»: как было, портал не хранит — берём чтение по правилам, без словаря
  for (const row of trustedRows()) {
    // Ответ «поменяли?» меняет план, а не чтение отчёта (swapWait.js)
    if (!row.edited_by || [ANALYST, 'swap-answer'].includes(row.edited_by)) continue;
    const right = recordOf(row);
    const p = parsePlain(row.text, new Date(row.ts));
    const was = recordOf({ kind: p.kind, status: p.status, data: JSON.stringify({ plates: p.plates, fields: p.fields }) });
    const seen = worse(right, readNow(row));
    for (const k of worse(right, was)) one(row, k, was, right, row.edited_at || row.ts, 'human', seen);
  }
}

/** Ошибки Аналитика: отменённое и признанное неверным */
function analystErrors(put) {
  for (const a of q().wrong.all()) {
    const d = parse(a.data, {});
    const at = a.undone_at || a.checked_at || a.at;
    const self = Boolean(d.selfUndo) || /🔎/.test(a.undone_by || '');
    put({ key: `analyst:${a.id}`, at, ts: a.at, area: 'analyst', type: a.rule, source: self ? 'self' : a.undone_by ? (BOT.test(a.undone_by) ? 'release' : 'human') : 'check',
      messageId: d.messageId || null, plate: d.plate || d.fix?.main?.[0] || d.rental?.plate || d.c?.plate || null, data: { action: a.id, kind: a.kind } });
  }
  for (const h of q().no.all()) {
    const d = parse(h.data, {});
    put({ key: `guess:${h.id}`, at: h.decided_at || h.at, ts: h.at, area: 'guess', type: h.rule, source: 'answer', messageId: d.messageId || null,
      plate: d.plate || d.rental?.plate || d.c?.plate || null, data: { hyp: h.id, kind: h.kind } });
  }
}

/** Вопросы, которые код не выпустил: вместо слов — код, пустые или одинаковые варианты (askGuard.js) */
function questionErrors(put) {
  for (const r of q().badText.all()) {
    const d = parse(r.data, {});
    put({ key: `question:${r.id}`, at: d.badAt || r.at, ts: d.badAt || r.at, area: 'question', type: 'unclear', source: 'check', messageId: r.msg_id, plate: r.plate, now: d.badText });
  }
}

/** Человек поправил в портале статус машины, даты или клиента */
function statusErrors(put) {
  for (const c of q().checks.all()) {
    if (c.by_email === ANALYST || BOT.test(c.by_name || '')) continue;
    put({ key: `status:check:${c.id}`, at: c.at, ts: c.at, area: 'status', type: 'ws', source: 'human', plate: c.plate_key, was: c.status || null });
  }
  for (const f of q().fixes.all()) {
    if (BOT.test(f.by_name || '')) continue;
    const msg = String(f.ref).startsWith('group:') ? String(f.ref).slice(6).split('|')[0] : null;
    const type = f.date_from || f.date_to ? 'fix_dates' : 'fix_client';
    put({ key: `status:fix:${f.ref}`, at: f.at, ts: f.at, area: 'status', type, source: 'human', messageId: msg,
      now: type === 'fix_dates' ? [f.date_from || '…', f.date_to || '…'].join(' – ') : null });
  }
}

/** ИИ-диспетчер: владелец сказал «нет» или вернул как было, либо ошибку нашёл супервизор */
function deskErrors(put) {
  for (const c of q().desk.all()) {
    const found = parse(c.steps, []).map((s) => s.text || '').find((t) => t.startsWith('Супервизор: '));
    put({ key: `desk:${c.id}`, at: c.answered_at || c.at, ts: c.at, area: 'desk', type: c.trust, source: c.state === 'no' || c.state === 'undone' ? 'human' : 'check', plate: c.plate,
      was: c.decision, now: found ? found.slice(12) : c.state === 'undone' ? 'вернули как было' : c.answer || 'не согласны', data: { case: c.id } });
  }
}

/** Данные, которые пришлось править разово при выкатке */
function releaseErrors(put) {
  for (const s of q().oneOff.all()) {
    const at = String(s.value).match(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/)?.[0];
    if (!at || NOT_FIX.test(s.key)) continue;
    put({ key: `release:${s.key}`, at, ts: at, area: 'release', type: 'one_off', source: 'release', now: s.key.slice(4) });
  }
}

/** Собрать журнал заново. Чего больше нет (правку вернули, отчёт удалили) — помечаем, но не стираем */
export function collectErrors() {
  const seen = new Set();
  let fresh = 0;
  const known = new Map(q().all.all().map((r) => [r.key, r]));
  const now = nowIso();
  const put = (e) => {
    seen.add(e.key);
    if (!known.has(e.key)) fresh += 1;
    q().put.run(e.key, e.at || now, e.ts, e.area, e.type, e.source || null, e.messageId || null, e.plate ? canonKey(e.plate) : null, e.was ?? null, e.now ?? null,
      e.pattern || null, e.cured ? 1 : 0, e.data ? JSON.stringify(e.data) : null);
  };
  db.transaction(() => {
    reportErrors(put);
    analystErrors(put);
    questionErrors(put);
    statusErrors(put);
    deskErrors(put);
    releaseErrors(put);
    for (const r of known.values()) if (!seen.has(r.key) && r.area !== 'sanity' && r.type !== 'library') q().gone.run(now, r.id);
  });
  return { total: seen.size, fresh };
}

/** Новая версия разучилась читать отчёты (reportLibrary.js): по строке на отчёт */
export function logLost(lost, version) {
  for (const x of lost) {
    q().put.run(`release:library:${version}:${x.id}`, nowIso(), nowIso(), 'release', 'library', 'release', x.id, null, null, x.fields.join(', '), `library:${x.fields.join(',')}`, 0, JSON.stringify({ version }));
  }
}

/* ------------------------------------------------------------ Показать */

/** Понедельник недели по Пхукету: '2026-12-21' */
export function weekOf(isoTs) {
  const ms = Date.parse(isoTs) + BKK_MS;
  const day = Math.floor(ms / DAY_MS);
  return new Date((day - ((day + 3) % 7)) * DAY_MS).toISOString().slice(0, 10);
}
// Меньше 15 отчётов за неделю — число ничего не говорит: одна ошибка из четырёх — это «25 на 100»
const ENOUGH = 15;
const per100 = (n, of) => (of >= ENOUGH ? Math.round((n / of) * 1000) / 10 : null);

/** Недели от новой к старой: { week, reports, wrong — отчётов с ошибкой чтения, per100, author, analyst, status, release } */
export function byWeek(weeks = 9) {
  const map = new Map();
  const at = (ts) => { const w = weekOf(ts); if (!map.has(w)) map.set(w, { week: w, reports: 0, wrong: new Set(), author: new Set(), analyst: 0, guess: 0, status: 0, release: 0, desk: 0 }); return map.get(w); };
  for (const r of q().reports.all(...REPORT_KINDS)) at(r.ts).reports += 1;
  for (const e of q().all.all()) {
    if (e.gone_at || ['sanity', 'question'].includes(e.area)) continue;
    const w = at(e.ts);
    if (e.area === 'report') w.wrong.add(e.message_id); else if (e.area === 'author') w.author.add(e.message_id); else w[e.area] += 1;
  }
  return [...map.values()].sort((a, b) => b.week.localeCompare(a.week)).slice(0, weeks)
    .map((w) => ({ ...w, wrong: w.wrong.size, author: w.author.size, per100: per100(w.wrong.size, w.reports) }));
}

/**
 * По видам: { area, type, n, cured, last, again }. again — сколько раз та же форма строки отчёта подвела снова
 * после первого раза
 */
export function byType() {
  const groups = new Map();
  for (const e of q().all.all()) {
    if (e.gone_at || e.area === 'sanity') continue;
    const k = `${e.area}|${e.type}`;
    const g = groups.get(k) || { area: e.area, type: e.type, n: 0, cured: 0, last: '', forms: new Map() };
    groups.set(k, g);
    g.n += 1;
    g.cured += e.cured;
    if (e.ts > g.last) g.last = e.ts;
    if (e.pattern) g.forms.set(e.pattern, (g.forms.get(e.pattern) || 0) + 1);
  }
  return [...groups.values()].map(({ forms, ...g }) => ({ ...g, again: [...forms.values()].reduce((s, n) => s + n - 1, 0) }))
    .sort((a, b) => b.n - a.n);
}

export const errorView = (e) => ({ id: e.id, at: e.at, ts: e.ts, area: e.area, type: e.type, source: e.source, messageId: e.message_id, plate: e.plate,
  was: e.was, now: e.now, cured: Boolean(e.cured), ...parse(e.data, {}) });
/** Последние ошибки, сначала новые (без догадок и разовых правок — они в итогах по видам) */
export const lastErrors = (n = 30) => q().all.all().filter((e) => !e.gone_at && ['report', 'author', 'analyst', 'status', 'question', 'desk'].includes(e.area))
  .sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, n).map(errorView);
