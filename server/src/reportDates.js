/**
 * ============================================================================
 * 📅 Возврат раньше выдачи: какие даты возможны и что об этом знает клиент (решение владельца 26.12)
 * ============================================================================
 * «From 31.01, To 13.01, 14 days» — так аренды не бывает: такие даты портал не предлагает и не записывает. Ошибка
 * может быть в любой из дат: 31.01–13.02 и 31.12–13.01 — обе на 14 дней, и число дней их не различает. Поэтому:
 *  1. possibleSpans — все сроки, которые могли иметь в виду (ошибка в месяце «по», ошибка в месяце «с», даты
 *     поменяли местами), кроме уже прошедших и не сходящихся с числом дней;
 *  2. proofOf — что из этого есть в заявке клиента (привязана к отчёту или тот же телефон, ник) и в переписке с ним.
 *     Ровно один срок подтверждён — Аналитик исправляет сам; нет или подтверждены разные — спрашивает автора
 *     в группе и предлагает только возможные сроки (analystDateTypos.js).
 * Тем же подтверждением проверяются и другие ошибки в месяце.
 * ============================================================================
 */
import * as db from './db.js';
import { DAY_MS, shiftMonths } from './util.js';
import { dateInText } from './reportProof.js';
import { matchOf } from './requestLinks.js';
import { infoOfReport } from './agentMarks.js';
import { tail9 } from './agentClients.js';
import { chatForRequest } from './botChats.js';

/** Отчёты, где «с / по» — срок аренды */
export const SPAN_KINDS = new Set(['booking', 'issue', 'extension', 'changed']);
const MAX_SPAN_DAYS = 62;
const MAX_SPANS = 3;
// Заявка и переписка — не старше двух месяцев до отчёта; клиент мог сдвинуть день-другой
const LOOK_BACK_MS = 60 * DAY_MS;
const LOOK_AFTER_MS = 7 * DAY_MS;
const NEAR_DAYS = 3;

let Q = null;
const q = () => Q || (Q = {
  linked: db.raw.prepare(`SELECT r.* FROM request_links l JOIN requests r ON r.id = l.request_id WHERE l.ref = ? AND l.state = 'linked'`),
  requests: db.raw.prepare(`SELECT * FROM requests WHERE created_at >= ? AND created_at <= ? AND channel != 'test'
    AND (sender IS NULL OR sender != 'staff') ORDER BY id DESC`),
  said: db.raw.prepare(`SELECT text FROM bot_messages WHERE chat_key = ? AND at >= ? AND at <= ? AND deleted_at IS NULL AND TRIM(COALESCE(text, '')) != ''`)
});

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const gap = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
const near = (a, b) => isDay(a) && isDay(b) && Math.abs(gap(a, b)) <= NEAR_DAYS;

/** Аренда кончается раньше, чем началась, — такого не бывает */
export const impossibleSpan = (kind, from, to) => SPAN_KINDS.has(kind) && isDay(from) && isDay(to) && to < from;

/** Мог ли такой срок стоять в отчёте этого вида, отправленном в msgDay */
function plausible(kind, s, msgDay) {
  const start = gap(msgDay, s.from);
  if (gap(msgDay, s.to) < (kind === 'booking' ? 0 : -2)) return false;
  // Бронь — впереди; выдача — около дня отчёта; продление и замена — внутри идущей аренды
  if (kind === 'booking') return start >= -2 && start <= 400;
  if (kind === 'issue') return start >= -7 && start <= 3;
  return start >= -MAX_SPAN_DAYS && start <= (kind === 'extension' ? MAX_SPAN_DAYS : 3);
}

/**
 * Сроки, которые могли иметь в виду вместо «to раньше from»: [{ from, to, why }], не больше трёх.
 * why: 'to' — ошибка в месяце возврата, 'from' — в месяце начала, 'swap' — даты поменяли местами. days — дни из отчёта
 */
export function possibleSpans(kind, from, to, msgDay, days = 0) {
  if (!impossibleSpan(kind, from, to)) return [];
  const n = Number(days) > 0 ? Number(days) : 0;
  const all = [];
  const add = (f, t, why) => {
    if (!f || !t || t < f || all.some((x) => x.from === f && x.to === t)) return;
    const span = gap(f, t);
    if (span > (n > MAX_SPAN_DAYS ? n : MAX_SPAN_DAYS) || !plausible(kind, { from: f, to: t }, msgDay)) return;
    all.push({ from: f, to: t, why, exact: n > 0 && (span === n || span === n - 1) });
  };
  for (let k = 1; k <= 12; k += 1) add(from, shiftMonths(to, k), 'to');
  for (let k = 1; k <= 12; k += 1) add(shiftMonths(from, -k), to, 'from');
  add(to, from, 'swap');
  // Число дней есть — только те, что с ним сходятся; нет — самый короткий срок каждого вида
  const exact = all.filter((x) => x.exact);
  const best = exact.length ? exact : ['to', 'from', 'swap'].map((w) => all.filter((x) => x.why === w).sort((a, b) => gap(a.from, a.to) - gap(b.from, b.to))[0]).filter(Boolean);
  return best.slice(0, MAX_SPANS).map(({ exact: _, ...x }) => x);
}

