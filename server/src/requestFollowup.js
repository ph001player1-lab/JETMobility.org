/**
 * ============================================================================
 * Бот сам спрашивает клиента по тихой заявке (решение владельца 22.12)
 * ============================================================================
 * Заявка клиента на этапе «Новая» или «В работе» сутки без движения (клиент не писал, сотрудник не писал,
 * этап не меняли) — бот спрашивает клиента в его же переписке:
 *   «Подскажите, аренда MG3 на 25.12–22.01 ещё актуальна?
 *    1 Да, жду ответа · 2 Договариваюсь с менеджером напрямую · 3 Ещё выбираю · 4 Уже не нужно»
 * Ответы:
 *   1 — ведущему push (заявку никто не взял — строка в группу заявок), клиенту «передал менеджеру»;
 *       клиента по этой заявке больше не спрашиваем 5 дней
 *   2 — отметка «📱 Ведут с личного номера» (requestDirect.js): больше не спрашиваем
 *   3 — бот консультирует дальше; следующий вопрос — после 2 дней тишины
 *   4 — этап «Отказ»; клиенту один раз предлагаем подобрать дешевле; причину, которую он напишет следом,
 *       кладём в «Отказ» («дорого» — причина «Дорого»)
 * Свободный текст в ответ на вопрос: «да» / «нет» — как 1 / 4; «уже взял» — Аналитик ищет его бронь
 * или аренду (requestLinks.recheckRequest), не нашёл — вопрос в группу заявок; «взял в другом месте» —
 * «Отказ» с его словами; другое — просто движение, разговор идёт как обычно.
 * Telegram: молчит после вопроса сутки — второй вопрос; ещё сутки — «Отказ» «🤖 не ответил на 2 вопроса» и архив.
 * WhatsApp (решение владельца 24.12, чтобы не словить бан номера): вопрос один, двое суток тишины — «Отказ» и архив;
 * клиент молчит больше 3 дней, прошлое сообщение не дошло или просил не писать — не спрашиваем и сами не закрываем,
 * решает менеджер (autoSend.js: там же лимит 5 в час и 15 в день). «Не пишите мне» — одно «больше не будем» и тишина.
 * Клиент написал после такого архива — заявка снова «В работе», ведущему push.
 * Один вопрос за разговор (решение владельца 30.12, nudgeDone в botReminders.js): в WhatsApp уже спрашивали — по чату или
 * по заявке — либо клиент ответил «нет», «уже взял»: больше не спрашиваем, заявку ведёт менеджер.
 * Даты прошли, брони нет (Аналитик проверил ещё раз) — тихо в архив с пометкой.
 * У клиента после этой заявки была бронь или аренда, пусть и по другой его заявке (clientRequests.js, решение
 * 25.12) — не спрашиваем и «не ответил» не ставим; аренда на те же даты — заявки объединяет Аналитик.
 *
 * Ход за нами — не спрашиваем и «не ответил» не ставим (решение владельца 01.01.2027): бот пообещал менеджера или клиент
 * задал вопрос, а человек не ответил (promises.js). Клиент молчит, потому что ждёт нас; этим занимается диспетчер.
 * У клиента идёт аренда или впереди бронь (dealNow) — тоже не спрашиваем, даже если её оформили до этой заявки.
 * В заявке нет ни модели, ни дат — общий вопрос «аренда техники ещё актуальна?» не уходит: он не по теме.
 *
 * Кому НЕ пишем: агентам, B2B, сотрудникам; заявкам без переписки (только телефон с сайта — первыми с
 * номера компании не пишем, CLAUDE.md); заявкам с «📱 Ведут с личного номера»; когда разговор держит
 * менеджер или бота остановил охранник; режим бота WhatsApp «выключен» (в «тесте» — только тестовым).
 * Окно 10:00–19:00 по Пхукету, не больше 15 вопросов в час.
 * Выключатель — «Персонал» → Консультант → «Напоминания клиентам» (по умолчанию включено).
 * История — заметками заявки (request_notes, kind fu_*), видна в карточке заявки.
 * ============================================================================
 */

