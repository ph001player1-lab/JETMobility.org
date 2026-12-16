/**
 * Сообщения портала в рабочую группу — тем же шаблоном и теми же английскими словами, что пишут люди:
 * блоки через пустую строку, «Model #plate», деньги «4,000 thb in cash», топливо в процентах, пробег без «km».
 * Метка портала — последней строкой после пустой: «[portal #id · договор · кто]». По ней Наблюдатель, разбор
 * денег, Аналитик, Инспектор и Диспетчер узнают сообщение портала и не считают его второй раз.
 *
 * Модуль без зависимостей от базы: только текст. Кто что пишет — operations.js, documents.js, staffPortal.js.
 */
import { rentalDays } from './format.js';

const nf = (n, digits = 2) => new Intl.NumberFormat('en-US', { maximumFractionDigits: digits }).format(n);
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** «4,000 thb», «300 usd» — как пишут в группе */
export const amountText = (amount, cur = 'THB') => `${nf(Number(amount) || 0)} ${String(cur || 'THB').toLowerCase()}`;
export const PAY_HOW = { cash: 'in cash', transfer: 'by transfer', card: 'by card' };
const payHow = (m) => (PAY_HOW[m] ? ` ${PAY_HOW[m]}` : '');

/** «13.12.26» */
export const ddmmyy = (iso) => {
  const s = String(iso || '');
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(2, 4)}` : '';
};

/** Топливо из формы (восьмые, 0–8) — процентами, как в отчётах: 6/8 → 75% */
export function fuelPercent(fuel) {
  const s = String(fuel ?? '').trim();
  return /^[0-8]$/.test(s) ? `${Math.round((Number(s) / 8) * 100)}%` : '';
}

/** Пробег числом с запятыми, без «km»: 45210 → «45,210» */
export function mileageText(km) {
  const n = Number(String(km ?? '').replace(/\D/g, ''));
  return n > 0 ? nf(n, 0) : '';
}

/** «Honda CR-V #7323» — модель, потом номер */
export const vehicleTitle = (name, plate) => `${clip(name, 80)} #${String(plate || '').trim()}`.trim();

export const daysWord = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;

/** Место, топливо, пробег */
export const handoverBlock = ({ location = '', fuel, mileage } = {}) => [
  location ? `Location: ${clip(location, 120)}` : null,
  fuelPercent(fuel) ? `Fuel: ${fuelPercent(fuel)}` : null,
  mileageText(mileage) ? `Mileage: ${mileageText(mileage)}` : null
];

/** Даты аренды: «From / To / N days» (сутки — как в договоре: оба дня включительно) */
export function datesBlock(from, to) {
  const f = String(from || '').slice(0, 10);
  const t = String(to || '').slice(0, 10);
  const days = /^\d{4}-\d{2}-\d{2}$/.test(f) && /^\d{4}-\d{2}-\d{2}$/.test(t) && t >= f ? rentalDays(f, t) : null;
  return [f ? `From: ${ddmmyy(f)}` : null, t ? `To: ${ddmmyy(t)}` : null, days ? daysWord(days) : null];
}

/** «Contact» с телефоном и именем — как в отчётах (CRM свяжет событие с клиентом) */
export const contactBlock = (name, phone) => (name || phone ? ['Contact', clip(phone, 40) || null, clip(name, 100) || null] : []);

/** Метка портала: «[portal #49 · A-0214 · Test Manager]» */
export const portalMark = (id, who, ref = null) => `[portal #${id}${ref ? ` · ${clip(ref, 40)}` : ''} · ${clip(who, 60) || 'portal'}]`;

/** Блоки через пустую строку; пустые строки и блоки — пропускаются; метка — последней */
export function compose(blocks, mark = null) {
  const body = blocks.map((lines) => (lines || []).filter((l) => l !== null && l !== undefined && String(l).trim() !== '').join('\n'))
    .filter(Boolean).join('\n\n');
  return mark ? `${body}\n\n${mark}` : body;
}

/** «Received: 500 thb in cash (delivery)» */
export const receivedLine = (x) => `Received: ${amountText(x.amount, x.cur)}${payHow(x.method)}${x.what ? ` (${clip(x.what, 120)})` : ''}`;

/** Удержания из залога: одно — строкой, несколько — итог и строки ниже */
export function keptLines(list = []) {
  const one = (x) => `${amountText(x.thb, 'THB')}${x.what ? ` (${clip(x.what, 120)})` : ''}`;
  if (!list.length) return [];
  if (list.length === 1) return [`Kept from deposit: ${one(list[0])}`];
  return [`Kept from deposit: ${amountText(list.reduce((s, x) => s + (Number(x.thb) || 0), 0), 'THB')}`, ...list.map((x) => `• ${one(x)}`)];
}

/**
 * Возврат: Accepted.
 * r: { title, location, fuel, mileage, received: [{ amount, cur, method, what }], kept: [{ thb, what }],
 *      returned: { amount, cur, method } | null, damages: [{ text, thb }], missing: [строки], courier, contact, note, mark }
 */
