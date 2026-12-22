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
import { TIER_LABELS } from './pricing.js';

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
// Шлем — цена за шлем на всю аренду: 500, 800, своя или бесплатно (с причиной)
export const HELMET_MODES = ['500', '800', 'own', 'free'];
export const HELMET_FREE = ['regular', 'long', 'gift', 'other'];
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
  // Цена шлема: за шлем на всю аренду; «бесплатно» — с причиной. Нет выбора (старые брони) — цена неизвестна
  if (x.helmets) {
    const mode = HELMET_MODES.includes(form.helmetMode) ? form.helmetMode : '';
    if (mode === 'free') {
      x.helmetFree = HELMET_FREE.includes(form.helmetFreeReason) ? form.helmetFreeReason : 'other';
      x.helmetFreeNote = clean(form.helmetFreeNote, 120);
    } else if (mode) x.helmetFee = mode === 'own' ? amount(form.helmetPrice, 1e5) : Number(mode);
  }
  const out = {};
  for (const [k, v] of Object.entries(x)) if (v) out[k] = v;
  if (out.deposit) out.depositCur = DEPOSIT_CURRENCIES.includes(form.depositCur) ? form.depositCur : 'THB';
  return Object.keys(out).length ? out : null;
}

/** Шлемы брони в батах: { n, per, thb, free, note }; цена не указана (старые брони) — per: null */
/** Шлемы брони — строкой доп. услуг договора (цена за шлем на всю аренду; «Бесплатно» — 0 ฿); цены нет — null */
export function helmetExtra(x) {
  if (!x?.helmets) return null;
  if (x.helmetFree) return { key: 'helmet', thb: 0, qty: x.helmets };
  if (!x.helmetFee) return null;
  return { key: x.helmetFee === 500 ? 'helmet500' : x.helmetFee === 800 ? 'helmet800' : 'helmet', thb: x.helmetFee, qty: x.helmets };
}

export function helmetsOf(x) {
  if (!x?.helmets) return null;
  if (x.helmetFree) return { n: x.helmets, per: 0, thb: 0, free: x.helmetFree, note: x.helmetFreeNote || '' };
  if (x.helmetFee) return { n: x.helmets, per: x.helmetFee, thb: x.helmets * x.helmetFee, free: null, note: '' };
  return { n: x.helmets, per: null, thb: 0, free: null, note: '' };
}

/**
 * «🧮 Расчёт» брони — в форме, карточке брони и отчёте группы:
 * аренда по сезонам (как в калькуляторе), допы, итого, предоплата, залог и сколько взять при доставке (выдаче).
 * quote — quoteDetail по «Прайсу» (или null); colors — Map(id сезона → цвет); prepaid — уже получено (касса).
 */
export function bookingCalc({ form = {}, from = null, to = null, quote = null, colors = null, prepaid = 0, prepaidMethod = null, at = null } = {}) {
  const x = bookingExtras(form) || {};
  const days = from && to ? rentalDays(from, to) : quote?.days || null;
  const rent = amount(form.total, 1e8);
  const parts = (quote?.parts || []).map((p) => ({ season: p.season, seasonId: p.seasonId ?? null, color: p.color || colors?.get(String(p.seasonId)) || null,
    from: p.from, to: p.to, days: p.days, price: p.price, sum: p.sum }));
  const extras = [];
  if (isDelivery(x)) extras.push({ key: 'delivery', thb: x.deliveryFee || 0, time: x.time || '' });
  if (x.returnPickup) extras.push({ key: 'pickup', thb: x.returnFee || 0, time: x.returnTime || '' });
  const h = helmetsOf(x);
  if (h) extras.push({ key: 'helmets', ...h });
  const extrasThb = extras.reduce((a, e) => a + (e.thb || 0), 0);
  const total = rent + extrasThb;
  const paid = Math.max(0, Math.round(Number(prepaid) || 0));
  const thbDeposit = x.deposit && isThbDeposit(x) ? x.deposit : 0;
  const collect = Math.max(0, total + thbDeposit - paid);
  return {
    at: at || null, days, tier: quote ? quote.tier : null, tierLabel: quote ? TIER_LABELS[quote.tier] || null : null,
    parts, list: quote?.total ?? null, rent, discount: quote?.total && rent < quote.total ? quote.total - rent : 0,
    extras, extrasThb, total, prepaid: paid, prepaidMethod: paid ? prepaidMethod || null : null, onsite: paid === 0,
    deposit: x.deposit || 0, depositCur: x.deposit ? x.depositCur : null,
    // При доставке (или выдаче в офисе) взять: остаток аренды с допами + залог в батах; залог в валюте — отдельно
    collect, collectDeposit: Math.min(thbDeposit, collect), collectForeign: x.deposit && !isThbDeposit(x) ? { amount: x.deposit, cur: x.depositCur } : null,
    handover: isDelivery(x) ? 'delivery' : x.handover || ''
  };
}

/** Бронь с доставкой: так выбрано, а в старых бронях (без выбора) — есть адрес или цена доставки */
export const isDelivery = (x) => Boolean(x && (x.handover ? x.handover === 'delivery' : x.address || x.deliveryFee));

