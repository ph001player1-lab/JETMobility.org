/**
 * Правила рабочего дня — «🪪 Персонал» → «⚙ Правила» (меняют владелец и админ).
 *
 *   - рабочий день: с dayFrom до dayTo (по умолчанию 10:00–19:00, время Пхукета);
 *   - переработка — часы сверх overtimeHours в день (по умолчанию 9);
 *   - выезд до начала или после конца рабочего дня — отдельной строкой «вне рабочего времени»
 *     в отчёте Диспетчера ⑥ («🚚 Логистика»).
 * Рабочий день нужен и «Показателям»: загрузка 100 % = весь рабочий день.
 */
import * as db from './db.js';
import { HttpError } from './http.js';

const KEY = 'team.rules';
export const RULE_DEFAULTS = Object.freeze({ dayFrom: '10:00', dayTo: '19:00', overtimeHours: 9 });
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** «10:30» → 630 (минут от полуночи) */
export const minutesOf = (hhmm) => {
  const m = TIME_RE.exec(String(hhmm || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** Текущие правила: { dayFrom, dayTo, overtimeHours, dayHours } */
export function teamRules() {
  let saved = {};
  try { saved = JSON.parse(db.getSetting(KEY) || '{}') || {}; } catch { saved = {}; }
  const r = { ...RULE_DEFAULTS };
  if (minutesOf(saved.dayFrom) !== null) r.dayFrom = saved.dayFrom;
  if (minutesOf(saved.dayTo) !== null) r.dayTo = saved.dayTo;
  if (minutesOf(r.dayTo) <= minutesOf(r.dayFrom)) { r.dayFrom = RULE_DEFAULTS.dayFrom; r.dayTo = RULE_DEFAULTS.dayTo; }
  const ot = Number(saved.overtimeHours);
  if (Number.isFinite(ot) && ot >= 1 && ot <= 16) r.overtimeHours = ot;
  return { ...r, dayHours: Math.round(((minutesOf(r.dayTo) - minutesOf(r.dayFrom)) / 60) * 100) / 100 };
}

/** Сохранить: { dayFrom, dayTo, overtimeHours } — что передали; ошибки — HttpError 400 */
export function saveTeamRules(body = {}) {
  const cur = teamRules();
  const next = { dayFrom: cur.dayFrom, dayTo: cur.dayTo, overtimeHours: cur.overtimeHours };
  if (body.dayFrom !== undefined) {
    if (minutesOf(body.dayFrom) === null) throw new HttpError(400, 'bad_time');
    next.dayFrom = body.dayFrom;
  }
  if (body.dayTo !== undefined) {
    if (minutesOf(body.dayTo) === null) throw new HttpError(400, 'bad_time');
    next.dayTo = body.dayTo;
  }
  if (minutesOf(next.dayTo) <= minutesOf(next.dayFrom)) throw new HttpError(400, 'bad_day');
  if (body.overtimeHours !== undefined) {
    // «8,5» — это 8.5 (запятая — десятичная)
    const ot = Number(String(body.overtimeHours).replace(',', '.'));
    if (!Number.isFinite(ot) || ot < 1 || ot > 16) throw new HttpError(400, 'bad_overtime');
    next.overtimeHours = Math.round(ot * 2) / 2;
  }
  db.setSetting(KEY, JSON.stringify(next));
  return teamRules();
}

/** Время Пхукета «ЧЧ:ММ» → вне рабочего дня? */
export function offHours(iso, rules = teamRules()) {
  const d = new Date(Date.parse(iso) + 7 * 3600000);
  const min = d.getUTCHours() * 60 + d.getUTCMinutes();
  return min < minutesOf(rules.dayFrom) || min >= minutesOf(rules.dayTo);
}
