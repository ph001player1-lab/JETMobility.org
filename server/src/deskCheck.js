/**
 * 🔎 «Аналитик проверил» (решение владельца 01.01.2027): к диспетчеру и к владельцу вопрос приходит уже разобранным.
 * До решения код собирает по делу всё, что есть в портале: календарь техники, отчёты рабочей группы, переписку на обоих
 * телефонах, оплату, вопросы Аналитика, другие тревоги того же дела и прошлые ответы владельца. ИИ выбирает, уже зная это.
 *
 * Отсюда же жёсткие правила, которые не зависят от ИИ (ошибки первых решений 01.01.2027):
 *   — предложить другую модель можно только с согласия владельца, кому бы ни уходило сообщение: клиенту или сотруднику;
 *   — технику уже забрали — клиента не спрашиваем, когда он её вернёт.
 * Автопрокат не источник: всё берём из портала и группы.
 */
import * as db from './db.js';
import { digits, bangkokDay, DAY_MS } from './util.js';
import { liveEvents } from './apEvents.js';
import { workLine, bare, isWorkKey } from './waLine.js';
import { modelsNamed } from './vehicleNames.js';
import { isPowerful } from './apPay.js';

const HOUR = 3600000;
const GROUP_DAYS = 10;
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const uniq = (list) => [...new Set(list.filter(Boolean))];

let Q = null;
const q = () => Q || (Q = {
  group: db.raw.prepare(`SELECT m.id, m.ts, m.kind, m.author_name, m.text, (SELECT group_concat(p.plate) FROM wa_message_plates p WHERE p.message_id = m.id AND p.role != 'later') plates
    FROM wa_messages m WHERE m.ts >= ? AND m.ts <= ? AND m.status = 'ok' AND length(m.text) > 3 ORDER BY m.ts DESC LIMIT 1500`),
  talk: db.raw.prepare("SELECT at, who, text, media FROM bot_messages WHERE chat_key = ? AND deleted_at IS NULL AND who != 'system' AND at >= ? ORDER BY id DESC LIMIT 10"),
  questions: db.raw.prepare("SELECT plate, question, state, answer, answered_at FROM analyst_questions WHERE (state = 'asked' OR (state = 'answered' AND answered_at >= ?)) ORDER BY id DESC LIMIT 80"),
  lessons: db.raw.prepare("SELECT id, event_id, kind, title, decision, answer, state, trust FROM disp_cases WHERE answered_at IS NOT NULL AND answer IS NOT NULL AND state NOT IN ('gone', 'call') AND trust != 'event' ORDER BY id DESC LIMIT 120")
});

/* ------------------------------------------------------------ Названа ли другая техника */

// Слова предложения: «предложить», «вместо», «заменить», с опечатками и по-английски, по-тайски
const OFFER = /предл[ао]ж|предлог|вмест[оа]|взамен|замен|пересад|поменя|обменя|друг(?:ую|ой)\s+(?:модель|мотоцикл|скутер|машин|байк)|(?<!\p{L})(?:offer|propos|suggest|replac|instead|swap|substitut|exchange|switch)\p{L}*|(?<!\p{L})change\s+(?:it\s+)?(?:to|for)(?!\p{L})|แทน|เปลี่ยน|เสนอ/iu;
// «Согласен ли он на…», «устроит ли», «is he OK with…» — то же предложение, только вопросом
const AGREE = /(?<!\p{L})соглас\p{L}*|(?<!\p{L})(?:не\s+)?(?:устро[ие]т|подойд[её]т|подход[ия]т)(?!\p{L})|(?<!\p{L})(?:хочет|хотят|возьм[её]т|возьмут)\s+ли(?!\p{L})|(?<!\p{L})(?:ok|okay|fine|happy|good)\s+with(?!\p{L})|(?<!\p{L})(?:agree|accept|suit)\p{L}*|(?<!\p{L})(?:if|whether|would|does|do)\s+(?:he|she|they|the\s+client)\s+(?:wants?|would|likes?|takes?)(?!\p{L})|ตกลง|โอเคไหม|สนใจ/iu;
// Клиент сам просит эту технику: «просит заменить … на …», «asks to swap …». Это его слова, а не наше предложение
const CLIENT_ASKS = /(?<!\p{L})(?:прос(?:ит|ил[аи]?|ят)|хо(?:чет|тел[аи]?|тят)|asks|asked|wants|wanted|requests|requested|would\s+like)(?!\p{L})/iu;
const OURS = /предл[ао]ж|предлог|спрос|(?<!\p{L})ли(?!\p{L})|(?<!\p{L})(?:offer|propos|suggest)\p{L}*|(?<!\p{L})(?:ask|if|whether)(?!\p{L})|[?？]/iu;
const PIECES = /[.!?;,\n«»()]|(?<!\p{L})(?:на|вместо|или|instead\s+of|or|to|for|with|by)(?!\p{L})/iu;

