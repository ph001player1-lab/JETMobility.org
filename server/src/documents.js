/**
 * ============================================================================
 * Документы: договор аренды, фото при выдаче, акт возврата, квитанция,
 * дополнение к договору (шаблоны утвердил владелец — docs/templates.js)
 * ============================================================================
 * Договор — главный документ: клиент, техника, даты, выдача (пробег,
 * топливо, что передали), деньги. Остальные документы привязаны к нему.
 * Номера: договор JM-2026-0125, квитанция R-2026-0311, дополнение
 * JM-2026-0125/1; акт возврата и фото — под номером договора.
 * Сутки — все дни по календарю (rentalDays), цена — из «Прайса».
 *
 * Подпись: на экране портала (клиент расписывается пальцем на телефоне или
 * планшете сотрудника) или по ссылке, которую клиент открывает у себя
 * (jetmobility.org/sign/…; действует 3 дня). Если после подписи документ
 * поменяли, подписи снимаются — подписывать нужно заново.
 * PDF печатает Chromium (docs/pdf.js); клиенту уходит в WhatsApp с номера
 * компании (wabot) по кнопке сотрудника и сам — после подписи по ссылке.
 *
 *   GET  /api/staff/docs                     — договоры и их документы
 *   GET  /api/staff/docs/one?id=             — документ для правки
 *   GET  /api/staff/docs/prefill?vehicleId=&from=&to=&requestId= — техника, цена, клиент из заявки
 *   POST /api/staff/docs/save                { id?, kind, contractId?, lang, data }
 *   POST /api/staff/docs/delete              { id }
 *   GET  /api/staff/docs/pdf?id=             — PDF
 *   POST /api/staff/docs/sign                { id, who: renter|company, png }
 *   POST /api/staff/docs/unsign              { id, who }
 *   POST /api/staff/docs/link                { id } — ссылка клиенту на подпись
 *   POST /api/staff/docs/send                { id, phone? } — PDF клиенту в WhatsApp
 *   POST /api/staff/docs/photo?contract=&caption= (JPEG) — фото при выдаче
 *   GET  /api/staff/docs/photo?id=&i=        — фото (для портала)
 *   POST /api/staff/docs/photo/delete        { id, index }
 *   GET  /sign/<token>, /sign/<token>/pdf, POST /api/public/sign — подпись клиентом
 * ============================================================================
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as db from './db.js';
import { config } from './config.js';
import { HttpError, sendJson, readJson, readBody, clientIp, rateLimiter } from './http.js';
import { can, isExternal } from './roles.js';
import { phoneKey, samePhone } from './phoneMatch.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { isOwnClient, ownClientTails } from './agentClients.js';
import { addCashMove, movesOfEvent, cancelMove, methodFromText } from './cashMoves.js';
import { bookingForContract, markBookingIssued, unmarkBookingIssued, bookingCombo } from './opsRegistry.js';
import { getVehicle, listVehicles } from './fleetStore.js';
import { getFleet, plateKey, getPortalSnapshot } from './fleet.js';
import { quotePlate } from './pricing.js';
import { rentalDays } from './format.js';
import { renderDocument, renderDocuments, LANGS, docTitle, COMPANY } from './docs/templates.js';
import { htmlToPdf, PdfError, chromiumPath } from './docs/pdf.js';
import { wabotSendDocument, wabotSend, wabotStatus, postFleetEvent, postMoneyCopy } from './wabot.js';
import { writtenWaChat } from './botChats.js';
import { addStatusEvent, undoEvent, issuedLater, setEventWa, getEvent, StatusError, freeOnDates, actualIssueAt } from './vehicleStatus.js';
import { invalidateFleet } from './fleet.js';
import { isSold } from './sold.js';
import { archivePhotos } from './vehicleMedia.js';
import { photoMeta } from './photoCheck.js';
import { computeDiscount, syncContractDiscount, activeDiscount, dropDocDiscounts, setDecisionHandler, discountSettings, canApprove, DiscountError, OTHER as OTHER_REASON, OWN as OWN_REASON } from './discounts.js';
import { DEPOSIT_CURRENCIES } from './bookingExtras.js';
import { payees, payeeOf, courierPicks, courierOf } from './payees.js';
import { issueReport, vehicleTitle, portalMark, amountText, receivedLine } from './groupReport.js';
import { deliveryPrices, DELIVERY_HOURS } from './kb.js';
import { contractContacts } from './siteContacts.js';
import { jetmobilityDefaults } from './site/brands.js';
import { qrSvg } from './docs/qr.js';
import { canonKey } from './plateAlias.js';

const DOCS_DIR = path.join(config.dataDir, 'docs');
const KINDS = ['contract', 'photos', 'return', 'receipt', 'addendum'];
const SIGN_DAYS = 3;
// Фото при выдаче и при возврате — до 20 (в PDF — по 9 на страницу)
const MAX_PHOTOS = 20;
// Фото документов клиента для отчёта о выдаче в WhatsApp: лежат только до «Выдать технику» (не дольше 3 дней)
const PENDING_DIR = path.join(config.dataDir, 'pending-wa');
const PENDING_DAYS = 3;
const BANGKOK_MS = 7 * 3600000;

const q = {
  contracts: db.raw.prepare("SELECT * FROM documents WHERE kind = 'contract' ORDER BY id DESC LIMIT ?"),
  children: db.raw.prepare('SELECT * FROM documents WHERE contract_id = ? ORDER BY id'),
  doc: db.raw.prepare('SELECT * FROM documents WHERE id = ?'),
  byToken: db.raw.prepare('SELECT * FROM documents WHERE sign_token = ?'),
  insert: db.raw.prepare(`INSERT INTO documents (kind, number, contract_id, lang, data, created_at, created_by, created_name, updated_at, updated_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  update: db.raw.prepare('UPDATE documents SET lang = ?, data = ?, signatures = ?, updated_at = ?, updated_by = ? WHERE id = ?'),
  setSignatures: db.raw.prepare('UPDATE documents SET signatures = ? WHERE id = ?'),
  setToken: db.raw.prepare('UPDATE documents SET sign_token = ?, sign_expires = ? WHERE id = ?'),
  setSent: db.raw.prepare('UPDATE documents SET sent_at = ?, sent_to = ? WHERE id = ?'),
  setEvent: db.raw.prepare('UPDATE documents SET event_id = ? WHERE id = ?'),
  remove: db.raw.prepare('DELETE FROM documents WHERE id = ?'),
  counter: db.raw.prepare('INSERT INTO doc_counters (key, n) VALUES (?, 1) ON CONFLICT(key) DO UPDATE SET n = n + 1 RETURNING n')
};

export class DocError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const t3 = (en, ru, th) => ({ en, ru, th });

/**
 * Доп. услуги в договоре: шлем 500 / 800 ฿ (за всю аренду), шлем по своей цене, доставка, забор техники, своё.
 * Строка — { key, text, thb (цена за штуку), qty, time }; у «своё» название пишет менеджер;
 * доставка и забор — отдельными строками, у каждой своё время (цена по времени, можно поменять).
 */
export const EXTRA_KEYS = ['helmet500', 'helmet800', 'helmet', 'delivery', 'pickup', 'own'];
const TRIP_KEYS = ['delivery', 'pickup'];
export const EXTRA_PRESETS = { helmet500: 500, helmet800: 800 };
export const EXTRA_LABELS = {
  helmet500: t3('Helmet (standard)', 'Шлем (стандарт)', 'หมวกกันน็อก (มาตรฐาน)'),
  helmet800: t3('Helmet full-face (new)', 'Шлем full-face (новый)', 'หมวกกันน็อกเต็มใบ (ใหม่)'),
  helmet: t3('Helmet', 'Шлем', 'หมวกกันน็อก'),
  delivery: t3('Delivery', 'Доставка', 'ค่าส่งรถ'),
  pickup: t3('Vehicle pick-up', 'Забор техники', 'รับรถคืนจากลูกค้า')
};
// Статья «Финансов» для доп. услуги: доставка и забор — «Доставка», остальное — «Доп. услуги»
export const extraCategory = (key) => (TRIP_KEYS.includes(key) ? 'delivery' : 'extras');
const DEPOSIT_METHODS = ['cash', 'transfer'];
const parse = (text, fallback) => { try { return JSON.parse(text); } catch { return fallback; } };
const now = () => new Date().toISOString();
const bangkokNow = () => new Date(Date.now() + BANGKOK_MS).toISOString();

/* ------------------------------------------------- Что передаём и условия */

export const EQUIPMENT = {
  key_car: t3('Car key', 'Ключ', 'กุญแจรถ'),
  key_bike: t3('Motorbike key', 'Ключ', 'กุญแจรถจักรยานยนต์'),
  sealant: t3('Tyre sealant', 'Герметик для шин', 'น้ำยาปะยาง'),
  phone_holder: t3('Phone holder', 'Держатель телефона', 'ที่วางโทรศัพท์'),
  insurance: t3('Insurance document', 'Страховой полис', 'เอกสารประกันภัย'),
  helmets: t3('Helmets', 'Шлемы', 'หมวกกันน็อก'),
  tax_sticker: t3('Tax sticker', 'Налоговая наклейка', 'สติกเกอร์ภาษี'),
  mirrors: t3('Rear-view mirrors', 'Зеркала', 'กระจกมองข้าง'),
  child_seat: t3('Child seat', 'Детское кресло', 'คาร์ซีทเด็ก'),
  top_box: t3('Top box', 'Кофр', 'กล่องท้ายรถ')
};
export const EQUIPMENT_BY_TYPE = {
  car: ['key_car', 'sealant', 'phone_holder', 'insurance', 'child_seat'],
  bike: ['key_bike', 'helmets', 'phone_holder', 'insurance', 'tax_sticker', 'mirrors', 'top_box']
};
// Отмечены по умолчанию (кресло и кофр — только если дали)
const EQUIPMENT_DEFAULT_OFF = new Set(['child_seat', 'top_box']);

// Условия и штрафы — из бланков компании (позже — правка в «Настройках»)
const TERMS = {
  car: {
    penalties: [
      { ...t3('Lost key', 'Потеря ключа', 'ทำกุญแจหาย'), thb: 10000 },
      { ...t3('Damage to the key / remote', 'Повреждение ключа / пульта', 'ความเสียหายของกุญแจหรือรีโมท'), thb: 8000 },
      { ...t3('Traffic violation', 'Нарушение ПДД', 'การฝ่าฝืนกฎจราจร'), thb: 3500 },
      { ...t3('Smoking or odour in the car', 'Курение или запах в салоне', 'สูบบุหรี่หรือมีกลิ่นในรถ'), thb: 5000 },
      { ...t3('Minimum damage charge', 'Минимальная плата за повреждение', 'ค่าความเสียหายขั้นต่ำ'), thb: 3500 },
      { ...t3('Cleaning a dirty car', 'Мойка грязного автомобиля', 'ค่าทำความสะอาดรถที่สกปรก'), thb: 500 }
    ],
    rules: [
      t3('Return the car in the same condition and with the same fuel level.', 'Вернуть автомобиль в том же состоянии и с тем же уровнем топлива.', 'ต้องส่งคืนรถในสภาพเดิม และมีปริมาณน้ำมันเชื้อเพลิงเท่าเดิม'),
      t3('Alloy wheel damage: from 4,000 ฿ per wheel.', 'Повреждение литого диска — от 4 000 ฿ за колесо.', 'ล้ออัลลอยเสียหาย: เริ่มต้น 4,000 บาทต่อล้อ'),
      t3('Scratches or dents on the body: from 5,000 ฿.', 'Царапины или вмятины на кузове — от 5 000 ฿.', 'รอยขีดข่วนหรือรอยบุบบนตัวถัง: เริ่มต้น 5,000 บาท'),
      t3('Accident damage: from 20,000 ฿.', 'Повреждения в ДТП — от 20 000 ฿.', 'ความเสียหายจากอุบัติเหตุ: เริ่มต้น 20,000 บาท'),
      t3('Interior damage or stains: from 2,000 ฿.', 'Повреждения или пятна в салоне — от 2 000 ฿.', 'ความเสียหายหรือคราบเปื้อนภายในรถ: เริ่มต้น 2,000 บาท'),
      t3('A valid driving licence is required (Thai or international).', 'Нужны действующие права (тайские или международные).', 'ผู้เช่าต้องแสดงใบขับขี่ที่ยังไม่หมดอายุ (ใบขับขี่ไทยหรือใบขับขี่สากล)'),
      t3('Pets only after telling the office; the deposit is 5,000 ฿ higher.', 'Животных — только предупредив офис; залог больше на 5 000 ฿.', 'หากต้องการนำสัตว์เลี้ยงขึ้นรถ ต้องแจ้งสำนักงาน และชำระเงินมัดจำเพิ่ม 5,000 บาท')
    ]
  },
  bike: {
    penalties: [
      { ...t3('Lost key', 'Потеря ключа', 'ทำกุญแจหาย'), thb: 10000 },
      { ...t3('Motorbike damage', 'Повреждение мотоцикла', 'ความเสียหายของรถจักรยานยนต์'), thb: 5000, from: true },
      { ...t3('Traffic violation', 'Нарушение ПДД', 'การฝ่าฝืนกฎจราจร'), thb: 3500 },
      { ...t3('Accident damage', 'Повреждения в ДТП', 'ความเสียหายจากอุบัติเหตุ'), thb: 20000, from: true },
      { ...t3('Lost helmet', 'Потеря шлема', 'ทำหมวกกันน็อกหาย'), thb: 800, from: true },
      { ...t3('Lost phone holder', 'Потеря держателя телефона', 'ทำที่วางโทรศัพท์หาย'), thb: 800, from: true }
    ],
    rules: [
      t3('A valid motorbike licence (category A) is required, and a helmet must always be worn.', 'Нужны действующие права категории A, шлем обязателен.', 'ผู้เช่าต้องมีใบขับขี่รถจักรยานยนต์ที่ยังไม่หมดอายุ และต้องสวมหมวกกันน็อกทุกครั้ง'),
      t3('Theft or total loss: the renter pays the full value of the motorbike.', 'Угон, утрата или полная гибель — арендатор оплачивает полную стоимость мотоцикла.', 'ผู้เช่าต้องรับผิดชอบเต็มจำนวนกรณีรถจักรยานยนต์ถูกโจรกรรม สูญหาย หรือเสียหายสิ้นเชิง และต้องชำระมูลค่ารถเต็มจำนวน'),
      t3('The renter pays all damage, traffic fines, penalties and related costs during the rental.', 'Арендатор оплачивает все повреждения, штрафы, сборы и связанные расходы за время аренды.', 'ผู้เช่าต้องรับผิดชอบต่อความเสียหาย ค่าปรับ ค่าธรรมเนียม และค่าใช้จ่ายต่าง ๆ ที่เกิดขึ้นระหว่างระยะเวลาเช่า'),
      t3('The renter is fully liable for any accident, damage or third-party claim arising from the use of the motorbike.', 'Арендатор полностью отвечает за ДТП, ущерб и претензии третьих лиц, связанные с использованием мотоцикла.', 'ผู้เช่าต้องรับผิดชอบต่ออุบัติเหตุ ความเสียหาย หรือการเรียกร้องจากบุคคลภายนอกทั้งหมดที่เกิดจากการใช้หรือครอบครองรถในระหว่างการเช่า')
    ]
  }
};

