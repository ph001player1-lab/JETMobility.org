/**
 * Долги клиентов — по каждой аренде (решение владельца 27.12). Общий расчёт для «Финансов» и «Клиентов».
 *
 * Долг из отчёта («Left amount», «To collect») закрывают только деньги той же аренды: от того же клиента или от этой
 * машины, пока её не выдали другому. Раньше его закрывала любая оплата по машине, даже от следующего клиента.
 */

import * as db from './db.js';
import { bangkokDay, plainText } from './util.js';
import { cashbookMeta, cashbookRows } from './cashbook.js';

const DAY_MS = 86400000;
/** Долги старше трёх месяцев не показываем */
export const DEBT_DAYS = 90;
const MIN_THB = 100;
const NEAR = 0.95;
const DEBT_KINDS = new Set(['issue', 'extension', 'payment', 'changed']);
const PAY_KINDS = new Set(['issue', 'extension', 'payment', 'return', 'changed']);

const dayStart = (iso) => Date.parse(`${iso}T00:00:00+07:00`);
const parseJson = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };

/** Кто клиент отчёта: последние 9 цифр каждого телефона и ник Telegram; null — в отчёте его нет */
function whoOf(row) {
  const text = plainText(parseJson(row.data).fields?.contact);
  const ids = (text.match(/\+?\d[\d\s()-]{6,}\d/g) || []).map((p) => p.replace(/\D/g, '').slice(-9)).filter((p) => p.length >= 8);
  const nick = /(?:t\.me\/|@)([A-Za-z][A-Za-z0-9_]{3,31})/.exec(text)?.[1];
  if (nick) ids.push(`@${nick.toLowerCase()}`);
  return ids.length ? ids : null;
}
/** true — тот же клиент, false — другой, null — не понять */
const sameWho = (a, b) => (a && b ? a.some((x) => b.includes(x)) : null);

const platesOf = (m) => m.plates.map((p) => p.plate);

/**
 * Что было с этой арендой после отчёта с долгом: сколько заплатили, кончилась ли она и когда машину выдали другому.
 * Пока машину не выдали другому, её деньги — этой аренды, даже если в отчёте телефон второго водителя или друга.
 */
function rentAfter(parsed, i, now) {
  const { row, m } = parsed[i];
  const who = whoOf(row);
  const first = platesOf(m);
  const mine = new Set(first);
  // «Received» в отчёте не прочиталось: первые записи портала — те же деньги, а не оплата остатка
  let own = m.moneyIn > 0 ? 0 : Math.max(0, (m.revenue || 0) + (m.deposit || 0) - m.debt);
  let paid = 0;
  let over = false;
  let endAt = null;
  for (let k = i + 1; k < parsed.length; k++) {
    const x = parsed[k];
    if (x.row.at > now) break;
    if (!PAY_KINDS.has(x.row.kind)) continue;
    const plates = platesOf(x.m);
    const from = x.m.fromPlates || [];
    const all = [...plates, ...from];
    const same = sameWho(who, whoOf(x.row));
    // Заплатил позже, когда машину уже выдали другому: запись портала ровно на сумму долга
    const late = !all.some((p) => mine.has(p)) && x.row.portal && all.some((p) => first.includes(p)) && Math.abs(x.m.moneyIn - (m.debt - paid)) <= (m.debt - paid) * (1 - NEAR);
    if (!all.some((p) => mine.has(p)) && !late && !(same && all.some((p) => first.includes(p)))) continue;
    // Машину выдали другому (или клиент не назван, а эта аренда уже кончилась) — дальше деньги не этой аренды
    const next = (x.row.kind === 'issue' || (x.row.kind === 'changed' && !from.some((p) => mine.has(p))))
      && (same === false || (same === null && (over || (m.to && x.m.from && x.m.from > m.to))));
    if (next) {
      for (const p of plates) mine.delete(p);
      if (!mine.size) { over = true; endAt ??= x.row.at; }
      continue;
    }
    if (x.m.moneyIn > 0) {
      const skip = x.row.portal ? Math.min(own, x.m.moneyIn) : 0;
      own -= skip;
      paid += x.m.moneyIn - skip;
    }
    // Пересел на другую машину — долг едет с клиентом
    if (from.some((p) => mine.has(p))) for (const p of plates) mine.add(p);
    if (x.row.kind === 'return') over = true;
  }
  return { paid, over, endAt };
}

