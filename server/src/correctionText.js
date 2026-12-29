/**
 * «Correction / Honda CRV #7323» — поправка номера к прошлому отчёту (решение владельца 27.12). Только текст, без базы.
 *
 * Слово поправки узнаём с опечатками, по-русски и по-английски: «Corection», «correct plate», «sorry, wrong number»,
 * «исправление», «опечатка», «не тот номер». Номер с «не», «not», «instead of», «вместо» и слева от стрелки — прежний.
 */
import { typoDistance, coloursIn } from './vehicleNames.js';
import { twinText } from './plateTwins.js';

const EN = ['correction', 'corrections', 'corrected', 'correcting', 'mistype', 'typo', 'incorrect'];
// Сами по себе они бывают и не про отчёт («something wrong with #5951», «correct, #5951 is back»): верим, когда больше в сообщении ничего нет
const WEAK = ['correct', 'wrong', 'mistake', 'mistaken', 'ошибка', 'ошибся', 'ошиблась', 'ошибочка', 'неверный', 'неверно', 'неправильный', 'неправильно', 'перепутал', 'перепутала', 'уточнение'];
const RU = ['исправление', 'исправления', 'исправил', 'исправила', 'исправляю', 'исправить', 'исправлено', 'исправьте', 'поправка', 'поправил', 'поправила', 'поправить', 'правка',
  'коррекция', 'корректировка', 'ошибочный', 'опечатка', 'опечатался', 'опечаталась'];
// Похожи на слова поправки, но о другом
const OTHER = /^(coll|conn|dire|отпр|запр|попр[оы]с)/;
const TH = /แก้ไข|แก้เลข|แก้ทะเบียน|พิมพ์ผิด|ทะเบียนผิด|เลขผิด/;
// «Не тот номер», «not the right plate»
const PHRASE = /не\s+т(?:от|а)\s+(?:гос)?(?:номер|машин|байк)|\bnot\s+(?:the\s+)?(?:right|correct)\b/iu;

/** Одна ошибка в слове от 5 букв, две — от 9. Коротким («typo») опечатки не прощаем: это уже другие слова */
const like = (w, k) => w === k || (Math.min(w.length, k.length) >= 5 && typoDistance(w, k) <= (Math.max(w.length, k.length) >= 9 ? 2 : 1));
const oneOf = (list) => (w) => !OTHER.test(w) && list.some((k) => like(w, k));
const isWeak = oneOf(WEAK);
const isStrong = (w) => !WEAK.includes(w) && oneOf([...EN, ...RU])(w);

// Слова вокруг номера: сами по себе ничего не меняют
const FILLER = new Set(['sorry', 'sory', 'pls', 'please', 'plate', 'plates', 'number', 'numbers', 'no', 'nr', 'num', 'licence', 'license', 'the', 'a', 'is', 'it', 'its', 'was', 'be', 'should',
  'not', 'instead', 'of', 'to', 'from', 'for', 'this', 'that', 'and', 'but', 'my', 'report', 'above', 'here', 'right', 'one', 'must', 'change', 'changed', 'new', 'old', 'in', 'on', 's', 'guys', 'thb',
  'vehicle', 'bike', 'scooter', 'car', 'motorbike', 'motorcycle', 'номер', 'номера', 'номером', 'госномер', 'госномера', 'гос', 'рамка', 'это', 'не', 'а', 'на', 'был', 'была', 'было', 'в', 'вместо',
  'должен', 'должно', 'быть', 'верный', 'верно', 'правильный', 'правильно', 'тот', 'та', 'отчет', 'отчёте', 'отчете', 'отчёт', 'сорри', 'извините', 'прошу', 'прощения', 'пожалуйста', 'и', 'к', 'с',
  'машина', 'машины', 'байк', 'скутер', 'мотоцикл', 'авто', 'плиз', 'замени', 'заменить', 'поменять']);