const PHOTO_CAPTIONS = {
  front: t3('Front', 'Спереди', 'ด้านหน้า'), rear: t3('Rear', 'Сзади', 'ด้านหลัง'), left: t3('Left side', 'Слева', 'ด้านซ้าย'),
  right: t3('Right side', 'Справа', 'ด้านขวา'), dashboard: t3('Dashboard: mileage, fuel', 'Приборы: пробег, топливо', 'หน้าปัด: เลขไมล์ ระดับน้ำมัน'),
  interior: t3('Interior', 'Салон', 'ภายในรถ'), damage: t3('Existing damage', 'Имеющиеся повреждения', 'ความเสียหายที่มีอยู่'), other: t3('Photo', 'Фото', 'ภาพถ่าย')
};

// Договоры автопилота (apContract.js) узнаём по автору: до выдачи пробег, топливо и комплект в них ещё пустые
const BOT_AUTHOR = 'autopilot';
const docType = (vehicleType) => (vehicleType === 'car' ? 'car' : 'bike');

/* ------------------------------------------------------------ Проверка данных */

const str = (v, max = 120) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const int = (v, min = 0, max = 1e9) => {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Math.round(Number(String(v).replace(/[\s,]/g, '')));
  if (!Number.isFinite(n) || n < min || n > max) throw new DocError('bad_number');
  return n;
};
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const isDateTime = (v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}:00Z`));
const dt = (v) => (isDateTime(v) ? v : isDate(v) ? `${v}T12:00` : null);
const fuel = (v) => Math.max(0, Math.min(8, Math.round(Number(v) || 0)));
const items = (list, max = 20) => (Array.isArray(list) ? list : []).slice(0, max)
  .map((x) => ({ text: str(x?.text, 200), thb: int(x?.thb, 0, 1e7) })).filter((x) => x.text || x.thb);

function cleanContract(data, { relaxed = false } = {}) {
  const v = data.vehicleId ? getVehicle(data.vehicleId) : null;
  const type = docType(v?.type || data.vehicleType);
  const keys = EQUIPMENT_BY_TYPE[type];
  const given = new Map((Array.isArray(data.equipment) ? data.equipment : []).map((e) => [e?.key, e]));
  const from = dt(data.from);
  const to = dt(data.to);
  if (from && to && to.slice(0, 10) < from.slice(0, 10)) throw new DocError('date_order');
  return {
    vehicleId: v?.id || null, vehicleType: v?.type || data.vehicleType || null,
    model: str(data.model, 80) || v?.model || '', plate: str(data.plate, 40) || v?.plate || '',
    color: str(data.color, 40), vin: str(data.vin, 40),
    renter: {
      name: str(data.renter?.name, 100), passport: str(data.renter?.passport, 40), nationality: str(data.renter?.nationality, 40),
      license: str(data.renter?.license, 60), phone: str(data.renter?.phone, 40), address: str(data.renter?.address, 160)
    },
    from, to, pickupPlace: str(data.pickupPlace, 80), returnPlace: str(data.returnPlace, 80),
    mileage: int(data.mileage, 0, 5e6), fuel: fuel(data.fuel),
    equipment: keys.map((key) => {
      const e = given.get(key);
      return { key, ok: e ? Boolean(e.ok) : !EQUIPMENT_DEFAULT_OFF.has(key), ...(key === 'helmets' ? { count: Math.max(0, Math.min(4, Math.round(Number(e?.count ?? 2) || 0))) } : {}) };
    }),
    ...depositOf(data, relaxed), paid: int(data.paid, 0, 1e8),
    payMethod: str(data.payMethod, 120), requestId: int(data.requestId, 1, 1e9),
    // Кто взял деньги у клиента (сотрудник из «Доступов»); пусто — тот, кто выдаёт
    cashBy: payeeOf(data.cashBy) ? Number(data.cashBy) : null,
    // Кто вёз технику клиенту (курьер) — Диспетчер ⑥ засчитает поездку ему; пусто — тот, кто выдаёт
    courierId: courierOf(data.courierId) ? Number(data.courierId) : null,
    // Бронь из «＋ Операция»: её предоплата уже в кассе; «Оплачено» — сколько заплатили при выдаче
    bookingOpId: int(data.bookingOpId, 1, 1e9), prepaid: int(data.prepaid, 0, 1e8),
    priceFrom: priceFromOf(data.priceFrom, data.baseTotal),
    ...priceWithDiscount(data, from, to)
  };
}

/**
 * Откуда цена аренды, если не из текущего «Прайса»: бронь по прошлому прайсу (src 'booking', at — день брони)
 * или отчёт группы ('group'). base — согласованная аренда, now — сколько было бы по текущему прайсу. Только для показа.
 */
function priceFromOf(pf, baseTotal) {
  if (!pf || typeof pf !== 'object' || !['booking', 'group'].includes(pf.src)) return null;
  // Только для показа: неверное значение — просто без этой строки, договор сохраняется
  const n = (v, min, max) => { try { return int(v, min, max); } catch { return null; } };
  const base = n(pf.base, 1, 1e8);
  if (!base || base !== n(baseTotal, 0, 1e8)) return null;
  const at = isDate(String(pf.at || '').slice(0, 10)) ? String(pf.at).slice(0, 10) : null;
  return { src: pf.src, vehicleId: n(pf.vehicleId, 1, 1e9), days: n(pf.days, 1, 3660), base, at, now: n(pf.now, 0, 1e8) };
}

/** Доп. услуги из формы: известные — со своим названием, «своё» — с названием менеджера */
function cleanExtras(list) {
  return (Array.isArray(list) ? list : []).slice(0, 12).map((x) => {
    const key = EXTRA_KEYS.includes(x?.key) ? x.key : 'own';
    const text = str(x?.text, 80);
    const thb = int(x?.thb, 0, 1e6) || 0;
    const trip = TRIP_KEYS.includes(key);
    const qty = trip ? 1 : Math.max(1, Math.min(20, Math.round(Number(x?.qty) || 1)));
    const time = trip && /^([01]\d|2[0-3]):[0-5]\d$/.test(String(x?.time || '')) ? x.time : '';
    return { key, text: key === 'own' ? text : '', thb, qty, ...(time ? { time } : {}) };
    // Доставка и забор остаются и бесплатными (0 ฿): курьеру всё равно ехать
  }).filter((x) => (x.thb > 0 || TRIP_KEYS.includes(x.key)) && (x.key !== 'own' || x.text));
}
export const extrasSum = (list) => (list || []).reduce((s, x) => s + (Number(x.thb) || 0) * (Number(x.qty) || 1), 0);
/** Название доп. услуги на языке договора */
export const extraLabel = (x, lang = 'en') => (x.key === 'own' || !EXTRA_LABELS[x.key] ? x.text || '—' : `${EXTRA_LABELS[x.key][lang] || EXTRA_LABELS[x.key].en}${x.time ? ` ${x.time}` : ''}`);

/**
 * Залог: сумма, валюта (฿ $ USDT ₽ €), наличными или переводом; переводом — на чей счёт (обязательно).
 * relaxed — договор из отчёта группы: на чей счёт перевели, в отчёте обычно не пишут
 */
function depositOf(data, relaxed = false) {
  const deposit = int(data.deposit, 0, 1e7);
  if (!deposit) return { deposit, depositCur: null, depositMethod: null, depositTo: '' };
  const depositCur = DEPOSIT_CURRENCIES.includes(data.depositCur) ? data.depositCur : 'THB';
  const depositMethod = DEPOSIT_METHODS.includes(data.depositMethod) ? data.depositMethod : 'cash';
  const depositTo = depositMethod === 'transfer' ? str(data.depositTo, 80) : '';
  if (depositMethod === 'transfer' && !depositTo && !relaxed) throw new DocError('deposit_to_required');
  return { deposit, depositCur, depositMethod, depositTo };
}

/**
 * Цена договора. Полный прайс = аренда по «Прайсу» (baseTotal) + доп. услуги.
 * «Своя цена» — сколько клиент платит за всё вместе: скидка считается от полного прайса,
 * для учёта она вся — с аренды (доп. услуги идут по своей цене). Возвращает аренду (total),
 * цену за сутки, полный прайс, к оплате (payTotal = аренда + доп. услуги).
 */
export function contractPrice({ baseTotal, extras = [], priceMode, customTotal, days }) {
  const extra = extrasSum(extras);
  const base = Number(baseTotal) || 0;
  const full = base + extra;
  const custom = priceMode === 'custom' && customTotal !== null && customTotal !== undefined && String(customTotal).trim() !== '' ? Math.round(Number(customTotal)) : null;
  if (custom === null || custom === full) {
    const total = baseTotal === null || baseTotal === undefined ? null : base;
    return { priceMode: 'full', customTotal: null, fullTotal: full || null, extrasTotal: extra, total, perDay: days && total ? Math.round(total / days) : null, payTotal: total === null && !extra ? null : (total || 0) + extra };
  }
  if (!(full > 0)) throw new DocError('no_base_price');
  if (!Number.isFinite(custom) || custom < 0) throw new DocError('bad_number');
  if (custom > full) throw new DocError('above_full_price');
  if (custom < extra) throw new DocError('below_extras');
  const total = custom - extra;
  return { priceMode: 'custom', customTotal: custom, fullTotal: full, extrasTotal: extra, total, perDay: days ? Math.round(total / days) : null, payTotal: custom };
}

/**
 * Цена по прайсу (baseTotal), доп. услуги и «своя цена»: аренду, цену за сутки и скидку считает сервер.
 * Своя цена ниже полного прайса — скидка { kind: 'price', value: своя цена, base: полный прайс },
 * причина обязательна, «Другое» — с комментарием.
 */
function priceWithDiscount(data, from, to) {
  const baseTotal = int(data.baseTotal, 0, 1e8);
  const extras = cleanExtras(data.extras);
  const days = from && to ? rentalDays(from.slice(0, 10), to.slice(0, 10)) : 0;
  const price = contractPrice({ baseTotal, extras, priceMode: data.priceMode, customTotal: int(data.customTotal, 0, 1e8), days });
  if (price.priceMode !== 'custom') return { baseTotal, extras, ...price, discount: null };
  const d = data.discount || {};
  const reason = str(d.reason, 60);
  const comment = str(d.comment, 200);
  if (!reason) throw new DocError('reason_required');
  if (reason === OTHER_REASON && !comment) throw new DocError('comment_required');
  try {
    computeDiscount(price.fullTotal, 'price', price.customTotal);
  } catch (err) {
    if (err instanceof DiscountError) throw new DocError(err.code);
    throw err;
  }
  return { baseTotal, extras, ...price, discount: { kind: 'price', value: price.customTotal, reason, comment } };
}

function cleanSub(kind, data, contract) {
  if (kind === 'return') {
    return {
      at: dt(data.at), mileage: int(data.mileage, 0, 5e6), fuel: fuel(data.fuel),
      equipment: contract.equipment.map((e, i) => (Array.isArray(data.equipment) ? data.equipment[i] !== false : true)),
      damages: items(data.damages), deductions: items(data.deductions), refundMethod: str(data.refundMethod, 120),
      // Доплата клиента при возврате (заплатил отдельно, не из залога) — строки «статья — сумма (как)»
      ...(data.extras === undefined ? {} : { extras: items(data.extras) })
    };
  }
  if (kind === 'receipt') {
    const list = (Array.isArray(data.items) ? data.items : []).slice(0, 10).map((x) => ({
      type: ['rent', 'deposit', 'other'].includes(x?.type) ? x.type : 'other', text: str(x?.text, 200), thb: int(x?.thb, 0, 1e8)
    })).filter((x) => x.thb);
    if (!list.length) throw new DocError('receipt_empty');
    return { date: isDate(data.date) ? data.date : bangkokNow().slice(0, 10), items: list, method: str(data.method, 160) };
  }
  if (kind === 'addendum') {
    const ext = data.extension ? {
      newReturn: dt(data.extension.newReturn), perDay: int(data.extension.perDay, 0, 1e6),
      extraPrice: int(data.extension.extraPrice, 0, 1e8), paid: int(data.extension.paid, 0, 1e8)
    } : null;
    const v = data.swap?.vehicleId ? getVehicle(data.swap.vehicleId) : null;
    const swap = data.swap ? {
      vehicleId: v?.id || null, model: str(data.swap.model, 80) || v?.model || '', plate: str(data.swap.plate, 40) || v?.plate || '',
      oldMileage: int(data.swap.oldMileage, 0, 5e6), newMileage: int(data.swap.newMileage, 0, 5e6),
      oldFuel: fuel(data.swap.oldFuel), newFuel: fuel(data.swap.newFuel), reason: str(data.swap.reason, 200)
    } : null;
    if (!ext && !swap) throw new DocError('addendum_empty');
    return { date: isDate(data.date) ? data.date : bangkokNow().slice(0, 10), extension: ext, swap };
  }
  if (kind === 'photos') return { photos: (Array.isArray(data.photos) ? data.photos : []).slice(0, MAX_PHOTOS) };
  throw new DocError('bad_kind');
}

/* --------------------------------------------------------------- Хранение */

const rowData = (row) => parse(row.data, {});
const signaturesOf = (row) => parse(row.signatures, {});
const getDoc = (id) => q.doc.get(Number(id) || 0) || null;

/**
 * Документ — агента вне офиса? Его договор: составил он сам или клиент — его (пришёл по его ссылке
 * или заявке, он провёл по нему операцию). Документы к договору — как сам договор. Не агенту — всегда да
 */
export function isOwnDoc(staff, row, tails = null) {
  if (!isExternal(staff)) return true;
  const contract = row?.kind === 'contract' ? row : row?.contract_id ? getDoc(row.contract_id) : null;
  if (!contract) return false;
  if (contract.created_by && staff.email && contract.created_by === staff.email) return true;
  return isOwnClient(staff, rowData(contract).renter?.phone, tails || ownClientTails(staff));
}

const issuedRows = db.raw.prepare("SELECT * FROM documents WHERE kind = 'contract' AND event_id IS NOT NULL ORDER BY id DESC LIMIT 1000");

/**
 * Аренды агента вне офиса сейчас: техника → договор (выдан, акта возврата ещё нет). После замены
 * техники — новая машина из дополнения. Возврат, продление и замену агент проводит только по ним
 */
export function ownRentals(staff) {
  const out = new Map();
  const tails = ownClientTails(staff);
  for (const row of issuedRows.all()) {
    const e = getEvent(row.event_id);
    if (!e || e.undone_at || e.kind !== 'rent') continue;
    if (!isOwnDoc(staff, row, tails)) continue;
    const children = q.children.all(row.id);
    if (children.some((x) => x.kind === 'return')) continue;
    const swaps = children.filter((x) => x.kind === 'addendum').map((x) => rowData(x).swap?.vehicleId).filter(Boolean);
    const vehicleId = Number(swaps.length ? swaps[swaps.length - 1] : rowData(row).vehicleId) || 0;
    if (vehicleId && !out.has(vehicleId)) out.set(vehicleId, row.id);
  }
  return out;
}

function nextNumber(kind, contract = null) {
  const year = bangkokNow().slice(0, 4);
  if (kind === 'contract') return `JM-${year}-${String(q.counter.get(`contract:${year}`).n).padStart(4, '0')}`;
  if (kind === 'receipt') return `R-${year}-${String(q.counter.get(`receipt:${year}`).n).padStart(4, '0')}`;
  if (kind === 'addendum') return `${contract.number}/${q.counter.get(`addendum:${contract.id}`).n}`;
  return contract.number;
}

const by = (staff) => staff?.name || staff?.email || null;
// Номер сотрудника в «Доступах»: у вошедшего в портал — staffId, у строки из «Доступов» — id
export const myStaffId = (staff) => Number(staff?.staffId ?? staff?.id) || null;

export function saveDocument(body, staff) {
  const kind = KINDS.includes(body.kind) ? body.kind : null;
  if (!kind) throw new DocError('bad_kind');
  const lang = LANGS.includes(body.lang) ? body.lang : 'en';
  const at = now();
  const existing = body.id ? getDoc(body.id) : null;
  if (body.id && (!existing || existing.kind !== kind)) throw new DocError('unknown_document');
  let contract = null;
  if (kind !== 'contract') {
    contract = getDoc(existing?.contract_id || body.contractId);
    if (!contract || contract.kind !== 'contract') throw new DocError('unknown_contract');
  }
  // Агент вне офиса правит только свои договоры (и документы к ним)
  if (existing && !isOwnDoc(staff, existing)) throw new DocError('not_own');
  if (contract && !isOwnDoc(staff, contract)) throw new DocError('not_own');
  // Договор из отчёта группы: сотрудник дописывает, чего не было в отчёте — отметка «из группы» остаётся
  const fromGroup = kind === 'contract' && existing && rowData(existing).source === 'group' ? rowData(existing) : null;
  const data = kind === 'contract' ? cleanContract(body.data || {}, { relaxed: Boolean(fromGroup) }) : cleanSub(kind, body.data || {}, rowData(contract));
  if (fromGroup) {
    data.source = 'group';
    data.group = { ...(fromGroup.group || {}), manual: true };
  }
  // Агент сам берёт деньги и сам везёт технику: «Кто взял деньги» — он, «Кто вёз» — он
  if (kind === 'contract' && isExternal(staff)) {
    data.cashBy = null;
    data.courierId = courierOf(myStaffId(staff)) ? myStaffId(staff) : null;
  }
  if (kind === 'contract') {
    // Предоплату берём из брони, а не из формы; бронь уже выдана по этому договору — оставляем как было
    const before = existing ? rowData(existing) : {};
    if (data.bookingOpId && data.bookingOpId === before.bookingOpId) data.prepaid = before.prepaid || 0;
    else if (data.bookingOpId) {
      const b = bookingForContract(data.bookingOpId);
      if (!b) throw new DocError('booking_not_active');
      // Агент выдаёт только свою бронь (или бронь своего клиента)
      if (isExternal(staff) && b.byEmail !== staff.email && !isOwnClient(staff, b.clientPhone)) throw new DocError('not_own');
      data.prepaid = b.prepaid || 0;
    } else data.prepaid = fromGroup ? fromGroup.prepaid ?? null : null;
  }
  if ((kind === 'photos' || kind === 'return') && existing) data.photos = rowData(existing).photos || [];
  // Правка акта в «Документах» доплату не показывает — она остаётся как была
  if (kind === 'return' && existing && !body.data?.extras && rowData(existing).extras) data.extras = rowData(existing).extras;
  const json = JSON.stringify(data);
  dropContractCache();
  if (existing) {
    // Поменяли подписанный документ — подписи больше не действуют
    const changed = existing.data !== json || existing.lang !== lang;
    const signatures = changed ? {} : signaturesOf(existing);
    if (changed && Object.keys(signaturesOf(existing)).length) removeSignatureFiles(existing.id);
    q.update.run(lang, json, JSON.stringify(signatures), at, by(staff), existing.id);
    if (kind === 'contract') syncDiscount(existing.id, data, staff);
    return existing.id;
  }
  // Фото при выдаче — одно на договор
  if (kind === 'photos') {
    const found = q.children.all(contract.id).find((r) => r.kind === 'photos');
    if (found) return found.id;
  }
  const number = nextNumber(kind, contract);
  const id = Number(q.insert.run(kind, number, contract?.id || null, lang, json, at, staff?.email || null, by(staff), at, by(staff)).lastInsertRowid);
  if (kind === 'contract') syncDiscount(id, data, staff);
  return id;
}

function syncDiscount(id, data, staff) {
  const doc = getDoc(id);
  syncContractDiscount(doc, data, data.discount ? { ...data.discount, base: data.fullTotal ?? data.baseTotal } : null, staff);
}

// Скидка ничего не держит (решение владельца 11.12): договор подписывают, отправляют и выдают сразу.
// Скидку агента отклонили — в договоре снова цена по прайсу (подписи снимаются: цена другая)
setDecisionHandler((d) => {
  if (d.status !== 'rejected') return;
  const doc = getDoc(d.docId);
  if (!doc) return;
  const data = rowData(doc);
  const days = data.from && data.to ? rentalDays(data.from.slice(0, 10), data.to.slice(0, 10)) : 0;
  // Своя цена снята: клиент платит полный прайс (аренда по прайсу + доп. услуги)
  const extra = extrasSum(data.extras);
  const total = data.baseTotal ?? data.total;
  const next = { ...data, discount: null, priceMode: 'full', customTotal: null, total, perDay: days && data.baseTotal ? Math.round(data.baseTotal / days) : data.perDay,
    payTotal: total === null || total === undefined ? (extra || null) : total + extra, discountRejected: { by: d.decidedBy, at: d.decidedAt } };
  removeSignatureFiles(doc.id);
  q.update.run(doc.lang, JSON.stringify(next), '{}', now(), d.decidedBy, doc.id);
  dropContractCache();
});

function removeSignatureFiles(id) {
  for (const who of ['renter', 'company']) fs.rmSync(path.join(DOCS_DIR, String(id), `sign-${who}.png`), { force: true });
}

export function deleteDocument(id, staff) {
  const doc = getDoc(id);
  if (!doc) throw new DocError('unknown_document');
  if (!isOwnDoc(staff, doc)) throw new DocError('not_own');
  // Подписанный документ удаляет только админ
  if (Object.keys(signaturesOf(doc)).length && !can(staff, 'access.admin')) throw new DocError('signed_admin_only');
  const children = doc.kind === 'contract' ? q.children.all(doc.id) : [];
  if (children.some((c) => Object.keys(signaturesOf(c)).length) && !can(staff, 'access.admin')) throw new DocError('signed_admin_only');
  dropContractCache();
  for (const d of [...children, doc]) {
    fs.rmSync(path.join(DOCS_DIR, String(d.id)), { recursive: true, force: true });
    if (d.kind === 'contract') dropDocDiscounts(d.id);
    q.remove.run(d.id);
  }
}

/* ------------------------------------------------------ Данные для шаблона */

const fmtDate = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '');
const fmtDT = (v) => (v ? `${fmtDate(v.slice(0, 10))} ${v.slice(11, 16)}` : '');

function equipmentItems(type, list, later = false) {
  return list.map((e) => {
    const base = EQUIPMENT[e.key] || { en: e.key, ru: e.key, th: '' };
    if (later) return { ...base, ok: false };
    const label = e.key === 'helmets' ? t3(`${base.en}: ${e.count ?? 0}`, `${base.ru}: ${e.count ?? 0}`, `${base.th} ${e.count ?? 0} ใบ`) : base;
    return { ...label, ok: Boolean(e.ok) };
  });
}

function lateText(plan, actual, lang) {
  if (!plan || !actual) return '';
  const min = Math.round((Date.parse(`${actual}:00Z`) - Date.parse(`${plan}:00Z`)) / 60000);
  if (min <= 15) return '';
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  const u = lang === 'ru' ? ['дн', 'ч', 'мин'] : ['d', 'h', 'min'];
  return [d ? `${d} ${u[0]}` : '', h ? `${h} ${u[1]}` : '', m ? `${m} ${u[2]}` : ''].filter(Boolean).join(' ');
}

function signaturesForRender(doc) {
  const out = {};
  for (const [who, s] of Object.entries(signaturesOf(doc))) {
    try {
      const png = fs.readFileSync(path.join(DOCS_DIR, String(doc.id), `sign-${who}.png`));
      out[who] = { png: `data:image/png;base64,${png.toString('base64')}`, at: fmtDT(s.at) };
    } catch { /* файла нет — подписи нет */ }
  }
  return out;
}

function photoSrc(docId, file) {
  try {
    return `data:image/jpeg;base64,${fs.readFileSync(path.join(DOCS_DIR, String(docId), file)).toString('base64')}`;
  } catch {
    return null;
  }
}

/** Документ → данные для шаблона (договор + свои поля документа) */
// QR на памятке: WhatsApp компании с готовым текстом «мой договор …» — клиент отправляет сам
const QR_TEXT = { en: 'Hello! My rental contract {no}', ru: 'Здравствуйте! Мой договор аренды {no}' };

/** Контакты для PDF (настройки «В договоре»); contractNo — в договоре ещё QR-код */
export function docContacts(contractNo, lang) {
  const c = contractContacts(jetmobilityDefaults());
  const out = { whatsapp: c.whatsapp, phone: c.phone, site: c.site, emergency: c.emergency };
  if (contractNo && c.whatsappDigits) {
    const text = (QR_TEXT[lang] || QR_TEXT.en).replace('{no}', contractNo);
    out.qr = qrSvg(`https://wa.me/${c.whatsappDigits}?text=${encodeURIComponent(text)}`);
  }
  return out;
}

