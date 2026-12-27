/**
 * ============================================================================
 * Перенос броней из Автопроката в портал по скриншотам (решение владельца 17.12)
 * ============================================================================
 * Автопрокат отдаёт порталу только даты занятости, поэтому брони «только в Автопрокате»
 * висят предупреждениями. Сотрудник (владелец, админ, менеджер) делает скриншот брони
 * в Автопрокате («Редактор брони», можно и вкладку «Оплаты») и кладёт его в блок
 * «📥 Перенос из Автопроката» (вкладка «🔎 Аналитик» или карточка машины). Дальше:
 *   1. ИИ Аналитика читает скриншот (ai/wsBooking.js): клиент, даты, машина, цена, залог, допы, места.
 *   2. Скриншот сверяется с бронью Автопроката по госномеру и датам.
 *   3. Совпало, есть телефон клиента, Аналитик включён — он сам ставит бронь в портал: без отчёта
 *      в группу, без новых денег, с меткой «📥 из Автопроката». В «Сделал сам» — с «Отменить».
 *      Имени на скриншоте нет — берёт из базы клиентов по телефону; нет и там — клиент по номеру и «❓ имя».
 *      Не совпало или данных мало — «Проверить»: в карточке поля (телефон и имя, даты, машина) и
 *      «✅ Внести бронь»; «Убрать» — только для чужого скриншота.
 *   4. Места выдачи нет («[Не выбрано]») — ищет в рабочей группе (60 дней) и в переписке клиента;
 *      не нашёл — «самовывоз из офиса» и «❓ уточнить»; у байка без шлемов в допах — 0 и «❓ уточнить».
 *      За 2 дня до выдачи — задача менеджеру в «🏠 Мой день». Клиенту сами ничего не пишем.
 *   5. Предоплату со скриншота как новые деньги не вносит: ищет в «Финансах» и в группе, не нашёл —
 *      вопрос «Внести» (деньги вносит только человек).
 *   6. У других машин те же даты — «тот же клиент?»; «Да» — перенос с тем же клиентом и ценой.
 *   7. Аренда сейчас только в Автопрокате (в портале её нет; решение владельца 18.12) — та же строка в списке
 *      с «🔑 аренда»: по скриншоту портал открывает аренду с её дня и часа выдачи до даты возврата — событием
 *      портала без отчёта в группу и без денег; старая проверка «Верно: Автопрокат» снимается (портал и
 *      Автопрокат теперь совпадают). Начало аренды раньше окна Автопроката — день берём со скриншота.
 *      «Отменить» — событие отменено, проверка возвращена.
 *   8. Аренда закончилась, а в портал её так и не внесли (решение владельца 25.12, wsMissing.js) — остаётся в списке,
 *      пока её не внесут или не отметят «Ошибка в Автопрокате». По скриншоту вносится как прошлая аренда со своей ценой.
 * ============================================================================
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import * as db from './db.js';
import { HttpError, sendJson, readJson, readBody } from './http.js';
import { can, roleOf } from './roles.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { todayIso } from './dates.js';
import { getPortalSnapshot, invalidateFleet, plateKey } from './fleet.js';
import { getVehicle, vehicleByPlate, listVehicles } from './fleetStore.js';
import { canonKey } from './plateAlias.js';
import { PURPOSE_GROUP } from './cashbook.js';
import { endedWsRents, wsRentStory, markWsMistake, unmarkWsMistake, wsMistakes, enterWsRent, undoWsRent } from './wsMissing.js';

export const DIR = path.join(config.dataDir, 'ws-imports');
const DAY_MS = 86400000;
const MAX_SHOT = 6 * 1024 * 1024;
const PREPAY_DAYS = 120;
const PLACE_DAYS = 60;
const ASK_DAYS = 2;
const STATES = ['reading', 'check', 'done', 'undone', 'exists', 'dropped'];

const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const nowIso = () => new Date().toISOString();
const who = (staff) => staff?.name || staff?.email || '';
const digits = (v) => String(v ?? '').replace(/\D/g, '');
const dm = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : '—');
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);

/**
 * Клиент со скриншота: телефон — из поля телефона; ИИ записал номер в поле имени — это тоже телефон.
 * Хватает одного телефона (решение владельца 17.12): имя потом из базы клиентов. { name, phone }
 */
export function shotContact(shot) {
  let name = String(shot?.clientName || '').trim();
  let phone = String(shot?.clientPhone || '').trim();
  if (name && !/\p{L}/u.test(name) && digits(name).length >= 6) {
    if (digits(phone).length < 6) phone = name;
    name = '';
  }
  return { name, phone: digits(phone).length >= 6 ? phone : '' };
}

