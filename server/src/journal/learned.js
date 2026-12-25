/**
 * ============================================================================
 * 📖 Словарь отчётов: как применить и чему научиться (решение владельца 25.12)
 * ============================================================================
 * Код без ИИ и без базы. Правила хранит и считает dictionary.js, здесь — две вещи:
 *
 * 1. apply() — после обычного разбора дочитать пустые поля по выученным правилам. То, что разбор уже прочёл, словарь
 *    не меняет никогда. Какие правила сработали — в fields.learned (их номера).
 * 2. lessonsOf() — чему учит отчёт с верным ответом: значение в ответе есть, разбор его не нашёл, а в тексте оно стоит
 *    в одной понятной строке. Значит, запоминаем форму этой строки.
 *
 * Правило: { id, kind, scope, field, pattern, pos }
 *   kind   'label' — подпись строки («left amount deposit: 500 usd»); 'line' — вся форма строки
 *          («date: {D} - {D}, at: {T}»); 'first' — первая строка отчёта, field — вид операции
 *   scope  'go' — брони, выдачи, продления, оплаты; 'back' — возврат и забор (деньги там идут в другую сторону);
 *          'swap' — замены; 'any' — для вида отчёта
 *   field  dFrom, dTo, km, fuel, deposit, rent, delivery или вид операции
 *   pos    какое по счёту значение нужного типа в строке (0 — первое)
 * ============================================================================
 */
import { parsePlain, reportDate, parseNumber, amountsIn, labelOf } from './parse.js';
import { plainText } from '../util.js';
import { moneyKeys, moneyOf } from '../reportRecord.js';
import { isBack } from '../reportProof.js';

const SWAP = new Set(['changed', 'change_task']);
export const scopeOf = (kind) => (isBack(kind) ? 'back' : SWAP.has(kind) ? 'swap' : 'go');
const DATE_KINDS = new Set(['booking', 'issue', 'extension', 'changed', 'change_task']);
const MONEY_FIELDS = ['deposit', 'rent', 'delivery'];
export const FIELDS = ['dFrom', 'dTo', 'km', 'fuel', ...MONEY_FIELDS];
const TYPE_OF = { dFrom: 'D', dTo: 'D', km: 'N', fuel: 'P', deposit: 'M', rent: 'M', delivery: 'M' };

/* ------------------------------------------------------------ Форма строки */

const CUR = '(?:thb|baht|bath|usdt|usd|rub|gbp|euros?|eur|aud|[$€£฿₽])(?![a-z])';
const DATE = '\\d{1,2}[./]\\d{1,2}[./]\\d{2,4}(?!\\d)|\\d{1,2}[./](?:0?[1-9]|1[0-2])(?![\\d.,/])';
// Порядок важен: телефон, номер машины, время, сумма, дата, проценты, число
const TOKEN = new RegExp([
  '(?<tel>\\+\\d[\\d\\s().-]{7,20}\\d|(?<!\\d)0\\d(?:[\\s-]?\\d){7,8}(?!\\d))',
  '(?<car>#\\s?\\d{2,5}(?!\\d))',
  '(?<T>\\d{1,2}:\\d{2}(?:\\s*[ap]m\\b)?)',
  `(?<M>\\d[\\d.,]*(?:\\s\\d{3}(?!\\d))*\\s*${CUR})`,
  `(?<D>${DATE})`,
  '(?<P>\\d{1,3}\\s*%)',
  '(?<N>\\d[\\d.,]*\\d|\\d)'
].join('|'), 'giu');

/** «Date: 26.12.26 - 2.01.27, at: 16:00» → { shape: 'date: {D} - {D}, at: {T}', tokens: [{ type, raw }] } */
export function shapeOf(line) {
  const tokens = [];
  const shape = String(line || '').toLowerCase().replace(/[\p{Extended_Pictographic}️*_~]/gu, ' ').replace(/@\S+/g, '@')
    .replace(TOKEN, (raw, ...rest) => {
      const type = Object.entries(rest.at(-1)).find(([, v]) => v !== undefined)[0];
      tokens.push({ type, raw });
      return `{${type}}`;
    })
    .replace(/\s+/g, ' ').trim();
  return { shape, tokens };
}

