/**
 * ============================================================================
 * «＋ Операция» — сотрудник выбирает, что делает (бронь, выдача, возврат…) и с кем (техника
 * или клиент из базы; нового клиента — вручную или с фото документов), прикладывает фото и
 * пару слов; ИИ заполняет поля этой операции, человек проверяет и подтверждает.
 * ============================================================================
 *   Выдача  — новый договор с данными с фото («Документы»), дальше «Выдать технику»
 *   Возврат — акт возврата к договору (пробег, топливо, повреждения, удержания,
 *             фото), статус «Свободна», пробег в карточку
 *   Замена  — дополнение к договору, старая техника «Свободна», новая «В аренде»
 *   Сервис  — «В ремонт» / «Из ремонта» / ТО / пробег; чек ремонта — расход
 *   Расход  — чек: сумма, статья, техника → «Финансы» и кабинет инвестора
 *
 * Операция — черновик на сервере: фото с телефона сразу видны на компьютере того же
 * сотрудника; распознать, поправить поля и подтвердить можно с любого устройства.
 * Фото черновика лежат закрыто и удаляются, когда операцию подтвердили или удалили
 * (фото техники переходят в документы, чек — к расходу); незавершённые — через 7 дней.
 *
 * Статусы — как из «Парка» (с отчётом в рабочую группу WhatsApp), документы — как
 * из «Документов». Права: выдача, возврат, замена — «Парк» и «Документы» (меняет);
 * сервис — «Парк» (меняет); расход — «Парк» (меняет) или «Финансы».
 *
 *   GET  /api/staff/op/drafts                 — мои открытые операции
 *   POST /api/staff/op/draft { hint }         — новая · GET /api/staff/op/draft?id=
 *   POST /api/staff/op/draft/photo?id=        — фото (JPEG) · GET …/photo?id=&i= · POST …/photo/delete
 *   POST /api/staff/op/draft/update           — записка, вид, поля формы
 *   POST /api/staff/op/draft/recognize        — ИИ по фото и записке (анкета выбранного вида)
 *   POST /api/staff/op/draft/client           — клиента нет в базе: ИИ читает его документы с фото
 *   POST /api/staff/op/draft/apply            — подтвердить · POST …/cancel · POST …/attach (выдача → договор)
 *   GET  /api/staff/op/vehicle?id=            — техника, её статус и договор
 *   GET  /api/staff/expenses?from=&to= · GET /api/staff/expenses/photo?id= · POST /api/staff/expenses/delete
 * ============================================================================
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import * as db from './db.js';
import { HttpError, sendJson, readJson, readBody } from './http.js';
import { can, isExternal } from './roles.js';
import { isStopped } from './saleStop.js';
import { isOwnerOrAdmin, mayKind, anyKind, allowedOps } from './opPerms.js';
import { todayIso } from './dates.js';
import { getVehicle, vehicleByPlate, updateVehicleStats, setRepair, setVehicleParking, FleetError } from './fleetStore.js';
import { getParking } from './parkings.js';
import { returnReport, extensionReport, swapReport, serviceReport, readyReport, vehicleTitle, portalMark } from './groupReport.js';
import { isSold } from './sold.js';
import { invalidateFleet, getPortalSnapshot, getFleet, plateKey, comboGrid } from './fleet.js';
import { planFrom, COMBO_MIN_DAYS } from './combo.js';
import { quotePlate, TIER_LABELS } from './pricing.js';
import { priceSnap } from './bookingCalcView.js';
import { rentalDays } from './format.js';
import { addStatusEvent, eventReport, setEventWa, invalidateStatuses, confirmAfterEvent, StatusError, eventsOfOp, undoEvent, freeOnDates } from './vehicleStatus.js';
import { bookingExtras, bookingReport, bookingCalc, CLIENT_PAY, HANDOVER, HELMET_MODES, HELMET_FREE, isThbDeposit, DEPOSIT_CURRENCIES } from './bookingExtras.js';
import { deliveryPrices, DELIVERY_HOURS } from './kb.js';
import { postFleetEvent, postMoneyEvent, postMoneyCopy } from './wabot.js';
import { STAFF_PAY, MONEY_KINDS, payees, payeeOf, courierPicks, courierOf } from './payees.js';
import { saveDocument, deleteDocument, contractFor, contractOfSpan, contractById, addDocPhotos, docBrief, savePendingPhotos, DocError, ownRentals, myStaffId } from './documents.js';
import { archivePhotos } from './vehicleMedia.js';
import { photoMeta, sameAsEarlier, returnPhotoFlags } from './photoCheck.js';
import { bangkokDay } from './util.js';
import { currentRates } from './finance.js';
import { addCashMove, moveById, cancelMove, movesOfOp } from './cashMoves.js';
import { opScope, currentOpId } from './opContext.js';
import { presetSwapMode } from './deals.js';
import { recognizeOperation, OP_KINDS, SERVICE_ACTIONS } from './ai/operation.js';
import { EXPENSE_CATEGORIES, PAY_METHODS, CATEGORY_RU } from './expenseCategories.js';
import { joinNote, noteSays, needsNote } from './expenseNote.js';
import { carFor, noCarOf, NO_CAR_EN } from './expenseCar.js';
import { changeOfExpense } from './changeGiven.js';
import { payCategories, payCategoryKeys, payCategoryName } from './payCategories.js';
import { AiError } from './ai/claude.js';
import { AI_WAIT_CODES } from './ai/codes.js';
import { vehicleByPhoto, carNow, contractProposal, photoList, vehicleName, dayPart, sameName, VEHICLE_CAPTION } from './ai/proposal.js';
import { aiLang, warnText } from './ai/aiLang.js';
import { saveClient, clientByContact, clientForPrepay } from './crm.js';
import { prepayPlan, prepayCheck, levelOf, PREPAY_REASONS } from './prepay.js';
import { recordPrepayReview } from './prepayReviews.js';
import { discountSettings, recordBookingDiscount, setDecisionHandler, settleCharges, OTHER as OTHER_REASON } from './discounts.js';
import { agentBookingRequest, agentPriceTerms, ownPriceShare } from './agent.js';
import { comboCheck, comboReportLines, comboSnap } from './comboBooking.js';
import { otherRequests } from './requestDeals.js';
import { comboSegmentFor, comboSwapDone } from './opsRegistry.js';
import { markOwnBooking } from './agentMarks.js';
import { addServiceRecord, dropServiceOfOp, CareError } from './vehicleCare.js';
import { takesLast } from './requestSnatched.js';
import { extendClash, depositTaken, refundOver } from './opWarnings.js';

const EXPENSES_DIR = path.join(config.dataDir, 'expenses');
const DRAFTS_DIR = path.join(config.dataDir, 'op-drafts');
// Фото в «＋ Операция» на любом шаге (бронь, выдача, возврат…) — до 20
const MAX_DRAFT_PHOTOS = 20;
// Незавершённые операции удаляются ночью в 3:00 (Бангкок): те, к которым не возвращались с прошлого дня.
// Пустые (выбрали только вид и закрыли) — через час, если окно закрыли без «Удалить»
const CLEANUP_HOUR = 3;
const EMPTY_DRAFT_MS = 3600000;
const BKK_MS = 7 * 3600000;
const DAY_MS = 86400000;
// Подтверждение, которое идёт дольше 15 минут, считаем прерванным
const STUCK_MS = 15 * 60000;
// Повтор того же подтверждения в течение 10 минут — тот же ответ, без второй операции
const REPLAY_MS = 10 * 60000;
const SYSTEM = { email: 'system', name: 'Система' };

const q = {
  insert: db.raw.prepare(`INSERT INTO expenses (date, amount, currency, thb, category, plate, vehicle_id, method, vendor, note, by_email, by_name, created_at, op_id, staff_id, owner_money, account, no_car)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  markDone: db.raw.prepare('UPDATE op_drafts SET done_at = ?, staff_name = ? WHERE id = ?'),
  setReceipt: db.raw.prepare('UPDATE expenses SET receipt = ? WHERE id = ?'),
  complete: db.raw.prepare('UPDATE expenses SET category = ?, plate = ?, vehicle_id = ?, no_car = ?, staff_id = ?, vendor = ?, note = ? WHERE id = ?'),
  byId: db.raw.prepare('SELECT * FROM expenses WHERE id = ?'),
  between: db.raw.prepare('SELECT * FROM expenses WHERE deleted_at IS NULL AND date >= ? AND date <= ? ORDER BY date DESC, id DESC'),
  remove: db.raw.prepare('UPDATE expenses SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL'),
  draftNew: db.raw.prepare('INSERT INTO op_drafts (staff_email, hint, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'),
  draft: db.raw.prepare('SELECT * FROM op_drafts WHERE id = ?'),
  myOpen: db.raw.prepare("SELECT * FROM op_drafts WHERE staff_email = ? AND status = 'open' ORDER BY updated_at DESC LIMIT 20"),
  oldOpen: db.raw.prepare("SELECT id FROM op_drafts WHERE status = 'open' AND updated_at < ?"),
  openBefore: db.raw.prepare("SELECT * FROM op_drafts WHERE status = 'open' AND updated_at < ?"),
  draftSave: db.raw.prepare('UPDATE op_drafts SET hint = ?, note = ?, photos = ?, proposal = ?, form = ?, status = ?, result = ?, version = version + 1, updated_at = ? WHERE id = ?'),
  // Подтверждение: черновик «захватывается» одной командой — второй такой же запрос его уже не получит
  claim: db.raw.prepare("UPDATE op_drafts SET status = 'applying', updated_at = ? WHERE id = ? AND status = 'open'"),
  release: db.raw.prepare("UPDATE op_drafts SET status = 'open', updated_at = ? WHERE id = ? AND status = 'applying'"),
  stuck: db.raw.prepare("SELECT * FROM op_drafts WHERE status = 'applying' AND updated_at < ?"),
  expOfOp: db.raw.prepare('SELECT id FROM expenses WHERE op_id = ? AND deleted_at IS NULL'),
  expDrop: db.raw.prepare('UPDATE expenses SET deleted_at = ?, deleted_by = ?, deleted_reason = ? WHERE id = ? AND deleted_at IS NULL'),
  // Проведённые за сутки (не отменённые) — искать похожую операцию перед сохранением
  doneSince: db.raw.prepare("SELECT * FROM op_drafts WHERE status = 'done' AND done_at >= ? AND (state IS NULL OR state != 'cancelled') ORDER BY id DESC LIMIT 300")
};

// Не статья расхода: её нет в форме, портал ставит сам
const CHANGE_LABEL = 'Сдача клиентам';
const CATEGORY_EN = {
  fuel: 'Fuel', repair: 'Repair', wash: 'Wash', delivery: 'Delivery/taxi', office: 'Office', insurance: 'Insurance', tax: 'Tax', ads: 'Ads',
  it: 'IT', salary: 'Salary', overtime: 'Staff overtime', owners: 'Owner payout', refunds: 'Refund', agents: 'Agent commission', loan: 'Loan payment', vehicles: 'Vehicle purchase', personal: 'Personal', other: 'Other'
};

// Кто какие операции проводит — opPerms.js
export { allowedOps };

const num = (v) => {
  const n = Number(String(v ?? '').replace(/[\s,]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const int = (v) => { const n = num(v); return n !== null && n >= 0 && String(v ?? '').trim() !== '' ? Math.round(n) : null; };
const fuel = (v) => (/^[0-8]$/.test(String(v ?? '')) ? Number(v) : null);
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const money = (list) => (Array.isArray(list) ? list : []).slice(0, 20).map((x) => ({ text: text(x?.text, 200), thb: int(x?.thb) || 0 })).filter((x) => x.text || x.thb);
const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const bkkNow = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 16);

/* ------------------------------------------------ Техника и договор */

/** Договор, по которому техника сейчас в аренде (или последний на сегодня) */
function activeContract(vehicle, holder) {
  const today = todayIso();
  // Аренда — договор именно её (по ссылке или с того же дня), а не договор чужой брони на эти дни
  const brief = holder?.kind === 'rent' ? contractOfSpan(vehicle.plate, dayPart(holder.from) || today, dayPart(holder.to) || today, holder.docId) : contractFor(vehicle.plate, today, today);
  return brief ? contractById(brief.id) : null;
}

const contractView = (c, lang) => (c ? {
  id: c.id, number: c.number, lang: c.lang, name: c.data.renter?.name || '', phone: c.data.renter?.phone || '',
  from: c.data.from || null, to: c.end || c.data.to || null, deposit: c.data.deposit ?? null, returned: c.returned, perDay: c.data.perDay ?? null,
  // Залог: валюта и как его оставили — форма возврата подставит их сама
  depositCur: DEPOSIT_CURRENCIES.includes(c.data.depositCur) ? c.data.depositCur : 'THB', depositMethod: c.data.depositMethod || null,
  // Договор из отчёта группы: залог «на выбор» (20 000 ฿ или 600 $) — кнопками; составной — подсказкой
  depositOptions: c.data.group?.depositOptions || null, depositNote: c.data.group?.depositNote || '', fromGroup: c.data.source === 'group',
  vehicleId: c.data.vehicleId || null,
  equipment: c.equipment.map((e) => ({ key: e.key, given: e.ok, label: e.label[lang] || e.label.en }))
} : null);

/** Техника и что с ней: { vehicle, candidates, status, holder, renter, contract } */
async function vehicleState(read, lang) {
  const { vehicle, candidates } = vehicleByPhoto(read || {});
  if (!vehicle) return { vehicle: null, candidates, status: null, holder: null, renter: null, contract: null };
  const { car, holder, renter } = await carNow(vehicle.id);
  const full = getVehicle(vehicle.id);
  return {
    vehicle: { ...vehicle, mileage: full?.mileage ?? null }, candidates,
    status: car?.status || null, holder: holder ? { kind: holder.kind, from: dayPart(holder.from), to: dayPart(holder.to) } : null,
    renter: renter ? { name: renter.name, phone: renter.phone } : null,
    contract: contractView(activeContract(full, holder), lang)
  };
}

/** Техника, которую выбрал сотрудник: что с ней сейчас; contractId — договор именно этой аренды (из карточки) */
async function stateById(id, contractId, lang) {
  const v = getVehicle(id);
  if (!v) return null;
  const state = await vehicleState({ plate: v.plate, plateNumber: v.plate.replace(/\D/g, ''), model: vehicleName(v) }, lang);
  // vehicleState ищет по номеру — при похожих номерах берём именно выбранную
  if (state.vehicle?.id !== v.id) {
    const { car, holder, renter } = await carNow(v.id);
    Object.assign(state, {
      vehicle: { id: v.id, plate: v.plate, model: vehicleName(v), type: v.type, mileage: v.mileage ?? null }, candidates: [],
      status: car?.status || null, holder: holder ? { kind: holder.kind, from: dayPart(holder.from), to: dayPart(holder.to) } : null,
      renter: renter ? { name: renter.name, phone: renter.phone } : null, contract: contractView(activeContract(v, holder), lang)
    });
  }
  const chosen = Number(contractId) ? contractById(Number(contractId)) : null;
  if (chosen) state.contract = contractView(chosen, lang);
  return state;
}

/** GET /api/staff/op/vehicle?id=&lang=&contractId= — что с техникой сейчас (её выбрали вручную; без id — техника договора) */
export async function opVehicle(staff, req, res, url) {
  if (!anyKind(staff)) throw new HttpError(403, 'no_section_access');
  const lang = aiLang(url.searchParams.get('lang'));
  // Клиента выбрали без текущей аренды — техника из его договора
  const cid = Number(url.searchParams.get('contractId')) || 0;
  const id = Number(url.searchParams.get('id')) || (cid ? Number(contractById(cid)?.data.vehicleId) || 0 : 0);
  const state = await stateById(id, cid, lang);
  if (!state) throw new HttpError(404, 'not_found');
  hideForAgent(staff, state, lang);
  sendJson(res, 200, state);
}

/** Агент вне офиса не видит, у кого техника сейчас и по какому договору — кроме своей аренды */
function hideForAgent(staff, state, lang) {
  if (!isExternal(staff)) return;
  const own = ownRentals(staff).get(state.vehicle?.id);
  if (own) Object.assign(state, { candidates: [], contract: contractView(contractById(own), lang) });
  else Object.assign(state, { renter: null, contract: null, candidates: [] });
}

/**
 * GET /api/staff/op/quote?vehicleId=&from=&to= — цена брони по «Прайсу» (сутки, сумма, залог)
 * и цены доставки из «Настроек» (днём, сверхурочно, к открытию) — форма брони подставит их сама
 */
