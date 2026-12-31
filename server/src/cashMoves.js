/**
 * ============================================================================
 * Деньги из портала (касса портала): приход и выдача денег не по чеку
 * ============================================================================
 * Оплата продления, аренды при выдаче по договору, предоплата брони, приход,
 * залог, возврат залога и предоплаты. Расходы по чекам — отдельно (expenses).
 * Каждая запись знает свою операцию (op_id) или событие выдачи по договору
 * (event_id): по ним операцию отменяют. Ничего не удаляется — отменённая
 * запись помечается (deleted_at, кто и почему) и в «Финансах» не считается.
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError } from './http.js';
import { getVehicle } from './fleetStore.js';
import { currentRates } from './finance.js';
import { PAY_METHODS } from './expenseCategories.js';
import { currentOpId } from './opContext.js';
import { RENT_CATEGORIES } from './payCategories.js';
import { incomeNature } from './incomeNature.js';

const q = {
  add: db.raw.prepare(`INSERT INTO cash_moves (at, dir, kind, category, amount, currency, thb, method, plate, vehicle_id, contract_id, party, note, by_email, by_name, op_id, event_id, said)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  all: db.raw.prepare('SELECT * FROM cash_moves WHERE deleted_at IS NULL ORDER BY at'),
  one: db.raw.prepare('SELECT * FROM cash_moves WHERE id = ?'),
  ofOp: db.raw.prepare('SELECT * FROM cash_moves WHERE op_id = ? ORDER BY id'),
  ofEvent: db.raw.prepare('SELECT * FROM cash_moves WHERE event_id = ? ORDER BY id'),
  del: db.raw.prepare('UPDATE cash_moves SET deleted_at = ?, deleted_by = ?, deleted_reason = ? WHERE id = ? AND deleted_at IS NULL'),
  undel: db.raw.prepare('UPDATE cash_moves SET deleted_at = NULL, deleted_by = NULL, deleted_reason = NULL WHERE id = ?'),
  update: db.raw.prepare('UPDATE cash_moves SET amount = ?, currency = ?, thb = ?, method = ?, note = ?, category = ?, edited_at = ? WHERE id = ?')
};

const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const num = (v) => { const n = Number(String(v ?? '').replace(/[\s,]/g, '')); return Number.isFinite(n) ? n : null; };

function thbOf(amount, currency) {
  const rate = currency === 'THB' ? 1 : currentRates().rates[currency];
  if (!rate) throw new HttpError(400, 'bad_currency');
  return Math.round(amount * rate);
}

/** Способ оплаты из свободного текста договора («наличными», «перевод», «card»…) */
export function methodFromText(s) {
  const v = String(s || '').toLowerCase();
  if (/нал|cash|เงินสด/.test(v)) return 'cash';
  if (/карт|card|บัตร/.test(v)) return 'card';
  if (/перев|transfer|bank|банк|โอน|qr|promptpay/.test(v)) return 'transfer';
  return null;
}

/**
 * Деньги в кассу портала: dir in|out; бат — по курсу; m.at — время (ISO), если не сейчас.
 * Возвращает { id, thb, amount, currency }.
 * Операцию берёт из выполняемой «＋ Операция» (или m.opId), событие выдачи — m.eventId.
 * m.note — за что деньги: по его словам правила решают, выручка это или предоплата. m.said — рассказ с первого шага
 * («Что произошло»): хранится отдельно, чтобы свободный текст не сбивал эти правила; по нему видно, на чей счёт перевели.
 */
export function addCashMove(m, staff) {
  const amount = num(m.amount);
  if (!(amount > 0)) throw new HttpError(400, 'bad_amount');
  const currency = /^[A-Z]{3}$/.test(String(m.currency || '')) ? m.currency : 'THB';
  // m.thb — сумма в батах уже согласована с клиентом (предоплата 3 200 ฿, пришла рублями): курс её не меняет
  const thb = num(m.thb) > 0 ? Math.round(num(m.thb)) : thbOf(amount, currency);
  const vehicle = m.vehicleId ? getVehicle(m.vehicleId) : null;
  // Время записи — сейчас; деньги за прошлый день («＋ Операция» с датой) — полдень того дня
  const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(String(m.at || '')) ? m.at : new Date().toISOString();
  const method = PAY_METHODS.includes(m.method) ? m.method : null;
  const id = Number(q.add.run(at, m.dir, m.kind, m.category, amount, currency, thb,
    method, vehicle?.plate || m.plate || null, vehicle?.id || null, Number(m.contractId) || null,
    text(m.party, 80) || null, text(m.note, 300) || null, staff.email, staff.name || staff.email,
    Number(m.opId) || currentOpId(), Number(m.eventId) || null, text(m.said, 300) || null).lastInsertRowid);
  console.log(`Cash move #${id}: ${m.dir} ${amount} ${currency} ${m.kind}/${m.category} by ${staff.email}`);
  // Способ оплаты и статья — для копии бухгалтеру («… (cash)»)
  return { id, thb, amount, currency, method, category: m.category };
}

