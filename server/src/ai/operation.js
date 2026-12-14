/**
 * ============================================================================
 * «＋ Операция»: ИИ (Claude) по фото и короткой записке заполняет поля операции
 * ============================================================================
 * Вид операции выбирает сотрудник (бронь, выдача, возврат, замена, продление, сервис,
 * расход, приход, возврат залога, выплата) — ИИ получает анкету только этого вида:
 * одна общая анкета на все виды слишком большая, Claude её не принимает
 * («The compiled grammar is too large»). Чего не видно — пустая строка; в чём не
 * уверен — в unsure. Ещё одна анкета — «клиент с фото» (паспорт, права, скриншот).
 * ============================================================================
 */

import { askStructured, photoContent } from './claude.js';
import { str, obj, RENTER, VEHICLE, PHOTOS, PHOTO_TYPES } from './recognize.js';
import { langLine, LANG_RULE } from './aiLang.js';

export const OP_KINDS = ['booking', 'issue', 'return', 'swap', 'extend', 'service', 'expense', 'income', 'deposit_refund', 'payout'];
// Статьи прихода — список в «Настройках» (payCategories.js); ИИ получает его в запросе
export const SERVICE_ACTIONS = ['to_repair', 'from_repair', 'maintenance', 'mileage'];
// Статьи расходов — те же, что во «Финансах»
export const EXPENSE_CATEGORIES = ['fuel', 'repair', 'wash', 'delivery', 'office', 'insurance', 'tax', 'ads', 'it', 'salary', 'overtime', 'owners', 'refunds', 'agents', 'loan', 'vehicles', 'personal', 'other'];
export const PAY_METHODS = ['cash', 'transfer', 'card'];

const money = obj({ text: str, thb: str });
// Удержание из залога: статья (ключ из списка статей в запросе), пояснение, сумма
const charge = obj({ category: str, text: str, thb: str });
const pay = { type: 'string', enum: [...PAY_METHODS, ''] };

// Части анкеты: у каждого вида — только свои
const PARTS = {
  renter: RENTER,
  vehicle: VEHICLE,
  newVehicle: obj({ plate: str, plateNumber: str, model: str, mileage: str, fuel: str }),
  booking: obj({ from: str, to: str }),
  prepay: obj({ total: str, amount: str, method: pay }),
  damages: { type: 'array', items: money },
  deductions: { type: 'array', items: charge },
  refund: obj({ amount: str, method: str }),
  extension: obj({ newTo: str, paid: str, method: pay }),
  income: obj({ amount: str, currency: str, category: str, method: pay, payer: str, note: str }),
  payout: obj({ payee: str }),
  service: obj({ action: { type: 'string', enum: [...SERVICE_ACTIONS, ''] }, note: str }),
  expense: obj({
    amount: str, currency: str, date: str, category: { type: 'string', enum: [...EXPENSE_CATEGORIES, ''] },
    vendor: str, method: pay, note: str
  })
};

// Что можно отметить «не уверен» — по частям (имена — как подсвечивает портал)
const UNSURE = {
  renter: ['name', 'passport', 'nationality', 'birthDate', 'license', 'licenseCategories', 'licenseValidTo', 'phone'],
  vehicle: ['plate', 'model', 'color', 'mileage', 'fuel'],
  newVehicle: ['newPlate', 'newMileage', 'newFuel'],
  booking: ['from', 'to'],
  extension: ['to'],
  income: ['amount'],
  expense: ['amount', 'date', 'category']
};

/** Вид → части анкеты; client — только клиент с фото документов */
const KIND_PARTS = {
  booking: ['renter', 'vehicle', 'booking', 'prepay'],
  issue: ['renter', 'vehicle', 'booking'],
  return: ['vehicle', 'damages', 'deductions', 'refund'],
  swap: ['vehicle', 'newVehicle'],
  extend: ['vehicle', 'extension'],
  service: ['vehicle', 'service', 'expense'],
  expense: ['vehicle', 'expense'],
  income: ['vehicle', 'income'],
  deposit_refund: ['vehicle', 'refund', 'deductions'],
  payout: ['payout', 'expense'],
  client: ['renter']
};

const schemas = new Map();
/** Анкета вида: одна и та же для каждого вида (Claude помнит разобранную анкету сутки) */
export function schemaFor(kind) {
  if (!schemas.has(kind)) {
    const parts = KIND_PARTS[kind];
    const unsure = [...new Set(parts.flatMap((p) => UNSURE[p] || []))];
    schemas.set(kind, obj({
      ...Object.fromEntries(parts.map((p) => [p, PARTS[p]])),
      photos: PHOTOS,
      unsure: { type: 'array', items: unsure.length ? { type: 'string', enum: unsure } : str },
      warnings: { type: 'array', items: str }
    }));
  }
  return schemas.get(kind);
}