export async function opQuote(staff, req, res, url) {
  if (!anyKind(staff)) throw new HttpError(403, 'no_section_access');
  const delivery = { ...deliveryPrices(), hours: DELIVERY_HOURS };
  const v = getVehicle(url.searchParams.get('vehicleId'));
  const from = String(url.searchParams.get('from') || '').slice(0, 10);
  const to = String(url.searchParams.get('to') || '').slice(0, 10);
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  // Агенту вне офиса — его порог скидки и причины (своя цена ниже прайса — с причиной)
  const agent = isExternal(staff) ? (({ agentPct, approvePct, reasons }) => ({ limit: Math.min(agentPct, approvePct), reasons, other: OTHER_REASON,
    ...agentPriceTerms(staff) }))(discountSettings()) : null;
  if (!v || !iso.test(from) || !iso.test(to) || to < from) return sendJson(res, 200, { quote: null, delivery, agent });
  // Комбо (куски на 2–3 машинах): цена — сумма кусков по их прайсу, залог — самый большой, свободны все куски
  const comboRaw = url.searchParams.get('combo');
  if (comboRaw) {
    let raw = null;
    try { raw = JSON.parse(comboRaw); } catch { raw = null; }
    const c = await comboCheck(raw, from, to, { exceptOpId: Number(url.searchParams.get('opId')) || null }).catch(() => null);
    if (c) {
      const total = int(url.searchParams.get('total')) || c.total || 0;
      const prepay = await bookingPrepay({ clientId: url.searchParams.get('clientId'), phone: url.searchParams.get('phone') }, from, to, total).catch(() => null);
      // parts — строки «🧮 Расчёт» по кускам (машина, её дни, цена), как сезоны у обычной брони
      return sendJson(res, 200, { quote: { days: c.days, total: c.total, perDay: c.total ? Math.round(c.total / c.days) : null, deposit: c.deposit, combo: c.segments, parts: comboSnap(c)?.parts || [] },
        delivery, free: c.free, agent, prepay, others: othersFor(staff, c.segments.map((x) => ({ model: x.model, from: x.from, to: x.to, plate: x.plate })), url,
          await getPortalSnapshot().catch(() => null)) });
    }
  }
  const { pricing } = await getFleet();
  const quote = quotePlate(pricing, plateKey(v.plate), from, to);
  // Сезоны и ступень цены — для «🧮 Расчёт» в форме брони (как в калькуляторе)
  const snap = priceSnap(pricing, v.plate, from, to);
  // Свободна ли техника на эти даты (правка брони — без её собственных дней)
  const free = await vehicleFree(v.id, from, to, Number(url.searchParams.get('opId')) || null);
  // Предоплата по правилам компании: сезон, срок, уровень клиента; сумма — от введённой (или по прайсу)
  const total = int(url.searchParams.get('total')) || quote?.total || 0;
  const prepay = await bookingPrepay({ clientId: url.searchParams.get('clientId'), phone: url.searchParams.get('phone') }, from, to, total).catch((err) => {
    console.error('Prepay plan failed:', err.message);
    return null;
  });
  sendJson(res, 200, { quote: { days: rentalDays(from, to), ...(quote || {}), ...(snap ? { tier: snap.tier, tierLabel: TIER_LABELS[snap.tier] || null, parts: snap.parts } : {}) },
    delivery, free, agent, prepay, others: othersFor(staff, [{ model: [v.clientModel, `${v.brand || ''} ${v.model || ''}`, v.model], from, to, plate: v.plate }], url,
      await getPortalSnapshot().catch(() => null)) });
}

/**
 * Другие открытые заявки на модель брони и её даты — подсказка «есть ещё заявка №N (ведёт X)»: машину держит
 * только бронь, подсказка ничего не блокирует. Агенту вне офиса не показываем (чужие заявки).
 * last — эта бронь заберёт у заявки последнюю свободную машину её модели («Заявка #55 (Nic) останется без
 * машины», решение владельца 22.12); тоже не блокирует
 */
function othersFor(staff, parts, url, snap = null) {
  if (isExternal(staff)) return [];
  const exceptId = Number(url.searchParams.get('requestId')) || null;
  const seen = new Map();
  for (const p of parts) {
    for (const o of otherRequests({ ...p, exceptId })) {
      const model = [p.model].flat().find(Boolean) || '';
      const last = Boolean(p.plate && snap && takesLast({ model: o.model || model, from: o.from, to: o.to }, p.plate, snap));
      const had = seen.get(o.id);
      if (!had) seen.set(o.id, { ...o, model, last });
      else if (last) had.last = true;
    }
  }
  return [...seen.values()];
}

/** Предоплата брони по правилам + уровень клиента из CRM (клиент из базы или по телефону) */
async function bookingPrepay({ clientId, phone }, from, to, total) {
  const client = await clientForPrepay({ clientId, contact: String(phone || '').trim() }).catch(() => null);
  // «⚠ Только по предоплате» (уже пропадал с брони): предоплата нужна всегда, «оплатит при получении» — нельзя
  const prepayOnly = Boolean(client?.tags?.includes('prepay_only'));
  const plan = prepayPlan({ from, to, total, level: levelOf(client), prepayOnly });
  return { ...plan, client: client ? { id: client.id, rentals: client.rentals, gone: client.gone || [] } : null,
    reasons: prepayOnly ? PREPAY_REASONS.filter((r) => r !== 'onsite') : PREPAY_REASONS };
}

/** Свободна ли техника на даты (true/false); null — статусы сейчас не посчитать */
export async function vehicleFree(vehicleId, from, to, exceptOpId = null) {
  const snap = await getPortalSnapshot().catch(() => null);
  const car = snap?.cars.find((c) => c.vehicleId === Number(vehicleId));
  return car ? freeOnDates(car, from, to, exceptOpId) : null;
}

/**
 * GET /api/staff/op/free?from=&to= — что свободно на даты: техника и цена за период.
 * Агенту вне офиса бронь — только из этого списка (занятые дни клиентов он не видит)
 */
export async function opFree(staff, req, res, url) {
  if (!mayKind(staff, 'booking')) throw new HttpError(403, 'no_section_access');
  const from = String(url.searchParams.get('from') || '').slice(0, 10);
  const to = String(url.searchParams.get('to') || '').slice(0, 10);
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  if (!iso.test(from) || !iso.test(to) || to < from) throw new HttpError(400, 'booking_dates');
  const [snap, { pricing }] = await Promise.all([getPortalSnapshot(), getFleet()]);
  const items = [];
  for (const car of snap.cars) {
    const v = car.vehicleId ? getVehicle(car.vehicleId) : null;
    if (!v || isSold(v.plate) || !freeOnDates(car, from, to)) continue;
    // Агент продаёт клиентам: модель под запретом (saleStop.js) ему не показываем
    if (isExternal(staff) && isStopped(v.clientModel || vehicleName(v))) continue;
    const quote = quotePlate(pricing, plateKey(v.plate), from, to);
    items.push({ vehicleId: v.id, plate: v.plate, model: v.clientModel || vehicleName(v), type: v.type, total: quote?.total ?? null, perDay: quote?.perDay ?? null, deposit: quote?.deposit ?? null });
  }
  items.sort((a, b) => String(a.type).localeCompare(String(b.type)) || String(a.model).localeCompare(String(b.model)));
  // Комбо (решение владельца 22.12): модель, у которой нет машины на весь срок, но есть от трети срока, —
  // её дни и замена на остальные. Агент бронирует его так же, как свободную технику
  const days = rentalDays(from, to);
  const combos = days >= COMBO_MIN_DAYS ? await freeCombos(from, to, items).catch((err) => {
    console.error('Combo list failed:', err.message);
    return [];
  }) : [];
  sendJson(res, 200, { from, to, days, items, combos });
}

/** Варианты комбо на даты: по одному на модель без свободной на весь срок машины; не больше 12 */
export async function freeCombos(from, to, items = []) {
  // Как для клиентов: карточки, которых нет в Автопрокате, и проданные не предлагаем
  const grid = await comboGrid(from, to);
  const freePlates = new Set(items.map((x) => plateKey(x.plate)));
  const models = new Map();
  for (const u of grid.units) {
    if (!u.model || !u.plate || !grid.carByPlate.get(plateKey(u.plate))) continue;
    const m = models.get(u.model) || { type: u.type, free: false };
    if (freePlates.has(plateKey(u.plate))) m.free = true;
    models.set(u.model, m);
  }
  const out = [];
  for (const [model, m] of models) {
    if (m.free) continue;
    const plan = planFrom(grid, model, from, to, { vehicleType: m.type });
    if (!plan) continue;
    const segments = plan.segments.map((x) => {
      const v = vehicleByPlate(x.plate);
      return v && !isSold(v.plate) ? { from: x.from, to: x.to, days: x.days, vehicleId: v.id, plate: v.plate, model: x.model, wanted: Boolean(x.wanted), perDay: x.perDay, total: x.total } : null;
    });
    if (segments.some((x) => !x)) continue;
    out.push({ model: plan.model, type: plan.type, days: plan.days, wantedDays: plan.wantedDays, sameModel: Boolean(plan.sameModel), total: plan.total, deposit: plan.deposit, segments });
  }
  out.sort((a, b) => String(a.type).localeCompare(String(b.type)) || String(a.model).localeCompare(String(b.model)));
  return out.slice(0, 12);
}

/**
 * Бронь агента вне офиса: техника должна быть свободна; своя цена ниже прайса — с причиной.
 * «Своя цена» (agentPriceMode 'own'): не ниже прайса, доля компании — прайс × (100 − %), агенту — остальное.
 * Возвращает { base, agentPrice } — цену по прайсу (для записи скидки) и условия «Своей цены» (или null)
 */
export async function agentBookingCheck(staff, vehicle, from, to, f, exceptOpId = null, combo = null) {
  if (!isExternal(staff)) return null;
  // Комбо: свободу каждого куска уже проверил comboCheck, прайс — сумма кусков по их моделям
  let base = null;
  if (combo) {
    if (!combo.free) throw new HttpError(409, 'busy_dates');
    base = combo.total || null;
  } else {
    const free = await vehicleFree(vehicle.id, from, to, exceptOpId);
    if (free !== true) throw new HttpError(409, free === false ? 'busy_dates' : 'status_unknown');
    const { pricing } = await getFleet();
    base = quotePlate(pricing, plateKey(vehicle.plate), from, to)?.total || null;
  }
  const total = int(f.total) || 0;
  if (f.agentPriceMode === 'own') {
    const terms = agentPriceTerms(staff);
    if (!terms.ownPrice) throw new HttpError(403, 'agent_own_price_off');
    if (!base) throw new HttpError(400, 'agent_own_no_list');
    if (total < base) throw new HttpError(400, 'agent_own_below_list');
    const share = ownPriceShare(base, terms.percent);
    return { base, agentPrice: { mode: 'own', list: base, percent: terms.percent, share, agent: total - share, days: rentalDays(from, to) } };
  }
  if (base && total < base) {
    const reason = text(f.discountReason, 60);
    if (!reason) throw new HttpError(400, 'discount_reason_required');
    if (reason === OTHER_REASON && !text(f.discountComment, 200)) throw new HttpError(400, 'comment_required');
  }
  return { base };
}

/**
 * Обязательное в новой брони (кроме техники, дат и клиента): сумма аренды, залог (0 — без залога),
 * как заплатит клиент, как получит технику; с доставкой — ещё цена доставки, адрес и время.
 * Код первой ошибки или null
 */
export function bookingMissing(f = {}) {
  const filled = (v) => String(v ?? '').replace(/[^\d]/g, '') !== '';
  if (!filled(f.total)) return 'booking_total_required';
  if (!filled(f.deposit)) return 'booking_deposit_required';
  if (!CLIENT_PAY.includes(f.clientPay)) return 'booking_pay_required';
  if (!HANDOVER.includes(f.handover)) return 'booking_handover_required';
  if (f.handover === 'delivery') {
    if (!filled(f.deliveryFee)) return 'booking_fee_required';
    if (!String(f.deliveryAddress || '').trim()) return 'booking_address_required';
    if (!bookingExtras({ deliveryTime: f.deliveryTime })?.time) return 'booking_time_required';
  }
  // Забираем технику у клиента — цена (0 — бесплатно) и время обязательны
  if (f.returnPickup === 'yes') {
    if (!filled(f.returnFee)) return 'booking_return_fee_required';
    if (!bookingExtras({ returnPickup: 'yes', returnTime: f.returnTime })?.returnTime) return 'booking_return_time_required';
  }
  // Шлемы: цена за шлем на всю аренду (500, 800, своя) или «Бесплатно» с причиной
  if (Number(String(f.helmets ?? '').replace(/[^\d]/g, '')) > 0) {
    if (!HELMET_MODES.includes(f.helmetMode)) return 'booking_helmet_price_required';
    if (f.helmetMode === 'own' && !(Number(String(f.helmetPrice ?? '').replace(/[^\d]/g, '')) > 0)) return 'booking_helmet_price_required';
    if (f.helmetMode === 'free' && !HELMET_FREE.includes(f.helmetFreeReason)) return 'booking_helmet_free_reason';
    if (f.helmetMode === 'free' && f.helmetFreeReason === 'other' && !String(f.helmetFreeNote || '').trim()) return 'booking_helmet_free_note';
  }
  // Предоплата: сумма, которую клиент уже заплатил, или «0 — оплатит при получении» (пусто — нельзя)
  if (!filled(f.paid)) return 'booking_prepaid_choose';
  return null;
}

/* ------------------------------------------------------ Черновики */

const draftDir = (id) => path.join(DRAFTS_DIR, String(id));
const removeDraftFiles = (id) => fs.rmSync(draftDir(id), { recursive: true, force: true });

/** Начатое в черновике: фото, записка, распознанное или хоть одно поле (техника, клиент, сумма, даты…); один вид операции — пусто */
const FORM_CONTENT = ['vehicleId', 'newVehicleId', 'clientId', 'clientName', 'clientPhone', 'mileage', 'newMileage', 'bookFrom', 'bookTo', 'total', 'paid',
  'deposit', 'deliveryFee', 'deliveryAddress', 'deliveryTime', 'newTo', 'refundAmount', 'payee', 'action', 'note', 'reason', 'amount', 'returnFee', 'returnTime'];
const someValue = (v) => (Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined && String(v).trim() !== '');
export function draftHasContent(row) {
  if (parse(row.photos, []).length || String(row.note || '').trim() || row.proposal) return true;
  const f = parse(row.form, null) || {};
  if (FORM_CONTENT.some((k) => someValue(f[k]))) return true;
  if (someValue(f.damages) || someValue(f.deductions) || someValue(f.extras)) return true;
  return ['amount', 'vendor', 'note'].some((k) => someValue(f.expense?.[k])) || ['amount', 'note'].some((k) => someValue(f.income?.[k]));
}
/** Полночь по Бангкоку того дня, который был 3 часа назад: всё, что не трогали с тех пор, ночная уборка удаляет */
export function draftCutoff(nowMs = Date.now()) {
  const day = Math.floor((nowMs - CLEANUP_HOUR * 3600000 + BKK_MS) / DAY_MS);
  return new Date(day * DAY_MS - BKK_MS).toISOString();
}
/** Когда черновик удалится, если к нему не вернуться: следующей ночью в 3:00 по Бангкоку */
export function draftExpiresAt(updatedIso) {
  const day = Math.floor((Date.parse(updatedIso) + BKK_MS) / DAY_MS);
  return new Date((day + 1) * DAY_MS + CLEANUP_HOUR * 3600000 - BKK_MS).toISOString();
}

/** Черновик возврата с выбранной техникой → эта техника (для проверки фото), иначе null */
function returnVehicle(row) {
  const form = parse(row.form, null);
  if ((row.hint || form?.kind) !== 'return' || !form?.vehicleId) return null;
  return getVehicle(form.vehicleId) || null;
}
/** «issue 05.12» — что за фото совпало и когда (портал покажет «уже было при выдаче 05.12») */
const sameDetail = (same) => `${same.kind} ${String(bangkokDay(Date.parse(same.at))).slice(5).split('-').reverse().join('.')}`;

/** Пометки к фото черновика возврата: то же, что при выдаче / снято до выдачи */
function draftPhotoFlags(row, photos) {
  const vehicle = row.status === 'open' ? returnVehicle(row) : null;
  if (!vehicle || !photos.length) return [];
  return returnPhotoFlags(vehicle, photos, (i) => {
    try { return fs.readFileSync(path.join(draftDir(row.id), photos[i].file)); } catch { return null; }
  });
}

function draftView(row) {
  const list = parse(row.photos, []);
  const flags = draftPhotoFlags(row, list);
  return {
    id: row.id, hint: row.hint || null, note: row.note || '', status: row.status, version: row.version,
    filled: draftHasContent(row), expiresAt: draftExpiresAt(row.updated_at),
    photos: list.map((p, i) => ({
      i, at: p.at, key: String(p.file).replace(/\W/g, '').slice(-12),
      ...(flags[i]?.same ? { same: sameDetail(flags[i].same) } : {}), ...(flags[i]?.old ? { old: flags[i].old } : {})
    })),
    proposal: parse(row.proposal, null), form: parse(row.form, null), result: parse(row.result, null),
    createdAt: row.created_at, updatedAt: row.updated_at
  };
}

