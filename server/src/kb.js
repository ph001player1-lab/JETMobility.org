/**
 * ============================================================================
 * База знаний: правила и факты компании (доставка, часы выдачи и возврата,
 * документы, залог…). Ведут админ и владелец в «Настройках» → «📚 База знаний».
 * У каждого пункта — где он нужен: клиентский бот (ИИ), «Помощник» сотрудников,
 * сайт. Для сайта — переводы на английский, тайский и китайский: ИИ переводит
 * при сохранении, перевод можно поправить руками. Без перевода пункт на этом
 * языке сайта не показывается (русский — всегда).
 * ============================================================================
 */

import * as db from './db.js';
import { askStructured } from './ai/claude.js';
import { aiAllowed } from './itSettings.js';
import { HttpError, sendJson, readJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { logRule, RULE_SECTIONS } from './rulesLog.js';
import { prepayText } from './prepay.js';

export const KB_SITE_LANGS = ['en', 'th', 'zh'];
const LANG_NAME = { en: 'English', th: 'Thai', zh: 'Chinese (Simplified)' };
const MAX_TITLE = 120;
const MAX_BODY = 4000;
const MAX_ITEMS = 200;

const q = {
  all: db.raw.prepare('SELECT * FROM kb_items ORDER BY sort, id'),
  one: db.raw.prepare('SELECT * FROM kb_items WHERE id = ?'),
  count: db.raw.prepare('SELECT COUNT(*) n FROM kb_items'),
  maxSort: db.raw.prepare('SELECT COALESCE(MAX(sort), 0) m FROM kb_items'),
  insert: db.raw.prepare(`INSERT INTO kb_items (icon, title, body, for_client, for_staff, for_site, site_tr, sort, updated_at, updated_by, section)
    VALUES (@icon, @title, @body, @client, @staff, @site, @tr, @sort, @at, @by, @section)`),
  update: db.raw.prepare(`UPDATE kb_items SET icon = @icon, title = @title, body = @body, for_client = @client, for_staff = @staff,
    for_site = @site, site_tr = @tr, updated_at = @at, updated_by = @by, section = @section WHERE id = @id`),
  byKey: db.raw.prepare('SELECT * FROM kb_items WHERE key = ?'),
  setTr: db.raw.prepare('UPDATE kb_items SET site_tr = ? WHERE id = ?'),
  setSort: db.raw.prepare('UPDATE kb_items SET sort = ? WHERE id = ?'),
  remove: db.raw.prepare('DELETE FROM kb_items WHERE id = ?')
};

export class KbError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const parse = (text) => { try { return JSON.parse(text || '{}') || {}; } catch { return {}; } };
const clean = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);

function itemOf(row) {
  const tr = parse(row.site_tr);
  return {
    id: row.id, icon: row.icon || '', title: row.title, body: row.body,
    client: Boolean(row.for_client), staff: Boolean(row.for_staff), site: Boolean(row.for_site),
    section: RULE_SECTIONS.includes(row.section) ? row.section : 'other', key: row.key || null,
    tr: Object.fromEntries(KB_SITE_LANGS.map((l) => [l, { title: tr[l]?.title || '', body: tr[l]?.body || '' }])),
    sort: row.sort, updatedAt: row.updated_at, updatedBy: row.updated_by || ''
  };
}

export const kbList = () => q.all.all().map(itemOf);

/** Служебный пункт по ключу (например, prepay_terms — условия предоплаты); нет — null */
export const kbByKey = (key) => { const row = q.byKey.get(String(key)); return row ? itemOf(row) : null; };

/** Текст служебного пункта на языке (ru — оригинал; нет перевода — английский, потом русский) */
export function kbKeyText(key, lang = 'ru') {
  const x = kbByKey(key);
  if (!x) return null;
  if (lang === 'ru') return { title: x.title, body: x.body };
  const t = x.tr[lang]?.body ? x.tr[lang] : x.tr.en?.body ? x.tr.en : null;
  return t ? { title: t.title || x.title, body: t.body } : { title: x.title, body: x.body };
}

/** Ключ правила «Страховка» (миграции 58 и 68) */
export const INSURANCE_KEY = 'insurance_terms';

/** Версия для кэша страниц сайта: любая правка меняет её */
let version = 0;
export const kbVersion = () => version;

