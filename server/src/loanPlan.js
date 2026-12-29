/**
 * ============================================================================
 * Кредит за машину инвестора: платёж каждый месяц (решение владельца 29.12)
 * ============================================================================
 * Кредит за машину инвестора платим мы, поэтому платёж вычитается из его доли. Платят по-разному: то из кассы за три
 * месяца сразу, то владелец сам, мимо кассы. Поэтому считаем не по чекам, а по плану: платёж в месяц — с какого и по какой.
 * Запись кассы о том же кредите («pay Installment», «CAR LOAN PAYMENT») второй раз не вычитается — она только для сверки.
 *
 * План — настройка investors.loans: { '5257': [{ from: '2027-01', to: null, monthly: 12000 }] }. Вносит админ:
 * «Финансы» → «Машины» → «💳 Кредиты по машинам». Поменяли или убрали платёж — прошлые месяцы остаются как были.
 * ============================================================================
 */

import * as db from './db.js';
import { canonKey } from './plateAlias.js';

// «Installment», «instalment», «instalmet», «pay instllment», «loan», «кредит», «кридит», «рассрочка»
const LOAN_RE = /\b(?:car\s*)?loans?\b|\binst[ae]?l+[ae]?m[ea]?n?ts?\b|кр[еи]д[ие]т(?!н\w* карт)|рас+роч|leas+ing|лизинг|ผ่อน|ค่างวด|ไฟแนนซ์/i;
const NOT_LOAN = /credit card|personal loan|loan personal/i;

/** Расход с номером машины — платёж по кредиту, какой бы статьёй его ни записали («Личные», «Fix office», «car wash») */
export const isLoanPayment = (category, text = '') => category === 'loan' || (LOAN_RE.test(text) && !NOT_LOAN.test(text));

const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));
const prevMonth = (m) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7);
const nextMonth = (m) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 1)).toISOString().slice(0, 7);

function plans() {
  try { return JSON.parse(db.getSetting('investors.loans') || '{}') || {}; } catch { return {}; }
}

/** Периоды платежа машины: [{ from, to, monthly }] */
export const loanPlan = (plate) => (plans()[canonKey(plate)] || []).filter((p) => isMonth(p.from) && p.monthly > 0);

/** Платежи по плану до дня upTo: [{ day, thb }] — первым числом месяца */
export function planPayments(plate, upTo) {
  const out = [];
  for (const p of loanPlan(plate)) {
    const end = p.to && p.to < upTo.slice(0, 7) ? p.to : upTo.slice(0, 7);
    for (let m = p.from; m <= end; m = nextMonth(m)) out.push({ day: `${m}-01`, thb: p.monthly });
  }
  return out;
}

/**
 * Список кредитов сохранили: map — { номер: платёж в месяц }, month — с какого месяца действует. Прошлые месяцы не трогаем:
 * прежний платёж закрывается прошлым месяцем, новый начинается с этого.
 */
export function savePlans(map, month) {
  const now = new Map(Object.entries(map).filter(([, v]) => v > 0).map(([p, v]) => [canonKey(p), Math.round(v)]));
  const all = plans();
  for (const key of new Set([...Object.keys(all), ...now.keys()])) {
    const list = all[key] || [];
    const open = list.find((p) => !p.to);
    const monthly = now.get(key) || 0;
    if ((open?.monthly || 0) === monthly) continue;
    if (open) { if (open.from >= month) list.splice(list.indexOf(open), 1); else open.to = prevMonth(month); }
    if (monthly) list.push({ from: open && open.from > month ? open.from : month, to: null, monthly });
    if (list.length) all[key] = list; else delete all[key];
  }
  db.setSetting('investors.loans', JSON.stringify(all));
}
