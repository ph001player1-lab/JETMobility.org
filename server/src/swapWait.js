/**
 * ============================================================================
 * «Поменяем 1 января», а отчёта о пересадке нет (решение владельца 02.01.2027)
 * ============================================================================
 * Ошибка: план из отчёта портал считал случившимся. Honda ADV 350 7032 ждали назад, хотя клиент ездит на ней дальше,
 * а вторую технику показывали на табло как выдачу. Теперь план — только план:
 *  - день прошёл, отчёта нет — клиент едет на первой машине до конца аренды, вторая за ним (vehicleStatus.js: waitSwaps);
 *  - на следующий день с 10:00 автору отчёта — один вопрос «Did it happen?». «Yes» — пересадка записана тем днём,
 *    «No» — второй машины в отчёте больше нет: ни брони на ней, ни доли денег.
 * ============================================================================
 */
import * as db from './db.js';
import { statusHistories, invalidateStatuses } from './vehicleStatus.js';
import { setRecord } from './journal/journal.js';
import { swapSteps } from './journal/swapPlan.js';

const DAY_MS = 24 * 3600000;
const ASK_HOUR = 10;
/** Запись правил ответ человека: Аналитик при перепроверке прежний план не возвращает */
export const SWAP_BY = 'swap-answer';

let Q = null;
const q = () => Q || (Q = { msg: db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?') });
const parse = (s) => { try { return JSON.parse(s || '{}'); } catch { return {}; } };
const startOf = (iso) => Date.parse(`${iso}T00:00:00+07:00`);

/** Пересадки, о которых пора спросить: [{ from, to, day, end, refs }] */
export function swapWaits(now = Date.now()) {
  const out = new Map();
  for (const st of statusHistories(now).values()) {
    const w = st.rent?.swapWait;
    if (w && now >= startOf(w.day) + DAY_MS + ASK_HOUR * 3600000) out.set(`${w.from}:${w.to}:${w.day}`, w);
  }
  return [...out.values()];
}

/** Пересадка ещё ждёт ответа */
export const swapOpen = (d, now = Date.now()) => swapWaits(now).some((w) => w.from === d.from && w.to === d.to && w.day === d.day);

const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayEn = (iso) => `${Number(iso.slice(8))} ${MONTH[Number(iso.slice(5, 7)) - 1]}`;
/** Вопрос автору отчёта: что поменяли, на что и когда — и два ответа */
export const swapText = (d) => `🔎 ${d.tag ? `@${d.tag.at} ` : ''}The report says the client changes ${d.whatFrom} to ${d.whatTo} on ${dayEn(d.day)}. I see no swap report. Did it happen?\nReply: «yes» or «no, still on #${d.from}».`;

const NO = /(?<!\p{L})(?:no|nope|not|didn'?t|did not|haven'?t|isn'?t|still|keeps?|stays?|cancel\p{L}*|нет|не|ещё|еще|пока|оста\p{L}*|отмен\p{L}*|ไม่|ยัง)(?!\p{L})|^(?:ไม่|ยัง)/iu;
const YES = /(?<!\p{L})(?:yes|yep|yeah|yess|done|changed|chang\p{L}*|swap\p{L}*|switched|did|да|поменял\p{L}*|заменил\p{L}*|пересел\p{L}*|сделал\p{L}*|ok|okay)(?!\p{L})|^(?:ใช่|เปลี่ยนแล้ว|ครับ|ค่ะ)/iu;
/** «yes», «yes 02.01», «no, still on 7032», «ยังไม่เปลี่ยน» → { action, date } или null */
export function swapSaid(text, date, d, today) {
  const s = String(text || '').trim();
  if (!s || /\?\s*$/.test(s)) return null;
  // Назвали день позже сегодняшнего: «will change on 04.01» — ещё не поменяли, план переносится
  if (date && date > today) return date < d.end ? { action: 'later', date } : null;
  if (NO.test(s)) return { action: 'no', date: null };
  return YES.test(s) ? { action: 'yes', date: date && date >= d.day ? date : null } : null;
}

/**
 * Записать ответ во все отчёты этой аренды: yes — пересадка состоялась (в день плана или в названный), no — её не было,
 * later — перенесли на другой день. Возвращает, сколько отчётов поправлено
 */
export function answerSwap(d, { action, date = null }, now = Date.now()) {
  let n = 0;
  for (const id of d.refs || []) {
    const row = q().msg.get(id);
    if (!row) continue;
    const data = parse(row.data);
    const fields = data.fields || {};
    const step = swapSteps(fields, data.plates).find((s) => !s.done && s.from === d.from && s.to === d.to && s.day === d.day);
    if (!step) continue;
    const blocks = fields.blocks.map((b) => ({ ...b }));
    const at = blocks[step.block];
    const before = step.block ? blocks[step.block - 1] : fields;
    if (action === 'yes') {
      at.swapped = date || d.day;
      if (date && date < at.to) { before.to = date; at.from = date; delete at.days; if (before === fields) delete fields.days; }
    } else if (action === 'later') {
      before.to = date;
      at.from = date;
      delete at.days;
      if (before === fields) delete fields.days;
    } else {
      before.to = at.to;
      if (before === fields) delete fields.days;
      blocks.splice(step.block, 1);
      // На этой машине клиент так и не ездил: в отчёте она только упомянута
      if (!blocks.some((b) => b.plate === step.to)) data.plates = (data.plates || []).map((p) => (p.plate === step.to ? { ...p, role: 'mention' } : p));
    }
    data.fields = { ...fields, blocks };
    if (!blocks.length) delete data.fields.blocks;
    setRecord(row.id, { kind: row.kind, status: row.status, data, editedBy: SWAP_BY, editedAt: new Date(now).toISOString() });
    n += 1;
  }
  if (n) invalidateStatuses();
  return n;
}
