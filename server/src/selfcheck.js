/**
 * ============================================================================
 * 🔒 Самопроверка новой версии ДО запуска (решение владельца 25.12)
 * ============================================================================
 * update.sh собирает новую версию и запускает этот файл в отдельном контейнере, пока старая версия ещё работает.
 * Проверяем на КОПИИ базы (VACUUM INTO во временную папку), без ключей и без отправки сообщений:
 *  1. все файлы загружаются, миграции проходят;
 *  2. парк, «Обзор», баланс и сверка считаются без ошибок, машины не пропали;
 *  3. проверенные отчёты группы читаются не хуже, чем их читала работающая версия (reportLibrary.js);
 *  4. статусы машин (по порталу и группе, без Автопроката) не поменялись разом у большой части парка.
 * Коды выхода: 0 — можно, 10 — нельзя (update.sh оставит старую версию), 11 — можно, но есть на что посмотреть,
 * 12 — проверить не удалось (нет места и т. п.): это не повод останавливать выкатку. Единицу не берём: так
 * отвечает и сам Docker, когда контейнер не запустился.
 * Запуск вручную: node src/selfcheck.js
 * ============================================================================
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SRC = path.dirname(fileURLToPath(import.meta.url));
const LIMIT_MS = 4 * 60000;
// Копии достаётся только это: ни токенов, ни адресов — отправить наружу она ничего не может
const ENV = ['PATH', 'HOME', 'TZ', 'LANG', 'NODE_ENV', 'SITE_DIR', 'APP_VERSION', 'APP_VERSION_DATE'];
export const OK = 0;
export const BLOCK = 10;
export const WARN = 11;
export const UNKNOWN = 12;

/** Сколько отчётов можно «разучиться» читать: единицы бывают из-за уточнённых правил, десятки — поломка */
export const lostLevel = (lost, total) => (lost > Math.max(5, total * 0.02) ? BLOCK : lost ? WARN : OK);
/** Сколько машин могло сменить статус за час без нового кода — единицы; почти половина парка — поломка */
export const statesLevel = (changed, total) => (changed > Math.max(10, total * 0.4) ? BLOCK : changed > Math.max(5, total * 0.15) ? WARN : OK);

/* ------------------------------------------------------------ Внутри копии */

