/**
 * Клиент только поблагодарил или согласился («спасибо», «ок», 👍) — ответа это не ждёт:
 * значок «Ждут ответа» в портале из-за такого сообщения не загорается.
 * Сообщение целиком из таких слов и смайликов (RU, EN, TH); любой вопрос или другое слово — ждёт ответа.
 * noReplyNeeded — то же плюс «прощание до следующего раза»: «Спасибо. Как определимся с датами — напишу».
 * isPolite — вежливое слово, согласие или отказ, с опечатками и слитно: «Thankyou», «спсибо», «Да, пожалуйста».
 * Обращение рядом с благодарностью («Ok sir», «спасибо, брат», «ขอบคุณครับพี่») ответа тоже не ждёт (01.01.2027).
 * quietTalk — все сообщения подряд такие; agrees — среди них есть согласие («да», «ok»), на вопрос это уже ответ.
 */

import { typos } from './journal/words.js';

const WORDS = new Set([
  // RU
  'спасибо', 'спасибочки', 'спасибки', 'спс', 'пасиб', 'пасибо', 'благодарю', 'благодарим', 'большое', 'огромное', 'вам', 'тебе',
  'ок', 'окей', 'оки', 'окс', 'хорошо', 'хор', 'понял', 'поняла', 'поняли', 'понятно', 'ясно', 'отлично', 'супер', 'класс',
  'договорились', 'принято', 'ага', 'угу',
  // EN
  'thanks', 'thank', 'thankyou', 'thx', 'tnx', 'ty', 'tq', 'you', 'yu', 'u', 'so', 'very', 'much', 'a', 'lot', 'many', 'ok', 'okay', 'okey', 'oki', 'okk', 'k', 'kk',
  'got', 'it', 'noted', 'great', 'cool', 'nice', 'perfect', 'super', 'fine', 'good', 'alright', 'awesome', 'cheers', 'appreciate', 'understood'
]);

// Благодарность с опечаткой: «спосибо», «thnaks», «thank yu». Другие слова («большой», «хороша») только похожи — их так не узнаём
const THANK = ['спасибо', 'благодарю', 'благодарим', 'thanks', 'thank', 'thankyou', 'appreciate'];
const NOT_THANK = new Set(['think', 'thinks', 'tank', 'tanks', 'than', 'hank', 'thick']);
const thanksWord = (w) => WORDS.has(w) || (w.length >= 4 && !NOT_THANK.has(w) && THANK.some((x) => Math.abs(x.length - w.length) <= 1 && typos(w, x) <= 1));

// Обращение: само по себе — зовут нас, а вместе с «спасибо» — просто вежливость
const ADDRESS = new Set(['sir', 'siir', 'sirr', 'madam', 'mam', 'maam', 'ma', 'am', 'miss', 'mister', 'mr', 'ms', 'mrs', 'bro', 'brother', 'bruh', 'buddy', 'mate', 'man', 'boss', 'friend', 'my', 'dear', 'guys', 'team', 'nick', 'nic', 'nik',
  'брат', 'братан', 'бро', 'друг', 'дружище', 'ребята', 'уважаемый', 'шеф', 'босс', 'сэр', 'мистер', 'дорогой', 'коллеги', 'ник', 'พี่', 'น้อง', 'ท่าน', 'คุณ']);
const addressWord = (w) => ADDRESS.has(w) || (w.length >= 6 && ['brother', 'friend', 'mister'].some((x) => typos(w, x) <= 1));
/** Слова без обращений; одни обращения («Sir», «Бро») — как есть: человек нас зовёт */
const plainWords = (words) => { const rest = words.filter((w) => !addressWord(w)); return rest.length ? rest : words; };

// Тайский пишется без пробелов: убираем известные слова, должно остаться пусто
const THAI_ADDRESS = /(?:คุณ)?พี่|น้อง|ท่าน/g;
const THAI = /(ขอบคุณ|ขอบใจ|โอเค|ครับ|คับ|ค่ะ|คะ|ค่า|จ้า|จ้ะ|ได้|เลย|มาก|นะ)/g;

// Смайлики «спасибо / хорошо»; другие (😡, ❓) — уже не просто благодарность
const EMOJI = new Set(['👍', '🙏', '👌', '❤', '♥', '😊', '🙂', '😀', '😁', '😄', '😃', '☺', '🥰', '😍', '🤝', '✅', '👏', '💪', '🔥',
  '✌', '🫶', '💯', '😘', '🌹', '💐', '✨', '⭐', '🌟', '😉', '🤗', '🆗', '💙', '💚', '🧡', '💛', '💜', '🤍', '🖤', '💖', '💕']);

