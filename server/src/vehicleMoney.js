/**
 * ============================================================================
 * Деньги одной машины: аренда, допы, расходы по статьям, оплата повреждений
 * ============================================================================
 * Один расчёт для «📊 Отчёта по машине» (владелец и админ), кабинета инвестора и блока
 * «📈 Инвесторы» (investor.js). Источники — те же, что в «Финансах», без двойного счёта:
 *   — пока загружена касса Автопроката (cashbookMeta: до coveredTo) — только из неё;
 *   — после — отчёты рабочей группы, записи портала (склеенные с отчётом — один раз,
 *     moneyTwins.js), расходы портала и «Expense:» в группе.
 * Аренда — в день, когда пришли деньги: остаток («Left amount: 10,000») — когда клиент доплатил, а пока не
 * доплатил — не считаем. Предоплата, уже посчитанная в кассе Автопроката, из отчёта о выдаче вычитается.
 * Возврат клиенту за аренду (статья «Возвраты за аренду») уменьшает аренду.
 *
 * Кто платит (решение владельца 24.12 и 29.12):
 *   инвестор — ремонт, запчасти, страховка, техосмотр, годовой налог; запчасть, записанная мойкой или «Прочим», — тоже его;
 *   химчистка (не мойка) и банковские расходы по кредиту — тоже инвестор, какой бы статьёй их ни записали;
 *   мойка, топливо, доставка, такси — мы, у инвестора не показываем нигде;
 *   деньги клиента за повреждение закрывают ремонт — с инвестора его не берём;
 *   франшиза страховой — за счёт клиента, какой бы статьёй её ни записали: инвестору не вычитаем.
 * ============================================================================
 */

import { RENT_CATEGORIES } from './payCategories.js';
import * as db from './db.js';
import { MONEY_KINDS, moneyOf, shareOf, moneyPlates, withoutRepeats, currentRates, expenseNotes, PURPOSE_CATEGORY } from './finance.js';
import { cashbookMeta, PURPOSE_GROUP } from './cashbook.js';
import { countedPortalRows } from './moneyTwins.js';
import { portalExpensesBetween } from './operations.js';
import { closedRates } from './finClose.js';
import { isLoanPayment } from './loanPlan.js';
import { canonKey, oldPlatesOf } from './plateAlias.js';
import { rentalsByPlate } from './crm.js';
import { digits } from './util.js';

const DAY_MS = 86400000;
const BANGKOK_MS = 7 * 3600000;
const round = (n) => Math.round(Number(n) || 0);
export const dayOf = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);
export const startOf = (iso) => Date.parse(`${iso}T00:00:00+07:00`);

let stmts = null;
const q = () => (stmts ||= {
  changes: db.raw.prepare('SELECT total_changes() AS n'),
  group: db.raw.prepare(`SELECT id, ts, kind, author, author_name, text, data FROM wa_messages
    WHERE id IN (SELECT message_id FROM wa_message_plates WHERE plate = ?) AND kind IN (${MONEY_KINDS.map(() => '?').join(',')})
      AND status != 'ignored' AND instr(COALESCE(text, ''), '[portal ') = 0 ORDER BY ts`),
  swapsFrom: db.raw.prepare(`SELECT m.id, m.ts, m.kind, m.author, m.author_name, m.text, m.data FROM wa_messages m JOIN wa_message_plates p ON p.message_id = m.id AND p.role = 'from'
    WHERE p.plate = ? AND m.kind = 'changed' AND m.status != 'ignored' AND instr(COALESCE(m.text, ''), '[portal ') = 0 ORDER BY m.ts`),
  cash: db.raw.prepare('SELECT * FROM fin_cashbook WHERE plate = ? ORDER BY ts'),
  // Удержано из залога при возврате («＋ Операция»): статьи «Повреждения», «Аренда» и «Продление»
  returns: db.raw.prepare("SELECT id, form, done_at, updated_at FROM op_drafts WHERE status = 'done' AND COALESCE(state, '') != 'cancelled' AND form LIKE '%\"deductions\"%\"cat\"%'"),
  vehiclePlate: db.raw.prepare('SELECT plate FROM fleet_vehicles WHERE id = ?'),
  wsHistory: db.raw.prepare('SELECT plate_key, seg_from, seg_to FROM ws_rent_history WHERE seg_from < ? ORDER BY seg_from')
});

