/**
 * ============================================================================
 * Схема базы: нумерованные миграции
 * ============================================================================
 * Номер последней применённой миграции хранится в самой базе (PRAGMA user_version).
 * При запуске db.js применяет недостающие по порядку, каждую целиком или никак
 * (в одной транзакции). Модули таблиц сами не создают: к их загрузке схема готова.
 *
 * Как поменять схему: добавить в конец MIGRATIONS следующий номер, например
 *   { version: 2, name: 'Заметка к расходу', up: (db) => db.exec('ALTER TABLE expenses ADD COLUMN memo TEXT') }
 * Выпущенные миграции не правим: на сервере они уже применены.
 *
 * Миграция 1 — вся схема на декабрь 2026 (раньше каждый модуль создавал свои
 * таблицы при запуске). Годится для базы любого возраста: создаёт то, чего нет
 * (CREATE … IF NOT EXISTS), дописывает недостающие колонки, данные не трогает.
 * ============================================================================
 */

import { PAST_RUNS, PAST_TOTAL } from './changes.js';

/** Колонки, добавленные к таблице позже: дописать те, которых в базе нет */
function addColumns(db, table, columns) {
  const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  for (const [name, type] of columns) {
    if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}

/** Миграция 1: схема на декабрь 2026 */
function schema2026(db) {
  /* ---- Основа (db.js): настройки, диалоги, заявки, вход в портал, правки моделей, трафик, рабочая группа WhatsApp ---- */
  db.exec(`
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
  // Колонки заявок, добавленные после первого запуска
  addColumns(db, 'requests', [
    // sheet_row — строка в Google-таблице заявок (больше не пишется, колонка осталась)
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
  ]);

  /* ---- Доступы (access.js): роли, сотрудники, журнал ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS access_roles (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      perms      TEXT NOT NULL,
      sort       INTEGER NOT NULL DEFAULT 100,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS access_staff (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      email       TEXT UNIQUE,
      telegram_id TEXT,
      whatsapp    TEXT,
      role_id     TEXT NOT NULL,
      active      INTEGER NOT NULL DEFAULT 1,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS access_log (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      at      TEXT NOT NULL,
      by      TEXT NOT NULL,
      action  TEXT NOT NULL,
      details TEXT
    );
  `);
  // rate — ставка в час (зарплата по табелю в «Финансах»);
  // source_id — агент или партнёр: к какому источнику из «Маркетинга» привязан его кабинет;
  // investor_percent — инвестор: доля, % от прибыли его машин (null — не инвестор), investor_since — с какого месяца;
  // investor_negative — минус по машине за месяц: 'carry' — учитывать в выплатах, 'zero' — обнулять;
  // game — «Игра» открыта сотруднику: 1 — да (по умолчанию), 0 — админ выключил
  addColumns(db, 'access_staff', [['rate', 'REAL'], ['source_id', 'INTEGER'], ['investor_percent', 'REAL'], ['investor_since', 'TEXT'],
    ['investor_negative', "TEXT NOT NULL DEFAULT 'carry'"], ['game', 'INTEGER NOT NULL DEFAULT 1']]);

  /* ---- Кабинет агента (agent.js): комиссии и выплаты ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_commissions (
      key        TEXT PRIMARY KEY,
      source_id  INTEGER NOT NULL,
      request_id INTEGER NOT NULL,
      model      TEXT,
      plates     TEXT,
      date_from  TEXT,
      date_to    TEXT,
      sum        REAL NOT NULL,
      percent    REAL NOT NULL,
      amount     REAL NOT NULL,
      accrued_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_commissions_source ON agent_commissions (source_id);
    CREATE TABLE IF NOT EXISTS agent_payouts (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id  INTEGER NOT NULL,
      amount     REAL NOT NULL,
      paid_on    TEXT NOT NULL,
      method     TEXT,
      note       TEXT,
      by_email   TEXT,
      by_name    TEXT,
      created_at TEXT NOT NULL
    );
  `);

  /* ---- «Помощник» в портале (assistant.js): сообщения и вложения ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS assistant_messages (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      staff      TEXT NOT NULL,
      at         TEXT NOT NULL,
      role       TEXT NOT NULL,
      text       TEXT NOT NULL,
      image      INTEGER NOT NULL DEFAULT 0,
      done       TEXT
    );
    CREATE INDEX IF NOT EXISTS assistant_messages_staff ON assistant_messages (staff, id);
  `);
  // Вложения к вопросам: скриншоты, фото (JPEG/PNG/WebP/GIF) и PDF — до 4 штук в вопросе.
  // Хранятся 60 дней; помощнику с историей уходят последние FILES_IN_HISTORY вопросов с вложениями.
  db.exec(`
    CREATE TABLE IF NOT EXISTS assistant_files (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      msg_id     INTEGER NOT NULL,
      staff      TEXT NOT NULL,
      name       TEXT,
      mime       TEXT NOT NULL,
      size       INTEGER NOT NULL,
      data       BLOB NOT NULL,
      at         TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS assistant_files_msg ON assistant_files (msg_id);
  `);
  // cleared — «Новый разговор» только убирает сообщения с экрана сотрудника; в журнале («Боты» → «Диалоги») они остаются
  addColumns(db, 'assistant_messages', [['cleared', 'INTEGER NOT NULL DEFAULT 0']]);

  /* ---- Резервные копии базы (backup.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS db_backups (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      at       TEXT NOT NULL,
      kind     TEXT NOT NULL,
      by_email TEXT,
      week     TEXT,
      bytes    INTEGER,
      gz_bytes INTEGER,
      sent_to  TEXT,
      status   TEXT NOT NULL,
      error    TEXT
    );
  `);

  /* ---- ИИ клиентского бота (botAi.js): журнал вызовов ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS bot_ai_log (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      at        TEXT NOT NULL,
      chat_key  TEXT NOT NULL,
      step      TEXT,
      intent    TEXT,
      ok        INTEGER NOT NULL,
      error     TEXT,
      ms        INTEGER,
      usd       REAL,
      model     TEXT
    );
    CREATE INDEX IF NOT EXISTS bot_ai_log_at ON bot_ai_log (at);
    CREATE INDEX IF NOT EXISTS bot_ai_log_chat ON bot_ai_log (chat_key, at);
  `);

  /* ---- Переписка клиентов с ботами и менеджерами (botChats.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS bot_chats (
      chat_key      TEXT PRIMARY KEY,
      channel       TEXT NOT NULL,
      address       TEXT NOT NULL,
      name          TEXT,
      phone         TEXT,
      created_at    TEXT NOT NULL,
      last_at       TEXT NOT NULL,
      last_who      TEXT,
      last_text     TEXT,
      last_client_at TEXT,
      last_human_at TEXT,
      handled_by    TEXT,
      handled_email TEXT,
      handled_until TEXT
    );
    CREATE INDEX IF NOT EXISTS bot_chats_addr ON bot_chats (address);
    CREATE TABLE IF NOT EXISTS bot_messages (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_key  TEXT NOT NULL,
      at        TEXT NOT NULL,
      who       TEXT NOT NULL,
      by_email  TEXT,
      by_name   TEXT,
      text      TEXT,
      media     TEXT,
      ext_id    TEXT
    );
    CREATE INDEX IF NOT EXISTS bot_messages_chat ON bot_messages (chat_key, id);
  `);

  /* ---- Напоминания клиентам (botReminders.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS bot_reminders (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      ref      TEXT NOT NULL UNIQUE,
      kind     TEXT NOT NULL,
      at       TEXT NOT NULL,
      phone    TEXT,
      name     TEXT,
      what     TEXT,
      day      TEXT,
      status   TEXT NOT NULL,
      error    TEXT
    );
  `);

  /* ---- Касса портала (cashMoves.js): приход и выдача денег ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS cash_moves (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      at          TEXT NOT NULL,
      dir         TEXT NOT NULL,
      kind        TEXT NOT NULL,
      category    TEXT NOT NULL,
      amount      REAL NOT NULL,
      currency    TEXT NOT NULL,
      thb         INTEGER NOT NULL,
      method      TEXT,
      plate       TEXT,
      vehicle_id  INTEGER,
      contract_id INTEGER,
      party       TEXT,
      note        TEXT,
      by_email    TEXT,
      by_name     TEXT,
      deleted_at  TEXT,
      deleted_by  TEXT
    );
    CREATE INDEX IF NOT EXISTS cash_moves_at ON cash_moves (at);
  `);
  // Операция и событие выдачи, причина отмены, когда меняли
  addColumns(db, 'cash_moves', [['op_id', 'INTEGER'], ['event_id', 'INTEGER'], ['deleted_reason', 'TEXT'], ['edited_at', 'TEXT']]);
  db.exec('CREATE INDEX IF NOT EXISTS cash_moves_op ON cash_moves (op_id)');

  /* ---- Касса WS для сверки (cashbook.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS fin_cashbook (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      ts          TEXT NOT NULL,
      booking     TEXT,
      client      TEXT,
      purpose     TEXT NOT NULL,
      account     TEXT,
      vehicle     TEXT,
      plate       TEXT,
      income      REAL NOT NULL DEFAULT 0,
      expense     REAL NOT NULL DEFAULT 0,
      description TEXT,
      status      TEXT
    );
    CREATE INDEX IF NOT EXISTS fin_cashbook_ts ON fin_cashbook (ts);
  `);

  /* ---- WhatsApp-бот: выбор клиента (channels/wabot.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS wa_choices (
      chat_key TEXT PRIMARY KEY,
      options  TEXT NOT NULL,
      at       TEXT NOT NULL
    );
  `);

  /* ---- CRM (crm.js): клиенты, метки, заметки ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_clients (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      phones      TEXT NOT NULL DEFAULT '[]',
      telegram    TEXT,
      chat        TEXT,
      ws_name     TEXT,
      tags        TEXT NOT NULL DEFAULT '[]',
      source      TEXT NOT NULL,
      merged_into INTEGER,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS crm_clients_ws ON crm_clients (ws_name);
    CREATE TABLE IF NOT EXISTS crm_notes (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL,
      at        TEXT NOT NULL,
      by        TEXT NOT NULL,
      kind      TEXT NOT NULL DEFAULT 'note',
      text      TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS crm_notes_client ON crm_notes (client_id);
  `);

  /* ---- Карточки броней, аренд и сервиса (deals.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS deal_cards (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      kind       TEXT NOT NULL,
      num        INTEGER,
      origin     TEXT NOT NULL UNIQUE,
      plate_key  TEXT,
      start_at   TEXT,
      swap_mode  TEXT,
      swap_by    TEXT,
      swap_at    TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS deal_cards_num ON deal_cards (kind, num);
  `);

  /* ---- Скидки (discounts.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS discounts (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id      INTEGER NOT NULL,
      number      TEXT,
      plate       TEXT,
      model       TEXT,
      client      TEXT,
      base_total  INTEGER NOT NULL,
      kind        TEXT NOT NULL,
      value       REAL NOT NULL,
      final_total INTEGER NOT NULL,
      percent     REAL NOT NULL,
      reason      TEXT NOT NULL,
      comment     TEXT,
      status      TEXT NOT NULL,
      by_email    TEXT,
      by_name     TEXT,
      at          TEXT NOT NULL,
      decided_by  TEXT,
      decided_at  TEXT,
      decided_via TEXT,
      tg_chat     TEXT,
      tg_msg      INTEGER,
      wa_group    TEXT,
      wa_msg      TEXT,
      active      INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS discounts_doc ON discounts (doc_id, active);
    CREATE INDEX IF NOT EXISTS discounts_wa ON discounts (wa_msg);
  `);

  /* ---- Документы (documents.js): договоры, акты, квитанции ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      kind         TEXT NOT NULL,
      number       TEXT NOT NULL,
      contract_id  INTEGER,
      lang         TEXT NOT NULL DEFAULT 'en',
      data         TEXT NOT NULL DEFAULT '{}',
      signatures   TEXT NOT NULL DEFAULT '{}',
      sign_token   TEXT,
      sign_expires TEXT,
      sent_at      TEXT,
      sent_to      TEXT,
      created_at   TEXT NOT NULL,
      created_by   TEXT,
      created_name TEXT,
      updated_at   TEXT NOT NULL,
      updated_by   TEXT
    );
    CREATE INDEX IF NOT EXISTS documents_contract ON documents (contract_id);
    CREATE UNIQUE INDEX IF NOT EXISTS documents_token ON documents (sign_token);
    CREATE TABLE IF NOT EXISTS doc_counters (
      key TEXT PRIMARY KEY,
      n   INTEGER NOT NULL
    );
  `);
  // Выдача по договору: событие статуса «В аренде» / «Бронь», которое поставили из договора
  addColumns(db, 'documents', [['event_id', 'INTEGER']]);

  /* ---- Финансовый бот (finbot.js): отчёты бухгалтера ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS fin_reports (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id  TEXT UNIQUE,
      source      TEXT NOT NULL,
      ts          TEXT NOT NULL,
      author      TEXT,
      author_name TEXT,
      text        TEXT,
      kind        TEXT NOT NULL,
      file_name   TEXT,
      file        TEXT,
      mime        TEXT,
      status      TEXT NOT NULL,
      day         TEXT,
      data        TEXT,
      error       TEXT,
      model       TEXT,
      usd         REAL,
      parsed_at   TEXT,
      by          TEXT
    );
    CREATE INDEX IF NOT EXISTS fin_reports_day ON fin_reports (day);
  `);

  /* ---- Правки «Парка» по предложению помощника (fleetProposals.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS fleet_proposals (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      staff      TEXT NOT NULL,
      vehicle_id INTEGER NOT NULL,
      plate      TEXT NOT NULL,
      name       TEXT,
      change     TEXT NOT NULL,
      params     TEXT NOT NULL,
      before     TEXT NOT NULL,
      note       TEXT,
      status     TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      done_at    TEXT,
      done_by    TEXT,
      result     TEXT
    );
  `);

  /* ---- Парк и каталог моделей (fleetStore.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS fleet_vehicles (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      plate             TEXT NOT NULL DEFAULT '',
      plate_key         TEXT UNIQUE,
      type              TEXT,
      brand             TEXT,
      model             TEXT,
      client_model      TEXT,
      year              TEXT,
      vin               TEXT,
      color             TEXT,
      mileage           INTEGER,
      service_date      TEXT,
      service_km        INTEGER,
      next_service_km   INTEGER,
      next_service_date TEXT,
      repair            TEXT NOT NULL DEFAULT 'ok',
      responsible       TEXT,
      inventory_date    TEXT,
      photo             TEXT,
      comment           TEXT,
      sheet_id          TEXT,
      created_at        TEXT NOT NULL,
      updated_at        TEXT NOT NULL,
      updated_by        TEXT
    );
    CREATE TABLE IF NOT EXISTS catalog_models (
      model       TEXT PRIMARY KEY,
      type        TEXT,
      price_from  REAL,
      price_day   REAL,
      price_week  REAL,
      price_month REAL,
      deposit     REAL,
      desc_en     TEXT NOT NULL DEFAULT '',
      desc_ru     TEXT NOT NULL DEFAULT '',
      desc_th     TEXT NOT NULL DEFAULT '',
      desc_zh     TEXT NOT NULL DEFAULT '',
      photo       TEXT NOT NULL DEFAULT '',
      gallery     TEXT NOT NULL DEFAULT '',
      updated_at  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS fleet_log (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      at      TEXT NOT NULL,
      by      TEXT NOT NULL,
      plate   TEXT,
      action  TEXT NOT NULL,
      details TEXT
    );
  `);
  // Чья машина (кабинет инвестора) и особая доля для этой машины (пусто — доля инвестора)
  // investor_negative — особое условие для машины: минус учитывать ('carry') или обнулять ('zero'); пусто — как у инвестора
  // parking_id — где стоит, когда свободна: внешняя парковка (parkings.js); пусто — у офиса
  // body — кузов для «Игры» (vehicleLook.js); пусто — по модели
  addColumns(db, 'fleet_vehicles', [['investor_id', 'INTEGER'], ['investor_percent', 'REAL'], ['investor_negative', 'TEXT'], ['parking_id', 'INTEGER'], ['body', 'TEXT']]);

  /* ---- «Игра» (game.js) ---- */
  // Перерыв сотрудника (кнопка «☕ Перерыв» в своей карточке в игре): начало и возвращение
  db.exec(`CREATE TABLE IF NOT EXISTS game_breaks (email TEXT PRIMARY KEY, since TEXT NOT NULL, ended_at TEXT)`);

  /* ---- Касса по сообщениям группы (groupFinance.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS fin_ai (
      message_id TEXT PRIMARY KEY,
      ts         TEXT NOT NULL,
      author     TEXT,
      author_name TEXT,
      who        TEXT,
      kind       TEXT,
      text       TEXT,
      status     TEXT NOT NULL,
      result     TEXT,
      model      TEXT,
      usd        REAL,
      error      TEXT,
      attempts   INTEGER NOT NULL DEFAULT 0,
      ignored_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS fin_ai_ts ON fin_ai (ts);
    CREATE INDEX IF NOT EXISTS fin_ai_status ON fin_ai (status);
  `);

  /* ---- Внутренние заявки (internalRequests.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS internal_requests (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at       TEXT NOT NULL,
      created_by_email TEXT NOT NULL,
      created_by_name  TEXT,
      assignee_email   TEXT,
      assignee_name    TEXT,
      title            TEXT NOT NULL,
      details          TEXT,
      due              TEXT,
      priority         TEXT NOT NULL DEFAULT 'normal',
      stage            TEXT NOT NULL DEFAULT 'new',
      stage_at         TEXT,
      stage_by         TEXT,
      updated_at       TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS internal_notes (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id   INTEGER NOT NULL,
      at        TEXT NOT NULL,
      by_email  TEXT,
      by_name   TEXT,
      kind      TEXT NOT NULL,
      text      TEXT
    );
    CREATE INDEX IF NOT EXISTS internal_notes_task ON internal_notes (task_id);
  `);

  /* ---- Кабинет инвестора (investor.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS investor_accruals (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id  INTEGER NOT NULL,
      month     TEXT NOT NULL,
      plate     TEXT NOT NULL,
      model     TEXT,
      revenue   REAL NOT NULL,
      repair    REAL NOT NULL,
      other     REAL NOT NULL,
      loan      REAL NOT NULL,
      profit    REAL NOT NULL,
      percent   REAL NOT NULL,
      amount    REAL NOT NULL,
      at        TEXT NOT NULL,
      UNIQUE (staff_id, month, plate)
    );
    CREATE TABLE IF NOT EXISTS investor_payouts (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id   INTEGER NOT NULL,
      amount     REAL NOT NULL,
      paid_on    TEXT NOT NULL,
      method     TEXT,
      note       TEXT,
      by_email   TEXT,
      by_name    TEXT,
      created_at TEXT NOT NULL
    );
  `);
  // Рассчитанная доля (может быть с минусом) и условие, по которому начислили, — для прозрачности
  addColumns(db, 'investor_accruals', [['share', 'REAL'], ['rule', 'TEXT']]);

  /* ---- «Настройки» (itSettings.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS it_services (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      kind        TEXT NOT NULL DEFAULT 'service',
      cost        REAL,
      currency    TEXT NOT NULL DEFAULT 'USD',
      period      TEXT NOT NULL DEFAULT 'month',
      next_date   TEXT,
      how_to_pay  TEXT,
      auto_renew  INTEGER NOT NULL DEFAULT 0,
      responsible TEXT,
      note        TEXT,
      url         TEXT,
      domain      TEXT,
      active      INTEGER NOT NULL DEFAULT 1,
      created_at  TEXT NOT NULL,
      created_by  TEXT,
      updated_at  TEXT,
      updated_by  TEXT
    );
    CREATE TABLE IF NOT EXISTS it_payments (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      service_id   INTEGER NOT NULL,
      service_name TEXT NOT NULL,
      amount       REAL NOT NULL,
      currency     TEXT NOT NULL,
      thb          REAL NOT NULL,
      paid_on      TEXT NOT NULL,
      for_date     TEXT,
      prev_next    TEXT,
      auto         INTEGER NOT NULL DEFAULT 0,
      note         TEXT,
      by_email     TEXT,
      by_name      TEXT,
      created_at   TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS it_payments_paid ON it_payments (paid_on);
    CREATE TABLE IF NOT EXISTS it_reminders (
      key TEXT PRIMARY KEY,
      at  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ai_usage (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      at            TEXT NOT NULL,
      model         TEXT NOT NULL,
      input_tokens  INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      usd           REAL NOT NULL DEFAULT 0,
      purpose       TEXT,
      by_email      TEXT
    );
    CREATE INDEX IF NOT EXISTS ai_usage_at ON ai_usage (at);
  `);

  /* ---- Маркетинг (marketing.js): источники и аналитика ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS marketing_sources (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,
      kind       TEXT NOT NULL,
      code       TEXT NOT NULL UNIQUE,
      host       TEXT,
      contact    TEXT,
      channels   TEXT NOT NULL DEFAULT '[]',
      cost_type  TEXT NOT NULL DEFAULT 'none',
      cost_value REAL NOT NULL DEFAULT 0,
      badge      TEXT,
      color      TEXT,
      notes      TEXT,
      col        INTEGER,
      row        INTEGER,
      active     INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS marketing_visits (
      day  TEXT NOT NULL,
      code TEXT NOT NULL,
      n    INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, code)
    );
    CREATE TABLE IF NOT EXISTS marketing_manual (
      source_id INTEGER NOT NULL,
      month     TEXT NOT NULL,
      leads     INTEGER NOT NULL DEFAULT 0,
      paid      INTEGER NOT NULL DEFAULT 0,
      revenue   REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (source_id, month)
    );
    CREATE TABLE IF NOT EXISTS chat_refs (
      chat_key TEXT PRIMARY KEY,
      code     TEXT NOT NULL,
      at       TEXT NOT NULL
    );
  `);

  /* ---- «＋ Операция» (operations.js): черновики операций и расходы ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS expenses (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      date        TEXT NOT NULL,
      amount      REAL NOT NULL,
      currency    TEXT NOT NULL,
      thb         INTEGER NOT NULL,
      category    TEXT NOT NULL,
      plate       TEXT,
      vehicle_id  INTEGER,
      method      TEXT,
      vendor      TEXT,
      note        TEXT,
      receipt     TEXT,
      by_email    TEXT,
      by_name     TEXT,
      created_at  TEXT NOT NULL,
      deleted_at  TEXT,
      deleted_by  TEXT
    );
    CREATE INDEX IF NOT EXISTS expenses_date ON expenses (date);
    CREATE TABLE IF NOT EXISTS op_drafts (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_email TEXT NOT NULL,
      hint        TEXT,
      note        TEXT,
      photos      TEXT NOT NULL DEFAULT '[]',
      proposal    TEXT,
      form        TEXT,
      status      TEXT NOT NULL DEFAULT 'open',
      result      TEXT,
      version     INTEGER NOT NULL DEFAULT 1,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS op_drafts_staff ON op_drafts (staff_email, status);
  `);
  // Расход знает свою операцию; отменённый — с причиной
  addColumns(db, 'expenses', [['op_id', 'INTEGER'], ['deleted_reason', 'TEXT']]);
  // Выполненная операция: кто, когда; состояние (отменена, выдана по брони), история правок — вкладка «Операции»
  addColumns(db, 'op_drafts', [['staff_name', 'TEXT'], ['done_at', 'TEXT'], ['state', 'TEXT'], ['state_at', 'TEXT'], ['state_by', 'TEXT'],
    ['state_reason', 'TEXT'], ['state_info', 'TEXT'], ['edited_at', 'TEXT'], ['history', 'TEXT']]);
  db.exec('CREATE INDEX IF NOT EXISTS op_drafts_done ON op_drafts (status, done_at)');

  /* ---- Внешние парковки (parkings.js) ---- */
  db.exec(`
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

  /* ---- Прайс (price.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS price_seasons (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      name     TEXT NOT NULL,
      color    TEXT,
      sort     INTEGER NOT NULL DEFAULT 0,
      verified INTEGER NOT NULL DEFAULT 1,
      periods  TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS price_rates (
      season_id INTEGER NOT NULL,
      scope     TEXT NOT NULL,
      key       TEXT NOT NULL,
      model     TEXT,
      tiers     TEXT NOT NULL,
      deposit   INTEGER,
      over_km   INTEGER,
      PRIMARY KEY (season_id, scope, key)
    );
    CREATE TABLE IF NOT EXISTS price_history (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      at          TEXT NOT NULL,
      by_email    TEXT,
      by_name     TEXT,
      summary     TEXT,
      changes     TEXT NOT NULL,
      reverted_at TEXT,
      reverted_by TEXT
    );
  `);

  /* ---- Заявка как сделка (requestDeals.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS request_stages (
      request_id    INTEGER PRIMARY KEY,
      stage         TEXT,
      stage_at      TEXT,
      stage_by      TEXT,
      lost_reason   TEXT,
      lost_note     TEXT,
      confirmed_at  TEXT,
      confirmed_by  TEXT,
      confirmed_op  INTEGER
    );
  `);

  /* ---- Заявка: менеджер со своего номера (requestDirect.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS request_direct (
      request_id INTEGER PRIMARY KEY,
      channel    TEXT NOT NULL,
      contact    TEXT,
      by_email   TEXT,
      by_name    TEXT,
      at         TEXT NOT NULL
    );
  `);

  /* ---- Заявки в портале: взять, «не могу», комментарии (requestWork.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS request_notes (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id  INTEGER NOT NULL,
      at          TEXT NOT NULL,
      by_email    TEXT,
      by_name     TEXT,
      kind        TEXT NOT NULL,
      text        TEXT
    );
    CREATE INDEX IF NOT EXISTS request_notes_req ON request_notes (request_id);
  `);

  /* ---- Статистика сайтов (siteStats.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS web_stats (
      day   TEXT NOT NULL,
      host  TEXT NOT NULL,
      dim   TEXT NOT NULL,
      value TEXT NOT NULL,
      n     INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, host, dim, value)
    );
    CREATE TABLE IF NOT EXISTS web_visitors (
      day  TEXT NOT NULL,
      host TEXT NOT NULL,
      hash TEXT NOT NULL,
      PRIMARY KEY (day, host, hash)
    );
  `);

  /* ---- Архив техники (sold.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS fleet_sold (
      plate    TEXT PRIMARY KEY,
      model    TEXT,
      ws_model TEXT,
      sold_on  TEXT,
      price    REAL,
      by       TEXT NOT NULL,
      at       TEXT NOT NULL
    );
  `);
  // Причина и заметка появились позже (раньше в архиве были только проданные)
  addColumns(db, 'fleet_sold', [['reason', "TEXT NOT NULL DEFAULT 'sold'"], ['note', 'TEXT']]);

  /* ---- Личные настройки вида портала (staffPrefs.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_prefs (
      email      TEXT PRIMARY KEY,
      prefs      TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL,
      updated_by TEXT
    );
  `);

  /* ---- «Ошибки и предложения» (tickets.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS tickets (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      kind           TEXT NOT NULL,
      category       TEXT,
      text           TEXT NOT NULL,
      status         TEXT NOT NULL DEFAULT 'new',
      author_email   TEXT NOT NULL,
      author_name    TEXT,
      tab            TEXT,
      device         TEXT,
      user_agent     TEXT,
      shot           TEXT,
      history        TEXT NOT NULL DEFAULT '[]',
      answered_at    TEXT,
      author_seen_at TEXT,
      created_at     TEXT NOT NULL,
      updated_at     TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tickets_author ON tickets (author_email);
  `);

  /* ---- Кузов техники для «Игры» (vehicleLook.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS model_bodies (
      model TEXT PRIMARY KEY,
      body  TEXT,
      at    TEXT NOT NULL
    );
  `);

  /* ---- Архив фото техники (vehicleMedia.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS vehicle_media (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id  INTEGER NOT NULL,
      plate       TEXT,
      at          TEXT NOT NULL,
      kind        TEXT NOT NULL,
      ref         TEXT,
      caption     TEXT,
      file        TEXT NOT NULL,
      by_name     TEXT
    );
    CREATE INDEX IF NOT EXISTS vehicle_media_vehicle ON vehicle_media (vehicle_id, at);
  `);

  /* ---- Статусы техники (vehicleStatus.js) ---- */
  db.exec(`
    CREATE TABLE IF NOT EXISTS vehicle_events (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      plate_key  TEXT NOT NULL,
      plate      TEXT,
      kind       TEXT NOT NULL,
      date_from  TEXT,
      date_to    TEXT,
      note       TEXT,
      by_email   TEXT,
      by_name    TEXT,
      at         TEXT NOT NULL,
      wa_status  TEXT,
      wa_error   TEXT
    );
    CREATE INDEX IF NOT EXISTS vehicle_events_plate ON vehicle_events (plate_key);
    CREATE TABLE IF NOT EXISTS vehicle_checks (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      plate_key  TEXT NOT NULL,
      status     TEXT NOT NULL,
      choice     TEXT NOT NULL,
      portal_sig TEXT NOT NULL,
      ws_sig     TEXT NOT NULL,
      note       TEXT,
      by_email   TEXT,
      by_name    TEXT,
      at         TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS vehicle_checks_plate ON vehicle_checks (plate_key);
  `);
  // Исправления к броням и арендам из отчётов группы (даты, клиент) — из карточки техники в «Парке»
  db.exec(`
  CREATE TABLE IF NOT EXISTS status_fixes (
    ref        TEXT PRIMARY KEY,
    date_from  TEXT,
    date_to    TEXT,
    client_name  TEXT,
    client_phone TEXT,
    by_name    TEXT,
    at         TEXT NOT NULL
  )
  `);
  // Клиент события (арендатор), договор, из которого выдали, отмена события и
  // операция «＋ Операция», которая поставила статус (по ней событие отменяют и меняют во вкладке «Операции»)
  addColumns(db, 'vehicle_events', [['client_name', 'TEXT'], ['client_phone', 'TEXT'], ['doc_id', 'INTEGER'], ['undone_at', 'TEXT'], ['undone_by', 'TEXT'], ['op_id', 'INTEGER'], ['edited_at', 'TEXT']]);
}

/**
 * Миграция 2: индексы по времени для «живой» игры — она каждые 6 с спрашивает
 * «кто что сделал сегодня» по многим таблицам; без индекса каждый запрос читает таблицу целиком
 */
function gameTimeIndexes(db) {
  const idx = [
    ['vehicle_events', 'at'], ['vehicle_media', 'at'], ['bot_messages', 'at'], ['request_stages', 'stage_at'],
    ['vehicle_checks', 'at'], ['crm_notes', 'at'], ['documents', 'created_at'], ['expenses', 'created_at'],
    ['op_drafts', 'updated_at'], ['requests', 'taken_at'], ['request_notes', 'at'], ['internal_notes', 'at'], ['fleet_log', 'at']
  ];
  // Таблицы или колонки нет (очень старая база) — этот индекс пропускаем
  const has = (table, column) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  for (const [table, column] of idx) {
    if (has(table, column)) db.exec(`CREATE INDEX IF NOT EXISTS ${table}_${column}_time ON ${table} (${column})`);
  }
}

/** Миграция 3: уведомления на устройства (push.js) — подписки устройств и что уже отправлено */
function pushTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS push_subs (
      endpoint   TEXT PRIMARY KEY,
      email      TEXT NOT NULL,
      p256dh     TEXT NOT NULL,
      auth       TEXT NOT NULL,
      lang       TEXT,
      ua         TEXT,
      created_at TEXT NOT NULL,
      last_ok    TEXT,
      fails      INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS push_subs_email ON push_subs (email);
    CREATE TABLE IF NOT EXISTS push_sent (
      key TEXT PRIMARY KEY,
      at  TEXT NOT NULL
    );
  `);
}

/** Миграция 4: расстановка блоков «Игры» (gameLayout.js) — своя у сотрудника и стандарт роли от админа */
function gameLayouts(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_layouts (
      owner      TEXT NOT NULL,
      role       TEXT NOT NULL,
      layout     TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT,
      PRIMARY KEY (owner, role)
    );
  `);
}