/** Файлы, из которых состоит сервер: всё, до чего доходит index.js. Отдельные команды (src/tools) сюда не попадают */
export function serverFiles(entry = path.join(SRC, 'index.js')) {
  const seen = new Set([entry]);
  for (const file of seen) {
    const text = fs.readFileSync(file, 'utf8');
    for (const [, a, b] of text.matchAll(/^(?:import|export)\b[^;'"]*?(?:from )?'(\.[^']+\.js)'|\bimport\('(\.[^']+\.js)'\)/gm)) seen.add(path.resolve(path.dirname(file), a || b));
  }
  seen.delete(entry);
  return [...seen];
}

/** index.js сам не загружаем (он запустит сервер): сверяем, что всё, что он берёт из модулей, там есть */
async function indexImports(problems) {
  const text = fs.readFileSync(path.join(SRC, 'index.js'), 'utf8');
  for (const [, names, file] of text.matchAll(/^import \{([^}]+)\} from '(\.[^']+)';/gm)) {
    const ns = await import(pathToFileURL(path.join(SRC, file)));
    for (const n of names.split(',').map((x) => x.trim().split(/\s+as\s+/)[0]).filter(Boolean)) if (!(n in ns)) problems.push(`index.js: в ${file} нет ${n}`);
  }
}

async function inside() {
  const bad = [];
  const warn = [];
  const info = [];
  const step = async (name, fn) => {
    try { return await fn(); } catch (err) { bad.push(`${name}: ${err.message}`); return null; }
  };
  await step('Загрузка файлов', async () => {
    // Аналитик первым: его части ссылаются друг на друга, как и при обычном запуске
    await import('./analyst.js');
    for (const f of serverFiles()) await import(pathToFileURL(f));
    await indexImports(bad);
  });
  if (bad.length) return { bad, warn, info };

  const db = await import('./db.js');
  const now = Date.now();
  const active = await step('Парк', async () => {
    const [{ listVehicles }, { isSold }] = await Promise.all([import('./fleetStore.js'), import('./sold.js')]);
    return listVehicles().filter((v) => !isSold(v.plate)).length;
  });
  const { loadDictionary } = await import('./dictionary.js');
  await step('Словарь', () => loadDictionary());
  const snap = await step('Статусы машин', async () => (await import('./fleet.js')).portalOnlySnapshot());
  if (snap && snap.cars.length < active * 0.9) bad.push(`Статусы машин: в парке ${active}, посчитано ${snap.cars.length}`);
  if (snap) {
    const { statesChanged } = await import('./learning.js');
    const was = await step('Прошлые статусы', () => statesChanged(snap));
    if (was) {
      const level = statesLevel(was.changed.length, was.total);
      if (level) (level === BLOCK ? bad : warn).push(`Статус сменился сразу у ${was.changed.length} машин из ${was.total}: ${was.changed.slice(0, 8).join(', ')}`);
      else info.push(`статусы машин: ${was.total}, сменилось ${was.changed.length}`);
    } else info.push(`статусы машин: ${snap.cars.length} (сравнить можно со следующей выкатки)`);
  }
  // Файлы портала и сайта в контейнере лежат отдельно: код для договора и табло должен рисоваться и здесь
  await step('QR-код', async () => { if (!(await import('./docs/qr.js')).qrSvg('https://example.com').includes('<svg')) throw new Error('не рисуется'); });
  await step('«Обзор»', async () => (await import('./dashboard.js')).collectProblems(now, 'ru'));
  await step('Баланс', async () => (await import('./balance.js')).computeBalance((await import('./util.js')).bangkokDay(now), now));
  await step('Сверка с бухгалтером', async () => {
    const { bangkokDay, addDaysIso } = await import('./util.js');
    const to = bangkokDay(now);
    return (await import('./finbot.js')).reconcile({ from: addDaysIso(to, -7), to }, now);
  });
  await step('Ночная проверка', async () => (await import('./sanityCheck.js')).findOddities(now));
  await step('Отчёты группы', async () => {
    const lib = await import('./reportLibrary.js');
    const rows = lib.trustedRows();
    const run = lib.runLibrary(rows);
    const prev = lib.lastRun();
    const lost = lib.regressions(prev, run, rows);
    const level = lostLevel(lost.length, run.total);
    const list = lost.slice(0, 5).map((x) => `${x.ts.slice(0, 10)} — ${x.fields.join(', ')}`).join('; ');
    if (level) (level === BLOCK ? bad : warn).push(`Новая версия хуже читает ${lost.length} проверенных отчётов из ${run.total}: ${list}`);
    info.push(`отчёты группы: ${run.good} из ${run.total} верно${prev ? '' : ' (сравнить пока не с чем)'}`);
  });
  info.push(`база: схема ${db.raw.prepare('PRAGMA user_version').get().user_version}`);
  return { bad, warn, info };
}

/* ------------------------------------------------------------ Снаружи */

/** Копия базы и проверка в отдельном процессе: { code, lines } */
export async function selfCheck({ dataDir = process.env.DATA_DIR || '/data', timeoutMs = LIMIT_MS } = {}) {
  const live = path.join(dataDir, 'kokon.db');
  if (!fs.existsSync(live)) return { code: OK, lines: ['Базы ещё нет — первая установка, сверять не с чем'] };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kokon-check-'));
  try {
    const src = new DatabaseSync(live, { readOnly: true });
    try { src.prepare('VACUUM INTO ?').run(path.join(tmp, 'kokon.db')); } finally { src.close(); }
    const env = Object.fromEntries(ENV.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
    const r = await new Promise((resolve) => {
      const child = fork(fileURLToPath(import.meta.url), ['--inside'], { env: { ...env, DATA_DIR: tmp, UPLOADS_DIR: path.join(tmp, 'uploads') }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      let out = null;
      let err = '';
      child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
      child.on('message', (m) => { out = m; });
      const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve(out || { bad: [`Новая версия не запустилась (код ${code}): ${err.trim().split('\n').filter(Boolean).slice(-3).join(' · ') || 'нет ответа'}`], warn: [], info: [] });
      });
    });
    const lines = [...r.bad.map((x) => `✖ ${x}`), ...r.warn.map((x) => `⚠ ${x}`), ...r.info.map((x) => `✓ ${x}`)];
    return { code: r.bad.length ? BLOCK : r.warn.length ? WARN : OK, lines };
  } catch (err) {
    return { code: UNKNOWN, lines: [`Проверить не удалось: ${err.message}`] };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--inside')) {
    const r = await inside().catch((err) => ({ bad: [err.message], warn: [], info: [] }));
    process.send(r, () => process.exit(0));
  } else {
    const r = await selfCheck();
    for (const l of r.lines) console.log(l);
    // Итог читает работающий портал («Настройки → 🧠 Обучение → Проверка версии»)
    try {
      const file = path.join(process.env.DATA_DIR || '/data', 'selfcheck.json');
      fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), version: process.env.APP_VERSION || 'dev', ...r }));
    } catch (err) { console.error(`selfcheck.json: ${err.message}`); }
    process.exit(r.code);
  }
}
