/**
 * ============================================================================
 * Внешние парковки
 * ============================================================================
 * Техника наша и сдаётся клиентам как обычно, но стоит не у офиса, а у
 * знакомого (обычно он ею пользуется). Когда её арендуют, знакомый отдаёт
 * её клиенту или курьеру. Мест несколько: название, кто отвечает, телефон,
 * ссылка на карту и за сколько часов его предупредить, чтобы вернул технику.
 * Где стоит техника, когда свободна, — поле parking_id в карточке
 * (fleetStore.js; пусто — у офиса компании).
 * ============================================================================
 */

import * as db from './db.js';
// Колонка parking_id у техники создаётся там — до запросов ниже
import './fleetStore.js';

db.raw.exec(`
  CREATE TABLE IF NOT EXISTS parkings (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    person      TEXT,
    phone       TEXT,
    map_url     TEXT,
    note        TEXT,
    in_use      INTEGER NOT NULL DEFAULT 1,
    lead_hours  INTEGER NOT NULL DEFAULT 24,
    archived    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    updated_by  TEXT
  );
`);

const q = {
  all: db.raw.prepare('SELECT * FROM parkings ORDER BY archived, name COLLATE NOCASE'),
  one: db.raw.prepare('SELECT * FROM parkings WHERE id = ?'),
  insert: db.raw.prepare(`INSERT INTO parkings (name, person, phone, map_url, note, in_use, lead_hours, created_at, updated_at, updated_by)
    VALUES (:name, :person, :phone, :map_url, :note, :in_use, :lead_hours, :at, :at, :by)`),
  update: db.raw.prepare(`UPDATE parkings SET name = :name, person = :person, phone = :phone, map_url = :map_url, note = :note,
    in_use = :in_use, lead_hours = :lead_hours, updated_at = :at, updated_by = :by WHERE id = :id`),
  archive: db.raw.prepare('UPDATE parkings SET archived = ?, updated_at = ?, updated_by = ? WHERE id = ?'),
  vehicles: db.raw.prepare('SELECT COUNT(*) n FROM fleet_vehicles WHERE parking_id = ?')
};

export class ParkingError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || null;

const view = (r) => (r ? {
  id: r.id, name: r.name, person: r.person || '', phone: r.phone || '', mapUrl: r.map_url || '', note: r.note || '',
  inUse: Boolean(r.in_use), leadHours: r.lead_hours, archived: Boolean(r.archived), updatedAt: r.updated_at, updatedBy: r.updated_by || ''
} : null);

/** Все места (сначала действующие); archived — убранные из списка (у техники уже не выбрать) */
export const listParkings = () => q.all.all().map(view);
export const getParking = (id) => view(q.one.get(Number(id) || 0));

/** Место → { id, name, … } по id; кэш на один запрос — Map */
export function parkingMap() {
  return new Map(q.all.all().map((r) => [r.id, view(r)]));
}

/** Добавить или изменить место: { id?, name, person, phone, mapUrl, note, inUse, leadHours } */
export function saveParking(input, by) {
  const name = text(input.name, 60);
  if (!name) throw new ParkingError('name_required');
  const mapUrl = text(input.mapUrl, 300);
  if (mapUrl && !/^https:\/\//i.test(mapUrl)) throw new ParkingError('bad_map_url');
  const hours = Math.round(Number(String(input.leadHours ?? '').replace(',', '.')));
  const row = {
    name, person: text(input.person, 60), phone: text(input.phone, 40), map_url: mapUrl, note: text(input.note, 500),
    in_use: input.inUse === false || input.inUse === 'false' || input.inUse === 0 ? 0 : 1,
    lead_hours: Number.isFinite(hours) && hours >= 0 && hours <= 24 * 14 ? hours : 24,
    at: new Date().toISOString(), by
  };
  if (input.id) {
    const old = q.one.get(Number(input.id) || 0);
    if (!old) throw new ParkingError('not_found');
    q.update.run({ ...row, id: old.id });
    console.log(`Parking «${name}» (#${old.id}) updated by ${by}`);
    return getParking(old.id);
  }
  const info = q.insert.run(row);
  console.log(`Parking «${name}» added by ${by}`);
  return getParking(Number(info.lastInsertRowid));
}

/** Убрать место из списка (или вернуть). Пока у места есть техника — нельзя */
export function archiveParking(id, archived, by) {
  const old = q.one.get(Number(id) || 0);
  if (!old) throw new ParkingError('not_found');
  if (archived && q.vehicles.get(old.id).n) throw new ParkingError('has_vehicles');
  q.archive.run(archived ? 1 : 0, new Date().toISOString(), by, old.id);
  console.log(`Parking «${old.name}» ${archived ? 'archived' : 'restored'} by ${by}`);
}
