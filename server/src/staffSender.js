/**
 * ============================================================================
 * Кто написал боту компании: сотрудник, агент или клиент
 * ============================================================================
 * Сотрудник (курьер, механик, менеджер) иногда пишет на номер бота, как клиент.
 * Узнаём его, по порядку:
 *   1. отметка «👷 Это сотрудник» / «🤝 Это агент» / «Это клиент» в заявке (таблица staff_contacts) — сильнее всего;
 *   2. номер WhatsApp или Telegram в «Доступах» (агент с кабинетом — «🤝 Агент»);
 *   3. номер писал в рабочую группу WhatsApp (там пишут только свои).
 * Сотруднику бот отвечает коротко и не продаёт; заявка остаётся в «Новых» с отметкой и
 * не попадает в клиентские цифры (отчёты, воронка, «Маркетинг», CRM, «Диалоги»).
 * Агенту бот тоже не продаёт: «Спасибо, передали менеджеру» и сразу заявка с меткой «🤝 Агент»
 * (она считается в продажах). «🏢 B2B» — предложение о сотрудничестве: метка только у заявки,
 * номер не запоминается; такая заявка не входит в клиентские цифры, как заявка сотрудника.
 * ============================================================================
 */

import * as db from './db.js';
import { activeStaff, getRole, ADMIN_ROLE } from './access.js';
import { phonesOf } from './staffNames.js';
import { tail9 } from './agentClients.js';
import { nowIso } from './util.js';

const q = {
  contact: db.raw.prepare('SELECT * FROM staff_contacts WHERE channel = ? AND key = ?'),
  setContact: db.raw.prepare(`INSERT INTO staff_contacts (channel, key, kind, name, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (channel, key) DO UPDATE SET kind = excluded.kind, name = excluded.name, set_by = excluded.set_by, set_at = excluded.set_at`),
  authors: db.raw.prepare("SELECT author, author_name, MAX(ts) ts FROM wa_messages WHERE author != '' GROUP BY author"),
  markRequest: db.raw.prepare('UPDATE requests SET sender = ?, sender_note = ? WHERE id = ?'),
  openOfContact: db.raw.prepare(`SELECT id, client_phone, client_chat_id, channel FROM requests
    WHERE channel = ? AND archived_at IS NULL AND merged_into IS NULL AND status IN ('new', 'taken')`)
};

/** Ключ контакта: WhatsApp — последние 9 цифр номера (или чат без номера), Telegram — id чата */
export function contactKey(channel, { phone = null, chatId = null } = {}) {
  if (channel === 'whatsapp') return tail9(phone) || (chatId ? String(chatId) : null);
  if (channel === 'telegram') return chatId != null && chatId !== '' ? String(chatId).replace(/^tg:/, '') : null;
  return null;
}

// Авторы рабочей группы (последние 9 цифр → имя в WhatsApp): перечитываем раз в 10 минут
let authors = { at: 0, map: new Map() };
function groupAuthors() {
  if (Date.now() - authors.at < 10 * 60 * 1000) return authors.map;
  const map = new Map();
  try {
    for (const r of q.authors.all()) {
      const t = tail9(r.author);
      if (t) map.set(t, r.author_name || '');
    }
  } catch (err) {
    console.error('Staff sender: work-group authors not read:', err.message);
  }
  authors = { at: Date.now(), map };
  return map;
}
/** Для тестов: забыть авторов группы */
export function resetSenderCache() { authors = { at: 0, map: new Map() }; staffMemo = { at: 0, list: [] }; }

// «Доступы» на минуту: проверка идёт на каждое сообщение и на каждую строку «Диалогов»
let staffMemo = { at: 0, list: [] };
const staffList = () => {
  if (Date.now() - staffMemo.at > 60 * 1000) staffMemo = { at: Date.now(), list: activeStaff() };
  return staffMemo.list;
};

const roleTitle = (s) => (s.roleId === ADMIN_ROLE ? 'Admin' : getRole(s.roleId)?.name || '');

/**
 * Кто пишет: { kind: 'staff' | 'agent', name, note, how: 'manual' | 'access' | 'group' } или null (клиент).
 * who: { channel, phone, chatId, telegramId }
 */