/** Свой черновик (чужие не видны) */
function myDraft(staff, id, open = true) {
  const row = q.draft.get(Number(id) || 0);
  if (!row || row.staff_email !== staff.email) throw new HttpError(404, 'unknown_draft');
  if (open && row.status !== 'open') throw new HttpError(409, 'draft_closed');
  return row;
}

function saveDraft(row, changes) {
  const next = { ...row, ...changes };
  q.draftSave.run(next.hint || null, next.note || null, next.photos, next.proposal ?? null, next.form ?? null, next.status, next.result ?? null, new Date().toISOString(), row.id);
  return q.draft.get(row.id);
}

/** Ночью (после 3:00) — незавершённые, к которым не возвращались с прошлого дня; пустые — через час; вместе с фото */
export function cleanupDrafts(nowMs = Date.now()) {
  const old = q.oldOpen.all(draftCutoff(nowMs));
  const empty = q.openBefore.all(new Date(nowMs - EMPTY_DRAFT_MS).toISOString()).filter((row) => !draftHasContent(row));
  const ids = [...new Set([...old.map((x) => x.id), ...empty.map((x) => x.id)])];
  for (const id of ids) {
    const row = q.draft.get(id);
    if (row?.status !== 'open') continue;
    saveDraft(row, { status: 'cancelled', photos: '[]' });
    removeDraftFiles(id);
  }
  if (ids.length) console.log(`Operation drafts: ${ids.length} unfinished draft(s) removed (${old.length} from previous days, ${empty.length} empty)`);
  // Подтверждение прервалось (перезапуск сервера посреди операции): записанное — отменить, черновик — снова открыть
  for (const row of q.stuck.all(new Date(Date.now() - STUCK_MS).toISOString())) {
    rollbackOp(row, [], SYSTEM, 'операция прервана перезапуском сервера')
      .catch((err) => console.error(`Operation #${row.id} rollback failed:`, err.message))
      .finally(() => q.release.run(new Date().toISOString(), row.id));
  }
}
setInterval(() => { try { cleanupDrafts(); } catch (err) { console.error('Draft cleanup failed:', err.message); } }, 3600000).unref();

export async function opDrafts(staff, req, res) {
  if (!anyKind(staff)) throw new HttpError(403, 'no_section_access');
  cleanupDrafts();
  // Агент вне офиса: в «Кто вёз» и «кому» — только он; возврат, продление, замена — только его аренды
  const external = isExternal(staff);
  const mine = (list) => (external ? list.filter((p) => p.id === myStaffId(staff)) : list);
  sendJson(res, 200, {
    drafts: q.myOpen.all(staff.email).map(draftView), allowed: allowedOps(staff), payees: mine(payees()), couriers: mine(courierPicks()), payCats: payCategories(),
    ownRentals: external ? [...ownRentals(staff).keys()] : undefined
  });
}

export async function opDraftCreate(staff, req, res) {
  if (!anyKind(staff)) throw new HttpError(403, 'no_section_access');
  const body = await readJson(req);
  const hint = OP_KINDS.includes(body.hint) ? body.hint : null;
  const at = new Date().toISOString();
  const id = Number(q.draftNew.run(staff.email, hint, text(body.note, 1000) || null, at, at).lastInsertRowid);
  sendJson(res, 200, { draft: draftView(q.draft.get(id)) });
}

export async function opDraftGet(staff, req, res, url) {
  sendJson(res, 200, { draft: draftView(myDraft(staff, url.searchParams.get('id'), false)) });
}

/** POST /api/staff/op/draft/photo?id= — тело запроса: JPEG (телефон уменьшает фото сам) */
export async function opDraftPhotoAdd(staff, req, res, url) {
  const row = myDraft(staff, url.searchParams.get('id'));
  const photos = parse(row.photos, []);
  if (photos.length >= MAX_DRAFT_PHOTOS) throw new HttpError(400, 'too_many_photos');
  const buffer = await readBody(req, 6 * 1024 * 1024);
  if (buffer.length < 1000 || buffer[0] !== 0xff || buffer[1] !== 0xd8) throw new HttpError(400, 'bad_photo');
  const meta = photoMeta(url);
  // Возврат: то же фото, что уже было у этой техники (при выдаче), не принимаем — нужно новое
  const vehicle = returnVehicle(row);
  const same = vehicle ? sameAsEarlier(vehicle, meta, buffer) : null;
  if (same) throw Object.assign(new HttpError(409, 'photo_from_issue'), { detail: sameDetail(same) });
  const file = `p-${crypto.randomBytes(6).toString('hex')}.jpg`;
  fs.mkdirSync(draftDir(row.id), { recursive: true });
  fs.writeFileSync(path.join(draftDir(row.id), file), buffer);
  photos.push({ file, at: new Date().toISOString(), ...Object.fromEntries(Object.entries(meta).filter(([, v]) => v)) });
  sendJson(res, 200, { draft: draftView(saveDraft(row, { photos: JSON.stringify(photos) })) });
}

export async function opDraftPhotoGet(staff, req, res, url) {
  const row = myDraft(staff, url.searchParams.get('id'), false);
  const p = parse(row.photos, [])[Number(url.searchParams.get('i'))];
  if (!p) throw new HttpError(404, 'unknown_photo');
  res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600' });
  fs.createReadStream(path.join(draftDir(row.id), p.file)).on('error', () => res.end()).pipe(res);
}

export async function opDraftPhotoDelete(staff, req, res) {
  const { id, index } = await readJson(req);
  const row = myDraft(staff, id);
  const photos = parse(row.photos, []);
  const [removed] = photos.splice(Number(index), 1);
  if (!removed) throw new HttpError(404, 'unknown_photo');
  fs.rmSync(path.join(draftDir(row.id), removed.file), { force: true });
  // Номера фото сдвинулись — распознанное по фото пересчитаем при следующем «Распознать»
  sendJson(res, 200, { draft: draftView(saveDraft(row, { photos: JSON.stringify(photos) })) });
}

/** Записка, вид операции, поля формы — с любого устройства; version — защита от перезаписи чужой правки */
export async function opDraftUpdate(staff, req, res) {
  const body = await readJson(req, 256 * 1024);
  const row = myDraft(staff, body.id);
  if (body.version && Number(body.version) !== row.version) throw new HttpError(409, 'draft_changed');
  const changes = {};
  if (body.note !== undefined) changes.note = text(body.note, 1000);
  if (body.hint !== undefined) changes.hint = OP_KINDS.includes(body.hint) ? body.hint : null;
  if (body.form !== undefined) changes.form = body.form ? JSON.stringify(body.form).slice(0, 200000) : null;
  sendJson(res, 200, { draft: draftView(saveDraft(row, changes)) });
}

export async function opDraftCancel(staff, req, res) {
  const { id } = await readJson(req);
  const row = myDraft(staff, id);
  removeDraftFiles(row.id);
  saveDraft(row, { status: 'cancelled', photos: '[]' });
  sendJson(res, 200, { ok: true });
}

const draftImages = (row) => parse(row.photos, []).map((p) => {
  try { return { type: 'image/jpeg', data: fs.readFileSync(path.join(draftDir(row.id), p.file)).toString('base64') }; } catch { return null; }
}).filter(Boolean);
const draftBuffers = (row) => parse(row.photos, []).map((p) => {
  try { return fs.readFileSync(path.join(draftDir(row.id), p.file)); } catch { return null; }
});

/* --------------------------------------------------------- Распознать */

/** Предложение по прочитанному: что за операция, техника, договор, поля */
async function proposalFor(r, kind, count, staff, lang, subject = {}) {
  const out = {
    kind, allowed: allowedOps(staff),
    unsure: Array.isArray(r.unsure) ? [...new Set(r.unsure.map(String))] : [],
    warnings: Array.isArray(r.warnings) ? r.warnings.map(String).slice(0, 8) : [],
    photos: photoList(r.photos, count)
  };
  // Технику выбрал сотрудник — ИИ её не меняет; на фото другой номер — только предупреждение
  const chosenV = subject.vehicleId ? getVehicle(subject.vehicleId) : null;
  if (chosenV) {
    const seen = vehicleByPhoto(r.vehicle || {}).vehicle;
    if (seen && seen.id !== chosenV.id) out.warnings.push(warnText(lang, 'plateMismatch', { seen: r.vehicle?.plate || seen.plate, chosen: `${vehicleName(chosenV)} ${chosenV.plate}` }));
  }
  if (kind === 'issue') {
    const read = chosenV ? { ...r, vehicle: { ...(r.vehicle || {}), plate: chosenV.plate, plateNumber: chosenV.plate.replace(/\D/g, ''), model: vehicleName(chosenV) } } : r;
    const c = await contractProposal(read, count, lang);
    // Клиента выбрали: данные из базы главнее, с фото — то, чего в базе нет
    if (subject.clientName) {
      if (c.fields.name && !sameName(c.fields.name, subject.clientName)) c.warnings.push(warnText(lang, 'nameMismatch', { doc: c.fields.name, chosen: subject.clientName }));
      const base = { name: subject.clientName, phone: subject.clientPhone, passport: subject.clientPassport, nationality: subject.clientNationality, license: subject.clientLicense, address: subject.clientAddress };
      for (const [k, v] of Object.entries(base)) if (v) c.fields[k] = v;
      if (subject.clientId) c.client = { id: subject.clientId, name: subject.clientName, phone: subject.clientPhone || '' };
    }
    c.warnings = [...new Set([...out.warnings, ...c.warnings])];
    out.warnings = c.warnings;
    out.contract = c;
    return out;
  }
  Object.assign(out, chosenV ? await stateById(chosenV.id, subject.contractId, lang) : await vehicleState(r.vehicle, lang));
  hideForAgent(staff, out, lang);
  out.fields = {
    mileage: String(r.vehicle?.mileage || '').replace(/\D/g, ''), fuel: fuel(r.vehicle?.fuel),
    damages: money(r.damages), deductions: proposedCharges(r.deductions),
    refundAmount: String(r.refund?.amount || '').replace(/[^\d.]/g, ''), refundMethod: text(r.refund?.method, 120),
    serviceAction: SERVICE_ACTIONS.includes(r.service?.action) ? r.service.action : '', serviceNote: text(r.service?.note, 300),
    expense: {
      amount: String(r.expense?.amount || '').replace(/[^\d.]/g, ''), currency: /^[A-Z]{3}$/.test(String(r.expense?.currency || '')) ? r.expense.currency : 'THB',
      date: /^\d{4}-\d{2}-\d{2}$/.test(String(r.expense?.date || '')) ? r.expense.date : todayIso(),
      category: EXPENSE_CATEGORIES.includes(r.expense?.category) ? r.expense.category : '', vendor: text(r.expense?.vendor, 80),
      method: PAY_METHODS.includes(r.expense?.method) ? r.expense.method : '', note: text(r.expense?.note, 300)
    }
  };
  out.fields.newTo = /^\d{4}-\d{2}-\d{2}$/.test(String(r.extension?.newTo || '')) ? r.extension.newTo : '';
  out.fields.paid = String(r.extension?.paid || '').replace(/[^\d.]/g, '');
  out.fields.payMethod = PAY_METHODS.includes(r.extension?.method) ? r.extension.method : '';
  out.fields.income = {
    amount: String(r.income?.amount || '').replace(/[^\d.]/g, ''), currency: /^[A-Z]{3}$/.test(String(r.income?.currency || '')) ? r.income.currency : 'THB',
    category: payCategoryKeys('income').includes(r.income?.category) ? r.income.category : '', method: PAY_METHODS.includes(r.income?.method) ? r.income.method : '',
    payer: text(r.income?.payer, 80), note: text(r.income?.note, 300), date: todayIso()
  };
  // Возврат залога отдельно от возврата техники — тоже с датой (внесли на следующий день)
  out.fields.refundDate = todayIso();
  out.fields.payee = text(r.payout?.payee, 80);
  // Бронь: даты, клиент, предоплата
  const iso = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : '');
  out.fields.bookFrom = iso(r.booking?.from);
  out.fields.bookTo = iso(r.booking?.to);
  out.fields.clientName = text(r.renter?.name, 100);
  out.fields.clientPhone = text(r.renter?.phone, 40);
  if (kind === 'booking') {
    out.fields.total = String(r.prepay?.total || '').replace(/[^\d.]/g, '');
    out.fields.paid = String(r.prepay?.amount || '').replace(/[^\d.]/g, '');
    out.fields.payMethod = PAY_METHODS.includes(r.prepay?.method) ? r.prepay.method : '';
  }
  if (kind === 'swap') {
    const n = await vehicleState(r.newVehicle, lang);
    out.newVehicle = n.vehicle;
    out.newCandidates = n.candidates;
    out.newStatus = n.status;
    out.fields.newMileage = String(r.newVehicle?.mileage || '').replace(/\D/g, '');
    out.fields.newFuel = fuel(r.newVehicle?.fuel);
  }
  if ((kind === 'return' || kind === 'swap') && out.vehicle && !out.contract) out.warnings.push(warnText(lang, 'noContractReturn'));
  if (kind === 'return' && out.contract?.returned) out.warnings.push(warnText(lang, 'returnedAlready', { number: out.contract.number }));
  if (kind === 'extend' && out.vehicle && !out.contract) out.warnings.push(warnText(lang, out.holder?.kind === 'rent' ? 'noContractExtendRent' : 'noContractExtend'));
  if (kind === 'booking' && out.holder && out.fields.bookFrom && out.holder.to && out.fields.bookFrom <= out.holder.to && (!out.holder.from || !out.fields.bookTo || out.fields.bookTo >= out.holder.from)) {
    out.warnings.push(warnText(lang, 'overlap', { rent: out.holder.kind === 'rent', to: out.holder.to.split('-').reverse().join('.') }));
  }
  return out;
}

/** Поля формы по предложению — их правят на любом устройстве, а подтверждают как есть */
function formFrom(p) {
  const f = p.fields || {};
  const receipt = (p.photos || []).find((x) => x.kind === 'receipt')?.index;
  return {
    kind: p.kind, vehicleId: p.vehicle?.id || null, contractId: p.contract?.id || null, newVehicleId: p.newVehicle?.id || null,
    at: bkkNow(), mileage: f.mileage || '', fuel: f.fuel ?? '', newMileage: f.newMileage || '', newFuel: f.newFuel ?? '',
    damages: f.damages || [], deductions: f.deductions || [], extras: [],
    // Как вернули залог — в акте из суммы и способа (поля формы), без лишнего текста
    refundMethod: '',
    equipment: (p.contract?.equipment || []).map((e) => e.given),
    action: f.serviceAction || '', note: f.serviceNote || '', reason: '',
    refundAmount: f.refundAmount || '', refundPay: PAY_METHODS.find((m) => new RegExp(m === 'cash' ? 'cash|нал' : m === 'card' ? 'card|карт' : 'transfer|перев', 'i').test(f.refundMethod || '')) || '',
    // Цена за сутки текущего договора — для продления; в новую бронь (другой клиент) не подставляем
    newTo: f.newTo || '', perDay: p.kind === 'booking' ? '' : (p.contract?.perDay ?? ''), paid: f.paid || '', payMethod: f.payMethod || '',
    income: { ...(f.income || {}), vehicleId: p.vehicle?.id || null, contractId: p.contract?.id || null },
    payee: f.payee || '',
    bookFrom: f.bookFrom || '', bookTo: f.bookTo || '', clientName: f.clientName || '', clientPhone: f.clientPhone || '', total: f.total || '',
    expense: { ...(f.expense || {}), amount: f.expense?.amount || '', vehicleId: p.vehicle?.id || null, category: f.expense?.category || (p.kind === 'payout' ? 'salary' : '') },
    receipt: receipt ?? (p.kind === 'expense' ? 0 : null)
  };
}

/** Что сотрудник выбрал в шаге «С кем» (техника, договор, клиент) — распознавание это не меняет */
const SUBJECT_KEYS = ['vehicleId', 'contractId', 'clientId', 'clientName', 'clientPhone', 'clientPassport', 'clientNationality', 'clientLicense', 'clientAddress'];
const blank = (v) => v === '' || v === null || v === undefined || (Array.isArray(v) && !v.length);
const subjectOf = (form) => Object.fromEntries(SUBJECT_KEYS.filter((k) => !blank(form?.[k])).map((k) => [k, form[k]]));

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
function mergeFields(old, fresh) {
  const out = { ...(old || {}) };
  for (const [k, v] of Object.entries(fresh)) {
    if (isObj(v)) out[k] = mergeFields(isObj(old?.[k]) ? old[k] : null, v);
    else if (!blank(v) || !(k in out)) out[k] = v;
  }
  return out;
}
/** Распознанное — поверх формы: пустое не затирает введённое, выбранное в «С кем» остаётся */
function mergeForm(old, fresh) {
  if (!old) return fresh;
  return { ...mergeFields(old, fresh), kind: fresh.kind, ...(old.at ? { at: old.at } : {}), ...subjectOf(old) };
}

