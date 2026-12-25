/**
 * ============================================================================
 * «Сдали деньги?» — вопрос сотруднику, если бухгалтер не нашла его наличные (решение владельца 25.12)
 * ============================================================================
 * Сотрудник принял наличные (cashOnHand.js), а на следующий день к 16:00 бухгалтер их не внесла, хотя с кассой
 * уже работала, — бот пишет в рабочую группу с отметкой @: одно сообщение на человека, деньги — списком по номерам.
 * Не указано, кто принял, — вопрос автору отчёта: «кто взял?».
 *   • «1 given» — сдал: бот по-тайски спрашивает бухгалтера в финансовой группе (с @), внести или не получала;
 *   • «1 still with me» — ещё у меня: через 2 дня спросим снова; «1 not received» — не получал;
 *   • имя или @ — деньги у другого: дальше спрашиваем его; бухгалтер не получала — сотрудника спросим ещё раз;
 *   • внесла — вопрос закрыт сам, писать больше ничего не нужно.
 * Напоминания — на следующий день после 12:00, всего до 3 раз (и не больше 3 вопросов об одних деньгах); дальше деньги остаются в списке «Не сдано».
 * Мелочь (до 1 000 ฿) и деньги старше двух недель не спрашиваем — они только в списке.
 *
 * Клиентам модуль не пишет. Денег в «Финансах» не меняет: сдано — это только запись бухгалтера.
 * ============================================================================
 */
import * as db from './db.js';
import { DAY_MS, workingMinutes } from './util.js';
import { activeStaff } from './access.js';
import { currentRates } from './finance.js';
import { cashOnHand, heldInOffice, deskActiveSince, invalidateCash, dayIso, resolver } from './cashOnHand.js';
import { tagOf } from './analystAsk.js';
import { managerTag } from './analystWsRent.js';

export const CASH_PINGS = 3;
const ASK_HOUR = 16;
const PING_HOUR = 12;
const MIN_THB = 1000;
const MAX_AGE_DAYS = 14;
const MAX_ITEMS = 8;
const MAX_ASKS = 3;
// «Ещё у меня» — спросить снова через столько дней
const AGAIN_DAYS = 2;
// Сотрудник сказал «сдал» — бухгалтеру даём 2 рабочих часа внести самой
const ACC_WAIT_MIN = 120;

let Q = null;
const q = () => Q || (Q = {
  add: db.raw.prepare("INSERT INTO cash_asks (at, state, data) VALUES (?, 'asked', ?)"),
  drop: db.raw.prepare('DELETE FROM cash_asks WHERE id = ?'),
  save: db.raw.prepare('UPDATE cash_asks SET state = ?, data = ? WHERE id = ?'),
  open: db.raw.prepare("SELECT id, at, state, data FROM cash_asks WHERE state = 'asked' ORDER BY id"),
  all: db.raw.prepare('SELECT id, at, state, data FROM cash_asks ORDER BY id'),
  data: db.raw.prepare('SELECT data FROM cash_asks WHERE id = ?'),
  replies: db.raw.prepare(`SELECT id, ts, author, author_name, text FROM wa_messages
    WHERE quoted_id IN (SELECT value FROM json_each(?)) AND ts > ? AND instr(COALESCE(text, ''), '[portal ') = 0 ORDER BY ts`)
});

const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const iso = (ms) => new Date(ms).toISOString();
const low = (s) => String(s || '').trim().toLowerCase();
const clip = (s, n = 300) => String(s || '').slice(0, n);
const dm = (day) => (day ? `${day.slice(8, 10)}.${day.slice(5, 7)}` : '—');
const num = (n) => Math.round(n).toLocaleString('en-US');
const hourOf = (day, h, plus = 1) => Date.parse(`${day}T${String(h).padStart(2, '0')}:00:00+07:00`) + plus * DAY_MS;
const MARK = (id) => `[portal #cash${id}]`;

const WHAT = { booking: 'booking', issue: 'rent', return: 'return', changed: 'vehicle change', extension: 'extension', payment: 'payment' };
const carOf = (x) => [x.model, x.plate ? `#${String(x.plate).replace(/^#/, '')}` : ''].filter(Boolean).join(' ') || 'no vehicle in the report';
const curOf = (x) => (x.cur || []).map((c) => `${num(c.amount)} ${c.currency}`).join(' + ');
const sumOf = (x) => `${num(x.left)} THB${curOf(x) ? ` (${curOf(x)})` : ''}`;

