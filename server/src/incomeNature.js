/**
 * ============================================================================
 * «Прочее» в приходе: выручка это или нет
 * ============================================================================
 * Бухгалтер вносит в статью «Прочее» и то, что выручкой не является:
 *   own  — свои деньги: «Cash from Jet mobility accounting», «From Jet mobility account»,
 *          обмен валюты. Деньги переложили со счёта в кассу — компания ничего не заработала;
 *   sale — продажа техники: «Sale CB650(7836) (2/3)». Деньги пришли, но не за аренду;
 *   booking — предоплата брони: «Booking», «จองรถ ADV (4 คัน)». Выручкой станет при выдаче: в отчёте
 *          о выдаче — вся цена аренды, и предоплата, посчитанная раньше, вошла бы в неё второй раз.
 * Узнаём по её пометке — записи не меняем. Одно правило для денег портала (cashMoves.js)
 * и для строк её отчёта (finbot.js, finClose.js), иначе сверка дня не сойдётся.
 * Не узнали — как раньше, доп. услуги. Другие статьи не трогаем.
 * ============================================================================
 */

import { listVehicles } from './fleetStore.js';
import { soldList } from './sold.js';
import { digits } from './util.js';
import { nearest, typos, unmix } from './journal/words.js';

// Деньги клиента — всегда выручка: «cash from customer», «โอนจากบัญชีลูกค้า»
const CLIENT_RE = /client|customer|guest|renter|клиент|арендатор|гост[ья]|ลูกค้า/i;
const COMPANY = '(?:jet\\s*mobility|jet|kokon(?:\\s+car)?|company|office|our|bank)';
const OWN_RE = [
  /\bcash\s+from\b/i,
  new RegExp(`\\bfrom\\s+(?:the\\s+)?${COMPANY}(?:\\s+\\w+)?\\s+acc(?:\\.|ount(?:ing)?s?\\b|\\b)`, 'i'),
  /\bmoney\s+exchange\b|\bexchange\b.*\b(?:usdt?|eur|rub|gbp|aud|cny|dollars?|euros?|currency)\b/i,
  /со\s+сч[её]та\s+(?:компании|фирмы|jet|kokon|банка)|внес(?:ли|ла|[её]н\S*|ено)\s+в\s+касс|обмен\s+(?:валют|денег|доллар|евро|рубл)/i,
  /(?:จาก|ถอนเงินจาก|เบิกเงินจาก)\s*บัญชี|แลกเงิน/
];
const SALE_RE = /\b(?:sale|sold|selling)\b|прода(?:ж|л|н)|ขาย/i;
// Продали не технику, а вещь — это доп. услуга, как раньше; скидка — вообще не продажа
const THING_RE = /helmet|\bbox\b|glove|holder|raincoat|accessor|tyre|\btires?\b|\bparts?\b|discount|promo|шлем|бокс|перчатк|держател|дождевик|аксессуар|шин[аы]|резин|запчаст|скидк|акци|หมวก|กล่อง|อะไหล่|ส่วนลด/i;
const VEHICLE_RE = /\b(?:motor)?bikes?\b|\bmotorcycles?\b|\bscooters?\b|\bcars?\b|\bvehicles?\b|мотоцикл|скутер|байк|машин|автомобил|รถ/i;

// Предоплата брони её словами: «Booking», «Booking received», «จองรถ» (จอง — забронировать)
const BOOKING_RE = /\bbook(?:ing|ed)?\b|\bpre-?pa(?:id|y)|จอง|брон[ьи]|предоплат/i;
// С опечаткой и недописанные: «Booki», «Boking», «Bokin», «Вooking», «Prepiad», «борнь». «Boxing», «boots», «prepare» — нет
const BOOKING_REAL = new Set(['boxing', 'backing', 'boating', 'brook', 'brooks']);
const BOOKING_WORDS = ['prepaid', 'prepay', 'prepayment', 'бронь', 'брони', 'броня', 'бронирование', 'предоплата', 'предоплаты', 'предоплату'];
const bookingWord = (w) => w.length >= 4 && !BOOKING_REAL.has(w) && (w.length >= 5 && w[0] === 'b'
  ? [4, 5, 6, 7].some((n) => typos(w, 'booking'.slice(0, n)) <= (n === 7 && w.length >= 7 ? 1 : n === 4 ? 0 : 1)) : Boolean(nearest(w, BOOKING_WORDS, 1)));

/** Пометка говорит о предоплате брони — с опечатками, по-русски, по-английски и по-тайски */
export const saysBooking = (text) => BOOKING_RE.test(String(text || '')) || (unmix(text).toLowerCase().match(/[a-zа-яё]+/g) || []).some(bookingWord);

/** Госномер проданной техники в пометке: «Sale CB650(7836) (2/3)» → 7836 (из парка или архива) */
export function salePlate(text) {
  const s = String(text || '');
  // «CB650» и «(2/3)» — модель и номер платежа, а не госномер
  const found = [...s.matchAll(/([#(]\s*)?(?<![A-Za-z\d/])(\d{2,6})(?![\d/])/g)].map((m) => ({ n: m[2], marked: Boolean(m[1]) }));
  if (!found.length) return null;
  const sold = new Set(soldList().map((r) => r.plate));
  const fleet = new Set(listVehicles().map((v) => digits(v.plate)));
  const known = found.filter((x) => sold.has(x.n) || fleet.has(x.n));
  const best = known.find((x) => x.marked) || known.find((x) => sold.has(x.n)) || known[0];
  return best ? best.n : null;
}

/** { nature: 'own' | 'sale' | 'booking', plate } или null (обычные доп. услуги). text — пометка, plate — техника записи */
export function incomeNature(text, plate = null) {
  const s = String(text || '');
  if (!s.trim()) return null;
  if (saysBooking(s)) return { nature: 'booking', plate: digits(plate) || null };
  if (CLIENT_RE.test(s)) return null;
  if (SALE_RE.test(s) && !THING_RE.test(s)) {
    const p = digits(plate) || salePlate(s);
    if (p || VEHICLE_RE.test(s)) return { nature: 'sale', plate: p || null };
  }
  // Свои деньги к технике не относятся: с госномером это оплата клиента
  if (!digits(plate) && OWN_RE.some((re) => re.test(s))) return { nature: 'own', plate: null };
  return null;
}

const ITEM_OF = { own: 'handover', sale: 'sale', booking: 'booking' };

/** Статья строки её отчёта: «other» — по пометке: 'handover' (внесено в кассу), 'sale', 'booking' или как было */
export function reportItem(x) {
  if (x?.item !== 'other') return x?.item;
  const n = incomeNature(x.text, x.plate);
  return n ? ITEM_OF[n.nature] : 'other';
}
