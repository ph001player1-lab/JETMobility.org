/**
 * 🔗 Привязка номера по коду из 8 знаков: код из портала вводят на телефоне, человек с телефоном может быть где угодно.
 * Без сети и библиотеки WhatsApp: проверяет server/test/workPhone.test.js.
 */

/** Столько живёт код у WhatsApp (около трёх минут). Портал показывает остаток и предлагает новый */
export const CODE_MS = 170 * 1000;
/** QR меняется чаще, чем успевают переслать код: пока ждём ввода кода, одно соединение живёт до 6 минут (6 смен по минуте) */
export const CODE_QR_MS = 60 * 1000;

/**
 * Код запросили, а на телефоне не ввели: библиотека уже записала номер, но ключей входа нет. С такой записью WhatsApp
 * не пускает и QR не даёт — её стираем и начинаем заново.
 */
export const unfinished = (creds) => Boolean(creds?.me && creds.me.name === '~' && !creds.account);
/** Номер привязан: ключи входа на месте */
export const isLinked = (creds) => Boolean(creds?.me) && !unfinished(creds);

/** Код ещё действует */
export const codeAlive = (until, now = Date.now()) => Boolean(until) && now < Date.parse(until);
