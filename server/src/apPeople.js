/**
 * 🗣 Как бот разговаривает с сотрудниками (решение владельца 01.01.2027): на языке человека и в меру.
 *
 * Язык: выбран на пульте — всегда он; сам ответил «ไทย» / «English» — он; иначе — на каком человек пишет. Кто пишет
 * по-английски, но язык не называл, один раз спросим «тайский или английский удобнее?» — вместе с другим сообщением, отдельного не шлём.
 * В группе тайскоязычному — по-тайски и ниже по-английски: читают все. Раз в 90 дней переспрашиваем.
 *
 * Сколько: не больше DAY_LIMIT сообщений человеку в день (ответы на его вопросы не в счёт), ночью не пишем.
 * Отказы и «не понял» считаем: на пульте видно, кому бот надоел или пишет непонятно.
 */

import * as db from './db.js';
import { digits, nowIso, DAY_MS, BANGKOK_MS } from './util.js';
import { activeStaff, getRole } from './access.js';
import { HttpError } from './http.js';
import { scriptOf, translateTo } from './chatTranslate.js';
import { tail9 } from './agentClients.js';

const KEY = 'autopilot_people';
export const LANGS = ['th', 'en', 'ru'];
export const DAY_LIMIT = 6;
const ASK_AGAIN_MS = 90 * DAY_MS;
const QUIET = [21, 8];

let Q = null;
const q = () => Q || (Q = {
  add: db.raw.prepare('INSERT INTO ap_says (at, person, place, kind, text, message_id) VALUES (?, ?, ?, ?, ?, ?)'),
  byMessage: db.raw.prepare('SELECT * FROM ap_says WHERE message_id = ? ORDER BY id DESC LIMIT 1'),
  last: db.raw.prepare('SELECT * FROM ap_says WHERE person = ? AND place = ? ORDER BY id DESC LIMIT 1'),
  mark: db.raw.prepare('UPDATE ap_says SET state = ?, state_at = ? WHERE id = ?'),
  today: db.raw.prepare("SELECT COUNT(*) n FROM ap_says WHERE person = ? AND at >= ? AND kind NOT IN ('answer', 'draft')"),
  since: db.raw.prepare('SELECT person, state, kind, at FROM ap_says WHERE at >= ?'),
  wrote: db.raw.prepare("SELECT text FROM wa_messages WHERE author = ? AND source = 'live' AND TRIM(COALESCE(text, '')) != '' ORDER BY ts DESC LIMIT 60")
});

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const all = () => parse(db.getSetting(KEY), {}) || {};
const put = (key, patch) => { const s = all(); s[key] = { ...s[key], ...patch }; db.setSetting(KEY, JSON.stringify(s)); return s[key]; };

/** Человек в ключах автопилота: последние 9 цифр номера (или скрытый номер группы «lid:…») */
export const personKey = (phone) => (String(phone || '').startsWith('lid:') ? String(phone) : tail9(phone) || null);

/* ------------------------------------------------------------ Язык */

/** «тайский», «ไทย», «eng pls» — ответ на вопрос о языке; длинное сообщение — не ответ */
export function readLang(text) {
  const s = String(text || '').trim().toLowerCase();
  if (!s || s.length > 40) return null;
  const hit = [['th', /\bthai?\b|ไทย|тайск|\bтай\b/u], ['en', /\beng(?:l\p{L}{0,5})?\b|\bing?lish\b|อังกฤษ|англ/u], ['ru', /\brus(?:s?ian)?\b|รัสเซีย|русск|\bрус\b/u]].filter(([, re]) => re.test(s));
  return hit.length === 1 ? hit[0][0] : null;
}

/** На каком языке человек пишет сам: больше половины последних сообщений; мало сообщений — null */
export function writesIn(texts) {
  const n = { th: 0, en: 0, ru: 0 };
  for (const t of texts) { const s = scriptOf(t); if (s === 'th') n.th += 1; else if (s === 'ru') n.ru += 1; else if (s) n.en += 1; }
  const total = n.th + n.en + n.ru;
  const [lang, count] = Object.entries(n).sort((a, b) => b[1] - a[1])[0];
  return total >= 3 && count / total > 0.5 ? lang : null;
}

