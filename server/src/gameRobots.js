/**
 * ============================================================================
 * Роботы в «Игре»: ИИ-агенты, ИИ-боты и скрипт-боты
 * ============================================================================
 * Мир игры (game.js) спрашивает отсюда, кого из ИИ-сотрудников показать и что они
 * сделали, — так нет круговых импортов. Двигаются роботы только по фактам: тем же
 * записям, что в журнале «Персонала» (teamJournal.js → robotEvents). Нет записи —
 * робот стоит на месте. Решение владельца:
 *   - ИИ-боты и скрипт-боты видны всем сотрудникам, ИИ-агенты — только владельцу и админу;
 *   - агентам и инвесторам роботов не показываем (у них свой мир «Игры»);
 *   - действия с деньгами (Счетовод) — только тем, кому видна касса; переписки с
 *     клиентами (Консультант, Охранник) — тем, кому видны заявки;
 *   - стоимость в карточке робота и колонки «Лимит/мес» / «Потрачено» в панели — только
 *     владельцу и админу (и не в «смотреть как»), в долларах.
 *   GET /api/staff/game/robot?id=…&as=…&who=… — карточка робота: что сделал сегодня
 * ============================================================================
 */

import { AI_STAFF, aiRoster } from './team.js';
import { robotEvents } from './teamJournal.js';
import { guardPending } from './botGuard.js';
import { inspectorItems, inspectorOn } from './inspector.js';
import { observerStatus } from './journal/observer.js';
import { aiBotToday, aiBotMonth, aiBotsMonthUsd, aiBotSettings, aiMonth, aiSettings } from './itSettings.js';
import { ADMIN_ROLE } from './access.js';
import { roleOf } from './roles.js';
import { gameAllowed, gameScope, setRobotsProvider } from './game.js';
import { HttpError, sendJson } from './http.js';
import { bangkokDay } from './util.js';

const KM_CACHE_MS = 60 * 1000;
const isBoss = (staff) => roleOf(staff) === ADMIN_ROLE || roleOf(staff) === 'owner';

/** ИИ-агентов видят владелец и админ; в «смотреть как» — только глазами владельца или админа */
export const seesAgents = (staff, scope) => (scope.viewAs ? Boolean(scope.full) : isBoss(staff));

/** Действие робота видно этому сотруднику (по правам его роли) */
export function robotVisible(e, scope, agents) {
  if (String(e.robot).startsWith('head_')) return agents;
  if (e.robot === 'client' || e.robot === 'guard') return Boolean(scope.requests);
  if (e.robot === 'ledger') return Boolean(scope.cash);
  return true;
}

// Странный пробег у машины (Инспектор ⑤): над ней «⚠️», пока механик не разберёт. Список считается по парку — раз в минуту
let kmCache = null;
function kmWarnPlates(now) {
  if (kmCache && now - kmCache.at < KM_CACHE_MS && now >= kmCache.at) return kmCache.plates;
  let plates = [];
  if (!inspectorOn()) return plates; // Инспектор приостановлен — «⚠️» над машинами нет
  try {
    plates = [...new Set(inspectorItems(now).items.filter((x) => x.kind === 'kmwarn').map((x) => x.vehicle?.plate).filter(Boolean))];
  } catch (err) { console.error('Game robots: inspector list failed:', err.message); }
  kmCache = { at: now, plates };
  return plates;
}

/** Роботы для мира игры: кто стоит, их состояние и действия с sinceMs */
export async function robotsFor(staff, scope, sinceMs, now = Date.now()) {
  if (scope.outsider) return null;
  const agents = seesAgents(staff, scope);
  // Уволенных и ещё не построенных в Игре нет
  // Деньги на ИИ ($) — только владельцу и админу, не в «смотреть как»: свой лимит (0 — общий) и расход за месяц
  const spent = isBoss(staff) && !scope.viewAs ? aiBotsMonthUsd(now) : null;
  const list = aiRoster().filter((r) => r.status !== 'vacant' && r.status !== 'fired' && (agents || r.tier !== 'head'))
    .map(({ id, tier, dept, n, status, budget }) => {
      const out = { id, tier, dept, n, status, budget };
      if (spent) {
        const bot = AI_STAFF.find((d) => d.id === id)?.bot;
        out.money = bot ? { limitUsd: aiBotSettings(bot).budgetUsd, monthUsd: spent[bot] || 0 } : null;
      }
      return out;
    });
  const events = (await robotEvents(sinceMs, now)).filter((e) => robotVisible(e, scope, agents));
  const ob = observerStatus(now);
  return {
    list,
    // Итог за месяц: весь расход на ИИ (и тот, что не относится ни к одному сотруднику) и общий лимит из «Настроек»
    ...(spent ? { money: { monthUsd: aiMonth(now).usd, limitUsd: aiSettings().limitUsd } } : {}),
    guard: { held: scope.requests ? guardPending().length : 0 },
    kmwarn: kmWarnPlates(now),
    observer: { link: ob.configured ? ob.link : 'off' },
    events
  };
}

setRobotsProvider(robotsFor);

/** GET /api/staff/game/robot?id= — карточка робота: состояние и что он сделал сегодня */
export async function gameRobotRoute(staff, req, res, url) {
  if (!gameAllowed(staff)) throw new HttpError(403, 'forbidden');
  const id = String(url.searchParams.get('id') || '');
  const def = AI_STAFF.find((x) => x.id === id);
  if (!def) throw new HttpError(404, 'unknown_robot');
  const scope = await gameScope(staff, url.searchParams.get('as'), Number(url.searchParams.get('who')) || null);
  if (scope.outsider) throw new HttpError(403, 'forbidden');
  const agents = seesAgents(staff, scope);
  if (def.tier === 'head' && !agents) throw new HttpError(403, 'forbidden');
  const now = Date.now();
  const me = aiRoster().find((r) => r.id === id);
  if (!me || me.status === 'vacant' || me.status === 'fired') throw new HttpError(404, 'unknown_robot');
  const from = Date.parse(`${bangkokDay(now)}T00:00:00+07:00`) - 1;
  const events = (await robotEvents(from, now, 500)).filter((e) => e.robot === id && robotVisible(e, scope, agents));
  const counts = {};
  for (const e of events) counts[e.act] = (counts[e.act] || 0) + 1;
  const out = {
    id, tier: me.tier, dept: me.dept, n: me.n, status: me.status, budget: me.budget, counts,
    last: events.slice(0, 6).map(({ at, act, channel, plate, forId }) => ({ at, act, ...(channel ? { channel } : {}), ...(plate ? { plate } : {}), ...(forId ? { forId } : {}) }))
  };
  // Стоимость — только владельцу и админу (и не в «смотреть как»)
  if (def.bot && isBoss(staff) && !scope.viewAs) out.cost = { todayUsd: aiBotToday(def.bot, now).usd, monthUsd: aiBotMonth(def.bot, now).usd };
  if (id === 'observer') {
    const o = observerStatus(now);
    out.observer = { link: o.configured ? o.link : 'off', today: o.today?.received ?? 0, last: o.lastMessageAt || null };
  }
  if (id === 'guard') out.guard = { held: scope.requests ? guardPending().length : 0 };
  if (id === 'inspector') out.kmwarn = kmWarnPlates(now).length;
  sendJson(res, 200, out);
}