/** Миграция 5: заявка, объединённая с другой (requestMerge.js), — куда; в статистике не считается */
function requestMerged(db) {
  const cols = db.prepare('PRAGMA table_info(requests)').all().map((c) => c.name);
  if (!cols.includes('merged_into')) db.exec('ALTER TABLE requests ADD COLUMN merged_into INTEGER');
}

/** Фото в переписке: ссылка на файл (сохранённое фото клиента, бота или менеджера) */
function chatMediaRef(db) {
  const cols = db.prepare('PRAGMA table_info(bot_messages)').all().map((c) => c.name);
  if (!cols.includes('media_ref')) db.exec('ALTER TABLE bot_messages ADD COLUMN media_ref TEXT');
}

function chatTranslations(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS chat_translations (
    hash TEXT NOT NULL,
    lang TEXT NOT NULL,
    text TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (hash, lang)
  )`);
}

function internalArchive(db) {
  const cols = db.prepare('PRAGMA table_info(internal_requests)').all().map((c) => c.name);
  if (!cols.includes('archived_at')) db.exec('ALTER TABLE internal_requests ADD COLUMN archived_at TEXT');
}

/** Миграция 9: счётчики станций для вкладки «Схема» (metrics.js) */
function metricsTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS metrics_minute (
      key     TEXT NOT NULL,
      minute  INTEGER NOT NULL,
      calls   INTEGER NOT NULL DEFAULT 0,
      errors  INTEGER NOT NULL DEFAULT 0,
      ms_sum  REAL NOT NULL DEFAULT 0,
      ms_n    INTEGER NOT NULL DEFAULT 0,
      ms_max  REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (key, minute)
    );
    CREATE INDEX IF NOT EXISTS metrics_minute_time ON metrics_minute (minute);
    CREATE TABLE IF NOT EXISTS metrics_hour (
      key     TEXT NOT NULL,
      hour    INTEGER NOT NULL,
      calls   INTEGER NOT NULL DEFAULT 0,
      errors  INTEGER NOT NULL DEFAULT 0,
      ms_sum  REAL NOT NULL DEFAULT 0,
      ms_n    INTEGER NOT NULL DEFAULT 0,
      ms_max  REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (key, hour)
    );
    CREATE INDEX IF NOT EXISTS metrics_hour_time ON metrics_hour (hour);
    CREATE TABLE IF NOT EXISTS metrics_error (
      key      TEXT PRIMARY KEY,
      at       TEXT NOT NULL,
      message  TEXT NOT NULL
    );
  `);
}

/** Миграция 10: когда клиенту нужна техника — доставка или сам заберёт в офисе, и примерное время (бот спрашивает перед заявкой) */
function requestHandover(db) {
  addColumns(db, 'requests', [['handover', 'TEXT'], ['handover_time', 'TEXT']]);
}

/** Миграция 11: удаление сообщения клиенту из портала — id в мессенджере (куда ушло) и пометка «удалено» (кто, когда) */
function chatMessageDelete(db) {
  addColumns(db, 'bot_messages', [['ext_to', 'TEXT'], ['deleted_at', 'TEXT'], ['deleted_by', 'TEXT']]);
}

/** Миграция 12: внешность персонажа в «Игре» (фигура, кожа, волосы, одежда) — JSON, пусто — подбирает игра */
function staffAvatar(db) {
  addColumns(db, 'access_staff', [['avatar', 'TEXT']]);
}

/** Миграция 13: кому из сотрудников выплата (зарплата, переработка) — сотрудник из «Доступов» */
function expenseStaff(db) {
  addColumns(db, 'expenses', [['staff_id', 'INTEGER']]);
}

/** Миграция 14: «Ответ не нужен» — сообщение клиента до этого времени уже не ждёт ответа (кто отметил) */
function chatNoReply(db) {
  addColumns(db, 'bot_chats', [['no_reply_at', 'TEXT'], ['no_reply_by', 'TEXT']]);
}


/**
 * Миграция 35: «Ответ не нужен» — почему. Перед строкой «клиент ждёт ответа 30 мин» в группу ИИ читает
 * последние сообщения (leadRoute.js): клиент попрощался до следующего раза — отмечает сам, с причиной
 */
/**
 * Миграция 38: ремонт «до» какого дня (статус «Сервис» без даты не ставят) — календарь, сайт и боты видят конец ремонта.
 * booking_checks — сверка дат будущей брони с Автопрокатом: «Верно: портал» (подпись — бронь портала и даты в WS;
 * поменялось что-то из этого — проверка снова нужна)
 */
function repairUntil(db) {
  addColumns(db, 'fleet_vehicles', [['repair_until', 'TEXT']]);
  db.exec(`
    CREATE TABLE IF NOT EXISTS booking_checks (
      sig       TEXT PRIMARY KEY,
      plate_key TEXT NOT NULL,
      choice    TEXT NOT NULL,
      by_email  TEXT,
      by_name   TEXT,
      at        TEXT NOT NULL
    ) WITHOUT ROWID;
  `);
}

/**
 * Миграция 39: удаление статуса админом (аренда, бронь, ремонт — ошибочно поставили). Карточка уходит
 * из статусов, календаря и сверки; здесь — кто, когда, почему и что именно скрыто (refs: события портала
 * «portal:id» — их отменяет undone_at; отчёты группы «group:id:госномер» и записи ремонта «log:id» — скрыты этой таблицей)
 */
function statusDeletes(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS status_deletes (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      card_kind  TEXT NOT NULL,
      card_no    TEXT,
      plate_key  TEXT NOT NULL,
      plate      TEXT,
      date_from  TEXT,
      date_to    TEXT,
      client     TEXT,
      reason     TEXT NOT NULL,
      refs       TEXT NOT NULL,
      by_email   TEXT,
      by_name    TEXT,
      at         TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS status_deletes_plate ON status_deletes (plate_key);
  `);
}

/**
 * Миграция 40: правка сообщения в рабочей группе WhatsApp. wa_edit: 'ok' — новую версию прочитали и отчёт
 * переразобран; 'unread' — сообщение исправили, но прочитать правку не удалось (в портале может быть старая версия)
 */
function waEdits(db) {
  addColumns(db, 'wa_messages', [['wa_edit', 'TEXT'], ['wa_edit_at', 'TEXT']]);
}

/** Миграция 37: аренды из Автопроката за год (раз в сутки) — сверка аренд видит и старые аренды без портала */
function wsRentHistory(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ws_rent_history (
      car_id    TEXT NOT NULL,
      plate_key TEXT NOT NULL,
      plate     TEXT,
      seg_from  TEXT NOT NULL,
      seg_to    TEXT NOT NULL,
      PRIMARY KEY (car_id, seg_from)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS ws_rent_history_from ON ws_rent_history (seg_from);
  `);
}

/**
 * Миграция 36: «Финансы» → «🔎 Сверка аренд» (rentRecon.js).
 * rent_free — аренда бесплатно (партнёр, друг, тест-драйв, своя поездка): кто отметил и кто подтвердил
 * (менеджер отмечает — ждёт владельца или админа). Ключ аренды: d<id> — карточка аренды,
 * ws:<госномер>:<день> — аренда только в Автопрокате.
 * rent_pay_links — деньги без машины, привязанные к аренде руками: m<id> — касса портала, g<id> — отчёт группы
 */
function rentRecon(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS rent_free (
      rental_key  TEXT PRIMARY KEY,
      plate       TEXT,
      reason      TEXT NOT NULL,
      comment     TEXT,
      by_email    TEXT,
      by_name     TEXT,
      at          TEXT NOT NULL,
      approved_by TEXT,
      approved_at TEXT
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS rent_pay_links (
      pay_key    TEXT PRIMARY KEY,
      rental_key TEXT NOT NULL,
      by_email   TEXT,
      by_name    TEXT,
      at         TEXT NOT NULL
    ) WITHOUT ROWID;
  `);
}

function chatNoReplyNote(db) {
  addColumns(db, 'bot_chats', [['no_reply_note', 'TEXT']]);
}

/** Миграция 15: «сверено» — день ('2026-12-04') или месяц ('2026-12'): кто, когда, комментарий */
function finChecks(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS fin_checks (
      key      TEXT PRIMARY KEY,
      done     INTEGER NOT NULL DEFAULT 0,
      comment  TEXT,
      by_email TEXT,
      by_name  TEXT,
      at       TEXT NOT NULL
    );
  `);
}

/**
 * Миграция 16: база знаний (клиентский бот, «Помощник», сайт). Заметки для ИИ из вкладки
 * «Боты» переезжают сюда пунктом; первые правила владельца — доставка, часы, права.
 */
function knowledgeBase(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS kb_items (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      icon       TEXT,
      title      TEXT NOT NULL,
      body       TEXT NOT NULL,
      for_client INTEGER NOT NULL DEFAULT 1,
      for_staff  INTEGER NOT NULL DEFAULT 1,
      for_site   INTEGER NOT NULL DEFAULT 0,
      site_tr    TEXT,
      sort       INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      updated_by TEXT
    );
  `);
  const at = new Date().toISOString();
  const add = db.prepare(`INSERT INTO kb_items (icon, title, body, for_client, for_staff, for_site, site_tr, sort, updated_at, updated_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'система')`);
  const tr = (en, th, zh) => JSON.stringify({ en: { title: en[0], body: en[1] }, th: { title: th[0], body: th[1] }, zh: { title: zh[0], body: zh[1] } });
  add.run('🚚', 'Доставка по Пхукету', 'Доставка по Пхукету — 500 ฿.', 1, 1, 1, tr(
    ['Delivery in Phuket', 'Delivery within Phuket — 500 ฿.'],
    ['ส่งรถในภูเก็ต', 'ค่าส่งรถในภูเก็ต 500 ฿'],
    ['普吉岛送车', '普吉岛内送车 500 ฿。']), 10, at);
  add.run('🕙', 'Время выдачи и возврата',
    'День выдачи и день возврата оплачиваются оба, поэтому привезём технику в любое время с 10:00 до 19:00. Вернуть технику можно до 18:00 — за час до закрытия.', 1, 1, 1, tr(
      ['Pick-up and return times', 'The pick-up day and the return day are both paid, so we deliver the vehicle at any time from 10:00 to 19:00. You can return it until 18:00 — an hour before closing.'],
      ['เวลารับและคืนรถ', 'วันรับรถและวันคืนรถคิดค่าเช่าทั้งสองวัน เราจึงส่งรถให้ได้ทุกเวลาตั้งแต่ 10:00 ถึง 19:00 น. คืนรถได้จนถึง 18:00 น. (ก่อนปิดหนึ่งชั่วโมง)'],
      ['取车和还车时间', '取车日和还车日都计费，因此我们可在 10:00 至 19:00 之间的任何时间送车。还车请在 18:00 前（关门前一小时）。']), 20, at);
  add.run('🪪', 'Если нет водительских прав',
    'Технически мы можем сдать технику в аренду и без прав, но ответственность за управление техникой без соответствующих прав несёт арендатор.', 1, 1, 1, tr(
      ['No driving licence?', 'Technically we can rent out a vehicle without a licence, but the renter is responsible for driving it without the proper licence.'],
      ['ไม่มีใบขับขี่?', 'ในทางเทคนิคเราให้เช่ารถได้แม้ไม่มีใบขับขี่ แต่ผู้เช่าต้องรับผิดชอบเองในการขับขี่โดยไม่มีใบขับขี่ที่ถูกต้อง'],
      ['没有驾照？', '从技术上讲，没有驾照我们也可以出租车辆，但无相应驾照驾驶的责任由租车人承担。']), 30, at);
  // Заметки для ИИ из вкладки «Боты» — отдельным пунктом (только боты, на сайт — нет)
  const old = db.prepare("SELECT value FROM settings WHERE key = 'bots.client.facts'").get()?.value || '';
  if (old.trim()) add.run('📝', 'Заметки для бота (из вкладки «Боты»)', old.trim().slice(0, 4000), 1, 1, 0, null, 40, at);
  db.prepare("DELETE FROM settings WHERE key = 'bots.client.facts'").run();
}

/**
 * Миграция 17: доставка 500 ฿ — за одну поездку (привезти или забрать), так её считает
 * калькулятор сайта. Текст правим, только если владелец его ещё не менял.
 */
function kbDeliveryOneWay(db) {
  const row = db.prepare("SELECT id FROM kb_items WHERE body = 'Доставка по Пхукету — 500 ฿.'").get();
  if (!row) return;
  const tr = { en: { title: 'Delivery in Phuket', body: 'Delivery within Phuket — 500 ฿ each way: we bring the vehicle to you or pick it up from you at the end of the rental.' },
    th: { title: 'ส่งรถในภูเก็ต', body: 'ค่าส่งรถในภูเก็ต 500 ฿ ต่อเที่ยว: นำรถไปส่งให้คุณ หรือไปรับรถคืนจากคุณเมื่อสิ้นสุดการเช่า' },
    zh: { title: '普吉岛送车', body: '普吉岛内送车单程 500 ฿：送车上门或租期结束时上门取车，各算一次。' } };
  db.prepare("UPDATE kb_items SET body = ?, site_tr = ?, updated_at = ?, updated_by = 'система' WHERE id = ?")
    .run('Доставка по Пхукету — 500 ฿ в одну сторону: привезти технику вам или забрать её у вас в конце аренды.', JSON.stringify(tr), new Date().toISOString(), row.id);
}

/**
 * Миграция 18: «Закрытие дня» бухгалтера. fin_close — принятые цифры дня ('2026-12-04') или
 * итоги закрытого месяца ('2026-12'); fin_close_log — кто закрыл, исправил, закрыл или открыл месяц.
 */
function finClose(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS fin_close (
      key      TEXT PRIMARY KEY,
      data     TEXT NOT NULL,
      comment  TEXT,
      by_email TEXT,
      by_name  TEXT,
      at       TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS fin_close_log (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      key      TEXT NOT NULL,
      action   TEXT NOT NULL,
      before   TEXT,
      after    TEXT,
      comment  TEXT,
      by_email TEXT,
      by_name  TEXT,
      at       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS fin_close_log_key ON fin_close_log (key, id);
  `);
}