const MAX_LENGTH = 60;

export function isThanks(text) {
  let s = String(text || '').toLowerCase().normalize('NFC').trim();
  if (!s || s.length > MAX_LENGTH) return false;
  // Оттенки кожи, вариант-селектор, «склейка» эмодзи
  s = s.replace(/[\u{1F3FB}-\u{1F3FF}]|\u{FE0F}|\u{200D}/gu, '');
  let allEmojiOk = true;
  let found = 0;
  s = s.replace(/\p{Extended_Pictographic}/gu, (e) => {
    if (!EMOJI.has(e)) allEmojiOk = false;
    found += 1;
    return ' ';
  });
  if (!allEmojiOk) return false;
  s = s.replace(THAI_ADDRESS, ' ').replace(THAI, () => { found += 1; return ' '; });
  // Знаки препинания и повторы букв («спасибооо», «okkk»)
  const words = s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean).map((w) => w.replace(/(\p{L})\1{2,}/gu, '$1'));
  // Одни знаки («?», «...») — не благодарность
  return (found > 0 || words.length > 0) && (found > 0 ? words.filter((w) => !addressWord(w)) : plainWords(words)).every(thanksWord);
}

/*
 * Согласие, отказ, приветствие и вежливость. Такие сообщения у человека повторяются в одном разговоре много раз:
 * «Thank you» после каждого ответа. Охранник (botGuard.js) не считает их повтором одного и того же
 */
const POLITE = new Set([...WORDS,
  'да', 'нет', 'не', 'неа', 'ну', 'конечно', 'пожалуйста', 'пожалуй', 'плиз', 'привет', 'здравствуйте', 'добрый', 'доброе', 'доброго', 'день', 'утро', 'вечер', 'дня', 'утра', 'вечера',
  'верно', 'правильно', 'точно', 'согласен', 'согласна', 'согласны', 'давайте', 'давай', 'подходит', 'устраивает', 'все', 'всё', 'мне', 'нам', 'за', 'помощь', 'ответ', 'жду', 'ждем', 'ждём',
  'замечательно', 'прекрасно', 'здорово', 'круто', 'идеально',
  'yes', 'no', 'not', 'yep', 'yeah', 'yup', 'nope', 'sure', 'please', 'pls', 'plz', 'hi', 'hello', 'hey', 'correct', 'right', 'agree', 'agreed', 'exactly', 'of', 'course', 'that', 'thats', 'this', 'is', 's',
  'for', 'your', 'the', 'help', 'all', 'morning', 'evening', 'day', 'afternoon', 'welcome', 'works', 'me', 'us', 'i', 'we', 'really', 'sounds', 'excellent', 'amazing', 'wonderful', 'lovely', 'confirmed', 'confirm'
]);
// С опечаткой узнаём только слова от четырёх букв: в коротких одна буква меняет смысл
const LONG = [...POLITE].filter((w) => w.length >= 4);
const politeWord = (w) => POLITE.has(w) || POLITE.has(w.replace(/(\p{L})\1+$/u, '$1'))
  || (w.length >= 4 && LONG.some((x) => Math.abs(x.length - w.length) <= 1 && typos(w, x) <= (Math.min(w.length, x.length) >= 9 ? 2 : 1)));
/** Без пробелов или с лишними: «thankyou», «than k you», «большоеспасибо» — складывается из тех же слов целиком */
function glued(s) {
  const ok = [true];
  for (let i = 1; i <= s.length; i += 1) ok[i] = [...ok.keys()].some((j) => ok[j] && i - j <= 14 && POLITE.has(s.slice(j, i)) && (i - j > 1 || 'uki'.includes(s[j])));
  return ok[s.length];
}

export function isPolite(text) {
  let s = String(text || '').toLowerCase().normalize('NFC').trim();
  if (!s || s.length > MAX_LENGTH || /[?？]/.test(s)) return false;
  let found = 0;
  s = s.replace(/[\u{1F3FB}-\u{1F3FF}]|\u{FE0F}|\u{200D}/gu, '').replace(/\p{Extended_Pictographic}/gu, () => { found += 1; return ' '; }).replace(THAI, () => { found += 1; return ' '; });
  // Цифры — уже не вежливость: «да, 3 дня»
  if (/\d/.test(s)) return false;
  const words = s.replace(/[^\p{L}]+/gu, ' ').trim().split(' ').filter(Boolean).map((w) => w.replace(/(\p{L})\1{2,}/gu, '$1'));
  if (!words.length) return found > 0;
  const own = plainWords(words);
  return own.every(politeWord) || glued(own.join(''));
}

