/**
 * ============================================================================
 * Код брони с сайта (JM-XXXXX) в портале — решение владельца 17.12
 * ============================================================================
 * Клиент выбирает на сайте модель, даты, доставку и отправляет бронь в WhatsApp или Telegram с кодом
 * (siteDrafts.js). Код сам по себе в заявку не записывался — его не было видно ни в карточке, ни в шапке
 * переписки, и поиск по нему ничего не находил. Теперь:
 *  - у заявки «🌐 С сайта · JM-XXXXX» и что клиент выбрал (staffPortal.js, botsPortal.js);
 *  - поиск в «Заявках» находит заявку по коду; код, по которому заявки нет, — черновик (siteCodeLookup);
 *  - клиент назвал код по телефону или на личный номер — «Создать заявку» из черновика (requestFromCode).
 *    Клиенту с номера компании при этом ничего не пишем: первым пишет только клиент (CLAUDE.md).
 * ============================================================================
 */

import * as db from './db.js';
import { g } from './groupTexts.js';
import { draftByCode, draftBrief, claimDraft, codeOfQuery } from './siteDrafts.js';
import { placeSiteRequest, attachCombo } from './requestMerge.js';
import { onRequestTaken } from './staff.js';
import { HttpError } from './http.js';

const q = {
  note: db.raw.prepare('INSERT INTO request_notes (request_id, at, by_email, by_name, kind, text) VALUES (?, ?, ?, ?, ?, ?)')
};

const nameOf = (staff) => String(staff?.name || staff?.email || '').slice(0, 80);

/** Черновик по коду из поиска: что выбрал клиент и где он сейчас (заявка #N или «не отправил»); нет — null */
export function siteCodeLookup(text) {
  const code = codeOfQuery(text);
  if (!code) return null;
  const d = draftByCode(code);
  if (!d) return { code: `JM-${code}`, found: false };
  const brief = draftBrief(d);
  const r = d.requestId ? db.getRequest(d.requestId) : null;
  return { ...brief, found: true, fresh: d.fresh, request: r ? { id: r.id, status: r.status, takenBy: r.taken_by_name || null, archived: Boolean(r.archived_at) } : null };
}

/**
 * «Создать заявку» из черновика: клиент назвал код не в переписке с номером компании.
 * body: { code, name, phone } — имя и телефон (или ник) со слов клиента; заявка — на сотрудника, который создал.
 * Ошибки: bad_code, not_found, already_used (заявка уже есть — её номер), contact_required
 */
export async function requestFromCode(staff, body) {
  const code = codeOfQuery(body?.code);
  if (!code) throw new HttpError(400, 'bad_code');
  const d = draftByCode(code);
  if (!d) throw new HttpError(404, 'not_found');
  if (d.claimedAt) throw Object.assign(new HttpError(409, 'already_used'), { requestId: d.requestId || null });
  const name = String(body?.name || '').trim().slice(0, 80);
  const contact = String(body?.phone || '').trim().slice(0, 64);
  const nick = /^@\w{3,32}$/.test(contact) ? contact.slice(1) : null;
  const digits = contact.replace(/\D/g, '');
  const phone = nick ? null : digits.length >= 7 && digits.length <= 15 ? contact : null;
  if (!name || (!phone && !nick)) throw new HttpError(400, 'contact_required');
  const x = d.data || {};
  const question = x.kind === 'question';
  const placed = await placeSiteRequest({ channel: 'site', phone, username: nick }, {
    channel: 'site',
    clientName: name,
    clientPhone: phone,
    clientUsername: nick,
    kind: question ? 'question' : null,
    vehicleType: question ? null : x.type || null,
    dateFrom: question ? null : x.from || null,
    dateTo: question ? null : x.to || null,
    model: question ? null : x.model || null,
    estimateThb: x.estimateThb || null,
    freeUnits: x.freeUnits || null,
    comment: x.message || null,
    stay: x.stay || null,
    handover: x.handover || null,
    handoverTime: x.handoverTime || null,
    lang: x.lang || null,
    sourceRef: x.sourceRef || null,
    siteHost: x.host || null
  });
  const request = placed.request;
  // Комбо, выбранное на сайте, — в заявку (как у бота по коду)
  if (!question) attachCombo(request, x.combo);
  if (!claimDraft(code, { chatKey: null, channel: 'site', requestId: request.id })) throw Object.assign(new HttpError(409, 'already_used'), { requestId: draftByCode(code)?.requestId || null });
  q.note.run(request.id, new Date().toISOString(), null, 'Бот', 'bot', g('merge.siteCodeNote', { code: `JM-${code}`, name: nameOf(staff) }));
  await placed.post();
  // Заявка — того, кто её создал: он уже говорит с клиентом. Клиенту «вашей заявкой занимается…» не пишем —
  // переписки с номером компании нет
  const fresh = db.getRequest(request.id);
  if (fresh?.status === 'new' && db.takeRequest(request.id, `portal:${staff.email}`, nameOf(staff))) {
    q.note.run(request.id, new Date().toISOString(), staff.email || null, nameOf(staff), 'take', null);
    await onRequestTaken(db.getRequest(request.id), 'portal', { tellClient: false }).catch((err) => console.error(`Request #${request.id}: take notice failed:`, err.message));
  }
  console.log(`Request #${request.id} created from site code JM-${code} by «${nameOf(staff)}» (${placed.how})`);
  return { id: request.id, how: placed.how };
}
