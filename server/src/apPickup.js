/**
 * 🤝 Автопилот берёт новые заявки, которые никто не взял (решение владельца 01.01.2027: «не ждём, когда их возьмёт менеджер»).
 * Раз в минуту, пока включён модуль «Оплата и бронь»:
 *   заявка с моделью и датами — ведём к оплате (apDeal.js): проверка техники, кнопка диспетчеру, реквизиты;
 *   техники на эти даты нет — сразу предлагаем похожую свободную; дата начала прошла — спрашиваем новую; офис сегодня закрыт —
 *   предлагаем начать в первый рабочий день;
 *   вопрос, где клиент уже выбрал даты и технику и хочет внести предоплату, — бот отвечает на эти слова ещё раз: теперь он умеет
 *   оформить бронь сам.
 * Остальное (замена, осмотр, нет дат) остаётся человеку: его зовут тревоги «никто не ответил» (promises.js, apAlerts.js).
 *
 * Пишем только тому, кто сам писал нам, в тот же чат, с 9 до 21. Разговор ведёт человек — не вмешиваемся. Одна и та же заявка
 * берётся один раз: снова — только если у неё поменялись модель, даты или место либо план сняли (событие «replan»: в комбо было
 * больше одной замены) — тогда клиенту сначала объясняем, почему подбираем заново.
 */
import * as db from './db.js';
import { bangkokDay } from './util.js';
import { closedRun, dayName } from './daysOff.js';
import { normalizeLanguage } from './i18n.js';
import { isOn } from './autopilot.js';
import { at } from './apTexts.js';
import { logEvent } from './apEvents.js';
import { dealStart, sigOf } from './apDeal.js';
import { activeDeal, dealOfRequest } from './apDealStore.js';
import { withChat } from './apChat.js';
import { chatForRequest, clientWrote, heldBy } from './botChats.js';
import { isWorkKey } from './waLine.js';
import { untakenNew, closedAt } from './leadRoute.js';
import { directOf } from './requestDirect.js';
import { isTestRequest } from './staffSender.js';

const MODULE = 'pay';
const MIN = 60000;
const HOUR = 60 * MIN;
/** Только что созданную ещё оформляет обычный путь; старше трёх суток — клиент, скорее всего, уже нашёл технику */
const YOUNG_MS = 2 * MIN;
const OLD_MS = 72 * HOUR;
const HOURS = { from: 9, to: 21 };
/** За один раз — не больше: ответы не должны уйти пачкой */
const AT_ONCE = 2;
export const NO_CAR = /^нет машины/;
export const PASSED = /^дата начала прошла/;
export const CLOSED = /^офис сегодня закрыт/;
const HELLO = /^(?:Здравствуйте|Hello|สวัสดี(?:ค่ะ|ครับ)?|您好)[!！,，]?\s*/u;
/** Клиент просит оплату или бронь: «QR for deposit», «to reserve», «куда перевести» */
const PAY_WORDS = /\bqr\b|deposit|депозит|предоплат|оплат|оплач|\bpay|reserv|\bbook|заброни|бронир|реквизит|перев(?:од|ест)|จอง|โอน|预订|付款|定金/iu;
const hour = (now) => new Date(now + 7 * HOUR).getUTCHours();
const parse = (v) => { try { return JSON.parse(v || '{}') || {}; } catch { return {}; } };

let Q = null;
const q = () => Q || (Q = {
  picked: db.raw.prepare("SELECT data FROM ap_events WHERE kind = 'picked' AND request_id = ? AND id > ? ORDER BY id DESC LIMIT 10"),
  refused: db.raw.prepare("SELECT data FROM ap_events WHERE kind = 'manager' AND request_id = ? AND id > ? ORDER BY id DESC LIMIT 1"),
  replan: db.raw.prepare("SELECT MAX(id) id FROM ap_events WHERE kind = 'replan' AND request_id = ?"),
  human: db.raw.prepare("SELECT 1 FROM bot_messages WHERE chat_key = ? AND who = 'manager' AND COALESCE(by_email, '') != 'ai-dispatcher' AND at > ? AND deleted_at IS NULL LIMIT 1"),
  said: db.raw.prepare("SELECT text FROM bot_messages WHERE chat_key = ? AND who = 'client' AND deleted_at IS NULL AND text IS NOT NULL AND text != '' AND at >= ? ORDER BY id DESC LIMIT 30")
});