/** Daily Report бухгалтера: отчёт кассы за день в портале (finDaily.js) и запись в её Google-таблицу */
function finDaily(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS fin_daily (
      day          TEXT PRIMARY KEY,
      data         TEXT NOT NULL,
      by_email     TEXT,
      by_name      TEXT,
      at           TEXT NOT NULL,
      created_at   TEXT NOT NULL,
      imported     INTEGER NOT NULL DEFAULT 0,
      sheet_status TEXT,
      sheet_at     TEXT,
      sheet_error  TEXT
    );
  `);
}

/**
 * Миграция 20: налог и ОСАГО, КАСКО — до какой даты (карточка техники); сервисная книжка
 * (записи ТО: дата, пробег, что сделали); отметки отправленных напоминаний
 */
function vehicleCare(db) {
  addColumns(db, 'fleet_vehicles', [['tax_until', 'TEXT'], ['casco_until', 'TEXT']]);
  db.exec(`
    CREATE TABLE IF NOT EXISTS vehicle_service (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id INTEGER NOT NULL,
      day        TEXT NOT NULL,
      km         INTEGER,
      works      TEXT NOT NULL,
      other      TEXT,
      note       TEXT,
      source     TEXT NOT NULL DEFAULT 'card',
      by_email   TEXT,
      by_name    TEXT,
      at         TEXT NOT NULL,
      deleted    INTEGER NOT NULL DEFAULT 0,
      deleted_by TEXT,
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS vehicle_service_vehicle ON vehicle_service (vehicle_id, day);
    CREATE TABLE IF NOT EXISTS care_reminders (
      key TEXT PRIMARY KEY,
      at  TEXT NOT NULL
    );
  `);
}

/**
 * Миграция 21: кто и когда отправил Daily Report в WhatsApp; вкладки, уже записанные в Google,
 * переписать заново — дата в ячейке A2 была формулой DATE(…), в русской локали это #ERROR!
 */
function finDailyWa(db) {
  addColumns(db, 'fin_daily', [['wa_status', 'TEXT'], ['wa_at', 'TEXT'], ['wa_by', 'TEXT']]);
  db.exec("UPDATE fin_daily SET sheet_status = 'pending', sheet_error = NULL WHERE sheet_status = 'ok'");
}

/**
 * Миграция 22: заявки механику — вкладка «🔧 Сервис» (serviceJobs.js). Внешние ставит портал
 * (ТО, ремонт, подготовка к выдаче; auto_key — чтобы не ставить дважды), внутренние — сотрудники.
 * Этапы: new → accepted → work → parts → done | lost. История и комментарии — service_job_notes
 */
function serviceJobs(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS service_jobs (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      kind             TEXT NOT NULL,
      auto_key         TEXT,
      vehicle_id       INTEGER,
      plate            TEXT,
      title            TEXT,
      details          TEXT,
      info             TEXT,
      due              TEXT,
      priority         TEXT NOT NULL DEFAULT 'normal',
      stage            TEXT NOT NULL DEFAULT 'new',
      stage_at         TEXT NOT NULL,
      stage_by         TEXT,
      assignee_email   TEXT,
      assignee_name    TEXT,
      created_at       TEXT NOT NULL,
      created_by_email TEXT,
      created_by_name  TEXT,
      updated_at       TEXT NOT NULL,
      repair_set       INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS service_jobs_auto ON service_jobs (auto_key) WHERE auto_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS service_jobs_stage ON service_jobs (stage, updated_at);
    CREATE TABLE IF NOT EXISTS service_job_notes (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id   INTEGER NOT NULL,
      at       TEXT NOT NULL,
      by_email TEXT,
      by_name  TEXT,
      kind     TEXT NOT NULL,
      text     TEXT
    );
    CREATE INDEX IF NOT EXISTS service_job_notes_job ON service_job_notes (job_id, id);
  `);
}

/**
 * Миграция 23: доставка по времени — по всему Пхукету; 11:00–18:00 — 500 ฿ в одну сторону, в другое время — 900 ฿,
 * к открытию (10:00, например в аэропорт) водитель выезжает за час — обычно 800 ฿. Пункт базы знаний меняем,
 * только если он всё ещё такой, каким его записала миграция 17 (правку владельца не трогаем)
 */
function kbDeliveryHours(db) {
  const row = db.prepare("SELECT id FROM kb_items WHERE body = 'Доставка по Пхукету — 500 ฿ в одну сторону: привезти технику вам или забрать её у вас в конце аренды.'").get();
  if (!row) return;
  const tr = {
    en: { title: 'Delivery in Phuket', body: 'Delivery and pick-up anywhere in Phuket, the location does not matter. 11:00–18:00 — 500 ฿ each way: we bring the vehicle to you or pick it up from you at the end of the rental. At other times — 900 ฿. We open at 10:00: if you need the vehicle by 10:00 (for example, at the airport), the driver leaves an hour before opening — usually 800 ฿.' },
    th: { title: 'ส่งรถในภูเก็ต', body: 'ส่งและรับรถได้ทุกที่ในภูเก็ต 11:00–18:00 ค่าส่ง 500 ฿ ต่อเที่ยว: นำรถไปส่งให้คุณ หรือไปรับรถคืนจากคุณเมื่อสิ้นสุดการเช่า นอกเวลานี้ 900 ฿ ร้านเปิด 10:00 หากต้องการรับรถเวลา 10:00 (เช่น ที่สนามบิน) คนขับต้องออกก่อนร้านเปิด 1 ชั่วโมง โดยปกติ 800 ฿' },
    zh: { title: '普吉岛送车', body: '普吉岛全岛送车或取车，地点不限。11:00–18:00 单程 500 ฿：送车上门或租期结束时上门取车，各算一次。其他时间 900 ฿。我们 10:00 开门：如需 10:00 交车（例如在机场），司机需在开门前一小时出发，通常 800 ฿。' }
  };
  db.prepare("UPDATE kb_items SET body = ?, site_tr = ?, updated_at = ?, updated_by = 'система' WHERE id = ?")
    .run('Доставка и возврат по всему Пхукету, место не важно. С 11:00 до 18:00 — 500 ฿ в одну сторону: привезти технику вам или забрать её у вас в конце аренды. В другое время — 900 ฿. Мы открываемся в 10:00: если технику нужно привезти к 10:00 (например, в аэропорт), водитель выезжает за час до открытия — обычно это 800 ฿.',
      JSON.stringify(tr), new Date().toISOString(), row.id);
}

/** Миграция 25: клиент взятой заявки ждёт ответа человека — с какого сообщения и когда сказали группе (leadRoute.js) */
function leadWaits(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS lead_waits (
    chat_key   TEXT PRIMARY KEY,
    request_id INTEGER,
    since      TEXT NOT NULL,
    alerted_at TEXT
  )`);
}

/** Миграция 26: охранник бота для клиентов — кого остановил, кого заблокировали, журнал решений */
/** «💬 Диалоги»: шаги воронки, до которых дошёл клиент (по дням), и последний вердикт ИИ по диалогу */
function dialogsTab(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS bot_funnel (
    chat_key TEXT NOT NULL,
    day      TEXT NOT NULL,
    stage    TEXT NOT NULL,
    at       TEXT NOT NULL,
    PRIMARY KEY (chat_key, day, stage)
  );
  CREATE INDEX IF NOT EXISTS bot_funnel_day ON bot_funnel (day);
  CREATE TABLE IF NOT EXISTS dialog_verdicts (
    chat_key  TEXT PRIMARY KEY,
    outcome   TEXT NOT NULL,
    cause     TEXT,
    reason    TEXT,
    bot_error TEXT,
    upto      TEXT NOT NULL,
    at        TEXT NOT NULL,
    source    TEXT NOT NULL
  );`);
}

