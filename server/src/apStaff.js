/**
 * 💬 Ответы сотрудникам и агентам на автопилоте (решение владельца 01.01.2027): в рабочей группе и в личных чатах.
 *   вопрос в группе («ADV 350, available?») → ждём WAIT_MS: вдруг ответит человек → ответ цитатой, по данным портала
 *   личный чат сотрудника → ответ сразу; отчёт по фото и словам составляет apDraft.js
 *   личный чат агента → наличие, цены и бронь для его клиента (карточка → «да» → бронь, видна в его кабинете)
 *
 * Каждый номер, дата и сумма ответа проверены кодом (apWork.js, checkAnswer). Не сошлось дважды или данных нет — бот молчит,
 * вопрос уходит на пульт: владелец отвечает там же своими словами. Болтовню и чужие разговоры не трогаем.
 */

import * as db from './db.js';
import { nowIso, digits, BANGKOK_MS, DAY_MS } from './util.js';
import { isOn } from './autopilot.js';
import { registerModule, onAction, wa, setLink, groupMissing } from './apRegistry.js';
import { openEvent, closeEvent, logEvent } from './apEvents.js';
import { aiAllowed } from './itSettings.js';
import { scriptOf } from './chatTranslate.js';
import { kbText, deliveryPrices } from './kb.js';
import { formatThb } from './format.js';
import { deliveryFee } from './apPay.js';
import { farDelivery, zoneFlaws } from './deliveryZone.js';
import { activeStaff } from './access.js';
import { tail9 } from './phoneMatch.js';
import { senderOf } from './staffSender.js';
import { isWork } from './waLine.js';
import { quotedMessage } from './quotedReport.js';
import { BOT_TALK } from './journal/parse.js';
import { workTools, checkAnswer, noPhones, freeOnDates } from './apWork.js';
import { getFleet, plateKey } from './fleet.js';
import { vehicleByPlate } from './fleetStore.js';
import { personKey, langOf, heardLang, langQuestion, LANG_OK, forGroup, inLang, logSay, noteReply, readReply, saidBy } from './apPeople.js';
import { draftStart, draftReply, hasDraft, keepPhoto, photoQuestion, earlyCount, directPhotos } from './apDraft.js';

const MODULE = 'staff';
/** Столько ждём после последнего слова: человек дописывает, а коллега может ответить сам */
export const WAIT_MS = 45 * 1000;
/** Старше не отвечаем: после перезапуска ответ через полчаса только запутает */
const LATE_MS = 20 * 60 * 1000;
const TICK_MS = 10 * 1000;
const PHOTO_WAIT_MS = 25 * 1000;
const CONTEXT_MS = 3 * 3600000;
const CURSOR = 'autopilot_staff_cursor';

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

registerModule(MODULE, () => [...groupMissing(), ...(aiAllowed('staff_chat').ok ? [] : ['ai'])]);

let Q = null;
const q = () => Q || (Q = {
  fresh: db.raw.prepare(`SELECT id, ts, author, author_name, text, kind, status, media_count, quoted_id, album_id, data FROM wa_messages
    WHERE source = 'live' AND ts > ? ORDER BY ts LIMIT 300`),
  before: db.raw.prepare(`SELECT ts, author_name, author, text FROM wa_messages WHERE source = 'live' AND ts >= ? AND ts < ? AND TRIM(COALESCE(text, '')) != ''
    ORDER BY ts DESC LIMIT 12`),
  quotes: db.raw.prepare("SELECT 1 FROM wa_messages WHERE quoted_id = ? AND author != ? AND TRIM(COALESCE(text, '')) != '' LIMIT 1"),
  analyst: db.raw.prepare('SELECT 1 FROM analyst_questions WHERE msg_id = ? LIMIT 1'),
  // Вопрос или задание с пульта: цитата на него — или короткий ответ того, кого спросили в группе
  task: db.raw.prepare(`SELECT 1 FROM ap_tasks WHERE (message_id = ? OR passed_id = ?) OR (channel = 'group' AND who = ? AND state = 'wait' AND at >= ?) LIMIT 1`),
  book: db.raw.prepare("SELECT * FROM ap_drafts WHERE person = ? AND kind = 'agent_booking' AND state = 'ready' AND updated_at >= ? ORDER BY id DESC LIMIT 1"),
  addBook: db.raw.prepare("INSERT INTO ap_drafts (created_at, updated_at, person, place, kind, plate, data, state) VALUES (?, ?, ?, 'direct', 'agent_booking', ?, ?, 'ready')"),
  state: db.raw.prepare('UPDATE ap_drafts SET state = ?, updated_at = ?, stored_id = COALESCE(?, stored_id) WHERE id = ?'),
  offBooks: db.raw.prepare("UPDATE ap_drafts SET state = 'off', updated_at = ? WHERE person = ? AND kind = 'agent_booking' AND state = 'ready'")
});

