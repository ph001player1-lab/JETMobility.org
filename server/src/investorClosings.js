/**
 * ============================================================================
 * Закрытая сверка с инвестором (решение владельца 01.01.2027)
 * ============================================================================
 * Сверились — нажали «Закрыть сверку»: отчёт с прошлой сверки по этот день запоминается целиком (листы, Excel, остаток) и больше
 * не меняется, а новый расчёт начинается со следующего дня с этим остатком. Текущие цифры — только в портале; в Google-таблице
 * инвестора каждая сверка — отдельная вкладка (investorBook.js: closingTab, pushClosings).
 *
 *   settle: carry — остаток перешёл дальше; paid — рассчитались: остаток ноль, наша выплата записана последним днём сверки.
 *   Не закрываем, если инвестору засчитали аренды больше, чем стоил договор (пересадка, залог в аренде): владелец видит, где и
 *   сколько, и может закрыть «как есть» — тогда force.
 *   Запись за закрытые дни пришла позже — в остаток она не попадёт. Сумму таких записей показываем владельцу (drift): отменить
 *   сверку и закрыть заново или оставить. Отменить можно только последнюю.
 *
 *   GET  /api/staff/finance/investors/closing/preview?id=&day=  — что получится (владелец, админ)
 *   GET  /api/staff/finance/investors/closing?id=               — Excel закрытой сверки (и сам инвестор — свою)
 *   POST /api/staff/finance/investors/closing       { id, day, settle, force }
 *   POST /api/staff/finance/investors/closing/undo  { id }
 * ============================================================================
 */

import zlib from 'node:zlib';
import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { dayOf } from './vehicleMoney.js';
import { swapExcess } from './investorLedger.js';
import { writeBook } from './xlsxBook.js';
import { balanceOn, setChecked, settlePayout, reportPeople, termsOf, monthsBetween, needBoss } from './investor.js';
import { bookData, bookSheets, closingTab, setClosings, refreshInvestorSheet, investorSheetInfo } from './investorBook.js';
import { nowIso } from './util.js';

const DAY_MS = 86400000;
const nextDay = (iso, n = 1) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const isIso = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v));
const dmy = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

let Q = null;
const q = () => Q || (Q = {
  of: db.raw.prepare('SELECT id, staff_id, from_day, day, opening, earned, paid, balance, settle, payout_id, was_checked, was_opening, sheet_gid, by_name, at, undone_at FROM investor_closings WHERE staff_id = ? ORDER BY day, id'),
  one: db.raw.prepare('SELECT * FROM investor_closings WHERE id = ?'),
  book: db.raw.prepare('SELECT book FROM investor_closings WHERE id = ?'),
  add: db.raw.prepare(`INSERT INTO investor_closings (staff_id, from_day, day, opening, earned, paid, balance, settle, was_checked, was_opening, book, excel, by_email, by_name, at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  setPayout: db.raw.prepare('UPDATE investor_closings SET payout_id = ? WHERE id = ?'),
  dropPayout: db.raw.prepare('DELETE FROM investor_payouts WHERE id = ?'),
  placed: db.raw.prepare('UPDATE investor_closings SET sheet_gid = ?, sheet_at = ? WHERE id = ?'),
  forget: db.raw.prepare('UPDATE investor_closings SET sheet_gid = NULL, sheet_at = NULL WHERE staff_id = ?'),
  undo: db.raw.prepare('UPDATE investor_closings SET undone_at = ?, undone_by = ? WHERE id = ?')
});

const rowsOf = (staffId) => q().of.all(Number(staffId) || 0);
const lastOf = (staffId) => rowsOf(staffId).filter((c) => !c.undone_at).at(-1) || null;

setClosings({
  of: rowsOf,
  book: (c) => JSON.parse(zlib.gunzipSync(q().book.get(c.id).book).toString('utf8')),
  placed: (id, gid) => q().placed.run(gid ?? null, gid ? nowIso() : null, id),
  forget: (staffId) => q().forget.run(staffId),
  // Ещё не в таблице: новая сверка без вкладки или отменённая с вкладкой
  waiting: (staffId) => rowsOf(staffId).some((c) => (c.undone_at ? c.sheet_gid : !c.sheet_gid))
});

/** На сколько записи за уже закрытые дни изменили бы остаток: пришёл поздний отчёт или поправили старый */
function driftOf(person, c, now) {
  const then = { ...person, investorCheckedOn: c.was_checked, investorOpening: c.was_opening || 0 };
  const paid = c.settle === 'paid' && c.payout_id ? c.balance : 0;
  return Math.round(balanceOn(then, c.day, now).balance + paid - c.balance);
}

/** Закрытые сверки инвестора, новые сверху. full — владельцу и админу: кто закрыл, что изменилось после, можно ли отменить */
export function closingsOf(staffId, { full = false, now = Date.now() } = {}) {
  const list = rowsOf(staffId).filter((c) => !c.undone_at);
  const last = list.at(-1);
  const person = full && last ? reportPeople().find((p) => p.id === Number(staffId)) : null;
  const link = list.length ? investorSheetInfo(Number(staffId)).link : null;
  return list.map((c) => ({
    id: c.id, from: c.from_day, day: c.day, balance: c.balance, settle: c.settle, sheet: link && c.sheet_gid ? `${link}#gid=${c.sheet_gid}` : null,
    ...(full ? { by: c.by_name || '', at: c.at, ...(c === last ? { last: true, drift: person ? driftOf(person, c, now) : 0 } : {}) } : {})
  })).reverse();
}

