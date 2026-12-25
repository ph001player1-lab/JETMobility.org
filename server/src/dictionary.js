/**
 * ============================================================================
 * 📖 Словарь, который пополняется сам (решение владельца 25.12)
 * ============================================================================
 * Раз в час и ночью портал берёт все отчёты с верным ответом (reportLibrary.js) и смотрит, чего код в них не прочёл,
 * а верный ответ там есть. Форма такой строки — кандидат в словарь (journal/learned.js). Правило считается заново на всей
 * библиотеке:
 *  - 3 разных отчёта подтвердили и ни один не опроверг — включается; дальше отчёты с такой строкой читает код, без ИИ;
 *  - стало ошибаться (больше 1 из 10) — выключается само;
 *  - код научился читать это сам — правило больше не нужно и уходит;
 *  - выключил человек — остаётся выключенным, пока не включит обратно.
 * Названия моделей («Yamaha Filano» — Yamaha Grand Filano): 3 проверенных отчёта с этим названием и госномером.
 * Словарь только дочитывает пустое: то, что код прочёл, он не меняет, доходы и расходы сам не заводит.
 * ============================================================================
 */
import * as db from './db.js';
import { nowIso } from './util.js';
import { parsePlain, setLearned } from './journal/parse.js';
import { apply, lessonsOf, judge, patternsOf, ruleKey } from './journal/learned.js';
import { recordOf } from './reportRecord.js';
import { trustedRows, REPORT_KINDS } from './reportLibrary.js';
import { listVehicles, keyOf } from './fleetStore.js';
import { modelKey, sameModelPlain, setModelNames, invalidateStatuses } from './vehicleStatus.js';

export const MIN_OK = 3;
const MAX_BAD = 0.1;

