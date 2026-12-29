/**
 * ============================================================================
 * Налог и страховка — всегда за конкретную машину (решение владельца 29.12)
 * ============================================================================
 * Бухгалтер внёс «cash=10000+tax+compulsory insurance=926+taxi=500» без номера, и через неделю никто не вспомнил,
 * за какую технику налог. Теперь такой расход без номера машины не сохраняется — в любой статье, а не только «Налог».
 *
 * - `needsCar(category, note)` — в расходе налог или страховка машины. Узнаём по словам: русский, английский, тайский,
 *   с опечатками («insurence», «compulsary», «старховка», «พรบ»). Налоги самой компании (ภ.ง.ด., НДС, соцстрах) и
 *   медицинская страховка машины не требуют;
 * - `carInNote(note)` — номер уже написан в пояснении («#3954», «ADV 3954») — портал ставит машину сам;
 * - `noCarOf(v)` — отметка вместо номера: 'private' — личная техника, 'company' — налог или страховка компании;
 * - `carFor(…)` — всё вместе: какую машину записать, или { ok: false } — спросить номер. Одно правило для «＋ Операции»,
 *   правки расхода и «🏦 Счетов».
 * ============================================================================
 */
import { nearest, unmix } from './journal/words.js';
import { listVehicles } from './fleetStore.js';
import { plateKey } from './fleet.js';
import { saysVehicle } from './vehicleNames.js';

const CATS = new Set(['tax', 'insurance']);
export const NO_CAR = ['private', 'company'];
export const noCarOf = (v) => (NO_CAR.includes(v) ? v : null);
/** Отметка — словами для сообщения в группу бухгалтера */
export const NO_CAR_EN = { private: 'own vehicle, not the company’s', company: 'company tax or insurance' };

const plain = (v) => unmix(String(v ?? '').normalize('NFKC')).toLowerCase().replace(/ё/g, 'е').replace(/[\u0000-\u001f\u007f]+/g, ' ');

// Слово целиком: \b в JavaScript не знает русских и тайских букв
const W = (s) => `(?<!\\p{L})(?:${s})(?!\\p{L})`;
const RU = '[а-я]*';
// Налоги и страховки не за машину: у источника, НДС, соцстрах, медицина, поездка, вывеска, земля; «tax invoice» — это чек
const NOT_CAR = new RegExp([
  'ภ\\s*\\.?\\s*[งพ]\\s*\\.?\\s*ด\\s*\\.?', 'ใบกำกับ\\s*ภาษี', 'ภาษี\\s*(?:มูลค่าเพิ่ม|หัก|เงินได้|นิติบุคคล|บริษัท|ป้าย|ที่ดิน|โรงเรือน)', 'ประกัน\\s*(?:สังคม|สุขภาพ|ชีวิต|เดินทาง|การเดินทาง|อุบัติเหตุ)',
  W('vat|wht'), W('tax\\s*(?:invoices?|inv|receipts?|id)'), W('incl(?:uding|uded|\\.)?\\s+tax(?=\\s*(?:$|[).,]))'), 'tax\\s*:?\\s*\\d+(?:\\.\\d+)?\\s*%', '\\d\\s*%\\s*tax',
  W('(?:income|with\\s*holding|corporate|company|business|property|land|sign|signboard|payroll|salary|sales)\\s+tax(?:es)?'),
  W('social\\s+(?:security|insurance|fund)'), W('(?:health|medical|travel|life|accident|staff|employee)\\s+insur\\p{L}*'),
  W('ндс'), `соц${RU}\\s*[-.]?\\s*страх${RU}`, W(`подоходн${RU}(?:\\s+налог${RU})?`), W(`налог${RU}\\s+(?:с|на)\\s+(?:зарплат|доход|прибыл|земл|вывеск|имуществ)${RU}`), W(`налог${RU}\\s+(?:компани|фирм|бизнес)${RU}`),
  W(`(?:медицинск|туристическ)${RU}\\s+страх${RU}`), W(`(?:мед|тур)\\.?\\s*страх${RU}`), W(`страх${RU}\\s+(?:жизни|здоровья)`)
].join('|').normalize('NFKC'), 'giu');

// Слова про налог и страховку машины целиком
const TAX_CAR = /(?<!\p{L})ta(?:x(?:es|s|x)?|ks)(?!\p{L})|(?<!\p{L})prb(?!\p{L})|(?<!\p{L})p\.\s?r\.\s?b(?!\p{L})|(?<!\p{L})por\s*ror\s*bor(?!\p{L})|(?<!\p{L})insur|(?<!\p{L})compuls|(?<!\p{L})[ck]as[ck]o(?!\p{L})|(?<!\p{L})налог|(?<!\p{L})страхов|(?<!\p{L})осаго(?!\p{L})|(?<!\p{L})каско(?!\p{L})|ภาษี|พ\s*\.?\s*ร\s*\.?\s*บ|ประกัน|ต่อทะเบียน/u;
// То же с опечатками: одна-две буквы не те. Настоящие похожие слова опечаткой не считаем
const LONG_EN = ['insurance', 'compulsory'];
const SHORT_RU = ['налог', 'налоги', 'налога'];
const LONG_RU = ['страховка', 'страховку', 'страховки', 'страховой', 'страхование'];
const REAL = new Set(['налом', 'налога', 'наложи', 'налево', 'налить', 'налил', 'страница', 'страницы', 'инструмент', 'assurance', 'insulate', 'insulation', 'composer', 'composure', 'composite', 'computer']);

