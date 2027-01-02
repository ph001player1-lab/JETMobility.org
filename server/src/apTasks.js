/**
 * ❓ Спросить и поручить прямо с пульта (решение владельца 01.01.2027): клиента, сотрудника или группу.
 *
 * Отправляет всегда диспетчер своей кнопкой — модули автопилота для этого не нужны. Каналы:
 *   bot   — номер компании, work — рабочий телефон, telegram — бот компании: лично, только если человек уже писал туда сам
 *           (CLAUDE.md: первыми не пишем). Сотруднику без переписки первое сообщение пишет диспетчер с самого телефона; как
 *           только тот ответил — канал открыт;
 *   group — рабочая группа с отметкой @: когда вопрос касается всех или личного канала ещё нет.
 *
 * Ответ приходит в ту же карточку с переводом: цитата, следующее сообщение человека или лайк. Молчит 30 минут — спрашиваем
 * запасного (Джеки), ещё 15 — строка на пульте краснеет и уходит в Telegram. Ночь не считается. Клиентов не торопим.
 */

import * as db from './db.js';
import { digits, nowIso, DAY_MS, BANGKOK_MS } from './util.js';
import { HttpError } from './http.js';
import { activeStaff } from './access.js';
import { candidates } from './dailyReports.js';
import { wa, onAction, courierHooks } from './apRegistry.js';
import { openEvent, closeEvent, logEvent } from './apEvents.js';
import { notify } from './apAlerts.js';
import { recipients, isOn } from './autopilot.js';
import { say } from './apStaff.js';
import { personKey, peopleNow, readReply, inLang, forGroup, night, langOf } from './apPeople.js';
import { scriptOf, translateTo } from './chatTranslate.js';
import { chatByKey, clientWrote } from './botChats.js';
import { isWorkKey, lineKey, onWork, workLine } from './waLine.js';
import { phoneIds, linked } from './workPhone.js';
import { answeredByHand } from './handReply.js';
import { isOff } from './staffOff.js';
import { notTheirs } from './staffDuty.js';
import { staffKey } from './pultTexts.js';

const MIN = 60000;
/** Сотрудник молчит столько — спрашиваем запасного; ещё столько — зовём диспетчера */
export const PASS_MS = 30 * MIN;
export const RED_MS = 15 * MIN;
/** Ответили и дописывают: тоже в карточку, а не новой заявкой */
const MORE_MS = 15 * MIN;
/** Слова без цитаты в группе — ещё ответ, если сказаны не позже */
const NEAR_MS = 30 * MIN;
const KEEP_MS = 3 * DAY_MS;
const BACKUP = 'pult_backup';
const MAX_TEXT = 1500;

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

let Q = null;
const q = () => Q || (Q = {
  add: db.raw.prepare(`INSERT INTO ap_tasks (at, kind, card, title, target, who, name, channel, address, chat_key, lang, text, text_ru, message_id, plate, vehicle_id, request_id, by_email, by_name)
    VALUES (:at, :kind, :card, :title, :target, :who, :name, :channel, :address, :chat, :lang, :text, :ru, :message, :plate, :vehicle, :request, :email, :by)`),
  one: db.raw.prepare('SELECT * FROM ap_tasks WHERE id = ?'),
  batch: db.raw.prepare('SELECT * FROM ap_tasks WHERE batch = ? ORDER BY id'),
  setBatch: db.raw.prepare('UPDATE ap_tasks SET batch = ?, copy_id = ? WHERE id = ?'),
  refuse: db.raw.prepare("UPDATE ap_tasks SET state = 'no' WHERE id = ?"),
  open: db.raw.prepare("SELECT * FROM ap_tasks WHERE state = 'wait' ORDER BY at DESC"),
  // Из-за какой тревоги спросил ИИ-диспетчер
  about: db.raw.prepare('SELECT d.kind, e.level FROM disp_cases d LEFT JOIN ap_events e ON e.id = d.event_id WHERE d.task_id = ? ORDER BY d.id DESC LIMIT 1'),
  listen: db.raw.prepare("SELECT * FROM ap_tasks WHERE state = 'wait' OR (state IN ('answered', 'taken', 'no') AND answer_at >= ?) ORDER BY at DESC"),
  card: db.raw.prepare('SELECT * FROM ap_tasks WHERE card = ? AND at >= ? ORDER BY at'),
  recent: db.raw.prepare("SELECT * FROM ap_tasks WHERE state != 'off' AND (at >= ? OR state = 'wait') ORDER BY at DESC LIMIT 100"),
  answer: db.raw.prepare(`UPDATE ap_tasks SET state = :state, answer = :text, answer_ru = NULL, answer_by = :by, answer_key = :key, answer_id = :id, answer_at = :at WHERE id = :task`),
  ru: db.raw.prepare('UPDATE ap_tasks SET answer_ru = ? WHERE id = ?'),
  talk: db.raw.prepare('UPDATE ap_tasks SET talk = ? WHERE id = ?'),
  state: db.raw.prepare('UPDATE ap_tasks SET state = ?, done_at = ?, done_by = ? WHERE id = ?'),
  passed: db.raw.prepare('UPDATE ap_tasks SET passed_at = ?, passed_to = ?, passed_id = ? WHERE id = ?'),
  red: db.raw.prepare('UPDATE ap_tasks SET red_at = ? WHERE id = ?'),
  wpThem: db.raw.prepare("SELECT 1 FROM wp_messages WHERE chat = ? AND who = 'them' LIMIT 1"),
  wpNext: db.raw.prepare("SELECT * FROM wp_messages WHERE chat = ? AND who = 'them' AND at > ? ORDER BY at, n LIMIT 20"),
  botNext: db.raw.prepare("SELECT * FROM bot_messages WHERE chat_key = ? AND who = 'client' AND at > ? AND deleted_at IS NULL ORDER BY id LIMIT 20"),
  byExt: db.raw.prepare('SELECT id, media_ref FROM bot_messages WHERE ext_id = ? LIMIT 1'),
  before: db.raw.prepare("SELECT who, at FROM bot_messages WHERE chat_key = ? AND who != 'system' ORDER BY id DESC LIMIT 12"),
  group: db.raw.prepare("SELECT * FROM wa_messages WHERE source = 'live' AND ts > ? ORDER BY ts LIMIT 400"),
  photo: db.raw.prepare('SELECT id FROM wa_media WHERE message_id = ? ORDER BY id LIMIT 1')
});

