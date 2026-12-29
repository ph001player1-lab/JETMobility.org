/**
 * ============================================================================
 * 🔎 Аналитик: какая это машина — по модели, цвету и датам (решение владельца 26.12)
 * ============================================================================
 * 1. Госномера в отчёте нет. Модель узнаём как пишут люди (vehicleNames.js), дальше — какая из машин:
 *    - модель в парке одна — она;
 *    - несколько — такая же бронь в Автопрокате, цвет («серая»), свободна на эти даты; осталась одна — она;
 *    - возврат, продление, забор — машина этой модели, которую сейчас арендует этот клиент.
 *    Ставит госномер сам («Сделал сам», «Отменить»). Осталось больше одной или единственная занята — не гадает:
 *    автора спросит бот («номер · цвет», analystQuestions.js).
 * 2. Госномер в отчёте наш, но модель названа другая («Forza 300 #5145», а #5145 — CBR500R). Похожий номер машины
 *    этой модели один — исправляет, иначе спрашивает автора. Номер подтверждён клиентом или датами — верим номеру.
 * Госномер, которого в парке нет, — analystPlates.js. Бронь на несколько машин («X2 …») не угадываем.
 * ============================================================================
 */
import * as db from './db.js';
import { twinText } from './plateTwins.js';
import { DAY_MS } from './util.js';
import { plateKey, freePlatesLike, getPortalSnapshot } from './fleet.js';
import { listVehicles } from './fleetStore.js';
import { isSold } from './sold.js';
import { canonKey } from './plateAlias.js';
import { statusHistories, contactOf } from './vehicleStatus.js';
import { tail9 } from './agentClients.js';
import { nearPlate } from './analystFleet.js';
import { recordOf, sigOf, sig2Of } from './analystObserver.js';
import { colourFits, coloursIn, fleetNames, modelsNamed, vehicleModel } from './vehicleNames.js';

export const VEHICLE_RULES = { plate_model: 90 };
const SCAN_DAYS = 14;
const FRESH_MS = 2 * DAY_MS;
const RENT_KINDS = new Set(['return', 'extension', 'pickup_task']);
const KINDS = ['booking', 'issue', 'return', 'pickup_task', 'extension', 'service'];

const q = {
  msgs: db.raw.prepare(`SELECT id, ts, author, author_name, text, kind, status, data, edited_by FROM wa_messages
    WHERE source = 'live' AND ts > ? AND repeat_of IS NULL AND kind IN (${KINDS.map(() => '?').join(', ')}) AND COALESCE(status, '') <> 'ignored'
      AND instr(COALESCE(text, ''), '[portal ') = 0 AND (edited_by IS NULL OR edited_by = 'ai:analyst')
    ORDER BY ts DESC LIMIT 400`),
  msg: db.raw.prepare("SELECT id, ts, author, author_name, text, kind, status, data, edited_by FROM wa_messages WHERE id = ? AND COALESCE(status, '') <> 'ignored'")
};
// Запись правил человек — он знает лучше
const byPerson = (row) => Boolean(row.edited_by) && row.edited_by !== 'ai:analyst';
const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const maskPhones = (s) => String(s || '').replace(/\+?\d[\d\s-]{7,}\d/g, '[phone]');
const phoneOf = (x) => tail9((x?.client || x?.contact)?.phone);

/**
 * Какая машина в брони: { plate, why: ['model', 'single'|'ws'|'colour'|'free'], colour } — одна и свободна;
 * { ask: true, cars } — подходят несколько или единственная занята; null — модель не узнали.
 * cars — что предложить автору: [{ plate, colours }], нужного цвета — первыми
 */