/* ------------------------------------------------------------ Тексты */

/** Вопрос сотруднику — по-английски, без имён и телефонов клиентов */
export function askText(d, id) {
  const at = d.tag ? `@${d.tag.at} ` : '';
  const one = d.items.length === 1;
  const lines = d.items.map((x) => `${x.n}. ${x.what} · ${dm(x.day)} — ${x.sum}${x.refused ? ' (the accountant has not received it)' : ''}`);
  if (d.unknown) {
    return [`💵 ${at}Cash from ${one ? 'this report is' : 'these reports is'} not at the accountant yet, and the report does not say who took it:`, ...lines,
      `Who has it? Tag the person with @ or write the name${one ? '' : ' after the number'} — or «${one ? '' : '1 '}given to the accountant».`, MARK(id)].join('\n');
  }
  return [`💵 ${at}${d.byOther ? `Cash taken by ${d.name}` : 'Cash you took'} is not at the accountant yet:`, ...lines,
    `Did you give it to the accountant? Reply ${one ? '«given» or «still with me»' : '«1 given», «2 still with me» — or «all given»'}. If someone else has it, tag them with @.`, MARK(id)].join('\n');
}
export function pingText(d, id, n) {
  const left = d.items.filter((x) => !x.a && !x.holder && !x.gone);
  return `🔔 ${d.tag ? `@${d.tag.at} ` : ''}Reminder ${n}/${d.again ? 1 : CASH_PINGS}: where is the cash — ${left.map((x) => `${x.n}. ${x.what}, ${x.sum}`).join('; ')}? Please reply to the message above.\n${MARK(id)}`;
}
/** Бухгалтеру — по-тайски: сотрудник говорит «сдал», а записи нет */
export function accText(d, id) {
  const at = d.tag ? `@${d.tag.at} ` : '';
  return [`💵 ${at}เงินสดเหล่านี้ยังไม่มีในพอร์ทัลค่ะ:`,
    ...d.items.map((x) => `${x.n}. ${x.what} · ${dm(x.day)} — ${x.sum}${x.from ? ` · ${x.from} แจ้งว่าส่งให้แล้ว` : ' · รับที่ออฟฟิศ'}`),
    'ได้รับแล้วหรือยังคะ? ถ้าได้รับแล้ว ช่วยบันทึกในพอร์ทัลด้วยนะคะ («＋ การดำเนินการ» → «รายรับ» → เลือกรถคันนี้)',
    `ถ้ายังไม่ได้รับ ตอบกลับข้อความนี้ว่า «${d.items.length > 1 ? '1 ' : ''}ยังไม่ได้รับ» ค่ะ`, MARK(id)].join('\n');
}
const accPing = (d, id, n) => `🔔 ${d.tag ? `@${d.tag.at} ` : ''}เตือนครั้งที่ ${n}/${CASH_PINGS}: ยังไม่พบเงินในพอร์ทัล — ${d.items.filter((x) => !x.gone && x.a !== 'no').map((x) => `${x.n}. ${x.what}, ${x.sum}`).join('; ')} ค่ะ ช่วยบันทึก หรือตอบ «ยังไม่ได้รับ»\n${MARK(id)}`;

/* ------------------------------------------------------------ Разбор ответа */

