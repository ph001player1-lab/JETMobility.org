/**
 * 🚦 Сторож на выходе клиентского бота: что бот не должен отправить, даже если так решил ИИ.
 * Жёсткие правила в коде (решение владельца 30.12, авиационная система): просьба в инструкции для ИИ — только
 * в дополнение. За декабрь эти ошибки были в 40 диалогах из 246:
 *   - тот же текст второй раз подряд (двойной «/start», двойное «Хочу этот»);
 *   - «Здравствуйте! Я виртуальный менеджер…» посреди разговора;
 *   - английские слова в русском, тайском или китайском ответе («самый economical вариант») и ответ не на том языке;
 *   - ответ ИИ почти слово в слово как недавний;
 *   - «Передать менеджеру?», когда вопрос уже у менеджера (client.js, managerTurn);
 *   - «залог можно перевести рублями»: владелец это запретил 01.01.2027 (depositRule.js);
 *   - «привезём на Самуи», «уточню, довезём ли»: возим только по Пхукету, решение владельца 02.01.2027 (deliveryZone.js).
 * Правила — чистые функции: их проверяет библиотека диалогов (dialogLibrary.js) перед каждой выкаткой.
 */
import { dayFlaws } from './daySpeak.js';
import { depositFlaws } from './depositRule.js';
import { zoneFlaws } from './deliveryZone.js';
import { dayName } from './daysOff.js';
import * as db from './db.js';
import { LANGUAGE_PROMPT, LANGUAGES } from './i18n.js';
import { isWorkKey, workLine } from './waLine.js';

/** Тот же текст подряд бот не повторяет столько */
export const REPEAT_MS = 90 * 1000;
/** Бот писал клиенту за это время — разговор идёт, здороваться заново не нужно */
export const TALK_MS = 12 * 3600000;
/** Ответы, похожие настолько, клиент читает как повтор */
export const SAME_SHARE = 0.9;

// Знак ฿ (U+0E3F) лежит среди тайских букв: ответ с четырьмя ценами — ещё не тайский
const LETTERS = { ru: /[а-яё]/iu, th: /[\u0e01-\u0e3a\u0e40-\u0e4e]/u, zh: /[\u4e00-\u9fff]/u };

/* ------------------------------------------------ Номера счетов, карт и кошельков */

// От 9 цифр подряд (пробелы, дефисы, скобки не мешают) или адрес кошелька. Даты и цены короче
const PAY_NUMBER = /\b(?:0x[0-9a-fA-F]{40}|T[1-9A-HJ-NP-Za-km-z]{33})\b|\+?\d(?:[\s().-]{0,2}\d){8,}/g;
const LINK = /https?:\/\/\S+|\S+@\S+/g;
// Ссылку на карту не портим: цифры в ней — не счёт
const LINK_OR_NUMBER = new RegExp(`${LINK.source}|${PAY_NUMBER.source}`, 'g');
const onlyDigits = (s) => String(s || '').replace(/\D/g, '');
// Цены подряд («10 000 20 000 30 000») и номера машин подряд («350 1124 284 7037») — не счёт.
// Карта — четыре группы по 4 цифры, телефон и счёт в перечень не попадают
const PRICE_ROW = /^\d{1,3}(?: \d{3})+(?: \d{1,2}(?: \d{3})+)+$/;
const justList = (n) => {
  const t = n.trim();
  if (PRICE_ROW.test(t)) return true;
  const groups = t.split(' ');
  return groups.length >= 4 && groups.every((g) => /^\d{3,4}$/.test(g)) && new Set(groups.map((g) => g.length)).size === 2;
};

/** Скрыть длинные номера: ИИ видит, что реквизиты отправлены, но сами номера ему не нужны */
export const hidePayNumbers = (text) => String(text || '').replace(LINK_OR_NUMBER, (m) => (/^(?:https?:|\S+@)/.test(m) || justList(m) ? m : '[number hidden]'));

/**
 * Номера в ответе ИИ, которых нет ни в правилах компании, ни у самого клиента: реквизиты отправляет только система
 * (apDeal.js), всё остальное ИИ придумал или повторил за обманщиком. known — тексты с разрешёнными номерами
 */
