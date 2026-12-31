/**
 * ============================================================================
 * Маркетинг: источники клиентов и сквозная аналитика
 * ============================================================================
 * Источник — канал, откуда приходят клиенты: сайт, соцсеть, реклама, Google
 * Карты, WhatsApp владельца, агент-частник, партнёр... Их заводит и настраивает
 * админ (или тот, кому открыт «Маркетинг: меняет») и ставит на карту по сетке.
 *
 * У каждого источника свой код (code, внутренний — по нему заявки, чаты и комиссии; после создания
 * не меняется) и короткий код для ссылок (short, например k7m — без имени агента: решение владельца
 * 24.12, клиентов отпугивало «ref=phuketnick»). Он попадает в заявку:
 *   - сайт: https://jetmobility.org/k7m (код помнится 30 дней);
 *   - Telegram-бот: https://jetmobility.org/t/k7m → t.me/<бот>?start=ref_k7m;
 *   - WhatsApp: https://jetmobility.org/w/k7m → wa.me с текстом «… Code: K7M».
 * Прежние ссылки (?ref=КОД, start=ref_КОД, «[ref:КОД]») работают как раньше.
 * Заявка с сайта без кода относится к сайту по домену.
 * Дальше заявка → клиент в CRM (по телефону) → брони и аренды → выручка.
 * Расходы: бюджет в месяц или комиссия от выручки. Для каналов, которые
 * система не видит (например, личный WhatsApp владельца), — ручные цифры за месяц.
 * ============================================================================
 */

import { lineKey } from './waLine.js';
import { randomInt } from 'node:crypto';
import * as db from './db.js';
import { requestOutcomes, requestRentals } from './crm.js';
import { tg, telegramEnabled } from './telegram/api.js';
import { siteStats, siteSummary, sitePeople } from './siteStats.js';
import { wixSummary } from './wixStats.js';

const DAY_MS = 86400000;
const BANGKOK_MS = 7 * 3600000;
export const GRID = { cols: 25, rows: 18, cell: 40 };
// Офис на карте — восток острова, между Пхукет-Тауном и Талангом
export const HQ = { x: 572, y: 375 };

export const KINDS = {
  site: 'Сайт',
  social: 'Соцсеть',
  ads: 'Реклама',
  maps: 'Google Карты',
  messenger: 'Мессенджер или телефон',
  agent: 'Агент-частник',
  partner: 'Партнёр: отель, компания',
  agency: 'Агентство или маркетолог',
  word: 'Сарафан',
  other: 'Другое'
};
export const CHANNELS = ['site', 'tg', 'wa', 'ig', 'fb'];
const COST_TYPES = ['none', 'budget', 'commission'];
export const REF_DAYS = [0, 30, 60, 90, 180, 365];
// Агент и партнёр важнее рекламы и соцсетей: их клиент остаётся за ними
const isAgentKind = (kind) => kind === 'agent' || kind === 'partner';
// Реклама, которую ведёт агент (источник привязан к агенту), — тоже его клиент: сайт её не перебивает
const isAgentLike = (s) => Boolean(s) && (isAgentKind(s.kind) || Boolean(s.agentSourceId));

const q = {
  all: db.raw.prepare('SELECT * FROM marketing_sources ORDER BY id'),
  byId: db.raw.prepare('SELECT * FROM marketing_sources WHERE id = ?'),
  byCode: db.raw.prepare('SELECT * FROM marketing_sources WHERE code = ?'),
  byShort: db.raw.prepare('SELECT * FROM marketing_sources WHERE short = ?'),
  noShort: db.raw.prepare("SELECT id FROM marketing_sources WHERE short IS NULL OR short = ''"),
  setShort: db.raw.prepare('UPDATE marketing_sources SET short = ? WHERE id = ?'),
  setRequestHeard: db.raw.prepare('UPDATE requests SET source_ref = COALESCE(source_ref, ?), heard_from = COALESCE(heard_from, ?) WHERE id = ?'),
  insert: db.raw.prepare(`INSERT INTO marketing_sources (name, kind, code, host, contact, channels, cost_type, cost_value, badge, color, notes, col, row, active,
    own_price, can_advance, payout_to, agent_source_id, created_at, updated_at)
    VALUES (@name, @kind, @code, @host, @contact, @channels, @cost_type, @cost_value, @badge, @color, @notes, @col, @row, @active,
    @own_price, @can_advance, @payout_to, @agent_source_id, @at, @at)`),
  update: db.raw.prepare(`UPDATE marketing_sources SET name = @name, kind = @kind, code = @code, host = @host, contact = @contact, channels = @channels,
    cost_type = @cost_type, cost_value = @cost_value, badge = @badge, color = @color, notes = @notes, active = @active,
    own_price = @own_price, can_advance = @can_advance, payout_to = @payout_to, agent_source_id = @agent_source_id, updated_at = @at WHERE id = @id`),
  // Источники, привязанные к агенту (его реклама): их заявки — тоже его
  linked: db.raw.prepare('SELECT code FROM marketing_sources WHERE agent_source_id = (SELECT id FROM marketing_sources WHERE code = ?)'),
  linkedTo: db.raw.prepare('SELECT * FROM marketing_sources WHERE agent_source_id = ? ORDER BY id'),
  unlink: db.raw.prepare('UPDATE marketing_sources SET agent_source_id = NULL WHERE agent_source_id = ?'),
  // Объявление, с которого клиент написал в WhatsApp (карточка «Реклама в Instagram/Facebook» в первом сообщении)
  brands: db.raw.prepare("SELECT DISTINCT model FROM catalog_models WHERE model IS NOT NULL AND model != ''"),
  chatAd: db.raw.prepare('SELECT * FROM chat_ads WHERE chat_key = ?'),
  setChatAd: db.raw.prepare(`INSERT INTO chat_ads (chat_key, app, source, ad_id, title, body, url, first_at, at, n)
    VALUES (@chat_key, @app, @source, @ad_id, @title, @body, @url, @at, @at, 1)
    ON CONFLICT(chat_key) DO UPDATE SET app = COALESCE(excluded.app, app), source = COALESCE(excluded.source, source),
      ad_id = COALESCE(excluded.ad_id, ad_id), title = COALESCE(excluded.title, title), body = COALESCE(excluded.body, body),
      url = COALESCE(excluded.url, url), at = excluded.at, n = n + 1`),
  adStats: db.raw.prepare(`SELECT a.ad_id, MAX(a.title) title, MAX(a.app) app, COUNT(*) chats, MIN(a.first_at) first_at, MAX(a.at) last_at
    FROM chat_ads a JOIN chat_refs r ON r.chat_key = a.chat_key AND r.code = ? WHERE a.first_at >= ? AND a.first_at <= ? GROUP BY a.ad_id ORDER BY chats DESC LIMIT 20`),
  payoutTo: db.raw.prepare('UPDATE marketing_sources SET payout_to = ?, updated_at = ? WHERE id = ?'),
  place: db.raw.prepare('UPDATE marketing_sources SET col = ?, row = ?, updated_at = ? WHERE id = ?'),
  remove: db.raw.prepare('DELETE FROM marketing_sources WHERE id = ?'),
  visit: db.raw.prepare(`INSERT INTO marketing_visits (day, code, n) VALUES (?, ?, 1)
    ON CONFLICT(day, code) DO UPDATE SET n = n + 1`),
  visits: db.raw.prepare('SELECT code, SUM(n) n FROM marketing_visits WHERE day >= ? AND day <= ? GROUP BY code'),
  pageViews: db.raw.prepare("SELECT day, host, SUM(requests - bot_requests) n FROM web_traffic WHERE category = 'pages' AND day >= ? AND day <= ? GROUP BY day, host"),
  visitsByDay: db.raw.prepare('SELECT day, code, n FROM marketing_visits WHERE day >= ? AND day <= ?'),
  requestsFull: db.raw.prepare(`SELECT id, created_at, taken_at, channel, status, client_name, model, source_ref, site_host, heard_from, kind, client_chat_id, archived_at, date_from, date_to
    FROM requests WHERE created_at >= ? AND created_at <= ? AND (kind IS NULL OR kind != 'question' OR source_ref IS NOT NULL) AND merged_into IS NULL AND (sender IS NULL OR sender NOT IN ('staff', 'b2b')) ORDER BY id DESC`),
  manual: db.raw.prepare('SELECT * FROM marketing_manual WHERE month = ?'),
  setManual: db.raw.prepare(`INSERT INTO marketing_manual (source_id, month, leads, paid, revenue) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(source_id, month) DO UPDATE SET leads = excluded.leads, paid = excluded.paid, revenue = excluded.revenue`),
  setChatRef: db.raw.prepare(`INSERT INTO chat_refs (chat_key, code, at) VALUES (?, ?, ?)
    ON CONFLICT(chat_key) DO UPDATE SET code = excluded.code, at = excluded.at`),
  chatRef: db.raw.prepare('SELECT code, at FROM chat_refs WHERE chat_key = ?'),
  chatsByCode: db.raw.prepare('SELECT COUNT(*) n FROM chat_refs WHERE code = ? AND at >= ? AND at <= ?'),
  // Диалоги: переписки, начатые по ссылке или с рекламы источника (метка в первом сообщении)
  dialogs: db.raw.prepare('SELECT code, COUNT(*) n FROM chat_refs WHERE at >= ? AND at <= ? GROUP BY code'),
  // С какого дня есть счётчики: до этого дня в таблице «—»
  visitsSince: db.raw.prepare('SELECT MIN(day) d FROM marketing_visits'),
  dialogsSince: db.raw.prepare('SELECT MIN(at) d FROM chat_refs'),
  // Вопросы («Связаться с менеджером») — не заявки: в статистику не идут. Кроме вопроса с меткой
  // источника (реклама, ссылка агента), если у того же клиента нет заявки, — leadRows()
  requests: db.raw.prepare(`SELECT id, created_at, channel, status, source_ref, site_host, heard_from, kind, client_chat_id, archived_at FROM requests
    WHERE created_at >= ? AND (kind IS NULL OR kind != 'question' OR source_ref IS NOT NULL) AND merged_into IS NULL AND (sender IS NULL OR sender NOT IN ('staff', 'b2b')) ORDER BY id`)
};