// \b не видит кириллицу — границы русских слов ставим сами
const ru = (list) => `(?<![а-яё])(?:${list})(?![а-яё])`;
const NOT_TAKEN = new RegExp(`\\b(?:not|never|didn'?t|did not|haven'?t)\\b[^\\n]{0,20}\\b(?:receiv\\w*|taken?|took|collect\\w*|pa(?:y|id))\\b|\\bno (?:money|cash)\\b|${ru('не (?:получал|брал|принимал|платил|заплатил)[аи]?')}|ไม่ได้รับ`, 'i');
const NOT_GIVEN = new RegExp(`\\b(?:not|didn'?t|did not|haven'?t|have not)\\b[^\\n]{0,12}\\b(?:giv\\w*|hand\\w*|pass\\w*|deliver\\w*)\\b|\\bnot yet\\b|^\\s*(?:no|nope)\\b|${ru('не (?:сдал|отдал|передал|вн[её]с)[аи]?|нет|ещ[её] нет')}|ยังไม่`, 'i');
const WITH_ME = new RegExp(`\\bstill\\b|\\b(?:with|on) me\\b|\\bi have\\b(?! (?:already |just )?(?:giv|hand|pass|put|left|paid|deliver))|\\bi'?ll\\b|\\bwill (?:give|bring|hand|pass)\\b|\\btomorrow\\b|\\blater\\b|${ru('у меня|завтра|отдам|сдам|привезу')}|ยังอยู่|พรุ่งนี้`, 'i');
const GAVE = new RegExp(`\\b(?:gave|given|give|handed|hand ?over|handover|passed|delivered|dropped|paid|put|left)\\b|${ru('(?:сдал|отдал|передал|вн[её]с|внес)[аи]?')}|ให้แล้ว|ส่งแล้ว`, 'i');
const TO_DESK = new RegExp(`\\b(?:accountant|accounting|office|safe)\\b|${ru('бухгалтер[а-я]*|касс[а-я]*|сейф[а-я]*|офис[а-я]*')}|บัญชี`, 'i');
const YES = new RegExp(`\\b(?:done|yes|yep|already|ok)\\b|${ru('да|уже')}|แล้ว`, 'i');
const ME = new RegExp(`\\b(?:me|mine|i (?:took|have|got|received))\\b|${ru('я|у меня|мне')}|ผม|ฉัน`, 'i');
const ALL = new RegExp(`\\b(?:all|both|everything)\\b|${ru('вс[её]|оба|обе')}|ทั้งหมด`, 'i');

/** Кто назван в ответе: имя или @номер сотрудника из «Доступов» (роль — чтобы узнать бухгалтера и владельца) */
export function personIn(text, staff) {
  const nums = [...String(text).matchAll(/@\s?\+?(\d{8,15})/g)].map((m) => m[1]);
  for (const n of nums) { const s = staff.find((x) => (x.phones || []).includes(n)); if (s) return s; }
  const words = low(text).replace(/[^\p{L}\p{N}\s@]/gu, ' ').split(/[\s@]+/).filter(Boolean);
  const list = staff.filter((s) => /\p{L}/u.test(s.name || ''));
  const hit = (s) => { const w = low(s.name).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((x) => x.length > 2); return w.length && w.every((x) => words.includes(x)) ? 2 : words.includes(w[0]) ? 1 : 0; };
  return list.map((s) => ({ s, k: hit(s) })).filter((x) => x.k).sort((a, b) => b.k - a.k)[0]?.s || null;
}

/** Одна часть ответа → { a } | { holder } | { holder, a } | null. a — 'given' | 'with_me' | 'not_received' */
function readPart(text, { unknown, author, holder, staff }) {
  const t = String(text || '').trim();
  if (!t) return null;
  const kept = NOT_GIVEN.test(t) || (WITH_ME.test(t) && !/\balready\b/i.test(t));
  const p = personIn(t, staff);
  if (p?.roleId === 'finance') return NOT_TAKEN.test(t) ? null : { a: kept ? 'with_me' : 'given' };
  if (p && low(p.name) !== low(holder)) return { holder: p.name, ...(TO_DESK.test(t) && GAVE.test(t) && !kept ? { a: 'given' } : {}) };
  if (NOT_TAKEN.test(t)) return { a: 'not_received' };
  const a = kept ? 'with_me' : GAVE.test(t) || TO_DESK.test(t) || YES.test(t) ? 'given' : null;
  // «Кто взял?» — «я»: деньги у того, кто ответил
  if (unknown && author && a !== 'given' && (ME.test(t) || WITH_ME.test(t))) return { holder: author, a: 'with_me' };
  // «Кто взял?» — «да», «ok»: ответа нет
  if (unknown && !(a === 'given' && (GAVE.test(t) || TO_DESK.test(t)))) return null;
  return a ? { a } : null;
}

/**
 * Ответ сотрудника → Map(номер → { a?, holder? }). «1 given, 2 still with me», «all given», без номера — ко всем ждущим
 * (если их несколько и слово одно — тоже ко всем: спрашивали одно и то же).
 */