let Q = null;
const q = () => Q || (Q = {
  addShot: db.raw.prepare('INSERT INTO ws_import_shots (import_id, file, kind, state, by_email, by_name, sig, at) VALUES (?, ?, NULL, \'reading\', ?, ?, ?, ?)'),
  shot: db.raw.prepare('SELECT * FROM ws_import_shots WHERE id = ?'),
  shotsOf: db.raw.prepare('SELECT * FROM ws_import_shots WHERE import_id = ? ORDER BY id'),
  looseShots: db.raw.prepare("SELECT * FROM ws_import_shots WHERE import_id IS NULL AND at >= ? ORDER BY id DESC LIMIT 30"),
  stuck: db.raw.prepare("SELECT id FROM ws_import_shots WHERE state = 'reading' AND at < ?"),
  saveShot: db.raw.prepare('UPDATE ws_import_shots SET kind = ?, state = ?, data = ?, error = ?, import_id = ? WHERE id = ?'),
  dropShot: db.raw.prepare('DELETE FROM ws_import_shots WHERE id = ?'),
  add: db.raw.prepare(`INSERT INTO ws_imports (at, by_email, by_name, plate, plate_key, sig, ws_from, ws_to, state, why, data, parent_id, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  one: db.raw.prepare('SELECT * FROM ws_imports WHERE id = ?'),
  bySig: db.raw.prepare("SELECT * FROM ws_imports WHERE sig = ? AND state NOT IN ('dropped', 'undone') ORDER BY id DESC LIMIT 1"),
  byOp: db.raw.prepare('SELECT * FROM ws_imports WHERE op_id = ? ORDER BY id DESC LIMIT 1'),
  lastBy: db.raw.prepare("SELECT * FROM ws_imports WHERE by_email = ? AND at >= ? AND state != 'dropped' ORDER BY id DESC LIMIT 1"),
  recent: db.raw.prepare("SELECT * FROM ws_imports WHERE updated_at >= ? AND state != 'dropped' ORDER BY id DESC LIMIT 200"),
  set: db.raw.prepare('UPDATE ws_imports SET state = ?, why = ?, data = ?, plate = ?, plate_key = ?, sig = ?, ws_from = ?, ws_to = ?, updated_at = ? WHERE id = ?'),
  setOp: db.raw.prepare("UPDATE ws_imports SET state = 'done', why = NULL, op_id = ?, action_id = ?, data = ?, updated_at = ? WHERE id = ?"),
  setState: db.raw.prepare('UPDATE ws_imports SET state = ?, why = ?, updated_at = ? WHERE id = ?'),
  setData: db.raw.prepare('UPDATE ws_imports SET data = ?, updated_at = ? WHERE id = ?'),
  // Предоплата в «Финансах»: приход портала той же суммой (±1 ฿) по этой машине или клиенту
  moneyIn: db.raw.prepare(`SELECT id, at, thb, plate, vehicle_id, party, note, kind FROM cash_moves WHERE deleted_at IS NULL AND dir = 'in'
    AND ABS(thb - ?) <= 1 AND at >= ? ORDER BY at DESC LIMIT 50`),
  // …в загруженной кассе Автопроката (предоплата за бронь или аренду)
  cashbook: db.raw.prepare('SELECT id, ts, client, purpose, account, plate, income FROM fin_cashbook WHERE ABS(income - ?) <= 1 AND ts >= ? ORDER BY ts DESC LIMIT 50'),
  // …и в отчётах рабочей группы с этим госномером
  groupAbout: db.raw.prepare(`SELECT id, ts, text, author_name FROM wa_messages WHERE ts >= ?
    AND id IN (SELECT message_id FROM wa_message_plates WHERE plate = ?) ORDER BY ts DESC LIMIT ?`),
  chats: db.raw.prepare('SELECT chat_key, phone, address FROM bot_chats'),
  chatMsgs: db.raw.prepare('SELECT at, who, text FROM bot_messages WHERE chat_key = ? AND at >= ? AND text IS NOT NULL ORDER BY id DESC LIMIT 40')
});

/* ------------------------------------------------------------ Права */

/** Переносить могут владелец, админ и менеджеры (решение владельца 17.12) */
export const mayImport = (staff) => isOwnerOrAdmin(staff) || roleOf(staff) === 'manager';
function need(staff) {
  if (!mayImport(staff)) throw new HttpError(403, 'no_access');
}

/* ------------------------------------------------------------ Брони «только в Автопрокате» */

/**
 * Список из снимка портала: [{ sig, kind, plate, key, vehicleId, model, from, to, seen, open, fromOpen, ended }].
 * kind 'reserve' — бронь только в Автопрокате, 'rent' — аренда только в Автопрокате: идёт сейчас или уже
 * закончилась (ended), а в портал её так и не внесли
 */
export async function wsOnlyList() {
  const snap = await getPortalSnapshot().catch(() => null);
  const out = [];
  for (const c of snap?.cars || []) {
    const base = { plate: c.plate, key: plateKey(c.plate), vehicleId: c.vehicleId || null, model: c.model || '' };
    for (const x of c.wsOnly || []) out.push({ ...base, sig: x.sig, kind: 'reserve', from: x.from, to: x.to, seen: x.seen, open: !x.to, fromOpen: false });
    const r = c.wsRent;
    if (r) out.push({ ...base, sig: r.sig, kind: 'rent', from: r.from, to: r.to, seen: r.seen, open: !r.to, fromOpen: Boolean(r.fromOpen) });
  }
  out.push(...endedWsRents());
  return out.sort((a, b) => String(a.from).localeCompare(String(b.from)) || String(a.plate).localeCompare(String(b.plate)));
}

/**
 * Скриншот совпал с бронью Автопроката: тот же госномер, то же начало, тот же конец (или бронь уходит за окно).
 * Аренда, начавшаяся раньше окна Автопроката: начало на скриншоте — не позже края окна
 */
export function matchRow(rows, shot) {
  const key = digits(shot.plate);
  if (!key || !shot.start) return null;
  return rows.find((r) => r.key === key && (r.fromOpen ? shot.start <= r.from : r.from === shot.start)
    && (r.to ? r.to === shot.end : Boolean(shot.end) && shot.end >= r.seen)) || null;
}

/* ------------------------------------------------------------ Загрузка и чтение */

let chain = Promise.resolve();
const enqueue = (id) => { chain = chain.then(() => readShot(id)).catch((err) => console.error(`WS import: shot #${id}:`, err.message)); return chain; };

/** POST /api/staff/wsimport/shot?sig= — скриншот (JPEG); sig — с какой брони Автопроката нажали «📷» */
export async function wsImportShot(staff, req, res, url) {
  need(staff);
  const buffer = await readBody(req, MAX_SHOT);
  if (buffer.length < 1000 || buffer[0] !== 0xff || buffer[1] !== 0xd8) throw new HttpError(400, 'bad_photo');
  const sig = String(url.searchParams.get('sig') || '').slice(0, 80) || null;
  const file = `s-${Date.now()}-${crypto.randomBytes(5).toString('hex')}.jpg`;
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, file), buffer);
  const id = Number(q().addShot.run(null, file, staff.email, who(staff), sig, nowIso()).lastInsertRowid);
  enqueue(id);
  sendJson(res, 200, { ok: true, id });
}

/** GET /api/staff/wsimport/shot?id= — сам скриншот */
export async function wsImportShotGet(staff, req, res, url) {
  need(staff);
  const s = q().shot.get(Number(url.searchParams.get('id')) || 0);
  if (!s) throw new HttpError(404, 'not_found');
  res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600' });
  fs.createReadStream(path.join(DIR, s.file)).on('error', () => res.end()).pipe(res);
}

/** Прочитать скриншот ИИ и разложить: бронь — к брони Автопроката, «Оплаты» — к своему переносу */
export async function readShot(id, reader = null) {
  const s = q().shot.get(id);
  if (!s || s.state !== 'reading') return null;
  let data;
  try {
    const image = { type: 'image/jpeg', data: fs.readFileSync(path.join(DIR, s.file)).toString('base64') };
    const read = reader || (await import('./ai/wsBooking.js')).readWsBookingShot;
    data = (await read(image, { email: s.by_email, name: s.by_name })).data;
  } catch (err) {
    q().saveShot.run(null, 'error', null, err.code || err.message || 'ai_failed', null, id);
    return null;
  }
  const staff = { email: s.by_email, name: s.by_name };
  if (data.screen === 'other') {
    q().saveShot.run('other', 'error', JSON.stringify(data), 'not_ws', null, id);
    return null;
  }
  if (data.screen === 'payments') return attachPayments(s, data, staff);
  return placeBooking(s, data, staff);
}

/** Скриншот «Оплаты»: к переносу с той же брони (кнопка у брони) или к последнему переносу того же сотрудника за 15 минут */
async function attachPayments(s, data, staff) {
  const imp = (s.sig && q().bySig.get(s.sig)) || q().lastBy.get(s.by_email, new Date(Date.parse(s.at) - 15 * 60000).toISOString());
  if (!imp) {
    q().saveShot.run('payments', 'error', JSON.stringify(data), 'pay_unmatched', null, s.id);
    return null;
  }
  q().saveShot.run('payments', 'done', JSON.stringify(data), null, imp.id, s.id);
  const d = parse(imp.data, {});
  const paid = data.payments.length ? data.payments.reduce((a, p) => a + p.thb, 0) : data.prepaid;
  d.pay = { prepaid: paid, payments: data.payments };
  if (imp.state === 'done' && imp.op_id) {
    await setPrepaid(imp, d, paid, staff);
    return q().one.get(imp.id);
  }
  q().setData.run(JSON.stringify(d), nowIso(), imp.id);
  return q().one.get(imp.id);
}

/** Скриншот брони: найти бронь Автопроката, завести или обновить перенос и решить, что дальше */
async function placeBooking(s, data, staff) {
  const rows = await wsOnlyList();
  const byButton = s.sig ? rows.find((r) => r.sig === s.sig) || null : null;
  const match = matchRow(rows, data) || null;
  const row = match || byButton;
  const plate = row?.plate || vehicleByPlate(data.plate)?.plate || data.plate || '';
  const sig = row?.sig || null;
  // Уже есть перенос этой брони: не внесён — заменить прочитанное; внесён — скриншот просто остаётся при нём
  let imp = sig ? q().bySig.get(sig) : null;
  const d = { ...(imp ? parse(imp.data, {}) : {}), shot: data, shotId: s.id, kind: row?.kind === 'rent' ? 'rent' : 'reserve' };
  if (imp && imp.state === 'done') {
    q().saveShot.run('booking', 'done', JSON.stringify(data), null, imp.id, s.id);
    return imp;
  }
  const at = nowIso();
  if (!imp) {
    const id = Number(q().add.run(at, s.by_email, s.by_name, plate, plateKey(plate), sig, row?.from || data.start || null, row?.to || data.end || null,
      'reading', null, JSON.stringify(d), null, at).lastInsertRowid);
    imp = q().one.get(id);
  }
  q().saveShot.run('booking', 'done', JSON.stringify(data), null, imp.id, s.id);
  // Кнопка у одной брони, а на скриншоте другая машина или даты — спросить
  const why = !vehicleByPlate(plate) ? 'no_car'
    : byButton && !match ? 'other_dates'
      : !row ? (await inPortal(plate, data.start, data.end) ? 'in_portal' : 'no_ws')
        : !shotContact(data).phone ? 'no_client'
          : !data.start || !data.end ? 'no_dates' : null;
  const state = why === 'in_portal' ? 'exists' : why ? 'check' : 'reading';
  q().set.run(state, why, JSON.stringify(d), plate, plateKey(plate), sig, row?.from || data.start || null, row?.to || data.end || null, at, imp.id);
  if (why) return q().one.get(imp.id);
  // Всё сходится: Аналитик включён и ему разрешены статусы — ставит сам; иначе — «Проверить» человеку
  const { analystOn, analystTasks, isDry, BY } = await import('./analyst.js');
  if (analystOn() && analystTasks().status && !isDry()) {
    try {
      return await applyImport(imp.id, BY, { byAnalyst: true });
    } catch (err) {
      q().setState.run('check', err.code || err.message || 'failed', nowIso(), imp.id);
      return q().one.get(imp.id);
    }
  }
  q().setState.run('check', 'confirm', nowIso(), imp.id);
  return q().one.get(imp.id);
}

/** На эти даты у машины уже стоит бронь портала */
async function inPortal(plate, from, to) {
  if (!from || !to) return false;
  const snap = await getPortalSnapshot().catch(() => null);
  const car = (snap?.cars || []).find((c) => plateKey(c.plate) === plateKey(plate));
  return Boolean(car && (car.segments || []).some((x) => x.kind === 'reserve' && !x.ws && x.from.slice(0, 10) <= to && from <= x.to.slice(0, 10)));
}

/* ------------------------------------------------------------ Форма брони из скриншота */

const OFFICE_RE = /офис|office|самовывоз|pick ?up|прокат|склад/i;
const HELMET_RE = /шлем|helmet|หมวก/i;
const SEAT_RE = /кресл|child|seat|бустер|booster/i;
const DELIVERY_RE = /достав|deliver|подач/i;
const PICKUP_RE = /забор|возврат.*адрес|pick.?up at|collect/i;

/**
 * Прочитанное со скриншота → форма брони «＋ Операция» и что уточнить (ask).
 * place — найденное в группе или переписке ({ handover, address, time, returnPickup, returnTime, helmets, source, quote })
 */
export function formFromShot(shot, vehicle, place = null) {
  const extras = shot.extras || [];
  const sumOf = (re) => extras.filter((x) => re.test(x.name)).reduce((a, x) => a + (x.thb || 0), 0);
  const qtyOf = (re) => extras.filter((x) => re.test(x.name)).reduce((a, x) => a + (x.qty || 1), 0);
  const bike = vehicle && vehicle.type !== 'car';
  const f = { vehicleId: vehicle?.id || null, bookFrom: shot.start, bookTo: shot.end, clientName: shot.clientName, clientPhone: shot.clientPhone };
  // Аренда — сумма тарифа; нет — итог без допов
  const extrasThb = extras.reduce((a, x) => a + (x.thb || 0), 0);
  const rent = shot.rent || (shot.perDay && shot.days ? shot.perDay * shot.days : 0) || Math.max(0, (shot.total || 0) - extrasThb);
  f.total = rent ? String(rent) : '';
  if (shot.perDay) f.perDay = String(shot.perDay);
  if (shot.deposit) { f.deposit = String(shot.deposit); f.depositCur = shot.depositCurrency || 'THB'; }
  // Место выдачи: со скриншота, иначе из группы или переписки, иначе офис и «❓ уточнить»
  const ask = [];
  let source = null;
  const delivery = sumOf(DELIVERY_RE);
  if (shot.issuePlace && !OFFICE_RE.test(shot.issuePlace)) { f.handover = 'delivery'; f.deliveryAddress = shot.issuePlace; source = 'ws'; }
  else if (shot.issuePlace || (delivery === 0 && extras.length && !place?.handover)) { f.handover = shot.issuePlace ? 'pickup' : ''; source = shot.issuePlace ? 'ws' : null; }
  if (!f.handover && delivery) { f.handover = 'delivery'; source = 'ws'; }
  if (!f.handover && place?.handover) {
    f.handover = place.handover;
    if (place.address) f.deliveryAddress = place.address;
    source = place.source || 'group';
  }
  if (f.handover === 'delivery') {
    if (delivery) f.deliveryFee = String(delivery);
    if (!f.deliveryAddress && place?.address) { f.deliveryAddress = place.address; source = source || place.source; }
  }
  if (!f.handover) { f.handover = 'pickup'; ask.push('place'); }
  else if (f.handover === 'delivery' && !f.deliveryAddress) ask.push('place');
  f.deliveryTime = shot.startTime || place?.time || '';
  // Забор техники у клиента в конце аренды
  const back = sumOf(PICKUP_RE);
  if ((shot.returnPlace && !OFFICE_RE.test(shot.returnPlace)) || back || place?.returnPickup === 'yes') {
    f.returnPickup = 'yes';
    if (back) f.returnFee = String(back);
    f.returnTime = shot.endTime || place?.returnTime || '';
  }
  // Шлемы у байка: из допов (цена за шлем на всю аренду), иначе из переписки, иначе 0 и «❓ уточнить»
  if (bike) {
    const n = Math.min(4, qtyOf(HELMET_RE));
    if (n) {
      const per = Math.round(sumOf(HELMET_RE) / n);
      f.helmets = String(n);
      if (per === 500 || per === 800) f.helmetMode = String(per);
      else if (per === 0) { f.helmetMode = 'free'; f.helmetFreeReason = 'other'; f.helmetFreeNote = 'Автопрокат'; }
      else { f.helmetMode = 'own'; f.helmetPrice = String(per); }
    } else if (place?.helmets) { f.helmets = String(place.helmets); }
    else { f.helmets = '0'; ask.push('helmets'); }
  } else {
    const seats = Math.min(3, qtyOf(SEAT_RE));
    if (seats) f.childSeat = String(seats);
  }
  const other = extras.filter((x) => ![HELMET_RE, SEAT_RE, DELIVERY_RE, PICKUP_RE].some((re) => re.test(x.name)));
  f.note = ['Автопрокат', shot.tariff ? `тариф ${shot.tariff}` : '', shot.perDay && shot.days ? `${shot.perDay} × ${shot.days}` : '',
    ...other.map((x) => `${x.name}${x.thb ? ` ${x.thb} ฿` : ''}`)].filter(Boolean).join(' · ').slice(0, 200);
  return { form: f, ask, placeFrom: source, placeQuote: place?.quote || null };
}

/** Место и шлемы: ИИ ищет в рабочей группе (60 дней) и переписке клиента. Нет ИИ или ничего не нашёл — null */
async function placeFromMessages(shot, vehicle, staff) {
  try {
    const since = new Date(Date.now() - PLACE_DAYS * DAY_MS).toISOString();
    const msgs = q().groupAbout.all(since, canonKey(vehicle.plate), 30).reverse().map((m) => ({ src: 'group', at: m.ts.slice(0, 16), text: String(m.text || '').slice(0, 600) }));
    const tail = digits(shot.clientPhone).slice(-9);
    if (tail.length >= 8) {
      for (const c of q().chats.all().filter((x) => digits(x.phone).endsWith(tail) || digits(x.address).endsWith(tail)).slice(0, 2)) {
        msgs.push(...q().chatMsgs.all(c.chat_key, since).reverse().map((m) => ({ src: 'chat', at: m.at.slice(0, 16), text: `${m.who}: ${String(m.text).slice(0, 400)}` })));
      }
    }
    if (!msgs.length) return null;
    const { findPlaceInMessages } = await import('./ai/wsBooking.js');
    const booking = `${vehicle.clientModel || vehicle.model || ''} #${vehicle.plate}, ${shot.start} ${shot.startTime || ''} → ${shot.end} ${shot.endTime || ''}, client ${shot.clientName || '—'}`;
    return await findPlaceInMessages(booking, msgs, staff);
  } catch (err) {
    console.error('WS import: place search failed:', err.code || err.message);
    return null;
  }
}

/* ------------------------------------------------------------ Внести бронь */

/**
 * Поставить бронь портала по переносу. staff — кто ставит (Аналитик или человек).
 * byAnalyst — Аналитик сам: запись в «Сделал сам» с «Отменить». Возвращает перенос
 */
export async function applyImport(id, staff, { byAnalyst = false, place = undefined, fix = null } = {}) {
  const imp = q().one.get(Number(id) || 0);
  if (!imp) throw new HttpError(404, 'not_found');
  if (imp.state === 'done') throw new HttpError(409, 'already_done');
  const d = parse(imp.data, {});
  if (!d.shot) throw new HttpError(409, 'no_shot');
  // Сотрудник дополнил в карточке «❓ Проверить»: телефон и имя, даты, машину
  const shot = { ...d.shot };
  if (fix?.phone) shot.clientPhone = clean(fix.phone, 40);
  if (fix?.name) shot.clientName = clean(fix.name, 100);
  if (fix && isDay(fix.from) && isDay(fix.to)) {
    if (fix.to < fix.from) throw new HttpError(400, 'date_order');
    Object.assign(shot, { start: fix.from, end: fix.to });
  }
  const vehicle = fix?.vehicleId ? getVehicle(Number(fix.vehicleId)) : vehicleByPlate(imp.plate || shot.plate);
  if (!vehicle) throw new HttpError(409, 'no_car');
  if (!shot.start || !shot.end) throw new HttpError(409, 'no_dates');
  if (d.kind === 'rent' || String(imp.sig || '').startsWith('wsrent:')) return applyRent(imp, d, shot, vehicle, staff, { byAnalyst, fix });
  // Хватает телефона: имени нет — из базы клиентов по телефону; нет и там — клиент по номеру и «❓ имя»
  const contact = shotContact(shot);
  if (!contact.phone) throw new HttpError(409, 'no_client');
  let askName = false;
  if (!contact.name) {
    const { clientByContact } = await import('./crm.js');
    const known = await clientByContact(contact.phone).catch(() => null);
    if (known?.name) contact.name = known.name;
    else { contact.name = contact.phone; askName = true; }
  }
  Object.assign(shot, { clientName: contact.name, clientPhone: contact.phone });
  const full = getVehicle(vehicle.id) || vehicle;
  // Место и шлемы не видны на скриншоте — поискать в сообщениях
  const plain = formFromShot(shot, full, null);
  const found = place !== undefined ? place : plain.ask.length ? await placeFromMessages(shot, full, staff) : null;
  const { form, ask, placeFrom, placeQuote } = found ? formFromShot(shot, full, found) : plain;
  if (askName) ask.unshift('name');
  const prepaid = d.pay?.prepaid ?? shot.prepaid ?? 0;
  form.wsImport = { importId: imp.id, at: nowIso(), by: who(staff), tariff: shot.tariff || '', perDay: shot.perDay || 0, days: shot.days || 0,
    startTime: shot.startTime || '', endTime: shot.endTime || '', prepaid, ask, placeFrom, placeQuote };
  const { importWsBooking } = await import('./operations.js');
  const r = await importWsBooking(form, staff);
  // Дополненное сотрудником — в перенос (видно в карточке); машину выбрали другую — госномер переноса тоже
  if (fix) d.fixed = { by: who(staff), at: nowIso(), ...Object.fromEntries(Object.entries({ name: fix.name, from: fix.from, to: fix.to, vehicleId: fix.vehicleId }).filter(([, v]) => v)) };
  d.shot = { ...d.shot, clientName: askName ? '' : contact.name, clientPhone: contact.phone, start: shot.start, end: shot.end };
  if (full.plate !== imp.plate) q().set.run(imp.state, imp.why, JSON.stringify(d), full.plate, plateKey(full.plate), imp.sig, imp.ws_from || shot.start, imp.ws_to || shot.end, nowIso(), imp.id);
  d.opId = r.opId;
  d.ask = ask;
  d.placeFrom = placeFrom;
  d.placeQuote = placeQuote;
  let actionId = null;
  if (byAnalyst) {
    const { recordWsImport } = await import('./analyst.js');
    actionId = recordWsImport(imp.id, { importId: imp.id, opId: r.opId, plate: full.plate, model: full.clientModel || full.model || '', vehicleId: full.id,
      from: form.bookFrom, to: form.bookTo, client: shot.clientName, total: Number(form.total) || 0, prepaid, ask, placeFrom });
  }
  q().setOp.run(r.opId, actionId, JSON.stringify(d), nowIso(), imp.id);
  invalidateFleet();
  // Предоплата — ищем в «Финансах» и группе; другие машины с теми же датами — «тот же клиент?»
  const fresh = q().one.get(imp.id);
  if (prepaid > 0) await setPrepaid(fresh, d, prepaid, staff);
  await findSiblings(q().one.get(imp.id));
  console.log(`WS import #${imp.id}: booking op${r.opId} #${full.plate} ${form.bookFrom}–${form.bookTo} by ${staff.email}${ask.length ? ` · ask ${ask.join(',')}` : ''}`);
  return q().one.get(imp.id);
}

/** Час выдачи со скриншота (ЧЧ:ММ) в день start по Бангкоку → мс; часа нет — полдень */
export function rentStartMs(start, time) {
  const hm = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(time || '').trim());
  return Date.parse(`${start}T${hm ? `${hm[1].padStart(2, '0')}:${hm[2]}` : '12:00'}:00+07:00`);
}

