/**
 * ============================================================================
 * 🔎 Аналитик: ошибка в месяце в датах отчёта группы (решение владельца 17.12)
 * ============================================================================
 * Сотрудник пишет «To: 04.11» вместо 04.12 или продление «05.11–17.11», отправленное 12.12. Наблюдатель
 * записывает как написано, и аренда в портале «кончается» месяц назад. Признаки ошибки:
 *  - «To» раньше «From»;
 *  - выдача, продление или замена кончаются раньше дня отчёта (больше 2 дней) и не продолжают прошлую аренду;
 *  - «Rented», а начало — через месяц: машину уже выдали, значит месяц ошибся в «From» (30.12 вместо 30.11).
 *    Начало — день отчёта и число дней сходится — так написано в самом отчёте, исправляет сам.
 * Аналитик прибавляет месяц (к «To», а если и «From» давно прошёл — к обоим) и проверяет:
 *  - дни: в отчёте столько дней, сколько между новыми датами (считая день начала или без него);
 *  - сумма: цена в день × дни = сумма аренды или продления в отчёте;
 *  - продолжение: продление начинается сразу после конца прошлой аренды по этой машине;
 *  - Автопрокат: новые даты внутри аренды Автопроката, а написанные — нет.
 * Всё, что можно проверить, сходится и Автопрокат подтверждает — исправляет запись сам (95%, «Сделал сам»,
 * «Отменить»); иначе — вопрос владельцу и админу (80%) с готовым ответом «в аренде до DD.MM».
 * Запись правится как исправление записи Наблюдателя (kind 'obs'): Наблюдатель записал верно — ошибся автор,
 * поэтому в его точность это не идёт.
 * ============================================================================
 */
import * as db from './db.js';
import { DAY_MS, addDaysIso } from './util.js';
import { plateKey } from './fleet.js';
import { getWsSnapshot, wsCompareOn } from './ws/sync.js';
import { recordOf, sigOf, sig2Of } from './analystObserver.js';

export const DATE_RULES = { date_typo: 95 };
const ASK_CONF = 80;
const SCAN_DAYS = 60;
const LATE_DAYS = 2;            // отчёт позже конца аренды больше чем на 2 дня — подозрительно
const OLD_FROM_DAYS = 20;       // «From» на 20+ дней раньше отчёта — месяц ошибся и в нём
const MAX_SPAN_DAYS = 62;
const BANGKOK_MS = 7 * 3600000;
// Отчёты, где даты — аренда этой машины
const KINDS = ['issue', 'extension', 'changed'];
const RENT_MONEY = ['rent', 'rent_delivery', 'extension'];

const q = {
  msgs: db.raw.prepare(`SELECT id, ts, author_name, text, kind, status, data, edited_by FROM wa_messages
    WHERE source = 'live' AND ts > ? AND repeat_of IS NULL AND status != 'ignored' AND kind IN (${KINDS.map(() => '?').join(', ')})
      AND instr(COALESCE(text, ''), '[portal ') = 0 AND (edited_by IS NULL OR edited_by = 'ai:analyst')
    ORDER BY ts, id`)
};

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const maskPhones = (s) => String(s || '').replace(/\+?\d[\d\s-]{7,}\d/g, '[phone]');
const isoDay = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
const dayOfMs = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);
const diffDays = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

/** Тот же день месяцем позже (31.01 → нет такого дня — null) */
export function plusMonth(iso) {
  const d = isoDay(iso);
  if (!d) return null;
  const [y, m, day] = d.split('-').map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  const out = `${ny}-${String(nm).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return new Date(`${out}T00:00:00Z`).toISOString().slice(0, 10) === out ? out : null;
}

/** Тот же день месяцем раньше (31.12 → 30.11 нет такого дня — null) */
export function minusMonth(iso) {
  const d = isoDay(iso);
  if (!d) return null;
  const [y, m, day] = d.split('-').map(Number);
  const out = `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return new Date(`${out}T00:00:00Z`).toISOString().slice(0, 10) === out ? out : null;
}