/* ---------------------------------------------------------------- Статьи */

/** Топливо, доставка и такси: вычитаются из допов одной строкой; у инвестора не показываем */
export const LOGISTIC = new Set(['fuel', 'delivery']);
const INVESTOR_CATS = new Set(['repair', 'insurance', 'tax', 'clean']);
// Не расход работы машины: покупка и взносы, кредит, личные владельца
const CAPITAL = new Set(['vehicles', 'personal']);
// Запчасти и техосмотр, записанные статьёй «Прочее» или «Мойка» (аккумулятор так и записали)
const PARTS_RE = /\b(?:tyres?|tires?|battery|batteries|brakes?|engine oil|oil change|filters?|spare|parts?|inspection)\b|запчаст|шин[аыу]|масл[оа]\b|аккумулятор|колодк|фильтр|техосмотр|ตรวจสภาพ|อะไหล่|แบตเตอรี่|ยางรถ|น้ำมันเครื่อง/i;
// Химчистка: «химчистка», «хим. чиска», «dry cleening», «deep clean», «interior cleaning», «ซักเบาะ»; «car wash» и «cleaning» — мойка
const DEEP_CLEAN_RE = /хи?м[а-яё]{0,2}[\s.-]*чи[а-яё]*[скт][а-яё]*|чистк[а-яё]*\s+(?:салон|сид|кож|потол)|\b(?:dry|deep)[\s-]*cl[ea]+n|\b(?:interior|seats?|salon|cabin|upholstery)\s+(?:deep\s+)?cl[ea]+n|\bcl[ea]+n(?:ing)?\s+(?:of\s+)?(?:the\s+)?(?:car\s+)?(?:interior|seats?|salon|cabin|upholstery)|\bdetailing\b|ซักเบาะ|ซักแห้ง|ซักพรม|ทำความสะอาดภายใน/i;
// Франшиза страховой: «Insurance deductible», «deductable», «Deduct mittare insurance», «франшыза»; «deducted from deposit» — удержание из залога
const EXCESS_RE = /фр[ао]н[шщч][иы][зс]|\bfr[ae]nch[iy][sz]e|\bd[ei]d[aeu]c?t\w{0,2}b\w{0,3}\b|\bded[aeu]c?t(?:ion)?\s+(?:(?:for|of)\s+)?(?:\w+\s+){0,2}insur|\binsur\w*\s+(?:ded[aeu]c?t(?:ion)?\b(?!\s+from)|ex[cs]{1,2}es{1,2}\b)|\bex[cs]{1,2}es{1,2}\s+(?:\w+\s+)?(?:insur|claim)|^\s*ex[cs]{1,2}es{1,2}\s*$|ส่วนแรก/i;
const DAMAGE_RE = /damage|scratch|поврежд|царап|ущерб/i;
// Вернули не за аренду, а за доставку, шлем и т. п.
const EXTRA_REFUND_RE = /deliver|достав|pick.?up|helmet|шлем|\bbox\b|seat|кресл/i;
const DEBT_DAYS = 90; // дольше остаток не ждём — как «Долги клиентов» в «Финансах»

/** Статья расхода машины: кредит и химчистку узнаём по тексту — их записывают «Мойкой», «Прочим» и «Личными» */
export function costCat(category, text = '') {
  if (isLoanPayment(category, text)) return 'loan';
  return DEEP_CLEAN_RE.test(text) && !LOGISTIC.has(category) && !CAPITAL.has(category) && category !== 'owners' ? 'clean' : category;
}

/**
 * Кто платит расход: 'investor' | 'logistic' | 'capital' | 'owner' (выплата владельцу машины) | 'us'.
 * Кредит: за машину инвестора вычитается из его доли, за нашу — не расход её работы (investor.js: vehicleReport)
 */
