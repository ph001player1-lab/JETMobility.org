/**
 * ============================================================================
 * 🔎 Аналитик ⑦: одна аренда — одна выдача (решение владельца 27.12)
 * ============================================================================
 * Сравнение отчётов — rentTwins.js. Здесь — исправление записи, само и без вопросов:
 *  - «Booking», записанный выдачей, при «Rented» той же аренды снова становится бронью. Приклеенный к нему ответ,
 *    если это целый отчёт, убирается: деньги того отчёта уже посчитаны;
 *  - второй «Rented» с теми же деньгами — повтор (repeat_of), фото переходят к первому.
 * Проверяем каждые 5 минут (обход Аналитика) и ночью перед проверкой здравого смысла (learning.js): находка «двойная
 * выручка» исправляется, а не только записывается. Видно во вкладке «Аналитик» → «Сделал сам», можно отменить.
 * Исправленное человеком и отчёты из старой выгрузки чата не трогаем (их повторы убирает withoutRepeats в «Финансах»).
 *
 * secondIssue — жёсткий запрет: ни ответ на вопрос, ни ИИ не превратят бронь во вторую выдачу, если «Rented» уже есть.
 * ============================================================================
 */
import * as db from './db.js';
import { nowIso, DAY_MS } from './util.js';
import { parseMessage } from './journal/parse.js';
import { bookedAsRent, sameReport, isRented, sameRent, headOf } from './rentTwins.js';
import { recordOf } from './reportRecord.js';

export const SAME_RENT_RULES = { same_rent: 97 };
const BACK_DAYS = 60;
const ANALYST = 'ai:analyst';

let Q = null;
const q = () => Q || (Q = {
  issues: db.raw.prepare(`SELECT id, ts, kind, status, author, author_name, text, data, edited_by FROM wa_messages
    WHERE source = 'live' AND kind = 'issue' AND status != 'ignored' AND repeat_of IS NULL AND ts > ? AND instr(COALESCE(text, ''), '[portal ') = 0 ORDER BY ts`),
  // Вопросы «это бронь или выдача?», на которые уже ответил сам отчёт «Rented»
  openKind: db.raw.prepare(`SELECT id, data FROM analyst_hypotheses WHERE state = 'open' AND kind = 'obs'
    AND json_extract(data, '$.record.kind') = 'booking' AND json_extract(data, '$.fix.kind') = 'issue'`),
  gone: db.raw.prepare("UPDATE analyst_hypotheses SET state = 'gone', decided_at = ? WHERE id = ? AND state = 'open'"),
  msg: db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?')
});

const parse = (s) => { try { return JSON.parse(s) || {}; } catch { return {}; } };
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const mine = (row) => !row.edited_by || row.edited_by === ANALYST;
const issues = (from) => q().issues.all(new Date(from).toISOString());

/** Выдача «Rented», в которую превратилась эта бронь, или null. data — запись, какой её хотят сделать */
export function secondIssue(row, data = null) {
  if (!row || row.kind !== 'booking') return null;
  const x = { ...row, ...(data ? { data } : {}) };
  // Бронь пишут и за полгода до выдачи: ищем «Rented» после неё (и сутки до — отчёты путают порядок)
  return issues(Date.parse(row.ts) - DAY_MS).find((r) => r.id !== row.id && isRented(r) && sameRent(x, r)) || null;
}

/** Запись брони заново: без приклеенного к ней чужого отчёта, номер машины — как был */
export function bookingData(row) {
  const data = parse(row.data);
  const glued = data.analystAdd ? headOf(data.analystAdd) : null;
  if (!glued) return data;
  const p = parseMessage(row.text, new Date(row.ts));
  const { analystAdd: _, ...rest } = data;
  return { ...rest, fields: p.fields, plates: p.plates.some((x) => x.role === 'main') ? p.plates : data.plates || [] };
}

function proposal(row, rec, extra, sigOf, sig2Of) {
  return { key: `obs:same:${row.id}`, rule: 'same_rent', kind: 'obs', target: `msg:${row.id}`, confidence: SAME_RENT_RULES.same_rent,
    data: { messageId: row.id, ts: row.ts, author: clip(row.author_name, 40) || null, text: clip(row.text, 600), plate: rec.main[0] || null, model: rec.model,
      record: rec, fix: rec, diff: [], sig: sigOf(rec), sig2: sig2Of(rec), ...extra } };
}

/** Что исправить сейчас: предложения для Аналитика (rule same_rent) */
export async function sameRentProposals(now = Date.now()) {
  const { sigOf, sig2Of } = await import('./analystObserver.js');
  const rows = issues(now - BACK_DAYS * DAY_MS);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = [];
  const booked = bookedAsRent(rows);
  for (const [id, twin] of booked) {
    const row = byId.get(id);
    if (!mine(row)) continue;
    const rec = recordOf(row);
    const data = bookingData(row);
    const fix = { ...recordOf({ ...row, kind: 'booking', data: JSON.stringify(data) }), kind: 'booking' };
    out.push(proposal(row, rec, { fix, diff: ['kind'], twin, setData: JSON.stringify(data) }, sigOf, sig2Of));
  }
  const rest = rows.filter((r) => !booked.has(r.id) && isRented(r));
  const done = new Set();
  rest.forEach((a, i) => {
    if (done.has(a.id)) return;
    for (const b of rest.slice(i + 1)) {
      if (done.has(b.id) || !mine(b) || !sameReport(a, b)) continue;
      done.add(b.id);
      out.push(proposal(b, recordOf(b), { repeatOf: a.id, twin: a.id }, sigOf, sig2Of));
    }
  });
  return out;
}

/** Обход: исправить двойные выдачи, снять вопросы «бронь или выдача?», на которые ответил отчёт. Сколько исправлено */
export async function foldSameRents(propose, now = Date.now()) {
  let n = 0;
  for (const p of await sameRentProposals(now)) {
    const r = await propose(p);
    if (r !== 'applied') continue;
    n += 1;
    console.log(`Report ${p.data.messageId}: ${p.data.repeatOf ? 'a repeat of' : 'a booking of the same rental as'} ${p.data.twin}, counted once`);
  }
  for (const h of q().openKind.all()) {
    const d = parse(h.data);
    if (secondIssue(q().msg.get(d.messageId))) q().gone.run(nowIso(), h.id);
  }
  return n;
}
