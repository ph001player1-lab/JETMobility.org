/**
 * ============================================================================
 * «Заменена»: бухгалтер внёс сумму заново, а старую запись не отменил
 * ============================================================================
 * Утром бухгалтер внёс залог 10 460 ฿, а после отчёта группы — верные 10 860 ฿. Старая строка из Daily Report
 * убрана, но сама запись в портале осталась — «Финансы» считали обе (решение владельца 26.12).
 *
 * Правило (без ИИ). Старая запись не считается, если сходится всё:
 *  - её строку бухгалтер сам убрал из сохранённого Daily Report этого дня (fin_daily.skip);
 *  - позже в тот же день внесена такая же операция (тот же бухгалтер, машина, вид и статья), и её строка в отчёте есть;
 *  - той же суммы нет в отчёте строкой, вписанной руками (тогда убранная строка — просто повтор ручной);
 *  - месяц не закрыт.
 *
 * Аналитик делает это сам (правило replaced, analystMoney.js): запись помечена отменённой с причиной
 * «заменена…», поэтому её пропускают все расчёты: «Финансы», сверка, касса, баланс, карточка машины.
 * Она остаётся в журнале «Финансов» с пометкой «заменена» и кнопкой «↩ Отменить»; отменили — Аналитик
 * эту запись больше не трогает. Суммы и сам Daily Report не меняются, в группы ничего не пишем.
 *
 * «Дубль» (d.dup) — та же сумма внесена дважды под разными статьями. Сам Аналитик такие не ищет: только по решению
 * владельца (oneOffFixes.js), пометка и «↩ Отменить» — те же.
 * ============================================================================
 */
import * as db from './db.js';
import { digits } from './util.js';
import { cancelMove, restoreMove } from './cashMoves.js';

export const REPLACED_RULES = { replaced: 97 };

const REF = /^([mx])(\d+)$/;
const DAY_START = (day) => new Date(`${day}T00:00:00+07:00`).toISOString();
const DAY_END = (day) => new Date(Date.parse(`${day}T00:00:00+07:00`) + 86400000).toISOString();
const parse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };
const low = (s) => String(s || '').trim().toLowerCase();

let stmts = null;
const q = () => stmts ||= {
  days: db.raw.prepare("SELECT day, data FROM fin_daily WHERE day >= ? AND day <= ? AND instr(data, '\"skip\"') > 0 ORDER BY day"),
  closed: db.raw.prepare('SELECT 1 FROM fin_close WHERE key = ?'),
  finance: db.raw.prepare("SELECT lower(email) AS email FROM access_staff WHERE role_id = 'finance' AND email IS NOT NULL AND email != ''"),
  moves: db.raw.prepare('SELECT * FROM cash_moves WHERE at >= ? AND at < ? ORDER BY id'),
  expenses: db.raw.prepare('SELECT * FROM expenses WHERE date = ? ORDER BY id'),
  move: db.raw.prepare('SELECT * FROM cash_moves WHERE id = ?'),
  expense: db.raw.prepare('SELECT * FROM expenses WHERE id = ?'),
  delExpense: db.raw.prepare('UPDATE expenses SET deleted_at = ?, deleted_by = ?, deleted_reason = ? WHERE id = ? AND deleted_at IS NULL'),
  undelExpense: db.raw.prepare('UPDATE expenses SET deleted_at = NULL, deleted_by = NULL, deleted_reason = NULL WHERE id = ?'),
  // Одна операция — одна запись: в операции с другими живыми деньгами её саму не отменяем
  liveOfOp: db.raw.prepare(`SELECT (SELECT COUNT(*) FROM cash_moves WHERE op_id = ? AND deleted_at IS NULL)
    + (SELECT COUNT(*) FROM expenses WHERE op_id = ? AND deleted_at IS NULL) AS n`),
  opOff: db.raw.prepare("UPDATE op_drafts SET state = 'cancelled', state_at = ?, state_by = ?, state_reason = ?, state_info = ? WHERE id = ? AND state IS NULL"),
  opOn: db.raw.prepare("UPDATE op_drafts SET state = NULL, state_at = NULL, state_by = NULL, state_reason = NULL, state_info = NULL WHERE id = ? AND state = 'cancelled'"),
  actions: db.raw.prepare("SELECT id, data, applied_at FROM analyst_actions WHERE rule = 'replaced' AND state = 'applied' ORDER BY id"),
  action: db.raw.prepare("SELECT id FROM analyst_actions WHERE key = ? AND state = 'applied'")
};

/** Запись по метке Daily Report: «m174» — деньги, «x214» — расход */
function entry(ref) {
  const [, type, id] = REF.exec(String(ref || '')) || [];
  if (!type) return null;
  return (type === 'm' ? q().move : q().expense).get(Number(id)) || null;
}

/** Одинаковые операции: та же машина (а без машины — тот же человек или тоже никто), вид, статья и кто внёс */
function sameEntry(a, b, type) {
  const car = (x) => (x.vehicle_id ? `v${x.vehicle_id}` : digits(x.plate));
  const what = (x) => (type === 'm' ? `${x.dir}|${x.kind}|${x.category}` : `${x.category}|${x.owner_money || 0}|${x.account || ''}`);
  return car(a) && car(a) === car(b) && what(a) === what(b) && low(a.by_email) === low(b.by_email);
}

const view = (ref, r) => ({ ref, id: r.id, at: r.at || r.created_at, thb: Math.round(r.thb), amount: r.amount, currency: r.currency || 'THB' });

