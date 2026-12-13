/*
 * «🧮 Расчёт» брони для карточек: «Операции», карточка брони в «Парке», заявка.
 *
 * Цены по сезонам («Прайс») сохраняются при брони (form.priceSnap) — потом прайс может
 * поменяться, а расчёт брони — нет. У старых броней снимка нет: считаем по текущему прайсу
 * и так и пишем («по текущему прайсу»). Допы, залог и предоплата — из формы брони и кассы.
 *
 * Комиссия агента — только владельцу, админу и самому агенту (по отметке «бронь от агента»).
 */
import { bookingCalc } from './bookingExtras.js';
import { quoteDetail } from './pricing.js';
import { pricingNow, plateKey } from './fleet.js';
import { listSeasons, priceActive } from './price.js';
import { markOf } from './agentMarks.js';
import { sourceById } from './marketing.js';
import { roleOf, can } from './roles.js';

/** Цвет сезона по id — тот же, что в «Прайсе» и калькуляторе */
export const seasonColors = () => new Map(priceActive() ? listSeasons().map((s) => [String(s.id), s.color]) : []);

/** Снимок цены по «Прайсу» на даты брони: { at, days, tier, total, perDay, deposit, parts } или null */
export function priceSnap(pricing, plate, from, to) {
  const q = pricing && plate && from && to ? quoteDetail(pricing, plateKey(plate), from, to) : null;
  if (!q) return null;
  const colors = seasonColors();
  return { at: new Date().toISOString(), days: q.days, tier: q.tier, total: q.total, perDay: q.perDay, deposit: q.deposit,
    parts: q.parts.map((p) => ({ ...p, color: colors.get(String(p.seasonId)) || null })) };
}

const isBoss = (staff) => ['admin', 'owner'].includes(roleOf(staff)) || can(staff, 'access.admin');

/** Комиссия агента по брони: { name, percent, base, amount } — владельцу, админу и самому агенту */
export function bookingCommission(opId, rent, staff, form = null, days = 0) {
  if (!opId || !staff) return null;
  const m = markOf([`op:${opId}`]);
  if (!m || m.state !== 'set' || !m.source_id) return null;
  if (!isBoss(staff) && Number(staff.sourceId) !== Number(m.source_id)) return null;
  const src = sourceById(m.source_id);
  // «Своя цена» агента: ему — сумма аренды минус доля компании (прайс × (100 − %)), на дни брони
  const own = form?.agentPrice?.mode === 'own' && Number(form.agentPrice.share) > 0 ? form.agentPrice : null;
  if (own) {
    const share = days && own.days && days !== own.days ? Math.round((own.share * days) / own.days) : Math.round(own.share);
    return { name: m.agent_name || src?.name || '', own: true, percent: own.percent || 0, list: own.list, share, base: rent, amount: Math.max(0, rent - share) };
  }
  const percent = src?.costType === 'commission' ? Number(src.costValue) || 0 : 0;
  if (!percent) return null;
  return { name: m.agent_name || src.name || '', percent, base: rent, amount: Math.round((rent * percent) / 100) };
}

/**
 * Расчёт брони для карточки. b: { opId, form, plate, from, to, prepaid, method }.
 * live — снимка цены нет, сезоны по текущему прайсу
 */
export function calcForCard(b, staff) {
  const form = b.form || {};
  const snap = form.priceSnap && typeof form.priceSnap === 'object' && Array.isArray(form.priceSnap.parts) ? form.priceSnap : null;
  const quote = snap || priceSnap(pricingNow(), b.plate, b.from, b.to);
  const calc = bookingCalc({ form, from: b.from, to: b.to, quote, prepaid: b.prepaid, prepaidMethod: b.method, at: snap?.at || null });
  calc.live = !snap;
  const commission = bookingCommission(b.opId, calc.rent, staff, form, calc.days || 0);
  if (commission) calc.commission = commission;
  return calc;
}