/** Сумма аренды со скриншота: итог, иначе цена аренды, иначе цена за день × дни */
const shotSum = (s) => Number(s.total) || Number(s.rent) || (Number(s.perDay) || 0) * (Number(s.days) || 0);

/**
 * Аренда только в Автопрокате → аренда в портале (без отчёта в группу, без денег). Идёт — событие «аренда» с часа
 * выдачи до даты возврата, старая проверка «Верно: Автопрокат» снята; закончилась — прошлая аренда с ценой со скриншота
 */
async function applyRent(imp, d, shot, vehicle, staff, { byAnalyst = false, fix = null } = {}) {
  const now = Date.now();
  const at = rentStartMs(shot.start, shot.startTime);
  if (!Number.isFinite(at) || at > now) throw new HttpError(409, 'rent_future');
  // Час возврата на скриншоте; часа нет — расчётный
  const endAt = rentStartMs(shot.end, shot.endTime || '16:00');
  const ended = endAt <= now;
  const contact = shotContact(shot);
  if (!contact.phone) throw new HttpError(409, 'no_client');
  if (!contact.name) {
    const { clientByContact } = await import('./crm.js');
    const known = await clientByContact(contact.phone).catch(() => null);
    contact.name = known?.name || '';
  }
  const full = getVehicle(vehicle.id) || vehicle;
  const snap = await getPortalSnapshot().catch(() => null);
  const car = (snap?.cars || []).find((c) => plateKey(c.plate) === plateKey(full.plate)) || null;
  if (!ended && car && car.portalStatus === 'rent' && !car.wsRent) throw new HttpError(409, 'in_portal');
  let r;
  try {
    r = enterWsRent({ vehicle: full, from: shot.start, to: shot.end, startMs: at, endMs: endAt, contact, sum: shotSum(shot),
      note: '📥 из Автопроката (перенос по скриншоту, без отчёта в группу)' }, staff, now);
  } catch (err) {
    if (err.code) throw new HttpError(409, err.code);
    throw err;
  }
  if (fix) d.fixed = { by: who(staff), at: nowIso(), ...Object.fromEntries(Object.entries({ name: fix.name, from: fix.from, to: fix.to, vehicleId: fix.vehicleId }).filter(([, v]) => v)) };
  d.shot = { ...d.shot, clientName: contact.name, clientPhone: contact.phone, start: shot.start, end: shot.end };
  d.kind = 'rent';
  d.eventId = r.eventId;
  d.check = r.check;
  d.past = r.kind === 'past';
  let actionId = null;
  if (byAnalyst) {
    const { recordWsImport } = await import('./analyst.js');
    actionId = recordWsImport(imp.id, { importId: imp.id, kind: 'rent', past: d.past, eventId: r.eventId, plate: full.plate, model: full.clientModel || full.model || '', vehicleId: full.id,
      from: shot.start, to: shot.end, client: contact.name || contact.phone, total: Number(shot.total) || 0, prepaid: 0, ask: [] });
  }
  if (full.plate !== imp.plate) q().set.run(imp.state, imp.why, JSON.stringify(d), full.plate, plateKey(full.plate), imp.sig, imp.ws_from || shot.start, imp.ws_to || shot.end, nowIso(), imp.id);
  q().setOp.run(null, actionId, JSON.stringify(d), nowIso(), imp.id);
  invalidateFleet();
  console.log(`WS import #${imp.id}: ${d.past ? 'past ' : ''}rent event #${r.eventId} #${full.plate} ${shot.start}–${shot.end} by ${staff.email}`);
  return q().one.get(imp.id);
}

