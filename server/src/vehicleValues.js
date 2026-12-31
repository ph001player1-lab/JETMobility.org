/**
 * Рыночная оценка техники для баланса («💰 Финансы» → «💼 Баланс»).
 *
 * Счетовод ④ раз в полгода (решение владельца 25.12; было — раз в месяц) ищет в интернете объявления о продаже такой же модели того же года
 * в Таиланде и берёт медиану цен. Одна оценка на пару «модель + год» (у одинаковых машин — одна).
 * Меньше 3 объявлений или год неизвестен — оценка «приблизительно».
 * «Своя оценка» владельца или админа по машине важнее и никогда не перезаписывается.
 * Пробег не учитываем; проданные машины в баланс не входят.
 *
 * Когда: ночью (03:00–06:00 по Бангкоку) — модели, у которых удачной оценке полгода и больше или её
 * ещё нет (новые машины), не больше 40 за ночь. До новой оценки в балансе стоит прежняя. Кнопка
 * «Оценить сейчас» у владельца и админа — то же сразу.
 */

import * as db from './db.js';
import { config } from './config.js';
import { HttpError } from './http.js';
import { listVehicles, keyOf } from './fleetStore.js';
import { isSold } from './sold.js';
import { todayIso } from './dates.js';
import { investorPlateKeys } from './investor.js';
import { AI_WAIT_CODES } from './ai/codes.js';

/** Сколько моделей оценить за ночь и за один проход */
const PER_NIGHT = 40;
const PER_TICK = 5;
const TICK_MS = 15 * 60000;
/** Сколько поисков разрешить на одну модель */
const SEARCHES_PER_MODEL = 4;
const MIN_LISTINGS = 3;
/** Цена объявления, которой можно верить (฿) */
const MIN_PRICE = 3000;
const MAX_PRICE = 30000000;

/** Сколько месяцев оценка считается свежей */
export const VALUE_MONTHS = 6;

const nowIso = (now) => new Date(now).toISOString();
export const monthOf = (now = Date.now()) => todayIso(new Date(now)).slice(0, 7);
const bangkokHour = (now) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: config.timezone, hour: '2-digit', hour12: false }).format(new Date(now))) % 24;

let stmts = null;
function q() {
  if (stmts) return stmts;
  stmts = {
    byMonth: db.raw.prepare('SELECT * FROM vehicle_values WHERE month = ?'),
    latest: db.raw.prepare('SELECT * FROM vehicle_values WHERE month <= ? AND thb IS NOT NULL ORDER BY month DESC'),
    lastMonth: db.raw.prepare('SELECT MAX(month) AS month FROM vehicle_values WHERE month <= ?'),
    fresh: db.raw.prepare('SELECT DISTINCT model_key FROM vehicle_values WHERE month >= ? AND month <= ? AND thb IS NOT NULL'),
    later: db.raw.prepare('SELECT * FROM vehicle_values WHERE month > ? AND thb IS NOT NULL ORDER BY month'),
    put: db.raw.prepare(`INSERT INTO vehicle_values (model_key, month, model, year, thb, n, approx, links, usd, error, at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(model_key, month) DO UPDATE SET model = excluded.model, year = excluded.year, thb = excluded.thb, n = excluded.n,
        approx = excluded.approx, links = excluded.links, usd = COALESCE(vehicle_values.usd, 0) + COALESCE(excluded.usd, 0),
        error = excluded.error, at = excluded.at`),
    own: db.raw.prepare('SELECT * FROM vehicle_value_own'),
    ownPut: db.raw.prepare(`INSERT INTO vehicle_value_own (plate_key, thb, note, by, at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(plate_key) DO UPDATE SET thb = excluded.thb, note = excluded.note, by = excluded.by, at = excluded.at`),
    ownDel: db.raw.prepare('DELETE FROM vehicle_value_own WHERE plate_key = ?'),
    doneToday: db.raw.prepare('SELECT COUNT(*) AS n FROM vehicle_values WHERE at >= ?'),
    monthUsd: db.raw.prepare('SELECT COALESCE(SUM(usd), 0) AS usd, COUNT(*) AS n, SUM(thb IS NOT NULL) AS ok FROM vehicle_values WHERE month = ?')
  };
  return stmts;
}

/* ------------------------------------------------------------ Модели парка */