/** Ошибка ИИ → понятный ответ (с текстом от Claude) */
async function aiCall(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AiError) throw Object.assign(new HttpError(AI_WAIT_CODES.includes(err.code) ? 409 : 502, err.code), { detail: err.detail || '' });
    throw err;
  }
}

const chosenFor = (subject) => {
  const v = subject.vehicleId ? getVehicle(subject.vehicleId) : null;
  return { vehicle: v ? `${vehicleName(v)} ${v.plate}`.trim() : '', client: subject.clientName || '', categories: payCategories().filter((c) => !c.off) };
};
const photoKindsOf = (photos) => Object.fromEntries((Array.isArray(photos) ? photos : [])
  .filter((p) => Number.isInteger(p?.index) && typeof p.kind === 'string').map((p) => [p.index, p.kind]));

/** POST /api/staff/op/draft/recognize { id, lang } — ИИ заполняет поля выбранной операции */
export async function opDraftRecognize(staff, req, res) {
  const body = await readJson(req);
  const row = myDraft(staff, body.id);
  // Вид операции выбирает сотрудник — ИИ получает анкету только этого вида
  const kind = OP_KINDS.includes(row.hint) ? row.hint : null;
  if (!kind) throw new HttpError(400, 'kind_required');
  const images = draftImages(row);
  if (!images.length && !row.note) throw new HttpError(400, 'no_photos');
  const old = parse(row.form, null);
  const subject = subjectOf(old);
  const lang = aiLang(body.lang);
  const ai = await aiCall(() => recognizeOperation(images, row.note, kind, staff, todayIso(), chosenFor(subject), lang));
  const proposal = { ...(await proposalFor(ai.result, kind, images.length, staff, lang, subject)), model: ai.model, usd: Math.round(ai.usd * 1000) / 1000 };
  const form = mergeForm(old, formFrom(proposal));
  sendJson(res, 200, { draft: draftView(saveDraft(row, { proposal: JSON.stringify(proposal), form: JSON.stringify(form) })) });
}

/** POST /api/staff/op/draft/manual { id, kind, lang } — без ИИ: пустая форма выбранной операции (выбранное в «С кем» остаётся) */
export async function opDraftManual(staff, req, res) {
  const body = await readJson(req);
  const row = myDraft(staff, body.id);
  const kind = OP_KINDS.includes(body.kind) ? body.kind : null;
  if (!kind || kind === 'issue') throw new HttpError(400, 'bad_kind');
  const old = parse(row.form, null);
  const subject = subjectOf(old);
  const state = subject.vehicleId ? await stateById(subject.vehicleId, subject.contractId, aiLang(body.lang)) : null;
  const proposal = { kind, allowed: allowedOps(staff), unsure: [], warnings: [], photos: [], manual: true, ...(state || {}) };
  const form = mergeForm(old, formFrom(proposal));
  sendJson(res, 200, { draft: draftView(saveDraft(row, { hint: kind, proposal: JSON.stringify(proposal), form: JSON.stringify(form) })) });
}

/**
 * POST /api/staff/op/draft/client { id } — клиента нет в базе: ИИ читает паспорт, права или скриншот брони
 * с фото черновика → поля клиента в форме. Телефон уже есть в базе — это тот клиент.
 */
export async function opDraftClient(staff, req, res) {
  const body = await readJson(req);
  const row = myDraft(staff, body.id);
  const images = draftImages(row);
  if (!images.length) throw new HttpError(400, 'no_photos');
  const ai = await aiCall(() => recognizeOperation(images, row.note, 'client', staff, todayIso(), {}, aiLang(body.lang)));
  const r = ai.result.renter || {};
  const read = {
    clientName: text(r.name, 100), clientPhone: text(r.phone, 40), clientPassport: text(r.passport, 40), clientNationality: text(r.nationality, 60),
    clientLicense: text([r.license, r.licenseCategories ? `(${r.licenseCategories})` : ''].filter(Boolean).join(' '), 80), clientAddress: text(r.address, 200)
  };
  if (!read.clientName && !read.clientPhone && !read.clientPassport) throw new HttpError(422, 'client_not_read');
  const known = read.clientPhone ? await clientByContact(read.clientPhone).catch(() => null) : null;
  const old = parse(row.form, null) || { kind: row.hint || null };
  const form = {
    ...old, ...read, clientId: known?.id || null, clientName: read.clientName || known?.name || '',
    // Что на каком фото: паспорт и права не уйдут в архив техники
    photoKinds: { ...(old.photoKinds || {}), ...photoKindsOf(ai.result.photos) },
    clientRead: {
      unsure: Array.isArray(ai.result.unsure) ? ai.result.unsure.map(String) : [],
      warnings: Array.isArray(ai.result.warnings) ? ai.result.warnings.map(String).slice(0, 6) : [],
      known: known ? { id: known.id, name: known.name } : null, usd: Math.round(ai.usd * 1000) / 1000
    }
  };
  sendJson(res, 200, { draft: draftView(saveDraft(row, { form: JSON.stringify(form) })) });
}

/* --------------------------------------------------------- Применить */

/**
 * Статус техники — как из «Парка»: событие, ремонт в карточке, отчёт в группу.
 * report: функция (метка портала) → текст шаблоном людей (groupReport.js); строка — текст, метка добавится;
 * false — в группу не пишем (одно сообщение на две машины пишет вызывающий); нет — общий отчёт eventReport
 */
async function setStatus(vehicle, input, staff, images = [], details = [], report = null, ref = null) {
  const before = (await getPortalSnapshot().catch(() => null))?.cars.find((c) => c.vehicleId === vehicle.id);
  let event;
  try {
    event = addStatusEvent(vehicle, { ...input, opId: currentOpId() }, staff);
  } catch (err) {
    if (err instanceof StatusError) throw new HttpError(400, err.code);
    throw err;
  }
  if (input.kind === 'service') setRepair(vehicle.id, 'in_repair', staff.email, event.date_to);
  if (input.kind === 'free' && vehicle.repair !== 'ok') setRepair(vehicle.id, 'ok', staff.email);
  invalidateFleet();
  invalidateStatuses();
  const after = (await getPortalSnapshot().catch(() => null))?.cars.find((c) => c.vehicleId === vehicle.id);
  confirmAfterEvent(before, after, input, staff, 'статус поставлен из «＋ Операция»');
  const done = { type: 'status', kind: input.kind, plate: vehicle.plate, eventId: event.id };
  if (report === false) return done;
  // Свой текст отчёта (шаблоном людей) или общий; метка портала — последней строкой, после пустой
  const mark = portalMark(event.id, event.by_name || event.by_email, ref);
  const text = typeof report === 'function' ? report(mark) : report ? `${report}\n\n${mark}` : eventReport(event, vehicle.clientModel || vehicleName(vehicle), details);
  const wa = await postFleetEvent(text, images);
  setEventWa(event.id, wa.status, wa.error || null);
  return { ...done, wa: wa.status, photos: wa.status === 'sent' ? images.length : 0 };
}

const titleOf = (v) => vehicleTitle(v.clientModel || vehicleName(v), v.plate);
const courierName = (id) => courierOf(id)?.name || '';
/** Чем расплачивались — словами для группы («Fuel: tank not full») */
const chargeWhat = (x) => `${payCategoryName(x.cat, 'en')}${x.text ? `: ${x.text}` : ''}`;

/**
 * «Где вернули» при возврате: офис, стоянка из списка или адрес. Строка «Location» в группу;
 * офис и стоянка — место техники в карточке (адрес клиента место не меняет). null — не указали
 */
function returnPlace(f) {
  const where = String(f.returnWhere || '');
  if (where === 'office') return { location: 'office', parking: null };
  if (where === 'parking') {
    const p = getParking(f.returnParking);
    if (!p || p.archived) throw new HttpError(400, 'bad_parking');
    return { location: p.name, parking: p.id };
  }
  if (where === 'address') {
    const a = text(f.returnAddress, 160);
    if (!a) throw new HttpError(400, 'address_required');
    return { location: a, parking: undefined };
  }
  return null;
}

const docCall = (fn) => {
  try {
    const id = fn();
    // Документы, созданные операцией, — чтобы удалить их, если операция не дойдёт до конца
    opScope.getStore()?.docs?.push(id);
    return id;
  } catch (err) {
    if (err instanceof DocError) throw new HttpError(400, err.code);
    throw err;
  }
};

const careCall = (fn) => {
  try {
    return fn();
  } catch (err) {
    if (err instanceof CareError) throw new HttpError(400, err.code);
    throw err;
  }
};

/** Дата денег из формы: YYYY-MM-DD не позже сегодня, иначе сегодня */
const moneyDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && v <= todayIso() ? v : todayIso());

/**
 * Расход: в базу (бат по курсу), чек — файлом; в группу бухгалтера (или рабочую) — строкой «Expense:» с меткой портала
 * pending — расход по словам сотрудника (apExpense.js): записан сразу, а за что и какая машина, бот спросит и допишет.
 * Из формы портала этот признак не приходит.
 */
export async function addExpense(e, staff, receipt = null, { pending = false } = {}) {
  const amount = num(e.amount);
  if (!(amount > 0)) throw new HttpError(400, 'bad_amount');
  const currency = /^[A-Z]{3}$/.test(String(e.currency || '')) ? e.currency : 'THB';
  const rate = currency === 'THB' ? 1 : currentRates().rates[currency];
  if (!rate) throw new HttpError(400, 'bad_currency');
  const category = EXPENSE_CATEGORIES.includes(e.category) ? e.category : 'other';
  // Наличные, перевод или карта — без этого касса не сойдётся
  const method = PAY_METHODS.includes(e.method) ? e.method : null;
  if (!method) throw new HttpError(400, 'method_required');
  const payee = STAFF_PAY.has(category) ? payeeOf(e.staffId) : null;
  if (STAFF_PAY.has(category) && !payee && !pending) throw new HttpError(400, 'payee_required');
  // Личный расход — только с пояснением, за что: иначе через неделю никто не вспомнит (решение владельца 29.12)
  if (needsNote(category) && !noteSays(e.note) && !pending) throw new HttpError(400, 'note_required');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(e.date || '')) && e.date <= todayIso() ? e.date : todayIso();
  // Налог и страховка — за конкретную машину: без номера или отметки «личная техника» не сохраняем (решение владельца 29.12)
  const picked = !payee && e.vehicleId ? getVehicle(e.vehicleId) : null;
  const car = payee || category === 'agents' ? { ok: true, vehicle: picked, noCar: null } : carFor({ category, note: [e.vendor, e.note].filter(Boolean).join(' '), vehicle: picked, noCar: e.noCar });
  if (!car.ok && !pending) throw new HttpError(400, 'car_required');
  const vehicle = car.vehicle && !picked ? getVehicle(car.vehicle.id) : car.vehicle;
  const thb = Math.round(amount * rate);
  // Оплатил владелец из своих денег (только наличными): ни касса, ни наличные того, кто записал, не уменьшаются
  const ownerMoney = Boolean(e.ownerMoney) && method === 'cash';
  const id = Number(q.insert.run(date, amount, currency, thb, category, vehicle?.plate || null, vehicle?.id || null, method,
    payee ? payee.name : (text(e.vendor, 80) || null), text(e.note, 300) || null, staff.email, staff.name || staff.email, new Date().toISOString(), currentOpId(),
    payee ? payee.id : null, ownerMoney ? 1 : 0, method !== 'cash' && e.account ? String(e.account) : null, car.noCar).lastInsertRowid);
  if (receipt) {
    fs.mkdirSync(EXPENSES_DIR, { recursive: true });
    fs.writeFileSync(path.join(EXPENSES_DIR, `${id}.jpg`), receipt);
    q.setReceipt.run(`${id}.jpg`, id);
  }
  const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(amount);
  const ddmm = date === todayIso() ? null : `for ${date.slice(8, 10)}.${date.slice(5, 7)}`;
  const line = [`Expense: ${fmt} ${currency}`, CATEGORY_EN[category], payee ? payee.name : null, vehicle ? `${vehicle.clientModel || vehicleName(vehicle)} #${vehicle.plate}` : NO_CAR_EN[car.noCar] || null, ddmm]
    .filter(Boolean).join(' — ') + ` (${method}${ownerMoney ? ', owner’s own money' : ''})`;
  // Расход со счёта Алексея («🏦 Счета») — мимо кассы бухгалтера: в её группу не пишем
  const wa = e.quiet ? { status: 'quiet' } : await postMoneyEvent([line, text(e.note, 200) || null, `[portal expense #${id} · ${staff.name || staff.email}]`].filter(Boolean).join('\n'), receipt ? [receipt] : []);
  if (vehicle && receipt) archivePhotos(vehicle, [{ buffer: receipt, caption: 'receipt' }], { kind: 'expense', ref: `${fmt} ${currency}`, staff });
  console.log(`Expense #${id}: ${fmt} ${currency} (${thb} THB) ${category}${payee ? ` to staff #${payee.id}` : ''}${vehicle ? ` #${vehicle.plate}` : ''} by ${staff.email}`);
  return { type: 'expense', id, thb, category, ...(payee ? { payee: payee.name } : {}), wa: wa.status };
}

const PAY_EN = { cash: 'cash', transfer: 'transfer', card: 'card' };
/** Валюта возврата залога: выбранная в форме, иначе — валюта залога по договору */
const refundCurrency = (f, contract) => (DEPOSIT_CURRENCIES.includes(f.refundCur) ? f.refundCur
  : DEPOSIT_CURRENCIES.includes(contract?.data.depositCur) ? contract.data.depositCur : 'THB');

const moneyText = (amount, currency) => `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(amount)} ${currency}`;

/** Деньги внутри события парка — копией в группу бухгалтера (если она выбрана) */
function moneyCopy(head, m, vehicle, extra, staff) {
  const what = [`${head}: ${moneyText(m.amount, m.currency)}`, vehicle ? `#${vehicle.plate}` : null, extra || null].filter(Boolean).join(' — ') + (m.method ? ` (${PAY_EN[m.method] || m.method})` : '');
  return postMoneyCopy([what, `[portal money #${m.id} · ${staff.name || staff.email}]`].join('\n'))
    .catch((err) => console.error('Money copy to the finance group failed:', err.message));
}

/* ------------------------------------------ Удержания и доплата при возврате */

// Способ оплаты словами — для акта на языке договора
const PAY_WORD = {
  en: { cash: 'cash', transfer: 'transfer', card: 'card' },
  ru: { cash: 'наличные', transfer: 'перевод', card: 'карта' },
  th: { cash: 'เงินสด', transfer: 'โอน', card: 'บัตร' }
};

/** Удержания, которые прочёл ИИ: статья — только из списка, иначе пусто (выберет сотрудник) */
function proposedCharges(list) {
  const keys = payCategoryKeys('charge');
  return (Array.isArray(list) ? list : []).slice(0, 20).map((x) => ({
    cat: keys.includes(x?.category) ? x.category : '', text: text(x?.text, 200), thb: String(x?.thb || '').replace(/\D/g, '')
  })).filter((x) => x.text || x.thb);
}

/**
 * Строки удержаний (what = 'deduction') или доплаты ('extra') из формы: статья и сумма
 * обязательны, у доплаты — ещё способ оплаты. Пустые строки пропускаем.
 */
function charges(list, what) {
  const keys = new Set(payCategories().filter((c) => c.key !== 'deposit').map((c) => c.key));
  const out = [];
  for (const x of (Array.isArray(list) ? list : []).slice(0, 20)) {
    const cat = String(x?.cat || '');
    const note = text(x?.text, 200);
    const thb = int(x?.thb);
    if (!cat && !note && !thb) continue;
    if (!(thb > 0)) throw new HttpError(400, `${what}_amount`);
    if (!keys.has(cat)) throw new HttpError(400, `${what}_category`);
    const method = PAY_METHODS.includes(x?.method) ? x.method : null;
    if (what === 'extra' && !method) throw new HttpError(400, 'extra_method');
    out.push({ cat, text: note, thb, method });
  }
  return out;
}