function botGuard(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS bot_guard (
    chat_key   TEXT PRIMARY KEY,
    state      TEXT NOT NULL,
    reason     TEXT,
    detail     TEXT,
    sample     TEXT,
    at         TEXT NOT NULL,
    until      TEXT,
    decided_by TEXT,
    decided_at TEXT
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS bot_guard_log (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_key TEXT NOT NULL,
    at       TEXT NOT NULL,
    action   TEXT NOT NULL,
    reason   TEXT,
    detail   TEXT,
    by_name  TEXT
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS bot_guard_log_chat ON bot_guard_log (chat_key, id)');
}

/**
 * Миграция 28: вкладка «👥 Персонал». Статус человека: приостановлен или уволен (выключенный
 * в «Доступах» без пометки — приостановлен). Модели ботов ①–③: Sonnet по умолчанию (решение
 * владельца: Opus — только у сложных помощников); выбранную админом модель не трогаем.
 */
function teamTab(db) {
  addColumns(db, 'access_staff', [['work_status', 'TEXT']]);
  const set = db.prepare(`INSERT INTO settings (key, value) VALUES (?, 'claude-sonnet-5-5')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE settings.value = ''`);
  for (const key of ['bots.client.model', 'ai.bot.docs.model', 'ai.bot.assistant.model']) set.run(key);
}

/**
 * Миграция 29: «Показатели» по дням — ставка за день у сотрудника и отметки активности в портале
 * (15-минутные отрезки, когда человек касался портала: загрузка считается по ним и по действиям)
 */
function teamActivity(db) {
  addColumns(db, 'access_staff', [['day_rate', 'INTEGER']]);
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_activity (
      email TEXT NOT NULL,
      day   TEXT NOT NULL,
      slot  INTEGER NOT NULL,
      PRIMARY KEY (email, day, slot)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS staff_activity_day ON staff_activity (day);
  `);
}

/**
 * Миграция 30: Счетовод ④ — отдельный ИИ-бот для денег (был частью бота ②). Его настройки: что
 * задали заранее в «Персонале» (вакансия), иначе — как было у бота ② (выключатель, модель, глубина),
 * модель не выбрана — Sonnet. У разбора сообщения — сколько фото чеков и переводов прочитано.
 */
function ledgerBot(db) {
  addColumns(db, 'fin_ai', [['photos', 'INTEGER'], ['photo_ids', 'TEXT']]);
  const get = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
  const set = (key, value) => db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO NOTHING`).run(key, String(value));
  let early = {};
  try { early = JSON.parse(get('team.ai.ledger') || '{}') || {}; } catch { early = {}; }
  const docsOn = get('ai.bot.docs.on');
  if (docsOn !== null) set('ai.bot.ledger.on', docsOn);
  // Модель — выбранная в карточке вакансии «Персонала», иначе Sonnet (решение владельца: Opus — только Продажнику)
  set('ai.bot.ledger.model', early.model || 'claude-sonnet-5-5');
  const depth = get('ai.bot.docs.depth');
  if (depth) set('ai.bot.ledger.depth', depth);
  if (Number(early.budgetUsd) > 0) set('ai.bot.ledger.budget_usd', Number(early.budgetUsd));
}

/**
 * Миграция 31: Инспектор ⑤ — ИИ-бот отдела «Сервис» (список механику). Таблицы: что ИИ сказал о
 * заметке в отчёте о возврате и какие пункты списка скрыли или по каким поставили задачу. Модель —
 * выбранная заранее в карточке вакансии «Персонала», иначе Haiku (простые проверки).
 */
function inspectorBot(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS inspector_notes (
      msg_id     TEXT PRIMARY KEY,
      at         TEXT NOT NULL,
      plate      TEXT,
      status     TEXT NOT NULL,
      damage     INTEGER,
      ru         TEXT,
      en         TEXT,
      th         TEXT,
      model      TEXT,
      usd        REAL,
      tries      INTEGER NOT NULL DEFAULT 0,
      error      TEXT,
      checked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS inspector_notes_status ON inspector_notes (status, at);
    CREATE TABLE IF NOT EXISTS inspector_marks (
      key      TEXT PRIMARY KEY,
      action   TEXT NOT NULL,
      job_id   INTEGER,
      by_email TEXT,
      by_name  TEXT,
      at       TEXT NOT NULL
    );
  `);
  const get = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
  const set = (key, value) => db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO NOTHING`).run(key, String(value));
  let early = {};
  try { early = JSON.parse(get('team.ai.inspector') || '{}') || {}; } catch { early = {}; }
  set('ai.bot.inspector.model', early.model || 'claude-haiku-5-5');
  if (early.depth) set('ai.bot.inspector.depth', early.depth);
  if (Number(early.budgetUsd) > 0) set('ai.bot.inspector.budget_usd', Number(early.budgetUsd));
}

/**
 * Миграция 32: Диспетчер ⑥ — ИИ-бот отдела «Логистика» (отчёт по курьерам во вкладке «🚚 Логистика»).
 * Таблица: что ИИ сказал о сообщении курьера, которое портал не понял. Модель — выбранная заранее в
 * карточке вакансии «Персонала», иначе Haiku (простые проверки).
 */
function dispatcherBot(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS dispatcher_notes (
      msg_id     TEXT PRIMARY KEY,
      at         TEXT NOT NULL,
      staff_id   TEXT,
      status     TEXT NOT NULL,
      relevant   INTEGER,
      kind       TEXT,
      ru         TEXT,
      en         TEXT,
      th         TEXT,
      model      TEXT,
      usd        REAL,
      tries      INTEGER NOT NULL DEFAULT 0,
      error      TEXT,
      checked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS dispatcher_notes_at ON dispatcher_notes (at);
    CREATE INDEX IF NOT EXISTS dispatcher_notes_status ON dispatcher_notes (status, at);
  `);
  const get = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
  const set = (key, value) => db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO NOTHING`).run(key, String(value));
  let early = {};
  try { early = JSON.parse(get('team.ai.dispatcher') || '{}') || {}; } catch { early = {}; }
  set('ai.bot.dispatcher.model', early.model || 'claude-haiku-5-5');
  if (early.depth) set('ai.bot.dispatcher.depth', early.depth);
  if (Number(early.budgetUsd) > 0) set('ai.bot.dispatcher.budget_usd', Number(early.budgetUsd));
}

/**
 * Миграция 33: «🏛 Совет ИИ-агентов» — шесть ИИ-агентов отделов (бывшие «помощники») заработали.
 * Таблица: разговор владельца или админа с каждым агентом (свой у каждого человека). Модель, глубина
 * и лимит — выбранные заранее в карточке вакансии «Персонала», иначе Opus у Продажника, Sonnet у остальных.
 */
function councilAgents(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS council_messages (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      agent   TEXT NOT NULL,
      staff   TEXT NOT NULL,
      at      TEXT NOT NULL,
      role    TEXT NOT NULL,
      text    TEXT NOT NULL,
      period  TEXT,
      batch   TEXT,
      usd     REAL,
      cleared INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS council_messages_who ON council_messages (staff, agent, id);
  `);
  const get = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
  const set = (key, value) => db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO NOTHING`).run(key, String(value));
  for (const dept of ['mkt', 'sales', 'fin', 'hr', 'svc', 'log']) {
    const id = `head_${dept}`;
    let early = {};
    try { early = JSON.parse(get(`team.ai.${id}`) || '{}') || {}; } catch { early = {}; }
    set(`ai.bot.${id}.model`, early.model || (dept === 'sales' ? 'claude-opus-5-5' : 'claude-sonnet-5-5'));
    set(`ai.bot.${id}.depth`, ['low', 'medium', 'high'].includes(early.depth) ? early.depth : 'medium');
    if (Number(early.budgetUsd) > 0) set(`ai.bot.${id}.budget_usd`, Number(early.budgetUsd));
  }
}

/**
 * Миграция 34: должностные инструкции и цели ИИ-сотрудников («🪪 Персонал»).
 *   - team_job_versions: у ИИ-агента — его инструкция целиком (главный промпт), у ИИ-бота — «дополнения
 *     от админа» к основе, записанной в программе. Каждая правка — новая строка: видно историю, прошлую
 *     версию можно вернуть (она снова записывается как новая).
 *   - agent_goals: цели ИИ-агента на месяц — показатель из списка, который портал считает сам, и план.
 */
function teamJobsGoals(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS team_job_versions (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id TEXT NOT NULL,
      text     TEXT NOT NULL,
      at       TEXT NOT NULL,
      by       TEXT
    );
    CREATE INDEX IF NOT EXISTS team_job_versions_who ON team_job_versions (staff_id, id);

    CREATE TABLE IF NOT EXISTS agent_goals (
      agent  TEXT NOT NULL,
      month  TEXT NOT NULL,
      metric TEXT NOT NULL,
      plan   REAL NOT NULL,
      pos    INTEGER NOT NULL DEFAULT 0,
      at     TEXT NOT NULL,
      by     TEXT,
      PRIMARY KEY (agent, month, metric)
    ) WITHOUT ROWID;
  `);
}

/** Миграция 24: где живёт клиент — отель или адрес (поле формы брони на сайте), видно в карточке заявки */
function requestStay(db) {
  addColumns(db, 'requests', [['client_stay', 'TEXT']]);
}

export const MIGRATIONS = [
  { version: 1, name: 'схема на декабрь 2026', up: schema2026 },
  { version: 2, name: 'индексы по времени для игры', up: gameTimeIndexes },
  { version: 3, name: 'уведомления на устройства', up: pushTables },
  { version: 4, name: 'расстановка блоков игры', up: gameLayouts },
  { version: 5, name: 'объединённые заявки', up: requestMerged },
  { version: 6, name: 'фото в переписке', up: chatMediaRef },
  { version: 7, name: 'перевод переписки', up: chatTranslations },
  { version: 8, name: 'архив внутренних заявок', up: internalArchive },
  { version: 9, name: 'счётчики станций схемы', up: metricsTables },
  { version: 10, name: 'время доставки или самовывоза в заявке', up: requestHandover },
  { version: 11, name: 'удаление сообщений в переписке', up: chatMessageDelete },
  { version: 12, name: 'внешность персонажей игры', up: staffAvatar },
  { version: 13, name: 'сотрудник в выплате зарплаты', up: expenseStaff },
  { version: 14, name: 'ответ клиенту не нужен', up: chatNoReply },
  { version: 15, name: 'сверка с бухгалтером: отметки «сверено»', up: finChecks },
  { version: 16, name: 'база знаний для ботов и сайта', up: knowledgeBase },
  { version: 17, name: 'доставка 500 ฿ в одну сторону', up: kbDeliveryOneWay },
  { version: 18, name: 'закрытие дня бухгалтера', up: finClose },
  { version: 19, name: 'Daily Report бухгалтера в портале', up: finDaily },
  { version: 20, name: 'налог и ОСАГО техники, сервисная книжка', up: vehicleCare },
  { version: 21, name: 'Daily Report: отправка в WhatsApp, дата в Google числом', up: finDailyWa },
  { version: 22, name: 'заявки механику (вкладка «Сервис»)', up: serviceJobs },
  { version: 23, name: 'доставка по времени: днём 500 ฿, в другое время 900 ฿, к открытию 800 ฿', up: kbDeliveryHours },
  { version: 24, name: 'отель или адрес клиента в заявке', up: requestStay },
  { version: 25, name: 'клиент взятой заявки ждёт ответа ведущего (страховка 30 минут)', up: leadWaits },
  { version: 26, name: 'охранник бота для клиентов', up: botGuard },
  { version: 27, name: 'вкладка «Диалоги»: воронка и вердикты ИИ', up: dialogsTab },
  { version: 28, name: 'вкладка «Персонал»: статус сотрудника, модели ботов по умолчанию', up: teamTab },
  { version: 29, name: '«Показатели» по дням: ставка за день, активность в портале', up: teamActivity },
  { version: 30, name: 'Счетовод ④: свой ИИ-бот для денег, фото чеков и переводов', up: ledgerBot },
  { version: 31, name: 'Инспектор ⑤: список механику — налог, страховка, пробег, повреждения', up: inspectorBot },
  { version: 32, name: 'Диспетчер ⑥: отчёт по курьерам во вкладке «Логистика»', up: dispatcherBot },
  { version: 33, name: '«Совет ИИ-агентов»: шесть агентов отделов, разговоры с ними', up: councilAgents },
  { version: 34, name: 'Должностные инструкции и цели ИИ-сотрудников', up: teamJobsGoals },
  { version: 35, name: '«Ответ не нужен» от ИИ: почему (страховка 30 минут)', up: chatNoReplyNote },
  { version: 36, name: 'Сверка аренд: «Бесплатно» с причиной, деньги без машины → к аренде', up: rentRecon },
  { version: 37, name: 'Аренды Автопроката за год — для сверки аренд', up: wsRentHistory },
  { version: 38, name: 'Ремонт до какого дня; сверка дат броней с Автопрокатом', up: repairUntil },
  { version: 39, name: 'Удаление статуса админом (аренда, бронь, ремонт) с причиной', up: statusDeletes },
  { version: 40, name: 'Правки сообщений рабочей группы: прочитана ли новая версия', up: waEdits },
  { version: 41, name: 'Своя цена в договоре: менеджер сам даёт скидку до 30 %, причины «Друзья» и «Торг»', up: contractOwnPrice },
  { version: 42, name: 'Наличные агента вне офиса: сдал в офис, оставил себе комиссию', up: agentCash },
  { version: 43, name: 'Бронь «от агента»: отметка, вопрос «какой агент?», заявка агента', up: agentMarks },
  { version: 44, name: 'Скидки «Вне прайса»: проверено владельцем или админом, доплата', up: offPrice },
  { version: 45, name: 'Заявка ↔ бронь или аренда; проверки «нужен ли ответ»; предложения ИИ-агентов', up: requestLinks },
  { version: 46, name: 'Правила компании: разделы базы знаний, журнал изменений, предоплата брони', up: companyRules },
  { version: 47, name: 'Предоплата брони ниже правил: список владельцу и админу', up: prepayReviews },
  { version: 48, name: 'Договоры из отчётов рабочей группы: какой отчёт в каком договоре', up: groupContracts },
  { version: 49, name: 'Бронь с сайта через WhatsApp или Telegram: черновик заявки с кодом', up: siteDrafts },
  { version: 50, name: 'Агент: своя цена брони, запрос выплаты комиссии (аванс), куда переводить', up: agentOwnPrice },
  { version: 51, name: 'Агент: аванс комиссии по брони, долг, сдача наличных в счёт долга', up: agentAdvances },
  { version: 52, name: 'Заявки от сотрудников и агентов: отметка в заявке, запомненные номера', up: staffRequests },
  { version: 53, name: '🔎 Аналитик ⑦: действия, гипотезы, вопросы в группе; отпечатки фото; прошлые аренды', up: analystBot },
  { version: 54, name: 'Повтор отчёта в группе (не учитывается); рассуждение Аналитика', up: repeatsAndReasons },
  { version: 55, name: '📚 Правила компании: условия пробега (100 км в сутки, безлимит 2 000 ฿)', up: mileageRule },
  { version: 56, name: 'Аналитик: фото документов (налог, страховка), прочитанные ИИ', up: analystDocReads },
  { version: 57, name: 'Аналитик проверяет записи Наблюдателя: итог по каждому сообщению', up: analystObserverChecks },
  { version: 58, name: '📚 Правила компании: страховка мотоциклов и скутеров (Por Ror Bor)', up: insuranceRule },
  { version: 59, name: 'Аналитик читает фото рабочей группы: приборная панель, техпаспорт', up: analystPhotoReads },
  { version: 60, name: 'Финансы: рыночная оценка техники, своя оценка, баланс по дням', up: balanceAndValues },
  { version: 61, name: 'Финансы: одни и те же деньги в портале и в отчёте группы (склейка и «разные деньги»)', up: moneyTwinsTable },
  { version: 62, name: 'Неуверенность данных: цифры по дням (сумма, «не нашли оплату», ⚠, пустые поля)', up: uncertaintyHistory },
  { version: 63, name: 'Переписка: имя файла, отправленного клиенту', up: chatFileName },
  { version: 64, name: 'Заявка: бронь отменена — вопрос ведущему «Заявка ещё нужна?»', up: bookingCancelAsk },
  { version: 65, name: 'Смена госномера: старый номер помнится и ведёт к той же машине', up: plateAliases },
  { version: 66, name: 'Отмена брони с причиной («Клиент пропал» и др.) — для любой брони, и из отчёта группы', up: bookingCancels },
  { version: 67, name: 'Перенос броней из Автопроката по скриншотам', up: wsImports },
  { version: 68, name: 'Страховка: полис PRB для автомобилей, скутеров и мотоциклов, без сайта', up: insurancePrb },
  { version: 69, name: 'Реклама агента (метка объявления WhatsApp), техника продаж, приоритет заявок', up: adsAndSales },
  { version: 70, name: '📚 Правила компании: документы для аренды и поездки за пределы Пхукета', up: docsTripsRules },
  { version: 71, name: 'kokoncar.com: цифры Wix по дням (посетители, визиты, формы)', up: wixStatsTable },
  { version: 72, name: 'Сайты: уникальные посетители-люди за период (web_people)', up: webPeopleTable },
  { version: 73, name: '💰 Мотивация: ошибки отдела продаж по участникам (снимки «Обзора»)', up: motivationErrorsTable },
  { version: 74, name: 'Расходы: «из средств владельца» (выплаты агентам из своих денег)', up: expenseOwnerMoney },
  { version: 75, name: 'Комбо: куски заявки и брони на разных машинах', up: comboColumns },
  { version: 76, name: '⛔ Вариант заняли: отметка у заявки, чью машину забронировали', up: requestSnatchedTable },
  { version: 77, name: 'Маркетинг: короткий код источника для ссылок (без имени агента)', up: sourceShortCode },
  { version: 78, name: 'Переписка: клиент заблокировал бота в Telegram', up: chatBlocked },
  { version: 79, name: 'Переписка: сообщения, которые бот начал сам, доставка и «не пишите мне»', up: autoMessages },
  { version: 80, name: 'Инвесторы: выплата знает запись бухгалтера, по которой её нашли', up: investorPayoutSource },
  { version: 81, name: 'ИИ: все сотрудники на Sonnet 5.6, глубина Medium, у сложных задач Extra', up: allSonnet56 },
  { version: 82, name: '📋 Инвентаризация парка по фото: проверки и фотографии', up: inventoryTables },
  { version: 83, name: 'Ещё один вход в тот же кабинет: своя почта, имя и WhatsApp', up: secondLogins },
  { version: 84, name: 'Наличные, которых бухгалтер не нашла: вопросы сотрудникам', up: cashAsks },
  { version: 85, name: 'Журнал ошибок, выученные правила чтения отчётов', up: learningTables },
  { version: 86, name: 'Учёт счетов: Алексей USDT, рубли, баты и счёт компании', up: accountTables },
  { version: 87, name: 'Вкладка «Сервер»: самые долгие запросы', up: slowRequestsTable },
  { version: 88, name: 'Необработанные входящие: после перезапуска ни один диалог не теряется', up: inboxTable },
  { version: 89, name: 'Обучение: что показала каждая версия на проверенных отчётах', up: learningRunsTable },
  { version: 90, name: 'Отмены броней из рабочей группы; события, для которых у портала ещё нет правила', up: cancelReportsTable },
  { version: 91, name: 'Отменённая бронь помнит, что стало с предоплатой', up: cancelRefunds },
  { version: 92, name: 'Ответ «Верно: Автопрокат» записан в самом портале', up: checkDone },
  { version: 93, name: 'Инвесторы: сверенный расчёт за прошлые месяцы и день, с которого долг идёт в баланс', up: investorLedger },
  { version: 94, name: 'Инвесторы: расчёт за прошлое — тоже в балансе компании', up: (db) => addColumns(db, 'access_staff', [['investor_in_balance', 'INTEGER']]) },
  { version: 95, name: 'Инвесторы: откуда строка сверенного расчёта и сколько было у бухгалтера', up: (db) => addColumns(db, 'investor_ledger', [['origin', 'TEXT'], ['was', 'REAL']]) },
  { version: 96, name: 'Приход и возврат залога: «Что произошло» с первого шага операции', up: moneySaid },
  { version: 97, name: 'Расход с налогом или страховкой: отметка вместо номера машины', up: (db) => addColumns(db, 'expenses', [['no_car', 'TEXT']]) },
  { version: 98, name: 'Объединение заявок: как было — для «Разъединить»; «вариант заняли» той же поездкой', up: requestMergesTable },
  { version: 99, name: 'История кассы Автопроката: справка для Аналитика, в расчёты не входит', up: cashHistoryTable },
  { version: 100, name: 'Бот споткнулся: повтор, нет ответа ИИ, «вы не поняли» — два подряд зовут менеджера', up: botStumblesTable },
  { version: 101, name: '📚 Правила компании: оплата, шлемы, детское кресло, поездки на острова', up: (db) => addRules(db, CLIENT_ANSWERS_RULES, 0) },
  { version: 102, name: 'Выкуп машины у инвестора: до какого дня его аренда и расходы, за сколько', up: investorExitsTable },
  { version: 103, name: 'Инвесторы: день последней сверки – отчёт начинается с него', up: (db) => addColumns(db, 'access_staff', [['investor_checked_on', 'TEXT']]) },
  { version: 104, name: 'Автопилот: события пульта, оплаты по чекам и скидки', up: autopilotTables },
  { version: 105, name: 'Автопилот: разговор с сотрудниками, черновики отчётов и деньги на руках', up: autopilotStaffTables },
  { version: 106, name: 'Автопилот: рабочий телефон — переписки до бота, кто пишет, группы с указаниями', up: workPhoneTables },
  { version: 107, name: 'Инвесторы: закрытые сверки — отчёт и остаток, которые больше не меняются', up: investorClosings },
  { version: 108, name: 'Пульт: вопросы и задания людям, действия диспетчера с возвратом', up: pultTasks },
  { version: 109, name: 'Рабочий телефон: кому ответ не нужен — строки нет, пока клиент не напишет снова', up: workHidden },
  { version: 110, name: 'Курс валют по дням: платёж в валюте считаем по курсу дня оплаты', up: fxDaysTable },
  { version: 111, name: 'ИИ-диспетчер: решения с основанием, ответы владельца и что ему можно без вопроса', up: deskTables },
  { version: 112, name: 'ИИ-диспетчер: что произошло и что проверил Аналитик — рядом с решением', up: deskChecked },
  { version: 113, name: 'Помесячная оплата продлевает аренду: что оплачено, до какого дня и кто подтвердил', up: monthPays },
  { version: 114, name: 'Курьеры: какое задание кому ушло, кто взял, и как клиент возвращает технику', up: courierRuns }
];

/**
 * Миграция 75: комбо (решение владельца 22.12) — нужная модель на часть срока, на остальные дни замена.
 * requests.combo — план комбо, на который согласился клиент (JSON, combo.js); bookings.combo_id — брони
 * одного комбо (куски на разных машинах) связаны общим номером
 */
function comboColumns(db) {
  addColumns(db, 'requests', [['combo', 'TEXT']]);
}

/**
 * Миграция 76: «⛔ Вариант заняли» (решение владельца 22.12, requestSnatched.js). У открытой заявки не осталось
 * свободных машин её модели на её даты — последнюю забронировали после заявки. by_ref — бронь или аренда, которая
 * заняла машину (номер карточки, автор, клиент); alts — похожие свободные модели, combo — комбо, offer — текст
 * клиенту на его языке; quiet — отметили без уведомлений (бронь старше суток); told_at — push и группа;
 * bot_at — 2 рабочих часа без действий, бот сам предложил клиенту; cleared_at — машина снова свободна,
 * заявку забронировали или закрыли
 */
function requestSnatchedTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS request_snatched (
      request_id  INTEGER PRIMARY KEY,
      at          TEXT NOT NULL,
      model       TEXT NOT NULL DEFAULT '',
      date_from   TEXT,
      date_to     TEXT,
      plate       TEXT,
      by_kind     TEXT,
      by_no       TEXT,
      by_name     TEXT,
      by_client   TEXT,
      by_at       TEXT,
      alts        TEXT NOT NULL DEFAULT '[]',
      combo       TEXT,
      offer       TEXT,
      quiet       INTEGER NOT NULL DEFAULT 0,
      told_at     TEXT,
      bot_at      TEXT,
      cleared_at  TEXT,
      cleared_why TEXT
    );
    CREATE INDEX IF NOT EXISTS request_snatched_open ON request_snatched (cleared_at);
  `);
}

/**
 * Миграция 43: бронь «от агента» (решение владельца 11.12). Отметка у брони из отчёта группы
 * (ref «group:<id сообщения>»), брони портала («portal:<id>») или операции брони («op:<id>»):
 * set — агент записан (заявка с его меткой — request_id; request_made — заявку завела отметка),
 * ask — в отчёте «Agent» без имени, портал спрашивает автора, админа и группу (ask_wa_id — вопрос бота),
 * none — «не агент» или отметку сняли
 */
function agentMarks(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_marks (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      ref          TEXT NOT NULL UNIQUE,
      kind         TEXT NOT NULL DEFAULT 'booking',
      state        TEXT NOT NULL,
      plates       TEXT,
      model        TEXT,
      date_from    TEXT,
      date_to      TEXT,
      contact      TEXT,
      client_name  TEXT,
      report_at    TEXT,
      author       TEXT,
      author_name  TEXT,
      hint         TEXT,
      source_id    INTEGER,
      agent_email  TEXT,
      agent_name   TEXT,
      request_id   INTEGER,
      request_made INTEGER NOT NULL DEFAULT 0,
      how          TEXT,
      set_by_email TEXT,
      set_by_name  TEXT,
      set_at       TEXT,
      ask_wa_id    TEXT,
      asked_at     TEXT,
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_marks_state ON agent_marks (state);
  `);
}

/**
 * Миграция 42: агент вне офиса сам берёт деньги у клиентов (решение владельца 11.12). Сколько у него
 * на руках, портал считает по его записям в кассе; здесь — когда он сдал деньги в офис и сколько
 * оставил себе в счёт комиссии (это ещё и выплата комиссии: payout_id → agent_payouts)
 */
function agentCash(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_cash (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_email TEXT NOT NULL,
      staff_name  TEXT,
      source_id   INTEGER,
      at          TEXT NOT NULL,
      currency    TEXT NOT NULL DEFAULT 'THB',
      amount      REAL NOT NULL DEFAULT 0,
      kept        INTEGER NOT NULL DEFAULT 0,
      payout_id   INTEGER,
      note        TEXT,
      by_email    TEXT,
      by_name     TEXT,
      deleted_at  TEXT,
      deleted_by  TEXT
    );
    CREATE INDEX IF NOT EXISTS agent_cash_staff ON agent_cash (staff_email);
  `);
}

/**
 * Миграция 41: цена договора «Полный прайс / Своя цена» (решение владельца 10.12). Менеджер сам даёт
 * скидку до 30 % от полного прайса — больше только с одобрения владельца или админа; в свой список
 * причин (если его меняли в «Настройках») — «Друзья» и «Торг» первыми.
 */
function contractOwnPrice(db) {
  const get = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
  const set = (key, value) => db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value);
  set('disc_approve_pct', '30');
  let list = null;
  try { list = JSON.parse(get('disc_reasons') || 'null'); } catch { list = null; }
  if (Array.isArray(list)) {
    const add = ['Друзья', 'Торг'].filter((r) => !list.includes(r));
    if (add.length) set('disc_reasons', JSON.stringify([...add, ...list].slice(0, 20)));
  }
}

/**
 * Миграция 44: скидка «Вне прайса» (решение владельца 11.12) — больше порога или «Свои»: ничего не
 * держит, владелец и админ разбирают её в портале: review = open → ok (проверено) или charge
 * (взять доплату charge_thb ฿: внутренняя заявка charge_task, внесли — charge_done_at, charge_paid)
 */
function offPrice(db) {
  addColumns(db, 'discounts', [
    ['review', 'TEXT'], ['review_by', 'TEXT'], ['review_at', 'TEXT'], ['review_note', 'TEXT'],
    ['charge_thb', 'INTEGER'], ['charge_task', 'INTEGER'], ['charge_done_at', 'TEXT'], ['charge_paid', 'INTEGER'], ['charge_by', 'TEXT']
  ]);
  db.exec("CREATE INDEX IF NOT EXISTS discounts_review ON discounts (review) WHERE review IN ('open', 'charge')");
}

/**
 * Миграция 45 (решение владельца 11.12):
 *  request_links — заявка ↔ бронь или аренда, оформленная не из заявки (отчёт группы «group:<id>»,
 *    событие портала «portal:<id>»): state = linked (привязана), ask (совпало только имя — спросить
 *    ведущего), no (ведущий сказал «не она»);
 *  reply_checks — что решила ИИ-проверка перед «клиент ждёт ответа 30 мин» (для Продажника);
 *  job_proposals — ИИ-агент предлагает правку правил бота (Продажник → «когда ответ не нужен» у ①):
 *    open → applied / rejected (решают владелец и админ) или replaced (агент предложил заново)
 */
function requestLinks(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS request_links (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id  INTEGER NOT NULL,
      ref         TEXT NOT NULL,
      kind        TEXT NOT NULL,
      plate       TEXT,
      model       TEXT,
      date_from   TEXT,
      date_to     TEXT,
      client      TEXT,
      state       TEXT NOT NULL,
      how         TEXT,
      by_email    TEXT,
      by_name     TEXT,
      at          TEXT NOT NULL,
      UNIQUE (request_id, ref)
    );
    CREATE INDEX IF NOT EXISTS request_links_ref ON request_links (ref);
    CREATE TABLE IF NOT EXISTS reply_checks (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_key    TEXT NOT NULL,
      request_id  INTEGER,
      at          TEXT NOT NULL,
      needs_reply INTEGER NOT NULL,
      moved       TEXT,
      reason      TEXT
    );
    CREATE INDEX IF NOT EXISTS reply_checks_request ON reply_checks (request_id);
    CREATE TABLE IF NOT EXISTS job_proposals (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id    TEXT NOT NULL,
      text        TEXT NOT NULL,
      reason      TEXT,
      by_agent    TEXT NOT NULL,
      asked_by    TEXT,
      at          TEXT NOT NULL,
      status      TEXT NOT NULL DEFAULT 'open',
      decided_by  TEXT,
      decided_at  TEXT
    );
  `);
}

/**
 * Миграция 46: «📚 Правила компании» — одна вкладка для всех сотрудников и агентов.
 * Пункты базы знаний делятся по разделам (аренда, доставка, деньги, агентам, другое);
 * журнал изменений правил (кто и когда поменял — сотрудникам видна пометка «🆕»);
 * пункт «Предоплата брони» — условия для клиентов, бота и сайта (сами ступени — в настройке prepay_rules).
 */
function companyRules(db) {
  addColumns(db, 'kb_items', [['section', 'TEXT'], ['key', 'TEXT']]);
  db.exec(`
    CREATE TABLE IF NOT EXISTS rules_log (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      at        TEXT NOT NULL,
      by_email  TEXT,
      by_name   TEXT,
      section   TEXT NOT NULL,
      title     TEXT NOT NULL,
      what      TEXT
    );
    CREATE INDEX IF NOT EXISTS rules_log_at ON rules_log (at);
  `);
  for (const row of db.prepare('SELECT id, title FROM kb_items WHERE section IS NULL').all()) {
    const t = String(row.title || '').toLowerCase();
    const section = /доставк/.test(t) ? 'delivery' : /заметки для бота/.test(t) ? 'other' : 'rent';
    db.prepare('UPDATE kb_items SET section = ? WHERE id = ?').run(section, row.id);
  }
  if (db.prepare("SELECT id FROM kb_items WHERE key = 'prepay_terms'").get()) return;
  const sort = (db.prepare('SELECT COALESCE(MAX(sort), 0) m FROM kb_items').get().m || 0) + 10;
  const tr = JSON.stringify({
    en: { title: 'Booking payment', body: 'To secure the vehicle for you, we take a booking payment. It is deducted from your total rental amount. The booking payment is non-refundable in case of cancellation or date changes, as we turn down other bookings to hold the dates for you. The amount depends on the season and the rental length — your manager will tell you.' },
    th: { title: 'เงินจองล่วงหน้า', body: 'เพื่อกันรถไว้ให้คุณ เราเก็บเงินจองล่วงหน้า ซึ่งจะหักออกจากค่าเช่าทั้งหมด เงินจองล่วงหน้าไม่สามารถคืนได้ในกรณียกเลิกหรือเปลี่ยนวันที่ เพราะเราต้องปฏิเสธการจองอื่นเพื่อกันวันไว้ให้คุณ จำนวนเงินขึ้นอยู่กับฤดูกาลและระยะเวลาเช่า ผู้จัดการจะแจ้งให้ทราบ' },
    zh: { title: '预订款', body: '为了为您保留车辆，我们收取预订款，该款项将从租金总额中扣除。如取消预订或更改日期，预订款不予退还，因为我们为您保留日期而拒绝了其他预订。金额取决于季节和租期，经理会告知您。' }
  });
  db.prepare(`INSERT INTO kb_items (icon, title, body, for_client, for_staff, for_site, site_tr, sort, updated_at, updated_by, section, key)
    VALUES ('💳', 'Предоплата брони', ?, 1, 1, 1, ?, ?, ?, 'система', 'money', 'prepay_terms')`).run(
    'Чтобы закрепить технику за клиентом, мы берём предоплату. Она вычитается из суммы аренды. Предоплата не возвращается при отмене брони или переносе дат: мы держим технику для клиента и отказываем другим. Сколько нужно, зависит от сезона и срока аренды — скажет менеджер.',
    tr, sort, new Date().toISOString());
}

/**
 * Миграция 47: бронь с предоплатой ниже правил компании («📚 Правила» → «Деньги») — владельцу и админу.
 *   state: open (менеджер — уже стоит, проверить), ask (агент вне офиса — ждёт решения),
 *   ok (проверено / одобрено), take (попросили взять предоплату take_thb — внутренняя заявка take_task),
 *   dropped (бронь отменили)
 */
/**
 * Миграция 48: договоры из отчётов рабочей группы (переход с Автопроката). Строка — отчёт
 * (group:<id>), событие портала (portal:<id>) или отрезок Автопроката (ws:<техника>:<с>) и договор,
 * в который он попал: создан из него, дополнен, связан с уже готовым договором или пропущен.
 */
function groupContracts(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS group_contracts (
      ref        TEXT PRIMARY KEY,
      doc_id     INTEGER,
      plate_key  TEXT,
      kind       TEXT,
      date_from  TEXT,
      date_to    TEXT,
      hash       TEXT,
      state      TEXT NOT NULL,
      at         TEXT NOT NULL,
      by_email   TEXT
    );
    CREATE INDEX IF NOT EXISTS group_contracts_doc ON group_contracts (doc_id);
  `);
}

/**
 * Бронь с сайта через WhatsApp или Telegram (siteDrafts.js): сайт сохраняет черновик заявки под коротким
 * кодом, клиент сам пишет боту с этим кодом — бот создаёт заявку. Телефона в черновике нет.
 * via — какую кнопку нажали (wa / tg); claimed_* — кто и когда прислал код, какая заявка создана.
 */
