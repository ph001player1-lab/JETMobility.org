/**
 * ============================================================================
 * Срок и пересадка в отчётах группы (решение владельца 28.12)
 * ============================================================================
 *  - «Day: 2» и «7 days» без даты возврата: дату считает код. «Day: N» менеджер пишет сутками (25.12 + 2 = 27.12),
 *    «N days» под «From» — вместе с первым днём (01.12 + 7 дней = 07.12): так сходятся отчёты, где есть обе даты;
 *  - «Day: 1 month», «Day: 1.5 months (45 days)», «1 month + 7 days» — месяцы и дни, а не «1 день»;
 *  - «From: 21.10.26 To: 03.11.26» одной строкой — две даты;
 *  - «Chenge» отдельной строкой между двумя машинами — клиент пересядет на вторую;
 *  - «Pick up at 11:00» — задание забрать машину, хотя «To» не написали.
 * Код без базы и без ИИ.
 * ============================================================================
 */
import { nearest, typos } from './words.js';

const DAY_MS = 86400000;
const shift = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
/** Тот же день через n месяцев; 31.01 + 1 месяц = 28.02 */
function addMonths(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}

const DAYS = /(\d{1,3})\s*-?\s*(?:days?|dais|dyas|nights?|дн(?:я|ей|и)?|день|сут(?:ок|ки)|วัน)(?![\p{L}])/iu;
const MONTHS = /(\d{1,2}(?:[.,]5)?)?\s*-?\s*(?:months?|mounths?|monts?|moths?|mnths?|месяц(?:а|ев)?|мес|เดือน)(?![\p{L}])/iu;
/**
 * Срок из «Day: …» или из строки: { days, months } (чего нет — null) или null. «(45 days)» точнее, чем «1.5 months».
 * bare — просто число значит дни («Day: 11»)
 */
export function termOf(value, { bare = false } = {}) {
  const s = String(value || '');
  const m = MONTHS.exec(s);
  const d = DAYS.exec(s);
  const plus = m && d && /[+&]|\band\b|(^|\s)и(\s|$)/i.test(s);
  if (d && !plus) return { days: Number(d[1]) || null, months: null };
  if (m) {
    const n = Number(String(m[1] || '1').replace(',', '.'));
    if (!n || n > 24) return null;
    return { months: Math.floor(n) || null, days: (n % 1 ? 15 : 0) + (plus ? Number(d[1]) : 0) || null };
  }
  const n = bare ? parseInt(s, 10) : 0;
  return n > 0 && n <= 400 ? { days: n, months: null } : null;
}

/** Дата возврата по сроку: byDay — «Day: N» (сутки), иначе «N days» с первым днём */
export function endBy(from, { days = null, months = null }, byDay) {
  if (!from || !(days || months) || (days || 0) > 400 || (months || 0) > 24) return null;
  const to = shift(months ? addMonths(from, months) : from, (days || 0) - (byDay ? 0 : 1));
  return to >= from ? to : null;
}

// Конец срока в той же строке: «From: 21.10.26 To: 03.11.26», «Date: 21.10.26, return: 03.11.26»
const TWO_DATES = /(\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?)[ \t,;–—-]*[ \t]+(?=(?:to|till?|until|return|end)[ \t]*[:;][ \t]*\d{1,2}[./]\d)/gi;
export const splitDates = (body) => body.replace(TWO_DATES, '$1\n');

/** Время в строке с датой («, at 16:00», «10:00 - 12:00») — не второй день срока */
export const noTime = (s) => String(s || '').replace(/\(?\b(?:at\s*)?\d{1,2}\s*[:.]\s*\d{2}\s*(?:[ap]\.?\s?m\b\.?)?(?![./\d])(?:\s*[-–—]\s*\d{1,2}[:.]\d{2}(?![./\d]))?\)?/gi, (m) => (m.includes(':') || /[ap]\.?\s?m/i.test(m) ? ' ' : m));

const SWAP = ['change', 'changed', 'changes', 'exchange', 'swap', 'switch', 'замена', 'меняем', 'поменяем', 'пересадка', 'обмен'];
const SWAP_REAL = new Set(['charge', 'charged', 'charges', 'chance', 'chane', 'swamp', 'orange']);
const FILL = /^(then|to|the|a|bikes?|cars?|scooters?|vehicles?|motorbikes?|for|on|next|will|we|потом|затем|на|байк\p{L}*|машин\p{L}*|скутер\p{L}*)$/u;
/** Строка между машинами — только слово «Change» (с опечаткой): ниже машина, на которую клиент пересядет */
export function swapLine(line) {
  const w = String(line || '').toLowerCase().replace(/ё/g, 'е').match(/[\p{L}\p{M}]+/gu) || [];
  if (!w.length || w.length > 5 || /[\d@#]/.test(line)) return false;
  const rest = w.filter((x) => !FILL.test(x));
  return rest.length === 1 && !SWAP_REAL.has(rest[0]) && Boolean(nearest(rest[0], SWAP, rest[0].length >= 5 ? 1 : 0));
}

// После «Pick up» в первой строке — только время, день или ничего: «Pick up: 500 thb» и «Pick up already paid» — не задание
const WHEN = String.raw`(?:[\s,.:;–—-]*(?:at|on|by|before|after|around|about|today|tomorrow|tonight|morning|evening|now|asap|urgent|time|am|pm|[ap]\s?\.\s?m\.?|m\s?\.\s?p\.?|\d{1,2}(?:[:.]\d{2})?|\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?|в|сегодня|завтра|утром|вечером|\(|\)))*`;
const PICK_TAIL = new RegExp(`^${WHEN}[\\s,.:;!–—-]*$`, 'iu');
/** «Pick up at 11:00», «pickup:», «Pik up» — без «To»; said — первая строка строчными. Возвращает хвост строки или null */
export function pickHead(said) {
  const m = /^\W*(p[a-z]{2,5})(?:[\s-]*(up|upp|ap))?(?![a-z])/i.exec(said);
  if (!m) return null;
  const word = `${m[1]}${m[2] ? 'up' : ''}`.toLowerCase();
  // «Pack up» — другое слово
  if (word !== 'pickup' && (/^pack/.test(word) || typos(word, 'pickup') > 1)) return null;
  const tail = said.slice(m[0].length);
  return PICK_TAIL.test(tail) ? tail : null;
}

/** Время из хвоста первой строки: «at 11:00» → «11:00», «, at 3 m.p» → «3 pm» (буквы перепутали) */
export function timeOf(tail) {
  const s = String(tail || '').toLowerCase();
  const ap = /(\d{1,2}(?:[:.]\d{2})?)\s*(?:([ap])\s?\.?\s?m|(m)\s?\.\s?p)(?![a-z])/.exec(s);
  if (ap) return `${ap[1].replace('.', ':')} ${ap[2] || 'p'}m`;
  return /(?:^|\D)(\d{1,2}:\d{2})(?!\d)/.exec(s)?.[1] || null;
}