/* ------------------------------------------------------------ Дата в переписке */

const RU = ['январ', 'феврал', 'март', 'апрел', 'ма[йя]', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];
const EN = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** День и месяц названы в тексте: «31.01», «31 января», «Jan 31», «с 10 по 13 февраля», «10-13.02» */
export function dateSaid(iso, text) {
  if (!isDay(iso)) return false;
  const s = String(text || '').toLowerCase();
  if (dateInText(iso, s)) return true;
  const [, m, d] = iso.split('-').map(Number);
  const month = `(?:${RU[m - 1]}|${EN[m - 1]})`;
  const day = `(?:^|\\D)0?${d}(?:-?(?:го|ое|е|st|nd|rd|th))?`;
  // Месяц один на две даты: «с 10 по 13 февраля», «10–13.02»
  const till = '\\s*(?:-|–|—|по|до|to|till|until)\\s*\\d{1,2}(?:-?(?:го|ое|е|st|nd|rd|th))?';
  return new RegExp(`${day}\\s*${month}`).test(s) || new RegExp(`${day}${till}\\s*${month}`).test(s)
    || new RegExp(`${day}\\s*[-–—]\\s*\\d{1,2}\\s*[./]\\s*0?${m}(?:\\D|$)`).test(s);
}
/** В тексте названа хоть какая-то дата */
export const hasDate = (text) => /\d{1,2}\s*[./]\s*\d{1,2}/.test(String(text || ''))
  || new RegExp(`\\d{1,2}(?:-?(?:го|ое|е|st|nd|rd|th))?\\s*(?:${[...RU, ...EN].join('|')})|(?:${EN.join('|')})[a-z]*\\.?\\s*\\d{1,2}`, 'i').test(String(text || ''));
/** Обе даты срока названы в тексте */
export const spanSaid = (s, text) => dateSaid(s.from, text) && dateSaid(s.to, text);

/* ------------------------------------------------------------ Подтверждение */

/** Заявки клиента этого отчёта: привязанные к нему и с тем же телефоном или ником */
function requestsOf(row) {
  const at = Date.parse(row.ts);
  const linked = q().linked.all(`group:${row.id}`);
  const contact = infoOfReport(row).contact;
  const c = { phone: tail9(contact) || '', nick: (/@([a-z0-9_]{4,32})/i.exec(String(contact || ''))?.[1] || '').toLowerCase(), name: '' };
  const same = c.phone || c.nick
    ? q().requests.all(new Date(at - LOOK_BACK_MS).toISOString(), new Date(at + LOOK_AFTER_MS).toISOString()).filter((r) => matchOf(c, r)) : [];
  return { contact, list: [...linked, ...same.filter((r) => !linked.some((x) => x.id === r.id))] };
}

/** Тексты переписки с клиентом около отчёта */
function chatTexts(row, contact, requests, now) {
  const at = Date.parse(row.ts);
  const phone = tail9(contact) ? (String(contact).match(/\+?\d[\d\s()-]{7,}\d/) || [''])[0].replace(/[^\d+]/g, '') : '';
  const keys = new Set([...requests, ...(phone ? [{ client_phone: phone }] : [])].map((r) => chatForRequest(r)?.chat_key).filter(Boolean));
  const till = new Date(Math.min(now, at + LOOK_AFTER_MS)).toISOString();
  return [...keys].flatMap((key) => q().said.all(key, new Date(at - LOOK_BACK_MS).toISOString(), till).map((x) => x.text));
}

/**
 * Какой из сроков spans подтверждён: { i, src: 'author' | 'request' | 'chat', requestId } или null (не нашли
 * или нашли разные). Автор мог дописать даты ответом боту — это главнее; потом заявка и переписка клиента
 */
export function proofOf(row, spans, now = Date.now()) {
  if (!spans.length) return null;
  const pick = (test) => spans.map((s, i) => (test(s) ? i : -1)).filter((i) => i >= 0);
  const added = parse(row.data, {}).analystAdd;
  if (added) {
    const by = pick((s) => spanSaid(s, added));
    if (by.length === 1) return { i: by[0], src: 'author', requestId: null };
  }
  const { contact, list } = requestsOf(row);
  const dated = list.filter((r) => isDay(r.date_from) && isDay(r.date_to) && r.date_to >= r.date_from);
  const inRequest = pick((s) => dated.some((r) => near(r.date_from, s.from) && near(r.date_to, s.to)));
  const texts = chatTexts(row, contact, list, now);
  // Обе даты в одном сообщении — это срок; порознь — слабее: только если вместе не названы никакие
  const together = pick((s) => texts.some((t) => spanSaid(s, t)));
  const inChat = together.length ? together : pick((s) => texts.some((t) => dateSaid(s.from, t)) && texts.some((t) => dateSaid(s.to, t)));
  const found = new Set([...inRequest, ...(inRequest.length === 1 ? together : inChat)]);
  if (found.size !== 1) return null;
  const i = [...found][0];
  const r = inRequest.length ? dated.find((x) => near(x.date_from, spans[i].from) && near(x.date_to, spans[i].to)) : null;
  return { i, src: r ? 'request' : 'chat', requestId: r?.id || null };
}
