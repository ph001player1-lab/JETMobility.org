/**
 * ============================================================================
 * Заявки из портала: взять в работу, «не могу», вернуть в новые, комментарий
 * ============================================================================
 * Раньше заявку брали только в группах (WhatsApp «+», кнопка в Telegram).
 * Теперь — и из портала (с компьютера и телефона). Взяли в портале — бот пишет
 * в группу WhatsApp и в группу Telegram ответом на карточку («взял(а) … (в
 * портале)»), карточка Telegram обновляется, клиенту приходит, кто им занимается.
 * Комментарии и действия — в request_notes (видно в карточке заявки).
 * ============================================================================
 */

import * as db from './db.js';
import { g } from './groupTexts.js';
import { onRequestTaken, refreshStaffMessage, noteInTgGroup } from './staff.js';
import { noteInWaGroup } from './wabot.js';
import { DIRECT_CHANNELS, setDirect, clearDirect, directOf } from './requestDirect.js';
import { staffByEmail } from './access.js';

db.raw.exec(`
  CREATE TABLE IF NOT EXISTS request_notes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id  INTEGER NOT NULL,
    at          TEXT NOT NULL,
    by_email    TEXT,
    by_name     TEXT,
    kind        TEXT NOT NULL,
    text        TEXT
  );
  CREATE INDEX IF NOT EXISTS request_notes_req ON request_notes (request_id);
`);

const q = {
  add: db.raw.prepare('INSERT INTO request_notes (request_id, at, by_email, by_name, kind, text) VALUES (?, ?, ?, ?, ?, ?)'),
  of: db.raw.prepare('SELECT * FROM request_notes WHERE request_id = ? ORDER BY id'),
  release: db.raw.prepare("UPDATE requests SET status = 'new', taken_by_id = NULL, taken_by_name = NULL, taken_at = NULL WHERE id = ? AND status = 'taken'")
};

export class WorkError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const nameOf = (staff) => String(staff.name || staff.email || '').slice(0, 80);
const note = (id, staff, kind, text = null) => q.add.run(Number(id), new Date().toISOString(), staff.email || null, nameOf(staff), kind, text);
const notesView = (r) => ({ id: r.id, at: r.at, by: r.by_name || r.by_email, kind: r.kind, text: r.text || '' });

/** Комментарии и действия по заявке (по порядку) */
export const notesOf = (id) => q.of.all(Number(id)).map(notesView);

function requestOrFail(id) {
  const r = db.getRequest(Number(id));
  if (!r || r.channel === 'test') throw new WorkError('not_found');
  return r;
}

/** Взять в работу из портала: та же запись, что в группах; в группы — сообщение «взял(а) … (в портале)» */
export async function takeFromPortal(id, staff) {
  const r = requestOrFail(id);
  if (!db.takeRequest(r.id, `portal:${staff.email}`, nameOf(staff))) {
    const cur = db.getRequest(r.id);
    throw Object.assign(new WorkError('already_taken'), { by: cur?.taken_by_name || null });
  }
  note(r.id, staff, 'take');
  const taken = db.getRequest(r.id);
  console.log(`Request #${r.id} taken in the portal by «${nameOf(staff)}» (${staff.email})`);
  await onRequestTaken(taken, 'portal');
  return taken;
}

/** «Не могу взять» — как «-14» в группе: имя в списке «не могут», в группы — коротко */
export async function declineFromPortal(id, staff) {
  const r = requestOrFail(id);
  if (r.status !== 'new') throw new WorkError('not_new');
  const updated = db.addDecline(r.id, nameOf(staff));
  note(r.id, staff, 'decline');
  console.log(`Request #${r.id}: «${nameOf(staff)}» can't take it (portal)`);
  await refreshStaffMessage(updated).catch((err) => console.error('Telegram card refresh failed:', err.message));
  await noteInWaGroup(updated, g('wa.declinedInPortal', { id: r.id, name: nameOf(staff) })).catch((err) => console.error('WhatsApp group note failed:', err.message));
  return updated;
}

/** Вернуть в новые (взяли по ошибке): тот, кто взял, или админ/владелец */
export async function releaseFromPortal(id, staff, isBoss) {
  const r = requestOrFail(id);
  if (r.status !== 'taken') throw new WorkError('not_taken');
  if (!isBoss && r.taken_by_id !== `portal:${staff.email}` && r.taken_by_name !== nameOf(staff)) throw new WorkError('not_yours');
  q.release.run(r.id);
  note(r.id, staff, 'release', r.taken_by_name ? `был(а): ${r.taken_by_name}` : null);
  const fresh = db.getRequest(r.id);
  console.log(`Request #${r.id} returned to new by «${nameOf(staff)}» (portal)`);
  const text = g('wa.releasedInPortal', { id: r.id, name: nameOf(staff) });
  await refreshStaffMessage(fresh).catch((err) => console.error('Telegram card refresh failed:', err.message));
  await noteInWaGroup(fresh, text).catch((err) => console.error('WhatsApp group note failed:', err.message));
  await noteInTgGroup(fresh, text).catch((err) => console.error('Telegram group note failed:', err.message));
  return fresh;
}

const low = (s) => String(s || '').trim().toLowerCase();
const clean = (s) => String(s || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();

/**
 * «📱 Веду с личного номера»: менеджер говорит с клиентом со своего WhatsApp, Telegram или по телефону.
 * Отметить может тот, кто взял заявку (или владелец и админ); снять — он же, кто отметил, или владелец и админ.
 * Номер не указали — берём WhatsApp сотрудника из «Доступов»
 */
export function directRequest(id, staff, body, isBoss) {
  const r = requestOrFail(id);
  const mine = r.taken_by_id === `portal:${staff.email}` || (Boolean(staff.name) && r.taken_by_name === nameOf(staff));
  if (body.off) {
    const cur = directOf(r.id);
    if (!cur) return null;
    if (!isBoss && !mine && low(cur.byEmail) !== low(staff.email)) throw new WorkError('not_yours');
    clearDirect(r.id);
    note(r.id, staff, 'direct_off');
    console.log(`Request #${r.id}: back to the bot chat («${nameOf(staff)}»)`);
    return null;
  }
  if (r.status !== 'taken') throw new WorkError('take_first');
  if (!mine && !isBoss) throw new WorkError('not_yours');
  const channel = DIRECT_CHANNELS.includes(body.channel) ? body.channel : null;
  if (!channel) throw new WorkError('bad_channel');
  let contact = clean(body.contact).slice(0, 60);
  if (!contact && channel !== 'telegram') {
    const wa = String(staffByEmail(staff.email)?.whatsapp || '').replace(/\D/g, '');
    if (wa) contact = `+${wa}`;
  }
  const d = setDirect(r.id, { channel, contact }, staff);
  note(r.id, staff, 'direct', [channel, contact].filter(Boolean).join(': '));
  console.log(`Request #${r.id}: «${nameOf(staff)}» talks to the client directly (${channel})`);
  return d;
}

/** Комментарий к заявке (видно в портале, в карточке заявки) */
export function commentRequest(id, staff, text) {
  const r = requestOrFail(id);
  const clean = String(text || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, 2000);
  if (!clean) throw new WorkError('empty');
  note(r.id, staff, 'comment', clean);
  return notesOf(r.id);
}