/** Строка для группы: «Fuel 430 THB (заметка), cash» */
const chargeEn = (x) => `${payCategoryName(x.cat, 'en')} ${moneyText(x.thb, 'THB')}${x.text ? ` (${x.text})` : ''}${x.method ? `, ${PAY_EN[x.method]}` : ''}`;
/** Строка для акта — на языке договора */
const chargeAct = (x, lang) => ({
  text: `${payCategoryName(x.cat, lang)}${x.text ? ` — ${x.text}` : ''}${x.method ? ` (${(PAY_WORD[lang] || PAY_WORD.en)[x.method]})` : ''}`, thb: x.thb
});
const sumOf = (list) => list.reduce((s, x) => s + x.thb, 0);

/** Блок отчёта: одна строка — в строку, несколько — итог и строки ниже */
function chargeBlock(head, list) {
  if (!list.length) return [];
  if (list.length === 1) return [`${head}: ${chargeEn(list[0])}`];
  return [`${head}: ${moneyText(sumOf(list), 'THB')}`, ...list.map((x) => `• ${chargeEn(x)}`)];
}

/** Удержания коротко — в заметку записи денег («Fuel 430; Cleaning 300») */
const keptNote = (list) => list.map((x) => `${payCategoryName(x.cat, 'en')} ${x.thb}${x.text ? ` (${x.text})` : ''}`).join('; ');

export { portalMoneyRows } from './cashMoves.js';

/** POST /api/staff/money/delete { id } — ошибочная запись денег: владелец, админ или кто внёс в тот же день */
export async function moneyDelete(staff, req, res) {
  const { id } = await readJson(req);
  const r = moveById(String(id).replace(/^pm/, ''));
  if (!r || r.deleted_at) throw new HttpError(404, 'not_found');
  const own = r.by_email === staff.email && Date.now() - Date.parse(r.at) < 24 * 3600000;
  if (!isOwnerOrAdmin(staff) && !own) throw new HttpError(403, 'owner_or_admin_only');
  cancelMove(r.id, staff, 'удалено в «Финансах»');
  sendJson(res, 200, { ok: true });
}

function needVehicle(id) {
  const v = getVehicle(id);
  if (!v || isSold(v.plate)) throw new HttpError(400, 'no_vehicle');
  return v;
}

// Фото документов клиента: в группу WhatsApp — да, в архив техники и на сервер — нет
const DOC_KINDS = new Set(['passport', 'licence', 'id_card', 'booking']);

