/**
 * ============================================================================
 * 🔎 Аналитик: отчёт группы с госномером, которого нет в парке (решение владельца 16.12)
 * ============================================================================
 * Наблюдатель записал отчёт (выдача, продление, возврат, бронь, ремонт…) на госномер, которого нет ни в
 * «Парке», ни среди прежних номеров машин, ни в проданных. Машины Автопроката с таким номером — вопрос
 * «Нет в парке портала» (analystFleet.js), здесь их не трогаем. Аналитик ищет машину парка, о которой
 * сообщение, по модели, датам (продление — с конца её аренды, возврат — машина в аренде, выдача — её бронь)
 * и клиенту (телефон или ник из отчёта = клиент её аренды или брони):
 *  - опечатка: номер отличается одной цифрой (или две соседние переставлены) — переписывает госномер в записи
 *    Наблюдателя сам при уверенности 90% и больше («Сделал сам», «Отменить»), иначе — вопрос владельцу и админу;
 *    сообщению больше 2 дней — только вопрос;
 *  - сменили госномер: номер совсем другой, но модель та же и сходятся даты или клиент (или старый номер назван
 *    в сообщении) — вопрос владельцу и админу «Похоже, сменили госномер: #старый → #новый?» с кнопкой
 *    «Да, сменить» (как «🔁 Сменить госномер» в «Парке»: вся история остаётся у машины);
 *  - не нашёл — спрашивает автора в группе ответом на его сообщение (свежие отчёты, до 2 дней; 4 попытки,
 *    потом задача админу). Ответ дописывается в отчёт, и Аналитик проверяет его заново.
 * ============================================================================
 */
import * as db from './db.js';
import { DAY_MS } from './util.js';
import { plateKey, getPortalSnapshot } from './fleet.js';
import { listVehicles } from './fleetStore.js';
import { isSold } from './sold.js';
import { getWsSnapshot } from './ws/sync.js';
import { sameModel } from './vehicleStatus.js';
import { canonKey, aliasOf } from './plateAlias.js';
import { tail9 } from './agentClients.js';
import { nearPlate } from './analystFleet.js';
import { recordOf, sigOf, sig2Of } from './analystObserver.js';

export const PLATE_RULES = { plate_typo: 90, fleet_plate: 80 };
const SCAN_DAYS = 14;
const FRESH_MS = 2 * DAY_MS;
// Отчёты, где госномер — та машина, о которой речь
const KINDS = ['booking', 'issue', 'return', 'pickup_task', 'change_task', 'changed', 'reschedule', 'extension', 'service'];

