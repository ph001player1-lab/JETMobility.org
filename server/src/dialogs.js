/**
 * Вкладка «💬 Диалоги» (раздел доступа «dialogs»; по умолчанию — владелец и админ): разговоры
 * клиентов с ботами за период, чтобы понять, почему человек не дошёл до заявки.
 *
 * Воронка: начал разговор → назвал тип и даты → бот показал варианты → выбрал модель → заявка
 * (или вопрос менеджеру). Шаги отмечает сам бот (markStage), когда клиент до них дошёл; заявка —
 * по заявкам, связанным с перепиской (бот, сайт по номеру телефона).
 * Вердикт по диалогу (чем кончился, почему ушёл, ошибка бота) — из вечернего разбора ИИ
 * (reportAi.js) или по кнопке «Разобрать сейчас»; хранится последний.
 * Имена и телефоны — только тем, у кого открыты «Клиенты»; иначе контакты в тексте скрыты.
 */

import * as db from './db.js';
import { bangkokDay, BANGKOK_MS } from './util.js';
import { messagesOf } from './botChats.js';
import { chatKeyOf, outOfCount } from './dialogKind.js';
import { analyzeDialogs, maskContacts, CAUSES } from './reportAi.js';
import { guardState } from './botGuard.js';
import { can } from './roles.js';
import { HttpError, sendJson, readJson } from './http.js';
import { AiError } from './ai/claude.js';
import { unsentDrafts } from './siteDrafts.js';
import { isStaffDialog } from './staffSender.js';

export const STAGES = ['dates', 'options', 'model', 'request'];
export const STATUSES = ['left', 'request', 'talking', 'skip', 'other'];
const OUTCOMES = new Set(['request', 'left', 'talking', 'other']);
// Ещё общаемся: клиент писал меньше 2 часов назад, а ИИ этот диалог не разбирал
const TALKING_MS = 2 * 3600000;
// «Разобрать сейчас»: не больше стольких диалогов за раз (≈1 ¢ за диалог)
export const ANALYZE_MAX = 40;
const MAX_DAYS = 92;

const q = {
  mark: db.raw.prepare('INSERT OR IGNORE INTO bot_funnel (chat_key, day, stage, at) VALUES (?, ?, ?, ?)'),
  stages: db.raw.prepare('SELECT chat_key, stage FROM bot_funnel WHERE day >= ? AND day <= ?'),
  chatStages: db.raw.prepare('SELECT day, stage, at FROM bot_funnel WHERE chat_key = ? ORDER BY at'),
  dialogs: db.raw.prepare(`SELECT m.chat_key, c.rowid rid, c.channel, c.address, c.name, c.phone, c.created_at, MIN(m.at) first_at, MAX(m.at) last_at, COUNT(*) n
    FROM bot_messages m JOIN bot_chats c ON c.chat_key = m.chat_key
    WHERE m.who = 'client' AND m.deleted_at IS NULL AND m.at >= ? AND m.at < ? GROUP BY m.chat_key ORDER BY last_at DESC`),
  requests: db.raw.prepare(`SELECT id, created_at, channel, kind, client_chat_id, client_phone FROM requests
    WHERE created_at >= ? AND created_at < ? AND channel != 'test' AND merged_into IS NULL`),
  verdict: db.raw.prepare('SELECT * FROM dialog_verdicts WHERE chat_key = ?'),
  verdicts: db.raw.prepare('SELECT * FROM dialog_verdicts'),
  putVerdict: db.raw.prepare(`INSERT INTO dialog_verdicts (chat_key, outcome, cause, reason, bot_error, upto, at, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(chat_key) DO UPDATE SET outcome = excluded.outcome, cause = excluded.cause, reason = excluded.reason,
      bot_error = excluded.bot_error, upto = excluded.upto, at = excluded.at, source = excluded.source
    WHERE excluded.upto >= dialog_verdicts.upto`),
  chat: db.raw.prepare('SELECT rowid rid, * FROM bot_chats WHERE chat_key = ?'),
  chatByRid: db.raw.prepare('SELECT rowid rid, * FROM bot_chats WHERE rowid = ?')
};

/** Клиент дошёл до шага воронки (бот зовёт сам); ошибка записи разговору не мешает */
export function markStage(chatKey, stage, now = Date.now()) {
  if (!chatKey || !STAGES.includes(stage)) return;
  try {
    q.mark.run(String(chatKey), bangkokDay(now), stage, new Date(now).toISOString());
  } catch (err) {
    console.error(`Dialog funnel: ${chatKey} ${stage} not saved:`, err.message);
  }
}

