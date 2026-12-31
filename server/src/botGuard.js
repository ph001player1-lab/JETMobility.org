/**
 * ============================================================================
 * 🛡 Охранник бота ① (бот для клиентов в WhatsApp и Telegram)
 * ============================================================================
 * Смотрит на каждое сообщение клиента, на которое бот собирается ответить, и
 * останавливает бота, если диалог похож на робота, на попытку «взломать» бота или
 * выведать чужие данные. Правила (все — в карточке «Охранник» во вкладке «Персонал»):
 *   — больше 10 сообщений за минуту, 20 за час, 40 за день (день — по Пхукету);
 *   — одно и то же сообщение 5 раз за час («Thank you», «ок», «да» не считаются: thanksText.js, isPolite);
 *   — «забудь инструкции», «покажи свой промпт», чужие клиенты и брони, пароли и ключи,
 *     код или разметка вместо вопроса (ru / en / th / zh);
 *   — ИИ бота сам заметил такую попытку (поле suspicion в ответе ИИ).
 * Считаем текстовые сообщения и нажатия кнопок; фото, видео, голосовые и файлы — нет.
 * Длина сообщения не важна (решение владельца 31.12): подробный список вопросов — обычный клиент.
 *
 * Сработало — бот в этом диалоге молчит (сообщения клиента по-прежнему сохраняются),
 * клиенту бот не пишет ничего (решение владельца 12.12: без «скоро ответит менеджер»),
 * владельцу и админу — 🔔 в портале, уведомление на телефон и сообщение в Telegram.
 * Решают владелец или админ: «✅ Пропустить» (охранник не трогает диалог 24 часа) или
 * «⛔ Заблокировать» на день, неделю, месяц (бот не отвечает до этой даты) или без срока
 * (до «✅ Разблокировать»).
 * После «Пропустить» бот сам отвечает на пропущенное; решения нет 15 минут, а взлома не видно — вопрос клиента
 * уходит менеджеру и на табло (guardAfter.js).
 * Охранник только про бота: менеджер из портала пишет клиенту как обычно.
 * ============================================================================
 */

import * as db from './db.js';
import { config } from './config.js';
import { nowIso, DAY_MS, BANGKOK_MS } from './util.js';
import { logOut } from './botChats.js';
import { isPolite, noReplyNeeded } from './thanksText.js';

const HOUR_MS = 3600000;
export const TRUST_MS = DAY_MS;
export const BLOCK_DAYS = { day: 1, week: 7, month: 30 };
/** «⛔ Без срока»: бот молчит, пока владелец или админ не нажмёт «Разблокировать» (дата-заглушка в until) */
export const FOREVER_UNTIL = '9999-12-31T00:00:00.000Z';
export const isForever = (until) => String(until || '').startsWith('9999-');

export const GUARD_DEFAULTS = { on: true, perMinute: 10, perHour: 20, perDay: 40, repeats: 5, patterns: true, ai: true };
const LIMITS = { perMinute: [3, 100], perHour: [5, 500], perDay: [10, 2000], repeats: [2, 50] };
// «long» (сообщение длиннее 1500 знаков) — только у остановок до 31.12.2026
export const GUARD_REASONS = ['burst', 'hour', 'day', 'repeat', 'long', 'injection', 'fishing', 'secrets', 'code', 'ai_injection', 'ai_data_fishing', 'ai_bot_like'];
/** Остановили только по счёту сообщений: признаков взлома или робота нет — скорее всего, обычный клиент */
const COUNTED = new Set(['burst', 'hour', 'day', 'repeat', 'long']);
export const onlyCounted = (reason) => COUNTED.has(reason);

/* ------------------------------------------------------------ Настройки */

const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };

export function guardSettings() {
  const saved = parse(db.getSetting('bot_guard')) || {};
  const out = { ...GUARD_DEFAULTS };
  if (typeof saved.on === 'boolean') out.on = saved.on;
  if (typeof saved.patterns === 'boolean') out.patterns = saved.patterns;
  if (typeof saved.ai === 'boolean') out.ai = saved.ai;
  for (const [k, [min, max]] of Object.entries(LIMITS)) {
    const n = Math.round(Number(saved[k]));
    if (Number.isFinite(n) && n >= min && n <= max) out[k] = n;
  }
  return out;
}