/** Сумма аренды или продления в бат из отчёта */
function rentThb(f) {
  for (const m of f.money || []) {
    if (!RENT_MONEY.includes(m.key)) continue;
    const a = (m.amounts || []).find((x) => x.currency === 'THB');
    if (a && Number(a.amount) > 0) return Number(a.amount);
  }
  return null;
}

/** Аренды Автопроката по машине: [{ from, to }] (дни, to — последний день); null — Автопроката нет или машины в нём нет */
function wsRents(plate) {
  const car = (getWsSnapshot()?.cars || []).find((c) => plateKey(c.plate) === plateKey(plate));
  if (!car) return null;
  return (car.segments || []).filter((s) => s.kind === 'rent')
    .map((s) => ({ from: dayOfMs(Date.parse(s.from)), to: dayOfMs(Date.parse(s.to) - 1), toAt: s.to }))
    .filter((s) => s.from && s.to);
}
/** Аренда Автопроката, внутри которой даты (начало — с запасом в день); «To» раньше «From» — ни в какой */
const inWs = (rents, from, to) => (!isoDay(to) || (from && to < from) ? null
  : rents.find((s) => s.from <= to && to <= s.to && (!from || (addDaysIso(s.from, -1) <= from && from <= s.to))) || null);

/**
 * Кандидат на исправление: { from, to, why: 'to_before_from' | 'ended_before_report' | 'start_after_report' } или null.
 * prevEnd — конец прошлой аренды по этой машине (из прежних отчётов): продление сразу после него — не ошибка
 */
export function typoCandidate(kind, from, to, msgDay, prevEnd = null) {
  if (!isoDay(to)) return null;
  const ok = (c) => c.to && (!c.from || (c.from <= c.to && diffDays(c.from, c.to) <= MAX_SPAN_DAYS));
  if (isoDay(from) && to < from) {
    // Машину уже выдали («Rented»), а «From» — через месяц: ошибка в месяце начала
    const start = kind === 'issue' ? minusMonth(from) : null;
    if (start && Math.abs(diffDays(start, msgDay)) <= LATE_DAYS && start <= to && diffDays(start, to) <= MAX_SPAN_DAYS) return { from: start, to, why: 'start_after_report' };
    const c = { from, to: plusMonth(to), why: 'to_before_from' };
    return ok(c) ? c : null;
  }
  if (diffDays(to, msgDay) <= LATE_DAYS) return null;
  // Поздний отчёт о продлении, которое продолжает прошлую аренду, — не ошибка
  if (prevEnd && isoDay(from) && (from === prevEnd || from === addDaysIso(prevEnd, 1))) return null;
  // Начало недавно, конец тоже в прошлом — это поздний отчёт о прошлой аренде, а не ошибка в месяце
  const oldFrom = isoDay(from) && diffDays(from, msgDay) >= OLD_FROM_DAYS;
  if (isoDay(from) && !oldFrom) return null;
  const c = { from: oldFrom ? plusMonth(from) : null, to: plusMonth(to), why: 'ended_before_report' };
  if (!ok(c) || diffDays(c.to, msgDay) > LATE_DAYS) return null;
  // Отчёт пишут во время аренды: начало — не позже чем через 3 дня после отчёта
  if (c.from && diffDays(msgDay, c.from) > 3) return null;
  return c;
}

/**
 * Проверки кандидата: { days, sum, cont, ws } — true / false / null (нечем проверить) и факты для карточки
 */