/** Сохранить вердикты ИИ; более старый разбор свежий не перезаписывает */
export function saveVerdicts(list, source = 'evening', now = Date.now()) {
  let n = 0;
  for (const v of Array.isArray(list) ? list : []) {
    if (!v?.key || !OUTCOMES.has(v.outcome) || !v.upto) continue;
    q.putVerdict.run(String(v.key), v.outcome, v.cause || null, v.reason || null, v.botError || null, v.upto, new Date(now).toISOString(), source);
    n++;
  }
  return n;
}

/* ------------------------------------------------------------- Период */

const DAY_MS = 86400000;
const dayStart = (day) => Date.parse(`${day}T00:00:00Z`) - BANGKOK_MS;
const validDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

/**
 * Период по Пхукету: today, 7d, 30d или свои даты from–to (включительно, не больше 92 дней).
 * → { from, to (мс, [from, to)), fromDay, toDay, period }
 */
export function periodOf({ period = 'today', from = '', to = '' } = {}, now = Date.now()) {
  const today = bangkokDay(now);
  let fromDay = today;
  let toDay = today;
  if (period === '7d' || period === '30d') fromDay = bangkokDay(dayStart(today) - (period === '7d' ? 6 : 29) * DAY_MS + 1);
  else if (period === 'custom') {
    if (!validDay(from) || !validDay(to) || from > to) {
      const err = new Error('bad_period');
      err.code = 'bad_period';
      throw err;
    }
    fromDay = from;
    toDay = to;
    if ((dayStart(toDay) - dayStart(fromDay)) / DAY_MS >= MAX_DAYS) fromDay = bangkokDay(dayStart(toDay) - (MAX_DAYS - 1) * DAY_MS + 1);
  } else period = 'today';
  return { period, fromDay, toDay, from: dayStart(fromDay), to: Math.min(dayStart(toDay) + DAY_MS, Math.max(now, dayStart(fromDay) + 1)) };
}

/* -------------------------------------------------------------- Данные */

/** Заявки за период → Map(chat_key → [{ id, kind }]) */
function requestsByChat(win) {
  const map = new Map();
  for (const r of q.requests.all(new Date(win.from).toISOString(), new Date(win.to).toISOString())) {
    const key = chatKeyOf(r);
    if (!key) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ id: r.id, kind: r.kind === 'question' ? 'question' : 'rental' });
  }
  return map;
}

const verdictView = (v, lastAt) => (v ? {
  outcome: v.outcome, cause: v.cause || '', reason: v.reason || '', botError: v.bot_error || '', at: v.at, source: v.source,
  // Клиент писал после разбора — вердикт мог устареть
  stale: Boolean(lastAt && v.upto < lastAt)
} : null);

/** Самый дальний шаг: 0 — только начал, 1 — тип и даты, 2 — варианты, 3 — модель, 4 — заявка */
const furthest = (stages, hasRequest) => (hasRequest ? 4 : Math.max(0, ...[...stages].map((s) => STAGES.indexOf(s) + 1)));

function statusOf(row, now) {
  const v = row.verdict && !row.verdict.stale ? row.verdict : null;
  if (row.requests.length) return 'request';
  // Вердикт «заявка» у того, у кого она уже была, — про прежнюю заявку
  if (row.skip) return v?.outcome === 'other' ? 'other' : 'skip';
  if (row.verdict?.outcome === 'request') return 'request';
  if (v?.outcome === 'other') return 'other';
  if (v?.outcome === 'talking' || (!v && now - Date.parse(row.lastAt) < TALKING_MS)) return 'talking';
  return 'left';
}

const keyFor = (chatKey, rid, viewer) => (viewer?.keys || viewer?.clients ? chatKey : `id:${rid}`);

