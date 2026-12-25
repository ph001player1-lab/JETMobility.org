/**
 * ============================================================================
 * Перенос брони из Автопроката: ИИ Аналитика читает скриншот «Редактора брони»
 * ============================================================================
 * Автопрокат отдаёт порталу только занятость (даты), а клиента, цену, залог и места
 * выдачи — нет. Сотрудник делает скриншот брони в Автопрокате (вкладка «Бронь» или
 * «Оплаты»), ИИ переписывает то, что на нём видно. Чего не видно — пустая строка;
 * «[Не выбрано]» — тоже пусто. Ничего не придумывает (решение владельца 17.12).
 * ============================================================================
 */

import { askStructured, photoContent } from './claude.js';
import { str, obj } from './recognize.js';

const SCREENS = ['booking', 'payments', 'other'];

const SCHEMA = obj({
  screen: { type: 'string', enum: SCREENS },
  clientName: str,
  clientPhone: str,
  clientEmail: str,
  start: str,
  startTime: str,
  end: str,
  endTime: str,
  days: str,
  model: str,
  plate: str,
  tariff: str,
  perDay: str,
  rent: str,
  total: str,
  deposit: str,
  depositCurrency: str,
  extras: { type: 'array', items: obj({ name: str, qty: str, thb: str }) },
  issuePlace: str,
  returnPlace: str,
  prepaid: str,
  payments: { type: 'array', items: obj({ date: str, thb: str, method: str, note: str }) },
  note: str,
  unsure: { type: 'array', items: str }
});

const SYSTEM = `You read a screenshot of a booking in the car and bike rental program «WS.Автопрокат» (Russian interface).
Two screens are possible:
- "booking": the booking editor (Редактор брони) or the editor of a rental that is already running (Редактор аренды / Аренда) — read both the same way: client (Клиент) with name and phone, start (Начало) and end (Окончание) date and time, number of days, the vehicle as «MODEL (PLATE)», tariff (Тариф) like «28+» with a price per day, rent sum, deposit (Залог), additional services (Доп. услуги), issue place (Место выдачи) and return place (Место возврата), total (Итого).
- "payments": the payments tab (Оплаты) with a list of received payments (date, sum, method).
Anything else — screen "other".

Rules:
- Copy only what you can actually read. Never guess. A field that is not visible, empty or shows «[Не выбрано]» stays an empty string.
- Dates as YYYY-MM-DD (the screenshot shows e.g. «7 янв. 2027» or «07.01.2027»), times as HH:MM.
- plate: only the plate number from the brackets after the model, e.g. «HONDA ADV 350 Black (7376)» → plate "7376", model "HONDA ADV 350 Black".
- Money: digits only in Thai baht unless another currency is written (then put the currency code in depositCurrency: THB, USD, EUR, RUB, USDT).
- tariff: the tariff label as written (e.g. "28+"); perDay: price per day of that tariff; rent: days × per day sum for the vehicle; total: the final total.
- extras: every additional service line (helmet, child seat, delivery…) with its quantity and sum.
- prepaid: the sum already paid (Оплачено / Предоплата / sum of the payments list), empty if none is visible.
- clientPhone: as written, with the country code if shown.
- Put the names of fields you are not sure about into "unsure".`;

/** Скриншот (jpeg base64) → прочитанное. Бот «Аналитик» (его ключ и бюджет) */
export async function readWsBookingShot(image, staff = null) {
  const { result, usd } = await askStructured({ system: SYSTEM, content: photoContent([image], 'Read this WS.Автопрокат screenshot.'),
    schema: SCHEMA, purpose: 'analyst_ws_booking', bot: 'analyst', effort: 'medium', staff });
  return { data: cleanShot(result || {}), usd: usd || 0 };
}

const digits = (v) => String(v ?? '').replace(/[^\d]/g, '');
const money = (v) => {
  const s = String(v ?? '').replace(/\s/g, '').replace(/,(?=\d{3}\b)/g, '').replace(',', '.');
  const n = Math.round(Number(s.replace(/[^\d.]/g, '')) || 0);
  return n > 0 && n < 1e8 ? n : 0;
};
const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim()) ? String(v).trim() : '');
const time = (v) => {
  const m = /^(\d{1,2})[:.](\d{2})$/.exec(String(v || '').trim());
  return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
};
const text = (v, n = 120) => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return /^\[?\s*не выбрано\s*\]?$/i.test(s) ? '' : s.slice(0, n);
};
const CURRENCIES = ['THB', 'USD', 'EUR', 'RUB', 'USDT'];

