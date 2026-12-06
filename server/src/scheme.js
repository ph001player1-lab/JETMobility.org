/**
 * ============================================================================
 * Вкладка «Схема» (владелец и админ): карта проекта как схема метро
 * ============================================================================
 *   GET /api/staff/scheme?range=hour|day|week
 * Счётчики станций за срок (metrics.js), вызовы с запуска сервера (по разнице
 * портал пускает по линиям точки — по одной на каждый новый вызов) и факты
 * о сервере и связях: версия, процессор, память, диск, трафик, база, копия,
 * подключены ли WhatsApp-бот и наблюдатель. Только замеры — ничего не угадываем.
 * ============================================================================
 */

import { HttpError, sendJson } from './http.js';
import { can } from './roles.js';
import { metricsSummary, metricsTotals } from './metrics.js';
import { collectServerReport } from './serverStats.js';
import { wabotStatus } from './wabot.js';
import { observerStatus } from './journal/observer.js';
import { lastBackup } from './backup.js';
import { telegramEnabled } from './telegram/api.js';
import { getStaffChatId } from './staff.js';
import { mailEnabled } from './mail.js';
import { wsEnabled } from './ws/api.js';
import { wsSyncStatus } from './ws/sync.js';

/** Факты о сервере и связях для станций без счётчиков */
export function schemeFacts(now = Date.now()) {
  const r = collectServerReport(now);
  const wb = wabotStatus(now);
  const ob = observerStatus(now);
  return {
    version: r.engine.version,
    startedAt: r.engine.startedAt,
    host: { cpu: r.host.cpu, memory: r.host.memory?.percent ?? null, disk: r.host.disk?.percent ?? null },
    traffic: r.traffic?.available ? { usedPercent: r.traffic.usedPercent ?? null } : null,
    dbBytes: r.engine.sizes?.database ?? null,
    lastBackup: lastBackup(),
    links: {
      telegram: { enabled: telegramEnabled, group: Boolean(getStaffChatId()) },
      wabot: { configured: wb.configured, connected: wb.connected, everLinked: Boolean(wb.lastOkAt) },
      observer: { configured: ob.configured, connected: ob.connected, everLinked: ob.everLinked, finance: Boolean(ob.financeGroupSubject) },
      mail: mailEnabled,
      ws: { enabled: wsEnabled, lastSyncAt: wsSyncStatus().lastSyncAt || null }
    },
    lamps: Object.fromEntries(r.lamps.map((l) => [l.id, l.level]))
  };
}

/** GET /api/staff/scheme */
export function schemeRoute(staff, req, res, url) {
  if (!can(staff, 'server.view')) throw new HttpError(403, 'admin_only');
  sendJson(res, 200, { ...metricsSummary(url.searchParams.get('range') || 'hour'), totals: metricsTotals(), facts: schemeFacts() });
}
