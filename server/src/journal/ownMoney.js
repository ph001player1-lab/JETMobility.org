/**
 * ============================================================================
 * «Заплатил из своих» — как это узнать в сообщении рабочей группы (решение владельца 28.12)
 * ============================================================================
 * 21.12 сотрудник написал: «-2856 / I paid the agent's commission out of my own funds». Портал счёл это перепиской, и
 * расход мог потеряться. Теперь такое сообщение узнаёт код:
 *  - по-русски и по-английски: «paid from my own money», «out of pocket», «заплатил из своих», «за свой счёт»;
 *  - с ошибками: «own fonds», «own mony», «оплотил из своих денег».
 * НЕ считается: вопрос, просьба, план («will pay»), отрицание, условие, чужие деньги («the client paid with his own
 * money») и перевод на свой счёт («transferred to my own account») — это доход, а не расход.
 * Сам расход портал не вносит: сумму и статью подтверждает бухгалтер. Код без базы и без ИИ.
 * ============================================================================
 */
import { nearest, unmix } from './words.js';

const PAID_EN = ['paid', 'payed', 'bought', 'spent', 'covered', 'transferred', 'refunded', 'prepaid'];
const PAID_RU = ['заплатил', 'заплатила', 'заплатили', 'оплатил', 'оплатила', 'оплатили', 'купил', 'купила', 'купили', 'потратил', 'потратила', 'отдал', 'отдала', 'перевел', 'перевела', 'выплатил', 'выплатила', 'доплатил', 'доплатила', 'закупил', 'заправил', 'заправила'];
const PURSE_EN = ['funds', 'fund', 'money', 'pocket', 'pockets', 'cash', 'card', 'wallet', 'account', 'expense', 'savings'];
const PURSE_RU = ['деньги', 'денег', 'деньгами', 'средства', 'средств', 'средствами', 'кармана', 'карман', 'карты', 'картой', 'карте', 'счета', 'счет', 'наличные', 'наличных', 'наличными'];
const OWN_RU = /^(сво(и|их|ими|ей|его|й|ю)|личн(ые|ых|ыми|ой|ого)|собственн(ые|ых|ыми|ой|ого))$/;
// Слова, которые похожи на нужные, но значат другое
const REAL = new Set(['many', 'honey', 'monkey', 'monday', 'cars', 'care', 'cast', 'case', 'wash', 'said', 'pair', 'sent', 'spend', 'pain', 'laid', 'found', 'fun', 'finds', 'amount', 'count', 'packet', 'rocket', 'купит', 'оплатит', 'заплатит', 'отдаст', 'отдай', 'купи', 'счете']);