function rowsFor(win, viewer, now) {
  const contacts = Boolean(viewer?.clients);
  const reqs = requestsByChat(win);
  const stages = new Map();
  for (const s of q.stages.all(win.fromDay, win.toDay)) {
    if (!stages.has(s.chat_key)) stages.set(s.chat_key, new Set());
    stages.get(s.chat_key).add(s.stage);
  }
  const verdicts = new Map(q.verdicts.all().map((v) => [v.chat_key, v]));
  // Переписки сотрудников (курьер спросил про клиента) — не клиентские диалоги
  const list = q.dialogs.all(new Date(win.from).toISOString(), new Date(win.to).toISOString()).filter((d) => !isStaffDialog(d));
  // Заявка уже была или клиент только нажал «Старт»: такой диалог не потеря, в воронку и «Без заявки» не входит
  const skip = outOfCount(list, new Set(reqs.keys()), win);
  return list.map((d) => {
    const requests = reqs.get(d.chat_key) || [];
    const g = guardState(d.chat_key, now);
    const row = {
      key: keyFor(d.chat_key, d.rid, viewer),
      channel: d.channel,
      name: contacts ? d.name || '' : '',
      phone: contacts ? d.phone || (/^wa:\d+$/.test(d.chat_key) ? `+${d.chat_key.slice(3)}` : '') : '',
      lang: db.getChatLanguage(d.chat_key) || '',
      messages: d.n,
      firstAt: d.first_at,
      lastAt: d.last_at,
      newClient: Date.parse(d.created_at) >= win.from,
      requests,
      skip: skip.get(d.chat_key) || null,
      stage: furthest(stages.get(d.chat_key) || [], requests.length > 0),
      verdict: verdictView(verdicts.get(d.chat_key), d.last_at),
      guard: g && g.state !== 'trusted' ? { state: g.state, reason: g.reason } : null
    };
    row.status = statusOf(row, now);
    // Вердикт ИИ «заявка», а заявки в портале нет (договорились в переписке) — шаг тоже «заявка»
    if (row.status === 'request') row.stage = 4;
    return row;
  });
}

/**
 * Вкладка целиком: период, воронка, причины ухода, ошибки бота и список диалогов.
 * viewer — { clients: открыты ли «Клиенты» } (имена и телефоны).
 */
export function dialogsView(params = {}, viewer = null, now = Date.now()) {
  const win = periodOf(params, now);
  const rows = rowsFor(win, viewer, now);
  // Воронка — без «не клиент» (спам, партнёры, проверки) и без тех, кто не в счёт (dialogKind.js)
  const real = rows.filter((r) => !['other', 'skip'].includes(r.status));
  const funnel = [0, 1, 2, 3, 4].map((i) => real.filter((r) => r.stage >= i).length);
  const causes = new Map();
  for (const r of rows) if (r.status === 'left' && r.verdict && !r.verdict.stale) causes.set(r.verdict.cause || 'unknown', (causes.get(r.verdict.cause || 'unknown') || 0) + 1);
  const counts = Object.fromEntries(STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length]));
  counts.guard = rows.filter((r) => r.guard).length;
  // Бронь с сайта: нажали «Отправить в WhatsApp / Telegram», но сообщение с кодом так и не пришло
  const site = unsentDrafts(new Date(win.from).toISOString(), new Date(win.to).toISOString(), now).map((d) => ({
    code: d.code, at: d.createdAt, via: d.via, kind: d.data.kind || 'booking', type: d.data.type || null, model: d.data.model || '',
    from: d.data.from || null, to: d.data.to || null, delivery: (d.data.delivery || []).length > 0 || Boolean(d.data.stay),
    stay: viewer?.clients ? d.data.stay || '' : '', lang: d.data.lang || '', estimateThb: d.data.estimateThb || null,
    combo: Boolean(d.data.combo)
  }));
  counts.site = site.length;
  return {
    site,
    period: { period: win.period, from: win.fromDay, to: win.toDay },
    funnel,
    causes: [...causes].map(([cause, n]) => ({ cause, n })).sort((a, b) => b.n - a.n),
    botErrors: rows.filter((r) => r.verdict?.botError).length,
    counts,
    // Без заявки и без свежего разбора — их разберёт «Разобрать сейчас»
    unanalyzed: rows.filter((r) => r.status !== 'request' && (!r.verdict || r.verdict.stale)).length,
    rows,
    contacts: Boolean(viewer?.clients),
    analyzeMax: ANALYZE_MAX
  };
}

/** Один диалог: переписка (последние 80), шаги, заявки, вердикт, охранник */
export function dialogChat(key, viewer = null, now = Date.now()) {
  const k = String(key || '');
  const c = /^id:\d+$/.test(k) ? q.chatByRid.get(Number(k.slice(3))) : q.chat.get(k);
  if (!c) return null;
  const contacts = Boolean(viewer?.clients);
  const messages = messagesOf(c.chat_key, 80).map((m) => ({
    at: m.at, who: m.who, by: m.who === 'manager' ? m.by : null,
    text: contacts ? m.text : maskContacts(m.text), media: m.media || null, deleted: Boolean(m.deleted)
  }));
  const g = guardState(c.chat_key, now);
  return {
    key: keyFor(c.chat_key, c.rid, viewer),
    channel: c.channel,
    name: contacts ? c.name || '' : '',
    phone: contacts ? c.phone || '' : '',
    lang: db.getChatLanguage(c.chat_key) || '',
    stages: q.chatStages.all(c.chat_key),
    verdict: verdictView(q.verdict.get(c.chat_key), c.last_client_at),
    guard: g && g.state !== 'trusted' ? { state: g.state, reason: g.reason } : null,
    messages
  };
}