import { autopilotLeads } from './apDealStore.js';
import * as db from './db.js';
import { t, normalizeLanguage } from './i18n.js';
import { config } from './config.js';
import { escapeHtml, formatShortDate } from './format.js';
import { sendMessage as tgSend, inlineKeyboard } from './telegram/api.js';
import { wabotSend, waMayAuto, noteInWaGroup } from './wabot.js';
import { noteInTgGroup } from './staff.js';
import { chatForRequest, clientWrote, heldBy, logOut, quietOf } from './botChats.js';
import { asksStop } from './stopText.js';
import { autoSend, autoStop, unanswered, QUESTIONS } from './autoSend.js';
import { guardStops } from './botGuard.js';
import { directOf, setDirect } from './requestDirect.js';
import { lightDeals, notClient } from './requestDeals.js';
import { recheckRequest } from './requestLinks.js';
import { clientContext, dealAfter, dealNow, mergeClientRequests } from './clientRequests.js';
import { openPromises } from './promises.js';
import { closedRun, dayName } from './daysOff.js';
import { LIMITS } from './dashboard.js';
import { offerChoices, clearChoicesOf } from './channels/wabot.js';
import { allowedPhone, nudgeDone, reminderSettings } from './botReminders.js';
import { pushFollowup } from './push.js';
import { takerEmail } from './access.js';
import { g } from './groupTexts.js';

const TICK_MS = 10 * 60000;
const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;
const BKK_MS = 7 * HOUR_MS;
const QUIET_MS = DAY_MS;            // сутки без движения — вопрос; сутки без ответа — второй вопрос, потом архив
const STOP_ONLY = 80;               // «Не пишите мне» до 80 знаков — в сообщении больше ничего нет
const WA_SILENT_MS = 2 * DAY_MS;    // WhatsApp: один вопрос, двое суток без ответа — архив
const CHOOSING_MS = 2 * DAY_MS;     // «ещё выбираю» — следующий вопрос после 2 дней тишины
const YES_MS = 5 * DAY_MS;          // «да, жду ответа» — клиента по заявке не спрашиваем 5 дней
const PENDING_MS = 2 * DAY_MS;      // ответ текстом на вопрос ловим 2 дня
const WHY_MS = DAY_MS;              // причину отказа ловим сутки после «уже не нужно»
const REOPEN_MS = 30 * DAY_MS;      // клиент написал после архива «не ответил» — вернуть, если архиву до 30 дней
const PER_HOUR = 15;
const MAX_ASKS = 6;                 // вопросов по одной заявке за всё время
const FROM_HOUR = 10;
const TO_HOUR = 19;
const ANSWERS = ['yes', 'direct', 'choosing', 'no'];
const BOT = { email: null, name: 'Бот' };
export const ARCHIVED_SILENT = 'bot:followup';
export const ARCHIVED_DATES = 'bot:dates-passed';

const q = {
  notes: db.raw.prepare("SELECT kind, at, text FROM request_notes WHERE request_id = ? AND substr(kind, 1, 3) = 'fu_' ORDER BY id"),
  note: db.raw.prepare('INSERT INTO request_notes (request_id, at, by_email, by_name, kind, text) VALUES (?, ?, ?, ?, ?, ?)'),
  asksSince: db.raw.prepare("SELECT COUNT(*) AS n FROM request_notes WHERE kind = 'fu_ask' AND at >= ?"),
  recent: db.raw.prepare("SELECT DISTINCT request_id FROM request_notes WHERE kind IN ('fu_ask', 'fu_no') AND at >= ?"),
  stageOf: db.raw.prepare('SELECT * FROM request_stages WHERE request_id = ?'),
  ensure: db.raw.prepare('INSERT OR IGNORE INTO request_stages (request_id) VALUES (?)'),
  stage: db.raw.prepare('UPDATE request_stages SET stage = ?, stage_at = ?, stage_by = ?, lost_reason = ?, lost_note = ? WHERE request_id = ?'),
  lostWhy: db.raw.prepare("UPDATE request_stages SET lost_reason = ?, lost_note = ? WHERE request_id = ? AND stage = 'lost'"),
  archive: db.raw.prepare('UPDATE requests SET archived_at = ?, archived_by = ? WHERE id = ? AND archived_at IS NULL'),
  unarchive: db.raw.prepare('UPDATE requests SET archived_at = NULL, archived_by = NULL WHERE id = ? AND archived_by = ?'),
  silentArchived: db.raw.prepare('SELECT * FROM requests WHERE archived_by = ? AND archived_at >= ? AND merged_into IS NULL ORDER BY id DESC')
};