const q = {
  msgs: db.raw.prepare(`SELECT id, ts, author, author_name, text, kind, status, data, edited_by FROM wa_messages
    WHERE source = 'live' AND ts > ? AND repeat_of IS NULL AND kind IN (${KINDS.map(() => '?').join(', ')})
      AND instr(COALESCE(text, ''), '[portal ') = 0 AND (edited_by IS NULL OR edited_by = 'ai:analyst')
    ORDER BY ts DESC LIMIT 400`),
  // Другие отчёты с этим номером (для вопроса: сколько раз его называли)
  byPlate: db.raw.prepare(`SELECT id, ts, author_name, text FROM wa_messages
    WHERE id IN (SELECT message_id FROM wa_message_plates WHERE plate = ?) AND ts >= ? ORDER BY ts DESC LIMIT 20`)
};

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const maskPhones = (s) => String(s || '').replace(/\+?\d[\d\s-]{7,}\d/g, '[phone]');
const dayMs = (v) => { const s = String(v || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00Z`) : null; };
const near = (a, b, days = 1) => a !== null && b !== null && Math.abs(a - b) <= days * DAY_MS;
const carName = (v) => [v.brand, v.model].filter(Boolean).join(' ') || v.clientModel || '';

/** Номер из отчёта неизвестен: нет в парке (с учётом прежних номеров), не продан, не машина Автопроката */
function unknownPlate(plate, known, wsKeys) {
  const k = canonKey(plate);
  return Boolean(k) && !known.has(k) && !aliasOf(plate) && !isSold(plate) && !wsKeys.has(k);
}

/**
 * Что сходится у машины парка с отчётом: модель, даты, клиент, номер назван в тексте.
 * model: true / false / null (в отчёте модели нет)
 */
function matchOf(v, car, rec, row, f, mentioned) {
  const names = [carName(v), v.clientModel, v.model].filter(Boolean);
  const model = rec.model ? sameModel(rec.model, names) : null;
  const msgDay = dayMs(row.ts);
  const holder = car?.holder || null;
  const until = dayMs(holder?.kind === 'rent' ? holder.to || car?.until : null);
  const from = dayMs(holder?.from);
  let dates = false;
  // Продление: с конца её аренды (без дат в отчёте — аренда просрочена, её и продлили)
  if (rec.kind === 'extension') dates = car?.portalStatus === 'rent' && (near(dayMs(rec.dFrom) ?? msgDay, until) || (!rec.dFrom && Boolean(car.overdue)));
  else if (rec.kind === 'return' || rec.kind === 'pickup_task') dates = holder?.kind === 'rent' && (car.overdue || near(msgDay, until, 2));
  else if (rec.kind === 'issue') dates = holder?.kind === 'reserve' && near(dayMs(rec.dFrom) ?? msgDay, from);
  const contact = tail9(f.contact);
  const client = Boolean(contact) && contact === tail9(holder?.contact);
  return { model, dates: Boolean(dates), client, mention: mentioned.has(plateKey(v.plate)) };
}

/**
 * Предложения по отчётам с неизвестным госномером: опечатка → out (исправить запись), смена номера → hyps
 * (вопрос владельцу), ничего не нашлось → ctx.ask(row, вопрос) автору в группе
 */
export async function plateProposals(now, out, hyps, ctx = {}) {
  const vehicles = listVehicles();
  if (!vehicles.length) return;
  const known = new Set(vehicles.map((v) => plateKey(v.plate)).filter(Boolean));
  const ws = getWsSnapshot();
  const wsKeys = new Set((ws?.cars || []).map((c) => plateKey(c.plate)).filter(Boolean));
  const snap = await getPortalSnapshot().catch(() => null);
  const carOf = (v) => (snap?.cars || []).find((c) => c.vehicleId === v.id || plateKey(c.plate) === plateKey(v.plate)) || null;
  const since = new Date(now - SCAN_DAYS * DAY_MS).toISOString();
  const asked = new Set();
  for (const row of q.msgs.all(since, ...KINDS)) {
    if (row.status === 'ignored') continue;
    const rec = recordOf(row);
    const roles = [...rec.main.map((p) => ['main', p]), ['from', rec.from], ['to', rec.to]].filter(([, p]) => p);
    const bad = roles.filter(([, p]) => unknownPlate(p, known, wsKeys));
    if (bad.length !== 1) continue;            // несколько неизвестных номеров — не угадываем
    const [role, plate] = bad[0];
    const f = parse(row.data, {}).fields || {};
    // Номера парка, названные в тексте (ответ автора «старый номер 9534» тоже)
    const mentioned = new Set((parse(row.data, {}).plates || []).map((p) => canonKey(p.plate)).filter((k) => known.has(k)));
    const fresh = now - Date.parse(row.ts) <= FRESH_MS;
    const base = { messageId: row.id, ts: row.ts, author: clip(row.author_name, 40) || null, text: maskPhones(clip(row.text, 600)), kind: row.kind };

    // Кандидаты: машины парка, кроме тех, что уже есть в этом отчёте
    const inReport = new Set(roles.map(([, p]) => canonKey(p)));
    const cands = vehicles.filter((v) => !inReport.has(plateKey(v.plate)) && !isSold(v.plate))
      .map((v) => ({ v, car: carOf(v), typo: nearPlate(plate, v.plate) }))
      .map((c) => ({ ...c, m: matchOf(c.v, c.car, rec, row, f, mentioned) }));

    // 1. Опечатка: одна цифра, модель не противоречит
    const typos = cands.filter((c) => c.typo && c.m.model !== false);
    if (typos.length === 1) {
      const { v, m } = typos[0];
      const why = [m.model ? 'model' : null, m.dates ? 'dates' : null, m.client ? 'client' : null, m.mention ? 'mention' : null].filter(Boolean);
      let conf = 85 + (m.model ? 5 : 0) + (m.dates || m.client || m.mention ? 5 : 0);
      if (!fresh) conf = Math.min(conf, 85);  // старое сообщение — только вопрос
      const fix = { ...rec, main: [...rec.main] };
      if (role === 'main') fix.main = [...new Set(rec.main.map((p) => (p === plate ? plateKey(v.plate) : p)))];
      else fix[role] = plateKey(v.plate);
      out.push({
        key: `ptypo:${row.id}:${plateKey(v.plate)}`, rule: 'plate_typo', kind: 'obs', target: `msg:${row.id}`, confidence: conf,
        data: { ...base, plate: v.plate, model: rec.model || carName(v), record: rec, fix, diff: [role === 'main' ? 'plate' : role === 'from' ? 'plateFrom' : 'plateTo'],
          aiWhy: null, aiConf: conf, sig: sigOf(rec), sig2: sig2Of(rec), typo: { was: plate, now: v.plate, vehicleId: v.id, why } }
      });
      continue;
    }
    if (typos.length > 1) continue;            // похоже на несколько машин — пусть решит человек при проверке

    // 2. Сменили госномер: та же модель и даты, клиент или старый номер в тексте — одна такая машина
    const changes = cands.filter((c) => c.m.model === true && (c.m.dates || c.m.client || c.m.mention));
    if (changes.length === 1 && role === 'main') {
      const { v, car, m } = changes[0];
      const why = ['model', m.dates ? 'dates' : null, m.client ? 'client' : null, m.mention ? 'mention' : null].filter(Boolean);
      const conf = 80 + (why.length >= 3 ? 5 : 0);
      const list = q.byPlate.all(plate, new Date(now - 90 * DAY_MS).toISOString())
        .map((r) => ({ id: r.id, ts: r.ts, author: clip(r.author_name, 40), text: maskPhones(clip(r.text, 300)) }));
      const age = (x) => now - Date.parse(x.ts);
      hyps.push({
        key: `plate:chg:${canonKey(plate)}:${v.id}`, rule: 'fleet_plate', kind: 'fleet', target: `car:${plateKey(v.plate)}`, confidence: conf,
        data: { mode: 'plate', ...base, plate: v.plate, newPlate: plate, model: carName(v), vehicleId: v.id,
          portalStatus: car?.portalStatus || null, until: car?.holder?.kind === 'rent' ? car.holder.to || car.until || null : null,
          dFrom: rec.dFrom, dTo: rec.dTo, why,
          msgs: { by: 'plate', n30: list.filter((x) => age(x) <= 30 * DAY_MS).length, n90: list.length, lastAt: list[0]?.ts || null, list: list.slice(0, 5) },
          best: 'change', options: ['change', 'none'] }
      });
      continue;
    }

    // 3. Не нашёл — спросить автора (только свежий отчёт, один вопрос на сообщение)
    if (fresh && ctx.ask && !asked.has(row.id)) {
      asked.add(row.id);
      await ctx.ask(row, `Plate #${plate} is not in our fleet. Which vehicle is it? Reply with the correct plate (#1234). If the vehicle got a new plate, write the old plate too.`)
        .catch((err) => console.error(`Analyst plate question ${row.id}:`, err.message));
    }
  }
}

/** Вопрос «сменили госномер» ещё в силе: у машины прежний номер, а новый так и не появился в парке */
export function plateChangeValid(d) {
  const v = listVehicles().find((x) => x.id === d.vehicleId);
  if (!v || plateKey(v.plate) !== plateKey(d.plate)) return false;
  const k = canonKey(d.newPlate);
  return Boolean(k) && !listVehicles().some((x) => plateKey(x.plate) === k) && !isSold(d.newPlate);
}
