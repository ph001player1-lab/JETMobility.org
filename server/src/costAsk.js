/**
 * ============================================================================
 * «За какую технику этот расход?» — вопрос бухгалтеру о записи в «Финансах» (решение владельца 29.12)
 * ============================================================================
 * В расходе без машины спрятан налог или обязательная страховка («tax + compulsory insurance = …»), а номера нет.
 * Одно короткое сообщение по-тайски в финансовую группу, с отметкой @, в рабочее время, раньше остальных вопросов.
 * Ответ — номером варианта, номером машины или словами. Номер портал сверяет с парком и пишет, какую машину понял.
 * Сам расход от ответа не меняется: куда его записать, решает владелец. Ответ виден в «Аналитике».
 * Машину в расход внесли раньше или запись убрали — вопрос не задаётся и не напоминается.
 *
 * Ставит вопрос в очередь `queueCostAsk(id)`; отправка, напоминания и приём ответа — analystQuestions.js (вид `cost`).
 * ============================================================================
 */
import * as db from './db.js';
import { nowIso } from './util.js';
import { listVehicles } from './fleetStore.js';
import { plateKey } from './fleet.js';

const KEY = (id) => `cost:${id}`;
const num = (n) => Number(n).toLocaleString('en-US');
const dmy = (day) => `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;

export const COST_OPTS = [
  { key: 'company', label: 'รถของบริษัท (ช่วยพิมพ์ทะเบียนด้วยค่ะ)' },
  { key: 'private', label: 'รถส่วนตัว ไม่ใช่ของบริษัท' },
  { key: 'unknown', label: 'ไม่ทราบ' }
];

/** Расход ещё без машины? → запись или null */
export const costOf = (id) => db.raw.prepare('SELECT * FROM expenses WHERE id = ? AND deleted_at IS NULL AND vehicle_id IS NULL AND COALESCE(plate, \'\') = \'\'').get(Number(id) || 0) || null;

// Налог и обязательная страховка в тексте записи: «tax+compulsory insurance=926», «Tax & insurence: 926», «ภาษี พ.ร.บ. 926»
const TAX_RE = /(?:\btax(?:es)?\b|\bcompuls\w*|\bins[ue]r[ae]n\w*|налог\w*|страхов\w*|осаго|ภาษี|พ\s*\.?\s*ร\s*\.?\s*บ\.?|ประกัน)[^\d\n]{0,60}?([\d][\d,\s]*(?:\.\d+)?)/iu;
/** Сколько в записи отдано за налог и страховку → число или null */
export function taxPart(text) {
  const m = String(text || '').match(TAX_RE);
  const n = m ? Number(m[1].replace(/[,\s]/g, '')) : 0;
  return n > 0 ? n : null;
}

/** Поставить вопрос в очередь. id — расход портала. false — записи нет, машина уже есть, налога в тексте нет или уже спрашивали */
export function queueCostAsk(id) {
  const row = costOf(id);
  if (!row) return false;
  const op = row.op_id ? db.raw.prepare('SELECT note FROM op_drafts WHERE id = ?').get(row.op_id) : null;
  const part = taxPart(row.note) || taxPart(op?.note);
  if (!part || part > row.thb) return false;
  const data = { kind: 'cost', fin: true, prio: -1, expense: row.id, what: `№${row.id}`, day: row.date, thb: row.thb, part, personal: row.category === 'personal', money: row.thb };
  return db.raw.prepare(`INSERT INTO analyst_questions (at, key, deal, msg_id, plate, fresh, question, state, data) VALUES (?, ?, ?, NULL, NULL, 0, ?, 'queued', ?)
    ON CONFLICT(key) DO NOTHING`).run(nowIso(), KEY(row.id), KEY(row.id), costText(data), JSON.stringify(data)).changes > 0;
}

/** Текст вопроса — по-тайски (бухгалтер), без метки [portal …] */
export function costText(d) {
  return [`${d.tag ? `@${d.tag.at} ` : ''}🧾 ภาษีและ พ.ร.บ. ${num(d.part)} บาท เป็นของรถคันไหนคะ?`,
    `อยู่ในค่าใช้จ่าย${d.personal ? 'ส่วนตัว' : ''} ${num(d.thb)} บาท ที่ลงไว้วันที่ ${dmy(d.day)}`,
    ...COST_OPTS.map((o, i) => `${i + 1}. ${o.label}`),
    'ตอบกลับข้อความนี้เป็นตัวเลขหรือทะเบียนรถได้เลยค่ะ'].join('\n');
}

const UNKNOWN = /(?:ยัง)?ไม่ทราบ|ไม่รู้|ไม่แน่ใจ|จำไม่ได้|\b(?:don'?t|do not) (?:know|remember)\b|\bnot sure\b|\bno idea\b|не знаю|не помню/i;
const PRIVATE = /ส่วนตัว|\bpersonal\b|\bprivate\b|\bown (?:bike|car|motorbike|scooter)\b|\bhis (?:bike|car|motorbike|scooter)\b|личн/i;
const COMPANY = /บริษัท|\bcompany\b|компани/i;

/**
 * Ответ → { key: 'company' | 'private' | 'unknown' | null, cars: [машины парка], plate: номер, которого в парке нет }.
 * Номер машины важнее номера варианта: «1 9564», «9564», «กข 9564». Суммы из самого вопроса номером не считаются
 */
export function readCostAnswer(text, d = {}) {
  const t = String(text || '').trim();
  const m = t.match(/^(?:ข้อ\s*)?([1-3])(?:\s*(?:นะ)?(?:ค่ะ|คะ|ครับ)?\s*$|\s*[.):,]\s*|\s+)/);
  const rest = m ? t.slice(m[0].length) : t;
  const sums = new Set([d.part, d.thb].filter(Boolean).map((n) => String(Math.round(n))));
  const nums = [...rest.replace(/(\d),(?=\d{3}(?!\d))/g, '$1').replace(/\b\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?\b/g, ' ').matchAll(/\d{1,5}/g)].map((x) => x[0]).filter((n) => !sums.has(n));
  const fleet = listVehicles();
  // «1กก 8811» пишут и как «8811»: точного номера нет — ищем по последним четырём цифрам, если такая машина одна
  const byPlate = (n) => {
    const exact = fleet.filter((v) => plateKey(v.plate) === n);
    const tail = exact.length || n.length !== 4 ? [] : fleet.filter((v) => plateKey(v.plate).endsWith(n));
    return tail.length === 1 ? tail : exact;
  };
  const cars = [...new Map(nums.flatMap(byPlate).map((v) => [v.id, v])).values()];
  if (cars.length) return { key: 'company', cars, plate: null };
  const words = [UNKNOWN.test(rest) && 'unknown', PRIVATE.test(rest) && 'private', COMPANY.test(rest) && 'company'].filter(Boolean);
  const byNum = m ? COST_OPTS[Number(m[1]) - 1].key : null;
  const key = byNum ? (words.length && !words.includes(byNum) ? null : byNum) : words.length === 1 ? words[0] : null;
  return { key, cars: [], plate: nums.find((n) => n.length >= 3) || null };
}
