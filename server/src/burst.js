/**
 * Пачка сообщений клиента. Клиент часто пишет несколько коротких сообщений подряд
 * («Ок», «Сейчас», «?») — бот ждёт, пока он замолчит (WAIT_MS после последнего, но не
 * дольше MAX_MS от первого), и отвечает ОДИН раз на всё вместе, а не на каждое.
 * Кнопки, цифра варианта, «старт», фото и голосовые бот не копит: сначала отвечает
 * на уже накопленный текст (flushBurst), потом на них.
 * Пока ИИ думает над ответом (holdBurst … freeBurst), новые сообщения не становятся отдельным ответом: бот
 * забирает их (absorbBurst) и думает над всем сразу. За декабрь так было 74 раза: клиент дописал, пока ИИ
 * думал, и получил два ответа подряд (решение владельца 30.12).
 * Сервер останавливается (pauseBursts) — новых ответов не начинаем: накопленное лежит в inbox.js и будет
 * обработано после запуска.
 */

let WAIT_MS = 4000;
let MAX_MS = 12000;
const pending = new Map();
// Чаты, где ИИ сейчас думает над ответом: ключ → сколько таких ходов
const thinking = new Map();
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
    p.due = true;
    // ИИ ещё думает над прошлым сообщением — это заберёт он сам (или ответим сразу после него)
    if (!thinking.has(key)) runPack(key);
  }, wait);
  p.timer.unref?.();
}

function runPack(key) {
  if (paused) return;
  const done = take(key);
  if (done) Promise.resolve().then(() => done.run(done.parts, false, done.ids)).catch((err) => console.error(`Burst ${key} failed:`, err.message));
}

/** ИИ взялся думать над ответом этому чату: новые сообщения копим, пока он не закончит */
export function holdBurst(key) {
  thinking.set(key, (thinking.get(key) || 0) + 1);
}

/** ИИ закончил: накопленное, которое он не забрал, — отдельным ответом, как обычно */
export function freeBurst(key) {
  const n = (thinking.get(key) || 0) - 1;
  if (n > 0) { thinking.set(key, n); return; }
  thinking.delete(key);
  if (pending.get(key)?.due) runPack(key);
}

/** Что клиент дописал, пока ИИ думал: { parts, ids } — отвечаем и на это одним ответом; null — ничего */
export function absorbBurst(key) {
  if (paused) return null;
  const p = take(key);
  return p ? { parts: p.parts, ids: p.ids } : null;
}

/** Думает ли сейчас ИИ над ответом этому чату */
export const isThinking = (key) => thinking.has(key);

/** Ответить на накопленное сейчас (перед кнопкой, фото, «старт»); null — копить было нечего */
export function flushBurst(key, direct = false) {
  const p = take(key);
  return p ? p.run(p.parts, direct, p.ids) : null;
}

/** Сколько чатов сейчас копят сообщения (для проверок) */
export const burstsPending = () => pending.size;