export function readAnswer(text, d, author, staff = activeStaff()) {
  const open = d.items.filter((x) => !x.gone && !x.a && !x.holder);
  const out = new Map();
  const ctx = { unknown: d.unknown, author, holder: d.name, staff };
  const src = String(text || '').replace(/@\s?\+?\d{8,15}/g, (m) => ` ${m.replace(/\s/g, '')} `);
  const max = Math.max(0, ...d.items.map((x) => x.n));
  // Номер пункта — отдельная цифра в начале части: «1 given», «2. with me», «1 and 2 given»
  const re = /(?:^|[\n,;.]|\band\b|\s)\s*#?((?:\d{1,2}\s*(?:,|and|и|\+|&)\s*)*\d{1,2})\s*[.):\-–—]?\s+(?=[^\d\s])/gi;
  const marks = ALL.test(src) ? [] : [...src.matchAll(re)].map((m) => ({ at: m.index + m[0].length, from: m.index, ns: m[1].match(/\d+/g).map(Number) }))
    .filter((m) => m.ns.every((n) => n >= 1 && n <= max));
  if (marks.length) {
    marks.forEach((m, i) => {
      const r = readPart(src.slice(m.at, marks[i + 1]?.from ?? src.length), ctx);
      if (r) for (const n of m.ns) out.set(n, r);
    });
    return out;
  }
  const r = readPart(src, ctx);
  if (r) for (const x of open) out.set(x.n, r);
  return out;
}

/** Ответ бухгалтера → Map(номер → 'yes' | 'no') */
export function readAcc(text, d) {
  const t = String(text || '');
  const no = new RegExp(`ยังไม่|ไม่ได้|ไม่มี|\\bno\\b|\\bnot\\b|didn'?t|${ru('не|нет')}`, 'i');
  const yes = new RegExp(`แล้ว|ได้รับ|ค่ะ|ครับ|\\b(?:yes|ok|received|done)\\b|${ru('да|получил[аи]?')}|👍`, 'i');
  const max = Math.max(0, ...d.items.map((x) => x.n));
  const out = new Map();
  const marks = [...t.matchAll(/(?:^|[\n,;\s])(\d{1,2})\s*[.):\-–—]?\s*(?=[^\d\s])/g)].filter((m) => Number(m[1]) >= 1 && Number(m[1]) <= max);
  const put = (n, part) => { const v = no.test(part) ? 'no' : yes.test(part) ? 'yes' : null; if (v) out.set(n, v); };
  if (marks.length) marks.forEach((m, i) => put(Number(m[1]), t.slice(m.index + m[0].length, marks[i + 1]?.index ?? t.length)));
  else for (const x of d.items) if (!x.gone) put(x.n, t);
  return out;
}

/* ------------------------------------------------------------ Кого и о чём спросить */

const itemOf = (x, i, extra = {}) => ({ id: String(x.id), n: i + 1, what: `${carOf(x)}, ${WHAT[x.kind] || 'payment'}`, sum: sumOf(x), left: x.left, day: x.day, ...extra });
/** Телефон → отметка @ (только действующий сотрудник) */
const tagPhone = (phone) => (phone ? tagOf(phone) : null);

/** Сколько раз и когда последний раз спрашивали: Map(«имя|получение» → { n, at }); бухгалтера — «fin|…» */
function askedBefore() {
  const map = new Map();
  for (const r of q().all.all()) {
    const d = parse(r.data);
    for (const x of d.items || []) {
      const key = `${d.fin ? 'fin' : low(d.name)}|${x.id}`;
      map.set(key, { n: (map.get(key)?.n || 0) + 1, at: Date.parse(d.sentAt || r.at) });
    }
  }
  return map;
}

/** Пора спросить (или спросить снова)? was — прошлый вопрос этому же человеку об этих же деньгах */
function dueFor(x, was, now) {
  const said = x.said || {};
  if (said.state === 'not_received' || (was?.n || 0) >= MAX_ASKS) return false;
  if (said.state === 'with_me') return now >= hourOf(dayIso(Math.max(Date.parse(said.at), was?.at || 0)), PING_HOUR, AGAIN_DAYS);
  // «Сдал», а бухгалтер не получала — ещё один вопрос
  if (said.state === 'given') return said.acc === 'no' && (!was || was.at < Date.parse(said.accAskedAt));
  return !was;
}