/* ------------------------------------------------------------ К нам ли вопрос */

const ASK = /\?|？|\b(?:how much|how many|which|what|when|where|who|is there|are there|do we|can (?:you|we|i)|could you|available|availability|price|any free|free (?:car|bike|moto|scooter)|correct|right)\b|сколько|какие|какая|какой|когда|где|есть ли|свободн|доступн|можно ли|подскаж|уточн|ไหม|มั้ย|หรือเปล่า|หรือยัง|เท่าไหร่|เท่าไร|กี่|ที่ไหน|เมื่อไหร่|เมื่อไร|คันไหน|ว่างไหม|ว่างมั้ย|อะไร|ยังไง|ได้ไหม/iu;
/** Похоже на вопрос. Последнее слово — за ИИ: он может ответить SKIP */
export const looksAsked = (text) => ASK.test(String(text || '')) && String(text).trim().length >= 3;

/** Слова к конкретному человеку («@Джеки, заберёшь?») — не к боту. me — номер бота (или список: номер и LID) */
export function toOther(text, me) {
  const tags = [...String(text || '').matchAll(/@[⁨\u2068]?\+?(\d{6,18}|[^\s@⁩\u2069]{2,40})/gu)].map((m) => m[1]);
  if (!tags.length) return false;
  const own = [me].flat().map(digits).filter(Boolean);
  return !tags.some((x) => own.includes(digits(x)) || /assistant|bot|бот/i.test(x));
}

/* ------------------------------------------------------------ Ответ ИИ */

const LANG_NAME = { th: 'Thai (natural, spoken, polite; short sentences)', en: 'English (simple words: many colleagues are Thai)', ru: 'Russian' };
/** Группа рабочего телефона (apGroups.js): кто там и как отвечать — слова владельца */
const groupLine = (g) => `You answer in the WhatsApp group «${clip(g.subject, 120)}», where our company is one of the members. The owner's instruction for this group: ${clip(g.rule, 600) || 'answer questions about our rental'}
Reply SKIP to everything that is not a question or a request to us.`;
const system = (agent, group = null) => `You are the dispatcher of a scooter, motorcycle and car rental company in Phuket. ${group ? groupLine(group) : agent
    ? 'You answer a partner agent in a personal WhatsApp chat: what is free, prices, deposits, and bookings for the agent\'s own clients.'
    : 'You answer colleagues in WhatsApp: managers, mechanics, couriers and agents.'}
Write like a calm colleague who knows the business: short, friendly, simple words. No headings, no bold, no «as an AI», no filler. One line is enough when one line answers. A list: one model per line, at most 12 lines.

Reply with exactly SKIP when nobody asks us anything: a greeting, a report, thanks, chatter, a talk between two people, a question already answered below.
Reply with UNSURE: <what is missing, one line in Russian> when the tools and the rules do not give the answer, or when the question needs a decision (discount, exception, complaint, accident). Never guess and never promise.

Rules:
1. Facts come only from the tools called in this turn and the company rules below. Call a tool before you name availability, a price, a deposit, a date${agent ? '' : ' or a plate'}.
2. Check what the person assumes. If it is wrong or half true, say what is right: «If you mean ADV 350, yes: only #7032 is free, until 19 January. Other motorcycles free on 4 January: 16.»
3. No year in a date means the nearest future one. No end date: ask for it, or show what is free from that day for one day if this is what they need. A range «31.01-25.02» is day.month. «Day: 5» or «5 days» counts the first day.
4. Dates as «4 January» or «04.01». Prices as in our reports: «Rent: 9,800 thb», «Deposit: 9,000 thb». Copy numbers exactly, never recalculate and never round.
${agent ? '5. Never show plate numbers. Never tell about other clients or bookings: only free or busy, and the first free day.'
    : '5. A plate always goes with the model: «Honda ADV 350 #7032». nextBookingFrom means free until the day before it.'}
6. Never tell: revenue, profit or cash of the company, terms of investors or agents, salaries, phone numbers of clients.
7. You cannot change records from this chat${group ? '. If they ask to book, cancel or change something, collect the model, both dates and the client\'s name, then reply UNSURE: <what they want> — a manager makes it' : agent ? ' except a booking for the agent\'s client: call prepare_booking when the model, both dates, the client\'s name and phone are known; ask for what is missing in one message. The booking card is sent by the system, do not repeat it' : '. If they ask to book, cancel or change something, tell them to write the usual report in the group or do it in the portal'}.

Company rules:
${kbText(group ? 'client' : 'staff')}`;

