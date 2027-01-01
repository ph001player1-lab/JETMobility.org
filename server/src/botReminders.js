/**
 * ============================================================================
 * Напоминания клиентам (клиентский бот, номер компании в WhatsApp)
 * ============================================================================
 *   pickup — накануне выдачи по брони (вечером, с 18:00 по Пхукету)
 *   return — накануне возврата по текущей аренде (тоже вечером)
 *            Офис в этот день закрыт (daysOff.js) — не «завтра возврат», а «офис закрыт, откроемся …, время
 *            согласует менеджер»; уходит в последний рабочий вечер (решение владельца 01.01)
 *   nudge  — клиент пропал посреди оформления (бот спросил тип, даты или модель, показал
 *            варианты с ценами или заявку на подтверждение; клиент молчит 3 часа): одно
 *            ненавязчивое «аренда ещё актуальна?»; если бот уже показал варианты с ценами —
 *            «подобрать варианты выгоднее?» (техника продаж). WhatsApp и Telegram (решение
 *            владельца 18.12); открытая заявка у менеджеров (и присоединённая к открытой) — не пишем.
 *            Клиент уже с нашей техникой или с бронью впереди, либо ждёт обещанного ответа — не спрашиваем (01.01.2027).
 *            Один вопрос за разговор; ответил «нет», «уже взял» — 30 дней не спрашиваем (решение владельца 30.12)
 * Брони и аренды — из статусов портала (отчёты группы и события портала):
 * телефон клиента там должен быть. Каждое напоминание — один раз (bot_reminders).
 * Только тем, кто уже писал (всегда, выключить нельзя — запрет владельца, CLAUDE.md):
 * первыми не пишем — только клиентам, у которых есть чат с номером компании (журнал
 * переписки ведётся с подключения бота); напоминание уходит в этот чат. Местный
 * тайский номер (0XX…) — с кодом страны 66 (так находим его чат).
 * Правила «бот пишет сам» (одно сообщение без ответа, свежие клиенты, доставка, лимиты, «не пишите») — autoSend.js.
 * Включает владелец или админ: «Боты» → «ИИ и стиль» → «Напоминания» (по
 * умолчанию выключены); там же список — что уйдёт завтра и что уже ушло.
 * Режим бота «тест» — только тестовым номерам; «выключен» — никому.
 * ============================================================================
 */

import { digits, addDaysIso as addDays } from './util.js';
import * as db from './db.js';
import { t, normalizeLanguage } from './i18n.js';
import { getPortalSnapshot } from './fleet.js';
import { wabotSend, wabotSettings, wabotStatus, waMayAuto } from './wabot.js';
import { workLine } from './waLine.js';
import { listChats, heldBy, logOut, chatByKey, quietOf } from './botChats.js';
import { autoSend } from './autoSend.js';
import { config } from './config.js';
import { escapeHtml } from './format.js';
import { sendMessage as tgSend } from './telegram/api.js';
import { guardStops } from './botGuard.js';
import { samePhone } from './phoneMatch.js';
import { senderOf } from './staffSender.js';
import { refusalOf } from './refusalText.js';
import { closedRun, isDayOff } from './daysOff.js';
import { openPromises } from './promises.js';
import { clientContext, dealNow } from './clientRequests.js';
import { monthHooks } from './apRegistry.js';

const KEY = 'bots.reminders';
const TICK_MS = 10 * 60000;
const BKK_MS = 7 * 3600000;
const DAY_MS = 86400000;
const EVENING_FROM = 18;
const EVENING_TO = 21;
const NUDGE_AFTER_MS = 3 * 3600000;
const TALK_GAP_MS = 7 * DAY_MS;      // клиент молчал неделю и написал снова — это новый разговор
const REFUSED_MS = 30 * DAY_MS;      // отказался — месяц не спрашиваем
const REPLY_MS = 3 * DAY_MS;         // «нет» — ответ на вопрос бота, если пришло за 3 дня
const LOCALES = { en: 'en-GB', ru: 'ru-RU', th: 'th-TH-u-ca-gregory', zh: 'zh-CN' };

