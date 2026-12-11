/*
 * Бронь из «＋ Операция»: что к ней ещё (цена за сутки, залог, доставка, как заплатит клиент,
 * шлемы или детское кресло, адрес и время доставки) и отчёт в рабочую группу в формате компании:
 *
 *   Booking & delivery
 *   Honda Rebel300 #4407
 *
 *   From: 12.12.26
 *   To: 20.12.26
 *   9 days
 *
 *   770 thb per day
 *   Rent: 6,930 thb
 *   Deposit: 200 usd
 *   Delivery: 500 thb
 *
 *   Total: 7,430 thb + 200 usd
 *   (customer will pay in cash)
 *
 *   No booking payments received.
 *
 *   Helmet: 1.
 *
 *   Contact
 *   +7…
 *
 * Хранится в форме операции брони; отсюда — в отчёт, карточку брони, заявку и договор при выдаче.
 */
import { rentalDays } from './format.js';

// Залог — в батах, долларах, рублях или евро (в другой валюте его не складываем с батами)
export const DEPOSIT_CURRENCIES = ['THB', 'USD', 'USDT', 'RUB', 'EUR'];
/** Залог в батах (или валюта не указана — старые записи): его можно складывать с арендой */
export const isThbDeposit = (x) => !x?.depositCur || x.depositCur === 'THB';
/** «500 USD», «15,000 THB» — сумма залога с валютой */
export const depositText = (amount, cur) => `${new Intl.NumberFormat('en-US').format(Number(amount) || 0)} ${DEPOSIT_CURRENCIES.includes(cur) ? cur : 'THB'}`;
// Как заплатит клиент при выдаче (не путать со способом предоплаты: там только касса — наличные, перевод, карта)
export const CLIENT_PAY = ['cash', 'transfer', 'usdt', 'card'];
// Как клиент получит технику: привезём (доставка) или заберёт сам в офисе
export const HANDOVER = ['delivery', 'pickup'];
const CLIENT_PAY_EN = { cash: 'in cash', transfer: 'by transfer', usdt: 'in USDT', card: 'by card' };
const PAY_EN = { cash: 'cash', transfer: 'transfer', card: 'card' };

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const amount = (v, max) => {
  const n = Math.round(Number(String(v ?? '').replace(/[^\d.]/g, '')) || 0);
  return Math.max(0, Math.min(max, n));
};
/** «9:5», «09.30», «14 00», «14» → «09:05», «09:30», «14:00», «14:00»; иначе пусто */
export function cleanTime(v) {
  const s = String(v ?? '');
  const m = /^\s*(\d{1,2})\s*[:.\sh]\s*(\d{1,2})\s*$/i.exec(s) || /^\s*(\d{1,2})\s*$/.exec(s);
  if (!m) return '';
  const h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (h > 23 || min > 59) return '';
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/**
 * Из формы брони: { handover, perDay, deposit, depositCur, deliveryFee, clientPay, helmets, childSeat, address, time }.
 * «Заберёт в офисе» — без адреса и цены доставки. Пустое не пишем; ничего нет — null
 */
export function bookingExtras(form = {}) {
  const handover = HANDOVER.includes(form.handover) ? form.handover : '';
  const pickup = handover === 'pickup';
  const x = {
    handover,
    perDay: amount(form.perDay, 1e6),
    deposit: amount(form.deposit, 1e7),
    deliveryFee: pickup ? 0 : amount(form.deliveryFee, 1e5),
    // Забор техники у клиента в конце аренды — отдельной строкой: время и цена (по времени, можно поменять)
    returnPickup: form.returnPickup === 'yes' ? 'yes' : '',
    returnFee: form.returnPickup === 'yes' ? amount(form.returnFee, 1e5) : 0,
    returnTime: form.returnPickup === 'yes' ? cleanTime(form.returnTime) : '',
    clientPay: CLIENT_PAY.includes(form.clientPay) ? form.clientPay : '',
    helmets: amount(form.helmets, 4),
    childSeat: amount(form.childSeat, 3),
    address: pickup ? '' : clean(form.deliveryAddress, 300),
    time: cleanTime(form.deliveryTime)
  };
  const out = {};
  for (const [k, v] of Object.entries(x)) if (v) out[k] = v;
  if (out.deposit) out.depositCur = DEPOSIT_CURRENCIES.includes(form.depositCur) ? form.depositCur : 'THB';
  return Object.keys(out).length ? out : null;
}

/** Бронь с доставкой: так выбрано, а в старых бронях (без выбора) — есть адрес или цена доставки */
export const isDelivery = (x) => Boolean(x && (x.handover ? x.handover === 'delivery' : x.address || x.deliveryFee));

const num = (n) => new Intl.NumberFormat('en-US').format(n);
const thb = (n) => `${num(n)} thb`;
const ddmmyy = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(2, 4)}` : '—');

const PREPAY_REASON_EN = { regular: 'regular customer', haggle: 'negotiated', friend: 'friend', short: 'short rental', other: 'other' };

/**
 * Отчёт о брони в группу (без метки портала — её добавит отправка).
 * b: { head?, vehicle, plate, from, to, form, prepaid, prepaidMethod, clientName, clientPhone, manager, agent?, prepay? }
 */
export function bookingReport(b) {
  const x = bookingExtras(b.form) || {};
  const rent = amount(b.form?.total, 1e8);
  const days = b.from && b.to ? rentalDays(b.from, b.to) : null;
  const delivery = isDelivery(x);
  // Залог в другой валюте — отдельно от батов: «Total: 21,000 thb + 500 usd»
  const foreign = x.deposit && !isThbDeposit(x) ? `${num(x.deposit)} ${x.depositCur.toLowerCase()}` : null;
  const sumThb = rent + (x.deliveryFee || 0) + (x.returnFee || 0) + (x.deposit && !foreign ? x.deposit : 0);
  const prepaid = Math.max(0, Math.round(Number(b.prepaid) || 0));
  const blocks = [];
  blocks.push([b.head || (delivery ? 'Booking & delivery' : 'Booking'), `${b.vehicle || ''} #${b.plate}`.trim()]);
  blocks.push([`From: ${ddmmyy(b.from)}`, `To: ${ddmmyy(b.to)}`, days ? `${days} ${days === 1 ? 'day' : 'days'}` : null]);
  blocks.push([
    x.perDay ? `${thb(x.perDay)} per day` : null,
    rent ? `Rent: ${thb(rent)}` : null,
    x.deposit ? `Deposit: ${foreign || thb(x.deposit)}` : null,
    x.deliveryFee ? `Delivery: ${thb(x.deliveryFee)}` : null,
    x.returnFee ? `Pick-up at return: ${thb(x.returnFee)}` : null
  ]);
  if (sumThb || foreign) {
    blocks.push([
      `Total: ${[sumThb ? thb(sumThb) : null, foreign].filter(Boolean).join(' + ')}`,
      x.clientPay ? `(customer will pay ${CLIENT_PAY_EN[x.clientPay]})` : null
    ]);
  } else if (x.clientPay) blocks.push([`(customer will pay ${CLIENT_PAY_EN[x.clientPay]})`]);
  // Предоплата по правилам компании: невозвратная; меньше правил — с причиной
  const pp = b.prepay || null;
  const why = pp?.reason ? `${PREPAY_REASON_EN[pp.reason] || pp.reason}${pp.comment ? ` (${clean(pp.comment, 120)})` : ''}` : '';
  blocks.push(prepaid
    ? [`Booking payment received: ${thb(prepaid)}${PAY_EN[b.prepaidMethod] ? ` (${PAY_EN[b.prepaidMethod]})` : ''}.${pp?.required || pp?.reason ? ' Non-refundable.' : ''}`,
      pp?.below && pp.standard ? `By the rules: ${thb(pp.standard)} — less because: ${why}` : null,
      rent || x.deliveryFee || x.returnFee ? `Left to pay: ${[thb(Math.max(0, sumThb - prepaid)), foreign].filter(Boolean).join(' + ')}` : null]
    : [pp?.below && why ? `No booking payment — ${why}.` : 'No booking payments received.',
      pp?.below && pp.standard ? `By the rules: ${thb(pp.standard)}` : null]);
  blocks.push([
    x.helmets ? `Helmet: ${x.helmets}.` : null,
    x.childSeat ? `Child seat: ${x.childSeat}.` : null,
    x.address ? `Address: ${x.address}` : null,
    x.handover === 'pickup' ? `Pickup at the office${x.time ? `: ${x.time}` : ''}` : x.time ? `${delivery ? 'Delivery time' : 'Time'}: ${x.time}` : null,
    x.returnPickup ? `We pick up the vehicle: ${ddmmyy(b.to)}${x.returnTime ? ` ${x.returnTime}` : ''}` : null
  ]);
  const note = clean(b.form?.note, 200);
  if (note) blocks.push([note]);
  blocks.push(['Contact', clean(b.clientPhone, 40) || null, clean(b.clientName, 100) || null]);
  // Бронь агента вне офиса — так и пишем, как агенты подписываются в группе
  blocks.push([`${b.agent ? 'Agent' : 'Manager'}: ${b.manager || '—'} (portal)`]);
  return blocks.map((lines) => lines.filter(Boolean).join('\n')).filter(Boolean).join('\n\n');
}

