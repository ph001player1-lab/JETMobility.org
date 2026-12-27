/**
 * ============================================================================
 * «Клиент заплатил?» — вопрос бухгалтеру о старом долге клиента (решение владельца 27.12)
 * ============================================================================
 * Одно сообщение по-тайски в финансовую группу, с отметкой @, в рабочее время. Три ответа: заплатил / не заплатил / не знаю —
 * номером или словами. Ответ виден рядом с долгом: «Финансы» → «Долги клиентов».
 * Сам долг и деньги от ответа не меняются: долг закрывает только запись об оплате.
 * Долг закрыли раньше (внесли оплату) — вопрос не задаётся и не напоминается.
 * Имени и телефона клиента в сообщении нет: машина, даты, сумма и день отчёта.
 *
 * Ставит вопрос в очередь `queueDebtAsk(id)`; отправка, напоминания и приём ответа — analystQuestions.js (вид `debt`).
 * ============================================================================
 */
import * as db from './db.js';
import { nowIso } from './util.js';
import { openDebts, currentRates } from './finance.js';
import { listVehicles } from './fleetStore.js';
import { plateKey } from './fleet.js';

const KEY = (id) => `debt:${id}`;
const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const num = (n) => Number(n).toLocaleString('en-US');
const dmy = (day) => `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;

export const DEBT_OPTS = [
  { key: 'paid', label: 'จ่ายแล้ว (ช่วยแจ้งวันที่ ยอดเงิน และบัญชีที่รับเงินด้วยค่ะ)' },
  { key: 'unpaid', label: 'ยังไม่จ่าย' },
  { key: 'unknown', label: 'ไม่ทราบ' }
];

/** Долг по отчёту ещё открыт? → строка из «Долгов клиентов» или null */
export const debtOf = (id, now = Date.now()) => openDebts(currentRates().rates, now, () => '').find((x) => x.id === id) || null;

/** Поставить вопрос о долге в очередь. id — отчёт группы, в котором написан остаток. false — долга нет или уже спрашивали */
export function queueDebtAsk(id, now = Date.now()) {
  const debt = debtOf(id, now);
  const row = debt && db.raw.prepare('SELECT ts, data FROM wa_messages WHERE id = ?').get(id);
  if (!row) return false;
  const f = parse(row.data).fields || {};
  const plate = debt.plates[0];
  const v = listVehicles().find((x) => plateKey(x.plate) === plateKey(plate));
  // Остаток в той валюте, в какой его ждут; часть уже заплатили — тогда только баты
  const left = (f.money || []).find((m) => m.key === 'left')?.amounts || [];
  const cur = left.length === 1 && left[0].currency !== 'THB' && Math.abs(left[0].amount * (currentRates().rates[left[0].currency] || 0) - debt.amount) <= debt.amount * 0.05 ? left[0] : null;
  const data = { kind: 'debt', fin: true, prio: -1, msg: id, plate, what: [v?.clientModel || v?.model, `#${plate}`].filter(Boolean).join(' '),
    from: f.from || null, to: f.to || null, day: debt.ts, thb: debt.amount, cur, money: debt.amount };
  return db.raw.prepare(`INSERT INTO analyst_questions (at, key, deal, msg_id, plate, fresh, question, state, data) VALUES (?, ?, ?, ?, ?, 0, ?, 'queued', ?)
    ON CONFLICT(key) DO NOTHING`).run(nowIso(), KEY(id), KEY(id), id, plate, debtText(data), JSON.stringify(data)).changes > 0;
}

const bangkok = (ts) => new Date(Date.parse(ts) + 7 * 3600000).toISOString().slice(0, 10);

/** Текст вопроса — по-тайски (бухгалтер), без метки [portal …] */
export function debtText(d) {
  const sum = d.cur ? `${num(d.cur.amount)} ${d.cur.currency} (≈ ${num(d.thb)} บาท)` : `${num(d.thb)} บาท`;
  return [`${d.tag ? `@${d.tag.at} ` : ''}💰 ลูกค้าจ่ายเงินที่ค้างแล้วหรือยังคะ?`,
    `🚗 ${d.what}${d.from && d.to ? ` · เช่า ${dmy(d.from)} – ${dmy(d.to)}` : ''}`,
    `ค้างจ่าย ${sum} ตามรายงานวันที่ ${dmy(bangkok(d.day))}`,
    ...DEBT_OPTS.map((o, i) => `${i + 1}. ${o.label}`),
    'ตอบกลับข้อความนี้เป็นตัวเลข หรือพิมพ์อธิบายได้เลยค่ะ'].join('\n');
}

const UNKNOWN = /(?:ยัง)?ไม่ทราบ|ไม่รู้|ไม่แน่ใจ|\b(?:don'?t|do not) know\b|\bnot sure\b|\bno idea\b|не знаю/i;
const UNPAID = /ยังไม่|ไม่ได้(?:จ่าย|โอน|รับ)|ไม่จ่าย|\b(?:not|never|hasn'?t|didn'?t)\b[^\n]{0,20}\b(?:pa(?:y|id)|receiv\w*|transfer\w*)|\bunpaid\b|не (?:заплатил|платил|оплатил|оплачен)/i;
const PAID = /จ่ายแล้ว|โอนแล้ว|ชำระแล้ว|ได้รับ(?:เงิน)?แล้ว|รับ(?:เงิน)?แล้ว|จ่ายครบ|\bpaid\b|\breceived\b|заплатил|оплатил|оплачен/i;

/** Ответ → 'paid' | 'unpaid' | 'unknown' | null (не понятно — спросить ИИ или переспросить) */
export function readDebtAnswer(text) {
  const t = String(text || '').trim();
  // «ยังไม่ทราบ» — это «не знаю», а не «ещё не…»; «not paid» — не «paid»
  const rest = t.replace(UNKNOWN, ' ');
  const words = [UNKNOWN.test(t) && 'unknown', UNPAID.test(rest) && 'unpaid', PAID.test(rest.replace(UNPAID, ' ')) && 'paid'].filter(Boolean);
  // «1», «2 ค่ะ», «1. 05.11 32000» — номер ответа; «3 พ.ย. …», «10 000», «1 000» — нет
  const m = t.match(/^(?:ข้อ\s*)?([1-3])(?:\s*[.):,]?\s*(?:นะ)?(?:ค่ะ|คะ|ครับ)?\s*$|\s*[.):,]\s+|\s+(?=\d)(?!\d{3}(?!\d)))/);
  const byNum = m ? DEBT_OPTS[Number(m[1]) - 1].key : null;
  if (byNum) return words.length && !words.includes(byNum) ? null : byNum;
  return words.length === 1 ? words[0] : null;
}
