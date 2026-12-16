/**
 * ============================================================================
 * Данные портала для бота клиентов (WhatsApp, Telegram) — по роли «🤖 ИИ-бот»
 * ============================================================================
 * Бот смотрит портал только как роль «🤖 ИИ-бот» (вкладка «Доступы»): что ей
 * закрыто, того бот не получает. И даже открытое приходит сюда без личных
 * данных: функции ниже отдают только белый список полей (модель, тип, даты,
 * этап, номер заявки и договора). Имён, телефонов, ников, адресов, комментариев,
 * переписок, денег компании и госномеров здесь нет. Брони — только того
 * клиента, кто пишет: совпал чат, номер телефона или ник Telegram.
 * Бот здесь только читает — функций записи нет.
 * ============================================================================
 */

import * as db from './db.js';
import { aiCan } from './access.js';
import { checkoutTime } from './rentRules.js';
import { bangkokDay } from './util.js';
import { phoneKey, samePhone } from './phoneMatch.js';

const DAY_MS = 86400000;
// Брони и заявки клиента — за последние полгода (старше — вопрос к менеджеру)
const LOOKBACK_DAYS = 180;
// Закончившиеся аренды и закрытые заявки — ещё месяц после окончания (вопрос «когда я сдавал»)
const DONE_DAYS = 30;
const MAX_BOOKINGS = 6;

const q = {
  recent: db.raw.prepare(`SELECT id, created_at, channel, client_chat_id, client_phone, client_username, model, vehicle_type,
      date_from, date_to, status, merged_into, archived_at, kind, handover
    FROM requests WHERE created_at >= ? ORDER BY id DESC LIMIT 500`)
};

/** Номер чата WhatsApp всегда с кодом страны; в Telegram номер мог быть написан и местным (phoneMatch.js) */
const chatPhone = (chat, other) => samePhone(chat.phone, other, { aIntl: chat.channel === 'whatsapp' });
const nickOf = (value) => String(value || '').trim().replace(/^@/, '').toLowerCase();

/**
 * Заявка этого клиента? Да — если из этого же чата, совпал номер телефона (последние 9 цифр)
 * или ник Telegram. По имени — никогда (имена совпадают у разных людей).
 */
export function requestOfChat(r, chat) {
  if (!r || !chat) return false;
  if (r.client_chat_id && chat.id != null && r.channel === chat.channel && String(r.client_chat_id) === String(chat.id)) return true;
  if (phoneKey(chat.phone) && chatPhone(chat, r.client_phone)) return true;
  // Ник — только если у заявки нет своего чата Telegram: ник можно сменить, и его займёт другой человек
  if (r.channel === 'telegram' && r.client_chat_id) return false;
  const nick = nickOf(chat.username);
  return Boolean(nick) && chat.channel === 'telegram' && nickOf(r.client_username) === nick;
}

/**
 * Брони и заявки клиента, который пишет, — без личных данных:
 * [{ number, stage, model, type, from, to, contract, handover }].
 * null — роли «🤖 ИИ-бот» закрыты «Заявки» (бот передаёт такие вопросы менеджеру).
 */
export async function clientBookings(chat, now = Date.now()) {
  if (!aiCan('requests')) return null;
  const today = bangkokDay(now);
  const oldDay = bangkokDay(now - DONE_DAYS * DAY_MS);
  const rows = q.recent.all(new Date(now - LOOKBACK_DAYS * DAY_MS).toISOString())
    .filter((r) => !r.merged_into && !r.archived_at && r.kind !== 'question' && requestOfChat(r, chat));
  const out = [];
  if (rows.length) {
    // Этапы сделок — те же, что на доске «Заявок» (бронь, выдача, аренда, завершена)
    const { dealContext, dealOf } = await import('./requestDeals.js');
    const ctx = await dealContext();
    for (const r of rows) {
      const d = dealOf(r, ctx);
      const from = d.issue?.from || d.booking?.from || r.date_from || null;
      const to = d.issue?.to || d.booking?.to || r.date_to || null;
      if (['done', 'lost'].includes(d.stage) && to && to < oldDay) continue;
      out.push({
        number: r.id, stage: d.stage,
        model: d.booking?.vehicle || r.model || null, type: r.vehicle_type || null,
        from, to, contract: d.contract?.number || null,
        handover: r.handover === 'delivery' || r.handover === 'pickup' ? r.handover : null
      });
    }
  }
  // Брони и аренды портала без заявки (клиент пришёл в офис), с тем же номером телефона
  if (phoneKey(chat.phone) && out.length < MAX_BOOKINGS) {
    const { getPortalSnapshot } = await import('./fleet.js');
    const snap = await getPortalSnapshot().catch(() => null);
    for (const c of snap?.cars || []) {
      for (const p of c.plan || []) {
        if (!['rent', 'reserve'].includes(p.kind) || !chatPhone(chat, p.client?.phone)) continue;
        if (p.to && p.to < today) continue;
        const model = c.model || null;
        // Та же бронь уже есть по заявке — второй раз не показываем
        if (out.some((b) => b.from === p.from && (!b.model || !model || String(b.model).toLowerCase() === String(model).toLowerCase()))) continue;
        out.push({ number: null, stage: p.kind === 'rent' ? 'rent' : 'booked', model, type: c.type || null, from: p.from, to: p.to || null, contract: null, handover: null });
      }
    }
  }
  // Сначала то, что идёт или впереди, потом прошедшее
  const rank = (b) => (['rent', 'confirmed', 'booked'].includes(b.stage) ? 0 : ['new', 'work'].includes(b.stage) ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b) || String(a.from || '').localeCompare(String(b.from || ''))).slice(0, MAX_BOOKINGS);
}

