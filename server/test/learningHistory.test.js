// 🧠 «Настройки → Обучение» (решение владельца 26.12): что поменяли и что это дало. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const journal = await import('../src/journal/journal.js');
const lib = await import('../src/reportLibrary.js');
const { CHANGES, PAST_RUNS, PAST_TOTAL } = await import('../src/changes.js');
const { noteRun, changesFeed, learningHistory, actionsVerdict, TOPICS } = await import('../src/learningHistory.js');

const DAY = 86400000;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const rows = () => db.raw.prepare('SELECT * FROM learning_runs ORDER BY id').all();
const byKey = (k) => changesFeed().find((c) => c.key === k);

let seq = 0;
function report(text, ago = 5 * DAY) {
  seq += 1;
  const id = `H${seq}`;
  journal.storeMessage({ id, source: 'live', ts: iso(now - ago + seq * 1000), author: '66800000044', authorName: 'Test Writer', text, mediaCount: 0 });
  run("INSERT INTO analyst_obs_checks (message_id, ts, at, verdict) VALUES (?, ?, ?, 'ok')", id, iso(now - ago), iso(now - ago + 1000));
  return id;
}

test('прошлое восстановлено миграцией: с 14 ноября, у каждой версии — было и стало', () => {
  const list = rows();
  assert.equal(list.length, PAST_RUNS.length);
  assert.deepEqual([list[0].bad, list[0].was, list[0].total], [59, null, PAST_TOTAL]);
  assert.deepEqual([list[1].was, list[1].now, list[1].compared], [59, 52, PAST_TOTAL]);
  assert.deepEqual([byKey('dates-sense').was, byKey('dates-sense').now, byKey('dates-sense').verdict], [48, 39, 'helped']);
  assert.equal(byKey('courier-note').verdict, 'look', 'стало больше, но причину разбираем');
});

test('журнал изменений: ключи не повторяются, у каждой строки есть на что смотреть, версии известны', () => {
  assert.equal(new Set(CHANGES.map((c) => c.key)).size, CHANGES.length);
  const versions = new Set(PAST_RUNS.map((r) => r.version));
  for (const c of CHANGES) {
    assert.ok(['library', 'uncertainty', 'actions', 'inbox', 'bot'].includes(c.metric), c.key);
    assert.ok(['code', 'analyst'].includes(c.kind), c.key);
    if (c.version) assert.ok(versions.has(c.version) && c.at, c.key);
    if (c.metric === 'actions') assert.ok(c.rules.length, c.key);
    for (const t of Object.keys(c.topics || {})) assert.ok(TOPICS.includes(t), `${c.key}: ${t}`);
  }
});

test('новая версия: сравнение на одних и тех же отчётах, строка журнала без версии получает эту', () => {
  assert.equal(byKey('inbox'), undefined, 'пока версия не прошла по отчётам, строки нет');
  const ids = ['1111', '2222', '3333', '4444'].map((p) => report(`Booking\nTest Bike #${p}\nFrom: 10.01.27\nTo: 15.01.27\nRent: 3,000 thb`));
  const all = lib.trustedRows();
  const good = lib.runLibrary(all);
  assert.deepEqual([good.total, good.good, good.topics, good.typo], [4, 4, {}, 0]);
  // Прошлая версия не читала две брони; одну из них с тех пор исправили — её не сравниваем
  const prev = { version: 'old', at: iso(now - DAY), total: 4, good: 2, bad: { [ids[0]]: ['dTo'], [ids[1]]: ['rent'] } };
  run('UPDATE wa_messages SET edited_at = ? WHERE id = ?', iso(now), ids[1]);
  assert.deepEqual(lib.pairOf(prev, good, lib.trustedRows()), { was: 1, now: 0, compared: 3 });
  const n = rows().length;
  noteRun('new1', good, { was: 1, now: 0, compared: 3 }, iso(now));
  assert.equal(rows().length, n + 1);
  assert.equal(byKey('inbox').version, 'new1');
  // Та же версия через час: строка одна, цифры свежие, «было → стало» прежнее
  noteRun('new1', { ...good, total: 5, good: 4, topics: { dates: 1 } }, { was: 0, now: 1, compared: 5 }, iso(now + 3600000));
  const last = rows().at(-1);
  assert.deepEqual([rows().length, last.total, last.bad, last.was, last.now], [n + 1, 5, 1, 1, 0]);
  // В журнале о версии нет строки про чтение отчётов — она в ленте сама (строки без версии уже получили new1)
  noteRun('new1b', good, { was: 1, now: 0, compared: 3 }, iso(now + 5400000));
  const auto = changesFeed().find((c) => c.version === 'new1b' && c.kind === 'version');
  assert.deepEqual([auto.was, auto.now, auto.compared, auto.verdict], [1, 0, 3, 'helped']);
  // Без разницы — в ленте пусто
  noteRun('new2', good, { was: 0, now: 0, compared: 5 }, iso(now + 7200000));
  assert.equal(changesFeed().some((c) => c.version === 'new2' && c.kind === 'version'), false);
});

