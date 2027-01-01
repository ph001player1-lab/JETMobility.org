/**
 * ============================================================================
 * Сверенный расчёт машин инвесторов за прошлые месяцы
 * ============================================================================
 * До рабочей группы и портала деньги писали в кассу, часто без номера, с опечатками, а при пересадке клиента вся
 * аренда оставалась на первой машине. Эти месяцы сверены вручную и лежат в таблице investor_ledger построчно.
 *
 * Настройка investors.ledger = { from, to, plates, questions, skipped, by }: за эти дни у машин из plates аренда, расходы
 * инвестора и кредиты — только из таблицы; допы и наши расходы (мойка, топливо, такси) — как обычно. После to —
 * сами, по записям портала и группы (vehicleMoney.js), а пересадки — по дням (swapShares.js). Поэтому поправка старого отчёта сверенный месяц не меняет.
 *
 * skipped — записи бухгалтера об аренде, ремонте, страховке и кредите, которые в расчёт не вошли: [{ plate, day, cat, thb, text,
 * why }]; вместе с origin и was строк они дают лист «Сравнение с бухгалтером» (investorBook.js).
 *
 * Строк и условий в коде нет: репозиторий открытый. Их передаёт разовая правка, зашифрованными ключом сервера.
 * ============================================================================
 */

import * as db from './db.js';
import { canonKey } from './plateAlias.js';
import { vehicleEvents, startOf, dayOf } from './vehicleMoney.js';
import { swapMoves, pairedMoves, quietSwaps, withQuiet } from './swapShares.js';
import { bankCosts, loanPlan, planPayments } from './loanPlan.js';

const NOON = 12 * 3600000;
const TYPES = new Set(['rent', 'cost', 'loan']);
// Строка вида loan — запись кассы для сверки, в расчёт не входит; платёж по кредиту, который вычитаем, — расход cost/loan
const CATS = new Set(['repair', 'insurance', 'tax', 'loan']);
// В «не вошло в расчёт» бывает и аренда: залог, который в кассе записали арендой
const SKIP_CATS = new Set([...CATS, 'rent']);
// Известен только месяц платежа («день в списке не указан»): в отчётах — «11.2025», а не выдуманное 1-е число (вопрос владельца 29.12)
const NO_DAY = /день[^·.]* не указан/i;
const ORIGINS = new Set(['acc', 'own', 'group']);
const isIso = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

