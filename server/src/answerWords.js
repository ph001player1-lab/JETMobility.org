/**
 * ✅ Короткий ответ клиента на вопрос с вариантами (авиационная система, 02.01.2027).
 * Клиент подтверждал заявку пять раз: «1✅», «1🔀», «Confirm», «пришлите QR». Код понимал только голую цифру, остальное
 * уходило ИИ, а тот снова просил подтвердить. Теперь такие ответы понимает код: цифра со значком из самого варианта,
 * цифра со словом согласия, слова согласия с опечатками и просьба прислать реквизиты, когда карточка уже показана.
 * Вопрос, условие («да, но на день позже») и новые данные (даты, время, модель) согласием не считаются: их разбирает ИИ.
 */
import { nearest } from './journal/words.js';

const MARKS = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u20E3\u200D]/gu;
// Значок отказа рядом с цифрой или словом: «1❌» — не выбор
const REFUSED = /[❌✖✘🚫👎⛔🙅]/u;
const clean = (text) => String(text || '').toLowerCase().replace(/🔟/gu, '10').replace(MARKS, ' ');
const wordsOf = (text) => clean(text).replace(/[^\p{L}\p{M}\p{N}?]+/gu, ' ').trim().split(/\s+/).filter(Boolean);

/** Согласие: каждого слова достаточно */
const YES = new Set(['да', 'ага', 'угу', 'ок', 'окей', 'хорошо', 'верно', 'всё', 'все', 'правильно', 'подтверждаю', 'подтверждаем', 'подтверждено', 'согласен', 'согласна', 'согласны',
  'отправляй', 'отправляйте', 'отправить', 'отправь', 'конечно', 'так', 'точно', 'давай', 'давайте', 'беру', 'берем', 'берём', 'бронирую', 'бронируем', 'бронируйте', 'оформляйте', 'оформляем', 'подходит',
  'yes', 'yeah', 'yep', 'yup', 'ok', 'oke', 'okay', 'sure', 'correct', 'right', 'send', 'confirm', 'confirmed', 'confirming', 'agree', 'agreed', 'deal', 'perfect', 'please', 'пожалуйста',
  'ใช่', 'ตกลง', 'ยืนยัน', 'ครับ', 'ค่ะ', 'ได้', 'โอเค', 'ส่ง', 'เลย', '是', '是的', '对', '好', '好的', '可以', '确认', '发送']);
/** Просит реквизиты: карточка перед глазами, и он готов платить — это тоже «да» */
const PAY = new Set(['qr', 'qrcode', 'pay', 'payment', 'prepayment', 'реквизиты', 'оплата', 'оплату', 'оплаты', 'оплатить', 'оплачу', 'оплачиваю', 'предоплату', 'предоплата', 'куар']);
/** Слова вокруг согласия: сами ничего не решают и ничего не меняют */
const AROUND = new Set(['it', 'i', 'we', 'me', 'us', 'my', 'will', 'll', 'want', 'to', 'the', 'a', 'this', 'that', 'for', 'and', 'now', 'asap', 'thanks', 'thank', 'thx', 'you', 'is', 'are', 'am', 'all', 'everything',
  'details', 'code', 'bank', 'thai', 'good', 'fine', 'great', 'go', 'ahead', 'do', 'can', 'could', 'ready', 'request', 'booking', 'order', 'card', 'bro', 'sir', 'hi', 'hello', 'again', 'already',
  'я', 'мы', 'мне', 'нам', 'и', 'это', 'спасибо', 'благодарю', 'готов', 'готова', 'готовы', 'жду', 'можно', 'вас', 'заявку', 'заявка', 'бронь', 'код', 'сейчас', 'скорее', 'быстрее', 'уже', 'плиз',
  'пришлите', 'пришли', 'скиньте', 'скинь', 'вышлите', 'отправлено', 'для', 'на', 'хочу', 'буду', 'สวัสดี', 'ขอบคุณ', 'ขอบคุณครับ', 'ขอบคุณค่ะ', '谢谢', '请']);
// Опечатки — только в длинных словах: «верни» и «верну» — это не «верно»
const LONG = [...YES, ...PAY].filter((w) => w.length >= 6);
const fixed = (w) => (YES.has(w) || PAY.has(w) || AROUND.has(w) || w.length < 6 ? w : nearest(w, LONG, w.length >= 9 ? 2 : 1) || w);

/**
 * Согласен ли клиент с тем, что показано: true — да; false — что-то другое (вопрос, условие, отказ, другие данные).
 * «ok?» и «can you confirm?» — вопросы; «can you send the QR code?» — просьба реквизитов, то есть «да».
 */
export function agreesTo(text) {
  const raw = String(text || '');
  if (!raw.trim() || REFUSED.test(raw)) return false;
  const list = wordsOf(raw).flatMap((w) => (w.includes('?') ? [...w.split('?').filter(Boolean), '?'] : [w])).filter((w, i, all) => w !== '?' || all.indexOf('?') === i);
  const asked = list.includes('?');
  const said = list.filter((w) => w !== '?').map(fixed);
  // Один значок: 👍 ✅ 👌 🆗
  if (!said.length) return !asked && /[👍✅👌🆗☑✔]/u.test(raw);
  if (said.length > 14 || !said.every((w) => YES.has(w) || PAY.has(w) || AROUND.has(w))) return false;
  const pays = said.some((w) => PAY.has(w));
  return asked ? pays : pays || said.some((w) => YES.has(w));
}

/**
 * Номер варианта: «2», «2.», «2)», «2️⃣», «🔟», «1✅», «1🔀», «1 да», «1 yes please», «вариант 2», «№1» → номер (с 1); иначе null.
 * «2 bikes», «1 scooter», «1 или 2», «1?» — не номер: рядом другое слово
 */
export function numberOf(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > 60 || REFUSED.test(raw)) return null;
  const v = clean(raw).replace(/^\s*(?:вариант|варіант|номер|option|variant|number|no|№|#)\s*[.:]?\s*(?=\d)/u, '').trim();
  const m = /^(\d{1,2})(?!\d)\s*[.):,!-]*\s*([\s\S]*)$/u.exec(v);
  if (!m) return null;
  const rest = m[2].trim();
  return !rest || (!/\d/.test(rest) && agreesTo(rest)) ? Number(m[1]) : null;
}