export function typoChecks(c, f, kind, prevEnd, rents, was) {
  const n = Number(f.days) || null;
  const span = c.from ? diffDays(c.from, c.to) : null;
  const days = n && span !== null ? n === span || n === span + 1 : null;
  const perDay = Number(f.perDay?.amount ?? f.perDay) || null;
  const sum = rentThb(f);
  const sumOk = n && perDay && sum ? Math.abs(perDay * n - sum) <= Math.max(50, sum * 0.01) : null;
  const cont = kind === 'extension' && prevEnd && c.from ? c.from === prevEnd || c.from === addDaysIso(prevEnd, 1) : null;
  let ws = null;
  let wsSeg = null;
  if (wsCompareOn() && rents) {
    wsSeg = inWs(rents, c.from, c.to);
    ws = Boolean(wsSeg) && !inWs(rents, was.from, was.to);
  }
  return { days, sum: sumOk, cont, ws, facts: { n, perDay, sum, prevEnd: prevEnd || null, wsFrom: wsSeg?.from || null, wsTo: wsSeg?.to || null, wsToAt: wsSeg?.toAt || null } };
}

/**
 * Уверенность: всё, что проверяется, сходится и Автопрокат подтверждает — 95, иначе вопрос (80).
 * Начало в день отчёта о выдаче и верное число дней — ответ есть в самом отчёте, Автопрокат не нужен
 */
export function typoConfidence(ch, c = null, msgDay = null) {
  if (c?.why === 'start_after_report' && c.from === msgDay && ch.days === true && ch.sum !== false) return DATE_RULES.date_typo;
  const vals = [ch.days, ch.sum, ch.cont, ch.ws];
  if (vals.some((v) => v === false)) return ASK_CONF;
  return ch.ws === true ? DATE_RULES.date_typo : ASK_CONF;
}

/**
 * Предложения: исправить даты записи (out — сам, hyps — вопрос). Сообщения — за 60 дней по порядку,
 * чтобы конец прошлой аренды был уже с исправленными датами
 */
export function dateTypoProposals(now, out, hyps) {
  const since = new Date(now - SCAN_DAYS * DAY_MS).toISOString();
  const ends = new Map();       // машина → конец последней аренды по отчётам (с исправлениями)
  const wsCache = new Map();
  const rentsOf = (plate) => {
    if (!wsCache.has(plate)) wsCache.set(plate, wsRents(plate));
    return wsCache.get(plate);
  };
  for (const row of q.msgs.all(since, ...KINDS)) {
    const rec = recordOf(row);
    const plate = rec.kind === 'changed' ? rec.to : rec.main.length === 1 ? rec.main[0] : null;
    if (!plate) continue;
    const key = plateKey(plate);
    const prevEnd = ends.get(key) || null;
    const f = parse(row.data, {}).fields || {};
    const msgDay = dayOfMs(Date.parse(row.ts));
    const c = typoCandidate(rec.kind, rec.dFrom, rec.dTo, msgDay, prevEnd);
    if (!c) {
      if (isoDay(rec.dTo)) ends.set(key, rec.dTo);
      continue;
    }
    ends.set(key, c.to);
    const was = { from: rec.dFrom || null, to: rec.dTo };
    const ch = typoChecks(c, f, rec.kind, prevEnd, rentsOf(plate), was);
    const conf = typoConfidence(ch, c, msgDay);
    const fix = { ...rec, main: [...rec.main], dFrom: c.from || rec.dFrom, dTo: c.to };
    const p = {
      key: `dtypo:${row.id}:${c.from || ''}:${c.to}`, rule: 'date_typo', kind: 'obs', target: `msg:${row.id}`, confidence: conf,
      data: {
        messageId: row.id, ts: row.ts, author: clip(row.author_name, 40) || null, text: maskPhones(clip(row.text, 600)), kind: row.kind,
        plate, model: rec.model || null, record: rec, fix, diff: ['dates'], aiWhy: null, aiConf: conf, sig: sigOf(rec), sig2: sig2Of(rec),
        dateTypo: { was, now: { from: c.from || null, to: c.to }, why: c.why, checks: { days: ch.days, sum: ch.sum, cont: ch.cont, ws: ch.ws }, ...ch.facts },
        best: 'fix'
      }
    };
    (conf >= 90 ? out : hyps).push(p);
  }
}