const low = (s) => unmix(s).toLowerCase().replace(/ё/g, 'е').replace(/[’`]/g, "'");
const like = (w, list) => (list.includes(w) ? true : w.length >= 4 && !REAL.has(w) && Boolean(nearest(w, list, w.length >= 8 ? 2 : 1)));
const isPaid = (w) => like(w, PAID_EN) || like(w, PAID_RU);
const isPurse = (w) => like(w, PURSE_EN) || like(w, PURSE_RU);

const OTHERS = /^(clients?|customers?|guests?|renters?|he|she|they|you|клиент\p{L}*|гост\p{L}*|арендатор\p{L}*|он|она|они|вы|ты)$/u;
const NOT_YET = /(^|[^\p{L}])(will|would|should|shall|must|can|could|may|might|need|needs|want|wants|going\s+to|let|please|pls|if|when|not|never|no|haven'?t|hasn'?t|didn'?t|don'?t|не|если|когда|нужно|надо|можно|могу|может|хочу|буду|будет|пожалуйста)(?![\p{L}])/u;

/** Слова предложения: «I paid the agent's commission out of my own funds» → ['i', 'paid', …] */
const words = (s) => s.match(/[\p{L}\p{M}']+/gu) || [];

/** В предложении сказано «из своих»: { at } — где, или null */
function ownPurse(list) {
  for (const [i, w] of list.entries()) {
    const before = list.slice(Math.max(0, i - 2), i);
    const purse = list.slice(i + 1, i + 3).some(isPurse);
    // «to my own account», «на свою карту» — деньги пришли к нему
    const into = before.some((x) => /^(to|into|onto|на|в)$/.test(x));
    if (w === 'own' || w === 'personal') {
      if (into || before.some((x) => /^(your|his|her|their)$/.test(x))) continue;
      if (purse || (w === 'own' && i === list.length - 1 && before.some((x) => /^(my|our)$/.test(x)))) return i;
    }
    if (w === 'my' && purse && before.some((x) => /^(from|with|by|using|out|of|used)$/.test(x))) return i;
    if (like(w, ['pocket']) && before.some((x) => x === 'of' || x === 'out') && !before.some((x) => /^(your|his|her|their)$/.test(x))) return i;
    if (OWN_RU.test(w)) {
      if (into && !/^(свои|своих)$/.test(w)) continue;
      if (purse && !into) return i;
      // «заплатил из своих», «купил за свои», «за свой счёт»
      if (before.at(-1) === 'из' || before.at(-1) === 'за' || before.at(-1) === 'со' || before.at(-1) === 'с') return i;
    }
  }
  return null;
}

const ABOUT = [
  ['agents', /comm?iss?ion|агентск|комисс?и|\bagent/],
  ['fuel', /\bfuel|petrol|gasoline|\bgas\b|бензин|топлив|заправ/],
  ['wash', /\bwash|мойк|помыл/],
  ['delivery', /\btaxi|\bgrab\b|\bbolt\b|deliver|такси|доставк/],
  ['repair', /repair|\bparts?\b|spare|\boil\b|t[iy]res?\b|battery|brake|mechanic|ремонт|запчаст|масл|(?<![а-я])шин|аккумулятор|тормоз/],
  ['office', /office|internet|electric|офис|интернет|электрич/],
  ['insurance', /insur|страхов/],
  ['tax', /\btax\b|налог/]
];

/** Сумма сообщения: с валютой или просто число («-2856»); несколько разных — не угадываем */
function sumOf(text, amountsIn) {
  const named = text.replace(/#\s?\d+/g, ' ').split('\n').flatMap((l) => amountsIn(l)).filter((a) => a.amount > 0);
  const bare = named.length ? [] : [...text.replace(/#\s?\d+/g, ' ').replace(/\+?\d[\d\s()-]{8,}\d/g, ' ').replace(/\d{1,2}[./]\d{1,2}([./]\d{2,4})?(?!\d)|\d{1,2}:\d{2}/g, ' ')
    .matchAll(/(?<![\p{L}\d])\d{1,3}(?:[ ,.]\d{3})+(?!\d)|(?<![\p{L}\d.,])\d{2,6}(?![\p{L}\d]|[.,]\d)/gu)]
    .map((m) => ({ amount: Number(m[0].replace(/[ ,.]/g, '')), currency: 'THB' })).filter((a) => a.amount >= 20);
  const all = new Map([...named, ...bare].map((a) => [`${a.amount} ${a.currency}`, a]));
  return all.size === 1 ? [...all.values()][0] : null;
}

/**
 * Сотрудник пишет, что заплатил за компанию своими деньгами → { amount, currency, about, text } или null.
 * about — статья расхода («Финансы»), 'other' — не сказано за что; amountsIn — разбор сумм (parse.js)
 */
export function ownMoneyIn(body, amountsIn) {
  const text = String(body || '');
  if (!text || text.length > 700 || text.includes('?')) return null;
  for (const clause of low(text).split(/\n|[!;]|\.(?=\s|$)/)) {
    const list = words(clause);
    const own = ownPurse(list);
    if (own === null) continue;
    const paid = list.findIndex(isPaid);
    if (paid < 0 || NOT_YET.test(clause)) continue;
    // «The client paid with his own money», «Alex, you paid…» — не о себе
    if (list.slice(Math.max(0, paid - 3), paid).some((w) => OTHERS.test(w))) continue;
    const sum = sumOf(text, amountsIn);
    if (!sum) return null;
    return { ...sum, about: ABOUT.find(([, re]) => re.test(low(text)))?.[0] || 'other', text: text.replace(/\s*\n\s*/g, ' · ').slice(0, 200) };
  }
  return null;
}
