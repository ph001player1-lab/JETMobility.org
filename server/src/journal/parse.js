/**
 * ============================================================================
 * Разбор сообщений рабочей группы WhatsApp → операции журнала
 * ============================================================================
 * Сотрудники пишут отчёты по шаблонам (на английском), например:
 *   Rented / Royal Enfield Meteor350 #3652 / Location / Fuel / Mileage /
 *   From–To / 550 thb per day / Rent / Deposit / Received / Contact
 * Есть второй шаблон менеджера продаж: RENT / BOOKING, Date / Return / Day,
 * Price: 1.250 * 3 = 3.750 thb, Number, Received (получено).
 * Машина определяется по госномеру после «#» (только цифры — как в Автопрокате).
 * Две машины в одном отчёте (вторая — под чертой): у каждой свои даты (fields.blocks) и деньги (money[].plate).
 * Отмену брони («Booking cancelled») ищет cancelText.js — раньше остальных видов; опечатки и пробелы — words.js;
 * срок днями, «Chenge» между машинами и «Pick up at 11:00» без «To» — term.js; «заплатил из своих» — ownMoney.js.
 * Функция чистая: текст → { kind, plates, fields, status }. Что не похоже на
 * операцию — kind 'note' (обычная переписка), её не показываем как операцию.
 * ============================================================================
 */
import { plainText } from '../util.js';
import { unmix, fixWords, fixLabel, fixHead, addColon, nearest } from './words.js';
import { cancelIn, takenInstead, prepayBackIn } from './cancelText.js';
import { termOf, endBy, splitDates, noTime, swapLine, pickHead, timeOf } from './term.js';
import { ownMoneyIn } from './ownMoney.js';
import { saysSwap, swapPlanIn } from './swapPlan.js';

// «Оплата за следующий месяц», «Ежемесячная оплата», «Помесячный платёж» — то же, что «Payment next month»
const MONTH_RU = /^(?:(?:еже|по)?месячн\p{L}*\s+(?:оплат|плат[её]ж)|(?:оплат|плат[её]ж)\p{L}*\s+за\s+(?:\S+\s+)?месяц)/u;

/** Виды операций в порядке проверки первой строки */
const KINDS = [
  ['booking', /^booking\b/],
  ['issue', /^rent(ed)?\b(?!\s*(out\b|:))/],
  ['return', /^accept(ed)?\b/],
  ['pickup_task', /^to pick ?up\b/],
  ['change_task', /^to change\b/],
  ['reschedule', /^change(d)? the (date|time)s?\b/],
  ['changed', /^change(d)?\b/],
  ['extension', /^extension\b/],
  ['payment', /^(monthly |extra )?payment\b/],
  ['payment', MONTH_RU],
  ['service', /^need(s)? (a )?service\b|^service\b/]
];

// Отметки смены: «Morning», «Good morning 🌞», «Good night 😴», «Evening»
const SHIFT_START = /^(good )?morning\b/;
// Виды, где вторая строка без «#» — это модель («Booking & delivery / Honda CB650R»)
const MODEL_KINDS = new Set(['booking', 'issue', 'return', 'extension', 'payment', 'service']);
const SHIFT_END = /^(good )?(night|evening)\b/;

const CURRENCIES = {
  thb: 'THB', baht: 'THB', '฿': 'THB', usdt: 'USDT', usd: 'USD', '$': 'USD', rub: 'RUB', '₽': 'RUB',
  gbp: 'GBP', '£': 'GBP', eur: 'EUR', euro: 'EUR', euros: 'EUR', '€': 'EUR', aud: 'AUD'
};
const AMOUNT = /(\d[\d,.\s]*?\d|\d)\s*(thb|baht|usdt|usd|rub|gbp|euros?|eur|aud|[$€£฿₽])(?![a-z])/gi;

// Подписи строк с деньгами → единые ключи
const MONEY_LABELS = [
  ['booking_received', /^booking (payment )?received/],
  ['deposit_received', /^deposit received/],
  ['return_deposit', /^return deposit/],
  ['extra_received', /^extra payment received|^extra paid|^extra payment/],
  ['received', /^(total )?received|^payment received|^monthly payment received/],
  ['returned', /^returned|^retured|^refunded|^return(ed)? (in )?cash/],
  ['to_receive', /^to receive|^to collect/],
  ['to_return', /^to return|^to refund/],
  ['to_deduct', /^to deduct/],
  ['left', /^left amount|^rent left amount/],
  ['rent_delivery', /^rent \+ delivery/],
  ['rent', /^rent\b|^price\b|^total rent\b|^\d+(st|nd|rd|th) month/],
  ['deposit', /^deposit\b/],
  ['delivery', /^d[a-z]?livery\b|^deliver\b|^delivery \+ pick ?up/],
  ['pickup_fee', /^pick ?up\b/],
  ['extension', /^extension\b/],
  ['total', /^total\b/],
  ['overtime', /^overtime\b/],
  ['fuel_fee', /^fuel\b|^gas\b/],
  ['helmet_fee', /^helmets?\b/],
  ['box', /^box\b/],
  ['child_seat', /^child seat\b/]
];