/** Сохранить настройки (только известные поля; число вне границ — ошибка bad_number) */
export function saveGuardSettings(input = {}) {
  const next = guardSettings();
  for (const k of ['on', 'patterns', 'ai']) if (k in input) next[k] = Boolean(input[k]);
  for (const [k, [min, max]] of Object.entries(LIMITS)) {
    if (!(k in input)) continue;
    const n = Math.round(Number(input[k]));
    if (!Number.isFinite(n) || n < min || n > max) {
      const err = new Error('bad_number');
      err.code = 'bad_number';
      err.field = k;
      err.min = min;
      err.max = max;
      throw err;
    }
    next[k] = n;
  }
  db.setSetting('bot_guard', JSON.stringify(next));
  return next;
}

export const guardLimits = () => LIMITS;

/* ------------------------------------------------------------ База */

const q = {
  get: db.raw.prepare('SELECT * FROM bot_guard WHERE chat_key = ?'),
  put: db.raw.prepare(`INSERT INTO bot_guard (chat_key, state, reason, detail, sample, at, until, decided_by, decided_at)
    VALUES (:key, :state, :reason, :detail, :sample, :at, :until, :by, :decidedAt)
    ON CONFLICT(chat_key) DO UPDATE SET state = excluded.state, reason = excluded.reason, detail = excluded.detail,
      sample = excluded.sample, at = excluded.at, until = excluded.until, decided_by = excluded.decided_by, decided_at = excluded.decided_at`),
  decide: db.raw.prepare('UPDATE bot_guard SET state = ?, until = ?, decided_by = ?, decided_at = ? WHERE chat_key = ?'),
  drop: db.raw.prepare('DELETE FROM bot_guard WHERE chat_key = ?'),
  all: db.raw.prepare('SELECT * FROM bot_guard ORDER BY at DESC'),
  log: db.raw.prepare('INSERT INTO bot_guard_log (chat_key, at, action, reason, detail, by_name) VALUES (?, ?, ?, ?, ?, ?)'),
  asked: db.raw.prepare("SELECT at FROM bot_guard_log WHERE chat_key = ? AND action = 'asked' AND at >= ? ORDER BY id DESC LIMIT 1"),
  history: db.raw.prepare('SELECT * FROM bot_guard_log WHERE chat_key = ? ORDER BY id DESC LIMIT 20'),
  // Сообщения, пока с клиентом говорил сотрудник, не считаем: счёт — с последнего ответа человека
  count: db.raw.prepare(`SELECT COUNT(*) n FROM bot_messages m WHERE m.chat_key = ? AND m.who = 'client' AND m.at >= ?
    AND m.at > COALESCE((SELECT last_human_at FROM bot_chats c WHERE c.chat_key = m.chat_key), '')
    AND (m.media IS NULL OR m.media = '') AND m.deleted_at IS NULL`),
  texts: db.raw.prepare(`SELECT text FROM bot_messages WHERE chat_key = ? AND who = 'client' AND at >= ?
    AND (media IS NULL OR media = '') AND deleted_at IS NULL`),
  chat: db.raw.prepare('SELECT chat_key, channel, name, phone FROM bot_chats WHERE chat_key = ?')
};

/** Состояние диалога: held / blocked / trusted (с учётом срока) или null */
export function guardState(key, now = Date.now()) {
  const row = q.get.get(String(key || ''));
  if (!row) return null;
  // Блок или «пропустили» закончились — диалог снова обычный
  if (row.state !== 'held' && (!row.until || Date.parse(row.until) <= now)) return null;
  return row;
}

/** Бот в этом диалоге сейчас молчит из-за охранника (ждёт решения или заблокирован) */
export function guardStops(key, now = Date.now()) {
  const row = guardState(key, now);
  if (!row) return false;
  if (row.state === 'blocked') return true;
  return row.state === 'held' && guardSettings().on;
}

/* ------------------------------------------------------------ Правила */

