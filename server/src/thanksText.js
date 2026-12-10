/**
 * Клиент только поблагодарил или согласился («спасибо», «ок», 👍) — ответа это не ждёт:
 * значок «Ждут ответа» в портале из-за такого сообщения не загорается.
 * Сообщение целиком из таких слов и смайликов (RU, EN, TH); любой вопрос или другое слово — ждёт ответа.
 * noReplyNeeded — то же плюс «прощание до следующего раза»: «Спасибо. Как определимся с датами — напишу».
 */

const WORDS = new Set([
  // RU
  'спасибо', 'спасибочки', 'спасибки', 'спс', 'пасиб', 'пасибо', 'благодарю', 'благодарим', 'большое', 'огромное', 'вам', 'тебе',
  'ок', 'окей', 'оки', 'окс', 'хорошо', 'хор', 'понял', 'поняла', 'поняли', 'понятно', 'ясно', 'отлично', 'супер', 'класс',
  'договорились', 'принято', 'ага', 'угу',
  // EN
  'thanks', 'thank', 'thx', 'tnx', 'ty', 'tq', 'you', 'u', 'so', 'very', 'much', 'a', 'lot', 'many', 'ok', 'okay', 'okey', 'oki', 'okk', 'k', 'kk',
  'got', 'it', 'noted', 'great', 'cool', 'nice', 'perfect', 'super', 'fine', 'good', 'alright', 'awesome', 'cheers', 'appreciate', 'understood'
]);

// Тайский пишется без пробелов: убираем известные слова, должно остаться пусто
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
  s = s.replace(THAI, () => { found += 1; return ' '; });
  // Знаки препинания и повторы букв («спасибооо», «okkk»)
  const words = s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean).map((w) => w.replace(/(\p{L})\1{2,}/gu, '$1'));
  // Одни знаки («?», «...») — не благодарность
  return (found > 0 || words.length > 0) && words.every((w) => WORDS.has(w));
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

export function noReplyNeeded(text) {
  if (isThanks(text)) return true;
  const s = String(text || '').normalize('NFC').trim();
  if (!s || s.length > MAX_CLOSING || /[?？]/.test(s)) return false;
  const parts = s.split(/[.!\n;…]+/u).map((x) => x.trim()).filter(Boolean);
  let closing = false;
  const plain = (x) => x.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();
  for (const part of parts) {
    if (isThanks(part)) continue;
    // «Спасибо, до свидания»: по запятым — только благодарность и прощание
    const bits = part.split(/[,—–]+/u).map((x) => x.trim()).filter(Boolean);
    if (bits.every((x) => isThanks(x) || FAREWELL.test(plain(x)))) { closing = true; continue; }
    if (CLOSING.test(part) && !ASKS.test(part)) { closing = true; continue; }
    return false;
  }
  return closing;
}