// Что делать в каждом виде — только про поля его анкеты
const TASK = {
  booking: 'The operation is a BOOKING: a client books a vehicle for future dates and does not take it now (a chat screenshot, a request, a passport, or a note like "бронь Honda Click 12–15.12, Иван +66…"). Fill renter (whatever is known), vehicle (plate if named, else model), "booking.from" and "booking.to" (YYYY-MM-DD), "prepay.total" — the full rental price if named (digits) — and, if a prepayment was received, "prepay.amount" (digits) and "prepay.method".',
  issue: 'The operation is an ISSUE: a client takes a vehicle now. Photos of the passport, the driving licence and the vehicle. Fill renter, vehicle and booking (rental dates) as for a rental contract.',
  return: 'The operation is a RETURN: a client brings a vehicle back. Photos of the vehicle with its plate, the dashboard, maybe damage. Fill vehicle (mileage and fuel at return), damages, deductions and refund.',
  swap: 'The operation is a SWAP: the client gets another vehicle instead of the rented one. "vehicle" is the one returned, "newVehicle" is the one the client gets, each with mileage and fuel if visible.',
  extend: 'The operation is an EXTENSION: the client keeps the rented vehicle longer. "extension.newTo" is the new return date (YYYY-MM-DD), "extension.paid" the amount paid now (digits) and "extension.method" how. Fill vehicle.plate if the photos or the note name the vehicle.',
  service: 'The operation is SERVICE: repair, maintenance or a mileage check. "service.action" is "to_repair" (goes to the workshop), "from_repair" (back from repair, ready to rent), "maintenance" (scheduled service: oil and so on) or "mileage" (only the odometer reading). Put the work done in "service.note" (in ' + LANG_RULE + '). Fill vehicle (mileage if visible). If a receipt or invoice is in the photos, fill "expense" too (category "repair"); otherwise leave "expense" empty.',
  expense: 'The operation is an EXPENSE: a receipt, invoice or bill for something the company paid. Fill "expense": amount (the total actually paid, digits and a dot only), currency (ISO code, "THB" unless another is shown), date (YYYY-MM-DD), category, vendor (shop or company name), method ("cash", "transfer", "card" or "" if not shown) and a short note in ' + LANG_RULE + ' about what was bought. If the receipt or the note names a vehicle plate, fill vehicle.plate and vehicle.plateNumber.',
  income: 'The operation is INCOME: money received that is not an extension (a rent payment, extra services, a deposit received, damage compensation). Fill "income" (amount, currency, category — a key from the payment categories listed in the request, method, payer, a short note in ' + LANG_RULE + ') and vehicle.plate if named.',
  deposit_refund: 'The operation is a DEPOSIT REFUND: the deposit is returned to the client separately from the vehicle return. Fill "refund.amount", "refund.method", and deductions kept from the deposit; vehicle.plate if named.',
  payout: 'The operation is a PAYOUT: the company pays a person (salary, a payout to a vehicle owner). Fill "expense" (amount, currency, date, category "salary", "overtime" (extra pay for staff overtime), "owners" or "other", method, note) and "payout.payee" — who receives the money.',
  client: 'Read only the CLIENT: from the passport, ID card, driving licence or a booking / chat screenshot fill "renter".'
};

const RULES = {
  common: '- Copy only what you can actually read. Never guess or make values up: if a field is not visible, leave it as an empty string. If you filled a field but some characters are uncertain (blur, glare, cut off, handwriting), add the field name to "unsure".',
  renter: `- renter.name: the full name in Latin letters as printed in the passport, given names first, then the surname, in upper case (for example "IVAN PETROV"). Use the machine-readable zone (MRZ) to check spelling and the passport number when it is visible.
- renter.passport: the passport number exactly as printed. renter.nationality: country of citizenship in English (for example "Russia").
- renter dates (birthDate, passportValidTo, licenseValidTo): YYYY-MM-DD.
- renter.license: what identifies the driving licence in a contract: the issuing country or "IDP", then the number (for example "Russia 99 12 345678" or "IDP 1234567"). renter.licenseCategories: the categories as printed (for example "A, B").
- renter.phone: only from a booking or chat screenshot or the note; international format starting with +.
- renter.address: the client's hotel or address in Thailand, only if a screenshot shows it; never the home address from a document.`,
  vehicle: `- vehicle.plate: the plate as printed, Thai letters kept. vehicle.plateNumber: only the main group of digits of the plate (for "1กข 2345 ภูเก็ต" it is "2345").
- vehicle.model: make and model if readable. vehicle.color: in English.
- vehicle.mileage: the odometer reading in km, digits only (not the trip meter). vehicle.fuel: the fuel level in eighths, "0" to "8", or "" if the gauge is not visible.`,
  newVehicle: '- newVehicle: the same rules as vehicle (plate, plateNumber, mileage, fuel).',
  booking: '- booking.from and booking.to: YYYY-MM-DD, only from a booking or chat screenshot or the note.',
  damages: '- damages: damage you can see on the vehicle photos at return, each as a short text in ' + LANG_RULE + ' (for example: a scratch on the left mirror); "thb" only if the note gives a price, else "".',
  deductions: '- deductions and refund: only from the staff note: deductions are amounts kept from the deposit, each with "category" (a key from the payment categories listed in the request, "" if unclear), "text" (a short comment in ' + LANG_RULE + ', "" if nothing to add) and the amount in "thb" (digits only); refund is the deposit returned to the client ("amount" digits, "method" as written: cash, transfer...).',
  money: '- Amounts: no thousands separators or currency signs; the expense amount may have a decimal dot, other amounts are whole baht.',
  tail: `- photos: one entry per photo, in the order given (the first photo is index 0), saying what it shows. For the vehicle, choose the side it is photographed from.
- warnings: short notes in ${LANG_RULE} for the staff member about problems you see (an expired passport or licence, no category A for a motorbike or scooter, a blurry photo, the photos show another vehicle or person than the one chosen). An empty array if there are none.`
};