/** Выполнить операцию по форме; buffers — фото черновика по порядку, kinds — что на каждом (от ИИ) */
async function applyOp(kind, f, buffers, kinds, staff, meta = []) {
  const done = [];
  // Агент вне офиса принимает, продлевает и меняет технику только в своей аренде (свой договор)
  if (isExternal(staff) && ['return', 'extend', 'swap'].includes(kind)) {
    const own = ownRentals(staff).get(Number(f.vehicleId) || 0);
    if (!own || Number(f.contractId) !== own) throw new HttpError(403, 'not_own_rental');
  }
  const today = todayIso();
  const receiptOf = () => (Number.isInteger(f.receipt) && buffers[f.receipt] ? buffers[f.receipt] : null);
  const all = buffers.filter(Boolean);
  // Фото техники (и прочее, кроме документов и чека) — для архива карточки
  const vehiclePhotos = buffers.map((buffer, i) => ({ buffer, kind: kinds[i], i }))
    .filter((p) => p.buffer && !DOC_KINDS.has(p.kind) && p.kind !== 'receipt' && p.i !== f.receipt)
    .map((p) => ({ buffer: p.buffer, caption: VEHICLE_CAPTION[p.kind] || 'other', ph: meta[p.i]?.ph, shot: meta[p.i]?.shot }));

  if (kind === 'return') {
    const vehicle = needVehicle(f.vehicleId);
    const contract = f.contractId ? contractById(f.contractId) : null;
    if (f.contractId && !contract) throw new HttpError(400, 'unknown_contract');
    // Удержания из залога и доплата клиента — по статьям, с суммой (без суммы не проводим)
    const deductions = charges(f.deductions, 'deduction');
    const extras = charges(f.extras, 'extra');
    const damages = money(f.damages);
    const refund = num(f.refundAmount) > 0 ? num(f.refundAmount) : 0;
    if (refund > 0 && !PAY_METHODS.includes(f.refundPay)) throw new HttpError(400, 'method_required');
    // Залог в другой валюте возвращается полностью: удержания в ฿ клиент платит отдельно («Доплата клиента»)
    const refundCur = refundCurrency(f, contract);
    if (refundCur !== 'THB' && deductions.length) throw new HttpError(400, 'deduct_foreign_deposit');
    const renter = contract?.data.renter?.name || null;
    // «Где вернули»: офис, стоянка или адрес — строка «Location» в группу и место техники в карточке
    const place = returnPlace(f);
    // Копии денег бухгалтеру — только когда возврат прошёл целиком (при ошибке всё откатывается)
    const copies = [];
    if (contract) {
      const lang = contract.lang;
      const id = docCall(() => saveDocument({
        kind: 'return', contractId: contract.id, lang,
        data: {
          at: f.at || bkkNow(), mileage: f.mileage, fuel: f.fuel,
          equipment: Array.isArray(f.equipment) ? f.equipment : undefined,
          damages, deductions: deductions.map((x) => chargeAct(x, lang)), extras: extras.map((x) => chargeAct(x, lang)),
          refundMethod: text(f.refundMethod, 120) || (refund > 0 ? `${moneyText(refund, refundCur)}${f.refundPay ? ` (${(PAY_WORD[lang] || PAY_WORD.en)[f.refundPay] || f.refundPay})` : ''}` : '')
        }
      }, staff));
      // К акту — фото техники (документы клиента и чеки — нет); из акта они же — в архив техники
      const added = addDocPhotos(id, vehiclePhotos, staff);
      done.push({ type: 'doc', kind: 'return', ...docBrief(id), photos: added });
    }
    if (!contract) archivePhotos(vehicle, vehiclePhotos, { kind: 'return', staff });
    // Доплата клиента — приход по статье (в «Финансы», копией бухгалтеру)
    for (const x of extras) {
      const m = addCashMove({ dir: 'in', kind: 'return_extra', category: x.cat, amount: x.thb, currency: 'THB', method: x.method, vehicleId: vehicle.id, contractId: contract?.id,
        party: renter, note: `доплата при возврате${x.text ? `: ${x.text}` : ''}` }, staff);
      done.push({ type: 'money', dir: 'in', kind: 'return_extra', category: x.cat, thb: m.thb });
      copies.push(() => moneyCopy('Extra paid', m, vehicle, [payCategoryName(x.cat, 'en'), contract?.number].filter(Boolean).join(' · '), staff));
    }
    // Доплата по скидке «Вне прайса» взята при возврате — её заявка закрывается сама
    const extraSum = extras.reduce((sum, x) => sum + (Number(x.thb) || 0), 0);
    if (extraSum > 0) {
      const paid = await settleCharges({ contractId: contract?.id, plate: vehicle.plate, thb: extraSum }, staff).catch((err) => { console.error('Off-price charge not settled:', err.message); return []; });
      for (const d of paid) done.push({ type: 'charge', discountId: d.id, number: d.number });
    }
    // Возврат залога; удержанное остаётся в кассе — его статьи в заметке (выручкой его считает «Закрытие дня»: залог минус возврат)
    if (refund > 0) {
      const m = addCashMove({ dir: 'out', kind: 'deposit_refund', category: 'deposit', amount: refund, currency: refundCur, method: f.refundPay, vehicleId: vehicle.id, contractId: contract?.id, party: renter,
        note: `возврат залога при возврате техники${deductions.length ? ` · удержано: ${keptNote(deductions)}` : ''}` }, staff);
      done.push({ type: 'money', dir: 'out', kind: 'deposit_refund', thb: m.thb });
      copies.push(() => moneyCopy('Deposit returned', m, vehicle, [contract?.number, deductions.length ? `kept: ${keptNote(deductions)}` : null].filter(Boolean).join(' · '), staff));
    }
    // Отчёт в рабочую группу — шаблоном людей: место, топливо, пробег, деньги, повреждения, кто забрал, клиент
    const { holder, car: carState, renter: holderRenter } = await carNow(vehicle.id);
    const who = contract?.data.renter || holderRenter || null;
    // Что выдали по договору и не вернули (галочка снята в форме) — строкой «Not returned»
    const missing = (contract?.equipment || []).filter((e, i) => e?.ok && f.equipment?.[i] === false).map((e) => e.label?.en || e.key);
    const report = (mark) => returnReport({
      title: titleOf(vehicle), location: place?.location || '', fuel: f.fuel, mileage: f.mileage,
      received: extras.map((x) => ({ amount: x.thb, cur: 'THB', method: x.method, what: chargeWhat(x) })),
      kept: deductions.map((x) => ({ thb: x.thb, what: chargeWhat(x) })),
      returned: refund > 0 ? { amount: refund, cur: refundCur, method: f.refundPay } : null,
      damages, missing, courier: courierName(f.courierId), contact: { name: who?.name, phone: who?.phone }, mark
    });
    const ref = contract?.number || null;
    // Аренда в портале открыта — возврат её закрывает, даже если отметка «Верно: Автопрокат» показывала технику
    // свободной (holder тогда пустой, а аренда в портале — без возврата)
    if (holder || carState?.portalStatus === 'rent' || vehicle.repair !== 'ok') done.push(await setStatus(vehicle, { kind: 'free', note: contract ? contract.number : 'Return' }, staff, all, [], report, ref));
    else {
      // Статус уже «свободна» (например, отметили в группе) — отчёт всё равно в группу, без нового статуса
      const wa = await postFleetEvent(report(portalMark(`op${currentOpId() || 0}`, staff.name || staff.email, ref)), all);
      done.push({ type: 'report', plate: vehicle.plate, wa: wa.status, photos: wa.status === 'sent' ? all.length : 0 });
    }
    // Место техники после возврата: офис или стоянка (адрес клиента место не меняет)
    if (place && place.parking !== undefined) {
      try {
        if (setVehicleParking(vehicle.id, place.parking, staff.email)) invalidateFleet();
      } catch (err) {
        if (!(err instanceof FleetError)) throw err;
      }
    }
    if (updateVehicleStats(vehicle.id, { mileage: int(f.mileage) }, staff.email)) done.push({ type: 'mileage', plate: vehicle.plate, mileage: int(f.mileage) });
    for (const send of copies) send();
  }

  if (kind === 'swap') {
    const contract = contractById(f.contractId);
    if (!contract) throw new HttpError(400, 'unknown_contract');
    const oldV = needVehicle(f.vehicleId);
    const newV = needVehicle(f.newVehicleId);
    if (oldV.id === newV.id) throw new HttpError(400, 'same_vehicle');
    const to = dayPart(contract.data.to);
    if (!to) throw new HttpError(400, 'date_required');
    const id = docCall(() => saveDocument({
      kind: 'addendum', contractId: contract.id, lang: contract.lang,
      data: { date: today, swap: { vehicleId: newV.id, oldMileage: f.mileage, newMileage: f.newMileage, oldFuel: f.fuel, newFuel: f.newFuel, reason: text(f.reason, 200) } }
    }, staff));
    const add = docBrief(id);
    done.push({ type: 'doc', kind: 'addendum', ...add });
    archivePhotos(oldV, vehiclePhotos, { kind: 'swap', ref: add.number, staff });
    archivePhotos(newV, vehiclePhotos, { kind: 'swap', ref: add.number, staff });
    // В группу — одно сообщение, как пишут люди: «Changed the bikes», с какой на какую, топливо и пробег, причина
    const reason = text(f.reason, 200);
    const note = `${contract.number} · ${add.number}`;
    const freeOld = await setStatus(oldV, { kind: 'free', note }, staff, [], [], false);
    // Комбо: новая машина — до конца своего куска (не до конца договора), её бронь куска снимаем
    const seg = contract.data.bookingOpId ? comboSegmentFor(contract.data.bookingOpId, newV.id, today) : null;
    const rentNew = await setStatus(newV, { kind: 'rent', to: seg && seg.to < to ? seg.to : to, clientName: contract.data.renter?.name, clientPhone: contract.data.renter?.phone, note, docId: contract.id }, staff, [], [], false);
    if (seg) comboSwapDone(contract.data.bookingOpId, newV.id, today, staff);
    const kindOf = (v) => (v.type === 'car' ? 'car' : v.type ? 'bike' : null);
    const wa = await postFleetEvent(swapReport({
      kind: kindOf(oldV) === kindOf(newV) ? kindOf(oldV) : null,
      from: { title: titleOf(oldV), fuel: f.fuel, mileage: f.mileage }, to: { title: titleOf(newV), fuel: f.newFuel, mileage: f.newMileage },
      reason, courier: courierName(f.courierId), contact: { name: contract.data.renter?.name, phone: contract.data.renter?.phone },
      mark: portalMark(freeOld.eventId, staff.name || staff.email, contract.number)
    }), all);
    for (const r of [freeOld, rentNew]) setEventWa(r.eventId, wa.status, wa.error || null);
    done.push({ ...freeOld, wa: wa.status, photos: wa.status === 'sent' ? all.length : 0 }, { ...rentNew, wa: wa.status, photos: 0 });
    // Карточка аренды: та же аренда продолжается на новой технике или новая аренда — как выбрали в форме
    if (['continue', 'new'].includes(f.swapMode)) presetSwapMode(rentNew.eventId, newV.plate, f.swapMode, staff);
    updateVehicleStats(oldV.id, { mileage: int(f.mileage) }, staff.email);
    updateVehicleStats(newV.id, { mileage: int(f.newMileage) }, staff.email);
  }

  if (kind === 'service') {
    const vehicle = needVehicle(f.vehicleId);
    const action = SERVICE_ACTIONS.includes(f.action) ? f.action : null;
    if (!action) throw new HttpError(400, 'bad_action');
    const note = text(f.note, 300);
    archivePhotos(vehicle, vehiclePhotos, { kind: 'service', ref: note || null, staff });
    const statusPhotos = all.filter((b) => b !== receiptOf());
    if (action === 'to_repair') {
      done.push(await setStatus(vehicle, { kind: 'service', to: f.repairUntil, note }, staff, statusPhotos, [],
        (mark) => serviceReport({ title: titleOf(vehicle), until: f.repairUntil, mileage: f.mileage, note, mark })));
    }
    // Из ремонта — «Ready for rent», не «Accepted»: никто не подумает, что технику вернул клиент
    if (action === 'from_repair') {
      done.push(await setStatus(vehicle, { kind: 'free', note: note || 'Из ремонта' }, staff, statusPhotos, [],
        (mark) => readyReport({ title: titleOf(vehicle), mileage: f.mileage, note, mark })));
    }
    if (action === 'maintenance') {
      // ТО — запись в сервисной книжке (что сделали); с маслом сдвигает «следующее ТО»
      const rec = careCall(() => addServiceRecord(vehicle.id, { day: today, km: int(f.mileage), works: f.works, other: f.worksOther, note }, staff, `op:${currentOpId() || 0}`));
      done.push({ type: 'maintenance', plate: vehicle.plate, mileage: int(f.mileage), works: rec.works, other: rec.other || null });
    } else if (updateVehicleStats(vehicle.id, { mileage: int(f.mileage) }, staff.email)) {
      done.push({ type: 'mileage', plate: vehicle.plate, mileage: int(f.mileage) });
    }
    if (num(f.expense?.amount) > 0) {
      done.push(await addExpense({ ...f.expense, category: f.expense.category || 'repair', vehicleId: vehicle.id, note: f.expense.note || note }, staff, receiptOf()));
    }
  }

  if (kind === 'expense') done.push(await addExpense(f.expense || {}, staff, receiptOf()));

  if (kind === 'extend' && !Number(f.contractId)) {
    // Аренда без договора в портале (выдача из отчёта группы): продлеваем саму аренду — новая дата возврата
    // и оплата продления, без допсоглашения. Это та же аренда: «Extension» в отметке (deals.js sameRental)
    const vehicle = needVehicle(f.vehicleId);
    const { car, holder, renter } = await carNow(vehicle.id);
    if (!car || holder?.kind !== 'rent') throw new HttpError(409, 'not_rented');
    const newTo = /^\d{4}-\d{2}-\d{2}$/.test(String(f.newTo || '')) ? f.newTo : null;
    const end = car.until || dayPart(holder.to);
    if (!newTo) throw new HttpError(400, 'date_required');
    if (end && newTo <= end) throw new HttpError(400, 'not_later');
    if (newTo < today) throw new HttpError(400, 'date_past');
    const days = end ? Math.round((Date.parse(`${newTo}T00:00:00Z`) - Date.parse(`${end}T00:00:00Z`)) / 86400000) : null;
    const perDay = int(f.perDay);
    const extra = int(f.extraPrice) ?? (perDay && days ? perDay * days : null);
    const paid = int(f.paid) || 0;
    if (paid > 0 && !PAY_METHODS.includes(f.payMethod)) throw new HttpError(400, 'method_required');
    const until = `${newTo.slice(8, 10)}.${newTo.slice(5, 7)}`;
    done.push({ type: 'extension', plate: vehicle.plate, to: newTo, days, extra });
    if (paid > 0) {
      const m = addCashMove({ dir: 'in', kind: 'extension', category: 'rent', amount: paid, currency: 'THB', method: f.payMethod, vehicleId: vehicle.id, party: renter?.name || null, note: `продление до ${until}` }, staff);
      done.push({ type: 'money', dir: 'in', kind: 'extension', thb: m.thb });
      moneyCopy('Extension paid', m, vehicle, `until ${until}`, staff);
    }
    archivePhotos(vehicle, vehiclePhotos, { kind: 'extend', ref: `until ${until}`, staff });
    const paidLine = paid > 0 ? `Paid: ${moneyText(paid, 'THB')}${f.payMethod ? ` (${PAY_EN[f.payMethod]})` : ''}` : (extra ? `To collect: ${moneyText(extra, 'THB')}` : '');
    done.push(await setStatus(vehicle, { kind: 'rent', to: newTo, clientName: renter?.name, clientPhone: renter?.phone,
      note: ['Extension', paidLine].filter(Boolean).join(' · ') }, staff, all, [],
    (mark) => extensionReport({ title: titleOf(vehicle), from: end, to: newTo, days, extra, paid, method: f.payMethod, contact: { name: renter?.name, phone: renter?.phone }, mark })));
  }

  if (kind === 'extend' && Number(f.contractId)) {
    const contract = contractById(f.contractId);
    if (!contract) throw new HttpError(400, 'unknown_contract');
    const vehicle = needVehicle(f.vehicleId || contract.data.vehicleId);
    const newTo = /^\d{4}-\d{2}-\d{2}$/.test(String(f.newTo || '')) ? f.newTo : null;
    const end = dayPart(contract.end || contract.data.to);
    if (!newTo) throw new HttpError(400, 'date_required');
    if (end && newTo <= end) throw new HttpError(400, 'not_later');
    if (newTo < today) throw new HttpError(400, 'date_past');
    const time = String(contract.end || contract.data.to || '').slice(11, 16) || '12:00';
    const days = end ? Math.round((Date.parse(`${newTo}T00:00:00Z`) - Date.parse(`${end}T00:00:00Z`)) / 86400000) : null;
    const perDay = int(f.perDay);
    const extra = int(f.extraPrice) ?? (perDay && days ? perDay * days : null);
    const paid = int(f.paid) || 0;
    if (paid > 0 && !PAY_METHODS.includes(f.payMethod)) throw new HttpError(400, 'method_required');
    const id = docCall(() => saveDocument({
      kind: 'addendum', contractId: contract.id, lang: contract.lang,
      data: { date: today, extension: { newReturn: `${newTo}T${time}`, perDay, extraPrice: extra, paid } }
    }, staff));
    const add = docBrief(id);
    done.push({ type: 'doc', ...add, kind: 'extension', days, extra });
    if (paid > 0) {
      const m = addCashMove({ dir: 'in', kind: 'extension', category: 'rent', amount: paid, currency: 'THB', method: f.payMethod, vehicleId: vehicle.id, contractId: contract.id, party: contract.data.renter?.name, note: `продление ${add.number}` }, staff);
      done.push({ type: 'money', dir: 'in', kind: 'extension', thb: m.thb });
      moneyCopy('Extension paid', m, vehicle, add.number, staff);
    }
    archivePhotos(vehicle, vehiclePhotos, { kind: 'extend', ref: add.number, staff });
    const paidLine = paid > 0 ? `Paid: ${moneyText(paid, 'THB')}${f.payMethod ? ` (${PAY_EN[f.payMethod]})` : ''}` : (extra ? `To collect: ${moneyText(extra, 'THB')}` : '');
    done.push(await setStatus(vehicle, { kind: 'rent', to: newTo, clientName: contract.data.renter?.name, clientPhone: contract.data.renter?.phone, docId: contract.id,
      note: [`Extension ${add.number}`, paidLine].filter(Boolean).join(' · ') }, staff, all, [],
    (mark) => extensionReport({ title: titleOf(vehicle), from: end, to: newTo, days, extra, paid, method: f.payMethod,
      contact: { name: contract.data.renter?.name, phone: contract.data.renter?.phone }, mark }), contract.number));
  }

  if (kind === 'income' || kind === 'deposit_refund') {
    const inc = f.income || {};
    const contract = inc.contractId || f.contractId ? contractById(inc.contractId || f.contractId) : null;
    const vehicle = inc.vehicleId || f.vehicleId ? getVehicle(inc.vehicleId || f.vehicleId) : null;
    const refund = kind === 'deposit_refund';
    // Удержания при возврате залога — по статьям, с суммой
    const kept = refund ? charges(f.deductions, 'deduction') : [];
    const refundCur = refund ? refundCurrency(f, contract) : null;
    if (refund && refundCur !== 'THB' && kept.length) throw new HttpError(400, 'deduct_foreign_deposit');
    const incCat = payCategoryKeys('income').includes(inc.category) ? inc.category : 'other';
    // Дата денег: прошлый день — полдень того дня по Бангкоку (как у расходов), будущее — нельзя
    const date = moneyDate(refund ? f.refundDate : inc.date);
    if (!PAY_METHODS.includes(refund ? f.refundPay : inc.method)) throw new HttpError(400, 'method_required');
    const m = addCashMove({
      at: date === today ? undefined : `${date}T05:00:00.000Z`,
      dir: refund ? 'out' : 'in', kind, category: refund ? 'deposit' : incCat,
      amount: refund ? f.refundAmount : inc.amount, currency: refund ? refundCur : inc.currency, method: refund ? f.refundPay : inc.method,
      vehicleId: vehicle?.id, contractId: contract?.id, party: refund ? contract?.data.renter?.name : inc.payer,
      note: refund ? ([kept.length ? `удержано: ${keptNote(kept)}` : '', text(f.note, 200)].filter(Boolean).join(' · ')) : inc.note, said: f.said
    }, staff);
    const moneyItem = { type: 'money', dir: refund ? 'out' : 'in', kind, thb: m.thb };
    done.push(moneyItem);
    // Доплата по скидке «Вне прайса» внесена — её заявка закрывается сама
    if (!refund && (contract || vehicle)) {
      const paid = await settleCharges({ contractId: contract?.id, plate: vehicle?.plate, thb: m.thb }, staff).catch((err) => { console.error('Off-price charge not settled:', err.message); return []; });
      for (const d of paid) done.push({ type: 'charge', discountId: d.id, number: d.number });
    }
    const head = refund ? 'Deposit returned' : 'Payment';
    const what = [`${head}: ${moneyText(m.amount, m.currency)}`, !refund ? payCategoryName(incCat, 'en') : null, contract?.number || null, vehicle ? `#${vehicle.plate}` : null,
      date === today ? null : `for ${date.slice(8, 10)}.${date.slice(5, 7)}`].filter(Boolean).join(' — ')
      + ((refund ? f.refundPay : inc.method) ? ` (${PAY_EN[refund ? f.refundPay : inc.method]})` : '');
    const wa = await postMoneyEvent([what, ...chargeBlock('Kept from deposit', kept), joinNote(refund ? f.note : inc.note, f.said) || null, `[portal money #${m.id} · ${staff.name || staff.email}]`].filter(Boolean).join('\n'), all);
    moneyItem.wa = wa.status;
    if (vehicle) archivePhotos(vehicle, buffers.filter(Boolean).map((buffer) => ({ buffer, caption: 'receipt' })).slice(0, 3), { kind: 'expense', ref: what.slice(0, 60), staff });
  }

  if (kind === 'booking') {
    const vehicle = needVehicle(f.vehicleId);
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(f.bookFrom || '')) ? f.bookFrom : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(f.bookTo || '')) ? f.bookTo : null;
    if (!from || !to) throw new HttpError(400, 'booking_dates');
    if (to < from) throw new HttpError(400, 'date_order');
    if (to < today) throw new HttpError(400, 'booking_past');
    // Комбо (решение владельца 22.12): куски на 2–3 машинах подряд — первая машина брони = первый кусок,
    // у каждой машины свои дни. Агент вне офиса тоже (решение 22.12): только если все куски свободны
    let combo = null;
    if (Array.isArray(f.combo) && f.combo.length) {
      combo = await comboCheck(f.combo, from, to);
      if (combo.segments[0].vehicleId !== vehicle.id) throw new HttpError(400, 'combo_bad');
      if (!combo.free) throw new HttpError(400, 'combo_busy');
      f.combo = combo.segments.map(({ from: a, to: b, days, vehicleId, plate, model, perDay, total: sum }) => ({ from: a, to: b, days, vehicleId, plate, model, perDay, total: sum }));
    } else delete f.combo;
    const name = text(f.clientName, 100);
    const phone = text(f.clientPhone, 40);
    // Бронь — на клиента: имя и телефон обязательны
    if (!name) throw new HttpError(400, 'client_required');
    if (phone.replace(/\D/g, '').length < 6) throw new HttpError(400, 'phone_required');
    const missing = bookingMissing(f);
    if (missing) throw new HttpError(400, missing);
    // Агент вне офиса: только свободная техника; своя цена ниже прайса — с причиной (скидку запишем после брони)
    const agentCheck = await agentBookingCheck(staff, vehicle, from, to, f, null, combo);
    if (agentCheck) {
      f.priceBase = agentCheck.base || '';
      // «Своя цена» агента: доля компании и его часть — в форме брони (по ним начислится комиссия)
      if (agentCheck.agentPrice) f.agentPrice = agentCheck.agentPrice;
      else delete f.agentPrice;
    } else delete f.agentPrice;
    const paid = num(f.paid) || 0;
    const total = int(f.total) || 0;
    // Предоплата может покрыть и доставку, и залог в батах — не больше всей суммы брони
    const ex = bookingExtras(f) || {};
    const due = total + (ex.deliveryFee || 0) + (ex.returnFee || 0) + (ex.helmetFee ? ex.helmetFee * ex.helmets : 0) + (ex.deposit && isThbDeposit(ex) ? ex.deposit : 0);
    if (total && paid > due) throw new HttpError(400, 'prepaid_over_total');
    const method = PAY_METHODS.includes(f.payMethod) ? f.payMethod : null;
    if (paid > 0 && !method) throw new HttpError(400, 'method_required');
    // Предоплата по правилам компании: меньше стандарта — только с причиной; ниже правил — владельцу и админу
    const plan = await bookingPrepay({ clientId: f.clientId, phone }, from, to, total);
    const check = prepayCheck(plan, paid);
    // Клиент «⚠ Только по предоплате»: без предоплаты бронирует только владелец или админ (с причиной)
    if (plan.prepayOnly && paid === 0 && !isOwnerOrAdmin(staff)) throw new HttpError(400, 'prepay_only');
    // «Оплатит при получении» — только при предоплате 0 и не для клиента «⚠ Только по предоплате»
    const reason = check.reasonNeeded ? (PREPAY_REASONS.includes(f.prepayReason) && !(f.prepayReason === 'onsite' && (paid > 0 || plan.prepayOnly)) ? f.prepayReason : null) : null;
    if (check.reasonNeeded && !reason) throw new HttpError(400, 'prepay_reason_required');
    const reasonNote = reason ? text(f.prepayComment, 200) : '';
    if (reason === 'other' && !reasonNote) throw new HttpError(400, 'prepay_comment_required');
    f.prepay = { required: plan.required, why: plan.why, season: plan.season?.name || null, level: plan.level, standard: plan.standard, floor: plan.floor,
      paid, below: check.below, under: check.under, reason, comment: reasonNote || null, onsite: paid === 0, ...(plan.prepayOnly ? { prepayOnly: true } : {}) };
    // Цена по «Прайсу» на даты брони — сохраняем: прайс может поменяться, а расчёт брони — нет.
    // Комбо: прайс — сумма кусков, в расчёте строка на кусок (машина, её дни, цена)
    f.priceSnap = combo ? comboSnap(combo) : priceSnap((await getFleet()).pricing, vehicle.plate, from, to);
    let m = null;
    if (paid > 0) {
      m = addCashMove({ dir: 'in', kind: 'booking', category: 'rent', amount: paid, currency: 'THB', method, vehicleId: vehicle.id, party: name, note: `предоплата брони ${from.slice(8, 10)}.${from.slice(5, 7)}–${to.slice(8, 10)}.${to.slice(5, 7)}` }, staff);
    }
    // Расчёт брони: аренда по сезонам, допы, предоплата, сколько взять при доставке (выдаче)
    const calc = bookingCalc({ form: f, from, to, quote: f.priceSnap, prepaid: m ? m.amount : 0, prepaidMethod: method });
    // Сумма аренды, предоплата и сколько взять — строками, как в отчётах группы
    const paidLine = [total ? `Total: ${moneyText(calc.total, 'THB')}` : '', m ? `Prepaid: ${moneyText(m.amount, 'THB')}${method ? ` (${PAY_EN[method]})` : ''}` : '',
      calc.total || calc.deposit ? `To collect: ${moneyText(calc.collect, 'THB')}${calc.collectForeign ? ` + ${calc.collectForeign.amount} ${calc.collectForeign.cur}` : ''}` : ''].filter(Boolean).join(' · ');
    // Отчёт в группу в формате компании: сутки, аренда, залог, доставка, итого, как заплатит, шлемы, контакт, менеджер
    const report = bookingReport({ vehicle: vehicle.clientModel || vehicleName(vehicle), plate: vehicle.plate, from, to, form: f, prepaid: m ? m.amount : 0, prepaidMethod: method,
      clientName: name, clientPhone: phone, manager: staff.name || staff.email, agent: isExternal(staff), prepay: f.prepay, calc, combo: f.combo || null });
    // Фото брони (скриншот переписки и т. п.) — только в отчёт группы, в архив техники не идут
    const note = [paidLine, text(f.note, 200)].filter(Boolean).join(' · ');
    if (combo) {
      // Комбо: бронь на каждую машину на её дни; отчёт в группу — один, с кусками
      const [first, ...rest] = combo.segments;
      done.push(await setStatus(vehicle, { kind: 'reserve', from: first.from, to: first.to, clientName: name, clientPhone: phone, note: `🔀 ${note}`.trim() }, staff, all, [], report));
      for (const seg of rest) {
        const v2 = needVehicle(seg.vehicleId);
        done.push(await setStatus(v2, { kind: 'reserve', from: seg.from, to: seg.to, clientName: name, clientPhone: phone, note: `🔀 combo · ${comboReportLines([first])[0]}` }, staff, [], [], false));
      }
    } else done.push(await setStatus(vehicle, { kind: 'reserve', from, to, clientName: name, clientPhone: phone, note }, staff, all, [], report));
    if (m) {
      done.push({ type: 'money', dir: 'in', kind: 'booking', thb: m.thb });
      moneyCopy('Booking prepaid', m, vehicle, `${name} ${from.slice(8, 10)}.${from.slice(5, 7)}–${to.slice(8, 10)}.${to.slice(5, 7)}`, staff);
    }
  }

  if (kind === 'payout') {
    done.push(await addExpense({ ...(f.expense || {}), category: f.expense?.category || 'salary', vendor: f.payee || f.expense?.vendor }, staff, receiptOf()));
  }

  if (!done.length) throw new HttpError(400, 'nothing_to_do');
  return done;
}

/**
 * После брони агента вне офиса: заявка с его меткой (так считается комиссия) и скидка,
 * если цена ниже прайса (сверх его порога — на одобрение). Бронь уже стоит — ошибки здесь её не отменяют
 */
function agentBookingAfter(opId, form, staff, done) {
  try {
    const vehicle = getVehicle(form.vehicleId);
    const model = vehicle?.clientModel || (vehicle ? vehicleName(vehicle) : '');
    let made = false;
    if (!form.requestId) {
      const r = agentBookingRequest(staff, { clientName: form.clientName, clientPhone: form.clientPhone, from: form.bookFrom, to: form.bookTo,
        vehicleType: vehicle?.type, model, handover: form.handover === 'delivery' ? 'delivery' : 'pickup' });
      if (r) { form.requestId = r.id; made = r.made; done.push({ type: 'request', id: r.id }); }
    }
    // Бронь «от агента» — отмечена сразу: видно в карточке брони, аренда по ней идёт ему (agentMarks.js)
    if (form.requestId) {
      markOwnBooking({ opId, plate: vehicle?.plate, model, from: form.bookFrom, to: form.bookTo, contact: form.clientPhone, clientName: form.clientName,
        requestId: form.requestId, made }, staff);
    }
  } catch (err) { console.error(`Booking #${opId}: agent request not created:`, err.message); }
  try {
    const base = int(form.priceBase) || 0;
    const total = int(form.total) || 0;
    if (base && total < base) {
      const vehicle = getVehicle(form.vehicleId);
      const d = recordBookingDiscount({ opId, plate: vehicle?.plate, model: vehicle ? vehicle.clientModel || vehicleName(vehicle) : '', client: text(form.clientName, 100),
        base, final: total, reason: form.discountReason, comment: form.discountComment }, staff);
      if (d) done.push({ type: 'discount', id: d.id, percent: d.percent, status: d.status });
    }
  } catch (err) { console.error(`Booking #${opId}: discount not recorded:`, err.code || err.message); }
}

