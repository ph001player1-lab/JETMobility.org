/**
 * ============================================================================
 * «✖ Отменить бронь» с причиной — для любой брони, и из отчёта рабочей группы
 * ============================================================================
 * Причины: gone — клиент пропал (не вышел на связь), refused — клиент отказался,
 * ours — мы отменили, other — другое (с комментарием).
 *  - Бронь из отчёта группы: сам отчёт не трогаем, бронь остаётся в истории машины
 *    (серая, «отменена» с причиной), машину больше не занимает. Запись — booking_cancels.
 *  - Бронь портала («＋ Операция» или смена статуса): отменяется как раньше в «Операциях»
 *    (что с предоплатой), причина-код пишется туда же — opsRegistry.js вызывает recordCancel.
 *  - «Клиент пропал»: заметка в карточке клиента в CRM и метка «⚠ Только по предоплате»
 *    (клиента нет в CRM — заводим по имени и телефону из брони). Пропал второй раз —
 *    владельцу и админу предложение отметить «Проблемный» (сам портал метку не ставит).
 *    Снять метку могут только владелец и админ (crm.js).
 * В рабочую группу — «Cancelled …» с меткой портала: журнал её второй раз не считает.
 * Отменяют менеджер, владелец, админ (canFixDeals).
 * ============================================================================
 */

import * as db from './db.js';
import { config } from './config.js';
import { HttpError, sendJson, readJson } from './http.js';
import { canFixDeals } from './roles.js';
import { dealById, invalidateDeals, bookingPaidThb } from './deals.js';
import { invalidateStatuses, getEvent, undoEvent, PORTAL_MARK } from './vehicleStatus.js';
import { getVehicle } from './fleetStore.js';
import { invalidateFleet } from './fleet.js';
import { postFleetEvent } from './wabot.js';
import { clientOfReport, clientByContact, saveClient, addNote, addTag, goneOf, tagsOf, finalClientId, setTags } from './crm.js';
import { resetProblemsCache } from './dashboard.js';

export const CANCEL_REASONS = ['gone', 'refused', 'ours', 'other'];
const REASON = {
  ru: { gone: 'Клиент пропал (не вышел на связь)', refused: 'Клиент отказался', ours: 'Мы отменили', other: 'Другое' },
  en: { gone: 'Client went silent (no reply)', refused: 'Client refused', ours: 'Cancelled by us', other: 'Other' }
};

const PFX = { booking: 'Б' };
const PFX_EN = { booking: 'B' };
const noOf = (c, pfx = PFX) => (c.num ? `${pfx[c.kind] || ''}-${String(c.num).padStart(4, '0')}` : '');
const dm = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '');
const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const who = (staff) => staff?.name || staff?.email || '';