const NUM = '#?\\s?(\\d{2,5})(?![\\d/:]|[.,]\\d)';
const WAS = [
  new RegExp(`(?:\\bnot|\\binstead\\s+of|\\bwas|(?<!\\p{L})не|(?<!\\p{L})вместо|(?<!\\p{L})был[ао]?)\\s+(?:the\\s+|a\\s+)?(?:plate\\s+|number\\s+|номер\\s+)*${NUM}`, 'giu'),
  // «7232 → 7323», «7232 to 7323», «с 7232 на 7323»
  new RegExp(`${NUM}\\s*(?:→|->|=>|—>|>|\\bto\\b|(?<!\\p{L})на(?!\\p{L}))\\s*#?\\s?\\d{2,5}`, 'giu')
];
// «Wrong plate #7232», «неверный номер #7323» — который из двух, верный или ошибочный, видно только по отчёту
const WRONG = new RegExp(`(?:\\bwrong|\\bincorrect|\\bmistake|\\bnot\\s+(?:the\\s+)?(?:right|correct)|(?<!\\p{L})(?:неверн|неправильн|ошибочн|ошибк)\\p{L}*|(?<!\\p{L})не\\s+тот)\\s+(?:the\\s+|in\\s+|в\\s+)*(?:plate\\s+|number\\s+|(?:гос)?номер\\p{L}*\\s+)*${NUM}`, 'giu');

const phoneless = (text) => String(text || '').replace(/\+?\d[\d\s()-]{7,}\d/g, ' ');
const wordsOf = (s) => String(s || '').toLowerCase().match(/\p{L}+/gu) || [];

/** Слово поправки в начале сообщения: 'sure' — точно она, 'maybe' — «wrong», «ошибка», null — нет. Дальше первой строки — обычный текст */
export function saysCorrection(text) {
  const first = String(text || '').split('\n').map((l) => l.trim()).filter((l) => /[\p{L}\p{N}]/u.test(l))[0] || '';
  const words = wordsOf(first).slice(0, 8);
  if (TH.test(first) || PHRASE.test(first) || words.some(isStrong)) return 'sure';
  return words.some(isWeak) ? 'maybe' : null;
}

/**
 * Номера в поправке: { said — все по порядку, was — названные прежними, wrong — «неверный номер #…», тоже в was }. known — номера парка (номером считаем число
 * с «#» или число, которое есть в парке: «350» в «ADV350» — не номер)
 */
export function platesIn(text, isKnown) {
  const body = twinText(phoneless(text));
  const said = [];
  for (const m of body.matchAll(/(#\s?)?(?<![\d.,/:\p{L}])(\d{2,5})(?![\d/:]|[.,]\d|\s*(?:thb|baht|usdt?|rub|eur|days?|km|cc|дн|бат|км|฿|\$|€|₽|%))/giu)) {
    if ((m[1] || (m[2].length >= 3 && isKnown(m[2]))) && !said.includes(m[2])) said.push(m[2]);
  }
  const named = (list) => new Set(list.flatMap((re) => [...body.matchAll(re)].map((m) => m[1])).filter((x) => said.includes(x)));
  const wrong = named([WRONG]);
  return { said, was: new Set([...named(WAS), ...wrong]), wrong };
}

/**
 * Что в сообщении есть, кроме слова поправки, номеров и машины: true — ничего. Даты, суммы, другой текст — false:
 * остальное прочитает ИИ. isCarWord(слово) — часть названия машины
 */
export function onlyPlate(text, plates, isCarWord) {
  const body = twinText(phoneless(text)).replace(new RegExp(`#?\\s?(?<!\\d)(?:${plates.join('|') || '-'})(?!\\d)`, 'g'), ' ');
  if (/\d{1,2}\s*[./]\s*\d{1,2}|\d[.,]\d{3}|[฿$€₽%]|@/.test(body) || body.length > 160) return false;
  return (body.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []).every((w) => FILLER.has(w) || isStrong(w) || isWeak(w) || TH.test(w) || coloursIn(w).length > 0 || isCarWord(w));
}