function renderData(doc) {
  const contractRow = doc.kind === 'contract' ? doc : getDoc(doc.contract_id);
  const c = rowData(contractRow);
  const own = rowData(doc);
  const type = docType(c.vehicleType);
  const lang = doc.lang;
  const days = c.from && c.to ? rentalDays(c.from.slice(0, 10), c.to.slice(0, 10)) : '';
  // Договор отправлен клиенту заранее: пробег, топливо и комплект впишут при выдаче
  const later = contractRow.created_by === BOT_AUTHOR && !contractRow.event_id && c.mileage === null && !c.fuel;
  const d = {
    ...(doc.sample ? { sample: true } : {}),
    no: doc.number, contractNo: contractRow.number, date: fmtDate(own.date || contractRow.created_at.slice(0, 10)),
    staff: doc.created_name || '', lang,
    renter: c.renter || {},
    vehicle: { type, model: c.model, plate: c.plate, color: c.color, vin: c.vin },
    handover: { mileage: c.mileage, fuel: later ? null : c.fuel, later, equipment: equipmentItems(type, c.equipment || [], later) },
    penalties: TERMS[type].penalties, rules: TERMS[type].rules,
    period: { from: fmtDT(c.from), to: fmtDT(c.to), pickupPlace: c.pickupPlace, returnPlace: c.returnPlace },
    money: {
      days, perDay: c.perDay, rent: c.total, total: c.payTotal ?? c.total, deposit: c.deposit, depositCur: c.depositCur || 'THB',
      depositMethod: c.depositMethod || null, paid: c.paid, prepaid: c.prepaid || 0,
      extras: (c.extras || []).map((x) => ({ text: extraLabel(x, lang), qty: x.qty, thb: x.thb * x.qty })), baseRent: c.baseTotal
    },
    signatures: signaturesForRender(doc)
  };
  // Скидка: цена по прайсу и строка «Скидка» (причину клиенту не показываем)
  const disc = c.discount ? activeDiscount(contractRow.id) : null;
  if (disc && disc.status !== 'rejected') {
    d.money.base = c.fullTotal ?? c.baseTotal;
    d.money.discount = { percent: disc.percent, off: disc.off };
  }
  d.contacts = docContacts(doc.kind === 'contract' ? d.no : null, lang);
  if (doc.kind === 'contract') d.date = fmtDate(bangkokOf(contractRow.created_at));
  if (doc.kind === 'photos') {
    d.date = fmtDate(bangkokOf(contractRow.created_at));
    d.photos = (own.photos || []).map((p) => ({ src: photoSrc(doc.id, p.file), caption: (PHOTO_CAPTIONS[p.caption] || PHOTO_CAPTIONS.other)[lang], at: fmtDT(p.at) }));
  }
  if (doc.kind === 'return') {
    d.return = { ...own, at: fmtDT(own.at), date: fmtDate(own.at?.slice(0, 10) || ''), late: lateText(c.to, own.at, lang), refundMethod: own.refundMethod };
  }
  if (doc.kind === 'receipt') {
    d.date = fmtDate(own.date);
    d.receipt = {
      method: own.method,
      items: own.items.map((x) => {
        if (x.type === 'rent') {
          const per = c.perDay ? ` × ${new Intl.NumberFormat('en-US').format(c.perDay)} ฿` : '';
          return { ...t3(`Rent: ${days} days${per}`, `Аренда: ${days} сут.${per}`, `ค่าเช่า: ${days} วัน${per.replace('฿', 'บาท')}`), thb: x.thb };
        }
        if (x.type === 'deposit') return { ...t3('Deposit (refundable)', 'Залог (возвращается)', 'เงินมัดจำ (คืนได้)'), thb: x.thb, deposit: true };
        return { text: x.text || '—', thb: x.thb };
      })
    };
  }
  if (doc.kind === 'addendum') {
    d.date = fmtDate(own.date);
    const ext = own.extension;
    d.addendum = {
      extension: ext ? {
        newReturn: fmtDT(ext.newReturn), perDay: ext.perDay, extraPrice: ext.extraPrice, paid: ext.paid,
        extraDays: ext.newReturn && c.to ? Math.max(0, rentalDays(c.to.slice(0, 10), ext.newReturn.slice(0, 10)) - 1) : ''
      } : null,
      swap: own.swap
    };
  }
  return d;
}