export function payerOf(category, text = '') {
  if (category === 'loan') return 'investor';
  if (LOGISTIC.has(category)) return 'logistic';
  if (CAPITAL.has(category)) return 'capital';
  if (category === 'owners') return 'owner';
  if (EXCESS_RE.test(text)) return 'us';
  if (INVESTOR_CATS.has(category) || (['other', 'wash'].includes(category) && PARTS_RE.test(text))) return 'investor';
  return 'us';
}

/**
 * Бухгалтер вернул клиенту залог статьёй «Vehicle buy/deposit»: это не покупка и не взнос за машину. Узнаём так: номер
 * указан, пояснения нет (у взносов оно есть всегда: «loan payment», «last payment») и залог за эту машину раньше брали
 */
export function depositBack(r, rows) {
  if (!/^\s*vehicle\s+buy/i.test(r.purpose || '') || !(r.expense > 0) || !r.plate) return false;
  const note = String(r.description || '').trim();
  if (note && !/^(?:(?:return|refund|back|возврат)\s*)?(?:of\s+)?(?:deposite?|залог[аи]?|депозит[аи]?|มัดจำ)(?:\s*(?:return|refund|back|возврат))?$/i.test(note)) return false;
  const at = Date.parse(r.ts);
  return rows.some((x) => x.income > 0 && PURPOSE_GROUP[x.purpose] === 'depositIn' && Date.parse(x.ts) < at && at - Date.parse(x.ts) < 200 * DAY_MS);
}

const FROM_DEPOSIT = /ded[aeu]ct|dedact|with?h[eo]ld|\bkept\b|(?:from|out of|off)\s+(?:the\s+|his\s+|her\s+)?dep+os|удерж|вычл|вычет|вычит|зач[её]?[лт]|из\s+(?:депозит|дипозит|залог)|หัก/i;
const RENT_WORD = /\brents?\b|\brental\b|\d\s*(?:days?|months?|weeks?)\b|аренд|прокат|\d\s*(?:дн|ден|сут|мес)|ค่าเช่า|\d\s*วัน/i;
const NOT_RENT = /damage|scratch|repair|wash|clean|fuel|\bgas\b|fine\b|helmet|deliver|поврежд|царап|ремонт|мойк|бензин|топлив|штраф|шлем|достав/i;
const BAHT = /(\d[\d\s,.]*\d|\d)\s*(?:thb|thai|baht|bath|฿|бат|บาท)/i;

// Сам залог и то, что вернули, — не аренда: «Deposit 5,000 thb − 2 days 1,680 thb», «returned 3,320 thb»
const NOT_KEPT = /(?:dep+os\w*|депозит\S*|залог\S*|มัดจำ|return\w*|refund\w*|верну\S*|возврат\S*|คืน)\s*[:=–—-]*\s*(?:\d[\d\s,.]*\d|\d)\s*(?:thb|thai|baht|bath|฿|бат|บาท)/gi;

/** «2 days: 1,680 thb (deducted from deposit)» в отчёте о возврате: аренда оплачена залогом — это доход, хотя новых денег нет */
export function rentFromDeposit(text) {
  let sum = 0;
  for (const line of String(text || '').split('\n')) {
    if (!FROM_DEPOSIT.test(line) || !RENT_WORD.test(line) || NOT_RENT.test(line)) continue;
    // «800 thb × 2 days = 1,600 thb» — итог после «=»
    const own = line.replace(NOT_KEPT, ' ');
    const m = BAHT.exec(/=.*\d/.test(own) ? own.slice(own.lastIndexOf('=')) : own);
    // «1,680», «1.680», «1 680» — тысячи; копеек в отчётах не бывает
    const thb = m ? Number(m[1].replace(/[\s,]/g, '').replace(/\.(?=\d{3}\b)/g, '')) : 0;
    if (Number.isFinite(thb) && thb >= 50) sum += Math.round(thb);
  }
  return sum;
}

// Допы отчёта группы → статья платежей (payCategories.js)
const EXTRA_KEYS = { delivery: 'delivery', pickup_fee: 'delivery', helmet_fee: 'equipment', box: 'equipment', child_seat: 'equipment', overtime: 'late', fuel_fee: 'fuel' };