/** Техника парка, названная в тексте: номером или моделью (с опечатками). rows — pultFacts.vehicleRow */
export function vehiclesIn(text, rows) {
  const s = String(text || '');
  const nums = new Set((s.match(/\d{1,4}/g) || []));
  const out = new Map();
  for (const r of rows) if (digits(r.plate).length >= 3 && nums.has(digits(r.plate))) out.set(r.plate, r);
  const names = uniq(rows.map((r) => r.model));
  for (const piece of s.split(PIECES)) {
    // Номер машины рядом с названием — не объём: «Filano 1765»
    const clean = piece.replace(/\d{1,4}/g, (n) => (rows.some((r) => digits(r.plate) === n) ? ' ' : n));
    const hit = modelsNamed(clean, names);
    if (!hit.models.length || hit.how === 'brand') continue;
    for (const name of hit.models) if (![...out.values()].some((r) => r.model === name)) { const r = rows.find((x) => x.model === name); if (r) out.set(`m:${name}`, r); }
  }
  return [...out.values()];
}

/**
 * Предлагает ли текст другую модель. card — карточка дела, said — что писал сам клиент (без техники в карточке смотрим, он ли
 * её назвал). null — нет; 'offer_other' — да, решает владелец; 'power' — да, и это мощный мотоцикл
 */
export function otherModel(text, { card = {}, rows = [], said = '' } = {}) {
  if (!OFFER.test(String(text || '')) && !AGREE.test(String(text || ''))) return null;
  const mine = rows.find((r) => r.plate === card.plate)?.model || null;
  const own = String(text).split(/[.!;,\n]|(?<=[?？])/u).filter((s) => CLIENT_ASKS.test(s) && !OURS.test(s)).join('. ');
  const asked = vehiclesIn([mine ? '' : said, own].join('. '), rows).map((r) => r.model);
  const other = vehiclesIn(text, rows).filter((r) => r.model !== mine && !asked.includes(r.model));
  return !other.length ? null : other.some((r) => isPowerful(r.model, r.type)) ? 'power' : 'offer_other';
}

/* ------------------------------------------------------------ Технику уже забрали */

const BACK = /(?<!\p{L})(?:picked\s*(?:it\s*)?up|pick(?:ed)?\s+up\s+done|collected|returned|got\s+(?:it\s+)?back|client\s+return|deposit\s+(?:was\s+)?(?:returned|refunded|given\s+back))(?!\p{L})|(?<!\p{L})(?:забрал|вернул|сдал[аи]?\s+(?:скутер|байк|мотоцикл|машин)|залог\s+(?:вернул|отдал))\p{L}*|คืนแล้ว|รับ(?:รถ|มอไซค์)?แล้ว|รับคืน/iu;
const WHEN_BACK = /(?:когда|во\s*сколько|где)\s[^.?!]{0,40}(?:верн|возвра|сда[ёе]?т|привез)|(?:when|what\s+time|where)\s[^.?!]{0,40}(?:return|bring\s[^.?!]{0,20}back|give\s[^.?!]{0,20}back)|(?:จะ)?คืน(?:รถ)?[^.?!]{0,20}(?:กี่โมง|เมื่อไหร่|ที่ไหน)/iu;
/** Спрашивает ли текст, когда вернут технику */
export const asksReturn = (text) => WHEN_BACK.test(String(text || ''));

