/**
 * ============================================================================
 * Все заявки одного клиента и его брони и аренды (решение владельца 25.12)
 * ============================================================================
 * Бронь или аренда привязывается к одной заявке (requestLinks.js), а клиент за вечер мог оставить
 * четыре: спросил одну модель, потом другую. Остальные портал вёл отдельно — бот спрашивал «ещё
 * актуально?» у того, кто уже взял технику, заявка уходила в «Отказ», «Маркетинг» считал её потерянной.
 *  - Аналитик нашёл аренду — заявки этого клиента на те же даты объединяются с заявкой, у которой аренда
 *    (mergeClientRequests): без сообщений в группы, в «Сделал сам» с «↩ Отменить»;
 *  - бот не спрашивает клиента, у которого после заявки была бронь или аренда (dealAfter);
 *  - «Маркетинг» не считает потерянной заявку клиента, который взял технику, отказался сам или которому
 *    ответили в другой заявке (notLost).
 * НЕ объединяем: заявки на другие даты; созданные после выдачи; «ещё одна машина» (клиент в боте сам
 * выбрал вторую); машину с мото; заявку со своей бронью или арендой; этап, который сотрудник поставил
 * руками; то, что уже разъединили («↩ Отменить») или запретили объединять.
 * Клиента узнаём как везде: тот же чат, телефон или ник (requestMerge.sameClient). Заявки агентов, B2B и
 * сотрудников не трогаем: с одного номера агента — разные клиенты.
 * ============================================================================
 */

import * as db from './db.js';
import { DAY_MS, bangkokDay } from './util.js';
import { chatForRequest } from './botChats.js';
import { sameClient, whoOf, mergeRequests } from './requestMerge.js';
import { notClient, cancelledDeal } from './requestDeals.js';
import { allCandidates, allLinks, matchOf, sameTrip, fitScore, wheels } from './requestLinks.js';
import { hiddenRefs } from './statusHidden.js';

const BACK_MS = 60 * DAY_MS;          // заявки и сделки за 60 дней
const TALK_MS = 3 * DAY_MS;           // вопрос без дат — в те же дни, что заявка с арендой
const SURE = ['phone', 'nick'];

const q = {
  rows: db.raw.prepare(`SELECT * FROM requests WHERE created_at >= ? AND merged_into IS NULL AND status IN ('new', 'taken')
    AND channel NOT IN ('test', 'agent', 'partner') ORDER BY id`),
  stage: db.raw.prepare('SELECT stage, stage_by, lost_reason FROM request_stages WHERE request_id = ?')
};

const forClient = (r) => !notClient(r) && r.sender !== 'agent';
const digits = (v) => String(v || '').replace(/\D/g, '');

/** Заявки клиентов и действующие брони и аренды за 60 дней или с since (отменённые и удалённые — нет) */
export async function clientContext(now = Date.now(), since = now - BACK_MS) {
  const gone = cancelledDeal(now);
  const hidden = hiddenRefs();
  const list = (await allCandidates(since, now)).filter((c) => !gone(c) && !hidden.has(`${c.ref}:${digits(c.plate)}`));
  return {
    rows: q.rows.all(new Date(since).toISOString()).filter(forClient), list,
    linked: new Map(allLinks().filter((l) => l.state === 'linked').map((l) => [l.ref, l.request_id]))
  };
}

/** Кто клиент заявки; телефон — и из переписки (в WhatsApp бывает скрыт в заявке) */
const who = (r) => ({ ...whoOf(r), phone: r.client_phone || chatForRequest(r)?.phone || '' });

/** Другие заявки этого клиента */
export function siblings(r, rows) {
  const w = who(r);
  return rows.filter((x) => x.id !== r.id && sameClient(x, w));
}

const ownerOf = (c, ctx) => c.owner || ctx.linked.get(c.ref) || null;

/**
 * Бронь или аренда этого клиента, оформленная после заявки: по телефону, нику или через другую его заявку.
 * Аренда главнее брони, среди них — последняя. { …сделка, trip } | null; trip — сделка про эту же поездку
 * (те же даты; не «ещё одна машина» и не машина вместо мото)
 */
export function dealAfter(r, ctx) {
  if (!forClient(r)) return null;
  const family = new Set([r.id, ...siblings(r, ctx.rows).map((x) => x.id)]);
  const mine = ctx.list.filter((c) => Date.parse(c.at) >= Date.parse(r.created_at) && (family.has(ownerOf(c, ctx)) || SURE.includes(matchOf(c, r))));
  const best = mine.filter((c) => c.kind === 'rent').at(-1) || mine.at(-1) || null;
  const other = (c) => ctx.rows.find((x) => x.id === ownerOf(c, ctx) && x.id !== r.id);
  const same = (c) => sameTrip(c, r) && sameWheels(c, r) && !(other(c) && (second(r, other(c)) || second(other(c), r)));
  return best ? { ...best, trip: mine.some(same) } : null;
}

/**
 * Аренда или бронь клиента, которая идёт сейчас или впереди, — когда бы её ни оформили, пусть и задолго до заявки
 * (решение владельца 01.01.2027: клиент на нашей технике просил замену, а бот спросил «аренда ещё актуальна?»).
 * Вчерашний возврат тоже считаем: технику могли ещё не отметить. r — заявка или чат в виде заявки; null — ничего нет
 */
