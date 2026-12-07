/**
 * Клиент только поблагодарил или согласился («спасибо», «ок», 👍) — ответа это не ждёт:
 * значок «Ждут ответа» в портале из-за такого сообщения не загорается.
 * Сообщение целиком из таких слов и смайликов (RU, EN, TH); любой вопрос или другое слово — ждёт ответа.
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
