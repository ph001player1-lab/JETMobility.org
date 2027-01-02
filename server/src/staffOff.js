/**
 * 🏖 Кто сегодня выходной (решение владельца 02.01.2027, авиационная система).
 * Графика в портале нет, зато о выходных пишут словами: «Nic off today», «all the drivers and mechanic off today», «Im off tomorrow»,
 * «у механика сегодня выходной», «นิค หยุดวันนี้ค่ะ». Диспетчер этого не читал и слал вопросы тем, кто отдыхает: несрочное висело
 * и закрывало собой срочное. Слова разбирает код: опечатки, русский, английский, тайский.
 *
 * Верим только своим: рабочий телефон, рабочая группа, личные ответы сотрудников. Сотрудник после этого написал сам — он на связи.
 * Отметка диспетчера «на смене» / «не работает» сильнее слов.
 */
import * as db from './db.js';
import { bangkokDay, digits, DAY_MS } from './util.js';
import { activeStaff } from './access.js';
import { personKey } from './apPeople.js';
import { isDayOff } from './daysOff.js';
import { nearest, typos, unmix } from './journal/words.js';

/* ------------------------------------------------------------ Слова */

const TODAY = new Set(['today', 'tonight', 'сегодня', 'сёдня', 'วันนี้']);
const TOMORROW = new Set(['tomorrow', 'завтра', 'พรุ่งนี้']);
const PAST = new Set(['yesterday', 'вчера', 'เมื่อวาน']);
const dayOf = (w) => (TODAY.has(w) ? 0 : TOMORROW.has(w) || (w.length >= 5 && /^[a-z]+$/.test(w) && nearest(w, ['tomorrow'], 2)) ? 1 : PAST.has(w) ? -1
  : w.length >= 4 && nearest(w, ['today', 'сегодня'], 1) ? 0 : w.length >= 5 && nearest(w, ['завтра'], 1) ? 1 : null);

