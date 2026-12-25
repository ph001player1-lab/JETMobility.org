/**
 * Чей это перевод: счёт, на который он пришёл, если в отчёте он не назван или назван неверно (учёт счетов, решение 25.12).
 *
 * Ключ перевода — отчёт группы, валюта и сумма строки («AC7E…#RUB13550») или запись бухгалтера («pm157»).
 * Отметку ставит ответ автора отчёта в группе (accountAsk.js) или владелец в «Финансах» → «🏦 Счета».
 * Без получателя рубли и USDT считаем счетами Алексея только после трёх таких ответов подряд: вопросов становится меньше.
 */

import * as db from './db.js';

/** Счета: ключ, валюта, чей */
export const ACCOUNTS = [
  { key: 'alexey_usdt', cur: 'USDT', side: 'alexey', ru: 'Алексей USDT', en: 'Alexey USDT' },
  { key: 'alexey_rub', cur: 'RUB', side: 'alexey', ru: 'Алексей рубли', en: 'Alexey RUB' },
  { key: 'alexey_thb', cur: 'THB', side: 'alexey', ru: 'Алексей баты', en: 'Alexey THB' },
  { key: 'company', cur: 'THB', side: 'company', ru: 'Счёт компании', en: 'Company account' }
];
const BY_KEY = new Map(ACCOUNTS.map((a) => [a.key, a]));
export const accountBy = (key) => BY_KEY.get(key) || null;
/** Счёт Алексея по валюте: доллары — USDT, остальное — баты */
export const alexeyKey = (cur) => (cur === 'USDT' || cur === 'USD' ? 'alexey_usdt' : cur === 'RUB' ? 'alexey_rub' : 'alexey_thb');

const TRUST = 3;
let Q = null;
const q = () => Q || (Q = {
  all: db.raw.prepare('SELECT key, account, who, currency, by_name, how, at FROM account_marks ORDER BY at'),
  put: db.raw.prepare(`INSERT INTO account_marks (key, account, who, currency, by_name, how, at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET account = excluded.account, who = excluded.who, currency = excluded.currency, by_name = excluded.by_name, how = excluded.how, at = excluded.at`),
  del: db.raw.prepare('DELETE FROM account_marks WHERE key = ?')
});
let cache = null;
export let marksStamp = 0;

function load() {
  if (cache) return cache;
  const map = new Map();
  const last = {}; // валюта → последние ответы людей
  for (const r of q().all.all()) {
    map.set(r.key, r);
    if (r.currency === 'RUB' || r.currency === 'USDT') (last[r.currency] ||= []).push(r.account);
  }
  const trusted = new Set(Object.entries(last).filter(([cur, xs]) => xs.length >= TRUST && xs.slice(-TRUST).every((a) => a === alexeyKey(cur))).map(([cur]) => cur));
  cache = { map, trusted };
  return cache;
}

/** Ключ перевода: строка отчёта группы или запись бухгалтера */
export const transferKey = (rowId, w) => (w.moveId ? `pm${w.moveId}` : w.amount && w.paid ? `${rowId}#${w.paid}${Math.round(w.amount)}` : String(rowId));

/** Поставить счёт переводу: account — ключ счёта или «other» (получил другой человек) */
export function setMark(key, account, { who = null, currency = null, by = null, how = 'portal' } = {}) {
  if (account && !BY_KEY.has(account) && account !== 'other') throw new Error('bad_account');
  if (account) q().put.run(String(key), account, who, currency, by, how, new Date().toISOString());
  else q().del.run(String(key));
  cache = null;
  marksStamp += 1;
}

/** Части-переводы операции — с ключом и поправленным счётом */
export function markWays(ways, rowId) {
  const { map, trusted } = load();
  for (const w of ways) {
    if (w.way !== 'transfer') continue;
    w.src = transferKey(rowId, w);
    const m = map.get(w.src);
    if (m) {
      const a = accountBy(m.account);
      Object.assign(w, a ? { account: a.side, currency: a.cur, marked: m.by_name || m.how } : { account: 'other', marked: m.by_name || m.how });
      if (m.who) w.who = m.who;
    } else if (w.account === 'unknown' && !w.who && trusted.has(w.currency)) Object.assign(w, { account: 'alexey', auto: true });
  }
  return ways;
}
