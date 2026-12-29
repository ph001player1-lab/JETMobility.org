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
 *  - пробег и топливо: число стоит в строке «Mileage» / «Fuel»;
 * С 25.12 (#514) ещё:
 *  - возврат и забор: залог — строка «Returned / To return», доставка — «Pick up»;
 *  - аренда: сумма у слова «Rent» / «Price» или верный пример «Price: 1.780 * 2 = 3.560»;
 *  - даты: дата в строке «From / To», или «дата начала + число дней» так, как считает дни сам автор отчёта.
 * Есть ли машина в парке и та ли это модель, проверяет senseOf (groupReader.js). Меняет ли исправление доходы или
 * расходы — analystObserver.js: такое сам не делает, спрашивает.
 * ============================================================================
 */
import { amountsIn, productOf, placeChange } from './journal/parse.js';
import { canonKey } from './plateAlias.js';
import { twinText } from './plateTwins.js';
import { DAY_MS } from './util.js';

/** Отчёты, где машину возвращают: свои строки денег («Returned», «Pick up»), а срок аренды они не меняют */
const BACK = new Set(['return', 'pickup_task']);
export const isBack = (kind) => BACK.has(kind);

// Слово и его опечатки в начале подписи: «Depositv», «Delivary»
const WORD = { deposit: /\bdepos\w*/gi, delivery: /\bdeliv\w*/gi, rent: /\b(?:rent|price)\b/gi, total: /\btotal\b/gi,
  returned: /\b(?:return|refund)(?:ed)?(?:\s+depos\w*)?/gi, pickup: /\bpick ?up\b/gi };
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
      // «Rent: 1,200 thb per day» — цена за день, а не сумма аренды
      if (k === 'rent' && /\bper day\b|\/\s*day\b|\ba day\b/i.test(part)) continue;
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

/** «Price: 1.780 * 2 = 3.560» — пример сходится, и он в отчёте один → { amount, currency }, иначе null */
export function rentByFormula(n, text) {
  const hits = String(text || '').split('\n').filter((l) => /^\W*(?:rent|price)\b/i.test(l)).map(productOf).filter(Boolean);
  return hits.length === 1 && hits[0].amount === Number(n) ? hits[0] : null;
}

/** Сумма записи, как её подтверждает текст: { amount, currency } или null. kind — вид отчёта: у возврата свои строки */
export function moneyInText(k, n, text, kind = '') {
  const back = BACK.has(kind);
  if (k === 'deposit') return sumByLabel(back ? 'returned' : 'deposit', n, text);
  if (k === 'delivery') return (back ? sumByLabel('pickup', n, text) : null) || sumByLabel('delivery', n, text) || deliveryByTotal(n, text);
  if (k === 'rent') return sumByLabel('rent', n, text) || rentByFormula(n, text);
  return null;
}

/* ------------------------------------------------------------ Даты */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** День и месяц даты стоят в тексте: «3.01», «03/01», «3 Jan» */
export function dateInText(iso, text) {
  const [, m, d] = String(iso).split('-').map(Number);
  const s = String(text || '').toLowerCase();
  return new RegExp(`(^|\\D)0?${d}\\s*[./\\-]\\s*0?${m}(\\D|$)`).test(s)
    || new RegExp(`(^|\\D)0?${d}(st|nd|rd|th)?\\s*(of\\s+)?${MONTHS[m - 1]}`).test(s) || new RegExp(`${MONTHS[m - 1]}[a-z]*\\.?\\s*0?${d}(\\D|$)`).test(s)
    || new RegExp(iso.replace(/-/g, '[-./]')).test(s);
}

const DATE_LINE = { dFrom: /^\W*(?:from|fron|date|start|rental start(?:ed)?)\b/i, dTo: /^\W*(?:to|until|till|return(?: date)?|end|rental ends?)\b/i };
const dateLines = (k, text) => String(text || '').split('\n').filter((l) => DATE_LINE[k].test(l) && /\d{1,2}\s*[./-]\s*\d{1,2}|\d\s*(?:st|nd|rd|th)?\s*[a-z]{3}/i.test(l));
/** Дата стоит в своей строке («From: …», «To: …»), и другой даты в таких строках нет */
export function dateByLabel(k, iso, text) {
  const lines = iso ? dateLines(k, text) : [];
  return lines.length > 0 && lines.every((l) => dateInText(iso, l));
}

const span = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
/**
 * Дата возврата по числу дней: «Date: 25.12, Day: 2». habit — как считает дни автор (0 — сутками: 25.12 → 27.12,
 * -1 — вместе с первым днём: 25.12 → 26.12), null — неизвестно. Своя строка «To» главнее
 */
export function endByDays(from, { days, habit }, text) {
  if (!from || !(days > 0 && days <= 400) || (habit !== 0 && habit !== -1) || dateLines('dTo', text).length) return null;
  return new Date(Date.parse(`${from}T00:00:00Z`) + (days + habit) * DAY_MS).toISOString().slice(0, 10);
}

/** Запись о датах верна сама по себе: дата стоит в своей строке, «по» не раньше «с», дни сходятся, срок не прошёл */
export function dateStands(k, rec, { days, day }, text) {
  if (!dateByLabel(k, rec[k], text)) return false;
  if (!rec.dFrom || !rec.dTo) return true;
  const n = span(rec.dFrom, rec.dTo);
  if (n < 0 || (day && rec.dTo < day)) return false;
  return !(days > 0) || Math.abs(n - days) <= 1;
}

const key = (p) => canonKey(String(p || ''));
/** Числа строки, похожие на госномер: без дат, сумм и дробей */
const platesOn = (line) => [...line.matchAll(/(?<![\d.,/])(\d{2,5})(?!\d|[.,/]\d)/g)].map((m) => key(m[1]));
const inRow = (word, plate, text) => String(text || '').split('\n').some((l) => new RegExp(`^\\W*${word}\\b`, 'i').test(l) && platesOn(l).includes(key(plate)));
const numberOn = (word, n, text) => String(text || '').split('\n').some((l) => new RegExp(`^\\W*${word}`, 'i').test(l)
  && new RegExp(`(^|\\D)${Number(n)}(\\D|$)`).test(l.replace(/(\d)[\s,.](?=\d{3}(?!\d))/g, '$1')));

const moneyProof = (k) => (fix, text) => Boolean(fix[k] && moneyInText(k, fix[k].amount, text, fix.kind));
const PROOF = {
  deposit: moneyProof('deposit'),
  delivery: moneyProof('delivery'),
  rent: moneyProof('rent'),
  dFrom: (fix, text) => dateByLabel('dFrom', fix.dFrom, text),
  dTo: (fix, text, rec, facts) => dateByLabel('dTo', fix.dTo, text) || (Boolean(fix.dTo) && fix.dTo === endByDays(fix.dFrom, facts, text)),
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

/** Всё, что меняем (diff), доказано текстом отчёта? facts — { days, habit }: сколько дней в отчёте и как их считает автор */
export const provenByText = (rec, fix, diff, text, facts = {}) => diff.length > 0 && diff.every((k) => Boolean(PROOF[k]?.(fix, k.startsWith('plate') ? twinText(text) : text, rec, facts)));

// Чего в записи нет: пусто то, что прочитал ИИ
const EMPTY = { kind: (r) => r.kind === 'note', parts: (r) => !r.parts, plate: (r) => !r.main.length, plateFrom: (r) => !r.from, plateTo: (r) => !r.to, dFrom: (r) => !r.dFrom, dTo: (r) => !r.dTo,
  rent: (r) => !r.rent, deposit: (r) => !r.deposit, delivery: (r) => !r.delivery, km: (r) => !r.km, fuel: (r) => r.fuel === null || r.fuel === undefined };
/** В отчёте этого просто нет (записано пусто, противоречия нет) — вопрос «да / нет», а не «что верно» */
export const onlyMissing = (d) => (d.diff || []).length > 0 && !(d.sense || []).some((x) => x !== 'date') && d.diff.every((k) => d.record?.kind === 'note' || EMPTY[k]?.(d.record || {}));
