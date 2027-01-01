/**
 * Аналитик сам отменяет или переносит бронь по ответу сотрудника (решение владельца 22.12).
 *
 * Аналитик спросил «бронь — выдали?», ему ответили:
 *  - «отменили» (ответом на вопрос в группе или кнопкой «✖ Отменили» в портале) — бронь отменяется так же,
 *    как кнопкой «✖ Отменить бронь»: машина свободна, бронь остаётся в истории серой «отменена»;
 *    причина — по словам ответа (клиент пропал / отказался / мы отменили / другое: причина не названа);
 *    кто ответил и где — в «кто отменил». «Клиент пропал» — как всегда, метка клиенту «⚠ Только по предоплате».
 *    Ответили в группе — второй «Cancelled» в группу не пишем; ответили в портале — пишем, чтобы группа знала.
 *  - «перенесли на 28.12» — даты брони сдвигаются (длина та же), если машина на новые даты свободна;
 *    занята или дата непонятна — спрашиваем людей, как раньше.
 * Деньги брони — факт без карточек: предоплата по правилу невозвратная и остаётся компании,
 * а если в ответе «вернули предоплату» — запись возврата (часть — если названа сумма).
 * Всё — в «Сделал сам» у Аналитика с «↩ Отменить», которое возвращает бронь одним нажатием.
 */
import { dealsOfVehicle, dealById, invalidateDeals } from './deals.js';
import { getEvent, redoEvent, invalidateStatuses, freeOnDates } from './vehicleStatus.js';
import { invalidateFleet } from './fleet.js';
import { applyBookingOption, undoBooking } from './analystBookings.js';
import { todayIso } from './dates.js';
import * as db from './db.js';

