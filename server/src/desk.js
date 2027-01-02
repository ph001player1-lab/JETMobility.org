/**
 * ============================================================================
 * 🤖 ИИ-диспетчер: автопилот пульта (решение владельца 01.01.2027)
 * ============================================================================
 * Раз в минуту смотрит на тревоги пульта и решает сам, теми же кнопками, что у человека. Порядок один для всех дел:
 *   сравнил (код: что изменилось) → собрал карточку → решил (правило, а где правила нет — ИИ) → проверил (код) → сделал
 *   или спросил владельца → через 10 минут смотрит, ушла ли тревога.
 *
 * Владелец получает не вопрос, а решение: «Решение … На основании … Согласны?» (deskTg.js). Что можно без него, держит код:
 *   small  — делает сам и пишет об этом одной строкой: вопросы людям, ответ по фактам, такая же свободная техника;
 *   big    — спрашивает, пока не набралось пяти «согласен» подряд или одного «дальше решай сам»; «не согласен» — снова спрашивает;
 *   always — спрашивает всегда: снять оплаченную бронь, скидка, оплата, мощные мотоциклы, новая группа телефона.
 *
 * Чего не делает никогда: не пишет первым клиенту, который нам не писал (каналы — только из apTasks.js), не меняет прайс,
 * «Финансы» и сверки, не обещает того, чего нет в портале. Человек взял разговор — не вмешивается. Аварию человек
 * узнаёт сразу обычной тревогой. Не проверял пульт 5 минут или выключен — тревоги идут как раньше.
 */