const personOf = (id) => {
  const person = reportPeople().find((p) => p.id === Number(id));
  if (!person) throw new HttpError(404, 'unknown_investor');
  return person;
};

/** Где инвестору засчитали аренды больше договора: пересадки, о которых сверка не знала, и находки ночной проверки */
async function excessOf(person, from, day, now) {
  const cars = new Map(monthsBetween(from, day).flatMap((m) => termsOf(person, m)).map((t) => [t.plate, t]));
  const out = [...cars.values()].flatMap((t) => swapExcess(t.plate, from, day).map((x) => ({ plate: t.plate, model: t.model, from: x.from, to: x.to, thb: Math.round(x.thb) })));
  const { rentOver } = await import('./sanityCheck.js');
  for (const x of rentOver(now)) {
    const t = [...cars.values()].find((y) => y.plate === x.plate);
    if (t && x.vars.from >= from && x.vars.from <= day && !out.some((y) => y.plate === x.plate && y.from === x.vars.from)) out.push({ plate: t.plate, model: t.model, from: x.vars.from, to: x.vars.to, thb: x.vars.sum - x.vars.cost });
  }
  return out;
}

/** Что получится, если закрыть сверку этим днём. Плохой день — ошибка словами */
export async function previewClosing(id, day, now = Date.now()) {
  const person = personOf(id);
  const today = dayOf(now);
  if (!isIso(day)) throw new HttpError(400, 'bad_day');
  // Сегодняшний день ещё не закончился: деньги за него могут прийти после закрытия
  if (day >= today) throw new HttpError(400, 'day_not_over');
  const b = balanceOn(person, day, now);
  if (b.start > day) throw new HttpError(400, 'day_closed');
  return { person, day, from: b.start, ...b, excess: await excessOf(person, b.start, day, now) };
}