/** Касса Автопроката (до 2 декабря): за эти дни по машине пришло всё — и записанное в отчёте, и остаток */
function paidInCashbook(row, m, endAt, meta) {
  if (!meta || row.at < Date.parse(meta.coveredFrom) || row.at > Date.parse(meta.coveredTo)) return false;
  const plates = platesOf(m);
  const from = new Date(dayStart(bangkokDay(row.at))).toISOString();
  const to = new Date(Math.min(endAt || Infinity, Date.parse(meta.coveredTo) + 60000)).toISOString();
  const sum = cashbookRows(from, to).filter((r) => plates.includes(r.plate)).reduce((s, r) => s + (r.income || 0), 0);
  return sum >= (m.moneyIn + m.debt) * NEAR;
}

/** Срок: «at return» — конец аренды, «tomorrow» — следующий день, «end of the month» — конец месяца */
function dueOf(row, m) {
  const promise = `${m.debtNote || ''} ${row.text}`;
  const day = bangkokDay(row.at);
  if (/\b(at|on|upon|when|after|before)\s+(the\s+)?(return|drop ?off|pick ?up)|при возврате/i.test(promise) && m.to) return m.to;
  if (/tomorrow|завтра/i.test(m.debtNote || '')) return bangkokDay(row.at + DAY_MS);
  if (/end of (the )?month|конце месяца/i.test(promise)) {
    const [y, mo] = day.split('-').map(Number);
    return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
  }
  return day;
}

/** Долги на сегодня. parsed — [{ row, m }] по времени (m — moneyOf); who — кто написал отчёт */
export function findDebts(parsed, now, who) {
  const today = bangkokDay(now);
  const meta = cashbookMeta();
  const out = [];
  for (let i = 0; i < parsed.length; i++) {
    const { row, m } = parsed[i];
    if (row.at < now - DEBT_DAYS * DAY_MS || row.at > now || !DEBT_KINDS.has(row.kind)) continue;
    if (!(m.debt >= MIN_THB) || !m.plates.length) continue;
    const after = rentAfter(parsed, i, now);
    // Аренда кончилась, а залог так и не взяли — залог уже никто не должен, только аренду и услуги
    const owed = after.over && m.deposit > 0 ? Math.min(m.debt, m.revenue || 0) : m.debt;
    if (after.paid >= owed * NEAR || paidInCashbook(row, m, after.endAt, meta)) continue;
    const amount = owed - after.paid;
    if (amount < MIN_THB) continue;
    const due = dueOf(row, m);
    const late = Math.round((dayStart(today) - dayStart(due)) / DAY_MS);
    out.push({ id: row.id, ts: row.ts, kind: row.kind, author: who(row), plates: platesOf(m), amount: Math.round(amount), due, note: m.debtNote, late: Math.max(0, late), overdue: late > 0 });
  }
  return out.sort((a, b) => b.overdue - a.overdue || b.late - a.late || b.amount - a.amount);
}

/** Что ответили о долгах: Map(id отчёта → { answer, at, by, text }) — для списка «Долги клиентов» */
export function debtAnswers() {
  const out = new Map();
  for (const r of db.raw.prepare("SELECT key, state, asked_at, answered_at, data FROM analyst_questions WHERE key LIKE 'debt:%' AND state != 'gone'").all()) {
    const d = JSON.parse(r.data || '{}');
    const last = (d.answers || []).at(-1);
    out.set(r.key.slice(5), d.debt ? { answer: d.debt, at: r.answered_at, by: last?.by || '', text: last?.text || '' }
      : { answer: null, state: r.state, at: r.asked_at });
  }
  return out;
}
