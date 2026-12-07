/**
 * ============================================================================
 * Внешность персонажей в «Игре»
 * ============================================================================
 * Каждый сотрудник может настроить своего человечка: фигура (мужская или женская),
 * цвет кожи, цвет и длина волос, цвет одежды. Владелец и админ меняют любого.
 * Не настроено — игра подбирает сама (по номеру сотрудника, одежда — цвет роли).
 * Хранится в «Доступах» (access_staff.avatar).
 *
 *   GET  /api/staff/avatars             — кого можно настроить: { me, all, list: [{ id, name, role, avatar }] }
 *   POST /api/staff/avatar { id, avatar } — сохранить (avatar: null — снова «как подберёт игра»)
 * ============================================================================
 */

import { HttpError, sendJson, readJson } from './http.js';
import { activeStaff, setStaffAvatar } from './access.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { gameRole } from './game.js';

export const BODIES = ['m', 'f'];
export const HAIR_LENGTHS = ['short', 'medium', 'long', 'none'];
const HEX = /^#[0-9a-f]{6}$/i;

/** Проверенная внешность или null (пусто / неверно) */
export function cleanAvatar(input) {
  if (!input || typeof input !== 'object') return null;
  const out = {
    body: BODIES.includes(input.body) ? input.body : 'm',
    hairLen: HAIR_LENGTHS.includes(input.hairLen) ? input.hairLen : (input.body === 'f' ? 'long' : 'short')
  };
  for (const k of ['skin', 'hair', 'shirt']) if (HEX.test(String(input[k] || ''))) out[k] = String(input[k]).toLowerCase();
  return out;
}

/** Сотрудники с человечком в игре (у агента, инвестора и «просмотра» его нет) */
const players = () => activeStaff().map((s) => ({ ...s, gameRole: gameRole(s.roleId) })).filter((s) => s.gameRole);

/** GET /api/staff/avatars */
export async function avatarsGet(staff, req, res) {
  const all = isOwnerOrAdmin(staff);
  const me = staff.staffId || null;
  const list = players().filter((s) => all || s.id === me)
    .map((s) => ({ id: s.id, name: s.name, role: s.gameRole, avatar: s.avatar || null }));
  sendJson(res, 200, { me: list.some((s) => s.id === me) ? me : null, all, list });
}

/** POST /api/staff/avatar { id, avatar } */
export async function avatarSave(staff, req, res) {
  if (staff.readOnly) throw new HttpError(403, 'read_only');
  const body = await readJson(req);
  const id = Number(body.id) || 0;
  const target = players().find((s) => s.id === id);
  if (!target) throw new HttpError(404, 'not_found');
  if (target.id !== staff.staffId && !isOwnerOrAdmin(staff)) throw new HttpError(403, 'not_yours');
  const avatar = body.avatar === null ? null : cleanAvatar(body.avatar);
  if (body.avatar !== null && !avatar) throw new HttpError(400, 'bad_avatar');
  setStaffAvatar(id, avatar, staff.email || staff.name || 'staff');
  sendJson(res, 200, { ok: true, id, avatar });
}
