/**
 * ============================================================================
 * Клиент отказался: «нет, спасибо», «уже сняли», «I got a car already» (решение владельца 30.12)
 * ============================================================================
 * После такого ответа бот не спрашивает «Аренда ещё актуальна?» (botReminders.js). Код без базы и без ИИ.
 * Понимает опечатки («нашол», «alredy»), русский, английский, тайский и китайский.
 *   strong — отказ в любом месте переписки: «уже арендовал», «нашёл в другом месте», «не актуально»;
 *   weak — отказ, только если это ответ на вопрос бота: «нет», «no», «just checking», «не буду заезжать».
 * «Нет, мне нужен другой байк», «уже есть права», «шлем не нужен» отказом не считаем.
 * ============================================================================
 */
import { nearest, unmix } from './journal/words.js';

// Слова, в которых ошибаются; рядом — похожие настоящие слова, их не трогаем
const RU = ['нашел', 'нашла', 'нашли', 'сняли', 'взяли', 'взяла', 'арендовал', 'арендовала', 'арендовали', 'забронировал', 'забронировала', 'забронировали',
  'оформил', 'оформила', 'оформили', 'передумал', 'передумала', 'передумали', 'актуально', 'спасибо', 'нужно'];
const EN = ['already', 'found', 'booked', 'rented', 'needed', 'thanks', 'looking', 'checking', 'elsewhere', 'interested'];
const REAL = new Set(['нужен', 'нужна', 'нужны', 'снял', 'сняла', 'актуальна', 'актуален', 'актуальны', 'арендовать', 'забронировать', 'оформить', 'взять', 'снять', 'найти',
  'thank', 'booking', 'cooking', 'renter', 'rental', 'rent', 'need', 'book', 'books', 'look', 'check', 'interesting', 'round', 'sound', 'bound', 'fond']);
const fix = (w) => {
  if (w.length < 5 || REAL.has(w)) return w;
  return nearest(w, /[а-я]/.test(w) ? RU : EN) || w;
};
const clean = (text) => unmix(text).toLowerCase().replace(/ё/g, 'е').replace(/['’`]/g, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()
  .split(' ').map(fix).join(' ');

const w = (body) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, 'u');
const DID_RU = 'взял[аи]?|снял[аи]?|наш(?:ел|ла|ли)|арендовал[аи]?|забронировал[аи]?|оформил[аи]?|купил[аи]?|решил[аи]?';
// О чём угодно, кроме самой аренды: «уже есть права», «шлем не нужен», «already have a licence»
const THING = w('права|прав|паспорт\\S*|документ\\S*|шлем\\S*|доставк\\S*|страховк\\S*|залог\\S*|депозит\\S*|кресл\\S*|фото\\S*|вопрос\\S*|licen[cs]e\\S*|passport|documents?|helmets?|delivery|insurance|deposit|questions?|photos?');
const STRONG = [
  w(`уже (?:\\S+ ){0,2}(?:${DID_RU})`), w('уже есть (?:байк|машин|мото|скутер|авто|мотоцикл|транспорт)\\S*'), w(`(?:${DID_RU}) (?:\\S+ ){0,3}(?:у других|в друг\\S+|друг(?:ой|ую|ом|ие))`),
  w('не ?актуальн\\S+'), w('(?:уже|больше) не (?:нужно|нужен|нужна|надо|ищу|ищем|актуальн\\S+)'), w('передумал[аи]?'),
  w('already (?:\\S+ )?(?:rented|booked|found|got|have|took|taken|bought)'), w('(?:got|found|have|rented|booked|took) (?:\\S+ ){0,4}already'),
  w('(?:found|rented|booked|got|took) (?:\\S+ ){0,4}(?:elsewhere|somewhere else|another (?:place|shop|company)|other (?:place|shop|company))'),
  w('(?:no longer|dont|do not|not) (?:need(?:ed)?|interested|looking)(?: (?:it|one|anymore|any more|now))?'), w('changed my mind'),
  /เช่าแล้ว|จองแล้ว|ได้รถแล้ว|ไม่ต้องการแล้ว|ไม่เอาแล้ว/u, /已经(?:租|订|找|有)|找到了|不需要了|不用了|不租了/u
];
const HELLO = /^(?:(?:здравствуйте|привет|добрый (?:день|вечер)|доброе утро|hello|hi|hey|good (?:morning|afternoon|evening)|สวัสดี\S*|你好) )+/u;
const NO_START = /^(?:нет|неа|no|nope|nah|не(?= спасибо|$)|не (?:надо|нужно|буду|будем|приед\S+|интересно)|ไม่|不)(?![\p{L}\p{N}])|^ไม่|^不/u;
const SOFT = w('just (?:checking|looking|asking)|its ok(?:ay)?|never ?mind|maybe next time|не буд(?:у|ем) (?:заезжать|приезжать|брать|арендовать)|не приед\\S+|просто (?:узнавал\\S*|смотр\\S+|спрашивал\\S*)|спасибо не надо|not (?:needed|interested)|наш(?:ел|ла|ли)|found (?:one|it|a \\S+)');
// «Нет, мне нужен другой…», «No, I need…» — разговор продолжается
const MORE = w('подбер\\S*|подобр\\S*|подскаж\\S*|покаж\\S*|хочу|хотим|ищу|ищем|жду|ждем|сколько|какие|какой|интересует|(?<!(?:^|\\s)не )нуж(?:ен|на|ны)|проблем\\S*|problems?|(?<!not )looking|(?<!dont )(?<!not )need|how much|which|what|can you|do you');

/** 'strong' | 'weak' | null — отказ ли это; weak считается, только если клиент отвечает на вопрос бота */
export function refusalOf(text) {
  const said = clean(text);
  if (!said || said.length > 300) return null;
  if (STRONG.some((re) => re.test(said)) && !THING.test(said)) return 'strong';
  const body = said.replace(HELLO, '');
  if (SOFT.test(body) && !MORE.test(body)) return 'weak';
  return NO_START.test(body) && !MORE.test(body) && !THING.test(body) ? 'weak' : null;
}