/** Заменённые записи за дни [from, to]: [{ ref, plate, vehicleId, day, what, … , next }] — ещё не отменённые */
export function findReplaced(from, to) {
  const out = [];
  const finance = new Set(q().finance.all().map((r) => r.email));
  for (const d of q().days.all(from, to)) {
    const rep = parse(d.data, {});
    const skip = new Set((rep.skip || []).filter((x) => REF.test(x)));
    if (!skip.size || q().closed.get(d.day.slice(0, 7))) continue;
    const lines = ['income', 'returned', 'expenses'].flatMap((col) => (rep[col] || []).flatMap((g) => (g.lines || []).map((l) => ({ ...l, col }))));
    const refs = new Set(lines.map((l) => l.ref).filter(Boolean));
    const byHand = (r, col) => lines.some((l) => !l.ref && l.col === col && Math.abs((Number(l.amount) || 0) - r.amount) < 1 && (l.currency || 'THB') === (r.currency || 'THB'));
    for (const type of ['m', 'x']) {
      const rows = (type === 'm' ? q().moves.all(DAY_START(d.day), DAY_END(d.day)) : q().expenses.all(d.day)).filter((r) => !r.deleted_at && finance.has(low(r.by_email)));
      for (const old of rows) {
        const ref = `${type}${old.id}`;
        if (!skip.has(ref) || refs.has(ref)) continue;
        const next = rows.find((r) => r.id > old.id && refs.has(`${type}${r.id}`) && !skip.has(`${type}${r.id}`) && sameEntry(old, r, type));
        if (!next || byHand(old, type === 'x' ? 'expenses' : old.dir === 'in' ? 'income' : 'returned')) continue;
        out.push({ ...view(ref, old), day: d.day, plate: old.plate || next.plate || '', vehicleId: old.vehicle_id || next.vehicle_id || null, opId: old.op_id || null,
          expense: type === 'x', dir: type === 'x' ? 'out' : old.dir, what: old.category, by: old.by_name || old.by_email || '', next: view(`${type}${next.id}`, next) });
      }
    }
  }
  return out;
}

/** Предложения Аналитика: ключ — сама запись, поэтому отменённое человеком он не повторяет */
export function replacedProposals(from, to, modelOf = () => '') {
  return findReplaced(from, to).map((d) => ({ key: `repl:${d.ref}`, rule: 'replaced', kind: 'replaced', target: `repl:${d.ref}`, confidence: REPLACED_RULES.replaced,
    data: { ...d, model: modelOf(d.vehicleId, d.plate) } }));
}

/** Ещё в силе: старую никто не отменил, новая на месте */
export function replacedValid(d) {
  const old = entry(d.ref);
  const next = entry(d.next?.ref);
  return Boolean(old && !old.deleted_at && next && !next.deleted_at && Math.abs(old.amount - d.amount) < 0.01);
}

const money = (x) => `${Number(x.amount).toLocaleString('ru-RU')} ${x.currency === 'THB' ? '฿' : x.currency}`;

/** Не считать старую запись (by — Аналитик) */
export function replacedApply(d, by) {
  if (!replacedValid(d)) return false;
  const reason = d.dup ? `дубль: ${money(d.next)} уже внесены другой записью` : `заменена: бухгалтер внёс заново ${money(d.next)}`;
  const at = new Date().toISOString();
  const done = d.expense ? q().delExpense.run(at, by?.name || 'Аналитик', reason, d.id).changes === 1 : cancelMove(d.id, by, reason);
  if (!done) return false;
  d.opOff = Boolean(d.opId) && q().liveOfOp.get(d.opId, d.opId).n === 0
    && q().opOff.run(at, by?.name || 'Аналитик', reason, JSON.stringify({ quiet: true, replacedBy: d.next.ref }), d.opId).changes === 1;
  console.log(`Money entry ${d.ref} replaced by ${d.next.ref}`);
  return true;
}

/** Дубль расхода: записи ref и keep — одни и те же деньги под разными статьями. null — записи не те или уже отменены */
export function dupExpense(ref, keep) {
  const old = entry(ref);
  const next = entry(keep);
  if (!old || !next || old.deleted_at || next.deleted_at || old.date !== next.date || old.vehicle_id !== next.vehicle_id
    || old.amount !== next.amount || (old.currency || 'THB') !== (next.currency || 'THB') || q().closed.get(old.date.slice(0, 7))) return null;
  return { ...view(ref, old), dup: true, day: old.date, plate: old.plate || '', vehicleId: old.vehicle_id || null, opId: old.op_id || null,
    expense: true, dir: 'out', what: old.category, by: old.by_name || old.by_email || '', next: { ...view(keep, next), what: next.category } };
}

/** «↩ Отменить»: старая запись снова считается */
export function replacedUndo(d) {
  const row = entry(d.ref);
  if (!row?.deleted_at) return false;
  if (d.expense) q().undelExpense.run(d.id); else restoreMove(d.id);
  if (d.opOff) q().opOn.run(d.opId);
  return true;
}

const OK_MS = 7 * 86400000;
/** Запись вернули другим путём — не подтвердилось; неделя без возражений — подтвердилось */
export function replacedVerdict(d, appliedAt, now) {
  if (!entry(d.ref)?.deleted_at) return 'wrong';
  return now - Date.parse(appliedAt) > OK_MS ? 'ok' : null;
}

/** Номер действия Аналитика по записи («m174») — для кнопки «↩ Отменить» в «Финансах» */
export const replacedAction = (ref) => q().action.get(`repl:${ref}`)?.id || null;

/** Для журнала «Финансов»: заменённые записи за период [start, end) */
export function replacedRows(start, end) {
  return q().actions.all().map((a) => ({ ...parse(a.data, {}), actionId: a.id })).filter((d) => {
    const at = d.expense ? Date.parse(`${d.day}T12:00:00+07:00`) : Date.parse(d.at);
    return at >= start && at < end && entry(d.ref)?.deleted_at;
  });
}
