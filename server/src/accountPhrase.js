/**
 * Одна фраза о деньгах на счёте (учёт счетов, решение 25.12): «передал в кассу 20 000», «потратил на компанию 3 000 бат
 * запчасти #5813», «взял себе 500 usdt», «обменял 1 000 usdt на 32 500 бат». Разбирает код: здесь деньги, догадки не нужны.
 * Рядом — ответ на вопрос об остатках: «USDT 1200, рубли 35 000, баты 80 000, компания 56 000».
 */

import { ACCOUNTS, alexeyKey } from './accountMarks.js';
import { twinText } from './plateTwins.js';

const ru = (list) => `(?<![а-яё])(?:${list})(?![а-яё])`;
const rx = (russian, english) => new RegExp(`${ru(russian)}${english ? `|\\b(?:${english})\\b` : ''}`, 'i');

const CUR = [
  ['USDT', /^(?:usdt|юсдт|usd|тезер\S*|tether|\$|доллар\S*|dollars?)/i],
  ['RUB', /^(?:rub\S*|руб\S*|₽|р\.?(?![а-яёa-z]))/i],
  ['THB', /^(?:thb|baht|бат\S*|฿|тнв)/i]
];
const curOf = (s) => CUR.find(([, re]) => re.test(String(s).trim()))?.[0] || null;
const CUR_WORD = 'usdt|юсдт|usd|тезер[а-яё]*|tether|\\$|доллар[а-яё]*|dollars?|rub[a-z]*|руб[а-яё]*|₽|р\\.?(?![а-яёa-z])|thb|baht|бат[а-яё]*|฿|тнв';
// «35 000», «35,000.50», «20к», «20 тыс»; номер машины «#5813» — не сумма
const AMOUNT = new RegExp(`(?<![\\d#№.,])(\\d{1,3}(?:[ \\u00a0.,]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?)(?![\\d])\\s*(к|k|тыс\\.?|тысяч[а-яё]*)?(?![а-яёa-z]{0}\\d)\\s*(${CUR_WORD})?`, 'giu');

/** «35 000» → 35000, «1 636,5» → 1636.5 */
export function toNumber(raw) {
  const s = String(raw).replace(/[\s\u00a0]/g, '');
  const m = /^(\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,](\d{1,2}))?$/.exec(s);
  if (!m) return null;
  return Number(`${m[1].replace(/[.,]/g, '')}${m[2] ? `.${m[2]}` : ''}`);
}

/** Суммы фразы: [{ amount, cur | null, at, end }] */
export function sumsIn(text) {
  const out = [];
  const src = String(text || '');
  for (const m of src.matchAll(AMOUNT)) {
    let amount = toNumber(m[1]);
    if (!(amount > 0)) continue;
    // «20к» — тысячи; «2 кг» и «3 кредита» — нет
    if (m[2] && !(/^[кk]$/i.test(m[2]) && /^[а-яёa-z]/i.test(src.slice(m.index + m[0].length)))) amount *= 1000;
    // Валюта — после суммы или прямо перед ней: «USDT 500», «$500»
    const before = new RegExp(`(${CUR_WORD})\\s*[:=–—-]?\\s*$`, 'iu').exec(src.slice(0, m.index));
    const free = before && !(out.length && before.index < out[out.length - 1].end);
    out.push({ amount, cur: curOf(m[3] || '') || (free ? curOf(before[1]) : null), at: m.index, end: m.index + m[0].length });
  }
  return out;
}

const EXCHANGE = rx('обменял[аи]?|поменял[аи]?|разменял[аи]?|обмен', 'exchanged?|swapped');
const CASH_DESK = rx('в касс[ауы]|в офис|в сейф|бухгалтер[уа]?|на касс[ауе]', '(?:to|in|into) (?:the )?(?:cash ?(?:desk|box|register)|office|safe|vault)|to (?:the )?accountant');
const GAVE = rx('передал[аи]?|отдал[аи]?|сдал[аи]?|внёс|внес|внесла|внесли|положил[аи]?|привёз|привез|перев[её]л[аи]?|отправил[аи]?', 'gave|handed|put|brought|transferred|sent|moved');
const SELF = rx('себе|на себя|для себя|личн[а-яё]*|на жизнь', 'myself|for me|personal(?:ly)?');
const TOOK = rx('взял[аи]?|забрал[аи]?|снял[аи]?|вывел[аи]?|потратил[аи]?|личн[а-яё]*', 'took|withdrew|spent|personal');
const SPENT = rx('потратил[аи]?|оплатил[аи]?|заплатил[аи]?|купил[аи]?|расход[а-яё]*|потрачено|оплачено', 'paid|spent|bought|expense');
const TO_COMPANY = rx('на сч[её]т компании|на компани[юи]|на сч[её]т фирмы', 'to (?:the )?company(?: account)?');
const FROM_COMPANY = rx('со сч[её]та компании|с компании|со сч[её]та фирмы|от компании', 'from (?:the )?company(?: account)?');