/** Год выпуска числом (или null) */
export function yearOf(v) {
  const y = Number(String(v ?? '').match(/\b(19[89]\d|20\d\d)\b/)?.[1] || 0);
  return y || null;
}

/** Название модели для поиска: марка + модель («Honda ADV 350»), иначе — название для клиента */
export function modelName(v) {
  const full = `${v.brand || ''} ${v.model || ''}`.replace(/\s+/g, ' ').trim();
  return full || String(v.clientModel || '').trim();
}

/** Ключ пары «модель + год» */
export const modelKey = (name, year) => `${String(name || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}|${year || ''}`;

/** Машины для баланса: не проданные, с названием модели */
function fleet() {
  return listVehicles().filter((v) => v.plate && !isSold(v.plate)).map((v) => {
    const model = modelName(v);
    const year = yearOf(v.year);
    return { id: v.id, plate: v.plate, plateKey: keyOf(v.plate), type: v.type || '', model, year, key: model ? modelKey(model, year) : null };
  });
}

/* ------------------------------------------------------------ Своя оценка */

export function ownValues() {
  return new Map(q().own.all().map((r) => [r.plate_key, { thb: r.thb, note: r.note || '', by: r.by || '', at: r.at }]));
}

/** Своя оценка по машине: пусто или 0 — убрать (снова рыночная) */
export function setOwnValue({ plate, thb, note = '' }, staff, now = Date.now()) {
  const k = keyOf(plate);
  if (!k) throw new HttpError(400, 'bad_plate');
  const sum = Math.round(Number(String(thb ?? '').replace(/[\s,]/g, '')) || 0);
  if (sum < 0 || sum > MAX_PRICE) throw new HttpError(400, 'bad_sum');
  if (!sum) q().ownDel.run(k);
  else q().ownPut.run(k, sum, String(note || '').slice(0, 200), String(staff?.name || staff?.email || '').slice(0, 80), nowIso(now));
  return valueOfPlate(plate, now);
}

/* ------------------------------------------------------------ Стоимость парка */

const parseLinks = (s) => { try { const a = JSON.parse(s || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };

/**
 * Последняя оценка каждой пары «модель + год» на месяц month (включительно). Тогда ещё не оценивали —
 * берём самую раннюю из следующих, с пометкой «приблизительно» (решение владельца 25.12: капитал
 * за ноябрь иначе выходил без техники, −157 116 ฿)
 */
function latestByKey(month) {
  const out = new Map();
  for (const r of q().latest.all(month)) if (!out.has(r.model_key)) out.set(r.model_key, r);
  for (const r of q().later.all(month)) if (!out.has(r.model_key)) out.set(r.model_key, { ...r, approx: 1, later: true });
  return out;
}

/**
 * Стоимость парка на месяц: { month, total, count, own, market, approx, missing, list }.
 * list: [{ plate, model, year, thb, src: 'own'|'market'|null, approx, n, month, links, note }]
 */
export function fleetValue(now = Date.now(), month = monthOf(now)) {
  // Машины инвесторов — не имущество компании: в сумме их нет, показываем отдельной строкой
  const theirs = investorPlateKeys(`${month}-31`);
  const own = ownValues();
  const market = latestByKey(month);
  const list = fleet().map((v) => {
    const o = own.get(v.plateKey);
    if (o) return { plate: v.plate, model: v.model, year: v.year, thb: o.thb, src: 'own', approx: false, n: 0, month: o.at.slice(0, 7), links: [], note: o.note, by: o.by };
    const m = v.key ? market.get(v.key) : null;
    if (m) return { plate: v.plate, model: v.model, year: v.year, thb: m.thb, src: 'market', approx: Boolean(m.approx), later: Boolean(m.later), n: m.n, month: m.month, links: parseLinks(m.links), note: '' };
    return { plate: v.plate, model: v.model, year: v.year, thb: 0, src: null, approx: false, n: 0, month: null, links: [], note: '' };
  }).sort((a, b) => b.thb - a.thb || a.plate.localeCompare(b.plate));
  const outside = list.filter((x) => theirs.has(keyOf(x.plate)));
  for (const x of outside) x.investor = true;
  const mine = list.filter((x) => !x.investor);
  const valued = mine.filter((x) => x.src);
  return {
    month,
    total: valued.reduce((s, x) => s + x.thb, 0),
    count: valued.length,
    own: valued.filter((x) => x.src === 'own').length,
    market: valued.filter((x) => x.src === 'market').length,
    approx: valued.filter((x) => x.approx).length,
    // Оценены позже этого месяца
    later: valued.filter((x) => x.later).length,
    missing: mine.length - valued.length,
    investors: { count: outside.length, total: outside.reduce((s, x) => s + x.thb, 0) },
    // Месяц самой свежей рыночной оценки (для подписи «рыночная оценка, MM.YYYY»)
    estimated: valued.filter((x) => x.src === 'market').map((x) => x.month).sort().pop() || null,
    list
  };
}

/** Оценка одной машины (строка в карточке машины) */
export function valueOfPlate(plate, now = Date.now()) {
  const k = keyOf(plate);
  return fleetValue(now).list.find((x) => keyOf(x.plate) === k) || null;
}

/* ------------------------------------------------------------ Оценка через ИИ */

const VALUE_SYSTEM = `You estimate the current used-market price in Thailand of one vehicle model for a rental company in Phuket.
Search the web for listings of used vehicles for sale in Thailand of exactly this model (and this model year if given):
Thai classified and dealer sites, motorbike and car marketplaces. Prefer listings from the last 6 months.
Collect up to 8 real listings with an asking price. Convert every price to Thai baht (THB). Skip rental offers,
new-vehicle prices from the manufacturer, parts and listings of a different model or engine size.
If there are no listings for the exact year, you may use the nearest years (±1) and say so in "note".
Never invent listings or prices: if you found nothing, return an empty list.`;

const VALUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['listings', 'note'],
  properties: {
    listings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['price_thb', 'year', 'url', 'title'],
        properties: {
          price_thb: { type: 'integer', description: 'Asking price in THB' },
          year: { type: 'integer', description: 'Model year of the listed vehicle, 0 if not shown' },
          url: { type: 'string', description: 'Link to the listing' },
          title: { type: 'string', description: 'Listing title, short' }
        }
      }
    },
    note: { type: 'string', description: 'One short sentence: what was found (e.g. years used)' }
  }
};

