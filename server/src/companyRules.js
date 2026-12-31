/**
 * ============================================================================
 * «📚 Правила компании» — одна вкладка для всех сотрудников и агентов
 * ============================================================================
 * Разделы: 🔑 Аренда (расчётный час + пункты), 🚚 Доставка (цены + пункты),
 * 💰 Деньги (предоплата брони, скидки + пункты), 🤝 Агентам (пороги агента + пункты),
 * 📌 Другое. Пункты — база знаний (kb.js): по ним отвечают клиентский бот и «Помощник»,
 * отмеченные «🌐 Сайт» видны на сайте. Читают все (кроме инвесторов); меняют владелец и админ.
 * Каждое изменение — в журнал (rulesLog.js): сотрудникам видна пометка «🆕».
 *
 *   GET  /api/staff/rules
 *   POST /api/staff/rules/days-off  { date, on }                           — владелец, админ: офис не работает
 *   POST /api/staff/rules/checkout  { time }                               — владелец, админ
 *   POST /api/staff/rules/discounts { approvePct?, agentPct?, reasons? }   — владелец, админ
 *   POST /api/staff/rules/prepay    { seasons: { [id]: { freeDays, steps } } } — владелец, админ
 * Пункты и цены доставки — прежние маршруты /api/staff/kb/* (владелец, админ).
 * ============================================================================
 */
import { HttpError, sendJson, readJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { roleOf } from './roles.js';
import { kbList, KB_SITE_LANGS, deliveryPrices, DELIVERY_HOURS } from './kb.js';
import { aiAllowed } from './itSettings.js';
import { checkoutTime, setCheckoutTime } from './rentRules.js';
import { discountSettingsView, saveDiscountSettings, DiscountError } from './discounts.js';
import { prepayRules, savePrepayRules, PrepayError } from './prepay.js';
import { rulesLog, logRule } from './rulesLog.js';
import { daysOff, setDayOff } from './daysOff.js';

const needReader = (staff) => {
  if (!staff || roleOf(staff) === 'investor') throw new HttpError(403, 'no_section_access');
};
const needBoss = (staff) => {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_or_admin_only');
};

export function rulesBody(staff) {
  return {
    canEdit: isOwnerOrAdmin(staff),
    items: kbList(), langs: KB_SITE_LANGS, ai: aiAllowed('kb_translate').ok,
    delivery: { prices: deliveryPrices(), hours: DELIVERY_HOURS },
    checkout: { time: checkoutTime() },
    daysOff: daysOff(),
    discounts: discountSettingsView(),
    prepay: prepayRules(),
    log: rulesLog()
  };
}

/** GET /api/staff/rules */
export async function rulesRoute(staff, req, res) {
  needReader(staff);
  sendJson(res, 200, rulesBody(staff));
}

/** POST /api/staff/rules/checkout { time } */
export async function rulesCheckoutRoute(staff, req, res) {
  needBoss(staff);
  const { time } = await readJson(req);
  const was = checkoutTime();
  let now;
  try {
    now = setCheckoutTime(time);
  } catch (err) {
    if (err.code === 'bad_time') throw new HttpError(400, 'bad_time');
    throw err;
  }
  if (now !== was) logRule(staff, 'rent', 'Расчётный час', `${was} → ${now}`);
  sendJson(res, 200, rulesBody(staff));
}

/** POST /api/staff/rules/days-off { date, on } — день, когда офис не работает: бот скажет об этом клиентам */
export async function rulesDaysOffRoute(staff, req, res) {
  needBoss(staff);
  const { date, on = true } = await readJson(req);
  const was = daysOff();
  let now;
  try {
    now = setDayOff(date, Boolean(on));
  } catch (err) {
    if (err.code === 'bad_date') throw new HttpError(400, 'bad_date');
    throw err;
  }
  if (now.join() !== was.join()) logRule(staff, 'rent', 'Офис не работает', `${on ? '+' : '−'} ${String(date).split('-').reverse().join('.')}`);
  sendJson(res, 200, rulesBody(staff));
}

/** POST /api/staff/rules/discounts { approvePct?, agentPct?, reasons? } */
export async function rulesDiscountsRoute(staff, req, res) {
  needBoss(staff);
  const body = await readJson(req);
  const was = discountSettingsView();
  try {
    saveDiscountSettings(body);
  } catch (err) {
    if (err instanceof DiscountError) throw new HttpError(400, err.code);
    throw err;
  }
  const now = discountSettingsView();
  const parts = {
    approve: was.approvePct !== now.approvePct ? `«Вне прайса» — скидка больше ${was.approvePct} → ${now.approvePct}%` : '',
    agent: was.agentPct !== now.agentPct ? `агент вне офиса даёт сам до ${was.agentPct} → ${now.agentPct}%` : '',
    reasons: JSON.stringify(was.reasons) !== JSON.stringify(now.reasons) ? 'причины скидки' : ''
  };
  const what = Object.values(parts).filter(Boolean).join(', ');
  // Поменяли только порог агента — изменение в разделе «Агентам»
  const onlyAgent = parts.agent && !parts.approve && !parts.reasons;
  if (what) logRule(staff, onlyAgent ? 'agents' : 'money', 'Скидки', what);
  sendJson(res, 200, rulesBody(staff));
}

/** POST /api/staff/rules/prepay { seasons } */
export async function rulesPrepayRoute(staff, req, res) {
  needBoss(staff);
  const body = await readJson(req);
  try {
    savePrepayRules(staff, body);
  } catch (err) {
    if (err instanceof PrepayError) throw new HttpError(400, err.code);
    throw err;
  }
  sendJson(res, 200, rulesBody(staff));
}