const nowLine = (now) => {
  const d = new Date(now + BANGKOK_MS);
  return `Now in Phuket: ${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)}, ${d.toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' })}`;
};

let runAi = async (args) => (await import('./assistant.js')).runAssistant(args);
/** Тестам: ответ ИИ без сети — fn({ system, messages, tools }) → { text } */
export function setStaffAi(fn) { runAi = fn || (async (args) => (await import('./assistant.js')).runAssistant(args)); }

/**
 * Ответ на вопрос: { text } | { skip: true } | { unsure: '<чего не хватает>' }.
 * question — слова человека, quoted — на что он отвечает, history — разговор до вопроса;
 * group — { subject, rule } группа рабочего телефона: отвечаем по указанию владельца
 */
export async function answerFor({ question, quoted = '', history = '', name = '', lang = 'en', agent = false, names = !agent, extra = [], group = null, now = Date.now() }) {
  const facts = [];
  const tools = workTools(facts, { agent, names, now, extra });
  const models = [...new Set((await getFleet()).units.map((u) => u.model).filter(Boolean))];
  const known = `${kbText(group ? 'client' : 'staff')}\n${noPhones(quoted)}\n${noPhones(history)}`;
  const text = [`[${nowLine(now)}]`, `[Answer in ${LANG_NAME[lang] || LANG_NAME.en}]`, history ? `Earlier in the chat:\n${noPhones(history)}` : '',
    quoted ? `The person replies to this message:\n«${noPhones(quoted).slice(0, 1500)}»` : '', `${name || 'A colleague'} asks:\n${noPhones(question).slice(0, 3000)}`].filter(Boolean).join('\n\n');
  const messages = [{ role: 'user', content: [{ type: 'text', text }] }];
  for (let i = 0; i < 2; i += 1) {
    const { text: said } = await runAi({ system: system(agent, group), messages, tools, purpose: 'staff_chat' });
    const answer = String(said || '').trim();
    if (!answer || /^SKIP\b/i.test(answer)) return { skip: true };
    if (/^UNSURE\b/i.test(answer)) return { unsure: clip(answer.replace(/^UNSURE\s*:?\s*/i, ''), 300) || 'в портале нет ответа' };
    const bad = [...checkAnswer(answer, { facts, question: `${question}\n${known}`, now, agent, models }),
      ...(zoneFlaws(answer).length ? ['delivery or collection outside Phuket: we do it in Phuket only, there is nothing to check or calculate'] : [])];
    if (!bad.length) return { text: answer };
    console.log(`Autopilot staff: the answer is not sent, not from the portal: ${bad.join('; ')}`);
    messages.push({ role: 'assistant', content: [{ type: 'text', text: answer }] },
      { role: 'user', content: [{ type: 'text', text: `[System check: these are not in the portal data of this turn: ${bad.join('; ')}. Call the tools again and correct the answer, or reply UNSURE. Reply with the corrected answer only.]` }] });
  }
  return { unsure: 'ответ не сошёлся с порталом' };
}

/* ------------------------------------------------------------ Вопрос без ответа — на пульт */

const askKey = (place, id) => `staff:${place}:${id}`;
function toPult({ place, id, key, name, question, why, to, quote }) {
  const e = openEvent({
    module: MODULE, kind: 'staff_ask', level: 'yellow', key: askKey(place, id), title: `Бот не знает ответа: ${name || 'сотрудник'}`,
    text: `«${clip(noPhones(question), 500)}» — ${why}`,
    data: { place, to, person: key, quote, own: 'staffsay', ownHint: 'Ваш ответ', ownGo: 'Ответить', acts: [{ act: 'staffsay', value: 'done', label: 'Ответили сами' }] }
  });
  return e.id;
}