export function returnReport(r) {
  const damages = r.damages || [];
  return compose([
    ['Accepted', r.title],
    handoverBlock(r),
    [
      ...(r.received || []).map(receivedLine),
      ...keptLines(r.kept),
      r.returned ? `Returned: ${amountText(r.returned.amount, r.returned.cur)}${payHow(r.returned.method)} (deposit)` : null
    ],
    [
      damages.length ? `New damage: ${damages.map((d) => `${clip(d.text, 120)}${d.thb ? ` — ${amountText(d.thb, 'THB')}` : ''}`).join('; ')}` : null,
      r.missing?.length ? `Not returned: ${r.missing.map((x) => clip(x, 60)).join(', ')}` : null
    ],
    [r.courier ? `Picked up by: ${clip(r.courier, 60)}` : null],
    [r.note ? clip(r.note, 300) : null],
    contactBlock(r.contact?.name, r.contact?.phone)
  ], r.mark);
}

/**
 * Выдача (Rented) или бронь договором (Booking).
 * r: { head, title, location, fuel, mileage, from, to, issuedLater, price: [строки], money: [строки], helmets, courier, note, contact, mark }
 */
export function issueReport(r) {
  return compose([
    [r.head || 'Rented', r.title],
    handoverBlock(r),
    [...datesBlock(r.from, r.to), r.issuedLater ? `Issued: ${r.issuedLater} (entered later)` : null],
    r.price || [],
    r.money || [],
    [r.helmets ? `${r.helmets === 1 ? 'Helmet' : 'Helmets'}: ${r.helmets}.` : null, r.courier ? `Delivered by: ${clip(r.courier, 60)}` : null],
    [r.note ? clip(r.note, 300) : null],
    contactBlock(r.contact?.name, r.contact?.phone)
  ], r.mark);
}

/**
 * Продление: «Extension of the rental», с какого по какое, сколько дней, сумма, получили или взять.
 * r: { title, from (старый конец), to (новый), days, extra, paid, method, contact, mark }
 */
export function extensionReport(r) {
  const paid = Number(r.paid) || 0;
  const extra = Number(r.extra) || 0;
  return compose([
    ['Extension of the rental', r.title],
    [r.from ? `From: ${ddmmyy(r.from)}` : null, r.to ? `To: ${ddmmyy(r.to)}` : null, r.days > 0 ? daysWord(r.days) : null],
    [
      extra ? `Extension: ${amountText(extra, 'THB')}` : null,
      paid > 0 ? receivedLine({ amount: paid, cur: 'THB', method: r.method }) : null,
      paid > 0 && extra > paid ? `To collect: ${amountText(extra - paid, 'THB')}` : null,
      !paid && extra ? `To collect: ${amountText(extra, 'THB')}` : null
    ],
    contactBlock(r.contact?.name, r.contact?.phone)
  ], r.mark);
}

/** Замена: «Changed the bikes / the cars», From — To, топливо и пробег обеих, причина */
export function swapReport(r) {
  const what = r.kind === 'bike' ? 'the bikes' : r.kind === 'car' ? 'the cars' : 'the vehicles';
  const side = (label, s) => (fuelPercent(s.fuel) || mileageText(s.mileage) ? [label, ...handoverBlock({ fuel: s.fuel, mileage: s.mileage })] : []);
  return compose([
    [`Changed ${what}`, `From: ${r.from.title}`, `To: ${r.to.title}`],
    side(r.from.title, r.from),
    side(r.to.title, r.to),
    [r.reason ? `Reason: ${clip(r.reason, 200)}` : null, r.courier ? `Courier: ${clip(r.courier, 60)}` : null],
    contactBlock(r.contact?.name, r.contact?.phone)
  ], r.mark);
}

/** В ремонт: «Service», до какого дня, что с техникой */
export const serviceReport = (r) => compose([['Service', r.title], [r.until ? `Until: ${ddmmyy(r.until)}` : null, r.mileage ? `Mileage: ${mileageText(r.mileage)}` : null], [r.note ? clip(r.note, 300) : null]], r.mark);

/** Из ремонта: «Ready for rent» — не «Accepted», чтобы никто не подумал, что вернул клиент */
export const readyReport = (r) => compose([['Ready for rent', r.title], [r.mileage ? `Mileage: ${mileageText(r.mileage)}` : null], [r.note ? clip(r.note, 300) : null]], r.mark);

/** Статус словами: «free (office)», «rented to John until 09.12.26», «booked 20.12.26 – 25.12.26», «in service until 15.12.26» */
export function statusWords(s) {
  if (!s || !s.kind) return '';
  const who = s.client ? ` to ${clip(s.client, 60)}` : '';
  if (s.kind === 'rent') return `rented${who}${s.to ? ` until ${ddmmyy(s.to)}` : ''}`;
  if (s.kind === 'reserve') return `booked${s.client ? ` for ${clip(s.client, 60)}` : ''}${s.from ? ` ${ddmmyy(s.from)}` : ''}${s.to ? ` – ${ddmmyy(s.to)}` : ''}`;
  if (s.kind === 'service') return `in service${s.to ? ` until ${ddmmyy(s.to)}` : ''}`;
  if (s.kind === 'free') return `free${s.place ? ` (${clip(s.place, 60)})` : ''}`;
  return clip(s.kind, 30);
}

/**
 * Исправление статуса (не выдача и не возврат): «Status update» — сейчас, было, причина.
 * Чтобы никто не подумал, что машину только что вернули или выдали.
 */
export const statusUpdateReport = (r) => compose([
  ['Status update', r.title],
  [r.now ? `Now: ${r.now}` : null, r.was ? `Was: ${r.was}` : null, r.reason ? `Reason: ${clip(r.reason, 200)}` : null],
  contactBlock(r.contact?.name, r.contact?.phone)
], r.mark);