const iso = (ms) => new Date(ms).toISOString();
const ms = (v) => { const n = Date.parse(v || ''); return Number.isFinite(n) ? n : 0; };
const bkkDay = (now) => new Date(now + BKK_MS).toISOString().slice(0, 10);
const bkkHour = (now) => new Date(now + BKK_MS).getUTCHours();
const note = (id, kind, text = null, at = Date.now()) => q.note.run(Number(id), iso(at), BOT.email, BOT.name, kind, text ? String(text).slice(0, 600) : null);
const setStage = (id, stage, reason = null, why = null, at = Date.now()) => {
  q.ensure.run(Number(id));
  q.stage.run(stage, iso(at), BOT.name, reason, why ? String(why).slice(0, 300) : null, Number(id));
};

/** Клиентская заявка, которую бот вообще может вести: не сотрудник, не B2B, не агент */
const forClient = (r) => r && !autopilotLeads(r.id) && !r.merged_into && !notClient(r) && r.sender !== 'agent' && !['agent', 'partner', 'test'].includes(r.channel);

/**
 * Последнее движение по заявке: создали, взяли, меняли этап, клиент или сотрудник писал в переписке,
 * клиент отвечал на вопрос бота. Сам вопрос бота движением не считается
 */
function movedAt(r, chat, notes) {
  const stage = q.stageOf.get(r.id);
  const times = [r.created_at, r.taken_at, stage?.stage_at, chat?.last_client_at, chat?.last_human_at, ...notes.filter((n) => n.kind !== 'fu_ask').map((n) => n.at)];
  return Math.max(0, ...times.map(ms));
}

/** Что делать с заявкой сейчас: 'ask1' | 'ask2' | 'archive' | null. single — вопрос только один (WhatsApp) */
export function nextStep(notes, moved, now = Date.now(), { single = false } = {}) {
  const asks = notes.filter((n) => n.kind === 'fu_ask');
  const answer = notes.filter((n) => n.kind !== 'fu_ask').at(-1) || null;
  if (answer?.kind === 'fu_yes' && now - ms(answer.at) < YES_MS) return null;
  const after = asks.filter((a) => ms(a.at) > moved);
  if (!after.length) {
    if (asks.length >= MAX_ASKS) return null;
    // «Ещё выбираю» — и после этого тишина: следующий вопрос через 2 дня
    const wait = answer?.kind === 'fu_choosing' && ms(answer.at) >= moved - 60000 ? CHOOSING_MS : QUIET_MS;
    return now - moved >= wait ? 'ask1' : null;
  }
  if (now - ms(after.at(-1).at) < (single ? WA_SILENT_MS : QUIET_MS)) return null;
  if (single) return 'archive';
  return after.length === 1 && asks.length < MAX_ASKS ? 'ask2' : 'archive';
}

/** Можно ли сейчас написать в эту переписку: клиент писал сам, бот не остановлен, канал работает */
function reachable(chat) {
  if (!chat?.address || !clientWrote(chat) || heldBy(chat.chat_key) || guardStops(chat.chat_key)) return false;
  if (chat.channel === 'telegram') return Boolean(config.telegram.token);
  if (chat.channel !== 'whatsapp' || !waMayAuto(chat.address)) return false;
  const phone = chat.phone || (/^wa:\d+$/.test(chat.chat_key) ? chat.chat_key.slice(3) : '');
  return allowedPhone(phone);
}

const langOf = (chat, r) => normalizeLanguage(db.getChatLanguage(chat.chat_key) || r.lang || 'en');

/**
 * Почему «аренда … ещё актуальна?» спрашивать нельзя: owed — ход за нами, deal — клиент уже с нашей техникой или с бронью,
 * blank — ни модели, ни дат; null — можно. Случаи — в библиотеке диалогов (правило relevance)
 */
export const notOurAsk = ({ owed = false, deal = false, model = null, from = null, to = null }) => (owed ? 'owed' : deal ? 'deal' : !model && !(from && to) ? 'blank' : null);

/** Вопрос клиента, на который человек так и не ответил, — хоть неделю назад: promises.js помнит только семь дней */
function unansweredQuestion(r, chat) {
  if (r.kind !== 'question') return false;
  const said = db.raw.prepare("SELECT MAX(at) AS at FROM bot_messages WHERE chat_key = ? AND who = 'manager' AND deleted_at IS NULL").get(chat.chat_key)?.at || '';
  return said < r.created_at;
}