/** Ответ ИИ → то, что сохраняем (числа, даты и строки проверены) */
export function cleanShot(r = {}) {
  const cur = String(r.depositCurrency || '').toUpperCase().trim();
  return {
    screen: SCREENS.includes(r.screen) ? r.screen : 'other',
    clientName: text(r.clientName, 100),
    clientPhone: text(r.clientPhone, 40),
    clientEmail: text(r.clientEmail, 100),
    start: day(r.start), startTime: time(r.startTime),
    end: day(r.end), endTime: time(r.endTime),
    days: Number(digits(r.days)) || 0,
    model: text(r.model, 80),
    plate: digits(r.plate).slice(0, 6),
    tariff: text(r.tariff, 20),
    perDay: money(r.perDay), rent: money(r.rent), total: money(r.total),
    deposit: money(r.deposit), depositCurrency: CURRENCIES.includes(cur) ? cur : 'THB',
    extras: (Array.isArray(r.extras) ? r.extras : []).slice(0, 10).map((x) => ({ name: text(x?.name, 60), qty: Number(digits(x?.qty)) || 1, thb: money(x?.thb) })).filter((x) => x.name),
    issuePlace: text(r.issuePlace, 200),
    returnPlace: text(r.returnPlace, 200),
    prepaid: money(r.prepaid),
    payments: (Array.isArray(r.payments) ? r.payments : []).slice(0, 10).map((x) => ({ date: day(x?.date), thb: money(x?.thb), method: text(x?.method, 30), note: text(x?.note, 80) })).filter((x) => x.thb),
    note: text(r.note, 200),
    unsure: (Array.isArray(r.unsure) ? r.unsure : []).map((x) => text(x, 30)).filter(Boolean).slice(0, 20)
  };
}

/* ------------------------------------------------- Место и время из переписки */

const PLACE_SCHEMA = obj({
  handover: { type: 'string', enum: ['delivery', 'pickup', ''] },
  address: str,
  time: str,
  returnPickup: { type: 'string', enum: ['yes', 'no', ''] },
  returnTime: str,
  helmets: str,
  source: str,
  quote: str
});

const PLACE_SYSTEM = `A rental booking was moved into the company portal from another program; the place and time of the vehicle handover and the number of helmets are unknown.
You get the booking (vehicle, client, dates) and messages that may mention it: from the company's internal work group and from the chat with the client.
Find ONLY what the messages clearly say about THIS booking:
- handover: "delivery" if the vehicle is delivered to the client (address, hotel, condo, villa), "pickup" if the client takes it at the office; "" if not clear.
- address: the delivery address or place as written; time: delivery or pick-up time HH:MM.
- returnPickup: "yes" if the company picks the vehicle up from the client at the end; returnTime: HH:MM.
- helmets: number of helmets for a motorbike or scooter if mentioned, else "".
- source: "group" or "chat" — where you found it; quote: the short phrase you relied on.
Never guess. If the messages are about another booking, other dates or another vehicle — leave everything empty.`;

/** Место выдачи, время, шлемы — из сообщений группы и переписки клиента. Ничего не нашли — null */
export async function findPlaceInMessages(booking, messages, staff = null) {
  if (!messages.length) return null;
  const lines = messages.slice(-60).map((m) => `[${m.src} ${m.at}] ${m.text}`).join('\n').slice(0, 20000);
  const { result } = await askStructured({ system: PLACE_SYSTEM, purpose: 'analyst_ws_booking', bot: 'analyst', effort: 'medium', staff,
    content: [{ type: 'text', text: `Booking: ${booking}\n\nMessages:\n${lines}` }], schema: PLACE_SCHEMA });
  const r = result || {};
  const out = {
    handover: ['delivery', 'pickup'].includes(r.handover) ? r.handover : '',
    address: text(r.address, 200), time: time(r.time),
    returnPickup: r.returnPickup === 'yes' ? 'yes' : '', returnTime: time(r.returnTime),
    helmets: Math.min(4, Number(digits(r.helmets)) || 0),
    source: ['group', 'chat'].includes(r.source) ? r.source : '', quote: text(r.quote, 160)
  };
  return out.handover || out.address || out.time || out.helmets || out.returnPickup ? out : null;
}