/** Несколько слов, которые значат «не работает», — одним словом off */
const OFF_PHRASES = [
  /(?<!\p{L})(?:is\s+|are\s+|am\s+|does\s+|do\s+)?(?:not|(?<=[a-z])n['’]?t)\s+(?:working|work|at\s+work|in\s+(?:the\s+)?office)(?!\p{L})/giu,
  /(?<!\p{L})(?:is|are|does|do)n['’]?t\s+(?:working|work|at\s+work|in\s+(?:the\s+)?office)(?!\p{L})/giu,
  /(?<!\p{L})(?:on\s+)?(?:a\s+)?(?:day\s*off|off\s*day|sick\s+leave|(?<=on\s)(?:holiday|vacation|leave)|sick)(?!\p{L})/giu,
  /(?<!\p{L})(?:выходн(?:ой|ая|ые|ого)|не\s+(?:работа(?:ем|ет|ют|ю)|выйд(?:ет|ут|у)|вышл?[аи]?|на\s+работе)|отдыха(?:ем|ет|ют|ю)|боле(?:ет|ют|ю)|заболел[аи]?|на\s+больничном|в\s+отпуске|взяли?\s+отгул|отгул)(?!\p{L})/giu,
  /(?:วันหยุด|หยุดงาน|หยุดพัก|หยุด|ลาป่วย|ลาพัก|ลากิจ|ลางาน|ไม่มาทำงาน|ไม่ได้ทำงาน)/gu
];
// «drop it off», «turn off», «10% off», «off-road» — не выходной
const PHRASAL = new Set(['drop', 'dropped', 'drops', 'dropping', 'turn', 'turned', 'turning', 'switch', 'switched', 'take', 'took', 'taken', 'taking', 'get', 'got', 'getting', 'pay', 'paid', 'cut', 'log', 'hold', 'put',
  'come', 'comes', 'came', 'went', 'go', 'goes', 'fell', 'fall', 'show', 'start', 'broke', 'percent', 'thb', 'baht', 'bath', 'usd', 'rub', 'discount', 'extra']);
const AFTER_OFF = new Set(['road', 'roading', 'the', 'my', 'your', 'season', 'price', 'from']);
// Между именем и «off» бывает: «Nic is off», «drivers and mechanic are all off»
const SKIP = new Set(['is', 'are', 'am', 's', 'all', 'the', 'has', 'have', 'had', 'a', 'an', 'on', 'also', 'now', 'our', 'of', 'm', 're', 've', 'd', 'both', 'taking', 'его', 'наш', 'наши', 'все', 'сейчас', 'тоже', 'у', 'так', 'ก็', 'khun', 'คุณ', 'พี่', 'น้อง', 'be', 'will', 'll', 'having', 'been', 'gonna', 'going', 'to']);
const AND = new Set(['and', 'и', 'а', 'плюс', 'และ', 'กับ']);
const WAS = new Set(['was', 'were', 'был', 'была', 'были']);
const SOME = new Set(['one', '1', 'some', 'another', 'other', 'один', 'одна', 'одного', 'одной']);

const COURIER = ['courier', 'delivery'];
const ROLE_WORDS = [
  [/^(?:drivers?|couriers?|drivres?|dirvers?|водител\p{L}*|курьер\p{L}*|คนขับ(?:รถ)?|คนส่งรถ)$/u, COURIER],
  [/^(?:mechanics?|mechanik|mehanic|mecanic|machanic|механик\p{L}*|ช่าง)$/u, ['service']],
  [/^(?:accountants?|account|accounting|бухгалтер\p{L}*|บัญชี)$/u, ['finance']],
  [/^(?:managers?|менеджер\p{L}*|ผู้จัดการ)$/u, ['manager']],
  [/^(?:staff|staffs|everyone|everybody|team|we|сотрудник\p{L}*|персонал|мы|нас|พนักงาน|ทุกคน|เรา)$/u, ['*']]
];
const ME = new Set(['i', 'im', 'om', 'me', 'my', 'я', 'меня', 'мой', 'ผม', 'ฉัน', 'หนู']);
// Имена по-тайски: латиницей их в «Доступах» и пишут
const THAI_NAMES = { 'แจ็คกี้': 'jackie', 'แจ็ค': 'jack', 'นิค': 'nic', 'ปอนด์': 'pond', 'บั๊ม': 'bum' };
const THAI = [...Object.keys(THAI_NAMES), 'คนขับรถ', 'คนขับ', 'ช่าง', 'บัญชี', 'พนักงาน', 'ทุกคน', 'เรา', 'ผม', 'ฉัน', 'หนู', 'วันนี้', 'พรุ่งนี้', 'เมื่อวาน', 'และ', 'ไม่มี', 'ผู้จัดการ'].sort((a, b) => b.length - a.length);
const THAI_RE = new RegExp(`(${THAI.join('|')})`, 'gu');

const RU = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'i', ь: '', э: 'e', ю: 'u', я: 'a' };
/** Имя на слух: «Jon» = «John», русская и английская запись одного имени */
const sound = (w) => String(w).toLowerCase().replace(/дж/g, 'j').replace(/[а-яё]/g, (c) => RU[c] ?? c).replace(/ck/g, 'k').replace(/c(?!h)/g, 'k').replace(/ie$|ey$|y$/g, 'i').replace(/y/g, 'i').replace(/(.)\1+/g, '$1');
const namesOf = (name) => String(name || '').split(/[^\p{L}\p{M}]+/u).filter((w) => w.length >= 3 && !/^(?:jet|mobility|name|test|man|the|new)$/i.test(w)).map(sound).filter((w) => w.length >= 3);
function isNamed(word, names) {
  const w = sound(THAI_NAMES[word] || word), ru = /[а-яё]/.test(word);
  return names.some((n) => w === n || (ru && w.length > n.length && w.length - n.length <= 2 && w.startsWith(n)) || (Math.min(w.length, n.length) >= 4 && w[0] === n[0] && typos(w, n) <= 1));
}

/* ------------------------------------------------------------ Разбор фразы */

/**
 * Кто и в какой день не работает: [{ day: 0 | 1, roles, names, me }]. day — от дня сообщения.
 * names — слова-кандидаты в имена; чьи они, решает peopleOff по списку сотрудников
 */
export function offSaid(text) {
  const raw = unmix(String(text || '')).slice(0, 600).toLowerCase().replace(/[’`]/g, "'");
  if (!raw.trim()) return [];
  const clauses = raw.split(/(?<=[.!?…;\n])|\n/u).map((c) => {
    let s = ` ${c} `;
    for (const re of OFF_PHRASES) s = s.replace(re, ' off ');
    return { ask: /[?？]/.test(c), words: s.replace(THAI_RE, ' $1 ').replace(/(\d)[.,](?=\d)/g, '$1').replace(/off[\s-]+road/g, ' ').match(/[\p{L}\p{M}]+|\d+|%/gu) || [] };
  });
  // День назвали в соседней фразе: «pls update it for tomorrow. Im off»
  const around = clauses.flatMap((c) => c.words.map(dayOf)).filter((d) => d !== null);
  const out = [];
  for (const { ask, words } of clauses) {
    if (ask) continue;
    const days = words.map(dayOf);
    const near = (i) => { let best = null; days.forEach((d, k) => { if (d !== null && (best === null || Math.abs(k - i) < Math.abs(best - i))) best = k; }); return best === null ? null : days[best]; };
    words.forEach((w, i) => {
      if (w !== 'off') return;
      const before = words.slice(Math.max(0, i - 4), i);
      if (before.some((x) => PHRASAL.has(x)) || before.at(-1) === '%' || /^\d+$/.test(before.at(-1) || '') || AFTER_OFF.has(words[i + 1])) return;
      const hit = { day: null, roles: new Set(), names: [], me: false };
      let was = false, some = false;
      const add = (x) => {
        const role = ROLE_WORDS.find(([re]) => re.test(x));
        if (role) role[1].forEach((r) => hit.roles.add(r)); else if (ME.has(x)) hit.me = true; else if (/^[\p{L}\p{M}]{3,}$/u.test(x)) hit.names.push(x); else return false;
        return true;
      };
      // Имена и роли прямо перед «off»: «all the drivers and mechanic [are] off». Дальше первого — только через «и»
      let open = true;
      for (let k = i - 1; k >= 0; k -= 1) {
        const x = words[k];
        if (SOME.has(x)) { some = true; break; }
        if (AND.has(x)) { open = true; continue; }
        if (WAS.has(x) && !hit.roles.size && !hit.names.length) { was = true; continue; }
        if (dayOf(x) !== null || SKIP.has(x)) continue;
        if (!open || !add(x)) break;
        open = false;
      }
      // «сегодня выходной у механика»
      if (!hit.roles.size && !hit.names.length && !hit.me) for (let k = i + 1; k < Math.min(words.length, i + 5); k += 1) { if (words[k] === 'у') { if (words[k + 1]) add(words[k + 1]); break; } }
      if (some || (!hit.roles.size && !hit.names.length && !hit.me)) return;
      const own = near(i);
      hit.day = own ?? (was ? -1 : around.at(-1) ?? 0);
      if (hit.day === 0 || hit.day === 1) out.push({ ...hit, roles: [...hit.roles] });
      // «Jay off today and tomorrow»
      const next = words.slice(i + 1, i + 4);
      if (hit.day === 0 && next.some((x) => AND.has(x)) && next.some((x) => dayOf(x) === 1)) out.push({ ...hit, day: 1, roles: [...hit.roles] });
    });
    // «We dont have drivers today», «водителей сегодня нет», «วันนี้ไม่มีคนขับ»
    words.forEach((w, i) => {
      const role = ROLE_WORDS.slice(0, 2).find(([re]) => re.test(w));
      if (!role || /^(?:licen[sc]\p{L}*|s|seat|age)$/u.test(words[i + 1] || '')) return;
      const none = words.slice(Math.max(0, i - 4), i).some((x, k, a) => x === 'no' || x === 'without' || x === 'нет' || x === 'без' || x === 'ไม่มี' || (/^(?:have|t)$/.test(x) && /^(?:not|dont|don|t|doesn|doesnt|havent|haven)$/.test(a[k - 1] || ''))) || words.slice(i + 1, i + 3).includes('нет');
      const d = near(i);
      if (none && (d === 0 || d === 1)) out.push({ day: d, roles: role[1], names: [], me: false });
    });
  }
  return out;
}

/* ------------------------------------------------------------ Кто именно */

let Q = null;
const q = () => Q || (Q = {
  phone: db.raw.prepare("SELECT at, chat, who, text FROM wp_messages WHERE at >= ? AND text IS NOT NULL AND text != '' ORDER BY at"),
  bot: db.raw.prepare("SELECT at, chat_key AS chat, text FROM bot_messages WHERE who = 'client' AND at >= ? AND text IS NOT NULL AND text != '' ORDER BY at"),
  group: db.raw.prepare("SELECT ts AS at, author, text FROM wa_messages WHERE ts >= ? ORDER BY ts"),
  mark: db.raw.prepare(`SELECT COALESCE((SELECT MAX(n) FROM wp_messages), 0) || '.' || COALESCE((SELECT MAX(id) FROM bot_messages), 0) || '.' || COALESCE((SELECT MAX(rowid) FROM wa_messages), 0) AS k`)
});
const LONG = 400;
/** Есть ли в сообщении вообще слова о выходном: остальное не разбираем */
const HINT = /off|sick|holiday|vacation|leave|work|office|drive?r|courier|mechani|выходн|работ|отдых|боле|отгул|больнич|отпуск|водител|курьер|механик|หยุด|ลา|ไม่/iu;
/** Отметки диспетчера на сегодня: ставит pultFacts.js (setShift) */
function marks(day) { try { const s = JSON.parse(db.getSetting('pult_shifts') || '{}') || {}; return s.day === day ? s.on || {} : {}; } catch { return {}; } }

let memo = { k: '', map: new Map() };
/** Кто сегодня не работает: Map ключ человека → { id, at, text }. now — тестам */
export function peopleOff(now = Date.now()) {
  const today = bangkokDay(now), shift = marks(today);
  const k = `${today}|${q().mark.get().k}|${JSON.stringify(shift)}|${Math.floor(now / 60000)}`;
  if (memo.k === k) return memo.map;
  const since = new Date(Date.parse(`${today}T00:00:00+07:00`) - DAY_MS).toISOString();
  const people = activeStaff().filter((s) => !['investor', 'agent', 'partner', 'guest'].includes(s.roleId)).map((s) => ({ id: s.id, roleId: s.roleId, names: namesOf(s.name), keys: (s.phones || []).map((p) => personKey(digits(p))).filter(Boolean) }));
  const byKey = new Map(people.flatMap((p) => p.keys.map((x) => [x, p])));
  const own = people.find((p) => p.keys.some((x) => ownPhone().includes(x))) || null;
  const said = [], seen = new Map(), until = new Date(now).toISOString();
  // from — кто написал (сотрудник), me — про кого «я»: с рабочего телефона пишет тот, кто его держит
  const hear = (m, from, me = from) => {
    if (m.at > until) return;
    if (from) seen.set(from, m.at);
    if (m.text && m.text.length <= LONG && HINT.test(m.text)) for (const s of offSaid(m.text)) said.push({ ...s, at: m.at, text: m.text, me: s.me ? me : null });
  };
  const staffOf = (v) => byKey.get(personKey(digits(v)));
  for (const m of q().phone.all(since)) { if (m.who === 'we') hear(m, null, own); else { const p = staffOf(m.chat); if (p) hear(m, p); } }
  for (const m of q().bot.all(since)) { const p = staffOf(m.chat); if (p) hear(m, p); }
  for (const m of q().group.all(since)) { const p = staffOf(String(m.author || '').split(/[:@]/)[0]); if (p) hear(m, p); }
  const off = new Map();
  const keysOf = (p) => [`id:${p.id}`, ...p.keys];
  const put = (p, x) => keysOf(p).forEach((k2) => off.set(k2, { id: p.id, ...x }));
  for (const s of said) {
    if (bangkokDay(Date.parse(s.at) + s.day * DAY_MS) !== today) continue;
    for (const p of people) {
      const named = s.names.some((w) => isNamed(w, p.names));
      const role = s.roles.includes(p.roleId) || (s.roles.includes('*') && !['admin', 'owner'].includes(p.roleId));
      if (!named && !role && s.me !== p) continue;
      // После этих слов человек сегодня написал сам — он на связи
      const later = seen.get(p);
      if (later && later > s.at && bangkokDay(Date.parse(later)) === today) continue;
      put(p, { at: s.at, text: s.text.slice(0, 160) });
    }
  }
  for (const p of people) {
    if (shift[p.id] === true) keysOf(p).forEach((x) => off.delete(x));
    else if (shift[p.id] === false) put(p, { at: null, text: '' });
  }
  memo = { k, map: off };
  return off;
}
/** Номера рабочего телефона: «Im off» с него — про того, кто его держит */
const ownPhone = () => { try { const me = JSON.parse(db.getSetting('work_phone') || '{}')?.me; return [me?.id, me?.phone].filter(Boolean).map((v) => personKey(digits(String(v).split(/[:@]/)[0]))).filter(Boolean); } catch { return []; } };
/** key — ключ человека (personKey) или id из «Доступов» */
export const isOff = (key, now = Date.now()) => { const off = peopleOff(now); return off.has(typeof key === 'number' ? `id:${key}` : key); };

const MORNING_H = 9;
/** Утро ближайшего рабочего дня, мс: туда переносим несрочное */
export function nextMorning(now = Date.now()) {
  let t = Date.parse(`${bangkokDay(now)}T00:00:00+07:00`) + DAY_MS;
  for (let n = 0; n < 14 && isDayOff(bangkokDay(t)); n += 1) t += DAY_MS;
  return t + MORNING_H * 3600000;
}