const DAY_MS = 86400000;
const OPEN = ['planned', 'waiting', 'missed'];
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const keyOf = (plate) => String(plate || '').replace(/\D/g, '');
const dayOf = (iso) => (typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/* ------------------------------------------------------------ Причина по словам ответа */

const WHY = {
  gone: /не\s*(при(шёл|шел|шла|шли|ехал\p{L}*)|отвеча\p{L}*|выход\p{L}*\s+на\s+связь)|пропал\p{L}*|игнор\p{L}*|исчез\p{L}*|no[\s-]?show|did\s*n[o'’]?t\s+(come|show|answer|respond|reply)|did\s+not\s+(come|show|answer|respond|reply)|not\s+(answer\p{L}*|respond\p{L}*|reply\p{L}*|reachable)|no\s+(answer|response|reply)|disappear\p{L}*|ghost\p{L}*|can['’]?t\s+reach|ไม่มา|ไม่ตอบ|ติดต่อไม่ได้/iu,
  refused: /отказал\p{L}*|передумал\p{L}*|наш[её]?л\p{L}*\s+(себе\s+)?друг\p{L}*|не\s+нужн\p{L}*|решил\p{L}*\s+(не\s|поехать|ехать|улететь|уехать|взять|позже|потом)|взял\p{L}*\s+(себе\s+)?друг\p{L}*|(поменял|изменил)\p{L}*\s+план\p{L}*|план\p{L}*\s+(поменял|изменил)\p{L}*|refus\p{L}*|declin\p{L}*|changed?\s+(his|her|their)?\s*(mind|plans?)|plans?\s+(ha(s|ve)\s+)?changed|deci[dt]ed?\s+(to|not)|found\s+(another|other|a\s+different)|other\s+islands?|instead(\s+of)?|(wife|husband|friend)\s+(got|has|bought|rented)|not\s+coming|won['’]?t\s+come|does\s*n['’]?t\s+need|no\s+longer\s+need|เปลี่ยนใจ|ไม่เอา/iu,
  ours: /мы\s+отмен\p{L}*|сломал\p{L}*|поломк\p{L}*|не\s+исправ\p{L}*|в\s+ремонт\p{L}*|broke\p{L}*|breakdown|in\s+repair|we\s+((need|have|had)\s+to\s+)?cancel\p{L}*|our\s+side|เสีย/iu
};
const REFUND = /(вернул\p{L}*|возврат\p{L}*|returned|refund\p{L}*|gave\s+back|paid\s+back|คืน)/iu;
// «We didnt refund the booking payment», «не вернули», «non-refundable», «оставили себе» — предоплата остаётся
const NO_REFUND = /(did\s*n[o'’]?t|did\s+not|do\s*n[o'’]?t|will\s+not|won['’]?t|was\s*n['’]?t|not|never|no|non|without)[\s-]*(be\s+|been\s+|to\s+|give\s+|any\s+|give\s+any\s+)?(re?fund\p{L}*|return\p{L}*|give\s+back|pay\s+back)|non[\s-]?refundable|(we|company)\s+(keep|kept)|не\s*(будем\s+|буду\s+|был[аои]?\s+)?(верн\p{L}*|возвра\p{L}*)|без\s+возврат\p{L}*|невозврат\p{L}*|остав(или|ляем|ил|ила|лена)|осталась\s+у\s+нас|ไม่คืน/iu;
const PREPAY = /(предоплат\p{L}*|аванс\p{L}*|деньг\p{L}*|(booking|reservation)\s+(payment|fee|money)|prepa\p{L}*|deposit|money|advance|payment|มัดจำ|เงิน)/iu;
const NO_PREPAY = /(без\s+предоплат\p{L}*|предоплат\p{L}*\s+не\s+было|no\s+prepa\p{L}*|without\s+prepa\p{L}*)/iu;

/**
 * Причина отмены по словам ответа: { code, comment, refund } — code для bookingCancel.js,
 * refund — { mode: 'returned' } (всё), { mode: 'partial', amount } (названа сумма) или { mode: 'kept' }
 */
export function cancelReasonOf(text) {
  const s = String(text || '');
  const quote = clip(s, 160);
  const code = WHY.gone.test(s) ? 'gone' : WHY.ours.test(s) ? 'ours' : WHY.refused.test(s) ? 'refused' : 'other';
  const comment = !quote ? 'причина не названа' : code === 'other' ? `причина не названа: «${quote}»` : `«${quote}»`;
  let refund = { mode: 'kept' };
  if (!NO_PREPAY.test(s) && !NO_REFUND.test(s) && REFUND.test(s) && PREPAY.test(s)) {
    const m = /(\d[\d\s,.]{1,9})\s*(฿|thb|бат\w*|baht|b\b)/i.exec(s);
    const amount = m ? Number(m[1].replace(/[\s,]/g, '').replace(/\.(?=\d{3}\b)/g, '')) : 0;
    refund = amount > 0 ? { mode: 'partial', amount: Math.round(amount) } : { mode: 'returned' };
  }
  return { code, comment, refund };
}

/* ------------------------------------------------------------ Какая бронь */

/** Открытая бронь машины с этого дня (или идущая в этот день): карточка сделки (deals.js) или null */
export function bookingCardOf(vehicleId, from, now = Date.now()) {
  if (!vehicleId || !from) return null;
  const list = (dealsOfVehicle(vehicleId, { now })?.cards || []).filter((c) => c.kind === 'booking' && OPEN.includes(c.state));
  const hit = list.find((c) => c.from === from) || list.find((c) => c.from && c.from <= from && (c.to || c.from) >= from);
  return hit ? dealById(hit.id, now) : null;
}

/** Все ссылки брони: части и вторые отчёты той же брони — [{ src, ref, key }] */
export function refsOf(c) {
  const out = [];
  const seen = new Set();
  const add = (src, ref, key) => {
    if (ref === null || ref === undefined) return;
    const k = `${src}:${ref}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ src, ref, key });
  };
  for (const p of c.parts) {
    // Бронь на две машины подряд, первую уже выдали — трогаем только ту, что ещё не выдана
    if (p.issued) continue;
    add(p.src, p.ref, p.key);
    for (const d of p.dups || []) add(d.src, d.ref, p.key);
  }
  return out;
}

/* ------------------------------------------------------------ Отменить */

/** Кто отменил — так видно в карточке брони: «🔎 Аналитик по ответу Ника в группе» */
export const answerStaff = (by, where) => ({ email: 'ai:analyst', name: `🔎 Аналитик по ${where === 'message' ? 'сообщению' : 'ответу'} ${clip(by, 40) || '—'} ${where === 'portal' ? 'в портале' : 'в группе'}` });

/**
 * Отменить бронь по ответу: { done: true, undo, code, refund, no } · { done: true, already: true } (брони уже нет)
 * · null (сделать нельзя — останется вопрос людям). q — { vehicleId, plate, from }, answer — текст ответа,
 * who — { by, where: 'group' | 'portal' }
 */
export async function cancelByAnswer(q, answer, { by, where }, now = Date.now()) {
  const c = bookingCardOf(q.vehicleId, q.from, now);
  if (!c) {
    // Брони с этого дня уже нет (отменили или выдали вручную) — делать нечего
    const any = (dealsOfVehicle(q.vehicleId, { now })?.cards || []).some((x) => x.kind === 'booking' && x.from === q.from);
    return any ? { done: true, already: true } : null;
  }
  const why = cancelReasonOf(answer);
  const res = await closeBooking(c, why, { staff: answerStaff(by, where), quiet: where !== 'portal' }, now);
  console.log(`Analyst: booking #${c.parts[c.parts.length - 1].v.plate} ${c.from} cancelled by the answer (${where}, ${why.code})`);
  return { done: true, undo: res.undo, code: why.code, comment: why.comment, refund: why.refund.mode, no: res.no, from: c.from, to: c.to };
}

/**
 * Отменить бронь c (карточка сделки) от имени Аналитика: из отчётов группы — записью об отмене, портала — как
 * «✖ Отменить» в «Операциях» (деньги — фактом: остаются компании или возврат). why — { code, comment, refund, keptAt }
 * (refund.mode 'moved' — предоплата ушла в другую аренду клиента; keptAt — когда отказался, если закрываем позже);
 * quiet — второй «Cancelled» в группу не писать. { undo, no } — undo для undoCancelByAnswer
 */
export async function closeBooking(c, why, { staff, quiet = true }, now = Date.now()) {
  const refs = refsOf(c);
  const portal = refs.filter((r) => r.src === 'portal');
  const group = refs.filter((r) => r.src === 'group');
  const undo = { ops: [], cancelIds: [], undone: [], gone: null };
  const bc = await import('./bookingCancel.js');
  const last = c.parts[c.parts.length - 1];
  let no = null;
  if (!portal.length) {
    // Бронь только из отчётов группы — как кнопка «✖ Отменить бронь» в карточке
    const res = await bc.cancelBooking(c.id, why.code, why.comment, staff, now, { quiet, refund: why.refund, keptAt: why.keptAt || null });
    if (res.cancelId) undo.cancelIds.push(res.cancelId);
    undo.undone.push(...(res.undone || []));
    undo.gone = res.client || null;
    no = res.no || null;
  } else {
    // Бронь портала («＋ Операция» или смена статуса): как «✖ Отменить» в «Операциях», деньги — фактом
    const { cancelOperation } = await import('./opsRegistry.js');
    const done = new Set();
    for (const r of portal) {
      const e = getEvent(Number(r.ref));
      if (!e || e.undone_at || e.kind !== 'reserve') continue;
      const key = e.op_id ? `op${e.op_id}` : `ev${e.id}`;
      if (done.has(key)) continue;
      done.add(key);
      const res = await cancelOperation(staff, { id: `ev${e.id}`, reasonCode: why.code, reason: why.comment, refund: why.refund, keptAt: why.keptAt || null }, { system: true, quiet });
      undo.ops.push(res.undo);
      undo.gone ||= res.undo?.gone || null;
    }
    // Тот же клиент и даты в отчёте группы — тоже «отменена» (иначе отчёт снова займёт машину)
    if (group.length) {
      const refKey = (r) => `group:${r.ref}:${r.key || keyOf(last.v.plate)}`;
      const id = bc.recordCancel({ refKey: refKey(group[0]), refs: group.map(refKey), plateKey: group[0].key || keyOf(last.v.plate), plate: last.v.plate,
        from: c.from, to: c.to, code: why.code, comment: why.comment, client: c.client || null, refund: why.refund, keptAt: why.keptAt || null }, staff, now);
      if (id) undo.cancelIds.push(id);
    }
  }
  invalidateStatuses();
  invalidateDeals();
  invalidateFleet();
  const { resetProblemsCache } = await import('./dashboard.js');
  resetProblemsCache();
  return { undo, no };
}

/** Бронь-комбо (куски на нескольких машинах): отменяется только целиком — сам Аналитик её не закрывает */
export const isComboBooking = (c) => refsOf(c).some((r) => r.src === 'portal' && comboOpOf(r.ref));

/** «↩ Отменить» в «Сделал сам»: бронь снова в силе */
export async function undoCancelByAnswer(undo, staff) {
  if (!undo) return;
  const { restoreOperation } = await import('./opsRegistry.js');
  for (const u of undo.ops || []) await restoreOperation(u, staff);
  // Бронь без номера машины (отчёт группы): снова в силе
  for (const x of undo.loose || []) {
    db.raw.prepare("UPDATE wa_messages SET status = ?, data = json_remove(COALESCE(data, '{}'), '$.cancelledBy', '$.cancelledAt', '$.cancelRefund') WHERE id = ? AND json_extract(data, '$.cancelledBy') IS NOT NULL").run(x.status || 'review', x.id);
  }
  for (const id of undo.undone || []) {
    try { redoEvent(id); } catch (err) { console.error(`Analyst undo cancel ev${id}:`, err.message); }
  }
  const bc = await import('./bookingCancel.js');
  bc.dropCancels([], undo.gone, staff, undo.cancelIds || []);
}

/* ------------------------------------------------------------ Перенести */

/** Событие портала — часть брони-комбо? */
function comboOpOf(ref) {
  const e = getEvent(Number(ref));
  if (!e?.op_id) return false;
  const row = db.raw.prepare("SELECT json_array_length(form, '$.combo') AS n FROM op_drafts WHERE id = ?").get(e.op_id);
  return (row?.n || 0) >= 2;
}

/** Свободна ли машина на новые даты, не считая самой этой брони */
export function freeExcept(car, from, to, oldFrom) {
  const segments = (car.segments || []).filter((s) => !(s.kind === 'reserve' && todayIso(new Date(Date.parse(s.from))) === oldFrom));
  return freeOnDates({ ...car, segments, ahead: (car.ahead || []).filter((s) => !(s.kind === 'reserve' && dayOf(s.from) === oldFrom)) }, from, to);
}

/**
 * «Перенесли на 28.12»: та же длина брони с новой даты, если машина свободна. { done: true, undo, from, to } или null
 * (дата в прошлом, брони нет, машина занята — вопрос людям остаётся)
 */
export function moveByAnswer(q, car, newFrom, by, now = Date.now()) {
  if (!car || !dayOf(newFrom) || newFrom < todayIso(new Date(now))) return null;
  const c = bookingCardOf(q.vehicleId, q.from, now);
  if (!c || !c.from) return null;
  const len = Math.max(0, daysBetween(c.from, c.to || c.from));
  const to = addDays(newFrom, len);
  if (!freeExcept(car, newFrom, to, c.from)) return null;
  const refs = refsOf(c);
  const [main, ...dups] = refs;
  if (!main) return null;
  // Бронь-комбо (куски на нескольких машинах) сам не переносит: сдвинуть один кусок — сломать остальные; вопрос — людям
  if (refs.some((r) => r.src === 'portal' && comboOpOf(r.ref))) return null;
  const res = applyBookingOption({ act: 'book_move', from: newFrom, to }, { car, d: { src: main.src, ref: main.ref, dups }, by: answerStaff(by, 'group') });
  if (!res?.moved) return null;
  invalidateDeals();
  console.log(`Analyst: booking #${car.plate} ${c.from} moved to ${newFrom}–${to} by the answer`);
  return { done: true, undo: { before: res.before }, from: newFrom, to, wasFrom: c.from, wasTo: c.to };
}

/** «↩ Отменить» переноса: прежние даты */
export function undoMoveByAnswer(undo, staff) {
  if (undo?.before) undoBooking({ before: undo.before }, staff);
  invalidateDeals();
}
