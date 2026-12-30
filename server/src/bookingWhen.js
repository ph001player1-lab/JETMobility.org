/**
 * Когда и где выдаём технику — словами отчёта группы о брони. Нужно табло в офисе (monitor.js): у брони из группы
 * нет полей «доставка» и «время», они написаны строкой: «Delivery time: 3:30pm (30.12)», «Time: now», «Dwlivery
 * time: 9:30am», «Pickup at the office», «Customer will come get the bike tomorrow, 10am», «Location: office».
 *
 * «Return: 11am», «We pick up the vehicle: 10.01 11:00», «Pick-up at return» — про конец аренды, их не берём.
 * «Delivery: 500 thb» и «Pick up: 500 thb» — цена: времени в строке нет. Код без базы и без ИИ.
 */
import { timeOf } from './journal/term.js';
import { nearest, unmix } from './journal/words.js';

const LABEL_WORDS = ['time', 'delivery', 'deliver', 'deliveries', 'pickup', 'handover', 'доставка', 'время', 'выдача'];
const SMALL_WORDS = new Set(['the', 'of', 'at', 'and', 'up', 'date', 'доставки', 'выдачи']);
const OFFICE = /(?<!\p{L})(?:of{1,2}[ia][cs]{1,2}e?|оф{1,2}ис\p{L}*)(?!\p{L})/iu;
// Клиент приедет сам: «Customer will come…», «Client'll pick up…», «Клиент заберёт сам»
const COMES = /(?<!\p{L})(?:(?:customer|costumer|client|guest|he|she|they)\s*(?:will|'ll|’ll|is going to|wants? to)\s+(?:\p{L}+\s+)?(?:come|arrive|pick|get|collect|take)|self\s*-?\s*pick|(?:клиент|гость|он|она)\p{L}*\s+(?:сам\p{L}*\s+)?(?:при(?:ед|д)\p{L}*|забер\p{L}*))(?!\p{L})/iu;
const PICK_OFFICE = /(?<!\p{L})p[a-z]{1,3}k\s*-?\s*up\s+(?:at|from|in)\s+(?:the\s+|our\s+)?of/iu;
const AT_END = /(?<!\p{L})(?:retu?rn|we\s+pick|возврат|забираем)/iu;
const NOW = /^\W*(?:(?:need|can|ready)\s+(?:to\s+)?(?:go\s+)?)?(?:right\s+)?(?:now|asap|as soon as possible|urgent|сейчас|срочно)(?!\p{L})/iu;

/** «3:30 pm» → «15:30», «9am» → «09:00», «14:00» → «14:00»; не время — '' */
export function clock(said) {
  const m = /^(\d{1,2})(?::(\d{2}))?(?:\s*(am|pm))?$/.exec(String(said || '').trim().toLowerCase());
  if (!m || (!m[2] && !m[3])) return '';
  let h = Number(m[1]);
  // «12am» в брони — это полдень: в полночь технику не выдают
  if (m[3] === 'pm' && h < 12) h += 12;
  return h < 24 && Number(m[2] || 0) < 60 ? `${String(h).padStart(2, '0')}:${m[2] || '00'}` : '';
}

/** Подпись строки — «время / доставка / забрать», с опечатками; лишнее слово («booking delivery») — не она */
function isWhenLabel(label) {
  const words = unmix(label).toLowerCase().replace(/pick[\s-]*up/g, 'pickup').match(/\p{L}+/gu) || [];
  return words.length > 0 && words.length <= 4 && words.every((w) => SMALL_WORDS.has(w) || nearest(w, LABEL_WORDS)) && words.some((w) => nearest(w, LABEL_WORDS));
}

/**
 * { time: '15:30' | 'now' | '', delivery: true | false | null }. day — день выдачи 'YYYY-MM-DD': время с другой датой
 * в скобках («11am (10.01)») к этой выдаче не относится
 */
export function handoverSaid(text, fields = {}, day = '') {
  let time = '';
  let office = false;
  let bring = false;
  const other = (s) => { const m = /\((\d{1,2})[./](\d{1,2})(?:[./]\d{2,4})?\)/.exec(s); return Boolean(m && day) && (Number(m[1]) !== Number(day.slice(8, 10)) || Number(m[2]) !== Number(day.slice(5, 7))); };
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line || /https?:/i.test(line) || AT_END.test(line)) continue;
    const m = /^([^:;]{3,30})[:;](.*)$/.exec(line);
    // «Date: 26.12.26, at 16:00»
    if (m && /^\W*date\W*$/i.test(m[1])) { if (/(?<!\p{L})at(?!\p{L})/iu.test(m[2])) time ||= clock(timeOf(m[2])); continue; }
    if (m && isWhenLabel(m[1])) {
      const said = NOW.test(m[2]) ? 'now' : clock(timeOf(m[2]));
      if (said && !time && !other(m[2])) time = said;
      if (OFFICE.test(m[2]) && !/\d/.test(m[2])) office = true;
      else if (said && /^\W*d/i.test(m[1])) bring = true;
      continue;
    }
    if (COMES.test(line) || PICK_OFFICE.test(line)) { office = true; time ||= clock(timeOf(line)); }
  }
  time ||= NOW.test(fields.time || '') ? 'now' : other(fields.time || '') ? '' : clock(timeOf(fields.time));
  const place = String(fields.location || '');
  if (OFFICE.test(place) && place.length < 40) office = true;
  bring ||= Boolean(place) || (fields.money || []).some((x) => x.key === 'delivery' && (x.amounts || []).some((a) => a.amount > 0));
  return { time, delivery: office ? false : bring ? true : null };
}