/** Пункты для клиентского бота или «Помощника» — текстом для подсказки ИИ */
export function kbText(where) {
  const key = where === 'staff' ? 'staff' : 'client';
  const p = deliveryPrices();
  const h = DELIVERY_HOURS;
  const price = `- Цена доставки (из настроек, точная): по всему Пхукету, место не важно. С ${h.from} до ${h.to} — ${priceText(p.day, 'ru')} ฿ за одну поездку`
    + ` (привезти технику или забрать её в конце аренды; туда и обратно — две поездки). В другое время (сверхурочно) — ${priceText(p.overtime, 'ru')} ฿ за поездку.`
    + ` Мы открываемся в ${h.open}: если технику нужно привезти к ${h.open} (например, в аэропорт), водитель выезжает за час до открытия — за такую поездку обычно ${priceText(p.early, 'ru')} ฿.`
    + ' Время доставки уточняй у клиента; окончательную цену поездки вне дневного времени подтверждает менеджер.';
  let prepay = '';
  try { prepay = prepayText(); } catch { /* сезонов «Прайса» ещё нет */ }
  // Страховку клиентский бот называет только на прямой вопрос клиента (решение владельца 18.12)
  const line = (x) => (key === 'client' && x.key === INSURANCE_KEY ? `- [Only when the client asks about insurance] ${x.title}: ${x.body}` : `- ${x.title}: ${x.body}`);
  return [...kbList().filter((x) => x[key]).map(line), price, prepay].filter(Boolean).join('\n');
}

/** Пункты для сайта на языке страницы: [{ icon, title, body }] (нет перевода — пункта нет) */
export function kbSite(lang) {
  return kbList().filter((x) => x.site).map((x) => {
    if (lang === 'ru') return { icon: x.icon, title: x.title, body: x.body };
    const t = x.tr[lang];
    return t?.title && t?.body ? { icon: x.icon, title: t.title, body: t.body } : null;
  }).filter(Boolean);
}

const TR_SCHEMA = {
  type: 'object', additionalProperties: false, required: KB_SITE_LANGS,
  properties: Object.fromEntries(KB_SITE_LANGS.map((l) => [l, {
    type: 'object', additionalProperties: false, required: ['title', 'body'],
    properties: { title: { type: 'string' }, body: { type: 'string' } }
  }]))
};

const TR_SYSTEM = `You translate short notes for the website of a vehicle rental company in Phuket, Thailand (scooters, motorbikes, cars). Each note has a title and a text written in Russian by the owner.
Translate both into ${KB_SITE_LANGS.map((l) => LANG_NAME[l]).join(', ')}: natural and clear for a tourist, the same meaning, nothing added or left out. Keep numbers, prices (฿), times, emojis and model names as they are.`;

/** Перевод пункта для сайта (ИИ); ошибка — исключение с кодом (ai_no_key, ai_limit…) */
export async function kbTranslate({ title, body }, staff = null) {
  const { result } = await askStructured({
    system: TR_SYSTEM, schema: TR_SCHEMA, purpose: 'kb_translate', staff, effort: 'low', model: 'claude-sonnet-5-5',
    content: [{ type: 'text', text: `Title: ${title}\nText:\n${body}` }]
  });
  return Object.fromEntries(KB_SITE_LANGS.map((l) => [l, { title: clean(result[l]?.title, MAX_TITLE), body: clean(result[l]?.body, MAX_BODY) }]));
}

/**
 * Сохранить пункт (id — правка, без id — новый). Для сайта переводит ИИ, когда русский
 * текст поменяли, перевода нет или просят перевести заново (retranslate). Перевод
 * поправили руками — сохраняем как есть, ИИ не зовём (кроме retranslate).
 * Ответ: { item, trError } — trError: код ошибки перевода (пункт сохранён и без него).
 */
export async function kbSave(staff, input) {
  const title = clean(input.title, MAX_TITLE);
  const body = clean(input.body, MAX_BODY);
  if (!title) throw new KbError('title_required');
  if (!body) throw new KbError('body_required');
  const id = Number(input.id) || null;
  const old = id ? q.one.get(id) : null;
  if (id && !old) throw new KbError('unknown_item');
  if (!id && q.count.get().n >= MAX_ITEMS) throw new KbError('too_many');
  const site = Boolean(input.site);
  const sent = input.tr && typeof input.tr === 'object' ? input.tr : {};
  let tr = Object.fromEntries(KB_SITE_LANGS.map((l) => [l, { title: clean(sent[l]?.title, MAX_TITLE), body: clean(sent[l]?.body, MAX_BODY) }]));
  const textChanged = !old || old.title !== title || old.body !== body;
  const missing = KB_SITE_LANGS.some((l) => !tr[l].title || !tr[l].body);
  const was = parse(old?.site_tr);
  const byHand = KB_SITE_LANGS.some((l) => tr[l].title !== (was[l]?.title || '') || tr[l].body !== (was[l]?.body || ''));
  let trError = null;
  if (site && (input.retranslate || (!byHand && (textChanged || missing)))) {
    try {
      tr = await kbTranslate({ title, body }, staff);
    } catch (err) {
      trError = err.code || 'ai_failed';
      // Русский поменяли, а перевести не вышло — старый перевод уже не о том: убираем
      if (textChanged && !byHand) tr = Object.fromEntries(KB_SITE_LANGS.map((l) => [l, { title: '', body: '' }]));
    }
  }
  const section = RULE_SECTIONS.includes(input.section) ? input.section : (old?.section || 'other');
  const row = {
    icon: clean(input.icon, 8), title, body,
    client: input.client ? 1 : 0, staff: input.staff ? 1 : 0, site: site ? 1 : 0,
    tr: JSON.stringify(tr), at: new Date().toISOString(), by: staff?.name || staff?.email || null, section
  };
  let newId = id;
  if (id) q.update.run({ ...row, id });
  else newId = Number(q.insert.run({ ...row, sort: q.maxSort.get().m + 10 }).lastInsertRowid);
  version++;
  if (!old) logRule(staff, section, title, 'новое правило');
  else if (textChanged || old.section !== section) logRule(staff, section, title, old.title !== title ? `было: ${old.title}` : 'изменён текст');
  return { item: itemOf(q.one.get(newId)), trError };
}

