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
 * Функция чистая: текст → { kind, plates, fields, status }. Что не похоже на
 * операцию — kind 'note' (обычная переписка), её не показываем как операцию.
 * ============================================================================
 */
import { plainText } from '../util.js';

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
  ['rent', /^rent\b|^price\b|^\d+(st|nd|rd|th) month/],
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
  const tail = line.includes('=') ? line.slice(line.lastIndexOf('=')) : line;
  const found = [];
  for (const m of tail.matchAll(AMOUNT)) {
    const amount = parseNumber(m[1]);
    if (amount == null) continue;
    found.push({ amount, currency: CURRENCIES[m[2].toLowerCase()] });
  }
  return found;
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
const withYear = (iso, year) => `${year}${iso.slice(iso.indexOf('-'))}`;

/**
 * Дата «с» или «по» в отчёте — с исправленной ошибкой в годе: люди пишут «3.01.217», а в декабре ставят
 * январю старый год («10.02.26» в декабре 2026-го). Год не читается — ближайший к дню отчёта; дата почти
 * на год раньше отчёта — следующий год; почти на год позже — прошлый (январь, а пишут про декабрь)
 */
export function reportDate(raw, ref = new Date()) {
  const iso = parseDate(raw, ref);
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
const wordsOf = (s) => String(s || '').toLowerCase().match(/[a-z]+|\d+/g) || [];
/**
 * Машина названа в записке («потом забери Hypermotard #1788», «залог перенесли на MG #744»), а машина отчёта уже
 * известна — это не ещё одна машина отчёта (решение 25.12). model — модель из шапки, когда госномера в ней нет:
 * «Customer wants the ADV350 #284» под «Honda ADV350» — та самая машина
 */
function onlyMentioned(line, plates, model) {
  const said = modelOf(line);
  if (!said || !SENTENCE.test(said)) return false;
  if (plates.length) return true;
  if (!model) return false;
  const mine = new Set(wordsOf(model).filter((w) => w.length > 2));
  const last = wordsOf(said).slice(-3);
  return !last.some((w) => mine.has(w) || [...mine].some((m) => m.length > 3 && w.length > 3 && (m.startsWith(w) || w.startsWith(m))));
}

// Отчёты, где клиент мог пересесть: «Honda CBR500R #5145 (changed from Rebel300 #4407)»
const SWAP_KINDS = new Set(['issue', 'return', 'extension', 'payment', 'pickup_task']);
const SWAPPED_FROM = /\b(?:changed|swapped|switched|exchanged)\s+from\b([^#\n]{0,40})#\s?(\d{2,5})(?!\d)/i;
/** На чём клиент ездил до этого: { plate, model } или null */
function swappedFrom(line) {
  const m = SWAPPED_FROM.exec(line);
  return m ? { plate: m[2], model: m[1].replace(/[^\p{L}\p{N} .-]+/gu, ' ').replace(/\s+/g, ' ').trim() || null } : null;
}

// Слова шаблона, в которых ошибаются: «Boking», «Depositv», «Recieved», «Extention», «Delivary»
const TEMPLATE_WORDS = ['booking', 'rented', 'accepted', 'extension', 'changed', 'payment', 'deposit', 'delivery', 'received', 'returned', 'mileage', 'contact', 'location', 'amount'];
// Похожие настоящие слова — не опечатка
const REAL_WORDS = new Set(['booked', 'bookings', 'rental', 'rent', 'renter', 'accept', 'accepts', 'extend', 'extended', 'extensions', 'change', 'changes', 'changing', 'payments', 'deposits',
  'deposited', 'deliver', 'delivered', 'receive', 'receives', 'receiver', 'return', 'returns', 'contacts', 'contract', 'contacted', 'locations', 'amounts', 'charged', 'looking', 'cooking', 'accepter']);

/** Сколько букв отличается: замена, лишняя, пропущенная, две соседние местами (для коротких слов хватает) */
function typos(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j += 1) d[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) for (let j = 1; j <= b.length; j += 1) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

/** Слово шаблона с одной опечаткой → как надо; остальные слова — как есть */
const fixWords = (s) => s.replace(/[a-z]{5,}/g, (w) => (REAL_WORDS.has(w) || TEMPLATE_WORDS.includes(w) ? w
  : TEMPLATE_WORDS.find((t) => t[0] === w[0] && Math.abs(t.length - w.length) <= 1 && typos(w, t) <= 1) || w));

const labelOf = (line) => {
  // «https://…» — ссылка, а не подпись поля
  const m = line.match(/^\s*([^:;]{1,40}?)\s*[:;](?!\/\/)\s*(.*)$/);
  return m ? { label: fixWords(m[1].trim().toLowerCase().replace(/\s*\(.*?\)\s*/g, ' ').trim()), value: m[2].trim() } : null;
};

// «Changed the location» + ссылка на карту: поменяли место встречи, а не машину
const PLACE_CHANGE = /^\W*change(d)?\s+(the\s+)?(delivery |pick ?up |drop ?off |meeting )?(location|address|place|point)\s*[.:!]*\s*$/i;
/** Сообщение — о новом месте встречи (первая строка), а не о замене машины */
export const placeChange = (text) => PLACE_CHANGE.test(clean(text).split('\n')[0] || '');

/** Вид операции по первой строке; null — не операция */
export function kindOf(text) {
  const body = clean(text);
  if (!body || placeChange(text)) return null;
  const rows = body.split('\n').filter((l) => l.trim());
  const said = body.split('\n')[0].replace(/[\p{Extended_Pictographic}️]/gu, '').trim().toLowerCase();
  // Первое слово с опечаткой («Boking») или другим словом («Reservation») — в отчёте из нескольких строк
  const first = rows.length < 3 ? said : said.replace(/^[a-z]+/, (w) => (/^(reservation|reserved|reserve)$/.test(w) ? 'booking' : fixWords(w)));
  // «Changed the bikes & Extension» — замена (продление учтём по датам)
  for (const [kind, re] of KINDS) if (re.test(first)) return kind;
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
  return { ...both, fields, plates, status: both.plates.length ? both.status : alone.status };
}

// Две подписи в одной строке: «Deposit: 15,000 thb/ 500 usd Delivery: 900 thb» — вторая сумма не залог, а доставка.
// Делим только после суммы и только перед подписью с двоеточием
const TWO_LABELS = /((?:thb|baht|usdt|usd|rub|gbp|euros?|eur|aud|[$€£฿₽])\)?[ \t.,]*)[ \t]+(?=(?:rent|deposit|delivery(?:[ \t]*\+[ \t]*pick ?up)?|total|received|booking received|left amount)[ \t]*:[ \t]*[~≈]?\d)/gi;
const splitLabels = (body) => body.replace(TWO_LABELS, '$1\n');

/**
 * Полный разбор: { kind, status, plates: [{ plate, model, role }], fields }
 * role: 'main' — машина операции, 'from' / 'to' — при замене ('from' и в отчёте «#5145 (changed from #4407)»), 'later' — выдадут позже (второй заказ в отчёте
 * о выдаче, его дни ещё не начались): это бронь, а не аренда.
 * status: 'ok' — распознано; 'review' — операция, но не хватает главного.
 */
export function parseMessage(text, ref = new Date()) {
  const body = clean(text);
  // Фото или видео без подписи — их привяжем к отчёту, на который ответили
  if (!body) return { kind: 'media', status: 'ok', plates: [], fields: {} };
  // Вопрос самого Аналитика («🔎 Booking … Reply with the plate (#1234)») — не отчёт
  if (ANALYST_ASK.test(body)) return { kind: 'note', status: 'ok', plates: [], fields: {} };
  const kind = kindOf(body);
  if (!kind) return { kind: 'note', status: 'ok', plates: platesMentioned(body), fields: {} };
  if (kind === 'shift_start' || kind === 'shift_end' || kind === 'question') {
    return { kind, status: 'ok', plates: platesMentioned(body), fields: kind === 'question' ? { text: body.slice(0, 300) } : {} };
  }

  const lines = splitLabels(body).split('\n').map((l) => l.trim());
  const fields = { money: [], notes: [], assignees: [] };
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
  // Второй заказ в одном отчёте: деньги, написанные после его машины, — его (money[].plate)
  let order = null;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) { lastLabel = null; continue; }
    if (/^note\s*!?:?$/i.test(line)) { noteMode = true; continue; }
    if (/^_{3,}$|^-{3,}$/.test(line)) { noteMode ||= 'line'; continue; }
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
    if (plate && !lv && !was && onlyMentioned(line, plates, fields.model)) { fields.notes.push(line); continue; }
    // Машины: строки «Модель #1234» до полей, «From: X #1» / «To: Y #2» при замене, «1. 🏍️ ADV 350 #1124»
    if (plate && (!lv || /^(from|to|fron)$/.test(lv.label))) {
      // «… (changed from Rebel300 #4407)» — замена: прежняя машина ('from') уже у нас. Может стоять и отдельной строкой
      if (was && !plates.some((p) => p.plate === was.plate) && (was.plate !== plate || plates.length)) plates.push({ ...was, role: 'from' });
      if (was && was.plate === plate) continue;
      const role = lv?.label === 'to' ? 'to' : lv && /^(from|fron)$/.test(lv.label) ? 'from' : 'main';
      if (!plates.some((p) => p.plate === plate && p.role === role)) plates.push({ plate, model: modelOf(line), role });
      // Вторая машина после дат первой («Changed the bikes»: новая машина с датами, ниже старая со своим
      // продлением): с этой строки даты, дни и цена в сутки — её, а не всей операции (datesFor)
      if (role === 'main' && plates.length > 1 && (fields.from || fields.to || fields.days)) {
        block = { plate, from: null, to: null, days: null, months: null, perDay: null };
        (fields.blocks ||= []).push(block);
      }
      if (role === 'main' && plates.length > 1 && (block || fields.money.length)) order = plate;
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
      const days = line.match(/^(\d+)\s*days?\b/i);
      const months = line.match(/^(\d+)\s*months?\b/i);
      if (days) { (block || fields).days = Number(days[1]); continue; }
      if (months) { (block || fields).months = Number(months[1]); continue; }
      const perDay = line.match(/([\d,.]+)\s*(thb|baht|usd|usdt|€|\$)\s*per day/i);
      if (perDay) { (block || fields).perDay = { amount: parseNumber(perDay[1]), currency: CURRENCIES[perDay[2].toLowerCase()] }; continue; }
      if (/^no helmets?\b/i.test(line)) { fields.helmets = 0; continue; }
      if (/^no booking payments? received/i.test(line)) { fields.bookingPaid = false; continue; }
      if (MESSENGER_LINE.test(line)) continue;
      const amounts = amountsIn(line);
      if (amounts.length) { fields.money.push({ key: 'other', label: line.slice(0, 60), amounts, text: line, ...(order ? { plate: order } : {}) }); continue; }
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
    if (/^(from|fron|date|rental start(ed)?)$/.test(label)) { const t = block || fields; t.from = reportDate(value, ref) || t.from; continue; }
    if (/^(to|return|rental end(s)?|rental ends)$/.test(label)) {
      const t = block || fields;
      const d = reportDate(value, ref);
      if (d) t.to = d; else if (/\d/.test(value)) unread.push([t, value]);
      continue;
    }
    if (label === 'day' || label === 'days') { const n = parseInt(value, 10); if (n) (block || fields).days = n; continue; }
    if (label === 'next payment' || label === 'next pay' || label === 'payment next month') { fields.nextPayment = parseDate(value, ref); continue; }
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
    const key = MONEY_LABELS.find(([, re]) => re.test(label))?.[0] || 'other';
    // «Price: 1.780 * 2 = 3.560» — без валюты: аренда в батах
    if (!amounts.length && key === 'rent') amounts = [productOf(value)].filter(Boolean);
    if (amounts.length) {
      fields.money.push({
        key, label: label.slice(0, 40), amounts, text: line,
        cash: /\bcash\b/i.test(value) || undefined,
        transfer: /transfer|bank|wallet/i.test(value) || undefined,
        ...(order ? { plate: order } : {})
      });
      continue;
    }
    fields.notes.push(line);
  }

  for (const [t, value] of unread) if (!t.to) { const d = dateByDays(value, t.from, t.days); if (d) t.to = d; }

  // Слова «Contact» нет, но телефон стоит отдельной строкой — это контакт клиента
  if (!fields.contact) {
    const k = fields.notes.findIndex((l) => PHONE_LINE.test(l) && phoneOk(l.match(PHONE_LINE)[1]));
    if (k >= 0) fields.contact = fields.notes.splice(k, 1)[0].match(PHONE_LINE)[1].replace(/\s+/g, ' ').trim();
  }

  if (fields.blocks) {
    fields.blocks = fields.blocks.map((b) => Object.fromEntries(Object.entries(b).filter(([, v]) => v !== null)));
    markBlocks(kind, fields, plates, ref);
  }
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

const nextDay = (iso, n = 1) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** Строка i под чертой — новая машина, а ниже (до следующей черты) её даты или деньги */
function orderBelow(lines, i, plates) {
  const plate = plateOf(lines[i]);
  if (!plate || labelOf(lines[i]) || !plates.length || plates.some((p) => p.plate === plate)) return false;
  for (const line of lines.slice(i + 1)) {
    if (/^[-_×xXхХ*=]{3,}$/.test(line)) return false;
    if (/^(from|to|rent|price|total|extension)\s*[:;]/i.test(line) && (parseDate(line) || amountsIn(line).length)) return true;
  }
  return false;
}

/**
 * Что значит второй блок отчёта:
 *   same — та же аренда, клиент пересядет на эту машину (дни подряд, оплата одна на все машины);
 *   роль машины 'later' — в отчёте о выдаче её ещё не выдали: дни начинаются позже (бронь, а не аренда).
 */
function markBlocks(kind, fields, plates, ref) {
  if (['booking', 'issue'].includes(kind) && !fields.money.some((m) => !m.plate)) {
    let end = fields.to || null;
    for (const b of fields.blocks) {
      if (!end || !b.from || !b.to || b.from < end || b.from > nextDay(end)) break;
      b.same = true;
      end = b.to;
    }
  }
  if (!['issue', 'extension', 'payment'].includes(kind)) return;
  const today = new Date(ref.getTime() + 7 * 3600000).toISOString().slice(0, 10);
  for (const b of fields.blocks) {
    if (!b.from || b.from <= nextDay(today)) continue;
    for (const p of plates) if (p.plate === b.plate && p.role === 'main') p.role = 'later';
  }
}

/** Деньги первого заказа отчёта (у второго — своя машина в money[].plate). Оплата одна на всех — все строки */
export function mainMoney(fields) {
  const all = fields?.money || [];
  const own = all.filter((m) => !m.plate);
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

/**
 * Даты операции для этой машины: в отчёте о нескольких машинах у каждой свой блок («Changed the bikes»:
 * новая машина с датами, ниже старая со своим продлением). Нет своего блока или в нём нет дат — даты операции
 */
export function datesFor(fields, plate) {
  const f = fields || {};
  const b = plate ? (f.blocks || []).find((x) => x.plate === String(plate)) : null;
  if (!b || (!b.from && !b.to)) return { from: f.from || null, to: f.to || null, days: f.days || null, perDay: f.perDay || null };
  return { from: b.from || null, to: b.to || null, days: b.days || null, perDay: b.perDay || null };
}

/** Госномера, упомянутые в обычной переписке («MG3 #2474 не заводится») */
function platesMentioned(body) {
  return [...new Set([...body.matchAll(/#\s?(\d{2,5})\b/g)].map((m) => m[1]))].map((plate) => ({ plate, model: null, role: 'mention' }));
}