/** Закрыть сверку. Всё или ничего: отчёт и Excel готовы раньше, чем меняется остаток инвестора */
export async function closeReconciliation({ id, day, settle = 'carry', force = false }, by = {}, now = Date.now()) {
  const x = await previewClosing(id, day, now);
  if (x.excess.length && !force) throw new HttpError(409, 'rent_over');
  const way = settle === 'paid' && x.balance ? 'paid' : 'carry';
  const sheets = await bookSheets({ from: x.from, to: day, id: x.person.id }, now);
  const data = await bookData({ from: x.from, to: day, id: x.person.id }, now);
  const tab = closingTab(data, { ...x, settle: way }, now);
  const excel = await writeBook([tab, ...sheets], now);
  const book = zlib.gzipSync(JSON.stringify({ tab, sheets }));
  db.raw.exec('BEGIN');
  try {
    const closing = Number(q().add.run(x.person.id, x.from, day, x.opening, x.earned, x.paid, x.balance, way, x.person.investorCheckedOn || null, x.person.investorOpening || null, book, excel, by.email || null, by.name || by.email || null, nowIso()).lastInsertRowid);
    if (way === 'paid' && x.balance > 0) q().setPayout.run(settlePayout(x.person.id, x.balance, day, by), closing);
    setChecked(x.person.id, nextDay(day), way === 'paid' ? 0 : x.balance);
    db.raw.exec('COMMIT');
    console.log(`Investor #${x.person.id}: reconciliation closed on ${day} (${way})`);
    return { id: closing, staffId: x.person.id, day, from: x.from, balance: x.balance, settle: way };
  } catch (err) { db.raw.exec('ROLLBACK'); throw err; }
}

/** Отменить последнюю сверку: остаток и день — как до неё, выплата из неё удаляется. Отчёт остаётся в базе, вкладка помечается */
export function undoClosing(id, by = {}) {
  const c = q().one.get(Number(id) || 0);
  if (!c || c.undone_at) throw new HttpError(404, 'unknown_closing');
  if (lastOf(c.staff_id)?.id !== c.id) throw new HttpError(409, 'not_last');
  db.raw.exec('BEGIN');
  try {
    if (c.payout_id) q().dropPayout.run(c.payout_id);
    setChecked(c.staff_id, c.was_checked, c.was_opening);
    q().undo.run(nowIso(), by.email || by.name || 'portal', c.id);
    db.raw.exec('COMMIT');
  } catch (err) { db.raw.exec('ROLLBACK'); throw err; }
  console.log(`Investor #${c.staff_id}: reconciliation of ${c.day} undone`);
  return { staffId: c.staff_id };
}

/* ------------------------------------------------------------ Маршруты */

const plain = ({ person, ...x }) => x;

export async function closingPreviewRoute(staff, req, res, url) {
  needBoss(staff);
  sendJson(res, 200, plain(await previewClosing(url.searchParams.get('id'), url.searchParams.get('day'))));
}

export async function closingRoute(staff, req, res) {
  needBoss(staff);
  const body = await readJson(req);
  const r = await closeReconciliation({ id: body.id, day: body.day, settle: body.settle, force: body.force === true }, staff);
  // Вкладка — следом: Google ответил ошибкой — таблица допишется сама, сверка уже закрыта
  refreshInvestorSheet(Date.now(), r.staffId);
  sendJson(res, 200, { ok: true, ...r });
}

export async function closingUndoRoute(staff, req, res) {
  needBoss(staff);
  const { staffId } = undoClosing((await readJson(req)).id, staff);
  refreshInvestorSheet(Date.now(), staffId);
  sendJson(res, 200, { ok: true });
}

/** Excel закрытой сверки: владельцу, админу и самому инвестору */
export async function closingExcel(staff, req, res, url) {
  const c = q().one.get(Number(url.searchParams.get('id')) || 0);
  const own = c && !c.undone_at && Number(staff.staffId) === c.staff_id && (staff.investorPercent ?? null) !== null;
  if (!own && !isOwnerOrAdmin(staff)) throw new HttpError(c ? 403 : 404, c ? 'no_section_access' : 'unknown_closing');
  if (!c) throw new HttpError(404, 'unknown_closing');
  const body = Buffer.from(c.excel);
  const person = reportPeople().find((p) => p.id === c.staff_id);
  const name = `Сверка ${dmy(c.day)}${person ? ` – ${person.name}` : ''}.xlsx`;
  res.writeHead(200, {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Length': body.length, 'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="reconciliation.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}`
  });
  res.end(body);
}
