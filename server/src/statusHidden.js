/**
 * ============================================================================
 * Удалённые статусы (аренда, бронь, ремонт — админ удалил с причиной)
 * ============================================================================
 * Здесь только хранение (без логики карточек — её модуль dealDelete.js): что скрыто и почему.
 * События портала отменяются как обычно (undone_at); отчёты группы и записи ремонта в журнале
 * «Парка» не трогаем — они скрыты отсюда: «group:<id сообщения>:<госномер>», «log:<id записи>».
 * Таблица маленькая — читаем при каждой сборке статусов
 * ============================================================================
 */

import * as db from './db.js';

let Q = null;
const q = () => Q || (Q = {
  all: db.raw.prepare('SELECT * FROM status_deletes ORDER BY id'),
  add: db.raw.prepare(`INSERT INTO status_deletes (card_kind, card_no, plate_key, plate, date_from, date_to, client, reason, refs, by_email, by_name, at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  ofPlate: db.raw.prepare('SELECT * FROM status_deletes WHERE plate_key = ? ORDER BY id DESC LIMIT ?')
});

const refsOf = (row) => { try { const x = JSON.parse(row.refs || '[]'); return Array.isArray(x) ? x : []; } catch { return []; } };

/** Скрытые записи: отчёты группы и записи ремонта (события портала — через undone_at) */
export function hiddenRefs() {
  const out = new Set();
  for (const r of q().all.all()) for (const ref of refsOf(r)) if (!String(ref).startsWith('portal:')) out.add(String(ref));
  return out;
}

/** Записать удаление: что скрыто, кто, почему */
export function addStatusDelete(x, staff, now = Date.now()) {
  const info = q().add.run(x.kind, x.no || null, x.plateKey, x.plate || null, x.from || null, x.to || null, x.client || null,
    x.reason, JSON.stringify(x.refs || []), staff?.email || null, staff?.name || staff?.email || null, new Date(now).toISOString());
  return Number(info.lastInsertRowid);
}

/** Удалённые карточки техники (новые сверху) — список «Удалённые» в карточке техники */
export const deletesOfPlate = (plateKey, limit = 20) => q().ofPlate.all(String(plateKey || ''), limit).map((r) => ({
  id: r.id, kind: r.card_kind, no: r.card_no || '', from: r.date_from, to: r.date_to, client: r.client || '', reason: r.reason, by: r.by_name || r.by_email || '', at: r.at
}));