function siteDrafts(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS site_drafts (
      code        TEXT PRIMARY KEY,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL,
      via         TEXT,
      data        TEXT NOT NULL,
      claimed_at  TEXT,
      chat_key    TEXT,
      channel     TEXT,
      request_id  INTEGER
    );
    CREATE INDEX IF NOT EXISTS site_drafts_created ON site_drafts (created_at);
  `);
}

function prepayReviews(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS prepay_reviews (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      op_id        INTEGER NOT NULL,
      at           TEXT NOT NULL,
      by_email     TEXT,
      by_name      TEXT,
      agent        INTEGER NOT NULL DEFAULT 0,
      plate        TEXT,
      model        TEXT,
      client       TEXT,
      date_from    TEXT,
      date_to      TEXT,
      total        INTEGER,
      season       TEXT,
      level        TEXT,
      standard     INTEGER,
      floor        INTEGER,
      paid         INTEGER,
      reason       TEXT,
      comment      TEXT,
      state        TEXT NOT NULL,
      review_by    TEXT,
      review_at    TEXT,
      review_note  TEXT,
      take_thb     INTEGER,
      take_task    INTEGER
    );
    CREATE INDEX IF NOT EXISTS prepay_reviews_op ON prepay_reviews (op_id);
    CREATE INDEX IF NOT EXISTS prepay_reviews_open ON prepay_reviews (state) WHERE state IN ('open', 'ask');
  `);
}

/**
 * Миграция 50: агент ставит свою цену брони (не ниже прайса), его доля — цена минус доля компании
 * (прайс × (100 − %)); запрашивает выплату комиссии из кабинета, финансист закрывает задачу.
 * marketing_sources: own_price — можно «Своя цена», can_advance — можно просить аванс, payout_to — куда переводить.
 * agent_commissions.own_share — доля компании при «Своей цене» (null — обычный %).
 * agent_payouts: аванс по какой аренде (advance_key) и из какого запроса (request_id).
 * agent_payout_requests — запросы выплаты: сумма, аванс/начислено, задача финансиста, итог
 */
function agentOwnPrice(db) {
  addColumns(db, 'marketing_sources', [['own_price', 'INTEGER NOT NULL DEFAULT 1'], ['can_advance', 'INTEGER NOT NULL DEFAULT 1'], ['payout_to', 'TEXT']]);
  addColumns(db, 'agent_commissions', [['own_share', 'REAL']]);
  addColumns(db, 'agent_payouts', [['advance', 'INTEGER NOT NULL DEFAULT 0'], ['request_id', 'INTEGER']]);
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_payout_requests (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id    INTEGER NOT NULL,
      staff_email  TEXT,
      staff_name   TEXT,
      amount       REAL NOT NULL,
      accrued      REAL NOT NULL DEFAULT 0,
      advance      REAL NOT NULL DEFAULT 0,
      lines        TEXT NOT NULL DEFAULT '[]',
      payout_to    TEXT,
      note         TEXT,
      state        TEXT NOT NULL,
      task_id      INTEGER,
      wait_until   TEXT,
      done_how     TEXT,
      done_amount  REAL,
      done_method  TEXT,
      done_note    TEXT,
      payout_id    INTEGER,
      done_by      TEXT,
      done_at      TEXT,
      created_at   TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_payout_requests_source ON agent_payout_requests (source_id);
    CREATE INDEX IF NOT EXISTS agent_payout_requests_open ON agent_payout_requests (state) WHERE state IN ('open', 'wait');
  `);
}

/**
 * Миграция 51: аванс комиссии агенту и долг. agent_commissions.op_id — бронь портала, по которой начислено;
 * agent_payouts.advance_key — по какой брони или аренде выплачен аванс (advance = 1, пока она не закончилась);
 * agent_cash.debt — сколько из сданных батов ушло в счёт долга агента (выплатили авансом больше, чем начислилось)
 */
function agentAdvances(db) {
  addColumns(db, 'agent_commissions', [['op_id', 'INTEGER']]);
  addColumns(db, 'agent_payouts', [['advance_key', 'TEXT']]);
  addColumns(db, 'agent_cash', [['debt', 'REAL NOT NULL DEFAULT 0']]);
}

/**
 * Миграция 52: кто написал боту — сотрудник или агент (staffSender.js).
 * requests.sender — 'staff' | 'agent' | NULL (клиент); sender_note — роль или имя («Курьер», «Агент Мира»).
 * staff_contacts — номер (WhatsApp, последние 9 цифр) или чат Telegram, который отметили кнопкой
 * «👷 Это сотрудник» / «Это клиент»: отметка сильнее «Доступов» и рабочей группы
 */
function staffRequests(db) {
  addColumns(db, 'requests', [['sender', 'TEXT'], ['sender_note', 'TEXT']]);
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_contacts (
      channel TEXT NOT NULL,
      key     TEXT NOT NULL,
      kind    TEXT NOT NULL,
      name    TEXT,
      set_by  TEXT,
      set_at  TEXT NOT NULL,
      PRIMARY KEY (channel, key)
    );
  `);
}

/**
 * Миграция 53: 🔎 Аналитик ⑦ (analyst.js) — сверяет портал, рабочую группу и Автопрокат.
 *  - analyst_actions: что он сделал сам (или запланировал в пробном режиме) — с «Отменить»;
 *    verdict — проверка позже: подтвердилось ('ok') или нет ('wrong');
 *  - analyst_hypotheses: в чём не уверен — вопрос владельцу и админу с вариантами ответа;
 *  - analyst_rules: точность каждого правила (сделано, отменено, подтвердилось, не подтвердилось);
 *  - analyst_questions: вопросы в рабочей группе (по-английски, ответом на отчёт);
 * плюс отпечаток фото (vehicle_media.hash, shot_at — фото возврата не то же, что при выдаче)
 * и цена с причиной у прошлой аренды (vehicle_events.price, reason — «＋ Прошлая аренда»).
 */
function analystBot(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS analyst_actions (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      at         TEXT NOT NULL,
      key        TEXT NOT NULL UNIQUE,
      rule       TEXT NOT NULL,
      kind       TEXT NOT NULL,
      target     TEXT,
      data       TEXT,
      confidence INTEGER NOT NULL,
      state      TEXT NOT NULL,
      applied_at TEXT,
      undone_at  TEXT,
      undone_by  TEXT,
      verdict    TEXT,
      checked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS analyst_actions_state ON analyst_actions (state, at);
    CREATE TABLE IF NOT EXISTS analyst_hypotheses (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      at         TEXT NOT NULL,
      key        TEXT NOT NULL UNIQUE,
      rule       TEXT NOT NULL,
      kind       TEXT NOT NULL,
      target     TEXT,
      data       TEXT,
      confidence INTEGER NOT NULL,
      state      TEXT NOT NULL DEFAULT 'open',
      answer     TEXT,
      decided_by TEXT,
      decided_at TEXT
    );
    CREATE INDEX IF NOT EXISTS analyst_hypotheses_state ON analyst_hypotheses (state, at);
    CREATE TABLE IF NOT EXISTS analyst_rules (
      rule      TEXT PRIMARY KEY,
      applied   INTEGER NOT NULL DEFAULT 0,
      undone    INTEGER NOT NULL DEFAULT 0,
      confirmed INTEGER NOT NULL DEFAULT 0,
      rejected  INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS analyst_questions (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      at            TEXT NOT NULL,
      key           TEXT NOT NULL UNIQUE,
      deal          TEXT,
      msg_id        TEXT,
      plate         TEXT,
      fresh         INTEGER NOT NULL DEFAULT 0,
      question      TEXT NOT NULL,
      state         TEXT NOT NULL DEFAULT 'queued',
      asked_at      TEXT,
      sent_id       TEXT,
      answer        TEXT,
      answer_msg_id TEXT,
      answered_at   TEXT,
      data          TEXT
    );
    CREATE INDEX IF NOT EXISTS analyst_questions_state ON analyst_questions (state, at);
  `);
  addColumns(db, 'vehicle_media', [['hash', 'TEXT'], ['shot_at', 'TEXT']]);
  addColumns(db, 'vehicle_events', [['price', 'INTEGER'], ['reason', 'TEXT']]);
  // Аналитик — на Sonnet (как в «Персонале»), первый запуск — пробный: план, «Применить» нажимает человек
  const set = (key, value) => db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING`).run(key, String(value));
  set('ai.bot.analyst.model', 'claude-sonnet-5-5');
  set('analyst.dry', '1');
}

/**
 * Миграция 54 (решение владельца 13.12):
 *  — повтор отчёта: менеджер отправляет тот же отчёт второй раз через секунды (отличается только упоминание @).
 *    Повтор хранится, но не учитывается: repeat_of — сообщение, которое он повторяет;
 *  — рассуждение Аналитика по вопросу (что предлагает, почему, что против) и «Проверь ещё» — в data вопроса,
 *    причина «Нет, по-другому» — в reason
 */
function repeatsAndReasons(db) {
  addColumns(db, 'wa_messages', [['repeat_of', 'TEXT']]);
  db.exec('CREATE INDEX IF NOT EXISTS wa_messages_repeat ON wa_messages (repeat_of)');
  // reason — почему «Нет, по-другому» (старые данные, не тот клиент, другое); explain — вывод Аналитика
  // (факты с источником и временем, что считает и почему; ИИ или правила; кэш по языку)
  addColumns(db, 'analyst_hypotheses', [['reason', 'TEXT'], ['explain', 'TEXT']]);
}

/**
 * Миграция 56: Аналитик читает срок налога и страховки с фото документа в рабочей группе — один раз
 * на сообщение (результат ИИ хранится, чтобы не платить повторно).
 */
/**
 * Миграция 57: Аналитик проверяет записи Наблюдателя (analystObserver.js, решение владельца 13.12).
 * По каждому сообщению рабочей группы — один итог: верно ('ok'), исправил сам ('fixed'), спросил ('asked'),
 * владелец исправил ('wrong') или оставил ('kept'), ИИ не понял ('unclear'). rec_status — как Наблюдатель
 * записал сообщение ('ok' / 'review' — не понял). Из этого — точность Наблюдателя у Кадровика.
 */
function analystObserverChecks(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS analyst_obs_checks (
      message_id TEXT PRIMARY KEY,
      at         TEXT NOT NULL,
      ts         TEXT NOT NULL,
      verdict    TEXT NOT NULL,
      rec_status TEXT,
      conf       INTEGER
    );
    CREATE INDEX IF NOT EXISTS analyst_obs_checks_ts ON analyst_obs_checks (ts);
  `);
}

function analystDocReads(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS analyst_doc_reads (
      message_id TEXT PRIMARY KEY,
      at         TEXT NOT NULL,
      result     TEXT,
      error      TEXT
    );
  `);
}

/**
 * Миграция 55: правило «Пробег» в «📚 Правилах компании» (раздел «Аренда») — для бота, сайта и
 * сотрудников. Уже есть (ключ mileage_terms) — не трогаем: текст могли поправить в портале.
 */
function mileageRule(db) {
  if (db.prepare("SELECT id FROM kb_items WHERE key = 'mileage_terms'").get()) return;
  const sort = (db.prepare('SELECT COALESCE(MAX(sort), 0) m FROM kb_items').get().m || 0) + 10;
  const tr = JSON.stringify({
    en: { title: 'Mileage', body: '100 km per day is included in the rental price. The limit adds up over the whole rental period (for example, 7 days — 700 km). Kilometres above the limit are charged according to the price list of the chosen model. Unlimited mileage for the whole rental period can be purchased for 2,000 THB.' },
    th: { title: 'ระยะทาง', body: 'ค่าเช่ารวมระยะทาง 100 กม. ต่อวัน โดยนับรวมตลอดระยะเวลาเช่า (เช่น 7 วัน — 700 กม.) ระยะทางที่เกินกำหนดคิดค่าบริการตามราคาของรุ่นที่เลือก สามารถซื้อระยะทางไม่จำกัดตลอดการเช่าได้ในราคา 2,000 บาท' },
    zh: { title: '里程', body: '租金包含每天100公里，限额按整个租期累计（例如7天——700公里）。超出限额的公里数按所选车型的价目表收费。整个租期的不限里程可加购，价格为2,000泰铢。' }
  });
  const at = new Date().toISOString();
  const title = 'Пробег';
  db.prepare(`INSERT INTO kb_items (icon, title, body, for_client, for_staff, for_site, site_tr, sort, updated_at, updated_by, section, key)
    VALUES ('🛣', ?, ?, 1, 1, 1, ?, ?, ?, 'система', 'rent', 'mileage_terms')`).run(
    title,
    'В стоимость аренды включено 100 км в сутки. Лимит пробега суммируется за весь срок аренды (например, 7 суток — 700 км). При превышении лимита дополнительный пробег оплачивается согласно прайс-листу выбранной модели. Безлимитный пробег на весь срок аренды можно приобрести за 2 000 ฿.',
    tr, sort, at);
  db.prepare("INSERT INTO rules_log (at, by_name, section, title, what) VALUES (?, 'система', 'rent', ?, 'новое правило')").run(at, title);
}

/** Миграция 58: правило «Страховка мотоциклов и скутеров» (Por Ror Bor) в «📚 Правила компании» — для бота, сотрудников и сайта */
function insuranceRule(db) {
  if (db.prepare("SELECT id FROM kb_items WHERE key = 'insurance_terms'").get()) return;
  const sort = (db.prepare('SELECT COALESCE(MAX(sort), 0) m FROM kb_items').get().m || 0) + 10;
  const tr = JSON.stringify({
    en: {
      title: 'Motorbike and scooter insurance',
      body: [
        'Our motorbikes and scooters are covered by compulsory Por Ror Bor insurance (พ.ร.บ.). It is third-party liability insurance: it protects people injured in an accident, not the motorbike itself.',
        'What it covers:',
        '• Immediately, without waiting for fault to be determined: initial compensation of 30,000–35,000 THB per person.',
        '• Once liability is established:',
        '– medical treatment — up to 80,000 THB per person;',
        '– death — 500,000 THB per person;',
        '– loss of body parts — 200,000–500,000 THB per person;',
        '– hospital stay — 200 THB per day, up to 20 days.',
        'What it does not cover:',
        '• damage to the company\'s motorbike;',
        '• loss or theft of the motorbike;',
        '• third-party property (other cars, motorbikes, fences, etc.);',
        '• the company\'s loss of income while the motorbike cannot be rented out.',
        'Damage to the motorbike, theft, third-party property and downtime are paid by the renter, under the rental agreement.'
      ].join('\n')
    },
    th: {
      title: 'ประกันภัยรถจักรยานยนต์และสกู๊ตเตอร์',
      body: [
        'รถจักรยานยนต์และสกู๊ตเตอร์ของเรามีประกันภัยภาคบังคับ พ.ร.บ. (Por Ror Bor) ซึ่งเป็นประกันความรับผิดต่อบุคคลภายนอก คุ้มครองผู้ประสบภัยจากอุบัติเหตุ ไม่ได้คุ้มครองตัวรถ',
        'ความคุ้มครอง:',
        '• ค่าเสียหายเบื้องต้น ไม่ต้องรอพิสูจน์ความผิด: 30,000–35,000 บาทต่อคน',
        '• เมื่อพิสูจน์ความรับผิดแล้ว:',
        '– ค่ารักษาพยาบาล สูงสุด 80,000 บาทต่อคน',
        '– เสียชีวิต 500,000 บาทต่อคน',
        '– สูญเสียอวัยวะ 200,000–500,000 บาทต่อคน',
        '– ค่าชดเชยกรณีนอนโรงพยาบาล 200 บาทต่อวัน สูงสุด 20 วัน',
        'ไม่คุ้มครอง:',
        '• ความเสียหายของรถจักรยานยนต์ของบริษัท',
        '• รถสูญหายหรือถูกขโมย',
        '• ทรัพย์สินของบุคคลภายนอก (รถยนต์ รถจักรยานยนต์ รั้ว ฯลฯ)',
        '• การขาดรายได้ของบริษัทระหว่างที่ไม่สามารถให้เช่ารถได้',
        'ผู้เช่าเป็นผู้รับผิดชอบค่าเสียหายของรถ การสูญหาย ทรัพย์สินของบุคคลภายนอก และค่าเสียโอกาส ตามสัญญาเช่า'
      ].join('\n')
    },
    zh: {
      title: '摩托车和踏板车保险',
      body: [
        '我们的摩托车和踏板车均投保了泰国强制险 Por Ror Bor（พ.ร.บ.）。这是第三者责任险：保障的是交通事故中的受害人，而不是车辆本身。',
        '保障范围：',
        '• 无需等待责任认定即可获得初步赔偿：每人30,000–35,000泰铢。',
        '• 责任认定后：',
        '– 医疗费用——每人最高80,000泰铢；',
        '– 身故——每人500,000泰铢；',
        '– 肢体伤残——每人200,000–500,000泰铢；',
        '– 住院津贴——每天200泰铢，最多20天。',
        '不保障：',
        '• 公司摩托车的损坏；',
        '• 摩托车丢失或被盗；',
        '• 第三方财产（他人的汽车、摩托车、围栏等）；',
        '• 摩托车无法出租期间公司的收入损失。',
        '车辆损坏、被盗、第三方财产损失及停租损失由承租人按租赁合同承担。'
      ].join('\n')
    }
  });
  const at = new Date().toISOString();
  const title = 'Страховка мотоциклов и скутеров';
  const body = [
    'Наши мотоциклы и скутеры застрахованы обязательной страховкой Por Ror Bor (พ.ร.บ.). Это страхование гражданской ответственности: оно защищает людей, пострадавших в ДТП, а не сам мотоцикл.',
    'Что покрывает:',
    '• Сразу, без выяснения, кто виноват: первичное возмещение 30 000–35 000 ฿ на человека.',
    '• После установления ответственности:',
    '– лечение — до 80 000 ฿ на человека;',
    '– смерть — 500 000 ฿ на человека;',
    '– утрата частей тела — 200 000–500 000 ฿ на человека;',
    '– пребывание в больнице — 200 ฿ в день, до 20 дней.',
    'Что не покрывает:',
    '• повреждение мотоцикла компании;',
    '• утрату или кражу мотоцикла;',
    '• имущество третьих лиц (чужие машины, мотоциклы, заборы и т. п.);',
    '• упущенную выгоду компании, пока мотоцикл нельзя сдавать в аренду.',
    'Ущерб мотоциклу, кражу, чужое имущество и простой оплачивает арендатор — по договору.'
  ].join('\n');
  db.prepare(`INSERT INTO kb_items (icon, title, body, for_client, for_staff, for_site, site_tr, sort, updated_at, updated_by, section, key)
    VALUES ('🛡', ?, ?, 1, 1, 1, ?, ?, ?, 'система', 'rent', 'insurance_terms')`).run(title, body, tr, sort, at);
  db.prepare("INSERT INTO rules_log (at, by_name, section, title, what) VALUES (?, 'система', 'rent', ?, 'новое правило')").run(at, title);
}

/** Страховка, пункты по видам техники: русский текст владельца (18.12) и перевод — для миграции 68 и тестов */
const PRB_SAME = {
  ru: ['- Жизнь и здоровье водителя и пассажиров. Выплаты предусмотрены полисом PRB в пределах его лимитов.'],
  en: ['- Life and health of the driver and passengers. Compensation is provided by the PRB policy within its limits.'],
  th: ['- ชีวิตและสุขภาพของผู้ขับขี่และผู้โดยสาร ได้รับค่าสินไหมทดแทนจาก พ.ร.บ. (PRB) ตามวงเงินคุ้มครอง'],
  zh: ['- 驾驶人和乘客的生命与健康。由 PRB 保单在其限额内赔付。']
};
const PRB_THIRD_BIKE = {
  ru: '- Ответственность перед третьими лицами. PRB предусматривает выплаты за вред жизни и здоровью пострадавших. Ущерб транспорту и другому имуществу третьих лиц не покрывается.',
  en: '- Third-party liability. PRB provides compensation for injury or death of the people affected. Damage to third-party vehicles and other property is not covered.',
  th: '- ความรับผิดต่อบุคคลภายนอก พ.ร.บ. ให้ค่าสินไหมทดแทนกรณีผู้ประสบภัยบาดเจ็บหรือเสียชีวิต ไม่คุ้มครองความเสียหายต่อรถและทรัพย์สินอื่นของบุคคลภายนอก',
  zh: '- 第三者责任。PRB 赔付受害人的人身伤亡。第三者车辆和其他财产的损失不在保障范围内。'
};
export const PRB_RULE = {
  ru: {
    title: 'Страховка: автомобили, скутеры и мотоциклы',
    body: [
      'Полис Por Ror Bor (PRB) включён в стоимость аренды всех автомобилей, скутеров и мотоциклов.',
      '',
      '1. Автомобили',
      '- Повреждение арендованного автомобиля. При страховом случае клиент оплачивает фактическую стоимость ремонта в пределах 20 000 бат. Сумму сверх этого лимита Jet Mobility покрывает самостоятельно.',
      ...PRB_SAME.ru,
      '- Ответственность перед третьими лицами. Дополнительный полис покрывает вред жизни и здоровью третьих лиц, а также ущерб их транспорту и другому имуществу в пределах условий полиса.',
      '',
      '2. Скутеры',
      '- Повреждение арендованного скутера. Клиент возмещает ущерб скутеру в полном объёме.',
      ...PRB_SAME.ru, PRB_THIRD_BIKE.ru,
      '',
      '3. Мотоциклы',
      '- Повреждение арендованного мотоцикла. Клиент возмещает ущерб мотоциклу в полном объёме.',
      ...PRB_SAME.ru, PRB_THIRD_BIKE.ru
    ].join('\n')
  },
  en: {
    title: 'Insurance: cars, scooters and motorbikes',
    body: [
      'Por Ror Bor (PRB) insurance is included in the rental price of all cars, scooters and motorbikes.',
      '',
      '1. Cars',
      '- Damage to the rented car. In an insured event, the client pays the actual repair cost up to 20,000 THB. Jet Mobility covers any amount above this limit.',
      ...PRB_SAME.en,
      '- Third-party liability. An additional policy covers injury or death of third parties, as well as damage to their vehicles and other property, within the terms of the policy.',
      '',
      '2. Scooters',
      '- Damage to the rented scooter. The client pays for damage to the scooter in full.',
      ...PRB_SAME.en, PRB_THIRD_BIKE.en,
      '',
      '3. Motorbikes',
      '- Damage to the rented motorbike. The client pays for damage to the motorbike in full.',
      ...PRB_SAME.en, PRB_THIRD_BIKE.en
    ].join('\n')
  },
  th: {
    title: 'ประกันภัย: รถยนต์ สกู๊ตเตอร์ และรถจักรยานยนต์',
    body: [
      'ค่าเช่ารถยนต์ สกู๊ตเตอร์ และรถจักรยานยนต์ทุกคันรวมประกันภัย พ.ร.บ. (Por Ror Bor, PRB) แล้ว',
      '',
      '1. รถยนต์',
      '- ความเสียหายของรถยนต์ที่เช่า เมื่อเกิดเหตุที่อยู่ในความคุ้มครอง ลูกค้าชำระค่าซ่อมตามจริงไม่เกิน 20,000 บาท ส่วนที่เกินวงเงินนี้ Jet Mobility รับผิดชอบเอง',
      ...PRB_SAME.th,
      '- ความรับผิดต่อบุคคลภายนอก กรมธรรม์เพิ่มเติมคุ้มครองการบาดเจ็บหรือเสียชีวิตของบุคคลภายนอก รวมถึงความเสียหายต่อรถและทรัพย์สินอื่นของบุคคลภายนอก ตามเงื่อนไขกรมธรรม์',
      '',
      '2. สกู๊ตเตอร์',
      '- ความเสียหายของสกู๊ตเตอร์ที่เช่า ลูกค้าชดใช้ความเสียหายของสกู๊ตเตอร์เต็มจำนวน',
      ...PRB_SAME.th, PRB_THIRD_BIKE.th,
      '',
      '3. รถจักรยานยนต์',
      '- ความเสียหายของรถจักรยานยนต์ที่เช่า ลูกค้าชดใช้ความเสียหายของรถจักรยานยนต์เต็มจำนวน',
      ...PRB_SAME.th, PRB_THIRD_BIKE.th
    ].join('\n')
  },
  zh: {
    title: '保险：汽车、踏板车和摩托车',
    body: [
      '所有汽车、踏板车和摩托车的租金均已包含 Por Ror Bor（PRB）强制险。',
      '',
      '1. 汽车',
      '- 租用汽车的损坏。发生保险事故时，客户承担实际维修费用，最高 20,000 泰铢。超出部分由 Jet Mobility 自行承担。',
      ...PRB_SAME.zh,
      '- 第三者责任。附加保单在保单条款范围内赔付第三者的人身伤亡，以及其车辆和其他财产的损失。',
      '',
      '2. 踏板车',
      '- 租用踏板车的损坏。客户全额赔偿踏板车的损失。',
      ...PRB_SAME.zh, PRB_THIRD_BIKE.zh,
      '',
      '3. 摩托车',
      '- 租用摩托车的损坏。客户全额赔偿摩托车的损失。',
      ...PRB_SAME.zh, PRB_THIRD_BIKE.zh
    ].join('\n')
  }
};