/** Доп. услуга кассы Автопроката → статья: по описанию («Доставка автомобиля в пункт выдачи», «Take Back from Client») */
function wsExtraKey(r) {
  if (r.purpose === 'Delivery to client') return 'delivery';
  const t = String(r.description || '');
  if (/достав|deliver|take back|pick.?up|забор/i.test(t)) return 'delivery';
  if (/мойк|wash|clean/i.test(t)) return 'wash';
  if (/топлив|fuel|\bgas\b|бензин/i.test(t)) return 'fuel';
  if (/шлем|helmet|кресл|seat|\bbox\b/i.test(t)) return 'equipment';
  return 'extras';
}

/* --------------------------------------------------------- События машины */

/**
 * Все деньги машины по времени: { income, costs }.
 * income: { at, day, type: 'rent'|'extras'|'damage', cat, thb, from, to, kind, text, src }
 * costs:  { at, day, cat, payer, thb, covered, text, src, ref } — covered: сколько закрыл клиент (повреждения)
 */
export function vehicleEvents(plate) {
  const key = canonKey(plate);
  if (!key) return { income: [], costs: [] };
  // Кэш живёт, пока в базу ничего не записали (и не дольше минуты): один запрос спрашивает машину много раз
  const version = q().changes.get().n;
  if (version !== cacheVersion || Date.now() - cacheAt > 60000) { cache.clear(); cacheVersion = version; cacheAt = Date.now(); }
  if (!cache.has(key)) cache.set(key, readEvents(key));
  return cache.get(key);
}

const cache = new Map();
let cacheVersion = -1;
let cacheAt = 0;