/**
 * Предоплата по брони: в «Финансах» новыми деньгами не вносим. Нашли такой же приход по машине или
 * клиенту (портал или отчёт группы) — привязываем словами; нет — вопрос Аналитика «Внести»
 */
async function setPrepaid(imp, d, amount, staff) {
  d.prepaid = { amount, found: amount > 0 ? findPrepaid(imp, d, amount) : null };
  // В брони — сумма со скриншота (пока в портал не внесут саму оплату)
  if (imp.op_id) {
    const row = db.raw.prepare('SELECT form FROM op_drafts WHERE id = ?').get(imp.op_id);
    const form = parse(row?.form, null);
    if (form?.wsImport) {
      form.wsImport.prepaid = amount;
      db.raw.prepare('UPDATE op_drafts SET form = ? WHERE id = ?').run(JSON.stringify(form), imp.op_id);
    }
  }
  if (amount > 0 && !d.prepaid.found) {
    const v = vehicleByPlate(imp.plate);
    const shot = d.shot || {};
    try {
      const { proposeNow } = await import('./analyst.js');
      const out = await proposeNow({
        key: `wsprepay:${imp.id}`, rule: 'cash_msg', kind: 'cash', target: `op:${imp.op_id}`, confidence: 80, ask: true,
        data: { messageId: null, ts: nowIso(), author: null, plate: v?.plate || imp.plate, model: v?.clientModel || v?.model || null, vehicleId: v?.id || null,
          text: `Предоплата брони из Автопроката #${imp.plate} ${dm(shot.start)}–${dm(shot.end)}${shot.clientName ? ` · ${shot.clientName}` : ''}: в «Финансах» и группе не нашли`,
          amount, currency: 'THB', dir: 'in', category: 'rent', day: todayIso(), wsImport: imp.id, opId: imp.op_id }
      });
      d.prepaid.asked = out;
    } catch (err) { console.error(`WS import #${imp.id}: prepay question failed:`, err.message); }
  }
  q().setData.run(JSON.stringify(d), nowIso(), imp.id);
  return d.prepaid;
}