// Подпись вопросов Аналитика в конце сообщения (MARK в analystQuestions.js)
const ANALYST_ASK = /\[portal #an\d+\]\s*$/;
// Сообщение отправил сам портал («Cancelled … [portal #bc4 · Имя]»): он уже знает об этом
const OWN = /\[portal #/i;
/** Невидимый знак в конце разговорных сообщений автопилота (apStaff.js, apDraft.js): в журнале они не отчёт — «готов записать
 * возврат #7032?» не должно стать возвратом */
export const BOT_TALK = '\u2063';
// Метка сообщений, которые портал отправил сам: «[portal #51 · JM-… · Имя]». 51 — номер операции, а не машины
export const PORTAL_TAG = /\[portal #(?:op)?\d+[^\]\n]*\]/gi;

const clean = (text) => plainText(text)
  .replace(/<(image|video|audio|sticker|document|gif) omitted>|<attached:[^>]*>|<album message>|<unknown message>|<this message was edited>/gi, '')
  // Пометки выгрузки на других языках и с Android: «<Без медиафайлов>», «<Сообщение изменено>», «<Media omitted>»
  .replace(/<[^<>\n]{2,40}>/g, '')
  .replace(/^\s*\[forwarded\]\s*/i, '')
  .trim();

/** '8,250' → 8250; '3.750' → 3750 (точка — разделитель тысяч); '303.5' → 303.5 */
export function parseNumber(raw) {
  const s = String(raw).replace(/\s+/g, '');
  if (/^\d{1,3}([.,]\d{3})+$/.test(s)) return Number(s.replace(/[.,]/g, ''));
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** Все суммы в строке: [{ amount, currency }] — после «=» берём итог, а не множители */
export function amountsIn(line) {
  // «transferred to @66800000001 RUB bank» — телефон сотрудника, а не сумма в рублях (решение владельца 27.12)
  const tail = (line.includes('=') ? line.slice(line.lastIndexOf('=')) : line).replace(/@[\s\u2068]*~?\+?\d{8,15}/g, '@');
  const found = [];
  for (const m of tail.matchAll(AMOUNT)) {
    const amount = parseNumber(m[1]);
    if (amount == null) continue;
    found.push({ amount, currency: CURRENCIES[m[2].toLowerCase()] });
  }
  return found;
}

const CASH_WORDS = /\bcash\b|налич|เงินสด/i;
const MOVED_WORDS = /transf|перевод|перев[её]л|\bbank\b|wallet|\bcard\b|usdt/i;
/**
 * Часть денег перевели, часть отдали наличными: «Received: 108,140 rub (transferred to @… RUB bank) + 500 usd (in cash by
 * @…)» → [{ text, amounts, cash }]. Плюс в скобках — пояснение к одной сумме. Не вперемешку — null
 */
export function moneyParts(line) {
  const s = String(line || '');
  if (!s.includes('+') || !CASH_WORDS.test(s) || !MOVED_WORDS.test(s) || /\ball\s+(?:in\s+)?cash\b|вс[её]\s+налич/i.test(s)) return null;
  const parts = [''];
  let depth = 0;
  for (const c of s) {
    if (c === '(') depth += 1;
    if (c === ')') depth = Math.max(0, depth - 1);
    if (c === '+' && !depth) parts.push('');
    else parts[parts.length - 1] += c;
  }
  const list = parts.map((text) => ({ text: text.trim(), amounts: amountsIn(text), cash: CASH_WORDS.test(text) })).filter((p) => p.amounts.length);
  return list.length > 1 && list.some((p) => p.cash) && list.some((p) => !p.cash && MOVED_WORDS.test(p.text)) ? list : null;
}

/**
 * Лишний ноль после запятой: «Rent: 14,3000 thb» при 1 430 ฿ × 10 дней — это 14 300, а не 143 000 (отчёт 4198, 19.11).
 * По самому числу не понять («2,9000 rub» — это и 2 900, и 29 000), поэтому правим, только если сходится цена в сутки × дни.
 * Меняет строку аренды в fields.money (исходная — в typed); true — поправили
 */
export function fixExtraZero(fields) {
  const total = (fields?.perDay?.amount || 0) * (fields?.days || 0);
  if (!(total > 0) || fields.blocks?.length) return false;
  const near = (n) => Math.abs(n - total) <= total * 0.02;
  let fixed = false;
  for (const m of fields.money || []) {
    if (m.key !== 'rent' || m.typed) continue;
    const bad = /(?<![\d.,])(\d{1,3}),(\d{3})0(?![\d.,]*\d)/.exec(m.text || '');
    if (!bad || !near(Number(bad[1] + bad[2])) || amountsIn(m.text)[0]?.currency !== (fields.perDay.currency || 'THB')) continue;
    const text = m.text.replace(bad[0], `${bad[1]},${bad[2]}`);
    Object.assign(m, { typed: m.text, text, amounts: amountsIn(text) });
    fixed = true;
  }
  return fixed;
}

/** «1.780 * 2 = 3.560» — верный пример с итогом → { amount, currency } (валюты нет — баты), иначе null */
export function productOf(line) {
  const m = /(\d[\d.,]*)[^\d\n*x×х=]*[*x×х]\s*(\d[\d.,]*)[^\d\n=]*=\s*(\d[\d.,]*)/i.exec(String(line || ''));
  if (!m) return null;
  const [a, b, sum] = m.slice(1).map((x) => parseNumber(x.replace(/[.,]+$/, '')));
  if (!(sum > 0) || Math.abs(a * b - sum) > 1) return null;
  return { amount: sum, currency: amountsIn(line)[0]?.currency || 'THB' };
}

/** '12.11.26' / '4.10.26' / '10.10 26' / '12.11.2026' → '2026-11-12'; без года — по ref */
export function parseDate(raw, ref = new Date()) {
  const m = String(raw || '').match(/\b(\d{1,2})[./](\d{1,2})(?:[./\s](\d{2,4}))?\b/);
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  if (day < 1 || day > 31 || month < 1 || month > 12) return null;
  let year = m[3] ? Number(m[3]) : ref.getUTCFullYear();
  if (year < 100) year += 2000;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const isoMs = (iso) => Date.parse(`${iso}T00:00:00Z`);
// «Next payment», «Next pay», «Nxt paymnt date», «Следующая оплата», «След. платёж»
const NEXT_PAY = /^(?:n\p{L}?xt?\s+(?:month(?:ly)?\s+)?p\p{L}{0,2}y\p{L}{0,7}(?:\s+date)?|payment next month|след\p{L}*\.?\s+(?:оплат|плат[её]ж)\p{L}*)$/iu;
const withYear = (iso, year) => `${year}${iso.slice(iso.indexOf('-'))}`;

/**
 * Дата «с» или «по» в отчёте — с исправленной ошибкой в годе: люди пишут «3.01.217», а в декабре ставят
 * январю старый год («10.02.26» в декабре 2026-го). Год не читается — ближайший к дню отчёта; дата почти
 * на год раньше отчёта — следующий год; почти на год позже — прошлый (январь, а пишут про декабрь)
 */
export function reportDate(raw, ref = new Date()) {
  const iso = parseDate(raw, ref) || wordDate(raw, ref);
  if (!iso) return null;
  const now = ref.getTime();
  const y = ref.getUTCFullYear();
  const at = (year) => isoMs(withYear(iso, year));
  const year = Number(iso.slice(0, iso.indexOf('-')));
  if (Math.abs(year - y) > 2) {
    return withYear(iso, [y - 1, y, y + 1].sort((a, b) => Math.abs(at(a) - now) - Math.abs(at(b) - now))[0]);
  }
  const DAY = 86400000;
  if (now - at(year) > 180 * DAY && Math.abs(at(year + 1) - now) < 200 * DAY && at(year + 1) > now - 7 * DAY) return withYear(iso, year + 1);
  if (at(year) - now > 300 * DAY && Math.abs(at(year - 1) - now) < 60 * DAY) return withYear(iso, year - 1);
  return iso;
}

// Дата словами: «Jan 04», «4th of January 2027», «04 Feb»
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?(?![a-z])';
const MONTH_NO = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const NTH = '(?:st|nd|rd|th)?(?![a-z\\d])';
const WORD_DAY = new RegExp(`(?<![a-z])${MONTH}\\s*(\\d{1,2})${NTH}(?:,?\\s+(20\\d{2}))?|(?<![\\d.,/#])(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?${MONTH}(?:,?\\s+(20\\d{2}))?`, 'i');
const isoOf = (y, m, d) => (m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate() ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null);
/** «Jan 04» / «4 January 2027» → '2027-01-04'; без года — год отчёта (дальше его правит reportDate) */
/** День следующей оплаты: от 3 до 100 дней после отчёта. Старый год («17.01.26» в декабре 2026-го) — опечатка, берём ближайший */
function payDay(raw, ref) {
  const iso = parseDate(raw, ref) || wordDate(raw, ref);
  if (!iso) return null;
  const y = ref.getUTCFullYear();
  for (const year of [Number(iso.slice(0, 4)), y, y + 1]) {
    const day = withYear(iso, year);
    const at = isoMs(day);
    // «31.02» — такого дня нет
    if (!Number.isFinite(at) || new Date(at).toISOString().slice(0, 10) !== day) continue;
    const ahead = (at - ref.getTime()) / 86400000;
    if (ahead >= 2 && ahead <= 100) return day;
  }
  return null;
}

/**
 * «❗️Next payment: 1.02.27» → '2027-02-01' (решение владельца 01.01.2027: помесячная оплата продлевает аренду, monthPay.js).
 * Читаем прямо из текста: значок перед словом, опечатка или чтение ИИ дату не теряют. Нет даты — null
 */
export function nextPayIn(text, ref = new Date()) {
  for (const row of clean(text).split('\n')) {
    const line = row.replace(/^[^\p{L}\d]+/u, '');
    const said = labelOf(line) || /^(?<label>\D{5,30}?)\s*[-–—.]?\s+(?<value>\d.*)$/u.exec(line)?.groups;
    if (!said || !NEXT_PAY.test(said.label.trim())) continue;
    const day = payDay(said.value, ref);
    if (day) return day;
  }
  return null;
}

function wordDate(raw, ref) {
  const m = WORD_DAY.exec(String(raw || ''));
  if (!m) return null;
  const month = MONTH_NO.indexOf((m[1] || m[5]).slice(0, 3).toLowerCase()) + 1;
  return isoOf(Number(m[3] || m[6]) || ref.getUTCFullYear(), month, Number(m[2] || m[4]));
}

// Срок одной строкой: «Jan 04 - 10», «Jan 24 - 04 Feb», «04 - 10 Jan», «04.01.27 – 10.01.27», «from Jan 4 to Jan 10»
const DAY_ANY = `(?:${WORD_DAY.source.replace(/\((?!\?)/g, '(?:')}|(?<![\\d.,/#])\\d{1,2}[./]\\d{1,2}(?:[./]\\d{2,4})?(?![\\d.,/]*\\d))`;
const DAY_ONLY = `(?<![\\d.,/#])\\d{1,2}${NTH}(?![.,/]\\d)`;
const DASH = '\\s*(?:[-–—]|\\bto\\b|\\btill\\b|\\buntil\\b)\\s*';
const RANGES = [new RegExp(`(?:\\bfrom\\s+)?(${DAY_ANY})${DASH}(${DAY_ANY})`, 'i'), new RegExp(`(?:\\bfrom\\s+)?(${DAY_ANY})${DASH}(${DAY_ONLY})`, 'i'),
  new RegExp(`(?:\\bfrom\\s+)?(${DAY_ONLY})${DASH}(${WORD_DAY.source.replace(/\((?!\?)/g, '(?:')})`, 'i')];
/** Срок в строке → { from, to, rest — строка без срока } или null */
function rangeOf(line, ref) {
  for (const re of RANGES) {
    const m = re.exec(line);
    if (!m) continue;
    let from = reportDate(m[1], ref);
    let to = reportDate(m[2], ref);
    // Месяц назван один раз: «Jan 04 - 10», «04 - 10 Jan»; «Jan 24 - 04» — уже следующий месяц
    if (from && !to) {
      const [y, mo, d] = from.split('-').map(Number);
      const day = parseInt(m[2], 10);
      to = day >= d ? isoOf(y, mo, day) : isoOf(mo === 12 ? y + 1 : y, mo === 12 ? 1 : mo + 1, day);
    } else if (to && !from) {
      const [y, mo, d] = to.split('-').map(Number);
      const day = parseInt(m[1], 10);
      from = day <= d ? isoOf(y, mo, day) : isoOf(mo === 1 ? y - 1 : y, mo === 1 ? 12 : mo - 1, day);
    }
    if (from && to && to < from) to = withYear(to, Number(from.slice(0, 4)) + (withYear(to, from.slice(0, 4)) < from ? 1 : 0));
    if (from && to && to >= from) return { from, to, rest: `${line.slice(0, m.index)} ${line.slice(m.index + m[0].length)}`.replace(/\(\s*\)/g, ' ').replace(/^[\s:;,–—-]+|[\s:;,–—-]+$/g, '') };
  }
  return null;
}

/** Срок «1 month» или «45 days» → поле отчёта или блока; дни сверх месяцев («1 month + 7 days») — не весь срок, их не пишем */
function setTerm(t, term) {
  if (term.months) t.months = term.months; else t.days = term.days;
}

/** «To: 20.20.26», 9 дней с 12.12 → 20.12: месяц не читается, но день совпал с «дата начала + дни» */
function dateByDays(raw, from, days) {
  const day = Number(String(raw || '').match(/^\D*(\d{1,2})[./]\d/)?.[1]) || 0;
  if (!day || !from || !days || days > 400) return null;
  const iso = new Date(isoMs(from) + (days - 1) * 86400000).toISOString().slice(0, 10);
  return Number(iso.slice(8)) === day ? iso : null;
}

const plateOf = (line) => line.match(/#\s?(\d{2,5})\b/)?.[1] || null;

/** «🏍️Royal Enfield Meteor350 #3652» → «Royal Enfield Meteor350» */
const modelOf = (line) => line.replace(/#\s?\d{2,5}\b.*$/, '').replace(/^\s*\d+\.\s*/, '')
  .replace(/^(from|to|fron)\s*:/i, '').replace(/[\p{Extended_Pictographic}️]/gu, '').trim() || null;

// Предложение, а не строка «Модель #1234»: «…and then you can pick up the Hypermotard #1788»
const SENTENCE = /\b(you|we|he|she|they|i|customers?|clients?|needs?|can|will|has|have|was|were|is|are|pls|please|then|pick|deliver|collect|transferred|used|changed?|booked|wants?|give)\b/i;
// То же по-русски: «клиент захочет — поменяем на #4596», «поменяли на #4596» (решение 29.12: вторую машину бронировали по рассказу)
const SENTENCE_RU = /(?<!\p{L})(?:мы|вы|он|она|они|клиент\p{L}*|если|может|можно|нужно|надо|потом|пожалуйста|хо(?:чет|тят|тел\p{L}*)|захо[чт]\p{L}*|буд[еу]т|п[оа]м[еи]н[яюи]?\p{L}*|см[еи]н[яюи]\p{L}*|з[ао]м[еи]н[яюи]\p{L}*|пер[еи]с[аея]\p{L}*|заб[еи]?р\p{L}*|отв[её]з\p{L}*|прив[её]з\p{L}*|отда\p{L}*|в[еи]рн\p{L}*)(?!\p{L})/iu;
const wordsOf = (s) => String(s || '').toLowerCase().match(/[a-z]+|\d+/g) || [];

// Между номерами одного списка: «+», запятая, «&», «/», «and», «и», «และ» или просто пробел
const LIST_SEP = String.raw`\s*(?:[+,;&/]|and(?![a-z])|и(?!\p{L})|และ)?\s*`;
const LIST_ITEM = new RegExp(String.raw`^(${LIST_SEP})(?:([\p{L}][\p{L}\d .\-]{1,30}?)\s*(?=#))?(#\s?)?(\d{2,5})(?![\d.:%]|\p{L}|,\d)`, 'iu');
/**
 * Несколько номеров в одной строке — все, а не только первый (решение владельца 02.01.2027: из «#1124 + #284 #7032 + 7376»
 * портал узнал одну технику из четырёх). Номер без «#» тоже номер, если он стоит в списке. Список целиком без «#» —
 * только под названием модели (model). Замена («#4329 → #5129»), даты и предложения — не список.
 */
export function platesListed(line, model = null) {
  const s = String(line || '').replace(/[\p{Extended_Pictographic}️*_~]/gu, ' ').replace(/^\s*\d{1,2}\.\s+/, '').trim();
  const at = s.indexOf('#');
  if (at < 0 && !(model && /^\d{3,5}(\s*[+,;&/]\s*\d{3,5})+$/.test(s))) return [];
  const head = at > 0 ? s.slice(0, at).trim() : '';
  if (/\d{3,5}\s*[+,;&/]\s*$/.test(head) || /[:→]|->/.test(head) || SENTENCE.test(head) || SENTENCE_RU.test(head)) return [];
  const out = [];
  let rest = at > 0 ? s.slice(at) : s;
  let name = head || model;
  while (rest) {
    const m = LIST_ITEM.exec(rest);
    if (!m) break;
    const bare = !m[3];
    // Голое число в списке: не год и не две цифры
    if (bare && (m[4].length < 3 || (/^(19|20)\d\d$/.test(m[4]) && !/[+&]/.test(m[1])))) break;
    if (m[2]) name = m[2].trim();
    if (!out.some((p) => p.plate === m[4])) out.push({ plate: m[4], model: name || null });
    rest = rest.slice(m[0].length);
  }
  // После списка — только пояснение в скобках («(4 bikes)») или ничего
  if (/^\s*[^\s(]/u.test(rest)) return [];
  return out.length > 1 ? out : [];
}
// «Залог» с опечатками, по-русски, по-английски и по-тайски; «перенесли»: transferred, tranfered, moved, перенесён, переведён
const DEPOSIT_WORD = /(?<!\p{L})(?:d[eiya]{0,2}p[oa]?[sz]{1,2}[iea]{0,2}t\p{L}*|зал[оа]г\p{L}*|д[еи]п[оа]з[ие]т\p{L}*|มัดจำ)/iu;
const MOVED_WORD = /(?<!\p{L})(?:tr[ae]?n?s?f[eai]?r+\p{L}*|moved?|shift(?:ed)?|carried|пер[еи]н[её]?[сo]\p{L}*|п[еи]р[еи]в[её]?[дл]\p{L}*|остал\p{L}*|โอน)/iu;
/** Строка о залоге, где чужая машина только названа: «Deposit 15,000 rub was transferred for BYD #9321» */
function depositNote(line, plates) {
  const at = line.search(DEPOSIT_WORD);
  const plate = plateOf(line);
  if (at < 0 || !plate || plates.some((p) => p.plate === plate)) return false;
  return at < line.indexOf('#') || MOVED_WORD.test(line);
}
/** Номера, которые в отчёте стоят только в строке о переносе залога: чужие машины, ни аренды, ни денег у них нет */
export function depositOnlyPlates(text) {
  const lines = String(text || '').split('\n');
  const first = lines.map(plateOf).find(Boolean);
  const moved = new Set();
  const own = new Set();
  for (const line of lines) {
    const plate = plateOf(line);
    if (plate) (plate !== first && depositNote(line, [{ plate: first }]) ? moved : own).add(plate);
  }
  return new Set([...moved].filter((x) => !own.has(x)));
}
/**
 * Машина названа в записке («потом забери Hypermotard #1788», «залог перенесли на MG #744»), а машина отчёта уже
 * известна — это не ещё одна машина отчёта (решение 25.12). model — модель из шапки, когда госномера в ней нет:
 * «Customer wants the ADV350 #284» под «Honda ADV350» — та самая машина
 */
function onlyMentioned(line, plates, model, kind) {
  // Залог «перенесли на», «с», «тот же, что за» другую машину: в этой строке машина только названа (решение 29.12).
  // «Honda Forza #3303, deposit 5,000» — машина отчёта: номер стоит раньше слова «залог» и без «перенесли»
  if (plates.length && depositNote(line, plates)) return true;
  const said = modelOf(line);
  if (!said || !(SENTENCE.test(said) || (['booking', 'issue'].includes(kind) && SENTENCE_RU.test(said)))) return false;
  if (plates.length) return true;
  if (!model) return false;
  const mine = new Set(wordsOf(model).filter((w) => w.length > 2));
  const last = wordsOf(said).slice(-3);
  return !last.some((w) => mine.has(w) || [...mine].some((m) => m.length > 3 && w.length > 3 && (m.startsWith(w) || w.startsWith(m))));
}

// Отчёты, где клиент мог пересесть: «Honda CBR500R #5145 (changed from Rebel300 #4407)»
const SWAP_KINDS = new Set(['issue', 'return', 'extension', 'payment', 'pickup_task']);
// Отчёт может быть сразу о нескольких единицах: «#1124 + #284 #7032 + 7376»
const LIST_KINDS = new Set(['booking', 'issue', 'return', 'pickup_task', 'extension']);
const SWAPPED_FROM = /\b(?:changed|swapped|switched|exchanged)\s+from\b([^#\n]{0,40})#\s?(\d{2,5})(?!\d)/i;
/** На чём клиент ездил до этого: { plate, model } или null */
function swappedFrom(line) {
  const m = SWAPPED_FROM.exec(line);
  return m ? { plate: m[2], model: m[1].replace(/[^\p{L}\p{N} .-]+/gu, ' ').replace(/\s+/g, ' ').trim() || null } : null;
}

export const labelOf = (line) => {
  // «https://…» — ссылка, а не подпись поля
  const m = line.match(/^\s*([^:;]{1,40}?)\s*[:;](?!\/\/)\s*(.*)$/);
  return m ? { label: fixLabel(fixWords(unmix(m[1]).trim().toLowerCase().replace(/\s*\(.*?\)\s*/g, ' ').trim())), value: m[2].trim() } : null;
};

// «Changed the location» + ссылка на карту: поменяли место встречи, а не машину
const PLACE_CHANGE = /^\W*change(d)?\s+(the\s+)?(delivery |pick ?up |drop ?off |meeting )?(location|address|place|point)\s*[.:!]*\s*$/i;
/** Сообщение — о новом месте встречи (первая строка), а не о замене машины */
export const placeChange = (text) => PLACE_CHANGE.test(clean(text).split('\n')[0] || '');

/**
 * «Pick up at 11:00», «Pick up:» без «To» — задание забрать машину, если ниже в отчёте есть сама машина (решение владельца
 * 28.12). «Pick up: 500 thb» и фраза в переписке — нет
 */
const pickTask = (said, rows) => rows.length >= 3 && pickHead(said) !== null
  && rows.slice(1, 4).some((l) => !amountsIn(l).length && !SENTENCE.test(l) && (plateOf(l) || (saysCar(l) && l.length <= 40)));
/** Отчёт начинается с «Pick up» без «To» (для библиотеки: до 28.12 такие считались заметками) */
export const pickUpReport = (text) => { const body = clean(text); return pickTask(unmix(body.split('\n')[0]).toLowerCase(), body.split('\n').filter((l) => l.trim())); };
/** Под «Pick up» уже топливо, пробег и «Returned: 30,000 thb»: машину забрали и залог отдали — это возврат */
const pickedUp = (rows) => [/^\W*fuel\b.*\d/i, /^\W*mileage\b.*\d/i, /^\W*(returned|refunded)\b(?!.*\b(will|to be)\b).*\d/i].every((re) => rows.some((l) => re.test(l)));

/** Вид операции по первой строке; null — не операция */
export function kindOf(text) {
  const body = clean(text);
  if (!body || placeChange(text)) return null;
  const rows = body.split('\n').filter((l) => l.trim());
  const said = unmix(body.split('\n')[0]).replace(/[\p{Extended_Pictographic}️*_~]/gu, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  // Опечатки, пробелы внутри слова, «Reservation» (words.js) — в отчёте: из нескольких строк, с госномером или из пары
  // слов. Длинную фразу из переписки в отчёт не превращаем
  const first = rows.length >= 3 || /#\s?\d{2,5}\b/.test(body) || said.split(' ').length <= 3 ? fixHead(said) : said;
  // «Changed the bikes & Extension» — замена (продление учтём по датам)
  for (const [kind, re] of KINDS) if (re.test(first)) return kind;
  if (pickTask(said, rows)) return pickedUp(rows) ? 'return' : 'pickup_task';
  const short = body.replace(/[\p{Extended_Pictographic}️.!]/gu, '').trim().toLowerCase();
  if (short.length <= 24 && SHIFT_START.test(short)) return 'shift_start';
  if (short.length <= 24 && SHIFT_END.test(short)) return 'shift_end';
  if (/\bavailable\b/.test(first) && !/^(yes|no|not)\b/.test(first)) return 'question';
  return null;
}

// «Ремонт закончен / готова к аренде» (решение владельца 13.12): сообщение — не отчёт по шаблону, а заметка;
// Аналитик по нему снимает «в ремонте» в портале. Любое «ещё не», «будет», «нужно» — не считаем
const SERVICE_DONE = [
  /\b(repair|service|maintenance|fixing|work)s?\b[^.\n]{0,40}\b(completed?|done|finished|over)\b/,
  /\b(completed?|done|finished)\b[^.\n]{0,20}\b(repair|service|maintenance)\b/,
  /\bready\s+(for|to)\s+(rent|rental|use|go|pick ?up|issue|delivery)\b/,
  /\b(is|are|now|all|has|have|had|was|were|been|got)\s+(been\s+)?(fixed|repaired)\b|^\s*(fixed|repaired)\b/,
  // «Honda 7387 repaired», «#1891 fixed.» — фраза этим кончается
  /\b(fixed|repaired)\b\s*(?:[.!)✅]|👍)*\s*(\n|$)/,
  // «1891 ready», «ready #1891» — только номер и слово, без «к какому дню»
  /(#\d{2,5}\s*[-–—:,.]*\s*|\b\d{3,5}[ \t]*[-–—:,.]*[ \t]*)((is|are|now|all)\s+)*ready\s*(?:[.!)✅]|👍)*\s*(\n|$)/,
  /(^|\n)\s*ready\s*[-–—:,.]*\s*[^\d\n]{0,30}#?\d{3,5}\s*(?:[.!)✅]|👍)*\s*(\n|$)/,
  /\bback\s+from\s+(the\s+)?(service|repair|garage|workshop)\b/,
  /ремонт[^.\n]{0,30}(законч|заверш|готов|сделан)|(законч|заверш)[а-я]*\s+ремонт/,
  /готов[аоы]?\s+к\s+(аренде|выдаче|работе)|почин(или|ил|ена|ен)(?![а-яё])|отремонтирован/
];
// «Вернулась в офис» — тоже «из ремонта» (техника в портале «в ремонте»). Не считаем: едет в офис («back to office»),
// приехала с поломкой или на ремонт, вернулся клиент
const BACK_HOME = /\bback\s+(in|at)\s+(the\s+|our\s+)?(office|parking|base)\b/;
const BACK_BROKEN = /damag|broke|scratch|crack|crash|accident|problem|nois|\btow|leak|puncture|\bflat\b|\bbad\b|\bgarage\b|\bcheck|\bfor\s+(the\s+)?(repair|service|fix|maintenance)|\b(client|customer|driver)\b|\bi\s*['’]?a?m\b/;
// Ошибочное «нет» дешевле ошибочного «да»: по «нет» Аналитик спросит, по «да» — снимет ремонт сам
const NOT_DONE = new RegExp([
  /\?|\b(must|should|can|could|to|get|getting|being)\s+(be\s+|it\s+|them\s+)?(being\s+)?(fixed|repaired)\b|\bis\s+been\b|n['’]t\b/,
  /\b(not|never|no\s+ready|still|yet|will|would|going to|need|needs|waiting|wait|until|tomorrow|after|when|if|maybe|soon|later|cannot)\b/,
  /\b(cant|wont|dont|isnt|didnt|doesnt|hasnt|havent)\b/,
  /\b(almost|nearly|partially|partly|half|next|but|same|before|who|in\s+progress|evening|tonight|please|prepare|make)\b|\d\s*%|\bby\s+\d/,
  /(^|[^а-яё])не(?![а-яё])|ещ[её]|пока|будет|завтра|нужн|жд[её]м|после|когда|если|почти|частично|(^|[^а-яё])но(?![а-яё])/
].map((r) => r.source).join('|'));

/**
 * Сообщение говорит, что ремонт закончен и техника готова (без «ещё не», «будет», «нужно»).
 * Только текст: машину Аналитик берёт из госномеров сообщения
 */
export function serviceDoneOf(text) {
  const body = clean(text).toLowerCase();
  if (!body || body.length > 600) return false;
  if (!SERVICE_DONE.some((re) => re.test(body)) && !(BACK_HOME.test(body) && !BACK_BROKEN.test(body))) return false;
  return !NOT_DONE.test(body);
}

// Объём двигателя — не госномер («Forza 350 repaired»); остальные три цифры без # — госномер («Forza 891»)
const ENGINE_CC = new Set(['110', '115', '125', '150', '155', '160', '180', '200', '250', '300', '350', '400', '500', '530', '560', '650', '700', '750', '800', '900']);
/** Госномера в куске сообщения; деньги, километры и объём двигателя — не номера */
function platesIn(part, key) {
  const out = [];
  for (const m of part.matchAll(/(?:^|[^\d.,:/-])(#\s?)?(\d{2,5})(?![\d.,:/-]*\d)(?!\s*(?:thb|baht|฿|b\b|rub|usd|km|cc|k\b|%))/gi)) {
    if (m[1] || m[2] === key || m[2].length > 3 || (m[2].length === 3 && !ENGINE_CC.has(m[2]))) out.push(m[2]);
  }
  return out;
}
// В куске что-то сказано о машине («in garage», «repaired»), а не только номер и модель
const SAYS = /\b(in|at|to|is|are|on|for|was|has|have|will|with|not|still|need|needs|back|garage|workshop|office|repair|repaired|service|fixed|fixing|ready|done|finished|completed?|over|wait|waiting|client|took|broken?|damaged?|now)\b|[а-яё]{3,}/;

/**
 * То же об одной машине: в сообщении несколько номеров («1891 repaired / 7387 in garage», «#7387 in garage, 1891
 * repaired») — читаем только сказанное о ней. Заголовок без номера («Ready for rent:») — ко всем номерам под ним,
 * список номеров («#1891, #7387 repaired») — тоже
 */
export function serviceDoneFor(text, plate) {
  const key = String(plate || '').replace(/\D/g, '');
  const body = clean(text).toLowerCase();
  const all = new Set(platesIn(body, key));
  if (!key || all.size < 2) return serviceDoneOf(text);
  if (!all.has(key)) return false;
  const head = [];
  const blocks = [];
  let sep = '\n';
  // Запятая внутри числа («7,000») — не разделитель
  for (const part of body.split(/(\n|;|,(?!\d{3}(?!\d))|\s(?:and|и)\s|&)/)) {
    if (/^(\n|;|,|&|\s(and|и)\s)$/.test(part)) { if (sep !== '\n') sep = part; continue; }
    if (!part.trim()) continue;
    const plates = platesIn(part, key);
    const says = SAYS.test(part);
    const last = blocks.at(-1);
    if (!plates.length) {
      if (last) { last.text += `${sep}${part}`; last.says ||= says; } else head.push(part);
    } else if (last && !last.says && (!says || sep !== '\n')) {
      last.plates.push(...plates); last.text += `${sep}${part}`; last.says = says;
    } else blocks.push({ plates, text: part, says });
    sep = '';
  }
  const top = head.join('\n');
  if (NOT_DONE.test(top)) return false;
  const mine = blocks.filter((b) => b.plates.includes(key));
  const said = mine.filter((b) => b.says);
  return said.length ? said.every((b) => serviceDoneOf(b.text)) : serviceDoneOf(`${top}\n${mine.map((b) => b.text).join('\n')}`);
}

/* ------------------------------------------------------------ Контакт клиента */

// «+7 925 000-00-00», «+66 (81) 234 5678»; тайский без плюса — «081-234-5678»
const PHONE_RE = /\+\d[\d\s().-]{7,20}\d|(?<![\d+])0[689]\d(?:[\s-]?\d){7}(?!\d)/;
// Строка целиком — телефон (можно с «WhatsApp» / «Telegram» после него). Без плюса — только тайский мобильный:
// просто длинное число может быть счётом или номером заказа
const PHONE_LINE = /^(\+\d[\d\s().-]{7,20}\d|0[689]\d(?:[\s-]?\d){7})\s*[(,–-]?\s*(?:whats ?app|telegram|viber|line|wa|tg)?\s*\)?[.!]?$/i;
const MESSENGER_LINE = /^(telegram|whatsapp|line)$/i;
const phoneOk = (v) => { const n = String(v || '').replace(/\D/g, '').length; return n >= 9 && n <= 15; };
/** Похоже на контакт: телефон, @ник или ссылка на чат (а не «Contact: will send later») */
const contactLike = (v) => phoneOk(String(v || '').match(PHONE_RE)?.[0]) || phoneOk(/^[\d\s()+.-]+$/.test(v || '') ? v : '')
  || /^@[A-Za-z]\w{2,}/.test(v || '') || /(?:t|wa)\.me\//i.test(v || '');

/**
 * Контакт клиента в ответе сотрудника, написанном как угодно: «it's +7 925 …», «89250000000», «@nick telegram»,
 * «t.me/nick». Отметки людей («@66812345678», «@~Имя») — не контакт. null — контакта нет
 */
export function contactIn(text) {
  const body = clean(text).replace(/@~\S*/g, ' ').replace(/@\d{8,}/g, ' ');
  const bare = body.match(/(?<![\d#.,/])\d(?:[\s()-]{0,2}\d){9,14}(?![\d.,/])/)?.[0];
  // Без плюса: «5000 3000 1000» — суммы, а не телефон
  const sums = String(bare || '').split(/[\s()-]+/).filter((g) => /^\d{2,3}00$/.test(g)).length > 1;
  const phone = body.match(PHONE_RE)?.[0] || (sums ? null : bare);
  if (phoneOk(phone)) return phone.replace(/\s+/g, ' ').trim();
  const link = body.match(/(?:https?:\/\/)?t\.me\/([A-Za-z]\w{3,31})/i);
  if (link) return `@${link[1]}`;
  for (const line of body.split('\n')) {
    // «@nick» — ник, только если в строке больше ничего нет: «@Alex please send it» — обращение к сотруднику
    const m = line.trim().match(/^(?:(?:contact|client'?s?|customer'?s?|telegram|tg|nick(?:name)?|is|it'?s|ник|клиент|телеграм|контакт)[\s:–-]+)*@([A-Za-z]\w{2,31})\s*(?:\(?(?:telegram|tg|телеграм)\)?)?[.!]?$/i);
    if (m) return `@${m[1]}`;
  }
  return null;
}

/* ------------------------------------------------------------ Пересадки в одной аренде */

/** Машина из шапки отчёта по модели: «Honda ADV350» — это «Adv350 #284». Подходит не одна — null */
function plateByModel(said, plates) {
  const words = wordsOf(said).filter((w) => w.length > 2);
  const hit = plates.filter((p) => p.model && wordsOf(p.model).some((w) => w.length > 2 && words.includes(w)));
  return hit.length === 1 ? hit[0].plate : null;
}

/**
 * Часть аренды с пересадками одной строкой (решение владельца 25.12): «Jan 04 - 10: Yamaha Xmax300 #4596»,
 * «ADV350 #284 (10.01 - 24.01)» → { plate, model, from, to } или null. Без госномера — машина из шапки с этой
 * моделью; нет такой, но части уже начались — plate null (Аналитик спросит номер)
 */
function partOf(line, plates, started, ref) {
  const r = rangeOf(line, ref);
  if (!r || amountsIn(line).length) return null;
  const plate = plateOf(r.rest);
  const model = modelOf(r.rest)?.replace(/^[\s:;,–—-]+|[\s:;,–—(-]+$/g, '') || null;
  // «Клиент поменяет байк с 04.01 до 10.01 на #284» — рассказ, а не строка плана
  if (SENTENCE.test(model || '') || (model || '').length > 40) return null;
  if (plate) return { plate, model, from: r.from, to: r.to };
  if (!model || !/[a-z]{2}/i.test(model) || /\b(days?|months?|period|dates?|rent(al)?|total|time)\b/i.test(model)) return null;
  const known = plateByModel(model, plates);
  return known || started ? { plate: known, model, from: r.from, to: r.to } : null;
}

/** Строка, где только срок (и, может, число дней): «Rental period: October 4–8, 5 days» → { from, to, days } или null */
function datesLine(line, ref) {
  const r = rangeOf(line, ref);
  if (!r) return null;
  const rest = r.rest.replace(/^(?:rental\s+)?(?:period|dates?|rent)\s*[:;–—-]*/i, '').replace(/[\s:;,.()–—-]+/g, ' ').trim();
  const days = /^(\d{1,3}) (?:days?|nights?)$/i.exec(rest);
  return !rest || days ? { from: r.from, to: r.to, days: days ? Number(days[1]) : null } : null;
}

/**
 * «Forza300» под датами первой машины, а ниже свои «From / To»: клиент пересядет на неё, номер не написали.
 * Модель строки i или null
 */
function nextPartModel(lines, i, fields, plates) {
  const line = lines[i];
  if (!plates.length || !fields.from || !fields.to || fields.money.length) return null;
  const next = lines.slice(i + 1).find((l) => l);
  if (!next || !/^(from|fron|date)\s*[:;]/i.test(next) || !/\d/.test(next)) return null;
  if (line.length > 40 || !/[a-z]{2}/i.test(line) || MESSENGER_LINE.test(line) || SENTENCE.test(line) || /^\d+\s*(days?|months?)\b/i.test(line) || amountsIn(line).length) return null;
  return modelOf(line);
}

/* ------------------------------------------------------------ Два заказа в одном отчёте */

// Марки и модели: по ним видно, что строка без номера — машина («2. Hyundai Staria», «*Honda CBR650R*»)
const BRANDS = ['honda', 'yamaha', 'suzuki', 'kawasaki', 'ktm', 'ducati', 'harley', 'davidson', 'hd', 'bmw', 'royal', 'enfield', 'lambretta', 'lambreta', 'vespa', 'gpx', 'benelli', 'triumph', 'aprilia', 'husqvarna',
  'toyota', 'hyundai', 'mg', 'ford', 'haval', 'deepal', 'nissan', 'mazda', 'isuzu', 'mitsubishi', 'kia', 'byd', 'chevrolet', 'mercedes', 'benz', 'audi', 'lexus', 'subaru', 'neta', 'porsche', 'jeep', 'suv',
  'хонда', 'ямаха', 'сузуки', 'кавасаки', 'дукати', 'харлей', 'тойота', 'хендай', 'хендэ', 'форд', 'хавал', 'ниссан', 'мазда', 'мерседес', 'веспа'];
const MODELS = ['adv', 'xadv', 'pcx', 'click', 'scoopy', 'forza', 'rebel', 'cbr', 'cb', 'crf', 'transalp', 'africa', 'xmax', 'nmax', 'tmax', 'aerox', 'filano', 'fazzio', 'tracer', 'xsr', 'mt', 'burgman', 'vulcan', 'ninja', 'versys',
  'diavel', 'xdiavel', 'hypermotard', 'monster', 'scrambler', 'multistrada', 'sportster', 'meteor', 'himalayan', 'interceptor', 'primavera', 'sprint', 'veloz', 'yaris', 'vios', 'altis', 'corolla', 'camry', 'fortuner', 'hilux',
  'cross', 'ativ', 'majesty', 'commuter', 'staria', 'creta', 'stargazer', 'everest', 'ranger', 'raptor', 'ecosport', 'mustang', 'jolion', 'cruze', 'civic', 'city', 'crv', 'hrv', 'brv', 'jazz', 'almera', 'xpander', 'pajero', 'triton',
  'velar', 'wrangler', 'seal', 'dolphin', 'atto', 'адв', 'адвшка', 'форза', 'джолион', 'велоз', 'стария', 'эверест', 'рейнджер'];
const CAR_WORDS = [...BRANDS, ...MODELS];
const carWord = (w, list) => (list.includes(w) ? w : w.length >= 5 ? nearest(w, list, w.length >= 8 ? 2 : 1) : null);
const letters = (s) => String(s || '').toLowerCase().match(/[a-zа-яё]+/g) || [];
const saysCar = (line) => letters(line).some((w) => carWord(w, CAR_WORDS));
const MARKUP = /[*_~]/g;
// Черта между машинами: «×××××-×××××», «-----», «xxxx xxxx»
const SEPARATOR = /^[-_×xXхХ*=.\s]{3,}$/;
/** Одна и та же модель: сравниваем слова модели, а не марку («Honda ADV350» и «Honda Forza300» — разные) */
function likeModel(a, b) {
  const own = (s) => letters(s).filter((w) => w.length > 1 && !carWord(w, BRANDS)).map((w) => carWord(w, MODELS) || w);
  const x = own(a);
  const y = own(b);
  return x.length && y.length ? x.some((w) => y.includes(w)) : letters(a).some((w) => w.length > 2 && letters(b).includes(w));
}

const RENT_ITEM = new Set(['rent', 'rent_delivery']);
const ownerOf = (m) => m.plate || (m.order ? `#${m.order}` : '');

/**
 * Строка i — следующая машина отчёта без госномера, а ниже её даты или цена: «2. Hyundai Staria / From: … / Rent: …»,
 * когда у прежней машины своя «Rent» уже есть. Это отдельный заказ: свои дни и свои деньги (решение владельца 27.12).
 * Возвращает { model, plate } (plate — если номер этой модели есть в шапке) или null
 */
function nextOrder(lines, i, fields, plates) {
  const line = lines[i].replace(MARKUP, '').trim();
  const last = fields.money.at(-1);
  if (!last || !fields.money.some((m) => RENT_ITEM.has(m.key) && !m.common && (last.common || ownerOf(m) === ownerOf(last)))) return null;
  if (line.length > 50 || amountsIn(line).length || MESSENGER_LINE.test(line) || /^\d+\s*(days?|months?)\b/i.test(line)) return null;
  // «Customer will take the ADV350» — рассказ; «Yamaha Transferred» — телефон исправил «Tracer»
  if (SENTENCE.test(line) && letters(line).length > 3) return null;
  const words = letters(line).filter((w) => w.length > 2);
  const listed = words.length && lines.slice(1, i).some((l) => /^\d+\s*[.)]/.test(l) && words.every((w) => letters(l).includes(w)));
  if (!saysCar(line) && !listed) return null;
  const below = lines.slice(i + 1).filter((l) => l).slice(0, 3);
  const at = below.findIndex((l) => (/^(from|fron|date|rent|price)\b[^:;]{0,12}[:;]/i.test(l) && /\d/.test(l)) || (/\d/.test(l) && rangeOf(l)));
  if (at < 0 || below.slice(0, at).some((l) => plateOf(l) || SEPARATOR.test(l))) return null;
  const taken = new Set([plates[0]?.plate, ...(fields.blocks || []).map((b) => b.plate)].filter(Boolean));
  const free = plates.filter((p) => p.role === 'main' && !taken.has(p.plate));
  const model = modelOf(line)?.replace(/^\d+\s*[.)]\s*/, '') || line;
  const plate = free.filter((p) => likeModel(p.model, model))[0]?.plate || plateByModel(model, free);
  // Та же машина ещё раз под своей моделью («Honda ADV350» под «Honda ADV350 #5951») — не новая машина, если её не пронумеровали
  if (!plate && !/^\s*[2-9]\s*[.)]/.test(line) && plates[0]?.model && letters(plates[0].model).join() === letters(model).join()) return null;
  return { model, plate: plate || null };
}

// «(for both cars)», «Rent *2 bikes», «for 2 cars», «за обе» — строка сразу на все машины отчёта
const VEHICLES = '(?:cars?|bikes?|scooters?|vehicles?|motorbikes?|motorcycles?|motos?)';
const FOR_ALL = new RegExp(`\\b(?:bot{1,2}h|bouth|boths|all)\\s+(?:the\\s+)?${VEHICLES}\\b|\\bfor\\s+(?:bot{1,2}h|bouth|all|two)\\b|(?:[×x*]\\s*|\\b)[2-4]\\s*${VEHICLES}\\b|(?<![а-яё])за\\s+(?:обе|оба|две|два|вс[её])(?![а-яё])`, 'i');
/** Сумма строки — это аренда всех машин отчёта вместе (±1,5 %), с доставкой или без: «Total: 135,140 rub» */
function sumsAll(amounts, money) {
  const by = new Map();
  for (const m of money) if (!m.common) by.set(ownerOf(m), [...(by.get(ownerOf(m)) || []), m]);
  if (by.size < 2) return false;
  const inCur = (m, cur) => m.amounts?.find((a) => a.currency === cur)?.amount || 0;
  return amounts.some(({ amount, currency }) => {
    const rents = [...by.values()].map((list) => Math.max(0, ...list.filter((m) => RENT_ITEM.has(m.key)).map((m) => inCur(m, currency))));
    if (rents.some((x) => !x)) return false;
    const rent = rents.reduce((a, b) => a + b, 0);
    const more = [...by.values()].flat().filter((m) => ['delivery', 'pickup_fee', 'helmet_fee', 'box', 'child_seat'].includes(m.key)).reduce((s, m) => s + inCur(m, currency), 0);
    return [rent, rent + more].some((x) => Math.abs(amount - x) <= x * 0.015);
  });
}
const forAll = (line, key, amounts, money) => FOR_ALL.test(line) || (['total', 'rent', 'received', 'left', 'to_receive'].includes(key) && sumsAll(amounts, money));

/** Заказ отчёта, у которого не написали номер («Hyundai Staria 04.01–12.01»): { model, from, to, order } или null */
export const openOrder = (fields) => (fields?.blocks || []).find((b) => b.own && !b.plate) || null;
/** Номер машины второго заказа узнали: её даты и деньги — теперь под этим номером */
function giveOrder(fields, block, plate) {
  for (const m of fields.money || []) if (m.order && m.order === block.order) { m.plate = plate; delete m.order; }
  block.plate = plate;
}

/**
 * Отчёт с дописанным ответом сотрудника. Ответ читается и вместе с отчётом, и сам по себе (под первой строкой
 * отчёта): если отчёт кончается заметкой («Note! …»), приклеенный к нему ответ попал бы в ту же заметку
 */
export function parseAmended(text, add, ref = new Date()) {
  const both = parseMessage(`${text}\n${add}`, ref);
  const head = clean(text).split('\n')[0];
  const alone = head ? parseMessage(`${head}\n${add}`, ref) : null;
  if (!alone || alone.kind !== both.kind) return both;
  const fields = { ...both.fields };
  for (const [k, v] of Object.entries(alone.fields || {})) {
    if (['money', 'notes', 'assignees', 'model', 'blocks'].includes(k)) continue;
    if (fields[k] === undefined || fields[k] === null || fields[k] === '') fields[k] = v;
  }
  const seen = new Set((fields.money || []).map((m) => m.key));
  const money = [...(fields.money || []), ...(alone.fields?.money || []).filter((m) => !seen.has(m.key))];
  if (money.length) fields.money = money;
  const plates = both.plates.length ? both.plates : alone.plates;
  fillParts(both.kind, fields, plates, add, ref);
  return { ...both, fields, plates, status: both.plates.length ? both.status : alone.status };
}

// Две подписи в одной строке: «Deposit: 15,000 thb/ 500 usd Delivery: 900 thb» — вторая сумма не залог, а доставка.
// Делим только после суммы и только перед подписью с двоеточием
const TWO_LABELS = /((?:thb|baht|usdt|usd|rub|gbp|euros?|eur|aud|[$€£฿₽])\)?[ \t.,]*)[ \t]+(?=(?:rent|deposit|delivery(?:[ \t]*\+[ \t]*pick ?up)?|total|received|booking received|left amount)[ \t]*:[ \t]*[~≈]?\d)/gi;
const splitLabels = (body) => body.replace(TWO_LABELS, '$1\n');

/**
 * Словарь, который портал пополняет сам (learned.js, dictionary.js): дочитывает то, чего правила ниже не поняли.
 * Не подключён (тесты, проверка кода) — разбор только по правилам
 */
let learned = null;
export const setLearned = (fn) => { learned = fn || null; };
/** Разбор сообщения: правила кода, затем словарь — только пустые поля */
export function parseMessage(text, ref = new Date()) {
  const parsed = parsePlain(text, ref);
  if (!learned) return parsed;
  try { return learned(parsed, text, ref) || parsed; } catch (err) { console.error('Dictionary failed:', err.message); return parsed; }
}

/**
 * Полный разбор: { kind, status, plates: [{ plate, model, role }], fields }
 * role: 'main' — машина операции, 'from' / 'to' — при замене ('from' и в отчёте «#5145 (changed from #4407)»), 'later' — выдадут позже (второй заказ в отчёте
 * о выдаче, его дни ещё не начались): это бронь, а не аренда.
 * status: 'ok' — распознано; 'review' — операция, но не хватает главного.
 * knownKind — вид отчёта, если первую строку правила не поняли, а словарь её знает.
 */
export function parsePlain(text, ref = new Date(), knownKind = null) {
  const body = clean(text).replace(PORTAL_TAG, '').trim();
  // Фото или видео без подписи — их привяжем к отчёту, на который ответили
  if (!body) return { kind: 'media', status: 'ok', plates: [], fields: {} };
  // Вопрос самого Аналитика («🔎 Booking … Reply with the plate (#1234)») — не отчёт
  if (ANALYST_ASK.test(body)) return { kind: 'note', status: 'ok', plates: [], fields: {} };
  const base = kindOf(body);
  // Отмена брони — раньше остальных видов: «Booking cancelled» начинается как бронь (решение владельца 27.12)
  const cancel = OWN.test(text) || body.length > 1500 ? null : cancelIn(body);
  if (cancel && (cancel.head ? [null, 'booking', 'question', 'reschedule'].includes(base) : [null, 'question'].includes(base))) return parseCancel(body, cancel, ref);
  // Словарь узнал отмену по первой строке, которой код ещё не знает: сам не отменяет, спросит автора
  if (!base && knownKind === 'cancel') return parseCancel(body, { text: body.split('\n')[0].slice(0, 300), sure: false }, ref);
  const kind = base || knownKind;
  // «Return predeposit: 5.000 ₽» в ответ на бронь — это отмена: ответ ли это на бронь, решает cancelReport.js
  const back = cancel || OWN.test(text) || body.length > 1500 || !(!kind || ['question', 'return', 'payment'].includes(kind)) ? null : prepayBackIn(body);
  if (!kind) {
    // «-2856 / I paid the agent's commission out of my own funds» — расход из своих денег: сумму подтвердит бухгалтер
    const own = OWN.test(text) ? null : ownMoneyIn(body, amountsIn);
    return { kind: 'note', status: 'ok', plates: platesMentioned(body), fields: { ...(own ? { ownMoney: own } : {}), ...(back ? { prepayBack: back } : {}) } };
  }
  if (kind === 'shift_start' || kind === 'shift_end' || kind === 'question') {
    return { kind, status: 'ok', plates: platesMentioned(body), fields: kind === 'question' ? { text: body.slice(0, 300), ...(back ? { prepayBack: back } : {}) } : {} };
  }

  const lines = splitDates(splitLabels(body)).split('\n').map((l) => addColon(l.trim()));
  const fields = { money: [], notes: [], assignees: [] };
  // Отмена другой брони в примечании: «Note! Customer cancelled the booking for …»
  if (cancel) fields.cancel = { text: cancel.text, sure: cancel.sure };
  if (back) fields.prepayBack = back;
  const plates = [];
  // Госномер прямо в первой строке: «Rented #6907»
  const firstPlate = plateOf(lines[0]);
  if (firstPlate) plates.push({ plate: firstPlate, model: null, role: 'main' });
  let noteMode = false;
  let lastLabel = null;
  // Блок второй машины в одном отчёте: её даты, дни, цена в сутки (см. «Машины» ниже)
  let block = null;
  // «To» есть, а дата не читается («20.20.26»): после разбора — по дате начала и числу дней
  const unread = [];
  // Второй заказ в одном отчёте: деньги, написанные после его машины, — его (money[].plate; номера нет — money[].order).
  // 'common' — строки на все машины сразу (money[].common): «Total» всех аренд, «Deposit … (for both cars)» и всё ниже
  let order = null;
  let orders = 1;
  const mine = () => (order === 'common' ? { common: true } : typeof order === 'number' ? { order } : order ? { plate: order } : {});
  // Пересадки в одной аренде: первая часть — даты операции, остальные — fields.blocks (см. partOf)
  let parts = 0;
  // «Day: 2» — сутки, «7 days» — вместе с первым днём: так считаем дату возврата, если её не написали (term.js)
  const byDay = new Set();
  const terms = new Map();
  // «Chenge» между машинами: следующая — та, на которую клиент пересядет в этой же аренде
  let swap = false;
  if (kind === 'pickup_task') fields.time = timeOf(pickHead(unmix(lines[0]).toLowerCase())) || undefined;
  // Строка только с датами перед машиной («Jan 10 - 24», ниже «ADV350 #284») — дни следующей машины
  let ahead = null;
  // «We will change with Xmax300 #4596 on 01 Jan»: план пересадки в примечании — две части одной аренды (swapPlan.js)
  let plan = null;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) { lastLabel = null; continue; }
    if (/^note\s*!?:?$/i.test(line)) { noteMode = true; continue; }
    if (!plan && ['booking', 'issue'].includes(kind)) {
      plan = planAt(lines, i, fields, plates, ref);
      if (plan && !noteMode && !/^@/.test(line)) { fields.notes.push(line); continue; }
    }
    if (/^_{3,}$|^-{3,}$/.test(line)) { noteMode ||= 'line'; continue; }
    // «×××××-×××××» между машинами — просто черта
    if (order && SEPARATOR.test(line)) continue;
    // Под чертой — вторая машина со своими датами или деньгами: это второй заказ, а не заметка
    if (noteMode === 'line' && orderBelow(lines, i, plates)) noteMode = false;
    if (/^@/.test(line)) {
      fields.assignees.push(...line.split('@').slice(1).map((s) => s.replace(/^~/, '').split(/[,!]|\s+pls\b|\s+please\b/i)[0].trim()).filter(Boolean));
      const rest = line.replace(/^(@~?[^@,]+?)(,|\s+(?=pls|please))/i, '').trim();
      if (rest !== line && rest) fields.notes.push(rest);
      continue;
    }
    if (noteMode) {
      // «Contact» с телефоном под заметкой («Note! … / Contact / +7 …») — это контакт клиента, а не заметка.
      // Даты и суммы под заметкой не берём: там бывает второй заказ
      const own = !fields.contact && /^contact\s*(:|$)/i.test(line);
      const inline = own ? line.split(':').slice(1).join(':').trim() : '';
      const at = own && !inline ? lines.findIndex((l, k) => k > i && l) : -1;
      const value = inline || (at > 0 ? lines[at] : '');
      if (own && contactLike(value)) {
        fields.contact = value.replace(/\s+/g, ' ').trim();
        if (at > 0) i = at;
        continue;
      }
      if (fields.contact && MESSENGER_LINE.test(line)) continue;
      fields.notes.push(line);
      continue;
    }

    // «Jan 04 - 10: Yamaha Xmax300 #4596» — часть аренды: у каждой машины свои дни, оплата одна на все
    const part = ['booking', 'issue'].includes(kind) ? partOf(line, plates, parts > 0, ref) : null;
    if (part) {
      addPart(fields, plates, part, parts++);
      block = null;
      order = null;
      continue;
    }

    // Только даты: «Jan 04 - 10», «04.01.27 – 10.01.27 (7 days)»
    const span = ['booking', 'issue'].includes(kind) && !plateOf(line) && !parts ? datesLine(line, ref) : null;
    if (span) {
      const t = block || fields;
      if (t.from && t.to) ahead = span; else Object.assign(t, { from: span.from, to: span.to });
      if (span.days && t.from === span.from) t.days ??= span.days;
      continue;
    }

    if (['booking', 'issue'].includes(kind) && plates.length && fields.from && swapLine(line)) { swap = true; continue; }

    const lv = labelOf(line);
    const plate = plateOf(line);

    // Вторая машина под «Fuel:» / «Mileage:»: «30% (#6391)», «22,727 (#6391)». Её номер —
    // ещё одна машина операции, если её не было в шапке (кроме замены: там «откуда/куда»)
    const fuelMore = !lv && lastLabel === 'fuel' && /^\d{1,3}\s*%/.test(line);
    const kmMore = !lv && lastLabel === 'mileage' && /^\d[\d,.\s]*(km)?\s*(\(#?\d{2,5}\))?$/i.test(line);
    if (fuelMore || kmMore) {
      if (fuelMore) pushPercent(fields, line); else pushMileage(fields, line);
      if (plate && !plates.some((p) => p.plate === plate) && !plates.some((p) => p.role === 'from' || p.role === 'to')) {
        plates.push({ plate, model: null, role: 'main' });
      }
      continue;
    }

    const was = plate && !lv && SWAP_KINDS.has(kind) ? swappedFrom(line) : null;
    // Все номера строки — техника этой операции; даты и деньги ниже общие на всех
    const listed = !lv && !was && LIST_KINDS.has(kind) && !fields.from && !fields.money.length ? platesListed(line, !plates.length && i <= 3 ? fields.model : null) : [];
    if (listed.length) {
      const many = (x) => (x ? x.replace(/\(?\s*[*x×]?\s*\d{1,2}\s*(bikes?|cars?|scooters?|units?|pcs|шт\p{L}*|байк\p{L}*|машин\p{L}*)\s*\)?/iu, '').trim() : null) || null;
      for (const p of listed) if (!plates.some((x) => x.plate === p.plate)) plates.push({ plate: p.plate, model: many(p.model || fields.model), role: 'main' });
      continue;
    }
    if (plate && !lv && !was && onlyMentioned(line, plates, fields.model, kind)) { fields.notes.push(line); continue; }
    // Машины: строки «Модель #1234» до полей, «From: X #1» / «To: Y #2» при замене, «1. 🏍️ ADV 350 #1124»
    if (plate && (!lv || /^(from|to|fron)$/.test(lv.label))) {
      // «… (changed from Rebel300 #4407)» — замена: прежняя машина ('from') уже у нас. Может стоять и отдельной строкой
      if (was && !plates.some((p) => p.plate === was.plate) && (was.plate !== plate || plates.length)) plates.push({ ...was, role: 'from' });
      if (was && was.plate === plate) continue;
      const role = lv?.label === 'to' ? 'to' : lv && /^(from|fron)$/.test(lv.label) ? 'from' : 'main';
      // Номер машины второго заказа — в ответе сотрудника: «2. Hyundai Staria #1193»
      const open = role === 'main' && !plates.some((p) => p.plate === plate) ? (fields.blocks || []).find((b) => b.own && !b.plate && likeModel(b.model, line)) : null;
      if (open) {
        plates.push({ plate, model: modelOf(line) || open.model, role });
        giveOrder(fields, open, plate);
        continue;
      }
      if (!plates.some((p) => p.plate === plate && p.role === role)) plates.push({ plate, model: modelOf(line), role });
      // Вторая машина после дат первой («Changed the bikes»: новая машина с датами, ниже старая со своим
      // продлением): с этой строки даты, дни и цена в сутки — её, а не всей операции (datesFor)
      if (role === 'main' && plates.length > 1 && (fields.from || fields.to || fields.days)) {
        block = { plate, from: ahead?.from || null, to: ahead?.to || null, days: null, months: null, perDay: null, part: swap || null };
        ahead = null;
        (fields.blocks ||= []).push(block);
      }
      // Пересадка в одной аренде — деньги одни на обе машины
      if (role === 'main' && plates.length > 1 && !swap && (block || fields.money.length)) order = plate;
      swap = false;
      continue;
    }
    // Следующая машина без номера со своими датами и деньгами — отдельный заказ
    const next = ['booking', 'issue'].includes(kind) && !plate && !lv ? nextOrder(lines, i, fields, plates) : null;
    if (next) {
      orders += 1;
      block = { plate: next.plate, model: next.plate ? null : next.model, from: ahead?.from || null, to: ahead?.to || null, days: null, months: null, perDay: null, own: true, order: next.plate ? null : orders };
      ahead = null;
      (fields.blocks ||= []).push(block);
      order = next.plate || orders;
      continue;
    }
    if (MODEL_KINDS.has(kind) && !plate && !lv && (plates.length === 0 || (plates.length === 1 && !plates[0].model && i === 1)) && !fields.model && i <= 3 && !/^(contact|telegram|whatsapp)$/i.test(line) && !/\d+\s*(days?|months?)\b/i.test(line)) {
      // Бронь без госномера: «Honda CB650R», «🏍️XADV 750»
      const model = modelOf(line);
      if (model && /[a-z]/i.test(model) && model.length <= 40) {
        if (plates.length === 1 && !plates[0].model) plates[0].model = model;
        else fields.model = model;
        continue;
      }
    }

    const later = ['booking', 'issue'].includes(kind) && !plate && !lv ? nextPartModel(lines, i, fields, plates) : null;
    if (later) {
      block = { plate: null, model: later, from: null, to: null, days: null, months: null, perDay: null, part: true };
      (fields.blocks ||= []).push(block);
      continue;
    }

    if (/^contact$/i.test(line) || /^contact\s*:/i.test(line)) {
      const inline = line.split(':')[1]?.trim();
      const next = inline || lines.slice(i + 1).find((l) => l);
      if (next) fields.contact = next.replace(/\s+/g, ' ').trim();
      if (!inline) i = lines.indexOf(next, i + 1);
      continue;
    }

    // Суммы на отдельной строке после подписи («Mileage: 27994 (#7376)\n 24896 (#7037)»)
    if (!lv) {
      if (lastLabel === 'fuel' && /%/.test(line)) { pushPercent(fields, line); continue; }
      if (lastLabel === 'mileage' && /\d/.test(line)) { pushMileage(fields, line); continue; }
      if (lastLabel === 'location' && !fields.location) { fields.location = line; continue; }
      const term = /^\d+(?:[.,]5)?\s*(days?|months?)\b/i.test(line) ? termOf(line) : null;
      if (term) { setTerm(block || fields, term); terms.set(block || fields, term); continue; }
      const perDay = line.match(/([\d,.]+)\s*(thb|baht|usd|usdt|€|\$)\s*per day/i);
      if (perDay) { (block || fields).perDay = { amount: parseNumber(perDay[1]), currency: CURRENCIES[perDay[2].toLowerCase()] }; continue; }
      if (/^no helmets?\b/i.test(line)) { fields.helmets = 0; continue; }
      if (/^no booking payments? received/i.test(line)) { fields.bookingPaid = false; continue; }
      if (MESSENGER_LINE.test(line)) continue;
      const amounts = amountsIn(line);
      if (amounts.length) {
        if (order && forAll(line, 'other', amounts, fields.money)) order = 'common';
        fields.money.push({ key: 'other', label: line.slice(0, 60), amounts, text: line, ...mine() });
        continue;
      }
      fields.notes.push(line);
      continue;
    }

    const { label, value } = lv;
    lastLabel = null;
    if (label === 'location' || label === 'location https') {
      fields.location = value || null;
      if (!value) lastLabel = 'location';
      continue;
    }
    if (label === 'fuel' && /%/.test(value)) { pushPercent(fields, value); lastLabel = 'fuel'; continue; }
    if (label === 'mileage') { pushMileage(fields, value); lastLabel = 'mileage'; continue; }
    // Даты — операции или машины своего блока; первая дата операции дальше уже не перезаписывается чужой
    // Срок по частям уже известен — общие «From / To» его не меняют
    if (parts && !block && /^(from|fron|date|to|return|rental start(ed)?|rental ends?)$/.test(label) && reportDate(value, ref)) continue;
    const dated = /^(from|fron|date|to|return|rental start(ed)?|rental ends?)$/.test(label);
    // Дни пересадки у обеих машин уже известны — ниже общий срок аренды: «Date: 26.12.26 / Return: 6.01.26 / Day: 11»
    if (dated && block?.part && block.from && block.to && reportDate(value, ref)) { block = null; parts += 1; continue; }
    // «Date: 26.12.26 - 2.01.27, at: 16:00» — обе даты в одной строке
    const both = /^(from|fron|date|rental start(ed)?)$/.test(label) ? rangeOf(noTime(value), ref) : null;
    if (both) { Object.assign(block || fields, { from: both.from, to: both.to }); continue; }
    if (/^(from|fron|date|rental start(ed)?)$/.test(label)) { const t = block || fields; t.from = reportDate(value, ref) || t.from; continue; }
    if (/^(to|return|rental end(s)?|rental ends)$/.test(label)) {
      const t = block || fields;
      const d = reportDate(value, ref);
      if (d) t.to = d; else if (/\d/.test(value)) unread.push([t, value]);
      continue;
    }
    if (label === 'day' || label === 'days') {
      const term = termOf(value, { bare: true });
      if (term) { setTerm(block || fields, term); terms.set(block || fields, term); byDay.add(block || fields); }
      continue;
    }
    if (NEXT_PAY.test(label.replace(/^[^\p{L}]+/u, ''))) { fields.nextPayment = payDay(value, ref) || parseDate(value, ref); continue; }
    if (/^(time|delivery time|pick up time)$/.test(label)) { fields.time = value; continue; }
    // Кто вёз: курьер, который сам доставил или забрал (отчёт пишет другой) — Диспетчер засчитает поездку ему
    if (/^(courier|delivered by|delivery by|picked up by|driver|кто в[её]з|курьер|คนส่ง)$/.test(label) && value && !amountsIn(value).length
      && (/\p{L}/u.test(value) || value.replace(/\D/g, '').length >= 8)) {
      fields.courier = value.replace(/^@~?/, '').replace(/\s+/g, ' ').trim().slice(0, 60);
      continue;
    }
    if (label === 'number') { fields.contact = value.replace(/^tg:\s*@?/i, '@').replace(/\s+/g, ' ').trim(); continue; }
    if (/^helmets?$/.test(label) && !amountsIn(value).length) {
      const n = value.match(/\d+/);
      fields.helmets = n ? Number(n[0]) : fields.helmets;
      continue;
    }

    let amounts = amountsIn(value);
    let key = MONEY_LABELS.find(([, re]) => re.test(label))?.[0] || 'other';
    // «1 month: 12,500 thb» — аренда за этот срок, если строки «Rent» в отчёте нет (решение владельца 25.12).
    // Две такие строки («17 days: …» и «3 days: …») — цена по частям: что из них итог, решает «Total»
    const term = ['booking', 'issue'].includes(kind) && key === 'other' ? /^(\d{1,2}) (month|day)s?$/.exec(label) : null;
    if (term && amounts.length) {
      const other = lines.filter((l) => l !== line && (/^(rent|price|total rent)\b/i.test(l) || /^\d{1,2} (month|day)s?\s*[:;]/i.test(l)) && amountsIn(l).length);
      if (!other.length) { key = 'rent'; const t = block || fields; t[`${term[2]}s`] ??= Number(term[1]); }
    }
    // «Price: 1.780 * 2 = 3.560» — без валюты: аренда в батах
    if (!amounts.length && key === 'rent') amounts = [productOf(value)].filter(Boolean);
    if (amounts.length) {
      // «Deposit: 15,000 rub was transferred for BYD #9321» под «Deposit: 15,000 rub» — тот же залог, а не второй
      if (key === 'deposit' && depositNote(line, plates) && fields.money.some((m) => m.key === 'deposit')) { fields.notes.push(line); continue; }
      if (order && forAll(line, key, amounts, fields.money)) order = 'common';
      fields.money.push({
        key, label: label.slice(0, 40), amounts, text: line,
        cash: /\bcash\b/i.test(value) || undefined,
        transfer: /transfer|bank|wallet/i.test(value) || undefined,
        ...mine()
      });
      continue;
    }
    fields.notes.push(line);
  }

  for (const [t, value] of unread) if (!t.to) { const d = dateByDays(value, t.from, t.days); if (d) t.to = d; }
  // Дату возврата не написали, но есть начало и срок («Date: 25.12.26 / Day: 2») — считаем сами (решение владельца 28.12)
  if (['booking', 'issue', 'extension'].includes(kind)) {
    for (const t of [fields, ...(fields.blocks || [])]) {
      if (t.to || !t.from || unread.some(([x]) => x === t)) continue;
      const d = endBy(t.from, terms.get(t) || t, byDay.has(t));
      if (d) t.to = d;
    }
  }
  if (fields.time === undefined) delete fields.time;

  // Слова «Contact» нет, но телефон стоит отдельной строкой — это контакт клиента
  if (!fields.contact) {
    const k = fields.notes.findIndex((l) => PHONE_LINE.test(l) && phoneOk(l.match(PHONE_LINE)[1]));
    if (k >= 0) fields.contact = fields.notes.splice(k, 1)[0].match(PHONE_LINE)[1].replace(/\s+/g, ' ').trim();
  }

  if (plan) addPlan(kind, fields, plates, plan);
  if (fields.blocks) {
    fields.blocks = fields.blocks.map((b) => Object.fromEntries(Object.entries(b).filter(([, v]) => v !== null)));
    markBlocks(kind, fields, plates, ref);
  }
  fixExtraZero(fields);
  if (!fields.money.length) delete fields.money;
  if (!fields.notes.length) delete fields.notes;
  if (!fields.assignees.length) delete fields.assignees;

  // Шаблон менеджера «change: 🏍️Rebel #4407 … RENT … 🚘MG #744»: первая машина — старая, последняя — новая
  if ((kind === 'changed' || kind === 'change_task') && !plates.some((p) => p.role !== 'main')) {
    const mains = plates.filter((p) => p.role === 'main');
    if (mains.length >= 2) {
      mains[0].role = 'from';
      mains[mains.length - 1].role = 'to';
    }
  }

  // Без госномера нормальны только бронь (машину выберут позже) и общие оплаты
  const needsPlate = !['booking', 'payment', 'service'].includes(kind);
  const changeOk = kind !== 'changed' && kind !== 'change_task' || plates.some((p) => p.role === 'to');
  const status = (needsPlate && !plates.length) || !changeOk ? 'review' : 'ok';
  return { kind, status, plates, fields };
}

/**
 * «Booking cancelled»: чья бронь — машина, контакт, даты; суммы не читаем (что с предоплатой — решает cancelReport.js).
 * Машина, которую клиент взял вместо этой («rented Xmax #4596 instead»), — только упоминание
 */
function parseCancel(body, cancel, ref) {
  const lines = body.split('\n').map((l) => addColon(l.trim())).filter(Boolean);
  const fields = { cancel: { text: cancel.text, sure: cancel.sure } };
  const plates = [];
  for (const [i, line] of lines.entries()) {
    if (/^contact\s*(:|$)/i.test(line)) {
      const value = line.split(':').slice(1).join(':').trim() || lines[i + 1] || '';
      if (value && !fields.contact) fields.contact = value.replace(/\s+/g, ' ').trim();
    }
    for (const m of line.matchAll(/#\s?(\d{2,5})\b/g)) {
      if (plates.some((p) => p.plate === m[1])) continue;
      const model = modelOf(line);
      plates.push({ plate: m[1], model: model && model.length <= 40 && !SENTENCE.test(model) ? model.replace(/[\s:;,–—-]+$/, '') : null,
        role: takenInstead(line.slice(0, m.index)) ? 'mention' : 'main' });
    }
    const lv = labelOf(line);
    const r = rangeOf(line, ref);
    if (r && !fields.from) Object.assign(fields, { from: r.from, to: r.to });
    else if (lv && /^(from|fron|date|rental start(ed)?)$/.test(lv.label)) fields.from ||= reportDate(lv.value, ref) || undefined;
    else if (lv && /^(to|return|rental ends?)$/.test(lv.label)) fields.to ||= reportDate(lv.value, ref) || undefined;
    if (i > 0 && !fields.model && !plates.length && line.length <= 40 && !lv && !SENTENCE.test(line) && /[a-z]{2}/i.test(line) && !PHONE_LINE.test(line) && !/^contact$/i.test(line)) fields.model = modelOf(line);
  }
  fields.contact ||= contactIn(body) || undefined;
  return { kind: 'cancel', status: 'ok', plates, fields: JSON.parse(JSON.stringify(fields)) };
}

const nextDay = (iso, n = 1) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** Часть аренды с пересадками: первая — машина и даты операции, остальные — блоки; той же машины второй раз — again */
function addPart(fields, plates, part, n) {
  const at = part.plate ? plates.find((p) => p.plate === part.plate) : null;
  if (at) at.model ||= part.model;
  // Даты первой машины уже стояли под ней («Xmax #4596 / From … / To …»), а эта строка — о другой: следующая часть
  if (!n && !(fields.from && fields.to && plates[0] && plates[0].plate !== part.plate)) {
    // Первая часть — первая машина отчёта: в шапке машины могут стоять в другом порядке
    if (at) plates.splice(plates.indexOf(at), 1);
    plates.unshift(at || { plate: part.plate, model: part.model, role: 'main' });
    fields.from = part.from;
    fields.to = part.to;
    return;
  }
  if (part.plate && !at) plates.push({ plate: part.plate, model: part.model, role: 'main' });
  const again = Boolean(part.plate) && (plates[0]?.plate === part.plate || (fields.blocks || []).some((b) => b.plate === part.plate));
  (fields.blocks ||= []).push({ plate: part.plate, model: part.plate ? null : part.model, from: part.from, to: part.to, part: true, again: again || null });
}

/** План пересадки в строке i; фразу перенесли на следующие строки («We will change with / Xmax #4596 / on 01 Jan») — вместе с ними */
function planAt(lines, i, fields, plates, ref) {
  if (!saysSwap(lines[i])) return null;
  const about = { own: plates[0]?.plate, from: fields.from, to: fields.to, ref, readDate: reportDate };
  const below = lines.slice(i + 1).filter((l) => l).slice(0, 2);
  for (let n = 0; n <= below.length; n += 1) {
    // Дальше — телефон, упоминание или своё поле: это уже не та фраза
    if (n && (/^@/.test(below[n - 1]) || labelOf(below[n - 1]) || PHONE_LINE.test(below[n - 1]))) break;
    const hit = swapPlanIn([lines[i], ...below.slice(0, n)].join(' '), about);
    if (hit) return hit;
  }
  return null;
}

/** План из примечания → вторая часть аренды. Части уже написаны по датам или машин в отчёте больше — отчёт не меняем */
function addPlan(kind, fields, plates, plan) {
  const mains = plates.filter((p) => p.role === 'main');
  if (fields.blocks?.length || !mains.length || mains.slice(1).some((p) => p.plate !== plan.plate) || plates.some((p) => ['from', 'to'].includes(p.role))) return;
  if (!(plan.day > fields.from && plan.day < fields.to)) return;
  // В отчёте о выдаче вторую машину ещё не выдали: на неё бронь
  const role = kind === 'issue' ? 'later' : 'main';
  const at = plates.find((p) => p.plate === plan.plate);
  if (at) Object.assign(at, { role, model: at.model || plan.model }); else plates.push({ plate: plan.plate, model: plan.model, role });
  fields.blocks = [{ plate: plan.plate, model: null, from: plan.day, to: fields.to, part: true }];
  fields.to = plan.day;
}

/** Строка i под чертой — новая машина, а ниже (до следующей черты) её даты или деньги */
function orderBelow(lines, i, plates) {
  const plate = plateOf(lines[i]);
  if (!plate || labelOf(lines[i]) || !plates.length || plates.some((p) => p.plate === plate)) return false;
  for (const line of lines.slice(i + 1)) {
    if (SEPARATOR.test(line)) return false;
    if (/^(from|to|rent|price|total|extension)\s*[:;]/i.test(line) && (parseDate(line) || amountsIn(line).length)) return true;
  }
  return false;
}

/**
 * Что значит второй блок отчёта:
 *   same — та же аренда, клиент пересядет на эту машину (дни подряд, оплата одна на все машины);
 *   again — та же машина второй раз («4596, потом 284, потом снова 4596»); без plate — номер не написали;
 *   роль машины 'later' — в отчёте о выдаче её ещё не выдали: дни начинаются позже (бронь, а не аренда).
 */
function markBlocks(kind, fields, plates, ref) {
  // Части одной аренды (partOf) написаны списком: оплата у них одна, где бы она ни стояла
  const parts = fields.blocks.every((b) => b.part);
  for (const b of fields.blocks) delete b.part;
  // Та же машина второй раз под своими датами («Xmax #4596 / даты / ADV #284 / даты / Xmax #4596 / даты»)
  if (['booking', 'issue'].includes(kind) && fields.to) {
    fields.blocks.forEach((b, i) => {
      if (b.plate && b.from && b.to && b.from >= fields.to && (plates[0]?.plate === b.plate || fields.blocks.slice(0, i).some((x) => x.plate === b.plate))) b.again = true;
    });
  }
  if (['booking', 'issue'].includes(kind) && (parts || !fields.money.some((m) => !m.plate))) {
    let end = fields.to || null;
    for (const b of fields.blocks) {
      if (b.own || !end || !b.from || !b.to || b.from < end || b.from > nextDay(end)) break;
      b.same = true;
      end = b.to;
    }
  }
  if (!['issue', 'extension', 'payment'].includes(kind)) return;
  const today = new Date(ref.getTime() + 7 * 3600000).toISOString().slice(0, 10);
  const p0 = plates[0]?.plate;
  for (const b of fields.blocks) {
    if (!b.from || b.from <= nextDay(today)) continue;
    // Первая машина отчёта, на которую клиент ещё раз пересядет, выдана сейчас
    if (b.again && p0 === b.plate) continue;
    for (const p of plates) if (p.plate === b.plate && p.role === 'main') p.role = 'later';
  }
}

/** Часть аренды, у которой не написали номер («Forza300 / 05.01–09.01»): { model, from, to } или null */
export const openPart = (fields) => (fields?.blocks || []).find((b) => b.same && !b.plate) || null;

/**
 * Номер для такой части — из ответа сотрудника («#7051», «1. XMAX300 #278 2. FORZA300 #7051»): номера, которых у частей
 * отчёта ещё нет, по порядку. Меняет fields.blocks и plates. true — номер нашёлся
 */
export function fillParts(kind, fields, plates, add, ref = new Date()) {
  if (!openPart(fields) && !openOrder(fields)) return false;
  const first = plates.find((p) => p.role === 'main')?.plate;
  const used = new Set([first, ...fields.blocks.map((b) => b.plate)].filter(Boolean));
  const said = [...new Set([...String(add || '').matchAll(/#\s?(\d{2,5})\b/g)].map((m) => m[1]))].filter((n) => !used.has(n));
  let done = false;
  const today = new Date(ref.getTime() + 7 * 3600000).toISOString().slice(0, 10);
  fields.blocks = fields.blocks.map((b) => {
    if (!(b.same || b.own) || b.plate || !said.length) return b;
    const plate = said.shift();
    const role = kind === 'issue' && b.from > nextDay(today) ? 'later' : 'main';
    const at = plates.find((p) => p.plate === plate);
    if (at) Object.assign(at, { role, model: at.model || b.model || null });
    else plates.push({ plate, model: b.model || null, role });
    done = true;
    if (b.own) giveOrder(fields, { ...b }, plate);
    const { model: _, order: __, ...rest } = b;
    return { ...rest, plate };
  });
  return done;
}

/** Деньги первого заказа отчёта (у второго — money[].plate или money[].order, общие — money[].common). Оплата одна на всех — все строки */
export function mainMoney(fields) {
  const all = fields?.money || [];
  const own = all.filter((m) => !m.plate && !m.order && !m.common);
  return own.length ? own : all;
}

function pushPercent(fields, text) {
  for (const m of text.matchAll(/(\d{1,3})\s*%\s*(?:\(#?(\d{2,5})\))?/g)) {
    (fields.fuel ||= []).push({ percent: Number(m[1]), plate: m[2] || null });
  }
}

function pushMileage(fields, text) {
  for (const m of text.matchAll(/(\d[\d,.\s]*\d|\d)\s*(?:km|thb)?\s*(?:\(#?(\d{2,5})\))?/gi)) {
    const value = parseNumber(m[1]);
    if (value && value >= 10) (fields.mileage ||= []).push({ km: value, plate: m[2] || null });
  }
}

/** Блок машины в отчёте. Её повторный блок (again: пересядет на неё ещё раз) — отдельная часть, см. againOf */
export const blockOf = (fields, plate) => (fields?.blocks || []).find((b) => b.plate === String(plate) && !b.again) || null;
/** Дни, когда клиент вернётся на эту же машину: [{ from, to, same, n }] — n: какая это часть аренды (2, 3 …) */
export const againOf = (fields, plate) => (fields?.blocks || []).map((b, i) => ({ ...b, n: i + 2 })).filter((b) => b.again && b.plate === String(plate) && b.from && b.to);
/** Все дни машины в отчёте: свои даты и дни, когда клиент на неё вернётся: [{ from, to }] */
export const spansFor = (fields, plate) => [datesFor(fields, plate), ...againOf(fields, plate)].map((x) => ({ from: x.from || null, to: x.to || null }));
/** Части аренды с пересадками: [{ plate, model, from, to }] по порядку; отчёт без пересадок — null */
export function partsOf(data) {
  const f = data?.fields || {};
  const same = (f.blocks || []).filter((b) => b.same);
  const first = (data?.plates || []).find((p) => p.role === 'main' || p.role === 'later');
  if (!same.length || !first || !f.from || !f.to) return null;
  const model = (plate) => (data.plates || []).find((p) => p.plate === plate)?.model || null;
  return [{ plate: first.plate, model: first.model || null, from: f.from, to: f.to },
    ...same.map((b) => ({ plate: b.plate || null, model: b.model || model(b.plate), from: b.from, to: b.to }))];
}

/**
 * Даты операции для этой машины: в отчёте о нескольких машинах у каждой свой блок («Changed the bikes»:
 * новая машина с датами, ниже старая со своим продлением). Нет своего блока или в нём нет дат — даты операции
 */
export function datesFor(fields, plate) {
  const f = fields || {};
  const b = plate ? blockOf(f, plate) : null;
  if (!b || (!b.from && !b.to)) return { from: f.from || null, to: f.to || null, days: f.days || null, perDay: f.perDay || null };
  return { from: b.from || null, to: b.to || null, days: b.days || null, perDay: b.perDay || null };
}

/** Госномера, упомянутые в обычной переписке («MG3 #2474 не заводится») */
function platesMentioned(body) {
  return [...new Set([...body.matchAll(/#\s?(\d{2,5})\b/g)].map((m) => m[1]))].map((plate) => ({ plate, model: null, role: 'mention' }));
}