async function aiEstimate({ model, year, type }) {
  const { askStructured } = await import('./ai/claude.js');
  const what = `${model}${year ? `, model year ${year}` : ''}${type ? ` (${type})` : ''}`;
  const { result, usd } = await askStructured({
    system: VALUE_SYSTEM,
    content: [{ type: 'text', text: `Vehicle: ${what}. Find used listings for sale in Thailand and their prices in THB.` }],
    schema: VALUE_SCHEMA, purpose: 'vehicle_value', bot: 'ledger', effort: 'medium', staff: null,
    webSearch: { maxUses: SEARCHES_PER_MODEL }
  });
  return { ...(result || {}), usd };
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return 0;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/** Ответ ИИ → { thb, n, approx, links } (цены проверены, медиана — наша) */
export function cleanEstimate(r, year) {
  const listings = (Array.isArray(r?.listings) ? r.listings : [])
    .map((x) => ({ thb: Math.round(Number(x?.price_thb) || 0), year: Number(x?.year) || 0, url: String(x?.url || '').slice(0, 400), title: String(x?.title || '').slice(0, 120) }))
    .filter((x) => x.thb >= MIN_PRICE && x.thb <= MAX_PRICE && /^https?:\/\//.test(x.url));
  if (!listings.length) return { thb: null, n: 0, approx: true, links: [], note: String(r?.note || '').slice(0, 200) };
  return {
    thb: Math.round(median(listings.map((x) => x.thb)) / 100) * 100,
    n: listings.length,
    approx: listings.length < MIN_LISTINGS || !year,
    links: listings.slice(0, 8),
    note: String(r?.note || '').slice(0, 200)
  };
}

/** Месяц, с которого оценка ещё свежая: в декабре — с июля, июньская уже старая */
const freshFrom = (month) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - VALUE_MONTHS, 1)).toISOString().slice(0, 7);
};

