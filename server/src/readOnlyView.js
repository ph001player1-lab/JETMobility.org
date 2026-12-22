/**
 * Только чтение для просмотра разработчика (/diag/portal, staffPortal.js → developerGet).
 *
 * Разработчик открывает любой раздел портала, в том числе «как сотрудник» (?as=…).
 * Некоторые разделы при открытии сами что-то пишут: кабинет агента запоминает язык,
 * кабинет начисляет комиссии и т. п. Чтобы просмотр ничего не менял, запрос разработчика
 * идёт внутри runReadOnly(), а db.js пропускает любую запись в базу (INSERT, UPDATE,
 * DELETE…), пока readOnlyNow() — true. Когда запрос закончился, флаг гаснет: таймеры и
 * фоновые задачи, начатые во время запроса, дальше пишут как обычно.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage();

/** Выполнить fn в режиме «только чтение» (запись в базу пропускается) */
export async function runReadOnly(fn) {
  const ctx = { active: true };
  try {
    return await store.run(ctx, fn);
  } finally {
    ctx.active = false;
  }
}

/** Идёт ли сейчас запрос разработчика (запись в базу нельзя) */
export const readOnlyNow = () => Boolean(store.getStore()?.active);

// Запросы, которые меняют базу. SELECT, PRAGMA и VACUUM INTO (копия для резервной копии) — можно
// (запросов, начинающихся с WITH, в проекте нет; появятся — добавить сюда)
const WRITE_SQL = /^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i;
export const isWriteSql = (sql) => WRITE_SQL.test(String(sql || ''));

const SKIPPED = Object.freeze({ changes: 0, lastInsertRowid: 0 });

/** Подключить запрет записи к базе: каждый запрос на запись при readOnlyNow() пропускается */
export function guardWrites(database) {
  const prepare = database.prepare.bind(database);
  const exec = database.exec.bind(database);
  database.prepare = (sql, ...rest) => {
    const stmt = prepare(sql, ...rest);
    if (!isWriteSql(sql)) return stmt;
    const run = stmt.run.bind(stmt);
    const get = stmt.get.bind(stmt);
    const all = stmt.all.bind(stmt);
    stmt.run = (...args) => (readOnlyNow() ? SKIPPED : run(...args));
    stmt.get = (...args) => (readOnlyNow() ? undefined : get(...args));
    stmt.all = (...args) => (readOnlyNow() ? [] : all(...args));
    return stmt;
  };
  database.exec = (sql) => (readOnlyNow() && isWriteSql(sql) ? undefined : exec(sql));
  return database;
}
