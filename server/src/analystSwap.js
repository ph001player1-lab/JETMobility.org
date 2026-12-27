/**
 * ============================================================================
 * 🔎 Аналитик ⑦: пересадка и сервис (решение владельца 28.12)
 * ============================================================================
 * Клиента пересадили на другую машину, а первая пошла в сервис — раньше портал показывал её «свободна».
 *  - swap_service — в отчёте о пересадке сказано, что первая машина идёт в сервис (journal/swapText.js): ставит ей
 *    «в сервисе» сам. Срок — названный в фразе, иначе примерный: до конца аренды клиента, но не позже дня перед
 *    ближайшей бронью этой машины; срока аренды нет — 3 дня. Пройдёт — «Обзор» покажет, что ремонт затянулся;
 *  - swap_back — на машину в сервисе пересадили клиента: ремонт закончен (обычно деньги при пересадке не берут,
 *    поэтому правило «выдали и получили деньги» её не видит).
 * Только портал и рабочая группа: Автопрокат здесь не смотрим. Человек уже сделал с машиной что-то после пересадки —
 * правило молчит. Отменённое в «Журнале» само не повторяется.
 * Комбо (клиент заранее берёт несколько машин по очереди) сервисом не считается: такой фразы в его отчётах нет.
 * ============================================================================
 */
import * as db from './db.js';
import { DAY_MS } from './util.js';
import { plateKey } from './fleet.js';
import { vehicleByPlate } from './fleetStore.js';
import { statusHistories, repairStarts } from './vehicleStatus.js';
import { serviceDoneFor, parseDate } from './journal/parse.js';
import { swapService } from './journal/swapText.js';
import { todayIso } from './dates.js';

export const SWAP_RULES = { swap_service: 94, swap_back: 94 };
const FRESH_MS = 7 * DAY_MS;    // пересадка старше — машина уже давно не там
const BACK_MS = 14 * DAY_MS;
const NO_TERM_DAYS = 3;
const BKK_MS = 7 * 3600000;

let Q = null;
const q = () => Q || (Q = {
  swapDone: db.raw.prepare("SELECT json_extract(data, '$.ts') ts FROM analyst_actions WHERE rule = 'swap_service' AND state = 'applied' AND target = ? ORDER BY id DESC LIMIT 1"),
  swaps: db.raw.prepare(`SELECT id, ts, text, author_name FROM wa_messages WHERE kind = 'changed' AND status != 'ignored' AND ts > ?
    AND instr(COALESCE(text, ''), '[portal ') = 0 ORDER BY ts DESC LIMIT 60`),
  plates: db.raw.prepare('SELECT plate, role FROM wa_message_plates WHERE message_id = ?'),
  // Что с машиной было после пересадки: отчёты группы, события портала, «ремонт» в карточке
  later: db.raw.prepare(`SELECT m.kind, m.text FROM wa_messages m JOIN wa_message_plates p ON p.message_id = m.id
    WHERE (p.plate = ? OR p.plate = ?) AND m.ts > ? AND m.id != ? AND m.status != 'ignored' ORDER BY m.ts LIMIT 40`),
  events: db.raw.prepare("SELECT 1 FROM vehicle_events WHERE plate_key = ? AND at > ? AND undone_at IS NULL AND kind IN ('free', 'rent', 'service') LIMIT 1"),
  touched: db.raw.prepare(`SELECT 1 FROM fleet_log WHERE plate = ? AND at > ? AND action = 'update' AND instr(details, '"repair') > 0 LIMIT 1`)
});

const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const dayOf = (ms) => new Date(ms + BKK_MS).toISOString().slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const modelOf = (v) => (v ? v.clientModel || [v.brand, v.model].filter(Boolean).join(' ') : '');
const digits = (p) => String(p || '').replace(/\D/g, '');

/**
 * «В сервисе» записано по словам группы о пересадке, и с тех пор статус не меняли: клиент ездит на второй машине, портал
 * прав. Вопрос «в ремонте или в аренде?» не нужен (решение 27.12): ответ уже был в группе
 */
export function serviceBySwap(car) {
  if (car?.portalStatus !== 'service' || car.source?.kind !== 'portal' || !car.source.at) return false;
  // Ремонт записан временем сообщения группы: другое время — статус уже поменяли
  const said = q().swapDone.get(`car:${plateKey(car.plate)}`)?.ts;
  return Boolean(said) && Math.abs(Date.parse(said) - Date.parse(car.source.at)) < 5 * 60000;
}

