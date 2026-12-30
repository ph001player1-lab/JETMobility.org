/**
 * ============================================================================
 * Деньги по технике: оплаты из портала, отчёты группы с деньгами, расходы
 * ============================================================================
 * Одна выборка для двух мест:
 *   — «💰 Оплаты» в карточке техники (вся история по госномеру);
 *   — карточки брони, аренды и сервиса (каждая оплата — в своей карточке:
 *     по операции, событию или отчёту группы, иначе — по времени).
 * ============================================================================
 */
import * as db from './db.js';
import { activeMoves } from './cashMoves.js';
import { incomeNature } from './incomeNature.js';
import { moneyOf, currentRates, shareOf } from './finance.js';
import { plateKey } from './fleet.js';
import { refundParts, twinMap } from './moneyTwins.js';
import { joinNote } from './expenseNote.js';
import { changeOfExpense } from './changeGiven.js';

let groupRows = null;
const groupStmt = () => groupRows || (groupRows = db.raw.prepare(`SELECT m.id, m.ts, m.kind, m.author, m.author_name, m.text, m.data, p.plate, p.role FROM wa_message_plates p JOIN wa_messages m ON m.id = p.message_id
    WHERE m.kind IN ('booking', 'issue', 'extension', 'payment', 'return', 'changed') AND m.status != 'ignored' AND instr(COALESCE(m.text, ''), '[portal ') = 0
    ORDER BY m.ts DESC LIMIT 3000`));
let expenseRows = null;
// Таблица расходов создаётся в operations.js — запрос готовим при первом вызове
const expenseStmt = () => expenseRows || (expenseRows = db.raw.prepare('SELECT * FROM expenses WHERE deleted_at IS NULL AND (vehicle_id = ? OR plate = ?) ORDER BY id DESC LIMIT 200'));

/**
 * Все деньги по технике (новые сверху): { at, src: portal|group|expense, kind, category, thb (+ пришло, − ушло),
 * method, who, note, moveId?, opId?, eventId?, messageId?, expenseId?, dealAt? — время операции сотрудника, к которой
 * относится запись бухгалтера: по нему ищем карточку сделки }
 */