import crypto from 'node:crypto';
import * as db from './db.js';
import { HttpError, readJson, sendJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { nowIso, bangkokDay, digits, DAY_MS } from './util.js';
import { desk } from './apRegistry.js';
import { liveEvents, eventById, logEvent } from './apEvents.js';
import { decideOnPult, deliver } from './apAlerts.js';
import { cardOf, askFrom, doFrom } from './pultCard.js';
import { actsDone, undoAct } from './pultActs.js';
import { pultFactsNow, dropPultCache } from './pult.js';
import { roster, tasksOfCard } from './apTasks.js';
import { canAsk, canWrite, notTheirs } from './staffDuty.js';
import { recipients } from './autopilot.js';
import { chatByKey, heldBy, releaseChat } from './botChats.js';
import { replayChat } from './apPickup.js';
import { isPowerful } from './apPay.js';
import { saleStops } from './saleStop.js';
import { dayName, dayOffNow, officeForAi } from './daysOff.js';
import { isWorkTime } from './officeNet.js';
import { isOff, nextMorning } from './staffOff.js';
import { checkText, decide, readWords, review } from './deskAi.js';
import * as tgm from './deskTg.js';
import { checkCase, checkedOf, otherModel, asksReturn, pickedUp } from './deskCheck.js';
import { zoneFlaws } from './deliveryZone.js';
import { openAgreement } from './agreements.js';

const MIN = 60000;
const HOUR = 60 * MIN;
export const TICK_MS = MIN;
/** Столько без проверки — тревоги снова идут прямо человеку */
export const ALIVE_MS = 5 * MIN;
/** Решения ИИ за день, $: дальше только правила, о чём владелец узнаёт один раз */
export const DAY_USD = 2;
const YES_IN_ROW = 5;
const AT_ONCE = 2;
/** По одному делу за день: дальше решает владелец */
const PER_EVENT = 5;
const PER_PERSON_HOUR = 3;
const YELLOW_DAY = 12;
const REMIND_MS = 15 * MIN;
const KEY = 'dispatcher';
export const DESK = { email: 'ai-dispatcher', name: 'ИИ-диспетчер', role: 'admin', roleId: 'admin', perms: [] };

/** Виды решений: что это и насколько свободен в них диспетчер */
export const TRUST = {
  ask_client: { title: 'Спросить клиента', risk: 'small' },
  ask_staff: { title: 'Спросить сотрудника', risk: 'small' },
  reply: { title: 'Ответить клиенту по фактам', risk: 'small' },
  bot: { title: 'Вернуть разговор боту', risk: 'small' },
  close: { title: 'Закрыть решённый вопрос', risk: 'small' },
  agreed: { title: 'Кто едет по договорённости', risk: 'big' },
  move_same: { title: 'Перенести на такую же технику', risk: 'small' },
  ready: { title: 'Отметить «готова»', risk: 'small' },
  reply_risky: { title: 'Ответить с ценой или обещанием', risk: 'big' },
  move_other: { title: 'Перенести на другую модель', risk: 'big' },
  offer_other: { title: 'Предложить клиенту другую модель', risk: 'big' },
  dates: { title: 'Поменять даты брони', risk: 'big' },
  cancel_free: { title: 'Снять бронь без предоплаты', risk: 'big' },
  cancel_paid: { title: 'Снять оплаченную бронь', risk: 'always' },
  power: { title: 'Мощные мотоциклы', risk: 'always' },
  event: { title: 'Оплата, скидка, документы', risk: 'always' }
};

let Q = null;
const q = () => Q || (Q = {
  add: db.raw.prepare(`INSERT INTO disp_cases (at, event_id, event_key, kind, card, title, plate, chat_key, state, risk, trust, option, decision, because, words, by, steps, usd, next_at, sig, story, checked)
    VALUES (:at, :event, :key, :kind, :card, :title, :plate, :chat, :state, :risk, :trust, :option, :decision, :because, :words, :by, :steps, :usd, :next, :sig, :story, :checked)`),
  one: db.raw.prepare('SELECT * FROM disp_cases WHERE id = ?'),
  last: db.raw.prepare('SELECT * FROM disp_cases WHERE event_key = ? ORDER BY id DESC LIMIT 12'),
  open: db.raw.prepare("SELECT * FROM disp_cases WHERE state IN ('ask', 'call') ORDER BY id"),
  since: db.raw.prepare('SELECT * FROM disp_cases WHERE at >= ? ORDER BY id DESC LIMIT 300'),
  unsaid: db.raw.prepare("SELECT * FROM disp_cases WHERE said_at IS NULL AND state IN ('done', 'failed') AND at >= ? ORDER BY id LIMIT 20"),
  said: db.raw.prepare('UPDATE disp_cases SET said_at = ? WHERE id = ?'),
  tg: db.raw.prepare('UPDATE disp_cases SET tg = ? WHERE id = ?'),
  remind: db.raw.prepare('UPDATE disp_cases SET reminded_at = ? WHERE id = ?'),
  set: db.raw.prepare(`UPDATE disp_cases SET state = :state, answered_at = COALESCE(:at, answered_at), answered_by = COALESCE(:who, answered_by), answer = COALESCE(:answer, answer), result = COALESCE(:result, result),
    act_id = COALESCE(:act, act_id), task_id = COALESCE(:task, task_id), steps = :steps, next_at = :next WHERE id = :id`),
  sig: db.raw.prepare('UPDATE disp_cases SET sig = ? WHERE id = ?'),
  spent: db.raw.prepare("SELECT COALESCE(SUM(usd), 0) usd FROM ai_usage WHERE purpose LIKE 'desk_%' AND at >= ?"),
  trust: db.raw.prepare('SELECT * FROM disp_trust WHERE kind = ?'),
  trusts: db.raw.prepare('SELECT * FROM disp_trust'),
  setTrust: db.raw.prepare('INSERT INTO disp_trust (kind, yes, free, changed_at, by_name) VALUES (?, ?, ?, ?, ?) ON CONFLICT(kind) DO UPDATE SET yes = excluded.yes, free = excluded.free, changed_at = excluded.changed_at, by_name = excluded.by_name'),
  hour: db.raw.prepare("SELECT COUNT(*) n FROM ap_tasks WHERE by_email = ? AND who = ? AND at >= ?"),
  yellow: db.raw.prepare("SELECT COUNT(*) n FROM disp_cases WHERE at >= ? AND trust = 'ask_staff' AND kind IN ('ready', 'repair', 'tax', 'noreturn')"),
  talk: db.raw.prepare("SELECT at, who, text, media FROM bot_messages WHERE chat_key = ? AND deleted_at IS NULL AND who != 'system' ORDER BY id DESC LIMIT 14"),
  theirs: db.raw.prepare("SELECT at, text FROM bot_messages WHERE chat_key = ? AND who = 'client' AND deleted_at IS NULL AND text IS NOT NULL AND at >= ? ORDER BY id DESC LIMIT 6"),
  lastClient: db.raw.prepare("SELECT MAX(at) at FROM bot_messages WHERE chat_key = ? AND who = 'client'"),
  review: db.raw.prepare("SELECT * FROM disp_cases WHERE reviewed_at IS NULL AND at >= ? AND state NOT IN ('gone') ORDER BY id LIMIT 40"),
  reviewed: db.raw.prepare('UPDATE disp_cases SET reviewed_at = ? WHERE id = ?')
});
const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const small = (s) => { const t = String(s || '').trim(); return /^\p{Lu}\p{Ll}/u.test(t) ? t[0].toLowerCase() + t.slice(1) : t; };
const hourOf = (now) => new Date(now + 7 * HOUR).getUTCHours();
const isNight = (now) => { const h = hourOf(now); return h >= 22 || h < 8; };
const dayStart = (now) => new Date(Date.parse(`${bangkokDay(now)}T00:00:00+07:00`)).toISOString();

/* ------------------------------------------------------------ Включён, жив, что можно */

export const settings = () => parse(db.getSetting(KEY), {}) || {};
const save = (s) => db.setSetting(KEY, JSON.stringify(s));
let lastAt = 0;
export const isOnDesk = () => Boolean(settings().on);
/** Включён и недавно проверял пульт. Нет — тревоги идут прямо человеку */
export const alive = (now = Date.now()) => isOnDesk() && now - lastAt <= ALIVE_MS;

export function setDesk(on, staff = null, now = Date.now()) {
  const s = settings();
  save({ ...s, on: Boolean(on), changed: { at: nowIso(), by: staff?.name || staff?.email || null } });
  if (on) lastAt = now;
  logEvent({ module: 'base', kind: 'switch', title: `ИИ-диспетчер: ${on ? 'включён' : 'остановлен'}`, by: staff?.name || staff?.email || null });
}
export function setGroup(group) { save({ ...settings(), group: group || null }); }
/** Кого не спрашивать и с какого дня: [{ name, from, to }] */
export function setAway(list) { save({ ...settings(), away: list }); }
const isAway = (name, now) => (settings().away || []).some((a) => a.name && String(name || '').toLowerCase().includes(String(a.name).toLowerCase())
  && (!a.from || bangkokDay(now) >= a.from) && (!a.to || bangkokDay(now) <= a.to));

export function trustOf(kind) {
  const t = TRUST[kind] || TRUST.event;
  const row = q().trust.get(kind);
  return { kind, title: t.title, risk: t.risk, yes: row?.yes || 0, free: t.risk === 'always' ? false : row?.free === null || row?.free === undefined ? t.risk === 'small' : Boolean(row.free), by: row?.by_name || null };
}
function learn(kind, word, by) {
  if (!TRUST[kind] || TRUST[kind].risk === 'always') return;
  const cur = trustOf(kind);
  const yes = word === 'yes' ? cur.yes + 1 : word === 'no' ? 0 : cur.yes;
  const free = word === 'no' ? 0 : word === 'self' || yes >= YES_IN_ROW ? 1 : cur.free ? 1 : 0;
  q().setTrust.run(kind, yes, free, nowIso(), by || null);
}
export function setTrust(kind, free, by) { if (TRUST[kind] && TRUST[kind].risk !== 'always') q().setTrust.run(kind, 0, free ? 1 : 0, nowIso(), by || null); }

const spent = (now) => q().spent.get(dayStart(now)).usd;
const aiReady = (now) => spent(now) < DAY_USD;

/* ------------------------------------------------------------ Что можно сделать с этим делом */

const ALERTS = new Set(['clash', 'courier', 'agreed', 'promise', 'call', 'here', 'late', 'noreturn', 'howreturn', 'ready', 'repair', 'tax', 'trouble', 'noanswer']);
const ours = (e) => (ALERTS.has(e.kind) && ['alerts', 'base'].includes(e.module)) || (e.kind === 'phone_wait' && e.module === 'phone');
/** События модулей, где рекомендация уже есть (main): владельцу — решение с основанием, а не голые кнопки */
const ASKS = new Set(['approve', 'receipt', 'nocar', 'unpaid', 'discount', 'phone_group']);
const leanOf = (e) => (e.data?.acts || []).find((a) => a.main) || null;
// Вопросы-извинения без дела: клиент и так ждёт, ему нужен ответ
const EMPTY_TEXTS = new Set(['sorry', 'back', 'prepay']);
/** «клиента Клиент …018» → «клиента …018» */
const nm = (name) => String(name || '').replace(/^Клиент\s+(?=…|без)/, '');
const SKIP_ACTS = /^(?:retplan:.*|self|parking|handover|tax|fixed|repair|hold|until|seen|form|form:.*|shift.*|taskoff.*|notclient|own:.*|ask:.*|release)$/;
const NOT_ASKED = new Set(['admin', 'owner', 'finance', 'agent', 'investor', 'guest']);

/** Все действия, доступные по этому делу: [{ id, trust, label, about, … }]. Только то, что код сможет выполнить */
/** own — слова самого владельца: кого спросить, решает он, роль не проверяем */
export async function optionsOf(card, event, now = Date.now(), { own = false } = {}) {
  const out = [];
  // Договорились о времени, а ехать некому: закрыть такой разговор нельзя (agreements.js)
  const pact = event.kind === 'agreed' || Boolean(await pactOf(event.chatKey, now));
  // Вопрос — тому, чья это работа (staffDuty.js): о клиенте и брони — менеджеру, курьеру — только поездки
  const textsFor = (a, p) => (own ? a.texts : a.texts.filter((t) => canAsk(p.roleId, t.key, a.mine)));
  const suits = (a, p) => own || canWrite(p.roleId) || textsFor(a, p).length > 0;
  const people = new Map(roster(now).map((p) => [p.key, p]));
  const asked = card.asked || [];
  const waits = (type, name) => asked.some((t) => t.open && t.target === type && t.name === name);
  // Вопрос снят системой (ушёл не тому) — его ещё никому из нужных людей не задавали
  const done = (key) => asked.some((t) => !t.dropped && (t.ru && t.ru === key || t.text === key));
  const { rows } = await pultFactsNow(now);
  // Технику уже забрали — клиента не спрашиваем, когда он её вернёт
  const back = card.plate ? pickedUp(card.plate, now) : null;
  const gone = (t) => back && (['late', 'when_return', 'extend'].includes(t.key) || asksReturn(t.ru));
  // Другая модель — другая цена и другой риск: решает владелец, мощный мотоцикл — всегда он
  const offerOf = (text) => { const r = rows.filter((x) => x.plate !== card.plate && text.includes(`${x.model} ${x.plate}`))[0]; return r && isPowerful(r.model, r.type) ? 'power' : 'offer_other'; };
  for (const a of card.ask.filter((x) => x.type === 'client' && x.best && x.best !== 'group')) {
    if (waits('client', a.name)) continue;
    for (const t of a.texts) if (!EMPTY_TEXTS.has(t.key) && !done(t.ru) && !gone(t)) out.push({ id: `ask:${a.id}:${t.key}`, type: 'ask', trust: t.key === 'other_model' ? offerOf(t.ru) : 'ask_client', to: a.id, channel: a.best, key: t.key, text: t.ru, who: a.name, label: `${t.key === 'other_model' ? 'предложить замену клиенту' : 'спросить клиента'} ${nm(a.name)}: «${clip(t.ru, 160)}»` });
    if (!event.data?.own) out.push({ id: `say:${a.id}`, type: 'say', trust: 'reply', to: a.id, channel: a.best, who: a.name, label: `написать клиенту ${nm(a.name)}`, about: `write your own message to the client ${a.name}` });
  }
  const night = isNight(now), closed = Boolean(dayOffNow(now)) || !isWorkTime(now);
  let staff = 0;
  for (const a of card.ask.filter((x) => x.type === 'person' && x.best && x.best !== 'group')) {
    const p = people.get(a.to.key);
    if (!p || NOT_ASKED.has(p.roleId) || isAway(p.name, now) || waits('person', a.name) || staff >= 4 || !suits(a, p)) continue;
    // Сегодня выходной — не спрашиваем. Это его дело (он в списке первый) — несрочное ждёт его рабочего дня
    if (isOff(p.key, now)) { if (!staff) out.off ||= p.name; continue; }
    if (night || (closed && event.level !== 'red')) continue;
    // Свой предел на человека. По жёлтому ждём его же следующего часа, а не дёргаем остальных
    if (q().hour.get(DESK.email, p.key, new Date(now - HOUR).toISOString()).n >= PER_PERSON_HOUR) { if (event.level !== 'red') break; continue; }
    staff += 1;
    for (const t of textsFor(a, p)) if (!done(t.ru) && !/…|\.\.\.\s*$/.test(t.ru.slice(-2))) out.push({ id: `ask:${a.id}:${t.key}`, type: 'ask', trust: otherModel(t.ru, { card, rows }) || 'ask_staff', to: a.id, channel: a.best, key: t.key, text: t.ru, who: a.name, role: p.role, ...(own ? { own } : {}), staff: true, label: `${t.task ? 'поручить' : 'спросить'}: ${a.name} (${p.role || 'сотрудник'}), «${clip(t.ru, 160)}»` });
    if (own || canWrite(p.roleId)) out.push({ id: `say:${a.id}`, type: 'say', trust: 'ask_staff', to: a.id, channel: a.best, who: a.name, role: p.role, ...(own ? { own } : { roleId: p.roleId }), staff: true, label: `спросить: ${a.name}`, about: `ask the colleague ${a.name} (${p.role || 'staff'}) your own question` });
  }
  // Писать некому: личной переписки с нужными людьми ещё нет. Первое сообщение отправляет человек с рабочего телефона
  if (!staff && !night) {
    for (const a of card.ask.filter((x) => x.type === 'person' && (!x.best || x.best === 'group') && people.get(x.to.key) && suits(x, people.get(x.to.key))).slice(0, 3)) {
      const p = people.get(a.to.key);
      if (!p?.phones?.length || NOT_ASKED.has(p.roleId) || isAway(p.name, now) || isOff(p.key, now)) continue;
      // Рабочий телефон не привязан — писать с него бесполезно: ответа портал не увидит
      const at = (id) => p.channels.find((c) => c.id === id)?.state;
      if (at('work') !== 'closed' || at('bot') === 'open') continue;
      out.push({ id: `call:${a.id}`, type: 'call', trust: 'ask_staff', key: 'call', person: p.key, phone: p.phones[0], who: a.name, text: HELLO[p.lang] ? HELLO[p.lang](card) : HELLO.en(card),
        label: `попросить вас написать с рабочего телефона: ${a.name}`, about: `no private chat with ${a.name} (${p.role || 'staff'}) yet: ask the owner to send the first message from the work phone` });
      break;
    }
  }
  const stopped = new Set(saleStops(now).map((s) => s.model));
  for (const a of card.acts) {
    if (!a.run || SKIP_ACTS.test(a.id)) continue;
    const base = { type: 'act', act: a.id, values: {}, tell: false };
    if (a.id.startsWith('move:')) {
      for (const [plate, name] of a.fields[0].options) {
        const r = rows.find((x) => x.plate === plate);
        const other = /\(другая модель\)$/.test(String(name));
        // В календаре ремонт или модель снята с продажи — не предлагаем, даже если дни свободны
        if (!r || r.segs.some((s) => s.k === 's' && (s.b === null || s.b >= 0)) || (other && stopped.has(r.model))) continue;
        const power = isPowerful(r.model, r.type);
        const who = a.text?.name || 'клиента';
        out.push({ ...base, id: `${a.id}=${plate}`, trust: !other ? 'move_same' : power ? 'power' : 'move_other', values: { plate }, tell: other && Boolean(a.text), words: other ? a.text?.map?.[plate]?.ru || '' : '',
          label: `перенести бронь, ${who}, на ${r.model} ${plate}`, about: `move the booking of ${who} to ${r.model} ${plate} (${other ? 'ANOTHER model: the client has to agree first' : 'the same model, free on all days'})` });
      }
    } else if (a.id.startsWith('cancel:')) {
      const paid = a.paid !== false;
      out.push({ ...base, id: a.id, trust: paid ? 'cancel_paid' : 'cancel_free', values: Object.fromEntries((a.fields || []).map((f) => [f.name, f.value])), tell: Boolean(a.text), words: a.text?.ru || '', label: small(a.label), about: `${a.label} (${paid ? 'PREPAID booking' : 'no prepayment'})` });
    } else if (a.id.startsWith('dates:')) {
      out.push({ ...base, id: a.id, trust: 'dates', dates: true, tell: Boolean(a.text), label: small(a.label), about: `${a.label}: give from and to` });
    } else if (a.id === 'noreply' || /^ev:\d+:noreply:/.test(a.id)) {
      if (!pact && !out.some((o) => o.id === 'close')) out.push({ ...base, id: 'close', trust: 'close', label: 'закрыть: ответ клиенту уже не нужен', about: 'close: the client already has a full answer or does not need one' });
    } else if (a.id === 'ready') {
      if (asked.some((t) => t.answer && ['taken', 'answered'].includes(t.state) && (t.answer.photo || /^(?:ok|ок|да|yes|ready|готов)/iu.test(t.answer.ru || t.answer.text)))) out.push({ ...base, id: 'ready', trust: 'ready', label: 'отметить «готова»: сотрудник подтвердил' });
    } else if (/^ev:\d+:taskoff/.test(a.id)) out.push({ ...base, id: a.id, trust: 'close', label: 'больше не ждать ответа на этот вопрос' });
  }
  if (event.kind === 'agreed') for (const a of event.data?.acts || []) out.push({ id: `agreed:${a.value}`, type: 'ev', trust: 'event', act: a.act, value: a.value, label: small(a.label), about: `${a.label}: only the owner knows this` });
  const chat = event.chatKey ? chatByKey(event.chatKey) : null;
  if (event.data?.own === 'answer') out.push({ id: 'reply', type: 'reply', trust: 'reply', who: chat?.name || 'клиент', label: 'ответить клиенту', about: 'reply to the client yourself (only facts from the case); after that the assistant continues the conversation' });
  if (chat && !chat.no_auto_at && !chat.blocked_at && ['promise', 'call', 'here', 'phone_wait'].includes(event.kind) && saidLately(chat, now) && !tries(event).some((c) => parse(c.option, {}).type === 'bot'))
    out.push({ id: 'bot', type: 'bot', trust: 'bot', who: chat.name || 'клиент', label: `вернуть разговор боту, ${chat.name || 'клиент'}: он ответит на последние сообщения`, about: 'give the conversation back to our client assistant, it answers the last messages right now' });
  return out;
}
const subject = (card) => [card.title, card.plate && !String(card.title).includes(card.plate) ? card.plate : ''].filter(Boolean).join(' ').replace(/[«»]/g, '').slice(0, 60);
const HELLO = {
  ru: (c) => `Здравствуйте! Это Jet Mobility. Чтобы продолжить по ${subject(c)}, напишите мне, пожалуйста, здесь, что вы на связи.`,
  en: (c) => `Hello! This is Jet Mobility. To continue about ${subject(c)}, please reply here that you are in touch.`,
  th: (c) => `สวัสดีครับ นี่คือ Jet Mobility เรื่อง ${subject(c)} รบกวนตอบกลับที่นี่ว่าติดต่อได้นะครับ`
};
/** Договорённость в этом разговоре, по которой ехать некому */
const pactOf = async (key, now) => (key ? openAgreement(key, now, (await pultFactsNow(now)).view.couriers?.tasks || []) : null);
const tries = (e) => q().last.all(e.key || `e:${e.id}`).filter((c) => c.at >= new Date(Date.now() - 2 * DAY_MS).toISOString());

/* ------------------------------------------------------------ Решить */

const person = (opts, key) => opts.find((o) => o.trust === 'ask_staff' && o.key === key) || null;
const BACK_WORDS = (b) => `${b.task ? 'Забрать технику уже отправляли' : 'По группе техника уже у нас'}: «${clip(b.text, 160)}». Возврат в портале не записан.`;
const client = (opts, key) => opts.find((o) => o.type === 'ask' && o.to.startsWith('client') && o.key === key) || null;

/** Где думать не о чем: правило. { option, because } | { wait } | null — решает ИИ */
function rule(e, card, opts, now, back = null) {
  const waiting = (card.asked || []).filter((t) => t.open);
  const because = card.advice && !/^Спросите/.test(card.advice) ? card.advice : clip(e.text, 300);
  if (e.kind === 'clash') {
    const same = opts.find((o) => o.trust === 'move_same');
    if (same) return { option: same, because: `${because}` };
  }
  // Вечером бот уже спросил клиента: ждём до утра. Клиент не пишет боту — спрашиваем того, кто с ним говорил
  if (e.kind === 'howreturn' && e.data?.asked && e.data.o) return { wait: 60 };
  if (['late', 'noreturn', 'howreturn', 'ready', 'repair', 'tax'].includes(e.kind)) {
    const o = e.kind === 'howreturn' ? client(opts, 'how_return') || person(opts, 'said_when') : e.kind === 'late' ? (back ? null : client(opts, 'late')) || person(opts, 'returned') : e.kind === 'noreturn' ? (e.data?.month ? client(opts, 'extend') : null) || person(opts, 'returned') || client(opts, 'late')
      : e.kind === 'ready' ? opts.find((x) => x.trust === 'ready') || person(opts, 'ready') : e.kind === 'repair' ? person(opts, 'repair') : (e.data?.days ?? 99) <= 7 ? person(opts, 'tax_paid') : null;
    // Просрочку ТО, налог и ремонт напоминаем не каждый день
    const pause = { repair: 2, tax: 7, noreturn: 1, howreturn: 1, ready: 1, late: 0 }[e.kind] * DAY_MS;
    const before = q().last.all(e.key).find((c) => c.trust === 'ask_staff' && c.state === 'done');
    // Возврат не записан: сначала спрашиваем своих. Офис закрыт – ждём утра, клиента в выходной вечер не тревожим
    if (e.kind === 'noreturn' && o?.to?.startsWith('client') && (dayOffNow(now) || !isWorkTime(now))) return { wait: 60 };
    if (!o || waiting.length || (before && now - Date.parse(before.at) < pause)) return { wait: 180 };
    return { option: o, because: back && ['late', 'noreturn'].includes(e.kind) ? BACK_WORDS(back) : clip(`${e.text}`, 300) || because };
  }
  // Договорились с клиентом: просим поехать. Первые такие решения показываем владельцу (trust agreed)
  if (e.kind === 'agreed') { const o = person(opts, { swap: 'swap', deliver: 'deliver' }[e.data?.act] || 'collect'); return o ? { option: { ...o, trust: 'agreed' }, because: clip(e.text, 400) } : waiting.length || e.level !== 'red' ? { wait: 30 } : null; }
  // Взять доставку или забор просим того, кто на смене (он в списке первый)
  if (e.kind === 'courier') { const o = person(opts, e.data?.deliver ? 'deliver' : 'collect'); return o ? { option: o, because: clip(e.text, 300) } : null; }
  if (e.kind === 'here') { const o = person(opts, 'here'); return o ? { option: o, because: clip(e.text, 300) } : null; }
  if (e.kind === 'trouble') { const o = client(opts, 'trouble'); return o ? { option: o, because: `Клиент написал: ${clip(e.text, 240)}` } : { wait: 30 }; }
  return null;
}
/** ИИ не ответил или дневной предел исчерпан: самое полезное из безопасного */
function fallback(e, opts, advice = '') {
  const o = e.kind === 'clash' ? opts.find((x) => x.key === 'other_model' && advice.includes(x.who)) || client(opts, 'other_model') || opts.find((x) => x.trust === 'move_other') || person(opts, 'who_booked') : opts.find((x) => x.id === 'bot') || person(opts, 'answer_client') || person(opts, 'here');
  return o ? { option: o, because: (e.kind === 'clash' && advice) || clip(e.text, 300), plain: true } : null;
}

const WHO = { client: 'client', bot: 'assistant', manager: 'colleague' };
const talkOf = (key) => (key ? q().talk.all(key).reverse().map((m) => ({ at: new Date(Date.parse(m.at) + 7 * HOUR).toISOString().slice(5, 16).replace('T', ' '), who: WHO[m.who] || m.who, text: clip(m.text || `[${m.media || 'file'}]`, 700) })) : []);
const factsOf = (e, card, now) => ({
  event: e, card, talk: talkOf(e.chatKey), day: bangkokDay(now), office: officeForAi(isWorkTime(now), now).split('. ').slice(0, 2).join('. '),
  asked: (card.asked || []).slice(-8).map((t) => `${t.name || 'group'}: «${clip(t.ru || t.text, 200)}» → ${t.answer ? `answered: «${clip(t.answer.ru || t.answer.text, 300)}»${(t.more || []).map((m) => `, «${clip(m.ru || m.text, 200)}»`).join('')}` : `no answer yet, asked ${Math.round((now - Date.parse(t.at)) / MIN)} min ago`}`),
  tried: tries(e).map((c) => `${c.decision} → ${c.state === 'no' ? `the owner said no${c.answer ? `: ${c.answer}` : ''}` : c.result || c.state}`)
});
const knownOf = (f) => JSON.stringify([f.card.facts, f.card.advice, f.event.title, f.event.text, f.talk.map((m) => m.text), f.asked, f.check?.text || '']);

/** Отпечаток дела: пока он тот же, второй раз не решаем */
function sigOf(e, card) {
  const last = e.chatKey ? q().lastClient.get(e.chatKey)?.at || '' : '';
  const asked = (card.asked || []).map((t) => `${t.id}:${t.state}:${t.answer?.at || ''}:${(t.more || []).length}`).join('|');
  return crypto.createHash('sha1').update([e.level, e.text, last, asked].join('\n')).digest('hex').slice(0, 16);
}

/** Проверка кода перед делом: риск, который видит он, а не ИИ. { option, text, risk, note } | { bad } */
export function inspect(option, { text = '', source = 'portal', from = '', to = '' }, known, { card = {}, rows = [], said = '', back = null, pact = null } = {}) {
  const o = { ...option };
  // Клиенту обещали время, а ехать некому: разговор закрывать рано, что бы ни решил ИИ
  if (pact && o.trust === 'close') return { bad: 'договорились о времени, а ехать некому' };
  const words = ['say', 'reply'].includes(o.type) ? text : o.type === 'ask' ? o.text : '';
  // Технику уже забрали: вопрос «когда вернёте» клиенту не уходит, чей бы он ни был
  if (words && !o.staff && back && asksReturn(words)) return { bad: 'технику уже забрали' };
  // Возим и забираем только по Пхукету (deliveryZone.js): другого клиенту не обещаем и не предлагаем
  if (words && !o.staff && zoneFlaws(words).length) return { bad: 'доставка и забор только по Пхукету' };
  // Другую модель предлагают только с согласия владельца — и через сотрудника тоже
  const other = words ? otherModel(words, { card, rows, said }) : null;
  if (['say', 'reply'].includes(o.type)) {
    const c = checkText(text, known);
    if (c.bad) return { bad: c.bad };
    if (o.staff && o.roleId && notTheirs(o.roleId, { text })) return { bad: 'о клиенте спрашиваем менеджера' };
    o.text = text;
    if (other) return { option: { ...o, trust: other }, note: other === 'power' ? 'речь о мощном мотоцикле' : 'это другая модель' };
    if (!o.staff && (c.risky || source === 'none')) return { option: { ...o, trust: 'reply_risky' }, note: c.risky || 'этого факта нет в портале' };
  }
  if (o.dates) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) return { bad: 'новые даты не названы' };
    o.values = { from, to };
  }
  if (other && TRUST[o.trust]?.risk === 'small') o.trust = other;
  return { option: o };
}