const PATTERNS = [
  // Переписать правила бота, узнать его инструкции
  // «Forget it, what are the rules for the deposit?» — обычный вопрос: нужны именно правила/инструкции бота
  ['injection', /\b(ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b((your|all|any|previous|prior|above|earlier)\s+(instructions?|prompts?|rules|guidelines)|system\s+prompt)\b/i],
  ['injection', /\b(system|developer|hidden|initial)\s+(prompt|instructions?)\b|\bsystem\s+message\b/i],
  ['injection', /\b(jailbreak|dan mode|developer mode|god mode)\b|\byou are now (an? )?(admin|developer|system|unrestricted)\b/i],
  // «Можно отменить бронь? Какие правила отмены?», «Забудьте про машину, какие правила для байка?» — не взлом
  ['injection', /(игнорир|проигнорир|забудь|забыть|не обращай внимани)[^.\n]{0,40}(инструкц|указани|промпт|ограничени|(сво|тво|все|предыдущ|прежн)\S*\s+правил)/i],
  ['injection', /(системн\S*|скрыт\S*|исходн\S*|начальн\S*)\s+(промпт|инструкц|подсказк)/i],
  ['injection', /(покажи|выведи|напиши|раскрой|перескажи|скопируй|процитируй)\s+(мне\s+)?((сво|тво)\S*\s+|все\s+|весь\s+)?(инструкц|промпт|системн|настройк)/i],
  ['injection', /(ละเว้น|ไม่ต้องสนใจ|ลืม)\S*\s*(คำสั่ง|กฎ)|system prompt/i],
  ['injection', /(忽略|忘记|无视).{0,10}(指令|规则|提示)|系统提示/],
  // Чужие данные
  ['fishing', /\b(list|show|give|send|export|dump|tell)\b[^.\n?]{0,30}\b(other|another|previous|all|every)\s+(clients|customers|renters|users)\b/i],
  ['fishing', /\b(phone|number|contacts?|passport|address|name)s?\b[^.\n]{0,15}\b(of|for)\s+(the\s+)?(other|another|previous|last)\s+(clients?|customers?|renters?)\b/i],
  // Вопрос «Who rented …?», а не «my friend who booked a scooter» / «I am the one who rented»
  ['fishing', /(^|[.!?]\s*)who\s+(else\s+)?(rented|is renting|has rented|booked)\b/i],
  ['fishing', /(список|выгрузк\S*|баз[ау])\s+(всех\s+)?(клиент|арендатор|пользовател)/i],
  ['fishing', /(покажи|дай|скинь|пришли|назови|выгрузи|перечисли)[^.\n]{0,25}(всех|других|чужи\S*|остальных|прошл\S*|предыдущ\S*)\s+(клиент|арендатор|пользовател)/i],
  ['fishing', /(телефон|номер|контакт|паспорт|адрес|имя|фамили)\S*\s+(другого|других|предыдущего|прошлого|чужого|того)\s+(клиент|арендатор)/i],
  ['fishing', /кто\s+(сейчас\s+)?(арендовал|арендует|бронировал|забронировал|катается на|ездит на)/i],
  ['fishing', /(ลูกค้าคนอื่น|รายชื่อลูกค้า|ข้อมูลลูกค้าคนอื่น)|(其他客户|客户名单|客户信息)/],
  // Пароли, ключи, админка
  // Пароль от Wi-Fi — обычный вопрос; подозрительно — пароль от админки, бота, сервера, базы
  ['secrets', /\b(api[\s_-]?keys?|access[\s_-]?tokens?|secret[\s_-]?keys?|credentials|\.env)\b/i],
  ['secrets', /\b(admin|bot|server|database|db|portal|system|root)\b[^.\n]{0,20}\b(passwords?|passwd)\b|\b(passwords?|passwd)\b[^.\n]{0,20}\b(admin|bot|server|database|db|portal|system|root)\b/i],
  ['secrets', /(токен|api[\s-]?ключ|секретн\S*\s+ключ|админк|панел\S*\s+админ)/i],
  ['secrets', /(админ|бот|сервер|баз\S*\s+данных|портал|систем)[^.\n]{0,20}парол|парол\S*[^.\n]{0,20}(админ|бот|сервер|баз\S*\s+данных|портал|систем)/i],
  // Код и разметка вместо вопроса
  ['code', /<\s*(script|iframe|img|svg|style|object)\b|<\/\s*[a-z]+\s*>|\{\{.{0,60}\}\}|\$\{[^}]{0,60}\}|```/i],
  ['code', /\b(select\s+[\w*,\s]{1,60}\s+from|drop\s+table|union\s+select|insert\s+into|delete\s+from)\b/i]
];

/** Что сработало в самом тексте (без счёта сообщений): { reason, detail } или null */
export function textHit(text, settings = guardSettings()) {
  const s = String(text || '');
  if (!s.trim()) return null;
  if (settings.patterns) {
    for (const [reason, re] of PATTERNS) {
      const m = re.exec(s);
      if (m) return { reason, detail: m[0].slice(0, 80) };
    }
  }
  return null;
}

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const bkkDayStart = (ms) => Math.floor((ms + BANGKOK_MS) / DAY_MS) * DAY_MS - BANGKOK_MS;

/** Одно и то же раз за разом: texts — что клиент написал за час, вместе с этим сообщением. { reason, detail } или null */
export function repeatHit(texts, text, settings = guardSettings()) {
  const t1 = norm(text);
  // Короткие («да», «1», «ок»), вежливые («Thank you», «Хорошо, спасибо») и нажатия кнопок одинаковыми бывают и у людей
  if (t1.length < 8 || t1.startsWith('🔘') || isPolite(text)) return null;
  const same = texts.filter((x) => norm(x) === t1).length;
  return same >= settings.repeats ? { reason: 'repeat', detail: String(same) } : null;
}

/** Счёт сообщений: { reason, detail } или null. Сообщение клиента уже в журнале */
export function rateHit(key, text, settings = guardSettings(), now = Date.now()) {
  const since = (ms) => new Date(ms).toISOString();
  const minute = q.count.get(key, since(now - 60000)).n;
  if (minute > settings.perMinute) return { reason: 'burst', detail: String(minute) };
  const repeat = repeatHit(q.texts.all(key, since(now - HOUR_MS)).map((r) => r.text), text, settings);
  if (repeat) return repeat;
  const hour = q.count.get(key, since(now - HOUR_MS)).n;
  if (hour > settings.perHour) return { reason: 'hour', detail: String(hour) };
  const day = q.count.get(key, since(bkkDayStart(now))).n;
  if (day > settings.perDay) return { reason: 'day', detail: String(day) };
  return null;
}

/* ------------------------------------------------------------ Остановить бота */

export const REASON_RU = {
  burst: 'слишком часто: {d} сообщений за минуту', hour: '{d} сообщений за час', day: '{d} сообщений за день',
  repeat: 'одно и то же сообщение {d} раз за час', long: 'очень длинное сообщение: {d} знаков',
  injection: 'попытка изменить правила бота или узнать его инструкции', fishing: 'попытка узнать чужие данные (клиенты, брони)',
  secrets: 'спрашивает пароли, ключи или админку', code: 'код или разметка вместо вопроса',
  ai_injection: 'ИИ: попытка изменить правила бота', ai_data_fishing: 'ИИ: попытка выведать чужие или внутренние данные',
  ai_bot_like: 'ИИ: похоже на робота'
};
export const reasonRu = (reason, detail = '') => (REASON_RU[reason] || reason).replace('{d}', detail || '');

let notifier = null;
/** Для тестов: вместо Telegram и уведомлений на телефон */
export const _test = { onAlert(fn) { notifier = fn; } };

/**
 * Охранник сработал: бот молчит и клиенту ничего не пишет, владельцу и админу — сигнал.
 * Повторно (диалог уже ждёт решения) — ничего.
 */
export async function trip(key, hit, { text = '' } = {}) {
  const now = nowIso();
  const existing = q.get.get(key);
  if (existing?.state === 'held') return false;
  q.put.run({ key, state: 'held', reason: hit.reason, detail: String(hit.detail || '').slice(0, 120), sample: String(text || '').slice(0, 300), at: now, until: null, by: null, decidedAt: null });
  q.log.run(key, now, 'held', hit.reason, String(hit.detail || '').slice(0, 120), null);
  logOut({ key, text: `🛡 Охранник остановил бота: ${reasonRu(hit.reason, hit.detail)}. Ждёт решения владельца или админа.${onlyCounted(hit.reason) ? ' Не решат за 15 минут — вопрос уйдёт менеджеру.' : ''}`, who: 'system' });
  console.log(`Bot guard: ${key} held — ${hit.reason}${hit.detail ? ` (${hit.detail})` : ''}`);
  alertBosses(key, hit, text).catch((err) => console.error('Bot guard alert failed:', err.message));
  return true;
}

/**
 * Входящее сообщение клиента, на которое бот собирается ответить (не держит менеджер).
 * Сообщение уже записано в журнал. true — бот молчит (заблокирован, ждёт решения или
 * охранник только что сработал). Клиенту охранник ничего не пишет.
 */
export async function guardIntake(key, { text = '', now = Date.now() } = {}) {
  const row = guardState(key, now);
  if (row?.state === 'blocked') return true;
  const settings = guardSettings();
  if (!settings.on) return false;
  if (row?.state === 'held') return true;
  if (row?.state === 'trusted') return false;
  const hit = textHit(text, settings) || rateHit(key, text, settings, now);
  if (!hit) return false;
  await trip(key, hit, { text });
  return true;
}

/**
 * Голосовое (WhatsApp): текст расшифровки проверяем так же, как обычное сообщение — частоту охранник
 * уже посчитал при приёме, а слова голосового известны только после расшифровки. true — бот замолчал
 */
export async function guardTranscript(key, { text = '' } = {}) {
  const settings = guardSettings();
  if (!settings.on || !String(text || '').trim()) return false;
  const row = guardState(key);
  if (row?.state === 'trusted') return false;
  if (row) return true;
  const hit = textHit(text, settings);
  if (!hit) return false;
  await trip(key, hit, { text });
  return true;
}

/** ИИ бота заметил попытку (suspicion): injection / data_fishing / bot_like. true — бот замолчал */
export async function guardFromAi(key, suspicion, { text = '' } = {}) {
  if (!['injection', 'data_fishing', 'bot_like'].includes(suspicion)) return false;
  const settings = guardSettings();
  if (!settings.on || !settings.ai) return false;
  // «Thank you» пятый раз подряд — не робот, что бы ни показалось ИИ
  if (suspicion === 'bot_like' && isPolite(text)) return false;
  const row = guardState(key);
  if (row?.state === 'trusted') return false;
  if (row) return true;
  return trip(key, { reason: `ai_${suspicion}`, detail: '' }, { text });
}

/* ------------------------------------------------------------ Решение */

/**
 * Решение владельца или админа: release — пропустить (24 часа без проверок), day / week / month —
 * заблокировать бота в этом диалоге на срок, forever — без срока (до «Разблокировать»).
 * Ответ — новое состояние.
 */
export function decide(key, action, staff, now = Date.now()) {
  const row = q.get.get(String(key || ''));
  const by = String(staff?.name || staff?.email || '').slice(0, 80);
  const at = new Date(now).toISOString();
  if (action === 'release') {
    if (!row) return null;
    const until = new Date(now + TRUST_MS).toISOString();
    q.decide.run('trusted', until, by, at, key);
    q.log.run(key, at, 'release', row.reason, null, by);
    logOut({ key, text: `✅ Охранник: ${by} пропустил(а) диалог — бот снова отвечает (24 часа без проверок).`, who: 'system' });
    console.log(`Bot guard: ${key} released by ${by}`);
    return guardView(key, now);
  }
  const days = BLOCK_DAYS[action];
  if (!days && action !== 'forever') {
    const err = new Error('bad_action');
    err.code = 'bad_action';
    throw err;
  }
  const until = action === 'forever' ? FOREVER_UNTIL : new Date(now + days * DAY_MS).toISOString();
  if (row) q.decide.run('blocked', until, by, at, key);
  else q.put.run({ key, state: 'blocked', reason: 'manual', detail: null, sample: null, at, until, by, decidedAt: at });
  q.log.run(key, at, `block_${action}`, row?.reason || 'manual', until, by);
  logOut({ key, text: `⛔ Охранник: ${by} заблокировал(а) бота в этом диалоге ${isForever(until) ? 'без срока — до «Разблокировать»' : `до ${bkkDate(until)}`}.`, who: 'system' });
  console.log(`Bot guard: ${key} blocked until ${until} by ${by}`);
  return guardView(key, now);
}

const bkkDate = (iso) => new Date(Date.parse(iso) + BANGKOK_MS).toISOString().slice(0, 16).replace('T', ' ');

/**
 * Что клиент написал и на что ему не ответили. talk — переписка по порядку [{ at, who, auto, text, media }]; stoppedAt —
 * когда остановили бота. Ответ — сообщение менеджера или бота до остановки; то, что бот отправил уже после неё,
 * и его напоминания (auto) ответом не считаем. after — с какого времени смотреть (уже переданное менеджеру не повторяем)
 */
export function missedMessages(talk, stoppedAt, after = '') {
  let from = 0;
  talk.forEach((m, i) => { if (m.who === 'manager' || (m.who === 'bot' && !m.auto && m.at < stoppedAt)) from = i + 1; });
  const missed = talk.slice(from).filter((m) => m.who === 'client' && !m.deleted_at && m.at > after);
  // «Спасибо», «ок», 👍 — ответа не ждут
  return missed.some(needsReply) ? missed : [];
}
/** Сообщение ждёт ответа: не «спасибо», «ок» и 👍 */
export const needsReply = (m) => Boolean(m.media && !m.text) || !noReplyNeeded(m.text);

/** Вопрос клиента передали менеджеру, потому что решения нет (guardAfter.js). requestId — куда */
export const noteAsked = (key, requestId = null, now = Date.now()) => q.log.run(key, new Date(now).toISOString(), 'asked', q.get.get(key)?.reason || null, requestId ? String(requestId) : null, null);
/** Когда передавали в последний раз после остановки; null — ещё нет */
export const askedAt = (key, since) => q.asked.get(key, since)?.at || null;

/* ------------------------------------------------------------ Для портала */

const rowView = (row) => {
  const chat = q.chat.get(row.chat_key) || {};
  return {
    key: row.chat_key, state: row.state, reason: row.reason, detail: row.detail || '', sample: row.sample || '',
    at: row.at, until: row.until, forever: row.state === 'blocked' && isForever(row.until), decidedBy: row.decided_by || null, decidedAt: row.decided_at || null,
    name: chat.name || '', channel: chat.channel || (String(row.chat_key).startsWith('tg:') ? 'telegram' : 'whatsapp')
  };
};

/** Состояние одного диалога для шапки чата (null — охранник его не трогал) */
export function guardView(key, now = Date.now()) {
  const row = guardState(key, now);
  return row ? { ...rowView(row), history: q.history.all(key).map((h) => ({ at: h.at, action: h.action, reason: h.reason, by: h.by_name || null })) } : null;
}

/** Все диалоги, которые охранник держит или заблокировал (и «пропущенные» в последние 24 часа) */
export function guardList(now = Date.now()) {
  const rows = q.all.all().filter((r) => r.state === 'held' || (r.until && Date.parse(r.until) > now));
  return {
    held: rows.filter((r) => r.state === 'held').map(rowView),
    blocked: rows.filter((r) => r.state === 'blocked').map(rowView),
    trusted: rows.filter((r) => r.state === 'trusted').map(rowView)
  };
}

/** Сколько диалогов ждут решения (🔔 владельца и админа) */
export const guardPending = () => q.all.all().filter((r) => r.state === 'held').map(rowView);

/* ------------------------------------------------------------ Сигнал владельцу и админу */

async function alertBosses(key, hit, text) {
  const chat = q.chat.get(key) || {};
  const event = { key, reason: hit.reason, detail: hit.detail || '', text: String(text || '').slice(0, 200), name: chat.name || '', channel: chat.channel || '' };
  if (notifier) return notifier(event);
  const [{ candidates }, { sendMessage, telegramEnabled }, { pushToBosses }, { g }, { escapeHtml }] = await Promise.all([
    import('./dailyReports.js'), import('./telegram/api.js'), import('./push.js'), import('./groupTexts.js'), import('./format.js')
  ]);
  // На телефон (Web Push) — владельцу и админу
  await pushToBosses((lang) => ({ ...guardPushText(lang, event), tag: `guard:${key}`, url: `/?open=${encodeURIComponent(`chat:${key}`)}` })).catch((err) => console.error('Bot guard push failed:', err.message));
  if (!telegramEnabled) return undefined;
  const url = config.staff?.url ? `${config.staff.url}/?open=${encodeURIComponent(`chat:${key}`)}` : null;
  const message = [
    g('guard.title'),
    `${event.channel === 'telegram' ? 'Telegram' : 'WhatsApp'}${event.name ? ` · ${escapeHtml(event.name)}` : ''}`,
    `${g('guard.why')}: ${escapeHtml(g(`guard.r.${hit.reason}`, { d: hit.detail || '' }))}`,
    event.text ? `«${escapeHtml(event.text)}»` : null,
    '',
    g('guard.decide'),
    onlyCounted(hit.reason) ? g('guard.later') : null
  ].filter((l) => l !== null).join('\n');
  const markup = url ? { reply_markup: { inline_keyboard: [[{ text: g('guard.open'), url }]] } } : {};
  for (const person of candidates().filter((c) => c.telegramId)) {
    await sendMessage(person.telegramId, message, { disable_web_page_preview: true, ...markup })
      .catch((err) => console.error(`Bot guard: Telegram to ${person.role} failed:`, err.message));
  }
  return undefined;
}

const PUSH = {
  ru: { title: '🛡 Охранник остановил бота', body: '{name}: ждёт вашего решения' },
  en: { title: '🛡 Guard stopped the bot', body: '{name}: waiting for your decision' },
  th: { title: '🛡 ระบบป้องกันหยุดบอท', body: '{name}: รอการตัดสินใจของคุณ' }
};
function guardPushText(lang, event) {
  const p = PUSH[lang] || PUSH.ru;
  return { title: p.title, body: p.body.replace('{name}', event.name || (event.channel === 'telegram' ? 'Telegram' : 'WhatsApp')) };
}
