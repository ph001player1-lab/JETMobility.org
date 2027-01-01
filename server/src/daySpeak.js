/**
 * 📅 Дни в словах: какие дни названы в тексте (RU, EN, TH, ZH) и не предлагает ли ответ бота день, который не подходит
 * (решение владельца 01.01.2027, авиационная система). Случай: клиент просил заменить мотоцикл, бот предложил 2 января
 * наугад, а календарь не смотрел; и тут же написал «возврат остаётся 1 января до 18:00», хотя офис в этот день закрыт.
 */
import { bangkokDay, DAY_MS } from './util.js';
import { isDayOff, saysDayOff } from './daysOff.js';

const MONTHS = [
  /^(?:янв|jan|ม\.?ค|มกรา)/i, /^(?:фев|feb|ก\.?พ|กุมภา)/i, /^(?:мар|mar|มี\.?ค|มีนา)/i, /^(?:апр|apr|เม\.?ย|เมษา)/i, /^(?:ма[йя]|may|พ\.?ค|พฤษภา)/i, /^(?:июн|jun|มิ\.?ย|มิถุนา)/i,
  /^(?:июл|jul|ก\.?ค|กรกฎา)/i, /^(?:авг|aug|ส\.?ค|สิงหา)/i, /^(?:сен|sep|ก\.?ย|กันยา)/i, /^(?:окт|oct|ต\.?ค|ตุลา)/i, /^(?:ноя|nov|พ\.?ย|พฤศจิกา)/i, /^(?:дек|dec|ธ\.?ค|ธันวา)/i
];
const NAME = '(янв\\p{L}*|фев\\p{L}*|март\\p{L}*|апр\\p{L}*|ма[йя]|июн\\p{L}*|июл\\p{L}*|авг\\p{L}*|сен\\p{L}*|окт\\p{L}*|ноя\\p{L}*|дек\\p{L}*|jan\\p{L}*|feb\\p{L}*|mar(?:ch)?|apr\\p{L}*|may|june?|july?|aug\\p{L}*|sep\\p{L}*|oct\\p{L}*|nov\\p{L}*|dec\\p{L}*|(?:มกรา|กุมภา|มีนา|เมษา|พฤษภา|มิถุนา|กรกฎา|สิงหา|กันยา|ตุลา|พฤศจิกา|ธันวา)[\\u0E00-\\u0E7F]*)';
const DAY_NAME = new RegExp(`(?<!\\d)(\\d{1,2})(?:\\s*-?\\s*(?:го|st|nd|rd|th|е))?(?:\\s+of)?\\s*${NAME}`, 'giu');
const NAME_DAY = new RegExp(`(?<!\\p{L})${NAME}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![\\d:])`, 'giu');
const NUMERIC = /(?<![\d.:/])(\d{1,2})[./](\d{1,2})(?:[./](?:20)?\d{2})?(?![\d:/]|\.\d|\s*(?:км|km|тыс|л(?!\p{L})|литр|k\b|฿|бат|thb|baht|%|м(?!\p{L})|m\b))/giu;
const CHINESE = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g;
const WORDS = [
  [2, /(?<!\p{L})послезавтра(?!\p{L})|\bday\s+after\s+tomorrow\b|มะรืน|后天/giu],
  [1, /(?<!\p{L})завтра(?!\p{L})|\btomorrow\b|พรุ่งนี้|明天/giu],
  [0, /(?<!\p{L})сегодня(?!\p{L})|\btoday\b|\btonight\b|วันนี้|今天/giu]
];

const shift = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** Ближайший такой день: за две недели назад или вперёд по году */
function nearest(d, m, today) {
  const y = Number(today.slice(0, 4));
  for (const year of [y, y + 1]) {
    const at = new Date(Date.UTC(year, m - 1, d));
    if (at.getUTCMonth() !== m - 1) return null;
    const iso = at.toISOString().slice(0, 10);
    if (iso >= shift(today, -14)) return iso;
  }
  return null;
}