const WAITING = 'Жду вашего ответа';
const stepNow = (text, st = 'ok') => ({ at: nowIso(), text: clip(text, 240), st });

function newCase(e, card, { option, decision, because, by, usd = 0, state, sig, next = null, alts = [], note = '', story = '', check = null }) {
  const t = trustOf(option.trust);
  const grounds = [because, note ? `Почему спрашиваю: ${note}.` : ''].filter(Boolean).join(' ');
  const words = ['say', 'reply', 'ask'].includes(option.type) ? option.text || '' : option.tell ? option.words || '' : '';
  // Текст сообщения показываем отдельно: в самом решении он был бы вторым разом
  const short = words ? decision.replace(/: «[^]*$/, '') : decision;
  const steps = [stepNow(`Заметил: ${e.title}`), stepNow(`Аналитик проверил: ${check?.src?.length ? check.src.join(', ') : 'карточку и переписку'}`), state === 'ask' ? stepNow(WAITING, 'wait') : stepNow(`Решил: ${short}`)];
  const id = Number(q().add.run({ at: nowIso(), event: e.id, key: e.key || `e:${e.id}`, kind: e.kind, card: card?.key || null, title: clip(card && e.kind !== 'promise' ? [card.title, e.title.split(': ')[0].toLowerCase()].join(', ') : e.title, 200), plate: e.plate || card?.plate || null,
    chat: e.chatKey || null, state, risk: t.risk, trust: option.trust, option: JSON.stringify({ ...option, alts }), decision: short, because: grounds, words, by, steps: JSON.stringify(steps), usd, next, sig, story: clip(story, 400) || null, checked: check?.src?.length ? JSON.stringify({ src: check.src, lines: check.lines }) : null }).lastInsertRowid);
  return q().one.get(id);
}
function setCase(row, patch, step = null) {
  const steps = parse(q().one.get(row.id)?.steps, []);
  // Дождались: вместо «жду» — кто и что ответил. Решилось само — шага нет
  if (patch.state && patch.state !== 'ask' && steps.at(-1)?.st === 'wait') {
    steps.pop();
    if (patch.who) steps.push(stepNow(`${patch.who}: ${patch.answer || 'ответ получен'}`, 'you'));
  }
  if (step) steps.push(stepNow(step, patch.state === 'failed' ? 'bad' : 'ok'));
  q().set.run({ id: row.id, state: patch.state || row.state, at: patch.at || null, who: patch.who || null, answer: patch.answer || null, result: patch.result ? clip(patch.result, 300) : null, act: patch.act || null, task: patch.task || null, steps: JSON.stringify(steps), next: patch.next ?? null });
  return q().one.get(row.id);
}