onAction('staffsay', async ({ event, value, who }) => {
  const d = event?.data || {};
  if (value === 'done') { closeEvent(event.id, { by: who.name, answer: 'ответили сами' }); return 'Хорошо, вопрос закрыт.'; }
  const text = String(value || '').replace(/^own:/, '').trim();
  if (!text) return { text: 'Напишите ответ словами.', keep: true };
  const { lang } = langOf(d.person);
  await say({ place: d.place, to: d.to, key: d.person, text: await inLang(text, d.place === 'group' ? 'en' : lang), lang, quote: d.quote, kind: 'answer' });
  closeEvent(event.id, { by: who.name, answer: text });
  return 'Отправил.';
});

/* ------------------------------------------------------------ Отправка */

let send = async (to, text, quote, meta) => (await import('./wabot.js')).wabotSend(to, text, quote, meta);
/** Тестам: fn(to, text, quote, meta) → id сообщения */
export function setStaffSend(fn) { send = fn || (async (to, text, quote, meta) => (await import('./wabot.js')).wabotSend(to, text, quote, meta)); }

/** Сообщение человеку: в группе — цитатой его вопроса; тайскоязычному — на двух языках. Возвращает id */
export async function say({ place, to, key, text, lang = 'en', quote = null, kind = 'answer', ask = true, mentions = [], raw = false }, now = Date.now()) {
  const body = place === 'group' && !raw ? await forGroup(text, lang) : text;
  const more = ask && place === 'direct' ? langQuestion(key, null, now) : '';
  // Невидимый знак: Наблюдатель увидит, что это разговор, а не отчёт (parse.js, BOT_TALK)
  const full = `${[body, more].filter(Boolean).join('\n\n')}${place === 'group' ? BOT_TALK : ''}`;
  const id = await send(to, full, quote, { ...(mentions.length ? { mentions } : {}), who: 'bot' });
  logSay({ key, place, kind, text: body, messageId: id ? String(id) : null, asked: Boolean(more) }, now);
  return id ? String(id) : null;
}

/* ------------------------------------------------------------ Рабочая группа */

const cursor = () => parse(db.getSetting(CURSOR), null);
const setCursor = (c) => db.setSetting(CURSOR, JSON.stringify({ after: c.after, done: c.done.slice(-300) }));
const jidOf = (author) => (author && !String(author).startsWith('lid:') ? `${digits(author)}@s.whatsapp.net` : undefined);

function writer(author) {
  const who = senderOf({ channel: 'whatsapp', phone: author });
  const person = activeStaff().find((s) => (s.phones || []).some((p) => tail9(p) === tail9(author)));
  return { key: personKey(author), name: who?.name || person?.name || '', agent: who?.kind === 'agent' };
}

