/**
 * ============================================================================
 * Журнал «📚 Правил компании»: кто, когда и что поменял (база знаний, расчётный
 * час, доставка, скидки, предоплата). Сотрудникам и агентам по нему видна пометка
 * «🆕 правило изменилось» — пока они не открыли вкладку после изменения.
 * ============================================================================
 */
import * as db from './db.js';

export const RULE_SECTIONS = ['rent', 'delivery', 'money', 'agents', 'other'];
const LIMIT = 40;

let Q = null;
const q = () => Q || (Q = {
  add: db.raw.prepare('INSERT INTO rules_log (at, by_email, by_name, section, title, what) VALUES (?, ?, ?, ?, ?, ?)'),
  last: db.raw.prepare('SELECT * FROM rules_log ORDER BY id DESC LIMIT ?')
});

/** Записать изменение правила: section — раздел, title — что за правило, what — что поменяли (коротко) */
export function logRule(staff, section, title, what = '') {
  const sec = RULE_SECTIONS.includes(section) ? section : 'other';
  q().add.run(new Date().toISOString(), staff?.email || null, staff?.name || staff?.email || null, sec,
    String(title || '').slice(0, 160), String(what || '').slice(0, 400) || null);
}

/** Последние изменения (новые сверху) */
export function rulesLog(limit = LIMIT) {
  return q().last.all(limit).map((r) => ({ id: r.id, at: r.at, by: r.by_name || r.by_email || '', email: r.by_email || '', section: r.section, title: r.title, what: r.what || '' }));
}
