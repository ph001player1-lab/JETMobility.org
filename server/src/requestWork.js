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
import { onRequestTaken, onRequestHandedOver, refreshStaffMessage, noteInTgGroup } from './staff.js';
import { noteInWaGroup } from './wabot.js';
import { DIRECT_CHANNELS, setDirect, clearDirect, directOf } from './requestDirect.js';
import { staffByEmail, staffById, activeStaff, takerEmail, ADMIN_ROLE } from './access.js';
import { config } from './config.js';
import { can } from './roles.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { chatForRequest, holdChat } from './botChats.js';
import { pushHandover } from './push.js';

const q = {
  add: db.raw.prepare('INSERT INTO request_notes (request_id, at, by_email, by_name, kind, text) VALUES (?, ?, ?, ?, ?, ?)'),
  of: db.raw.prepare('SELECT * FROM request_notes WHERE request_id = ? ORDER BY id'),
  release: db.raw.prepare("UPDATE requests SET status = 'new', taken_by_id = NULL, taken_by_name = NULL, taken_at = NULL WHERE id = ? AND status = 'taken'"),
  // Передать: «взял» — новый сотрудник; время «взяли» прежнее (скорость ответа клиенту считается от него)
  assign: db.raw.prepare("UPDATE requests SET status = 'taken', taken_by_id = ?, taken_by_name = ?, taken_at = COALESCE(taken_at, ?) WHERE id = ? AND status = ?")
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

/**
 * Ответил клиенту в «Переписке» портала — значит взял: новая заявка, которую никто не взял,
 * становится его (как «Беру»). Клиенту второе сообщение «Вашей заявкой занимается…» не пишем —
 * ответ и так подписан именем. Уже взята, закрыта, в архиве — ничего не делаем (null).
 */
export async function takeByReply(id, staff) {
  const r = db.getRequest(Number(id));
  if (!r || r.status !== 'new' || r.archived_at || r.merged_into || r.channel === 'test') return null;
  if (!db.takeRequest(r.id, `portal:${staff.email}`, nameOf(staff))) return null;
  note(r.id, staff, 'take_chat');
  const taken = db.getRequest(r.id);
  console.log(`Request #${r.id} taken by «${nameOf(staff)}» (${staff.email}): replied in the portal chat`);
  await onRequestTaken(taken, 'portal', { tellClient: false });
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
export async function releaseFromPortal(id, staff, isBoss, { quiet = false } = {}) {
  const r = requestOrFail(id);
  if (r.status !== 'taken') throw new WorkError('not_taken');
  if (!isBoss && r.taken_by_id !== `portal:${staff.email}` && r.taken_by_name !== nameOf(staff)) throw new WorkError('not_yours');
  q.release.run(r.id);
  note(r.id, staff, 'release', r.taken_by_name ? `был(а): ${r.taken_by_name}` : null);
  const fresh = db.getRequest(r.id);
  console.log(`Request #${r.id} returned to new by «${nameOf(staff)}» (portal)`);
  const text = g('wa.releasedInPortal', { id: r.id, name: nameOf(staff) });
  await refreshStaffMessage(fresh).catch((err) => console.error('Telegram card refresh failed:', err.message));
  // ИИ-диспетчер возвращает заявку боту: группам это знать не нужно
  if (quiet) return fresh;
  await noteInWaGroup(fresh, text).catch((err) => console.error('WhatsApp group note failed:', err.message));
  await noteInTgGroup(fresh, text).catch((err) => console.error('Telegram group note failed:', err.message));
  return fresh;
}

const low = (s) => String(s || '').trim().toLowerCase();
const clean = (s) => String(s || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();

/** Ведёт ли сотрудник эту заявку (взял в портале, в группе Telegram или WhatsApp) */
export function isLeader(r, staff) {
  if (!r || r.status !== 'taken' || !staff) return false;
  if (r.taken_by_id === `portal:${staff.email}` || (Boolean(staff.name) && r.taken_by_name === nameOf(staff))) return true;
  const email = takerEmail(r.taken_by_id, r.taken_by_name);
  return Boolean(email) && low(email) === low(staff.email);
}

/** Сотрудник из «Доступов» как вошедший в портал (для прав) */
const asStaff = (s) => ({ email: s.email, name: s.name, role: s.roleId });
/** Может вести заявки: открыты «Заявки» или админ и владелец */
const mayLead = (s) => Boolean(s?.email) && (isOwnerOrAdmin(s) || can(s, 'requests.view'));

/**
 * Кому можно передать заявку: активные сотрудники с почтой (входят в портал), у кого открыты
 * «Заявки», и админ с владельцем. Сам сотрудник — с пометкой me (в «Доступах» его может не быть).
 */
export function handoverTeam(staff) {
  const rows = activeStaff();
  const out = rows.filter((s) => mayLead(asStaff(s)))
    .map((s) => ({ id: s.id, name: s.name || s.email, me: low(s.email) === low(staff.email) }));
  // Главные админы из настроек сервера (их может не быть в «Доступах»): почту не показываем
  mainAdmins().forEach((a, i) => {
    if (!rows.some((s) => low(s.email) === low(a.email))) out.push({ id: `admin${i}`, name: ADMIN_LABEL, me: low(a.email) === low(staff.email) });
  });
  if (!out.some((x) => x.me)) out.push({ id: 'me', name: nameOf(staff), me: true });
  return out.sort((a, b) => Number(b.me) - Number(a.me) || a.name.localeCompare(b.name));
}

const ADMIN_LABEL = 'Админ';
const mainAdmins = () => (config.staff.extraEmails || []).map((email) => ({ email, name: ADMIN_LABEL, role: ADMIN_ROLE }));

/** Кому передаём: 'me' — себе, 'adminN' — главный админ из настроек, число — сотрудник из «Доступов» */
function targetOf(to, staff) {
  if (to === 'me' || to === 'self') return { email: staff.email, name: nameOf(staff), role: staff.role };
  const m = /^admin(\d+)$/.exec(String(to || ''));
  if (m) return mainAdmins()[Number(m[1])] || null;
  const s = staffById(Number(to));
  return s && s.active ? asStaff(s) : null;
}

/**
 * «🤝 Передать» { to, comment, tell }: заявку ведёт другой сотрудник. Передать может тот, кто её ведёт;
 * владелец и админ — любую (и новую — сразу назначить), в том числе себе (to: 'me').
 *   — заявка, разговор с клиентом (бот молчит, ответы клиента — новому) и уведомления — новому;
 *   — в карточке: «Джеки → Николай: комментарий»; в группах — кто теперь ведёт;
 *   — клиенту (tell) — одно сообщение от бота: «Теперь вашей заявкой занимается менеджер Николай»;
 *   — вёл с личного номера — отметка снимается: у клиента нет номера нового сотрудника.
 * Возвращает { request, told, directWas }.
 */
export async function handoverRequest(id, staff, body, isBoss) {
  const r = requestOrFail(id);
  if (r.merged_into || r.archived_at) throw new WorkError('archived');
  if (r.status !== 'taken' && r.status !== 'new') throw new WorkError('changed');
  if (!isBoss && !isLeader(r, staff)) throw new WorkError('not_yours');
  const target = targetOf(body.to, staff);
  if (!target || !mayLead(target)) throw new WorkError('bad_target');
  if (isLeader(r, target)) throw new WorkError('same');
  const comment = clean(body.comment).slice(0, 500);
  const fromName = r.status === 'taken' ? r.taken_by_name || '' : '';
  const fromEmail = r.status === 'taken' ? takerEmail(r.taken_by_id, r.taken_by_name) : null;
  const toName = String(target.name || target.email).slice(0, 80);
  if (!q.assign.run(`portal:${target.email}`, toName, new Date().toISOString(), r.id, r.status).changes) throw new WorkError('changed');
  note(r.id, staff, 'handover', `${fromName || '—'} → ${toName}${comment ? `: ${comment}` : ''}`);
  // Вёл с личного номера — у клиента нет номера нового сотрудника: отметку снимаем
  const direct = directOf(r.id);
  let directWas = null;
  if (direct && low(direct.byEmail) !== low(target.email)) {
    clearDirect(r.id);
    note(r.id, staff, 'direct_off');
    directWas = direct;
  }
  const fresh = db.getRequest(r.id);
  // Разговор с клиентом — новому: бот молчит 2 часа, ответы клиента — ему
  const chat = chatForRequest(fresh);
  if (chat) holdChat(chat.chat_key, target);
  console.log(`Request #${r.id} handed over: «${fromName || 'new'}» → «${toName}» by «${nameOf(staff)}» (portal)`);
  const { told } = await onRequestHandedOver(fresh, { by: nameOf(staff), tell: body.tell !== false, wasNew: r.status === 'new' });
  pushHandover(fresh, { to: target.email, from: fromEmail, by: staff.email, byName: nameOf(staff), comment })
    .catch((err) => console.error(`Request #${r.id}: handover push failed:`, err.message));
  return { request: fresh, told, directWas };
}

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
    const wa = String(staff.loginWhatsapp || staffByEmail(staff.email)?.whatsapp || '').replace(/\D/g, '');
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