const num = (n) => new Intl.NumberFormat('en-US').format(n);
const thb = (n) => `${num(n)} thb`;
const ddmmyy = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(2, 4)}` : '—');

const PREPAY_REASON_EN = { regular: 'regular customer', haggle: 'negotiated', friend: 'friend', short: 'short rental', onsite: 'pays on receipt', other: 'other' };
const HELMET_FREE_EN = { regular: 'regular customer', long: 'long rental', gift: 'gift / promo', other: 'other' };
// Сезоны «Прайса» в отчёте группы — по-английски (свои названия — как есть)
const SEASON_EN = { 'пик': 'Peak', 'высокий': 'High', 'средний': 'Mid', 'низкий': 'Low' };
const seasonEn = (name) => SEASON_EN[String(name || '').trim().toLowerCase()] || String(name || '').trim() || '—';
/** «Helmets: 2 × 500 = 1,000 thb» / «Helmet: 1 — free (regular customer)» / «Helmets: 2 (price not set)» */
function helmetLine(h) {
  if (!h) return null;
  const head = `${h.n === 1 ? 'Helmet' : 'Helmets'}: ${h.n}`;
  if (h.free) return `${head} — free (${HELMET_FREE_EN[h.free] || h.free}${h.note ? `: ${clean(h.note, 80)}` : ''})`;
  if (h.per) return `${head} × ${num(h.per)} = ${thb(h.thb)}`;
  return `${head} (price not set)`;
}

/**
 * Отчёт о брони в группу (без метки портала — её добавит отправка).
 * b: { head?, vehicle, plate, from, to, form, prepaid, prepaidMethod, clientName, clientPhone, manager, agent?, prepay? }
 */
export function bookingReport(b) {
  const x = bookingExtras(b.form) || {};
  const prepaid = Math.max(0, Math.round(Number(b.prepaid) || 0));
  // Расчёт брони (сохранённый при брони; без него — из формы, без сезонов)
  const c = b.calc || bookingCalc({ form: b.form, from: b.from, to: b.to, prepaid, prepaidMethod: b.prepaidMethod });
  const rent = c.rent;
  const days = b.from && b.to ? rentalDays(b.from, b.to) : null;
  const delivery = isDelivery(x);
  // Залог в другой валюте — отдельно от батов: «Total: 21,000 thb + 500 usd»
  const foreign = x.deposit && !isThbDeposit(x) ? `${num(x.deposit)} ${x.depositCur.toLowerCase()}` : null;
  const sumThb = c.total + (x.deposit && !foreign ? x.deposit : 0);
  const blocks = [];
  // Комбо: куски на 2–3 машинах — каждая со своими днями и ценой, замены бесплатные (привозим и забираем сами)
  const combo = Array.isArray(b.combo) && b.combo.length >= 2 ? b.combo : null;
  blocks.push([b.head || `${delivery ? 'Booking & delivery' : 'Booking'}${combo ? ' (combo)' : ''}`, combo ? null : `${b.vehicle || ''} #${b.plate}`.trim()]);
  blocks.push([`From: ${ddmmyy(b.from)}`, `To: ${ddmmyy(b.to)}`, days ? `${days} ${days === 1 ? 'day' : 'days'}` : null]);
  if (combo) {
    blocks.push(combo.map((s, i) => `${i + 1}) ${ddmmyy(s.from)}–${ddmmyy(s.to)} · ${s.model || ''} #${s.plate}${s.total ? ` · ${s.days}×${num(s.perDay)} = ${thb(s.total)}` : ''}`)
      .concat([`Swaps: ${combo.length - 1}, free — we bring and take the vehicle ourselves`]));
  }
  // Аренда по сезонам, как в калькуляторе: «Rent 29 days: 7×417 (Mid) + 22×680 (Peak) = 17,879 thb»
  const bySeason = !combo && c.parts?.length && c.list ? `Rent ${c.days || days} ${(c.days || days) === 1 ? 'day' : 'days'}: ${c.parts.map((p) => `${p.days}×${num(p.price)} (${seasonEn(p.season)})`).join(' + ')} = ${thb(c.list)}` : null;
  blocks.push([
    bySeason,
    bySeason && rent !== c.list ? `Agreed rent: ${thb(rent)}` : null,
    !bySeason && !combo && x.perDay ? `${thb(x.perDay)} per day` : null,
    !bySeason && rent ? `Rent: ${thb(rent)}` : null,
    x.deposit ? `Deposit: ${foreign || thb(x.deposit)}` : null,
    x.deliveryFee ? `Delivery: ${thb(x.deliveryFee)}` : null,
    x.returnFee ? `Pick-up at return: ${thb(x.returnFee)}` : null,
    helmetLine(helmetsOf(x))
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
  // Сколько взять при доставке (выдаче в офисе): остаток с допами + залог в батах; залог в валюте — отдельно
  const where = delivery ? ' on delivery' : x.handover === 'pickup' ? ' at pickup' : '';
  const collect = sumThb || foreign ? `To collect${where}: ${[c.collect ? `${thb(c.collect)}${c.collectDeposit ? ` (incl. deposit ${num(c.collectDeposit)})` : ''}` : null,
    foreign ? `deposit ${foreign}` : null].filter(Boolean).join(' + ') || '0 thb'}` : null;
  blocks.push(prepaid
    ? [`Booking payment received: ${thb(prepaid)}${PAY_EN[b.prepaidMethod] ? ` (${PAY_EN[b.prepaidMethod]})` : ''}.${pp?.required || pp?.reason ? ' Non-refundable.' : ''}`,
      pp?.below && pp.standard ? `By the rules: ${thb(pp.standard)} — less because: ${why}` : null, collect]
    : [pp?.reason === 'onsite' || (!pp?.below && b.form?.prepayReason === 'onsite') ? `No booking payment — customer pays ${delivery ? 'on delivery' : 'on receipt'}.`
      : pp?.below && why ? `No booking payment — ${why}.` : 'No booking payments received.',
      pp?.below && pp.standard ? `By the rules: ${thb(pp.standard)}` : null, collect]);
  blocks.push([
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