/** Пример про страховку в стиле бота: старый («уточню полис») и новый — по правилу */
const STYLE_INS_OLD = '> **JET Mobility:** I’ll check the policy for your car and the terms of your rental, including any excess. I’ll confirm what applies to scratches once I’ve checked both.';
export const STYLE_INS_NEW = '> **JET Mobility:** PRB insurance is included in the price. If the car is damaged, you pay the actual repair cost up to 20,000 THB, and Jet Mobility covers anything above that.';

/**
 * Миграция 68 (решение владельца 18.12): правило «Страховка» — новый текст владельца про полис PRB
 * для автомобилей, скутеров и мотоциклов с переводом на en/th/zh. С сайта убирается (for_site = 0),
 * сотрудникам, Помощнику и клиентскому боту остаётся (бот говорит о нём только на прямой вопрос).
 * Ручной текст правила заменяется. Сохранённый стиль бота: пример §16 — на новый, если он прежний.
 */
function insurancePrb(db) {
  const at = new Date().toISOString();
  const { ru, en, th, zh } = PRB_RULE;
  const tr = JSON.stringify({ en, th, zh });
  const row = db.prepare("SELECT id FROM kb_items WHERE key = 'insurance_terms'").get();
  if (row) {
    db.prepare(`UPDATE kb_items SET icon = '🛡', title = ?, body = ?, site_tr = ?, for_client = 1, for_staff = 1, for_site = 0,
      section = 'rent', updated_at = ?, updated_by = 'система' WHERE id = ?`).run(ru.title, ru.body, tr, at, row.id);
  } else {
    const sort = (db.prepare('SELECT COALESCE(MAX(sort), 0) m FROM kb_items').get().m || 0) + 10;
    db.prepare(`INSERT INTO kb_items (icon, title, body, for_client, for_staff, for_site, site_tr, sort, updated_at, updated_by, section, key)
      VALUES ('🛡', ?, ?, 1, 1, 0, ?, ?, ?, 'система', 'rent', 'insurance_terms')`).run(ru.title, ru.body, tr, sort, at);
  }
  db.prepare("INSERT INTO rules_log (at, by_name, section, title, what) VALUES (?, 'система', 'rent', ?, ?)")
    .run(at, ru.title, row ? 'изменён текст: полис PRB для всех видов техники, на сайте не показывается' : 'новое правило');
  const style = db.prepare("SELECT value FROM settings WHERE key = 'bots.client.style'").get();
  if (style?.value?.includes(STYLE_INS_OLD)) {
    db.prepare("UPDATE settings SET value = ? WHERE key = 'bots.client.style'").run(style.value.replace(STYLE_INS_OLD, STYLE_INS_NEW));
  }
}

/**
 * Миграция 59: фото рабочей группы, которые Аналитик рассортировал и прочитал (решение владельца 14.12).
 * Одна строка — одно фото: что на нём (kind), что прочитано (result, JSON), к какой машине относится.
 * Каждое фото сортируется и читается один раз; backfill = 1 — разовый проход по старым фото.
 */
function analystPhotoReads(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS analyst_photo_reads (
      media_id   INTEGER PRIMARY KEY,
      message_id TEXT NOT NULL,
      ts         TEXT NOT NULL,
      kind       TEXT,
      sorted_at  TEXT,
      read_at    TEXT,
      result     TEXT,
      error      TEXT,
      vehicle_id INTEGER,
      backfill   INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS analyst_photo_reads_msg ON analyst_photo_reads (message_id);
    CREATE INDEX IF NOT EXISTS analyst_photo_reads_kind ON analyst_photo_reads (kind, read_at);
  `);
}

/** Миграция 60: рыночная оценка техники (Счетовод ④ раз в месяц по объявлениям), «своя оценка»
 *  владельца/админа по машине и снимок баланса на конец дня (прошлые дни не «плывут») */
function balanceAndValues(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS vehicle_values (
      model_key TEXT NOT NULL,
      month     TEXT NOT NULL,
      model     TEXT,
      year      INTEGER,
      thb       INTEGER,
      n         INTEGER NOT NULL DEFAULT 0,
      approx    INTEGER NOT NULL DEFAULT 0,
      links     TEXT,
      usd       REAL,
      error     TEXT,
      at        TEXT NOT NULL,
      PRIMARY KEY (model_key, month)
    );
    CREATE TABLE IF NOT EXISTS vehicle_value_own (
      plate_key TEXT PRIMARY KEY,
      thb       INTEGER NOT NULL,
      note      TEXT,
      by        TEXT,
      at        TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS balance_days (
      day   TEXT PRIMARY KEY,
      data  TEXT NOT NULL,
      rates TEXT,
      at    TEXT NOT NULL
    );
  `);
}

/**
 * Миграция 61: запись «＋ Операция» в портале и отчёт рабочей группы — одни и те же деньги (moneyTwins.js).
 * Правило склеивает само; здесь — только решения: 'linked' (склеил Аналитик или человек), 'apart' (разные деньги).
 */
function moneyTwinsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS money_twins (
      portal_id INTEGER NOT NULL,
      group_id  TEXT NOT NULL,
      state     TEXT NOT NULL,
      part      TEXT,
      src       TEXT NOT NULL,
      by_name   TEXT,
      note      TEXT,
      at        TEXT NOT NULL,
      PRIMARY KEY (portal_id, group_id)
    );
    CREATE INDEX IF NOT EXISTS money_twins_group ON money_twins (group_id);
  `);
}

/**
 * Миграция 62: неуверенность данных по дням (решение владельца 14.12) — одна строка на день (Бангкок),
 * обновляется до конца дня: сумма вопросов Аналитика с деньгами, «не нашли оплату», вопросы, ⚠, пустые поля.
 * parts — [[причина, число, сумма]]
 */
function uncertaintyHistory(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS data_uncertainty (
      day          TEXT PRIMARY KEY,
      at           TEXT NOT NULL,
      thb          INTEGER NOT NULL DEFAULT 0,
      not_found    INTEGER NOT NULL DEFAULT 0,
      questions    INTEGER NOT NULL DEFAULT 0,
      no_sum       INTEGER NOT NULL DEFAULT 0,
      errors       INTEGER NOT NULL DEFAULT 0,
      warnings     INTEGER NOT NULL DEFAULT 0,
      missing      INTEGER NOT NULL DEFAULT 0,
      cars_missing INTEGER NOT NULL DEFAULT 0,
      parts        TEXT
    );
  `);
}

/**
 * Миграция 63: файл, который менеджер отправил клиенту из переписки (PDF, Word, Excel…) —
 * его имя (как увидел клиент). Сам файл — в DATA_DIR/chat-media, ссылка — в media_ref ('doc:…').
 */
function chatFileName(db) {
  addColumns(db, 'bot_messages', [['media_name', 'TEXT']]);
}

/**
 * Миграция 64: бронь по заявке отменили (не как тест) — заявка больше не держит машину, а ведущему
 * вопрос «Бронь отменена. Заявка ещё нужна? Закрыть / Оставить» (op — какая бронь, «Оставить» снимает вопрос)
 */
function bookingCancelAsk(db) {
  addColumns(db, 'request_stages', [['cancel_op', 'INTEGER'], ['cancel_at', 'TEXT'], ['cancel_reason', 'TEXT'], ['cancel_kept_at', 'TEXT']]);
}

/**
 * Миграция 65: смена госномера (plateAlias.js). old_key — цифры старого номера: отчёты группы и
 * Автопрокат со старым номером попадают к машине с новым. Вся история машины переписана на новый номер
 */
function plateAliases(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS plate_aliases (
      old_key    TEXT PRIMARY KEY,
      new_key    TEXT NOT NULL,
      old_plate  TEXT NOT NULL,
      new_plate  TEXT NOT NULL,
      vehicle_id INTEGER,
      at         TEXT NOT NULL,
      by_name    TEXT
    );
    CREATE INDEX IF NOT EXISTS plate_aliases_new ON plate_aliases (new_key);
  `);
}

/**
 * Миграция 66: бронь отменили с причиной (bookingCancel.js) — gone (клиент пропал), refused, ours, other.
 * ref_key — group:<id сообщения> или portal:<id события>; refs — те же брони вторым отчётом (дубли).
 * Отчёты группы не меняются: отменённая бронь остаётся в истории машины, но не занимает её.
 * crm_id — клиент CRM (для «пропадал N раз» и метки «⚠ Только по предоплате»)
 */
function bookingCancels(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS booking_cancels (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      ref_key      TEXT NOT NULL UNIQUE,
      refs         TEXT,
      plate_key    TEXT,
      plate        TEXT,
      card_no      TEXT,
      date_from    TEXT,
      date_to      TEXT,
      reason       TEXT NOT NULL,
      comment      TEXT,
      client_name  TEXT,
      client_phone TEXT,
      crm_id       INTEGER,
      prepaid      INTEGER NOT NULL DEFAULT 0,
      by_email     TEXT,
      by_name      TEXT,
      at           TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS booking_cancels_crm ON booking_cancels (crm_id, reason);
  `);
}

/**
 * Миграция 67: перенос броней из Автопроката (решение владельца 17.12). Скриншот «Редактор брони» —
 * ws_import_shots (kind: booking — сама бронь, payments — вкладка «Оплаты», other — не то);
 * ws_imports — бронь Автопроката, которую переносим: sig — её подпись в списке «только в Автопрокате»
 * (госномер|wsonly|с|по), state: reading / check (спросить человека) / done (бронь портала op_id) /
 * undone (отменили) / exists (в портале уже есть) / dropped (удалили); data — прочитанное со скриншота,
 * ask — что уточнить у клиента (место, шлемы, оплата), siblings — те же даты у других машин
 */
function wsImports(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ws_imports (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      at           TEXT NOT NULL,
      by_email     TEXT,
      by_name      TEXT,
      plate        TEXT,
      plate_key    TEXT,
      sig          TEXT,
      ws_from      TEXT,
      ws_to        TEXT,
      state        TEXT NOT NULL DEFAULT 'reading',
      why          TEXT,
      data         TEXT,
      op_id        INTEGER,
      action_id    INTEGER,
      parent_id    INTEGER,
      updated_at   TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ws_imports_sig ON ws_imports (sig);
    CREATE INDEX IF NOT EXISTS ws_imports_op ON ws_imports (op_id);
    CREATE TABLE IF NOT EXISTS ws_import_shots (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      import_id    INTEGER,
      file         TEXT NOT NULL,
      kind         TEXT,
      state        TEXT NOT NULL DEFAULT 'reading',
      data         TEXT,
      error        TEXT,
      by_email     TEXT,
      by_name      TEXT,
      sig          TEXT,
      at           TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ws_import_shots_import ON ws_import_shots (import_id);
  `);
}

/**
 * Правила «Документы для аренды» и «Поездки за пределы Пхукета» (ответы владельца 18.12): для бота,
 * сотрудников и сайта, с переводами. Бот отвечает на эти вопросы сам, а не «уточню у менеджера».
 */
export const DOCS_TRIPS_RULES = [
  {
    key: 'documents_terms', icon: '🪪',
    ru: { title: 'Документы для аренды', body: 'Для аренды нужен документ, удостоверяющий личность: паспорт или водительские права. Подойдёт и фото документа. Оригинал в залог не берём — только фотографируем для договора. Разрешение на работу (work permit) паспорт или права не заменяет. Водительские права для аренды не обязательны — ни для скутеров и мотоциклов, ни для автомобилей; ответственность за управление без прав несёт арендатор.' },
    en: { title: 'Documents for rental', body: 'To rent, you need an identity document: a passport or a driving licence. A photo of the document is also fine. We do not keep the original as a deposit — we only take a photo for the contract. A work permit does not replace a passport or a driving licence. A driving licence is not required to rent a scooter, motorbike or car; the renter is responsible for driving without the proper licence.' },
    th: { title: 'เอกสารสำหรับการเช่า', body: 'การเช่าต้องใช้เอกสารยืนยันตัวตน: หนังสือเดินทางหรือใบขับขี่ ใช้รูปถ่ายของเอกสารก็ได้ เราไม่เก็บเอกสารตัวจริงไว้เป็นมัดจำ เพียงถ่ายรูปไว้สำหรับสัญญา ใบอนุญาตทำงาน (work permit) ใช้แทนหนังสือเดินทางหรือใบขับขี่ไม่ได้ การเช่าสกู๊ตเตอร์ มอเตอร์ไซค์ หรือรถยนต์ไม่จำเป็นต้องมีใบขับขี่ แต่ผู้เช่าต้องรับผิดชอบเองในการขับขี่โดยไม่มีใบขับขี่ที่ถูกต้อง' },
    zh: { title: '租车证件', body: '租车需要一份身份证件：护照或驾照，证件照片也可以。我们不扣押证件原件作为押金，只拍照用于合同。工作许可证（work permit）不能代替护照或驾照。租用踏板车、摩托车或汽车不强制要求驾照，但无相应驾照驾驶的责任由租车人承担。' }
  },
  {
    key: 'trips_terms', icon: '🗺',
    ru: { title: 'Поездки за пределы Пхукета', body: 'На любой нашей технике — автомобиле, скутере или мотоцикле — можно ездить за пределы Пхукета, например в Хуахин или Бангкок. Предупреждать заранее не нужно, доплаты за выезд нет. Действуют обычные условия пробега: 100 км в сутки суммируются за весь срок аренды, сверх лимита — по прайсу модели; безлимитный пробег на весь срок — 2 000 ฿.' },
    en: { title: 'Trips outside Phuket', body: 'You can take any of our vehicles — car, scooter or motorbike — outside Phuket, for example to Hua Hin or Bangkok. There is no need to tell us in advance and no extra fee for leaving Phuket. The usual mileage terms apply: 100 km per day, added up over the whole rental; kilometres above the limit are charged according to the model\'s price list; unlimited mileage for the whole rental is 2,000 THB.' },
    th: { title: 'เดินทางออกนอกภูเก็ต', body: 'รถทุกคันของเรา ทั้งรถยนต์ สกู๊ตเตอร์ และมอเตอร์ไซค์ ขับออกนอกภูเก็ตได้ เช่น ไปหัวหินหรือกรุงเทพฯ ไม่ต้องแจ้งล่วงหน้าและไม่มีค่าธรรมเนียมเพิ่มสำหรับการออกนอกภูเก็ต ใช้เงื่อนไขระยะทางตามปกติ: 100 กม. ต่อวัน นับรวมตลอดระยะเวลาเช่า ส่วนที่เกินคิดตามราคาของรุ่น ระยะทางไม่จำกัดตลอดการเช่า 2,000 บาท' },
    zh: { title: '离开普吉岛出行', body: '我们所有的车辆——汽车、踏板车或摩托车——都可以开出普吉岛，例如去华欣或曼谷。无需提前告知，出岛不另收费。适用常规里程条款：每天100公里，按整个租期累计；超出部分按车型价目表收费；整个租期不限里程为2,000泰铢。' }
  }
];

/**
 * Частые вопросы клиентов, на которые бот не знал ответа (решение владельца 30.12). Слова — его же правила из рабочей
 * группы (шлемы 07.10, детские кресла 23.09) и ответы менеджера клиентам. Для бота и сотрудников; на сайт не выводим:
 * включить можно галочкой в «📚 Правилах», переводы готовы.
 */
export const CLIENT_ANSWERS_RULES = [
  {
    key: 'payment_terms', icon: '💳',
    ru: { title: 'Чем можно платить', body: 'Аренду, доставку и залог можно оплатить в батах, долларах, рублях или USDT — наличными или переводом. Банковские карты не принимаем. Сумму в другой валюте по курсу на день оплаты называет менеджер.' },
    en: { title: 'How to pay', body: 'Rent, delivery and the deposit can be paid in Thai baht, US dollars, roubles or USDT — in cash or by transfer. We do not accept bank cards. A manager tells you the amount in another currency at the rate of the payment day.' },
    th: { title: 'วิธีชำระเงิน', body: 'ค่าเช่า ค่าจัดส่ง และเงินมัดจำ ชำระเป็นบาท ดอลลาร์สหรัฐ รูเบิล หรือ USDT ได้ ทั้งเงินสดและโอน เราไม่รับบัตรธนาคาร ผู้จัดการจะแจ้งยอดในสกุลเงินอื่นตามอัตราของวันที่ชำระ' },
    zh: { title: '付款方式', body: '租金、送车费和押金可用泰铢、美元、卢布或USDT支付，现金或转账均可。我们不接受银行卡。其他货币的金额由经理按付款当日汇率告知。' }
  },
  {
    key: 'helmet_terms', icon: '🪖',
    ru: { title: 'Шлемы', body: 'К скутеру или мотоциклу один обычный шлем даём бесплатно. Второй обычный шлем — 200 ฿ за всю аренду, а если аренда дольше двух месяцев — 400 ฿. Новый или почти новый шлем — 500 ฿ при аренде до месяца и 800 ฿, если дольше; эта цена действует и для первого шлема. Есть шлемы для взрослых и детей: нужные размеры и количество лучше написать заранее.' },
    en: { title: 'Helmets', body: 'One regular helmet is included free of charge with a scooter or motorbike. A second regular helmet costs 200 THB for the whole rental, or 400 THB if the rental is longer than two months. A new or nearly new helmet costs 500 THB for a rental of up to one month and 800 THB for a longer one; this price also applies to the first helmet. We have helmets for adults and children: please tell us the sizes and the number in advance.' },
    th: { title: 'หมวกกันน็อก', body: 'เช่าสกู๊ตเตอร์หรือมอเตอร์ไซค์ รับหมวกกันน็อกธรรมดา 1 ใบฟรี ใบที่สองแบบธรรมดา 200 บาทตลอดการเช่า หรือ 400 บาทหากเช่านานกว่า 2 เดือน หมวกใหม่หรือเกือบใหม่ 500 บาทสำหรับการเช่าไม่เกิน 1 เดือน และ 800 บาทหากนานกว่านั้น ราคานี้ใช้กับหมวกใบแรกด้วย มีหมวกสำหรับผู้ใหญ่และเด็ก กรุณาแจ้งขนาดและจำนวนล่วงหน้า' },
    zh: { title: '头盔', body: '租踏板车或摩托车免费提供一个普通头盔。第二个普通头盔整个租期200泰铢；租期超过两个月为400泰铢。全新或近乎全新的头盔：租期一个月以内500泰铢，超过一个月800泰铢，第一个头盔也按此价格。成人和儿童头盔都有，请提前告知尺寸和数量。' }
  },
  {
    key: 'child_seat_terms', icon: '🧒',
    ru: { title: 'Детское кресло', body: 'Детское кресло в автомобиль — 500 ฿ за всю аренду, а если аренда дольше месяца — 1 000 ฿. Напишите возраст, вес и рост ребёнка: менеджер подберёт кресло и подтвердит, что оно свободно.' },
    en: { title: 'Child seat', body: 'A child seat for a car costs 500 THB for the whole rental, or 1,000 THB if the rental is longer than one month. Please tell us the age, weight and height of the child: a manager will choose a seat and confirm that it is available.' },
    th: { title: 'คาร์ซีทเด็ก', body: 'คาร์ซีทสำหรับรถยนต์ 500 บาทตลอดการเช่า หรือ 1,000 บาทหากเช่านานกว่า 1 เดือน กรุณาแจ้งอายุ น้ำหนัก และส่วนสูงของเด็ก ผู้จัดการจะเลือกคาร์ซีทและยืนยันว่ามีว่าง' },
    zh: { title: '儿童座椅', body: '汽车儿童座椅整个租期500泰铢；租期超过一个月为1,000泰铢。请告知孩子的年龄、体重和身高，经理会挑选合适的座椅并确认是否有货。' }
  },
  {
    key: 'islands_terms', icon: '⛴',
    ru: { title: 'Панган, Самуи и другие острова', body: 'На нашей технике можно поехать на острова на пароме, например на Панган или Самуи. Паром оплачивает клиент, доплаты нам за выезд нет, пробег считается как обычно. Доставка и возврат — на Пхукете. Привезти технику на другой остров или забрать её там можем только по запросу: клиент оплачивает паром, топливо и работу водителя, точную сумму считает менеджер.' },
    en: { title: 'Koh Phangan, Koh Samui and other islands', body: 'You can take our vehicles to the islands by ferry, for example to Koh Phangan or Koh Samui. The client pays for the ferry; there is no extra fee from us for the trip, and mileage is counted as usual. Delivery and return are in Phuket. We can bring a vehicle to another island or collect it there only on request: the client pays for the ferry, the fuel and the driver, and a manager calculates the exact amount.' },
    th: { title: 'เกาะพะงัน เกาะสมุย และเกาะอื่น ๆ', body: 'นำรถของเราขึ้นเรือเฟอร์รี่ไปเกาะต่าง ๆ ได้ เช่น เกาะพะงันหรือเกาะสมุย ลูกค้าจ่ายค่าเรือเอง เราไม่คิดค่าเดินทางออกนอกเกาะเพิ่ม และนับระยะทางตามปกติ การส่งและคืนรถอยู่ที่ภูเก็ต การส่งหรือรับรถที่เกาะอื่นทำได้เฉพาะเมื่อขอเท่านั้น ลูกค้าจ่ายค่าเรือ ค่าน้ำมัน และค่าคนขับ ผู้จัดการจะคำนวณยอดที่แน่นอน' },
    zh: { title: '帕岸岛、苏梅岛及其他岛屿', body: '您可以乘渡轮把我们的车开到其他岛屿，例如帕岸岛或苏梅岛。渡轮费用由客户承担，出岛我们不另收费，里程照常计算。送车和还车均在普吉岛。如需在其他岛屿送车或取车，仅可按需安排：客户承担渡轮、燃油和司机费用，具体金额由经理计算。' }
  }
];

/** Миграция 70: правила из DOCS_TRIPS_RULES. Уже есть (по ключу) — не трогаем: текст могли поправить в портале */
function docsTripsRules(db) { addRules(db, DOCS_TRIPS_RULES, 1); }

/** Правила в «📚 Правила компании»: site — сразу и на сайт. Уже есть (по ключу) — не трогаем */
function addRules(db, rules, site) {
  const at = new Date().toISOString();
  for (const r of rules) {
    if (db.prepare('SELECT id FROM kb_items WHERE key = ?').get(r.key)) continue;
    const sort = (db.prepare('SELECT COALESCE(MAX(sort), 0) m FROM kb_items').get().m || 0) + 10;
    db.prepare(`INSERT INTO kb_items (icon, title, body, for_client, for_staff, for_site, site_tr, sort, updated_at, updated_by, section, key)
      VALUES (?, ?, ?, 1, 1, ?, ?, ?, ?, 'система', 'rent', ?)`).run(r.icon, r.ru.title, r.ru.body, site, JSON.stringify({ en: r.en, th: r.th, zh: r.zh }), sort, at, r.key);
    db.prepare("INSERT INTO rules_log (at, by_name, section, title, what) VALUES (?, 'система', 'rent', ?, 'новое правило')").run(at, r.ru.title);
  }
}

/**
 * Миграция 69 (решение владельца 18.12): реклама, которую ведёт агент — источник привязан к агенту
 * (заявки в его кабинет, комиссия ему); метка объявления из первого сообщения WhatsApp; техника
 * продаж консультанта — вопросы, которые бот не знал, и причины передачи менеджеру; приоритет заявки
 */
function adsAndSales(db) {
  addColumns(db, 'marketing_sources', [['agent_source_id', 'INTEGER']]);
  // priority: 'urgent' (действующая аренда), 'booking' (готов к брони), 'bargain' (торг), 'question'
  addColumns(db, 'requests', [['priority', 'TEXT']]);
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_ads (
      chat_key  TEXT PRIMARY KEY,
      app       TEXT,
      source    TEXT,
      ad_id     TEXT,
      title     TEXT,
      body      TEXT,
      url       TEXT,
      first_at  TEXT NOT NULL,
      at        TEXT NOT NULL,
      n         INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS chat_ads_ad ON chat_ads (ad_id);

    CREATE TABLE IF NOT EXISTS bot_unknown (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_key   TEXT NOT NULL,
      request_id INTEGER,
      question   TEXT NOT NULL,
      lang       TEXT,
      at         TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS bot_unknown_at ON bot_unknown (at);

    CREATE TABLE IF NOT EXISTS bot_handoffs (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_key   TEXT NOT NULL,
      reason     TEXT NOT NULL,
      asked      INTEGER NOT NULL DEFAULT 0,
      outcome    TEXT,
      request_id INTEGER,
      at         TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS bot_handoffs_at ON bot_handoffs (at);
  `);
}

/** Миграция 71: цифры Wix для kokoncar.com по дням (wixStats.js) */
function wixStatsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wix_stats (
      day    TEXT NOT NULL,
      metric TEXT NOT NULL,
      n      INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, metric)
    );
  `);
}

/**
 * Миграция 72: люди на сайтах (siteStats.js). Одна строка — один человек в день;
 * uid — обезличенный хеш месяца, сайта, адреса и браузера: один и тот же в течение
 * календарного месяца, поэтому «уникальные за период» = число разных uid.
 * Только те, у кого страница открылась по-настоящему (сработал скрипт сайта),
 * — роботы и превью ссылок сюда не попадают.
 */
function webPeopleTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS web_people (
      day  TEXT NOT NULL,
      host TEXT NOT NULL,
      uid  TEXT NOT NULL,
      PRIMARY KEY (day, host, uid)
    );
    CREATE INDEX IF NOT EXISTS web_people_host ON web_people (host, day);
  `);
}

