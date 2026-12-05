/**
 * ============================================================================
 * Локальная база бота (SQLite, файл /data/kokon.db в Docker-томе)
 * ============================================================================
 * Здесь живёт то, что нужно боту для работы: заявки, состояние диалогов,
 * настройки (например, какая Telegram-группа — рабочая). Позже заявки будут
 * дублироваться в Google Sheets, чтобы их видели люди.
 * ============================================================================
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

fs.mkdirSync(config.dataDir, { recursive: true });

const db = new DatabaseSync(path.join(config.dataDir, 'kokon.db'));

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    chat_id    TEXT PRIMARY KEY,
    state      TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS requests (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at       TEXT NOT NULL,
    channel          TEXT NOT NULL,
    client_chat_id   TEXT,
    client_name      TEXT,
    client_phone     TEXT,
    vehicle_type     TEXT,
    date_from        TEXT,
    date_to          TEXT,
    comment          TEXT,
    status           TEXT NOT NULL DEFAULT 'new',
    taken_by_id      TEXT,
    taken_by_name    TEXT,
    taken_at         TEXT,
    declined_by      TEXT NOT NULL DEFAULT '',
    staff_chat_id    TEXT,
    staff_message_id INTEGER
  );
`);

// Уже обработанные вебхуки (защита от повторной доставки)
db.exec(`
  CREATE TABLE IF NOT EXISTS processed_events (
    key          TEXT PRIMARY KEY,
    processed_at TEXT NOT NULL
  );
`);

// Сайт сотрудников: коды входа из писем и сессии (храним только хэши)
db.exec(`
  CREATE TABLE IF NOT EXISTS login_codes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    email      TEXT NOT NULL,
    code_hash  TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    attempts   INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS login_codes_email ON login_codes (email);

  CREATE TABLE IF NOT EXISTS staff_sessions (
    token_hash TEXT PRIMARY KEY,
    email      TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
`);

// Кто и когда менял фото и описания моделей через сайт сотрудников
db.exec(`
  CREATE TABLE IF NOT EXISTS catalog_changes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    model      TEXT NOT NULL,
    field      TEXT NOT NULL,
    old_value  TEXT,
    new_value  TEXT,
    by_email   TEXT NOT NULL,
    by_name    TEXT
  );
  CREATE INDEX IF NOT EXISTS catalog_changes_model ON catalog_changes (model);
`);

// Трафик сайтов и вебхуков по журналу Caddy (traffic.js): по дням Бангкока
db.exec(`
  CREATE TABLE IF NOT EXISTS web_traffic (
    day          TEXT NOT NULL,
    host         TEXT NOT NULL,
    category     TEXT NOT NULL,
    requests     INTEGER NOT NULL DEFAULT 0,
    bytes_out    INTEGER NOT NULL DEFAULT 0,
    bytes_in     INTEGER NOT NULL DEFAULT 0,
    bot_requests INTEGER NOT NULL DEFAULT 0,
    bot_bytes    INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, host, category)
  );
`);

// Рабочая группа WhatsApp (journal/): сообщения и разбор, фото, история статусов WS
db.exec(`
  CREATE TABLE IF NOT EXISTS wa_messages (
    id          TEXT PRIMARY KEY,
    source      TEXT NOT NULL,
    ts          TEXT NOT NULL,
    author      TEXT NOT NULL,
    author_name TEXT,
    text        TEXT NOT NULL DEFAULT '',
    media_count INTEGER NOT NULL DEFAULT 0,
    quoted_id   TEXT,
    album_id    TEXT,
    kind        TEXT NOT NULL,
    status      TEXT NOT NULL,
    data        TEXT,
    parser      INTEGER NOT NULL DEFAULT 0,
    edited_by   TEXT,
    edited_at   TEXT
  );
  CREATE INDEX IF NOT EXISTS wa_messages_ts ON wa_messages (ts);
  CREATE INDEX IF NOT EXISTS wa_messages_kind ON wa_messages (kind, ts);

  CREATE TABLE IF NOT EXISTS wa_message_plates (
    message_id TEXT NOT NULL,
    plate      TEXT NOT NULL,
    role       TEXT NOT NULL,
    PRIMARY KEY (message_id, plate, role)
  );
  CREATE INDEX IF NOT EXISTS wa_message_plates_plate ON wa_message_plates (plate);

  CREATE TABLE IF NOT EXISTS wa_media (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id   TEXT NOT NULL,
    report_id    TEXT,
    file         TEXT NOT NULL,
    mime         TEXT,
    bytes        INTEGER,
    created_at   TEXT NOT NULL,
    sensitive    INTEGER NOT NULL DEFAULT 0,
    delete_after TEXT
  );
  CREATE INDEX IF NOT EXISTS wa_media_message ON wa_media (message_id);
  CREATE INDEX IF NOT EXISTS wa_media_report ON wa_media (report_id);

  CREATE TABLE IF NOT EXISTS ws_car_state (
    car_id     TEXT PRIMARY KEY,
    plate      TEXT,
    signature  TEXT NOT NULL,
    status     TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ws_history (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id  TEXT NOT NULL,
    plate   TEXT,
    at      TEXT NOT NULL,
    status  TEXT NOT NULL,
    seg_from TEXT,
    seg_to   TEXT
  );
  CREATE INDEX IF NOT EXISTS ws_history_plate ON ws_history (plate, at);
`);

/** Прямой доступ к базе для модулей с большим числом своих запросов (journal/) */
export const raw = db;