/* ------------------------------------------------------------ Кому и как можно написать */

const phoneForms = (p) => { const d = digits(p); return /^0\d{8,9}$/.test(d) ? [`66${d.slice(1)}`] : d.length >= 8 ? [d] : []; };

/** Рабочий телефон: on — привязан и на связи, off — нет связи, none — ещё не привязан */
const workState = () => (workLine.connected() ? 'on' : linked() ? 'off' : 'none');
const isOwnPhone = (d) => phoneIds().some((id) => digits(String(id).split(/[:@]/)[0]) === d);

/** Личный канал открыт, если человек сам писал на этот номер. null — переписки нет */
function botChat(phones) {
  for (const d of phones) { const c = chatByKey(lineKey(d, '')); if (c && clientWrote(c)) return { id: 'bot', address: c.address, chat: c.chat_key }; }
  return null;
}
function workChat(phones) {
  for (const d of phones) {
    const key = lineKey(d, onWork(`${d}@s.whatsapp.net`));
    const c = chatByKey(key);
    if ((c && clientWrote(c)) || q().wpThem.get(key)) return { id: 'work', address: c?.address || onWork(`${d}@s.whatsapp.net`), chat: key };
  }
  return null;
}

/** Сотрудники с телефонами: { key, name, role, roleId, staffId, lang, phones, channels } */
export function roster(now = Date.now()) {
  const phones = new Map(), own = new Map();
  for (const s of activeStaff()) {
    const list = (s.phones || []).flatMap(phoneForms);
    const key = personKey((s.phones || []).map(digits).find((p) => p.length >= 8));
    if (key && !phones.has(key)) { phones.set(key, list); own.set(key, s); }
  }
  const { connected, group } = wa.link();
  const work = workState();
  return peopleNow(now).filter((p) => phones.has(p.key) && !phones.get(p.key).some(isOwnPhone)).map((p) => {
    const list = phones.get(p.key), s = own.get(p.key);
    const bot = botChat(list), phone = workChat(list);
    return {
      key: p.key, name: p.name || p.role || 'Сотрудник', role: p.role, roleId: s.roleId, staffId: s.id, lang: p.lang, phones: list, today: p.today,
      channels: [
        { id: 'bot', state: !bot ? 'closed' : connected ? 'open' : 'off', ...(bot || {}) },
        { id: 'work', state: work === 'none' ? 'wait' : !phone ? 'closed' : work === 'on' ? 'open' : 'off', ...(phone || {}) },
        { id: 'group', state: connected && group ? 'open' : 'off', address: group || null }
      ]
    };
  });
}

/** Клиент: чаты, где он писал сам. chats — ключи переписок, phone — телефон из брони или заявки */
export function clientChannels({ chats = [], phone = '' } = {}) {
  const { connected } = wa.link();
  const out = [];
  const add = (x) => { if (x && !out.some((c) => c.id === x.id)) out.push(x); };
  const list = phoneForms(phone);
  for (const key of chats.filter(Boolean)) {
    const c = chatByKey(key);
    if (isWorkKey(key)) { if ((c && clientWrote(c)) || q().wpThem.get(key)) add({ id: 'work', address: c?.address || onWork(`${key.slice('wa:work:'.length)}@s.whatsapp.net`), chat: key }); }
    else if (c && clientWrote(c)) add({ id: c.channel === 'telegram' ? 'telegram' : 'bot', address: c.address, chat: key });
    if (c?.phone) list.push(...phoneForms(c.phone));
  }
  const phones = [...new Set(list)];
  add(botChat(phones));
  add(workChat(phones));
  const work = workState();
  return out.map((c) => ({ ...c, state: c.id === 'bot' ? (connected ? 'open' : 'off') : c.id === 'work' ? (work === 'on' ? 'open' : 'off') : 'open' }));
}