/** Язык человека: { lang, how: set | said | auto | default } */
export function langOf(key, phone = null) {
  const own = key ? all()[key] : null;
  if (own?.lang) return { lang: own.lang, how: own.how || 'said', at: own.at || null };
  const auto = phone ? writesIn(q().wrote.all(String(phone)).map((r) => r.text)) : null;
  return auto ? { lang: auto, how: 'auto', at: null } : { lang: 'en', how: 'default', at: null };
}

export function setLang(key, lang, { how = 'set', by = null } = {}) {
  if (!key) throw new HttpError(400, 'bad_person');
  if (lang && !LANGS.includes(lang)) throw new HttpError(400, 'bad_lang');
  put(key, lang ? { lang, how, at: nowIso(), by } : { lang: null, how: null, at: nowIso(), by });
  return all()[key];
}

const ASK_LANG = 'By the way, which language is easier for you: Thai or English? อยากให้คุยเป็นภาษาไทยหรือภาษาอังกฤษ?';
const ASK_AGAIN = { th: 'ยังสะดวกคุยเป็นภาษาไทยอยู่ไหม? (Thai / English)', en: 'Is English still fine for you? (Thai / English)' };
/** Приписка о языке к другому сообщению — или '' (уже знаем, уже спрашивали, выбран на пульте, человек пишет по-русски) */
export function langQuestion(key, phone = null, now = Date.now()) {
  const own = all()[key] || {};
  if (!key || own.how === 'set') return '';
  if (own.lang) return ASK_AGAIN[own.lang] && now - Date.parse(own.askedAt || own.at || 0) > ASK_AGAIN_MS ? ASK_AGAIN[own.lang] : '';
  if (own.askedAt) return '';
  const cur = langOf(key, phone);
  return cur.lang === 'ru' || (cur.how === 'auto' && cur.lang === 'th') ? '' : ASK_LANG;
}

/** Человек ответил на вопрос о языке: запомнить. Спрашивали не позже недели назад */
export function heardLang(key, text, now = Date.now()) {
  const own = all()[key];
  const lang = own?.askedAt && now - Date.parse(own.askedAt) < 7 * DAY_MS ? readLang(text) : null;
  if (lang) put(key, { lang, how: 'said', at: new Date(now).toISOString() });
  return lang;
}
export const LANG_OK = { th: 'ได้เลย ต่อไปจะคุยเป็นภาษาไทยนะ', en: 'Okay, English it is.', ru: 'Хорошо, пишу по-русски.' };

/* ------------------------------------------------------------ Сколько и как */

const bkkHour = (now) => new Date(now + BANGKOK_MS).getUTCHours();
export const night = (now = Date.now()) => bkkHour(now) >= QUIET[0] || bkkHour(now) < QUIET[1];
const dayStart = (now) => new Date(Math.floor((now + BANGKOK_MS) / DAY_MS) * DAY_MS - BANGKOK_MS).toISOString();

/** Можно ли писать человеку первым: не ночь и не больше DAY_LIMIT за день */
export const mayWrite = (key, now = Date.now()) => !night(now) && q().today.get(key, dayStart(now)).n < DAY_LIMIT;

const numbers = (s) => (String(s).match(/\d+/g) || []).sort().join(',');
/** Текст на языке человека; числа при переводе изменились — остаётся исходный */
export async function inLang(text, lang) {
  if (!text || !lang) return text;
  const out = await translateTo(text, lang).catch(() => text);
  return numbers(out) === numbers(text) ? out : text;
}

/** Текст для группы: тайскоязычному — по-тайски и ниже по-английски; остальным — как написано */
export async function forGroup(text, lang) {
  if (lang !== 'th') return text;
  const th = scriptOf(text) === 'th' ? text : await inLang(text, 'th');
  const en = scriptOf(text) === 'th' ? await inLang(text, 'en') : text;
  return th === en ? text : `${th}\n\n${en}`;
}