/**
 * Миграция 73: «💰 Мотивация» (motivation.js). Ошибка отдела продаж из «Обзора» — один эпизод:
 * когда впервые увидели, когда в последний раз, открыта ли ещё; people — id сотрудников-участников
 * (ведущий заявки или все, кто вёл сделку по машине). Не исправленная за «льготные часы» —
 * премия участников за эту неделю сгорает.
 */
function motivationErrorsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS motivation_errors (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      key       TEXT NOT NULL,
      code      TEXT,
      level     TEXT NOT NULL DEFAULT 'warning',
      title     TEXT,
      plate     TEXT,
      req       INTEGER,
      first_at  TEXT NOT NULL,
      last_at   TEXT NOT NULL,
      open      INTEGER NOT NULL DEFAULT 1,
      people    TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS motivation_errors_open ON motivation_errors (open, key);
    CREATE INDEX IF NOT EXISTS motivation_errors_time ON motivation_errors (last_at);
  `);
}

/**
 * cash_moves.said — рассказ с первого шага «＋ Операции» («Что произошло»). Раньше он оставался в черновике, и в «Финансах»
 * его не было; внесённым раньше приходам и возвратам залога он возвращается. Суммы, статьи и «За что» не меняются
 */
function moneySaid(db) {
  addColumns(db, 'cash_moves', [['said', 'TEXT']]);
  const clean = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
  const set = db.prepare('UPDATE cash_moves SET said = ? WHERE id = ?');
  const list = db.prepare(`SELECT m.id, o.note FROM cash_moves m JOIN op_drafts o ON o.id = m.op_id
    WHERE m.kind IN ('income', 'deposit_refund') AND m.said IS NULL AND TRIM(COALESCE(o.note, '')) <> ''`).all();
  for (const x of list) set.run(clean(x.note), x.id);
  if (list.length) console.log(`Explanations returned to money entries — ${list.length}`);
}

/** Применить недостающие миграции (list — для тестов); номер — в PRAGMA user_version */
export function migrate(db, list = MIGRATIONS) {
  list.forEach((m, i) => {
    if (m.version !== i + 1) throw new Error(`migrations.js: миграция №${i + 1} записана с номером ${m.version}`);
  });
  const current = db.prepare('PRAGMA user_version').get().user_version;
  // База новее кода (откатили версию бота): не трогаем, работаем как есть
  if (current > list.length) console.warn(`База: версия схемы ${current}, код знает только до ${list.length}`);
  for (const m of list.slice(current)) {
    db.exec('BEGIN');
    try {
      m.up(db);
      db.exec(`PRAGMA user_version = ${m.version}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`База: миграция ${m.version} («${m.name}») не применилась: ${err.message}`);
    }
    console.log(`База: миграция ${m.version} — ${m.name}`);
  }
}

/**
 * Миграция 74: expenses.owner_money = 1 — расход оплатил владелец из своих денег (решение владельца
 * 22.12: выплата комиссии агенту наличными владельца). Наличные сотрудника и касса не уменьшаются,
 * в денежном потоке — взнос владельца в тот же день. agent_payouts.expense_id — расход этой выплаты
 */
function expenseOwnerMoney(db) {
  addColumns(db, 'expenses', [['owner_money', 'INTEGER NOT NULL DEFAULT 0']]);
  // Выплата агенту по сделке из «Маркетинга» — её расход в «Финансах» (удалить выплату — удалить и расход)
  addColumns(db, 'agent_payouts', [['expense_id', 'INTEGER']]);
}

/**
 * Миграция 79 (решение владельца 24.12, autoSend.js): bot_messages.auto — бот написал сам (nudge, followup, offer,
 * pickup, return), delivered_at — когда дошло до клиента; bot_chats.no_auto_at — клиент попросил не писать.
 * Вопросы, отправленные до этого, помечаем по bot_reminders и заметкам заявок: на них правило «одно без ответа» тоже действует
 */
function autoMessages(db) {
  addColumns(db, 'bot_messages', [['auto', 'TEXT'], ['delivered_at', 'TEXT']]);
  addColumns(db, 'bot_chats', [['no_auto_at', 'TEXT']]);
  db.exec(`CREATE INDEX IF NOT EXISTS bot_messages_ext ON bot_messages (ext_id);
    CREATE INDEX IF NOT EXISTS bot_messages_auto ON bot_messages (at) WHERE auto IS NOT NULL;`);
  const shift = (at, ms) => new Date(Date.parse(at) + ms).toISOString();
  const mark = db.prepare(`UPDATE bot_messages SET auto = ? WHERE id = (SELECT id FROM bot_messages
    WHERE chat_key = ? AND who = 'bot' AND auto IS NULL AND at BETWEEN ? AND ? AND text LIKE ? ORDER BY id LIMIT 1)`);
  for (const r of db.prepare("SELECT ref, at FROM bot_reminders WHERE kind = 'nudge' AND status = 'sent'").all()) {
    const key = /^nudge:(.+?):\d{4}-\d\d-\d\dT/.exec(r.ref || '')?.[1];
    if (key && Date.parse(r.at)) mark.run('nudge', key, shift(r.at, -90000), shift(r.at, 1000), '%');
  }
  // Совсем старая база (до переписок): помечать нечего
  if (!db.prepare('PRAGMA table_info(requests)').all().some((c) => c.name === 'client_chat_id')) return;
  for (const n of db.prepare(`SELECT c.chat_key, n.at FROM request_notes n JOIN requests r ON r.id = n.request_id
    JOIN bot_chats c ON c.address = r.client_chat_id WHERE n.kind = 'fu_ask' AND c.channel = 'whatsapp'`).all()) {
    if (Date.parse(n.at)) mark.run('followup', n.chat_key, n.at, shift(n.at, 15 * 60000), '%1️⃣%');
  }
}

/**
 * Миграция 78: bot_chats.blocked_at — клиент заблокировал бота в Telegram (решение владельца 24.12):
 * сам бот ему больше не пишет, пока клиент не вернётся
 */
function chatBlocked(db) {
  addColumns(db, 'bot_chats', [['blocked_at', 'TEXT']]);
}

/**
 * Миграция 77: marketing_sources.short — короткий код для ссылок, например k7m (решение владельца 24.12):
 * по прежнему коду (phuketnick) клиент видел имя агента. Сами коды выдаёт marketing.js при запуске
 */
function sourceShortCode(db) {
  addColumns(db, 'marketing_sources', [['short', 'TEXT']]);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS marketing_sources_short ON marketing_sources(short)');
}

/**
 * Миграция 80 (решение владельца 24.12): investor_payouts.src — запись, в которой нашли выплату инвестору
 * (expense:ID — расход портала, note:ID — «Expense:» группы, ws:… — касса Автопроката, fin:… — строка отчёта
 * бухгалтера). Пусто — внесли кнопкой «Записать выплату»; found — нашёл и записал Аналитик.
 * investor_payout_links — та же выплата ещё в одном месте (расход и таблица бухгалтера): считаем один раз
 */
function investorPayoutSource(db) {
  addColumns(db, 'investor_payouts', [['src', 'TEXT'], ['found', 'INTEGER NOT NULL DEFAULT 0']]);
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS investor_payouts_src ON investor_payouts(src);
    CREATE TABLE IF NOT EXISTS investor_payout_links (src TEXT PRIMARY KEY, payout_id INTEGER NOT NULL, at TEXT NOT NULL);
  `);
}

/**
 * Миграция 81 (решение владельца 25.12): все ИИ-сотрудники — на Sonnet 5.6, чтобы денег хватило до пополнения.
 * Глубина: Extra — у агентов «Совета» и рассуждений Аналитика (у него «как задумано»: рассуждения Extra, остальное
 * Medium), Medium — у остальных. Бюджеты, выключатели и общий лимит не трогаем; модель дальше меняется в «Персонале»
 */
function allSonnet56(db) {
  const put = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const heads = ['mkt', 'sales', 'fin', 'hr', 'svc', 'log'].map((d) => `head_${d}`);
  const bots = ['docs', 'ledger', 'inspector', 'dispatcher', 'analyst', 'assistant', ...heads];
  for (const key of ['ai_model', 'bots.client.model', ...bots.map((b) => `ai.bot.${b}.model`)]) put.run(key, 'claude-sonnet-5-6');
  for (const b of ['client', 'docs', 'ledger', 'inspector', 'dispatcher']) put.run(`ai.bot.${b}.depth`, 'medium');
  put.run('ai.bot.analyst.depth', '');
  put.run('ai.bot.assistant.effort', 'medium');
  for (const b of heads) put.run(`ai.bot.${b}.depth`, 'xhigh');
}

/**
 * Миграция 82 (решение владельца 25.12): инвентаризация парка по фото — inventory.js.
 * inventories — одна проверка: answers — ответы по машинам { [vehicleId]: { a, note, by, at, src } }, result — итог,
 * замороженный при завершении. inventory_photos — фото: plates — что прочитал ИИ, picks — что указал человек
 */
function inventoryTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS inventories (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      at          TEXT NOT NULL,
      by_email    TEXT,
      by_name     TEXT,
      last_at     TEXT NOT NULL,
      finished_at TEXT,
      finished_by TEXT,
      answers     TEXT NOT NULL DEFAULT '{}',
      result      TEXT
    );
    CREATE TABLE IF NOT EXISTS inventory_photos (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      inv_id   INTEGER NOT NULL,
      at       TEXT NOT NULL,
      by_email TEXT,
      by_name  TEXT,
      file     TEXT NOT NULL,
      thumb    TEXT,
      sha      TEXT,
      shot_at  TEXT,
      state    TEXT NOT NULL DEFAULT 'queued',
      tries    INTEGER NOT NULL DEFAULT 0,
      error    TEXT,
      plates   TEXT,
      picks    TEXT
    );
    CREATE INDEX IF NOT EXISTS inventory_photos_inv ON inventory_photos (inv_id, id);
  `);
}

/**
 * Миграция 83 (решение владельца 25.12): один кабинет на двоих — второй вход в учётную запись «Доступов»
 * со своей почтой, именем и WhatsApp (access.js: saveLogin, staffByLogin).
 */
function secondLogins(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS access_logins (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id   INTEGER NOT NULL,
      name       TEXT NOT NULL,
      email      TEXT NOT NULL UNIQUE,
      whatsapp   TEXT,
      active     INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}

/**
 * Миграция 84 (решение владельца 25.12): вопросы сотрудникам о наличных, которых бухгалтер не нашла, — cashAsk.js.
 * data — { who, tag, unknown, items: [{ id, n, what, thb, day, a, aAt, by, holder }], sentAt, sentIds, pings, pingAt, acc }
 */
function cashAsks(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cash_asks (
      id    INTEGER PRIMARY KEY AUTOINCREMENT,
      at    TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'asked',
      data  TEXT NOT NULL
    );
  `);
}

/**
 * Миграция 85 (решение владельца 25.12): система учится на ошибках.
 *  - error_log — журнал ошибок (errorLog.js, sanityCheck.js): key — одна ошибка один раз; ts — когда ошиблись, at — когда
 *    заметили; area — где (report — чтение отчёта, author — опечатка в отчёте, analyst, guess, status, release, sanity);
 *    pattern — форма строки (по ней видно, повторилась ли); cured — нынешний код читает верно; gone_at — больше не ошибка;
 *  - learned_rules — словарь (dictionary.js): state learning / on / off, off_by — выключил человек.
 */
function learningTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS error_log (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      key        TEXT NOT NULL UNIQUE,
      at         TEXT NOT NULL,
      ts         TEXT NOT NULL,
      area       TEXT NOT NULL,
      type       TEXT NOT NULL,
      source     TEXT,
      message_id TEXT,
      plate      TEXT,
      was        TEXT,
      now        TEXT,
      pattern    TEXT,
      cured      INTEGER NOT NULL DEFAULT 0,
      gone_at    TEXT,
      data       TEXT
    );
    CREATE INDEX IF NOT EXISTS error_log_ts ON error_log (area, ts);
    CREATE TABLE IF NOT EXISTS learned_rules (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      key        TEXT NOT NULL UNIQUE,
      kind       TEXT NOT NULL,
      scope      TEXT NOT NULL,
      field      TEXT NOT NULL,
      pattern    TEXT NOT NULL,
      pos        INTEGER NOT NULL DEFAULT 0,
      ok         INTEGER NOT NULL DEFAULT 0,
      bad        INTEGER NOT NULL DEFAULT 0,
      used       INTEGER NOT NULL DEFAULT 0,
      state      TEXT NOT NULL DEFAULT 'learning',
      off_by     TEXT,
      examples   TEXT,
      created_at TEXT NOT NULL,
      changed_at TEXT NOT NULL
    );
  `);
}

/**
 * Миграция 86 (решение владельца 25.12): учёт четырёх счетов — accounts.js.
 *  - account_moves — движения, которые записал человек: to_cash (в кассу), personal (Алексей взял себе), exchange (обмен или
 *    перевод на другой свой счёт). Расход на компанию — обычный расход портала с колонкой expenses.account;
 *  - account_checks — остаток, который назвали: первый — начальный; amount — в валюте счёта, at — на какой момент;
 *  - account_marks — на какой счёт пришёл перевод из отчёта (accountMarks.js); account_asks — вопросы об этом в группе (accountAsk.js).
 */
function accountTables(db) {
  addColumns(db, 'expenses', [['account', 'TEXT']]);
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_moves (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      at         TEXT NOT NULL,
      day        TEXT NOT NULL,
      type       TEXT NOT NULL,
      account    TEXT NOT NULL,
      amount     REAL NOT NULL,
      to_account TEXT,
      to_amount  REAL,
      thb        REAL NOT NULL,
      note       TEXT,
      src        TEXT NOT NULL DEFAULT 'portal',
      by_email   TEXT,
      by_name    TEXT,
      created_at TEXT NOT NULL,
      deleted_at TEXT,
      deleted_by TEXT
    );
    CREATE TABLE IF NOT EXISTS account_checks (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      account    TEXT NOT NULL,
      at         TEXT NOT NULL,
      day        TEXT NOT NULL,
      amount     REAL NOT NULL,
      src        TEXT NOT NULL DEFAULT 'portal',
      by_email   TEXT,
      by_name    TEXT,
      created_at TEXT NOT NULL,
      deleted_at TEXT,
      deleted_by TEXT
    );
    CREATE INDEX IF NOT EXISTS account_checks_at ON account_checks (account, at);
    CREATE TABLE IF NOT EXISTS account_marks (
      key      TEXT PRIMARY KEY,
      account  TEXT NOT NULL,
      who      TEXT,
      currency TEXT,
      by_name  TEXT,
      how      TEXT NOT NULL,
      at       TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS account_asks (
      id    INTEGER PRIMARY KEY AUTOINCREMENT,
      at    TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'asked',
      data  TEXT NOT NULL
    );
  `);
}

/** Запросы дольше секунды по дням: какой раздел, сколько раз и сколько ждали (metrics.js) */
function slowRequestsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS metrics_slow (
      day      TEXT NOT NULL,
      path     TEXT NOT NULL,
      n        INTEGER NOT NULL DEFAULT 0,
      ms_sum   REAL NOT NULL DEFAULT 0,
      wait_sum REAL NOT NULL DEFAULT 0,
      ms_max   REAL NOT NULL DEFAULT 0,
      max_at   TEXT,
      last_at  TEXT,
      PRIMARY KEY (day, path)
    );
  `);
}

/** Сообщения, на которые сервер ещё не ответил (inbox.js) */
function inboxTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS inbox (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      kind       TEXT NOT NULL,
      ref        TEXT NOT NULL UNIQUE,
      chat_key   TEXT,
      at         TEXT NOT NULL,
      started_at TEXT,
      tries      INTEGER NOT NULL DEFAULT 0,
      body       TEXT NOT NULL
    );
  `);
}

/** Что показала каждая версия на библиотеке проверенных отчётов; прошлое — с 14 ноября (learningHistory.js) */
function learningRunsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS learning_runs (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      version  TEXT NOT NULL,
      at       TEXT NOT NULL,
      last_at  TEXT NOT NULL,
      total    INTEGER NOT NULL,
      bad      INTEGER NOT NULL,
      topics   TEXT NOT NULL,
      typo     INTEGER NOT NULL DEFAULT 0,
      was      INTEGER,
      now      INTEGER,
      compared INTEGER
    );
  `);
  if (db.prepare('SELECT 1 FROM learning_runs LIMIT 1').get()) return;
  const add = db.prepare('INSERT INTO learning_runs (version, at, last_at, total, bad, topics, typo, was, now, compared) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  PAST_RUNS.forEach((r, i) => add.run(r.version, r.at, r.at, PAST_TOTAL, r.bad, JSON.stringify(r.topics), r.typo, i ? PAST_RUNS[i - 1].bad : null, i ? r.bad : null, i ? PAST_TOTAL : null));
}

/**
 * «Booking cancelled» в рабочей группе: что уже разобрали (cancelReport.js); new_events — о чём написали в группе,
 * а такого вида отчёта у портала нет (newEvents.js): список во вкладке «Обучение»
 */
function cancelReportsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cancel_reports (
      message_id TEXT PRIMARY KEY,
      at         TEXT NOT NULL,
      state      TEXT NOT NULL,
      sig        TEXT NOT NULL,
      data       TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE IF NOT EXISTS new_events (
      message_id TEXT PRIMARY KEY,
      at         TEXT NOT NULL,
      kind       TEXT,
      event      TEXT NOT NULL
    );
  `);
}

/**
 * Судьба предоплаты отменённой брони (keptPrepay.js): refund — kept | returned | partial | moved | none,
 * refund_thb — сколько вернули, kept_at — день отказа, если о нём сказали раньше, чем бронь закрыли.
 * У отмен Аналитика это уже записано в его ленте — переносим.
 */
function cancelRefunds(db) {
  const cols = db.prepare('PRAGMA table_info(booking_cancels)').all().map((c) => c.name);
  for (const [name, type] of [['refund', 'TEXT'], ['refund_thb', 'REAL'], ['kept_at', 'TEXT']]) {
    if (!cols.includes(name)) db.exec(`ALTER TABLE booking_cancels ADD COLUMN ${name} ${type}`);
  }
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'analyst_actions'").get()) return;
  const set = db.prepare('UPDATE booking_cancels SET refund = ?, refund_thb = ?, kept_at = ? WHERE id = ? OR ref_key = ?');
  for (const r of db.prepare("SELECT data FROM analyst_actions WHERE rule IN ('book_answer', 'booking_unissued') AND state = 'applied'").all()) {
    let d = null;
    try { d = JSON.parse(r.data || '{}'); } catch { continue; }
    if (!d?.undo || !['kept', 'returned', 'partial'].includes(d.refund)) continue;
    const refund = d.why === 'took' ? 'moved' : d.refund;
    const keys = [...(d.undo.cancelIds || []).map((id) => [Number(id) || 0, '']), ...(d.undo.ops || []).flatMap((u) => u?.refKeys || []).map((k) => [0, String(k)])];
    for (const [id, key] of keys) set.run(refund, Number(d.refundThb) || null, d.freedAt || null, id, key);
  }
}

/** Что ответ о статусе записал в портал (ремонт, возврат): { eventId, vehicleId, repair, oldRepair, oldUntil, logId, by } — для «Отменить» */
function checkDone(db) {
  if (!db.prepare('PRAGMA table_info(vehicle_checks)').all().some((c) => c.name === 'done')) db.exec('ALTER TABLE vehicle_checks ADD COLUMN done TEXT');
}

/**
 * Сверенный с бухгалтером расчёт машин инвесторов за прошлые месяцы (investorLedger.js): type — rent | cost | loan,
 * note — основание (видят владелец и админ), mark — fix | split | swap: строка, которой нет в кассе в таком виде.
 * origin (миграция 95) — откуда строка: acc — отчёт бухгалтера, own — список владельца, group — рабочая группа;
 * was — сколько за это записано у бухгалтера на этой машине (пусто — столько же, 0 — на ней не записано).
 * investor_checked_on (миграция 103) — день последней сверки: счёт и отчёты начинаются с него, а доля вычитается из прибыли с investor_since;
 * investor_opening — остаток на этот день (сверки не было — на начало расчётов): минус — инвестор должен нам, плюс — мы ему, 0 — в расчёте.
 * investor_debt_from — с какого дня долг инвестору идёт в баланс и прибыль компании (пусто — с начала расчётов);
 * investor_in_balance (миграция 94) — 1: прошлое тоже в балансе, а доля вычитается из прибыли по-прежнему с этого дня
 */
function investorLedger(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS investor_ledger (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      plate_key TEXT NOT NULL,
      day       TEXT NOT NULL,
      type      TEXT NOT NULL,
      cat       TEXT,
      thb       REAL NOT NULL,
      date_from TEXT,
      date_to   TEXT,
      text      TEXT,
      note      TEXT,
      mark      TEXT
    );
    CREATE INDEX IF NOT EXISTS investor_ledger_plate ON investor_ledger (plate_key, day);
  `);
  addColumns(db, 'access_staff', [['investor_debt_from', 'TEXT'], ['investor_opening', 'INTEGER']]);
}

/** История кассы Автопроката (cashHistory.js): строки как в выгрузке, отдельно от fin_cashbook, по которой считают «Финансы» */
function cashHistoryTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cash_history (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      ts          TEXT NOT NULL,
      booking     TEXT,
      client      TEXT,
      purpose     TEXT NOT NULL,
      account     TEXT,
      vehicle     TEXT,
      plate       TEXT,
      income      REAL NOT NULL DEFAULT 0,
      expense     REAL NOT NULL DEFAULT 0,
      description TEXT
    );
    CREATE INDEX IF NOT EXISTS cash_history_ts ON cash_history (ts);
  `);
}

/**
 * Объединения заявок (requestMerge.js): undo — снимок «как было» для «✂ Разъединить», split_at — уже разъединили
 * (сам Аналитик эту пару больше не объединяет). request_snatched.same_trip — занявшая бронь день в день совпала
 * с заявкой: возможно, это тот же клиент, бот ему не пишет (requestSnatched.js)
 */
function requestMergesTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS request_merges (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      main_id  INTEGER NOT NULL,
      other_id INTEGER NOT NULL,
      at       TEXT NOT NULL,
      by_name  TEXT,
      undo     TEXT NOT NULL,
      split_at TEXT,
      split_by TEXT
    );
    CREATE INDEX IF NOT EXISTS request_merges_other ON request_merges (other_id);
  `);
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'request_snatched'").get()) addColumns(db, 'request_snatched', [['same_trip', 'INTEGER NOT NULL DEFAULT 0']]);
}

/**
 * Компания выкупила машину у инвестора (investor.js): percent — его доля, rent_to — последний день его аренды, costs_to — его расходов,
 * day и thb — когда и за сколько. Сама машина с этого дня наша (fleet_vehicles.investor_id пусто)
 */
function investorExitsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS investor_exits (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id   INTEGER NOT NULL,
      plate_key  TEXT NOT NULL,
      percent    REAL NOT NULL,
      day        TEXT NOT NULL,
      thb        REAL NOT NULL,
      rent_to    TEXT NOT NULL,
      costs_to   TEXT NOT NULL,
      note       TEXT,
      by_name    TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (staff_id, plate_key)
    );
  `);
}

/** Сбои клиентского бота (botStumbles.js): kind — что случилось, called — после этого позвали менеджера (заявка request_id) */
function botStumblesTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bot_stumbles (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_key   TEXT NOT NULL,
      kind       TEXT NOT NULL,
      note       TEXT,
      called     INTEGER NOT NULL DEFAULT 0,
      request_id INTEGER,
      at         TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS bot_stumbles_chat ON bot_stumbles (chat_key, at);
    CREATE INDEX IF NOT EXISTS bot_stumbles_at ON bot_stumbles (at);
  `);
}

/**
 * Автопилот (решение владельца 01.01.2027).
 * ap_events — события пульта: level red | yellow | info, key — одно открытое событие на один случай, tg — кому отправлено в Telegram;
 * ap_deals — оплата заявки ботом: шаг, сумма, реквизиты, чек, деньги; receipt_ref — номер операции, второй раз его не принимаем;
 * ap_discounts — скидка: что попросил клиент, что решили и ответил ли бот
 */
function autopilotTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ap_events (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      at         TEXT NOT NULL,
      module     TEXT NOT NULL,
      kind       TEXT NOT NULL,
      level      TEXT NOT NULL,
      key        TEXT,
      title      TEXT NOT NULL,
      text       TEXT,
      data       TEXT,
      chat_key   TEXT,
      request_id INTEGER,
      plate      TEXT,
      tg         TEXT,
      done_at    TEXT,
      done_by    TEXT,
      answer     TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ap_events_open ON ap_events (key) WHERE key IS NOT NULL AND done_at IS NULL;
    CREATE INDEX IF NOT EXISTS ap_events_at ON ap_events (at);

    CREATE TABLE IF NOT EXISTS ap_deals (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id  INTEGER NOT NULL UNIQUE,
      chat_key    TEXT NOT NULL,
      state       TEXT NOT NULL,
      vehicle_id  INTEGER,
      plate       TEXT,
      model       TEXT,
      date_from   TEXT NOT NULL,
      date_to     TEXT NOT NULL,
      rent_thb    INTEGER NOT NULL,
      extras_thb  INTEGER NOT NULL DEFAULT 0,
      prepay_thb  INTEGER NOT NULL,
      way         TEXT,
      pay_amount  REAL,
      pay_cur     TEXT,
      hold_until  TEXT,
      approved_at TEXT,
      approved_by TEXT,
      receipt     TEXT,
      receipt_ref TEXT,
      receipt_at  TEXT,
      op_id       INTEGER,
      money       TEXT NOT NULL DEFAULT 'none',
      money_at    TEXT,
      money_by    TEXT,
      data        TEXT,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ap_deals_ref ON ap_deals (receipt_ref) WHERE receipt_ref IS NOT NULL;
    CREATE INDEX IF NOT EXISTS ap_deals_chat ON ap_deals (chat_key);

    CREATE TABLE IF NOT EXISTS ap_discounts (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_key    TEXT NOT NULL,
      state       TEXT NOT NULL,
      model       TEXT,
      date_from   TEXT,
      date_to     TEXT,
      list_thb    INTEGER,
      asked       TEXT,
      asked_thb   INTEGER,
      given_thb   INTEGER,
      session     TEXT,
      decided_at  TEXT,
      decided_by  TEXT,
      told_at     TEXT,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ap_discounts_chat ON ap_discounts (chat_key, state);
  `);
}

/**
 * Автопилот, часть 2 (решение владельца 01.01.2027).
 * ap_says — что бот написал сотруднику: сколько сообщений в день, понял ли, отказался ли (state: sent | ok | no | unclear)
 * ap_drafts — отчёт, который бот составил за сотрудника: state ask (не хватает данных) | ready (ждём «ок») | done | off
 * ap_cash — деньги на руках словами: кто принял, у кого сколько, кому передал и подтвердил ли тот (state said | ok | differs | off)
 */
function autopilotStaffTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ap_says (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      at         TEXT NOT NULL,
      person     TEXT NOT NULL,
      place      TEXT NOT NULL,
      kind       TEXT NOT NULL,
      text       TEXT,
      message_id TEXT,
      state      TEXT NOT NULL DEFAULT 'sent',
      state_at   TEXT
    );
    CREATE INDEX IF NOT EXISTS ap_says_person ON ap_says (person, at);
    CREATE INDEX IF NOT EXISTS ap_says_message ON ap_says (message_id);

    CREATE TABLE IF NOT EXISTS ap_drafts (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      person     TEXT NOT NULL,
      place      TEXT NOT NULL,
      kind       TEXT NOT NULL,
      plate      TEXT,
      data       TEXT,
      state      TEXT NOT NULL,
      source_id  TEXT,
      message_id TEXT,
      stored_id  TEXT
    );
    CREATE INDEX IF NOT EXISTS ap_drafts_person ON ap_drafts (person, state);

    CREATE TABLE IF NOT EXISTS ap_cash (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id TEXT NOT NULL,
      n          INTEGER NOT NULL DEFAULT 0,
      ts         TEXT NOT NULL,
      kind       TEXT NOT NULL,
      from_name  TEXT,
      to_name    TEXT,
      amount     REAL,
      currency   TEXT,
      thb        INTEGER,
      state      TEXT NOT NULL,
      asked_id   TEXT,
      asked_at   TEXT,
      done_at    TEXT,
      done_by    TEXT,
      ref        TEXT,
      note       TEXT,
      data       TEXT,
      UNIQUE (message_id, n)
    );
    CREATE INDEX IF NOT EXISTS ap_cash_state ON ap_cash (state, ts);
  `);
}

/**
 * Рабочий телефон (workPhone.js, apGroups.js):
 * wp_messages — сообщения телефона: прошлые переписки, группы и всё, что пришло при выключенном автопилоте. who — we (писали
 *   с телефона) или them; author «bot» — ответил бот. chat — ключ переписки (wa:work:…) или группа (work/…@g.us)
 * wp_chats — кто пишет в личный чат: client | partner | supplier | private | unclear; почему и кто решил
 * wp_groups — группы: new | ask | on | off, что в ней происходит и как отвечать; cursor — до какого сообщения дочитали
 */
function workPhoneTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wp_messages (
      n      INTEGER PRIMARY KEY AUTOINCREMENT,
      id     TEXT NOT NULL UNIQUE,
      chat   TEXT NOT NULL,
      at     TEXT NOT NULL,
      who    TEXT NOT NULL,
      author TEXT,
      name   TEXT,
      text   TEXT,
      media  TEXT
    );
    CREATE INDEX IF NOT EXISTS wp_messages_chat ON wp_messages (chat, at);

    CREATE TABLE IF NOT EXISTS wp_chats (
      key     TEXT PRIMARY KEY,
      kind    TEXT NOT NULL,
      name    TEXT,
      why     TEXT,
      by_name TEXT,
      at      TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wp_groups (
      id         TEXT PRIMARY KEY,
      subject    TEXT,
      size       INTEGER,
      state      TEXT NOT NULL DEFAULT 'new',
      about      TEXT,
      rule       TEXT,
      last_at    TEXT,
      tried_at   TEXT,
      cursor     INTEGER NOT NULL DEFAULT 0,
      by_name    TEXT,
      decided_at TEXT
    );
  `);
}

/** Миграция 110: курс каждого дня (fxDays.js) — записан один раз и не меняется. source: history — из файла, live — записал портал */
function fxDaysTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS fx_days (day TEXT PRIMARY KEY, rates TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'live');`);
}

/** Миграция 113: помесячные оплаты из группы (monthPay.js). state: wait — ждём «ок» владельца, ok — аренда продлена, no — деньги не пришли, old — неактуально */
function monthPays(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS month_pays (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id TEXT NOT NULL UNIQUE,
      ts         TEXT NOT NULL,
      plate      TEXT NOT NULL,
      next_day   TEXT NOT NULL,
      amount     REAL NOT NULL DEFAULT 0,
      currency   TEXT NOT NULL DEFAULT 'THB',
      thb        REAL NOT NULL DEFAULT 0,
      author     TEXT,
      state      TEXT NOT NULL DEFAULT 'wait',
      how        TEXT,
      asked_id   INTEGER,
      asked_at   TEXT,
      done_at    TEXT,
      done_by    TEXT,
      at         TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS month_pays_plate ON month_pays (plate, ts);
  `);
}

/** Миграция 112: story — что произошло, checked — что проверил Аналитик ({ src, lines }), deskCheck.js */
function deskChecked(db) {
  const have = new Set(db.prepare('PRAGMA table_info(disp_cases)').all().map((c) => c.name));
  if (!have.has('story')) db.exec('ALTER TABLE disp_cases ADD COLUMN story TEXT');
  if (!have.has('checked')) db.exec('ALTER TABLE disp_cases ADD COLUMN checked TEXT');
}

/**
 * Миграция 111: решения ИИ-диспетчера (desk.js). Одно решение — одна строка: option — что сделать (JSON), decision — словами,
 * because — на основании чего, words — что уйдёт человеку. state: ask — ждёт владельца, call — просит написать с телефона,
 * done, no, failed, gone (решилось без него), undone. disp_trust — виды решений, которые он делает без вопроса
 */
function deskTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS disp_cases (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      at          TEXT NOT NULL,
      event_id    INTEGER,
      event_key   TEXT,
      kind        TEXT,
      card        TEXT,
      title       TEXT NOT NULL,
      plate       TEXT,
      chat_key    TEXT,
      state       TEXT NOT NULL,
      risk        TEXT,
      trust       TEXT,
      option      TEXT,
      decision    TEXT NOT NULL,
      because     TEXT,
      words       TEXT,
      by          TEXT,
      answered_at TEXT,
      answered_by TEXT,
      answer      TEXT,
      result      TEXT,
      act_id      INTEGER,
      task_id     INTEGER,
      steps       TEXT,
      usd         REAL NOT NULL DEFAULT 0,
      tg          TEXT,
      next_at     TEXT,
      sig         TEXT,
      reminded_at TEXT,
      said_at     TEXT,
      reviewed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS disp_cases_event ON disp_cases (event_key, id);
    CREATE INDEX IF NOT EXISTS disp_cases_state ON disp_cases (state, at);
    CREATE INDEX IF NOT EXISTS disp_cases_at ON disp_cases (at);

    CREATE TABLE IF NOT EXISTS disp_trust (
      kind       TEXT PRIMARY KEY,
      yes        INTEGER NOT NULL DEFAULT 0,
      free       INTEGER,
      changed_at TEXT,
      by_name    TEXT
    );
  `);
}

/**
 * Миграция 107: закрытая сверка с инвестором (investorClosings.js). day — последний день в ней; opening, earned, paid, balance — как
 * получился остаток (плюс — должны мы); settle: carry — остаток перешёл дальше, paid — рассчитались. book — листы отчёта
 * (gzip JSON), excel — готовый файл: после закрытия они не меняются. was_* — что стояло у инвестора до этой сверки (для отмены)
 */
function investorClosings(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS investor_closings (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id    INTEGER NOT NULL,
      from_day    TEXT NOT NULL,
      day         TEXT NOT NULL,
      opening     REAL NOT NULL,
      earned      REAL NOT NULL,
      paid        REAL NOT NULL,
      balance     REAL NOT NULL,
      settle      TEXT NOT NULL DEFAULT 'carry',
      payout_id   INTEGER,
      was_checked TEXT,
      was_opening REAL,
      book        BLOB NOT NULL,
      excel       BLOB NOT NULL,
      sheet_gid   INTEGER,
      sheet_at    TEXT,
      by_email    TEXT,
      by_name     TEXT,
      at          TEXT NOT NULL,
      undone_at   TEXT,
      undone_by   TEXT
    );
    CREATE INDEX IF NOT EXISTS investor_closings_staff ON investor_closings (staff_id, day);
  `);
}

/**
 * Миграция 108: диспетчер спрашивает и поручает прямо с пульта (apTasks.js) и делает (pultCard.js).
 * ap_tasks: card — объект пульта, из которого спросили; target: client | person | group; channel: bot | work | telegram | group;
 * state: wait — ждём, answered — ответил, taken — взял задание, no — отказался, done — закрыл диспетчер, off — устарело.
 * ap_acts: что сделали кнопкой; undo — данные, чтобы вернуть как было
 */
function pultTasks(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ap_tasks (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      at         TEXT NOT NULL,
      kind       TEXT NOT NULL,
      card       TEXT,
      title      TEXT,
      target     TEXT NOT NULL,
      who        TEXT,
      name       TEXT,
      channel    TEXT NOT NULL,
      address    TEXT,
      chat_key   TEXT,
      lang       TEXT,
      text       TEXT NOT NULL,
      text_ru    TEXT,
      message_id TEXT,
      state      TEXT NOT NULL DEFAULT 'wait',
      answer     TEXT,
      answer_ru  TEXT,
      answer_by  TEXT,
      answer_key TEXT,
      answer_id  TEXT,
      answer_at  TEXT,
      talk       TEXT,
      passed_at  TEXT,
      passed_to  TEXT,
      passed_id  TEXT,
      red_at     TEXT,
      plate      TEXT,
      vehicle_id INTEGER,
      request_id INTEGER,
      by_email   TEXT,
      by_name    TEXT,
      done_at    TEXT,
      done_by    TEXT
    );
    CREATE INDEX IF NOT EXISTS ap_tasks_state ON ap_tasks (state, at);
    CREATE INDEX IF NOT EXISTS ap_tasks_card ON ap_tasks (card, at);

    CREATE TABLE IF NOT EXISTS ap_acts (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      at        TEXT NOT NULL,
      card      TEXT NOT NULL,
      act       TEXT NOT NULL,
      title     TEXT NOT NULL,
      text      TEXT,
      plate     TEXT,
      undo      TEXT,
      by_email  TEXT,
      by_name   TEXT,
      undone_at TEXT,
      undone_by TEXT
    );
    CREATE INDEX IF NOT EXISTS ap_acts_card ON ap_acts (card, at);
  `);
}

/** Миграция 109: «Ответ не нужен» в списке «Не довели» (workLeads.js). at — когда нажали: написал позже — строка вернётся */
function workHidden(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wp_hidden (
      chat    TEXT PRIMARY KEY,
      at      TEXT NOT NULL,
      by_name TEXT
    );
  `);
}

/**
 * Миграция 114: курьеры (apCouriers.js). courier_runs — одно дело курьера: что отправили (sig — место, время, деньги), кто взял.
 * ap_tasks.batch — одно дело спросили у нескольких; copy_id — строка об этом в рабочей группе: ответ на неё тоже ответ.
 * return_plans — как вернётся техника (returnPlan.js): клиент привезёт сам или забираем, где и когда
 */
function courierRuns(db) {
  const have = new Set(db.prepare('PRAGMA table_info(ap_tasks)').all().map((c) => c.name));
  if (!have.has('batch')) db.exec('ALTER TABLE ap_tasks ADD COLUMN batch TEXT');
  if (!have.has('copy_id')) db.exec('ALTER TABLE ap_tasks ADD COLUMN copy_id TEXT');
  db.exec(`
    CREATE TABLE IF NOT EXISTS courier_runs (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      job      TEXT NOT NULL,
      task     TEXT NOT NULL,
      day      TEXT NOT NULL,
      at       TEXT NOT NULL,
      state    TEXT NOT NULL DEFAULT 'asked',
      sig      TEXT NOT NULL,
      data     TEXT NOT NULL DEFAULT '{}',
      copy_id  TEXT,
      taken_by TEXT,
      taken_key TEXT,
      taken_at TEXT,
      pdf_at   TEXT,
      done_at  TEXT
    );
    CREATE INDEX IF NOT EXISTS courier_runs_job ON courier_runs (job, at);
    CREATE INDEX IF NOT EXISTS courier_runs_state ON courier_runs (state, at);

    CREATE TABLE IF NOT EXISTS return_plans (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      plate_key TEXT NOT NULL,
      day       TEXT NOT NULL,
      state     TEXT NOT NULL,
      chat_key  TEXT,
      asked_at  TEXT,
      time      TEXT,
      place     TEXT,
      fee       INTEGER,
      said      TEXT,
      by_name   TEXT,
      at        TEXT NOT NULL,
      UNIQUE (plate_key, day)
    );
    CREATE INDEX IF NOT EXISTS return_plans_chat ON return_plans (chat_key, at);
  `);
}