/** Запасной: кому уходит вопрос без ответа. Выбран на пульте, иначе — Джеки по имени */
export function backupPerson(list = roster()) {
  const set = db.getSetting(BACKUP);
  if (set === 'none') return null;
  return list.find((p) => p.key === set) || list.find((p) => /дж[еэ]к+|\bjack/iu.test(p.name)) || null;
}
export function setBackup(key) {
  if (key && key !== 'none' && !roster().some((p) => p.key === key)) throw new HttpError(400, 'bad_person');
  db.setSetting(BACKUP, key || '');
}

/* ------------------------------------------------------------ Отправить */

// Клиенту — тем же путём, что «Сказать через бота»; тестам — своя функция
let toClient = async (c, text, staff) => {
  if (c.id === 'telegram') {
    const [{ sendMessage }, { escapeHtml }, { logOut }] = await Promise.all([import('./telegram/api.js'), import('./util.js'), import('./botChats.js')]);
    const sent = await sendMessage(c.address, escapeHtml(text));
    logOut({ key: c.chat, text, who: 'manager', staff, extId: sent?.message_id ?? null });
    return sent?.message_id ?? null;
  }
  return (await import('./wabot.js')).wabotSend(c.address, text, null, { who: 'manager', staff, logText: text });
};
/** Для тестов: свой путь к клиенту */
export const setClientSend = (fn) => { toClient = fn; };

/** Русский текст диспетчера — на языке адресата; уже на нём — как есть */
async function inTheirs(text, lang) {
  const script = scriptOf(text);
  const same = !script || script === lang || (script === 'latin' && !['ru', 'th', 'zh'].includes(lang));
  return same ? text : inLang(text, lang);
}

const mention = (p) => p.phones[0];
/**
 * Отправить вопрос или задание. to: { type: 'client', chats, phone, name, lang } | { type: 'person', key } | { type: 'group', keys? }
 * kind: ask — вопрос, task — задание, note — сообщение клиенту после действия, ответа не ждём.
 * channel — каким путём; text — как написал диспетчер (по-русски — переведём; ready — уже на языке адресата); ru — он же по-русски, если готов. Возвращает строку задания
 */