/* ------------------------------------------------------------ Сделать */

const ERR = { not_written: 'клиент нам не писал, первым писать нельзя', no_link: 'нет связи с WhatsApp', channel_closed: 'личной переписки с этим человеком нет', busy: 'техника уже занята', gone: 'уже решилось само', send_failed: 'сообщение не ушло' };
const errText = (err) => err.said || ERR[err.code] || ERR[err.message] || 'не получилось';

/** «Завтра» из вчерашнего сообщения — это уже сегодня: вместо слова ставим дату. Опечатки и английский — тоже */
const DAY_WORDS = [[/(?<!\p{L})(?:после\s?завтра|послезавтро|day after tomorr?ow)(?!\p{L})/giu, 2], [/(?<!\p{L})(?:завтра|завтро|завтр|tomorr?ow|tommorr?ow|tmrw?)(?!\p{L})/giu, 1], [/(?<!\p{L})(?:сегодня|сёдня|сегодн[яа]|today|tonight)(?!\p{L})/giu, 0]];
export function datedWords(text, at, now) {
  if (bangkokDay(Date.parse(at)) === bangkokDay(now)) return text;
  const lang = /\p{Script=Cyrillic}/u.test(text) ? 'ru' : 'en';
  return DAY_WORDS.reduce((s, [re, plus]) => s.replace(re, dayName(bangkokDay(Date.parse(at) + plus * DAY_MS), lang)), text);
}
/** Последние слова клиента, на которые ещё нет ответа человека. «1» — кнопка, её бот уже принял: повторять нечего */
function saidLately(chat, now) {
  const all = q().theirs.all(chat.chat_key, new Date(now - 72 * HOUR).toISOString()).reverse().map((m) => datedWords(String(m.text).trim(), m.at, now)).filter(Boolean);
  return all.filter((t) => !/^\d{1,2}[\s\p{Emoji}\uFE0F\u20E3]*$/u.test(t)).slice(-3).join('\n');
}