const STAGE_EN = {
  new: 'request received, a manager has not taken it yet', work: 'a manager is working on the request', booked: 'booked',
  confirmed: 'booking confirmed', rent: 'rented now (the client has the vehicle)', done: 'rental finished', lost: 'request closed (no rental)'
};
const dm = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '?');

/** Блок для подсказки ИИ: брони этого клиента (или что их нет / что смотреть их нельзя) */
/**
 * Клиент уже пропадал с брони («⚠ Только по предоплате», crm.js): строка для ИИ — бронь только с предоплатой,
 * причину клиенту не называть. Иначе null
 */
export async function prepayOnlyLine(chat) {
  const contact = [chat?.phone, chat?.username ? `@${String(chat.username).replace(/^@/, '')}` : ''].filter(Boolean).join(' ');
  if (!contact) return null;
  const { prepayOnlyBy } = await import('./crm.js');
  if (!prepayOnlyBy(contact)) return null;
  return 'Booking rule for THIS client: any booking needs a prepayment (no "pay on arrival", even for a short rental). '
    + 'If the client wants to book, say a prepayment is required to hold the vehicle and the manager will tell the amount. Never say why or mention past bookings.';
}

export function bookingsBlock(list) {
  if (list === null) return 'Bookings of this client: you cannot look them up. Any question about the client\'s own booking or rental → intent "manager".';
  if (!list.length) return 'Bookings of this client: none found for this chat, its phone number or Telegram nick. If the client asks about their booking → say you cannot find it by this number and hand over to a manager (intent "manager").';
  const lines = list.map((b) => `- ${b.number ? `request #${b.number}` : 'booking made in the office'} | ${STAGE_EN[b.stage] || b.stage} | ${b.model || b.type || 'vehicle not chosen yet'}`
    + ` | ${dm(b.from)} → ${dm(b.to)}${b.stage === 'rent' || b.stage === 'booked' || b.stage === 'confirmed' ? ` | return by ${checkoutTime()} on ${dm(b.to)}` : ''}`
    + `${b.contract ? ` | contract ${b.contract}` : ''}${b.handover ? ` | ${b.handover === 'delivery' ? 'delivery' : 'pick-up at the office'}` : ''}`);
  // Открытая заявка держит машину для клиента — сайт может показать модель «занятой» или «под запросом»
  const held = list.find((b) => b.number && ['new', 'work'].includes(b.stage) && b.model && b.from && b.to);
  return [
    'Bookings of this client (only theirs: matched by this chat, its phone number or Telegram nick; exact, from the company system):',
    ...lines,
    'Use them only when the client asks about their booking, rental, return day or request. The client may name a request number, a contract number or the vehicle — pick the matching one from this list. If what they name is not in this list, never guess: say you cannot find it by this number and hand over to a manager (intent "manager"). Changes, extensions, cancellations and money questions about a booking → intent "manager".',
    ...(held ? [`An open request (not booked yet) holds one unit of its model for this client on its dates until a manager confirms it. So the company website may show that model as busy or "on request" for those dates — it is held for this client, not taken by someone else. If the client asks why the website shows it busy, say this honestly, e.g. "Your request #${held.number} holds the ${held.model} for you until a manager confirms it". The free list you get already counts it as available for this client.`] : [])
  ].join('\n');
}

/** Что роль «🤖 ИИ-бот» разрешает боту сейчас (для подсказки и для кода бота) */
export function aiAccess() {
  return { calendar: aiCan('calendar'), fleet: aiCan('fleet'), price: aiCan('price'), requests: aiCan('requests') };
}