/** Подсказка для вида: задача, что на фото, правила только по его полям */
export function systemFor(kind) {
  const parts = KIND_PARTS[kind];
  const rules = [RULES.common,
    parts.includes('renter') ? RULES.renter : '',
    parts.includes('vehicle') ? RULES.vehicle : '',
    parts.includes('newVehicle') ? RULES.newVehicle : '',
    parts.includes('booking') ? RULES.booking : '',
    parts.includes('damages') ? RULES.damages : '',
    parts.includes('deductions') ? RULES.deductions : '',
    parts.some((p) => ['prepay', 'refund', 'extension', 'income', 'expense', 'damages'].includes(p)) ? RULES.money : '',
    RULES.tail].filter(Boolean).join('\n');
  return `You help staff of a scooter, motorbike and car rental company in Phuket, Thailand record what just happened, from photos and a short note.

${TASK[kind]}

${PHOTO_TYPES} Also receipts and invoices.

Rules:
${rules}`;
}

/** Что сотрудник уже выбрал — ИИ сверяет с фото, но не меняет */
function chosenText(chosen = {}) {
  const lines = [];
  if (chosen.vehicle) lines.push(`The staff member chose the vehicle: ${chosen.vehicle}. If the photos clearly show another plate, add a warning.`);
  if (chosen.client) lines.push(`The staff member chose the client: ${chosen.client}. If the documents show another person, add a warning.`);
  return lines.join('\n');
}

/** Статьи платежей (ключ — название) — для прихода и удержаний */
function categoriesText(kind, list) {
  const parts = KIND_PARTS[kind] || [];
  if (!Array.isArray(list) || !list.length || !(parts.includes('income') || parts.includes('deductions'))) return '';
  return `Payment categories (use the key): ${list.map((c) => `${c.key} (${c.en})`).join(', ')}.`;
}

/**
 * Фото и записка → { result, model, usd }. kind — вид, который выбрал сотрудник;
 * chosen — { vehicle: 'Honda ADV 350 6391', client: 'IVAN PETROV' } (уже выбрано);
 * lang — язык интерфейса сотрудника: на нём ИИ пишет предупреждения и описания
 */
export async function recognizeOperation(images, note, kind, staff, today, chosen = {}, lang = 'ru') {
  if (!KIND_PARTS[kind]) throw new Error(`unknown operation kind: ${kind}`);
  const text = [
    `Today is ${today}.`,
    langLine(lang),
    chosenText(chosen),
    categoriesText(kind, chosen.categories),
    note ? `Staff note: """${String(note).slice(0, 1000)}"""` : 'No staff note.',
    images.length ? `Fill the fields from these ${images.length} photo(s).` : 'There are no photos: use the note only.'
  ].filter(Boolean).join('\n');
  const out = await askStructured({ system: systemFor(kind), schema: schemaFor(kind), purpose: kind === 'client' ? 'op_client' : 'operation', staff, content: photoContent(images, text) });
  console.log(`AI read ${kind === 'client' ? 'a client' : `an operation «${kind}»`} from ${images.length} photo(s) (${out.model}, ${out.usd.toFixed(3)} USD) by ${staff?.email}`);
  return out;
}

/** Все анкеты операций — для «Проверить ИИ» в «Настройках» */
export const opSchemas = () => [...OP_KINDS, 'client'].map((kind) => ({ id: `op.${kind}`, system: systemFor(kind), schema: schemaFor(kind) }));