let busy = false;
/** Раз в 10 секунд: новые сообщения рабочей группы. now и deps — тестам */
export async function staffTick(now = Date.now()) {
  if (busy) return 0;
  const { group, me } = wa.link();
  if (!isOn(MODULE) || !group) { if (cursor()) db.setSetting(CURSOR, ''); return 0; }
  busy = true;
  try {
    let cur = cursor();
    // Только включили: старые сообщения не трогаем
    if (!cur) { cur = { after: new Date(now - 1000).toISOString(), done: [] }; setCursor(cur); }
    const done = new Set(cur.done);
    const rows = q().fresh.all(cur.after).filter((r) => !done.has(r.id));
    const mine = (r) => digits(r.author) === digits(me) || /\[portal #/i.test(r.text || '') || (r.text || '').includes(BOT_TALK) || Boolean(saidBy(r.id));
    const people = new Map();
    let answered = 0;
    for (const r of rows) {
      if (mine(r) || now - Date.parse(r.ts) > LATE_MS) { done.add(r.id); continue; }
      if (!people.has(r.author)) people.set(r.author, []);
      people.get(r.author).push(r);
    }
    for (const [author, list] of people) {
      if (now - Date.parse(list.at(-1).ts) < WAIT_MS) continue;
      list.forEach((r) => done.add(r.id));
      try { if (await groupTurn(writer(author), author, list, { group, me, now })) answered += 1; } catch (err) {
        console.error(`Autopilot staff: message of the group not handled:`, err.code || err.message);
        const asked = list.filter((r) => looksAsked(r.text)).at(-1);
        if (asked) toPult({ place: 'group', id: asked.id, ...writer(author), question: asked.text, why: 'ИИ сейчас не отвечает', to: group, quote: { id: asked.id, participant: jidOf(author), text: clip(asked.text, 200) } });
      }
    }
    // Граница двигается только до первого необработанного: дописывающий человек не потеряется
    const left = rows.filter((r) => !done.has(r.id));
    const edge = left.length ? Date.parse(left[0].ts) - 1 : now - LATE_MS;
    cur.after = new Date(Math.max(Date.parse(cur.after), Math.min(edge, now - LATE_MS))).toISOString();
    cur.done = [...done];
    setCursor(cur);
    return answered;
  } finally { busy = false; }
}

/** Слова одного человека подряд. true — бот что-то написал */
async function groupTurn(who, author, list, { group, me, now }) {
  const text = list.map((r) => String(r.text || '').trim()).filter(Boolean).join('\n');
  const last = [...list].reverse().find((r) => String(r.text || '').trim()) || list.at(-1);
  const quotedId = [...list].reverse().find((r) => r.quoted_id)?.quoted_id || null;
  const quote = { id: last.id, participant: jidOf(author), text: clip(last.text, 200) };
  const out = (t, o = {}) => say({ place: 'group', to: group, key: who.key, text: t, lang: langOf(who.key, author).lang, quote, ...o }, now);
  // Ответ на вопрос или задание с пульта — в карточку диспетчера (apTasks.js), бот в разговор не входит
  if (q().task.get(quotedId || '', quotedId || '', who.key || '-', new Date(now - 30 * 60000).toISOString())) return false;
  // Ответ на вопрос Аналитика и на сообщения портала читают они сами
  if (quotedId && !saidBy(quotedId) && (q().analyst.get(quotedId) || /\[portal #/i.test(quotedMessage(quotedId)?.text || ''))) return false;
  const back = noteReply({ key: who.key, place: 'group', quotedId, text });
  if (back && heardLang(who.key, text, now)) { await out(LANG_OK[langOf(who.key).lang], { kind: 'talk' }); return true; }
  if (!who.agent) {
    if (hasDraft(who.key, 'group', now) && await draftReply({ who, place: 'group', author, text, list, quotedId, out, now })) return true;
    if (await draftStart({ who, place: 'group', author, text, list, out, now })) return true;
  }
  if (!text || !looksAsked(text) || toOther(text, me) || (back && readReply(text) === 'ok')) return false;
  // Коллега уже ответил цитатой — бот молчит
  if (list.some((r) => q().quotes.get(r.id, author))) return false;
  const quoted = quotedId ? quotedMessage(quotedId)?.text || '' : '';
  const past = q().before.all(new Date(now - CONTEXT_MS).toISOString(), list[0].ts).reverse().map((r) => `${r.author_name || 'Colleague'}: ${clip(r.text, 400)}`).join('\n');
  // Агент в общей группе видит то же, что все (госномера), но не чужих клиентов
  const a = await answerFor({ question: text, quoted, history: past, name: who.name, lang: scriptOf(text) === 'ru' ? 'ru' : 'en', names: !who.agent, now });
  if (a.skip) return false;
  if (a.unsure) {
    toPult({ place: 'group', id: last.id, key: who.key, name: who.name, question: text, why: a.unsure, to: group, quote });
    return false;
  }
  if (list.some((r) => q().quotes.get(r.id, author))) return false;
  await out(a.text);
  logEvent({ module: MODULE, kind: 'staff_answer', title: `Ответил в группе: ${who.name || 'сотрудник'}`, text: `${clip(noPhones(text), 160)} → ${clip(a.text, 240)}` });
  return true;
}

/** Человек ответил на вопрос, который висит на пульте, — вопрос закрывается сам */
export function closeAnswered() {
  let n = 0;
  for (const e of db.raw.prepare("SELECT id, data FROM ap_events WHERE module = ? AND kind = 'staff_ask' AND done_at IS NULL").all(MODULE)) {
    const d = parse(e.data, {});
    if (d.place === 'group' && d.quote?.id && q().quotes.get(d.quote.id, '') && closeEvent(e.id, { answer: 'ответили в группе' })) n += 1;
  }
  return n;
}

/* ------------------------------------------------------------ Личный чат */

/**
 * Сотрудник или агент написал на номер компании. chat: { key, jid, phone, name }, body: { id, text, media }.
 * true — ответили; false — прежний путь: заявка менеджеру
 */
export async function staffDirect(chat, body, sender, { reply, load = null, past = [], now = Date.now() }) {
  const agent = sender.kind === 'agent';
  // Деньги на руках и расходы по чекам — свой модуль (apCash.js): работает и без этого
  // Рабочий телефон отвечает коллегам, пока включён его автопилот (workPhone.js)
  const talks = isOn(MODULE) || isWork(chat.jid), cash = !agent && isOn('receipts');
  if (!talks && !cash) return false;
  const text = String(body.text || '').trim();
  const key = personKey(chat.phone) || String(chat.jid);
  const who = { key, name: sender.name || chat.name || '', agent };
  const { lang } = langOf(key);
  const mine = scriptOf(text) === 'ru' ? 'ru' : scriptOf(text) === 'th' ? 'th' : lang;
  const out = async (t, o = {}) => {
    const more = agent || o.ask === false ? '' : langQuestion(key, null, now);
    const id = await reply([t, more].filter(Boolean).join('\n\n'));
    logSay({ key, place: 'direct', kind: o.kind || 'answer', text: t, messageId: id ? String(id) : null, asked: Boolean(more) }, now);
    return id ? String(id) : null;
  };
  const money = async () => {
    if (!cash || !text) return false;
    const { cashDirect, wantsCash } = await import('./apCash.js');
    if (!wantsCash(digits(chat.phone), text, now, body.quotedId || null)) return false;
    const images = await directPhotos(key, [{ id: body.id, media_count: body.media === 'photo' ? 1 : 0 }], now);
    return cashDirect({ who, author: digits(chat.phone), text, id: body.id || nowIso(), images, out, quotedId: body.quotedId || null, now });
  };
  if (!talks) return money();
  const heard = text ? heardLang(key, text, now) : null;
  if (heard) { await out(LANG_OK[heard], { kind: 'talk', ask: false }); return true; }
  noteReply({ key, place: 'direct', quotedId: body.quotedId, text });
  if (!agent) {
    const list = [{ id: body.id, ts: new Date(now).toISOString(), text, media_count: body.media ? 1 : 0, load }];
    if (hasDraft(key, 'direct', now) && await draftReply({ who, place: 'direct', author: digits(chat.phone), text, list, quotedId: body.quotedId, out, now })) return true;
    if (await draftStart({ who, place: 'direct', author: digits(chat.phone), text, list, out, now })) return true;
  } else if (await bookingReply(who, chat, text, out, now)) return true;
  if (!text) {
    // Фото раньше слов: ждём, что это за техника; через PHOTO_WAIT_MS спросим один раз
    if (agent || body.media !== 'photo' || !body.id) return false;
    keepPhoto(key, body.id, now);
    setTimeout(() => {
      const question = earlyCount(key) && !hasDraft(key, 'direct') ? photoQuestion(key, digits(chat.phone)) : null;
      if (question) out(question, { kind: 'draft', ask: false }).catch((err) => console.error('Autopilot staff: photo question not sent:', err.message));
    }, PHOTO_WAIT_MS).unref();
    return true;
  }
  if (await money()) return true;
  // Просто цифра — ответ на старое меню: подсказку про «тест» даёт wabot.js
  if (/^\D{0,2}\d{1,3}\D{0,2}$/u.test(text)) return false;
  if (readReply(text) === 'ok' && !looksAsked(text)) return true;
  const history = past.slice(-10).map((m) => `${m.who === 'client' ? who.name || 'Colleague' : 'We'}: ${clip(m.text, 400)}`).join('\n');
  let card = null;
  const extra = agent ? [bookingTool(chat, now, (x) => { card = x; })] : [];
  const a = await answerFor({ question: text, history, name: who.name, lang: mine, agent, extra, now });
  if (a.skip) return !agent;
  if (a.unsure && !card) {
    toPult({ place: 'direct', id: body.id || nowIso(), key, name: who.name, question: text, why: a.unsure, to: chat.jid, quote: null });
    return false;
  }
  if (card) await offerBooking(who, card, out, mine, now); else await out(a.text);
  return true;
}

/* ------------------------------------------------------------ Бронь агента для своего клиента */

const obj = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const agentStaff = (phone) => activeStaff().find((s) => s.sourceId && (s.phones || []).some((p) => tail9(p) === tail9(phone))) || null;

/** Инструмент ИИ: собрать бронь. Машину, цену и залог подставляет код */
function bookingTool(chat, now, keep) {
  return ['prepare_booking', 'Prepare a booking for the agent\'s client: checks that a unit is free and takes the price and deposit from the portal. The booking is made only after the agent answers «yes» to the card.',
    obj({ model: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, client_name: { type: 'string' }, client_phone: { type: 'string' },
      place: { type: 'string', description: 'delivery address, empty when the client comes to the office' }, time: { type: 'string', description: 'pick-up or delivery time' } },
    ['model', 'from', 'to', 'client_name', 'client_phone', 'place', 'time']),
    async (i) => {
      if (!agentStaff(chat.phone)) return { error: 'no_cabinet', say: 'reply UNSURE: a manager makes this booking' };
      if (digits(i.client_phone).length < 8) return { error: 'client_phone_required' };
      if (!String(i.client_name || '').trim()) return { error: 'client_name_required' };
      const r = await freeOnDates({ from: i.from, to: i.to, words: i.model }, { plates: true, now });
      if (r.error) return r;
      const free = r.models.filter((m) => m.free);
      if (!free.length) return { error: 'busy', models: r.models.map(({ units, ...m }) => m) };
      if (free.length > 1) return { error: 'several_models', models: free.map(({ units, ...m }) => m) };
      const m = free[0];
      if (!m.priceForPeriod) return { error: 'no_price' };
      // Запас: та единица, у которой следующая бронь дальше всех (без брони — лучше всего)
      const unit = [...m.units].sort((a, b) => String(b.nextBookingFrom || '9999').localeCompare(String(a.nextBookingFrom || '9999')))[0];
      const place = String(i.place || '').trim(), time = hourOf(i.time);
      if (place && farDelivery(place)) return { error: 'delivery_only_in_phuket', say: 'we deliver and collect in Phuket only: ask for an address in Phuket or offer the office' };
      if (place && !time) return { error: 'delivery_time_required' };
      keep({ plate: unit.plate, model: m.model, from: r.from, to: r.to, days: r.days, total: m.priceForPeriod, deposit: m.deposit || 0, fee: place ? deliveryFee(time, deliveryPrices()) : 0,
        clientName: String(i.client_name).trim().slice(0, 100), clientPhone: `+${digits(i.client_phone)}`, place: place.slice(0, 300), time: time || '' });
      return { ok: true, model: m.model, from: r.from, to: r.to, days: r.days, rent: m.priceForPeriod, deposit: m.deposit };
    }];
}

/** «3pm», «15:30», «15» → «15:30»; не время — null */
export function hourOf(v) {
  const m = /(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?/i.exec(String(v || ''));
  if (!m) return null;
  let h = Number(m[1]);
  if (/pm/i.test(m[3] || '') && h < 12) h += 12; else if (/am/i.test(m[3] || '') && h === 12) h = 0;
  return h < 24 && Number(m[2] || 0) < 60 ? `${String(h).padStart(2, '0')}:${m[2] || '00'}` : null;
}

const dmy = (iso) => { const [y, m, d] = iso.split('-'); return `${d}.${m}.${y.slice(2)}`; };
const CARD = {
  en: { head: 'Please check the booking:', dates: 'From {a} to {b}, {n} days', rent: 'Rent: {s}', dep: 'Deposit: {s}', client: 'Client: {s}', place: 'Delivery {f}: {s}', office: 'Pick-up at the office', time: 'Time: {s}', ask: 'Reply «yes» and I will book it.' },
  ru: { head: 'Проверьте бронь:', dates: 'С {a} по {b}, {n} дн.', rent: 'Аренда: {s}', dep: 'Залог: {s}', client: 'Клиент: {s}', place: 'Доставка {f}: {s}', office: 'Получение в офисе', time: 'Время: {s}', ask: 'Ответьте «да», и я забронирую.' },
  th: { head: 'ช่วยตรวจการจองหน่อยนะ:', dates: '{a} ถึง {b} รวม {n} วัน', rent: 'ค่าเช่า: {s}', dep: 'มัดจำ: {s}', client: 'ลูกค้า: {s}', place: 'ค่าส่ง {f}: {s}', office: 'รับที่ออฟฟิศ', time: 'เวลา: {s}', ask: 'ตอบ «ใช่» แล้วจะจองให้เลย' }
};
const fill = (s, o) => s.replace(/\{(\w+)\}/g, (_, k) => o[k] ?? '');
/** Карточка брони агенту: без госномера */
export function bookingCard(b, lang = 'en') {
  const L = CARD[lang] || CARD.en;
  return [L.head, b.model, fill(L.dates, { a: dmy(b.from), b: dmy(b.to), n: b.days }), fill(L.rent, { s: formatThb(b.total) }), b.deposit ? fill(L.dep, { s: formatThb(b.deposit) }) : '',
    fill(L.client, { s: `${b.clientName}, ${b.clientPhone}` }), b.place ? fill(L.place, { s: b.place, f: formatThb(b.fee || 0) }) : L.office, b.time ? fill(L.time, { s: b.time }) : '', '', L.ask].filter((x) => x !== '').join('\n');
}

async function offerBooking(who, card, out, lang, now) {
  const at = new Date(now).toISOString();
  q().offBooks.run(at, who.key);
  q().addBook.run(at, at, who.key, card.plate, JSON.stringify({ ...card, lang }));
  await out(bookingCard(card, lang), { kind: 'booking', ask: false });
}

const DONE = { en: 'Booked: {m}, {a} – {b}. It is in your cabinet.', ru: 'Забронировано: {m}, {a} – {b}. Бронь видна в вашем кабинете.', th: 'จองแล้ว: {m} {a} – {b} ดูได้ในหน้าของคุณ' };
const GONE = { en: 'Sorry, this one has just been taken. Shall I look for another?', ru: 'Эту технику только что заняли. Подобрать другую?', th: 'คันนี้เพิ่งถูกจองไป ให้หาคันอื่นไหม?' };
const DROP = { en: 'Okay, not booked.', ru: 'Хорошо, не бронирую.', th: 'ได้ ยังไม่จองนะ' };
let book = async (...a) => (await import('./operations.js')).botBooking(...a);
/** Тестам */
export function setStaffBook(fn) { book = fn || (async (...a) => (await import('./operations.js')).botBooking(...a)); }

/** «Да» на карточку брони. true — ответили */
async function bookingReply(who, chat, text, out, now) {
  const row = text ? q().book.get(who.key, new Date(now - DAY_MS).toISOString()) : null;
  const said = row ? readReply(text) : null;
  if (said !== 'ok' && said !== 'no') return false;
  const b = parse(row.data, {});
  // «Да, но на 3 дня дольше» — не «да»: карточку соберём заново
  if (said === 'ok' && text.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').length > 4) return false;
  const at = new Date(now).toISOString();
  const say1 = (L, o = {}) => out(fill(L[b.lang] || L.en, o), { kind: 'booking', ask: false });
  if (said === 'no') { q().state.run('off', at, null, row.id); await say1(DROP); return true; }
  // Отметка до брони: второе «да» не сделает вторую
  if (!db.raw.prepare("UPDATE ap_drafts SET state = 'done', updated_at = ? WHERE id = ? AND state = 'ready'").run(at, row.id).changes) return true;
  const staff = agentStaff(chat.phone);
  const unit = (await getFleet()).units.find((u) => plateKey(u.plate) === plateKey(b.plate));
  try {
    if (!staff || !unit) throw Object.assign(new Error('agent or vehicle not found'), { code: 'not_found' });
    const r = await book({ vehicleId: vehicleByPlate(b.plate)?.id, bookFrom: b.from, bookTo: b.to, clientName: b.clientName, clientPhone: b.clientPhone, total: String(b.total), deposit: String(b.deposit || 0),
      handover: b.place ? 'delivery' : 'pickup', ...(b.place ? { deliveryAddress: b.place, deliveryTime: b.time, deliveryFee: String(b.fee || 0) } : {}), note: b.place ? '' : b.time ? `Pick-up: ${b.time}` : '' }, staff);
    q().state.run('done', at, String(r.opId), row.id);
    await say1(DONE, { m: b.model, a: dmy(b.from), b: dmy(b.to) });
    logEvent({ module: MODULE, kind: 'agent_booking', title: `Бронь от агента: ${b.model} #${b.plate}`, text: `${who.name}: ${dmy(b.from)} – ${dmy(b.to)}, ${formatThb(b.total)}`, plate: b.plate });
  } catch (err) {
    q().state.run('off', at, null, row.id);
    if (err.code === 'booking_busy' || err.code === 'busy_dates') { await say1(GONE); return true; }
    console.error('Autopilot staff: agent booking failed:', err.code || err.message);
    return false;
  }
  return true;
}

/* ------------------------------------------------------------ Запуск */

/** getLink() → { connected, group, me } — связь с WhatsApp (wabot.js); так модуль не тянет его при загрузке */
export function startStaff(getLink) {
  setLink(getLink);
  let n = 0;
  setInterval(() => {
    staffTick().catch((err) => console.error('Autopilot staff failed:', err.message));
    if ((n += 1) % 6 === 0 && isOn(MODULE)) { try { closeAnswered(); } catch (err) { console.error('Autopilot staff: questions not closed:', err.message); } }
  }, TICK_MS).unref();
}
export const setStaffLink = setLink;