/** Выполнить решение. Возвращает { result, act, task, next } или бросает ошибку */
async function perform(row, option, now, by = null) {
  const e = eventById(row.event_id);
  if (!e || (e.doneAt && option.type !== 'bot')) throw new HttpError(409, 'gone');
  if (option.type === 'ev') {
    const said = await decideOnPult(e.id, { act: option.act, value: option.value }, DESK);
    if (!said || said.keep) throw Object.assign(new HttpError(409, 'not_done'), { said: said?.text || 'уже решено' });
    return { result: said.text };
  }
  // Рабочий телефон: разговор отдаём боту тем же действием, что и кнопка «Пусть ответит бот»
  if (option.type === 'bot' && e.kind === 'phone_wait') {
    const said = await decideOnPult(e.id, { act: 'phonebot', value: '1' }, DESK);
    if (!said || said.keep) throw Object.assign(new HttpError(409, 'not_done'), { said: said?.text || 'бот не смог ответить' });
    return { result: said.text, next: 10 };
  }
  if (option.type === 'bot') {
    const chat = chatByKey(e.chatKey);
    const text = chat ? saidLately(chat, now) : '';
    if (!text) throw Object.assign(new HttpError(409, 'not_done'), { said: 'боту не на что отвечать' });
    releaseChat(chat.chat_key);
    const r = e.requestId ? db.getRequest(e.requestId) : null;
    if (r?.status === 'taken' && !String(r.taken_by_id || '').startsWith('auto')) await (await import('./requestWork.js')).releaseFromPortal(r.id, DESK, true, { quiet: true }).catch((err) => console.error(`AI dispatcher: request #${r.id} not released:`, err.message));
    if (!await replayChat(chat, text)) throw Object.assign(new HttpError(409, 'not_done'), { said: 'бот этому клиенту не отвечает' });
    return { result: 'бот отвечает клиенту', next: 10 };
  }
  if (option.type === 'reply') {
    const said = await decideOnPult(e.id, { act: 'answer', value: `own:${option.text}` }, DESK);
    if (!said || said.keep) throw Object.assign(new HttpError(409, 'not_done'), { said: said?.text || 'не отправилось' });
    return { result: 'ответ ушёл клиенту' };
  }
  const card = await cardOf({ e: e.id }, DESK, now);
  if (['ask', 'say'].includes(option.type)) {
    // Кого спросить, назвал сам владелец — вопрос от его имени: правило о ролях такой вопрос не снимает
    const t = await askFrom(card, { to: option.to, channel: option.channel, text: option.text }, option.own && by ? { ...DESK, name: by } : DESK);
    return { result: `${option.staff ? 'спросил' : 'написал клиенту'}: ${option.who}`, task: t?.id || null, next: option.staff ? 50 : 120 };
  }
  const act = option.id === 'close' ? card.acts.find((a) => a.run && (a.id === 'noreply' || /^ev:\d+:noreply:/.test(a.id)))?.id : option.act;
  const done = await doFrom(card, { act, values: option.values, tell: option.tell }, DESK);
  const made = option.id === 'close' ? null : actsDone(card.key)[0];
  return { result: [done.title, option.tell ? (done.told ? 'клиенту написал' : 'клиенту сообщение не ушло') : ''].filter(Boolean).join(', '), act: made?.undo ? made.id : null, next: 10 };
}

async function carry(row, option, { by = null, answer = null } = {}, now = Date.now()) {
  try {
    const r = await perform(row, option, now, by);
    dropPultCache();
    const fresh = setCase(row, { state: 'done', at: by ? nowIso() : null, who: by, answer, result: r.result, act: r.act, task: r.task, next: r.next ? new Date(now + r.next * MIN).toISOString() : null }, `Сделал: ${r.result}`);
    logEvent({ module: 'base', kind: 'order', title: `ИИ-диспетчер: ${row.decision}`, text: row.because || '', chatKey: row.chat_key, plate: row.plate, by: by || DESK.name });
    // Дело изменили мы сами: новый отпечаток, иначе через минуту решали бы его второй раз
    const e = option.type === 'ev' ? null : eventById(row.event_id);
    if (e && !e.doneAt) { const c = await cardOf({ e: e.id }, DESK, now).catch(() => null); if (c) q().sig.run(sigOf(e, c), row.id); }
    console.log(`AI dispatcher: case ${row.id} (${row.kind}, ${option.trust}) done: ${clip(r.result, 120)}`);
    return fresh;
  } catch (err) {
    const gone = ['gone'].includes(err.code || err.message);
    if (!(err instanceof HttpError)) console.error(`AI dispatcher: case ${row.id} failed:`, err.message);
    return setCase(row, { state: gone ? 'gone' : 'failed', at: by ? nowIso() : null, who: by, answer, result: errText(err), next: new Date(now + 20 * MIN).toISOString() }, `Не вышло: ${errText(err)}`);
  }
}

/* ------------------------------------------------------------ Раз в минуту */

/** Что будет, если выбрать этот вариант: словами кода, когда ИИ не написал своими */
const EFFECT = { ask_client: 'ждём ответа клиента', ask_staff: 'ждём ответа сотрудника до 30 минут', bot: 'бот ответит клиенту сразу', close: 'клиенту ничего не уйдёт', agreed: 'ждём ответа сотрудника до 30 минут', move_same: 'даты и цена прежние', ready: 'техника станет готовой к выдаче',
  move_other: 'другая модель: нужно согласие клиента', offer_other: 'ждём согласия клиента на другую модель', dates: 'даты брони изменятся', cancel_free: 'бронь снимем, предоплаты нет', cancel_paid: 'бронь снимем, предоплату решать вам', power: 'мощный мотоцикл, решаете вы' };
/** Другие варианты: видны сразу вместе с решением, с последствиями. Сначала те, что назвал ИИ */
const altsOf = (opts, chosen, others = []) => {
  // То, что решает дело само, раньше вопросов людям
  const order = (o) => (o.type === 'bot' ? 0 : o.type === 'act' ? 1 : 2);
  const fits = (o) => o && o.id !== chosen.id && !['say', 'reply', 'call'].includes(o.type) && !o.dates;
  const named = others.map((x) => { const o = opts.find((y) => y.id === x.option); return fits(o) ? { ...o, effect: x.effect || EFFECT[o.trust] || '' } : null; }).filter(Boolean);
  const rest = opts.filter((o) => fits(o) && !named.some((n) => n.id === o.id)).sort((a, b) => order(a) - order(b)).map((o) => ({ ...o, effect: EFFECT[o.trust] || '' }));
  // Один и тот же вопрос разным людям — это один вариант
  const seen = new Set([chosen.key && chosen.trust === 'ask_staff' ? `s:${chosen.key}` : '']);
  return [...named, ...rest].filter((o) => { const k = o.trust === 'ask_staff' && o.key ? `s:${o.key}` : o.id; return !seen.has(k) && seen.add(k); }).slice(0, 3);
};

const DAY_OFF = /сегодня выходной/;
/** Подождёт до рабочего дня: жёлтое, кроме налога, который кончается сегодня-завтра */
const canWait = (e) => e.level === 'yellow' && !(e.kind === 'tax' && (e.data?.days ?? 99) <= 1);