export function vehicleFor({ model, from, to }, snap = null) {
  if (!model) return null;
  const all = freePlatesLike(model, from, to || from, snap).cars;
  if (!all.length) return null;
  const said = coloursIn(model);
  const free = all.filter((c) => c.free && c.ws !== 'busy');
  const list = said.length ? [...free].sort((a, b) => colourFits(said, b.colours) - colourFits(said, a.colours)) : free;
  const ask = { ask: true, cars: list.map((c) => ({ plate: c.plate, colours: c.colours })) };
  const take = (c, ...why) => ({ plate: c.plate, why: ['model', ...why], colour: c.colours[0] || null });
  if (all.length === 1) return free.length ? take(free[0], 'single') : ask;
  // Другой цвет — точно не она. Цвет в карточке не указан — может быть и она
  const best = said.length ? Math.max(...all.map((c) => colourFits(said, c.colours))) : 0;
  const fit = (c) => !said.length || (c.colours.length ? best > 0 && colourFits(said, c.colours) === best : null);
  const same = free.filter((c) => c.ws === 'same' && fit(c) !== false);
  if (same.length === 1) return take(same[0], 'ws', ...(fit(same[0]) && said.length ? ['colour'] : []));
  if (said.length) {
    const sure = free.filter((c) => fit(c));
    const maybe = free.filter((c) => fit(c) === null);
    // Цвет назвали, и машина такого цвета одна свободная — она
    return sure.length === 1 && !maybe.length ? take(sure[0], 'colour') : ask;
  }
  return free.length === 1 ? take(free[0], 'free') : ask;
}

/**
 * Модель в отчёте: поле «модель»; его нет — короткая строка в начале («серая адвшка», «форза чёрная»), если это модель
 * парка. Парк — список машин (vehicles) или единиц портала
 */
export function modelSaid(data, text, vehicles) {
  const f = data?.fields || {};
  if (f.model) return f.model;
  const head = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean).slice(1, 4);
  const names = fleetNames(vehicles);
  return head.find((l) => l.split(/\s+/).length <= 5 && !/[:@]/.test(l) && ['exact', 'typo'].includes(modelsNamed(l, names).how)) || '';
}

/** В отчёте названы разные машины («1. Toyota Veloz 2. Hyundai Staria»): одну из них сами не ставим — спросим автора */
function severalModels(text, model, vehicles) {
  const names = fleetNames(vehicles);
  const own = modelsNamed(model, names).models;
  const lines = String(text || '').split('\n').map((l) => l.replace(/^\s*\d{1,2}\s*[.)]\s*/, '').trim()).filter((l) => l && l.split(/\s+/).length <= 6 && !/[:@]/.test(l));
  return lines.some((l) => { const m = modelsNamed(l, names); return ['exact', 'typo'].includes(m.how) && !m.models.some((x) => own.includes(x)); });
}

/** Единственная машина этой модели в парке или null: модель не узнали, машин несколько, «X2 …», названы разные машины */
export function onlyVehicle(row, model, vehicles) {
  if (/^\s*(?:[x×*]\s*[2-9]|[2-9]\s*[x×*])\s/i.test(model) || severalModels(row.text, model, vehicles)) return null;
  const { models, how, number } = modelsNamed(model, fleetNames(vehicles));
  if (!['exact', 'typo'].includes(how) || number === 'off') return null;
  const list = vehicles.filter((v) => models.includes(vehicleModel(v)) && !isSold(v.plate));
  return list.length === 1 ? list[0] : null;
}

/** Возврат, продление, забор без госномера: машина этой модели в аренде у этого клиента (или единственная такая) */
function rentedOne(row, model, contact, vehicles, hist) {
  const ts = Date.parse(row.ts);
  const said = modelsNamed(model, fleetNames(vehicles));
  const models = said.number === 'off' ? [] : said.models;
  const going = (h) => [...(h?.rents || []), ...(h?.rent ? [h.rent] : [])].filter((r) => !(r.src === 'group' && r.ref === row.id) && !r.past && r.start < ts && (!r.end || r.end >= ts - DAY_MS / 2));
  const cands = vehicles.filter((v) => !models.length || models.includes(vehicleModel(v))).map((v) => ({ v, rents: going(hist.get(plateKey(v.plate))) })).filter((c) => c.rents.length);
  const own = contact ? cands.filter((c) => c.rents.some((r) => phoneOf(r) === contact)) : [];
  if (own.length === 1) return { plate: own[0].v.plate, why: [...(models.length ? ['model'] : []), 'client'] };
  // Клиента не узнали: в аренде одна машина этой модели, и её клиент не другой
  const one = !own.length && models.length === 1 && cands.length === 1 && cands[0];
  return one && !(contact && one.rents.some((r) => phoneOf(r))) ? { plate: one.v.plate, why: ['model', 'rented'] } : null;
}