// Колонки, добавленные после первого запуска: дописываем в существующую базу
const requestColumns = db.prepare('PRAGMA table_info(requests)').all().map((c) => c.name);
for (const [name, type] of [
  ['model', 'TEXT'], ['estimate_thb', 'INTEGER'], ['free_units', 'TEXT'], ['sheet_row', 'INTEGER'], ['lang', 'TEXT'],
  // Откуда пришёл клиент: код реферальной ссылки и домен сайта (вкладка «Маркетинг»)
  ['source_ref', 'TEXT'], ['site_host', 'TEXT'],
  // Ответ клиента боту «откуда вы о нас узнали», если источник не определился
  ['heard_from', 'TEXT'],
  // Ник клиента в Telegram (без телефона менеджер пишет ему по нику или из портала)
  ['client_username', 'TEXT'],
  // Карточка заявки в рабочей группе WhatsApp (на неё отвечают «+», чтобы взять)
  ['wa_group_id', 'TEXT'], ['wa_group_message_id', 'TEXT'],
  // В архиве: убрана из работы админом (в статистике остаётся); кто и когда
  ['archived_at', 'TEXT'], ['archived_by', 'TEXT'],
  // Не дошла до группы: текст ошибки по каналу (для «Обзора»)
  ['wa_post_error', 'TEXT'], ['tg_post_error', 'TEXT'],
  // Вид: null — заявка на аренду; 'question' — клиент просил связаться с менеджером
  ['kind', 'TEXT']
]) {
  if (!requestColumns.includes(name)) db.exec(`ALTER TABLE requests ADD COLUMN ${name} ${type}`);
}

const nowIso = () => new Date().toISOString();

/* --- Настройки --- */

export function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

export function setSetting(key, value) {
  db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, String(value));
}

/* --- Состояние диалога с клиентом --- */

export function getSession(chatId) {
  const row = db.prepare('SELECT state FROM sessions WHERE chat_id = ?').get(String(chatId));
  return row ? JSON.parse(row.state) : null;
}

export function saveSession(chatId, state) {
  db.prepare(`
    INSERT INTO sessions (chat_id, state, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(chat_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at
  `).run(String(chatId), JSON.stringify(state), nowIso());
}

export function clearSession(chatId) {
  db.prepare('DELETE FROM sessions WHERE chat_id = ?').run(String(chatId));
}

/* --- Язык клиента: выбирается один раз и запоминается для чата --- */

