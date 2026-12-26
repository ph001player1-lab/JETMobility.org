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
 * С 26.12 сначала смотрит заявку и переписку клиента (reportDates.js): даты там есть — исправляет сам. Возврат раньше
 * выдачи не предлагается никогда: в вопросе — только возможные сроки (их бывает два: 31.01–13.02 и 31.12–13.01), и
 * спрашивает автора в группе сразу, а не в очереди. Так же и у броней (раньше их не проверяли).
 * Запись правится как исправление записи Наблюдателя (kind 'obs'): Наблюдатель записал верно — ошибся автор,
 * поэтому в его точность это не идёт.
 * ============================================================================
 */
import * as db from './db.js';
import { DAY_MS, addDaysIso } from './util.js';
import { plateKey } from './fleet.js';
import { getWsSnapshot, wsCompareOn } from './ws/sync.js';
import { recordOf, sigOf, sig2Of, keyOfMsg } from './analystObserver.js';
import { impossibleSpan, possibleSpans, proofOf, dateSaid } from './reportDates.js';

export const DATE_RULES = { date_typo: 95 };
const ASK_CONF = 80;
const SCAN_DAYS = 60;
const LATE_DAYS = 2;            // отчёт позже конца аренды больше чем на 2 дня — подозрительно
const OLD_FROM_DAYS = 20;       // «From» на 20+ дней раньше отчёта — месяц ошибся и в нём
const MAX_SPAN_DAYS = 62;
const BANGKOK_MS = 7 * 3600000;
// Отчёты, где даты — аренда этой машины
const KINDS = ['issue', 'extension', 'changed'];
// У брони ищем только невозможные даты: бронь «в прошлом» — обычно поздно записанная
const ALL_KINDS = [...KINDS, 'booking'];
const RENT_MONEY = ['rent', 'rent_delivery', 'extension'];