/** Предоплата уже есть в загруженной кассе Автопроката: та же сумма и та же машина. d — { plate, amount, ts? } */
export function prepaidInCashbook({ plate, amount, ts = null }) {
  const since = new Date((Date.parse(ts || '') || Date.now()) - PREPAY_DAYS * DAY_MS).toISOString();
  const r = q().cashbook.all(Number(amount) || 0, since).find((x) => ['prepaid', 'rent'].includes(PURPOSE_GROUP[x.purpose]) && plate && canonKey(x.plate) === canonKey(plate));
  return r ? { src: 'cashbook', id: r.id, at: r.ts, text: `${r.income} ฿ · ${r.purpose}${r.account ? ` · ${r.account}` : ''}`.slice(0, 160) } : null;
}

/** Такой же приход за 120 дней: портал (машина или имя клиента), касса Автопроката или отчёт группы с госномером и суммой */
export function findPrepaid(imp, d, amount) {
  const since = new Date(Date.now() - PREPAY_DAYS * DAY_MS).toISOString();
  const v = vehicleByPlate(imp.plate);
  const name = String(d.shot?.clientName || '').toLowerCase().split(/\s+/).filter((w) => w.length >= 3);
  for (const m of q().moneyIn.all(amount, since)) {
    if (m.kind === 'booking' && m.vehicle_id && v && m.vehicle_id !== v.id) continue;
    const party = String(m.party || '').toLowerCase();
    if ((v && (m.vehicle_id === v.id || plateKey(m.plate) === plateKey(v.plate))) || name.some((w) => party.includes(w))) {
      return { src: 'portal', id: m.id, at: m.at, text: `${m.thb} ฿${m.party ? ` · ${m.party}` : ''}${m.note ? ` · ${m.note}` : ''}`.slice(0, 160) };
    }
  }
  const booked = prepaidInCashbook({ plate: imp.plate, amount });
  if (booked) return booked;
  const variants = [String(amount), new Intl.NumberFormat('en-US').format(amount), new Intl.NumberFormat('en-US').format(amount).replace(/,/g, ' '),
    amount >= 1000 && amount % 1000 === 0 ? `${amount / 1000}k` : null].filter(Boolean);
  for (const m of q().groupAbout.all(since, canonKey(imp.plate), 100)) {
    const t = String(m.text || '');
    if (variants.some((x) => new RegExp(`(^|[^\\d])${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\d]|$)`, 'i').test(t))) {
      return { src: 'group', id: m.id, at: m.ts, text: t.replace(/\s+/g, ' ').slice(0, 160) };
    }
  }
  return null;
}