function readEvents(key) {
  const income = [];
  const costs = [];
  const covers = [];
  const push = (list, at, x) => list.push({ at, day: dayOf(at), ...x });
  const cost = (at, cat, thb, text, src, ref) => {
    if (cat !== 'refunds') { spend(at, cat, thb, text, src, ref); return; }
    const extra = EXTRA_REFUND_RE.test(text || '') && !/rent|аренд/i.test(text || '');
    push(income, at, { type: extra ? 'extras' : 'rent', cat: extra ? 'extras' : 'rent', thb: -round(thb), kind: 'refund', text: String(text || '').slice(0, 200), src, id: ref });
  };
  const spend = (at, as, thb, text, src, ref) => {
    const cat = costCat(as, text);
    push(costs, at, { cat, payer: payerOf(cat, text), thb: round(thb), covered: 0, text: String(text || '').slice(0, 200), src, ref });
  };

  // Касса Автопроката: за её период — только она
  const meta = cashbookMeta();
  const wsFrom = meta ? Date.parse(meta.coveredFrom) : Infinity;
  const wsTo = meta ? Date.parse(meta.coveredTo) + 60000 : -Infinity;
  const inWs = (at) => at >= wsFrom && at < wsTo;
  // Номер сменили — прежние строки кассы остались на старом
  const wsRows = meta ? [key, ...oldPlatesOf(key).map(digits)].flatMap((p) => q().cash.all(p)).sort((a, b) => a.ts.localeCompare(b.ts)) : [];
  for (const r of wsRows) {
    const at = Date.parse(r.ts);
    const group = PURPOSE_GROUP[r.purpose];
    const text = r.description || r.purpose || '';
    if (depositBack(r, wsRows)) continue;
    if (['transfer', 'depositIn', 'depositOut'].includes(group)) continue;
    if (group === 'rent' || group === 'prepaid') { if (r.income) push(income, at, { type: 'rent', cat: 'rent', thb: round(r.income), kind: group, src: 'ws', booking: r.booking }); continue; }
    if (group === 'refund') { push(income, at, { type: 'rent', cat: 'rent', thb: round(r.income - r.expense), kind: 'refund', src: 'ws', booking: r.booking }); continue; }
    if (r.income) {
      // Возврат из мастерской уменьшает ремонт, остальные приходы — допы
      if (/^workshop/i.test(r.purpose)) cost(at, 'repair', -r.income, text, 'ws', `ws:${r.id}`);
      else {
        const damage = DAMAGE_RE.test(text);
        push(income, at, { type: damage ? 'damage' : 'extras', cat: damage ? 'damage' : group === 'extras' ? wsExtraKey(r) : 'other', thb: round(r.income), text, src: 'ws' });
        if (damage) covers.push({ at, left: round(r.income) });
      }
    }
    if (r.expense) cost(at, PURPOSE_CATEGORY[r.purpose] || 'other', r.expense, text, 'ws', `ws:${r.id}`);
  }

  // Отчёты рабочей группы — после кассы Автопроката
  const cur = currentRates().rates;
  const usedPrepaid = new Set();
  // Предоплата отменённой брони (keptPrepay.js), которая есть и в кассе Автопроката, — выше, в день прихода
  const portalRows = countedPortalRows().filter((r) => !inWs(r.at) && !r.wsCounted && r.m.plates.length && canonKey(r.m.plates[0].plate) === key);
  const reports = withoutRepeats(q().group.all(key, ...MONEY_KINDS)).filter((row) => !inWs(row.at)).map((row) => {
    // Курс закрытого дня не «плывёт»: сумма за прошлый месяц остаётся той же
    const m = moneyOf(row, closedRates(dayOf(row.at)) || cur);
    const mine = moneyPlates(m).find((p) => canonKey(p) === key);
    return mine ? { row, m, share: shareOf(m, mine) } : null;
  }).filter(Boolean);
  const nearSum = (a, b) => Math.abs(a - b) <= Math.max(50, b * 0.05);
  const usedPay = new Set();
  // Клиент пересел и доплатил остаток в отчёте о пересадке: деньги там записаны на новую машину, а аренда — этой
  const swapPays = q().swapsFrom.all(key).filter((row) => !inWs(Date.parse(row.ts))).map((row) => ({ at: Date.parse(row.ts), id: row.id, moneyIn: moneyOf(row, closedRates(dayOf(Date.parse(row.ts))) || cur).moneyIn }));
  /** Когда клиент доплатил остаток: { at, id } — отчёт группы с деньгами; { counted } — доплата уже посчитана сама; null — ещё не доплатил */
  const debtPaid = (i, debt) => {
    const at = reports[i].row.at;
    const own = portalRows.find((r) => r.at > at && r.at - at < DEBT_DAYS * DAY_MS && r.m.rent > 0 && !usedPay.has(r.id) && nearSum(r.m.rent, debt));
    if (own) { usedPay.add(own.id); return { counted: true }; }
    const later = reports.slice(i + 1).find((x) => x.row.at - at < DEBT_DAYS * DAY_MS && x.row.kind !== 'booking' && x.share.moneyIn > 0);
    const swap = swapPays.find((x) => x.at > at && x.at - at < DEBT_DAYS * DAY_MS && x.moneyIn >= debt * 0.5);
    if (swap && (!later || swap.at <= later.row.at)) return { at: swap.at, id: swap.id };
    if (!later) return null;
    return later.row.kind === 'payment' && nearSum(later.share.rent, debt) ? { counted: true } : { at: later.row.at, id: later.row.id };
  };
  for (const [i, { row, m, share }] of reports.entries()) {
    // Лишние дни закрыли залогом: прихода в отчёте нет, а аренда есть
    const kept = row.kind === 'return' && !m.rent ? rentFromDeposit(row.text) : 0;
    if (kept) push(income, row.at, { type: 'rent', cat: 'rent', thb: round(kept / moneyPlates(m).length), kind: 'deposit', src: 'group', id: row.id });
    if (!share.revenue) continue;
    // «Rent: 5,950 thb», а ниже «Rent + delivery: 200 usd» — в аренду идёт только своя строка, остальное — допы
    const both = m.keys.rent_delivery > 0 ? (m.keys.rent > 0 ? Math.min(m.keys.rent, m.rent) : Math.max(0, m.rent - (m.keys.delivery || 0))) : m.rent;
    let rent = m.rent > 0 ? (share.rent * both) / m.rent : share.rent;
    const extras = share.revenue - rent;
    if (row.kind === 'issue' && wsTo > 0) {
      // Эти деньги уже в кассе Автопроката: предоплата брони или вся аренда, внесённая перед самым отчётом
      const paid = wsRows.find((r) => PURPOSE_GROUP[r.purpose] === 'rent' && row.at - Date.parse(r.ts) < 3 * DAY_MS && Math.abs(r.income - rent) <= rent * 0.02);
      const pre = !paid && m.prepaid > 0 ? wsRows.find((r) => PURPOSE_GROUP[r.purpose] === 'prepaid' && !usedPrepaid.has(r.id) && row.at - Date.parse(r.ts) < 120 * DAY_MS
        && Math.abs(r.income - m.prepaid) <= Math.max(100, m.prepaid * 0.05) && !wsRows.some((x) => r.booking && x.booking === r.booking && PURPOSE_GROUP[x.purpose] === 'rent')) : null;
      if (paid) rent = 0;
      if (pre) { usedPrepaid.add(pre.id); rent = Math.max(0, rent - pre.income); }
    }
    const own = m.plates.find((p) => canonKey(p.plate) === key);
    // Часть аренды ещё не оплачена — она придёт в день доплаты
    const debt = share.debt >= 100 ? Math.min(rent, (share.debt * rent) / (rent + extras)) : 0;
    if (debt >= 1) {
      rent -= debt;
      const paid = debtPaid(i, share.debt);
      if (paid?.at) push(income, paid.at, { type: 'rent', cat: 'rent', thb: round(debt), from: own?.from || m.from, to: own?.to || m.to, kind: 'rest', src: 'group', id: paid.id });
    }
    if (rent) push(income, row.at, { type: 'rent', cat: 'rent', thb: round(rent), from: own?.from || m.from, to: own?.to || m.to, kind: row.kind, src: 'group', id: row.id });
    if (extras > 0) {
      // Допы по статьям; пропорция — если отчёт на несколько машин
      const parts = Object.entries(EXTRA_KEYS).filter(([k]) => m.keys[k] > 0).map(([k, cat]) => ({ cat, thb: m.keys[k] }));
      const total = parts.reduce((s, p) => s + p.thb, 0);
      if (!total) push(income, row.at, { type: 'extras', cat: 'extras', thb: round(extras), kind: row.kind, src: 'group', id: row.id });
      else for (const p of parts) push(income, row.at, { type: 'extras', cat: p.cat, thb: round((extras * p.thb) / total), kind: row.kind, src: 'group', id: row.id });
    }
  }

  // Записи портала: склеенные с отчётом группы уже посчитаны в нём
  for (const r of portalRows) {
    if (r.category === 'damage' && r.gross > 0) covers.push({ at: r.at, left: round(r.gross) });
    if (r.m.rent) push(income, r.at, { type: 'rent', cat: 'rent', thb: round(r.m.rent), kind: r.m.rent < 0 ? 'refund' : r.kind, src: 'portal', id: r.id });
    if (r.m.extras) push(income, r.at, { type: r.category === 'damage' ? 'damage' : 'extras', cat: r.category || 'extras', thb: round(r.m.extras), text: r.note, src: 'portal', id: r.id });
  }
  // Удержали из залога при возврате: за повреждение или за лишние дни
  for (const op of q().returns.all()) {
    let f = null;
    try { f = JSON.parse(op.form || '{}'); } catch { continue; }
    const p = f?.vehicleId ? q().vehiclePlate.get(Number(f.vehicleId))?.plate : null;
    if (!p || canonKey(p) !== key) continue;
    const kept = (fits) => (f.deductions || []).filter((x) => fits(x?.cat)).reduce((s, x) => s + (Number(String(x.thb ?? '').replace(/[\s,]/g, '')) || 0), 0);
    const thb = kept((cat) => cat === 'damage');
    const rent = kept((cat) => RENT_CATEGORIES.has(cat));
    const at = Date.parse(op.done_at || op.updated_at);
    if (!Number.isFinite(at) || inWs(at)) continue;
    if (rent > 0) push(income, at, { type: 'rent', cat: 'rent', thb: round(rent), kind: 'deposit', src: 'portal', id: `op${op.id}` });
    if (!(thb > 0)) continue;
    push(income, at, { type: 'damage', cat: 'damage', thb: round(thb), kind: 'kept', src: 'portal', id: `op${op.id}` });
    covers.push({ at, left: round(thb) });
  }

  // Расходы после кассы Автопроката: «Expense:» в группе и чеки портала
  for (const n of expenseNotes()) {
    if (inWs(n.at) || !n.plate || canonKey(n.plate) !== key) continue;
    cost(n.at, n.category, n.thb, n.text, 'group', `note:${n.id}`);
  }
  for (const e of portalExpensesBetween(startOf('2020-01-01'), Date.now() + 400 * DAY_MS)) {
    if (inWs(e.at) || !e.plate || canonKey(e.plate) !== key || e.change) continue;
    cost(e.at, e.category, e.thb, e.note, 'portal', `expense:${e.id}`);
  }

  income.sort((a, b) => a.at - b.at);
  costs.sort((a, b) => a.at - b.at);
  // Клиент заплатил за повреждение — эти деньги закрывают ремонт машины: сначала сделанный после оплаты
  // (до 4 месяцев), затем — за две недели до неё. Той же суммой закрыли франшизу — ремонт инвестора эти деньги уже не закрывают
  const excess = new Set(costs.filter((r) => r.payer === 'us' && EXCESS_RE.test(r.text)));
  for (const c of covers.sort((a, b) => a.at - b.at)) {
    const day = startOf(dayOf(c.at));
    const own = [...excess].find((r) => r.thb === round(c.left) && r.at >= c.at - 60 * DAY_MS && r.at <= c.at + 30 * DAY_MS);
    if (own) { excess.delete(own); continue; }
    const after = costs.filter((r) => r.at >= day && r.at <= c.at + 120 * DAY_MS);
    const before = costs.filter((r) => r.at < day && r.at >= c.at - 14 * DAY_MS).reverse();
    for (const r of [...after, ...before]) {
      if (c.left <= 0) break;
      if (r.payer !== 'investor' || (r.cat !== 'repair' && r.cat !== 'other')) continue;
      const part = Math.min(c.left, r.thb - r.covered);
      if (part <= 0) continue;
      r.covered += part;
      c.left -= part;
    }
  }
  return { income, costs };
}