/** План этой заявки сняли: всё, что было до этого, уже не считается */
const replanned = (r) => q().replan.get(r.id)?.id || 0;
const wasPicked = (r) => q().picked.all(r.id, replanned(r)).some((e) => parse(e.data).sig === sigOf(r));
const refusal = (r) => { const d = parse(q().refused.get(r.id, replanned(r))?.data); return d.sig === sigOf(r) ? String(d.why || '') : ''; };
const mark = (r, c, title, more = {}) => logEvent({ module: MODULE, kind: 'picked', title, data: { sig: sigOf(r), ...more }, chatKey: c.chat_key, requestId: r.id });
const who = (r, c) => r.client_name || c.name || 'клиент';

/** Клиент в вопросе уже назвал даты и технику: бот может довести его до брони сам */
export function readyToBook(session, today = bangkokDay()) {
  const s = session || {};
  return Boolean(s.dateFrom && s.dateTo && s.dateFrom >= today && s.dateTo >= s.dateFrom && (s.model || s.combo || s.focus) && s.step !== 'confirm');
}

/** Ждёт ли эта заявка автопилота; возвращает переписку или null */
function waits(r, now) {
  if (!untakenNew(r) || closedAt(r.id) !== null || directOf(r.id) || r.sender || isTestRequest(r) || r.channel === 'test') return null;
  const age = now - Date.parse(r.created_at);
  if (age < YOUNG_MS || age > OLD_MS) return null;
  const c = chatForRequest(r);
  if (!c || !clientWrote(c) || c.no_auto_at || c.blocked_at || isWorkKey(c.chat_key) || heldBy(c.chat_key)) return null;
  if (activeDeal(c.chat_key) || dealOfRequest(r.id)?.state === 'booked') return null;
  // Человек уже пишет этому клиенту — разговор его
  if (q().human.get(c.chat_key, r.created_at)) return null;
  return wasPicked(r) ? null : c;
}

/** Похожая свободная техника вместо занятой: клиент выбирает, дальше обычный разговор */
async function offerOther(chat, lang, r) {
  const { alternativesFor, offerText } = await import('./requestSnatched.js');
  const days = Math.round((Date.parse(r.date_to) - Date.parse(r.date_from)) / 86400000) + 1;
  const alts = await alternativesFor(r.model, r.vehicle_type, r.date_from, r.date_to, r.estimate_thb ? r.estimate_thb / days : 0).catch(() => []);
  db.saveSession(chat.key, { step: 'ai', vehicleType: r.vehicle_type, dateFrom: r.date_from, dateTo: r.date_to, handover: r.handover || null, handoverTime: r.handover_time || null, whenAsked: true, shown: [], lastShown: alts.map((a) => a.model), at: new Date().toISOString() });
  const text = offerText(lang, { model: r.model, from: r.date_from, to: r.date_to, alts, combo: null, self: true });
  // План сняли посреди разговора: сначала причина, второй раз не здороваемся
  await chat.ui.send(replanned(r) ? `${at(lang, 'one_swap')}\n\n${text.replace(HELLO, '')}` : text);
  return alts.length;
}

async function askDates(chat, lang, r) {
  db.saveSession(chat.key, { step: 'ai', vehicleType: r.vehicle_type, model: r.model, focus: r.model, handover: r.handover || null, handoverTime: r.handover_time || null, whenAsked: true, shown: [], lastShown: [], at: new Date().toISOString() });
  await chat.ui.send(at(lang, 'pick_dates', { model: chat.ui.esc(r.model) }));
}