export function senderOf({ channel, phone = null, chatId = null, telegramId = null }) {
  const key = contactKey(channel, { phone, chatId: channel === 'telegram' ? (telegramId ?? chatId) : chatId });
  if (key) {
    const own = q.contact.get(channel, key);
    if (own?.kind === 'client') return null;
    if (own?.kind === 'staff') return { kind: 'staff', name: own.name || '', note: own.name || '', how: 'manual' };
    if (own?.kind === 'agent') return { kind: 'agent', name: own.name || '', note: own.name || '', how: 'manual' };
  }
  const t = tail9(phone);
  const tg = String(telegramId ?? (channel === 'telegram' ? chatId : '') ?? '').replace(/^tg:/, '');
  const person = staffList().find((s) => (t && phonesOf(s.whatsapp).some((p) => tail9(p) === t))
    || (tg && s.telegramId && String(s.telegramId) === tg));
  if (person) {
    if (person.sourceId) return { kind: 'agent', name: person.name || '', note: person.name || '', how: 'access' };
    const role = roleTitle(person);
    return { kind: 'staff', name: person.name || '', note: [role, person.name].filter(Boolean).join(' · '), how: 'access' };
  }
  if (t && channel === 'whatsapp') {
    const map = groupAuthors();
    if (map.has(t)) {
      const name = map.get(t) || '';
      return { kind: 'staff', name, note: name, how: 'group' };
    }
  }
  return null;
}

/** Отметить заявку (сотрудник / агент / клиент) */
export function markRequestSender(id, who) {
  q.markRequest.run(who?.kind || null, who?.kind ? String(who.note || who.name || '').slice(0, 120) || null : null, Number(id));
}

/** Кто написал заявку — по её каналу и контакту */
export function senderOfRequest(r) {
  if (!r || !['whatsapp', 'telegram'].includes(r.channel)) return null;
  return senderOf({ channel: r.channel, phone: r.client_phone, chatId: r.client_chat_id });
}

/**
 * Перед публикацией новой заявки: отметить, если её написал сотрудник или агент.
 * Возвращает заявку с полями sender / sender_note
 */
export function withSender(r) {
  if (!r || r.sender) return r;
  let who = null;
  try { who = senderOfRequest(r); } catch (err) { console.error(`Request #${r.id}: sender check failed:`, err.message); }
  if (!who) return r;
  // Сотрудник проверяет бота как клиент («тест») — заявка с отметкой «🧪 Тест»
  const test = who.kind === 'staff' && clientTestOf({ channel: r.channel, phone: r.client_phone, chatId: r.client_chat_id });
  if (test) who = { ...who, note: [TEST_MARK, who.note || who.name].filter(Boolean).join(' · ') };
  markRequestSender(r.id, who);
  console.log(`Request #${r.id}: written by ${who.kind} (${who.how})${test ? ', test' : ''}`);
  return { ...r, sender: who.kind, sender_note: String(who.note || who.name || '').slice(0, 120) || null };
}

/** Метки заявки: кто пишет (не клиент) */
export const SENDER_KINDS = ['staff', 'agent', 'b2b'];

/**
 * Кнопка в заявке «👷 Это сотрудник» / «🤝 Это агент» / «Это клиент»: номер запоминается, открытые
 * заявки этого номера получают ту же отметку. «🏢 B2B» — метка только этой заявки (номер не
 * запоминаем: партнёр может потом написать и как клиент). kind: 'staff' | 'agent' | 'b2b' | 'client'
 */
export function setRequestSender(r, kind, by) {
  if (![...SENDER_KINDS, 'client'].includes(kind)) throw new Error('bad_kind');
  if (kind === 'b2b') {
    markRequestSender(r.id, { kind: 'b2b', note: null });
    return { key: null, updated: 0 };
  }
  const key = contactKey(r.channel, { phone: r.client_phone, chatId: r.client_chat_id });
  // Заявка с сайта или из кабинета (номер не запомнить): «Это клиент» снимает метку только с неё
  if (!key && kind === 'client') {
    markRequestSender(r.id, null);
    return { key: null, updated: 0 };
  }
  if (!key) throw new Error('no_contact');
  const name = kind === 'client' ? null : String(r.client_name || '').slice(0, 80);
  q.setContact.run(r.channel, key, kind, name, by?.email || by?.name || null, nowIso());
  const who = kind === 'client' ? null : { kind, note: name };
  let n = 0;
  for (const o of q.openOfContact.all(r.channel)) {
    if (contactKey(o.channel, { phone: o.client_phone, chatId: o.client_chat_id }) !== key) continue;
    markRequestSender(o.id, who);
    n++;
  }
  // Сама заявка — даже закрытая
  markRequestSender(r.id, who);
  return { key, updated: n };
}