export function kbDelete(id, staff = null) {
  const row = q.one.get(Number(id));
  if (!row) throw new KbError('unknown_item');
  // Служебный пункт (условия предоплаты) нужен боту, сайту и договору — его правят, но не удаляют
  if (row.key) throw new KbError('kb_system');
  q.remove.run(Number(id));
  version++;
  logRule(staff, row.section, row.title, 'правило удалено');
}

/** Поднять (dir = -1) или опустить (1) пункт в списке */
export function kbMove(id, dir) {
  const list = q.all.all();
  const i = list.findIndex((r) => r.id === Number(id));
  if (i < 0) throw new KbError('unknown_item');
  // Выше или ниже — среди пунктов того же раздела «Правил компании»
  const sec = (r) => (RULE_SECTIONS.includes(r.section) ? r.section : 'other');
  let j = i + (dir < 0 ? -1 : 1);
  while (j >= 0 && j < list.length && sec(list[j]) !== sec(list[i])) j += dir < 0 ? -1 : 1;
  if (j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  db.raw.exec('BEGIN');
  try {
    list.forEach((r, k) => q.setSort.run((k + 1) * 10, r.id));
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  version++;
}

/* ------------------------------------------------- Цена доставки */

// По всему Пхукету, место не важно. Днём (11:00–18:00) — основная цена за поездку; в другое время —
// «сверхурочная»; к открытию (10:00, например в аэропорт) водитель выезжает за час — обычно «ранняя»
export const DELIVERY_HOURS = { from: '11:00', to: '18:00', open: '10:00' };
const DELIVERY = {
  day: { key: 'delivery_thb', def: 500 },
  overtime: { key: 'delivery_overtime_thb', def: 900 },
  early: { key: 'delivery_early_thb', def: 800 }
};
const DELIVERY_LABEL = { day: 'днём', overtime: 'сверхурочно', early: 'к открытию' };
export const DELIVERY_DEFAULT = DELIVERY.day.def;
const DELIVERY_MAX = 100000;

function priceSetting(kind) {
  const v = db.getSetting(DELIVERY[kind].key);
  const n = v === null ? NaN : Number(v);
  return Number.isInteger(n) && n >= 0 && n <= DELIVERY_MAX ? n : DELIVERY[kind].def;
}

/** Доставка по Пхукету днём (11:00–18:00), ฿ за одну поездку (привезти технику или забрать её в конце аренды) */
export const deliveryThb = () => priceSetting('day');

/** Все цены доставки: { day, overtime, early } — ฿ за одну поездку */
export const deliveryPrices = () => ({ day: priceSetting('day'), overtime: priceSetting('overtime'), early: priceSetting('early') });

/** «1500» в тексте: 1500, 1 500, 1,500 (перед ฿, THB, บาท, бат) */
function priceRe(n) {
  const groups = String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '|').split('|');
  return new RegExp(`(?<![\\d.,])${groups.join('[\\s,.]?')}(?=\\s?(?:฿|THB|บาท|бат))`, 'g');
}
const priceText = (n, lang) => n.toLocaleString(lang === 'ru' ? 'ru-RU' : 'en-US');

const cleanPrice = (value) => {
  const n = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
  if (!Number.isInteger(n) || n < 0 || n > DELIVERY_MAX) throw new KbError('bad_price');
  return n;
};

/**
 * Новые цены доставки { day?, overtime?, early? }. Пункты базы знаний о доставке (в заголовке или тексте
 * «доставк») правим сами: старые цены → новые, по-русски и в переводах для сайта (все замены разом —
 * новая цена, равная другой старой, не заменится второй раз).
 * Ответ: { prices, kbUpdated: сколько пунктов поправлено, kbMissing: старых цен в них не нашли }
 */
export function setDeliveryPrices(staff, input) {
  const cur = deliveryPrices();
  const next = { ...cur };
  for (const kind of Object.keys(DELIVERY)) if (input?.[kind] !== undefined) next[kind] = cleanPrice(input[kind]);
  const changed = Object.keys(DELIVERY).filter((kind) => next[kind] !== cur[kind]);
  if (!changed.length) return { prices: next, kbUpdated: 0, kbMissing: false };
  const swaps = changed.map((kind) => ({ re: priceRe(cur[kind]), n: next[kind] }));
  const swap = (text, lang) => {
    let out = String(text || '');
    swaps.forEach((x, i) => { out = out.replace(x.re, `\u0000${i}\u0000`); });
    return out.replace(/\u0000(\d+)\u0000/g, (m, i) => priceText(swaps[Number(i)].n, lang));
  };
  const at = new Date().toISOString();
  const by = staff?.name || staff?.email || null;
  let kbUpdated = 0;
  db.raw.exec('BEGIN');
  try {
    for (const kind of changed) db.setSetting(DELIVERY[kind].key, next[kind]);
    for (const row of q.all.all()) {
      if (!/доставк/i.test(`${row.title} ${row.body}`)) continue;
      const tr = parse(row.site_tr);
      const body = swap(row.body, 'ru');
      const nextTr = Object.fromEntries(Object.entries(tr).map(([l, t]) => [l, { ...t, body: swap(t?.body, l) }]));
      if (body === row.body && JSON.stringify(nextTr) === JSON.stringify(tr)) continue;
      q.update.run({
        id: row.id, icon: row.icon, title: row.title, body, client: row.for_client, staff: row.for_staff, site: row.for_site,
        tr: JSON.stringify(nextTr), at, by, section: row.section || 'delivery'
      });
      kbUpdated++;
    }
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  version++;
  logRule(staff, 'delivery', 'Цены доставки', changed.map((kind) => `${DELIVERY_LABEL[kind]}: ${cur[kind]} → ${next[kind]} ฿`).join(', '));
  return { prices: next, kbUpdated, kbMissing: kbUpdated === 0 };
}

/** Новая дневная цена доставки (за одну поездку). Ответ: { price, kbUpdated, kbMissing } */
export function setDeliveryThb(staff, value) {
  const out = setDeliveryPrices(staff, { day: value });
  return { price: out.prices.day, kbUpdated: out.kbUpdated, kbMissing: out.kbMissing };
}

/* ------------------------------------------------- Портал: владелец и админ */

function needBoss(staff) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_or_admin_only');
}

async function guarded(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof KbError) throw new HttpError(400, err.code);
    throw err;
  }
}

