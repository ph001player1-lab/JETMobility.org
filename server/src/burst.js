/**
 * Пачка сообщений клиента. Клиент часто пишет несколько коротких сообщений подряд
 * («Ок», «Сейчас», «?») — бот ждёт, пока он замолчит (WAIT_MS после последнего, но не
 * дольше MAX_MS от первого), и отвечает ОДИН раз на всё вместе, а не на каждое.
 * Кнопки, цифра варианта, «старт», фото и голосовые бот не копит: сначала отвечает
 * на уже накопленный текст (flushBurst), потом на них.
 * Сервер останавливается (pauseBursts) — новых ответов не начинаем: накопленное лежит в inbox.js и будет
 * обработано после запуска.
 */

let WAIT_MS = 4000;
let MAX_MS = 12000;
const pending = new Map();
let paused = false;

/** Для проверок: другие задержки */
export function _burstTiming(wait, max) { WAIT_MS = wait; MAX_MS = max; }

function take(key) {
  const p = pending.get(key);
  if (!p) return null;
  clearTimeout(p.timer);
  pending.delete(key);
  return p;
}

/** Сервер останавливается: накопленное не трогаем */
export const pauseBursts = (on = true) => { paused = on; };

/**
 * Добавить сообщение в пачку чата. run(parts, direct, ids) — ответить на всю пачку
 * (parts — сообщения по порядку); direct — вызвали из очереди этого чата (flushBurst),
 * значит, отвечать сразу, а не ставить в очередь. id — номер сообщения в inbox.js: run получит номера всей пачки.
 */
export function collectBurst(key, part, run, id = null) {
  let p = pending.get(key);
  if (!p) {
    p = { parts: [], ids: [], first: Date.now(), timer: null, run };
    pending.set(key, p);
  }
  p.parts.push(part);
  if (id) p.ids.push(id);
  p.run = run;
  clearTimeout(p.timer);
  const wait = Math.max(0, Math.min(WAIT_MS, p.first + MAX_MS - Date.now()));
  p.timer = setTimeout(() => {
    if (paused) return;
    const done = take(key);
    if (done) Promise.resolve().then(() => done.run(done.parts, false, done.ids)).catch((err) => console.error(`Burst ${key} failed:`, err.message));
  }, wait);
  p.timer.unref?.();
}

/** Ответить на накопленное сейчас (перед кнопкой, фото, «старт»); null — копить было нечего */
export function flushBurst(key, direct = false) {
  const p = take(key);
  return p ? p.run(p.parts, direct, p.ids) : null;
}

/** Сколько чатов сейчас копят сообщения (для проверок) */
export const burstsPending = () => pending.size;