test('библиотека: ошибки по темам, опечатка автора в номере — отдельно', () => {
  const id = report('Booking\nTest Bike #5555\nFrom: 10.02.27\nTo: 15.02.27\nRent: 3,000 thb');
  const data = JSON.parse(db.raw.prepare('SELECT data FROM wa_messages WHERE id = ?').get(id).data);
  data.plates[0].plate = '5556';
  run('UPDATE wa_messages SET data = ?, edited_by = ?, edited_at = ? WHERE id = ?', JSON.stringify(data), 'boss@test.dev', iso(now), id);
  const r = lib.runLibrary();
  assert.deepEqual([r.bad[id].includes('main'), r.topics.plate, r.typo], [true, 1, 1]);
});

test('неуверенность: накануне и в день изменения; вечерняя выкатка — следующий день', () => {
  const add = (day, thb) => run('INSERT OR REPLACE INTO data_uncertainty (day, at, thb) VALUES (?, ?, ?)', day, `${day}T12:00:00.000Z`, thb);
  assert.equal(byKey('refund-return').verdict, 'soon', 'цифр ещё нет');
  for (const [d, v] of [['2026-12-15', 500], ['2026-12-16', 400], ['2026-12-22', 300], ['2026-12-23', 350], ['2026-12-24', 100]]) add(d, v);
  assert.deepEqual([byKey('refund-return').was, byKey('refund-return').now, byKey('refund-return').verdict], [500, 400, 'less']);
  // 22.12 в 21:01 по Пхукету: смотрим 23-е
  assert.deepEqual([byKey('asks-group').was, byKey('asks-group').now, byKey('asks-group').verdict, byKey('asks-group').point.day], [300, 350, 'more', '2026-12-23']);
});

test('решения Аналитика: отменили много — стало хуже', () => {
  assert.deepEqual([[0, 0], [9, 6], [57, 1], [2, 0], [8, 1]].map(([a, b]) => actionsVerdict(a, b)), ['idle', 'worse', 'helped', 'soon', 'look']);
  const at = '2026-12-25T09:00:00.000Z';
  const add = (k, state) => run("INSERT INTO analyst_actions (key, at, rule, kind, confidence, state) VALUES (?, ?, 'booking_unissued', 'status', 95, ?)", k, at, state);
  ['a', 'b', 'c', 'd'].forEach((k) => add(`u:${k}`, 'applied'));
  ['e', 'f'].forEach((k) => add(`u:${k}`, 'undone'));
  const c = byKey('unissued');
  assert.deepEqual([c.done, c.undone, c.verdict], [4, 2, 'worse']);
});

test('перезапуски: сколько сообщений доделали; словарь попадает в ленту сам', () => {
  assert.equal(byKey('inbox').verdict, 'idle');
  db.setSetting('inbox.saved', JSON.stringify({ again: 3, people: 1 }));
  assert.deepEqual([byKey('inbox').done, byKey('inbox').verdict], [4, 'helped']);
  const add = (key, state, off) => run("INSERT INTO learned_rules (key, kind, scope, field, pattern, ok, state, off_by, created_at, changed_at) VALUES (?, 'label', 'any', 'km', ?, 3, ?, ?, ?, ?)", key, key, state, off, iso(now), iso(now));
  add('k1', 'on', null); add('k2', 'on', null); add('k3', 'learning', null); add('k4', 'off', 'Test Boss');
  const dict = changesFeed().filter((c) => c.metric === 'dictionary').map((c) => [c.on, c.n, c.verdict, c.by]);
  assert.deepEqual(dict.sort(), [[false, 1, 'off', 'Test Boss'], [true, 2, 'idle', null]].sort());
});

test('для портала: темы, дни, версии; лента — сначала новые', () => {
  const h = learningHistory(Date.parse('2026-12-26T05:00:00Z'));
  assert.equal(h.uncertainty.length, 5);
  assert.deepEqual(h.topics.list.map((t) => t.key), TOPICS);
  assert.deepEqual([h.topics.list[0].was, h.topics.first.total], [24, PAST_TOTAL]);
  assert.ok(h.topics.list[0].hints.includes('разные записи дней и месяцев'));
  const at = h.changes.map((c) => c.at);
  assert.deepEqual(at, [...at].sort().reverse());
});

test('каждая строка журнала переведена на английский и тайский', () => {
  for (const l of ['en', 'th']) {
    const box = { window: {} };
    vm.runInNewContext(fs.readFileSync(new URL(`../../web/staff/tr.${l}.js`, import.meta.url), 'utf8'), box);
    const dict = box.window.STAFF_TR[l];
    for (const c of CHANGES) for (const s of [c.title, c.note, ...Object.values(c.topics || {})].filter(Boolean)) assert.ok(dict[s], `${l}: ${s}`);
  }
});