/* ------------------------------------------------------- Аренды и загрузка */

const addDay = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

// Автопрокат и карточка расходятся на несколько дней — верим карточке; больше недели — карточки этой аренды просто нет
const WS_GAP_DAYS = 7;

/** Дни отрезка, которых нет ни в одной аренде по карточкам: [{ from, to }] */
function uncovered(x, rents) {
  let parts = [{ from: x.from, to: x.to }];
  for (const r of rents) {
    parts = parts.flatMap((p) => (r.to < p.from || r.from > p.to ? [p]
      : [{ from: p.from, to: addDay(r.from, -1) }, { from: addDay(r.to, 1), to: p.to }].filter((y) => y.from <= y.to)));
  }
  return parts;
}

/**
 * Чем была занята машина по дням: ({ id, plate }) → [{ id, kind: rent|booking|service, from, to, active, overdue, ws? }] —
 * карточки аренд, броней и ремонтов, как в календаре её карточки (deals.js), поэтому дни аренды и календарь всегда сходятся.
 * История Автопроката — только там, где карточки нет (аренда была до отчётов группы или в портал не попала),
 * и чтобы узнать день возврата, если его никто не отметил. У проданной машины карточек нет — её аренды из CRM и Автопроката.
 */
export async function vehicleCalendars(now = Date.now()) {
  const { vehicleSpans } = await import('./deals.js');
  const ws = new Map();
  for (const r of q().wsHistory.all(new Date(now).toISOString())) {
    const k = canonKey(r.plate_key);
    if (k) ws.set(k, [...(ws.get(k) || []), { id: null, kind: 'rent', from: dayOf(Date.parse(r.seg_from)), to: dayOf(Math.min(Date.parse(r.seg_to), now)), active: false, overdue: false, ws: true }]);
  }
  let crm = null;
  const cache = new Map();
  return async (v) => {
    const key = canonKey(v.plate);
    if (cache.has(key)) return cache.get(key);
    let list = null;
    try { list = v.id ? vehicleSpans(v.id, now) : null; } catch (err) { console.error('Vehicle calendar failed:', err.message); }
    const past = ws.get(key) || [];
    if (list) {
      list = list.map(({ noReturn, ...x }) => {
        const end = noReturn ? past.filter((y) => y.from <= x.to && y.to >= x.from).map((y) => y.to).sort().pop() : null;
        return end && end < x.to ? { ...x, to: end } : x;
      });
      const rents = list.filter((x) => x.kind === 'rent');
      const extra = past.flatMap((x) => {
        const parts = uncovered(x, rents);
        const whole = parts.length === 1 && parts[0].from === x.from && parts[0].to === x.to;
        return parts.filter((p) => whole || addDay(p.from, WS_GAP_DAYS) <= p.to).map((p) => ({ ...x, ...p }));
      });
      list = [...list, ...extra];
    } else {
      if (!crm) {
        crm = new Map();
        try { for (const [plate, rents] of await rentalsByPlate(now)) { const k = canonKey(plate); if (k) crm.set(k, [...(crm.get(k) || []), ...rents]); } } catch (err) { console.error('Vehicle rentals failed:', err.message); }
      }
      // Аренда без даты возврата: идёт — до сегодня, закрыта — один день
      const rents = (crm.get(key) || []).filter((r) => r.from).map((r) => ({ id: null, kind: 'rent', from: r.from, to: r.to || (r.active ? dayOf(now) : r.from), active: Boolean(r.active), overdue: false, ...(r.active && !r.to ? { open: true } : {}) }));
      list = [...rents, ...past];
    }
    list.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    cache.set(key, list);
    return list;
  };
}

