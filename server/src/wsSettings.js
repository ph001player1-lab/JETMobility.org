/**
 * «🔌 Связь» → «Автопрокат»: галочка «Не сверять с Автопрокатом» (владелец и админ).
 * Включена — статусы, календарь, бот и сайт только из портала и рабочей группы; проверок «портал или
 * Автопрокат», блока «🔄 Ждём Автопрокат», сверки аренд «только в Автопрокате» нет. Данные Автопроката
 * загружаются и дальше и не удаляются: сняли галочку — всё как было.
 * Счётчик «Есть только в Автопрокате»: брони и аренды, которых нет в портале, — пока он не 0, галочку
 * ставить рано (бот и сайт будут считать эту технику свободной).
 */
import * as db from './db.js';
import { HttpError, sendJson, readJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { wsEnabled } from './ws/api.js';
import { wsSyncStatus, wsCompareOn, WS_COMPARE_KEY, getWsSnapshotRaw } from './ws/sync.js';
import { wsOnlyPlan, invalidateFleet } from './fleet.js';
import { invalidateStatuses } from './vehicleStatus.js';
import { nowIso } from './util.js';

const WHO_KEY = 'ws.compare.by';

/** Брони и аренды только в Автопрокате (сколько и первые 30) — и при выключенной сверке */
export async function wsOnlySummary() {
  const list = await wsOnlyPlan(getWsSnapshotRaw()).catch(() => []);
  return { n: list.length, list: list.slice(0, 30) };
}

/** GET|POST /api/staff/settings/ws { compare: true|false } */
export async function wsSettingsRoute(staff, req, res) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_or_admin');
  if (req.method === 'POST') {
    const body = await readJson(req);
    if (typeof body.compare !== 'boolean') throw new HttpError(400, 'bad_compare');
    if (body.compare !== wsCompareOn()) {
      db.setSetting(WS_COMPARE_KEY, body.compare ? 'on' : 'off');
      db.setSetting(WHO_KEY, JSON.stringify({ by: staff.name || staff.email, email: staff.email, at: nowIso() }));
      invalidateStatuses();
      invalidateFleet();
      const { resetProblemsCache } = await import('./dashboard.js');
      resetProblemsCache();
      console.log(`Avtoprokat compare ${body.compare ? 'ON' : 'OFF'} by ${staff.email}`);
    }
  }
  const sync = wsSyncStatus();
  let who = null;
  try { who = JSON.parse(db.getSetting(WHO_KEY) || 'null'); } catch { who = null; }
  sendJson(res, 200, {
    enabled: wsEnabled, compare: wsCompareOn(), lastSyncAt: sync.lastSyncAt || null, error: sync.error || null,
    changedBy: who?.by || null, changedAt: who?.at || null, onlyWs: await wsOnlySummary()
  });
}