/** Другие брони Автопроката с теми же датами (скорее всего тот же клиент взял несколько машин) */
async function findSiblings(imp) {
  if (!imp || imp.parent_id) return;
  const d = parse(imp.data, {});
  const rows = await wsOnlyList();
  const sibs = rows.filter((r) => r.sig !== imp.sig && r.from === imp.ws_from && (r.to ? r.to === imp.ws_to : !imp.ws_to || r.seen >= imp.ws_to) && !q().bySig.get(r.sig));
  if (!sibs.length) return;
  d.siblings = sibs.map((r) => ({ sig: r.sig, plate: r.plate, model: r.model, from: r.from, to: r.to }));
  d.same = null;
  q().setData.run(JSON.stringify(d), nowIso(), imp.id);
}

/** «Тот же клиент?» — «Да»: перенести те же даты у других машин с тем же клиентом и ценой (предоплата — только у первой) */
export async function answerSame(id, yes, staff) {
  const imp = q().one.get(Number(id) || 0);
  if (!imp) throw new HttpError(404, 'not_found');
  const d = parse(imp.data, {});
  if (!d.siblings?.length || d.same) throw new HttpError(409, 'already_answered');
  d.same = { answer: yes ? 'yes' : 'no', at: nowIso(), by: who(staff) };
  q().setData.run(JSON.stringify(d), nowIso(), imp.id);
  if (!yes) return { done: 0 };
  const rows = await wsOnlyList();
  let done = 0;
  const failed = [];
  for (const s of d.siblings) {
    const row = rows.find((r) => r.sig === s.sig);
    if (!row || q().bySig.get(row.sig)) continue;
    const shot = { ...d.shot, plate: plateKey(row.plate), model: row.model, start: row.from, end: row.to || d.shot.end, prepaid: 0 };
    const at = nowIso();
    const child = Number(q().add.run(at, staff.email, who(staff), row.plate, plateKey(row.plate), row.sig, row.from, row.to, 'reading', null,
      JSON.stringify({ shot, same: { from: imp.id } }), imp.id, at).lastInsertRowid);
    try {
      await applyImport(child, staff, { place: d.ask?.includes('place') ? null : undefined });
      done += 1;
    } catch (err) {
      q().setState.run('check', err.code || err.message || 'failed', nowIso(), child);
      failed.push(row.plate);
    }
  }
  return { done, failed };
}

