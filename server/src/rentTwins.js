/**
 * ============================================================================
 * 🔁 Одна аренда — одна выдача (решение владельца 27.12)
 * ============================================================================
 * Об одном заказе в группу пишут дважды: утром «Booking … (to collect)», при выдаче — «Rented …». Если первый отчёт
 * записан выдачей (так ответили на вопрос бота), портал считал две аренды и двойную выручку.
 *  - bookedAsRent — отчёт с заголовком «Booking» записан выдачей, а рядом есть «Rented» той же аренды: это бронь,
 *    выручку даёт только «Rented»;
 *  - sameReport — два «Rented» об одной аренде с теми же деньгами: второй — повтор.
 * Та же аренда: та же машина, начало и конец ±1 день, тот же телефон, а без телефона — та же сумма аренды. Разные
 * телефоны — разные клиенты. Комбо и пересадки не задевает: там разные машины или разные дни.
 *
 * Здесь только сравнение отчётов, без базы: его используют «Финансы» (finance.js, withoutRepeats) и Аналитик
 * (analystSameRent.js — исправляет саму запись).
 * ============================================================================
 */
import { kindOf } from './journal/parse.js';

const DAY_MS = 86400000;
const BKK_MS = 7 * 3600000;
const PORTAL_MARK = '[portal ';

const parse = (s) => { if (s && typeof s === 'object') return s; try { return JSON.parse(s) || {}; } catch { return {}; } };
const digits = (v) => String(v || '').replace(/\D/g, '');
const dayNum = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY_MS);
const isIso = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

// Заголовок отчёта: «Booking», «Rented», с опечатками (kindOf). Отчёты читаем много раз — помним
const heads = new Map();
export function headOf(text) {
  const t = String(text || '');
  if (heads.has(t)) return heads.get(t);
  if (heads.size > 3000) heads.clear();
  const kind = kindOf(t);
  heads.set(t, kind);
  return kind;
}

/** Главное об аренде из отчёта: машины, даты, сумма аренды, телефон клиента */
export function rentOf(row) {
  const data = parse(row.data);
  const f = data.fields || {};
  const rent = (f.money || []).find((m) => ['rent', 'rent_delivery'].includes(m.key) && !m.plate && !m.order)?.amounts?.[0] || null;
  const phone = /(\+?\d[\d\s()-]{6,}\d)/.exec(String(f.contact?.phone || f.contact || ''));
  const day = new Date(Date.parse(row.ts) + BKK_MS).toISOString().slice(0, 10);
  return {
    plates: (data.plates || []).filter((p) => p.role === 'main').map((p) => digits(p.plate)).filter(Boolean),
    from: isIso(f.from) ? f.from : day, to: isIso(f.to) ? f.to : null,
    rent: rent && Number(rent.amount) > 0 ? `${Number(rent.amount)} ${rent.currency || 'THB'}` : null,
    phone: phone ? digits(phone[1]).slice(-9) : null
  };
}

const near = (a, b) => Math.abs(dayNum(a) - dayNum(b)) <= 1;

/** Два отчёта — об одной аренде */
export function sameRent(x, y) {
  const a = rentOf(x);
  const b = rentOf(y);
  if (a.phone && b.phone && a.phone !== b.phone) return false;
  const phone = Boolean(a.phone && b.phone);
  // Номер машины ещё не написали — тогда узнаём по телефону клиента
  const car = a.plates.some((p) => b.plates.includes(p));
  if (a.plates.length && b.plates.length ? !car : !phone) return false;
  if (!near(a.from, b.from) || !a.to || !b.to || !near(a.to, b.to)) return false;
  // Тот же клиент, та же машина и дни — аренда одна, даже если сумму исправили. Иначе решает сумма
  return (car && phone) || (a.rent && b.rent ? a.rent === b.rent : phone);
}

const fromPortal = (row) => String(row.text || '').includes(PORTAL_MARK);
/** Отчёт «Rented» — о самой выдаче */
export const isRented = (row) => row.kind === 'issue' && !fromPortal(row) && headOf(row.text) === 'issue';
/** Отчёт с заголовком «Booking», записанный выдачей */
const isBooked = (row) => row.kind === 'issue' && !fromPortal(row) && headOf(row.text) === 'booking';

/** Записанные выдачей «Booking», у которых есть «Rented» той же аренды: Map(id брони → id выдачи) */
export function bookedAsRent(rows) {
  const out = new Map();
  const booked = rows.filter(isBooked);
  if (!booked.length) return out;
  const rented = rows.filter(isRented);
  for (const row of booked) {
    const twin = rented.find((r) => r.id !== row.id && sameRent(row, r));
    if (twin) out.set(row.id, twin.id);
  }
  return out;
}

const moneySig = (row) => JSON.stringify((parse(row.data).fields?.money || []).map((m) => [m.key, m.plate || null, (m.amounts || []).map((a) => `${a.amount} ${a.currency}`)]));
/** Второй «Rented» — повтор первого: та же аренда и все деньги те же */
export const sameReport = (a, b) => isRented(a) && isRented(b) && sameRent(a, b) && moneySig(a) === moneySig(b);