/**
 * Обращения для статистики: заявки и вопросы клиентов с меткой источника. Клиент пришёл с рекламы
 * и задал вопрос менеджеру, заявку не оформил — это тоже обращение из рекламы (21.12,
 * случай #105). У того же клиента есть и заявка — вопрос второй раз не считаем.
 */
export function leadRows(rows) {
  const chats = new Set(rows.filter((r) => r.kind !== 'question' && r.client_chat_id).map((r) => String(r.client_chat_id)));
  return rows.filter((r) => r.kind !== 'question' || (r.source_ref && !(r.client_chat_id && chats.has(String(r.client_chat_id)))));
}

// Стартовый список (по словам владельца); агентов-частников админ добавляет сам
if (db.getSetting('marketing_seeded') !== '1') {
  const at = new Date().toISOString();
  const seed = [
    { name: 'jetmobility.org', kind: 'site', code: 'jetmobility', host: 'jetmobility.org', channels: ['site', 'tg', 'wa'], col: 12, row: 9 },
    { name: 'kokoncar.com', kind: 'site', code: 'kokoncar', host: 'kokoncar.com', channels: ['site', 'tg', 'wa'], col: 13, row: 6 },
    { name: 'WhatsApp владельца', kind: 'messenger', code: 'ownerwa', contact: 'Владелец', channels: ['wa'], badge: 'WA', color: '#25d366', col: 13, row: 3 },
    { name: 'Google Карты', kind: 'maps', code: 'gmaps', channels: ['site', 'wa'], col: 10, row: 16 },
    { name: 'Страница Facebook', kind: 'social', code: 'facebook', channels: ['fb'], badge: 'FB', color: '#4b7bec', col: 5, row: 10 },
    { name: 'Страница Instagram', kind: 'social', code: 'instagram', channels: ['ig'], badge: 'IG', color: '#e2557d', col: 6, row: 7 }
  ];
  for (const s of seed) {
    q.insert.run({
      name: s.name, kind: s.kind, code: s.code, host: s.host || null, contact: s.contact || null, channels: JSON.stringify(s.channels),
      cost_type: 'none', cost_value: 0, badge: s.badge || null, color: s.color || null, notes: null, col: s.col, row: s.row, active: 1,
      own_price: 1, can_advance: 1, payout_to: null, at
    });
  }
  db.setSetting('marketing_seeded', '1');
}

export class MarketingError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const parseJson = (text, fallback) => {
  try {
    return JSON.parse(text) ?? fallback;
  } catch {
    return fallback;
  }
};

const rowOf = (r) => r && {
  id: r.id, name: r.name, kind: r.kind, code: r.code, short: r.short || '', host: r.host || '', contact: r.contact || '',
  channels: parseJson(r.channels, []).filter((c) => CHANNELS.includes(c)),
  costType: r.cost_type, costValue: r.cost_value || 0, badge: r.badge || '', color: r.color || '', notes: r.notes || '',
  col: r.col, row: r.row, active: Boolean(r.active),
  // Агент: «Своя цена» брони, аванс комиссии до конца аренды, куда переводить комиссию
  ownPrice: r.own_price !== 0, canAdvance: r.can_advance !== 0, payoutTo: r.payout_to || '',
  // Реклама, которую ведёт агент: заявки и комиссия — его (решение владельца 18.12)
  agentSourceId: r.agent_source_id || null
};

/** Источник по коду — внутреннему (phuketnick) или короткому из ссылки (k7m). Хранить везде — только source.code */
export function sourceByCode(code) {
  const c = String(code || '').toLowerCase();
  return rowOf(q.byCode.get(c) || (isShort(c) ? q.byShort.get(c) : null));
}
export const sourceById = (id) => rowOf(q.byId.get(Number(id) || 0));
export const allSources = () => q.all.all().map(rowOf);
/** Ссылки источника: сайт, Telegram-бот, WhatsApp (для кабинета агента) */
export const sourceLinks = (s) => linksOf(s, marketingSettings());
const validCode = (code) => /^[a-z0-9_-]{3,24}$/.test(code);

/* ---------------------------------------------------- Короткий код ссылки */

// Буква-цифра-буква без похожих (i, l, o, 0, 1): легко прочитать и набрать, и это никогда не слово, не раздел сайта
// и не госномер
const SHORT_LETTERS = 'abcdefghjkmnpqrstuvwxyz';
const SHORT_DIGITS = '23456789';
const isShort = (v) => /^[a-hjkmnp-z][2-9][a-hjkmnp-z]$/.test(v);
const pick = (s) => s[randomInt(s.length)];

function newShort() {
  for (let i = 0; i < 1000; i++) {
    const v = pick(SHORT_LETTERS) + pick(SHORT_DIGITS) + pick(SHORT_LETTERS);
    if (!q.byShort.get(v) && !q.byCode.get(v)) return v;
  }
  throw new Error('no free short codes');
}

/** Источники без короткого кода (первый запуск после обновления) — выдать */
export function ensureShorts() {
  for (const r of q.noShort.all()) q.setShort.run(newShort(), r.id);
}
ensureShorts();

/** Источник по адресу короткой ссылки: только короткий код и только включённый источник */
export function sourceByShort(short) {
  const v = String(short || '').toLowerCase();
  const s = isShort(v) ? rowOf(q.byShort.get(v)) : null;
  return s?.active ? s : null;
}

/**
 * Коды заявок агента: его собственный и источников, привязанных к нему (его реклама) — JSON-массив
 * для «source_ref IN (SELECT value FROM json_each(?))»: кабинет, комиссия, свои клиенты
 */
export function agentCodes(code) {
  const own = String(code || '').toLowerCase();
  return JSON.stringify([own, ...q.linked.all(own).map((r) => r.code)]);
}

/** Источник, которому засчитывается заявка: привязанный к агенту — агент, иначе он сам */
export function creditedSource(code) {
  const s = sourceByCode(code);
  if (!s?.agentSourceId) return s;
  return sourceById(s.agentSourceId) || s;
}

/** Источники, привязанные к агенту (его реклама) — для кабинета и карточки агента */
export const linkedSources = (agentSourceId) => q.linkedTo.all(Number(agentSourceId) || 0).map(rowOf);

/* --------------------------------------------------------------- Настройки */

/** Какие каналы ведёт ИИ-бот и данные для ссылок (номер WhatsApp, имя Telegram-бота) */
export function marketingSettings() {
  const saved = parseJson(db.getSetting('marketing_settings') || 'null', {}) || {};
  return {
    bots: { tg: true, wa: false, ig: false, fb: false, ...(saved.bots || {}) },
    // Сколько дней помнить код ссылки; 0 — бессрочно (так решил владелец)
    refDays: REF_DAYS.includes(saved.refDays) ? saved.refDays : 0,
    waNumber: saved.waNumber || '',
    tgBot: saved.tgBot || db.getSetting('tg_bot_username') || '',
    siteHost: saved.siteHost || 'jetmobility.org'
  };
}

