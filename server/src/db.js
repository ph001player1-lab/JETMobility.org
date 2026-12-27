/**
 * ============================================================================
 * Локальная база бота (SQLite, файл /data/kokon.db в Docker-томе)
 * ============================================================================
 * Здесь живёт то, что нужно боту для работы: заявки, состояние диалогов,
 * настройки (например, какая Telegram-группа — рабочая).
 * Таблицы всех модулей и их колонки — в migrations.js (нумерованные миграции,
 * номер применённой — в PRAGMA user_version); здесь они применяются при запуске.
 * ============================================================================
 */

import { nowIso } from './util.js';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { migrate } from './migrations.js';
import { guardWrites } from './readOnlyView.js';

fs.mkdirSync(config.dataDir, { recursive: true });

// Просмотр разработчика (/diag/portal) — только чтение: его запросы в базу не пишут (readOnlyView.js)
const db = guardWrites(new DatabaseSync(path.join(config.dataDir, 'kokon.db')));

db.exec('PRAGMA journal_mode = WAL');
// Таблицы и колонки — нумерованные миграции (migrations.js): к загрузке модулей схема готова
migrate(db);

/** Прямой доступ к базе для модулей с большим числом своих запросов (journal/) */
export const raw = db;

/** Всё или ничего: сбой внутри fn — изменения откатываются */
export function transaction(fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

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

export const HANDOVER_KINDS = ['delivery', 'pickup'];

/**
 * Клиент Telegram завёл или сменил ник (@…) — ставим его во все заявки этого чата: менеджер сможет
 * написать клиенту напрямую. Число изменённых заявок (обычно 0 — ник тот же)
 */
export function refreshRequestUsername(chatId, username) {
  const nick = String(username || '').replace(/^@/, '').slice(0, 64);
  if (!nick || chatId == null) return 0;
  return db.prepare(`UPDATE requests SET client_username = ? WHERE channel = 'telegram' AND client_chat_id = ? AND COALESCE(client_username, '') <> ?`)
    .run(nick, String(chatId), nick).changes;
}

// Источник клиента по его переписке (marketing.js): заявка без источника берёт его отсюда
let requestSource = null;
export const setRequestSource = (fn) => { requestSource = fn; };

export function createRequest(input) {
  let data = input;
  if (requestSource && !input.sourceRef && !input.heardFrom && !input.siteHost) {
    try { data = { ...input, ...(requestSource(input) || {}) }; } catch (err) { console.error('Request source lookup failed:', err.message); }
  }
  const result = db.prepare(`
    INSERT INTO requests
      (created_at, channel, client_chat_id, client_name, client_phone, vehicle_type, date_from, date_to, comment,
       model, estimate_thb, free_units, lang, source_ref, site_host, heard_from, kind, client_username, handover, handover_time, client_stay,
       sender, sender_note, priority)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
    data.clientUsername ? String(data.clientUsername).replace(/^@/, '').slice(0, 64) : null,
    // Доставка или сам заберёт в офисе и примерное время (бот спрашивает перед заявкой)
    HANDOVER_KINDS.includes(data.handover) ? data.handover : null,
    data.handoverTime ? String(data.handoverTime).trim().slice(0, 300) || null : null,
    // Где живёт клиент: отель или адрес (форма брони на сайте)
    data.stay ? String(data.stay).trim().slice(0, 200) || null : null,
    // Написал сотрудник или агент (staffSender.js); клиент — NULL
    ['staff', 'agent', 'b2b'].includes(data.sender) ? data.sender : null,
    data.senderNote ? String(data.senderNote).slice(0, 120) : null,
    // Срочность от бота: 🆘 действующая аренда, 🔥 готов к брони, 💸 торг, ❓ вопрос
    REQUEST_PRIORITIES.includes(data.priority) ? data.priority : null
  );
  return getRequest(Number(result.lastInsertRowid));
}

/** Срочность заявки: urgent (действующая аренда) → booking (готов к брони) → bargain (торг) → question */
export const REQUEST_PRIORITIES = ['urgent', 'booking', 'bargain', 'question'];

// Какая отметка какую заменяет: 🆘 — любую; 💸 торг — бронь и вопрос (пометка «торг» остаётся и после
// подтверждения брони); 🔥 бронь — вопрос. Порядок в списке «Новые» — REQUEST_PRIORITIES
const OVERRIDES = ['urgent', 'bargain', 'booking', 'question'];

/** Поставить срочность (важнее — заменяет: вопрос стал бронью, клиент торгуется; иначе — не трогает) */
export function raiseRequestPriority(id, priority) {
  if (!REQUEST_PRIORITIES.includes(priority)) return false;
  const r = db.prepare('SELECT priority FROM requests WHERE id = ?').get(Number(id) || 0);
  if (!r) return false;
  const rank = (p) => (p ? OVERRIDES.indexOf(p) : 99);
  if (rank(priority) >= rank(r.priority)) return false;
  db.prepare('UPDATE requests SET priority = ? WHERE id = ?').run(priority, Number(id));
  return true;
}

/** Комбо, на которое согласился клиент (combo.js), или null — снять */
export function setRequestCombo(id, combo) {
  db.prepare('UPDATE requests SET combo = ? WHERE id = ?').run(combo ? JSON.stringify(combo) : null, Number(id));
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

/** Новые заявки с sinceIso, карточка которых не дошла до группы WhatsApp: [{ id, wa_post_error }] */
export function requestsWithoutWaCard(sinceIso) {
  return db.prepare(`SELECT id, wa_post_error FROM requests WHERE status = 'new' AND archived_at IS NULL AND merged_into IS NULL
    AND wa_group_message_id IS NULL AND wa_post_error IS NOT NULL AND created_at >= ? ORDER BY id`).all(String(sinceIso));
}

/** Открытая заявка клиента WhatsApp: новая или взятая после sinceIso (последняя) */
export function openRequestForClient(chatId, phone, sinceIso, { skipTest = false } = {}) {
  // skipTest — без заявок из теста сотрудника («🧪 Тест», staffSender.js)
  return db.prepare(`SELECT * FROM requests WHERE channel = 'whatsapp' AND archived_at IS NULL
      AND (client_chat_id = ? OR (? IS NOT NULL AND client_phone = ?))
      AND ((status = 'new' AND created_at >= ?) OR (status = 'taken' AND taken_at >= ?))
      AND (? = 0 OR NOT (COALESCE(sender, '') = 'staff' AND COALESCE(sender_note, '') LIKE '🧪%'))
    ORDER BY id DESC LIMIT 1`).get(String(chatId), phone, phone, String(sinceIso), String(sinceIso), skipTest ? 1 : 0) || null;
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
    SELECT id, status, channel, kind, sender, created_at, taken_at FROM requests
    WHERE channel != 'test' AND (status = 'new' OR created_at >= ? OR taken_at >= ?)
      AND NOT (status = 'new' AND archived_at IS NOT NULL)
  `).all(sinceIso, sinceIso);
}

export function requestsByStatus(status) {
  return db.prepare('SELECT * FROM requests WHERE status = ? ORDER BY id').all(String(status));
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