export async function send({ card = null, kind = 'ask', to, channel, text, ru = null, title = '', plate = null, vehicleId = null, requestId = null, ready = false }, staff, now = Date.now()) {
  const own = String(text || '').trim().slice(0, MAX_TEXT);
  if (own.length < 2) throw new HttpError(400, 'empty');
  const row = { at: new Date(now).toISOString(), kind: ['task', 'note'].includes(kind) ? kind : 'ask', card, title: clip(title, 200), target: to.type, who: null, name: '', channel, address: null, chat: null, lang: 'en', text: own, ru: null,
    message: null, plate, vehicle: vehicleId, request: requestId, email: staff?.email || null, by: staff?.name || staff?.email || null };
  const fail = (err) => { if (err instanceof HttpError) throw err; console.error('Pult: question not sent:', err.code || err.message); throw new HttpError(502, 'send_failed'); };

  if (to.type === 'client') {
    const c = clientChannels(to).find((x) => x.id === channel);
    if (!c) throw new HttpError(409, 'not_written');
    if (c.state !== 'open') throw new HttpError(409, 'no_link');
    const lang = ['ru', 'en', 'th', 'zh'].includes(to.lang) ? to.lang : 'en';
    const body = await inTheirs(own, lang);
    let id = null;
    try { id = await toClient(c, body, staff); } catch (err) { fail(err); }
    Object.assign(row, { who: c.chat, name: clip(to.name, 80), address: c.address, chat: c.chat, lang, text: body, message: id ? String(id) : null });
  } else {
    const people = roster(now);
    const { group, connected } = wa.link();
    const keys = to.type === 'person' ? [to.key] : to.keys || [];
    const list = keys.map((k) => people.find((p) => p.key === k)).filter(Boolean);
    if (to.type === 'person' && !list.length) throw new HttpError(404, 'bad_person');
    const p = to.type === 'person' ? list[0] : null;
    if (channel === 'group') {
      if (!group || !connected) throw new HttpError(409, 'no_link');
      // Вся группа или хоть один, кто читает по-тайски, — двумя языками; готовый двуязычный текст второй раз не переводим
      const lang = !list.length || list.some((x) => x.lang === 'th') ? 'th' : p?.lang || 'en';
      const base = !ready && scriptOf(own) === 'ru' && lang !== 'ru' ? await inLang(own, 'en') : own;
      const both = ready || /[฀-๿]/.test(base) && /[A-Za-z]{3}/.test(base.replace(/#\S+/g, ''));
      const marks = list.map((x) => `@${mention(x)}`).join(' ');
      const body = [marks, both ? base : await forGroup(base, lang)].filter(Boolean).join('\n');
      let id = null;
      try { id = await say({ place: 'group', to: group, key: p?.key || null, text: body, kind: 'task', ask: false, mentions: list.map(mention), raw: true }, now); } catch (err) { fail(err); }
      Object.assign(row, { who: p?.key || 'group', name: p?.name || 'Группа', address: group, lang, text: body.slice(marks ? marks.length + 1 : 0), message: id });
    } else {
      const c = p?.channels.find((x) => x.id === channel);
      if (!c?.address || c.state === 'closed' || c.state === 'wait') throw new HttpError(409, 'channel_closed');
      if (c.state !== 'open') throw new HttpError(409, 'no_link');
      const body = ready ? own : await inTheirs(own, p.lang);
      let id = null;
      try { id = await say({ place: 'direct', to: c.address, key: p.key, text: body, lang: p.lang, kind: 'task', ask: false }, now); } catch (err) { fail(err); }
      Object.assign(row, { who: p.key, name: p.name, address: c.address, chat: c.chat, lang: p.lang, text: body, message: id });
    }
  }
  row.ru = ru ? clip(ru, MAX_TEXT) : scriptOf(own) === 'ru' ? own : await translateTo(row.text, 'ru').catch(() => null);
  const id = Number(q().add.run(row).lastInsertRowid);
  if (row.kind === 'note') q().state.run('done', row.at, row.by, id);
  logEvent({ module: 'base', kind: 'order', title: `${{ task: 'Задание', note: 'Сообщение' }[row.kind] || 'Вопрос'}: ${row.name || 'клиент'}`, text: clip(row.ru || row.text, 300), chatKey: row.chat, requestId, plate, by: row.by });
  return taskView(q().one.get(id));
}

/* ------------------------------------------------------------ Ответ */

/** Лайк в WhatsApp — «ок», палец вниз и крестик — «не могу», другое — ничего */
export const readEmoji = (e) => (/^(?:👍|👌|✅|🙏|❤|♥|💪|🫡|🆗|💯)/u.test(String(e || '')) ? 'ok' : /^(?:👎|❌|🙅|⛔)/u.test(String(e || '')) ? 'no' : null);

const quotes = (t, id) => Boolean(id) && [t.message_id, t.passed_id, t.copy_id].filter(Boolean).includes(String(id));

/* Одно дело спросили у нескольких (apCouriers.js): batch — общее имя дела, copy_id — строка о нём в рабочей группе */
export const batchOf = (batch) => q().batch.all(String(batch));
export const setBatch = (id, batch, copyId = null) => q().setBatch.run(String(batch), copyId ? String(copyId) : null, Number(id));
const named = (t, text) => { const d = digits(t.plate); return d.length >= 3 && new RegExp(`(?<!\\d)${d}(?!\\d)`).test(String(text || '')); };
/**
 * Вечером курьеру приходит несколько дел подряд, а «ок» он пишет одно: это ответ на все, что ждут. Назвал номер («ok 4039»,
 * «can't 744») — только на эту технику. t — на что ответ без этого правила; list — дела этого же человека
 */
function aboutOf(t, list, text) {
  if (!t?.batch) return [t];
  const hit = list.filter((x) => x.batch && named(x, text));
  if (hit.length) return hit;
  if (!['ok', 'no'].includes(readReply(text))) return [t];
  return list.filter((x) => x.batch && (t.state === 'wait' ? x.state === 'wait' : x.state !== 'wait' && x.answer_at === t.answer_at));
}
/** Взял, а потом написал «не могу»: задание снова без человека */
export const refuseTask = (id) => q().refuse.run(Number(id));

/** Записать ответ. key — кто ответил, name — имя; id — сообщение с ответом */
function take(t, { text, by, key = null, id = null, at = nowIso(), said = null }) {
  const word = said || readReply(text);
  const state = t.kind === 'task' && word === 'no' && t.target !== 'group' ? 'no' : t.kind === 'task' && word === 'ok' ? 'taken' : 'answered';
  q().answer.run({ task: t.id, state, text: clip(text, 2000), by: by || t.name || null, key, id: id ? String(id) : null, at });
  closeEvent(`noanswer:${t.id}`, { answer: `ответ: ${clip(text, 200)}` });
  logEvent({ module: 'base', kind: 'answer', title: `${by || t.name || 'Клиент'} ответил${t.title ? `: ${t.title}` : ''}`, text: clip(text, 300), chatKey: t.chat_key, requestId: t.request_id, plate: t.plate });
  ruSoon(t.id, text);
}
function more(t, { text, by, at = nowIso() }) {
  const list = parse(t.talk, []);
  q().talk.run(JSON.stringify([...list, { at, by: by || t.answer_by || t.name || '', text: clip(text, 1000) }].slice(-20)), t.id);
  translateTo(text, 'ru').then((ru) => {
    if (ru === text) return;
    const cur = parse(q().one.get(t.id)?.talk, []);
    const hit = cur.find((x) => x.at === at && x.text === clip(text, 1000));
    if (hit) { hit.ru = ru; q().talk.run(JSON.stringify(cur), t.id); }
  }).catch(() => {});
}
function ruSoon(id, text) {
  if (!text || scriptOf(text) === 'ru') return;
  translateTo(text, 'ru').then((ru) => { if (ru && ru !== text) q().ru.run(ru, id); }).catch((err) => console.error('Pult: answer not translated:', err.message));
}

/**
 * Сотрудник написал лично (номер бота или рабочий телефон). true — это ответ на вопрос с пульта: дальше сообщение не идёт
 * (иначе стало бы новой заявкой). body: { text, quotedId, media, id }
 */
export function heardStaff({ phone, chatKey, channel, text = '', quotedId = null, media = null, id = null, name = '' }, now = Date.now()) {
  const key = personKey(phone);
  if (!key) return false;
  const body = String(text || '').trim() || (media ? (media === 'photo' ? '📷 Фото' : '📎 Вложение') : '');
  if (!body) return false;
  const mine = q().listen.all(new Date(now - MORE_MS).toISOString()).filter((t) => t.channel !== 'telegram' && (t.who === key || t.passed_to === key) && (t.chat_key === chatKey || t.passed_to === key || quotes(t, quotedId)));
  const quoted = quotedId ? mine.find((t) => quotes(t, quotedId)) : null;
  // Ответил цитатой на другое сообщение — не нам
  if (quotedId && !quoted) return false;
  const t = quoted || mine.find((x) => x.state === 'wait' && x.channel !== 'group') || mine.find((x) => x.state === 'wait' && x.passed_to === key) || mine.filter((x) => x.state !== 'wait' && x.channel !== 'group').sort((a, b) => String(b.answer_at).localeCompare(String(a.answer_at)))[0];
  if (t) {
    const at = new Date(now).toISOString();
    const bare = media === 'photo' && !String(text || '').trim();
    // Фото без слов, а ждут несколько дел: про какое — не гадаем, фото прочтёт отчёт
    if (t.batch && bare && !quoted && mine.filter((x) => x.batch && x.state === 'wait').length > 1) return false;
    for (const x of quoted ? [t] : aboutOf(t, mine.filter((y) => y.channel !== 'group' || y.passed_to === key), text)) {
      // Курьер вместо «ок» прислал фото техники: дело взял
      if (x.state === 'wait') take(x, { text: body, by: name || x.name, key, id, at, said: x.batch && bare ? 'ok' : null }); else more(x, { text: body, by: name, at });
    }
    // …и эти же фото нужны для отчёта о приёме или выдаче (apDraft.js): дальше их читает модуль сотрудников
    return !(t.kind === 'task' && media && (channel === 'work' || isOn('staff') || isOn('receipts')));
  }
  return opened({ key, chatKey, channel, text: body, name });
}

/** Диспетчер написал с самого телефона первым, человек ответил «ок»: личный канал открыт, заявку из «ок» не делаем */
function opened({ key, chatKey, channel, text, name }) {
  if (readReply(text) !== 'ok') return false;
  const rows = chatKey ? q().before.all(chatKey) : [];
  const ours = rows.find((r) => r.who !== 'client');
  if (!ours || ours.who !== 'manager' || Date.now() - Date.parse(ours.at) > KEEP_MS || rows.filter((r) => r.who === 'client').length > 1) return false;
  logEvent({ module: 'base', kind: 'channel', title: `Личный канал открыт: ${name || roster().find((p) => p.key === key)?.name || 'сотрудник'}`, text: channel === 'work' ? 'Рабочий телефон' : 'Номер бота' });
  return true;
}

/** Реакция на наше сообщение в группе или лично: { id — на что, emoji, author — кто } */
export function heardReaction({ id, emoji, author = null, name = '' }, now = Date.now()) {
  const word = readEmoji(emoji);
  if (!word || !id) return false;
  const key = personKey(author);
  const all = q().listen.all(new Date(now - MORE_MS).toISOString()).filter((x) => quotes(x, id));
  const t = all.find((x) => x.who === key) || all[0];
  if (!t) return false;
  // Свой же лайк с номера бота — не ответ
  if (key && key === personKey(wa.link().me)) return false;
  const p = key ? roster(now).find((x) => x.key === key) : null;
  if (t.state !== 'wait') return true;
  if (word === 'no' && t.target === 'group') return true;
  take(t, { text: emoji, said: word, by: p?.name || name || (t.target === 'group' ? 'Сотрудник' : t.name), key, at: new Date(now).toISOString() });
  return true;
}

const BUSY = { en: (n) => `Thank you! ${n} has already taken it.`, th: (n) => `ขอบคุณค่ะ งานนี้ ${n} รับไปแล้ว` };
/** Ответы в рабочей группе: цитата, слова того, кого спросили, или короткое «ок» на общее задание */
async function groupAnswers(now) {
  const tasks = q().listen.all(new Date(now - MORE_MS).toISOString()).filter((t) => t.channel === 'group' || t.passed_to || t.copy_id);
  if (!tasks.length) return 0;
  const { group, me } = wa.link();
  const from = tasks.reduce((a, t) => (t.at < a ? t.at : a), tasks[0].at);
  let n = 0;
  for (const m of q().group.all(from)) {
    const text = String(m.text || '').trim();
    const key = personKey(m.author);
    if (key && key === personKey(me)) continue;
    if (/\[portal #/i.test(text) || tasks.some((t) => quotes(t, m.id))) continue;
    const at = Date.parse(m.ts);
    const byQuote = m.quoted_id ? tasks.find((t) => quotes(t, m.quoted_id) && t.who === key) || tasks.find((t) => quotes(t, m.quoted_id)) : null;
    const free = !m.quoted_id && text.length <= 300 && ['note', 'question', 'media', 'other'].includes(m.kind || 'other');
    const near = free ? tasks.find((t) => m.ts > (t.passed_to === key && t.passed_at ? t.passed_at : t.at) && at - Date.parse(t.passed_to === key && t.passed_at ? t.passed_at : t.at) <= NEAR_MS
      && ((t.channel === 'group' && t.target === 'person' && t.who === key) || (t.channel === 'group' && t.passed_to === key) || (t.copy_id && t.who === key && readReply(text) === 'ok') || (t.target === 'group' && readReply(text) === 'ok'))) : null;
    const t = byQuote || near;
    if (!t || m.ts <= t.at || t.answer_id === m.id || parse(t.talk, []).some((x) => x.at === m.ts)) continue;
    const by = roster(now).find((p) => p.key === key)?.name || m.author_name || 'Сотрудник';
    const body = text || '📷 Фото';
    if (t.state === 'wait') {
      if (readReply(text) === 'no' && (t.target === 'group' || t.who !== key)) continue;
      const all = near && t.copy_id && t.who === key ? aboutOf(t, tasks.filter((x) => x.copy_id && x.who === key && m.ts > x.at), text).filter((x) => x.state === 'wait') : [t];
      for (const x of all) { take(x, { text: body, by, key, id: m.id, at: m.ts }); Object.assign(x, q().one.get(x.id)); }
    } else if (m.ts > (t.answer_at || '')) {
      more(t, { text: body, by, at: m.ts });
      Object.assign(t, q().one.get(t.id));
      // Второй желающий: ему — что задание уже взяли, одной строкой на его языке
      if ((t.target === 'group' || (t.copy_id && t.who !== key)) && t.state === 'taken' && key !== t.answer_key && readReply(text) === 'ok' && group) {
        const lang = langOf(key, m.author).lang === 'th' ? 'th' : 'en';
        await say({ place: 'group', to: group, key, text: BUSY[lang](t.answer_by), kind: 'answer', ask: false, raw: true, quote: { id: m.id, participant: `${digits(m.author)}@s.whatsapp.net`, text: clip(text, 200) } }, now)
          .catch((err) => console.error('Pult: «already taken» not sent:', err.message));
      }
    }
    n += 1;
  }
  return n;
}

/** Ответы клиентов: следующее сообщение в том же чате */
function clientAnswers(now) {
  let n = 0;
  for (const t of q().listen.all(new Date(now - MORE_MS).toISOString())) {
    if (t.target !== 'client') continue;
    const after = t.state === 'wait' ? t.at : parse(t.talk, []).at(-1)?.at || t.answer_at;
    const rows = q().botNext.all(t.chat_key, after);
    const list = rows.length ? rows.map((m) => ({ id: m.ext_id || m.id, at: m.at, text: m.text, media: m.media })) : t.channel === 'work' ? q().wpNext.all(t.chat_key, after) : [];
    for (const m of list) {
      const cur = q().one.get(t.id);
      const text = String(m.text || '').trim() || (m.media === 'photo' ? '📷 Фото' : '📎 Вложение');
      if (cur.state === 'wait') take(cur, { text, by: t.name, id: m.id, at: m.at });
      else if (Date.parse(m.at) - Date.parse(cur.answer_at) <= MORE_MS) more(cur, { text, by: t.name, at: m.at });
      n += 1;
    }
  }
  return n;
}

/* ------------------------------------------------------------ Молчат */

/** С какого времени считать молчание: ночь (21–8) не в счёт */
const awakeFrom = (iso, now) => Math.max(Date.parse(iso), Math.floor((now + BANGKOK_MS) / DAY_MS) * DAY_MS - BANGKOK_MS + 8 * 3600000);

const PASS_TEXT = { en: (n, s) => `${n} did not reply for 30 minutes. Can you help, please?\n\n${s}`, th: (n, s) => `${n} ยังไม่ตอบ 30 นาทีแล้ว ช่วยดูให้หน่อยได้ไหมคะ\n\n${s}`, ru: (n, s) => `${n} не отвечает 30 минут. Помогите, пожалуйста.\n\n${s}` };

async function pass(t, p, now) {
  const c = p.channels.find((x) => x.state === 'open' && x.id !== 'group') || (t.channel === 'group' ? p.channels.find((x) => x.id === 'group' && x.state === 'open') : null);
  if (!c) return false;
  const name = t.target === 'group' ? { en: 'The group', th: 'ในกลุ่ม', ru: 'Группа' }[p.lang] || 'The group'
    : t.batch ? [...new Set(batchOf(t.batch).filter((x) => x.state === 'wait').map((x) => x.name))].join(', ') : t.name;
  // Вопрос уже на языке первого — запасному переводим на его язык
  const text = (PASS_TEXT[p.lang] || PASS_TEXT.en)(name, (t.batch && courierHooks.text(t.batch, p.lang)) || await inTheirs(t.text, p.lang));
  const id = c.id === 'group'
    ? await say({ place: 'group', to: c.address, key: p.key, text: `@${mention(p)}\n${text}`, kind: 'task', ask: false, mentions: [mention(p)], raw: true }, now)
    : await say({ place: 'direct', to: c.address, key: p.key, text, lang: p.lang, kind: 'task', ask: false }, now);
  q().passed.run(new Date(now).toISOString(), p.key, id, t.id);
  logEvent({ module: 'base', kind: 'order', title: `Молчит ${t.name || 'группа'}: спросили ${p.name}`, text: clip(t.text_ru || t.text, 300), plate: t.plate });
  return true;
}

/** Кому в Telegram: получатели тревог; не выбраны — тот, кто спросил */
function bossesOf(t) {
  const list = recipients();
  if (list.length) return list;
  return candidates().filter((c) => c.telegramId && t.by_email && String(c.email || '').toLowerCase() === String(t.by_email).toLowerCase()).slice(0, 1);
}

async function red(t, now) {
  q().red.run(new Date(now).toISOString(), t.id);
  // Дело курьеров: одно красное на всё дело, с временем и местом, откроет apCouriers.js
  if (t.batch) return;
  const minutes = Math.round((now - Date.parse(t.at)) / MIN);
  const e = openEvent({ module: 'base', kind: 'noanswer', level: 'red', key: `noanswer:${t.id}`, title: `${t.kind === 'task' ? 'Задание никто не взял' : 'Нет ответа'}: ${t.name || 'группа'}`,
    text: `${clip(t.text_ru || t.text, 400)}\nЖдём ${minutes} мин${t.passed_to ? ', запасной тоже не ответил' : ''}.`,
    data: { taskId: t.id, card: t.card, vehicleId: t.vehicle_id, acts: [{ act: 'taskoff', value: '1', label: 'Больше не ждать' }] }, chatKey: t.target === 'client' ? t.chat_key : null, requestId: t.request_id, plate: t.plate });
  const to = bossesOf(t);
  if (e.fresh && to.length) await notify(e, { to });
}

/**
 * Вопрос ИИ-диспетчера, который сегодня задавать уже нельзя: другую модель клиенту предлагает только владелец (deskCheck.js).
 * Вопрос ушёл до этого правила и ждёт ответа — запасному его не передаём, снимаем; тревога остаётся на пульте
 */
async function forbidden(t, now) {
  if (t.by_email !== 'ai-dispatcher' || t.target === 'client') return false;
  const { otherModel } = await import('./deskCheck.js');
  const { fleetRows } = await import('./pultFacts.js');
  return Boolean(otherModel(t.text_ru || t.text, { card: { plate: t.plate }, rows: await fleetRows(now) }));
}

/**
 * ИИ-диспетчер спросил сотрудника о клиенте, а клиенту уже ответил человек — сам, с рабочего телефона или из портала: вопрос
 * закрываем. Вопросы, которые задал человек, не трогаем. Если спрашивали не об ответе клиенту — только когда ответили позже вопроса
 */
function byHand() {
  for (const t of q().open.all()) {
    if (t.by_email !== 'ai-dispatcher' || t.target !== 'person' || !String(t.card || '').startsWith('c:')) continue;
    const at = answeredByHand(t.card.slice(2));
    if (!at || (at <= t.at && q().about.get(t.id)?.kind !== 'promise')) continue;
    q().state.run('done', nowIso(), null, t.id);
    closeEvent(`noanswer:${t.id}`, { answer: 'клиенту уже ответили' });
    logEvent({ module: 'base', kind: 'order', title: `Вопрос снят: клиенту уже ответил человек (${t.name || 'сотрудник'})`, text: clip(t.text_ru || t.text, 300), plate: t.plate || null, vehicleId: t.vehicle_id || null, data: { card: t.card, taskId: t.id } });
  }
}

/**
 * Вопрос ИИ-диспетчера ушёл не тому: о клиенте спросили курьера (до правила staffDuty.js). Снимаем сами, человеку ничего не пишем;
 * дело остаётся у диспетчера, и он спросит менеджера. Что решил спросить сам владелец, не трогаем
 */
function wrongPerson() {
  const list = q().open.all().filter((t) => t.by_email === 'ai-dispatcher' && t.by_name === 'ИИ-диспетчер' && t.target === 'person' && t.who && !t.batch);
  if (!list.length) return;
  const roles = new Map(activeStaff().flatMap((s) => (s.phones || []).map((p) => [personKey(digits(p)), s.roleId])));
  for (const t of list) {
    const key = staffKey(t.text_ru);
    // О своей поездке курьера спросить можно: «где стоит», «вернули», «выдали» не снимаем
    if (!notTheirs(roles.get(t.who), { key, text: t.text_ru || t.text, mine: true })) continue;
    q().state.run('off', nowIso(), null, t.id);
    closeEvent(`noanswer:${t.id}`, { answer: 'вопрос не по его части, спросим менеджера' });
    logEvent({ module: 'base', kind: 'order', title: `Вопрос снят: это дело менеджера (${t.name || 'сотрудник'})`, text: clip(t.text_ru || t.text, 300), plate: t.plate || null, vehicleId: t.vehicle_id || null, data: { card: t.card, taskId: t.id } });
  }
}

async function silent(now) {
  if (night(now)) return;
  const waits = q().open.all();
  if (!waits.length) return;
  let back;
  for (const t of waits) {
    if (now - Date.parse(t.at) > KEEP_MS) { q().state.run('off', new Date(now).toISOString(), null, t.id); closeEvent(`noanswer:${t.id}`, { answer: 'устарело' }); continue; }
    if (t.target === 'client' || t.red_at) continue;
    // Одно дело у нескольких: запасному и на пульт — один раз, а не за каждого
    if (t.batch && waits.some((x) => x.batch === t.batch && x.id < t.id)) continue;
    // У спрошенного выходной: несрочное ждёт его рабочего дня, срочное сразу уходит запасному
    const off = t.by_email === 'ai-dispatcher' && Boolean(t.who) && isOff(t.who, now);
    if (off && q().about.get(t.id)?.level === 'yellow') continue;
    if (!t.passed_at && (off || now - awakeFrom(t.at, now) >= PASS_MS)) {
      if (await forbidden(t, now)) {
        q().state.run('off', new Date(now).toISOString(), null, t.id);
        logEvent({ module: 'base', kind: 'order', title: `Вопрос снят: другую модель предлагает только владелец (${t.name || 'группа'})`, text: clip(t.text_ru || t.text, 300), plate: t.plate });
        continue;
      }
      back ??= backupPerson(roster(now));
      const sent = back && !isOff(back.key, now) && back.key !== t.who && !(t.batch && batchOf(t.batch).some((x) => x.who === back.key)) ? await pass(t, back, now).catch((err) => { console.error('Pult: question not passed on:', err.code || err.message); return false; }) : false;
      if (!sent) await red(t, now);
    } else if (t.passed_at && now - awakeFrom(t.passed_at, now) >= RED_MS) await red(t, now);
  }
}

let busy = false;
/** Раз в 10 секунд: ответы, запасной, красное. now — тестам */
export async function tasksTick(now = Date.now()) {
  if (busy) return;
  busy = true;
  try {
    clientAnswers(now);
    await groupAnswers(now);
    byHand();
    wrongPerson();
    await silent(now);
  } finally { busy = false; }
}

/* ------------------------------------------------------------ Закрыть и показать */

export function closeTask(id, staff, state = 'done') {
  const t = q().one.get(Number(id));
  if (!t) throw new HttpError(404, 'not_found');
  q().state.run(state === 'off' ? 'off' : 'done', nowIso(), staff?.name || staff?.email || null, t.id);
  closeEvent(`noanswer:${t.id}`, { by: staff?.name || staff?.email || null, answer: 'больше не ждём' });
  return t;
}
onAction('taskoff', ({ event, who }) => {
  closeTask(event.data?.taskId, { name: who }, 'off');
  return 'Хорошо, больше не ждём';
});

export function taskView(t) {
  if (!t) return null;
  const shot = t.answer_id ? q().byExt.get(t.answer_id) : null;
  const group = t.answer_id && !shot ? q().photo.get(t.answer_id) : null;
  return {
    id: t.id, at: t.at, kind: t.kind, card: t.card, title: t.title || '', target: t.target, name: t.name || '', channel: t.channel, lang: t.lang, text: t.text, ru: t.text_ru && t.text_ru !== t.text ? t.text_ru : null, state: t.state,
    answer: t.answer_at ? { text: t.answer || '', ru: t.answer_ru || null, by: t.answer_by || '', at: t.answer_at,
      photo: String(shot?.media_ref || '').startsWith('file:') ? `/api/staff/bots/photo?id=${shot.id}` : group ? `/api/staff/journal/media?id=${group.id}` : null } : null,
    more: parse(t.talk, []), passed: t.passed_at ? { at: t.passed_at, to: roster().find((p) => p.key === t.passed_to)?.name || '' } : null, red: t.red_at || null, dropped: t.state === 'off' && !t.done_by, plate: t.plate || null, by: t.by_name || null, batch: t.batch || null, open: t.state === 'wait'
  };
}
export const taskById = (id) => taskView(q().one.get(Number(id)));
/** Всё, что спрашивали из этой карточки за неделю */
export const tasksOfCard = (card, now = Date.now()) => q().card.all(card, new Date(now - 7 * DAY_MS).toISOString()).map(taskView);
/** Задания и вопросы за двое суток: без ответа — сверху */
export function tasksNow(now = Date.now()) {
  const rank = { wait: 0, no: 1 };
  return q().recent.all(new Date(now - 2 * DAY_MS).toISOString()).filter((t) => t.state !== 'done' || t.at >= new Date(now - DAY_MS / 2).toISOString()).map(taskView)
    .sort((a, b) => Number(Boolean(b.red)) - Number(Boolean(a.red)) || (rank[a.state] ?? 2) - (rank[b.state] ?? 2) || b.at.localeCompare(a.at));
}

export function startTasks() {
  setInterval(() => tasksTick().catch((err) => console.error('Pult tasks:', err.message)), 10000).unref();
}