/** Пары «модель + год», которым нужна оценка: удачной за полгода нет, а в этом месяце не искали (или была ошибка в прошлые дни) */
export function needEstimate(now = Date.now(), { retryToday = false } = {}) {
  const month = monthOf(now);
  const today = todayIso(new Date(now));
  const done = new Map(q().byMonth.all(month).map((r) => [r.model_key, r]));
  const fresh = new Set(q().fresh.all(freshFrom(month), month).map((r) => r.model_key));
  const own = ownValues();
  const out = new Map();
  for (const v of fleet()) {
    if (!v.key || own.has(v.plateKey) || out.has(v.key) || fresh.has(v.key)) continue;
    const row = done.get(v.key);
    // Ошибка — повторяем на следующую ночь (или сразу по кнопке); объявлений нет — в следующем месяце: каждый поиск платный
    if (row && !(row.error && (retryToday || (row.error !== 'no_listings' && todayIso(new Date(row.at)) !== today)))) continue;
    out.set(v.key, { key: v.key, model: v.model, year: v.year, type: v.type });
  }
  return [...out.values()];
}

const STATUS_KEY = 'vehicle_values_status';
export function valuesStatus() {
  try { return JSON.parse(db.getSetting(STATUS_KEY) || 'null'); } catch { return null; }
}

/** Ошибки, при которых дальше в этот раз не идём (ключ, лимит, бот выключен, поиск недоступен) */
const STOP_CODES = new Set([...AI_WAIT_CODES, 'ai_bad_key', 'ai_bad_request', 'ai_busy', 'ai_unreachable']);

let running = false;

/**
 * Оценить до limit пар «модель + год». ai — для тестов: { estimate({ model, year, type }) }.
 * Возвращает { done, errors, error, left }.
 */
export async function estimateNow(now = Date.now(), { limit = PER_TICK, ai = {}, retryToday = false } = {}) {
  if (running) return { done: 0, errors: 0, error: 'busy', left: needEstimate(now).length };
  running = true;
  const month = monthOf(now);
  const out = { done: 0, errors: 0, error: null, left: 0 };
  try {
    const todo = needEstimate(now, { retryToday });
    for (const m of todo.slice(0, limit)) {
      try {
        const r = await (ai.estimate || aiEstimate)(m);
        const e = cleanEstimate(r, m.year);
        q().put.run(m.key, month, m.model, m.year, e.thb, e.n, e.approx ? 1 : 0, JSON.stringify(e.links), Number(r?.usd) || 0,
          e.thb ? null : 'no_listings', nowIso(now));
        out.done += 1;
      } catch (err) {
        const code = err?.code || 'error';
        const detail = String(err?.detail || err?.message || code).slice(0, 300);
        out.errors += 1;
        out.error = { code, detail };
        // Ключ, лимит, выключенный бот или недоступный поиск — строку не пишем: модель оценим, когда починят
        if (STOP_CODES.has(code)) break;
        q().put.run(m.key, month, m.model, m.year, null, 0, 1, '[]', 0, detail, nowIso(now));
      }
    }
    out.left = needEstimate(now).length;
  } finally {
    running = false;
    db.setSetting(STATUS_KEY, JSON.stringify({ at: nowIso(now), ...out }));
  }
  return out;
}

/** Сводка для карточки Счетовода: оценено за месяц (в этом не оценивали — за последний, когда оценивали), расход, последняя ошибка */
export function valuesSummary(now = Date.now()) {
  const month = q().lastMonth.get(monthOf(now))?.month || monthOf(now);
  const m = q().monthUsd.get(month);
  return { month, models: m.n || 0, ok: m.ok || 0, usd: Math.round((m.usd || 0) * 100) / 100, left: needEstimate(now).length, status: valuesStatus() };
}

/* ------------------------------------------------------------ Расписание */

async function tick(now = Date.now()) {
  const h = bangkokHour(now);
  if (h < 3 || h >= 6) return null;
  // Не больше 40 оценок за ночь
  const since = new Date(now - 6 * 3600000).toISOString();
  const left = PER_NIGHT - q().doneToday.get(since).n;
  if (left <= 0 || !needEstimate(now).length) return null;
  const { aiAllowed } = await import('./itSettings.js');
  if (!aiAllowed('vehicle_value').ok) return null;
  return estimateNow(now, { limit: Math.min(PER_TICK, left) });
}

export function startVehicleValues() {
  setInterval(() => { tick().catch((err) => console.error('Vehicle values tick failed:', err?.message || err)); }, TICK_MS).unref?.();
}