function typoWord(w) {
  if (REAL.has(w)) return false;
  if (/^[a-z]+$/.test(w)) return w.length >= 7 && Boolean(nearest(w, LONG_EN, 2));
  if (/^[а-я]+$/.test(w)) return (w.length >= 5 && w.length <= 6 && Boolean(nearest(w, SHORT_RU, 1))) || (w.length >= 7 && Boolean(nearest(w, LONG_RU, 2)));
  return false;
}

/** В тексте налог или страховка машины? */
export function saysTaxCar(note) {
  const t = plain(note).replace(NOT_CAR, ' ');
  return TAX_CAR.test(t) || (t.match(/\p{L}+/gu) || []).some(typoWord);
}

/** В тексте только налог или страховка самой компании */
const saysCompany = (note) => { const t = plain(note); NOT_CAR.lastIndex = 0; return NOT_CAR.test(t) && !saysTaxCar(note); };

/** Нужен номер машины: статья «Налог» или «Страховка», или налог со страховкой спрятаны в другой статье */
export function needsCar(category, note) {
  if (CATS.has(category)) return !saysCompany(note);
  return saysTaxCar(note);
}

// Номер после «#», «№», «plate», «ทะเบียน», «номер» — или тайский номер с буквами: «1กก 8811»
const SIGNED = /(?:[#№]|\bplate\b\s*(?:no\.?|number)?|ทะเบียน|номер[а-я]*)\s*[:.]?\s*((?:\d?\s?[ก-ฮ]{2}\s?)?\d{2,5})(?!\d)|(\d?[ก-ฮ]{2}\s?\d{2,4})(?!\d)/giu;

/** Машины парка, номера которых написаны в пояснении → [машина, …]. Просто число — не номер, если рядом не названа модель */
export function carsInNote(note) {
  const t = String(note ?? '').normalize('NFKC');
  const fleet = listVehicles();
  const found = new Map();
  const put = (digits, ok = () => true) => { for (const v of fleet) if (plateKey(v.plate) === digits && ok(v)) found.set(v.id, v); };
  for (const m of t.matchAll(SIGNED)) put((m[1] || m[2]).replace(/\D/g, ''));
  // «ADV 3954 tax» — без решётки: число — номер этой модели, а не сумма
  for (const m of t.matchAll(/(?<![\d.,=#№])(\d{2,5})(?![\d.,]*\d|\s*(?:thb|baht|bath|บาท|฿|бат))/giu)) put(m[1], (v) => saysVehicle(t, v, fleet) === true);
  return [...found.values()];
}

/** Одна машина в пояснении — она и есть; ни одной или несколько — null (пусть выберет человек) */
export function carInNote(note) {
  const cars = carsInNote(note);
  return cars.length === 1 ? cars[0] : null;
}

// «налог за личный байк», «tax for my own car», «รถส่วนตัว» — отметка уже написана словами
const OWN = /(?<!\p{L})(?:личн[а-я]*|сво(?:й|я|ю|его|ей|и)|мо(?:й|я|ю|его|ей))\s+(?:\p{L}+\s+)?(?:техник|байк|мотобайк|мотоцикл|мото|скутер|машин|авто|тачк)|(?<!\p{L})(?:personal|private|(?:my|his|her)(?:\s+own)?|own)\s+(?:\p{L}+\s+)?(?:bike|motorbike|motorcycle|moto|scooter|car|vehicle|truck)|(?:รถ|มอไซค์|มอเตอร์ไซค์)\s*ส่วนตัว/u;

/**
 * Машина расхода → { ok, vehicle, noCar }. Номер выбран — он и есть. Не выбран, а в расходе налог или страховка:
 * отметка → номер из пояснения → «личный байк» словами → ok: false, без номера не сохраняем
 */
export function carFor({ category, note, vehicle = null, noCar = null }) {
  if (vehicle) return { ok: true, vehicle, noCar: null };
  const mark = noCarOf(noCar);
  if (mark || !needsCar(category, note)) return { ok: true, vehicle: null, noCar: mark };
  const named = carInNote(note);
  if (named) return { ok: true, vehicle: named, noCar: null };
  return OWN.test(plain(note)) ? { ok: true, vehicle: null, noCar: 'private' } : { ok: false, vehicle: null, noCar: null };
}
