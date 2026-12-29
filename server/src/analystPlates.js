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
 *  - номер наш, но не того клиента (решение владельца 25.12: «забрать #6164», а клиент ездит на #3136): в отчёте о
 *    заборе, продлении или возврате телефон клиента другой машины, у названной машины такой аренды нет. Модель та
 *    же — переписывает госномер сам при 90% и больше; другая — спрашивает автора, пересел ли клиент (strangerOf);
 *  - похожего номера нет, но такая модель в парке одна («Honda CR-V #7232», а CR-V одна — #7323): ставит её сам, с
 *    «Отменить» (решение владельца 26.12). Не ставит, если отчёт этому противоречит: другой цвет, машина на эти даты у
 *    другого клиента, возврат — а она не в аренде, в отчёте написано о новом номере;
 *  - автор ответил на вопрос бота номером машины парка («#7323?») и модель не другая — записывает сразу и второй раз не
 *    спрашивает; пишет о смене номера («new plate») — вопрос «сменили госномер?»;
 *  - «Correction / Honda CRV #7323» ответом на отчёт (или на его фото) — автор сам назвал верный номер: код меняет его в
 *    отчёте, до ИИ и без вопросов; номер уже верный — молчит (решение владельца 27.12, correctionText.js);
 *  - не нашёл — спрашивает автора в группе ответом на его сообщение (свежие отчёты, до 2 дней; 4 попытки,
 *    потом задача админу). Ответ дописывается в отчёт, и Аналитик проверяет его заново.
 * ============================================================================
 */
import * as db from './db.js';
import { DAY_MS, bangkokDay } from './util.js';
import { plateKey, getPortalSnapshot } from './fleet.js';
import { listVehicles } from './fleetStore.js';
import { isSold } from './sold.js';
import { getWsSnapshot } from './ws/sync.js';
import { sameModel, statusHistories, contactOf } from './vehicleStatus.js';
import { canonKey, aliasOf } from './plateAlias.js';
import { plateParts, twinDoubt, twinPick } from './plateTwins.js';
import { tail9 } from './agentClients.js';
import { nearPlate } from './analystFleet.js';
import { plateFixOf, recordOf, sigOf, sig2Of } from './analystObserver.js';
import { stillReading } from './groupReader.js';
import { colourFits, coloursIn, isVehicleWord, saysVehicle, vehicleColours, vehicleWords } from './vehicleNames.js';
import { onlyPlate, platesIn, saysCorrection } from './correctionText.js';
import { quotedMessage } from './quotedReport.js';
import { OPERATION_KINDS } from './journal/journal.js';
import { onlyVehicle, vehicleFor } from './analystVehicle.js';

export const PLATE_RULES = { plate_typo: 90, plate_other: 90, fleet_plate: 80 };
const SCAN_DAYS = 14;
const FRESH_MS = 2 * DAY_MS;
// Отчёты об идущей аренде: её клиент уже известен
const RENT_KINDS = new Set(['pickup_task', 'extension', 'return']);
// Отчёты, где госномер — та машина, о которой речь
const KINDS = ['booking', 'cancel', 'issue', 'return', 'pickup_task', 'change_task', 'changed', 'reschedule', 'extension', 'service'];

const q = {
  msg: db.raw.prepare('SELECT id, ts, author, author_name, text, kind, status, data, edited_by, wa_edit_at, source, repeat_of, quoted_id FROM wa_messages WHERE id = ?'),
  // Отчёты автора за сутки до поправки, на которую он ни к чему не ответил
  before: db.raw.prepare(`SELECT * FROM wa_messages WHERE author = ? AND ts < ? AND ts >= ? AND source = 'live' AND repeat_of IS NULL ORDER BY ts DESC LIMIT 8`),
  maybeNew: db.raw.prepare("SELECT data FROM analyst_actions WHERE rule = 'plate_typo' AND state = 'applied' AND at > ? AND json_extract(data, '$.typo.maybeNew') = 1"),
  // Где этот номер уже заменили на эту машину
  fixed: db.raw.prepare(`SELECT target FROM analyst_actions WHERE rule = 'plate_typo' AND state = 'applied' AND json_extract(data, '$.typo.vehicleId') = ?
    AND json_extract(data, '$.typo.was') = ? AND target <> ? ORDER BY id DESC LIMIT 20`),
  msgs: db.raw.prepare(`SELECT id, ts, author, author_name, text, kind, status, data, edited_by, wa_edit_at FROM wa_messages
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
function matchOf(v, car, rec, row, f, mentioned, vehicles) {
  const names = [carName(v), v.clientModel, v.model].filter(Boolean);
  // Название — и как пишут люди («Tracer900», «адвшка»). Не узнали — это может быть и чужая модель: сами номер не правим
  const model = rec.model ? sameModel(rec.model, names) || saysVehicle(rec.model, v, vehicles) === true : null;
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

// «New plate», «old plate 7323», «поменяли номер» — номер машине сменили, это не опечатка
const RENAMED_RE = /\b(?:new|old|previous|changed?)\s+(?:licen[cs]e\s+)?(?:plate|number)|\b(?:plate|number)\s+(?:is\s+|was\s+)?(?:new|changed)|(?:нов|стар|прежн|смен|помен)\p{L}*\s+(?:гос)?номер|(?:гос)?номер\p{L}*\s+(?:нов|смен|помен)|ป้ายใหม่|ทะเบียนใหม่|ป้ายเก่า|ทะเบียนเก่า/iu;

/** Госномера парка, названные в ответе автора: «#7323?», «it's 7323». Суммы и телефоны — не номера */
function platesSaid(text, known) {
  const out = new Set();
  const body = String(text || '').replace(/\+?\d[\d\s()-]{7,}\d/g, ' ');
  for (const m of body.matchAll(/(#\s?)?(?<![\d.,/:])(\d{2,5})(?![\d/:]|[.,]\d|\s*(?:thb|baht|usdt?|rub|eur|days?|km|дн|бат|฿|\$|€|₽|%))/gi)) {
    const k = canonKey(m[2]);
    if ((m[1] || m[2].length >= 3) && known.has(k)) out.add(k);
  }
  return [...out];
}

/**
 * Такая модель в парке одна → почему это она (['model', 'single', …]) или null — отчёт этому противоречит.
 * Бронь и выдача — у машины бронь этого клиента или она свободна; возврат, продление, забор — она в аренде, и клиент
 * не другой. Цвет в отчёте другой — не она
 */
function singleOf(row, rec, v, ctx) {
  const f = parse(row.data, {}).fields || {};
  const said = coloursIn(rec.model);
  const own = vehicleColours(v);
  if (said.length && own.length && !colourFits(said, own)) return null;
  const contact = tail9(contactOf(f.contact)?.phone);
  const h = ctx.hist.get(plateKey(v.plate));
  const ts = Date.parse(row.ts);
  const why = ['model', 'single'];
  if (RENT_KINDS.has(row.kind)) {
    const going = rentsAt(h, ts, row.id);
    if (!going.length) return null;
    if (contact && going.some((r) => r.phones.includes(contact))) return [...why, 'client'];
    return contact && going.every((r) => r.phones.length) ? null : [...why, 'rented'];
  }
  if (row.kind === 'service') return why;
  if (!['booking', 'issue'].includes(row.kind)) return null;
  const from = rec.dFrom || (row.kind === 'issue' ? bangkokDay(ts) : null);
  if (!from) return null;
  const to = rec.dTo || (Number(f.days) > 0 ? bangkokDay(dayMs(from) + Number(f.days) * DAY_MS) : from);
  // Бронь этого клиента на эти дни уже стоит на ней (в выдаче номер могли написать с ошибкой)
  const mine = (h?.allBookings || []).filter((b) => !b.cancelled && !(b.src === 'group' && b.ref === row.id) && dayMs(b.from) <= dayMs(to) && dayMs(b.to || b.from) >= dayMs(from));
  if (contact && mine.some((b) => phoneOf(b) === contact)) return [...why, 'client'];
  if (dayMs(from) < ctx.now - 2 * DAY_MS) return null;   // срок уже прошёл: свободна ли была, снимок не скажет
  return vehicleFor({ model: rec.model, from, to }, ctx.snap)?.plate ? why : null;
}

/** Что нужно правилам: парк, номера, снимки, истории машин */
async function plateCtx(now) {
  const vehicles = listVehicles();
  const ws = getWsSnapshot();
  const snap = await getPortalSnapshot().catch(() => null);
  let hist = null;
  return { now, vehicles, snap, ws, get hist() { return hist || (hist = statusHistories(now)); },
    known: new Set(vehicles.map((v) => plateKey(v.plate)).filter(Boolean)),
    wsKeys: new Set((ws?.cars || []).map((c) => plateKey(c.plate)).filter(Boolean)),
    carOf: (v) => (snap?.cars || []).find((c) => c.vehicleId === v.id || plateKey(c.plate) === plateKey(v.plate)) || null };
}

/** Исправление номера в записи. Сообщение правили в WhatsApp — это уже другой текст: ключ новый (как keyOfMsg) */
function plateFix(row, rec, { role, plate, v, why, conf, flags = {} }) {
  const right = plateKey(v.plate);
  const fix = { ...rec, main: [...rec.main] };
  if (role === 'main') fix.main = [...new Set(rec.main.map((p) => (p === plate ? right : p)))];
  else fix[role] = right;
  return {
    key: `ptypo:${row.id}:${right}${row.wa_edit_at ? `:${Date.parse(row.wa_edit_at)}` : ''}`, rule: 'plate_typo', kind: 'obs', target: `msg:${row.id}`, confidence: conf,
    data: { ...baseOf(row), plate: v.plate, model: rec.model || carName(v), record: rec, fix, diff: [role === 'main' ? 'plate' : role === 'from' ? 'plateFrom' : 'plateTo'],
      aiWhy: null, aiConf: conf, sig: sigOf(rec), sig2: sig2Of(rec), typo: { was: plate, now: v.plate, vehicleId: v.id, why, ...flags } }
  };
}

const baseOf = (row) => ({ messageId: row.id, ts: row.ts, author: clip(row.author_name, 40) || null, text: maskPhones(clip(row.text, 600)), kind: row.kind });
const rolesOf = (rec) => [...rec.main.map((p) => ['main', p]), ['from', rec.from], ['to', rec.to]].filter(([, p]) => p);

/**
 * Автор ответил на вопрос бота номером машины парка, модель не другая → исправление записи, иначе null. Записанный
 * номер при этом под сомнением: его нет в парке или он от другой модели
 */
function answeredFix(row, rec, ctx) {
  const answer = parse(row.data, {}).analystAdd;
  const roles = rolesOf(rec);
  if (!answer || !roles.length || RENAMED_RE.test(answer)) return null;
  const said = platesSaid(answer, ctx.known);
  if (said.length !== 1 || roles.some(([, p]) => canonKey(p) === said[0])) return null;
  const nameAt = (p) => (parse(row.data, {}).plates || []).find((x) => canonKey(String(x.plate)) === canonKey(p))?.model || (roles.length === 1 ? rec.model : null);
  const doubt = roles.filter(([, p]) => {
    if (unknownPlate(p, ctx.known, ctx.wsKeys)) return true;
    const own = ctx.vehicles.find((x) => plateKey(x.plate) === canonKey(p));
    return Boolean(own && nameAt(p)) && saysVehicle(nameAt(p), own, ctx.vehicles) === false;
  });
  const v = ctx.vehicles.find((x) => plateKey(x.plate) === said[0]);
  if (doubt.length !== 1 || !v || isSold(v.plate)) return null;
  const [role, plate] = doubt[0];
  const name = nameAt(plate);
  const same = name ? sameModel(name, [carName(v), v.clientModel, v.model].filter(Boolean)) || saysVehicle(name, v, ctx.vehicles) : null;
  if (same === false) return null;                    // назвал машину другой модели — пусть уточнит
  return plateFix(row, rec, { role, plate, v, why: [...(same ? ['model'] : []), 'mention'], conf: 97, flags: { said: true } });
}

/**
 * Отчёт с неизвестным госномером: { p } — исправить запись, { hyp } — «сменили госномер?», { ask } — вопрос автору,
 * null — всё в порядке или решать человеку
 */
function plateCase(row, ctx) {
  if (row.status === 'ignored') return null;
  const { now, vehicles, known, wsKeys, carOf } = ctx;
  const rec = recordOf(row);
  const roles = rolesOf(rec);
  const answer = parse(row.data, {}).analystAdd || '';
  // Цифры одни на две машины, а модели в отчёте нет — спросить автора (plateTwins.js)
  const twins = now - Date.parse(row.ts) <= FRESH_MS ? twinDoubt(row.text, answer) : null;
  if (twins && roles.some(([, p]) => twins.some((x) => x.key === canonKey(p)))) {
    // Продление, возврат и забор — о той, что в аренде
    const rented = RENT_KINDS.has(row.kind) ? twins.filter((x) => carOf(x.v)?.portalStatus === 'rent') : [];
    const now1 = rented.length === 1 ? rented[0].key : null;
    if (!now1) return { ask: `We have ${twins.length} vehicles with the number ${plateParts(twins[0].v.plate).tail}: ${twins.map((x) => x.name).join(' and ')}. Which one is it?` };
    const wrong = roles.find(([, p]) => canonKey(p) !== now1 && twins.some((x) => x.key === canonKey(p)));
    if (wrong) return { p: plateFix(row, rec, { role: wrong[0], plate: wrong[1], v: vehicles.find((v) => plateKey(v.plate) === now1), why: ['rented'], conf: 92 }) };
  }
  // Автор ответил словом («Filano») — это другая из двух машин
  if (answer && !twins) {
    for (const [role, p] of roles) {
      const right = twinPick(p, '', `${row.text}\n${answer}`);
      const v = right && right !== canonKey(p) ? vehicles.find((x) => plateKey(x.plate) === right) : null;
      if (v) return { p: plateFix(row, rec, { role, plate: p, v, why: ['mention'], conf: 97, flags: { said: true } }) };
    }
  }
  const bad = roles.filter(([, p]) => unknownPlate(p, known, wsKeys));
  if (answer) {
    const p = answeredFix(row, rec, ctx);
    if (p) return { p };
  }
  if (bad.length !== 1) return null;            // несколько неизвестных номеров — не угадываем
  const [role, plate] = bad[0];
  const f = parse(row.data, {}).fields || {};
  // Номера парка, названные в тексте (ответ автора «старый номер 9534» тоже)
  const mentioned = new Set([...(parse(row.data, {}).plates || []).map((p) => canonKey(p.plate)).filter((k) => known.has(k)), ...platesSaid(answer, known)]);
  const fresh = now - Date.parse(row.ts) <= FRESH_MS;

  // Кандидаты: машины парка, кроме тех, что уже есть в этом отчёте
  const inReport = new Set(roles.map(([, p]) => canonKey(p)));
  const cands = vehicles.filter((v) => !inReport.has(plateKey(v.plate)) && !isSold(v.plate))
    .map((v) => ({ v, car: carOf(v), typo: nearPlate(plate, v.plate) }))
    .map((c) => ({ ...c, m: matchOf(c.v, c.car, rec, row, f, mentioned, vehicles) }));

  // 1. Опечатка: одна цифра, модель не противоречит
  // Похожих несколько — та, что этой модели
  const near = cands.filter((c) => c.typo && c.m.model !== false);
  const named = near.filter((c) => c.m.model);
  const typos = named.length === 1 ? named : near;
  if (typos.length === 1) {
    const { v, m } = typos[0];
    const why = [m.model ? 'model' : null, m.dates ? 'dates' : null, m.client ? 'client' : null, m.mention ? 'mention' : null].filter(Boolean);
    let conf = 85 + (m.model ? 5 : 0) + (m.dates || m.client || m.mention ? 5 : 0);
    if (!fresh) conf = Math.min(conf, 85);  // старое сообщение — только вопрос
    return { p: plateFix(row, rec, { role, plate, v, why, conf }) };
  }
  if (typos.length > 1) return null;            // похоже на несколько машин — пусть решит человек при проверке

  // 2. Похожего номера нет, а такая модель в парке одна — это она (решение владельца 26.12)
  const only = role === 'main' && roles.length === 1 && rec.model ? onlyVehicle(row, rec.model, vehicles) : null;
  const renamed = RENAMED_RE.test(`${row.text || ''}\n${answer}`);
  if (only && fresh && !answer && !renamed && ctx.snap) {
    const why = singleOf(row, rec, only, ctx);
    if (why) {
      // Номер совсем не похож, а клиент или даты её (или так пишут уже о втором клиенте) — номер могли сменить: спросим отдельно
      const m = cands.find((c) => c.v === only)?.m || {};
      const maybeNew = !mixedUp(plate, only.plate) && (why.includes('client') || m.client || m.dates || otherClient(row, plate, only));
      return { p: plateFix(row, rec, { role, plate, v: only, why, conf: 93, flags: { single: true, ...(maybeNew ? { maybeNew: true } : {}) } }) };
    }
  }

  // 3. Сменили госномер: та же модель и даты, клиент или старый номер в тексте — одна такая машина
  const changes = cands.filter((c) => c.m.model === true && (c.m.dates || c.m.client || c.m.mention || (c.v === only && renamed)));
  if (changes.length === 1 && role === 'main') {
    const { v, m } = changes[0];
    return { hyp: changeHyp(row, rec, plate, v, ['model', m.dates ? 'dates' : null, m.client ? 'client' : null, m.mention ? 'mention' : null, v === only ? 'single' : null].filter(Boolean), ctx) };
  }

  // 4. Не нашёл — спросить автора (только свежий отчёт, один вопрос на сообщение)
  return fresh ? { ask: `Plate #${plate} is not in our fleet. Which vehicle is it? Reply with the correct plate (#1234). If the vehicle got a new plate, write the old plate too.` } : null;
}

/** Вопрос «сменили госномер #старый → #новый?» */
function changeHyp(row, rec, plate, v, why, { now, carOf }) {
  const car = carOf(v);
  const list = q.byPlate.all(plate, new Date(now - 90 * DAY_MS).toISOString())
    .map((r) => ({ id: r.id, ts: r.ts, author: clip(r.author_name, 40), text: maskPhones(clip(r.text, 300)) }));
  const age = (x) => now - Date.parse(x.ts);
  return {
    key: `plate:chg:${canonKey(plate)}:${v.id}`, rule: 'fleet_plate', kind: 'fleet', target: `car:${plateKey(v.plate)}`, confidence: 80 + (why.length >= 3 ? 5 : 0),
    data: { mode: 'plate', ...baseOf(row), plate: v.plate, newPlate: plate, model: carName(v), vehicleId: v.id,
      portalStatus: car?.portalStatus || null, until: car?.holder?.kind === 'rent' ? car.holder.to || car.until || null : null,
      dFrom: rec.dFrom, dTo: rec.dTo, why,
      msgs: { by: 'plate', n30: list.filter((x) => age(x) <= 30 * DAY_MS).length, n90: list.length, lastAt: list[0]?.ts || null, list: list.slice(0, 5) },
      best: 'change', options: ['change', 'none'] }
  };
}

/** Цифры те же, только перепутаны («7232» и «7323»): отличается не больше одной, порядок не важен */
function mixedUp(a, b) {
  const left = [...plateKey(b)];
  for (const c of plateKey(a)) { const i = left.indexOf(c); if (i >= 0) left.splice(i, 1); }
  return plateKey(a).length === plateKey(b).length && left.length <= 1;
}

/** Этот же номер уже писали в отчёте другого клиента, и мы ставили ту же машину: похоже, номер не ошибка, его сменили */
function otherClient(row, plate, v) {
  const mine = tail9(contactOf((parse(row.data, {}).fields || {}).contact)?.phone);
  return q.fixed.all(v.id, plate, `msg:${row.id}`).some((a) => {
    const other = q.msg.get(String(a.target).slice(4));
    const phone = tail9(contactOf((parse(other?.data, {}).fields || {}).contact)?.phone);
    return Boolean(mine && phone && mine !== phone);
  });
}

/** То же исправление человек уже отменил — не навязываем и после правки сообщения (ключ тогда новый) */
const undoneBefore = (p) => plateFixOf(p.data.messageId, 'undone')?.now === p.data.typo.now;

/**
 * Предложения по отчётам с неизвестным госномером: опечатка или единственная машина модели → out (исправить запись),
 * смена номера → hyps, ничего не нашлось → ctx.ask(row, вопрос) автору в группе
 */
export async function plateProposals(now, out, hyps, ctx = {}) {
  const c = await plateCtx(now);
  if (!c.vehicles.length) return;
  for (const row of q.msgs.all(new Date(now - SCAN_DAYS * DAY_MS).toISOString(), ...KINDS)) {
    if (stillReading(row, now)) continue;       // ИИ ещё читает — номер проверим перед ним же (plateNow)
    const r = plateCase(row, c);
    if (r?.p && !undoneBefore(r.p)) out.push(r.p);
    if (r?.hyp) hyps.push(r.hyp);
    if (r?.ask && ctx.ask) await ctx.ask(row, r.ask).catch((err) => console.error(`Analyst plate question ${row.id}:`, err.message));
  }
  // Машину поставили сами, но номер похож на новый — вопрос «сменили госномер?» (один на номер)
  for (const { data } of q.maybeNew.all(new Date(now - SCAN_DAYS * DAY_MS).toISOString())) {
    const d = parse(data, {});
    const row = q.msg.get(d.messageId);
    const v = c.vehicles.find((x) => x.id === d.typo.vehicleId);
    if (row && v && unknownPlate(d.typo.was, c.known, c.wsKeys)) hyps.push(changeHyp(row, d.record, d.typo.was, v, d.typo.why, c));
  }
}

/**
 * Одно сообщение, сразу: перед чтением ИИ (пришёл отчёт) и после ответа автора — поставить машину, если она ясна.
 * true — номер исправлен. Отчёт после этого читают дальше: остальное в нём ещё не проверено
 */
export async function plateNow(id, propose, now = Date.now()) {
  const row = q.msg.get(id);
  if (!row || !KINDS.includes(row.kind) || row.source !== 'live' || row.repeat_of || (row.edited_by && row.edited_by !== 'ai:analyst')) return false;
  const p = plateCase(row, await plateCtx(now))?.p;
  // Не уверены — спросим на обычном обходе
  if (!p || p.confidence < PLATE_RULES.plate_typo || undoneBefore(p)) return false;
  return (await propose(p)) === 'applied';
}

/* ------------------------------------------------------------ «Correction / Honda CRV #7323» */

// Поправка — к отчёту, на который ответили: до двух недель. Без ответа — к своему же отчёту за последние сутки
const FIX_QUOTED_MS = 14 * DAY_MS;
const FIX_NEAR_MS = 2 * 3600000;
const byHuman = (row) => Boolean(row.edited_by) && row.edited_by !== 'ai:analyst';
const sureFix = (row) => Boolean(row) && OPERATION_KINDS.includes(row.kind) && row.status !== 'ignored' && !String(row.text || '').includes('[portal ');

/** Который из номеров отчёта исправляют: { role, plate } или null — неясно (два подходят, другая модель) */
function wrongRole(target, rec, right, ctx, { named, quoted }) {
  const v = ctx.vehicles.find((x) => plateKey(x.plate) === right);
  const names = [carName(v), v.clientModel, v.model].filter(Boolean);
  const list = rolesOf(rec).map(([role, plate]) => {
    const said = (parse(target.data, {}).plates || []).find((x) => canonKey(String(x.plate)) === canonKey(plate))?.model || (rolesOf(rec).length === 1 ? rec.model : null);
    const same = said ? sameModel(said, names) || saysVehicle(said, v, ctx.vehicles) : null;
    return { role, plate, same, near: nearPlate(plate, v.plate) || mixedUp(plate, v.plate), was: named.has(plate) || named.has(canonKey(plate)) };
  });
  // Прежний номер назвали сами («not 7232») → похожий номер той же модели → та же модель
  for (const ok of [(x) => x.was, (x) => x.near && x.same !== false, (x) => x.same === true]) {
    const hit = list.filter(ok);
    if (hit.length === 1) return hit[0];
    if (hit.length > 1) return null;
  }
  // Машина в отчёте одна, ответили на него и назвали другую — исправляют и модель
  return quoted && list.length === 1 ? { ...list[0], other: true } : null;
}

/**
 * Поправка номера: { target, p } — исправить отчёт, { target, right: true } — номер там уже верный, null — это не поправка
 * номера или неясно, что исправляют (прочитает ИИ). only — кроме номера в сообщении ничего нет
 */
export function correctionOf(row, ctx) {
  if (!row || row.kind === 'cancel' || row.status === 'ignored') return null;
  const says = saysCorrection(row.text);
  if (!says) return null;
  const { said, was, wrong } = platesIn(row.text, (p) => ctx.known.has(canonKey(p)));
  const words = vehicleWords(ctx.vehicles);
  const only = onlyPlate(row.text, said, (w) => isVehicleWord(w, words));
  if (!said.length || (says === 'maybe' && !only)) return null;
  const quoted = quotedMessage(row.quoted_id);
  if (String(quoted?.text || '').includes('[portal ')) return null;       // ответ на вопрос бота
  const ts = Date.parse(row.ts);
  const own = quoted ? [quoted] : q.before.all(row.author || '', row.ts, new Date(ts - DAY_MS).toISOString());
  const list = own.filter((t) => t.id !== row.id && sureFix(t) && ts - Date.parse(t.ts) <= FIX_QUOTED_MS).flatMap((target) => {
    const rec = recordOf(target);
    const roles = rolesOf(rec).map(([, p]) => canonKey(p));
    // Верный номер: не назван прежним; из двух оставшихся — тот, которого в самом отчёте не было
    let right = said.filter((p) => !was.has(p));
    // «Wrong plate #7323», а в отчёте другой — это и есть верный; стоит в отчёте — ошибочный, а верного не назвали
    if (!right.length && said.length === 1 && wrong.has(said[0]) && !roles.includes(canonKey(said[0]))) right = said;
    if (right.length > 1) right = right.filter((p) => !new RegExp(`(?<!\\d)${p}(?!\\d)`).test(target.text || ''));
    const key = right.length === 1 ? canonKey(right[0]) : null;
    if (!key || !ctx.known.has(key) || isSold(key)) return [];
    if (roles.includes(key)) return !quoted && !plateFixOf(target.id) ? [] : [{ target, right: true, only }];
    if (byHuman(target)) return [];                                       // исправил человек в портале — его не меняем
    const w = wrongRole(target, rec, key, ctx, { named: was, quoted: Boolean(quoted) });
    if (!w || (w.other && !only)) return [];
    const v = ctx.vehicles.find((x) => plateKey(x.plate) === key);
    // Без ответа на отчёт: номер похож или отчёт только что написан
    if (!quoted && !w.near && !(w.same && ts - Date.parse(target.ts) <= FIX_NEAR_MS)) return [];
    const p = plateFix(target, w.other ? { ...rec } : rec, { role: w.role, plate: w.plate, v, why: [...(w.same ? ['model'] : []), 'mention'], conf: 97, flags: { said: true, corrBy: row.id } });
    p.key = `ptypo:${target.id}:${key}:c:${row.id}`;
    if (w.other) p.data.fix.model = v.clientModel || carName(v);
    return [{ target, p, only }];
  });
  return list.length === 1 ? list[0] : null;
}

/**
 * Поправка номера, до ИИ: исправить отчёт или промолчать, если он уже верный. 'done' — в сообщении больше ничего нет,
 * ИИ оно не нужно; 'more' — номер исправлен, остальное прочитает ИИ; null — не поправка номера
 */
export async function correctPlate(row, propose, now = Date.now()) {
  if (!saysCorrection(row?.text)) return null;
  const c = correctionOf(q.msg.get(row.id), await plateCtx(now));
  if (!c) return null;
  if (c.p) {
    const r = await propose(c.p);
    if (r !== 'applied' && r !== 'planned' && r !== 'exists') return null;
    console.log(`Correction ${row.id}: the plate of report ${c.target.id} is now #${c.p.data.typo.now}`);
  }
  // Что уже спросили о номере в отчёте и о самой поправке, — снять молча
  const { dropPlateQuestions } = await import('./analystQuestions.js');
  dropPlateQuestions([row.id, c.target.id]);
  return c.only ? 'done' : 'more';
}

const phoneOf = (x) => tail9((x?.client || x?.contact)?.phone);
/**
 * Аренды машины, которые шли в момент отчёта (кроме той, что открыл сам отчёт): { phones, until }. Аренду могли
 * переписать в портале (новая началась в ту же минуту, что кончилась прежняя) — клиент прежней записи тоже её клиент
 */
function rentsAt(h, ts, ref) {
  const all = [...(h?.rents || []), ...(h?.rent ? [h.rent] : [])].filter((r) => !(r.src === 'group' && r.ref === ref) && !r.past);
  return all.filter((r) => r.start < ts && (!r.end || (r.closedBy?.src === 'group' && r.closedBy.ref === ref) || r.end >= ts - DAY_MS / 2))
    .map((r) => ({ phones: [r, ...(r.opener?.kind === 'p_rent' ? all.filter((x) => x.end === r.start) : [])].map(phoneOf).filter(Boolean), until: r.until || null }));
}
/** Автопрокат в этот момент: машина в аренде — true, свободна — false, данных нет — null */
function wsRentAt(ws, plate, ts) {
  const car = (ws?.cars || []).find((c) => plateKey(c.plate) === plateKey(plate));
  if (!car?.segments?.length) return null;
  return car.segments.some((s) => s.kind === 'rent' && Date.parse(s.from) <= ts && ts < Date.parse(s.to) + DAY_MS / 2);
}

/**
 * Госномер в отчёте о заборе, продлении или возврате — наш, но у этой машины нет аренды этого клиента, а у другой
 * есть. Предложение или null:
 *  - модель та же — ошибка в номере: при 90% и больше исправляем сами;
 *  - модель другая — может, номер, а может, клиент пересел: спрашиваем автора («#3136 или пересел на #6164?»);
 *  - продление без телефона — по той же модели и дате (продлевают со дня после конца аренды): только вопрос
 */
function strangerOf(row, { now, vehicles, hist, ws }) {
  if (row.status === 'ignored' || !RENT_KINDS.has(row.kind)) return null;
  const rec = recordOf(row);
  if (rec.main.length !== 1 || rec.from || rec.to) return null;
  const plate = rec.main[0];
  const own = vehicles.find((v) => plateKey(v.plate) === canonKey(plate));
  if (!own) return null;
  const ts = Date.parse(row.ts);
  const day = dayMs(row.ts);
  const contact = tail9(contactOf((parse(row.data, {}).fields || {}).contact)?.phone);
  const h = hist.get(plateKey(own.plate));
  const mine = rentsAt(h, ts, row.id);
  // У названной машины аренда этого клиента (идёт или недавно кончилась) или клиент неизвестен — номер верный
  if (mine.some((r) => !r.phones.length || !contact || r.phones.includes(contact))) return null;
  if (contact && (h?.rents || []).some((r) => !(r.src === 'group' && r.ref === row.id) && phoneOf(r) === contact && r.end >= ts - 45 * DAY_MS)) return null;
  // Выдачу могли не записать, а бронь этого клиента на неё есть — номер тоже верный
  if ((h?.allBookings || []).some((b) => !b.cancelled && dayMs(b.from) <= day + DAY_MS && dayMs(b.to) >= day - 3 * DAY_MS && (!contact || phoneOf(b) === contact))) return null;
  const start = dayMs(rec.dFrom);
  const cands = vehicles.filter((v) => v.id !== own.id).map((v) => ({ v, rents: rentsAt(hist.get(plateKey(v.plate)), ts, row.id) }))
    .filter((c) => c.rents.length)
    .map((c) => ({ ...c, model: [carName(own), rec.model].filter(Boolean).some((x) => sameModel(x, [carName(c.v), c.v.clientModel, c.v.model].filter(Boolean)) || saysVehicle(x, c.v, vehicles) === true),
      client: Boolean(contact) && c.rents.some((r) => r.phones.includes(contact)),
      dates: row.kind === 'extension' && c.rents.some((r) => near(start, dayMs(r.until)) && (!r.phones.length || !contact || r.phones.includes(contact))) }));
  const known = cands.filter((c) => c.client);
  const list = known.length ? known : cands.filter((c) => c.model && c.dates && !mine.length);
  if (list.length !== 1) return null;
  const { v, client, dates, model } = list[0];
  const wsOwn = wsRentAt(ws, own.plate, ts);
  const agrees = wsOwn === false && wsRentAt(ws, v.plate, ts) === true;
  let conf = client && model ? 90 + (dates ? 3 : 0) + (agrees ? 3 : 0) : 80;
  // Старое сообщение, у названной машины другой клиент или она в Автопрокате тоже в аренде — только вопрос
  if (now - ts > FRESH_MS || mine.length || wsOwn === true) conf = Math.min(conf, 85);
  const right = plateKey(v.plate);
  return {
    key: `pother:${row.id}:${right}`, rule: 'plate_other', kind: 'obs', target: `msg:${row.id}`, confidence: conf,
    data: { messageId: row.id, ts: row.ts, author: clip(row.author_name, 40) || null, text: maskPhones(clip(row.text, 600)), kind: row.kind,
      plate: v.plate, model: model ? rec.model || carName(v) : carName(v), record: rec, fix: { ...rec, main: [right] }, diff: ['plate'],
      aiWhy: null, aiConf: conf, sig: sigOf(rec), sig2: sig2Of(rec),
      typo: { was: plate, now: v.plate, vehicleId: v.id, other: true, ...(model ? {} : { swap: true, wasModel: carName(own) }),
        why: [model ? 'model' : null, client ? 'client' : null, dates ? 'dates' : null, agrees ? 'ws' : null].filter(Boolean) } }
  };
}
const strangerCtx = (now) => ({ now, vehicles: listVehicles().filter((v) => !isSold(v.plate)), hist: statusHistories(now), ws: getWsSnapshot() });

export function strangerProposals(now, out, days = SCAN_DAYS) {
  const ctx = strangerCtx(now);
  for (const row of q.msgs.all(new Date(now - days * DAY_MS).toISOString(), ...KINDS)) {
    const p = strangerOf(row, ctx);
    if (p) out.push(p);
  }
}

/** Вопрос ещё в силе: с тех пор не пришёл отчёт, из которого всё ясно («changed from #4407», возврат другой машины) */
export function strangerValid(d, now = Date.now()) {
  const row = q.msg.get(d.messageId);
  return Boolean(row) && strangerOf(row, strangerCtx(now))?.data.typo.vehicleId === d.typo.vehicleId;
}

/** Вопрос «сменили госномер» ещё в силе: у машины прежний номер, а новый так и не появился в парке */
export function plateChangeValid(d) {
  const v = listVehicles().find((x) => x.id === d.vehicleId);
  if (!v || plateKey(v.plate) !== plateKey(d.plate)) return false;
  const k = canonKey(d.newPlate);
  return Boolean(k) && !listVehicles().some((x) => plateKey(x.plate) === k) && !isSold(d.newPlate);
}