/** Срок, названный в самой фразе: «tomorrow after service», «until 29.12», «in 3 days», «через 2 дня» */
export function serviceTermIn(say, ts) {
  const at = Date.parse(ts);
  const day = dayOf(at);
  if (/\btomm?or+ow\b|\btmr\b|завтра|พรุ่งนี้/i.test(say)) return addDays(day, 1);
  const n = /(?:\bin|\bafter|через)\s+(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?\s*(?:days?|дн\p{L}*|день)/iu.exec(say);
  if (n) return addDays(day, Math.max(Number(n[1]), Number(n[2]) || 0));
  if (!/\b(until|till|by|on)\b|(^|[^\p{L}])(до|к)(?![\p{L}])/iu.test(say) || !/\d{1,2}[./-]\d{1,2}/.test(say)) return null;
  const d = parseDate(say, new Date(at));
  return d && d >= day && d <= addDays(day, 90) ? d : null;
}

/** До какого дня машина в сервисе: { until, about } — about: срок примерный */
function termOf(say, ts, rent, plan, today) {
  const day = dayOf(Date.parse(ts));
  const said = serviceTermIn(say, ts);
  if (said) return { until: said > today ? said : today, about: false };
  let until = rent?.until && rent.until > day ? rent.until : addDays(day, NO_TERM_DAYS);
  const next = (plan || []).filter((p) => p.kind === 'reserve' && p.from > today).map((p) => p.from).sort()[0];
  if (next && until >= next) until = addDays(next, -1);
  return { until: until > today ? until : today, about: true };
}

export function swapProposals(snap, now, props) {
  const hist = statusHistories();
  const starts = repairStarts();
  const today = todayIso(new Date(now));
  const seen = new Set();
  for (const m of q().swaps.all(new Date(now - BACK_MS).toISOString())) {
    const at = Date.parse(m.ts);
    const plates = q().plates.all(m.id);
    const cars = (role) => plates.filter((p) => p.role === role).map((p) => vehicleByPlate(p.plate)).filter(Boolean);
    const [from, to] = [cars('from'), cars('to')];
    const base = (v) => ({ plate: v.plate, model: modelOf(v), vehicleId: v.id, messageId: m.id, ts: m.ts, author: clip(m.author_name, 40) || null });

    // На машину в сервисе пересадили клиента — ремонт закончен
    for (const v of to) {
      const key = plateKey(v.plate);
      if (v.repair !== 'in_repair' || seen.has(key)) continue;
      const start = starts.get(key);
      if (!start || start >= at || q().touched.get(v.plate, m.ts) || q().events.get(key, m.ts)) continue;
      seen.add(key);
      props.push({ key: `act:swap_back:${key}:${m.id}`, rule: 'swap_back', kind: 'act', target: `car:${key}`, confidence: SWAP_RULES.swap_back,
        data: { ...base(v), mode: 'repair_done', swapBack: true, msgAt: m.ts, text: clip(m.text, 300) } });
    }

    if (now - at > FRESH_MS) continue;
    for (const v of from) {
      const key = plateKey(v.plate);
      if (v.repair === 'in_repair' || seen.has(key)) continue;
      seen.add(key);
      const x = swapService(m.text, { from: v.plate, plates: plates.map((p) => p.plate), names: { from: modelOf(v), to: to.map(modelOf) } });
      if (!x) continue;
      const h = hist.get(key);
      const rent = (h?.rents || []).find((r) => r.closedBy?.ref === m.id) || null;
      // Клиента вернули на прежнюю машину, а в фразе не названа ни одна — в сервисе была та, а не эта
      const before = rent?.swapFrom ? plateKey(rent.swapFrom) : null;
      if (!x.named && to.some((t) => plateKey(t.plate) === before || t.repair === 'in_repair')) continue;
      // После пересадки с машиной уже что-то сделали: выдали, вернули, написали «готова», сменили статус
      if ((h?.rent && h.rent.start > at) || q().events.get(key, m.ts) || q().touched.get(v.plate, m.ts)) continue;
      const later = q().later.all(v.plate, digits(v.plate), m.ts, m.id);
      if (later.some((r) => ['issue', 'return', 'changed', 'service'].includes(r.kind) || serviceDoneFor(r.text, v.plate))) continue;
      const car = (snap?.cars || []).find((c) => plateKey(c.plate) === key);
      const term = termOf(x.say, m.ts, rent, car?.plan, today);
      props.push({ key: `act:swap_service:${key}:${m.id}`, rule: 'swap_service', kind: 'act', target: `car:${key}`, confidence: SWAP_RULES.swap_service,
        data: { ...base(v), mode: 'repair_until', until: term.until, about: term.about, back: x.back, text: clip(x.say, 300), wasRepair: v.repair, wasUntil: v.repairUntil || null, src: 'swap' } });
    }
  }
}