/**
 * Видно ли по группе, что технику у клиента уже забрали: отчёт о возврате, слова «забрал», «вернул» или задание «забрать»,
 * отправленное больше двух часов назад. После новой выдачи прошлый забор не считается. { at, text } | null
 */
export function pickedUp(plate, now = Date.now(), list = null) {
  const key = digits(plate);
  if (!key) return null;
  const rows = (list || q().group.all(new Date(now - 36 * HOUR).toISOString(), new Date(now).toISOString())).filter((m) => Date.parse(m.ts) >= now - 36 * HOUR && String(m.plates || '').split(',').includes(key));
  for (const m of rows) {
    if (m.kind === 'issue' || m.kind === 'extension') return null;
    if (m.kind === 'return' || (m.kind !== 'pickup_task' && m.kind !== 'booking' && BACK.test(m.text)) || (m.kind === 'pickup_task' && now - Date.parse(m.ts) >= 2 * HOUR)) return { at: m.ts, task: m.kind === 'pickup_task', text: clip(m.text, 200) };
  }
  return null;
}

/* ------------------------------------------------------------ Всё по делу */

const two = (n) => String(n).padStart(2, '0');
const stamp = (at) => { const d = new Date(Date.parse(at) + 7 * HOUR); return `${two(d.getUTCDate())}.${two(d.getUTCMonth() + 1)} ${d.getUTCHours()}:${two(d.getUTCMinutes())}`; };
const dayOf = (o, now) => { const d = new Date(Date.parse(`${bangkokDay(now)}T00:00:00Z`) + o * DAY_MS); return `${two(d.getUTCDate())}.${two(d.getUTCMonth() + 1)}`; };
const SEG = { r: 'аренда', b: 'бронь', s: 'ремонт' };
const phoneOf = (key) => { const t = digits(bare(String(key || '').replace(/^wa:(?:work:)?/, ''))); return t.length >= 9 ? t : ''; };

function calendarOf(r, now) {
  const segs = r.segs.filter((s) => (s.b === null || s.b >= 0) && s.a <= 30).sort((a, b) => a.a - b.a).slice(0, 5);
  return `${r.model} ${r.plate}: ${segs.length ? segs.map((s) => `${SEG[s.k]} ${dayOf(s.a, now)}–${s.b === null ? '…' : dayOf(s.b, now)}${s.client?.name ? ` (${s.client.name})` : ''}`).join(', ') : 'на 30 дней вперёд свободна'}`;
}
const WHO = { client: 'клиент', bot: 'бот', manager: 'мы' };
const lineOf = (m) => `${stamp(m.at)} ${WHO[m.who] || m.who}: «${clip(m.text || `[${m.media || 'файл'}]`, 260)}»`;

/**
 * Собрать факты по делу. Возвращает { lines: [[источник, [строки]]], src: ['календарь', 'рабочая группа (3)', …], lessons, related, back, plates, keys }
 * lines видит ИИ и владелец по кнопке «Мало данных», src — строка «Аналитик проверил» в самом вопросе
 */