const q = {
  add: db.raw.prepare(`INSERT OR IGNORE INTO booking_cancels (ref_key, refs, plate_key, plate, card_no, date_from, date_to, reason, comment,
    client_name, client_phone, crm_id, prepaid, by_email, by_name, at, refund, refund_thb, kept_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  byKey: db.raw.prepare('SELECT * FROM booking_cancels WHERE ref_key = ?'),
  dropKey: db.raw.prepare('DELETE FROM booking_cancels WHERE ref_key = ?'),
  dropId: db.raw.prepare('DELETE FROM booking_cancels WHERE id = ?'),
  setCrm: db.raw.prepare('UPDATE booking_cancels SET crm_id = ? WHERE id = ?')
};

/** Причина из формы: { code, comment } — «Другое» без комментария нельзя */
export function parseReason(code, comment) {
  if (!CANCEL_REASONS.includes(code)) throw new HttpError(400, 'reason_required');
  const text = clean(comment, 300);
  if (code === 'other' && text.length < 3) throw new HttpError(400, 'comment_required');
  return { code, comment: text || null };
}

/** «Клиент пропал (не вышел на связь) — комментарий» */
export function reasonText(code, comment, lang = 'ru') {
  const base = (REASON[lang] || REASON.ru)[code] || '';
  return [base, clean(comment, 300)].filter(Boolean).join(' — ');
}

/**
 * Записать отмену (повторно ту же бронь — не пишем): id записи.
 * refund — что с предоплатой: { mode: 'kept' | 'returned' | 'partial' | 'moved', amount? } — по нему keptPrepay.js
 * переносит оставленные деньги в выручку; keptAt — когда клиент отказался, если бронь закрыли позже
 */
export function recordCancel({ refKey, refs = [], plateKey = null, plate = null, cardNo = null, from = null, to = null, code, comment = null,
  client = null, crmId = null, prepaid = 0, refund = null, keptAt = null }, staff, now = Date.now()) {
  q.add.run(refKey, JSON.stringify([...new Set(refs.filter((r) => r && r !== refKey))]), plateKey, plate, cardNo || null, from, to, code, comment,
    client?.name || null, client?.phone || null, crmId || null, Math.max(0, Math.round(Number(prepaid) || 0)),
    staff?.email || null, who(staff) || null, new Date(now).toISOString(), refund?.mode === 'mistake' ? 'none' : refund?.mode || null, refund?.mode === 'partial' ? Number(refund.amount) || null : null, keptAt || null);
  invalidateStatuses();
  return q.byKey.get(refKey)?.id || null;
}

/**
 * «Клиент пропал»: клиент в CRM (по отчёту группы, телефону или новый по имени) → заметка «🙈 Пропал…»
 * и метка «⚠ Только по предоплате». Пропал второй раз и он ещё не «Проблемный» — предложение владельцу и админу.
 * Возвращает { crmId, times } (клиента не найти и не завести — crmId null)
 */
export async function markClientGone({ cancelId = null, cardNo = '', plate = '', model = '', from = null, to = null, prepaid = 0, client = null, crmId = null, reportId = null }, staff, now = Date.now()) {
  let id = crmId ? finalClientId(crmId) : null;
  if (!id && reportId) id = (await clientOfReport(reportId, now).catch(() => null))?.id || null;
  if (!id && client?.phone) id = (await clientByContact(client.phone, now).catch(() => null))?.id || null;
  if (!id && (client?.name || client?.phone)) {
    try { id = saveClient({ name: client.name || client.phone, phones: client.phone || '' }, staff.email || staff.name || 'system'); } catch { id = null; }
  }
  if (!id) return { crmId: null, times: 0 };
  if (cancelId) q.setCrm.run(id, cancelId);
  const span = [dm(from), dm(to)].filter(Boolean).join('–');
  const money = prepaid > 0 ? `предоплата ${Math.round(prepaid).toLocaleString('ru-RU')} ฿` : 'предоплаты не было';
  const what = [cardNo ? `бронь ${cardNo}` : 'бронь', [model, plate].filter(Boolean).join(' '), span, money].filter(Boolean).join(', ');
  // Автор заметки: почта сотрудника; у разового исправления почты нет — его имя
  const by = staff.email || staff.name || 'system';
  addNote(id, `🙈 Пропал: ${what}. Отметил: ${who(staff)}`, by, 'gone');
  const tagAdded = addTag(id, 'prepay_only', by);
  const times = goneOf(id).length;
  if (times >= 2 && !tagsOf(id).includes('problem') && !tagsOf(id).includes('blacklist')) {
    suggestProblem(id, client?.name || '', times).catch((err) => console.error('Booking cancel: «Проблемный» notice failed:', err.message));
  }
  return { crmId: id, times, tagAdded };
}

/**
 * Вернуть отменённую бронь (Аналитик, «↩ Отменить»): записи об отмене — удалить; метку «⚠ Только по предоплате»,
 * которую поставила эта отмена, — снять, если других «пропал» у клиента нет. gone — { crmId, tagAdded } из markClientGone
 */
export function dropCancels(refKeys = [], gone = null, staff = { email: 'system' }, ids = []) {
  for (const k of refKeys) q.dropKey.run(String(k));
  for (const id of ids) q.dropId.run(Number(id) || 0);
  if (gone?.crmId && gone.tagAdded) {
    const main = finalClientId(gone.crmId);
    if (main && !goneOf(main).length && tagsOf(main).includes('prepay_only')) {
      setTags(main, tagsOf(main).filter((t) => t !== 'prepay_only'), staff.email || staff.name || 'system');
      addNote(main, `↩ Отмену брони вернули (${who(staff)}) — метка «Только по предоплате» снята`, staff.email || staff.name || 'system');
    }
  }
  invalidateStatuses();
  invalidateDeals();
  invalidateFleet();
  resetProblemsCache();
}

/** Владельцу и админу: клиент пропал N раз — отметить «Проблемный»? (метку ставят сами в CRM) */
async function suggestProblem(crmId, name, times) {
  const [{ candidates }, { sendMessage, telegramEnabled }, { pushToBosses }, { escapeHtml }] = await Promise.all([
    import('./dailyReports.js'), import('./telegram/api.js'), import('./push.js'), import('./format.js')
  ]);
  const TXT = {
    ru: `🙈 Клиент ${name || `#${crmId}`} пропал с брони уже ${times}-й раз. Отметить его «Проблемный»? Карточка — в CRM.`,
    en: `🙈 Client ${name || `#${crmId}`} went silent on a booking for the ${times}th time. Mark as «Problem»? The card is in CRM.`,
    th: `🙈 ลูกค้า ${name || `#${crmId}`} หายไปจากการจองครั้งที่ ${times} ทำเครื่องหมาย «มีปัญหา» ไหม? ดูการ์ดใน CRM`
  };
  await pushToBosses((lang) => ({ title: (TXT[lang] || TXT.ru).slice(0, 60), body: TXT[lang] || TXT.ru, tag: `gone:${crmId}`, url: `/?open=crm:${crmId}` }))
    .catch((err) => console.error('Booking cancel push failed:', err.message));
  if (!telegramEnabled) return;
  const url = config.staff?.url ? `${config.staff.url}/#crm` : null;
  const markup = url ? { reply_markup: { inline_keyboard: [[{ text: '👥 CRM', url }]] } } : {};
  for (const person of candidates().filter((c) => c.telegramId)) {
    await sendMessage(person.telegramId, escapeHtml(TXT.ru), { disable_web_page_preview: true, ...markup })
      .catch((err) => console.error(`Booking cancel: Telegram to ${person.role} failed:`, err.message));
  }
}

/** Ссылки брони (все части и вторые отчёты той же брони): group:<id>:<номер> | portal:<id события> */
function refsOfBooking(c) {
  const out = [];
  const add = (src, ref, key) => {
    if (ref === null || ref === undefined) return;
    out.push(src === 'portal' ? `portal:${ref}` : `group:${ref}:${key}`);
  };
  for (const p of c.parts) {
    // Бронь на две машины подряд, первую уже выдали — отменяем только ту, что ещё не выдана
    if (p.issued) continue;
    add(p.src, p.ref, p.key);
    for (const d of p.dups || []) add(d.src, d.ref, p.key);
  }
  return [...new Set(out)];
}

/** Что с предоплатой — из формы: { mode, amount? }. Не ответили — осталась у компании: по правилам она не возвращается */
export function parseRefund(refund, prepaid) {
  const mode = ['kept', 'returned', 'partial'].includes(refund?.mode) ? refund.mode : 'kept';
  if (!(prepaid >= 1) || mode !== 'partial') return { mode };
  const amount = Math.round(Number(String(refund.amount ?? '').replace(/[\s,]/g, '')) || 0);
  if (!(amount > 0 && amount < prepaid)) throw new HttpError(400, 'bad_refund_amount');
  return { mode, amount };
}

const money = (n) => `${Math.round(n).toLocaleString('en-US')} thb`;
/** Строка о предоплате в сообщение группе — как у броней из «Операций» */
function prepaidLine(paid, refund) {
  if (!(paid >= 1) || !refund) return null;
  if (refund.mode === 'returned') return `Prepaid returned: ${money(paid)}`;
  if (refund.mode === 'partial') return `Prepaid returned: ${money(refund.amount)} · kept: ${money(paid - refund.amount)}`;
  return refund.mode === 'kept' ? `Prepaid kept by the company: ${money(paid)}` : null;
}

/**
 * Отменить бронь из отчёта группы: { no, wa, client } (бронь портала — через «Операции»).
 * refund — что с предоплатой ({ mode, amount }); keptAt — см. recordCancel
 */
export async function cancelBooking(id, code, comment, staff, now = Date.now(), { quiet = false, refund = null, keptAt = null } = {}) {
  const why = parseReason(code, comment);
  const c = dealById(id, now);
  if (!c || c.kind !== 'booking') throw new HttpError(404, 'not_found');
  if (c.state === 'cancelled') throw new HttpError(409, 'already_cancelled');
  if (!['planned', 'waiting', 'missed'].includes(c.state)) throw new HttpError(409, 'booking_closed');
  const last = c.parts[c.parts.length - 1];
  if (last.src !== 'group') throw new HttpError(409, 'use_ops_cancel');
  const paid = Math.round(bookingPaidThb(c, now));
  const refs = refsOfBooking(c);
  const refKey = `group:${last.ref}:${last.key}`;
  // Часть брони внесена в портале (смена статуса) — это событие тоже отменяем
  const undone = [];
  for (const ref of refs) {
    if (!ref.startsWith('portal:')) continue;
    const e = getEvent(Number(ref.slice(7)));
    if (e && !e.undone_at) { undoEvent(e.id, staff); undone.push(e.id); }
  }
  const vehicle = getVehicle(last.v.id);
  const model = vehicle ? (vehicle.clientModel || `${vehicle.brand || ''} ${vehicle.model || ''}`.trim()) : '';
  const no = noOf(c);
  const cancelId = recordCancel({ refKey, refs, plateKey: last.key, plate: last.v.plate, cardNo: no, from: c.parts.some((p) => p.issued) ? c.due : c.from, to: c.to,
    code: why.code, comment: why.comment, client: c.client, refund, keptAt }, staff, now);
  let gone = null;
  if (why.code === 'gone') {
    gone = await markClientGone({ cancelId, cardNo: no, plate: last.v.plate, model, from: c.from, to: c.to, prepaid: 0, client: c.client, reportId: last.ref }, staff, now)
      .catch((err) => { console.error(`Booking ${no || c.id}: CRM mark failed:`, err.message); return null; });
  }
  invalidateStatuses();
  invalidateDeals();
  invalidateFleet();
  resetProblemsCache();

  const span = [dm(c.from), dm(c.to)].filter(Boolean).join(' → ');
  const text = ['Cancelled', `#${last.v.plate} ${model}`.trim(), `Booking${span ? `: ${span}` : ''}${noOf(c, PFX_EN) ? ` · ${noOf(c, PFX_EN)}` : ''}`,
    prepaidLine(paid, refund), `Reason: ${reasonText(why.code, why.comment, 'en')}`, `${PORTAL_MARK}bc${cancelId} · ${who(staff)}]`].filter(Boolean).join('\n');
  // Аналитик по ответу «отменили» в группе — там уже сказали, второй «Cancelled» не пишем
  const wa = quiet ? { status: 'skipped' } : await postFleetEvent(text).catch((err) => ({ status: 'error', error: err.message }));
  console.log(`Booking ${no || c.id} (#${last.v.plate}) cancelled by ${staff.email}: ${why.code}`);
  return { no, wa: wa?.status || null, client: gone, cancelId, undone };
}

/** POST /api/staff/deal/cancel { id, reason, comment, refund?: { mode, amount } } — отменить бронь из отчёта группы */
export async function dealCancelRoute(staff, req, res) {
  if (!canFixDeals(staff)) throw new HttpError(403, 'read_only');
  const body = await readJson(req);
  const c = dealById(body.id, Date.now());
  const refund = c?.kind === 'booking' && c.state !== 'cancelled' ? parseRefund(body.refund, bookingPaidThb(c)) : null;
  sendJson(res, 200, { ok: true, ...(await cancelBooking(body.id, body.reason, body.comment, staff, Date.now(), { refund })) });
}