/* ------------------------------------------------------------ Отмена, удаление */

/**
 * «Отменить» перенос: бронь портала — тихо отменена (без группы), перенос — «отменён», предупреждение
 * «бронь только в Автопрокате» вернётся. fromAnalyst — отмена пришла из «Сделал сам» (запись там уже меняется)
 */
export async function undoImport(id, staff, fromAnalyst = false) {
  const imp = q().one.get(Number(id) || 0);
  if (!imp) throw new HttpError(404, 'not_found');
  if (imp.state !== 'done') throw new HttpError(409, 'not_done');
  if (imp.action_id && !fromAnalyst) {
    const { undoAction } = await import('./analyst.js');
    await undoAction(imp.action_id, staff);
    return q().one.get(imp.id);
  }
  const d = parse(imp.data, {});
  if (d.kind === 'rent' && d.eventId) {
    // Аренда из Автопроката: событие отменено, проверка «Верно: Автопрокат» — как была
    undoWsRent({ eventId: d.eventId, check: d.check }, staff);
  }
  const { cancelOpQuietly } = await import('./opsRegistry.js');
  if (imp.op_id) cancelOpQuietly(imp.op_id, staff, 'перенос из Автопроката отменён');
  q().setState.run('undone', null, nowIso(), imp.id);
  invalidateFleet();
  console.log(`WS import #${imp.id} undone by ${staff.email}`);
  return q().one.get(imp.id);
}

/** «Удалить»: перенос не нужен (скриншот не тот, бронь уже отменили) */
export function dropImport(id, staff) {
  const imp = q().one.get(Number(id) || 0);
  if (!imp) throw new HttpError(404, 'not_found');
  if (imp.state === 'done') throw new HttpError(409, 'use_undo');
  q().setState.run('dropped', `by ${who(staff)}`, nowIso(), imp.id);
  return true;
}

/* ------------------------------------------------------------ Список для портала */

const askOf = (d) => (Array.isArray(d.ask) ? d.ask : []);

/** Перенос — для портала. Клиент — только тем, кому видны клиенты */
function view(imp, staff, opState = null) {
  const d = parse(imp.data, {});
  const s = d.shot || {};
  const clients = can(staff, 'clients.view');
  return {
    id: imp.id, at: imp.at, by: imp.by_name || imp.by_email, plate: imp.plate, sig: imp.sig, from: imp.ws_from, to: imp.ws_to,
    state: imp.state, why: imp.why, opId: imp.op_id || null, opState, analyst: Boolean(imp.action_id), parent: imp.parent_id || null,
    kind: d.kind === 'rent' || String(imp.sig || '').startsWith('wsrent:') ? 'rent' : 'reserve', past: Boolean(d.past), eventId: d.eventId || null,
    shot: {
      client: clients ? s.clientName || '' : s.clientName ? '•••' : '', phone: clients ? s.clientPhone || '' : '',
      start: s.start || '', startTime: s.startTime || '', end: s.end || '', endTime: s.endTime || '', days: s.days || 0, model: s.model || '',
      plate: s.plate || '', tariff: s.tariff || '', perDay: s.perDay || 0, rent: s.rent || 0, total: s.total || 0,
      deposit: s.deposit || 0, depositCurrency: s.depositCurrency || 'THB', extras: s.extras || [], issuePlace: s.issuePlace || '', returnPlace: s.returnPlace || ''
    },
    prepaid: d.prepaid || (d.pay ? { amount: d.pay.prepaid } : s.prepaid ? { amount: s.prepaid } : null),
    ask: askOf(d), placeFrom: d.placeFrom || null, placeQuote: d.placeQuote || null,
    // У переноса «тот же клиент» в same лежит только ссылка на первый перенос, это не ответ
    siblings: d.siblings || [], same: d.same?.answer ? d.same : null,
    shots: q().shotsOf.all(imp.id).map((x) => ({ id: x.id, kind: x.kind, state: x.state, error: x.error }))
  };
}

let lastResume = 0;
/** Скриншоты, застрявшие в чтении (сервер перезапускали), — прочитать снова */
function resumeStuck() {
  if (Date.now() - lastResume < 60000) return;
  lastResume = Date.now();
  for (const s of q().stuck.all(new Date(Date.now() - 3 * 60000).toISOString())) enqueue(s.id);
  recheckNoClient().catch((err) => console.error('WS import: re-check of «no client» imports failed:', err.message));
}

/**
 * Раньше перенос останавливался без имени клиента («нет имени или телефона»). Теперь хватает телефона:
 * такие переносы Аналитик проверяет заново и вносит сам (включён и не в пробном режиме), иначе — «Проверить»
 * с кнопкой «✅ Внести бронь». Без телефона — остаются «❓ Проверить» (решение владельца 17.12)
 */
export async function recheckNoClient() {
  const list = q().recent.all(new Date(Date.now() - 30 * DAY_MS).toISOString()).filter((x) => x.state === 'check' && x.why === 'no_client');
  let done = 0;
  for (const imp of list) {
    const d = parse(imp.data, {});
    if (!d.shot || !shotContact(d.shot).phone || !vehicleByPlate(imp.plate) || !d.shot.start || !d.shot.end) continue;
    const { analystOn, analystTasks, isDry, BY } = await import('./analyst.js');
    if (analystOn() && analystTasks().status && !isDry()) {
      try {
        await applyImport(imp.id, BY, { byAnalyst: true });
        done += 1;
        continue;
      } catch (err) {
        q().setState.run('check', err.code || err.message || 'failed', nowIso(), imp.id);
        continue;
      }
    }
    q().setState.run('check', 'confirm', nowIso(), imp.id);
  }
  if (list.length) console.log(`WS import: ${list.length} «no client» import(s) re-checked, ${done} placed by the Analyst`);
  return done;
}

