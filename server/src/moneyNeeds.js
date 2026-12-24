/**
 * ============================================================================
 * Бухгалтер ответил, какая сумма верна, а в портале денег меньше: что внести (решение владельца 24.12)
 * ============================================================================
 * Заявок по деньгам больше нет. Ответ закрывает вопрос; если в портале не хватает — бот по-тайски пишет
 * бухгалтеру в финансовую группу (с отметкой @), что внести: машину, дату и сумму. Каждые 10 минут проверяет:
 *  - деньги появились — «✅», дело закрыто. Внесли сегодняшним днём, а не днём аренды — Аналитик сам относит их
 *    к этой аренде (как «Деньги без машины → аренда»): дата и сумма записи остаются как внесли;
 *  - нет — напоминает на следующий день после 12:00, всего до 3 раз, и больше не пишет: расхождение остаётся
 *    в «Финансах» → «🔎 Сверка аренд»;
 *  - бухгалтер ответил «не нужно» — больше не напоминает.
 * Пишет только в рабочее время и в общий перерыв финансовой группы. Суммы Аналитик сам не меняет.
 * Хранится в самой догадке: data.right { src, thb }, data.need { thb, total, day, sentAt, sentId, pings, doneAt, stopAt }.
 * ============================================================================
 */
import * as db from './db.js';
import { DAY_MS, bangkokDay } from './util.js';
import { fits, rentalNow } from './moneyCheck.js';
import { linkPay, payLinkOf } from './rentRecon.js';
import { canonKey } from './plateAlias.js';

export const NEED_PINGS = 3;
const KEEP_DAYS = 30;
const NEXT_DAY_HOUR = 12;

const q = {
  row: db.raw.prepare('SELECT id, data, state, decided_at FROM analyst_hypotheses WHERE id = ?'),
  waiting: db.raw.prepare(`SELECT id, data, decided_at FROM analyst_hypotheses WHERE kind = 'money' AND state = 'yes' AND decided_at >= ?
    AND data LIKE '%"need":%' ORDER BY decided_at`),
  entered: db.raw.prepare(`SELECT id, plate, thb FROM cash_moves WHERE deleted_at IS NULL AND dir = 'in' AND category != 'deposit'
    AND at >= ? ORDER BY id`),
  save: db.raw.prepare('UPDATE analyst_hypotheses SET data = ? WHERE id = ?')
};
const BY = { email: 'ai:analyst', name: '🔎 Аналитик' }; // как BY в analyst.js

const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const iso = (ms) => new Date(ms).toISOString();
const thb = (n) => `${Math.round(n).toLocaleString('en-US')} ฿`;
const dmy = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : '—');
const carOf = (r) => [r?.model, r?.plate ? `#${r.plate}` : ''].filter(Boolean).join(' ');

/** Ответ бухгалтера: верная сумма и чего не хватает в портале. Пишет в d: right, need (need — только если не хватает) */
export async function setNeed(d, answer, now = Date.now()) {
  const total = Number(d[answer === 'portal' ? 'received' : answer]);
  d.right = { src: answer, thb: total };
  delete d.need;
  const cur = await rentalNow(d.rental, now).catch(() => null);
  const got = cur ? Math.round(cur.received) : d.received;
  if (got >= total || fits(total, got, d.slack)) return;
  const lack = total - got;
  const line = (d.accDays || []).find((x) => fits(x.thb, lack, d.slack));
  d.need = { thb: lack, total, got, day: line?.day || d.rental?.fromDay || null };
}

/** Что внести — по-тайски, для бухгалтера */
export function needThai(d) {
  const n = d.need;
  return ['📝 ในพอร์ทัลยังขาดเงินของการเช่านี้ค่ะ ช่วยบันทึกด้วยนะคะ:',
    `🚗 ${carOf(d.rental)}${d.rental?.client ? ` · ${d.rental.client}` : ''}`,
    `📅 วันที่ ${dmy(n.day)}`,
    `💰 ${thb(n.thb)} (ในพอร์ทัล ${thb(n.got)} · ที่ถูกต้อง ${thb(n.total)})`,
    'พอร์ทัล: «＋ การดำเนินการ» → «รายรับ» → เลือกรถคันนี้',
    'บันทึกแล้วระบบจะตรวจสอบและปิดเรื่องให้เองค่ะ'].join('\n');
}

export const needOf = (hypId) => { const r = q.row.get(Number(hypId) || 0); const d = r ? parse(r.data) : null; return r?.state === 'yes' && d?.need ? d : null; };
const pending = (d) => Boolean(d.need && !d.need.doneAt && !d.need.stopAt);
const saveNeed = (id, need) => { const r = q.row.get(id); if (r) q.save.run(JSON.stringify({ ...parse(r.data), need }), id); };

/** Сообщение с просьбой внести ушло (sentId — его номер в WhatsApp) */
export function needSent(hypId, sentId, now = Date.now()) {
  const d = needOf(hypId);
  if (d && sentId) saveNeed(Number(hypId), { ...d.need, sentAt: iso(now), sentId: String(sentId), ids: [...(d.need.ids || []), String(sentId)] });
}

