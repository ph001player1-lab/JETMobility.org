// Daily Report строится сам из операций бухгалтера «＋»: строки с ref, правка и отмена
// операции, убранные строки, её ручные строки без дублей, старые отчёты, закрытый день.
// Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { addCashMove, cancelMove, updateMove } = await import('../src/cashMoves.js');
const fd = await import('../src/finDaily.js');

const DAY = '2026-12-07';
const NOW = Date.parse(`${DAY}T20:00:00+07:00`);
const acc = { email: 'acc@test', name: 'Accountant', role: 'finance' };
const manager = { email: 'm@test', name: 'Manager', role: 'manager' };
db.setSetting('fx_rates', JSON.stringify({ fetchedAt: new Date().toISOString(), rates: { THB: 1, USD: 33, EUR: 36 } }));
const addStaff = db.raw.prepare(`INSERT INTO access_staff (name, email, telegram_id, whatsapp, role_id, active, created_at, updated_at) VALUES (?, ?, '', '', ?, 1, ?, ?)`);
addStaff.run('Accountant', 'acc@test', 'finance', 'now', 'now');
addStaff.run('Manager', 'm@test', 'manager', 'now', 'now');
const scooter = saveVehicle({ plate: '1111', type: 'scooter', brand: 'Honda', model: 'Click', clientModel: 'Honda Click' }, 'boss@test');
const car = saveVehicle({ plate: '2222', type: 'car', brand: 'Toyota', model: 'Yaris', clientModel: 'Toyota Yaris' }, 'boss@test');

const insExp = db.raw.prepare(`INSERT INTO expenses (date, amount, currency, thb, category, plate, vehicle_id, method, vendor, note, by_email, by_name, created_at, op_id, staff_id)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`);
function expense({ day = DAY, amount, currency = 'THB', category, vehicle = null, method = 'cash', vendor = null, note = null, by = acc }) {
  const thb = currency === 'USD' ? amount * 33 : amount;
  return Number(insExp.run(day, amount, currency, thb, category, vehicle?.plate || null, vehicle?.id || null, method, vendor, note, by.email, by.name, new Date().toISOString()).lastInsertRowid);
}
const at = (hhmm, day = DAY) => new Date(Date.parse(`${day}T${hhmm}:00+07:00`)).toISOString();
const flat = (rep, col) => rep[col].flatMap((g) => g.lines.map((l) => [g.title, l.text, l.amount, l.currency, l.method, l.ref || null]));

// Её операции за день
const fuel = expense({ amount: 300, category: 'fuel', vehicle: scooter });
const salary = expense({ amount: 1500, category: 'salary', vendor: 'Staff One', note: 'advance' });
const personal = expense({ amount: 900, category: 'personal', vendor: 'Shop' });
const depositBack = expense({ amount: 2000, category: 'other', vehicle: car, note: 'Deposit back to client' });
const usd = expense({ amount: 10, currency: 'USD', category: 'repair', vehicle: car, method: 'transfer' });
const rent = addCashMove({ at: at('11:00'), dir: 'in', kind: 'income', category: 'rent', amount: 4000, currency: 'THB', method: 'cash', vehicleId: scooter.id, party: 'Client A' }, acc);
const extras = addCashMove({ at: at('12:00'), dir: 'in', kind: 'income', category: 'other', amount: 500, currency: 'THB', method: 'transfer', party: 'Client B', note: 'helmet' }, acc);
const refund = addCashMove({ at: at('13:00'), dir: 'out', kind: 'deposit_refund', category: 'deposit', amount: 3000, currency: 'THB', method: 'cash', vehicleId: car.id }, acc);
// Чужие: менеджер — в подсказки; прошлый день — не сюда
const other = addCashMove({ at: at('14:00'), dir: 'in', kind: 'income', category: 'extras', amount: 700, currency: 'THB', method: 'cash', vehicleId: car.id }, manager);
const otherExp = expense({ amount: 150, category: 'wash', vehicle: car, by: manager });
addCashMove({ at: at('11:00', '2026-12-06'), dir: 'in', kind: 'income', category: 'rent', amount: 999, currency: 'THB', method: 'cash' }, acc);

