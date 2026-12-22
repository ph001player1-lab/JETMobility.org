/**
 * «Две брони — деньги обе» (решение владельца 22.12): повтор отчёта о предоплате на другой машине обычно перенос
 * (finance.js → prepayRepeatOf), но сотрудник ответил Аналитику «клиенту нужны обе машины» или владелец отменил
 * снятие брони Аналитиком — тогда второй отчёт — своя бронь, его предоплата снова в доходе.
 * Отдельный модуль без зависимостей: его зовут и деньги, и Аналитик
 */
import * as db from './db.js';

const PREFIX = 'prepay:separate:';
let stamp = 0;

/** Отметить (или снять) второй отчёт пары как отдельную бронь */
export function markPrepaySeparate(id, on = true) {
  if (!id) return;
  if (on) db.raw.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(`${PREFIX}${id}`, new Date().toISOString());
  else db.raw.prepare('DELETE FROM settings WHERE key = ?').run(`${PREFIX}${id}`);
  stamp++;
}

/** id отчётов, отмеченных отдельной бронью */
export function separateIds() {
  try {
    return new Set(db.raw.prepare('SELECT key FROM settings WHERE key LIKE ?').all(`${PREFIX}%`).map((r) => r.key.slice(PREFIX.length)));
  } catch {
    return new Set();
  }
}

/** Меняется при каждой отметке: кэш пар пересобрать */
export const separateStamp = () => stamp;