const bangkokOf = (iso) => new Date(Date.parse(iso) + BANGKOK_MS).toISOString().slice(0, 10);

export const documentPdf = (doc, waits) => printed(() => renderDocument(doc.kind, renderData(doc), doc.lang), waits);
/** Несколько документов одним файлом — на принтер (договоры на день) */
export const documentsPdf = (docs) => printed(() => renderDocuments(docs.map((doc) => ({ kind: doc.kind, d: renderData(doc), lang: doc.lang }))));
async function printed(html, waits) {
  if (!chromiumPath()) throw new DocError('pdf_unavailable');
  try {
    return await htmlToPdf(html(), waits);
  } catch (err) {
    if (err instanceof PdfError) throw new DocError(err.code);
    throw err;
  }
}

/** Проба автопилота: договор с пометкой «ОБРАЗЕЦ», в базу не пишется */
export function sampleContractPdf({ lang, data }, waits) {
  const at = now();
  return documentPdf({ id: 0, kind: 'contract', number: 'TEST', contract_id: null, lang, data: JSON.stringify({ ...cleanContract(data), prepaid: int(data.prepaid, 0, 1e8) }), signatures: '{}', created_at: at, created_by: BOT_AUTHOR, created_name: 'Autopilot', sample: true }, waits);
}

export const fileName = (doc) => {
  const c = doc.kind === 'contract' ? doc : getDoc(doc.contract_id);
  const name = { contract: 'Contract', photos: 'Photos', return: 'Return', receipt: 'Receipt', addendum: 'Addendum' }[doc.kind];
  return `JetMobility_${name}_${(doc.kind === 'receipt' ? doc.number : c.number).replace(/[^\w-]+/g, '-')}.pdf`;
};

/* ----------------------------------------------------------------- Подписи */

const MAX_SIGN_BYTES = 400 * 1024;

function saveSignature(doc, who, png, via) {
  if (!['renter', 'company'].includes(who)) throw new DocError('bad_signer');
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(png || ''));
  const buffer = m ? Buffer.from(m[1], 'base64') : null;
  // PNG: подпись 0x89 'PNG'
  if (!buffer || buffer.length < 200 || buffer.length > MAX_SIGN_BYTES || buffer.readUInt32BE(0) !== 0x89504e47) throw new DocError('bad_signature');
  const dir = path.join(DOCS_DIR, String(doc.id));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `sign-${who}.png`), buffer);
  const sigs = signaturesOf(doc);
  sigs[who] = { at: bangkokNow().slice(0, 16), via };
  q.setSignatures.run(JSON.stringify(sigs), doc.id);
}

const signBase = () => (process.env.SIGN_BASE_URL || `https://${config.site.jetmobilityHosts.find((h) => !h.startsWith('www.') && h.includes('.')) || 'jetmobility.org'}`).replace(/\/+$/, '');

/* ------------------------------------------- Договор к аренде (для «Парка», CRM) */

const allContracts = db.raw.prepare("SELECT id, number, data, created_at FROM documents WHERE kind = 'contract' ORDER BY id DESC");
// Договор со старым номером (табличку сменили) — договор той же машины
const keyOfPlate = (plate) => canonKey(plate);
// Договоры с разобранными данными — на несколько секунд (в «Парке» их ищут для каждой машины)
let contractCache = null;
const contractRows = () => {
  if (!contractCache || Date.now() - contractCache.at > 5000) contractCache = { at: Date.now(), rows: allContracts.all().map((row) => ({ row, d: rowData(row) })) };
  return contractCache.rows;
};
const dropContractCache = () => { contractCache = null; };

/**
 * Договор, который относится к аренде или брони техники: ссылка из события
 * (docId) или договор этой техники, чьи даты пересекаются с from–to (последний).
 */
export function contractFor(plate, from, to, docId = null) {
  if (docId) {
    const row = getDoc(docId);
    if (row?.kind === 'contract') return contractBrief(row);
  }
  const key = keyOfPlate(plate);
  if (!key) return null;
  for (const { row, d } of contractRows()) {
    if (keyOfPlate(d.plate) !== key || !d.from || !d.to) continue;
    const a = d.from.slice(0, 10);
    const b = d.to.slice(0, 10);
    if ((!to || a <= to) && (!from || b >= from)) return contractBrief(row);
  }
  return null;
}

/**
 * Договор именно этой аренды или брони (решение владельца 18.12): по ссылке из события (docId)
 * или договор техники, который начинается в тот же день (± сутки). Договор, подготовленный на бронь
 * другого клиента, даты которого задевают аренду, арендатора не подменяет
 */