/** Новые вопросы сотрудникам: [{ name, unknown, byOther, tag, items }], самые старые деньги — первыми */
export function newAsks(now = Date.now(), rates = currentRates().rates) {
  const hand = cashOnHand(rates);
  if (!hand) return [];
  const asked = askedBefore();
  const groups = new Map();
  for (const x of hand.items) {
    if (heldInOffice(x) || x.left < MIN_THB) continue;
    const at = Date.parse(x.at);
    if (now < hourOf(x.day, ASK_HOUR) || now - at > MAX_AGE_DAYS * DAY_MS) continue;
    // Бухгалтер после отчёта с кассой ещё не работала (выходной) — ждём её
    if (!deskActiveSince(rates, at)) continue;
    const unknown = x.who.type === 'unknown';
    const name = unknown ? x.author || '' : x.name;
    if (!dueFor(x, asked.get(`${low(name)}|${x.id}`), now)) continue;
    const key = `${unknown}|${low(name)}`;
    const g = groups.get(key) || groups.set(key, { name, unknown, phone: unknown ? x.authorWho?.phone : x.who.phone, list: [] }).get(key);
    g.list.push(x);
  }
  return [...groups.values()].map((g) => {
    const own = tagPhone(g.phone);
    return { again: g.list.some((x) => asked.has(`${low(g.name)}|${x.id}`)), name: g.name, unknown: g.unknown, byOther: !own && !g.unknown, tag: own || managerTag(), items: g.list.slice(0, MAX_ITEMS).map((x, i) => itemOf(x, i, x.said?.acc === 'no' ? { refused: true } : {})) };
  });
}

/** Вопрос бухгалтеру: сотрудник сказал «сдал» (или деньги приняли в офисе), а записи нет */
export function newAccAsk(now = Date.now(), rates = currentRates().rates) {
  const hand = cashOnHand(rates);
  if (!hand) return null;
  const asked = askedBefore();
  const list = hand.items.filter((x) => {
    if (x.left < MIN_THB || asked.has(`fin|${x.id}`) || now - Date.parse(x.at) > MAX_AGE_DAYS * DAY_MS) return false;
    if (x.said?.state === 'given') return workingMinutes(Date.parse(x.said.at), now) >= ACC_WAIT_MIN;
    return heldInOffice(x) && now >= hourOf(x.day, ASK_HOUR) && deskActiveSince(rates, Date.parse(x.at));
  });
  return list.length ? { fin: true, name: '', items: list.slice(0, MAX_ITEMS).map((x, i) => itemOf(x, i, { from: x.said?.state === 'given' ? x.said.by || x.name : null })) } : null;
}

/* ------------------------------------------------------------ Обход */

/** Ответы сотрудников на вопрос row; true — что-то поняли или надо сохранить */
async function takeReplies(row, d, io) {
  const replies = q().replies.all(JSON.stringify(d.sentIds || []), d.seenTs || d.sentAt);
  if (!replies.length) return false;
  const staff = activeStaff();
  const who = resolver();
  for (const r of replies) {
    d.seenTs = r.ts;
    const author = who.fromPhone(r.author).name;
    const got = readAnswer(r.text, d, author, staff);
    d.replies = [...(d.replies || []), { at: r.ts, by: author, text: clip(r.text) }].slice(-10);
    for (const [n, v] of got) {
      const x = d.items.find((i) => i.n === n);
      if (!x) continue;
      if (v.holder) x.holder = v.holder;
      x.a = v.a || null;
      x.aAt = r.ts;
      x.by = author;
    }
    if (!got.size && !d.hinted && String(r.text || '').trim()) {
      d.hinted = true;
      const n = d.items.length > 1 ? '1 ' : '';
      if (io.work) {
        const id = await io.post(`🤔 Sorry, I didn't get it. Please write «${n}given», «${n}still with me» or tag who has the cash with @.\n${MARK(row.id)}`, { id: r.id, text: clip(r.text) }, null);
        if (id) d.sentIds = [...d.sentIds, String(id)];
      }
    }
    console.log(`Cash question #${row.id}: reply — understood ${got.size} of ${d.items.length}`);
  }
  invalidateCash();
  return true;
}

/**
 * Обход: ответы, закрытие внесённого, вопросы и напоминания.
 * work, fin — группы: { post(text, quoted, tag) → id | null, work — рабочее время, free — перерыв группы прошёл }.
 * Возвращает { work, fin } — сколько сообщений ушло в каждую группу (не больше одного за обход)
 */