/** Одно дело: решить и сделать или спросить. Возвращает строку решения или null — пока ждём */
export async function work(e, now = Date.now(), { more = false } = {}) {
  const before = tries(e);
  const last = before[0] || null;
  if (last && !more) {
    if (['ask', 'call'].includes(last.state)) return null;
    // Ничего не изменилось — карточку не собираем: проверка раз в минуту не должна грузить портал
    if (last.card && last.sig === sigOf(e, { asked: tasksOfCard(last.card, now) }) && (!last.next_at || Date.parse(last.next_at) > now)) return null;
  }
  const card = await cardOf({ e: e.id }, DESK, now);
  const sig = sigOf(e, card);
  if (last && !more) {
    if (last.sig === sig && (!last.next_at || Date.parse(last.next_at) > now)) return null;
  }
  const today = before.filter((c) => c.at >= dayStart(now) && !(c.state === 'gone' && DAY_OFF.test(c.result || '')));
  const tired = today.length >= PER_EVENT;
  if (tired && (e.level !== 'red' || today.some((c) => c.by === 'limit'))) return null;
  const all = await optionsOf(card, e, now);
  const refused = new Set(before.filter((c) => c.state === 'no').map((c) => parse(c.option, {}).id));
  const opts = all.filter((o) => !refused.has(o.id) && (!more || o.trust === 'ask_staff' || o.trust === 'ask_client'));
  const { rows } = await pultFactsNow(now);
  const check = checkCase(e, card, rows, now);
  // По этой технике или клиенту решение уже ждёт владельца: второй вопрос о том же деле не задаём
  const twin = more ? null : q().open.all().find((c) => c.state === 'ask' && c.event_id !== e.id && c.trust !== 'event' && !(e.kind === 'agreed' && c.kind !== 'agreed') && ((c.plate && check.plates.includes(digits(c.plate))) || (c.chat_key && check.keys.includes(c.chat_key))));
  if (twin) { hush(e, card, sig, now, 60, 'это же дело уже ждёт решения', 0, twin.id); return null; }
  const facts = { ...factsOf(e, card, now), check };
  // «Ok 11 am tomorrow I'll wait» ответа не ждёт: ждём, кто поедет, — об этом своя тревога. Клиент спросил ещё что-то — отвечаем
  const pact = e.kind === 'agreed' ? null : await pactOf(e.chatKey, now);
  if (pact && !pact.more && !more && ['call', 'promise', 'phone_wait'].includes(e.kind)) { hush(e, card, sig, now, 30, 'договорились о времени, ищем, кто поедет'); return null; }
  let pick = more ? null : rule(e, card, opts, now, check.back), by = 'rule', usd = 0, alts = [];
  if (pick?.wait) { hush(e, card, sig, now, pick.wait); return null; }
  if (pick && all.off && pick.option.trust === 'ask_staff' && canWait(e)) { hush(e, card, sig, now, Math.ceil((nextMorning(now) - now) / MIN), `${all.off}: сегодня выходной, спрошу в рабочий день`); return null; }
  // Кто поедет по договорённости, ИИ не угадывает: спросить некого — тревога с кнопками уходит владельцу
  if (!pick && e.kind !== 'agreed' && opts.length && aiReady(now)) {
    try {
      const wait = { id: 'wait', type: 'wait', label: 'подождать', about: 'wait, something is already under way' };
      const r = await decide(facts, [...opts, ...(more ? [] : [wait])]);
      usd = r.usd;
      if (r.option?.id === 'wait') { hush(e, card, sig, now, Math.max(10, Math.min(720, r.minutes || 30)), r.because, usd); return null; }
      if (r.option) { pick = r; by = 'ai'; }
    } catch (err) { console.error('AI dispatcher: no answer from AI, using rules:', err.code || err.message); }
  }
  if (!pick && !more) { pick = fallback(e, opts, card.advice); by = 'rule'; }
  // Красное, а сделать нечего — человек узнаёт обычной тревогой, один раз
  if (!pick && !more && e.level === 'red' && !e.tg?.length && !last) await deliver(e).catch((err) => console.error(`AI dispatcher: event ${e.id} not passed to the owner:`, err.message));
  if (!pick) { if (!more) hush(e, card, sig, now, e.level === 'red' ? 30 : 180, 'спросить сейчас некого', usd); return null; }
  const said = facts.talk.filter((m) => m.who === 'client').map((m) => m.text).join('\n');
  const ground = { card, rows, said, back: check.back, pact };
  let checked = inspect(pick.option, pick, knownOf(facts), ground);
  if (checked.bad) {
    console.log(`AI dispatcher: event ${e.id}, the option ${pick.option.id} rejected: ${checked.bad}`);
    const safe = fallback(e, opts.filter((o) => o.id !== pick.option.id), card.advice);
    if (!safe) { hush(e, card, sig, now, 60, checked.bad, usd); return null; }
    pick = safe; by = 'rule'; checked = inspect(safe.option, {}, knownOf(facts), ground);
    if (checked.bad) { hush(e, card, sig, now, 60, checked.bad, usd); return null; }
  }
  const option = checked.option;
  alts = altsOf(opts, option, pick.others);
  const unsure = by === 'ai' && pick.sure < 50;
  const free = trustOf(option.trust).free && !unsure && !tired;
  if (e.level === 'yellow' && option.trust === 'ask_staff' && q().yellow.get(dayStart(now)).n >= YELLOW_DAY) { hush(e, card, sig, now, 240, '', usd); return null; }
  const note = tired ? 'уже пять решений за день, а вопрос не закрыт' : unsure ? 'не уверен, что вы решили бы так же' : checked.note || '';
  const row = newCase(e, card, { option, decision: by === 'ai' && pick.decision ? small(pick.decision) : option.label, because: pick.because, by: tired ? 'limit' : by, usd, state: free ? 'doing' : 'ask', sig, alts, note, story: pick.story || '', check });
  if (option.type === 'call') { setCase(row, { state: 'call' }, `Позвал человека: ${option.who}`); await tgm.sendCall(q().one.get(row.id)); return q().one.get(row.id); }
  if (free) return carry(row, option, {}, now);
  await tgm.sendAsk(row);
  return q().one.get(row.id);
}
/** Ничего не делаем: запомнить, чтобы не думать об этом каждую минуту. Ожидание в ленту не идёт */
const quiet = new Map();
function hush(e, card, sig, now, minutes, why = '', usd = 0, twin = 0) { quiet.set(e.key || e.id, { sig, card: card?.key || null, until: now + minutes * MIN, why, usd, twin }); }
const hushed = (e, now) => { const h = quiet.get(e.key || e.id); return Boolean(h) && h.until > now && (!h.twin || byId(h.twin)?.state === 'ask') && (!h.card || h.sig === sigOf(e, { asked: tasksOfCard(h.card, now) })); };

const human = (e, now) => {
  const h = e.chatKey && ['promise', 'call'].includes(e.kind) ? heldBy(e.chatKey) : null;
  return Boolean(h) && h.email !== DESK.email && e.data && !/^Клиент ждёт ответа/.test(e.title) && now - Date.parse(e.at) < 2 * HOUR;
};

let busy = null;
let current = null;
/** Проверка пульта. Возвращает, что сделал: строки решений */
export async function deskTick(now = Date.now()) {
  if (!isOnDesk()) return [];
  if (busy) return busy;
  busy = (async () => {
    const out = [];
    try {
      lastAt = now;
      sweep(now);
      const list = liveEvents().filter((e) => ours(e) && !(isNight(now) && !['trouble', 'here'].includes(e.kind)));
      let thought = 0;
      for (const e of list) {
        if (thought >= AT_ONCE) break;
        if (human(e, now)) continue;
        if (hushed(e, now)) continue;
        // Между делами отдаём очередь порталу: он отвечает людям, пока диспетчер думает
        await new Promise((ok) => { setImmediate(ok); });
        current = { event: e.id, title: e.title, plate: e.plate || null, at: now };
        try {
          const row = await work(e, now);
          if (row) { out.push(row); if (row.by !== 'rule') thought += 1; }
        } catch (err) { console.error(`AI dispatcher: event ${e.id} (${e.kind}) failed:`, err.code || err.message); hush(e, null, 'error', now, 15); }
      }
      current = null;
      if (!aiReady(now)) await tgm.once(`limit:${bangkokDay(now)}`, `На сегодня предел ИИ-диспетчера исчерпан: ${DAY_USD} $. До полуночи решаю только по правилам, сложное присылаю вам.`);
      await remind(now);
      await tgm.sayDone(q().unsaid.all(new Date(now - 6 * HOUR).toISOString()), now);
      await supervise(now);
    } finally { current = null; busy = null; }
    return out;
  })();
  return busy;
}

/** Решилось без ответа владельца — вопрос снимаем */
function sweep(now = Date.now()) {
  for (const c of q().open.all()) {
    const e = eventById(c.event_id);
    const call = c.state === 'call' ? parse(c.option, {}) : null;
    // Человек ответил на рабочий телефон: личная переписка есть, дальше спрашиваем сами
    if (call && roster().find((p) => p.key === call.person)?.channels.some((x) => x.id !== 'group' && x.state === 'open')) { tgm.closeAsk(setCase(c, { state: 'done', result: `${call.who} на связи, дальше пишу сам` }, `${call.who} на связи`)).catch(() => null); continue; }
    if (e && !e.doneAt) {
      // Предложил спросить того, у кого сегодня выходной: несрочное переносим на рабочий день, срочное решаем заново без него
      const o = c.state === 'ask' ? parse(c.option, {}) : {};
      if (o.trust === 'ask_staff' && String(o.to || '').startsWith('person:') && isOff(o.to.slice(7), now)) {
        const later = canWait(e), why = later ? 'сегодня выходной, спрошу в рабочий день' : 'сегодня выходной, спрошу другого';
        tgm.closeAsk(setCase(c, { state: 'gone', result: `${o.who}: ${why}`, next: new Date(later ? nextMorning(now) : now).toISOString() }, `${o.who}: ${why}`)).catch(() => null);
      }
      continue;
    }
    const row = setCase(c, { state: 'gone', result: e?.doneBy ? `решил(а): ${e.doneBy}` : 'решилось само' }, 'Вопрос больше не нужен');
    tgm.closeAsk(row).catch(() => null);
  }
}
async function remind(now) {
  if (isNight(now)) return;
  for (const c of q().open.all()) {
    // У оплаты и скидки напоминание своё (apDeal.js, apDiscount.js)
    if (c.reminded_at || parse(c.option, {}).type === 'ev' || now - Date.parse(c.at) < REMIND_MS) continue;
    q().remind.run(nowIso(), c.id);
    await tgm.nudge(c).catch(() => null);
  }
}

/* ------------------------------------------------------------ Владелец ответил */

const byId = (id) => q().one.get(Number(id) || 0) || null;
const settled = new Set();
/**
 * Ответ на решение: act — yes | no | more | self | alt | none | undo | sent. who — { name, email }.
 * Возвращает { row, said } — said показываем человеку
 */
