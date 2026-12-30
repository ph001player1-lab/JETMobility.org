/**
 * Как и когда клиент получает технику: строка в карточке заявки — на языке клиента, в заявке группы — на языке
 * группы. Правила в коде (решение владельца 30.12): за декабрь английская заметка для менеджеров попала в 59 из 70
 * русских карточек («Доставка: around 09:00, Rawai»), а «today around 17:00» стояло при доставке завтра.
 */
import { foreignWords, wrongLanguage } from './botOutgoing.js';

const W = (words) => `(?<![\\p{L}])(?:${words})(?![\\p{L}])`;
// День не пишем: он стоит в датах заявки, а «сегодня» и «завтра» менеджер прочитает уже в другой день
const RELATIVE = new RegExp(`${W('today|tomorrow|tonight|the day after tomorrow|сегодня|завтра|послезавтра')}|วันนี้|พรุ่งนี้|มะรืนนี้|今天|明天|后天`, 'giu');
// «time not specified yet», «время не указано» — пустые слова: времени просто нет
const NO_TIME = new RegExp(`${W('(?:the\\s+)?(?:exact\\s+)?(?:time|hour)\\s*(?:is|was|:)?\\s*(?:not|un)\\s*-?(?:yet\\s+)?(?:specified|given|known|set|clear|confirmed|said|mentioned)?(?:\\s+(?:specified|given|known|yet))?|(?:time|exact time)\\s+(?:tbd|tba|to be (?:confirmed|specified|agreed|decided))|no (?:exact )?time (?:given|specified|yet)?|(?:точное\\s+)?время\\s+(?:пока\\s+|ещ[её]\\s+)?(?:не\\s+(?:указано|указал[аи]?|назвал[аи]?|названо|сказал[аи]?|известно|уточнил[аи]?|уточнено|определено)|неизвестно|уточнит(?:ся)?)(?:\\s+пока)?')}`, 'giu');

/** Заметка без «сегодня / завтра» и без «время не указано» */
export function cleanWhen(text) {
  return String(text || '').replace(NO_TIME, ' ').replace(RELATIVE, ' ')
    .replace(/\(\s*\)/g, ' ').replace(/\s+([,.;)])/g, '$1').replace(/([,;])(?:\s*[,;])+/g, '$1').replace(/\s{2,}/g, ' ')
    .replace(/^[\s,;.—–-]+|[\s,;—–-]+$/g, '').trim();
}

const LATER_WORDS = 'не знаю|не знаем|не знает|пока не|позже|напишу|уточню|сообщу|(?:do|does)(?:n[\'’]?t| not) know|don[\'’]?t know|not sure|later|will (?:tell|write|confirm|let)|unknown';
const LATER = new RegExp(W(LATER_WORDS), 'iu');
const TIME = new RegExp([
  '\\d{1,2}\\s*[:.]\\s*\\d{2}(?!\\d)', '\\d{1,2}\\s*(?:am|pm|a\\.m|p\\.m|час|ч(?![\\p{L}])|утра|вечера|дня|ночи|น\\.|โมง|ทุ่ม|点)',
  W('(?:к|в|около|после|до|примерно|at|around|by|after|about|before)\\s*~?\\d{1,2}'), '~\\s*\\d{1,2}',
  W('утр\\p{L}*|дн[её]м|вечер\\p{L}*|обед\\p{L}*|полдень|полудн\\p{L}*|ноч\\p{L}*|morning|noon|midday|afternoon|evening|night|asap|сразу|скорее|любое время|any ?time|как только|as soon as|now|сейчас'),
  // «Пока не знаю», «напишу позже» — тоже ответ: второй раз не спрашиваем
  W(LATER_WORDS),
  'เช้า|บ่าย|เย็น|เที่ยง|ค่ำ|ยังไม่|上午|下午|晚上|中午|早上|不知道|稍后'
].join('|'), 'iu');
/** Есть ли в словах время (или «пока не знаю») */
export const hasTime = (text) => TIME.test(String(text || ''));

/**
 * Клиент сначала назвал место, потом время (или наоборот): было «hotel Andaman, Patong», ИИ вернул «14:00» — в заявке
 * нужно и то и другое. Новая заметка уже повторяет прежнюю — берём её как есть
 */
export function joinWhen(before, now) {
  const [a, b] = [cleanWhen(before), cleanWhen(now)];
  if (!a || !b) return b || a;
  // Раньше было только время («14:00»), теперь место
  if (hasTime(a)) return !/[\p{L}\p{M}]{4,}/u.test(a.replace(TIME, ' ')) && !hasTime(b) ? `${b}, ${a}` : b;
  if (LATER.test(b)) return `${a}, ${b}`;
  const words = (v) => new Set((v.toLowerCase().match(/[\p{L}\p{M}]{3,}/gu) || []));
  const had = words(a);
  const repeated = [...words(b)].some((w) => had.has(w));
  return repeated || /[\p{L}\p{M}]{4,}/u.test(b.replace(TIME, ' ')) ? b : `${b}, ${a}`;
}

/**
 * Строка «Доставка: …» для клиента. said — слова ИИ на языке клиента (handoverClient), own — слова самого клиента,
 * note — заметка для менеджеров. Не тот язык — берём следующее; own всегда на языке клиента
 */
export function whenForClient({ said = '', own = '', note = '' }, lang, allowed = null) {
  const fits = (v) => v && !wrongLanguage(v, lang) && !foreignWords(v, lang, allowed).length && !(lang !== 'en' && onlyEnglish(v, allowed));
  for (const v of [cleanWhen(said), cleanWhen(note)]) if (fits(v)) return v;
  const mine = String(own || '').trim();
  if (mine && mine.length <= 160) return cleanWhen(mine) || mine;
  return cleanWhen(said) || cleanWhen(note);
}

// «around 09:00, Rawai» — два слова, но английские: в русской карточке им не место
const ENGLISH = new RegExp(W('around|about|at|by|after|before|hotel|villa|office|delivery|pick-?up|pickup|airport|the|from|near|beach|in the|morning|evening|afternoon|noon|night|time'), 'iu');
const onlyEnglish = (v, allowed) => {
  const hit = ENGLISH.exec(v);
  return Boolean(hit) && !(allowed && allowed.has?.(hit[0].toLowerCase()));
};
