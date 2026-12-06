/**
 * ============================================================================
 * Присутствие в портале — для «живой» игры (только в памяти, без базы)
 * ============================================================================
 * Портал с каждым своим запросом отдаёт короткий заголовок X-Staff-Pulse:
 *   d=pc|phone — устройство (по экрану и пальцу/мыши);
 *   v=1|0      — вкладка портала на экране или свёрнута;
 *   i=секунды  — сколько прошло с последнего касания, клика, клавиши;
 *   t=раздел   — какая вкладка портала открыта (видят только владелец и админ);
 *   o=вид:id   — открыта «＋ Операция»: какой вид и с какой техникой.
 * Если запросов не было 25 с — портал шлёт POST /api/staff/pulse (раз в 30 с,
 * только пока вкладка на экране). Ничего не пишется на диск: после перезапуска
 * сервера присутствие появится снова через полминуты.
 * Игра (game.js) по этим данным решает: человек за ПК, с телефоном, читает
 * экран, ждёт или его нет.
 * ============================================================================
 */

// Пульс старше 15 минут — уже не присутствие (закрыли вкладку, выключили телефон)
const TTL_MS = 15 * 60000;
const DEVICES = ['pc', 'phone'];
const TAB_RE = /^[a-z][a-z0-9_-]{0,23}$/;
const OP_RE = /^[a-z_]{1,20}$/;

const store = new Map(); // почта → { pc, phone }

const low = (s) => String(s || '').trim().toLowerCase();
// День по Пхукету (UTC+7): первое касание дня — начало работы в портале
const bkkDay = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);

/** Разбор заголовка; чужое или битое — null */
export function parsePulse(header) {
  const raw = String(header || '');
  if (!raw || raw.length > 200) return null;
  const f = {};
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) f[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  if (!DEVICES.includes(f.d)) return null;
  const idle = Number(f.i);
  let op = null;
  if (f.o) {
    const [kind, id] = f.o.split(':');
    if (OP_RE.test(kind)) op = { kind, vehicleId: /^\d{1,9}$/.test(id || '') ? Number(id) : null };
  }
  return {
    dev: f.d,
    vis: f.v === '1',
    idleSec: Number.isFinite(idle) ? Math.min(Math.max(Math.round(idle), 0), 86400) : 86400,
    tab: TAB_RE.test(f.t || '') ? f.t : null,
    op
  };
}

/** Отметить пульс сотрудника (после входа в портал); true — принят */
export function notePulse(email, header, now = Date.now()) {
  const key = low(email);
  const p = key ? parsePulse(header) : null;
  if (!p) return false;
  const rec = store.get(key) || {};
  const prev = rec[p.dev];
  const opKey = p.op ? `${p.op.kind}:${p.op.vehicleId || ''}` : '';
  // касание — не раньше прошлого известного (часы телефона и задержки сети не откатывают его назад)
  const inputAt = Math.max(now - p.idleSec * 1000, prev?.inputAt || 0);
  if (rec.firstDay !== bkkDay(inputAt) || inputAt < rec.firstInputAt) { rec.firstDay = bkkDay(inputAt); rec.firstInputAt = inputAt; }
  rec[p.dev] = {
    at: now,
    vis: p.vis,
    inputAt,
    tab: p.tab,
    op: p.op,
    // с какого момента открыта эта операция (та же — время не сбрасываем)
    opAt: p.op ? (prev?.opKey === opKey && prev.opAt ? prev.opAt : now) : null,
    opKey
  };
  store.set(key, rec);
  return true;
}

/**
 * Присутствие сейчас: устройство с самым свежим касанием (пульс не старше 15 минут) или null.
 * { dev, at, vis, inputAt, tab, op, opAt, firstInputAt } — firstInputAt: первое касание за день
 */
export function presenceOf(email, now = Date.now()) {
  const rec = store.get(low(email));
  if (!rec) return null;
  let best = null;
  for (const dev of DEVICES) {
    const e = rec[dev];
    if (!e || now - e.at > TTL_MS) continue;
    if (!best || e.inputAt > best.inputAt || (e.inputAt === best.inputAt && e.at > best.at)) best = { dev, ...e };
  }
  return best && { ...best, firstInputAt: rec.firstDay === bkkDay(best.inputAt) ? rec.firstInputAt : best.inputAt };
}

/** Для тестов: забыть всех */
export function _resetPresence() {
  store.clear();
}