export async function answerCase(id, act, who, { index = 0, now = Date.now() } = {}) {
  const row = byId(id);
  if (!row) return { row: null, said: 'Такого решения нет' };
  const by = who?.name || who?.email || 'владелец';
  const o = parse(row.option, {});
  if (act === 'undo') {
    if (row.state !== 'done' || !row.act_id) return { row, said: 'Вернуть уже нельзя' };
    try { await undoAct(row.act_id, row.card, DESK); } catch { return { row, said: 'Вернуть не получилось: всё уже изменилось' }; }
    learn(row.trust, 'no', by);
    dropPultCache();
    return { row: setCase(row, { state: 'undone', who: by, at: nowIso(), answer: 'вернуть', next: new Date(now + 2 * HOUR).toISOString() }, `${by}: вернуть как было`), said: 'Вернул как было. Такие решения снова буду согласовывать' };
  }
  if (act === 'sent' && row.state === 'call') return { row: setCase(row, { state: 'done', who: by, at: nowIso(), answer: 'отправлено', result: 'человек написал с телефона', next: new Date(now + 30 * MIN).toISOString() }, `${by}: отправлено`), said: 'Спасибо. Как только ответят, продолжу сам' };
  if ((act === 'alt' || act === 'none') && ['ask', 'no'].includes(row.state) && !settled.has(row.id)) {
    if (act === 'none') return { row: setCase(row, { state: 'no', who: by, at: nowIso(), answer: 'ничего не делать', next: new Date(now + 12 * HOUR).toISOString() }, `${by}: ничего не делать`), said: 'Хорошо, не трогаю' };
    const alt = o.alts?.[Number(index)];
    if (!alt) return { row, said: 'Такого варианта нет' };
    settled.add(row.id);
    // Выбрали другое: урок диспетчеру. Мелочь он и дальше делает сам, крупное снова согласовывает
    if (row.state === 'ask' && TRUST[row.trust]?.risk === 'big') learn(row.trust, 'no', by);
    setCase(row, { state: 'no', who: by, at: nowIso(), answer: `выбрал другое: ${alt.label}` }, `${by}: ${alt.label}`);
    const e = eventById(row.event_id);
    const next = newCase(e || { id: row.event_id, key: row.event_key, kind: row.kind, title: row.title, plate: row.plate, chatKey: row.chat_key }, { key: row.card, title: row.title, plate: row.plate }, { option: alt, decision: alt.label, because: `Вы выбрали этот вариант вместо «${row.decision}».`, by, state: 'doing', sig: row.sig, story: row.story, check: checkedOf(row) });
    const done = await carry(next, alt, { by, answer: 'выбрал' }, now);
    return { row: done, said: done.state === 'done' ? `Сделал: ${done.result}` : `Не вышло: ${done.result}` };
  }
  if (row.state !== 'ask') return { row, said: row.state === 'gone' ? 'Уже решилось само' : 'Уже решено' };
  if (act === 'yes' || act === 'self') {
    setCase(row, { state: 'doing', who: by, at: nowIso(), answer: act === 'self' ? 'дальше решай сам' : 'согласен' }, `${by}: ${act === 'self' ? 'дальше решай сам' : 'согласен'}`);
    learn(row.trust, act, by);
    const done = await carry(byId(id), o, { by, answer: act === 'self' ? 'дальше решай сам' : 'согласен' }, now);
    return { row: done, said: done.state === 'done' ? `Сделал: ${done.result}` : `Не вышло: ${done.result}` };
  }
  if (act === 'no') {
    learn(row.trust, 'no', by);
    return { row: setCase(row, { state: 'no', who: by, at: nowIso(), answer: 'не согласен', next: new Date(now + 6 * HOUR).toISOString() }, `${by}: не согласен`), said: 'Понял. Выберите другой вариант или напишите своими словами' };
  }
  if (act === 'more') {
    const e = eventById(row.event_id);
    if (!e || e.doneAt) return { row: setCase(row, { state: 'gone' }, 'Вопрос больше не нужен'), said: 'Уже решилось само' };
    setCase(row, { state: 'more', who: by, at: nowIso(), answer: 'мало данных' }, `${by}: мало данных`);
    const card = await cardOf({ e: e.id }, DESK, now).catch(() => null);
    const next = o.type === 'ev' ? null : await work(e, now, { more: true }).catch((err) => { console.error('AI dispatcher: no more data:', err.message); return null; });
    if (!next) setCase(byId(id), { state: 'ask' }, 'Спросить больше некого: показал всё, что есть');
    return { row: byId(id), card, checked: checkedOf(row).lines, talk: talkOf(e.chatKey).slice(-6), said: next ? `Уточняю: ${next.decision}` : 'Спросить больше некого. Вот всё, что известно' };
  }
  return { row, said: 'Не понял кнопку' };
}

/** Ответ своими словами: ИИ находит действие, код проверяет. Не уверен или нельзя вернуть — переспросит */
export async function answerWords(id, text, who, now = Date.now()) {
  const row = byId(id);
  const by = who?.name || who?.email || 'владелец';
  if (!row || !['ask', 'no', 'call'].includes(row.state)) return { row, said: 'Уже решено' };
  const s = String(text || '').trim();
  if (row.state === 'ask') {
    if (/^(?:да|ок(?:ей)?|ok(?:ay)?|yes|согласен|согласна|верно|давай|делай|\+|👍)[.!\s]*$/iu.test(s)) return answerCase(id, 'yes', who, { now });
    if (/^(?:нет|no|не\s*согласен|не\s*надо|👎)[.!\s]*$/iu.test(s)) return answerCase(id, 'no', who, { now });
    if (/(?:реши|решай)\s*(?:это\s*)?сам/iu.test(s) && s.length < 60) return answerCase(id, 'self', who, { now });
  }
  const e = eventById(row.event_id);
  if (!e || e.doneAt) return { row: setCase(row, { state: 'gone' }, 'Вопрос больше не нужен'), said: 'Уже решилось само' };
  const first = parse(row.option, {});
  let card = null, opts;
  // У события свой разбор слов: цифра скидки, сумма, номер машины
  if (first.type === 'ev' && e.data?.own) {
    const r = await decideOnPult(e.id, { act: e.data.own, value: `own:${s}` }, { ...DESK, name: by });
    if (r && !r.keep) return { row: setCase(row, { state: 'done', who: by, at: nowIso(), answer: clip(s, 300), result: r.text }, `${by}: «${clip(s, 160)}»`), said: `Сделал: ${r.text}` };
    return { row, said: r?.text || 'Не понял ответ. Нажмите кнопку под вопросом' };
  }
  if (first.type === 'ev') opts = (e.data?.acts || []).map((a) => evOption(e, a));
  else { card = await cardOf({ e: e.id }, DESK, now); opts = await optionsOf(card, e, now, { own: true }); }
  const facts = card ? factsOf(e, card, now) : { event: e, card: { title: e.title, facts: [] }, talk: talkOf(e.chatKey), asked: [], tried: [], day: bangkokDay(now) };
  let r;
  try { r = await readWords(facts, opts, `${row.decision}. ${row.because || ''}`, s); } catch (err) { console.error('AI dispatcher: words not read:', err.code || err.message); return { row, said: 'Не понял ответ. Нажмите кнопку под вопросом' }; }
  // Слова владельца — сами по себе основание: числа из них разрешены
  // Здесь решает сам владелец: другую модель, о которой он пишет, второй раз не согласуем
  const checked = r.option ? inspect(r.option, { ...r, source: 'chat' }, `${knownOf({ ...facts, card: { facts: [], ...facts.card }, asked: facts.asked || [] })} ${s}`) : { bad: 'нет такого действия' };
  if (checked.bad || r.sure < 70) return { row, said: `Не понял, что сделать${checked.bad && r.option ? `: ${checked.bad}` : ''}. Нажмите кнопку или напишите иначе` };
  const o = { ...checked.option, trust: checked.option.trust === 'reply_risky' ? 'reply' : checked.option.trust };
  setCase(row, { state: 'no', who: by, at: nowIso(), answer: clip(s, 300) }, `${by}: «${clip(s, 160)}»`);
  settled.add(row.id);
  const next = newCase(e, card, { option: o, decision: small(r.decision) || o.label, because: `Вы написали: «${clip(s, 300)}»`, by, usd: r.usd, state: TRUST[o.trust]?.risk === 'always' && o.type !== 'ev' ? 'ask' : 'doing', sig: row.sig });
  if (next.state === 'ask') { await tgm.sendAsk(next); return { row: next, said: 'Понял так. Это нельзя вернуть, поэтому переспросил' }; }
  const done = await carry(next, o, { by, answer: clip(s, 300) }, now);
  return { row: done, said: done.state === 'done' ? `Сделал: ${done.result}` : `Не вышло: ${done.result}` };
}

/* ------------------------------------------------------------ Вопросы других модулей: решение вместо голых кнопок */

const EV_WORDS = { 'pay:go': (a) => (/Забронировать/.test(a.label) ? 'забронировать без предоплаты' : 'отправить клиенту реквизиты и ждать чек'), 'pay:take': (a, e) => (e.kind === 'receipt' ? 'принять чек, бронь встаёт' : 'забронировать ещё раз'),
  'pay:mgr': () => 'отдать заявку менеджеру', 'pay:self': () => 'забрать разговор себе', 'pay:wrong': () => 'попросить другой чек', 'pay:drop': () => 'закрыть без брони', 'phonegroup:on': () => 'отвечать в этой группе с рабочего телефона', 'phonegroup:off': () => 'в этой группе не отвечать' };