function proposal(row, rec, v, { confidence, why, was = null, colour = null }) {
  const right = plateKey(v.plate);
  return {
    key: `pmodel:${row.id}:${right}`, rule: 'plate_model', kind: 'obs', target: `msg:${row.id}`, confidence,
    data: { messageId: row.id, ts: row.ts, author: clip(row.author_name, 40) || null, text: maskPhones(clip(row.text, 600)), kind: row.kind,
      plate: v.plate, model: vehicleModel(v), record: rec, fix: { ...rec, main: [right] }, diff: ['plate'], aiWhy: null, aiConf: confidence,
      sig: sigOf(rec), sig2: sig2Of(rec), typo: { was, now: v.plate, vehicleId: v.id, why, ...(was ? { model: true } : { pick: true }), ...(colour ? { colour } : {}) } }
  };
}

/** Есть ли в самом тексте госномер парка — тогда его убрали из записи не случайно, не наше дело */
const plateInText = (row, keys) => [...twinText(row.text).matchAll(/#\s?(\d{2,5})(?!\d)/g)].some((m) => keys.has(canonKey(m[1])));

/** Отчёт без госномера → предложение или null. ctx — { vehicles, hist, snap, keys } */
export function pickProposal(row, ctx, now = Date.now()) {
  const rec = recordOf(row);
  if (rec.main.length || rec.from || rec.to || byPerson(row) || plateInText(row, ctx.keys)) return null;
  const data = parse(row.data, {});
  const f = data.fields || {};
  const model = modelSaid(data, row.text, ctx.vehicles);
  if (/^\s*(?:[x×*]\s*[2-9]|[2-9]\s*[x×*])\s/i.test(model) || severalModels(row.text, model, ctx.vehicles)) return null;
  let hit = null;
  if (RENT_KINDS.has(row.kind)) hit = rentedOne(row, model, tail9(contactOf(f.contact)?.phone), ctx.vehicles, ctx.hist);
  else if (['booking', 'issue'].includes(row.kind) && model) {
    const days = Number(f.days) > 0 ? Number(f.days) : 0;
    const to = rec.dTo || (rec.dFrom && days ? new Date(Date.parse(`${rec.dFrom}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10) : null);
    const from = rec.dFrom || (row.kind === 'issue' ? new Date(Date.parse(row.ts) + 7 * 3600000).toISOString().slice(0, 10) : null);
    // Бронь уже прошла — поздно: свободна ли машина тогда, снимок не скажет
    if (from && to && Date.parse(`${from}T00:00:00Z`) < now - 2 * DAY_MS) return null;
    if (from && to) hit = vehicleFor({ model, from, to }, ctx.snap);
  }
  if (!hit?.plate) return null;
  const v = ctx.vehicles.find((x) => plateKey(x.plate) === plateKey(hit.plate));
  return v ? proposal(row, rec, v, { confidence: 93, why: hit.why, colour: hit.why.includes('colour') ? hit.colour : null }) : null;
}

/** Номер наш, а модель названа другая → { p } — исправить, { ask } — вопрос автору, null — всё сходится */
export function modelProposal(row, ctx, now = Date.now()) {
  const rec = recordOf(row);
  if (rec.main.length !== 1 || rec.from || rec.to || row.edited_by) return null;
  const plate = rec.main[0];
  const own = ctx.vehicles.find((v) => plateKey(v.plate) === canonKey(plate));
  const data = parse(row.data, {});
  const said = (data.plates || []).find((p) => canonKey(String(p.plate)) === canonKey(plate))?.model || rec.model;
  if (!own || !said) return null;
  const r = modelsNamed(said, fleetNames(ctx.vehicles));
  if (!r.models.length || r.how === 'brand' || r.number === 'off' || r.models.includes(vehicleModel(own))) return null;
  // Номер подтверждён: у этой машины аренда или бронь этого клиента — перепутали название, а не номер
  const contact = tail9(contactOf((data.fields || {}).contact)?.phone);
  const h = ctx.hist.get(plateKey(own.plate));
  const mine = [...(h?.rents || []), ...(h?.rent ? [h.rent] : []), ...(h?.allBookings || [])].filter((x) => !(x.src === 'group' && x.ref === row.id));
  if (contact && mine.some((x) => phoneOf(x) === contact)) return null;
  const like = ctx.vehicles.filter((v) => v.id !== own.id && r.models.includes(vehicleModel(v)) && nearPlate(plate, v.plate));
  const fresh = now - Date.parse(row.ts) <= FRESH_MS;
  if (like.length === 1) return { p: proposal(row, rec, like[0], { confidence: fresh ? 92 : 85, why: ['model', 'digit'], was: plate }) };
  if (!fresh) return null;
  return { ask: `The report says ${clip(said, 40)} #${own.plate}, but #${own.plate} is ${vehicleModel(own)}. Which vehicle is it? Reply with the correct plate (#1234).` };
}

/** Что нужно правилам: парк, истории машин, снимок портала */
export async function vehicleCtx(now = Date.now()) {
  const vehicles = listVehicles().filter((v) => !isSold(v.plate));
  const snap = await getPortalSnapshot().catch(() => null);
  return { vehicles, snap, hist: statusHistories(now), keys: new Set(vehicles.map((v) => plateKey(v.plate)).filter(Boolean)) };
}

/** Обход Аналитика: отчёты без номера и с номером от другой модели. ask(row, вопрос) — спросить автора */
export async function vehicleProposals(now, out, { ask = null, upcoming = [] } = {}) {
  const ctx = await vehicleCtx(now);
  if (!ctx.vehicles.length || !ctx.snap) return;
  const rows = new Map(q.msgs.all(new Date(now - SCAN_DAYS * DAY_MS).toISOString(), ...KINDS).map((r) => [r.id, r]));
  // Брони без номера делают за несколько месяцев — их смотрим все, что ещё впереди
  for (const { id } of upcoming) { const r = rows.has(id) ? null : q.msg.get(id); if (r) rows.set(id, r); }
  for (const row of rows.values()) {
    const p = pickProposal(row, ctx, now);
    if (p) { out.push(p); continue; }
    const m = modelProposal(row, ctx, now);
    if (m?.p) out.push(m.p);
    else if (m?.ask && ask) await ask(row, m.ask).catch((err) => console.error(`Analyst vehicle question ${row.id}:`, err.message));
  }
}

/** Только что пришедший отчёт без номера: поставить машину сразу, до вопроса автору. true — поставили */
export async function pickNow(id, propose, now = Date.now()) {
  const row = q.msg.get(id);
  const ctx = row ? await vehicleCtx(now) : null;
  if (!ctx?.snap) return false;
  const p = pickProposal(row, ctx, now);
  return p ? (await propose(p)) === 'applied' : false;
}

/** «Серая», «the grey one» — ответ цветом на вопрос «какая машина?»: одна такая среди предложенных — её номер */
export function plateByColour(text, cars) {
  if (/\d{3}/.test(String(text || ''))) return null;
  const said = coloursIn(text);
  if (!said.length || !cars?.length) return null;
  const best = Math.max(...cars.map((c) => colourFits(said, c.colours)));
  const hit = best ? cars.filter((c) => colourFits(said, c.colours) === best) : [];
  return hit.length === 1 ? hit[0].plate : null;
}