/** Записать, что бот написал человеку. asked — вместе с сообщением ушёл вопрос о языке */
export function logSay({ key, place, kind, text, messageId = null, asked = false }, now = Date.now()) {
  if (!key) return null;
  if (asked) put(key, { askedAt: new Date(now).toISOString() });
  return Number(q().add.run(new Date(now).toISOString(), key, place, kind, String(text || '').slice(0, 2000), messageId).lastInsertRowid);
}

// По-тайски слова пишут слитно («ได้ครับ»): границу слова не ждём, а вопрос («ได้ไหม») согласием не считаем
const NO = /^(?:(?:no|nope|cannot|can'?t|busy|not today|sorry|нет|не могу|занят\p{L}*|не получится)(?![\p{L}])|ไม่|ติดงาน)/iu;
const UNCLEAR = /\?\?|what do you mean|don'?t understand|not understand|which one\?|не понял\p{L}*|непонятно|ไม่เข้าใจ|หมายความว่า|อะไรนะ|งง/iu;
const OK = /^(?:(?:ok(?:ay|e?y)?|k+|yes|yep|sure|done|got it|roger|да|ок(?:ей)?|хорошо|принял\p{L}*|понял\p{L}*|ага)(?![\p{L}])|\+|👍|👌|🙏|✅|(?:ครับ|ค่ะ|คะ|คับ|ได้|โอเค|รับทราบ|ตกลง|ใช่|ถูกต้อง|เรียบร้อย)(?!.{0,8}(?:ไหม|มั้ย|หรือเปล่า)))/iu;
/** «Да / нет / не понял» — по-русски, по-английски и по-тайски; другое — null */
export function readReply(text) {
  const s = String(text || '').trim();
  if (UNCLEAR.test(s)) return 'unclear';
  if (NO.test(s) && !/^no (?:problem|worries)|^ไม่เป็นไร|^ไม่มีปัญหา|^нет проблем/iu.test(s)) return 'no';
  return OK.test(s) ? 'ok' : null;
}

/** Ответ человека на сообщение бота: цитата или последнее сообщение в этом чате */
export function noteReply({ key, place, quotedId = null, text }) {
  const row = (quotedId && q().byMessage.get(String(quotedId))) || (place === 'direct' ? q().last.get(key, place) : null);
  const state = row && row.state === 'sent' ? readReply(text) : null;
  if (state) q().mark.run(state, nowIso(), row.id);
  return row ? { ...row, state: state || row.state } : null;
}
export const saidBy = (messageId) => (messageId ? q().byMessage.get(String(messageId)) || null : null);

/* ------------------------------------------------------------ Пульт */

/** Сотрудники с номером WhatsApp: язык, сколько бот написал сегодня, отказы и «не понял» за неделю */
export function peopleNow(now = Date.now()) {
  const from = dayStart(now);
  const count = new Map();
  for (const r of q().since.all(new Date(now - 7 * DAY_MS).toISOString())) {
    const c = count.get(r.person) || { today: 0, no: 0, unclear: 0, week: 0 };
    c.week += 1; if (r.at >= from) c.today += 1; if (r.state === 'no') c.no += 1; if (r.state === 'unclear') c.unclear += 1;
    count.set(r.person, c);
  }
  const out = [];
  for (const s of activeStaff()) {
    if (s.sourceId || s.workStatus === 'fired' || ['investor', 'agent', 'partner'].includes(s.roleId)) continue;
    const phone = (s.phones || []).map(digits).find((p) => p.length >= 8);
    const key = personKey(phone);
    if (!key || out.some((x) => x.key === key)) continue;
    const { lang, how } = langOf(key, phone);
    out.push({ key, name: /^name\W*$/i.test(String(s.name || '').trim()) ? '' : s.name || '', role: s.roleId === 'admin' ? 'Admin' : getRole(s.roleId)?.name || '', lang, how, ...(count.get(key) || { today: 0, no: 0, unclear: 0, week: 0 }) });
  }
  return out;
}