/** Предоплата ниже правил — в список владельцу и админу (агенту — ждёт их решения). Бронь уже стоит */
function prepayAfter(opId, form, staff, done) {
  try {
    const vehicle = getVehicle(form.vehicleId);
    const p = form.prepay;
    const r = recordPrepayReview({ opId, plate: vehicle?.plate, model: vehicle ? vehicle.clientModel || vehicleName(vehicle) : '', client: text(form.clientName, 100),
      from: form.bookFrom, to: form.bookTo, total: int(form.total) || 0, season: p.season, level: p.level, standard: p.standard, floor: p.floor,
      paid: p.paid, reason: PREPAY_REASON_RU[p.reason] || p.reason, comment: p.comment }, staff);
    done.push({ type: 'prepay_review', id: r.id, state: r.state });
  } catch (err) { console.error(`Booking #${opId}: prepay review not recorded:`, err.message); }
}
const PREPAY_REASON_RU = { regular: 'Постоянный клиент', haggle: 'Торг', friend: 'Друг или знакомый', short: 'Короткая аренда', onsite: 'Оплатит при получении', other: 'Другое' };

/** Отклонили скидку брони агента — в брони цена по прайсу (как у договора) */
setDecisionHandler((d) => {
  if (d.status !== 'rejected' || !d.opId) return;
  const r = q.draft.get(d.opId);
  if (!r) return;
  const form = parse(r.form, {}) || {};
  form.total = String(d.base);
  form.discountRejected = true;
  db.raw.prepare('UPDATE op_drafts SET form = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(form), new Date().toISOString(), r.id);
  console.log(`Booking #${r.id}: discount rejected — total back to ${d.base}`);
});

/** Новый клиент из операции — в базу клиентов (CRM), если его телефона там ещё нет */
async function newClient(form, staff) {
  const name = text(form.clientName, 100);
  const phone = text(form.clientPhone, 40);
  if (!name) return null;
  try {
    if (phone && await clientByContact(phone)) return null;
    const id = saveClient({ name, phones: phone }, staff.email);
    return { type: 'client', id, name };
  } catch (err) {
    console.error('Operation: new client not saved:', err.code || err.message);
    return null;
  }
}

/**
 * Бронь, которую оформил бот (автопилот, apDeal.js): те же правила, что у брони «＋ Операция», и тот же отчёт в рабочую группу.
 * prepaid — предоплата по чеку клиента: в отчёте и расчёте она есть, а в «Финансы» её запишут, когда деньги подтвердят.
 * Занята — 409 booking_busy: выбирать другую машину решает тот, кто вызвал. Возвращает { opId, eventId, form, done }
 */
export async function botBooking(f, staff, { prepaid = 0, method = 'transfer' } = {}) {
  const vehicle = needVehicle(f.vehicleId);
  const iso = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null);
  const from = iso(f.bookFrom), to = iso(f.bookTo);
  if (!from || !to) throw new HttpError(400, 'booking_dates');
  if (to < from) throw new HttpError(400, 'date_order');
  if (from < todayIso()) throw new HttpError(400, 'booking_past');
  const name = text(f.clientName, 100), phone = text(f.clientPhone, 40), total = int(f.total) || 0;
  if (!name) throw new HttpError(400, 'client_required');
  if (!phone) throw new HttpError(400, 'phone_required');
  if (!total) throw new HttpError(400, 'total_required');
  // Комбо: первая машина — vehicleId, остальные куски проверяет comboCheck
  const combo = Array.isArray(f.combo) && f.combo.length ? await comboCheck(f.combo, from, to) : null;
  if (combo ? !combo.free || combo.segments[0].vehicleId !== vehicle.id : await vehicleFree(vehicle.id, from, to) !== true) throw new HttpError(409, 'booking_busy');
  // Агент попросил в чате (apStaff.js): условия те же, что у его брони в портале — заявка с его меткой, комиссия, кабинет
  const agent = isExternal(staff);
  const terms = await agentBookingCheck(staff, vehicle, from, to, { ...f, total }, null, combo);
  const form = { ...f, kind: 'booking', paid: '0', clientName: name, clientPhone: phone, ...(terms?.base ? { priceBase: terms.base } : {}) };
  if (combo) form.combo = combo.segments.map(({ from: a, to: b, days, vehicleId, plate, model, perDay, total: sum }) => ({ from: a, to: b, days, vehicleId, plate, model, perDay, total: sum }));
  else delete form.combo;
  const plan = await bookingPrepay({ clientId: f.clientId, phone }, from, to, total);
  form.prepay = { required: plan.required, why: plan.why, season: plan.season?.name || null, level: plan.level, standard: plan.standard, floor: plan.floor,
    paid: prepaid, below: false, under: false, reason: null, comment: null, onsite: !prepaid };
  form.priceSnap = combo ? comboSnap(combo) : priceSnap((await getFleet()).pricing, vehicle.plate, from, to);
  const at = new Date().toISOString();
  const opId = Number(q.draftNew.run(staff.email, 'booking', 'Автопилот', at, at).lastInsertRowid);
  const row = q.draft.get(opId);
  q.claim.run(at, opId);
  const docs = [];
  let done;
  try {
    const calc = bookingCalc({ form, from, to, quote: form.priceSnap, prepaid, prepaidMethod: prepaid ? method : null });
    const report = bookingReport({ vehicle: vehicle.clientModel || vehicleName(vehicle), plate: vehicle.plate, from, to, form, prepaid, prepaidMethod: prepaid ? method : null,
      clientName: name, clientPhone: phone, manager: staff.name || staff.email, agent, prepay: form.prepay, calc, combo: form.combo || null });
    const note = [`Total: ${moneyText(calc.total, 'THB')}`, prepaid ? `Receipt: ${moneyText(prepaid, 'THB')} (${PAY_EN[method]})` : '',
      `To collect: ${moneyText(calc.collect, 'THB')}${calc.collectForeign ? ` + ${calc.collectForeign.amount} ${calc.collectForeign.cur}` : ''}`, text(f.note, 200)].filter(Boolean).join(' · ');
    done = await opScope.run({ opId, docs }, async () => {
      const [first, ...rest] = combo?.segments || [{ from, to }];
      const list = [await setStatus(vehicle, { kind: 'reserve', from: first.from, to: first.to, clientName: name, clientPhone: phone, note: combo ? `🔀 ${note}`.trim() : note }, staff, [], [], report)];
      for (const seg of rest) list.push(await setStatus(needVehicle(seg.vehicleId), { kind: 'reserve', from: seg.from, to: seg.to, clientName: name, clientPhone: phone, note: `🔀 combo · ${comboReportLines([first])[0]}` }, staff, [], [], false));
      return list;
    });
  } catch (err) {
    await rollbackOp({ ...row, form: JSON.stringify(form) }, docs, staff, `бронь автопилота не завершена: ${err.code || err.message}`)
      .catch((e) => console.error(`Operation #${opId} rollback failed:`, e.message));
    saveDraft(q.draft.get(opId), { status: 'cancelled', photos: '[]', form: JSON.stringify(form) });
    throw err;
  }
  // Бронь уже стоит: ошибка с карточкой клиента или скидкой её не отменяет
  try {
    const known = await clientByContact(phone);
    if (known?.id) form.clientId = known.id;
    else { const added = await newClient(form, staff); if (added) { form.clientId = added.id; done.push(added); } }
  } catch (err) { console.error(`Booking #${opId}: client not linked:`, err.message); }
  if (agent) {
    agentBookingAfter(opId, form, staff, done);
    // По правилам нужна предоплата, а агент её не передал — владельцу и админу в список, как из портала
    if (plan.required && !prepaid) { Object.assign(form.prepay, { onsite: false, below: true, under: true, comment: 'Бронь агента в WhatsApp' }); prepayAfter(opId, form, staff, done); }
  } else try {
    const base = form.priceSnap?.total || 0;
    if (base && total < base * 0.98) {
      const d = recordBookingDiscount({ opId, plate: vehicle.plate, model: vehicle.clientModel || vehicleName(vehicle), client: name, base, final: total,
        reason: 'Согласовано', comment: text(f.discountComment, 200) || null }, staff);
      if (d) done.push({ type: 'discount', id: d.id, percent: d.percent, status: d.status });
    }
  } catch (err) { console.error(`Booking #${opId}: discount not recorded:`, err.code || err.message); }
  q.markDone.run(new Date().toISOString(), staff.name || staff.email, opId);
  saveDraft(q.draft.get(opId), { status: 'done', form: JSON.stringify(form), result: JSON.stringify(done), photos: '[]' });
  console.log(`Operation «booking» #${opId} (autopilot): #${vehicle.plate} ${from}–${to}`);
  return { opId, eventId: done[0].eventId, done, form };
}

/** Предоплату по чеку подтвердили: запись в «Финансах» — на эту бронь; сумма в батах — согласованная с клиентом */
export function botBookingPaid(opId, { thb, amount, currency, note }, staff) {
  const row = q.draft.get(Number(opId) || 0);
  if (!row || row.status !== 'done') throw new HttpError(404, 'not_found');
  const form = parse(row.form, {}) || {};
  const m = addCashMove({ dir: 'in', kind: 'booking', category: 'rent', amount: currency === 'THB' ? thb : amount, currency, thb, method: 'transfer',
    vehicleId: form.vehicleId, party: form.clientName, note, opId: row.id }, staff);
  saveDraft(row, { form: JSON.stringify({ ...form, paid: String(thb), payMethod: 'transfer' }) });
  invalidateFleet();
  return m;
}

/**
 * Бронь из Автопроката (перенос по скриншоту, wsImport.js; решение владельца 17.12): как бронь «＋ Операция»,
 * но без отчёта в рабочую группу и без новых денег — предоплата уже была, её ищут в «Финансах» (не нашли —
 * вопрос «Внести»). f — форма брони (vehicleId, bookFrom, bookTo, clientName, clientPhone, total, деньги, допы)
 * и f.wsImport — что прочитано со скриншота и что уточнить. Цена со скриншота уже согласована: причину
 * скидки не спрашиваем, но ниже прайса — в «Вне прайса» с причиной «Из Автопроката». { opId, done, form }
 */
export async function importWsBooking(f, staff) {
  const vehicle = needVehicle(f.vehicleId);
  const from = /^\d{4}-\d{2}-\d{2}$/.test(String(f.bookFrom || '')) ? f.bookFrom : null;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(String(f.bookTo || '')) ? f.bookTo : null;
  if (!from || !to) throw new HttpError(400, 'booking_dates');
  if (to < from) throw new HttpError(400, 'date_order');
  if (to < todayIso()) throw new HttpError(400, 'booking_past');
  const name = text(f.clientName, 100);
  const phone = text(f.clientPhone, 40);
  if (!name) throw new HttpError(400, 'client_required');
  if (phone.replace(/\D/g, '').length < 6) throw new HttpError(400, 'phone_required');
  const form = { ...f, kind: 'booking', paid: '0', clientName: name, clientPhone: phone };
  const prepaid = Math.max(0, Math.round(Number(f.wsImport?.prepaid) || 0));
  form.prepay = { imported: true, paid: prepaid, onsite: prepaid === 0 };
  form.priceSnap = priceSnap((await getFleet()).pricing, vehicle.plate, from, to);
  const at = new Date().toISOString();
  const opId = Number(q.draftNew.run(staff.email, 'booking', 'Автопрокат', at, at).lastInsertRowid);
  let row = q.draft.get(opId);
  q.claim.run(at, opId);
  const docs = [];
  let done;
  try {
    const ex = bookingExtras(form) || {};
    const calc = bookingCalc({ form, from, to, quote: form.priceSnap, prepaid, prepaidMethod: null });
    const note = ['📥 Автопрокат', calc.rent ? `Total: ${moneyText(calc.total, 'THB')}` : '', prepaid ? `Prepaid: ${moneyText(prepaid, 'THB')}` : '',
      ex.deposit ? `Deposit: ${ex.deposit} ${ex.depositCur || 'THB'}` : ''].filter(Boolean).join(' · ');
    done = await opScope.run({ opId, docs }, async () => [await setStatus(vehicle, { kind: 'reserve', from, to, clientName: name, clientPhone: phone, note }, staff, [], [], false)]);
  } catch (err) {
    await rollbackOp({ ...row, form: JSON.stringify(form) }, docs, staff, `перенос из Автопроката не завершён: ${err.code || err.message}`)
      .catch((e) => console.error(`Operation #${opId} rollback failed:`, e.message));
    saveDraft(q.draft.get(opId), { status: 'cancelled', photos: '[]', form: JSON.stringify(form) });
    throw err;
  }
  if (!form.clientId) {
    const known = await clientByContact(phone).catch(() => null);
    if (known?.id) form.clientId = known.id;
    else {
      const added = await newClient(form, staff);
      if (added) { form.clientId = added.id; done.push(added); }
    }
  }
  // Цена ниже прайса (прайс — на те же сутки, что в Автопрокате) — в список «Вне прайса» владельцу и админу
  try {
    const days = Number(f.wsImport?.days) || 0;
    const portalDays = form.priceSnap?.days || 0;
    const list = form.priceSnap?.total || 0;
    const base = list && days && portalDays ? Math.round(list / portalDays * days) : list;
    const total = int(form.total) || 0;
    if (base && total && total < base * 0.98) {
      const d = recordBookingDiscount({ opId, plate: vehicle.plate, model: vehicle.clientModel || vehicleName(vehicle), client: name, base, final: total,
        reason: 'Из Автопроката', comment: f.wsImport?.tariff ? `тариф ${f.wsImport.tariff}` : null, review: 'open' }, staff);
      if (d) done.push({ type: 'discount', id: d.id, percent: d.percent, status: d.status });
    }
  } catch (err) { console.error(`Booking #${opId} (Avtoprokat): discount not recorded:`, err.code || err.message); }
  q.markDone.run(new Date().toISOString(), staff.name || staff.email, opId);
  row = q.draft.get(opId);
  saveDraft(row, { status: 'done', form: JSON.stringify(form), result: JSON.stringify(done), photos: '[]' });
  console.log(`Operation «booking» #${opId} (from Avtoprokat) by ${staff.email}: #${vehicle.plate} ${from}–${to}`);
  return { opId, done, form };
}

/**
 * Операция упала на середине: отменить всё, что она успела записать, — как «Отменить»
 * во вкладке «Операции»: деньги и расходы помечаются отменёнными, статусы снимаются,
 * созданные документы удаляются. Если в группу уже ушёл отчёт — туда же «Cancelled».
 */
async function rollbackOp(row, docs, staff, reason) {
  const kind = parse(row.form, {})?.kind || '';
  const at = new Date().toISOString();
  let posted = false;
  let undone = 0;
  for (const m of movesOfOp(row.id)) if (!m.deleted_at && cancelMove(m.id, staff, reason)) undone += 1;
  try { undone += dropServiceOfOp(row.id, staff); } catch (err) { console.error(`Operation #${row.id} rollback: service records:`, err.code || err.message); }
  for (const x of q.expOfOp.all(row.id)) {
    undone += q.expDrop.run(at, staff.name || staff.email, reason, x.id).changes;
    posted = true;
  }
  for (const e of eventsOfOp(row.id).filter((x) => !x.undone_at)) {
    try {
      undoEvent(e.id, staff);
      undone += 1;
      posted ||= e.wa_status === 'sent';
    } catch (err) {
      console.error(`Operation #${row.id} rollback: status #${e.id} not undone:`, err.code || err.message);
    }
    // Ремонт — как было до операции
    const v = vehicleByPlate(e.plate);
    if (v && e.kind === 'service') setRepair(v.id, 'ok', staff.email);
    if (v && kind === 'service' && e.kind === 'free') setRepair(v.id, 'in_repair', staff.email);
  }
  for (const id of docs) {
    try {
      deleteDocument(id, staff);
      undone += 1;
    } catch (err) {
      console.error(`Operation #${row.id} rollback: document #${id} not removed:`, err.code || err.message);
    }
  }
  invalidateFleet();
  invalidateStatuses();
  if (posted) {
    // Деньги — туда же, куда ушёл отчёт: в группу бухгалтера; остальное — в рабочую
    const post = MONEY_KINDS.has(kind) ? postMoneyEvent : postFleetEvent;
    await post(['Cancelled', `Operation «${kind}» not completed — nothing is recorded`, `[portal #op${row.id} · ${staff.name || staff.email}]`].join('\n'))
      .catch((err) => console.error(`Operation #${row.id} rollback: group not told:`, err.message));
  }
  if (undone) console.log(`Operation #${row.id} («${kind}») rolled back: ${undone} record(s) — ${reason}`);
}

