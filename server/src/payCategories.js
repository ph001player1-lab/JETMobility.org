/**
 * ============================================================================
 * Статьи платежей клиента — один список для «＋ Операция»
 * ============================================================================
 * Где выбирают статью:
 *   — «Приход» (оплата аренды, доп. услуг, залог…);
 *   — возврат техники: «Доплата клиента» (заплатил отдельно) и «Удержано из залога»;
 *   — возврат залога отдельно — удержания.
 * Список ведут владелец и админ в «Настройках» → «💰 Статьи платежей»: переименовать,
 * скрыть, добавить свою. Названия — по-русски, по-английски и по-тайски; пустые EN и TH
 * при сохранении переводит ИИ (если он включён), иначе — русское название.
 * Системные статьи (аренда, залог, прочее) убрать нельзя: по ним считаются выручка
 * и залоги. Скрытая статья не предлагается, но старые записи с ней называются как раньше.
 *
 *   settings: money.payCategories = { list: [{ key, ru, en, th, off }] }
 * ============================================================================
 */

import * as db from './db.js';
import { askStructured } from './ai/claude.js';
import { aiAllowed } from './itSettings.js';
import { HttpError, sendJson, readJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';

const SETTING = 'money.payCategories';
export const CAT_LANGS = ['ru', 'en', 'th'];
const MAX_CATS = 40;
const MAX_NAME = 60;

// Начальный список. system — нельзя скрыть или удалить (переименовать можно)
export const DEFAULT_PAY_CATEGORIES = [
  { key: 'rent', ru: 'Аренда', en: 'Rent', th: 'ค่าเช่า', system: true },
  { key: 'extension', ru: 'Продление', en: 'Extension', th: 'ค่าต่อสัญญาเช่า' },
  { key: 'delivery', ru: 'Доставка и забор', en: 'Delivery / pick-up', th: 'ค่าส่งและรับรถ' },
  { key: 'wash', ru: 'Мойка и уборка', en: 'Cleaning', th: 'ค่าทำความสะอาด' },
  { key: 'fuel', ru: 'Топливо', en: 'Fuel', th: 'ค่าน้ำมัน' },
  { key: 'late', ru: 'Поздний возврат', en: 'Late return', th: 'ค่าคืนรถล่าช้า' },
  { key: 'damage', ru: 'Повреждения', en: 'Damage', th: 'ค่าความเสียหาย' },
  { key: 'fine', ru: 'Штраф', en: 'Fine', th: 'ค่าปรับ' },
  { key: 'lost', ru: 'Потеря вещей (шлем, ключ)', en: 'Lost items (helmet, key)', th: 'ของหาย (หมวกกันน็อก กุญแจ)' },
  { key: 'equipment', ru: 'Доп. оборудование', en: 'Extra equipment', th: 'อุปกรณ์เสริม' },
  { key: 'extras', ru: 'Доп. услуги', en: 'Extra services', th: 'บริการเสริม' },
  { key: 'deposit', ru: 'Залог', en: 'Deposit', th: 'เงินมัดจำ', system: true },
  { key: 'other', ru: 'Прочее', en: 'Other', th: 'อื่น ๆ', system: true }
];
const SYSTEM = new Set(DEFAULT_PAY_CATEGORIES.filter((c) => c.system).map((c) => c.key));
const DEFAULTS = new Map(DEFAULT_PAY_CATEGORIES.map((c) => [c.key, c]));
// Статьи, которые считаются выручкой от аренды (остальное — доп. услуги)
export const RENT_CATEGORIES = new Set(['rent', 'extension']);

export class PayCatError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const KEY_RE = /^[a-z][a-z0-9_]{1,30}$/;

function stored() {
  try {
    const s = JSON.parse(db.getSetting(SETTING) || 'null');
    return Array.isArray(s?.list) ? s.list : null;
  } catch {
    return null;
  }
}

/** Весь список по порядку (и скрытые): { key, ru, en, th, off, system } */
export function payCategories() {
  const list = stored();
  if (!list) return DEFAULT_PAY_CATEGORIES.map((c) => ({ ...c, off: false, system: Boolean(c.system) }));
  const out = [];
  const seen = new Set();
  for (const x of list) {
    const key = String(x?.key || '');
    if (!KEY_RE.test(key) || seen.has(key)) continue;
    seen.add(key);
    const d = DEFAULTS.get(key) || {};
    const ru = clean(x.ru, MAX_NAME) || d.ru || key;
    out.push({ key, ru, en: clean(x.en, MAX_NAME) || d.en || ru, th: clean(x.th, MAX_NAME) || d.th || clean(x.en, MAX_NAME) || ru, off: SYSTEM.has(key) ? false : Boolean(x.off), system: SYSTEM.has(key) });
  }
  // Системные статьи есть всегда
  for (const c of DEFAULT_PAY_CATEGORIES) if (c.system && !seen.has(c.key)) out.push({ ...c, off: false, system: true });
  return out;
}

/**
 * Ключи статей для выбора: income — «Приход» (все включённые); charge — доплата и удержания
 * при возврате (без залога: залог сам по себе не услуга)
 */
export function payCategoryKeys(use = 'income') {
  return payCategories().filter((c) => !c.off && (use !== 'charge' || c.key !== 'deposit')).map((c) => c.key);
}

/** Есть ли такая статья (и скрытая) */
export const isPayCategory = (key) => payCategories().some((c) => c.key === key);

/** Название статьи на языке (en — для группы и бухгалтера); неизвестная — как есть */
export function payCategoryName(key, lang = 'en') {
  const c = payCategories().find((x) => x.key === key);
  if (!c) return String(key || '');
  return c[lang] || c.en || c.ru;
}

/** Сохранить список: порядок, названия, скрытые; новые — без key (ключ даёт сервер) */
export async function savePayCategories(staff, input) {
  const list = Array.isArray(input?.list) ? input.list : null;
  if (!list) throw new PayCatError('bad_list');
  if (list.length > MAX_CATS) throw new PayCatError('too_many');
  const old = new Map(payCategories().map((c) => [c.key, c]));
  const out = [];
  const seen = new Set();
  let n = 0;
  for (const x of list) {
    const ru = clean(x?.ru, MAX_NAME);
    let key = String(x?.key || '');
    if (!ru) {
      if (key && SYSTEM.has(key)) throw new PayCatError('name_required');
      continue; // пустая новая строка — просто не сохраняем
    }
    if (key && seen.has(key)) continue;
    if (!key || !old.has(key)) {
      // Новая статья: ключ даёт сервер, не похожий на начальные
      do { key = `c${Date.now().toString(36)}${n++}`; } while (old.has(key) || seen.has(key) || DEFAULTS.has(key));
    }
    seen.add(key);
    // Пустой перевод (новая статья или русское название поменяли — портал тогда очищает EN и TH) — переведёт ИИ
    out.push({ key, ru, en: clean(x.en, MAX_NAME), th: clean(x.th, MAX_NAME), off: SYSTEM.has(key) ? false : Boolean(x.off) });
  }
  for (const k of SYSTEM) if (!seen.has(k)) out.push({ ...old.get(k), off: false });
  // Нет перевода — ИИ (если включён), иначе — русское название
  let trError = null;
  const missing = out.filter((c) => !c.en || !c.th);
  if (missing.length) {
    try {
      const tr = await translateNames(missing.map((c) => c.ru), staff);
      missing.forEach((c, i) => {
        if (!c.en) c.en = clean(tr[i]?.en, MAX_NAME);
        if (!c.th) c.th = clean(tr[i]?.th, MAX_NAME);
      });
    } catch (err) {
      trError = err.code || 'ai_error';
    }
  }
  const save = out.map((c) => ({ key: c.key, ru: c.ru, en: c.en || c.ru, th: c.th || c.en || c.ru, off: Boolean(c.off) }));
  db.setSetting(SETTING, JSON.stringify({ list: save, at: new Date().toISOString(), by: staff?.email || null }));
  return { list: payCategories(), trError };
}

const TR_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['en', 'th'], properties: { en: { type: 'string' }, th: { type: 'string' } } }
    }
  }
};
const TR_SYSTEM = 'You translate short names of payment categories of a vehicle rental company in Phuket, Thailand (what a client pays for: rent, delivery, cleaning, a fine…). Each name is in Russian. Give a short English and a short Thai name for each, in the same order, nothing added.';

async function translateNames(names, staff) {
  if (!aiAllowed('pay_categories').ok) throw new PayCatError('ai_off');
  const { result } = await askStructured({
    system: TR_SYSTEM, schema: TR_SCHEMA, purpose: 'pay_categories', staff, effort: 'low',
    content: [{ type: 'text', text: names.map((s, i) => `${i + 1}. ${s}`).join('\n') }]
  });
  return Array.isArray(result?.items) ? result.items : [];
}

function needBoss(staff) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_or_admin_only');
}

/** GET /api/staff/pay-categories — список для «Настроек» */
export const payCategoriesRoute = async (staff, req, res) => {
  needBoss(staff);
  sendJson(res, 200, { list: payCategories(), ai: aiAllowed('pay_categories').ok });
};

/** POST /api/staff/pay-categories/save { list: [{ key?, ru, en, th, off }] } */
export const payCategoriesSaveRoute = async (staff, req, res) => {
  needBoss(staff);
  const body = await readJson(req);
  try {
    const out = await savePayCategories(staff, body);
    sendJson(res, 200, { ...out, ai: aiAllowed('pay_categories').ok });
  } catch (err) {
    if (err instanceof PayCatError) throw new HttpError(400, err.code);
    throw err;
  }
};