export async function followCash({ work, fin = null, accTag = () => null }, now = Date.now()) {
  const sent = { work: 0, fin: 0 };
  const { rates } = currentRates();
  if (!cashOnHand(rates)) return sent;
  const rows = q().open.all().map((r) => ({ ...r, d: parse(r.data) }));
  for (const row of rows) if (!row.d.fin && work) await takeReplies(row, row.d, work).catch((err) => console.error('Cash question: reply failed:', err.message));
  // Ответили — сразу в базу: от ответа зависит, что ещё не сдано и у кого
  for (const row of rows) if (!row.d.fin) q().save.run('asked', JSON.stringify(row.d), row.id);
  invalidateCash();
  const left = new Map(cashOnHand(rates).items.map((x) => [String(x.id), x]));
  for (const row of rows) {
    // Бухгалтер могла ответить, пока отправляли (cashFinReply пишет сразу в базу), — берём свежее
    let d = parse(q().data.get(row.id)?.data);
    // Бухгалтер внесла — вопрос закрыт сам
    for (const x of d.items) if (!left.has(x.id)) x.gone = true;
    const wait = d.items.filter((x) => !x.gone && (d.fin ? x.a !== 'no' : !x.a && !x.holder));
    if (!wait.length) { q().save.run(d.items.every((x) => x.gone) ? 'gone' : 'answered', JSON.stringify(d), row.id); continue; }
    const io = d.fin ? fin : work;
    const side = d.fin ? 'fin' : 'work';
    if (io?.work && io.free && !sent[side] && now >= hourOf(dayIso(Date.parse(d.pingAt || d.sentAt)), PING_HOUR)) {
      const n = (d.pings || 0) + 1;
      // Спрашиваем об этих деньгах не первый раз — напоминаем один раз
      if (n > (d.again ? 1 : CASH_PINGS)) { q().save.run('expired', JSON.stringify(d), row.id); console.log(`Cash question #${row.id}: no answer after ${n - 1} reminders`); continue; }
      const id = await io.post(d.fin ? accPing(d, row.id, n) : pingText(d, row.id, n), { id: d.sentIds[0], fromMe: true, text: '' }, d.tag);
      if (id) {
        if (d.fin) d = parse(q().data.get(row.id)?.data);
        Object.assign(d, { pings: n, pingAt: iso(now), sentIds: [...d.sentIds, String(id)] });
        sent[side] += 1;
      }
    }
    q().save.run('asked', JSON.stringify(d), row.id);
  }
  const ask = async (io, d, text, side) => {
    const id = Number(q().add.run(iso(now), JSON.stringify(d)).lastInsertRowid);
    const waId = await io.post(text(d, id), null, d.tag);
    if (!waId) { q().drop.run(id); return; }
    q().save.run('asked', JSON.stringify({ ...d, sentAt: iso(now), sentIds: [String(waId)] }), id);
    sent[side] += 1;
    invalidateCash();
    console.log(`Cash question #${id}: ${d.fin ? 'accountant' : d.unknown ? 'who took it' : 'holder'}, ${d.items.length} item(s)`);
  };
  if (work?.work && work.free && !sent.work) { const [d] = newAsks(now, rates); if (d) await ask(work, d, askText, 'work'); }
  if (fin?.work && fin.free && !sent.fin) { const d = newAccAsk(now, rates); if (d) await ask(fin, { ...d, tag: accTag() }, accText, 'fin'); }
  return sent;
}

/** Ответ бухгалтера в финансовой группе. true — это был ответ на вопрос о наличных */
export async function cashFinReply(quotedId, text, post, now = Date.now()) {
  for (const row of q().open.all()) {
    const d = parse(row.data);
    if (!d.fin || !(d.sentIds || []).includes(String(quotedId))) continue;
    const got = readAcc(text, d);
    for (const [n, v] of got) { const x = d.items.find((i) => i.n === n); if (x) { x.a = v; x.aAt = iso(now); } }
    d.replies = [...(d.replies || []), { at: iso(now), text: clip(text) }].slice(-10);
    q().save.run(d.items.every((x) => x.gone || x.a === 'no') ? 'answered' : 'asked', JSON.stringify(d), row.id);
    invalidateCash();
    if ([...got.values()].includes('no')) await post('👌 รับทราบค่ะ จะสอบถามพนักงานอีกครั้ง');
    else if (got.size) await post('👌 ขอบคุณค่ะ บันทึกในพอร์ทัลแล้วระบบจะปิดเรื่องให้เอง');
    return true;
  }
  return false;
}