/** Офис сегодня закрыт: те же даты, но с первого рабочего дня. Клиент ответит «да» — бот оформит */
async function askOpenDay(chat, lang, r, now) {
  const { open } = closedRun(bangkokDay(now));
  const to = r.date_to > open ? r.date_to : null;
  db.saveSession(chat.key, { step: 'ai', vehicleType: r.vehicle_type, model: r.model, focus: r.model, dateFrom: to ? open : null, dateTo: to, handover: r.handover || null, handoverTime: r.handover_time || null, whenAsked: true, shown: [], lastShown: [], at: new Date().toISOString() });
  await chat.ui.send(at(lang, 'pick_closed', { model: chat.ui.esc(r.model), open: dayName(open, lang), to: to ? at(lang, 'pick_closed_to', { day: dayName(to, lang) }) : '' }));
}

async function pickBooking(r, c, now) {
  // Отказ «офис сегодня закрыт» на другой день уже не действует: дата начала прошла
  const before = r.date_from && r.date_from < bangkokDay(now) ? 'дата начала прошла' : refusal(r);
  // Бот уже смотрел эту заявку и оформить не может: решает человек
  if (before && ![NO_CAR, PASSED, CLOSED].some((re) => re.test(before))) return null;
  return withChat(c.chat_key, async (chat) => {
    const fresh = db.getRequest(r.id);
    if (!untakenNew(fresh) || chat.stopped?.()) return 'busy';
    const lang = normalizeLanguage(db.getChatLanguage(c.chat_key) || r.lang);
    if (!before && await dealStart(chat, lang, fresh, {}, now)) { mark(fresh, c, `Взял заявку ${r.id}: ${who(r, c)}, ${r.model}`); return 'deal'; }
    const why = before || refusal(fresh);
    if (NO_CAR.test(why)) {
      const n = await offerOther(chat, lang, fresh);
      mark(fresh, c, `Предложил замену: ${who(r, c)}, вместо ${r.model}`, { offered: n });
      return 'offer';
    }
    if (PASSED.test(why)) { await askDates(chat, lang, fresh); mark(fresh, c, `Спросил новые даты: ${who(r, c)}, ${r.model}`); return 'dates'; }
    if (CLOSED.test(why)) { await askOpenDay(chat, lang, fresh, now); mark(fresh, c, `Предложил начать, когда офис откроется: ${who(r, c)}, ${r.model}`); return 'open'; }
    return null;
  });
}

let replay = async (c, text) => (c.channel === 'telegram' ? (await import('./channels/telegram.js')).answerMissedTg(c, text) : (await import('./wabot.js')).answerMissedWa(c, text));
/** Бот отвечает на уже написанное клиентом, как будто оно только что пришло (ИИ-диспетчер возвращает ему разговор) */
export const replayChat = (c, text) => replay(c, text);
/** Тестам: fn(чат, текст) → ответил ли бот */
export function setReplay(fn) { replay = fn; }

async function pickQuestion(r, c, now) {
  if (!readyToBook(db.getSession(c.chat_key), bangkokDay(now))) return null;
  const text = q().said.all(c.chat_key, new Date(Date.parse(r.created_at) - 24 * HOUR).toISOString()).map((m) => m.text).find((t) => PAY_WORDS.test(t));
  if (!text || !await replay(c, text)) return null;
  mark(r, c, `Отвечаю на вопрос без менеджера: ${who(r, c)}`);
  return 'answer';
}

let busy = false;
/** Раз в минуту. Возвращает, что сделали: [{ id, did }] */
export async function pickupTick(now = Date.now()) {
  const h = hour(now);
  if (busy || !isOn(MODULE) || h < HOURS.from || h >= HOURS.to) return [];
  busy = true;
  const out = [];
  try {
    for (const r of db.listActiveRequests()) {
      if (out.length >= AT_ONCE) break;
      const c = waits(r, now);
      if (!c) continue;
      try {
        const did = r.kind === 'question' ? await pickQuestion(r, c, now) : await pickBooking(r, c, now);
        if (did && did !== 'busy') out.push({ id: r.id, did });
      } catch (err) { console.error(`Autopilot: request #${r.id} not picked up:`, err.code || err.message); }
    }
  } finally { busy = false; }
  if (out.length) console.log(`Autopilot: picked up ${out.map((x) => `#${x.id} (${x.did})`).join(', ')}`);
  return out;
}

export function startPickup() {
  setInterval(() => pickupTick().catch((err) => console.error('Autopilot: pick-up failed:', err.message)), MIN).unref?.();
}