export function vehiclePayments(v) {
  const key = plateKey(v.plate);
  const items = [];
  const { byPortal, deskByIssue, issueByDesk } = twinMap();
  const moves = activeMoves();
  for (const m of moves) {
    // Запись без номера («Box», залог): машину назвала склейка с отчётом или выдачей в портале
    const found = !m.vehicle_id && !m.plate ? (byPortal.get(m.id) || issueByDesk.get(m.id))?.plate : null;
    if (m.vehicle_id !== v.id && plateKey(m.plate || found) !== key) continue;
    // Деньги за проданную машину — не оплата аренды
    if (m.kind === 'income' && m.category === 'other' && incomeNature(m.note, m.plate)?.nature === 'sale') continue;
    // Запись бухгалтера, которую подтверждает отчёт группы: показываем отметкой, в суммы не идёт (twin.counted)
    const t = byPortal.get(m.id);
    // Операция сотрудника в портале, деньги которой внесла бухгалтер: в суммы идут её записи
    const paid = deskByIssue.get(m.id);
    // …а её запись относится к той же сделке: предоплата — к брони, а не к аренде, которая идёт на машине сейчас
    const via = issueByDesk.get(m.id);
    const own = via && moves.find((x) => `pm${x.id}` === via.groupId);
    items.push({ at: m.at, src: 'portal', kind: own && own.kind !== 'issue' ? own.kind : m.kind, category: own?.kind === 'booking' ? 'rent' : m.category, thb: m.dir === 'in' ? m.thb : -m.thb, method: m.method, who: m.by_name || m.by_email, note: joinNote(m.note, m.said),
      moveId: m.id, opId: own?.op_id || m.op_id || null, eventId: own?.event_id || m.event_id || null, contractId: own?.contract_id || m.contract_id || null,
      ...(t ? { twin: { groupId: t.groupId, part: t.part, src: t.src, counted: Boolean(t.cover.moneyIn) } } : {}),
      ...(paid ? { twin: { portalId: paid[0].portalId, part: 'issue', src: paid[0].src, counted: true } } : {}), ...(via ? { viaIssue: true, dealAt: own?.at || null } : {}) });
  }
  for (const e of expenseStmt().all(v.id, v.plate)) {
    const change = changeOfExpense(e); // сдача клиенту — не расход машины
    items.push({ at: e.created_at, day: e.date, src: 'expense', kind: 'expense', category: change ? 'change' : e.category, ...(change ? { change } : {}), thb: -e.thb, method: e.method, who: e.by_name || e.by_email, note: [e.vendor, e.note].filter(Boolean).join(' — '), expenseId: e.id });
  }
  const { rates } = currentRates();
  for (const r of groupStmt().all()) {
    // «#5145 (changed from #4407)»: деньги отчёта — у новой машины
    if (plateKey(r.plate) !== key || (r.role === 'from' && r.kind !== 'changed')) continue;
    let m = null;
    try { m = moneyOf({ ...r, at: Date.parse(r.ts) }, rates); } catch { m = null; }
    if (!m) continue;
    // Два заказа в отчёте или пересадка в той же аренде: у машины — только её часть денег
    if (m.shares) {
      const x = shareOf(m, r.plate);
      m = { ...m, revenue: x.revenue, deposit: x.deposit, moneyIn: x.moneyIn, debt: x.debt, prepaid: x.moneyIn ? Math.min(m.prepaid, x.moneyIn) : 0 };
    } else if (m.plates.length > 1) {
      // Две машины одним заказом («500 usd + 40,000 rub» за обе): каждой — равная доля, как в «Деньгах машины» и «Финансах»
      const part = m.plates.filter((p) => plateKey(p.plate) === key).length / m.plates.length;
      if (part) m = { ...m, revenue: m.revenue * part, deposit: m.deposit * part, moneyIn: m.moneyIn * part, debt: m.debt * part, prepaid: m.prepaid * part };
    }
    // Залог вернули, и бухгалтер это записала: её запись в списке уже есть — отчёт только подтверждает её, в суммы не идёт.
    // В отчёте на две машины у каждой — свой залог
    const parts = refundParts(r, m);
    const mine = parts.filter((x) => plateKey(x.own) === key);
    const paid = mine.filter((x) => x.twin).reduce((s, x) => s + x.thb, 0);
    const back = mine.filter((x) => !x.twin).reduce((s, x) => s + x.thb, 0);
    if (paid) {
      items.push({ at: r.ts, src: 'group', kind: r.kind, category: 'deposit', thb: -paid, method: m.outCash ? 'cash' : 'transfer', who: r.author_name || r.author, note: '', messageId: r.id,
        twin: { portalId: mine.find((x) => x.twin).twin.portalId, part: 'returned', counted: true } });
    }
    const thb = (m.moneyIn || 0) - back;
    if (!thb && !m.deposit && !m.prepaid) continue;
    items.push({ at: r.ts, src: 'group', kind: r.kind, category: m.deposit && !m.revenue ? 'deposit' : 'rent', thb: thb || m.prepaid || 0, method: m.cashLike ? 'cash' : m.transferLike ? 'transfer' : null,
      who: r.author_name || r.author, note: [m.revenue ? `выручка ${Math.round(m.revenue)}` : '', m.deposit ? `залог ${Math.round(m.deposit)}` : '', back ? `выдано ${Math.round(back)}` : ''].filter(Boolean).join(' · '), messageId: r.id,
      // Отчёт о выдаче другой машины этой же аренды (на эту клиент пересел позже): карточку ищем по нему (deals.js)
      ...(r.role === 'later' ? { later: true } : {}),
      // Оплачено за аренду по отчёту: выручка без долга клиента (залог сюда не входит)
      rentPaid: Math.max(0, Math.round((m.revenue || 0) - (m.debt || 0))) });
  }
  items.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return items;
}