export function contractOfSpan(plate, from, to, docId = null) {
  if (docId) return contractFor(plate, from, to, docId);
  const key = keyOfPlate(plate);
  const day = String(from || '').slice(0, 10);
  if (!key || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const at = Date.parse(`${day}T00:00:00Z`);
  for (const { row, d } of contractRows()) {
    if (keyOfPlate(d.plate) !== key || !d.from) continue;
    if (Math.abs(Date.parse(`${d.from.slice(0, 10)}T00:00:00Z`) - at) <= 86400000) return contractBrief(row);
  }
  return null;
}

/** Все договоры техники, чьи даты пересекаются с from–to (новые сначала) — для договоров из отчётов группы */
export function contractsFor(plate, from, to) {
  const key = keyOfPlate(plate);
  if (!key) return [];
  const out = [];
  for (const { row, d } of contractRows()) {
    if (keyOfPlate(d.plate) !== key || !d.from) continue;
    const a = d.from.slice(0, 10);
    const b = (d.to || d.from).slice(0, 10);
    if ((!to || a <= to) && (!from || b >= from)) out.push(row.id);
  }
  return out;
}

/**
 * Договор из отчёта рабочей группы (или из данных портала и Автопроката) — пишет не человек.
 * data — поля договора, как из формы (null — меняем только отметку group); group — что известно
 * об источнике: { from, kind, refs, issuedAt, closedAt, missing, depositOptions, depositNote, … }.
 * Ничего не отправляет и в кассу не пишет. Возвращает номер договора в базе.
 */
export function saveGroupContract({ id = null, data = null, group = {} }, actor = null) {
  const existing = id ? getDoc(id) : null;
  if (id && (!existing || existing.kind !== 'contract')) throw new DocError('unknown_document');
  const before = existing ? rowData(existing) : null;
  let next;
  if (data) {
    next = cleanContract(data, { relaxed: true });
    next.prepaid = int(data.prepaid, 0, 1e8);
  } else {
    if (!before) throw new DocError('unknown_document');
    next = { ...before };
  }
  next.source = 'group';
  next.group = { ...(before?.group || {}), ...group };
  const json = JSON.stringify(next);
  const name = actor?.name || 'WhatsApp group';
  const at = now();
  dropContractCache();
  if (existing) {
    if (existing.data !== json) q.update.run(existing.lang, json, existing.signatures || '{}', at, name, existing.id);
    return existing.id;
  }
  const number = nextNumber('contract');
  return Number(q.insert.run('contract', number, null, 'en', json, at, actor?.email || null, name, at, name).lastInsertRowid);
}

/** Продление из отчёта группы — дополнение к договору (новая дата возврата, доплата); id — поправить своё */
export function saveGroupAddendum({ id = null, contractId, extension, date }, actor = null) {
  const contract = getDoc(contractId);
  if (!contract || contract.kind !== 'contract') throw new DocError('unknown_contract');
  const data = cleanSub('addendum', { date, extension }, rowData(contract));
  data.source = 'group';
  const json = JSON.stringify(data);
  const name = actor?.name || 'WhatsApp group';
  const at = now();
  dropContractCache();
  const existing = id ? getDoc(id) : null;
  if (existing && existing.kind === 'addendum' && existing.contract_id === contract.id) {
    if (existing.data !== json) q.update.run(existing.lang, json, existing.signatures || '{}', at, name, existing.id);
    return existing.id;
  }
  const number = nextNumber('addendum', contract);
  return Number(q.insert.run('addendum', number, contract.id, contract.lang, json, at, actor?.email || null, name, at, name).lastInsertRowid);
}

/** Договор из отчёта группы или от автопилота на эти даты техники: не выдан, не закрыт, начало ± сутки */
function groupContractFor(plate, from, to) {
  for (const id of contractsFor(plate, from, to)) {
    const row = getDoc(id);
    const d = row ? rowData(row) : null;
    if (!d || (d.source !== 'group' && row.created_by !== BOT_AUTHOR) || row.event_id || d.group?.issuedAt || d.group?.closedAt) continue;
    if (q.children.all(id).some((x) => x.kind === 'return')) continue;
    if (Math.abs(Date.parse(String(d.from).slice(0, 10)) - Date.parse(from)) > 86400000) continue;
    return { id: row.id, number: row.number, client: d.renter?.name || d.renter?.phone || '', from: d.from, to: d.to, ...(d.source === 'group' ? {} : { auto: true }) };
  }
  return null;
}

/** Договор, который готов к выдаче этой техники в этот день (± сутки): ещё не выдан и не закрыт; null — нет */
export function contractToIssue(plate, day) {
  const at = Date.parse(`${day}T00:00:00Z`);
  for (const id of contractsFor(plate, new Date(at - 86400000).toISOString().slice(0, 10), new Date(at + 86400000).toISOString().slice(0, 10))) {
    const row = getDoc(id);
    const d = rowData(row);
    if (row.event_id || d.group?.issuedAt || d.group?.closedAt || Math.abs(Date.parse(`${String(d.from).slice(0, 10)}T00:00:00Z`) - at) > 86400000) continue;
    if (q.children.all(id).some((x) => x.kind === 'return')) continue;
    return row;
  }
  return null;
}

/**
 * Договор автопилота по его брони (apContract.js): завести или обновить. prepaid — предоплата по чеку: в договоре она видна сразу,
 * а в «Финансы» её запишут, когда деньги подтвердят. Возвращает строку документа
 */
export function saveBotContract({ id = null, lang, data, prepaid = 0 }, staff) {
  const row = getDoc(saveDocument({ ...(id ? { id } : {}), kind: 'contract', lang, data }, staff));
  const d = rowData(row);
  if ((d.prepaid || 0) !== prepaid) {
    q.update.run(row.lang, JSON.stringify({ ...d, prepaid }), row.signatures || '{}', now(), by(staff), row.id);
    dropContractCache();
  }
  return getDoc(row.id);
}
/** Договор ещё можно менять без человека: не выдан, не подписан, людьми не правлен */
export function botMayEdit(row) {
  return Boolean(row && row.kind === 'contract' && row.created_by === BOT_AUTHOR && row.updated_by === row.created_name && !row.event_id && !Object.keys(signaturesOf(row)).length && !q.children.all(row.id).length);
}

/** Договоры клиента (по телефону или имени) — для карточки клиента */
export function contractsOfClient(phones = [], name = '') {
  const keys = new Set(phones.map((p) => String(p || '').replace(/\D/g, '').slice(-9)).filter((p) => p.length >= 8));
  const nm = String(name || '').trim().toLowerCase();
  const out = [];
  for (const { row, d } of contractRows()) {
    const phone = String(d.renter?.phone || '').replace(/\D/g, '').slice(-9);
    if ((phone && keys.has(phone)) || (nm && nm.length > 3 && String(d.renter?.name || '').trim().toLowerCase() === nm)) out.push(contractBrief(row));
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * Клиенты из прошлых договоров по имени, телефону или номеру паспорта — данные из последнего
 * договора каждого (паспорт, права, адрес): чтобы не вписывать их заново
 */
export function contractRenters(query, limit = 10) {
  const text = String(query || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const qd = text.replace(/\D/g, '');
  const compact = text.replace(/\s/g, '');
  if (text.length < 2) return [];
  const seen = new Set();
  const out = [];
  for (const { row, d } of contractRows()) {
    const r = d.renter || {};
    const name = String(r.name || '').toLowerCase();
    const hit = (name && name.includes(text)) || (qd.length >= 3 && String(r.phone || '').replace(/\D/g, '').includes(qd))
      || (compact.length >= 4 && String(r.passport || '').toLowerCase().replace(/\s/g, '').includes(compact));
    if (!hit) continue;
    const key = String(r.phone || '').replace(/\D/g, '').slice(-9) || name;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      name: r.name || '', phone: r.phone || '', passport: r.passport || '', nationality: r.nationality || '', license: r.license || '', address: r.address || '',
      contract: { id: row.id, number: row.number, from: d.from || null }
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Документы к договору (дополнения, фото, акт возврата, квитанции) — для карточки аренды */
export function contractDocs(id) {
  return q.children.all(Number(id) || 0).map((r) => ({ id: r.id, kind: r.kind, number: r.number, at: r.created_at }));
}

/** Договор целиком — для «＋ Операция»: номер, язык, данные, оборудование с подписями */
export function contractById(id) {
  const row = getDoc(id);
  if (!row || row.kind !== 'contract') return null;
  const d = rowData(row);
  const children = q.children.all(row.id);
  // Конец аренды с учётом продлений (дополнения)
  const end = children.filter((x) => x.kind === 'addendum').map((x) => rowData(x).extension?.newReturn).filter(Boolean)
    .reduce((a, b) => (b > a ? b : a), d.to || '');
  // Доплата за продления по дополнениям (сверка аренд: сколько всего должны были заплатить)
  const extraTotal = children.filter((x) => x.kind === 'addendum').reduce((s, x) => s + (Number(rowData(x).extension?.extraPrice) || 0), 0);
  return {
    id: row.id, number: row.number, lang: row.lang, data: d, end: end || null, extraTotal,
    // Возврат: акт в портале или отчёт группы о возврате (договор из группы)
    returned: children.some((x) => x.kind === 'return') || Boolean(d.group?.closedAt),
    // Выдан в портале (есть событие «Аренда»/«Бронь») — деньги записаны по договору
    issued: Boolean(row.event_id), signed: Object.keys(signaturesOf(row)).length > 0, source: d.source || null,
    equipment: (d.equipment || []).map((e) => ({ key: e.key, ok: Boolean(e.ok), label: EQUIPMENT[e.key] || { en: e.key, ru: e.key, th: '' } }))
  };
}

/** Фото (JPEG) к документу «Фото при выдаче» или к акту возврата: [{ buffer, caption }] → сколько добавлено */
export function addDocPhotos(docId, photos, staff) {
  const doc = getDoc(docId);
  if (!doc || !['photos', 'return'].includes(doc.kind)) return 0;
  const data = rowData(doc);
  data.photos = data.photos || [];
  let n = 0;
  for (const p of photos) {
    if (data.photos.length >= MAX_PHOTOS) break;
    if (!p?.buffer || p.buffer.length < 1000 || p.buffer[0] !== 0xff || p.buffer[1] !== 0xd8) continue;
    const file = `photo-${crypto.randomBytes(6).toString('hex')}.jpg`;
    fs.mkdirSync(path.join(DOCS_DIR, String(doc.id)), { recursive: true });
    fs.writeFileSync(path.join(DOCS_DIR, String(doc.id), file), p.buffer);
    data.photos.push({ file, caption: PHOTO_CAPTIONS[p.caption] ? p.caption : 'other', at: bangkokNow().slice(0, 16) });
    n++;
  }
  if (n) {
    // Фото техники — и в архив её служебной карточки
    const contract = getDoc(doc.contract_id);
    const vehicle = contract ? getVehicle(rowData(contract).vehicleId) : null;
    if (vehicle) archivePhotos(vehicle, photos.filter((p) => p?.buffer).slice(0, n), { kind: doc.kind === 'return' ? 'return' : 'issue', ref: contract.number, staff });
    // Новое фото — подписи снимаем (подписывали без него)
    const signed = Object.keys(signaturesOf(doc)).length > 0;
    if (signed) removeSignatureFiles(doc.id);
    q.update.run(doc.lang, JSON.stringify(data), signed ? '{}' : (doc.signatures || '{}'), now(), by(staff), doc.id);
  }
  return n;
}

/** Фото документов клиента — до отчёта о выдаче в WhatsApp (потом удаляются) */
export function savePendingPhotos(contractId, buffers, { tag = '', deal = 0 } = {}) {
  const dir = deal ? dealPhotos(deal) : path.join(PENDING_DIR, String(Number(contractId) || 0));
  let n = 0;
  for (const b of buffers) {
    if (!Buffer.isBuffer(b) || b.length < 1000 || b[0] !== 0xff || b[1] !== 0xd8) continue;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${tag ? `-${tag}` : ''}.jpg`), b);
    n++;
  }
  return n;
}
// Документы прислали раньше, чем встала бронь (автопилот): лежат по номеру сделки, с договором переходят к нему
const dealPhotos = (deal) => path.join(PENDING_DIR, `deal-${Number(deal) || 0}`);
export function moveDealPhotos(deal, contractId) {
  const from = dealPhotos(deal);
  const to = path.join(PENDING_DIR, String(Number(contractId) || 0));
  let files = [];
  try { files = fs.readdirSync(from); } catch { return 0; }
  fs.mkdirSync(to, { recursive: true });
  for (const f of files) fs.renameSync(path.join(from, f), path.join(to, f));
  fs.rmSync(from, { recursive: true, force: true });
  return files.length;
}
/** Клиент прислал другой документ вместо неподходящего: прежние фото этого документа не нужны */
export function dropPendingPhotos(contractId, tag, deal = 0) {
  const dir = deal ? dealPhotos(deal) : path.join(PENDING_DIR, String(Number(contractId) || 0));
  let files = [];
  try { files = fs.readdirSync(dir); } catch { return; }
  for (const f of files) if (f.endsWith(`-${tag}.jpg`)) fs.rmSync(path.join(dir, f), { force: true });
}
function takePendingPhotos(contractId) {
  const dir = path.join(PENDING_DIR, String(contractId));
  let files = [];
  try { files = fs.readdirSync(dir).sort(); } catch { return []; }
  const out = files.map((f) => { try { return fs.readFileSync(path.join(dir, f)); } catch { return null; } }).filter(Boolean);
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}
/** Невыданные дольше 3 дней — фото документов удаляем */
function cleanupPending() {
  let dirs = [];
  try { dirs = fs.readdirSync(PENDING_DIR); } catch { return; }
  for (const d of dirs) {
    const full = path.join(PENDING_DIR, d);
    // Клиент прислал документы заранее (автопилот): фото ждут выдачи, а не три дня
    const start = Date.parse(rowData(getDoc(d) || { data: '{}' }).from || '');
    try { if (Date.now() - Math.max(fs.statSync(full).mtimeMs, start || 0) > PENDING_DAYS * 86400000) fs.rmSync(full, { recursive: true, force: true }); } catch { /* дальше */ }
  }
}
setInterval(cleanupPending, 3600000).unref();

/** Фото «при выдаче» договора (файлы) — к отчёту о выдаче */
function contractPhotoBuffers(contractId) {
  const doc = q.children.all(contractId).find((r) => r.kind === 'photos');
  if (!doc) return [];
  return (rowData(doc).photos || []).map((p) => { try { return fs.readFileSync(path.join(DOCS_DIR, String(doc.id), p.file)); } catch { return null; } }).filter(Boolean);
}

/** POST /api/staff/docs/pending-photo?contract= — фото документа (JPEG) для отчёта о выдаче в WhatsApp */
export async function docsPendingPhoto(staff, req, res, url) {
  needEdit(staff);
  const contract = getDoc(url.searchParams.get('contract'));
  if (!contract || contract.kind !== 'contract') throw new HttpError(404, 'unknown_contract');
  const buffer = await readBody(req, 6 * 1024 * 1024);
  sendJson(res, 200, { saved: savePendingPhotos(contract.id, [buffer]) });
}

/** Документ по id: { id, kind, number, contractId } или null */
export function docBrief(id) {
  const row = getDoc(id);
  return row ? { id: row.id, kind: row.kind, number: row.number, contractId: row.contract_id || row.id } : null;
}

function contractBrief(row) {
  const d = rowData(row);
  return { id: row.id, number: row.number, name: d.renter?.name || '', phone: d.renter?.phone || '', model: d.model, plate: d.plate, from: d.from, to: d.to, discount: discountBrief(activeDiscount(row.id)) };
}

/* ------------------------------------------------------------- WhatsApp */

const CAPTION = {
  contract: t3('Your rental agreement', 'Ваш договор аренды', 'สัญญาเช่าของคุณ'),
  photos: t3('Photos at pick-up', 'Фото при выдаче', 'ภาพถ่ายขณะส่งมอบรถ'),
  return: t3('Vehicle return report', 'Акт возврата', 'บันทึกการคืนรถ'),
  receipt: t3('Payment receipt', 'Квитанция об оплате', 'ใบเสร็จรับเงิน'),
  addendum: t3('Addendum to your agreement', 'Дополнение к договору', 'บันทึกเพิ่มเติมท้ายสัญญา')
};

/**
 * Номер компании пишет только клиенту, который сам писал на него (CLAUDE.md): адрес — его чат с ботом.
 * Не писал — ошибка not_written: документ отдают сами (скачать PDF и отправить со своего телефона).
 */
function writtenAddress(phone) {
  const chat = writtenWaChat(phone);
  if (!chat) throw new DocError('not_written');
  return chat.address;
}

async function sendToClient(doc, phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) throw new DocError('bad_phone');
  const address = writtenAddress(digits);
  const pdf = await documentPdf(doc);
  const caption = `Jet Mobility — ${CAPTION[doc.kind][doc.lang] || CAPTION[doc.kind].en} ${doc.number}`;
  await wabotSendDocument(address, fileName(doc), pdf, caption);
  q.setSent.run(now(), `+${digits}`, doc.id);
  return `+${digits}`;
}

/* --------------------------------------------- Документы клиента для переписки */

const CHAT_DOC_KINDS = ['contract', 'addendum', 'receipt', 'return', 'photos'];

/**
 * «📎 → Договор клиента» в переписке портала: договоры, где телефон арендатора — телефон этого
 * клиента (чат WhatsApp или телефон, который клиент дал в Telegram), новые сверху, и документы
 * к ним. Только тем, кому открыт раздел «Документы» (агенту — его договоры). Нет телефона — пусто:
 * чужой договор клиенту не уйдёт.
 */
export function clientDocs(staff, phone, limit = 6) {
  if ((!can(staff, 'docs.view') && !can(staff, 'docs.edit')) || !phoneKey(phone, true)) return [];
  const out = [];
  for (const row of q.contracts.all(1000)) {
    const c = rowData(row);
    if (!samePhone(c.renter?.phone, phone, { bIntl: true }) || !isOwnDoc(staff, row)) continue;
    for (const doc of [row, ...q.children.all(row.id)]) {
      if (!CHAT_DOC_KINDS.includes(doc.kind)) continue;
      out.push({ id: doc.id, kind: doc.kind, number: doc.number, contract: row.number, model: c.model || '', plate: c.plate || '', from: c.from || null, to: c.to || null, name: fileName(doc) });
    }
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

/** PDF документа клиенту из переписки: { buffer, name }. Документ не этого клиента — DocError('not_client') */
export async function clientDocPdf(staff, id, phone) {
  const doc = getDoc(id);
  if (!doc || !CHAT_DOC_KINDS.includes(doc.kind)) throw new DocError('unknown_document');
  if (!clientDocs(staff, phone, 1000).some((d) => d.id === doc.id)) throw new DocError('not_client');
  return { buffer: await documentPdf(doc), name: fileName(doc) };
}

/* ------------------------------------------------------------- Маршруты */

const needView = (staff) => { if (!can(staff, 'docs.view') && !can(staff, 'docs.edit')) throw new HttpError(403, 'no_section_access'); };
const needEdit = (staff) => { if (!can(staff, 'docs.edit')) throw new HttpError(403, 'read_only'); };
/** Документ по id: нет — 404; агенту вне офиса чужой — 403 */
const ownDoc = (staff, id) => {
  const doc = getDoc(id);
  if (!doc) throw new HttpError(404, 'unknown_document');
  if (!isOwnDoc(staff, doc)) throw new HttpError(403, 'not_own');
  return doc;
};

async function call(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof DocError && err.code === 'not_own') throw new HttpError(403, 'not_own');
    if (err instanceof DocError || err instanceof DiscountError) throw new HttpError(400, err.code);
    throw err;
  }
}

const discountBrief = (d) => (d ? { id: d.id, percent: d.percent, off: d.off, status: d.status, reason: d.reason, by: d.by, decidedBy: d.decidedBy, review: d.review } : null);

function issuedOf(row) {
  const e = row.event_id ? getEvent(row.event_id) : null;
  if (!e || e.undone_at) return null;
  return { eventId: e.id, kind: e.kind, from: e.date_from, to: e.date_to, at: e.at, by: e.by_name || e.by_email, wa: e.wa_status };
}

/** Договор из отчёта группы: откуда, бронь или аренда, выдан или закрыт в группе, чего нет */
const groupBrief = (d) => (d.source === 'group' ? {
  from: d.group?.from || 'group', kind: d.group?.kind || null, issuedAt: d.group?.issuedAt || null, closedAt: d.group?.closedAt || null,
  missing: d.group?.missing || [], manual: Boolean(d.group?.manual), depositOptions: d.group?.depositOptions || null,
  depositNote: d.group?.depositNote || '', prepaidNote: d.group?.prepaidNote || ''
} : null);

const summary = (row) => {
  const data = rowData(row);
  const sigs = signaturesOf(row);
  return {
    issued: row.kind === 'contract' ? issuedOf(row) : undefined,
    discount: row.kind === 'contract' ? discountBrief(activeDiscount(row.id)) : undefined,
    id: row.id, kind: row.kind, number: row.number, lang: row.lang, createdAt: row.created_at, by: row.created_name,
    signed: { renter: sigs.renter || null, company: sigs.company || null },
    sentAt: row.sent_at, sentTo: row.sent_to, photos: row.kind === 'photos' || row.kind === 'return' ? (data.photos || []).length : undefined
  };
};

export async function docsList(staff, req, res, url) {
  needView(staff);
  const qtext = String(url.searchParams.get('q') || '').toLowerCase().trim().slice(0, 60);
  // Агент вне офиса видит только свои договоры
  const external = isExternal(staff);
  const tails = external ? ownClientTails(staff) : null;
  const rows = q.contracts.all(qtext || external ? 2000 : 200).filter((r) => {
    if (external && !isOwnDoc(staff, r, tails)) return false;
    if (!qtext) return true;
    const d = rowData(r);
    return [r.number, d.renter?.name, d.renter?.phone, d.plate, d.model].some((v) => String(v || '').toLowerCase().includes(qtext));
  }).slice(0, 200);
  const status = wabotStatus();
  sendJson(res, 200, {
    canEdit: can(staff, 'docs.edit'),
    pdfReady: Boolean(chromiumPath()),
    wabotConnected: status.connected === true || status.status === 'connected',
    contracts: rows.map((r) => {
      const d = rowData(r);
      return {
        ...summary(r), client: d.renter?.name || '', phone: d.renter?.phone || '', model: d.model, plate: d.plate,
        from: d.from, to: d.to, total: d.payTotal ?? d.total, children: q.children.all(r.id).map(summary),
        group: groupBrief(d)
      };
    }),
    // «📥 Договоры из группы» (разово создать договоры текущих броней и аренд) — владельцу и админу
    canGroup: isOwnerOrAdmin(staff)
  });
}

export async function docsOne(staff, req, res, url) {
  needView(staff);
  const doc = ownDoc(staff, url.searchParams.get('id'));
  const contract = doc.kind === 'contract' ? doc : getDoc(doc.contract_id);
  sendJson(res, 200, {
    doc: { ...summary(doc), contractId: contract.id, contractNumber: contract.number, data: rowData(doc), signLink: doc.sign_token && doc.sign_expires > now() ? `${signBase()}/sign/${doc.sign_token}` : null, signExpires: doc.sign_expires },
    contract: { ...summary(contract), data: rowData(contract), discountFull: activeDiscount(contract.id), group: groupBrief(rowData(contract)) },
    children: q.children.all(contract.id).map(summary)
  });
}

/** Подсказка для формы: техника из «Парка», цена на даты из «Прайса», клиент из заявки */
export async function docsPrefill(staff, req, res, url) {
  needView(staff);
  const out = { vehicles: listVehicles().map((v) => ({ id: v.id, plate: v.plate, brand: v.brand, model: v.model, type: v.type, color: v.color, vin: v.vin, mileage: v.mileage })) };
  out.equipment = Object.fromEntries(Object.entries(EQUIPMENT_BY_TYPE).map(([t, keys]) => [t, keys.map((k) => ({ key: k, ...EQUIPMENT[k], off: EQUIPMENT_DEFAULT_OFF.has(k) }))]));
  out.photoCaptions = Object.entries(PHOTO_CAPTIONS).map(([key, l]) => ({ key, ...l }));
  const ds = discountSettings();
  out.discounts = { reasons: ds.reasons, other: OTHER_REASON, own: OWN_REASON, approvePct: ds.approvePct, canApprove: canApprove(staff) };
  // Доп. услуги (шлем 500 / 800 ฿), цена доставки по времени, кто может взять деньги у клиента
  out.extras = { presets: EXTRA_PRESETS, labels: EXTRA_LABELS };
  out.delivery = { ...deliveryPrices(), hours: DELIVERY_HOURS };
  out.staff = payees();
  out.couriers = courierPicks();
  out.me = myStaffId(staff);
  // Агент вне офиса: деньги берёт и технику везёт он сам; скидка без одобрения — до порога агентов
  const external = isExternal(staff);
  if (external) {
    out.external = true;
    out.staff = out.staff.filter((p) => p.id === myStaffId(staff));
    out.couriers = out.couriers.filter((p) => p.id === myStaffId(staff));
    out.discounts.approvePct = Math.min(ds.agentPct, ds.approvePct);
  }
  const vehicle = getVehicle(url.searchParams.get('vehicleId'));
  const from = String(url.searchParams.get('from') || '').slice(0, 10);
  const to = String(url.searchParams.get('to') || '').slice(0, 10);
  if (vehicle && isDate(from) && isDate(to) && to >= from) {
    const { pricing } = await getFleet();
    const quote = quotePlate(pricing, plateKey(vehicle.plate), from, to);
    out.quote = { days: rentalDays(from, to), ...(quote || {}) };
    // На эти даты уже есть договор из отчёта группы (ещё не выдан) — откроем его, а не второй
    const g = groupContractFor(vehicle.plate, from, to);
    if (g) out.groupContract = g;
  }
  const request = url.searchParams.get('requestId') ? db.getRequest(url.searchParams.get('requestId')) : null;
  // Агенту — только его заявка (взял он или клиент — его)
  const ownRequest = (r) => r.taken_by === `portal:${staff.email}` || isOwnClient(staff, r.client_phone);
  if (request && (!external || ownRequest(request))) {
    out.request = {
      id: request.id, name: request.client_name || '', phone: request.client_phone || (request.client_chat_id || '').split('@')[0].replace(/\D/g, ''),
      from: request.date_from, to: request.date_to, model: request.model, type: request.vehicle_type, lang: request.lang === 'ru' ? 'ru' : 'en'
    };
  }
  sendJson(res, 200, out);
}

export async function docsSave(staff, req, res) {
  needEdit(staff);
  const body = await readJson(req, 64 * 1024);
  sendJson(res, 200, { id: await call(() => saveDocument(body, staff)) });
}

export async function docsDelete(staff, req, res) {
  needEdit(staff);
  const { id } = await readJson(req);
  await call(() => deleteDocument(id, staff));
  sendJson(res, 200, { ok: true });
}

export async function docsPdf(staff, req, res, url) {
  needView(staff);
  const doc = ownDoc(staff, url.searchParams.get('id'));
  const pdf = await call(() => documentPdf(doc));
  res.writeHead(200, {
    'Content-Type': 'application/pdf', 'Cache-Control': 'no-store',
    'Content-Disposition': `${url.searchParams.get('download') ? 'attachment' : 'inline'}; filename="${fileName(doc)}"`
  });
  res.end(pdf);
}

export async function docsSign(staff, req, res) {
  needEdit(staff);
  const { id, who, png } = await readJson(req, MAX_SIGN_BYTES * 2);
  const doc = ownDoc(staff, id);
  await call(() => saveSignature(doc, String(who), png, 'screen'));
  console.log(`Document ${doc.number} (${doc.kind}) signed by ${who} on screen, staff ${staff.email}`);
  sendJson(res, 200, { ok: true });
}

export async function docsUnsign(staff, req, res) {
  needEdit(staff);
  const { id, who } = await readJson(req);
  const doc = ownDoc(staff, id);
  const sigs = signaturesOf(doc);
  delete sigs[who];
  fs.rmSync(path.join(DOCS_DIR, String(doc.id), `sign-${who}.png`), { force: true });
  q.setSignatures.run(JSON.stringify(sigs), doc.id);
  sendJson(res, 200, { ok: true });
}

const LINK_TEXT = {
  en: (title, number, url) => `Jet Mobility: please sign «${title}» ${number}. Open the link, check the document and sign with your finger:\n${url}\nThe link works for ${SIGN_DAYS} days.`,
  ru: (title, number, url) => `Jet Mobility: пожалуйста, подпишите «${title}» ${number}. Откройте ссылку, проверьте документ и распишитесь пальцем:\n${url}\nСсылка действует ${SIGN_DAYS} дня.`
};

/** Ссылка клиенту на подпись (3 дня); send — сразу отправить её в WhatsApp клиента */
export async function docsLink(staff, req, res) {
  needEdit(staff);
  const { id, send } = await readJson(req);
  const doc = ownDoc(staff, id);
  const token = crypto.randomBytes(24).toString('base64url');
  const expires = new Date(Date.now() + SIGN_DAYS * 86400000).toISOString();
  q.setToken.run(token, expires, doc.id);
  const link = `${signBase()}/sign/${token}`;
  let sentTo = null;
  if (send) {
    const contract = doc.kind === 'contract' ? doc : getDoc(doc.contract_id);
    const digits = String(rowData(contract).renter?.phone || '').replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 15) throw new HttpError(400, 'bad_phone');
    const chat = writtenWaChat(digits);
    if (!chat) throw new HttpError(409, 'not_written');
    const type = docType(rowData(contract).vehicleType);
    await wabotSend(chat.address, (LINK_TEXT[doc.lang] || LINK_TEXT.en)(docTitle(doc.kind, type, doc.lang), doc.number, link));
    sentTo = `+${digits}`;
  }
  sendJson(res, 200, { url: link, expiresAt: expires, sentTo });
}

/** PDF документа — клиенту в WhatsApp (номер компании) */
export async function docsSend(staff, req, res) {
  needEdit(staff);
  const { id, phone } = await readJson(req);
  const doc = ownDoc(staff, id);
  const contract = doc.kind === 'contract' ? doc : getDoc(doc.contract_id);
  const to = await call(() => sendToClient(doc, phone || rowData(contract).renter?.phone));
  console.log(`Document ${doc.number} (${doc.kind}) sent to WhatsApp ${to.slice(0, -4).replace(/\d/g, '•')}${to.slice(-4)} by ${staff.email}`);
  sendJson(res, 200, { ok: true, to });
}

/* --------------------------------------- Выдача техники по договору (статус) */


/**
 * POST /api/staff/docs/issue { id } — по договору ставим статус техники: выдача сегодня
 * («В аренде» до даты возврата) или бронь на даты договора, с клиентом; событие — в группу.
 * Подтверждение спрашивает портал; отменить — /docs/unissue.
 */
export async function docsIssue(staff, req, res) {
  needEdit(staff);
  const { id, issuedAt } = await readJson(req);
  const doc = getDoc(id);
  if (!doc || doc.kind !== 'contract') throw new HttpError(404, 'unknown_contract');
  if (!isOwnDoc(staff, doc)) throw new HttpError(403, 'not_own');
  if (issuedOf(doc)) throw new HttpError(409, 'already_issued');
  const c = rowData(doc);
  // Договор из отчёта группы о выдаче: техника уже у клиента — второй раз не выдаём
  if (c.source === 'group' && c.group?.issuedAt) throw new HttpError(409, 'issued_in_group');
  const vehicle = c.vehicleId ? getVehicle(c.vehicleId) : null;
  if (!vehicle || isSold(vehicle.plate)) throw new HttpError(400, 'no_vehicle');
  if (!c.to) throw new HttpError(400, 'date_required');
  // Деньги без способа оплаты не принимаем: иначе касса и Daily Report разойдутся
  if (Number(c.paid) > 0 && !methodFromText(c.payMethod)) throw new HttpError(400, 'pay_method_required');
  const today = bangkokNow().slice(0, 10);
  const from = (c.from || '').slice(0, 10);
  // «Когда фактически выдали» — выдачу внесли позже: аренда в портале начинается с этого момента (любая дата в прошлом)
  const at = actualIssueAt(issuedAt);
  if (at === undefined) throw new HttpError(400, 'bad_issued_at');
  const kind = at === null && from && from > today ? 'reserve' : 'rent';
  if (at !== null && c.to.slice(0, 10) < today) throw new HttpError(400, 'date_past');
  // Бронь из отчёта группы уже стоит — вторую бронь по договору не ставим; выдать — в день выдачи
  if (c.source === 'group' && kind === 'reserve') throw new HttpError(409, 'booked_in_group');
  // Агент вне офиса выдаёт только свободную на даты договора технику (его бронь по договору не мешает)
  if (isExternal(staff)) {
    const snap = await getPortalSnapshot().catch(() => null);
    const car = snap?.cars.find((x) => x.vehicleId === vehicle.id);
    if (!car || !freeOnDates(car, from && from > today ? from : today, c.to.slice(0, 10), Number(c.bookingOpId) || null)) throw new HttpError(409, 'busy_dates');
  }
  // Бронь-комбо: первая машина — только на свой кусок (дальше её дни заняты), договор — на весь срок;
  // следующую машину ставит «Замена» в день замены
  const combo = c.bookingOpId ? bookingCombo(c.bookingOpId) : null;
  const firstEnd = combo && keyOfPlate(combo[0].plate) === keyOfPlate(vehicle.plate) && combo[0].to < c.to.slice(0, 10) ? combo[0].to : null;
  let event;
  try {
    event = addStatusEvent(vehicle, { kind, from, to: firstEnd || c.to.slice(0, 10), clientName: c.renter?.name, clientPhone: c.renter?.phone, note: doc.number, docId: doc.id }, staff, at ?? Date.now());
  } catch (err) {
    if (err instanceof StatusError) throw new HttpError(400, err.code);
    throw err;
  }
  q.setEvent.run(event.id, doc.id);
  const moneyLines = issueMoney(doc, c, vehicle, event, kind, staff);
  // По брони: бронь «выдана», её статус снят (дальше — аренда по договору)
  if (kind === 'rent' && c.bookingOpId) markBookingIssued(c.bookingOpId, doc, staff);
  invalidateFleet();
  const name = vehicle.clientModel || `${vehicle.brand} ${vehicle.model}`.trim();
  // В группу — отчёт шаблоном людей и фото: техника при выдаче и документы клиента (документы потом удаляются).
  // Место, топливо и пробег при выдаче (из договора), даты, цена, деньги, шлемы, кто вёз, клиент
  const helmets = (c.equipment || []).find((e) => e.key === 'helmets' && e.ok)?.count || 0;
  const report = issueReport({
    head: kind === 'reserve' ? 'Booking' : 'Rented', title: vehicleTitle(name, vehicle.plate),
    location: kind === 'rent' ? c.pickupPlace : '', fuel: kind === 'rent' ? c.fuel : null, mileage: kind === 'rent' ? c.mileage : null,
    from: event.date_from || from, to: event.date_to || c.to, issuedLater: issuedLater(event),
    price: issuePrice(c, doc.id), money: moneyLines, helmets: kind === 'rent' ? helmets : 0,
    courier: kind === 'rent' ? courierOf(c.courierId)?.name || '' : '',
    contact: { name: c.renter?.name, phone: c.renter?.phone },
    mark: portalMark(event.id, staff.name || staff.email, doc.number)
  });
  const wa = await postFleetEvent(report, [...contractPhotoBuffers(doc.id), ...takePendingPhotos(doc.id)]);
  setEventWa(event.id, wa.status, wa.error || null);
  // Деньги при выдаче — копией бухгалтеру (если её группа выбрана)
  if (moneyLines.length) {
    postMoneyCopy([`${kind === 'reserve' ? 'Booking' : 'Rented'}: #${vehicle.plate} ${name} · ${doc.number}${c.renter?.name ? ` · ${c.renter.name}` : ''}`, ...moneyLines,
      portalMark(event.id, staff.name || staff.email)].join('\n')).catch((err) => console.error('Money copy to the finance group failed:', err.message));
  }
  console.log(`Contract ${doc.number}: ${vehicle.plate} set «${kind}» by ${staff.email}`);
  sendJson(res, 200, { ok: true, kind, wa: wa.status });
}

/**
 * Деньги при выдаче по договору — в кассу портала («Финансы»), чтобы не писать их ещё раз
 * отчётом в группе. «Оплачено» — сколько заплатили сейчас: сначала аренда (сумма минус
 * предоплата брони), остальное — залог. Бронь договором (даты в будущем) — предоплата брони.
 */
function issueMoney(doc, c, vehicle, event, kind, staff) {
  const paid = Number(c.paid) || 0;
  const method = methodFromText(c.payMethod);
  // Деньги — на того, кто их взял у клиента (выбран в договоре), иначе на того, кто выдаёт
  const taker = payeeOf(c.cashBy);
  const by = taker ? { ...staff, email: taker.email || staff.email, name: taker.name } : staff;
  const base = { currency: 'THB', method, vehicleId: vehicle.id, contractId: doc.id, party: c.renter?.name, eventId: event.id };
  const lines = [];
  const thbDeposit = !c.depositCur || c.depositCur === 'THB';
  // Залог переводом — на чей счёт («by transfer to …»)
  const depWhat = (m) => `deposit${m === 'transfer' && c.depositTo ? `, to ${c.depositTo}` : ''}`;
  if (kind === 'reserve') {
    if (!(paid > 0)) return [];
    addCashMove({ ...base, dir: 'in', kind: 'booking', category: 'rent', amount: paid, note: `предоплата по договору ${doc.number}` }, by);
    return [`Booking payment received: ${amountText(paid)}${method ? ` ${PAY_HOW_EN[method]}` : ''}`, ...(taker ? [`Received by: ${taker.name}`] : [])];
  }
  const split = splitIssuePaid(c);
  if (split.rent > 0) addCashMove({ ...base, dir: 'in', kind: 'issue', category: 'rent', amount: split.rent, note: `оплата по договору ${doc.number}` }, by);
  for (const x of split.extras) {
    addCashMove({ ...base, dir: 'in', kind: 'issue', category: x.category, amount: x.amount, note: `${x.text} · договор ${doc.number}` }, by);
  }
  const depMethod = PAY_METHODS_OK.includes(c.depositMethod) ? c.depositMethod : method;
  if (split.deposit > 0) {
    addCashMove({ ...base, method: depMethod, dir: 'in', kind: 'issue', category: 'deposit', amount: split.deposit, note: `залог по договору ${doc.number}${c.depositTo ? ` → ${c.depositTo}` : ''}` }, by);
  }
  // Залог в долларах, рублях или евро — отдельно от батов, в своей валюте
  if (!thbDeposit && Number(c.deposit) > 0) {
    addCashMove({ ...base, currency: c.depositCur, method: depMethod, dir: 'in', kind: 'issue', category: 'deposit', amount: Number(c.deposit), note: `залог по договору ${doc.number}${c.depositTo ? ` → ${c.depositTo}` : ''}` }, by);
  }
  if (c.prepaid) lines.push(`Prepaid at booking: ${amountText(c.prepaid)}`);
  if (split.rent > 0) lines.push(receivedLine({ amount: split.rent, cur: 'THB', method, what: 'rent' }));
  for (const x of split.extras) lines.push(receivedLine({ amount: x.amount, cur: 'THB', method, what: x.text }));
  if (split.deposit > 0) lines.push(receivedLine({ amount: split.deposit, cur: 'THB', method: depMethod, what: depWhat(depMethod) }));
  if (!thbDeposit && Number(c.deposit) > 0) lines.push(receivedLine({ amount: Number(c.deposit), cur: c.depositCur, method: depMethod, what: depWhat(depMethod) }));
  if (lines.length && taker) lines.push(`Received by: ${taker.name}`);
  return lines;
}
const PAY_METHODS_OK = ['cash', 'transfer', 'card'];
const PAY_HOW_EN = { cash: 'in cash', transfer: 'by transfer', card: 'by card' };

/**
 * Цена в отчёт о выдаче — как пишут люди: аренда, допы, залог, итого («Total: 3,900 thb + 300 usd»);
 * своя цена — «Full price … → … (−%, причина)»
 */
function issuePrice(c, contractId) {
  const out = [];
  const rent = Number(c.total) || 0;
  if (rent) out.push(`Rent: ${amountText(rent)}`);
  const d = c.discount ? activeDiscount(contractId) : null;
  if (d && d.status !== 'rejected') out.push(`Full price: ${amountText(c.fullTotal ?? d.base)} → ${amountText(c.payTotal ?? d.final)} (−${d.percent}%, ${d.reason})`);
  let extras = 0;
  for (const x of c.extras || []) {
    const sum = (Number(x.thb) || 0) * (Number(x.qty) || 1);
    extras += sum;
    out.push(`${extraLabel(x, 'en')}${x.qty > 1 ? ` ×${x.qty}` : ''}: ${sum ? amountText(sum) : 'free'}`);
  }
  const thbDeposit = !c.depositCur || c.depositCur === 'THB';
  const deposit = Number(c.deposit) || 0;
  if (deposit) out.push(`Deposit: ${amountText(deposit, thbDeposit ? 'THB' : c.depositCur)}`);
  const thb = rent + extras + (thbDeposit ? deposit : 0);
  const foreign = !thbDeposit && deposit ? amountText(deposit, c.depositCur) : '';
  if (out.length && (thb || foreign)) out.push(`Total: ${[thb ? amountText(thb) : '', foreign].filter(Boolean).join(' + ')}`);
  return out;
}

/**
 * «Оплачено» при выдаче (баты) → статьи: сначала аренда (минус предоплата брони), потом доп. услуги
 * по порядку, потом залог в батах; лишнее — к аренде. Залог в другой валюте сюда не входит.
 */
export function splitIssuePaid(c) {
  let left = Number(c.paid) || 0;
  const rentDue = Math.max(0, (Number(c.total) || 0) - (Number(c.prepaid) || 0));
  const rent = Math.min(left, rentDue);
  left -= rent;
  const extras = [];
  for (const x of c.extras || []) {
    const amount = Math.min(left, (Number(x.thb) || 0) * (Number(x.qty) || 1));
    if (!(amount > 0)) continue;
    left -= amount;
    extras.push({ key: x.key, text: `${extraLabel(x, 'en')}${x.qty > 1 ? ` ×${x.qty}` : ''}`, category: extraCategory(x.key), amount });
  }
  const thbDeposit = !c.depositCur || c.depositCur === 'THB';
  const deposit = thbDeposit ? Math.min(left, Number(c.deposit) || 0) : 0;
  left -= deposit;
  return { rent: rent + left, extras, deposit };
}

/** POST /api/staff/docs/unissue { id } — отменить выдачу по договору (ошибка): статус как до неё */
export async function docsUnissue(staff, req, res) {
  needEdit(staff);
  const { id } = await readJson(req);
  const doc = getDoc(id);
  if (doc && !isOwnDoc(staff, doc)) throw new HttpError(403, 'not_own');
  const issued = doc ? issuedOf(doc) : null;
  if (!issued) throw new HttpError(404, 'not_issued');
  const e = undoEvent(issued.eventId, staff);
  q.setEvent.run(null, doc.id);
  // Деньги выдачи — отменены; бронь, по которой выдали, снова активна
  let paid = 0;
  for (const m of movesOfEvent(e.id)) if (!m.deleted_at && cancelMove(m.id, staff, `выдача по ${doc.number} отменена`)) paid += 1;
  const c = rowData(doc);
  if (c.bookingOpId) unmarkBookingIssued(c.bookingOpId);
  invalidateFleet();
  // В группу — что выдачу отменили (с той же меткой портала: журнал это не считает)
  const vehicle = getVehicle(rowData(doc).vehicleId);
  const name = vehicle ? (vehicle.clientModel || `${vehicle.brand} ${vehicle.model}`.trim()) : '';
  const cancelText = `Cancelled\n#${e.plate} ${name}`.trim() + `\n${doc.number}\n[portal #${e.id} · ${staff.name || staff.email}]`;
  const wa = await postFleetEvent(cancelText);
  // Деньги выдачи отменены — бухгалтеру копией
  if (paid) postMoneyCopy(cancelText).catch((err) => console.error('Money copy to the finance group failed:', err.message));
  sendJson(res, 200, { ok: true, wa: wa.status });
}

/* ----------------------------------------------------- Фото при выдаче */

export async function docsPhotoUpload(staff, req, res, url) {
  needEdit(staff);
  const contract = getDoc(url.searchParams.get('contract'));
  if (!contract || contract.kind !== 'contract') throw new HttpError(404, 'unknown_contract');
  if (!isOwnDoc(staff, contract)) throw new HttpError(403, 'not_own');
  const caption = PHOTO_CAPTIONS[url.searchParams.get('caption')] ? url.searchParams.get('caption') : 'other';
  const buffer = await readBody(req, 6 * 1024 * 1024);
  if (buffer.length < 1000 || buffer[0] !== 0xff || buffer[1] !== 0xd8) throw new HttpError(400, 'bad_photo');
  const id = saveDocument({ kind: 'photos', contractId: contract.id, lang: contract.lang, data: {} }, staff);
  const doc = getDoc(id);
  const data = rowData(doc);
  data.photos = data.photos || [];
  if (data.photos.length >= MAX_PHOTOS) throw new HttpError(400, 'too_many_photos');
  const file = `photo-${crypto.randomBytes(6).toString('hex')}.jpg`;
  fs.mkdirSync(path.join(DOCS_DIR, String(doc.id)), { recursive: true });
  fs.writeFileSync(path.join(DOCS_DIR, String(doc.id), file), buffer);
  data.photos.push({ file, caption, at: bangkokNow().slice(0, 16) });
  const vehicle = getVehicle(rowData(contract).vehicleId);
  if (vehicle) archivePhotos(vehicle, [{ buffer, caption, ...photoMeta(url) }], { kind: 'issue', ref: contract.number, staff });
  // Новое фото — подписи приложения снимаем (подписывали без него)
  if (Object.keys(signaturesOf(doc)).length) removeSignatureFiles(doc.id);
  q.update.run(doc.lang, JSON.stringify(data), '{}', now(), by(staff), doc.id);
  sendJson(res, 200, { id: doc.id, count: data.photos.length });
}

export async function docsPhotoGet(staff, req, res, url) {
  needView(staff);
  const doc = getDoc(url.searchParams.get('id'));
  if (doc && !isOwnDoc(staff, doc)) throw new HttpError(403, 'not_own');
  const photo = doc?.kind === 'photos' || doc?.kind === 'return' ? rowData(doc).photos?.[Number(url.searchParams.get('i'))] : null;
  if (!photo) throw new HttpError(404, 'unknown_photo');
  res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600' });
  fs.createReadStream(path.join(DOCS_DIR, String(doc.id), photo.file)).on('error', () => res.end()).pipe(res);
}

export async function docsPhotoDelete(staff, req, res) {
  needEdit(staff);
  const { id, index } = await readJson(req);
  const doc = getDoc(id);
  if (!doc || doc.kind !== 'photos') throw new HttpError(404, 'unknown_document');
  if (!isOwnDoc(staff, doc)) throw new HttpError(403, 'not_own');
  const data = rowData(doc);
  const [removed] = (data.photos || []).splice(Number(index), 1);
  if (!removed) throw new HttpError(404, 'unknown_photo');
  fs.rmSync(path.join(DOCS_DIR, String(doc.id), removed.file), { force: true });
  if (Object.keys(signaturesOf(doc)).length) removeSignatureFiles(doc.id);
  q.update.run(doc.lang, JSON.stringify(data), '{}', now(), by(staff), doc.id);
  sendJson(res, 200, { ok: true });
}

/* ------------------------------------------------- Подпись клиентом по ссылке */

const signLimiter = rateLimiter(60 * 60 * 1000, 60);

function docByToken(token) {
  const doc = /^[\w-]{20,60}$/.test(String(token || '')) ? q.byToken.get(String(token)) : null;
  return doc && doc.sign_expires > now() ? doc : null;
}

const SIGN_TEXT = {
  en: { title: 'Sign the document', open: 'Open the document (PDF)', agree: 'I have read the document and agree to its terms.', hint: 'Sign with your finger in the box below.', clear: 'Clear', sign: 'Sign', done: 'Thank you! The document is signed.', sent: 'A copy will come to your WhatsApp.', download: 'Download PDF', expired: 'This link is no longer valid. Please ask Jet Mobility for a new one.', already: 'The document is already signed.', failed: 'Could not save the signature. Please try again.', empty: 'Please sign in the box first.', mustAgree: 'Please tick that you agree.' },
  ru: { title: 'Подписать документ', open: 'Открыть документ (PDF)', agree: 'С документом ознакомлен(а), с условиями согласен(на).', hint: 'Распишитесь пальцем в рамке ниже.', clear: 'Стереть', sign: 'Подписать', done: 'Спасибо! Документ подписан.', sent: 'Копия придёт вам в WhatsApp.', download: 'Скачать PDF', expired: 'Ссылка больше не действует. Попросите в Jet Mobility новую.', already: 'Документ уже подписан.', failed: 'Не удалось сохранить подпись. Попробуйте ещё раз.', empty: 'Сначала распишитесь в рамке.', mustAgree: 'Отметьте, что вы согласны.' }
};

const escHtml = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function signPage(doc, token) {
  const lang = doc?.lang === 'ru' ? 'ru' : 'en';
  const T = SIGN_TEXT[lang];
  if (!doc) {
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Jet Mobility</title>
      <style>body{font-family:system-ui,sans-serif;margin:0;padding:32px 16px;background:#f3f6f9;color:#0f1b2a;text-align:center}</style></head>
      <body><p>${escHtml(SIGN_TEXT.en.expired)}</p><p>${escHtml(SIGN_TEXT.ru.expired)}</p></body></html>`;
  }
  const contract = doc.kind === 'contract' ? doc : getDoc(doc.contract_id);
  const c = rowData(contract);
  const type = docType(c.vehicleType);
  const signed = Boolean(signaturesOf(doc).renter);
  const facts = [[doc.number], [c.renter?.name], [`${c.model || ''} ${c.plate ? `· ${c.plate}` : ''}`], [c.from && c.to ? `${fmtDT(c.from)} – ${fmtDT(c.to)}` : '']]
    .map(([v]) => v && String(v).trim()).filter(Boolean).map((v) => `<li>${escHtml(v)}</li>`).join('');
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><meta name="robots" content="noindex">
<title>Jet Mobility — ${escHtml(T.title)}</title>
<style>
:root{--bg:#f3f6f9;--card:#fff;--text:#0f1b2a;--muted:#5d6b7c;--line:#dde3ea;--brand:#b85200}
@media (prefers-color-scheme:dark){:root{--bg:#0a1420;--card:#111e2d;--text:#e6edf5;--muted:#93a3b8;--line:#22344a;--brand:#ff8a1f}}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;background:var(--bg);color:var(--text)}
main{max-width:560px;margin:0 auto;padding:16px;display:grid;gap:12px}.card{background:var(--card);border-radius:14px;padding:16px;display:grid;gap:10px}
h1{margin:0;font-size:20px}ul{margin:0;padding-left:18px;color:var(--muted)}a.btn,button{font:inherit;border-radius:10px;padding:12px 16px;border:1px solid var(--line);background:var(--card);color:var(--text);text-align:center;text-decoration:none;cursor:pointer}
.primary{background:var(--brand);border-color:var(--brand);color:#fff;font-weight:700}canvas{width:100%;height:200px;border:2px dashed var(--line);border-radius:12px;background:#fff;touch-action:none}
.row{display:flex;gap:8px;flex-wrap:wrap}.row>*{flex:1}label{display:flex;gap:10px;align-items:flex-start}.msg{margin:0;color:#c0362c}.ok{color:#16a34a;font-weight:700}
</style></head><body><main>
<div class="card"><h1>${escHtml(docTitle(doc.kind, type, lang))}</h1><ul>${facts}</ul>
<a class="btn" href="/sign/${escHtml(token)}/pdf" target="_blank" rel="noopener">📄 ${escHtml(T.open)}</a></div>
<div class="card" id="box">${signed ? `<p class="ok">${escHtml(T.already)}</p><a class="btn" href="/sign/${escHtml(token)}/pdf?download=1">${escHtml(T.download)}</a>` : `
<p>${escHtml(T.hint)}</p><canvas id="pad"></canvas>
<div class="row"><button type="button" id="clear">${escHtml(T.clear)}</button></div>
<label><input type="checkbox" id="agree"> <span>${escHtml(T.agree)}</span></label>
<button type="button" class="primary" id="sign">${escHtml(T.sign)}</button><p class="msg" id="msg"></p>`}</div>
<p style="color:var(--muted);font-size:13px;text-align:center">${escHtml(COMPANY.name)} · ${escHtml(COMPANY.phone)}</p>
</main>${signed ? '' : `<script>
(function(){var c=document.getElementById('pad'),x=c.getContext('2d'),msg=document.getElementById('msg'),drawn=false,down=false,last=null;
function fit(){var r=c.getBoundingClientRect(),d=window.devicePixelRatio||1;c.width=r.width*d;c.height=r.height*d;x.setTransform(d,0,0,d,0,0);x.lineWidth=2.4;x.lineCap='round';x.lineJoin='round';x.strokeStyle='#0b1f6b';drawn=false}
fit();window.addEventListener('resize',fit);
function pt(e){var r=c.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top}}
c.addEventListener('pointerdown',function(e){down=true;last=pt(e);c.setPointerCapture(e.pointerId);msg.textContent=''});
c.addEventListener('pointermove',function(e){if(!down)return;var p=pt(e);x.beginPath();x.moveTo(last.x,last.y);x.lineTo(p.x,p.y);x.stroke();last=p;drawn=true});
c.addEventListener('pointerup',function(){down=false});c.addEventListener('pointercancel',function(){down=false});
document.getElementById('clear').onclick=function(){x.clearRect(0,0,c.width,c.height);drawn=false};
document.getElementById('sign').onclick=function(){
if(!drawn){msg.textContent=${JSON.stringify(T.empty)};return}
if(!document.getElementById('agree').checked){msg.textContent=${JSON.stringify(T.mustAgree)};return}
var b=this;b.disabled=true;msg.textContent='';
fetch('/api/public/sign',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:${JSON.stringify(token)},png:c.toDataURL('image/png')})})
.then(function(r){if(!r.ok)throw new Error();return r.json()}).then(function(){
document.getElementById('box').innerHTML='<p class="ok">'+${JSON.stringify(escHtml(T.done))}+'</p><p>'+${JSON.stringify(escHtml(T.sent))}+'</p><a class="btn" href="/sign/'+${JSON.stringify(escHtml(token))}+'/pdf?download=1">'+${JSON.stringify(escHtml(T.download))}+'</a>'})
.catch(function(){b.disabled=false;msg.textContent=${JSON.stringify(T.failed)}})}})();
</script>`}</body></html>`;
}

/** /sign/<token> и /sign/<token>/pdf — страница подписи для клиента (без входа) */
export async function handleSignPage(req, res, url) {
  const [, , token, extra] = url.pathname.split('/');
  if (!signLimiter.hit(clientIp(req))) return sendJson(res, 429, { error: 'too_many_requests' });
  const doc = docByToken(token);
  if (extra === 'pdf') {
    if (!doc) return sendJson(res, 404, { error: 'not_found' });
    try {
      const pdf = await documentPdf(doc);
      res.writeHead(200, {
        'Content-Type': 'application/pdf', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex',
        'Content-Disposition': `${url.searchParams.get('download') ? 'attachment' : 'inline'}; filename="${fileName(doc)}"`
      });
      return res.end(pdf);
    } catch (err) {
      console.error('Sign page PDF failed:', err.message);
      return sendJson(res, 503, { error: 'pdf_unavailable' });
    }
  }
  if (extra) return sendJson(res, 404, { error: 'not_found' });
  res.writeHead(doc ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer' });
  return res.end(signPage(doc, token));
}

/** POST /api/public/sign { token, png } — клиент расписался; PDF с подписью — ему в WhatsApp */
export async function publicSign(req, res) {
  if (!signLimiter.hit(clientIp(req))) throw new HttpError(429, 'too_many_requests');
  const { token, png } = await readJson(req, MAX_SIGN_BYTES * 2);
  const doc = docByToken(token);
  if (!doc) throw new HttpError(404, 'link_expired');
  if (signaturesOf(doc).renter) throw new HttpError(409, 'already_signed');
  await call(() => saveSignature(doc, 'renter', png, 'link'));
  console.log(`Document ${doc.number} (${doc.kind}) signed by the client via link`);
  const fresh = getDoc(doc.id);
  const contract = fresh.kind === 'contract' ? fresh : getDoc(fresh.contract_id);
  const phone = rowData(contract).renter?.phone;
  // Копию с подписью — клиенту в WhatsApp (если бот на связи); не получилось — сотрудник отправит из портала
  if (phone) sendToClient(fresh, phone).catch((err) => console.error(`Signed ${fresh.number} not sent to WhatsApp: ${err.code || err.message}`));
  sendJson(res, 200, { ok: true });
}