let Q = null;
const q = () => Q || (Q = {
  all: db.raw.prepare('SELECT * FROM learned_rules ORDER BY id'),
  one: db.raw.prepare('SELECT * FROM learned_rules WHERE id = ?'),
  add: db.raw.prepare(`INSERT INTO learned_rules (key, kind, scope, field, pattern, pos, ok, bad, used, state, examples, created_at, changed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  set: db.raw.prepare('UPDATE learned_rules SET ok = ?, bad = ?, used = ?, state = ?, examples = ?, changed_at = ? WHERE id = ?'),
  off: db.raw.prepare('UPDATE learned_rules SET state = ?, off_by = ?, changed_at = ? WHERE id = ?'),
  drop: db.raw.prepare('DELETE FROM learned_rules WHERE id = ?'),
  msg: db.raw.prepare('SELECT data FROM wa_messages WHERE id = ?')
});
const parse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };

export const mayWork = (ok, bad) => ok >= MIN_OK && (bad === 0 || bad / (ok + bad) <= MAX_BAD);

/** Подключить включённые правила к разбору отчётов и к сравнению моделей */
export function loadDictionary() {
  const on = q().all.all().filter((r) => r.state === 'on');
  const reading = on.filter((r) => r.kind !== 'model');
  setLearned(reading.length ? (parsed, text, ref) => apply(parsed, text, ref, reading) : null);
  const names = new Map();
  for (const r of on.filter((x) => x.kind === 'model')) names.set(r.pattern, (names.get(r.pattern) || new Set()).add(r.field));
  setModelNames(names);
  invalidateStatuses();
  return { rules: reading.length, models: names.size };
}

const nameOf = (v) => v.clientModel || `${v.brand} ${v.model}`.trim();

/** Чему учат отчёты: Map ключ → { правило, ok: Set(id), bad: Set(id) } */
function study(rows) {
  const found = new Map();
  const seen = [];
  const vehicles = new Map(listVehicles().map((v) => [keyOf(v.plate), v]));
  for (const row of rows) {
    if (!REPORT_KINDS.includes(row.kind)) continue;
    const data = parse(row.data, {});
    // Ответ автора дописан отдельно: в самом отчёте этого не было
    if (!data.analystAdd) {
      const ref = new Date(row.ts);
      const right = recordOf(row);
      const plain = parsePlain(row.text, ref);
      seen.push({ id: row.id, text: row.text, ref, right, plain, has: patternsOf(row.text) });
      for (const r of lessonsOf(row.text, ref, right, plain)) if (!found.has(ruleKey(r))) found.set(ruleKey(r), { ...r, ok: new Set(), bad: new Set() });
    }
    // Одна машина с моделью и номером из парка: как её назвали
    const own = (data.plates || []).filter((p) => p.role === 'main');
    const v = own.length === 1 && own[0].model ? vehicles.get(keyOf(own[0].plate)) : null;
    const said = v ? modelKey(own[0].model) : '';
    if (!v || said.length < 4 || said.length > 24 || !/^\p{L}/u.test(said) || sameModelPlain(own[0].model, [`${v.brand} ${v.model}`, v.clientModel, v.model].filter(Boolean))) continue;
    const r = { kind: 'model', scope: 'any', field: modelKey(nameOf(v)), pattern: said, pos: 0 };
    const at = found.get(ruleKey(r)) || { ...r, ok: new Set(), bad: new Set() };
    found.set(ruleKey(r), at);
    at.ok.add(row.id);
  }
  for (const r of found.values()) {
    if (r.kind === 'model') continue;
    for (const x of seen) {
      if (!x.has.has(`${r.kind}|${r.pattern}`)) continue;
      const verdict = judge(r, x.text, x.ref, x.right, x.plain);
      if (verdict) r[verdict].add(x.id);
    }
  }
  return found;
}

/** Пересчитать словарь: { on: [], off: [], learning: n } — что включилось и что выключилось */
export function rebuildDictionary() {
  const rows = trustedRows();
  const found = study(rows);
  const used = new Map();
  for (const row of rows) for (const id of parse(row.data, {}).fields?.learned || []) used.set(id, (used.get(id) || 0) + 1);
  const out = { on: [], off: [], learning: 0 };
  const now = nowIso();
  const old = new Map(q().all.all().map((r) => [r.key, r]));
  db.transaction(() => {
    for (const [key, r] of found) {
      const was = old.get(key);
      old.delete(key);
      const works = mayWork(r.ok.size, r.bad.size);
      const state = was?.off_by ? 'off' : works ? 'on' : ['on', 'off'].includes(was?.state) ? 'off' : 'learning';
      const ids = JSON.stringify({ ok: [...r.ok].slice(0, 5), bad: [...r.bad].slice(0, 5) });
      if (!was) q().add.run(key, r.kind, r.scope, r.field, r.pattern, r.pos, r.ok.size, r.bad.size, 0, state, ids, now, now);
      else q().set.run(r.ok.size, r.bad.size, used.get(was.id) || 0, state, ids, was.state === state ? was.changed_at : now, was.id);
      if (state === 'on' && was?.state !== 'on') out.on.push(r);
      if (state === 'off' && was?.state === 'on') out.off.push(r);
      if (state === 'learning') out.learning += 1;
    }
    // Больше никто не подтверждает: код читает это сам или запись исправили
    for (const was of old.values()) if (!was.off_by) q().drop.run(was.id);
  });
  loadDictionary();
  for (const r of out.on) console.log(`Dictionary: on — ${r.kind} ${r.field}: ${r.pattern} (${r.ok.size} reports)`);
  for (const r of out.off) console.log(`Dictionary: off — ${r.kind} ${r.field}: ${r.pattern} (right ${r.ok.size}, wrong ${r.bad.size})`);
  return out;
}

/** Владелец или админ выключил правило или вернул его */
export function switchRule(id, on, staff) {
  const r = q().one.get(Number(id) || 0);
  if (!r) return null;
  if (on) q().off.run(mayWork(r.ok, r.bad) ? 'on' : 'learning', null, nowIso(), r.id);
  else q().off.run('off', staff.name || staff.email, nowIso(), r.id);
  loadDictionary();
  return q().one.get(r.id);
}

/** Для портала: у названий моделей — как написали в отчёте (said) и как машина называется в «Парке» (real) */
export function dictionaryRules() {
  const names = new Map(listVehicles().map((v) => [modelKey(nameOf(v)), nameOf(v)]));
  const saidIn = (r) => {
    for (const id of parse(r.examples, {}).ok || []) {
      const p = (parse(q().msg.get(id)?.data, {}).plates || []).find((x) => x.model && modelKey(x.model) === r.pattern);
      if (p) return p.model;
    }
    return r.pattern;
  };
  return q().all.all().map((r) => ({ id: r.id, kind: r.kind, scope: r.scope, field: r.field, pattern: r.pattern,
    ...(r.kind === 'model' ? { said: saidIn(r), real: names.get(r.field) || r.field } : {}),
    ok: r.ok, bad: r.bad, used: r.used, state: r.state, offBy: r.off_by || null, at: r.changed_at }));
}
