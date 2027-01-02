/**
 * ============================================================================
 * «We will change with Xmax300 #4596 on 01 Jan» (решение владельца 29.12)
 * ============================================================================
 * В примечании к брони или выдаче пишут, что клиент потом пересядет на другую машину: на какую и какого числа.
 * Это уже готовый ответ: первая машина — до этого дня, вторая — с него и до конца. Код понимает фразу сам,
 * с опечатками («chenge», «chnage», «поминяем»), по-русски и по-английски, и не спрашивает о написанном.
 * Не план: уже поменяли («changed»), не поменяем, «если», «может», вопрос, два номера, две даты или даты нет.
 * Код без базы и без ИИ.
 * ============================================================================
 */
import { typos, nearest, unmix } from './words.js';

const EN = ['change', 'changes', 'changing', 'swap', 'switch', 'replace', 'exchange'];
// Настоящие слова, похожие на «change»: «no charge», «last chance»
const EN_REAL = new Set(['charge', 'charges', 'charging', 'chance', 'chances', 'changer', 'swamp', 'snap']);
const EN_PAST = new Set(['changed', 'swapped', 'switched', 'replaced', 'exchanged']);
const RU = ['поменяем', 'поменять', 'поменяет', 'поменяют', 'меняем', 'меняет', 'заменим', 'заменить', 'заменяем', 'замена', 'пересадим', 'пересадить', 'пересадка',
  'пересаживаем', 'пересядет', 'пересесть', 'сменим', 'сменить', 'обменяем', 'обменять'];
