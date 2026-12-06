/**
 * ============================================================================
 * «Игра»: расстановка блоков на экране компьютера
 * ============================================================================
 * Блоки: top — часы и кнопки, inbox — карточки «Входящих», panel — рабочее место
 * (команда, лента), side — блоки слева, dash — приборы и кнопки внизу.
 * Сотрудник расставляет их под себя (кнопка ✥ в «Игре») — раскладка своя для
 * каждой роли, которую он смотрит (админ при «смотреть как» — отдельно).
 * Админ и владелец могут сделать свою раскладку стандартом роли: её видят все
 * с этой ролью, пока не расставят по-своему. На телефоне блоки не двигаются.
 *
 * Раскладка: { W, H, b: { top: [x, y, w, h], … } } — в точках при экране W×H;
 * на другом экране каждая сторона блока держится за ближний край игры.
 * ============================================================================
 */

import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';

export const LAYOUT_BLOCKS = ['top', 'inbox', 'panel', 'side', 'dash'];
const ROLES = ['admin', 'owner', 'manager', 'finance', 'service', 'delivery', 'agent', 'investor', 'marketing', 'viewer'];

const q = {
  get: db.raw.prepare('SELECT layout FROM game_layouts WHERE owner = ? AND role = ?'),
  set: db.raw.prepare(`INSERT INTO game_layouts (owner, role, layout, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(owner, role) DO UPDATE SET layout = excluded.layout, updated_at = excluded.updated_at, updated_by = excluded.updated_by`),
  drop: db.raw.prepare('DELETE FROM game_layouts WHERE owner = ? AND role = ?')
};

const mineKey = (email) => `staff:${String(email || '').toLowerCase()}`;
const roleKey = 'role';

/** Проверить и привести раскладку к виду { W, H, b } (null — «как было») */
export function normLayout(input) {
  if (input === null || input === undefined) return null;
  const int = (v, max) => {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n) || n < 0 || n > max) throw new HttpError(400, 'bad_layout');
    return n;
  };
  if (typeof input !== 'object' || typeof input.b !== 'object' || !input.b) throw new HttpError(400, 'bad_layout');
  const W = int(input.W, 10000), H = int(input.H, 10000);
  if (W < 300 || H < 200) throw new HttpError(400, 'bad_layout');
  const b = {};
  for (const id of LAYOUT_BLOCKS) {
    const r = input.b[id];
    if (r === undefined || r === null) continue;
    if (!Array.isArray(r) || r.length !== 4) throw new HttpError(400, 'bad_layout');
    b[id] = [int(r[0], 10000), int(r[1], 10000), int(r[2], 10000), int(r[3], 10000)];
  }
  if (!Object.keys(b).length) throw new HttpError(400, 'bad_layout');
  return { W, H, b };
}

const read = (owner, role) => {
  try { return normLayout(JSON.parse(q.get.get(owner, role)?.layout || 'null')); } catch { return null; }
};

/** Для ответа «Игры»: своя раскладка этой роли и стандарт роли */
export function layoutsFor(staff, role) {
  return { mine: read(mineKey(staff.email), role), role: read(roleKey, role) };
}

function write(owner, role, layout, by) {
  if (layout) q.set.run(owner, role, JSON.stringify(layout), new Date().toISOString(), by);
  else q.drop.run(owner, role);
}

const roleOrThrow = (role) => {
  if (!ROLES.includes(role)) throw new HttpError(400, 'bad_role');
  return role;
};

/** POST /api/staff/game/layout { role, layout } — своя раскладка (layout: null — «как было») */
export async function saveMyLayout(staff, req, res, { allowed }) {
  const body = await readJson(req);
  const role = roleOrThrow(String(body.role || ''));
  if (!allowed(role)) throw new HttpError(403, 'forbidden');
  write(mineKey(staff.email), role, normLayout(body.layout), staff.email);
  sendJson(res, 200, { ok: true, layout: layoutsFor(staff, role) });
}

/** POST /api/staff/game/layout/role { role, layout } — стандарт роли (только админ и владелец) */
export async function saveRoleLayout(staff, req, res, { boss }) {
  if (!boss) throw new HttpError(403, 'admin_only');
  const body = await readJson(req);
  const role = roleOrThrow(String(body.role || ''));
  const layout = normLayout(body.layout);
  write(roleKey, role, layout, staff.email);
  if (layout) console.log(`Game: ${staff.email} saved the default layout for role ${role}`);
  sendJson(res, 200, { ok: true, layout: layoutsFor(staff, role) });
}