/** Подпись строки: «Left amount: deposit (500 usd/ 400 euro)» → «left amount: deposit» — слова до первого значения */
export function labelPart(line) {
  const { shape } = shapeOf(line);
  const label = shape.split('{')[0].replace(/[\s:;=(–—-]+$/u, '').trim();
  return /\p{L}{3}/u.test(label) && label.length <= 40 && label.split(' ').length <= 5 ? label : null;
}

/** Значение поля из куска строки; не подходит — null */
function valueOf(field, raw, ref) {
  if (field === 'dFrom' || field === 'dTo') return reportDate(raw, ref);
  if (field === 'km') { const n = parseNumber(raw); return n >= 100 && n < 1000000 ? n : null; }
  if (field === 'fuel') { const n = parseInt(raw, 10); return n >= 0 && n <= 100 ? n : null; }
  const a = amountsIn(raw)[0];
  return a && a.amount > 0 ? a : null;
}
const sameValue = (field, a, b) => (MONEY_FIELDS.includes(field) ? Boolean(a && b) && a.amount === b.amount && a.currency === b.currency : a === b);

/** Что в разборе уже есть: { dFrom, dTo, km, fuel, deposit, rent, delivery } */
export function valuesOf(parsed) {
  const f = parsed.fields || {};
  const out = { dFrom: f.from || null, dTo: f.to || null, km: f.mileage?.[0]?.km || null, fuel: f.fuel?.length ? f.fuel[0].percent : null };
  for (const [k, keys] of moneyKeys(parsed.kind)) out[k] = moneyOf(f, keys, isBack(parsed.kind));
  return out;
}
// Возврат и забор закрывают аренду днём отчёта — даты в них не дочитываем
const wants = (field, kind) => (field === 'dFrom' || field === 'dTo' ? DATE_KINDS.has(kind) : true);

const linesOf = (text) => plainText(text).split('\n').map((l) => l.trim()).filter(Boolean);
const NOT_REPORT = new Set(['note', 'media', 'question', 'shift_start', 'shift_end']);

/* ------------------------------------------------------------ Применить */

/** Строка подходит под правило? → нужный кусок строки или null */
function hit(rule, line) {
  if (rule.kind === 'label') { if (labelPart(line) !== rule.pattern) return null; } else if (shapeOf(line).shape !== rule.pattern) return null;
  return shapeOf(line).tokens.filter((t) => t.type === TYPE_OF[rule.field])[rule.pos]?.raw || null;
}

/** Значение по правилу в этом отчёте: { value, line } или null. Две разные подходящие строки — не угадываем */
export function readBy(rule, lines, ref) {
  const found = [];
  for (const line of lines.slice(1)) {
    const raw = hit(rule, line);
    const value = raw ? valueOf(rule.field, raw, ref) : null;
    if (value !== null && !found.some((x) => sameValue(rule.field, x.value, value))) found.push({ value, line });
  }
  return found.length === 1 ? found[0] : null;
}

const firstOf = (lines) => {
  const s = shapeOf(lines[0] || '').shape.replace(/[^\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  return /\p{L}{3}/u.test(s) && s.length <= 30 && s.split(' ').length <= 3 && !/\d/.test(lines[0]) ? s : null;
};
// Похоже на отчёт по шаблону: не меньше двух строк с подписью и цифрой
const looksReport = (lines) => lines.length >= 4 && lines.slice(1).filter((l) => labelOf(l) && /\d/.test(l)).length >= 2;

function put(parsed, field, value, line) {
  const f = parsed.fields;
  if (field === 'dFrom') f.from = value;
  else if (field === 'dTo') f.to = value;
  else if (field === 'km') f.mileage = [{ km: value, plate: null }];
  else if (field === 'fuel') f.fuel = [{ percent: value, plate: null }];
  else {
    const key = moneyKeys(parsed.kind).find(([k]) => k === field)[1][0];
    // Строка с этой суммой уже есть, но без понятной подписи — называем её, а не добавляем вторую
    const at = (f.money || []).find((m) => m.key === 'other' && plainText(m.text || '').trim() === line);
    if (at) { at.key = key; at.amounts = [value]; } else (f.money ||= []).push({ key, label: field, amounts: [value], text: line });
  }
}

/** Разбор, дочитанный словарём. rules — только включённые правила */
export function apply(parsed, text, ref, rules) {
  if (!rules?.length) return parsed;
  const lines = linesOf(text);
  const used = [];
  let out = parsed;
  if (parsed.kind === 'note' && looksReport(lines)) {
    const first = firstOf(lines);
    const rule = first && rules.find((r) => r.kind === 'first' && r.pattern === first);
    if (rule) { out = parsePlain(text, ref, rule.field); used.push(rule.id); }
  }
  if (NOT_REPORT.has(out.kind)) return parsed;
  const have = valuesOf(out);
  const scope = scopeOf(out.kind);
  for (const rule of rules) {
    if (rule.kind === 'first' || rule.scope !== scope || !(rule.field in have) || have[rule.field] !== null || !wants(rule.field, out.kind)) continue;
    // Аренда по частям и вторая машина отчёта: чья это дата, словарь не знает
    if ((rule.field === 'dFrom' || rule.field === 'dTo') && out.fields.blocks?.length) continue;
    const got = readBy(rule, lines, ref);
    if (!got) continue;
    if (rule.field === 'dTo' && have.dFrom && got.value < have.dFrom) continue;
    if (rule.field === 'dFrom' && have.dTo && got.value > have.dTo) continue;
    if (!used.length) out = { ...out, fields: { ...out.fields, money: out.fields.money ? out.fields.money.map((m) => ({ ...m })) : undefined } };
    put(out, rule.field, got.value, got.line);
    have[rule.field] = got.value;
    used.push(rule.id);
  }
  if (!used.length) return parsed;
  if (out.fields.money === undefined) delete out.fields.money;
  out.fields.learned = used;
  return out;
}

/* ------------------------------------------------------------ Научиться */

/**
 * Чему учит отчёт с верным ответом. right — верные значения (recordOf), plain — разбор без словаря.
 * → [{ kind, scope, field, pattern, pos }]. Значения в тексте нет, оно в двух строках или разбор прочёл другое — урока нет
 */
export function lessonsOf(text, ref, right, plain = parsePlain(text, ref)) {
  const lines = linesOf(text);
  const out = [];
  let base = plain;
  if (plain.kind !== right.kind) {
    if (plain.kind !== 'note' || NOT_REPORT.has(right.kind) || !looksReport(lines)) return out;
    const first = firstOf(lines);
    if (!first) return out;
    out.push({ kind: 'first', scope: 'any', field: right.kind, pattern: first, pos: 0 });
    base = parsePlain(text, ref, right.kind);
  }
  if (NOT_REPORT.has(right.kind) || right.parts || base.fields?.blocks?.length) return out;
  const have = valuesOf(base);
  const scope = scopeOf(right.kind);
  for (const field of FIELDS) {
    const want = right[field] ?? null;
    if (want === null || have[field] !== null || !wants(field, right.kind)) continue;
    const places = [];
    for (const line of lines.slice(1)) {
      const { shape, tokens } = shapeOf(line);
      const typed = tokens.filter((t) => t.type === TYPE_OF[field]);
      const pos = typed.findIndex((t) => { const v = valueOf(field, t.raw, ref); return v !== null && sameValue(field, v, want); });
      if (pos >= 0) places.push({ line, shape, pos });
    }
    if (new Set(places.map((p) => p.shape)).size !== 1) continue;
    const { line, shape, pos } = places[0];
    // Строка с посторонними словами (имена, адреса) не повторится — берём только подпись
    if (shape.length <= 60) out.push({ kind: 'line', scope, field, pattern: shape, pos });
    const label = pos === 0 ? labelPart(line) : null;
    if (label) out.push({ kind: 'label', scope, field, pattern: label, pos: 0 });
  }
  return out;
}

export const ruleKey = (r) => [r.kind, r.scope, r.field, r.pattern, r.pos].join('|');

/**
 * Проверить правило на отчёте с верным ответом: 'ok' — дочитал верно, 'bad' — неверно или то, чего нет,
 * null — правило здесь ни при чём
 */
export function judge(rule, text, ref, right, plain = parsePlain(text, ref)) {
  const lines = linesOf(text);
  if (rule.kind === 'first') {
    if (plain.kind !== 'note' || !looksReport(lines) || firstOf(lines) !== rule.pattern) return null;
    return right.kind === rule.field ? 'ok' : 'bad';
  }
  if (plain.kind !== right.kind || scopeOf(right.kind) !== rule.scope || !wants(rule.field, right.kind) || plain.fields?.blocks?.length) return null;
  if (valuesOf(plain)[rule.field] !== null) return null;
  const got = readBy(rule, lines, ref);
  if (!got) return null;
  return right[rule.field] != null && sameValue(rule.field, got.value, right[rule.field]) ? 'ok' : 'bad';
}

/** Все формы строк отчёта — чтобы проверять правило только на тех отчётах, где оно вообще может сработать */
export function patternsOf(text) {
  const lines = linesOf(text);
  const out = new Set();
  const first = firstOf(lines);
  if (first) out.add(`first|${first}`);
  for (const line of lines.slice(1)) {
    out.add(`line|${shapeOf(line).shape}`);
    const label = labelPart(line);
    if (label) out.add(`label|${label}`);
  }
  return out;
}

/** Форма строки, где стоит это значение (для журнала ошибок): 'deposit · received: {M} in cash (deposit)' или null */
export function patternAt(field, value, text, ref) {
  if (!TYPE_OF[field] || value === null || value === undefined) return null;
  for (const line of linesOf(text).slice(1)) {
    const { shape, tokens } = shapeOf(line);
    if (tokens.some((t) => t.type === TYPE_OF[field] && sameValue(field, valueOf(field, t.raw, ref), value))) return shape.slice(0, 80);
  }
  return null;
}