const RU_PAST = /(?:л|ла|ли|лся|лась|лись)$/;
// Не решено или наоборот: «if possible», «maybe», «don't change», «если», «не меняем»
const DOUBT = /\b(?:not|no|dont|don'?t|won'?t|cannot|can'?t|never|if|maybe|may|might|could|possibly|perhaps|unless|or)\b|(?<!\p{L})(?:не|нет|если|может|возможно|вдруг|либо|или)(?!\p{L})|\?/iu;

const wordsIn = (s) => s.toLowerCase().match(/\p{L}+/gu) || [];
const enChange = (w) => !EN_REAL.has(w) && !EN_PAST.has(w) && w.length >= 4 && Boolean(nearest(w, EN, w.length >= 5 ? 1 : 0));
const ruChange = (w) => w.length >= 5 && !RU_PAST.test(w) && RU.some((t) => t[0] === w[0] && Math.abs(t.length - w.length) <= 1 && typos(w, t) <= (w.length >= 8 ? 2 : 1));

/** В строке сказано, что машину поменяют (ещё не поменяли и без «если») */
export function saysSwap(line) {
  const s = unmix(line);
  if (DOUBT.test(s)) return false;
  const words = wordsIn(s);
  // «The bike will be changed with …» — тоже план
  if (words.some((w, i) => EN_PAST.has(w) && words[i - 1] === 'be')) return true;
  return words.some((w) => enChange(w) || ruChange(w));
}

/* ------------------------------------------------------------ Дата словами */

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const RU_MONTHS = ['январ', 'феврал', 'март', 'апрел', 'мая', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];
const monthOf = (w) => {
  const short = MONTHS.findIndex((m) => m.slice(0, 3) === w);
  if (short >= 0) return short;
  if (/^\p{Script=Cyrillic}+$/u.test(w)) {
    return RU_MONTHS.findIndex((m, i) => (i === 4 ? /^ма[йя]$/.test(w) : w.startsWith(m.slice(0, 3)) && typos(w.slice(0, m.length), m) <= 1) || w === m.slice(0, 3));
  }
  // «Janury», «Febuary», «Setember»
  return w.length >= 5 ? MONTHS.indexOf(nearest(w, MONTHS, 2)) : w.length === 4 ? MONTHS.findIndex((m) => m.startsWith(w)) : -1;
};
/** «1 января», «01 Janury», «1st of January» → «1 jan», как пишут правила дат отчёта */
export const plainMonths = (line) => line.replace(/(\d{1,2})(\s*(?:st|nd|rd|th|го|ого|-го|-е|е)?\s*(?:of\s+)?)(\p{L}{3,10})\.?(?!\p{L})/giu, (all, d, mid, w) => {
  const m = monthOf(w.toLowerCase());
  return m < 0 ? all : `${d} ${MONTHS[m].slice(0, 3)}`;
}).replace(/(?<!\p{L})(\p{L}{3,10})\.?(\s*)(\d{1,2})(?![\d./])/giu, (all, w, mid, d) => {
  const m = monthOf(w.toLowerCase());
  return m < 0 ? all : `${MONTHS[m].slice(0, 3)} ${d}`;
});

/* ------------------------------------------------------------ План */

const DATES = /(?<![\d.,/#])\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?(?![\d/])|(?<![\d.,/#])\d{1,2}\s(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?!\p{L})(?:,?\s+20\d{2})?|(?<!\p{L})(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s\d{1,2}(?!\d)(?:,?\s+20\d{2})?/giu;
const PLATE = /[#№]\s?(\d{2,5})(?!\d)/g;
// Решётку забыли: «with Xmax300 4596» — четыре цифры отдельным словом, не год и не «1000»
const BARE = /(?<=\p{L}\p{N}*\s)(\d{4})(?![\d.,/])/gu;
const nextDay = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/**
 * План пересадки в строке → { plate, model, day } или null.
 * own — номер машины отчёта; from, to — срок аренды: день пересадки — внутри него; ref — когда написали;
 * readDate — чтение даты отчёта (parse.js: reportDate)
 */
export function swapPlanIn(line, { own, from, to, ref, readDate }) {
  if (!own || !from || !to || !saysSwap(line)) return null;
  const text = plainMonths(unmix(line)).replace(/\s+/g, ' ').trim();
  let hits = [...text.matchAll(PLATE)];
  if (!hits.length) hits = [...text.matchAll(BARE)].filter((m) => !/^(?:20\d\d|\d000)$/.test(m[1]));
  hits = hits.filter((m) => m[1] !== String(own));
  if (hits.length !== 1) return null;
  const [hit] = hits;
  const rest = `${text.slice(0, hit.index)} ${text.slice(hit.index + hit[0].length)}`;
  const day = planDay(rest, { from, to, ref, readDate });
  if (!day || day <= from || day >= to) return null;
  // Модель — слова между «with / to / на» и номером: «We will change with Xmax300 #4596»
  const before = text.slice(0, hit.index).trim();
  const said = /(?:^|\s)(?:with|to|for|by|на|with the|to the)\s+((?:(?!\s(?:with|to|for|by|на)\s).){2,40})$/iu.exec(before)?.[1] || '';
  const model = said.replace(DATES, ' ').replace(/^(?:the|a|an|another|new)\s+/i, '').replace(/[^\p{L}\p{N} .-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return { plate: hit[1], model: /\p{L}{2}/u.test(model) ? model : null, day };
}

/** Один день пересадки: «on 01 Jan», «01.01», «tomorrow», «завтра», «on 04.» (число внутри срока — одно) */
function planDay(text, { from, to, ref, readDate }) {
  const dates = [...new Set([...text.matchAll(DATES)].map((m) => readDate(m[0], ref)).filter(Boolean))];
  if (dates.length) return dates.length === 1 ? dates[0] : null;
  const today = new Date(ref.getTime() + 7 * 3600000).toISOString().slice(0, 10);
  if (wordsIn(text).some((w) => w === 'завтра' || nearest(w, ['tomorrow'], 2))) return nextDay(today, 1);
  const n = Number(/(?:\bon(?: the)?|(?<!\p{L})с)\s+(\d{1,2})(?:st|nd|rd|th)?\.?\s*$/iu.exec(text.trim())?.[1]) || 0;
  if (!n) return null;
  const fits = [];
  for (let d = nextDay(from, 1), k = 0; d < to && k < 370; d = nextDay(d, 1), k += 1) if (Number(d.slice(8)) === n) fits.push(d);
  return fits.length === 1 ? fits[0] : null;
}

/**
 * Пересадки, записанные в отчёте заранее: [{ from, to, day, end, block, done }].
 * from — на чём едет, to — на что пересядет, day — когда, end — до какого дня вторая часть; done — сказали «поменяли» (день).
 * Части — подряд: вторая начинается в день конца первой или на следующий. Две машины на одни дни — не пересадка
 */
export function swapSteps(fields, plates) {
  const list = (fields?.blocks || []).map((b, block) => ({ ...b, block })).filter((b) => !b.own);
  if (!list.length || !fields.from || !fields.to) return [];
  const named = new Set(list.map((b) => b.plate).filter(Boolean));
  const mains = (plates || []).filter((p) => ['main', 'later'].includes(p.role));
  const firsts = mains.filter((p) => !named.has(p.plate));
  const first = firsts.length === 1 ? firsts[0] : !firsts.length ? mains[0] : null;
  if (!first) return [];
  const out = [];
  let prev = { plate: first.plate, to: fields.to };
  for (const b of list) {
    if (prev.plate && b.plate && b.plate !== prev.plate && b.from && b.to && b.from >= prev.to && b.from <= nextDay(prev.to, 1)) {
      out.push({ from: prev.plate, to: b.plate, day: b.from, end: b.to, block: b.block, done: b.swapped || null });
    }
    prev = { plate: b.plate, to: b.to };
  }
  return out;
}