const q = {
  rows: db.raw.prepare('SELECT * FROM investor_ledger WHERE plate_key = ? ORDER BY day, id'),
  all: db.raw.prepare('SELECT * FROM investor_ledger ORDER BY day, id'),
  changes: db.raw.prepare('SELECT total_changes() AS n'),
  returns: db.raw.prepare(`SELECT m.id, m.ts, p.plate, CASE WHEN json_valid(m.data) THEN json_extract(m.data, '$.fields.contact') END contact FROM wa_messages m
    JOIN wa_message_plates p ON p.message_id = m.id AND p.role = 'main'
    WHERE m.kind = 'return' AND m.repeat_of IS NULL AND m.status != 'ignored' AND instr(COALESCE(m.text, ''), '[portal ') = 0 ORDER BY m.ts`),
  clear: db.raw.prepare('DELETE FROM investor_ledger'),
  add: db.raw.prepare('INSERT INTO investor_ledger (plate_key, day, type, cat, thb, date_from, date_to, text, note, mark, origin, was) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
};

/** Какие дни и машины сверены: { from, to, plates: Set, questions, skipped } или null */
export function ledgerInfo() {
  try {
    const x = JSON.parse(db.getSetting('investors.ledger') || 'null');
    return x && isIso(x.from) && isIso(x.to) ? { ...x, plates: new Set(x.plates || []), questions: x.questions || [], skipped: x.skipped || [] } : null;
  } catch { return null; }
}

/** С какого дня показываем расчёт владельцу и админу: сверенные месяцы бывают раньше начала договора */
export const reportStart = () => ledgerInfo()?.from || null;

/**
 * Записать сверенный расчёт целиком (прежний заменяется). Строка с неизвестным видом, датой вне периода или без
 * суммы, аренда без даты начала — ошибка: лучше не записать ничего, чем записать часть. rows: [{ plate, day, type, cat, thb, from, to, text, note, mark, origin, was }]
 */
export function saveLedger({ from, to, rows, questions = [], skipped = [], by = '' }) {
  if (!isIso(from) || !isIso(to) || from > to || !rows?.length) throw new Error('bad ledger period');
  for (const r of rows) {
    const ok = canonKey(r.plate) && isIso(r.day) && r.day >= from && r.day <= to && TYPES.has(r.type) && Number.isFinite(r.thb) && r.thb !== 0 && (r.type !== 'cost' || CATS.has(r.cat)) && (!r.origin || ORIGINS.has(r.origin)) && (r.was === null || r.was === undefined || Number.isFinite(r.was));
    if (!ok) throw new Error(`bad ledger row: ${r.day} ${r.type} ${r.cat || ''}`);
    // Аренда без даты начала — деньги, для которых не нашлось самой аренды: так в неё попал залог (31.12)
    if (r.type === 'rent' && !(isIso(r.from) && (!r.to || (isIso(r.to) && r.to >= r.from)))) throw new Error(`bad ledger rent dates: ${r.day}`);
  }
  for (const r of skipped) if (!(canonKey(r.plate) && isIso(r.day) && r.day >= from && r.day <= to && SKIP_CATS.has(r.cat) && r.thb > 0)) throw new Error(`bad ledger skipped row: ${r.day}`);
  const plates = [...new Set(rows.map((r) => canonKey(r.plate)))];
  db.raw.exec('BEGIN');
  try {
    q.clear.run();
    for (const r of rows) q.add.run(canonKey(r.plate), r.day, r.type, r.type === 'cost' ? r.cat : null, r.thb, r.from || null, r.to || null, r.text || null, r.note || null, r.mark || null, r.origin || null, r.was ?? null);
    db.setSetting('investors.ledger', JSON.stringify({ from, to, plates, questions, skipped, by, at: new Date().toISOString() }));
    db.raw.exec('COMMIT');
  } catch (err) { db.raw.exec('ROLLBACK'); throw err; }
  return { rows: rows.length, plates: plates.length };
}

const merged = new WeakMap();

// Карточки аренд (deals.js: rentCardsBetween) подключает staffPortal.js: прямой импорт замкнул бы модули в круг
let rentCards = null;
export const setRentCards = (fn) => { rentCards = fn; };

const phoneTail = (s) => { const d = String(s || '').replace(/\D/g, ''); return d.length >= 7 ? d.slice(-9) : ''; };
/** Возвраты по отчётам группы: какую машину, какой клиент и когда вернул */
const returnsNow = () => q.returns.all().map((r) => ({ id: r.id, key: canonKey(r.plate), phone: phoneTail(r.contact), day: dayOf(Date.parse(r.ts)) })).filter((r) => r.phone);

/** Все аренды отрезками по дням: [{ id, phone, segments: [{ key, from, to }] }] */
function allCards() {
  if (!rentCards) return [];
  return rentCards(0, Date.now() + 400 * 86400000).map((c) => {
    const segments = [];
    for (const p of c.parts) {
      const k = canonKey(p.v.plate);
      const [from, to] = [dayOf(p.span.from), dayOf(Math.max(p.span.from, p.span.to - 1))];
      const prev = segments[segments.length - 1];
      if (prev?.key === k) { if (to > prev.to) prev.to = to; } else segments.push({ key: k, from, to });
    }
    return { id: c.id, phone: phoneTail(c.client?.phone), segments };
  });
}

/** Пересадки без отчёта, у которых день неизвестен: поделить аренду нельзя — это видит ночная проверка */
export const unclearSwaps = (since) => quietSwaps(allCards(), returnsNow()).filter((x) => !x.day && x.back >= since);

// Пока в базу ничего не записали, аренды те же: отчёт по всем машинам не собирает их заново для каждой
let cards = null;
const CARDS_MS = 60 * 1000;

/** Аренды, где была эта машина, — вместе с пересадками, о которых отчёта не было */
function cardsOf(key) {
  try {
    const n = q.changes.get().n;
    if (!cards || cards.n !== n || cards.fn !== rentCards || Date.now() - cards.at > CARDS_MS) {
      const all = allCards();
      cards = { n: q.changes.get().n, fn: rentCards, at: Date.now(), list: withQuiet(all, quietSwaps(all, returnsNow())) };
    }
    return cards.list.filter((c) => c.segments.some((s) => s.key === key));
  } catch (err) { console.error('Swap shares failed:', err.message); return []; }
}

/** С этого дня обратная пересадка считается только вместе с первой; прежние расчёты не меняем (решение владельца 01.01.2027) */
const PAIRS_FROM = '2027-01-01';

/** Пересадки машины: { rows — что прибавить и вычесть, extra — дни, которые сверка уже оплатила целиком } */
function swapsOf(key, info) {
  const inside = (x) => Boolean(info) && x.day >= info.from && x.day <= info.to;
  const rents = info ? q.rows.all(key).filter((r) => r.type === 'rent') : [];
  // Сверка знала о пересадке: в таблице за дни этой оплаты есть строка «Пересадка» или «Поделено»
  const known = (x) => rents.some((r) => ['swap', 'split'].includes(r.mark) && r.date_from <= x.paid.to && (r.date_to || r.date_from) >= x.paid.from);
  return pairedMoves(swapMoves(key, cardsOf(key), vehicleEvents), inside, known, PAIRS_FROM);
}

/** Аренда сверх договора из-за пересадки, которой сверка не знала: [{ plate, day, from, to, thb }] за [from, to] */
export function swapExcess(plate, from, to) {
  const key = canonKey(plate);
  const info = ledgerInfo();
  if (!key || !info?.plates.has(key)) return [];
  const { rows, extra } = swapsOf(key, info);
  return extra.filter((x) => rows.includes(x) && x.thb > 0 && x.day >= from && x.day <= to).map((x) => ({ plate, day: x.day, from: x.paid.from, to: x.paid.to, thb: x.thb }));
}

/** Деньги машины: сверенные дни — из таблицы, остальные — по записям портала и группы. Вид — как у vehicleEvents() */
export function moneyEvents(plate) {
  const live = vehicleEvents(plate);
  // vehicleEvents() отдаёт тот же объект, пока в базу ничего не записали, — и наш расчёт до тех пор тот же
  if (merged.has(live)) return merged.get(live);
  const key = canonKey(plate);
  const info = ledgerInfo();
  let out = live;
  const checked = Boolean(key && info?.plates.has(key));
  const inside = (x) => checked && x.day >= info.from && x.day <= info.to;
  // Клиент пересел: часть аренды — другой машине. В сверенных месяцах пересадки уже учтены
  const swaps = key ? swapsOf(key, checked ? info : null).rows : [];
  if (swaps.length) {
    const rows = swaps.map((x) => ({ at: startOf(x.day) + NOON, day: x.day, type: 'rent', cat: 'rent', thb: x.thb, from: x.from, to: x.to, kind: 'swap', text: '', mark: 'swap',
      note: `Пересадка: ${x.days} из ${x.all} дн. оплаты ${x.sum} ฿`, swap: { other: x.other, days: x.days, all: x.all }, src: 'swap', id: x.id }));
    out = { income: [...live.income, ...rows].sort((a, b) => a.at - b.at), costs: live.costs };
  }
  if (checked) {
    const rows = q.rows.all(key);
    const base = (r) => ({ at: startOf(r.day) + NOON, day: r.day, thb: r.thb, text: r.text || '', note: r.note || '', mark: r.mark || '', src: 'ledger', origin: r.origin || '', was: r.was });
    out = {
      income: [
        ...out.income.filter((x) => x.type !== 'rent' || !inside(x)),
        ...rows.filter((r) => r.type === 'rent').map((r) => ({ ...base(r), type: 'rent', cat: 'rent', from: r.date_from, to: r.date_to, kind: r.thb < 0 ? 'refund' : 'issue', id: `ledger:${r.id}` }))
      ].sort((a, b) => a.at - b.at),
      costs: [
        ...live.costs.filter((x) => !inside(x) || !['investor', 'capital'].includes(x.payer)),
        ...rows.filter((r) => r.type !== 'rent').map((r) => ({ ...base(r), cat: r.type === 'loan' ? 'loan' : r.cat, payer: r.type === 'loan' ? 'capital' : 'investor', covered: 0, ref: `ledger:${r.id}`, ...(NO_DAY.test(r.note || '') ? { monthly: true } : {}) }))
      ].sort((a, b) => a.at - b.at)
    };
  }
  // Кредит по плану: платёж каждый месяц; записи кассы и группы о нём же — только для сверки (сверенные месяцы — в таблице).
  // Банковских расходов (пени, комиссия) в плане нет — вычитаем их отдельной строкой, в тех же платежах по кредиту
  const plan = key ? loanPlan(key) : [];
  if (plan.length) {
    const first = [...plan.map((p) => p.from), checked ? info.to.slice(0, 7) : null].filter(Boolean).sort()[0];
    const receipt = (x) => x.cat === 'loan' && x.src !== 'ledger' && x.payer === 'investor' && x.day.slice(0, 7) >= first;
    const bank = out.costs.filter((x) => receipt(x) && !inside(x)).map((x) => ({ ...x, thb: bankCosts(key, x), text: 'Банковские расходы', note: `В чеке ${x.thb} ฿`, bank: true })).filter((x) => x.thb > 0);
    out = {
      income: out.income,
      costs: [
        ...out.costs.map((x) => (receipt(x) ? { ...x, payer: 'capital' } : x)),
        ...bank,
        ...planPayments(key, dayOf(Date.now())).filter((x) => !inside(x)).map((x) => ({ at: startOf(x.day) + NOON, day: x.day, cat: 'loan', payer: 'investor', thb: x.thb, covered: 0, text: 'Кредит за машину', note: '', mark: '', src: 'plan', ref: `plan:${x.day}`, monthly: true }))
      ].sort((a, b) => a.at - b.at)
    };
  }
  merged.set(live, out);
  return out;
}
