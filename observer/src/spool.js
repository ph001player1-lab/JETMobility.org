/**
 * ============================================================================
 * 📮 Очередь на диске: сообщения ждут сервер, сколько бы он ни лежал (решение владельца 27.12)
 * ============================================================================
 * Раньше сообщение для сервера жило только в памяти, а попытки шли около 3 минут: лежал сервер дольше — отчёт группы
 * или сообщение клиента пропадало. Теперь каждое сообщение сначала ложится файлом на диск и уходит с диска только
 * тогда, когда сервер его принял:
 *  - строго по порядку, как пришли; фото — следом за своим сообщением;
 *  - сервер не отвечает — ждём, пока не ответит (до 7 дней);
 *  - сервер отвечает, но на одно сообщение даёт ошибку 12 раз подряд, — откладываем только его (попытка раз в 10 минут),
 *    остальные идут дальше;
 *  - этот процесс перезапустили — очередь поднимается с диска.
 * Диск не бесконечный: больше 1 ГБ в очереди — новые фото не ждут, а тексты ждут всё равно.
 *
 * Файл одинаковый в observer/src и wabot/src (два отдельных контейнера): правите один — правьте и второй,
 * одинаковость проверяет server/test/spool.test.js.
 * ============================================================================
 */
import fs from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 1024 * 1024 * 1024;
const MAX_AGE_MS = 7 * 86400000;
const BAD_TRIES = 12;
const PARK_MS = 10 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * send(pathname, body, type) → { ok, answer } — принято; { drop, error } — не примет никогда (неверное сообщение;
 * missing — сервер не знает, к чему это);
 * { down, error } — сервер не отвечает; { error } — отвечает ошибкой.
 * done(item, answer) — после приёма: item.meta — то, что положили вместе с сообщением.
 */