/**
 * Переписка с ботом — сотрудника (не клиентский диалог): строка bot_chats { chat_key, channel, address, phone }.
 * Для «Диалогов» и вечернего разбора «почему ушли»
 */
export function isStaffDialog(d) {
  try {
    const key = String(d?.chat_key || '');
    const phone = d?.phone || (/^wa:\d+$/.test(key) ? key.slice(3) : null);
    const channel = d?.channel || (key.startsWith('tg:') ? 'telegram' : 'whatsapp');
    return senderOf({ channel, phone, chatId: channel === 'telegram' ? key.replace(/^tg:/, '') || d?.address : d?.address })?.kind === 'staff';
  } catch {
    return false;
  }
}

/** Заявка от сотрудника (не клиентская): в отчётах, воронке, CRM её не считаем */
export const isStaffRequest = (r) => r?.sender === 'staff';

/* ------------------------------------- 🧪 Тест: сотрудник говорит с ботом как клиент */

/*
 * Сотрудник пишет боту «тест» — 2 часа бот говорит с ним как с клиентом (меню, даты, модели, ИИ);
 * «стоп тест» — раньше. Заявки из теста — с отметкой «🧪 Тест · …»: только в портале (не в группы),
 * не в клиентских цифрах (это заявки сотрудника) и не держат машину. Старые заявки сотрудника
 * тест не трогает, а заявки теста потом не подхватывают его обычные сообщения.
 */
export const TEST_MARK = '🧪 Тест';
export const TEST_HOURS = 2;
const TEST_START = /^\s*\/?(?:тест|test|ทดสอบ|测试)(?:\s+(?:бота|bot))?\s*[!.]*\s*$/i;
const TEST_STOP = /^\s*\/?(?:стоп\s*тест|тест\s*стоп|stop\s*test|test\s*stop|หยุดทดสอบ|停止测试)\s*[!.]*\s*$/i;
export const isTestStart = (text) => TEST_START.test(String(text || ''));
export const isTestStop = (text) => TEST_STOP.test(String(text || ''));

// Только цифра (ответ на меню клиента) — от сотрудника это не вопрос команде
export const isBareNumber = (text) => /^\s*(?:\d{1,2}|🔟|\d\uFE0F?\u20E3)\s*[.)]?\s*$/u.test(String(text || ''));

const testKeyOf = (who) => {
  const key = contactKey(who?.channel, { phone: who?.phone || null, chatId: who?.channel === 'telegram' ? (who?.telegramId ?? who?.chatId) : who?.chatId });
  return key ? `client_test:${who.channel}:${key}` : null;
};

/** Идёт ли тест у этого контакта: { since, until } или null. who: { channel, phone, chatId } */
export function clientTestOf(who) {
  const key = testKeyOf(who);
  if (!key) return null;
  let v = null;
  try { v = JSON.parse(db.getSetting(key) || 'null'); } catch { v = null; }
  return v?.until && Date.parse(v.until) > Date.now() ? v : null;
}

/** Начать тест (или продлить на 2 часа): { since, until } */
export function startClientTest(who, hours = TEST_HOURS) {
  const key = testKeyOf(who);
  if (!key) throw new Error('no_contact');
  const since = clientTestOf(who)?.since || nowIso();
  const v = { since, until: new Date(Date.now() + hours * 3600 * 1000).toISOString() };
  db.setSetting(key, JSON.stringify(v));
  return v;
}

/** Закончить тест; true — тест шёл */
export function stopClientTest(who) {
  const key = testKeyOf(who);
  if (!key) return false;
  const was = Boolean(clientTestOf(who));
  db.setSetting(key, '');
  return was;
}

/** Заявка из теста сотрудника */
export const isTestRequest = (r) => r?.sender === 'staff' && String(r?.sender_note || '').startsWith(TEST_MARK);

/**
 * Подходит ли заявка разговору: в тесте — только заявки этого теста (не старые вопросы сотрудника),
 * вне теста — любые, кроме тестовых. test — clientTestOf(…)
 */
export const sameMode = (r, test) => (test ? String(r?.created_at || '') >= test.since : !isTestRequest(r));