const listBody = () => ({ items: kbList(), langs: KB_SITE_LANGS, ai: aiAllowed('kb_translate').ok, delivery: deliveryThb(), prices: deliveryPrices(), hours: DELIVERY_HOURS });

/** GET /api/staff/kb — все пункты */
export const kbRoute = async (staff, req, res) => {
  needBoss(staff);
  sendJson(res, 200, listBody());
};

/** POST /api/staff/kb/save { id?, icon, title, body, client, staff, site, tr?, retranslate? } */
export const kbSaveRoute = async (staff, req, res) => {
  needBoss(staff);
  const body = await readJson(req);
  const out = await guarded(() => kbSave(staff, body));
  sendJson(res, 200, { id: out.item.id, trError: out.trError, ...listBody() });
};

/** POST /api/staff/kb/delete { id } */
export const kbDeleteRoute = async (staff, req, res) => {
  needBoss(staff);
  const { id } = await readJson(req);
  await guarded(() => kbDelete(id, staff));
  sendJson(res, 200, listBody());
};

/** POST /api/staff/kb/move { id, dir: -1 | 1 } */
export const kbMoveRoute = async (staff, req, res) => {
  needBoss(staff);
  const { id, dir } = await readJson(req);
  await guarded(() => kbMove(id, Number(dir)));
  sendJson(res, 200, listBody());
};

/** POST /api/staff/kb/delivery { price, overtime?, early? } — цены доставки за одну поездку (днём, в другое время, к открытию) */
export const kbDeliveryRoute = async (staff, req, res) => {
  needBoss(staff);
  const { price, overtime, early } = await readJson(req);
  const out = await guarded(() => setDeliveryPrices(staff, { day: price, overtime, early }));
  sendJson(res, 200, { kbUpdated: out.kbUpdated, kbMissing: out.kbMissing, ...listBody() });
};