export const moveById = (id) => q.one.get(Number(id) || 0) || null;
export const movesOfOp = (opId) => q.ofOp.all(Number(opId) || 0);
export const movesOfEvent = (eventId) => q.ofEvent.all(Number(eventId) || 0);
export const activeMoves = () => q.all.all();

/** Отменить запись (не удаляя): в «Финансах» её больше нет */
export function cancelMove(id, staff, reason = null) {
  const r = q.del.run(new Date().toISOString(), staff.name || staff.email, text(reason, 200) || null, Number(id));
  if (r.changes) console.log(`Cash move #${id} cancelled by ${staff.email}`);
  return r.changes > 0;
}
export const restoreMove = (id) => q.undel.run(Number(id));

/** Поменять сумму, способ, заметку, статью — запись остаётся той же */
export function updateMove(id, { amount, currency, method, note, category }) {
  const row = moveById(id);
  if (!row) throw new HttpError(404, 'not_found');
  const a = amount === undefined ? row.amount : num(amount);
  if (!(a > 0)) throw new HttpError(400, 'bad_amount');
  const cur = currency && /^[A-Z]{3}$/.test(currency) ? currency : row.currency;
  q.update.run(a, cur, thbOf(a, cur), method === undefined ? row.method : (PAY_METHODS.includes(method) ? method : null),
    note === undefined ? row.note : (text(note, 300) || null), category || row.category, new Date().toISOString(), row.id);
  return moveById(id);
}

/**
 * Деньги из портала — строками, как отчёты группы, для «Финансов» (выручка, касса у сотрудников,
 * залоги): row.m — уже посчитанное (как moneyOf отчёта).
 * m.prepaid — предоплата брони: бронь в портале или «Booking» бухгалтера. Деньги пришли, а выручкой станут
 * при выдаче (earnedPrepaidRows или полная цена в отчёте группы). Возврат предоплаты её уменьшает,
 * и наличные того, кто вернул, — тоже (это не «возврат залога»).
 * m.own — свои деньги (со счёта компании в кассу), m.sale — продажа техники: пришли, но это не
 * выручка (incomeNature.js); m.salePlate — какая техника.
 */
export function portalMoneyRows() {
  return q.all.all().map((r) => {
    // Способ не указан (старые записи) — наличные, как в Daily Report бухгалтера
    const cash = r.method === 'cash' || !r.method;
    const inn = r.dir === 'in';
    const back = !inn && r.kind === 'booking_refund' ? r.thb : 0;
    const other = r.kind === 'income' && r.category === 'other' ? incomeNature(r.note, r.plate) : null;
    const prepaid = inn && (r.kind === 'booking' || other?.nature === 'booking') ? r.thb : -back;
    const rent = inn && !prepaid && (r.kind === 'extension' || RENT_CATEGORIES.has(r.category)) ? r.thb : 0;
    // Всё остальное, кроме залога, — доп. услуги (доставка, мойка, штраф… — статьи из «Настроек»)
    const extras = inn && !prepaid && !rent && !other && r.category !== 'deposit' ? r.thb : 0;
    const deposit = inn && r.category === 'deposit' ? r.thb : 0;
    const moneyIn = inn ? r.thb : back ? -back : 0;
    const at = Date.parse(r.at);
    return {
      id: `pm${r.id}`, ts: r.at, at, portal: true, kind: inn || back ? (r.kind === 'extension' ? 'extension' : 'payment') : 'return',
      author: r.by_name || r.by_email, author_name: r.by_name || r.by_email, email: r.by_email || null, text: '', data: '{}',
      // Откуда запись: выдача по договору ('issue'), приход бухгалтера ('income')… — см. issueTwins в moneyTwins.js
      op: r.kind, contractId: r.contract_id || null, eventId: r.event_id || null,
      // Статья и сумма записи (как внесли) — для денег одной машины (vehicleMoney.js)
      category: r.category, note: r.note || '', said: r.said || '', gross: inn ? r.thb : -r.thb,
      m: {
        revenue: rent + extras, rent, extras, own: other?.nature === 'own' ? r.thb : 0, sale: other?.nature === 'sale' ? r.thb : 0, salePlate: other?.plate || null, moneyIn, inCash: moneyIn && cash ? [{ currency: r.currency, amount: inn ? r.amount : -r.amount }] : [],
        cashLike: cash, transferLike: !cash, cashIn: moneyIn && cash ? moneyIn : 0, inCur: inn ? [{ currency: r.currency || 'THB', amount: r.amount }] : [],
        moneyOut: inn || back ? 0 : r.thb, outCur: inn || back ? [] : [{ currency: r.currency || 'THB', amount: r.amount }], outCash: !inn && !back && cash, deposit, returnDeposit: 0, left: 0, debt: 0, debtNote: null, toReceive: 0, toReturn: 0,
        bookingTotal: 0, prepaid, receiver: r.by_name || r.by_email, plates: r.plate ? [{ plate: r.plate, model: null }] : [], from: null, to: null, keys: {}
      }
    };
  });
}