/** Дни, названные в тексте: ['2027-01-02', …] без повторов */
export function daysIn(text, now = Date.now()) {
  const today = bangkokDay(now);
  let s = String(text || '').normalize('NFC');
  const out = new Set();
  const put = (d, m) => { const iso = d >= 1 && d <= 31 && m >= 1 && m <= 12 ? nearest(d, m, today) : null; if (iso) out.add(iso); return ' '; };
  const month = (name) => MONTHS.findIndex((re) => re.test(name)) + 1;
  s = s.replace(DAY_NAME, (_, d, m) => put(Number(d), month(m))).replace(NAME_DAY, (_, m, d) => put(Number(d), month(m)))
    .replace(CHINESE, (_, m, d) => put(Number(d), Number(m))).replace(NUMERIC, (_, d, m) => put(Number(d), Number(m)));
  // «Послезавтра» раньше «завтра»: в английском и тайском одно содержит другое
  for (const [n, re] of WORDS) s = s.replace(re, () => { out.add(shift(today, n)); return ' '; });
  return [...out].sort();
}

/** Предложения ответа вместе со знаком на конце */
const sentences = (text) => String(text || '').match(/[^.!?。！？\n]+(?:\.(?=\d)[^.!?。！？\n]+)*[.!?。！？]*\s*|\n+/gu) || [];

// Предлагает или спрашивает, а не пересказывает
const OFFERS = /[?？]|(?<!\p{L})(?:подойд|подход|устро|удобн|предлага|давайте|можем|сможем|можно|готовы|ждём|ждем|приезжа|забер|привез)\p{L}*|\b(?:suit|works?\s+for|convenient|we\s+can|can\s+do|could|let'?s|how\s+about|offer|come|bring|pick)\b|ได้ไหม|สะดวก|แนะนำ|可以|方便|建议/iu;
const HANDOVER = /(?<!\p{L})(?:возврат|верн[уё]|сда(?:ть|ча|ёте|дите)|выдач|получ|заб[еи]р|обмен|замен|приезж|приех)\p{L}*|\b(?:return|drop[\s-]?off|pick[\s-]?up|hand[\s-]?over|swap|exchange|come)\b|คืนรถ|รับรถ|เปลี่ยน|归还|还车|取车|换车/iu;
const CLOCK = /(?<!\d)(?:[01]?\d|2[0-3])[:.][0-5]\d(?!\d)|\b\d{1,2}\s*(?:am|pm)\b/iu;
// Соглашается сам, не дожидаясь менеджера
const AGREES = /(?<!\p{L})(?:можем|сможем|поменяем|заменим|перенес[её]м|продлим|конечно|договорились|подтвержда\p{L}*|без\s+проблем)(?!\p{L})|\b(?:we\s+(?:can|will)|of\s+course|sure|confirmed|no\s+problem)\b|ได้ค่ะ|ได้เลย|没问题|可以的/iu;
const MANAGER = /менедж|manager|เจ้าหน้าที่|ผู้จัดการ|客服|经理/iu;
const OPEN_DAY = /откро(?:ем|ет)|\b(?:re)?open(?:s|ing)?\b|เปิด|开门|营业/iu;

/**
 * Дни в ответе бота, которые клиенту говорить нельзя: [{ day, why, sentence }].
 *   closed — зовёт клиента вернуть или получить технику в день, когда офис закрыт;
 *   busy   — предлагает день, который не прошёл проверку календаря. change — результат проверки (rentChange.js):
 *            { ok: [дни, которые подходят], asked: [дни, которые назвал сам клиент] }; null — замены и переноса нет.
 *            День, который назвал клиент, повторить можно («передам менеджеру, что удобно 2 января»), согласиться на него — нет.
 */
export function dayFlaws(reply, { change = null, now = Date.now(), off = isDayOff } = {}) {
  const today = bangkokDay(now);
  const out = [];
  for (const s of sentences(reply)) {
    const offers = OFFERS.test(s);
    for (const day of daysIn(s, now)) {
      if (day < today || saysDayOff(s)) continue;
      if (off(day) && HANDOVER.test(s) && (offers || CLOCK.test(s))) out.push({ day, why: 'closed', sentence: s });
      else if (change && !OPEN_DAY.test(s) && !change.ok.includes(day)
        && (change.asked.includes(day) ? AGREES.test(s) && !MANAGER.test(s) : offers || AGREES.test(s))) out.push({ day, why: 'busy', sentence: s });
    }
  }
  return out;
}

/** Тот же ответ без этих предложений */
export const withoutSentences = (reply, flaws) => flaws.reduce((s, f) => s.replace(f.sentence, ' '), String(reply || '')).replace(/[ \t]{2,}/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