/*
 * Клиент прощается до следующего раза: «как определимся — напишу», «ок, подумаю», «will let you know».
 * Каждое предложение — благодарность или такое прощание; вопроса («?») и просьбы («можно», «сколько»,
 * «пришлите», «can you», «price»…) нет. Сомнение — ждёт ответа (дальше решит ИИ перед страховкой, leadRoute.js).
 */
const L = '(?<![\\p{L}\\p{N}])';
const R = '(?![\\p{L}\\p{N}])';
const CLOSING = new RegExp([
  // RU: напишу, отпишусь, сообщу, свяжусь, дам знать, наберу, позвоню, подумаю, вернусь
  `${L}(напиш(у|ем)|отпиш(усь|емся|у)|сообщ(у|им)|свяж(усь|емся)|дам(ы)? знать|дадим знать|наберу|позвоню|подума(ю|ем|ть)|обдума(ю|ем|ть)|верн(усь|ёмся|емся))${R}`,
  // EN
  `${L}(let you know|get back to you|will (write|text|message|contact|call|think|confirm|decide)|i'?ll (write|text|message|contact|call|think|confirm|decide)|think about it|keep in touch|talk later|text you later|write you later)${R}`,
  // TH: «เดี๋ยว/จะ/ไว้ … แจ้ง/ติดต่อ/บอก/ทัก», «ขอคิดดูก่อน»
  '(เดี๋ยว|จะ|ไว้).{0,12}(แจ้ง|ติดต่อ|บอก|ทัก)|ขอคิด'
].join('|'), 'iu');
const FAREWELL = new RegExp(`^(${[
  'до свидания', 'до связи', 'всего доброго', 'всего хорошего', '(хорошего|отличного|удачного|приятного) (дня|вечера)',
  'bye', 'good ?bye', 'see you', 'have a (nice|good|great) (day|evening)'
].join('|')})$`, 'iu');
// Просьба или вопрос без «?»: такое сообщение ждёт ответа, даже если в нём «напишу»
const ASKS = new RegExp([
  `${L}(можно|можете|сможете|сколько|цен[аеуы]|стоит|стоимост|почём|почем|пришлите|пришли|отправьте|скиньте|скинь|забронируйте|бронируйте|подскажите|скажите|уточните|объясните|покажите|дайте|где|нужн[аоы]? ли|есть ли)`,
  `${L}(can you|could you|can i|could i|please|price|how much|send|book|reserve|tell me|is it|are there|do you|where|what|which)${R}`,
  'ไหม|มั้ย|เท่าไหร่|ราคา|ได้ไหม'
].join('|'), 'iu');

const MAX_CLOSING = 300;

/** В тексте есть вопрос или просьба («пришлите», «how much»), даже без «?» */
export const asksFor = (text) => /[?？]/.test(String(text || '')) || ASKS.test(String(text || ''));

export function noReplyNeeded(text) {
  if (isThanks(text)) return true;
  const s = String(text || '').normalize('NFC').trim();
  if (!s || s.length > MAX_CLOSING || /[?？]/.test(s)) return false;
  const parts = s.split(/[.!\n;…]+/u).map((x) => x.trim()).filter(Boolean);
  const plain = (x) => x.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();
  for (const part of parts) {
    if (isThanks(part)) continue;
    // «Спасибо, до свидания»: по запятым — только благодарность и прощание
    const bits = part.split(/[,—–]+/u).map((x) => x.trim()).filter(Boolean);
    if (bits.every((x) => isThanks(x) || FAREWELL.test(plain(x)))) continue;
    if (CLOSING.test(part) && !ASKS.test(part)) continue;
    return false;
  }
  // Каждая строка — благодарность или прощание: «Ok sir⏎Thank you» тоже ответа не ждёт
  return parts.length > 0;
}

/** Несколько сообщений подряд: ни одно не ждёт ответа */
export const quietTalk = (texts) => texts.length > 0 && texts.every((t) => noReplyNeeded(t));

const YES = new RegExp(`${L}(да|ага|угу|ок(ей|и)?|хорошо|договорились|соглас(ен|на|ны)|давайте|yes|yep|yeah|ok(ay|ey|i)?|sure|fine|agree[d]?|deal|confirm(ed)?|perfect|great|good)${R}|ได้|โอเค|ตกลง|👍|👌|✅`, 'iu');
/** Есть согласие: если перед этим человек спросил, это ответ, и его кто-то ждёт */
export const agrees = (texts) => texts.some((t) => YES.test(String(t || '')));