/**
 * Строка «предоплата стала выручкой»: денег в этот день не пришло — они пришли раньше (m.prepaidUsed).
 * r — { at, thb, plate, by_name, by_email }; early — почему: 'issued' (выдали) или 'kept' (бронь отменили, деньги остались)
 */
export const earnedRow = (id, r, early, note) => ({
  id, ts: r.at, at: Date.parse(r.at), portal: true, kind: 'payment', op: 'earned', early, category: 'rent', note, gross: r.thb,
  author: r.by_name || r.by_email || null, author_name: r.by_name || r.by_email || null, email: r.by_email || null, text: '', data: '{}', contractId: null, eventId: null,
  m: {
    revenue: r.thb, rent: r.thb, extras: 0, own: 0, sale: 0, salePlate: null, moneyIn: 0, inCash: [], cashLike: false, transferLike: false, cashIn: 0, inCur: [],
    moneyOut: 0, outCur: [], outCash: false, deposit: 0, returnDeposit: 0, left: 0, debt: 0, debtNote: null, toReceive: 0, toReturn: 0,
    bookingTotal: 0, prepaid: 0, prepaidUsed: r.thb, receiver: null, plates: r.plate ? [{ plate: r.plate, model: null }] : [], from: null, to: null, keys: {}
  }
});

let earnedQ = null;
/**
 * Предоплата брони портала стала выручкой: машину выдали по договору портала (в оплату при выдаче предоплата не входит)
 * или бронь отменили, а предоплату оставили себе. Выдачу отчётом группы здесь не считаем: в нём и так полная цена.
 * Отменённые брони из группы, Автопроката и записей бухгалтера — keptPrepaidRows (keptPrepay.js).
 */
export function earnedPrepaidRows() {
  earnedQ ||= {
    issued: db.raw.prepare(`SELECT d.id, d.number, CAST(json_extract(d.data, '$.prepaid') AS REAL) AS thb, MIN(e.at) AS at, e.plate, e.by_name, e.by_email
      FROM documents d JOIN vehicle_events e ON e.doc_id = d.id AND e.kind = 'rent' AND e.undone_at IS NULL
      WHERE d.kind = 'contract' AND d.event_id IS NOT NULL AND CAST(json_extract(d.data, '$.prepaid') AS REAL) > 0
        AND json_extract(d.data, '$.group.issuedAt') IS NULL GROUP BY d.id`),
    kept: db.raw.prepare(`SELECT o.id, o.state_at AS at, SUM(CASE WHEN m.dir = 'in' THEN m.thb ELSE -m.thb END) AS thb, MAX(m.plate) AS plate, o.state_by AS by_name
      FROM op_drafts o JOIN cash_moves m ON m.op_id = o.id AND m.deleted_at IS NULL AND m.kind IN ('booking', 'booking_refund')
      WHERE o.state = 'cancelled' AND o.state_at IS NOT NULL AND COALESCE(json_extract(o.state_info, '$.mode'), '') != 'moved' GROUP BY o.id HAVING thb >= 1`)
  };
  return [...earnedQ.issued.all().map((r) => earnedRow(`earned:doc${r.id}`, r, 'issued', `предоплата брони вошла в аренду · ${r.number}`)),
    ...earnedQ.kept.all().map((r) => earnedRow(`earned:op${r.id}`, r, 'kept', 'предоплата отменённой брони осталась у компании'))];
}
