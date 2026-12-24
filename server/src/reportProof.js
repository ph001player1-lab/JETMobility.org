/**
 * ============================================================================
 * 📑 «Это уже написано в самом отчёте» (решение владельца 24.12, #494)
 * ============================================================================
 * Аналитик не спрашивает в группе то, на что отвечает текст отчёта. Если новая запись доказана текстом, он исправляет
 * её сам — и в старом сообщении, и когда ИИ сомневается («Сделал сам», «Отменить»). Доказательства:
 *  - залог, доставка: сумма стоит сразу после слова «Deposit» / «Delivery», и во всём отчёте она одна и та же.
 *    Валюта — из текста («500 usdt» — это USDT, а не USD);
 *  - доставка с опечаткой («1,00 thb»): сумма следует из итога — аренда + доставка = «Total»;
 *  - замена: номер стоит в строке «To: …» / «From: …»; одна машина: в отчёте единственный номер со знаком #;
 *  - «Changed the location» и ссылка на карту — заметка, а не замена машины;
 *  - пробег и топливо: число стоит в строке «Mileage» / «Fuel».
 * Есть ли машина в парке и та ли это модель, проверяет senseOf (groupReader.js). Меняет ли исправление доходы или
 * расходы — analystObserver.js: такое сам не делает, спрашивает.
 * ============================================================================
 */
import { amountsIn, placeChange } from './journal/parse.js';
import { canonKey } from './plateAlias.js';

// Слово и его опечатки в начале подписи: «Depositv», «Delivary»
const WORD = { deposit: /\bdepos\w*/gi, delivery: /\bdeliv\w*/gi, rent: /\brent\b/gi, total: /\btotal\b/gi };
// «Rent + deposit», «Booking & delivery», «Return deposit», «No deposit» — это не строка с этой суммой
const NOT_LABEL = /(?:[+&]|\band|\bno|\bwithout|\breturn(?:ed)?|\brefund(?:ed)?|\bper)\s*$/i;
// От слова до суммы — только служебное: «Delivery + pick up; 1,00», «Deposit received: 500», «deposit (500 usd»
const TO_AMOUNT = /^\s*(?:(?:\+|&|and)\s*pick ?up\b)?\s*(?:received|fee|price|cost|is)?\s*(?:\([^)\d]*\))?[\s:;=(–-]*(?=\d)/i;
const NEXT_LABEL = /\b(?:rent|depos\w*|deliv\w*|total|received|returned|left amount|booking|extension|fuel|mileage|helmets?|box|child seat|pick ?up|contact)\b[^:;\d\n]{0,20}[:;]/i;

/**
 * Суммы, которые стоят в тексте сразу после слова (deposit, delivery, rent, total): по списку на каждое место.
 * null — сумма составная («5,000 thb + 100 usd»): какая из них верная, текст не говорит
 */
export function saidIn(k, text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    for (const m of line.matchAll(WORD[k])) {
      if (NOT_LABEL.test(line.slice(0, m.index))) continue;
      const rest = line.slice(m.index + m[0].length);
      const gap = TO_AMOUNT.exec(rest);
      if (!gap) continue;
      let part = rest.slice(gap[0].length);
      const next = NEXT_LABEL.exec(part);
      if (next) part = part.slice(0, next.index);
      if (/\+\s*\d/.test(part)) return null;
      const list = amountsIn(part);
      if (list.length) out.push(list);
    }
  }
  return out;
}

/** Сумма n стоит у слова, и другой суммы у этого слова в отчёте нет → { amount, currency } как в тексте, иначе null */
export function sumByLabel(k, n, text) {
  const said = saidIn(k, text);
  if (!said?.length) return null;
  const hits = said.map((list) => list.find((x) => x.amount === Number(n)) || null);
  return hits.every((x) => x && x.currency === hits[0]?.currency) ? { amount: hits[0].amount, currency: hits[0].currency } : null;
}

// Допы, которые тоже входят в итог: с ними доставку из «Total» не вывести
const OTHER_FEES = /\b(?:helmets?|box|child seat|overtime|extra|discount|insurance)\b[^\n\d]{0,20}\d/i;

/** Доставка следует из итога: аренда + доставка (и залог, если он внутри) = «Total» → { amount, currency }, иначе null */
export function deliveryByTotal(n, text) {
  const s = String(text || '');
  const value = Number(n);
  if (!(value > 0) || OTHER_FEES.test(s) || !/\bdeliv[^\n]*\d/i.test(s)) return null;
  const [rents, totals, deposits] = ['rent', 'total', 'deposit'].map((k) => (saidIn(k, s) || []).flat());
  for (const r of rents) for (const t of totals) {
    if (r.currency !== t.currency) continue;
    const left = t.amount - r.amount;
    if (left === value || deposits.some((d) => d.currency === t.currency && left - d.amount === value)) return { amount: value, currency: t.currency };
  }
  return null;
}

/** Сумма записи, как её подтверждает текст: { amount, currency } или null (залог и доставка) */
export const moneyInText = (k, n, text) => (['deposit', 'delivery'].includes(k) ? sumByLabel(k, n, text) : null)
  || (k === 'delivery' ? deliveryByTotal(n, text) : null);

const key = (p) => canonKey(String(p || ''));
/** Числа строки, похожие на госномер: без дат, сумм и дробей */
const platesOn = (line) => [...line.matchAll(/(?<![\d.,/])(\d{2,5})(?!\d|[.,/]\d)/g)].map((m) => key(m[1]));
const inRow = (word, plate, text) => String(text || '').split('\n').some((l) => new RegExp(`^\\W*${word}\\b`, 'i').test(l) && platesOn(l).includes(key(plate)));
const numberOn = (word, n, text) => String(text || '').split('\n').some((l) => new RegExp(`^\\W*${word}`, 'i').test(l)
  && new RegExp(`(^|\\D)${Number(n)}(\\D|$)`).test(l.replace(/(\d)[\s,.](?=\d{3}(?!\d))/g, '$1')));

const PROOF = {
  deposit: (fix, text) => Boolean(fix.deposit && moneyInText('deposit', fix.deposit.amount, text)),
  delivery: (fix, text) => Boolean(fix.delivery && moneyInText('delivery', fix.delivery.amount, text)),
  plateTo: (fix, text) => inRow('to', fix.to, text),
  plateFrom: (fix, text) => inRow('from', fix.from, text),
  plate: (fix, text) => {
    const all = new Set([...String(text || '').matchAll(/#\s?(\d{2,5})\b/g)].map((m) => key(m[1])));
    return fix.main.length === 1 && all.size === 1 && all.has(key(fix.main[0]));
  },
  // Поменяли место встречи: второй машины и дат в сообщении нет
  kind: (fix, text, rec) => fix.kind === 'note' && ['changed', 'change_task', 'reschedule'].includes(rec.kind) && placeChange(text)
    && !rec.dFrom && !rec.dTo && !(rec.from && rec.to),
  km: (fix, text) => numberOn('mil', fix.km, text),
  fuel: (fix, text) => numberOn('(?:fuel|gas|petrol)', fix.fuel, text)
};

/** Всё, что меняем (diff), доказано текстом отчёта? */
export const provenByText = (rec, fix, diff, text) => diff.length > 0 && diff.every((k) => Boolean(PROOF[k]?.(fix, text, rec)));