/** Что поменялось (для истории правок операции): «залог 0 → 200 USD» и т. п. */
export function extrasDiff(a, b) {
  const was = a || {};
  const now = b || {};
  const out = [];
  const same = (k) => String(was[k] || '') === String(now[k] || '');
  const how = { delivery: 'доставка', pickup: 'в офисе' };
  if (!same('handover')) out.push(`получение: ${how[was.handover] || '—'} → ${how[now.handover] || '—'}`);
  if (!same('perDay')) out.push(`за сутки ${was.perDay || 0} → ${now.perDay || 0}`);
  if (!same('deposit') || !same('depositCur')) out.push(`залог ${was.deposit || 0} ${was.depositCur || ''} → ${now.deposit || 0} ${now.depositCur || ''}`.replace(/\s+/g, ' ').trim());
  if (!same('deliveryFee')) out.push(`доставка ${was.deliveryFee || 0} → ${now.deliveryFee || 0} ฿`);
  if (!same('returnPickup') || !same('returnFee') || !same('returnTime')) out.push(`забор техники: ${now.returnPickup ? `${now.returnTime || '—'}, ${now.returnFee || 0} ฿` : 'нет'}`);
  if (!same('clientPay')) out.push(`клиент платит: ${now.clientPay || '—'}`);
  if (!same('helmets')) out.push(`шлемы ${was.helmets || 0} → ${now.helmets || 0}`);
  if (!same('childSeat')) out.push(`детское кресло ${was.childSeat || 0} → ${now.childSeat || 0}`);
  if (!same('address')) out.push('адрес доставки');
  if (!same('time')) out.push(`время ${was.time || '—'} → ${now.time || '—'}`);
  return out;
}