const q = {
  // Клиенты, которые сами писали на номер компании (журнал переписки, botChats.js)
  knownChats: db.raw.prepare("SELECT chat_key, address, phone, last_client_at FROM bot_chats WHERE channel = 'whatsapp' AND last_client_at IS NOT NULL"),
  get: db.raw.prepare('SELECT * FROM bot_reminders WHERE ref = ?'),
  add: db.raw.prepare('INSERT OR IGNORE INTO bot_reminders (ref, kind, at, phone, name, what, day, status, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
  recent: db.raw.prepare('SELECT * FROM bot_reminders ORDER BY id DESC LIMIT ?'),
  // Заявка чата у менеджеров (новая или взятая): «ещё актуально?» не нужно — с клиентом уже работают
  openRequest: db.raw.prepare(`SELECT 1 FROM requests WHERE client_chat_id = ? AND status IN ('new', 'taken')
    AND merged_into IS NULL AND archived_at IS NULL LIMIT 1`),
  // Заявку этого чата присоединили к другой: клиента ведут там (requestMerge.js)
  mergedOf: db.raw.prepare('SELECT merged_into FROM requests WHERE client_chat_id = ? AND merged_into IS NOT NULL ORDER BY id DESC LIMIT 5'),
  request: db.raw.prepare('SELECT status, merged_into, archived_at FROM requests WHERE id = ?'),
  // «Ещё актуально?» — и по чату (nudge), и по заявке (followup): для клиента это один вопрос
  asked: db.raw.prepare("SELECT MAX(at) AS at FROM bot_messages WHERE chat_key = ? AND auto IN ('nudge', 'followup')"),
  said: db.raw.prepare("SELECT at, who, text, auto FROM bot_messages WHERE chat_key = ? AND at >= ? ORDER BY id")
};

export function reminderSettings() {
  let saved = {};
  try { saved = JSON.parse(db.getSetting(KEY) || '{}') || {}; } catch { /* по умолчанию — выключены */ }
  // followup — бот сам спрашивает клиента по тихой заявке (requestFollowup.js): по умолчанию включено
  return { pickup: saved.pickup === true, return: saved.return === true, nudge: saved.nudge === true, followup: saved.followup !== false };
}

export function saveReminderSettings(input) {
  const cur = reminderSettings();
  const next = {
    pickup: input.pickup === undefined ? cur.pickup : Boolean(input.pickup),
    return: input.return === undefined ? cur.return : Boolean(input.return),
    nudge: input.nudge === undefined ? cur.nudge : Boolean(input.nudge),
    followup: input.followup === undefined ? cur.followup : Boolean(input.followup)
  };
  db.setSetting(KEY, JSON.stringify(next));
  return next;
}

const bkkDay = (ms) => new Date(ms + BKK_MS).toISOString().slice(0, 10);
const bkkHour = (ms) => new Date(ms + BKK_MS).getUTCHours();

/** Номер для WhatsApp: местный тайский (0XX…, 9–10 цифр) — с кодом страны 66 */
const waNumber = (phone) => {
  const d = digits(phone);
  return /^0\d{8,9}$/.test(d) ? `66${d.slice(1)}` : d;
};
/** Ключ для сравнения номеров: последние 9 цифр (как в CRM) — «081…» и «+6681…» совпадут */
const phoneTail = (phone) => {
  const d = digits(phone);
  return d.length >= 8 ? d.slice(-9) : '';
};

/** Чаты клиентов, которые сами писали на номер компании: последние 9 цифр номера → чаты */
function knownChats() {
  const map = new Map();
  for (const c of q.knownChats.all()) {
    const phone = c.phone || (/^wa:\d+$/.test(c.chat_key) ? c.chat_key.slice(3) : '');
    const tail = phoneTail(phone);
    if (tail) map.set(tail, [...(map.get(tail) || []), { ...c, phone }]);
  }
  return map;
}

/**
 * Чат клиента брони: номер чата WhatsApp — с кодом страны; номер брони с кодом сравниваем целиком,
 * местный — по последним 9 цифрам. Подходят два чата (номера из разных стран) — не угадываем
 */
function chatOfPhone(known, phone) {
  const list = (known.get(phoneTail(phone)) || []).filter((c) => samePhone(phone, c.phone, { bIntl: true }));
  // Один человек на двух линиях (номер компании и рабочий телефон) — там, где писал позже и куда бот может написать
  const one = list.every((c) => digits(c.phone) === digits(list[0].phone));
  if (list.length > 1 && one) return [...list].sort((a, b) => Number(waMayAuto(b.address)) - Number(waMayAuto(a.address)) || String(b.last_client_at).localeCompare(String(a.last_client_at)))[0];
  return list.length === 1 ? list[0] : null;
}

/** Язык клиента: как он говорил с ботом; нет — по имени (кириллица — русский), иначе английский */
function langOf(phone, name, chatKey = null) {
  const saved = db.getChatLanguage(chatKey || `wa:${waNumber(phone)}`);
  if (saved) return normalizeLanguage(saved);
  if (/[Ѐ-ӿ]/.test(name || '')) return 'ru';
  if (/[฀-๿]/.test(name || '')) return 'th';
  return 'en';
}

const longDate = (iso, lang) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(LOCALES[lang] || 'en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });

/** Кому бот может написать сейчас: режим «включён» — всем, «тест» — только тестовым номерам */
/** Режим бота WhatsApp пускает этот номер: «включён» — всем, «тест» — только тестовым */
export function allowedPhone(phone) {
  const { mode, testNumbers } = wabotSettings();
  const d = waNumber(phone);
  if (mode === 'off' || d.length < 8) return false;
  return mode === 'on' || testNumbers.includes(d);
}

/**
 * Что уйдёт завтра (выдачи и возвраты на завтра): [{ ref, kind, day, phone, name, what, plate, status, jid }]
 * status: planned — уйдёт вечером; unknown — клиент нам не писал (включено «только тем, кто писал»);
 * no_phone, blocked (бот выключен или тестовый режим), guard (охранник остановил бота), stop (клиент просил не писать),
 * undelivered (прошлое сообщение не дошло), sent, failed. jid — чат клиента, если он писал.
 */
export async function upcomingReminders(now = Date.now()) {
  const snap = await getPortalSnapshot().catch(() => null);
  // Завтра офис закрыт — сегодня последний рабочий вечер: пишем и тем, у кого срок в любой из закрытых дней подряд
  const tomorrow = addDays(bkkDay(now), 1);
  const off = closedRun(tomorrow);
  const days = new Set([tomorrow, ...off.days]);
  const out = [];
  for (const car of snap?.cars || []) {
    for (const p of car.plan || []) {
      const client = p.client || null;
      const what = car.model || car.plate;
      if (p.kind === 'reserve' && days.has(p.from)) out.push({ ref: `pickup:${p.src}:${p.ref}:${p.from}`, kind: 'pickup', day: p.from, phone: client?.phone || '', name: client?.name || '', what, plate: car.plate });
      // Помесячный клиент завтра платит за следующий месяц, а не возвращает (monthPay.js): «завтра возврат» ему не пишем
      if (p.kind === 'rent' && p.active && days.has(p.to) && !monthHooks.of(car.plate, now)) out.push({ ref: `return:${p.src}:${p.ref}:${p.to}`, kind: 'return', day: p.to, phone: client?.phone || '', name: client?.name || '', what, plate: car.plate });
    }
  }
  const known = knownChats();
  return out.map((r) => {
    const sent = q.get.get(r.ref);
    const chat = chatOfPhone(known, r.phone);
    // guard — охранник остановил бота в этом диалоге или его заблокировали: напоминание не уходит
    // staff — номер сотрудника (курьер взял машину): клиентские напоминания ему не нужны
    const status = sent ? sent.status : !digits(r.phone) ? 'no_phone' : !allowedPhone(r.phone) ? 'blocked' : !chat ? 'unknown'
      : guardStops(chat.chat_key) ? 'guard' : senderOf({ channel: 'whatsapp', phone: r.phone })?.kind === 'staff' ? 'staff'
        : quietOf(chatByKey(chat.chat_key), now)?.why || 'planned';
    return { ...r, status, sentAt: sent?.at || null, jid: chat?.address || null, chatKey: chat?.chat_key || null };
  });
}

export const recentReminders = (n = 30) => q.recent.all(n).map((r) => ({ kind: r.kind, at: r.at, phone: r.phone, name: r.name, what: r.what, day: r.day, status: r.status, error: r.error }));

/** true — попытка была (ушло или сбой), false — правила не пускают (autoSend.js) */
async function sendOne(r, text, now) {
  // Только в чат клиента, который сам писал на номер компании: первыми не пишем (запрет владельца —
  // WhatsApp может заблокировать номер; CLAUDE.md)
  const jid = r.jid;
  if (!jid || !waMayAuto(jid)) return false;
  try {
    if (await autoSend(r.chatKey, r.kind, () => wabotSend(jid, text, null, { auto: r.kind }), now)) return false;
    q.add.run(r.ref, r.kind, new Date().toISOString(), r.phone, r.name || null, r.what || null, r.day || null, 'sent', null);
    console.log(`Reminder ${r.kind} sent to +${waNumber(r.phone)} (${r.what || ''} ${r.day || ''})`);
  } catch (err) {
    q.add.run(r.ref, r.kind, new Date().toISOString(), r.phone, r.name || null, r.what || null, r.day || null, 'failed', String(err.code || err.message).slice(0, 120));
    console.error(`Reminder ${r.kind} to +${waNumber(r.phone)} failed:`, err.code || err.message);
  }
  return true;
}

/** Накануне выдачи и возврата — вечером */
async function eveningReminders(now, force) {
  const s = reminderSettings();
  if (!s.pickup && !s.return) return 0;
  const hour = bkkHour(now);
  if (!force && (hour < EVENING_FROM || hour >= EVENING_TO)) return 0;
  let n = 0;
  for (const r of await upcomingReminders(now)) {
    if (r.status !== 'planned' || !s[r.kind]) continue;
    const lang = langOf(r.phone, r.name, r.chatKey);
    // В закрытый день не зовём: офис не работает, день и время согласует менеджер
    const closed = isDayOff(r.day);
    const key = `${r.kind === 'pickup' ? 'remind_pickup' : 'remind_return'}${closed ? '_closed' : ''}`;
    // Модуль «Курьеры»: тем же сообщением узнаём, привезёт клиент технику или забираем (apReturns.js). Второго сообщения нет
    const returns = r.kind === 'return' && !closed ? await import('./apReturns.js') : null;
    const ask = returns ? await returns.returnQuestion(r, now).catch((err) => { console.error('Reminder: return question failed:', err.message); return null; }) : null;
    if (ask) {
      if (await sendOne(r, t(lang, 'remind_return_how', { date: longDate(r.day, lang), what: r.what, ...ask }), now)) { n += 1; if (q.get.get(r.ref)?.status === 'sent') returns.returnAsked(r, now); }
      continue;
    }
    if (await sendOne(r, t(lang, key, { date: longDate(r.day, lang), what: r.what, ...(closed ? { open: longDate(closedRun(r.day).open, lang) } : {}) }), now)) n += 1;
  }
  return n;
}

// Шаги посреди оформления: тип, даты, модель (обычный бот); выбор модели, заявка на подтверждение,
// «как и когда», номер (Telegram). ИИ ведёт разговор (шаг 'ai') — если уже известен тип или показаны варианты
const NUDGE_STEPS = new Set(['type', 'dates', 'model', 'heard', 'heard_agent', 'heard_other', 'when', 'confirm', 'phone']);

/** Клиент пропал посреди оформления — это и есть повод для «аренда ещё актуальна?» */
export function midBooking(session) {
  if (!session) return false;
  if (NUDGE_STEPS.has(session.step)) return true;
  return session.step === 'ai' && Boolean(session.vehicleType || session.lastShown?.length || session.shown?.length || session.model);
}

/** «Ещё актуально?» в Telegram: в чат клиента (он писал боту сам) + в журнал переписки */
async function sendTelegramNudge(r, text, now) {
  try {
    if (await autoSend(r.chatKey, r.kind, async () => {
      const sent = await tgSend(r.address, escapeHtml(text));
      logOut({ key: r.chatKey, text, who: 'bot', extId: sent?.message_id ?? null, auto: r.kind });
    }, now)) return false;
    q.add.run(r.ref, r.kind, new Date().toISOString(), r.phone || '', r.name || null, null, null, 'sent', null);
    console.log(`Reminder nudge sent to ${r.chatKey}`);
  } catch (err) {
    q.add.run(r.ref, r.kind, new Date().toISOString(), r.phone || '', r.name || null, null, null, 'failed', String(err.code || err.message).slice(0, 120));
    console.error(`Reminder nudge to ${r.chatKey} failed:`, err.code || err.message);
  }
  return true;
}

/** С клиентом уже работают: его заявка открыта или присоединена к открытой */
function inWork(address) {
  if (q.openRequest.get(address)) return true;
  return q.mergedOf.all(address).some(({ merged_into: first }) => {
    let r = q.request.get(first);
    for (let i = 0; r?.merged_into && i < 5; i += 1) r = q.request.get(r.merged_into);
    return Boolean(r && !r.merged_into && !r.archived_at && ['new', 'taken'].includes(r.status));
  });
}

/**
 * Почему «Аренда ещё актуальна?» больше не спрашиваем (решение владельца 30.12, WhatsApp блокирует за повторы):
 * 'asked' — в этом разговоре уже спросили, 'refused' — клиент ответил «нет» или «уже взял»; иначе null
 */
export function nudgeDone(chatKey, now = Date.now()) {
  const list = q.said.all(chatKey, new Date(now - REFUSED_MS).toISOString());
  let ours = null; // последний вопрос бота, на который клиент ещё не ответил
  for (const m of list) {
    if (m.who === 'client') {
      const no = refusalOf(m.text);
      if (no === 'strong' || (no === 'weak' && ours && Date.parse(m.at) - Date.parse(ours.at) <= REPLY_MS)) return 'refused';
    } else ours = m.auto ? m : null;
  }
  const at = q.asked.get(chatKey)?.at;
  if (!at) return null;
  // После вопроса клиент пропадал на неделю и вернулся — разговор новый, спросить можно
  let last = null;
  for (const m of q.said.all(chatKey, new Date(Date.parse(at) - TALK_GAP_MS).toISOString())) {
    if (m.who !== 'client') continue;
    if (m.at > at && Date.parse(m.at) - Date.parse(last || at) >= TALK_GAP_MS) return null;
    last = m.at;
  }
  return 'asked';
}

/**
 * Клиент пропал посреди оформления (спросили тип, даты или модель, показали варианты с ценами или заявку
 * на подтверждение), молчит 3 часа — одно напоминание за разговор. WhatsApp и Telegram; только в чат, где клиент писал сам
 */
async function nudges(now, force, { wa: waOn = true } = {}) {
  if (!reminderSettings().nudge) return 0;
  const hour = bkkHour(now);
  if (!force && (hour < 10 || hour >= 20)) return 0;
  let n = 0, ctx = null;
  const owed = openPromises(now);
  for (const c of listChats(300)) {
    const wa = c.channel === 'whatsapp';
    if (!((wa && waOn) || (c.channel === 'telegram' && config.telegram.token)) || c.last_who !== 'bot' || !c.last_client_at || !c.address) continue;
    const quiet = now - Date.parse(c.last_at);
    if (quiet < NUDGE_AFTER_MS || quiet > DAY_MS) continue;
    const session = db.getSession(c.chat_key);
    if (!midBooking(session) || heldBy(c.chat_key) || guardStops(c.chat_key) || inWork(String(c.address)) || nudgeDone(c.chat_key, now)) continue;
    const phone = c.phone || (/^wa:\d+$/.test(c.chat_key) ? c.chat_key.slice(3) : '');
    if (wa && (!waMayAuto(c.address) || !allowedPhone(phone))) continue;
    const ref = `nudge:${c.chat_key}:${c.last_client_at}`;
    if (q.get.get(ref) || owed.has(c.chat_key)) continue;
    // Клиент уже катается или забронировал — он с нами, «ещё актуально?» не по делу. Заявки может не быть: ищем по номеру и нику
    ctx ||= await clientContext(now);
    if (dealNow({ id: 0, channel: c.channel, client_chat_id: c.address, client_phone: phone, client_username: c.username || null, client_name: c.name }, ctx, now)) continue;
    const lang = normalizeLanguage(db.getChatLanguage(c.chat_key) || 'en');
    const r = { ref, kind: 'nudge', phone, name: c.name, what: null, day: null, jid: c.address, address: c.address, chatKey: c.chat_key };
    // Варианты с ценами уже показаны и клиент замолчал — предлагаем подобрать выгоднее
    const text = t(lang, session?.lastShown?.length ? 'remind_cheaper' : 'remind_nudge');
    if (await (wa ? sendOne(r, text, now) : sendTelegramNudge(r, text, now))) n += 1;
  }
  return n;
}

let running = false;
/** Проверка напоминаний (раз в 10 минут). force — «Отправить сейчас» из портала: без окна по времени */
export async function remindersTick(now = Date.now(), { force = false } = {}) {
  if (running) return 0;
  running = true;
  try {
    // WhatsApp не подключён — вечерние напоминания ждут; «ещё актуально?» в Telegram уходит и без него
    const wa = wabotStatus().connected || (workLine.connected() && workLine.speaks());
    return (wa ? await eveningReminders(now, force) : 0) + (await nudges(now, force, { wa }));
  } catch (err) {
    console.error('Reminders failed:', err.message);
    return 0;
  } finally {
    running = false;
  }
}

export function startReminders() {
  setInterval(() => remindersTick(), TICK_MS).unref();
}