export function dealNow(r, ctx, now = Date.now()) {
  if (!forClient(r)) return null;
  const from = bangkokDay(now - DAY_MS);
  const family = new Set([r.id, ...siblings(r, ctx.rows).map((x) => x.id)]);
  const mine = ctx.list.filter((c) => (c.to || c.from || '') >= from && (family.has(ownerOf(c, ctx)) || SURE.includes(matchOf(c, r))));
  return mine.filter((c) => c.kind === 'rent').at(-1) || mine.at(-1) || null;
}

const sameWheels = (c, r) => !wheels(c.type) || !wheels(r.vehicle_type) || wheels(c.type) === wheels(r.vehicle_type);

/** «Ещё одна машина»: клиент в боте сам сказал, что это вторая заявка, а не замена первой */
const second = (a, b) => a.channel !== 'site' && new RegExp(`(первая —|first one is) #${b.id}\\b`).test(String(a.comment || ''));

/** Итог («Отказ», «Завершена»…) поставил человек, не бот — его решение не меняем */
function byHand(r) {
  const s = q.stage.get(r.id);
  return Boolean(s?.stage && !['new', 'work'].includes(s.stage) && s.stage_by !== 'Бот');
}

/** Заявка x — про ту же поездку, что аренда rent заявки main? */
function sameStory(x, main, rent) {
  if (Date.parse(x.created_at) > Date.parse(rent.at) || second(x, main) || second(main, x)) return false;
  if (!sameWheels(rent, x)) return false;
  const trip = sameTrip(rent, x);
  return trip === null ? !x.date_from && Math.abs(Date.parse(x.created_at) - Date.parse(main.created_at)) <= TALK_MS : trip;
}

/** Что объединить сейчас: [{ main, other, rent }] — заявки без своей сделки к заявке клиента с арендой */
export function mergePlan(ctx, { skip = () => false } = {}) {
  const deals = new Map();
  for (const c of ctx.list) {
    const id = ownerOf(c, ctx);
    if (id) deals.set(id, [...(deals.get(id) || []), c]);
  }
  const mains = ctx.rows.filter((r) => (deals.get(r.id) || []).some((c) => c.kind === 'rent'));
  if (!mains.length) return [];
  const out = [];
  for (const x of ctx.rows) {
    if (deals.has(x.id) || byHand(x)) continue;
    const fits = siblings(x, mains).flatMap((main) => deals.get(main.id).filter((c) => c.kind === 'rent' && sameStory(x, main, c)).map((rent) => ({ main, other: x, rent, fit: fitScore(rent, x) })))
      .filter((p) => !skip(p.main.id, x.id)).sort((a, b) => b.fit - a.fit || b.main.id - a.main.id);
    if (fits[0]) out.push(fits[0]);
  }
  // Сначала та, что ближе к взятой технике: пустые поля главной (модель, даты) заполнит она
  return out.sort((a, b) => b.fit - a.fit || a.other.id - b.other.id);
}

let running = null;
const failed = new Set();             // не вышло объединить — до перезапуска не повторяем
/** Объединить заявки клиентов, у которых нашлась аренда. → [{ mainId, otherId }] */
export function mergeClientRequests(now = Date.now(), ctx = null) {
  running = running || run(now, ctx).finally(() => { running = null; });
  return running;
}
async function run(now, given) {
  const { mergeSeen, recordMerge, mayMerge, BY } = await import('./analyst.js');
  if (!mayMerge()) return [];
  const done = [];
  for (const { main, other, rent } of mergePlan(given || await clientContext(now), { skip: (a, b) => failed.has(b) || mergeSeen(a, b) })) {
    try {
      let undo = null;
      await mergeRequests(main.id, other.id, BY, { auto: true, onUndo: (u) => { undo = u; } });
      recordMerge({ main, other, rent, undo });
      done.push({ mainId: main.id, otherId: other.id });
    } catch (err) {
      failed.add(other.id);
      console.error(`Client requests: merge of #${other.id} into #${main.id} failed:`, err.message);
    }
  }
  return done;
}

/* ------------------------------------------- «Потеряли» в «Маркетинге» */

/**
 * Заявку никто не взял, и она ушла в архив, но клиента не потеряли: он взял технику, сам отказался или
 * ему ответили в другой его заявке в те же дни. ids — такие заявки → Map(id → { how: 'rent' | 'no' | 'answered', req })
 */
export async function notLost(ids, now = Date.now()) {
  const rows = ids.map((id) => db.getRequest(id)).filter(Boolean);
  const out = new Map();
  if (!rows.length) return out;
  const since = Math.min(...rows.map((r) => Date.parse(r.created_at))) - TALK_MS;
  const ctx = await clientContext(now, since);
  for (const r of rows) {
    const made = Date.parse(r.created_at);
    const deal = dealAfter(r, ctx);
    if (deal?.kind === 'rent' && (deal.trip || (!r.date_from && Date.parse(deal.at) - made <= TALK_MS))) { out.set(r.id, { how: 'rent' }); continue; }
    const s = q.stage.get(r.id);
    if (s?.stage === 'lost' && ['changed_mind', 'expensive'].includes(s.lost_reason)) { out.set(r.id, { how: 'no' }); continue; }
    const answered = siblings(r, ctx.rows).filter((x) => x.taken_at && Date.parse(x.taken_at) >= made - TALK_MS && Date.parse(x.taken_at) <= made + DAY_MS)
      .sort((a, b) => Math.abs(Date.parse(a.taken_at) - made) - Math.abs(Date.parse(b.taken_at) - made))[0];
    if (answered) out.set(r.id, { how: 'answered', req: answered.id });
  }
  return out;
}