export function saveSettings(input) {
  const cur = marketingSettings();
  const bots = { ...cur.bots };
  for (const c of ['tg', 'wa', 'ig', 'fb']) if (typeof input.bots?.[c] === 'boolean') bots[c] = input.bots[c];
  const days = Number(input.refDays);
  const next = {
    bots,
    refDays: input.refDays !== undefined && REF_DAYS.includes(days) ? days : cur.refDays,
    waNumber: input.waNumber !== undefined ? String(input.waNumber).replace(/\D/g, '').slice(0, 15) : cur.waNumber,
    tgBot: input.tgBot !== undefined ? String(input.tgBot).replace(/^@/, '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 40) : cur.tgBot,
    siteHost: ['jetmobility.org', 'kokoncar.com'].includes(input.siteHost) ? input.siteHost : cur.siteHost
  };
  db.setSetting('marketing_settings', JSON.stringify(next));
  return next;
}

// Имя Telegram-бота — один раз у самого Telegram, чтобы собирать ссылки t.me
let botNameAsked = false;
function learnBotName() {
  if (botNameAsked || !telegramEnabled || db.getSetting('tg_bot_username')) return;
  botNameAsked = true;
  tg('getMe').then((me) => { if (me?.username) db.setSetting('tg_bot_username', me.username); }).catch(() => {});
}

// Короткие адреса (/k7m, /t/k7m, /w/k7m) отдаёт наш сайт (site/index.js); kokoncar.com живёт на Wix — там ?ref=
const SHORT_HOST = 'jetmobility.org';

/** Ссылки источника для клиентов: сайт, Telegram-бот, WhatsApp — короткие, без имени агента */
function linksOf(s, settings) {
  const host = s.kind === 'site' && s.host ? s.host : settings.siteHost;
  const code = s.short || s.code;
  return {
    site: host === SHORT_HOST && s.short ? `https://${host}/${code}` : `https://${host}/?ref=${code}`,
    tg: settings.tgBot ? (s.short ? `https://${SHORT_HOST}/t/${code}` : `https://t.me/${settings.tgBot}?start=ref_${code}`) : null,
    wa: settings.waNumber ? (s.short ? `https://${SHORT_HOST}/w/${code}` : waTarget(s, settings)) : null
  };
}
const waTarget = (s, settings) => `https://wa.me/${settings.waNumber}?text=${encodeURIComponent(`Hello! I'd like to rent a vehicle. ${s.short ? `Code: ${s.short.toUpperCase()}` : `[ref:${s.code}]`}`)}`;

/** Куда ведёт короткая ссылка /t/k7m или /w/k7m; null — кода нет или бот не настроен */
export function shortTarget(via, short) {
  const s = sourceByShort(short);
  const settings = marketingSettings();
  if (!s) return null;
  if (via === 't') return settings.tgBot ? `https://t.me/${settings.tgBot}?start=ref_${s.short}` : null;
  return settings.waNumber ? waTarget(s, settings) : null;
}

/* ------------------------------------------------------------- Изменения */

// Кириллица → латиница для кода ссылки («Агент Сергей» → agentsergey)
const TRANSLIT = Object.fromEntries('а:a б:b в:v г:g д:d е:e ё:e ж:zh з:z и:i й:y к:k л:l м:m н:n о:o п:p р:r с:s т:t у:u ф:f х:h ц:ts ч:ch ш:sh щ:sch ъ: ы:y ь: э:e ю:yu я:ya'
  .split(' ').map((pair) => pair.split(':')));

function slugCode(name) {
  const base = String(name || '').toLowerCase().replace(/^https?:\/\//, '').replace(/[а-яё]/g, (ch) => TRANSLIT[ch] ?? '')
    .replace(/[^a-z0-9]+/g, '').slice(0, 14);
  let code = base.length >= 3 ? base : `src${Math.random().toString(36).slice(2, 7)}`;
  for (let i = 2; q.byCode.get(code); i++) code = `${base || 'src'}${i}`;
  return code;
}

/** Создать или изменить источник */
export function saveSource(input) {
  const name = String(input.name || '').trim().slice(0, 60);
  if (!name) throw new MarketingError('name_required');
  const kind = KINDS[input.kind] ? input.kind : 'other';
  const old = input.id ? rowOf(q.byId.get(Number(input.id))) : null;
  if (input.id && !old) throw new MarketingError('not_found');
  // Код после создания не меняется: по нему записаны заявки, чаты, переходы и комиссии — со сменой они
  // отвязались бы от источника. Клиенты его не видят, в ссылках — короткий код
  let code = old?.code || String(input.code ?? '').trim().toLowerCase();
  if (!code) code = slugCode(name);
  if (!validCode(code)) throw new MarketingError('invalid_code');
  if (!old && (q.byCode.get(code) || q.byShort.get(code))) throw new MarketingError('code_taken');
  const costType = COST_TYPES.includes(input.costType) ? input.costType : 'none';
  // «Агент» у рекламы: её ведёт агент — заявки и комиссия ему (только агент или партнёр, не сам источник)
  let agentSourceId = input.agentSourceId === undefined ? old?.agentSourceId || null : Number(input.agentSourceId) || null;
  if (kind !== 'ads') agentSourceId = null;
  if (agentSourceId) {
    const agent = sourceById(agentSourceId);
    if (!agent || !isAgentKind(agent.kind) || agent.id === old?.id) throw new MarketingError('bad_agent');
  }
  const costValue = Math.max(0, Math.min(costType === 'commission' ? 100 : 1e9, Number(input.costValue) || 0));
  const row = {
    name, kind, code,
    host: kind === 'site' ? String(input.host || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').slice(0, 80) || null : null,
    contact: String(input.contact || '').trim().slice(0, 120) || null,
    channels: JSON.stringify((Array.isArray(input.channels) ? input.channels : []).filter((c) => CHANNELS.includes(c))),
    cost_type: costType, cost_value: costType === 'none' ? 0 : costValue,
    badge: String(input.badge || '').trim().slice(0, 3) || null,
    color: /^#[0-9a-f]{6}$/i.test(input.color || '') ? input.color : null,
    notes: String(input.notes || '').trim().slice(0, 1000) || null,
    active: input.active === false ? 0 : 1,
    own_price: (input.ownPrice ?? old?.ownPrice ?? true) === false ? 0 : 1,
    can_advance: (input.canAdvance ?? old?.canAdvance ?? true) === false ? 0 : 1,
    payout_to: (input.payoutTo === undefined ? old?.payoutTo : String(input.payoutTo || '').trim().slice(0, 300)) || null,
    agent_source_id: agentSourceId,
    at: new Date().toISOString()
  };
  let id = old?.id;
  if (old) q.update.run({ ...row, id: old.id });
  else {
    id = Number(q.insert.run({ ...row, col: null, row: null }).lastInsertRowid);
    q.setShort.run(newShort(), id);
  }
  if (input.manual && typeof input.manual === 'object') setManual(id, input.manual);
  return id;
}

/** Куда переводить комиссию — агент пишет сам в кабинете (админ — в карточке источника) */
export function setPayoutTo(id, text) {
  q.payoutTo.run(String(text || '').trim().slice(0, 300) || null, new Date().toISOString(), Number(id) || 0);
}

export function placeSource(id, col, row) {
  const s = rowOf(q.byId.get(Number(id)));
  if (!s) throw new MarketingError('not_found');
  const c = Math.round(Number(col));
  const r = Math.round(Number(row));
  if (!(c >= 0 && c < GRID.cols && r >= 0 && r < GRID.rows)) throw new MarketingError('bad_cell');
  q.place.run(c, r, new Date().toISOString(), s.id);
}

export function deleteSource(id) {
  if (!q.byId.get(Number(id))) throw new MarketingError('not_found');
  // Агента удалили — его реклама остаётся, но уже ничья
  q.unlink.run(Number(id));
  q.remove.run(Number(id));
}

const monthOf = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 7);

/** Ручные цифры за текущий месяц (для каналов, которые система не видит сама) */
function setManual(id, m) {
  const n = (v) => Math.max(0, Math.round(Number(v) || 0));
  q.setManual.run(id, monthOf(Date.now()), n(m.leads), n(m.paid), n(m.revenue));
}

/* ------------------------------------------------- Метки заявок и переходы */

/** Переход по реферальной ссылке (с сайта, один раз за посещение) */
export function countVisit(code) {
  const s = sourceByCode(code);
  if (!s || !s.active) return false;
  q.visit.run(new Date(Date.now() + BANGKOK_MS).toISOString().slice(0, 10), s.code);
  return true;
}

/** Код из первого сообщения боту: «/start ref_КОД» (Telegram), «Code: K7M» или «[ref:КОД]» (WhatsApp) */
export function refFromText(text) {
  return refsFromText(text)[0] || null;
}

// «Code: K7M» (по-русски «Код: K7M» и т. д.); с сайта — несколько через пробел: «Code: J4B K7M»
const CODE_LINE = /(?:^|[^\p{L}])(?:code|код|代码|รหัส)\s*[:：]\s*([a-z0-9]{3}(?:[ \t]+[a-z0-9]{3})*)(?![\p{L}\p{N}-])/giu;

/**
 * Все коды из сообщения по порядку: сайт пишет «Code: сайт агент…» (от старого к новому), прежние
 * ссылки — «[ref:сайт] [ref:агент]». Возвращает внутренние коды источников (source.code)
 */
export function refsFromText(text) {
  const v = String(text || '');
  // Telegram: в ссылке помещается одно слово, поэтому коды сайта и агента — через «-» («/start ref_b4k-k7m»)
  const hits = [...v.matchAll(/(?:^\/start\s+ref_|\[?\bref[:_#\s-]+)([a-z0-9_-]{3,24})/gi)]
    .map((m) => ({ at: m.index, codes: sourceByCode(m[1]) ? [m[1]] : m[1].split('-').filter((c) => isShort(c.toLowerCase())) }));
  // Короткая метка — только настоящий короткий код источника: «Code: 831» или «код: abc» о другом
  for (const m of v.matchAll(CODE_LINE)) hits.push({ at: m.index, codes: m[1].split(/\s+/).filter((c) => isShort(c.toLowerCase())) });
  const out = [];
  for (const c of hits.sort((a, b) => a.at - b.at).flatMap((h) => h.codes)) {
    const code = sourceByCode(c)?.code;
    if (code && !out.includes(code)) out.push(code);
  }
  return out;
}

/*
 * Клиент стёр из сообщения метку («[ref:kokoncar]», «Code: B4K»), но сам текст кнопки оставил.
 * Тексты кнопок на сайтах разные — по ним видно, какой это сайт (тест сверяет их с web/site/i18n.js).
 * «model» — после начала должна идти марка из каталога: «interested in renting a scooter» пишут и сами
 */
const SITE_TEXTS = [
  { host: 'kokoncar.com', re: /^hello! i am interested in renting (.+)/i, model: true },
  { host: 'kokoncar.com', re: /^hello! i am looking for a model similar to (.+)/i, model: true },
  { host: 'kokoncar.com', re: /^hello! i['’]d like to rent a vehicle\b/i },
  { host: 'jetmobility.org', re: /^hello! i am interested in renting a vehicle\b/i },
  { host: 'jetmobility.org', re: /^hello! i am interested in (.+)/i, model: true },
  { host: 'jetmobility.org', re: /^hello! what vehicles are available\?/i },
  { host: 'jetmobility.org', re: /^здравствуйте! интересует аренда транспорта/iu },
  { host: 'jetmobility.org', re: /^здравствуйте! интересует (.+)/iu, model: true },
  { host: 'jetmobility.org', re: /^здравствуйте! какой транспорт сейчас свободен\?/iu },
  { host: 'jetmobility.org', re: /^สวัสดี สนใจเช่ารถ/u },
  { host: 'jetmobility.org', re: /^สวัสดี สนใจ (.+)/u, model: true },
  { host: 'jetmobility.org', re: /^สวัสดี ตอนนี้มีรถว่างรุ่นไหนบ้าง/u },
  { host: 'jetmobility.org', re: /^您好！我想租车/u },
  { host: 'jetmobility.org', re: /^您好！我对 (.+?) 感兴趣/u, model: true },
  { host: 'jetmobility.org', re: /^您好！我想租 (.+)/u, model: true },
  { host: 'jetmobility.org', re: /^您好！目前有哪些车辆可租/u }
];
const brandWord = (v) => String(v || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)[0] || '';
/** Код сайта по тексту его кнопки (метки в сообщении нет); не похоже — null */
export function sourceOfSiteText(text) {
  const v = String(text || '').replace(/\s+/g, ' ').trim();
  if (!v || v.length > 600) return null;
  let brands = null;
  for (const t of SITE_TEXTS) {
    const m = t.re.exec(v);
    if (!m) continue;
    if (t.model) {
      brands ??= new Set(q.brands.all().map((r) => brandWord(r.model)).filter((w) => w.length > 1));
      if (!brands.has(brandWord(m[1]))) continue;
    }
    return siteSourceCode(t.host);
  }
  return null;
}

/** Сообщение пришло по ссылке (с сайта, от агента): в нём метка источника «[ref:…]» или «Code: K7M» */
export const hasSourceMark = (text) => /\[ref:/i.test(String(text || '')) || (/[:：]/.test(String(text || '')) && refsFromText(text).length > 0);

/** Код источника «Сайт» для домена (jetmobility.org → jetmobility) — метка в кнопках WhatsApp сайта */
export function siteSourceCode(host) {
  const h = String(host || '').toLowerCase().replace(/^www\./, '');
  const s = q.all.all().map(rowOf).find((x) => x.active && x.kind === 'site' && String(x.host || '').toLowerCase().replace(/^www\./, '') === h);
  return s ? s.code : null;
}
/** Короткий код источника «Сайт» — для метки в сообщении клиента */
export const siteSourceShort = (host) => sourceByCode(siteSourceCode(host))?.short || '';

const fresh = (at) => {
  const days = marketingSettings().refDays;
  return !days || Date.now() - Date.parse(at) <= days * DAY_MS;
};

/**
 * Записать источник чата: код (агент не перебивается рекламой) или ответ «откуда узнали» с «~».
 * weak — реклама из карточки объявления: клиента другого агента не забирает никогда
 */
function setChatSource(chatKey, value, { weak = false } = {}) {
  const cur = q.chatRef.get(chatKey);
  if (cur && fresh(cur.at) && !value.startsWith('~')) {
    const old = sourceByCode(cur.code);
    const next = sourceByCode(value);
    if (isAgentLike(old) && next && !isAgentLike(next)) return;
    if (weak && isAgentLike(old) && old.code !== value) return;
  }
  q.setChatRef.run(chatKey, value, new Date().toISOString());
}

/* ------------------------------------------- Реклама «клик → WhatsApp» */

const cut = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n) || null;
const appName = (ad) => {
  const v = `${ad?.app || ''} ${ad?.url || ''} ${ad?.source || ''}`.toLowerCase();
  return /instagram/.test(v) ? 'Instagram' : /facebook|fb\.|\bfb\b/.test(v) ? 'Facebook' : null;
};

/**
 * Рекламный источник для объявления: тот, в заметках которого есть номер объявления, иначе
 * первый включённый «Реклама» с каналом WhatsApp (сейчас один — «📣 Реклама Facebook»)
 */
export function adSourceFor(ad) {
  const list = q.all.all().map(rowOf).filter((s) => s.active && s.kind === 'ads');
  const id = String(ad?.adId || '');
  return (id && list.find((s) => s.notes.includes(id))) || list.find((s) => s.channels.includes('wa')) || null;
}

/**
 * Клиент написал в WhatsApp с рекламы (карточка объявления в первом сообщении): запомнить
 * объявление для чата и поставить источник — рекламный, если клиент ещё не чей-то агентский
 */
export function rememberChatAd(chatKey, ad) {
  if (!chatKey || !ad || typeof ad !== 'object') return null;
  const at = new Date().toISOString();
  q.setChatAd.run({
    chat_key: chatKey, app: cut(appName(ad) || ad.app, 40), source: cut(ad.source, 40), ad_id: cut(ad.adId, 64),
    title: cut(ad.title, 200), body: cut(ad.body, 300), url: cut(ad.url, 400), at
  });
  const s = adSourceFor(ad);
  if (s) setChatSource(chatKey, s.code, { weak: true });
  return s ? s.code : null;
}

/** Объявление чата для портала: «📣 Реклама · заголовок · Instagram» */
export function adOfChat(chatKey) {
  const r = chatKey ? q.chatAd.get(chatKey) : null;
  return r ? { app: r.app || null, title: r.title || null, adId: r.ad_id || null, url: r.url || null, at: r.first_at } : null;
}

/** Объявления рекламного источника за период: сколько чатов начато с каждого (карточка в «Маркетинге») */
export function adStatsOf(code, fromIso, toIso) {
  return q.adStats.all(String(code || ''), fromIso, toIso).map((r) => ({
    adId: r.ad_id || null, title: r.title || null, app: r.app || null, chats: r.chats, firstAt: r.first_at, lastAt: r.last_at
  }));
}

/**
 * Запомнить код источника для чата бота (из первого сообщения). Кодов может
 * быть несколько — по порядку, как с сайта: агент не перебивается остальными,
 * иначе засчитывается последний.
 */
export function rememberChatRef(chatKey, text) {
  const codes = refsFromText(text);
  for (const code of codes) setChatSource(chatKey, code);
  // Метки нет, но это текст кнопки сайта — сайт известен. Уже записанный источник не трогаем
  if (!codes.length && !chatSourceKnown(chatKey)) {
    const site = sourceOfSiteText(text);
    if (site) { setChatSource(chatKey, site); return site; }
  }
  return codes[codes.length - 1] || null;
}

/** Источник клиента по его переписке: код или его ответ «откуда узнали» словами; ничего нет — null */
export function sourceOfChat(chatKey) {
  const r = q.chatRef.get(chatKey);
  if (!r || !fresh(r.at)) return null;
  if (r.code.startsWith('~')) return { sourceRef: null, heardFrom: r.code.slice(1) || null };
  return sourceByCode(r.code) ? { sourceRef: r.code, heardFrom: null } : null;
}

// Жёсткое правило: заявка клиента из переписки всегда получает источник этой переписки, где бы её ни
// создали (бронь, вопрос менеджеру…). Раньше место, которое забыло его передать, теряло источник
db.setRequestSource((data) => {
  if (data.sender || data.clientChatId == null || !['whatsapp', 'telegram'].includes(data.channel)) return null;
  const phone = String(data.clientPhone || '').replace(/\D/g, '');
  const keys = data.channel === 'telegram' ? [`tg:${data.clientChatId}`] : [phone && lineKey(phone, data.clientChatId), lineKey(null, data.clientChatId)];
  return keys.filter(Boolean).map(sourceOfChat).find(Boolean) || null;
});

/** Код источника чата (с учётом срока из настроек); ответы «откуда узнали» кодом не считаются */
export function chatRefOf(chatKey) {
  const r = q.chatRef.get(chatKey);
  return r && fresh(r.at) && !r.code.startsWith('~') && sourceByCode(r.code) ? r.code : null;
}

/** Спрашивали ли уже этот чат «откуда узнали» (или он пришёл по ссылке) */
export const chatSourceKnown = (chatKey) => { const r = q.chatRef.get(chatKey); return Boolean(r && fresh(r.at)); };

/**
 * Коды с сайта: [{ code, at }] — что сайт запомнил. Берём свежие (по сроку из
 * настроек); если среди них есть агент или партнёр — его, иначе последний переход.
 */
export function resolveSiteRefs(refs) {
  const list = (Array.isArray(refs) ? refs : []).slice(0, 20)
    .map((r) => ({ code: String(r?.code || '').toLowerCase(), at: Number(r?.at) || 0 }))
    .map((r) => ({ ...r, s: sourceByCode(r.code) }))
    .filter((r) => r.s && r.s.active && r.at && fresh(new Date(r.at).toISOString()));
  if (!list.length) return null;
  const agents = list.filter((r) => isAgentKind(r.s.kind));
  return (agents.length ? agents : list).sort((a, b) => b.at - a.at)[0].s.code;
}

/* ------------------------------------------ Вопрос бота «Откуда узнали?» */

// Слово, по которому узнаём сайт в ответе клиента: «jetmobility», «kokoncar»
const siteWord = (host) => String(host || '').toLowerCase().replace(/^www\./, '').split('.')[0];
const siteName = (host) => String(host || '').toLowerCase().replace(/^www\./, '').slice(0, 24);
const PLATFORMS = [['instagram', 'Instagram'], ['facebook', 'Facebook'], ['tiktok', 'TikTok'], ['youtube', 'YouTube'], ['telegram', 'Telegram'], ['vk', 'VK']];
const platformOf = (s) => PLATFORMS.find(([key]) => `${s.code} ${s.name} ${s.badge}`.toLowerCase().includes(key))?.[1] || null;

/**
 * Варианты ответа — из источников «Маркетинга» (добавили источник — появилась кнопка).
 * key: «@код» — конкретный источник; maps / site / ads / agent / friends / repeat / other.
 * label: строка (название площадки) или ключ перевода бота.
 */
export function heardOptions() {
  const list = q.all.all().map(rowOf).filter((s) => s.active);
  const out = [];
  const has = (kind) => list.some((s) => s.kind === kind);
  if (has('maps')) out.push({ key: 'maps', label: { text: 'heard_maps' } });
  const seen = new Set();
  for (const s of list.filter((x) => x.kind === 'social')) {
    const name = platformOf(s);
    if (!name || seen.has(name) || seen.size >= 3) continue;
    seen.add(name);
    out.push({ key: `@${s.code}`, label: name });
  }
  // Сайтов два — называем каждый: «наш сайт» не говорит, с какого пришёл клиент
  const sites = list.filter((s) => s.kind === 'site' && s.host);
  if (sites.length > 1) for (const s of sites) out.push({ key: `@${s.code}`, label: siteName(s.host) });
  else if (has('site')) out.push({ key: 'site', label: { text: 'heard_site' } });
  if (has('ads')) out.push({ key: 'ads', label: { text: 'heard_ads' } });
  out.push({ key: 'agent', label: { text: 'heard_agent' } });
  out.push({ key: 'friends', label: { text: 'heard_friends' } });
  out.push({ key: 'repeat', label: { text: 'heard_repeat' } });
  out.push({ key: 'other', label: { text: 'heard_other' } });
  return out;
}

const normName = (v) => String(v || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Ответ клиента → { code, text }: code — источник (если нашёлся), text — ответ
 * словами для «без источника» (друзья, уже брали, другое, агент не из списка).
 */
export function resolveHeard(key, typed = '') {
  const list = q.all.all().map(rowOf).filter((s) => s.active);
  const first = (pred) => list.find(pred)?.code || null;
  if (key.startsWith('@') && sourceByCode(key.slice(1))) return { code: key.slice(1), text: null };
  if (key === 'maps') return { code: first((s) => s.kind === 'maps'), text: 'Google Карты' };
  if (key === 'site') {
    // «Нашёл ваш сайт», а сайтов два: какой — не выдумываем
    const sites = list.filter((s) => s.kind === 'site');
    const named = sites.find((s) => siteWord(s.host) && String(typed).toLowerCase().includes(siteWord(s.host)));
    return { code: named?.code || (sites.length === 1 ? sites[0].code : null), text: 'сайт' };
  }
  // Рекламу, которую ведёт агент, ответом «Реклама» не засчитываем: агенту — только по метке объявления
  if (key === 'ads') return { code: first((s) => s.kind === 'ads' && !s.agentSourceId), text: 'реклама' };
  if (key === 'friends') return { code: first((s) => s.kind === 'word'), text: 'друзья, знакомые' };
  if (key === 'repeat') return { code: null, text: 'уже брал(а) у нас' };
  if (key === 'agent') {
    const name = normName(typed);
    const hit = name.length >= 3 && list.find((s) => isAgentKind(s.kind) && (normName(s.name).includes(name) || name.includes(normName(s.name).replace(/^агент /, ''))));
    return { code: hit ? hit.code : null, text: `отель или агент: ${String(typed).trim().slice(0, 80)}` };
  }
  return { code: null, text: `другое: ${String(typed).trim().slice(0, 120)}` };
}

// Ответ словами на «откуда узнали» после заявки: ключ варианта по словам клиента (без ИИ)
const HEARD_WORDS = [
  ['maps', /google|гугл|карт|\bmaps?\b|แผนที่|地图/iu],
  ['site', /сайт|\bsite\b|website|jetmobility|เว็บ|网站/iu],
  ['ads', /реклам|advert|\bads?\b|โฆษณา|广告/iu],
  ['agent', /отел|гостиниц|hotel|агент|\bagent|โรงแรม|ตัวแทน|酒店|代理/iu],
  ['friends', /друг|друз|знаком|рекоменд|посовет|friend|recommend|เพื่อน|朋友/iu],
  ['repeat', /уже брал|брали у вас|раньше|снова|постоянн|again|before|last time|returning|เคยเช่า|以前|再次/iu]
];
const SOCIAL_WORDS = [
  ['Instagram', /instagram|insta\b|инстаграм|инст/iu],
  ['Facebook', /facebook|фейсбук|\bfb\b/iu],
  ['TikTok', /tik ?tok|тик ?ток/iu],
  ['YouTube', /youtube|ютуб/iu]
];

/**
 * Ответ словами («из инстаграма», «google maps», «друзья посоветовали») → ключ варианта из heardOptions();
 * соцсеть, которой нет в списке источников, — «other». Не похоже на ответ — null (сообщение разбирают как обычно)
 */
export function heardKeyOfText(text) {
  const v = String(text || '').trim();
  if (!v || v.length > 80 || /[?？]/u.test(v)) return null;
  const options = heardOptions();
  for (const [name, re] of SOCIAL_WORDS) {
    if (!re.test(v)) continue;
    const hit = options.find((o) => typeof o.label === 'string' && o.label.toLowerCase() === name.toLowerCase());
    return hit ? hit.key : 'other';
  }
  // Название соцсети из списка источников целиком («VK», «Threads»)
  const site = options.find((o) => o.key.startsWith('@') && typeof o.label === 'string' && /\.[a-z]{2,}$/.test(o.label) && v.toLowerCase().replace(/[^a-z]/g, '').includes(siteWord(o.label)));
  if (site) return site.key;
  const said = ` ${v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  const named = options.find((o) => typeof o.label === 'string' && said.includes(` ${o.label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `));
  if (named) return named.key;
  for (const [key, re] of HEARD_WORDS) if (re.test(v)) return key;
  return null;
}

/** Ответ «откуда узнали» после заявки — в саму заявку (источник уже есть — не трогаем) */
export function setRequestHeard(requestId, { code, text }) {
  q.setRequestHeard.run(code || null, code ? null : (text || null), requestId);
}

/** Запомнить ответ «откуда узнали» для чата, чтобы не спрашивать снова */
export function rememberHeard(chatKey, { code, text }) {
  setChatSource(chatKey, code || `~${String(text || '').slice(0, 60)}`);
}

/* ---------------------------------------------------------------- Отчёт */

const dayIso = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);
const startOf = (iso) => Date.parse(`${iso}T00:00:00+07:00`);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (iso) => DAY_RE.test(iso) && dayIso(startOf(iso)) === iso;

/** Целый календарный месяц «ГГГГ-ММ» (текущий — до сейчас) */
function monthRange(month, now) {
  const today = dayIso(now);
  if (month === today.slice(0, 7)) {
    const fromDay = `${month}-01`;
    return { from: startOf(fromDay), to: now, days: Number(today.slice(8, 10)), fromDay, toDay: today, month };
  }
  const fromDay = `${month}-01`;
  const [y, mo] = month.split('-').map(Number);
  const next = `${mo === 12 ? y + 1 : y}-${String(mo === 12 ? 1 : mo + 1).padStart(2, '0')}-01`;
  const to = startOf(next) - 1;
  const toDay = dayIso(to);
  return { from: startOf(fromDay), to, days: Number(toDay.slice(8, 10)), fromDay, toDay, month };
}

/**
 * Период отчёта: today | week | month (с 1-го числа) | prev (прошлый месяц) | m:ГГГГ-ММ (любой прошедший
 * месяц) | r:ГГГГ-ММ-ДД:ГГГГ-ММ-ДД (свои даты, не больше 366 дней, не позже сегодня).
 * Непонятный период — текущий месяц. key — период в том виде, как его понял сервер.
 */
export function rangeOf(period, now = Date.now()) {
  const today = dayIso(now);
  const p = String(period || 'month');
  if (p === 'today') return { key: p, from: startOf(today), to: now, days: 1, fromDay: today, toDay: today, month: null };
  if (p === 'week') {
    const from = startOf(today) - 6 * DAY_MS;
    return { key: p, from, to: now, days: 7, fromDay: dayIso(from), toDay: today, month: null };
  }
  if (p === 'prev') return { key: p, ...monthRange(dayIso(startOf(`${today.slice(0, 7)}-01`) - DAY_MS).slice(0, 7), now) };
  const m = /^m:(\d{4}-\d{2})$/.exec(p);
  if (m && validDay(`${m[1]}-01`) && m[1] <= today.slice(0, 7)) return { key: m[1] === today.slice(0, 7) ? 'month' : p, ...monthRange(m[1], now) };
  const r = /^r:(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2})$/.exec(p);
  if (r && validDay(r[1]) && validDay(r[2])) {
    let [a, b] = r[1] <= r[2] ? [r[1], r[2]] : [r[2], r[1]];
    if (b > today) b = today;
    if (a > b) a = b;
    if (startOf(b) - startOf(a) > 365 * DAY_MS) a = dayIso(startOf(b) - 365 * DAY_MS);
    const to = b === today ? now : startOf(b) + DAY_MS - 1;
    const days = Math.round((startOf(b) - startOf(a)) / DAY_MS) + 1;
    // Свои даты ровно на календарный месяц — считаются как месяц (ручные цифры месяца входят)
    const whole = a.endsWith('-01') && a.slice(0, 7) === b.slice(0, 7) && monthRange(a.slice(0, 7), now).toDay === b;
    return { key: `r:${a}:${b}`, from: startOf(a), to, days, fromDay: a, toDay: b, month: whole ? a.slice(0, 7) : null };
  }
  return { key: 'month', ...monthRange(today.slice(0, 7), now) };
}

/** С какого дня есть счётчики переходов по ссылкам и диалогов (раньше в таблице «—») */
function countersSince() {
  const dialogs = q.dialogsSince.get()?.d;
  return { visits: q.visitsSince.get()?.d || null, dialogs: dialogs ? dayIso(Date.parse(dialogs)) : null };
}

/** Домен сайта, как его пишет статистика (siteStats.js): без «www.» */
const siteHost = (host) => String(host || '').toLowerCase().replace(/^www\./, '');

const zero = () => ({ visits: 0, refVisits: 0, views: 0, visitors: 0, dialogs: 0, leads: 0, answered: 0, waiting: 0, lost: 0, booked: 0, paid: 0, revenue: 0, rent: 0, cost: 0 });

/**
 * Без ответа: заявку никто не взял. «Ждёт ответа» — ещё в работе; «потеряли» — так и ушла
 * в архив без ответа (даты прошли, клиента упустили). saved — заявки из архива, где клиента не потеряли
 * (savedOf): взял технику, отказался сам или ему ответили в другой его заявке
 */
export const answerState = (r, saved = null) => (r.status !== 'new' || saved?.has(r.id) ? 'answered' : r.archived_at ? 'lost' : 'waiting');

/** Какие заявки, ушедшие в архив без ответа, — не потеря (clientRequests.js → notLost) */
async function savedOf(rows, now) {
  const ids = rows.filter((r) => answerState(r) === 'lost').map((r) => r.id);
  if (!ids.length) return null;
  try { return await (await import('./clientRequests.js')).notLost(ids, now); } catch (err) {
    console.error('Marketing: client requests failed:', err.message);
    return null;
  }
}

/**
 * Просмотры сайтов по дням: подробная статистика (только открытые страницы, без
 * перенаправлений) там, где она уже собрана, иначе — прежний подсчёт по журналу.
 * people — посетители-люди (siteStats.js sitePeople): уникальные за весь период.
 */
function siteViews(fromDay, toDay) {
  const stats = siteStats(fromDay, toDay);
  const fresh = new Map(stats.views.map((v) => [`${v.day}|${v.host}`, v.n]));
  const days = new Map();
  for (const r of q.pageViews.all(fromDay, toDay)) days.set(`${r.day}|${r.host}`, fresh.get(`${r.day}|${r.host}`) ?? r.n);
  for (const [key, n] of fresh) days.set(key, n);
  const byHost = new Map();
  const byDay = new Map();
  for (const [key, n] of days) {
    const [day, host] = key.split('|');
    byHost.set(host, (byHost.get(host) || 0) + n);
    byDay.set(day, (byDay.get(day) || 0) + n);
  }
  const visitors = new Map();
  const visitorsByDay = new Map();
  for (const v of stats.visitors) {
    visitors.set(v.host, (visitors.get(v.host) || 0) + v.n);
    visitorsByDay.set(v.day, (visitorsByDay.get(v.day) || 0) + v.n);
  }
  const people = sitePeople(fromDay, toDay);
  const peopleByDay = new Map();
  for (const [key, n] of people.byDay) {
    const day = key.split('|')[0];
    peopleByDay.set(day, (peopleByDay.get(day) || 0) + n);
  }
  return { byHost, byDay, visitors, visitorsByDay, people, peopleByDay, stats };
}

/** Источник заявки: по коду, иначе сайт по домену; null — без метки */
function attribute(req, byCode, byHost) {
  if (req.source_ref && byCode.has(req.source_ref)) return byCode.get(req.source_ref);
  // С сайта: форма (канал «site») или бронь с сайта, отправленная в WhatsApp / Telegram (siteDrafts.js)
  if (req.site_host && byHost.has(req.site_host)) return byHost.get(req.site_host);
  return null;
}

export async function marketingReport(period = 'month', now = Date.now()) {
  learnBotName();
  const settings = marketingSettings();
  const range = rangeOf(period, now);
  const month = rangeOf('month', now);
  const today = rangeOf('today', now);
  const sources = q.all.all().map(rowOf);
  const byCode = new Map(sources.map((s) => [s.code, s]));
  const byHost = new Map(sources.filter((s) => s.kind === 'site' && s.host).map((s) => [s.host, s]));
  const since = Math.min(range.from, month.from, now - 90 * DAY_MS);
  const requests = leadRows(q.requests.all(new Date(since).toISOString()));
  let outcomes = new Map();
  try {
    outcomes = await requestOutcomes(now);
  } catch (err) {
    console.error('Marketing outcomes failed:', err.message);
  }

  const m = new Map(sources.map((s) => [s.id, {
    period: zero(), today: { leads: 0 }, month: { leads: 0, revenue: 0, paid: 0 }, week: { leads: 0, answered: 0 }, sales90: 0
  }]));
  const unattributed = { leads: 0, answers: {} };
  // Заявки без ответа за период — номерами, для «Заданий» (нажатием — карточка или переписка)
  const queue = { waiting: [], lost: [] };
  const saved = await savedOf(requests, now);
  for (const r of requests) {
    const at = Date.parse(r.created_at);
    const s = attribute(r, byCode, byHost);
    const o = outcomes.get(r.id) || { booked: false, paid: false, revenue: 0 };
    const state = answerState(r, saved);
    if (state !== 'answered' && at >= range.from && at <= range.to) queue[state].push({ id: r.id, sourceId: s ? s.id : null });
    if (!s) {
      if (at >= range.from && at <= range.to) {
        unattributed.leads++;
        // Что ответил клиент на «откуда узнали» (без «: подробности»)
        const answer = r.heard_from ? r.heard_from.split(':')[0] : 'не спрашивали';
        unattributed.answers[answer] = (unattributed.answers[answer] || 0) + 1;
      }
      continue;
    }
    const x = m.get(s.id);
    if (at >= range.from && at <= range.to) {
      x.period.leads++;
      if (state === 'answered') x.period.answered++;
      else x.period[state]++;
      if (o.booked) x.period.booked++;
      if (o.paid) x.period.paid++;
      x.period.revenue += o.revenue;
      x.period.rent += o.rent || 0;
    }
    if (at >= today.from) x.today.leads++;
    if (at >= month.from) { x.month.leads++; x.month.revenue += o.revenue; if (o.paid) x.month.paid++; }
    if (at >= now - 7 * DAY_MS) { x.week.leads++; if (state === 'answered') x.week.answered++; }
    if (o.paid && at >= now - 90 * DAY_MS) x.sales90++;
  }
  // Посетители: переходы по реферальным ссылкам; у сайтов — ещё люди на сайте
  // (уникальные за период, без роботов и превью ссылок); просмотры — отдельно
  const visits = new Map(q.visits.all(range.fromDay, range.toDay).map((r) => [r.code, r.n]));
  const dialogs = new Map(q.dialogs.all(new Date(range.from).toISOString(), new Date(range.to).toISOString()).map((r) => [r.code, r.n]));
  const { byHost: views, people } = siteViews(range.fromDay, range.toDay);
  // Ручные цифры — только за месяц (их вводят по месяцам): этого месяца — в «месяц» на карте,
  // выбранного месяца — в цифры периода
  const manual = new Map(q.manual.all(monthOf(now)).map((r) => [r.source_id, r]));
  const manualPeriod = range.month ? new Map(q.manual.all(range.month).map((r) => [r.source_id, r])) : new Map();

  const out = sources.map((s) => {
    const x = m.get(s.id);
    const p = x.period;
    p.refVisits = visits.get(s.code) || 0;
    p.views = s.kind === 'site' && s.host ? views.get(s.host) || 0 : 0;
    p.visitors = s.kind === 'site' && s.host ? people.byHost.get(siteHost(s.host)) || 0 : 0;
    p.visits = p.refVisits + p.visitors;
    p.dialogs = dialogs.get(s.code) || 0;
    const man = manual.get(s.id);
    if (man) {
      x.month.leads += man.leads;
      x.month.paid += man.paid;
      x.month.revenue += man.revenue;
    }
    const manP = manualPeriod.get(s.id);
    if (manP) {
      p.leads += manP.leads; p.answered += manP.leads; p.booked += manP.paid; p.paid += manP.paid; p.revenue += manP.revenue; p.rent += manP.revenue;
    }
    if (s.costType === 'budget') p.cost = (s.costValue * range.days) / 30;
    // Комиссия агента — % только от аренды (доставка, топливо и другие доп. услуги не в счёт)
    if (s.costType === 'commission') p.cost = (p.rent * s.costValue) / 100;
    // Реклама агента: компания платит только его комиссию с аренды (рекламу оплачивает агент)
    const agent = s.agentSourceId ? sources.find((a) => a.id === s.agentSourceId) : null;
    if (agent) p.cost = agent.costType === 'commission' ? (p.rent * agent.costValue) / 100 : 0;
    const round = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v) : v]));
    return {
      ...s,
      links: linksOf(s, settings),
      metrics: round(p),
      today: x.today,
      month: round(x.month),
      // «Здоровье» — доля заявок с ответом за 7 дней; «уровень» — по продажам за 90 дней
      health: x.week.leads ? Math.round((x.week.answered / x.week.leads) * 100) : null,
      level: 1 + Math.floor(Math.log2(1 + x.sales90)),
      manual: man ? { leads: man.leads, paid: man.paid, revenue: man.revenue } : null,
      agentName: agent ? agent.name : null,
      // Реклама: с каких объявлений клиенты начали переписку в WhatsApp
      ads: s.kind === 'ads' ? adStatsOf(s.code, new Date(range.from).toISOString(), new Date(range.to).toISOString()) : null
    };
  });
  const totals = zero();
  for (const s of out) if (s.active) for (const k of Object.keys(totals)) totals[k] += s.metrics[k];
  return {
    period: range.key,
    range: { from: new Date(range.from).toISOString(), to: new Date(range.to).toISOString(), days: range.days, fromDay: range.fromDay, toDay: range.toDay, month: range.month },
    counters: countersSince(),
    sources: out, totals, unattributed, settings, kinds: KINDS, grid: GRID, hq: HQ, month: monthOf(now),
    // Свежие сверху; не больше 50 номеров каждого вида
    queue: { waiting: queue.waiting.reverse().slice(0, 50), lost: queue.lost.reverse().slice(0, 50) },
    // С какого дня сайты считают людей (до этого — только просмотры страниц)
    peopleSince: Object.fromEntries(people.since),
    kokon: kokonBlock(range, out)
  };
}

const KOKON_HOST = 'kokoncar.com';

/**
 * Блок «🌐 kokoncar.com»: сайт на Wix. Свой счётчик (siteStats.js — скрипт на сайте),
 * цифры Wix для сверки (wixStats.js) и путь до оплаты: посетители → нажали WhatsApp
 * или Telegram → написали боту с меткой сайта → заявки → брони → оплаты.
 */
function kokonBlock(range, out) {
  const source = out.find((s) => s.kind === 'site' && String(s.host || '').toLowerCase().replace(/^www\./, '') === KOKON_HOST) || null;
  const counter = siteSummary(KOKON_HOST, range.fromDay, range.toDay);
  const wix = wixSummary(range.fromDay, range.toDay);
  const m = source?.metrics || {};
  const chats = source ? q.chatsByCode.get(source.code, new Date(range.from).toISOString(), new Date(range.to).toISOString())?.n || 0 : 0;
  return {
    host: KOKON_HOST,
    sourceId: source?.id || null,
    counter,
    wix,
    funnel: {
      visitors: counter.totals.people,
      // Wix: его итог уникальных за период; нет итога — сумма по дням (больше)
      wixVisitors: wix.totals.people ?? wix.totals.visitors,
      wixApprox: wix.totals.people === null,
      clicks: counter.totals.clicks.wa + counter.totals.clicks.tg,
      chats,
      leads: m.leads || 0,
      booked: m.booked || 0,
      paid: m.paid || 0,
      revenue: m.revenue || 0
    }
  };
}

/* ------------------------------------------------- Подробности по блокам */

const STATUS = { new: 'ждёт ответа', taken: 'взята в работу', declined: 'отклонена' };
const SAVED = { rent: 'взял в аренду', no: 'клиент отказался', answered: 'ответили в' };
/** Статус словами; statusReq — номер другой заявки клиента («ответили в #44») */
function statusOf(r, saved) {
  const s = saved?.get(r.id);
  if (s) return { status: SAVED[s.how], statusReq: s.req || null };
  return { status: answerState(r) === 'lost' ? 'без ответа, ушла в архив' : STATUS[r.status] || r.status, statusReq: null };
}

/**
 * Подробности для верхних блоков вкладки: visits — переходы и сайты;
 * leads / answered / paid — заявки за период с источником и итогом.
 */
export async function marketingDetails(metric, period = 'month', now = Date.now()) {
  const range = rangeOf(period, now);
  const sources = q.all.all().map(rowOf);
  const byCode = new Map(sources.map((s) => [s.code, s]));
  const byHost = new Map(sources.filter((s) => s.kind === 'site' && s.host).map((s) => [s.host, s]));
  if (metric === 'visits') {
    const sv = siteViews(range.fromDay, range.toDay);
    const refByDay = new Map();
    const refBySource = new Map();
    for (const r of q.visitsByDay.all(range.fromDay, range.toDay)) {
      refByDay.set(r.day, (refByDay.get(r.day) || 0) + r.n);
      refBySource.set(r.code, (refBySource.get(r.code) || 0) + r.n);
    }
    const days = [];
    for (let t = range.from; t <= range.to; t += DAY_MS) {
      const day = new Date(t + BANGKOK_MS).toISOString().slice(0, 10);
      if (!days.some((d) => d.day === day)) days.push({ day, views: sv.byDay.get(day) || 0, people: sv.peopleByDay.get(day) || 0, visitors: sv.visitorsByDay.get(day) || 0, refVisits: refByDay.get(day) || 0 });
    }
    const since = db.raw.prepare('SELECT MIN(day) d FROM web_stats').get()?.d || null;
    return {
      metric, range: { from: range.fromDay, to: range.toDay }, since,
      // Люди на всех сайтах за период (уникальные) и с какого дня их считаем
      people: sv.people.total, peopleSince: Object.fromEntries(sv.people.since),
      bySource: sources.map((s) => ({
        id: s.id, name: s.name, kind: s.kind, refVisits: refBySource.get(s.code) || 0,
        views: s.kind === 'site' && s.host ? sv.byHost.get(s.host) || 0 : 0,
        // visitors — люди за период (уникальные, без роботов)
        visitors: s.kind === 'site' && s.host ? sv.people.byHost.get(siteHost(s.host)) || 0 : 0
      })).sort((a, b) => (b.visitors + b.refVisits) - (a.visitors + a.refVisits) || b.views - a.views),
      byDay: days.reverse(),
      pages: sv.stats.pages, refs: sv.stats.refs, utm: sv.stats.utm, devices: sv.stats.devices
    };
  }
  let outcomes = new Map();
  try {
    outcomes = await requestOutcomes(now);
  } catch { /* без CRM — без продаж */ }
  const found = leadRows(q.requestsFull.all(new Date(range.from).toISOString(), new Date(range.to).toISOString()));
  const saved = await savedOf(found, now);
  const rows = found.map((r) => {
    const s = attribute(r, byCode, byHost);
    const o = outcomes.get(r.id) || { booked: false, paid: false, revenue: 0 };
    return {
      id: r.id, at: r.created_at, client: r.client_name || '—', channel: r.channel, model: r.model || null, question: r.kind === 'question',
      source: s ? s.name : r.heard_from ? `без источника: ${r.heard_from}` : 'без источника',
      sourceId: s ? s.id : null, ...statusOf(r, saved), state: answerState(r, saved), from: r.date_from || null, to: r.date_to || null,
      answerMin: r.taken_at ? Math.max(0, Math.round((Date.parse(r.taken_at) - Date.parse(r.created_at)) / 60000)) : null,
      booked: o.booked, paid: o.paid, revenue: Math.round(o.revenue)
    };
  });
  const list = metric === 'paid' ? rows.filter((r) => r.paid) : rows;
  // Время ответа по источникам (для «Ответили»)
  const speed = new Map();
  for (const r of rows) {
    if (r.answerMin === null) continue;
    const x = speed.get(r.source) || { source: r.source, n: 0, total: 0 };
    x.n++; x.total += r.answerMin;
    speed.set(r.source, x);
  }
  return {
    metric, range: { from: range.fromDay, to: range.toDay },
    rows: list.slice(0, 500),
    speed: [...speed.values()].map((x) => ({ source: x.source, n: x.n, avgMin: Math.round(x.total / x.n) })).sort((a, b) => a.avgMin - b.avgMin)
  };
}

/* ---------------------------------------------- Заявки одного источника */

/**
 * Окно источника в таблице «Маркетинга»: его заявки за период, что из них вышло (брони, аренды
 * с номерами карточек — нажатием открывается карточка сделки) и итог. Видят те, у кого
 * «Маркетинг» (владелец, админ).
 */
export async function marketingSource(id, period = 'month', now = Date.now()) {
  const source = sourceById(id);
  if (!source) throw new MarketingError('not_found');
  const range = rangeOf(period, now);
  const sources = q.all.all().map(rowOf);
  const byCode = new Map(sources.map((s) => [s.code, s]));
  const byHost = new Map(sources.filter((s) => s.kind === 'site' && s.host).map((s) => [s.host, s]));
  const rows = leadRows(q.requestsFull.all(new Date(range.from).toISOString(), new Date(range.to).toISOString()))
    .filter((r) => attribute(r, byCode, byHost)?.id === source.id);
  const saved = await savedOf(rows, now);
  let rentals = new Map();
  let cardFor = () => null;
  try {
    rentals = await requestRentals(now);
    ({ cardFor } = await import('./deals.js'));
  } catch (err) {
    console.error('Marketing source outcomes failed:', err.message);
  }
  const dealOf = (kind, plates, day) => {
    try {
      const c = (Array.isArray(day) ? day.some(Boolean) : day) ? cardFor(kind, plates, day, now) : null;
      return c ? { id: c.id, num: c.num } : null;
    } catch { return null; }
  };
  const total = { leads: 0, answered: 0, waiting: 0, lost: 0, booked: 0, paid: 0, bookings: 0, rentals: 0, revenue: 0, rent: 0 };
  // Сделка считается один раз: у нескольких заявок одного клиента (повторные отчёты) одна и та же
  // бронь или аренда — показываем её у самой ранней заявки
  const dealKey = (kind, x) => (x.deal ? `${kind}:${x.deal.id}` : `${kind}:${x.plate || '?'}|${x.from || ''}`);
  const near = (a, b) => !a || !b || Math.abs(startOf(a) - startOf(b)) <= 3 * DAY_MS;
  const prepared = rows.map((r) => {
    const x = rentals.get(r.id) || { booked: false, bookings: [], rentals: [] };
    const rents = x.rentals.map((rt) => ({
      plate: rt.plates?.[0] || null, model: rt.model, from: rt.from, to: rt.to, sum: rt.sum, rent: rt.rent, active: rt.active,
      deal: dealOf('rent', rt.plates, [rt.from, rt.startTs ? dayIso(Date.parse(rt.startTs)) : null])
    }));
    const books = x.bookings.map((b) => ({ plate: b.plates?.[0] || null, from: b.from, to: b.to, deal: dealOf('booking', b.plates, b.from) }));
    return { r, x, rents, books };
  });
  const allRents = prepared.flatMap((p) => p.rents);
  const owner = new Map();   // сделка → самая ранняя заявка
  for (const p of [...prepared].sort((a, b) => a.r.id - b.r.id)) {
    for (const rt of p.rents) if (!owner.has(dealKey('rent', rt))) owner.set(dealKey('rent', rt), p.r.id);
    for (const bk of p.books) if (!owner.has(dealKey('booking', bk))) owner.set(dealKey('booking', bk), p.r.id);
  }
  const list = prepared.map(({ r, x, rents: allOwn, books: allBooks }) => {
    const rents = allOwn.filter((rt) => owner.get(dealKey('rent', rt)) === r.id);
    // Бронь, по которой уже есть аренда (у любой заявки источника), отдельно не показываем — её карточка видна в аренде
    const books = allBooks.filter((b) => owner.get(dealKey('booking', b)) === r.id
      && !allRents.some((rt) => rt.plate && rt.plate === b.plate && near(rt.from, b.from)));
    // Отметка агента без машины и дат — бронь есть, но показать нечего
    const markedOnly = x.booked && !x.bookings.length && !x.rentals.length;
    total.leads++;
    total[answerState(r, saved)]++;
    if (books.length || rents.length || markedOnly) total.booked++;
    if (rents.length) total.paid++;
    total.bookings += books.length;
    total.rentals += rents.length;
    for (const rt of rents) { total.revenue += rt.sum || 0; total.rent += rt.rent || 0; }
    return {
      id: r.id, at: r.created_at, client: r.client_name || '—', channel: r.channel, model: r.model || null, question: r.kind === 'question',
      ...statusOf(r, saved), state: answerState(r, saved), from: r.date_from || null, to: r.date_to || null,
      answerMin: r.taken_at ? Math.max(0, Math.round((Date.parse(r.taken_at) - Date.parse(r.created_at)) / 60000)) : null,
      bookings: books, rentals: rents
    };
  });
  const dialogs = source.code ? q.chatsByCode.get(source.code, new Date(range.from).toISOString(), new Date(range.to).toISOString())?.n || 0 : 0;
  return {
    source: { id: source.id, name: source.name, kind: source.kind, code: source.code },
    period: range.key, range: { from: range.fromDay, to: range.toDay },
    dialogs, total, rows: list.slice(0, 500)
  };
}
