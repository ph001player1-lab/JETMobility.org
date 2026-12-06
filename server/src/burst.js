/**
 * Пачка сообщений клиента. Клиент часто пишет несколько коротких сообщений подряд
 * («Ок», «Сейчас», «?») — бот ждёт, пока он замолчит (WAIT_MS после последнего, но не
 * дольше MAX_MS от первого), и отвечает ОДИН раз на всё вместе, а не на каждое.
 * Кнопки, цифра варианта, «старт», фото и голосовые бот не копит: сначала отвечает
 * на уже накопленный текст (flushBurst), потом на них.
 */

let WAIT_MS = 4000;
let MAX_MS = 12000;
const pending = new Map();

/** Для проверок: другие задержки */
export function _burstTiming(wait, max) { WAIT_MS = wait; MAX_MS = max; }

function take(key) {
  const p = pending.get(key);
  if (!p) return null;
  clearTimeout(p.timer);
  pending.delete(key);
  return p;
}

/**
 * Добавить сообщение в пачку чата. run(parts, direct) — ответить на всю пачку
 * (parts — сообщения по порядку); direct — вызвали из очереди этого чата (flushBurst),
 * значит, отвечать сразу, а не ставить в очередь.
 */
export function collectBurst(key, part, run) {
  let p = pending.get(key);
  if (!p) {
    p = { parts: [], first: Date.now(), timer: null, run };
    pending.set(key, p);
  }
  p.parts.push(part);
  p.run = run;
  clearTimeout(p.timer);
  const wait = Math.max(0, Math.min(WAIT_MS, p.first + MAX_MS - Date.now()));
  p.timer = setTimeout(() => {
    const done = take(key);
    if (done) Promise.resolve().then(() => done.run(done.parts, false)).catch((err) => console.error(`Burst ${key} failed:`, err.message));
  }, wait);
  p.timer.unref?.();
}

/** Ответить на накопленное сейчас (перед кнопкой, фото, «старт»); null — копить было нечего */
export function flushBurst(key, direct = false) {
  const p = take(key);
  return p ? p.run(p.parts, direct) : null;
}

/** Сколько чатов сейчас копят сообщения (для проверок) */
export const burstsPending = () => pending.size;