export function strangeNumbers(text, known = []) {
  const ok = known.map((k) => onlyDigits(k)).join('|');
  const found = String(text || '').replace(LINK, ' ').match(PAY_NUMBER) || [];
  return found.filter((n) => !justList(n)).filter((n) => { const d = onlyDigits(n); return /^(?:0x|T)/.test(n.trim()) || !ok.includes(d.length > 9 ? d.slice(-9) : d); });
}
/** Ответ без чужих номеров: предложение с номером — целиком («Звоните нам по номеру .» клиенту не уйдёт); осталось пусто — только номер */
export function withoutNumbers(text, numbers) {
  const said = String(text || '');
  const marked = numbers.reduce((s, n) => s.split(n).join('\u0001'), said);
  if (marked === said) return said.trim();
  const tidy = (s) => s.replace(/[ \t]{2,}/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const rest = tidy(marked.replace(/[^.!?。！？\n]*\u0001[^.!?。！？\n]*[.!?。！？]*/gu, ' '));
  return rest || tidy(marked.split('\u0001').join(''));
}

/** Текст без разметки, эмодзи и знаков — для сравнения */
export const bare = (text) => String(text || '').replace(/<[^>]+>/g, ' ').toLowerCase().normalize('NFKC').replace(/ё/g, 'е')
  .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

/** Насколько два текста похожи: 0…1 (доля общих троек букв) */
export function alike(a, b) {
  const [x, y] = [bare(a), bare(b)];
  if (!x || !y) return 0;
  if (x === y) return 1;
  const grams = (v) => { const m = new Map(); for (let i = 0; i < v.length - 2; i += 1) { const k = v.slice(i, i + 3); m.set(k, (m.get(k) || 0) + 1); } return m; };
  const [p, q] = [grams(x), grams(y)];
  let common = 0;
  let total = 0;
  for (const [k, n] of p) { common += Math.min(n, q.get(k) || 0); total += n; }
  for (const n of q.values()) total += n;
  return total ? (2 * common) / total : 0;
}

/* ------------------------------------------------ Приветствие посреди разговора */

// «Здравствуйте, Анна! 👋», «Hello there!», «สวัสดีค่ะ», «您好！» — в самом начале ответа
const GREETING = /^\s*(?:(?:здравствуй(?:те)?|здраствуй(?:те)?|привет(?:ствую|ик)?|добр(?:ый|ое|ой|ого)\s+(?:день|дня|вечер|вечера|утро|утра|ночи|времени суток)|hello|hi|hey|good\s+(?:morning|afternoon|evening|day)|greetings)(?=$|[^\p{L}])(?:[ \t]+(?:there|again|снова|ещ[её] раз))?(?:[ \t]*,[ \t]*(?!(?:i|i['’]?m|it['’]?s|this|my|we|это|я|меня|мы)(?!\p{L}))\p{L}[\p{L}'’-]{1,20}|[ \t]+\p{Lu}\p{Ll}{1,20}(?=[!.]))?|สวัสดี(?:ค่ะ|ครับ|คะ|จ้า)?(?:\s*คุณ\S{1,20})?|您好|你好|早上好|晚上好|下午好)[\s!.,，。！:)\p{Extended_Pictographic}\uFE0F\u200D]*/iu;
// «Я виртуальный менеджер JET Mobility.» — представился ещё раз
const INTRO = /^\s*(?:это\s+|я\s*[—–-]?\s*|меня зовут\s+[^.!\n]{1,30}[,.]\s*я\s+|i['’]?m\s+|i am\s+|this is\s+|my name is\s+|ฉันคือ|ดิฉันคือ|นี่คือ|我是)[^.!?\n。！？]{0,60}(?:jet\s?mobility)(?:[^.!?\n。！？]{0,60}?(?:[.!。！]+|(?=\s*\p{Extended_Pictographic})|(?=\s*(?:\n|$))|\s*[,–—-]\s*(?=(?:how|what|which|when|чем|как|какой|какую|что|когда)(?!\p{L}))))[\s\p{Extended_Pictographic}\uFE0F\u200D]*/iu;

const capital = (s) => s.replace(/^\p{Ll}/u, (c) => c.toUpperCase());

/** Ответ без приветствия и представления в начале; остаться пустым ему нельзя */
export function withoutGreeting(text) {
  const said = String(text || '');
  let rest = said;
  for (const re of [GREETING, INTRO]) {
    const cut = rest.replace(re, '');
    if (cut !== rest && bare(cut).length >= 2) rest = cut;
  }
  // Представился вторым предложением: «You're very welcome, sir! I'm JET Mobility's virtual manager…»
  const first = rest.match(/^[^.!?\n。！？]{1,90}[.!。！]+[\s\p{Extended_Pictographic}\uFE0F\u200D]*/u)?.[0];
  if (first) {
    const tail = rest.slice(first.length);
    const cut = tail.replace(INTRO, '');
    if (cut !== tail) rest = `${first}${capital(cut)}`;
  }
  return rest === said ? said : capital(rest.trim());
}

/** Ответ без последнего вопроса: «Honda занята до 5-го. Передать менеджеру?» → «Honda занята до 5-го.»; осталось пусто — '' */
export function withoutQuestion(text) {
  const parts = String(text || '').trim().match(/[^.!?。！？\n]+[.!?。！？]*[\s\p{Extended_Pictographic}\uFE0F]*/gu) || [];
  while (parts.length && /[?？]/u.test(parts[parts.length - 1])) parts.pop();
  const rest = parts.join('').trim();
  // Без вопросительного знака (тайский, китайский): вопрос не отделить — не показываем ничего
  return parts.length && bare(rest).length >= 8 && /[?？]/u.test(String(text)) ? rest : '';
}

/* ------------------------------------------------ Язык ответа */

// Латиница, которую в русском, тайском и китайском тексте пишут и люди
const LATIN_OK = new Set(('jet mobility kokon car bike com org www http https thb usd eur rub usdt baht start whatsapp telegram instagram facebook google maps apple carplay '
  + 'android auto iphone abs esp cc cvt suv prb gps usb wifi led vip pdf qr idp pro max top online sms email km kmh ok am pm van').split(' '));
const LATIN_WORD = /[A-Za-z][A-Za-z'’-]*[A-Za-z]/g;
const latinIn = (text) => String(text || '').replace(/<[^>]+>/g, ' ').replace(/https?:\/\/\S+|\S+@\S+|@\w+|\b[\w-]+\.(?:com|org|net|ru|me|co|th)\b\S*/gi, ' ').match(LATIN_WORD) || [];

/**
 * Английские слова в ответе на русском, тайском или китайском: «самый economical вариант». Имена собственные пишут
 * с большой буквы (Honda Click, Rawai, Andaman) — их не трогаем; allowed — слова моделей и слова самого клиента
 */
export function foreignWords(text, lang, allowed = null) {
  if (!LETTERS[lang] || !LETTERS[lang].test(String(text || ''))) return [];
  const ok = allowed instanceof Set ? allowed : new Set([...(allowed || [])].map((w) => String(w).toLowerCase()));
  return [...new Set(latinIn(text).filter((w) => w.length >= 3 && /^[a-z]/.test(w)).map((w) => w.toLowerCase()))]
    .filter((w) => !LATIN_OK.has(w) && !ok.has(w) && !w.split(/[-'’]/).every((p) => LATIN_OK.has(p) || ok.has(p)));
}

/** Все латинские слова текстов (сообщения клиента, названия моделей) — для allowed */
export const latinWords = (...texts) => new Set(texts.flat().flatMap((t) => (String(t || '').match(LATIN_WORD) || []).map((w) => w.toLowerCase())));

/** На каком языке написано: 'ru' | 'th' | 'zh' | 'en' | null (цифры, ссылка, одно слово) */
export function scriptOf(text) {
  const said = String(text || '');
  for (const [lang, re] of Object.entries(LETTERS)) if (re.test(said)) return lang;
  return /[a-z]{2,}\s+[a-z]{2,}/i.test(said) ? 'en' : null;
}

/** Ответ целиком не на том языке: клиенту на русском ответили по-английски, англоязычному — по-русски */
export function wrongLanguage(text, lang) {
  const said = String(text || '').replace(/<[^>]+>/g, ' ');
  if (LETTERS[lang]) return !LETTERS[lang].test(said) && latinIn(said).filter((w) => /^[a-z]/.test(w) && !LATIN_OK.has(w.toLowerCase())).length >= 3;
  // Английский: чужих букв быть не должно (адрес или имя в кавычках — можно)
  const clean = said.replace(/[«"“][^»"”]{0,60}[»"”]/gu, ' ');
  // Имя с большой буквы («Дмитрий») — тоже не чужой язык
  const plain = clean.replace(/(?<!\p{L})[А-ЯЁ][а-яё]+(?:\s+[А-ЯЁ][а-яё]+)?(?!\p{L})/gu, (m, i) => (i === 0 || /[.!?\n]\s*$/.test(clean.slice(0, i)) ? m : ' '));
  return Object.values(LETTERS).some((re) => (plain.match(new RegExp(re.source, 'giu')) || []).length >= 4);
}

/** Язык текста глазами сторожа: 'language' — не тот язык, ['economical'] — чужие слова, null — всё в порядке */
export function draftWords(text, lang, allowed = null) {
  if (wrongLanguage(text, lang)) return 'language';
  const words = foreignWords(text, lang, allowed);
  return words.length ? words : null;
}

/* ------------------------------------------------ Повторы */

const q = {
  recent: db.raw.prepare(`SELECT who, text, media, auto, at FROM bot_messages WHERE chat_key = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT ?`)
};
/** Последние сообщения чата, новые первыми: [{ who, text, media, auto, at }] */
export const recentMessages = (key, limit = 30) => q.recent.all(String(key || ''), limit);

// Выбор языка перед первым ответом — ещё не разговор: после него бот здоровается
const LANGUAGE_TALK = [LANGUAGE_PROMPT.split('\n')[0], ...Object.values(LANGUAGES).map((l) => l.title)].map(bare);
export const languageTalk = (text) => { const v = bare(text); return LANGUAGE_TALK.some((l) => v === l || (l === LANGUAGE_TALK[0] && v.startsWith(l))); };

/**
 * На рабочем телефоне разговор вёл человек: бот продолжает его слова — без приветствия, представления и «офис закрыт»
 * (01.01.2027 бот написал это посреди чужого разговора). Смотрим и то, что писали до портала (workPhone.js, past)
 */
export function humanTalk(key, now = Date.now()) {
  if (!isWorkKey(key)) return false;
  return [...recentMessages(key), ...workLine.past(key, 20)].some((m) => m.who === 'manager' && now - Date.parse(m.at) < TALK_MS);
}

/** Бот (или менеджер) уже писал клиенту в этом разговоре — здороваться заново не нужно */
export function talking(key, now = Date.now()) {
  return humanTalk(key, now) || recentMessages(key).some((m) => m.who !== 'client' && now - Date.parse(m.at) < TALK_MS && !languageTalk(m.text));
}

/** Ответ, который клиент уже получил от бота за разговор: этот текст или почти такой же; null — такого не было */
export function saidBefore(key, text, now = Date.now()) {
  if (bare(text).length < 12) return null;
  return recentMessages(key).find((m) => m.who === 'bot' && now - Date.parse(m.at) < TALK_MS && alike(m.text, text) >= SAME_SHARE) || null;
}

const last = new Map();
/** Тот же текст подряд — не отправлять (клиент нажал или написал два раза, пока бот отвечал) */
export function repeats(key, text, now = Date.now()) {
  const p = last.get(key);
  return Boolean(p && p.text === text && now - p.at < REPEAT_MS);
}
export function noteSaid(key, text, now = Date.now()) {
  last.delete(key);
  last.set(key, { text, at: now });
  if (last.size > 2000) last.delete(last.keys().next().value);
}
/** Кнопки под последним сообщением убрали — тот же вопрос снова нужен */
export const forgetSaid = (key) => last.delete(key);

/* ------------------------------------------------ Проверка черновика ИИ */

/**
 * Что не так с ответом ИИ: [{ rule: 'repeat' | 'words' | 'language' | 'number' | 'day' | 'deposit' | 'zone', … }]. Пусто — можно отправлять.
 * Приветствие сюда не входит: его код убирает сам (withoutGreeting). client — слова клиента, before — что он читал перед ними
 */
export function draftFlaws(key, { reply = '', outro = '', pitches = [] }, lang, { allowed = null, repeat = true, numbers = null, change = null, client = '', before = '', now = Date.now() } = {}) {
  const out = [];
  const all = [reply, outro, ...pitches].filter(Boolean).join('\n');
  if (!all) return out;
  const strange = numbers ? strangeNumbers(all, numbers) : [];
  if (strange.length) out.push({ rule: 'number', numbers: strange });
  // День замены или переноса, которого календарь не подтвердил, и выдача или возврат в закрытый день (daySpeak.js)
  const days = dayFlaws([reply, outro].filter(Boolean).join('\n'), { change, now });
  if (days.length) out.push({ rule: 'day', days });
  const deposit = depositFlaws(all, { client, before });
  if (deposit.length) out.push({ rule: 'deposit', deposit });
  const zone = zoneFlaws(all, { client, before });
  if (zone.length) out.push({ rule: 'zone', zone });
  const words = draftWords(all, lang, allowed);
  if (words) out.push(words === 'language' ? { rule: 'language' } : { rule: 'words', words });
  // Короткую подводку к фото («Вот варианты:») повторять можно — её не проверяем
  if (repeat && bare(reply).length >= 40 && saidBefore(key, reply, now)) out.push({ rule: 'repeat' });
  return out;
}

const dayList = (days, why) => [...new Set(days.filter((d) => d.why === why).map((d) => dayName(d.day, 'en')))].join(', ');
const NAMES = { en: 'English', ru: 'Russian', th: 'Thai', zh: 'Chinese' };
/** Просьба к ИИ переписать черновик (один раз) */
export function fixNote(reply, flaws, lang) {
  const what = flaws.map((f) => ({
    repeat: 'the client has already received almost the same text from you: answer only what is new in the last client message, in other words and shorter, or ask the next question',
    words: `it mixes in English words (${(f.words || []).join(', ')}): write everything in ${NAMES[lang] || 'the client\'s language'}, only names of models and places stay as they are`,
    number: 'it contains an account, card, phone or wallet number that is not in the company rules: never write such numbers, the system itself sends the payment details',
    deposit: 'it says or agrees that the deposit can be paid by a rouble bank transfer, and this is not allowed: the deposit is taken in cash in any currency (roubles too), in USDT, or by transfer in another currency; only the rent, delivery and prepayment can be transferred in roubles',
    zone: 'it promises to deliver or collect a vehicle outside Phuket (Koh Phangan, Koh Samui, Krabi or another place), or offers to check this with a manager, and this is not possible at all: we deliver and collect only in Phuket, there is nothing to check or calculate. Say so plainly; the client may travel there himself at no extra fee and returns the vehicle in Phuket',
    day: `${[
      (f.days || []).some((d) => d.why === 'closed') ? `it calls the client to return or receive a vehicle on ${dayList(f.days, 'closed')}, when the office is closed: say the office is closed that day and a manager will agree the day and time` : '',
      (f.days || []).some((d) => d.why === 'busy') ? `it offers ${dayList(f.days, 'busy')}, and the calendar does not confirm this day: name no day of your own, say a manager will check the vehicles and write the exact day and time` : ''
    ].filter(Boolean).join('; ')}`,
    language: `it is not in ${NAMES[lang] || 'the client\'s language'}, the client's language: write it in ${NAMES[lang] || 'that language'}`
  }[f.rule])).join('; ');
  return `Your draft was: «${String(reply || '').slice(0, 600)}». It was not sent, because ${what}. Give the same decision (intent, model, dates) with a corrected text.`;
}