/** Внесли после просьбы, но сегодняшним днём (аренда уже закончилась): эти записи, если их сумма — та, что просили */
function enteredLate(d, since) {
  const plates = new Set([d.rental?.plate].map(canonKey));
  const list = q.entered.all(since).filter((m) => plates.has(canonKey(m.plate)) && !payLinkOf(`m${m.id}`));
  const one = list.find((m) => fits(m.thb, d.need.thb, d.slack));
  if (one) return [one];
  return list.length > 1 && fits(list.reduce((s, m) => s + m.thb, 0), d.need.thb, d.slack) ? list : [];
}

/** Деньги внесли? 'done' — да, 'gone' — аренды уже нет, null — ещё нет. since — когда бухгалтер ответил */
async function checkNeed(d, since, now) {
  const cur = await rentalNow(d.rental, now);
  if (!cur) return 'gone';
  if (cur.received >= d.need.total || fits(cur.received, d.need.total, d.slack)) return 'done';
  const late = enteredLate(d, since);
  for (const m of late) linkPay(`m${m.id}`, d.rental.key, BY);
  if (late.length) console.log(`Money needs: ${d.rental.key} — entered on another day, linked ${late.map((m) => `m${m.id}`).join(', ')}`);
  return late.length ? 'done' : null;
}

const dueAt = (at) => Date.parse(`${bangkokDay(Date.parse(at))}T${NEXT_DAY_HOUR}:00:00+07:00`) + DAY_MS;

/**
 * Обход: закрыть внесённое, отправить или напомнить (не больше одного сообщения за раз).
 * io: { post(text, quoted, tagged) → id | null, work — рабочее время, free — перерыв группы прошёл }.
 * Возвращает, сколько отправил просьб и напоминаний
 */
export async function followNeeds(io, now = Date.now()) {
  let sent = 0;
  for (const r of q.waiting.all(iso(now - KEEP_DAYS * DAY_MS))) {
    const d = parse(r.data);
    if (!pending(d)) continue;
    const need = d.need;
    let state;
    try { state = await checkNeed(d, r.decided_at, now); } catch (err) { console.error('Money needs:', err.message); continue; }
    if (state === 'gone') { saveNeed(r.id, { ...need, stopAt: iso(now), stop: 'gone' }); continue; }
    if (state === 'done') {
      saveNeed(r.id, { ...need, doneAt: iso(now) });
      if (need.sentId && io.work) await io.post(`✅ ลงครบแล้ว ขอบคุณค่ะ: ${carOf(d.rental)}`, need.sentId, false);
      console.log(`Money needs: ${d.rental?.key} — entered, closed`);
      continue;
    }
    if (!io.work || !io.free || sent) continue;
    if (!need.sentId) {
      const id = await io.post(needThai(d), null, true);
      if (id) { needSent(r.id, id, now); sent += 1; }
      continue;
    }
    if (now < dueAt(need.pingAt || need.sentAt)) continue;
    const n = (need.pings || 0) + 1;
    if (n > NEED_PINGS) { saveNeed(r.id, { ...need, stopAt: iso(now), stop: 'no_entry' }); continue; }
    const id = await io.post(`🔔 เตือนครั้งที่ ${n}/${NEED_PINGS}: ยังไม่พบเงิน ${thb(need.thb)} ของ ${carOf(d.rental)} ในพอร์ทัลค่ะ ช่วยบันทึกด้วยนะคะ`, need.sentId, true);
    if (id) { saveNeed(r.id, { ...need, pings: n, pingAt: iso(now), ids: [...(need.ids || []), String(id)] }); sent += 1; }
  }
  return sent;
}

const NOT_NEEDED = /ไม่ต้อง|ไม่ใช่|ไม่มี|ไม่ถูก|\bnot?\b|don'?t|не\s|нет/i;

/** Ответ бухгалтера на просьбу внести: деньги уже есть — закрыть, «не нужно» — больше не напоминать. true — это был он */
export async function needReply(quotedId, text, post, now = Date.now()) {
  for (const r of q.waiting.all(iso(now - KEEP_DAYS * DAY_MS))) {
    const d = parse(r.data);
    if (!(d.need?.ids || []).includes(String(quotedId))) continue;
    const need = { ...d.need, replies: [...(d.need.replies || []), { at: iso(now), text: String(text).slice(0, 300) }].slice(-5) };
    if (pending(d) && await checkNeed(d, r.decided_at, now).catch(() => null) === 'done') {
      saveNeed(r.id, { ...need, doneAt: iso(now) });
      await post(`✅ ลงครบแล้ว ขอบคุณค่ะ: ${carOf(d.rental)}`);
    } else if (pending(d) && NOT_NEEDED.test(text)) {
      saveNeed(r.id, { ...need, stopAt: iso(now), stop: 'reply' });
      await post('👌 รับทราบค่ะ จะไม่เตือนอีก');
    } else saveNeed(r.id, need);
    return true;
  }
  return false;
}