/** GET /api/staff/wsimport?plate= — брони «только в Автопрокате» и переносы за 30 дней */
export async function wsImportList(staff, req, res, url) {
  need(staff);
  resumeStuck();
  const key = plateKey(url.searchParams.get('plate') || '');
  const rows = (await wsOnlyList()).filter((r) => !key || r.key === key);
  const opState = db.raw.prepare('SELECT state, status FROM op_drafts WHERE id = ?');
  const imports = q().recent.all(new Date(Date.now() - 30 * DAY_MS).toISOString())
    .filter((x) => !key || x.plate_key === key)
    .map((x) => {
      const op = x.op_id ? opState.get(x.op_id) : null;
      return view(x, staff, op ? op.state || op.status : null);
    });
  const bySig = new Map(imports.filter((x) => x.sig && !['undone', 'dropped'].includes(x.state)).map((x) => [x.sig, x]));
  const loose = q().looseShots.all(new Date(Date.now() - 2 * DAY_MS).toISOString())
    .filter((x) => x.state !== 'done').map((x) => ({ id: x.id, state: x.state, error: x.error, kind: x.kind, at: x.at, by: x.by_name || x.by_email, sig: x.sig }));
  // «Нет машины с таким госномером» — выбор машины из парка прямо в карточке
  const cars = imports.some((x) => x.state === 'check' && x.why === 'no_car')
    ? listVehicles().filter((v) => v.status !== 'archived' && v.plate).map((v) => ({ id: v.id, plate: v.plate, model: v.clientModel || v.model || '' }))
      .sort((a, b) => a.model.localeCompare(b.model) || a.plate.localeCompare(b.plate))
    : [];
  sendJson(res, 200, {
    // У аренды — ещё и когда появилась в Автопрокате и как менялся её конец
    rows: rows.map((r) => ({ ...r, story: wsRentStory(r), import: bySig.get(r.sig) || (r.alias ? bySig.get(r.alias) : null) || null })),
    mistakes: wsMistakes().filter((m) => !key || plateKey(m.plate) === key),
    imports,
    cars,
    shots: loose,
    reading: loose.filter((x) => x.state === 'reading').length + imports.filter((x) => x.state === 'reading').length
  });
}

/** POST /api/staff/wsimport/act { id, act: apply | drop | undo | same | mistake | unmistake, answer, sig } */
export async function wsImportAct(staff, req, res) {
  need(staff);
  const body = await readJson(req);
  const id = Number(body.id) || 0;
  if (body.act === 'apply') {
    // Поля из карточки «❓ Проверить»: телефон и имя, даты, машина (то, чего не было на скриншоте)
    const f = body.fix && typeof body.fix === 'object' ? body.fix : null;
    const fix = f ? { phone: clean(f.phone, 40), name: clean(f.name, 100), from: isDay(f.from) ? f.from : '', to: isDay(f.to) ? f.to : '', vehicleId: Number(f.vehicleId) || 0 } : null;
    return sendJson(res, 200, { ok: true, import: view(await applyImport(id, staff, { fix }), staff) });
  }
  if (body.act === 'drop') {
    if (body.shot) {
      const s = q().shot.get(Number(body.shot) || 0);
      if (s && !s.import_id) { q().dropShot.run(s.id); fs.rmSync(path.join(DIR, s.file), { force: true }); }
      return sendJson(res, 200, { ok: true });
    }
    dropImport(id, staff);
    return sendJson(res, 200, { ok: true });
  }
  if (body.act === 'undo') return sendJson(res, 200, { ok: true, import: view(await undoImport(id, staff), staff) });
  if (body.act === 'same') return sendJson(res, 200, { ok: true, ...(await answerSame(id, body.answer === 'yes', staff)) });
  // «Ошибка в Автопрокате» у аренды: такой аренды не было — из списка, предупреждений и вопросов уходит
  if (body.act === 'mistake') {
    const row = (await wsOnlyList()).find((r) => r.kind === 'rent' && r.sig === String(body.sig || ''));
    if (!row) throw new HttpError(404, 'not_found');
    const snap = row.ended ? null : await getPortalSnapshot().catch(() => null);
    markWsMistake(row, staff, (snap?.cars || []).find((c) => plateKey(c.plate) === row.key) || null);
    refreshAnalyst();
    return sendJson(res, 200, { ok: true });
  }
  if (body.act === 'unmistake') {
    if (!unmarkWsMistake(String(body.sig || ''))) throw new HttpError(404, 'not_found');
    return sendJson(res, 200, { ok: true });
  }
  throw new HttpError(400, 'bad_act');
}

/** Вопросы Аналитика об этой аренде и предупреждения — пересчитать сразу, а не через обход */
function refreshAnalyst() {
  import('./analyst.js').then(async (m) => { m.tidyHypotheses(await getPortalSnapshot().catch(() => null)); }).catch((err) => console.error('WS import: Analyst refresh failed:', err.message));
  import('./dashboard.js').then((m) => m.resetProblemsCache()).catch(() => null);
}

/** POST /api/staff/wsimport/asked { opId, what } — «✓ Уточнили» у брони из Автопроката */
export async function wsImportAsked(staff, req, res) {
  if (!mayImport(staff) && !can(staff, 'requests.view')) throw new HttpError(403, 'no_access');
  const body = await readJson(req);
  const { clearWsAsk } = await import('./opsRegistry.js');
  const ask = clearWsAsk(Number(body.opId) || 0, ['name', 'place', 'helmets', 'pay'].includes(body.what) ? body.what : null, staff);
  const imp = q().byOp.get(Number(body.opId) || 0);
  if (imp) {
    const d = parse(imp.data, {});
    d.ask = ask;
    q().setData.run(JSON.stringify(d), nowIso(), imp.id);
  }
  invalidateFleet();
  sendJson(res, 200, { ok: true, ask });
}

/**
 * «🏠 Мой день» менеджера: брони из Автопроката с «❓ уточнить», до выдачи 2 дня и меньше.
 * [{ kind: 'ws_ask', opId, plate, vehicle, from, to, client, ask }]
 */
export async function wsAskItems(now = Date.now(), withClients = true) {
  const { activeBookings } = await import('./opsRegistry.js');
  const today = todayIso(new Date(now));
  const until = todayIso(new Date(now + ASK_DAYS * DAY_MS));
  return activeBookings().filter((b) => b.ws?.ask?.length && b.from >= today && b.from <= until)
    .map((b) => ({ kind: 'ws_ask', opId: b.opId, plate: b.plate, vehicle: b.vehicle, vehicleId: b.vehicleId, from: b.from, to: b.to,
      client: withClients ? b.clientName : '', ask: b.ws.ask }));
}

export { STATES };
