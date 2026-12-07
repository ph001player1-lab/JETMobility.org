// Финансы: расходы и сдача кассы из сообщений группы — по датам, без повторов, без отклонённых
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/documents.js');
const db = await import('../src/db.js');
const { cashNotesBetween, profitByDay } = await import('../src/finance.js');

const add = (id, ts, author, text, status = 'new') => db.raw.prepare(
  "INSERT INTO wa_messages (id, source, ts, author, author_name, text, kind, status) VALUES (?, 'test', ?, ?, ?, ?, 'note', ?)"
).run(id, ts, author, author, text, status);
add('n1', '2026-11-10T03:00:00.000Z', 'Anna', 'Expense: 500 THB fuel cash');
add('n2', '2026-11-10T05:00:00.000Z', 'Anna', 'Expense: 500 THB fuel cash');       // повтор через 2 ч — считаем один раз
add('n3', '2026-11-11T16:30:00.000Z', 'Bee', 'Expense: 300฿ car wash');         // 23:30 по Пхукету 11-го
add('n4', '2026-11-11T18:00:00.000Z', 'Bee', 'Expense: 300฿ car wash');         // 01:00 12-го — повтор, остаётся последний
add('n5', '2026-11-12T08:00:00.000Z', 'Chai', 'Cash handover: 2000 THB');
add('n6', '2026-11-12T09:00:00.000Z', 'Chai', 'Expense: 999 THB office', 'ignored');
add('n7', '2026-11-12T10:00:00.000Z', 'Chai', 'Expense: 700 THB fuel [portal #op5]');
add('n8', '2026-11-12T11:00:00.000Z', 'Chai', 'привет, как дела');
add('n9', '2026-11-20T08:00:00.000Z', 'Anna', 'Expense: 800 THB staff overtime Nok');
add('n10', '2026-11-20T09:00:00.000Z', 'Anna', 'Expense: 9000 THB salary Nok');
const dayStart = (d) => Date.parse(`${d}T00:00:00+07:00`);
const DAY = 86400000;

test('cashNotesBetween: по дням, повтор считается один раз (последний), отклонённые и из портала — нет', () => {
  const d10 = cashNotesBetween(dayStart('2026-11-10'), dayStart('2026-11-10') + DAY);
  assert.deepEqual(d10.map((n) => [n.id, n.type, n.thb]), [['n2', 'expense', 500]]);
  assert.deepEqual(cashNotesBetween(dayStart('2026-11-11'), dayStart('2026-11-11') + DAY), [], 'повтор перенёс расход на 12-е');
  const d12 = cashNotesBetween(dayStart('2026-11-12'), dayStart('2026-11-12') + DAY);
  assert.deepEqual(d12.map((n) => [n.id, n.type, n.thb]), [['n4', 'expense', 300], ['n5', 'handover', 2000]]);
  assert.equal(d12[0].category, 'Мойка');
});

test('profitByDay: расходы из группы по дням', () => {
  const days = profitByDay({ from: '2026-11-10', to: '2026-11-12' });
  assert.deepEqual(days.map((d) => [d.day, d.expenses]), [['2026-11-10', 500], ['2026-11-11', 0], ['2026-11-12', 300]]);
});

test('статья «Переработки сотрудников» отдельно от зарплаты', () => {
  const d = cashNotesBetween(dayStart('2026-11-20'), dayStart('2026-11-20') + DAY);
  assert.deepEqual(d.map((n) => [n.id, n.category]), [['n9', 'Переработки сотрудников'], ['n10', 'Зарплата']]);
});