/** Офис сейчас закрыт (выходной, вечер, ночь) — день, когда откроется; открыт — null */
export function nextOpen(now = Date.now()) {
  const today = bkkDay(now), hour = bkkHour(now);
  const run = closedRun(today);
  if (run.days.length) return run.open;
  if (hour < LIMITS.workFromHour) return today;
  return hour < LIMITS.workToHour ? null : closedRun(bkkDay(now + DAY_MS)).open;
}

/** Вопрос «аренда ещё актуальна?» с вариантами 1–4 — в переписку клиента */
async function ask(r, chat, n, now) {
  const lang = langOf(chat, r);
  const what = String(r.model || '').replace(/\s*\(.*$/, '').trim() || t(lang, 'fu_vehicle');
  const dates = r.date_from && r.date_to ? t(lang, 'fu_dates', { from: formatShortDate(r.date_from), to: formatShortDate(r.date_to) }) : '';
  const text = t(lang, n === 2 ? 'fu_ask2' : 'fu_ask', { what, dates });
  const options = ANSWERS.map((a, i) => ({ id: `fu:${r.id}.${i + 1}`, title: t(lang, `fu_opt_${a}`) }));
  if (chat.channel === 'whatsapp') {
    // Тот же вид, что у меню бота: «1️⃣ … 4️⃣», клиент отвечает цифрой (wabot.js → pickChoice)
    await wabotSend(chat.address, offerChoices(chat.chat_key, lang, text, options), null, { auto: 'followup' });
  } else {
    const sent = await tgSend(chat.address, escapeHtml(text), { reply_markup: inlineKeyboard(options.map((o) => [{ text: o.title, callback_data: o.id }])) });
    logOut({ key: chat.chat_key, text: `${text}\n${options.map((o) => `▫️ ${o.title}`).join('\n')}`, who: 'bot', extId: sent?.message_id ?? null, auto: 'followup' });
  }
  note(r.id, 'fu_ask', String(n), now);
  console.log(`Follow-up: request #${r.id} — question ${n} sent to ${chat.chat_key}`);
}

/** Клиент так и не ответил: «Отказ» и архив */
function archiveSilent(r, chat, now) {
  setStage(r.id, 'lost', 'no_answer', chat?.channel === 'whatsapp' ? '🤖 не ответил на вопрос бота' : '🤖 не ответил на 2 вопроса', now);
  q.archive.run(iso(now), ARCHIVED_SILENT, r.id);
  note(r.id, 'fu_archive', null, now);
  if (chat) clearChoicesOf(chat.chat_key, 'fu');
  console.log(`Follow-up: request #${r.id} — no answer, archived`);
}

/** Даты прошли, брони нет: Аналитик проверил ещё раз — тихо в архив */
async function closePassed(r, ctx, now) {
  const found = await recheckRequest(r.id, now).catch(() => ({ linked: null }));
  // Бронь на эти даты есть у другой заявки клиента — это не отказ
  if (found.linked || dealAfter(r, ctx)?.trip) return false;
  setStage(r.id, 'lost', 'other', '🤖 даты прошли, брони нет', now);
  q.archive.run(iso(now), ARCHIVED_DATES, r.id);
  note(r.id, 'fu_dates', r.date_from || null, now);
  console.log(`Follow-up: request #${r.id} — dates passed (${r.date_from}), no booking — archived`);
  return true;
}

let running = false;
/**
 * Обход открытых заявок (раз в 10 минут). force — без окна 10–19 (тесты, «Отправить сейчас»).
 * → { asked, archived, passed }
 */
export async function followupTick(now = Date.now(), { force = false } = {}) {
  const out = { asked: 0, archived: 0, passed: 0 };
  if (running || !reminderSettings().followup) return out;
  running = true;
  try {
    await mergeClientRequests(now);
    const list = db.listActiveRequests().filter(forClient);
    if (!list.length) return out;
    const ctx = await clientContext(now);
    const deals = lightDeals(list, now);
    const hour = bkkHour(now);
    const open = force || (hour >= FROM_HOUR && hour < TO_HOUR);
    let budget = PER_HOUR - Number(q.asksSince.get(iso(now - HOUR_MS))?.n || 0);
    const today = bkkDay(now);
    const owed = openPromises(now);
    for (const r of list) {
      if (!['new', 'work'].includes(deals.get(r.id)?.stage)) continue;
      const notes = q.notes.all(r.id);
      const chat = chatForRequest(r);
      const moved = movedAt(r, chat, notes);
      // Даты прошли, а брони нет — заявка больше не нужна (и сутки по ней тихо)
      if (r.date_from && r.date_from < today && now - moved >= QUIET_MS) {
        if (await closePassed(r, ctx, now)) out.passed += 1;
        continue;
      }
      if (directOf(r.id)) continue;
      // Ход за нами (обещали менеджера и не ответили) или клиент уже с нашей техникой — «ещё актуально?» неуместно
      const stop = notOurAsk({ owed: Boolean(chat) && (owed.has(chat.chat_key) || unansweredQuestion(r, chat)), deal: Boolean(dealNow(r, ctx, now)), model: r.model, from: r.date_from, to: r.date_to });
      if (stop === 'owed' || stop === 'deal') continue;
      let step = nextStep(notes, moved, now, { single: chat?.channel === 'whatsapp' });
      if (!step || dealAfter(r, ctx)) continue;
      // WhatsApp: другой вопрос бота («вариант заняли», «ещё выбираете?») остался без ответа — второй раз не пишем
      const silent = step === 'ask1' ? unanswered(chat) : null;
      if (silent) {
        if (!QUESTIONS.includes(silent.kind) || now - ms(silent.at) < WA_SILENT_MS) continue;
        step = 'archive';
      }
      if (step === 'archive') {
        // Сообщение не дошло или клиент просил не писать — это не «не ответил»: решает менеджер
        if (chat?.channel === 'whatsapp' && quietOf(chat, now)) continue;
        archiveSilent(r, chat, now);
        out.archived += 1;
        continue;
      }
      // Спросить не о чем: ни модели, ни дат — «аренда техники ещё актуальна?» звучит не по теме
      if (stop) continue;
      if (!open || budget <= 0 || !reachable(chat) || autoStop(chat, 'followup', now)) continue;
      // Один вопрос за разговор (решение владельца 30.12): уже спросили — по чату или по заявке — или клиент отказался.
      // В Telegram по той же заявке остаётся второй вопрос: он закрывает её
      const said = nudgeDone(chat.chat_key, now);
      if (said === 'refused' || (said && (chat.channel === 'whatsapp' || !notes.some((n) => n.kind === 'fu_ask')))) continue;
      // Аналитик ещё раз ищет бронь или аренду клиента: нашёл — спрашивать нечего
      const found = await recheckRequest(r.id, now).catch(() => ({ linked: null }));
      if (found.linked) continue;
      try {
        if (await autoSend(chat.chat_key, 'followup', () => ask(r, chat, step === 'ask2' ? 2 : 1, now), now)) continue;
        out.asked += 1;
        budget -= 1;
      } catch (err) {
        console.error(`Follow-up: question for request #${r.id} failed:`, err.code || err.message);
      }
    }
    return out;
  } finally {
    running = false;
  }
}

export function startFollowups() {
  setInterval(() => followupTick().catch((err) => console.error('Follow-up tick failed:', err.message)), TICK_MS).unref();
}

/* ----------------------------------------------------------- Ответ клиента */

const sameChat = (r, chat) => chatForRequest(r)?.chat_key === chat.key;

/** Ответ на вопрос: 'yes' | 'direct' | 'choosing' | 'no'. words — слова клиента (если ответил текстом) */
async function apply(chat, r, kind, words = '') {
  const lang = normalizeLanguage(db.getChatLanguage(chat.key) || r.lang || 'en');
  const now = Date.now();
  clearChoicesOf(chat.key, 'fu');
  if (kind === 'yes') {
    note(r.id, 'fu_yes', words || null, now);
    const leader = r.status === 'taken' ? takerEmail(r.taken_by_id, r.taken_by_name) : null;
    if (leader) await pushFollowup(leader, r, 'yes').catch((err) => console.error(`Follow-up push #${r.id} failed:`, err.message));
    else if (r.status === 'new') {
      // Заявку никто не взял — строка ответом на её карточку в группе заявок
      const line = g('fu.yes', { id: r.id });
      await noteInWaGroup(r, line).catch((err) => console.error(`Follow-up: WhatsApp group note #${r.id} failed:`, err.message));
      await noteInTgGroup(r, line).catch((err) => console.error(`Follow-up: Telegram group note #${r.id} failed:`, err.message));
    }
    // Офис закрыт — «ответит в ближайшее время» было бы неправдой: называем день, когда откроемся
    const opens = nextOpen(now);
    return chat.ui.send(opens ? t(lang, 'fu_yes_later', { open: dayName(opens, lang), hour: LIMITS.workFromHour }) : t(lang, 'fu_yes_reply'));
  }
  if (kind === 'direct') {
    setDirect(r.id, { channel: chat.channel, contact: '' }, BOT);
    note(r.id, 'fu_direct', words || null, now);
    return chat.ui.send(t(lang, 'fu_direct_reply'));
  }
  if (kind === 'choosing') {
    note(r.id, 'fu_choosing', words || null, now);
    return chat.ui.send(t(lang, 'fu_choosing_reply'));
  }
  // «Уже не нужно» — «Отказ»; причину клиента (если напишет следом) допишем
  setStage(r.id, 'lost', CHEAP.test(words) ? 'expensive' : 'changed_mind', `🤖 Клиент: уже не нужно${words ? ` — «${words}»` : ''}`, now);
  note(r.id, 'fu_no', words || null, now);
  return chat.ui.send(t(lang, 'fu_no_reply'));
}

/**
 * Клиент нажал кнопку (Telegram) или ответил цифрой (WhatsApp): value — «<номер заявки>.<1–4>»
 */
export async function followupChoice(chat, value) {
  const [id, n] = String(value || '').split('.').map(Number);
  await chat.ui.ack?.();
  await chat.ui.closeChoices?.();
  const r = db.getRequest(id);
  const kind = ANSWERS[n - 1];
  // Только своя заявка и только открытая (отвечает не тот чат или заявку уже закрыли — молча)
  if (!kind || !forClient(r) || r.archived_at || !['new', 'taken'].includes(r.status) || !sameChat(r, chat)) return undefined;
  return apply(chat, r, kind);
}

/* ------------------------------------------------------- Ответ текстом */

const plain = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
const YES = new Set(['да', 'ага', 'угу', 'конечно', 'актуально', 'актуальна', 'да актуально', 'да актуальна', 'да жду', 'жду',
  'yes', 'yep', 'yeah', 'sure', 'still relevant', 'yes please', 'ใช่', 'ใช่ค่ะ', 'ใช่ครับ', 'ยังต้องการ', '是', '是的', '需要', '要']);
const NO = new Set(['нет', 'не нужно', 'уже не нужно', 'не надо', 'не актуально', 'неактуально', 'уже не актуально', 'нет спасибо',
  'no', 'nope', 'not needed', 'no longer needed', 'no thanks', 'no thank you', 'ไม่', 'ไม่ต้องการ', 'ไม่ต้องการแล้ว', '不', '不需要', '不用了', '不要']);
// «Уже взял / арендовал / нашёл» — где? Ищем его бронь или аренду
const TOOK = /(уже\s+(взял|взяла|взяли|арендовал|арендовала|арендовали|нашл|нашёл|нашел|снял|сняла|сняли|забронировал|забронировала)|already\s+(rented|booked|found|got|have)|เช่าแล้ว|จองแล้ว|已经租|租好了|已经订)/i;
// …в другом месте — это отказ
const ELSEWHERE = /(друг(ой|ом|ую|ие)\s+(компани|мест|прокат|фирм)|в\s+другом\s+месте|у\s+других|elsewhere|another\s+(company|place|rental|shop)|other\s+(company|place|rental|shop)|ที่อื่น|别家|别的地方)/i;
export const CHEAP = /(дорог|цена\s+высок|expensive|too\s+much|pricey|cheaper|แพง|太贵|贵了)/i;

/** Заявка чата, по которой бот недавно спросил «ещё актуально?» (или ждёт причину отказа): { r, kind } */
function pendingFor(chatKey, now) {
  let best = null;
  for (const { request_id: id } of q.recent.all(iso(now - PENDING_MS))) {
    const r = db.getRequest(id);
    if (!forClient(r) || r.archived_at || chatForRequest(r)?.chat_key !== chatKey) continue;
    const last = q.notes.all(id).at(-1);
    if (!last) continue;
    const at = ms(last.at);
    if (last.kind === 'fu_ask' && now - at < PENDING_MS && (!best || at > best.at)) best = { r, kind: 'ask', at };
    if (last.kind === 'fu_no' && now - at < WHY_MS && (!best || at > best.at)) best = { r, kind: 'why', at };
  }
  return best;
}

/** Клиент снова написал после архива «не ответил на 2 вопроса» — заявка снова «В работе» */
async function reopen(chatKey, now) {
  for (const r of q.silentArchived.all(ARCHIVED_SILENT, iso(now - REOPEN_MS))) {
    if (chatForRequest(r)?.chat_key !== chatKey) continue;
    if (!q.unarchive.run(r.id, ARCHIVED_SILENT).changes) continue;
    setStage(r.id, 'work', null, null, now);
    note(r.id, 'fu_reopen', null, now);
    console.log(`Follow-up: request #${r.id} — client wrote again, back from the archive`);
    const leader = r.status === 'taken' ? takerEmail(r.taken_by_id, r.taken_by_name) : null;
    if (leader) await pushFollowup(leader, r, 'reopen').catch((err) => console.error(`Follow-up push #${r.id} failed:`, err.message));
    else {
      const line = g('fu.reopen', { id: r.id });
      await noteInWaGroup(r, line).catch(() => {});
      await noteInTgGroup(r, line).catch(() => {});
    }
    return r;
  }
  return null;
}

/**
 * Сообщение клиента текстом (до обычного разговора с ботом: wabot.js — перед открытой заявкой,
 * Telegram — в начале handleClientText). true — ответили сами, дальше не разбирать.
 */
export async function followupText(chat, text) {
  const v = String(text || '').trim();
  if (!v || !chat?.key) return false;
  const now = Date.now();
  try {
    // «Не пишите мне» — бот больше не начинает разговор сам (отметку ставит botChats.js), отвечаем один раз
    if (asksStop(v)) {
      clearChoicesOf(chat.key, 'fu');
      const r = db.listActiveRequests().find((x) => forClient(x) && chatForRequest(x)?.chat_key === chat.key);
      if (r) note(r.id, 'fu_stop', v.slice(0, 200), now);
      // В длинном сообщении может быть и вопрос — его разбирает обычный разговор
      if (v.length > STOP_ONLY) return false;
      await chat.ui.send(t(normalizeLanguage(db.getChatLanguage(chat.key) || r?.lang || 'en'), 'stop_reply'));
      return true;
    }
    await reopen(chat.key, now);
    const p = pendingFor(chat.key, now);
    if (!p) return false;
    const { r } = p;
    if (p.kind === 'why') {
      // Причина отказа — в «Отказ»; «дорого» — бот дальше предложит дешевле (обычный разговор)
      q.lostWhy.run(CHEAP.test(v) ? 'expensive' : (q.stageOf.get(r.id)?.lost_reason || 'changed_mind'), `🤖 Клиент: уже не нужно — «${v.slice(0, 200)}»`, r.id);
      note(r.id, 'fu_why', v, now);
      return false;
    }
    const word = plain(v);
    if (YES.has(word)) { await apply(chat, r, 'yes', v); return true; }
    if (NO.has(word)) { await apply(chat, r, 'no', v); return true; }
    if (TOOK.test(v) && ELSEWHERE.test(v)) { await apply(chat, r, 'no', v); return true; }
    if (TOOK.test(v)) {
      clearChoicesOf(chat.key, 'fu');
      const found = await recheckRequest(r.id, now).catch(() => ({ linked: null }));
      // Его бронь или аренда может быть у другой его заявки — тогда группу не спрашиваем
      const deal = found.linked || dealAfter(r, await clientContext(now));
      note(r.id, 'fu_took', `${v.slice(0, 200)}${deal ? ` → ${deal.ref}` : ''}`, now);
      if (!deal) {
        const line = g('fu.took', { id: r.id, text: v.slice(0, 160) });
        await noteInWaGroup(r, line).catch((err) => console.error(`Follow-up: WhatsApp group note #${r.id} failed:`, err.message));
        await noteInTgGroup(r, line).catch((err) => console.error(`Follow-up: Telegram group note #${r.id} failed:`, err.message));
      }
      await chat.ui.send(t(normalizeLanguage(db.getChatLanguage(chat.key) || r.lang || 'en'), 'fu_took_reply'));
      return true;
    }
    // Другое (вопрос, «дорого», уточнение) — это движение: разговор идёт как обычно, цифры вопроса больше не ловим
    clearChoicesOf(chat.key, 'fu');
    note(r.id, 'fu_text', v, now);
    return false;
  } catch (err) {
    console.error(`Follow-up: reply of ${chat.key} failed:`, err.message);
    return false;
  }
}

export const _test = { reachable, movedAt, pendingFor };