export function checkCase(e, card, rows, now = Date.now()) {
  const clients = card.clients || [];
  const keys = uniq([e.chatKey, ...clients.flatMap((c) => c.keys || [])]);
  const phones = uniq([...keys.map(phoneOf), ...clients.map((c) => digits(c.phone))]).filter((p) => p.length >= 9);
  const own = rows.find((r) => r.plate === (card.plate || e.plate));
  const cars = uniq([own, ...vehiclesIn([e.title, e.text, card.advice].join('\n'), rows).filter((r) => String([e.title, e.text, card.advice].join(' ')).includes(r.plate))]).slice(0, 4);
  const plates = cars.map((r) => digits(r.plate));
  const lines = [], src = [];
  const put = (name, list, label = name) => { if (list.length) { lines.push([name, list]); src.push(label); } };

  put('Календарь', cars.map((r) => calendarOf(r, now)), 'календарь');

  const group = q().group.all(new Date(now - GROUP_DAYS * DAY_MS).toISOString(), new Date(now).toISOString());
  const about = group.filter((m) => String(m.plates || '').split(',').some((p) => plates.includes(p)) || (phones.length && phones.some((p) => digits(m.text).includes(p.slice(-9))))).slice(0, 7).reverse();
  put('Рабочая группа', about.map((m) => `${stamp(m.ts)} ${m.author_name || 'сотрудник'}: «${clip(m.text, 420)}»`), `рабочая группа (${about.length})`);

  // Разговор дела ИИ видит отдельно. Здесь — тот же клиент на другом номере: там могли договориться иначе
  const since = new Date(now - 14 * DAY_MS).toISOString();
  const main = e.chatKey || keys[0] || null;
  const own14 = main ? q().talk.all(main, since).length : 0;
  if (own14) src.push(`переписка (${own14})`);
  for (const [name, mk, work] of [['Рабочий телефон', (p) => `wa:work:${p}`, true], ['Номер компании', (p) => `wa:${p}`, false]]) {
    const list = [];
    for (const p of phones) {
      const key = mk(p);
      if (key === main && isWorkKey(key) === work && !work) continue;
      const had = key === main ? [] : q().talk.all(key, since);
      list.push(...had, ...(work ? workLine.past(key, 10) : []));
    }
    const sorted = list.sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-10);
    put(name, sorted.map(lineOf), `${name.toLowerCase()} (${sorted.length})`);
  }

  put('Оплата', clients.filter((c) => c.name).map((c) => `${c.name}, ${c.k === 'r' ? 'аренда' : 'бронь'} ${c.dates || ''}: ${c.swap ? 'оплачено вместе с прошлой арендой' : c.paid ? `получили ${Math.round(c.paid)} ฿` : c.receipt ? 'прислал чек' : 'оплаты не видно'}`), 'оплата');

  const asked = q().questions.all(new Date(now - 7 * DAY_MS).toISOString()).filter((x) => plates.includes(digits(x.plate))).slice(0, 3);
  put('Вопросы Аналитика', asked.map((x) => `${clip(x.question, 220)} → ${x.state === 'answered' ? `ответили: «${clip(x.answer, 160)}»` : 'ответа ещё нет'}`), `вопросы Аналитика (${asked.length})`);

  const related = liveEvents().filter((x) => x.id !== e.id && ((x.plate && plates.includes(digits(x.plate))) || (x.chatKey && keys.includes(x.chatKey)))).slice(0, 4);
  put('Ещё по этому делу', related.map((x) => clip(x.title, 160)), `другие тревоги (${related.length})`);

  return { lines, src, related, back: own ? pickedUp(own.plate, now, group) : null, plates, keys, lessons: lessonsFor(e), text: lines.flatMap(([, l]) => l).join('\n') };
}

/**
 * Прошлые ответы владельца в похожих делах — уроки: сначала того же вида, своими словами и отказы важнее простых «согласен».
 * Так диспетчер учится: следующий раз он решает так, как решили вы
 */
export function lessonsFor(e, limit = 8) {
  const all = q().lessons.all().filter((c) => c.event_id !== e.id);
  const plain = (c) => /^(?:согласен|дальше решай сам)$/.test(c.answer);
  const rank = (c) => (c.kind === e.kind ? 2 : 0) + (plain(c) ? 0 : 1);
  return all.filter((c) => c.kind === e.kind || !plain(c)).sort((a, b) => rank(b) - rank(a) || b.id - a.id).slice(0, limit)
    .map((c) => `${clip(c.title, 90)}: предложил «${clip(c.decision, 140)}», владелец: «${clip(c.answer, 200)}»`);
}
/** Для карточки и Telegram: строка проверки в базе */
export const checkedOf = (row) => parse(row?.checked, null) || { src: [], lines: [] };
