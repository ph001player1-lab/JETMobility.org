/**
 * Как входить в WhatsApp после обрывов связи. Чистые функции без зависимостей: один и тот же
 * файл лежит в wabot/src и observer/src (у них раздельные контейнеры), тест в server/test
 * следит, чтобы копии не разошлись.
 *
 * 1. Рабочая версия. WhatsApp Web выпускает новые версии; иногда с новой вход перестаёт проходить
 *    (14.12.2026: обрыв, потом каждые 5 минут «нет ответа на вход»). Помним последнюю версию,
 *    с которой вход прошёл; после FALLBACK_AFTER неудачных входов подряд с новой — пробуем её.
 * 2. Другой сервер. Если и так не входит — один раз за обрыв входим без сохранённого адреса
 *    сервера WhatsApp (creds.routingInfo): WhatsApp выберет другой. Привязка номера остаётся.
 */

/** Неудачных входов подряд с новой версией — и пробуем рабочую */
export const FALLBACK_AFTER = 3;
/** Неудачных входов подряд — и один раз входим без сохранённого адреса сервера */
export const ROUTE_RESET_AFTER = 6;

const valid = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isInteger(n) && n >= 0);
export const sameVersion = (a, b) => valid(a) && valid(b) && a.join('.') === b.join('.');
export const versionText = (v) => (valid(v) ? v.join('.') : null);

/**
 * Какой версией представиться при следующем входе.
 * latest — актуальная с web.whatsapp.com (null — не узнали); good — последняя, с которой вход прошёл;
 * fails — неудачных входов подряд. → { version, fallback } (version null — версия библиотеки)
 */
export function pickVersion({ latest, good, fails }) {
  const l = valid(latest) ? latest : null;
  const g = valid(good) ? good : null;
  if (l && g && !sameVersion(l, g) && fails >= FALLBACK_AFTER) return { version: g, fallback: true };
  return { version: l || g, fallback: false };
}

/** Пора ли войти без сохранённого адреса сервера (один раз за обрыв) */
export const shouldResetRoute = ({ fails, resetDone }) => !resetDone && fails >= ROUTE_RESET_AFTER;

/** Рабочая версия из файла ({ version: [2, 3000, N] }) или null */
export function parseGoodVersion(text) {
  try {
    const v = JSON.parse(text)?.version;
    return valid(v) ? v : null;
  } catch {
    return null;
  }
}