test('новый день: её операции встают сами, по колонкам, с ref', () => {
  const v = fd.dailyView(DAY, acc, NOW);
  assert.equal(v.saved, false);
  assert.equal(v.auto, true);
  assert.equal(v.autoLines, 8);
  assert.deepEqual(flat(v.report, 'income'), [
    ['Honda Click (1111)', 'Rent', 4000, 'THB', 'cash', `m${rent.id}`],
    ['Client B', 'Other · helmet', 500, 'THB', 'transfer', `m${extras.id}`]
  ]);
  assert.deepEqual(flat(v.report, 'returned'), [
    ['Toyota Yaris (2222)', 'Deposit', 2000, 'THB', 'cash', `x${depositBack}`],
    ['Toyota Yaris (2222)', 'Deposit', 3000, 'THB', 'cash', `m${refund.id}`]
  ], '«Другое» со словом Deposit и возврат залога — в Returned, одним блоком машины');
  assert.deepEqual(flat(v.report, 'expenses'), [
    ['Fuel', 'Honda Click (1111)', 300, 'THB', 'cash', `x${fuel}`],
    ['Salary', 'Staff One · advance', 1500, 'THB', 'cash', `x${salary}`],
    ['Alex personal', 'Shop', 900, 'THB', 'cash', `x${personal}`],
    ['Workshop', 'Toyota Yaris (2222)', 10, 'USD', 'transfer', `x${usd}`]
  ], 'статья — заголовок; зарплата — с сотрудником; личное — Alex personal; валюта — как платили');
  assert.equal(v.totals.income, 4000, 'перевод — не касса');
  assert.equal(v.totals.expenses, 300 + 1500 + 900);
  // Подсказки: её операций нет, чужие — есть, приход «доп.» тоже (раньше терялся)
  const ids = v.suggestions.map((s) => s.id);
  assert.ok(!ids.some((id) => [`pm${rent.id}`, `pm${extras.id}`, `px${fuel}`].includes(id)));
  const sug = v.suggestions.find((s) => s.id === `pm${other.id}`);
  assert.deepEqual([sug.col, sug.title, sug.lines[0].text, sug.lines[0].amount, sug.src], ['income', 'Toyota Yaris (2222)', 'Extras', 700, 'portal']);
  assert.ok(v.suggestions.some((s) => s.id === `px${otherExp}` && s.title === 'Carwash'));
});

test('сохранили — правка и отмена операции меняют строку; убранная не возвращается', () => {
  const v0 = fd.dailyView(DAY, acc, NOW);
  // Она убрала строку личного расхода (skip) и переименовала текст строки топлива
  const rep = structuredClone(v0.report);
  rep.expenses = rep.expenses.filter((g) => g.title !== 'Alex personal');
  rep.skip = [`x${personal}`];
  rep.expenses[0].lines[0].text = 'Click 1111 full tank';
  const saved = fd.saveDaily({ day: DAY, report: rep }, acc, NOW);
  assert.equal(saved.autoChanged, false);
  assert.ok(!flat(saved.report, 'expenses').some((l) => l[5] === `x${personal}`), 'убранная строка не вернулась');

  updateMove(rent.id, { amount: 4500 });
  cancelMove(refund.id, acc, 'test');
  db.raw.prepare('UPDATE expenses SET amount = 400, thb = 400 WHERE id = ?').run(fuel);
  const v = fd.dailyView(DAY, acc, NOW);
  assert.equal(v.autoChanged, true, 'операции поменялись — отчёт надо сохранить');
  assert.deepEqual(flat(v.report, 'income')[0], ['Honda Click (1111)', 'Rent', 4500, 'THB', 'cash', `m${rent.id}`]);
  assert.deepEqual(flat(v.report, 'returned'), [['Toyota Yaris (2222)', 'Deposit', 2000, 'THB', 'cash', `x${depositBack}`]], 'отменённая — ушла');
  assert.deepEqual(flat(v.report, 'expenses')[0], ['Fuel', 'Click 1111 full tank', 400, 'THB', 'cash', `x${fuel}`], 'её текст остаётся, сумма — из операции');
  // Статью поменяли — строка переезжает в другой блок
  db.raw.prepare("UPDATE expenses SET category = 'delivery' WHERE id = ?").run(fuel);
  const moved = fd.dailyView(DAY, acc, NOW);
  assert.ok(!moved.report.expenses.some((g) => g.title === 'Fuel'), 'пустой блок «Fuel» убран');
  assert.deepEqual(flat(moved.report, 'expenses').find((l) => l[5] === `x${fuel}`).slice(0, 3), ['Taxi', 'Honda Click (1111)', 400]);
  // Сохранить — сервер подставляет то, что сейчас в портале, даже если экран старый
  const after = fd.saveDaily({ day: DAY, report: rep }, acc, NOW);
  assert.equal(after.autoChanged, false);
  assert.equal(flat(after.report, 'income')[0][2], 4500);
  assert.ok(!flat(after.report, 'returned').some((l) => l[5] === `m${refund.id}`));
});

