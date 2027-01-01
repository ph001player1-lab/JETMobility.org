/**
 * ============================================================================
 * Вкладка «Настройки» (только админ)
 * ============================================================================
 *   - Связь: Telegram-бот и группа, кому приходят оповещения (WhatsApp-бот и
 *     наблюдатель — их адреса /wabot и /wa, вкладка берёт оттуда);
 *   - Домены и сайты: срок регистрации домена (RDAP — открытый реестр, раз в
 *     сутки) и срок SSL-сертификата каждого адреса;
 *   - Ключи и доступы: только «задан / не задан» — сами ключи остаются в
 *     /opt/kokon/.env (set-secret.sh) и сюда не попадают;
 *   - Сервисы и оплаты: что, сколько, как часто, когда следующая оплата, как
 *     платить, кто отвечает. «Оплачено» записывает оплату и переносит дату;
 *     оплаты идут во «Финансы» отдельной статьёй «IT и подписки»;
 *   - Напоминания админам в Telegram: за 7 дней, за день и в день оплаты,
 *     пока просрочено — каждый день. С автопродлением в день оплаты оплата
 *     записывается сама (её можно поправить или удалить);
 *   - «🤖 ИИ-боты»: ключ, общий лимит и модель по умолчанию. Модель, лимит и вкл/выкл
 *     каждого бота хранятся здесь же (aiBotSettings), а меняются из его карточки в «Персонале».
 *
 *   GET  /api/staff/settings                 — всё для вкладки
 *   POST /api/staff/settings/service         { id?, name, kind, cost, currency, period, nextDate, … }
 *   POST /api/staff/settings/service/delete  { id }
 *   POST /api/staff/settings/service/paid    { id, amount?, currency?, paidOn?, note? }
 *   POST /api/staff/settings/payment/delete  { id }
 *   POST /api/staff/settings/ai              { model, limitUsd }
 *   POST /api/staff/settings/domains/check   — проверить домены и сертификаты сейчас
 * ============================================================================
 */

import { escapeHtml as esc, bangkokDay as bangkokToday } from './util.js';
import tls from 'node:tls';
import fs from 'node:fs';
import * as db from './db.js';
import { config } from './config.js';
import { HttpError, sendJson, readJson } from './http.js';
import { can } from './roles.js';
import { currentRates } from './finance.js';
import { notifyAdmins, alertAdminsOnce } from './serverStats.js';
import { telegramEnabled, telegramBotUsername, tg } from './telegram/api.js';
import { getStaffChatId } from './staff.js';
import { activeStaff, ADMIN_ROLE, aiRoleView, aiRolesView, aiDocsTaskAllowed, aiLedgerTaskAllowed, aiInspectorTaskAllowed, aiDispatcherTaskAllowed, aiAnalystTaskAllowed } from './access.js';
import { discountSettingsView } from './discounts.js';
import { checkoutTime, setCheckoutTime } from './rentRules.js';

const DAY_MS = 86400000;
const BANGKOK_MS = 7 * 3600000;
const daysBetween = (fromIso, toIso) => Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / DAY_MS);