/**
 * С какого дня портал знает даты аренд машины: раньше кассы Автопроката и отчётов группы их нет. Деньги за это время
 * могут быть (сверенный расчёт), а «свободна» писать нельзя — мы этого не знаем
 */
export function knownSince(spans) {
  const first = db.raw.prepare('SELECT MIN(d) d FROM (SELECT MIN(ts) d FROM fin_cashbook UNION ALL SELECT MIN(ts) FROM wa_messages)').get().d;
  return [first && dayOf(Date.parse(first)), ...(spans || []).map((x) => x.from)].filter(Boolean).sort()[0] || '';
}

/** Сколько дней машина была в аренде за период (день выдачи и день возврата считаются) */
export function rentedDays(spans, from, to) {
  const days = new Set();
  for (const r of spans || []) {
    if (r.kind !== 'rent' || r.to < from || r.from > to) continue;
    for (let d = r.from > from ? r.from : from; d <= r.to && d <= to; d = addDay(d, 1)) days.add(d);
  }
  return days.size;
}

// Начало аренды в записи о деньгах и в календаре машины расходится не больше чем на столько дней
const START_GAP_DAYS = 3;
/**
 * Аренда, за которую пришли деньги: даты — из отчёта или из аренд машины рядом с этим днём; id — её карточка.
 * Начало известно, а конец нет (сверенный расчёт за прошлый год: в кассе виден только день выдачи) — берём аренду машины,
 * которая началась в эти дни. Аренда ещё идёт без даты возврата — конца нет: сегодняшний день за него не выдаём
 */
export function rentalOf(event, spans) {
  const at = event.from || event.day;
  const lead = !event.from ? 7 : event.to ? 1 : START_GAP_DAYS;
  const near = (spans || []).filter((r) => r.kind === 'rent' && r.from <= addDay(at, lead) && r.to >= addDay(at, -1))
    .sort((a, b) => Math.abs(Date.parse(a.from) - Date.parse(at)) - Math.abs(Date.parse(b.from) - Date.parse(at)))[0] || null;
  const end = near && !near.open ? near.to : null;
  if (event.from && !event.to) {
    const same = end && Math.abs(Date.parse(near.from) - Date.parse(event.from)) <= START_GAP_DAYS * 86400000;
    return { from: same && near.ws ? near.from : event.from, to: same ? end : null, id: near?.id || null };
  }
  if (event.from) return { from: event.from, to: event.to, id: near?.id || null };
  return near ? { from: near.from, to: end, id: near.id } : { from: null, to: null, id: null };
}