/**
 * «Разобрать сейчас»: диалоги периода без заявки и без свежего разбора — ИИ (бот ②, задача
 * «разбор диалогов»), не больше ANALYZE_MAX за раз. → { analyzed, left (сколько ещё), usd }
 */
export async function analyzeNow(params = {}, staff = null, now = Date.now()) {
  const win = periodOf(params, now);
  // Внутри сервера — настоящие ключи чатов (ИИ контакты всё равно не получает)
  const rows = rowsFor(win, { clients: false, keys: true }, now)
    .filter((r) => r.status !== 'request' && (!r.verdict || r.verdict.stale));
  if (!rows.length) return { analyzed: 0, left: 0, usd: 0 };
  // Свежие первыми; ИИ получает их в том же виде, что и вечерний разбор
  const pick = rows.slice(0, ANALYZE_MAX);
  const dialogs = q.dialogs.all(new Date(win.from).toISOString(), new Date(win.to).toISOString())
    .filter((d) => pick.some((r) => r.key === d.chat_key))
    .sort((a, b) => a.last_at.localeCompare(b.last_at));
  const requests = q.requests.all(new Date(win.from).toISOString(), new Date(win.to).toISOString());
  const result = await analyzeDialogs({ from: win.from, to: Math.min(win.to, now), kind: 'manual' }, dialogs, requests);
  const analyzed = saveVerdicts(result.verdicts, 'manual', now);
  console.log(`Dialogs: ${analyzed} analyzed by ${staff?.email || 'system'} ($${(result.usd || 0).toFixed(3)})`);
  return { analyzed, left: Math.max(0, rows.length - pick.length), usd: result.usd || 0 };
}

export { CAUSES };

/* ------------------------------------------------------------- Маршруты */

const need = (staff) => { if (!can(staff, 'dialogs.view')) throw new HttpError(403, 'forbidden'); };
// Ключ чата («wa:66…») содержит номер: тем, кому закрыты и «Клиенты», и «Переписки», — только номер строки
const viewerOf = (staff) => ({ clients: can(staff, 'clients.view'), keys: can(staff, 'clients.view') || can(staff, 'bots.view') });
const paramsOf = (src) => ({ period: String(src.period || 'today'), from: String(src.from || ''), to: String(src.to || '') });

function badPeriod(err) {
  if (err.code === 'bad_period') throw new HttpError(400, 'bad_period');
  throw err;
}

/** GET /api/staff/dialogs?period=today|7d|30d|custom&from=&to= */
export async function dialogsRoute(staff, req, res) {
  need(staff);
  const url = new URL(req.url, 'http://x');
  let view;
  try { view = dialogsView(paramsOf(Object.fromEntries(url.searchParams)), viewerOf(staff)); } catch (err) { badPeriod(err); }
  sendJson(res, 200, view);
}

/** GET /api/staff/dialogs/chat?key= — переписка одного диалога (только чтение) */
export async function dialogChatRoute(staff, req, res) {
  need(staff);
  const url = new URL(req.url, 'http://x');
  const chat = dialogChat(url.searchParams.get('key'), viewerOf(staff));
  if (!chat) throw new HttpError(404, 'not_found');
  sendJson(res, 200, { chat });
}

/** POST /api/staff/dialogs/analyze { period, from, to } — «Разобрать сейчас» */
export async function dialogsAnalyzeRoute(staff, req, res) {
  need(staff);
  const body = await readJson(req);
  let out;
  try {
    out = await analyzeNow(paramsOf(body || {}), staff);
  } catch (err) {
    if (err instanceof AiError) throw Object.assign(new HttpError(['ai_no_key', 'ai_limit', 'ai_bot_off', 'ai_bot_budget', 'ai_task_off'].includes(err.code) ? 409 : 502, err.code), { detail: err.detail || '' });
    badPeriod(err);
  }
  let view;
  try { view = dialogsView(paramsOf(body || {}), viewerOf(staff)); } catch (err) { badPeriod(err); }
  sendJson(res, 200, { ...out, view });
}