export function getChatLanguage(chatKey) {
  return getSetting(`lang:${chatKey}`);
}

export function setChatLanguage(chatKey, lang) {
  setSetting(`lang:${chatKey}`, lang);
}

/* --- Заявки --- */

export function createRequest(data) {
  const result = db.prepare(`
    INSERT INTO requests
      (created_at, channel, client_chat_id, client_name, client_phone, vehicle_type, date_from, date_to, comment,
       model, estimate_thb, free_units, lang, source_ref, site_host, heard_from, kind, client_username)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    nowIso(),
    data.channel,
    data.clientChatId != null ? String(data.clientChatId) : null,
    data.clientName || null,
    data.clientPhone || null,
    data.vehicleType || null,
    data.dateFrom || null,
    data.dateTo || null,
    data.comment || null,
    data.model || null,
    data.estimateThb || null,
    data.freeUnits || null,
    data.lang || null,
    data.sourceRef || null,
    data.siteHost || null,
    data.heardFrom || null,
    data.kind || null,
    data.clientUsername ? String(data.clientUsername).replace(/^@/, '').slice(0, 64) : null
  );
  return getRequest(Number(result.lastInsertRowid));
}

export function getRequest(id) {
  return db.prepare('SELECT * FROM requests WHERE id = ?').get(Number(id)) || null;
}

export function setStaffMessage(id, chatId, messageId) {
  db.prepare('UPDATE requests SET staff_chat_id = ?, staff_message_id = ? WHERE id = ?')
    .run(String(chatId), Number(messageId), Number(id));
}

/**
 * Атомарно закрепляет заявку за сотрудником. Возвращает true, только если
 * заявка была свободна — два человека не могут взять одну заявку.
 */
export function setWaGroupMessage(id, groupId, messageId) {
  db.prepare('UPDATE requests SET wa_group_id = ?, wa_group_message_id = ? WHERE id = ?').run(String(groupId), String(messageId), Number(id));
}

/** Ошибка доставки заявки в группу: channel — 'wa' или 'tg'; null — дошла */
export function setPostError(id, channel, message) {
  const column = channel === 'wa' ? 'wa_post_error' : 'tg_post_error';
  db.prepare(`UPDATE requests SET ${column} = ? WHERE id = ?`).run(message ? String(message).slice(0, 300) : null, Number(id));
}

/** Открытая заявка клиента WhatsApp: новая или взятая после sinceIso (последняя) */
export function openRequestForClient(chatId, phone, sinceIso) {
  return db.prepare(`SELECT * FROM requests WHERE channel = 'whatsapp' AND archived_at IS NULL
      AND (client_chat_id = ? OR (? IS NOT NULL AND client_phone = ?))
      AND ((status = 'new' AND created_at >= ?) OR (status = 'taken' AND taken_at >= ?))
    ORDER BY id DESC LIMIT 1`).get(String(chatId), phone, phone, String(sinceIso), String(sinceIso)) || null;
}

/** Невзятые заявки в группе WhatsApp, пришедшие после sinceIso (для «+» без ответа на карточку) */
export function openRequestsInWaGroup(groupId, sinceIso) {
  return db.prepare("SELECT * FROM requests WHERE status = 'new' AND archived_at IS NULL AND wa_group_id = ? AND created_at >= ? ORDER BY id")
    .all(String(groupId), String(sinceIso));
}

/** Заявки группы, взятые после sinceIso (на «+» отвечаем, кто уже взял) */
export function recentlyTakenInWaGroup(groupId, sinceIso) {
  return db.prepare("SELECT * FROM requests WHERE status = 'taken' AND wa_group_id = ? AND taken_at >= ? ORDER BY taken_at DESC")
    .all(String(groupId), String(sinceIso));
}

export function requestByWaGroupMessage(messageId) {
  if (!messageId) return null;
  return db.prepare('SELECT * FROM requests WHERE wa_group_message_id = ?').get(String(messageId)) || null;
}

export function takeRequest(id, userId, userName) {
  const result = db.prepare(`
    UPDATE requests SET status = 'taken', taken_by_id = ?, taken_by_name = ?, taken_at = ?
    WHERE id = ? AND status = 'new'
  `).run(String(userId), userName, nowIso(), Number(id));
  return result.changes === 1;
}

export function addDecline(id, userName) {
  const request = getRequest(id);
  if (!request) return null;
  const names = request.declined_by ? request.declined_by.split('\n') : [];
  if (!names.includes(userName)) names.push(userName);
  db.prepare('UPDATE requests SET declined_by = ? WHERE id = ?').run(names.join('\n'), Number(id));
  return getRequest(id);
}

export function setSheetRow(id, row) {
  db.prepare('UPDATE requests SET sheet_row = ? WHERE id = ?').run(Number(row), Number(id));
}

/** Заявки, которые ещё «держат» технику: новые и взятые в работу */
export function listActiveRequests() {
  return db.prepare("SELECT * FROM requests WHERE status IN ('new', 'taken') AND channel != 'test' AND archived_at IS NULL").all();
}

/** В архив (убрать из работы) или вернуть из архива */
export function archiveRequest(id, archived, by) {
  return Number(db.prepare('UPDATE requests SET archived_at = ?, archived_by = ? WHERE id = ?')
    .run(archived ? nowIso() : null, archived ? String(by || '') : null, Number(id)).changes) === 1;
}

/** Отмечает событие обработанным. false — если оно уже было (повтор доставки). */
export function markEventProcessed(key) {
  const result = db.prepare('INSERT OR IGNORE INTO processed_events (key, processed_at) VALUES (?, ?)').run(String(key), nowIso());
  if (Math.random() < 0.01) {
    // processed_at — ISO-строка из JS; границу считаем так же (datetime() SQLite дал бы
    // другой формат, и строки сравнивались бы неверно)
    db.prepare('DELETE FROM processed_events WHERE processed_at < ?').run(new Date(Date.now() - 3 * 86400000).toISOString());
  }
  return result.changes === 1;
}

/* --- Пауза бота в конкретном чате (менеджер отвечает сам) --- */

export function pauseChat(chatKey, untilIso) {
  setSetting(`pause:${chatKey}`, untilIso);
}

export function isChatPaused(chatKey) {
  const until = getSetting(`pause:${chatKey}`);
  return Boolean(until) && until > nowIso();
}

export function moveStaffChat(oldChatId, newChatId) {
  db.prepare('UPDATE requests SET staff_chat_id = ? WHERE staff_chat_id = ?')
    .run(String(newChatId), String(oldChatId));
}

/* --- Сайт сотрудников: коды входа и сессии --- */

export function saveLoginCode(email, codeHash, expiresAt) {
  db.prepare('INSERT INTO login_codes (email, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(email, codeHash, nowIso(), expiresAt);
}

/** Сколько кодов отправлено на почту с момента sinceIso и когда последний */
export function loginCodeStats(email, sinceIso) {
  return db.prepare('SELECT COUNT(*) AS count, MAX(created_at) AS last FROM login_codes WHERE email = ? AND created_at > ?')
    .get(email, sinceIso);
}

/** Последний действующий код для почты */
export function latestLoginCode(email) {
  return db.prepare('SELECT * FROM login_codes WHERE email = ? AND expires_at > ? ORDER BY id DESC LIMIT 1')
    .get(email, nowIso()) || null;
}

export function addLoginCodeAttempt(id) {
  db.prepare('UPDATE login_codes SET attempts = attempts + 1 WHERE id = ?').run(Number(id));
}

export function deleteLoginCodes(email) {
  db.prepare('DELETE FROM login_codes WHERE email = ?').run(email);
}

export function createStaffSession(tokenHash, email, expiresAt) {
  db.prepare('INSERT INTO staff_sessions (token_hash, email, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(tokenHash, email, nowIso(), expiresAt);
  // Заодно чистим просроченное
  db.prepare('DELETE FROM staff_sessions WHERE expires_at < ?').run(nowIso());
  db.prepare('DELETE FROM login_codes WHERE created_at < ?').run(new Date(Date.now() - 2 * 86400000).toISOString());
}

export function getStaffSession(tokenHash) {
  return db.prepare('SELECT * FROM staff_sessions WHERE token_hash = ? AND expires_at > ?').get(tokenHash, nowIso()) || null;
}

export function deleteStaffSession(tokenHash) {
  db.prepare('DELETE FROM staff_sessions WHERE token_hash = ?').run(tokenHash);
}

/** Последние заявки для сайта сотрудников */
export function listRecentRequests(limit = 100) {
  return db.prepare("SELECT * FROM requests WHERE channel != 'test' ORDER BY id DESC LIMIT ?").all(Number(limit));
}

/** Заявки для дашборда (без тестовых): все новые и всё, что создано или взято с sinceIso */
export function requestsForStats(sinceIso) {
  return db.prepare(`
    SELECT id, status, channel, kind, created_at, taken_at FROM requests
    WHERE channel != 'test' AND (status = 'new' OR created_at >= ? OR taken_at >= ?)
      AND NOT (status = 'new' AND archived_at IS NOT NULL)
  `).all(sinceIso, sinceIso);
}

export function requestsByStatus(status) {
  return db.prepare('SELECT * FROM requests WHERE status = ? ORDER BY id').all(String(status));
}

/** Забыть строки листа Requests (после ручной чистки листа номера строк сдвинулись) */
export function clearSheetRows() {
  return Number(db.prepare('UPDATE requests SET sheet_row = NULL WHERE sheet_row IS NOT NULL').run().changes);
}

/** Удаление заявок (тестовых) по номерам */
export function deleteRequests(ids) {
  const remove = db.prepare('DELETE FROM requests WHERE id = ?');
  for (const id of ids) remove.run(Number(id));
}

/* --- Изменения каталога с сайта сотрудников --- */

export function logCatalogChange({ model, field, oldValue, newValue, email, name }) {
  db.prepare('INSERT INTO catalog_changes (created_at, model, field, old_value, new_value, by_email, by_name) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(nowIso(), model, field, oldValue ?? null, newValue ?? null, email, name || null);
}

/** Последнее изменение каждой модели: модель → { at, by, field } */
export function lastCatalogChanges() {
  const rows = db.prepare(`
    SELECT c.model, c.created_at, c.by_name, c.by_email, c.field FROM catalog_changes c
    JOIN (SELECT model, MAX(id) AS id FROM catalog_changes GROUP BY model) last ON last.id = c.id
  `).all();
  return new Map(rows.map((r) => [r.model, { at: r.created_at, by: r.by_name || r.by_email, field: r.field }]));
}

/* --- Трафик по журналу Caddy --- */

/** Прибавить суммы: [{ day, host, category, requests, out, in, botRequests, botOut }] */
export function addWebTraffic(rows) {
  const add = db.prepare(`
    INSERT INTO web_traffic (day, host, category, requests, bytes_out, bytes_in, bot_requests, bot_bytes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(day, host, category) DO UPDATE SET
      requests = requests + excluded.requests,
      bytes_out = bytes_out + excluded.bytes_out,
      bytes_in = bytes_in + excluded.bytes_in,
      bot_requests = bot_requests + excluded.bot_requests,
      bot_bytes = bot_bytes + excluded.bot_bytes
  `);
  db.exec('BEGIN');
  try {
    for (const r of rows) add.run(r.day, r.host, r.category, r.requests, r.out, r.in, r.botRequests, r.botOut);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function webTrafficSince(day) {
  return db.prepare('SELECT * FROM web_traffic WHERE day >= ?').all(day);
}

export function pruneWebTraffic(beforeDay) {
  db.prepare('DELETE FROM web_traffic WHERE day < ?').run(beforeDay);
}