const q = {
  services: db.raw.prepare('SELECT * FROM it_services ORDER BY active DESC, next_date IS NULL, next_date, name'),
  service: db.raw.prepare('SELECT * FROM it_services WHERE id = ?'),
  insert: db.raw.prepare(`INSERT INTO it_services (name, kind, cost, currency, period, next_date, how_to_pay, auto_renew, responsible, note, url, domain, active, created_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  update: db.raw.prepare(`UPDATE it_services SET name = ?, kind = ?, cost = ?, currency = ?, period = ?, next_date = ?, how_to_pay = ?, auto_renew = ?,
    responsible = ?, note = ?, url = ?, domain = ?, active = ?, updated_at = ?, updated_by = ? WHERE id = ?`),
  setNext: db.raw.prepare('UPDATE it_services SET next_date = ?, active = ?, updated_at = ?, updated_by = ? WHERE id = ?'),
  remove: db.raw.prepare('DELETE FROM it_services WHERE id = ?'),
  payments: db.raw.prepare('SELECT * FROM it_payments ORDER BY paid_on DESC, id DESC LIMIT ?'),
  paymentsOf: db.raw.prepare('SELECT * FROM it_payments WHERE service_id = ? ORDER BY paid_on DESC, id DESC LIMIT 5'),
  payment: db.raw.prepare('SELECT * FROM it_payments WHERE id = ?'),
  lastPayment: db.raw.prepare('SELECT id FROM it_payments WHERE service_id = ? ORDER BY id DESC LIMIT 1'),
  addPayment: db.raw.prepare(`INSERT INTO it_payments (service_id, service_name, amount, currency, thb, paid_on, for_date, prev_next, auto, note, by_email, by_name, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  removePayment: db.raw.prepare('DELETE FROM it_payments WHERE id = ?'),
  between: db.raw.prepare('SELECT * FROM it_payments WHERE paid_on >= ? AND paid_on < ? ORDER BY paid_on'),
  reminded: db.raw.prepare('SELECT 1 FROM it_reminders WHERE key = ?'),
  remind: db.raw.prepare('INSERT OR IGNORE INTO it_reminders (key, at) VALUES (?, ?)'),
  aiInsert: db.raw.prepare('INSERT INTO ai_usage (at, model, input_tokens, output_tokens, usd, purpose, by_email) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  aiMonth: db.raw.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(usd), 0) AS usd, COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(output_tokens), 0) AS output FROM ai_usage WHERE at >= ? AND at < ?'),
  aiMonthOf: db.raw.prepare('SELECT COALESCE(SUM(usd), 0) AS usd FROM ai_usage WHERE at >= ? AND at < ? AND purpose = ?'),
  aiByPurpose: db.raw.prepare('SELECT purpose, COUNT(*) AS n, COALESCE(SUM(usd), 0) AS usd FROM ai_usage WHERE at >= ? AND at < ? GROUP BY purpose')
};

export class SettingsError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const KINDS = ['server', 'domain', 'subscription', 'service', 'other'];
const PERIODS = { month: 1, quarter: 3, half: 6, year: 12, once: 0 };
const CURRENCIES = ['THB', 'USD', 'USDT', 'EUR', 'RUB'];

/** Дата через N месяцев: 31.01 + 1 месяц → 28/29.02 (конец месяца не «перескакивает») */
export function addMonths(iso, months) {
  const [y, m, d] = iso.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const text = (v, max) => String(v ?? '').trim().slice(0, max) || null;

function toThb(amount, currency) {
  if (currency === 'THB') return amount;
  const { rates } = currentRates();
  return amount * (rates[currency] || rates.USD || 33);
}

/* ------------------------------------------------------------ Сервисы */

/** Состояние оплаты: сколько дней осталось и насколько срочно */
function dueOf(row, today) {
  if (!row.active || !row.next_date) return { days: null, state: row.active ? 'nodate' : 'off' };
  const days = daysBetween(today, row.next_date);
  return { days, state: days < 0 ? 'overdue' : days === 0 ? 'today' : days <= 7 ? 'soon' : 'ok' };
}

function serviceView(row, today) {
  return {
    id: row.id, name: row.name, kind: row.kind, cost: row.cost, currency: row.currency, period: row.period,
    nextDate: row.next_date, howToPay: row.how_to_pay, autoRenew: Boolean(row.auto_renew), responsible: row.responsible,
    note: row.note, url: row.url, domain: row.domain, active: Boolean(row.active),
    updatedAt: row.updated_at || row.created_at, updatedBy: row.updated_by || row.created_by,
    ...dueOf(row, today),
    payments: q.paymentsOf.all(row.id).map(paymentView)
  };
}

const paymentView = (p) => ({
  id: p.id, serviceId: p.service_id, service: p.service_name, amount: p.amount, currency: p.currency, thb: Math.round(p.thb),
  paidOn: p.paid_on, forDate: p.for_date, auto: Boolean(p.auto), note: p.note, by: p.by_name || p.by_email, at: p.created_at
});

/** В месяц в батах: годовая подписка — 1/12 и т. д. (разовые не считаем) */
function monthlyThb(services) {
  let sum = 0;
  for (const s of services) {
    if (!s.active || !s.cost || !PERIODS[s.period]) continue;
    sum += toThb(s.cost, s.currency) / PERIODS[s.period];
  }
  return Math.round(sum);
}

export function saveService(body, staff) {
  const name = text(body.name, 80);
  if (!name) throw new SettingsError('name_required');
  const kind = KINDS.includes(body.kind) ? body.kind : 'service';
  const period = Object.hasOwn(PERIODS, body.period) ? body.period : 'month';
  const currency = CURRENCIES.includes(body.currency) ? body.currency : 'USD';
  let cost = null;
  if (body.cost !== null && body.cost !== undefined && String(body.cost).trim() !== '') {
    cost = Number(String(body.cost).replace(/[\s,]/g, ''));
    if (!Number.isFinite(cost) || cost < 0 || cost > 1e9) throw new SettingsError('bad_cost');
  }
  const nextDate = body.nextDate ? String(body.nextDate) : null;
  if (nextDate && !isDate(nextDate)) throw new SettingsError('bad_date');
  const url = text(body.url, 300);
  if (url && !/^https?:\/\//i.test(url)) throw new SettingsError('bad_url');
  const domain = text(body.domain, 100)?.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '') || null;
  const values = [name, kind, cost, currency, period, nextDate, text(body.howToPay, 300), body.autoRenew ? 1 : 0,
    text(body.responsible, 80), text(body.note, 500), url, domain, body.active === false ? 0 : 1];
  const now = new Date().toISOString();
  const by = staff?.name || staff?.email || null;
  if (body.id) {
    if (!q.service.get(Number(body.id))) throw new SettingsError('unknown_service');
    q.update.run(...values, now, by, Number(body.id));
    return Number(body.id);
  }
  return Number(q.insert.run(...values, now, by).lastInsertRowid);
}

export function deleteService(id) {
  if (!q.service.get(Number(id))) throw new SettingsError('unknown_service');
  // Записанные оплаты остаются во «Финансах» (с названием сервиса)
  q.remove.run(Number(id));
}

/**
 * «Оплачено»: запись оплаты (по умолчанию — стоимость сервиса) и перенос даты
 * следующей оплаты на период вперёд от прошлой даты (не от сегодня — график не сдвигается)
 */
export function markPaid(body, staff, { auto = false, now = Date.now() } = {}) {
  const row = q.service.get(Number(body.id));
  if (!row) throw new SettingsError('unknown_service');
  const currency = CURRENCIES.includes(body.currency) ? body.currency : row.currency;
  const amount = body.amount !== undefined && body.amount !== null && String(body.amount).trim() !== ''
    ? Number(String(body.amount).replace(/[\s,]/g, '')) : row.cost;
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9) throw new SettingsError('bad_amount');
  const paidOn = body.paidOn ? String(body.paidOn) : bangkokToday(now);
  if (!isDate(paidOn)) throw new SettingsError('bad_date');
  const months = PERIODS[row.period];
  const base = row.next_date || paidOn;
  const next = months ? addMonths(base, months) : null;
  const at = new Date(now).toISOString();
  db.raw.exec('BEGIN');
  try {
    q.addPayment.run(row.id, row.name, amount, currency, toThb(amount, currency), paidOn, row.next_date, row.next_date, auto ? 1 : 0,
      text(body.note, 300), auto ? null : staff?.email || null, auto ? 'автосписание' : staff?.name || staff?.email || null, at);
    // Разовая оплата — сервис больше не ждёт оплат
    q.setNext.run(next, months ? row.active : 0, at, auto ? 'автосписание' : staff?.name || staff?.email || null, row.id);
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
  return next;
}

/** Удалить ошибочную оплату; если она последняя у сервиса — вернуть прежнюю дату оплаты */
export function deletePayment(id, staff) {
  const p = q.payment.get(Number(id));
  if (!p) throw new SettingsError('unknown_payment');
  const row = q.service.get(p.service_id);
  const isLast = q.lastPayment.get(p.service_id)?.id === p.id;
  db.raw.exec('BEGIN');
  try {
    q.removePayment.run(p.id);
    if (row && isLast && p.prev_next) q.setNext.run(p.prev_next, 1, new Date().toISOString(), staff?.name || staff?.email || null, row.id);
    db.raw.exec('COMMIT');
  } catch (err) {
    db.raw.exec('ROLLBACK');
    throw err;
  }
}

/** Оплаты за период — для «Финансов» (статья «IT и подписки»): [from, to) по датам Бангкока */
export function itPaymentsBetween(fromMs, toMs) {
  return q.between.all(bangkokToday(fromMs), bangkokToday(toMs)).map((p) => ({
    at: Date.parse(`${p.paid_on}T05:00:00Z`), thb: p.thb, text: p.service_name + (p.note ? ` — ${p.note}` : '')
  }));
}

/* ---------------------------------------------------- Домены и сертификаты */

/** Адреса сайтов из настроек сервера: публичные сайты, сайт сотрудников, бот */
function siteHosts() {
  const hosts = new Set([...config.site.jetmobilityHosts, ...config.site.kokonHosts]);
  for (const u of [config.staff.url, config.publicBaseUrl]) {
    try { hosts.add(new URL(u).host.toLowerCase()); } catch { /* пропускаем */ }
  }
  return [...hosts].filter((h) => h && h !== 'localhost' && !/^\d+\.\d+\.\d+\.\d+$/.test(h) && h.includes('.'));
}

/** jetmobility.org из staff.jetmobility.org (для .com/.org/.net — последние две части) */
const registrable = (host) => host.split('.').slice(-2).join('.');

const RDAP_BASE = (process.env.RDAP_BASE || 'https://rdap.org').replace(/\/+$/, '');

async function rdapDomain(domain) {
  const response = await fetch(`${RDAP_BASE}/domain/${encodeURIComponent(domain)}`, {
    headers: { Accept: 'application/rdap+json' }, signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  const event = (action) => (data.events || []).find((e) => e.eventAction === action)?.eventDate || null;
  const registrar = (data.entities || []).find((e) => (e.roles || []).includes('registrar'));
  const vcardName = registrar?.vcardArray?.[1]?.find((f) => f[0] === 'fn')?.[3] || null;
  return {
    expires: event('expiration'), registered: event('registration'), registrar: vcardName,
    status: (data.status || []).slice(0, 6)
  };
}

function sslOf(host) {
  return new Promise((resolve) => {
    const socket = tls.connect({ host, port: 443, servername: host, rejectUnauthorized: false, timeout: 10000 }, () => {
      const cert = socket.getPeerCertificate();
      resolve({
        validTo: cert?.valid_to ? new Date(cert.valid_to).toISOString() : null,
        issuer: cert?.issuer?.O || cert?.issuer?.CN || null,
        ok: socket.authorized, error: socket.authorized ? null : String(socket.authorizationError || '')
      });
      socket.end();
    });
    socket.on('timeout', () => { socket.destroy(); resolve({ validTo: null, issuer: null, ok: false, error: 'timeout' }); });
    socket.on('error', (err) => resolve({ validTo: null, issuer: null, ok: false, error: err.code || err.message }));
  });
}

const DOMAINS_KEY = 'it_domains';
const DOMAINS_EVERY_MS = 24 * 3600000;
let checking = null;

function storedDomains() {
  try { return JSON.parse(db.getSetting(DOMAINS_KEY) || 'null'); } catch { return null; }
}

/** Проверка доменов (RDAP) и сертификатов; прошлый ответ не теряем, если сейчас не ответили */
export function checkDomains() {
  if (checking) return checking;
  checking = (async () => {
    const prev = storedDomains() || { domains: {}, hosts: {} };
    const hosts = siteHosts();
    const domains = {};
    for (const d of [...new Set(hosts.map(registrable))]) {
      try {
        domains[d] = { ...(await rdapDomain(d)), checkedAt: new Date().toISOString(), error: null };
      } catch (err) {
        domains[d] = { ...(prev.domains?.[d] || {}), error: err.message };
      }
    }
    const certs = {};
    for (const h of hosts) {
      const ssl = await sslOf(h);
      certs[h] = ssl.validTo ? { ...ssl, checkedAt: new Date().toISOString() } : { ...(prev.hosts?.[h] || {}), ok: false, error: ssl.error };
    }
    const result = { checkedAt: new Date().toISOString(), domains, hosts: certs };
    db.setSetting(DOMAINS_KEY, JSON.stringify(result));
    syncDomainServices(result);
    return result;
  })().catch((err) => {
    console.error('Domain check failed:', err.message);
    return storedDomains();
  }).finally(() => { checking = null; });
  return checking;
}

/** Сервис-домен без даты (или с прошедшей) берёт дату окончания из реестра */
function syncDomainServices(result) {
  for (const row of q.services.all()) {
    if (row.kind !== 'domain' || !row.active) continue;
    const info = result.domains[row.domain || ''] || result.domains[registrable(row.domain || row.name.toLowerCase().split(/\s+/).find((w) => w.includes('.')) || '')];
    const expires = info?.expires?.slice(0, 10);
    if (expires && (!row.next_date || row.next_date < expires)) q.setNext.run(expires, 1, new Date().toISOString(), 'реестр доменов', row.id);
  }
}

function domainsView(today) {
  const saved = storedDomains();
  const hosts = siteHosts();
  const days = (iso) => (iso ? daysBetween(today, iso.slice(0, 10)) : null);
  return {
    checkedAt: saved?.checkedAt || null,
    domains: [...new Set(hosts.map(registrable))].map((d) => {
      const info = saved?.domains?.[d] || {};
      return { domain: d, expires: info.expires || null, days: days(info.expires), registrar: info.registrar || null, error: info.error || null, checkedAt: info.checkedAt || null };
    }),
    hosts: hosts.map((h) => {
      const c = saved?.hosts?.[h] || {};
      return { host: h, validTo: c.validTo || null, days: days(c.validTo), issuer: c.issuer || null, ok: c.ok ?? null, error: c.error || null };
    })
  };
}

/* ------------------------------------------------------- Ключи и связь */

// Что за ключ и зачем — без значений (они только в /opt/kokon/.env)
const KEYS = [
  ['TELEGRAM_BOT_TOKEN', 'Telegram-бот', 'заявки, оповещения, утренняя сводка', true],
  ['RESEND_API_KEY', 'Почта (Resend)', 'коды входа в портал, письма инвесторам', true],
  ['WS_API_URL', 'WS.Автопрокат — адрес', 'сверка статусов и кассы', false],
  ['WS_API_USER', 'WS.Автопрокат — логин', 'сверка статусов и кассы', false],
  ['WS_API_PASSWORD', 'WS.Автопрокат — пароль', 'сверка статусов и кассы', false],
  ['ANTHROPIC_API_KEY', 'ИИ (Claude, Anthropic) — общий', 'все ИИ-боты, если у бота нет своего ключа', false],
  ['ANTHROPIC_API_KEY_CLIENT_BOT', 'ИИ: свой ключ бота для клиентов', 'по желанию; без него — общий ключ', false],
  ['ANTHROPIC_API_KEY_RECOGNITION', 'ИИ: свой ключ распознавания', 'по желанию; без него — общий ключ', false],
  ['ANTHROPIC_API_KEY_ASSISTANT', 'ИИ: свой ключ помощника', 'по желанию; без него — общий ключ', false],
  ['ANTHROPIC_API_KEY_LEDGER', 'ИИ: свой ключ Счетовода', 'по желанию; без него — общий ключ', false],
  ['INTERNAL_SECRET', 'Связь между частями сервера', 'наблюдатель и WhatsApp-бот (создаётся сам)', true],
  ['DIAG_TOKEN', 'Диагностика для разработчика', 'только чтение журналов и состояния', false],
  ['WIX_API_KEY', 'Wix (kokoncar.com) — аналитика', 'посетители kokoncar.com по данным Wix в «Маркетинге»; ключ только с правом «Аналитика»', false],
  ['STAFF_EMAILS', 'Главные админы портала', 'почты, которые нельзя снять в «Доступах»', true]
];

function keysView() {
  const list = KEYS.map(([name, label, purpose, required]) => ({ name, label, purpose, required, set: Boolean(process.env[name]) }));
  // Google-таблица больше не нужна, но файл ключа мог остаться
  let googleFile = false;
  try { googleFile = fs.existsSync(config.google.serviceAccountFile); } catch { /* нет доступа */ }
  if (googleFile || config.google.sheetId) list.push({ name: 'GOOGLE_SA_FILE', label: 'Google-таблица (старое)', purpose: 'больше не используется — можно удалить', required: false, set: true });
  return list;
}

let chatTitle = { id: null, title: null, at: 0 };
async function staffGroupTitle(chatId) {
  if (!telegramEnabled || !chatId) return null;
  if (chatTitle.id === chatId && Date.now() - chatTitle.at < 3600000) return chatTitle.title;
  try {
    const chat = await tg('getChat', { chat_id: chatId });
    chatTitle = { id: chatId, title: chat?.title || null, at: Date.now() };
  } catch {
    chatTitle = { id: chatId, title: null, at: Date.now() };
  }
  return chatTitle.title;
}

async function telegramView() {
  const chatId = getStaffChatId();
  const admins = activeStaff().filter((s) => s.roleId === ADMIN_ROLE);
  return {
    tokenSet: telegramEnabled,
    bot: telegramBotUsername() || null,
    groupBound: Boolean(chatId),
    groupFixed: Boolean(config.telegram.staffChatId),
    groupTitle: await staffGroupTitle(chatId),
    groupLang: config.telegram.groupLang,
    alertsTo: admins.filter((s) => s.telegramId).map((s) => s.name || s.email),
    adminsWithoutTelegram: admins.filter((s) => !s.telegramId).map((s) => s.name || s.email),
    mainAdmins: config.staff.extraEmails.length
  };
}

/* ------------------------------------------------------------ Модель ИИ */

// Решение владельца 25.12: все ИИ-сотрудники и все подсобные задачи — на Sonnet 5.6 (цена как у 5.5, вдвое
// дешевле Opus). Haiku не используем нигде
export const SONNET = 'claude-sonnet-5-6';
export const AI_MODELS = [
  { id: SONNET, name: 'Claude Sonnet 5.6', note: 'точная и недорогая — по умолчанию' },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', note: 'самая точная, вдвое дороже' }
];
const DEFAULT_LIMIT_USD = 50;

export function aiSettings() {
  const model = db.getSetting('ai_model');
  const limit = Number(db.getSetting('ai_limit_usd'));
  return {
    model: AI_MODELS.some((m) => m.id === model) ? model : AI_MODELS[0].id,
    limitUsd: Number.isFinite(limit) && limit >= 0 && db.getSetting('ai_limit_usd') !== null ? limit : DEFAULT_LIMIT_USD
  };
}

// Границы текущего месяца по Бангкоку (ISO)
function monthBounds(now) {
  const month = bangkokToday(now).slice(0, 7);
  const from = new Date(Date.parse(`${month}-01T00:00:00Z`) - BANGKOK_MS).toISOString();
  const to = new Date(Date.parse(`${addMonths(`${month}-01`, 1)}T00:00:00Z`) - BANGKOK_MS).toISOString();
  return { month, from, to };
}

/** Расход на ИИ за текущий месяц (по Бангкоку) */
export function aiMonth(now = Date.now()) {
  const { month, from, to } = monthBounds(now);
  const r = q.aiMonth.get(from, to);
  return { month, requests: r.n, usd: Math.round(r.usd * 100) / 100, inputTokens: r.input, outputTokens: r.output };
}

/** Расход на ИИ за текущий месяц по одной задаче (например, 'client_bot') */
export function aiMonthOf(purpose, now = Date.now()) {
  const { month, from, to } = monthBounds(now);
  return { month, usd: Math.round(q.aiMonthOf.get(from, to, purpose).usd * 100) / 100 };
}

// Цена Claude за миллион токенов, $ (вход / выход) — для учёта расходов и лимита
const AI_PRICES = { 'claude-opus-5-5': [4, 20], [SONNET]: [2, 10], 'claude-sonnet-5-5': [2, 10] };

/**
 * Токены входа по цене обычных: память инструкции (кэш) — запись на 5 минут ×1,25, на час ×2,
 * чтение ×0,05. usage — из ответа Claude
 */
export function inputTokensOf(usage) {
  const u = usage || {};
  const written = u.cache_creation_input_tokens || 0;
  const hour = Math.min(written, u.cache_creation?.ephemeral_1h_input_tokens || 0);
  return (u.input_tokens || 0) + Math.round((written - hour) * 1.25 + hour * 2 + (u.cache_read_input_tokens || 0) * 0.05);
}

/* ------------------------------------------------------------- ИИ-боты */

/** Отделы с ИИ-агентом: маркетинг, продажи, финансы, персонал, сервис, логистика */
export const AGENT_DEPTS = ['mkt', 'sales', 'fin', 'hr', 'svc', 'log'];

/**
 * ИИ-боты портала — у каждого свои: включён ли, модель, бюджет в месяц и (по желанию)
 * свой ключ Anthropic. Ключ только оплачивает запросы; что бот видит в портале, решают
 * права: у бота для клиентов — роль «🤖 ИИ-бот» (access.js), у распознавания и помощника —
 * ещё права сотрудника, который нажал «Распознать» или спросил, у Счетовода — его роль
 * «💰 ИИ: Счетовод» (задачи). Задача (purpose) → бот.
 * Своего ключа нет — бот работает на общем ANTHROPIC_API_KEY.
 */
export const AI_BOTS = [
  // ① Консультант: ответы клиентам и проверка «нужен ли ответ» перед страховкой 30 минут (ai/replyCheck.js)
  { id: 'client', keyName: 'ANTHROPIC_API_KEY_CLIENT_BOT', purposes: ['client_bot', 'reply_check'],
    store: { on: 'bots.client.ai', model: 'bots.client.model', budget: 'bots.client.ai_budget_usd', depth: 'ai.bot.client.depth' }, onDefault: true, budgetDefault: 20 },
  { id: 'docs', keyName: 'ANTHROPIC_API_KEY_RECOGNITION',
    purposes: ['contract_photos', 'operation', 'op_client', 'expense', 'vehicle_body', 'chat_translate', 'kb_translate', 'pay_categories', 'daily_report'],
    store: { on: 'ai.bot.docs.on', model: 'ai.bot.docs.model', budget: 'ai.bot.docs.budget_usd', depth: 'ai.bot.docs.depth' }, onDefault: true, budgetDefault: 0 },
  // ④ Счетовод: деньги в рабочей группе (все сообщения и фото чеков и переводов) и отчёт бухгалтера
  { id: 'ledger', keyName: 'ANTHROPIC_API_KEY_LEDGER', purposes: ['group_finance', 'finance_photo', 'finance_report', 'vehicle_value'],
    store: { on: 'ai.bot.ledger.on', model: 'ai.bot.ledger.model', budget: 'ai.bot.ledger.budget_usd', depth: 'ai.bot.ledger.depth' }, onDefault: true, budgetDefault: 0 },
  // ⑤ Инспектор: список механику — ИИ читает заметки в отчётах о возврате (налог, страховка и пробег — правилами)
  { id: 'inspector', keyName: 'ANTHROPIC_API_KEY_INSPECTOR', purposes: ['inspector_note'],
    store: { on: 'ai.bot.inspector.on', model: 'ai.bot.inspector.model', budget: 'ai.bot.inspector.budget_usd', depth: 'ai.bot.inspector.depth' }, onDefault: true, budgetDefault: 0 },
  // ⑥ Диспетчер: отчёт по курьерам — ИИ читает их сообщения, которые портал не понял (остальное — правилами)
  { id: 'dispatcher', keyName: 'ANTHROPIC_API_KEY_DISPATCHER', purposes: ['dispatcher_note', 'desk_decide', 'desk_words', 'desk_review'],
    store: { on: 'ai.bot.dispatcher.on', model: 'ai.bot.dispatcher.model', budget: 'ai.bot.dispatcher.budget_usd', depth: 'ai.bot.dispatcher.depth' }, onDefault: true, budgetDefault: 0 },
  // ⑦ Аналитик: сверка портала, группы и Автопроката — правилами; ИИ читает ответы в рабочей группе
  { id: 'analyst', keyName: 'ANTHROPIC_API_KEY_ANALYST', purposes: ['analyst_answer', 'analyst_reason', 'analyst_doc', 'analyst_observer', 'analyst_photo_sort', 'analyst_photo_read', 'analyst_ws_booking', 'inventory_plate', 'inventory_clue'],
    store: { on: 'ai.bot.analyst.on', model: 'ai.bot.analyst.model', budget: 'ai.bot.analyst.budget_usd', depth: 'ai.bot.analyst.depth' }, onDefault: true, budgetDefault: 0 },
  { id: 'assistant', keyName: 'ANTHROPIC_API_KEY_ASSISTANT', purposes: ['assistant', 'staff_chat', 'staff_photo'],
    store: { on: 'ai.bot.assistant.on', model: 'ai.bot.assistant.model', budget: 'ai.bot.assistant.budget_usd', effort: 'ai.bot.assistant.effort', steps: 'ai.bot.assistant.steps' },
    onDefault: true, budgetDefault: 0 },
  // ИИ-агенты отделов (бывшие «помощники»): отвечают владельцу и админу в «🏛 Совете ИИ-агентов» (council.js).
  // id — как у сотрудника во вкладке «Персонал» (head_…), задача в учёте расходов — agent_…
  ...AGENT_DEPTS.map((dept) => ({ id: `head_${dept}`, keyName: `ANTHROPIC_API_KEY_AGENT_${dept.toUpperCase()}`, purposes: [`agent_${dept}`],
    store: { on: `ai.bot.head_${dept}.on`, model: `ai.bot.head_${dept}.model`, budget: `ai.bot.head_${dept}.budget_usd`, depth: `ai.bot.head_${dept}.depth` },
    onDefault: true, budgetDefault: 0, agent: true }))
];
const AI_BOT_IDS = AI_BOTS.map((b) => b.id);
// Помощник: «глубина» ответа (effort) и сколько шагов (запросов к порталу) за один вопрос
export const ASSISTANT_EFFORTS = ['low', 'medium', 'high'];
export const ASSISTANT_STEPS = [8, 15, 25];
// Ботам ① и ②: «глубина» поверх той, что задумана для каждой задачи ('' — как задумано; «Персонал»)
// (у Аналитика «как задумано» — рассуждения Extra, остальное Medium)
export const BOT_DEPTHS = ['', 'low', 'medium', 'high'];
// ИИ-агентам ещё «очень глубоко» (Extra, xhigh) — для разговора с владельцем в «Совете». Max не даём:
// он во много раз дороже, а для вопросов отдела хватает Extra (решение владельца, 11.12)
export const AGENT_DEPTHS = ['low', 'medium', 'high', 'xhigh'];
const depthsOf = (b) => (b.agent ? ['', ...AGENT_DEPTHS] : BOT_DEPTHS);

/** Служебные задачи («Проверить ИИ» в «Настройках»): расход идёт в общий итог, но ни на одного бота */
export const AI_SYSTEM_PURPOSES = ['ai_check'];

/**
 * Бот задачи: 'client_bot' → 'client', 'assistant' → 'assistant', служебная задача → null,
 * остальное — распознавание и обработка
 */
export const aiBotOf = (purposeOrBot) => (AI_BOT_IDS.includes(purposeOrBot) ? purposeOrBot
  : AI_SYSTEM_PURPOSES.includes(purposeOrBot) ? null
    : AI_BOTS.find((b) => b.purposes.includes(purposeOrBot))?.id || 'docs');
// Служебная задача ключ и модель берёт как распознавание (сама «Проверить ИИ» называет, какого бота проверяет)
const botDef = (id) => AI_BOTS.find((b) => b.id === (aiBotOf(id) || 'docs'));

/** Настройки бота: { id, on, model ('' — общая), budgetUsd (0 — без своего), keyName, ownKey, keySet, effort?, steps? } */
export function aiBotSettings(id) {
  const b = botDef(id);
  const model = db.getSetting(b.store.model) || '';
  const rawBudget = db.getSetting(b.store.budget);
  const budget = Number(rawBudget);
  const out = {
    id: b.id,
    on: db.getSetting(b.store.on) === null ? b.onDefault : db.getSetting(b.store.on) !== 'off',
    model: AI_MODELS.some((m) => m.id === model) ? model : '',
    budgetUsd: rawBudget !== null && Number.isFinite(budget) && budget >= 0 ? budget : b.budgetDefault,
    keyName: b.keyName,
    ownKey: Boolean(process.env[b.keyName]),
    keySet: Boolean(process.env[b.keyName] || process.env.ANTHROPIC_API_KEY)
  };
  if (b.store.effort) {
    const effort = db.getSetting(b.store.effort);
    const steps = Number(db.getSetting(b.store.steps));
    out.effort = ASSISTANT_EFFORTS.includes(effort) ? effort : 'low';
    out.steps = ASSISTANT_STEPS.includes(steps) ? steps : ASSISTANT_STEPS[0];
  }
  if (b.store.depth) {
    const depth = db.getSetting(b.store.depth) || '';
    out.depth = depthsOf(b).includes(depth) ? depth : '';
  }
  return out;
}

/** Ключ Anthropic бота: свой, а если его нет — общий */
export const aiBotKey = (id) => process.env[botDef(id).keyName] || process.env.ANTHROPIC_API_KEY || null;

/** Модель бота: своя, а если не выбрана — общая («Модель по умолчанию») */
export const aiBotModel = (id) => aiBotSettings(id).model || aiSettings().model;

/** Расход бота за сегодня (по Бангкоку): { usd, requests } */
export function aiBotToday(id, now = Date.now()) {
  const b = botDef(id);
  const from = new Date(Date.parse(`${bangkokToday(now)}T00:00:00Z`) - BANGKOK_MS).toISOString();
  const to = new Date(Date.parse(from) + 86400000).toISOString();
  const rows = q.aiByPurpose.all(from, to).filter((r) => aiBotOf(r.purpose || '') === b.id);
  return { usd: Math.round(rows.reduce((sum, r) => sum + r.usd, 0) * 100) / 100, requests: rows.reduce((n, r) => n + r.n, 0) };
}

/** Расход бота за текущий месяц: всего и по задачам */
export function aiBotMonth(id, now = Date.now()) {
  const b = botDef(id);
  const { month, from, to } = monthBounds(now);
  const rows = q.aiByPurpose.all(from, to).filter((r) => aiBotOf(r.purpose || '') === b.id);
  const usd = rows.reduce((sum, r) => sum + r.usd, 0);
  return { month, usd: Math.round(usd * 100) / 100, requests: rows.reduce((n, r) => n + r.n, 0),
    byPurpose: rows.map((r) => ({ purpose: r.purpose || 'other', requests: r.n, usd: Math.round(r.usd * 100) / 100 })).sort((a, z) => z.usd - a.usd) };
}

/** Расход всех ботов за текущий месяц одним запросом: { бот: $ } (для панели «Игры») */
export function aiBotsMonthUsd(now = Date.now()) {
  const { from, to } = monthBounds(now);
  const out = {};
  for (const r of q.aiByPurpose.all(from, to)) {
    const bot = aiBotOf(r.purpose || '');
    if (bot) out[bot] = (out[bot] || 0) + r.usd;
  }
  for (const k of Object.keys(out)) out[k] = Math.round(out[k] * 100) / 100;
  return out;
}

/* ------------------------------------------------- Деньги на счёте Anthropic */

const NO_CREDIT_KEY = 'ai.no_credit';
/** После отказа «на счёте нет денег» ИИ не зовём 5 минут, потом один запрос проверяет, пополнили ли счёт */
export const NO_CREDIT_WAIT_MS = 5 * 60000;
// Счёт у каждого ключа свой: у бота может быть отдельный ключ
const creditSlot = (bot) => { const name = botDef(bot || 'docs').keyName; return bot && process.env[name] ? name : 'common'; };
const creditMarks = () => { try { return JSON.parse(db.getSetting(NO_CREDIT_KEY) || '{}') || {}; } catch { return {}; } };

/** Нет денег на счёте Anthropic: с какого времени (ISO) — или null */
export const noCreditSince = (bot = null) => creditMarks()[creditSlot(bot)]?.since || null;

/** Claude отказал из-за денег: остальные запросы подождут; владельцу и админу — одно предупреждение */
export function noteNoCredit(bot, detail = '', now = Date.now()) {
  const marks = creditMarks();
  const slot = creditSlot(bot);
  marks[slot] = { since: marks[slot]?.since || new Date(now).toISOString(), at: now, detail: String(detail).slice(0, 200) };
  db.setSetting(NO_CREDIT_KEY, JSON.stringify(marks));
  tellNoCredit(slot, now).catch((err) => console.error('No-credit alert failed:', err.message));
}

/** Claude ответил — деньги есть. Кончатся снова (не те же минуты) — предупредим снова */
function clearNoCredit(bot, now = Date.now()) {
  const marks = creditMarks();
  const slot = creditSlot(bot);
  if (!marks[slot]) return;
  if (now - Date.parse(marks[slot].since) > 10 * 60000) db.setSetting(`${NO_CREDIT_KEY}.told.${slot}`, '0');
  delete marks[slot];
  db.setSetting(NO_CREDIT_KEY, JSON.stringify(marks));
  console.log(`AI balance is back (${slot})`);
}

/** Владельцу и админам в Telegram и на телефон — один раз, а не на каждый отказ; не пополнили — раз в сутки */
async function tellNoCredit(slot, now) {
  const key = `${NO_CREDIT_KEY}.told.${slot}`;
  if (now - Number(db.getSetting(key) || 0) < 86400000) return;
  db.setSetting(key, String(now));
  const whose = slot === 'common' ? '' : ` (ключ ${slot})`;
  const text = `🤖 На счёте Anthropic кончились деньги${whose}: ИИ не отвечает.
Сообщения о платежах ждут в очереди и разберутся сами после пополнения. Клиентам отвечает обычный бот с меню.
Пополнить: console.anthropic.com → Billing.`;
  console.error(`AI balance is empty (${slot})`);
  const [{ candidates }, { sendMessage }, { pushToBosses }] = await Promise.all([import('./dailyReports.js'), import('./telegram/api.js'), import('./push.js')]);
  await pushToBosses((lang) => ({ ...NO_CREDIT_PUSH[lang] || NO_CREDIT_PUSH.ru, tag: 'ai-credit', url: '/?open=finance:ai' }))
    .catch((err) => console.error('No-credit push failed:', err.message));
  if (!telegramEnabled) return;
  for (const person of candidates().filter((c) => c.telegramId)) {
    await sendMessage(person.telegramId, text, { disable_web_page_preview: true })
      .catch((err) => console.error(`No-credit alert to ${person.role} failed:`, err.message));
  }
}
const NO_CREDIT_PUSH = {
  ru: { title: '🤖 На счёте ИИ кончились деньги', body: 'Сообщения о платежах ждут пополнения счёта Anthropic' },
  en: { title: '🤖 The AI account is out of money', body: 'Payment messages wait until the Anthropic account is topped up' },
  th: { title: '🤖 เงินในบัญชี AI หมด', body: 'ข้อความการชำระเงินรอจนกว่าจะเติมเงินบัญชี Anthropic' }
};

/**
 * Можно ли сейчас звать ИИ. Без аргумента — общее: ключ задан и общий лимит не исчерпан.
 * С задачей или ботом — этот бот: включён, есть ключ (свой или общий), общий лимит и свой бюджет не исчерпаны.
 * Коды: ai_no_key, ai_limit (общий лимит), ai_no_credit (на счёте Anthropic нет денег), ai_bot_off, ai_bot_budget, ai_task_off (задача закрыта ролью бота ②).
 */
export function aiAllowed(purposeOrBot = null) {
  const bot = purposeOrBot ? aiBotSettings(purposeOrBot) : null;
  // Выключен админом — это главное, что про него надо знать (даже если и ключа нет)
  if (bot && !bot.on) return { ok: false, code: 'ai_bot_off', bot: bot.id };
  if (bot ? !bot.keySet : !process.env.ANTHROPIC_API_KEY) return { ok: false, code: 'ai_no_key' };
  const { limitUsd } = aiSettings();
  if (limitUsd > 0 && aiMonth().usd >= limitUsd) return { ok: false, code: 'ai_limit' };
  const empty = creditMarks()[creditSlot(bot?.id)];
  if (empty && Date.now() - empty.at < NO_CREDIT_WAIT_MS) return { ok: false, code: 'ai_no_credit', bot: bot?.id };
  if (!bot) return { ok: true };
  // Бот ②: задача закрыта его ролью («Доступы» → «📄 ИИ: распознавание»)
  if (bot.id === 'docs' && purposeOrBot !== 'docs' && !aiDocsTaskAllowed(purposeOrBot)) return { ok: false, code: 'ai_task_off', bot: bot.id };
  // Бот ④: задача закрыта его ролью («Доступы» → «💰 ИИ: Счетовод»)
  if (bot.id === 'ledger' && purposeOrBot !== 'ledger' && !aiLedgerTaskAllowed(purposeOrBot)) return { ok: false, code: 'ai_task_off', bot: bot.id };
  // Бот ⑤: проверка закрыта его ролью («Доступы» → «🔍 ИИ: Инспектор»)
  if (bot.id === 'inspector' && purposeOrBot !== 'inspector' && !aiInspectorTaskAllowed(purposeOrBot)) return { ok: false, code: 'ai_task_off', bot: bot.id };
  // Бот ⑥: часть отчёта закрыта его ролью («Доступы» → «🚚 ИИ: Диспетчер»)
  if (bot.id === 'dispatcher' && purposeOrBot !== 'dispatcher' && !aiDispatcherTaskAllowed(purposeOrBot)) return { ok: false, code: 'ai_task_off', bot: bot.id };
  // Бот ⑦: задача закрыта его ролью («Доступы» → «🔎 ИИ: Аналитик»)
  if (bot.id === 'analyst' && purposeOrBot !== 'analyst' && !aiAnalystTaskAllowed(purposeOrBot)) return { ok: false, code: 'ai_task_off', bot: bot.id };
  if (bot.budgetUsd > 0 && aiBotMonth(bot.id).usd >= bot.budgetUsd) return { ok: false, code: 'ai_bot_budget', bot: bot.id };
  return { ok: true };
}

const BOT_TITLES = { client: 'Бот для клиентов', docs: 'Распознавание и обработка', assistant: 'Помощник для сотрудников', ledger: 'Счетовод (деньги)', inspector: 'Инспектор (сервис)', dispatcher: 'Диспетчер (логистика)', analyst: 'Аналитик (сверка данных)',
  head_mkt: 'ИИ-агент Маркетолог', head_sales: 'ИИ-агент Продажник', head_fin: 'ИИ-агент Казначей', head_hr: 'ИИ-агент Кадровик', head_svc: 'ИИ-агент Механик', head_log: 'ИИ-агент Логист' };

/** Оповещение админам при 80 % и 100 % своего бюджета бота (по разу в месяц) */
function checkBotBudget(id) {
  const bot = aiBotSettings(id);
  if (!(bot.budgetUsd > 0)) return;
  const m = aiBotMonth(id);
  const pct = m.usd >= bot.budgetUsd ? 100 : m.usd >= bot.budgetUsd * 0.8 ? 80 : 0;
  if (!pct) return;
  const where = 'Бюджет бота: портал → «🪪 Персонал» → его карточка.';
  const stop = { client: 'до следующего месяца клиентам отвечает обычный бот с меню', docs: 'распознавание фото, переводы и разбор диалогов остановлены до следующего месяца', assistant: 'помощник в портале остановлен до следующего месяца',
    ledger: 'деньги в рабочей группе и отчёт бухгалтера не разбираются до следующего месяца (сообщения дождутся)',
    inspector: 'заметки о повреждениях при возврате не читаются до следующего месяца (налог, страховка и пробег — по-прежнему в списке)',
    dispatcher: 'сообщения курьеров не читаются до следующего месяца (поездки, смены и фото — по-прежнему в «Логистике»)',
    analyst: 'ответы в рабочей группе не читаются до следующего месяца (сверка правилами — по-прежнему)' }[id]
    || 'в «Совете ИИ-агентов» он не отвечает до следующего месяца (цифры и проблемы отдела — по-прежнему видны)';
  // Ключ оповещения бота для клиентов — прежний: после обновления то же оповещение не придёт второй раз за месяц
  const key = id === 'client' ? `bot_ai_${pct}_${m.month}` : `ai_bot_${id}_${pct}_${m.month}`;
  alertAdminsOnce(key, pct === 100
    ? `🤖 ${BOT_TITLES[id]}: бюджет ИИ ${bot.budgetUsd} $ на месяц исчерпан (потрачено ${m.usd} $) — ${stop}. ${where}`
    : `🤖 ${BOT_TITLES[id]}: расход ИИ за месяц ${m.usd} $ — это 80% его бюджета ${bot.budgetUsd} $. ${where}`, 40 * 86400000).catch(() => null);
}

/** Сохранить настройки бота: { on?, model?, budgetUsd?, effort?, steps? } */
export function saveAiBot(id, body = {}) {
  if (!AI_BOT_IDS.includes(id)) throw new SettingsError('bad_bot');
  const b = botDef(id);
  if (body.on !== undefined) db.setSetting(b.store.on, body.on ? 'on' : 'off');
  if (body.model !== undefined) {
    const model = String(body.model || '');
    if (model && !AI_MODELS.some((m) => m.id === model)) throw new SettingsError('bad_model');
    db.setSetting(b.store.model, model);
  }
  if (body.budgetUsd !== undefined && body.budgetUsd !== '') {
    const v = Number(String(body.budgetUsd).replace(/[\s,]/g, ''));
    if (!Number.isFinite(v) || v < 0 || v > 100000) throw new SettingsError('bad_limit');
    db.setSetting(b.store.budget, String(Math.round(v * 100) / 100));
  }
  if (b.store.effort && body.effort !== undefined) {
    if (!ASSISTANT_EFFORTS.includes(body.effort)) throw new SettingsError('bad_effort');
    db.setSetting(b.store.effort, body.effort);
  }
  if (b.store.steps && body.steps !== undefined) {
    const steps = Number(body.steps);
    if (!ASSISTANT_STEPS.includes(steps)) throw new SettingsError('bad_steps');
    db.setSetting(b.store.steps, String(steps));
  }
  if (b.store.depth && body.depth !== undefined) {
    const depth = String(body.depth || '');
    if (!depthsOf(b).includes(depth)) throw new SettingsError('bad_effort');
    db.setSetting(b.store.depth, depth);
  }
  return aiBotSettings(id);
}

/** Для «Настроек»: каждый бот — настройки, расход, состояние (может ли работать и почему нет) */
export function aiBotsView() {
  return AI_BOTS.map((b) => {
    const allowed = aiAllowed(b.id);
    return { ...aiBotSettings(b.id), month: aiBotMonth(b.id), ready: allowed.ok, reason: allowed.code || null, purposes: b.purposes };
  });
}

/** Записать расход на один запрос к ИИ; при 80 % и 100 % лимита — оповещение админам (раз в месяц) */
export function recordAiUsage({ model, inputTokens = 0, outputTokens = 0, purpose = null, by = null, extraUsd = 0 }) {
  const [pin, pout] = AI_PRICES[model] || AI_PRICES['claude-opus-5-5'];
  // extraUsd — платные инструменты сервера (поиск в интернете: 10 $ за 1000 поисков)
  const usd = (inputTokens * pin + outputTokens * pout) / 1e6 + (Number(extraUsd) || 0);
  q.aiInsert.run(new Date().toISOString(), model, inputTokens, outputTokens, usd, purpose, by);
  const bot = purpose ? aiBotOf(purpose) : null;
  if (bot) checkBotBudget(bot);
  clearNoCredit(purpose ? botDef(purpose).id : null);
  const { limitUsd } = aiSettings();
  if (limitUsd > 0) {
    const m = aiMonth();
    const pct = m.usd >= limitUsd ? 100 : m.usd >= limitUsd * 0.8 ? 80 : 0;
    if (pct) {
      const text = pct === 100
        ? `🤖 ИИ: расход за месяц ${m.usd} $ — лимит ${limitUsd} $ исчерпан, ИИ остановлен до следующего месяца (фото, клиентский бот, помощник). Поднять лимит: «Настройки» → «🤖 ИИ-боты».`
        : `🤖 ИИ: расход за месяц ${m.usd} $ — это 80% лимита ${limitUsd} $.`;
      alertAdminsOnce(`ai_${pct}_${m.month}`, text, 40 * 86400000).catch(() => null);
    }
  }
  return usd;
}

export function saveAi(body) {
  const model = String(body.model || '');
  if (!AI_MODELS.some((m) => m.id === model)) throw new SettingsError('bad_model');
  const limit = Number(String(body.limitUsd ?? '').replace(/[\s,]/g, ''));
  if (!Number.isFinite(limit) || limit < 0 || limit > 100000) throw new SettingsError('bad_limit');
  db.setSetting('ai_model', model);
  db.setSetting('ai_limit_usd', String(limit));
  return aiSettings();
}

/* ------------------------------------------------------ Напоминания админам */

const money = (n, currency) => `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(n)} ${currency}`;
const dmy = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const REMIND_DAYS = new Set([7, 1, 0]);
const REMIND_HOUR = 10;

/** Строки напоминания на сегодня: оплаты, домены, сертификаты (у каждой — свой ключ «уже напомнили») */
export function dueItems(now = Date.now()) {
  const today = bangkokToday(now);
  const items = [];
  for (const row of q.services.all()) {
    const due = dueOf(row, today);
    if (due.days === null || (!REMIND_DAYS.has(due.days) && due.days >= 0)) continue;
    // С автопродлением в просрочку не попадает — оплата записывается сама
    if (row.auto_renew && due.days < 0) continue;
    const when = due.days < 0 ? `просрочено на ${-due.days} дн. (с ${dmy(row.next_date)})` : due.days === 0 ? 'сегодня' : due.days === 1 ? 'завтра' : `через ${due.days} дн. (${dmy(row.next_date)})`;
    const parts = [`${due.days < 0 ? '🔴' : due.days === 0 ? '🟠' : '🟡'} <b>${esc(row.name)}</b> — ${when}`];
    if (row.cost) parts.push(money(row.cost, row.currency));
    if (row.auto_renew) parts.push('спишется автоматически — проверьте карту');
    else if (row.how_to_pay) parts.push(`как: ${esc(row.how_to_pay)}`);
    if (row.responsible) parts.push(`отвечает: ${esc(row.responsible)}`);
    items.push({ key: `svc:${row.id}:${row.next_date}:${due.days < 0 ? today : due.days}`, line: parts.join(' · ') });
  }
  const view = domainsView(today);
  for (const d of view.domains) {
    if (d.days === null || !(d.days <= 30)) continue;
    if (d.days > 7 && d.days !== 30) continue;
    if (d.days >= 0 && d.days <= 7 && !REMIND_DAYS.has(d.days)) continue;
    const when = d.days < 0 ? 'срок истёк!' : d.days === 0 ? 'истекает сегодня' : `истекает через ${d.days} дн. (${dmy(d.expires.slice(0, 10))})`;
    items.push({ key: `dom:${d.domain}:${d.expires}:${d.days < 0 ? today : d.days}`, line: `🌐 Домен <b>${esc(d.domain)}</b> — ${when}${d.registrar ? ` · регистратор: ${esc(d.registrar)}` : ''}` });
  }
  for (const h of view.hosts) {
    // Caddy продлевает сертификаты сам за ~30 дней — меньше 10 дней значит, что продление не идёт
    if (h.days === null || h.days > 10) continue;
    items.push({ key: `ssl:${h.host}:${today}`, line: `🔒 Сертификат <b>${esc(h.host)}</b> — ${h.days < 0 ? 'истёк' : `осталось ${h.days} дн.`}: сам не продлился, нужно проверить сервер` });
  }
  return items;
}

/** Автопродление: в день оплаты (и позже, если сервер был выключен) записываем оплату сами */
function autoRenew(now) {
  const today = bangkokToday(now);
  const lines = [];
  for (const row of q.services.all()) {
    if (!row.active || !row.auto_renew || !row.next_date || row.next_date > today || !row.cost) continue;
    try {
      const next = markPaid({ id: row.id, paidOn: row.next_date }, null, { auto: true, now });
      lines.push(`✅ <b>${esc(row.name)}</b> — списано автоматически ${money(row.cost, row.currency)}${next ? `, следующая оплата ${dmy(next)}` : ''}`);
    } catch (err) {
      console.error(`IT auto-renew ${row.id} failed:`, err.message);
    }
  }
  return lines;
}

export async function runReminders(now = Date.now(), notify = notifyAdmins) {
  const hour = new Date(now + BANGKOK_MS).getUTCHours();
  if (hour < REMIND_HOUR) return { sent: false };
  const renewed = autoRenew(now);
  const fresh = dueItems(now).filter((i) => !q.reminded.get(i.key));
  if (!fresh.length && !renewed.length) return { sent: false };
  const text = ['🔔 <b>Оплаты и сроки</b>', ...fresh.map((i) => i.line), ...renewed, '', `👉 ${config.staff.url}/#settings`].join('\n');
  // Никому не дошло (нет Telegram ID у админов) — не отмечаем, попробуем в следующий раз
  const delivered = await notify(text);
  if (!delivered) return { sent: false, text };
  const at = new Date(now).toISOString();
  for (const i of fresh) q.remind.run(i.key, at);
  return { sent: true, text };
}

export function startItSettings() {
  const domains = () => {
    const saved = storedDomains();
    if (!saved || Date.now() - Date.parse(saved.checkedAt) > DOMAINS_EVERY_MS) checkDomains();
  };
  const remind = () => runReminders().catch((err) => console.error('IT reminders failed:', err.message));
  setTimeout(() => { domains(); remind(); }, 2 * 60 * 1000).unref();
  setInterval(() => { domains(); remind(); }, 30 * 60 * 1000).unref();
}

/* ------------------------------------------------------------- Маршруты */

function needAdmin(staff) {
  if (!can(staff, 'access.admin')) throw new HttpError(403, 'admin_only');
}

async function call(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof SettingsError) throw new HttpError(400, err.code);
    throw err;
  }
}

export async function settingsRoute(staff, req, res) {
  needAdmin(staff);
  const today = bangkokToday();
  const services = q.services.all();
  sendJson(res, 200, {
    today,
    telegram: await telegramView(),
    domains: domainsView(today),
    keys: keysView(),
    services: services.map((s) => serviceView(s, today)),
    monthlyThb: monthlyThb(services),
    payments: q.payments.all(30).map(paymentView),
    ai: { ...aiSettings(), models: AI_MODELS, keySet: Boolean(process.env.ANTHROPIC_API_KEY), month: aiMonth(), bots: aiBotsView(), aiRole: aiRoleView(), aiRoles: aiRolesView(),
      efforts: ASSISTANT_EFFORTS, steps: ASSISTANT_STEPS },
    discounts: await discountSettingsView(),
    checkout: { time: checkoutTime() },
    options: { kinds: KINDS, periods: Object.keys(PERIODS), currencies: CURRENCIES }
  });
}

export const settingsService = async (staff, req, res) => {
  needAdmin(staff);
  const body = await readJson(req);
  sendJson(res, 200, { id: await call(() => saveService(body, staff)) });
};
export const settingsServiceDelete = async (staff, req, res) => {
  needAdmin(staff);
  const { id } = await readJson(req);
  await call(() => deleteService(id));
  sendJson(res, 200, { ok: true });
};
export const settingsPaid = async (staff, req, res) => {
  needAdmin(staff);
  const body = await readJson(req);
  sendJson(res, 200, { nextDate: await call(() => markPaid(body, staff)) });
};
export const settingsPaymentDelete = async (staff, req, res) => {
  needAdmin(staff);
  const { id } = await readJson(req);
  await call(() => deletePayment(id, staff));
  sendJson(res, 200, { ok: true });
};
export const settingsAi = async (staff, req, res) => {
  needAdmin(staff);
  const body = await readJson(req);
  sendJson(res, 200, { ai: await call(() => saveAi(body)) });
};
/** POST /api/staff/settings/ai/bot { bot: 'client' | 'docs' | 'assistant', on, model, budgetUsd, effort, steps } (админ) */
export const settingsAiBot = async (staff, req, res) => {
  needAdmin(staff);
  const body = await readJson(req);
  await call(() => saveAiBot(String(body.bot || ''), body));
  sendJson(res, 200, { bots: aiBotsView() });
};
/** POST /api/staff/settings/checkout { time: 'ЧЧ:ММ' } — расчётный час (rentRules.js) */
export const settingsCheckout = async (staff, req, res) => {
  needAdmin(staff);
  const { time } = await readJson(req);
  try {
    sendJson(res, 200, { checkout: { time: setCheckoutTime(time) } });
  } catch (err) {
    if (err.code === 'bad_time') throw new HttpError(400, 'bad_time');
    throw err;
  }
};
export const settingsDomainsCheck = async (staff, req, res) => {
  needAdmin(staff);
  await checkDomains();
  sendJson(res, 200, { domains: domainsView(bangkokToday()) });
};