test('пустой сохранённый отчёт — как новый день: Vault — вчерашний Total, операции на месте', () => {
  const day = '2026-12-08';
  const now = Date.parse(`${day}T20:00:00+07:00`);
  fd.saveDaily({ day, report: { vault: 0, income: [], returned: [], expenses: [], safe: {}, account: null } }, acc, now);
  const m = addCashMove({ at: at('10:00', day), dir: 'in', kind: 'income', category: 'deposit', amount: 5000, currency: 'THB', method: 'cash', vehicleId: car.id }, acc);
  const v = fd.dailyView(day, acc, now);
  const prev = fd.dailyView(DAY, acc, now).totals.total;
  assert.equal(v.report.vault, prev);
  assert.equal(v.autoChanged, true);
  assert.deepEqual(flat(v.report, 'income'), [['Toyota Yaris (2222)', 'Deposit', 5000, 'THB', 'cash', `m${m.id}`]]);
});

test('старый отчёт (до авто): кнопка «Подтянуть» — её ручные строки не задваиваются', () => {
  const day = '2026-12-05';
  const now = Date.parse(`${day}T20:00:00+07:00`);
  const fuel5 = expense({ day, amount: 250, category: 'fuel', vehicle: car });
  const wash5 = expense({ day, amount: 100, category: 'wash', vehicle: scooter });
  db.raw.prepare(`INSERT INTO fin_daily (day, data, by_email, by_name, at, created_at, imported) VALUES (?, ?, 'acc@test', 'Accountant', ?, ?, 1)`)
    .run(day, JSON.stringify({ vault: 1000, income: [], returned: [], expenses: [{ title: 'Fuel', lines: [{ text: 'Yaris', amount: 250 }] }], safe: {} }), 'x', 'x');
  const v = fd.dailyView(day, acc, now);
  assert.equal(v.auto, false);
  assert.equal(v.autoPending, 1, 'топливо уже есть её строкой — новых одна');
  assert.equal(v.report.expenses.length, 1, 'без кнопки отчёт не меняется');
  const p = fd.dailyView(day, acc, now, { pull: true });
  assert.equal(p.auto, true);
  assert.deepEqual(flat(p.report, 'expenses'), [
    ['Fuel', 'Yaris', 250, 'THB', 'cash', `x${fuel5}`],
    ['Carwash', 'Honda Click (1111)', 100, 'THB', 'cash', `x${wash5}`]
  ]);
});

test('закрытый день не меняется сам; дата прихода в прошлом — в тот день', () => {
  const day = '2026-12-04';
  const now = Date.parse(`${DAY}T20:00:00+07:00`);
  fd.saveDaily({ day, report: { vault: 0, income: [], returned: [], expenses: [{ title: 'IT', lines: [{ text: 'hosting', amount: 50 }] }], safe: {}, auto: true } }, acc, now);
  db.raw.prepare("INSERT INTO fin_close (key, data, by_email, by_name, at) VALUES (?, '{}', 'boss@test', 'Boss', ?)").run(day, new Date().toISOString());
  addCashMove({ at: at('09:00', day), dir: 'in', kind: 'income', category: 'rent', amount: 1200, currency: 'THB', method: 'cash' }, acc);
  const v = fd.dailyView(day, acc, now);
  assert.equal(v.auto, false);
  assert.equal(v.autoChanged, false);
  assert.equal(v.report.income.length, 0, 'день закрыт — операции не подставляются');
  db.raw.prepare('DELETE FROM fin_close WHERE key = ?').run(day);
  const open = fd.dailyView(day, acc, now);
  assert.deepEqual(flat(open.report, 'income').map((l) => [l[0], l[2]]), [['Other', 1200]], 'приход за прошлый день — в отчёте того дня');
});

test('модель: ref, auto, skip — только допустимые', () => {
  const r = fd.cleanReport({ income: [{ title: 'A', lines: [{ text: 'x', amount: 1, ref: 'm12' }, { text: 'y', amount: 2, ref: 'zz' }] }], auto: true, skip: ['x5', 'x5', 'bad', 7] });
  assert.equal(r.income[0].lines[0].ref, 'm12');
  assert.equal(r.income[0].lines[1].ref, undefined);
  assert.equal(r.auto, true);
  assert.deepEqual(r.skip, ['x5']);
  assert.equal(fd.cleanReport({ auto: 'yes' }).auto, undefined);
});