const q = {
  msgs: db.raw.prepare(`SELECT id, ts, author_name, text, kind, status, data, edited_by FROM wa_messages
    WHERE source = 'live' AND ts > ? AND repeat_of IS NULL AND status != 'ignored' AND kind IN (${ALL_KINDS.map(() => '?').join(', ')})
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

/** Общая часть карточки: сообщение, запись и как её исправить */
function proposalOf(row, rec, c, conf, key, dateTypo) {
  const plate = rec.kind === 'changed' ? rec.to : rec.main[0] || null;
  return {
    key, rule: 'date_typo', kind: 'obs', target: `msg:${row.id}`, confidence: conf,
    data: {
      messageId: row.id, ts: row.ts, author: clip(row.author_name, 40) || null, text: maskPhones(clip(row.text, 600)), kind: row.kind,
      plate, model: rec.model || parse(row.data, {}).fields?.model || null, record: rec, fix: { ...rec, main: [...rec.main], dFrom: c.from || rec.dFrom, dTo: c.to }, diff: ['dates'],
      aiWhy: null, aiConf: conf, sig: sigOf(rec), sig2: sig2Of(rec), dateTypo, best: 'fix'
    }
  };
}

/**
 * Возврат раньше выдачи («31.01–13.01»): предложение исправить — сам, если срок есть в заявке, переписке клиента или
 * его подтверждает Автопрокат (95), иначе вопрос с возможными сроками (80). null — даты в порядке; { none: true } —
 * ни один срок не подходит: автор напишет даты сам. said — срок, прочитанный ИИ: берём, только если автор назвал обе
 * даты в ответе боту
 */
export function impossibleProposal(row, now = Date.now(), { rents = undefined, said = null } = {}) {
  const rec = recordOf(row);
  if (!impossibleSpan(rec.kind, rec.dFrom, rec.dTo)) return null;
  const f = parse(row.data, {}).fields || {};
  const msgDay = dayOfMs(Date.parse(row.ts));
  const added = parse(row.data, {}).analystAdd || '';
  const told = added && isoDay(said?.from) && isoDay(said?.to) && said.to >= said.from && dateSaid(said.from, added) && dateSaid(said.to, added);
  const spans = told ? [{ from: said.from, to: said.to, why: 'author' }] : possibleSpans(rec.kind, rec.dFrom, rec.dTo, msgDay, (f.blocks || []).length ? 0 : f.days);
  if (!spans.length) return { none: true, from: rec.dFrom, to: rec.dTo };
  const was = { from: rec.dFrom, to: rec.dTo };
  const plate = rec.kind === 'changed' ? rec.to : rec.main[0] || null;
  const segs = rents === undefined ? (plate ? wsRents(plate) : null) : rents;
  const checks = spans.map((s) => typoChecks(s, f, rec.kind, null, segs, was));
  // Выдали в день отчёта и число дней сходится — ответ есть в самом отчёте (как и раньше)
  const start = rec.kind === 'issue' ? spans.findIndex((s, i) => s.why === 'from' && s.from === msgDay && checks[i].days === true && checks[i].sum !== false) : -1;
  const ws = checks.map((c, i) => (c.ws === true ? i : -1)).filter((i) => i >= 0);
  const proof = proofOf(row, spans, now);
  const i = proof ? proof.i : start >= 0 ? start : ws.length === 1 ? ws[0] : -1;
  const sure = i >= 0;
  const list = i > 0 ? [spans[i], ...spans.filter((_, k) => k !== i)] : spans;
  const ch = checks[Math.max(0, i)];
  const p = proposalOf(row, rec, list[0], sure ? DATE_RULES.date_typo : ASK_CONF,
    // Исправление — под своим ключом: срок мог найтись уже после вопроса
    `dspan:${keyOfMsg(row).slice(4)}:${rec.dFrom}:${rec.dTo}${sure ? `>${list[0].from}:${list[0].to}` : ''}`, {
    was, now: { from: list[0].from, to: list[0].to }, why: 'to_before_from', impossible: true, options: list.map(({ from, to }) => ({ from, to })),
    ...(proof ? { proof: { src: proof.src, requestId: proof.requestId } } : {}), checks: { days: ch.days, sum: ch.sum, cont: null, ws: ch.ws }, ...ch.facts
  });
  // Сроков несколько — ни один не вероятнее: какой выбрал автор, на точность правила не влияет
  if (!sure && list.length > 1) p.data.best = null;
  return p;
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
  const put = (p) => (p.confidence >= 90 ? out : hyps).push(p);
  for (const row of q.msgs.all(since, ...ALL_KINDS)) {
    const rec = recordOf(row);
    const plate = rec.kind === 'changed' ? rec.to : rec.main.length === 1 ? rec.main[0] : null;
    const key = plate ? plateKey(plate) : null;
    if (impossibleSpan(rec.kind, rec.dFrom, rec.dTo)) {
      const p = impossibleProposal(row, now, { rents: plate ? rentsOf(plate) : null });
      if (p.none) continue;
      if (key && rec.kind !== 'booking') ends.set(key, p.data.dateTypo.now.to);
      put(p);
      continue;
    }
    if (!key || rec.kind === 'booking') continue;
    const prevEnd = ends.get(key) || null;
    const f = parse(row.data, {}).fields || {};
    const msgDay = dayOfMs(Date.parse(row.ts));
    const c = typoCandidate(rec.kind, rec.dFrom, rec.dTo, msgDay, prevEnd);
    if (!c) {
      if (isoDay(rec.dTo)) ends.set(key, rec.dTo);
      continue;
    }
    const was = { from: rec.dFrom || null, to: rec.dTo };
    // Что об этих датах знает клиент: заявка и переписка (первый срок — исправленный, второй — как написано)
    const pair = c.from && was.from ? [{ from: c.from, to: c.to }, was] : [];
    const proof = proofOf(row, pair, now);
    if (proof?.i === 1) { ends.set(key, was.to); continue; }     // написано верно: это поздний отчёт
    ends.set(key, c.to);
    const ch = typoChecks(c, f, rec.kind, prevEnd, rentsOf(plate), was);
    const conf = proof ? DATE_RULES.date_typo : typoConfidence(ch, c, msgDay);
    put(proposalOf(row, rec, c, conf, `dtypo:${row.id}:${c.from || ''}:${c.to}`, {
      was, now: { from: c.from || null, to: c.to }, why: c.why, ...(proof ? { proof: { src: proof.src, requestId: proof.requestId } } : {}),
      checks: { days: ch.days, sum: ch.sum, cont: ch.cont, ws: ch.ws }, ...ch.facts
    }));
  }
}