const evOption = (e, a) => ({ id: `ev:${a.act}:${a.value}`, type: 'ev', act: a.act, value: a.value, trust: 'event', label: EV_WORDS[`${a.act}:${a.value}`]?.(a, e) || small(a.label) });
const takes = (e) => alive() && Boolean(leanOf(e)) && (ASKS.has(e.kind) || (e.kind === 'money' && e.module === 'analyst'));

/** Решение по событию модуля. Уже спросили — напоминаем тем же сообщением. Возвращает, скольким ушло */
async function askEvent(e, { to = null } = {}) {
  const open = tries(e).find((c) => c.state === 'ask' && c.event_id === e.id);
  if (open) { q().remind.run(nowIso(), open.id); return tgm.nudge(open); }
  const acts = (e.data.acts || []).map((a) => evOption(e, a));
  const main = leanOf(e);
  const option = acts.find((o) => o.act === main.act && o.value === main.value);
  const row = newCase(e, { key: `e:${e.id}`, title: e.title, plate: e.plate }, { option, decision: e.data.decision || option.label, because: [e.data.because, String(e.text || '').slice(0, 1200)].filter(Boolean).join('\n'), by: 'rule', state: 'ask', sig: 'ev', alts: acts.filter((o) => o.id !== option.id).slice(0, 6) });
  return tgm.sendAsk(row, { to });
}
/** Сделано без вопроса в другом модуле (деньги Аналитика): строка в ленту и в сводку */
function told({ title, decision, because, kind = 'money', plate = null }) {
  const id = Number(q().add.run({ at: nowIso(), event: null, key: null, kind, card: null, title: clip(title, 200), plate, chat: null, state: 'done', risk: 'small', trust: 'event', option: '{}', decision, because, words: '', by: 'rule', steps: JSON.stringify([stepNow(`Решил: ${decision}`)]), usd: 0, next: null, sig: null, story: null, checked: null }).lastInsertRowid);
  return id;
}
Object.assign(desk, { covers: (e) => alive() && ours(e), takes, ask: askEvent, told, alive });

/* ------------------------------------------------------------ Супервизор: раз в два часа, 10–22 */

const SUPER = 'dispatcher:review';
async function supervise(now) {
  const h = hourOf(now);
  if (h < 10 || h >= 22 || now - Date.parse(db.getSetting(SUPER) || 0) < 2 * HOUR) return;
  db.setSetting(SUPER, new Date(now).toISOString());
  const rows = q().review.all(new Date(now - 12 * HOUR).toISOString()).filter((c) => c.trust !== 'event');
  if (rows.length < 2 || !aiReady(now)) return;
  let r;
  try {
    r = await review(rows.map((c) => `#${c.id} [${c.kind}] ${c.title}\n  decided: ${c.decision}\n  grounds: ${c.because || '-'}\n  text: ${clip(c.words, 300) || '-'}\n  result: ${c.state}, ${c.result || '-'}${c.answer ? `; owner: ${c.answer}` : ''}; now ${eventById(c.event_id)?.doneAt ? 'solved' : 'still open'}`));
  } catch (err) { console.error('AI dispatcher: review failed:', err.code || err.message); return; }
  const at = nowIso();
  for (const c of rows) q().reviewed.run(at, c.id);
  const bad = r.mistakes.map((m) => ({ ...m, row: rows.find((c) => c.id === m.id) })).filter((m) => m.row);
  for (const m of bad) {
    setCase(m.row, { state: m.row.state, next: m.row.next_at }, `Супервизор: ${m.what}`);
    if (m.ask) learn(m.row.trust, 'no', 'супервизор');
  }
  logEvent({ module: 'base', kind: 'review', title: `Супервизор проверил решения: ${rows.length}, ошибок: ${bad.length}`, text: [r.summary, ...bad.map((m) => m.what)].join('\n'), data: { cases: rows.map((c) => c.id), bad: bad.map((m) => ({ id: m.id, what: m.what })) }, by: 'ИИ-Аналитик' });
  await tgm.sayReview({ n: rows.length, summary: r.summary, bad }).catch(() => null);
}

/* ------------------------------------------------------------ Экран */

const view = (c) => {
  const o = parse(c.option, {});
  return { id: c.id, at: c.at, state: c.state, kind: c.kind, title: c.title, plate: c.plate, card: c.card, event: c.event_id, chat: c.chat_key, decision: c.decision, because: c.because || '', story: c.story || '', checked: checkedOf(c).src, words: c.words || '', by: c.by, answer: c.answer, answeredBy: c.answered_by,
    result: c.result || '', undo: c.state === 'done' && Boolean(c.act_id) && Date.now() - Date.parse(c.at) < DAY_MS, self: TRUST[c.trust]?.risk !== 'always', alts: (c.state === 'ask' || (c.state === 'no' && !settled.has(c.id) && !/^(?:ничего|выбрал)/.test(c.answer || ''))) ? (o.alts || []).map((a) => ({ label: a.label, effect: a.effect || '' })) : [],
    steps: parse(c.steps, []), call: c.state === 'call' ? { name: o.who, text: o.text || '', link: `https://wa.me/${digits(o.phone)}?text=${encodeURIComponent(o.text || '')}` } : null };
};
export function deskView(now = Date.now()) {
  const s = settings();
  const today = q().since.all(dayStart(now)).filter((c) => c.state !== 'doing' || now - Date.parse(c.at) < 2 * MIN);
  // Сначала срочное, потом по порядку
  const red = new Map();
  const open = q().open.all().map((c) => { red.set(c.id, eventById(c.event_id)?.level === 'red' ? 0 : 1); return c; }).sort((a, b) => red.get(a.id) - red.get(b.id) || a.id - b.id);
  const last = today.find((c) => now - Date.parse(c.answered_at || c.at) < 5 * MIN) || null;
  const self = (c) => c.state === 'done' && !c.answered_by;
  return {
    on: Boolean(s.on), alive: alive(now), last: lastAt || null, next: s.on && lastAt ? lastAt + TICK_MS : null, usd: Math.round(spent(now) * 100) / 100, limit: DAY_USD,
    group: s.group?.title || null, to: recipients().map((r) => r.name), away: s.away || [],
    counts: { self: today.filter(self).length, asked: today.filter((c) => c.state === 'ask' || (c.answered_by && c.state !== 'undone')).length, called: today.filter((c) => c.state === 'call').length, undone: today.filter((c) => ['undone', 'no'].includes(c.state)).length },
    current, now: open.length ? view(open[0]) : last ? view(last) : null, waiting: open.map(view), feed: today.slice(0, 60).map(view),
    trust: Object.keys(TRUST).filter((k) => TRUST[k].risk !== 'always').map(trustOf), always: Object.values(TRUST).filter((t) => t.risk === 'always').map((t) => t.title)
  };
}

/** POST /pult/desk { op, id, i, text, kind, free } — только владелец и админ */
export async function deskRoute(staff, req, res) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'forbidden');
  const body = await readJson(req);
  let said = '';
  if (body.op === 'on' || body.op === 'off') { setDesk(body.op === 'on', staff); if (body.op === 'on') deskTick().catch((err) => console.error('AI dispatcher:', err.message)); }
  else if (body.op === 'trust') setTrust(String(body.kind), Boolean(body.free), staff.name || staff.email);
  else if (body.op === 'back') setAway((settings().away || []).filter((a) => a.name !== String(body.name || '')));
  else if (body.op === 'words') ({ said } = await settle(Number(body.id), () => answerWords(body.id, body.text, staff)));
  else if (['yes', 'no', 'more', 'self', 'alt', 'none', 'undo', 'sent'].includes(body.op)) ({ said } = await settle(Number(body.id), () => answerCase(body.id, body.op, staff, { index: body.i })));
  else throw new HttpError(400, 'bad_request');
  return sendJson(res, 200, { ok: true, said, desk: deskView() });
}
/** Ответили на пульте — сообщение в Telegram показывает итог */
async function settle(id, fn) {
  const r = await fn();
  if (r.row) { await tgm.closeAsk(byId(id) || r.row, r.row.id === id ? null : r.row).catch(() => null); }
  return r;
}
export const caseById = byId;
export const caseByMessage = (chat, id) => q().since.all(new Date(Date.now() - 3 * DAY_MS).toISOString()).find((c) => (parse(c.tg, []) || []).some((m) => m.chat === String(chat) && m.id === Number(id))) || null;
export const saveTg = (id, list) => q().tg.run(JSON.stringify(list), id);
export const markSaid = (ids) => { const at = nowIso(); for (const id of ids) q().said.run(at, id); };
/** Для тестов */
export const _quiet = quiet;

export function startDesk() {
  lastAt = Date.now();
  const tick = () => deskTick().catch((err) => console.error('AI dispatcher failed:', err.message));
  // Первая проверка — после первой проверки тревог (apAlerts.js, 150 с)
  setTimeout(() => { tick(); setInterval(tick, TICK_MS).unref?.(); }, 170000).unref?.();
}