/** Госномер: «#5813» или «на 5813», если такая техника есть в парке */
function plateIn(said, plates) {
  const text = twinText(said);
  const m = /[#№]\s?(\d{2,5})(?!\d)/.exec(text);
  if (m) return m[1];
  for (const x of String(text).matchAll(/(?<!\d)(\d{2,5})(?![\d.,]*\d|\s*(?:к|k|тыс|бат|руб|usd|thb|฿|₽|\$))/gi)) {
    if (plates.has(x[1]) && /(?:по|на|для|за|машин[а-яё]*|for|on)\s*$/i.test(String(text).slice(0, x.index))) return x[1];
  }
  return null;
}

/**
 * Фраза → { type, account, amount, toAccount?, toAmount?, plate?, note } | { hint } (о деньгах, но чего-то не хватает) | null.
 * type: to_cash — в кассу, expense — на компанию, personal — себе, exchange — обмен или перевод на другой свой счёт.
 */
export function readPhrase(text, { plates = new Set() } = {}) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 400) return null;
  const plate = plateIn(s, plates);
  const sums = sumsIn(s).filter((x) => !(plate && String(x.amount) === plate && !x.cur));
  const exchange = EXCHANGE.test(s);
  const desk = CASH_DESK.test(s);
  const type = exchange ? 'exchange'
    : desk && GAVE.test(s) ? 'to_cash'
      : TO_COMPANY.test(s) && GAVE.test(s) && !SPENT.test(s) ? 'exchange'
        : SELF.test(s) && TOOK.test(s) ? 'personal'
          : SPENT.test(s) ? 'expense' : null;
  if (!type) return null;
  if (!sums.length) return { hint: 'no_sum', type };
  // «заплатил 300 за 2 канистры»: сумма — с валютой, иначе самая большая; в обмене важен порядок
  const [a, b] = exchange || desk ? sums : [sums.find((x) => x.cur) || sums.reduce((m, x) => (x.amount > m.amount ? x : m))];
  const from = FROM_COMPANY.test(s) ? 'company' : alexeyKey(a.cur || 'THB');
  const base = { type, account: from, amount: a.amount, plate, note: s };
  if (type === 'exchange') {
    if (!exchange) {
      // «перевёл на счёт компании 30 000»
      if (from === 'company') return { hint: 'same_account', type };
      return { ...base, toAccount: 'company', toAmount: b?.amount || (from === 'alexey_thb' ? a.amount : null), ...(b || from === 'alexey_thb' ? {} : { hint: 'no_second' }) };
    }
    if (!b) return { hint: 'no_second', type };
    if (desk) return { ...base, type: 'to_cash', toAmount: b.amount };
    const to = TO_COMPANY.test(s) ? 'company' : alexeyKey(b.cur || 'THB');
    if (to === from) return { hint: 'same_account', type };
    return { ...base, toAccount: to, toAmount: b.amount };
  }
  // «передал в кассу 30 000 бат, обменяв 1 000 usdt» — второй суммой то, что получила касса
  if (type === 'to_cash') return { ...base, ...(b && b.cur !== a.cur ? { toAmount: b.amount } : {}) };
  return base;
}

/* ------------------------------------------------------------ Остатки */

const COMPANY = /компан|фирм|счёт jet|company|jet ?mobility/i;
const NAMES = [['alexey_usdt', /usdt|юсдт|тезер|доллар|\$|usd/i], ['alexey_rub', /руб|rub|₽/i], ['alexey_thb', /бат|thb|baht|฿|тнв/i]];

/** «USDT 1200, рубли 35 000, баты 80 000, компания 56 000» → Map(счёт → остаток). Четыре числа без слов — в порядке вопроса */
export function readBalances(text) {
  const out = new Map();
  const s = String(text || '').replace(/(\d)[ \u00a0](?=\d{3}(?!\d))/g, '$1');
  const parts = s.split(/\n|;|,(?!\d{3}(?!\d))|(?<=\d)\s*(?:\/|\bи\b)\s*(?=\S)/).map((x) => x.trim()).filter(Boolean);
  for (const p of parts) {
    const nums = [...p.matchAll(/-?\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|-?\d+(?:[.,]\d{1,2})?/g)].map((m) => ({ n: (m[0].startsWith('-') ? -1 : 1) * (toNumber(m[0].replace('-', '')) ?? NaN), at: m.index }));
    const num = nums.find((x) => Number.isFinite(x.n));
    if (!num || nums.length > 1) continue;
    const k = /(\d)\s*(?:к|k|тыс)/i.test(p) ? 1000 : 1;
    const key = COMPANY.test(p) ? 'company' : NAMES.find(([, re]) => re.test(p))?.[0] || null;
    if (key && !out.has(key)) out.set(key, num.n * k);
  }
  if (!out.size) {
    const bare = parts.length === ACCOUNTS.length ? parts : s.split(/[\s/]+/).filter(Boolean);
    const nums = bare.map((x) => (/^-?\d[\d.,]*$/.test(x) ? toNumber(x.replace('-', '')) : null));
    if (bare.length === ACCOUNTS.length && nums.every((n) => n !== null)) ACCOUNTS.forEach((a, i) => out.set(a.key, nums[i]));
  }
  return out;
}