export function createSpool({ dir, send, done = () => {}, log = () => {}, maxBytes = MAX_BYTES, maxAgeMs = MAX_AGE_MS, parkMs = PARK_MS, pause = (n) => Math.min(30000, 2000 * n) }) {
  const items = [];
  let seq = 0;
  let bytes = 0;
  let running = false;
  let wake = null;

  const file = (item, ext) => path.join(dir, `${item.name}.${ext}`);
  const remove = (name) => { try { fs.rmSync(path.join(dir, name), { force: true }); } catch { /* уберём при следующем запуске */ } };

  /** Что осталось с прошлого раза — в том же порядке */
  function load() {
    let names = [];
    try {
      fs.mkdirSync(dir, { recursive: true });
      names = fs.readdirSync(dir).sort();
    } catch (err) { log(`queue folder is not available: ${err.message}`); return; }
    const known = new Set();
    for (const n of names.filter((x) => /^\d+\.json$/.test(x))) {
      const name = n.slice(0, -5);
      try {
        const head = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
        const size = head.bin ? fs.statSync(path.join(dir, `${name}.bin`)).size : 0;
        items.push({ name, pathname: head.pathname, type: head.type, at: head.at, meta: head.meta, bin: head.bin, size, tries: 0, after: 0 });
        bytes += size;
        known.add(name);
      } catch (err) { log(`queue: broken file ${n} skipped (${err.message})`); }
      seq = Math.max(seq, Number(name));
    }
    // Недописанное и файлы без сообщения
    for (const n of names) if (!known.has(n.split('.')[0])) remove(n);
    if (items.length) log(`queue: ${items.length} message(s) from the last run are waiting for the server`);
  }

  /** Положить в очередь: body — объект (JSON) или Buffer (файл) */
  function add(pathname, body, { type = 'application/json', meta = null } = {}) {
    const bin = Buffer.isBuffer(body);
    if (bin && bytes + body.length > maxBytes) {
      log(`queue is full (${Math.round(bytes / 1048576)} MB) — a file for ${pathname.split('?')[0]} is not kept`);
      return false;
    }
    seq++;
    const item = { name: String(seq).padStart(12, '0'), pathname, type, at: Date.now(), meta, bin, size: bin ? body.length : 0, tries: 0, after: 0 };
    try {
      if (bin) fs.writeFileSync(file(item, 'bin'), body, { flush: true });
      fs.writeFileSync(file(item, 'tmp'), JSON.stringify({ pathname, type, at: item.at, meta, bin, ...(bin ? {} : { body }) }), { flush: true });
      fs.renameSync(file(item, 'tmp'), file(item, 'json'));
    } catch (err) {
      // Диск не принял (нет места) — хотя бы в памяти, как раньше
      log(`queue: not written to disk (${err.message}) — kept in memory`);
      item.body = body;
    }
    items.push(item);
    bytes += item.size;
    run();
    wake?.();
    return true;
  }

  const bodyOf = (item) => (item.body !== undefined ? item.body
    : item.bin ? fs.readFileSync(file(item, 'bin')) : JSON.parse(fs.readFileSync(file(item, 'json'), 'utf8')).body);

  function drop(item) {
    const i = items.indexOf(item);
    if (i >= 0) items.splice(i, 1);
    bytes -= item.size;
    remove(`${item.name}.json`);
    remove(`${item.name}.bin`);
  }

  const wait = (ms) => Promise.race([sleep(ms), new Promise((r) => { wake = r; })]).finally(() => { wake = null; });

  async function run() {
    if (running) return;
    running = true;
    let down = 0;
    try {
      while (items.length) {
        const now = Date.now();
        const item = items.find((x) => x.after <= now);
        if (!item) { await wait(Math.max(50, Math.min(...items.map((x) => x.after)) - now)); continue; }
        if (now - item.at > maxAgeMs) {
          log(`queue: a message for ${item.pathname.split('?')[0]} waited too long — dropped`);
          drop(item);
          continue;
        }
        let r;
        try {
          r = await send(item.pathname, bodyOf(item), item.type);
        } catch (err) {
          // Файл очереди не прочитался — второй раз не прочитается тоже
          r = { drop: true, error: err.message };
        }
        // Фото пришло к серверу раньше отложенного сообщения («такого сообщения нет») — подождёт вместе с ним
        if (r.missing && items.some((x) => x !== item && x.after > now)) { item.after = Date.now() + parkMs; continue; }
        if (r.ok || r.drop) {
          if (r.drop) log(`queue: ${item.pathname.split('?')[0]} not accepted: ${r.error}`);
          if (down) log(`queue: the server is back, ${items.length} message(s) to hand over`);
          down = 0;
          drop(item);
          if (r.ok) try { await done(item, r.answer); } catch (err) { log('queue: after delivery failed:', err.message); }
          continue;
        }
        if (r.down) {
          down++;
          if (down === 5 || down % 100 === 0) log(`queue: the server does not answer (${r.error}) — ${items.length} message(s) waiting on disk`);
          await sleep(pause(down));
          continue;
        }
        item.tries++;
        if (item.tries >= BAD_TRIES) {
          if (item.tries === BAD_TRIES) log(`queue: ${item.pathname.split('?')[0]} fails (${r.error}) — set aside, trying every 10 minutes`);
          item.after = Date.now() + parkMs;
        } else await sleep(pause(item.tries));
      }
    } finally {
      running = false;
    }
  }

  load();
  return { add, start: run, size: () => items.length, bytes: () => bytes };
}

/**
 * Запрос к серверу для очереди: отличает «сервера нет» от «сервер ответил ошибкой».
 * 403 (не тот секрет) — беда настройки, а не сообщения: ждём, как будто сервера нет
 */
export const postTo = (base, secret, timeoutMs) => async (pathname, body, type) => {
  try {
    const response = await fetch(`${base}${pathname}`, {
      method: 'POST',
      headers: { 'Content-Type': type, 'X-Internal-Secret': secret },
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (response.ok) return { ok: true, answer: await response.json().catch(() => ({})) };
    const error = `HTTP ${response.status}`;
    if (response.status === 403) return { down: true, error };
    return response.status < 500 && response.status !== 408 && response.status !== 429 ? { drop: true, missing: response.status === 404, error } : { error };
  } catch (err) {
    // Сервер есть, но думает дольше срока — это ошибка на этом сообщении, а не «сервера нет»
    if (err.name === 'TimeoutError') return { error: 'timeout' };
    return { down: true, error: err.cause?.code || err.message };
  }
};