const DUP_WINDOW_MS = 24 * 3600000;

/**
 * Чем операция отличается от другой такой же: техника, сумма, даты. Две с одинаковым
 * «отпечатком» за сутки — скорее всего, одно и то же внесли дважды. null — не сравниваем.
 */
export function opFingerprint(kind, f = {}) {
  const n = (x) => Math.round((num(x) || 0) * 100) / 100;
  const e = f.expense || {};
  const vehicle = f.vehicleId || e.vehicleId || f.income?.vehicleId || '';
  const fp = {
    expense: () => [e.category || 'other', n(e.amount), e.currency || 'THB', STAFF_PAY.has(e.category) ? `staff ${e.staffId || ''}` : vehicle],
    payout: () => [e.category || 'salary', n(e.amount), e.currency || 'THB', STAFF_PAY.has(e.category || 'salary') ? `staff ${e.staffId || ''}` : String(f.payee || e.vendor || '').trim().toLowerCase()],
    deposit_refund: () => [vehicle, n(f.refundAmount)],
    income: () => [vehicle, n(f.income?.amount), f.income?.currency || 'THB'],
    booking: () => [vehicle, f.bookFrom || '', f.bookTo || ''],
    extend: () => [f.contractId || vehicle, f.newTo || ''],
    return: () => [vehicle],
    swap: () => [f.contractId || vehicle, f.newVehicleId || ''],
    service: () => [vehicle, f.action || '', n(e.amount)]
  }[kind];
  if (!fp) return null;
  const parts = fp();
  // Деньги без суммы и техники не сравниваем — слишком мало, чтобы назвать дублем
  if (MONEY_KINDS.has(kind) && !parts.some((x) => typeof x === 'number' && x > 0)) return null;
  return JSON.stringify(parts);
}

/** Такая же операция за последние сутки (не отменена): { id, no, at, by } или null */
function similarOp(kind, form, selfId, now = Date.now()) {
  const mine = opFingerprint(kind, form);
  if (!mine) return null;
  for (const r of q.doneSince.all(new Date(now - DUP_WINDOW_MS).toISOString())) {
    if (r.id === selfId) continue;
    const f = parse(r.form, {}) || {};
    if (f.kind === kind && opFingerprint(kind, f) === mine) return { id: `op${r.id}`, no: r.id, at: r.done_at, by: r.staff_name || r.staff_email };
  }
  return null;
}

/** Что не так с операцией, хотя провести её можно: [{ code: 'extend_booked' | 'refund_over', … }] (opWarnings.js) */
async function opWarnings(kind, f, staff) {
  if (!['extend', 'return', 'deposit_refund'].includes(kind)) return [];
  // Договор и техника — те же, что возьмёт applyOp (у возврата залога они внутри income)
  const inc = kind === 'deposit_refund' ? f.income || {} : {};
  const contractId = Number(inc.contractId || f.contractId) || 0;
  const contract = contractId ? contractById(contractId) : null;
  const vehicle = getVehicle(Number(inc.vehicleId || f.vehicleId || contract?.data.vehicleId) || 0);
  if (kind === 'extend') {
    const newTo = /^\d{4}-\d{2}-\d{2}$/.test(String(f.newTo || '')) ? f.newTo : null;
    if (!vehicle || !newTo) return [];
    const { car, renter } = await carNow(vehicle.id);
    const clash = car ? extendClash(car, contract ? contract.data.renter : renter, newTo) : null;
    // Агенту вне офиса чужого клиента не называем
    return clash ? [{ code: 'extend_booked', ...clash, ...(isExternal(staff) ? { client: null } : {}) }] : [];
  }
  const over = refundOver(depositTaken({ contract, plate: vehicle?.plate }), f.refundAmount, refundCurrency(f, contract));
  return over ? [{ code: 'refund_over', ...over }] : [];
}

/** POST /api/staff/op/draft/apply { id, form, force? } — подтвердить (409 duplicate / warning — сначала спросить): выполнить, черновик закрыть, фото удалить */
export async function opDraftApply(staff, req, res) {
  const body = await readJson(req, 256 * 1024);
  const row = myDraft(staff, body.id, false);
  // Тот же запрос ещё раз (двойное нажатие, повтор после обрыва связи) — тот же ответ, без второй операции
  if (row.status === 'done' && row.done_at && Date.now() - Date.parse(row.done_at) < REPLAY_MS) {
    const form = parse(row.form, {});
    return sendJson(res, 200, { ok: true, kind: form.kind, done: parse(row.result, []), draft: draftView(row), repeated: true });
  }
  if (row.status === 'applying') throw new HttpError(409, 'op_in_progress');
  if (row.status !== 'open') throw new HttpError(409, 'draft_closed');
  const form = body.form || parse(row.form, null);
  const kind = OP_KINDS.includes(form?.kind) ? form.kind : null;
  if (!kind || kind === 'issue') throw new HttpError(400, 'bad_kind');
  if (!mayKind(staff, kind)) throw new HttpError(403, 'read_only');
  const proposal = parse(row.proposal, {});
  const kinds = [];
  for (const p of proposal.photos || []) kinds[p.index] = p.kind;
  // Фото документов, найденные при «клиент с фото», — тоже не в архив техники
  for (const [i, k] of Object.entries(form.photoKinds || {})) if (DOC_KINDS.has(k) || !kinds[Number(i)]) kinds[Number(i)] = k;
  // Техника и клиент из шага «С кем» — они же у расхода и прихода
  // (уже указанные в форме техника и договор — например, из «Помощника» — не затираем)
  if (['expense', 'service'].includes(kind)) form.expense = { ...(form.expense || {}), vehicleId: form.vehicleId || form.expense?.vehicleId || null };
  // «Что произошло» с первого шага — в пояснение расхода. Текст приходит и вместе с сохранением: его могли дописать в последнюю секунду
  const said = body.note === undefined ? row.note : text(body.note, 1000);
  if (['expense', 'payout'].includes(kind) || (kind === 'service' && num(form.expense?.amount) > 0)) {
    form.expense = { ...(form.expense || {}), note: joinNote(form.expense?.note || (kind === 'service' ? form.note : ''), said) };
  }
  if (kind === 'income') {
    const inc = form.income || {};
    form.income = { ...inc, vehicleId: form.vehicleId || inc.vehicleId || null, contractId: form.contractId || inc.contractId || null };
    if (!form.income.payer && form.clientName) form.income.payer = form.clientName;
  }
  // …а у прихода и возврата залога — отдельно от «За что»: по словам пояснения правила решают, выручка это или предоплата
  if (['income', 'deposit_refund'].includes(kind)) {
    form.said = said;
  }
  // Похожая операция уже проведена за сутки (та же техника и сумма), продление на чужую бронь, лишний залог —
  // сначала спросить; с force: true проводим
  if (!body.force) {
    const twin = similarOp(kind, form, row.id);
    const warnings = await opWarnings(kind, form, staff).catch((err) => { console.error(`Operation warnings «${kind}» failed:`, err.message); return []; });
    if (twin || warnings.length) return sendJson(res, 409, { error: twin ? 'duplicate' : 'warning', ...(twin ? { duplicate: twin } : {}), warnings });
  }
  if (!q.claim.run(new Date().toISOString(), row.id).changes) throw new HttpError(409, 'op_in_progress');
  // Возврат: фото техники, уже бывшее при выдаче, не проводим (снять новое)
  if (kind === 'return') {
    const photos = parse(row.photos, []);
    const flags = draftPhotoFlags({ ...row, hint: 'return', form: JSON.stringify(form) }, photos);
    const bad = flags.findIndex((x, i) => x?.same && !DOC_KINDS.has(kinds[i]) && kinds[i] !== 'receipt' && i !== form.receipt);
    if (bad >= 0) throw Object.assign(new HttpError(409, 'photo_from_issue'), { detail: `#${bad + 1} · ${sameDetail(flags[bad].same)}` });
  }
  const docs = [];
  let done;
  try {
    done = await opScope.run({ opId: row.id, docs }, () => applyOp(kind, form, draftBuffers(row), kinds, staff, parse(row.photos, [])));
  } catch (err) {
    // Ничего не должно остаться наполовину: записанное — отменить, черновик — снова открыть
    await rollbackOp({ ...row, form: JSON.stringify(form) }, docs, staff, `операция не завершена: ${err.code || err.message}`)
      .catch((e) => console.error(`Operation #${row.id} rollback failed:`, e.message));
    q.release.run(new Date().toISOString(), row.id);
    throw err;
  }
  // Бронь на нового клиента (не из базы) — клиент в базу
  if (kind === 'booking' && !form.clientId) {
    const added = await newClient(form, staff);
    if (added) done.push(added);
  }
  if (kind === 'booking' && isExternal(staff)) agentBookingAfter(row.id, form, staff, done);
  if (kind === 'booking' && form.prepay?.under) prepayAfter(row.id, form, staff, done);
  q.markDone.run(new Date().toISOString(), staff.name || staff.email, row.id);
  removeDraftFiles(row.id);
  const saved = saveDraft(row, { status: 'done', form: JSON.stringify(form), result: JSON.stringify(done), photos: '[]', ...(said !== row.note ? { note: said } : {}) });
  console.log(`Operation «${kind}» #${row.id} by ${staff.email}: ${done.map((d) => d.type).join(', ')}`);
  sendJson(res, 200, { ok: true, kind, done, draft: draftView(saved) });
}

/**
 * POST /api/staff/op/draft/attach { id, contractId, photos: [{ index, caption }] } — выдача: договор
 * создан из черновика; фото техники — в «Фото при выдаче», черновик закрыт, остальные фото удалены
 */
export async function opDraftAttach(staff, req, res) {
  const body = await readJson(req);
  const row = myDraft(staff, body.id);
  if (!can(staff, 'docs.edit')) throw new HttpError(403, 'read_only');
  const contract = contractById(body.contractId);
  if (!contract) throw new HttpError(400, 'unknown_contract');
  const buffers = draftBuffers(row);
  const meta = parse(row.photos, []);
  const captions = new Set(Object.values(VEHICLE_CAPTION));
  const list = (Array.isArray(body.photos) ? body.photos : []).filter((p) => captions.has(p?.caption) && buffers[p.index])
    .map((p) => ({ buffer: buffers[p.index], caption: p.caption, ph: meta[p.index]?.ph, shot: meta[p.index]?.shot }));
  let added = 0;
  if (list.length) {
    const docId = docCall(() => saveDocument({ kind: 'photos', contractId: contract.id, lang: contract.lang, data: {} }, staff));
    added = addDocPhotos(docId, list, staff);
  }
  // Остальные фото (паспорт, права…) — только в отчёт о выдаче в группе, потом удаляются
  const used = new Set(list.map((p) => p.buffer));
  savePendingPhotos(contract.id, buffers.filter((b) => b && !used.has(b)));
  removeDraftFiles(row.id);
  saveDraft(row, { status: 'done', result: JSON.stringify([{ type: 'doc', kind: 'contract', id: contract.id, number: contract.number, photos: added }]), photos: '[]' });
  sendJson(res, 200, { ok: true, photos: added });
}

/* ------------------------------------------------- Расходы из портала */

const expenseView = (r) => ({
  id: r.id, date: r.date, amount: r.amount, currency: r.currency, thb: r.thb, category: r.category, label: changeOfExpense(r) ? CHANGE_LABEL : CATEGORY_RU[r.category] || r.category,
  plate: r.plate, method: r.method, vendor: r.vendor, note: r.note, receipt: Boolean(r.receipt), by: r.by_name || r.by_email, byEmail: r.by_email, at: r.created_at,
  ownerMoney: Boolean(r.owner_money)
});

/**
 * Расходы из портала за [fromMs, toMs) — для «Финансов» (по дате чека, полдень по Бангкоку).
 * Сдача клиенту — статья 'change': в прибыль и в расходы машины не входит (changeGiven.js)
 */
export function portalExpensesBetween(fromMs, toMs) {
  const day = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
  return q.between.all(day(fromMs), day(toMs - 1)).map((r) => ({ r, change: changeOfExpense(r) })).map(({ r, change }) => ({
    id: r.id, note: [r.vendor, r.note].filter(Boolean).join(' — '),
    at: Date.parse(`${r.date}T05:00:00Z`), thb: r.thb, category: change ? 'change' : r.category, ...(change ? { change } : {}), plate: r.plate, method: r.method, by: r.by_name || r.by_email, email: r.by_email || null,
    ownerMoney: Boolean(r.owner_money), account: r.account || null, text: [change ? CHANGE_LABEL : CATEGORY_RU[r.category], r.vendor, r.note].filter(Boolean).join(' — ')
  })).filter((e) => e.at >= fromMs && e.at < toMs);
}

export async function expensesList(staff, req, res, url) {
  if (!can(staff, 'finance.view') && !can(staff, 'fleet.edit') && !mayKind(staff, 'expense')) throw new HttpError(403, 'no_section_access');
  const from = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('from') || '') ? url.searchParams.get('from') : '0000-01-01';
  const to = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('to') || '') ? url.searchParams.get('to') : '9999-12-31';
  // Без доступа к «Финансам» — только свои
  const rows = q.between.all(from, to).filter((r) => can(staff, 'finance.view') || r.by_email === staff.email);
  sendJson(res, 200, { items: rows.slice(0, 300).map(expenseView), canDelete: isOwnerOrAdmin(staff) });
}

export async function expensePhoto(staff, req, res, url) {
  const r = q.byId.get(Number(url.searchParams.get('id')) || 0);
  if (!r || !r.receipt || r.deleted_at) throw new HttpError(404, 'not_found');
  if (!can(staff, 'finance.view') && r.by_email !== staff.email) throw new HttpError(403, 'no_section_access');
  res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600' });
  fs.createReadStream(path.join(EXPENSES_DIR, r.receipt)).on('error', () => res.end()).pipe(res);
}

/** Дополнить расход ответом сотрудника: только пустое — то, что человек уже внёс в портале, не трогаем */
export function completeExpense(id, { category = null, vehicleId = null, noCar = null, staffId = null, note = null }) {
  const e = q.byId.get(Number(id) || 0);
  if (!e || e.deleted_at) return null;
  const vehicle = !e.plate && vehicleId ? getVehicle(vehicleId) : null;
  const payee = !e.staff_id && staffId ? payeeOf(staffId) : null;
  const plate = vehicle?.plate || e.plate || null;
  q.complete.run(e.category === 'other' && EXPENSE_CATEGORIES.includes(category) ? category : e.category, plate, vehicle?.id || e.vehicle_id || null,
    plate ? null : e.no_car || noCarOf(noCar), payee?.id || e.staff_id || null, payee?.name || e.vendor || null, joinNote(e.note, note) || null, e.id);
  if (vehicle && e.receipt) {
    try { archivePhotos(vehicle, [{ buffer: fs.readFileSync(path.join(EXPENSES_DIR, e.receipt)), caption: 'receipt' }], { kind: 'expense', ref: moneyText(e.amount, e.currency), staff: { email: e.by_email, name: e.by_name } }); } catch (err) { console.error(`Expense #${e.id}: receipt not added to the vehicle:`, err.message); }
  }
  console.log(`Expense #${e.id} completed by the answer of a staff member${vehicle ? `: #${vehicle.plate}` : ''}`);
  return q.byId.get(e.id);
}

/** Удалить расход по id (удалили выплату агенту из «Маркетинга» — её расход тоже) */
export function dropExpenseById(id, staff) {
  const r = q.byId.get(Number(id) || 0);
  if (!r || r.deleted_at) return false;
  q.remove.run(new Date().toISOString(), staff?.email || null, r.id);
  console.log(`Expense #${r.id} deleted with its agent payout by ${staff?.email || 'portal'}`);
  return true;
}

/** Удалить ошибочный расход: владелец, админ или кто внёс — в тот же день */
export async function expenseDelete(staff, req, res) {
  const { id } = await readJson(req);
  const r = q.byId.get(Number(id) || 0);
  if (!r || r.deleted_at) throw new HttpError(404, 'not_found');
  const own = r.by_email === staff.email && Date.now() - Date.parse(r.created_at) < 24 * 3600000;
  if (!isOwnerOrAdmin(staff) && !own) throw new HttpError(403, 'owner_or_admin_only');
  q.remove.run(new Date().toISOString(), staff.email, r.id);
  console.log(`Expense #${r.id} deleted by ${staff.email}`);
  sendJson(res, 200, { ok: true });
}
