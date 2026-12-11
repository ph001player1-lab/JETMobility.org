// Скидки «Вне прайса»: любая цена (и 0 ฿), договор не ждёт одобрения, владелец и админ видят список
// и решают «Ок» или «Взять доплату»; доплата закрывается «Приходом» (данные выдуманные)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const docs = await import('../src/documents.js');
const { saveDocument } = docs;
const db = await import('../src/db.js');
const disc = await import('../src/discounts.js');
const { activeDiscount, reviewDiscount, settleCharges, discountProblems, discountStats, computeDiscount, OWN } = disc;

const at = new Date().toISOString();
db.raw.prepare(`INSERT INTO access_staff (name, email, telegram_id, whatsapp, role_id, active, created_at, updated_at) VALUES (?, ?, '', '', ?, 1, ?, ?)`)
  .run('Test Manager', 'manager@test.local', 'manager', at, at);
const manager = { id: 1, email: 'manager@test.local', name: 'Test Manager', role: 'manager' };
const owner = { id: 2, email: 'owner@test.local', name: 'Test Owner', role: 'owner' };
const renter = { name: 'Test Client', phone: '+10000000000' };
const contract = (data) => ({ kind: 'contract', lang: 'en', data: { model: 'Test Bike', plate: '0000', from: '2026-12-10T12:00', to: '2026-12-12T12:00', renter, ...data } });
const dataOf = (id) => JSON.parse(db.raw.prepare('SELECT data FROM documents WHERE id = ?').get(id).data);
const task = (id) => db.raw.prepare('SELECT * FROM internal_requests WHERE id = ?').get(id);

test('скидка 100 %: итог 0 ฿; больше 100 % — ошибка', () => {
  assert.deepEqual(computeDiscount(1160, 'price', 0), { final: 0, off: 1160, percent: 100 });
  assert.deepEqual(computeDiscount(1000, 'percent', 100), { final: 0, off: 1000, percent: 100 });
  assert.throws(() => computeDiscount(1000, 'percent', 101), { code: 'bad_discount' });
});

test('договор «Свои» за 0 ฿: сохраняется обычным договором, скидка −100 %, попадает в «Вне прайса»', () => {
  const id = saveDocument(contract({ baseTotal: '1160', priceMode: 'custom', customTotal: '0', discount: { reason: OWN }, deposit: '1000' }), manager);
  const d = dataOf(id);
  assert.equal(d.total, 0);
  assert.equal(d.payTotal, 0);
  assert.equal(d.draft, undefined);
  const x = activeDiscount(id);
  assert.equal(x.status, 'approved');
  assert.equal(x.percent, 100);
  assert.equal(x.review, 'open');
  const rows = discountProblems('ru').filter((r) => r.code === 'off_price');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].target.doc, id);
  assert.match(rows[0].detail, /1[\s ]?160.*→.*0.*−100/);
  assert.equal(discountStats(Date.now() - 3600000, Date.now() + 1000).free, 1);
});

test('порог: менеджер 30 % «Торг» — без списка, 40 % — в список; владелец — никогда', () => {
  const small = saveDocument(contract({ baseTotal: '10000', priceMode: 'custom', customTotal: '7000', discount: { reason: 'Торг' } }), manager);
  assert.equal(activeDiscount(small).review, null);
  const big = saveDocument(contract({ baseTotal: '10000', priceMode: 'custom', customTotal: '6000', discount: { reason: 'Торг' } }), manager);
  assert.equal(activeDiscount(big).status, 'approved');
  assert.equal(activeDiscount(big).review, 'open');
  const friends = saveDocument(contract({ baseTotal: '10000', priceMode: 'custom', customTotal: '9000', discount: { reason: 'Друзья' } }), manager);
  assert.equal(activeDiscount(friends).review, 'open');
  const byOwner = saveDocument(contract({ baseTotal: '10000', priceMode: 'custom', customTotal: '0', discount: { reason: OWN } }), owner);
  assert.equal(activeDiscount(byOwner).review, null);
});

test('«✅ Ок»: только владелец или админ, строка уходит из списка, второй раз нельзя', async () => {
  const id = saveDocument(contract({ baseTotal: '5000', priceMode: 'custom', customTotal: '2000', discount: { reason: 'Торг' } }), manager);
  const x = activeDiscount(id);
  await assert.rejects(reviewDiscount(x.id, 'ok', manager), { code: 'owner_or_admin_only' });
  const done = await reviewDiscount(x.id, 'ok', owner, { note: 'ok' });
  assert.equal(done.review, 'ok');
  assert.equal(done.reviewBy, 'Test Owner');
  assert.ok(!discountProblems('en').some((r) => r.target.doc === id));
  await assert.rejects(reviewDiscount(x.id, 'ok', owner), { code: 'already_reviewed' });
});

test('«💰 Взять доплату»: задача тому, кто дал скидку; «Приход» по договору её закрывает', async () => {
  const id = saveDocument(contract({ plate: '1111', baseTotal: '8000', priceMode: 'custom', customTotal: '3000', discount: { reason: 'Торг' } }), manager);
  const x = activeDiscount(id);
  await assert.rejects(reviewDiscount(x.id, 'charge', owner, { thb: '' }), { code: 'bad_amount' });
  const asked = await reviewDiscount(x.id, 'charge', owner, { thb: '2 000', note: 'talk to client' });
  assert.equal(asked.review, 'charge');
  assert.equal(asked.charge.thb, 2000);
  const t = task(asked.charge.task);
  assert.equal(t.assignee_email, 'manager@test.local');
  assert.match(t.title, /2[\s,]?000/);
  assert.notEqual(t.stage, 'done');
  // Приход по другой машине — не та доплата
  assert.equal((await settleCharges({ plate: '2222', thb: 2000 }, manager)).length, 0);
  const closed = await settleCharges({ contractId: id, thb: 2000 }, manager);
  assert.equal(closed.length, 1);
  assert.equal(closed[0].charge.paid, 2000);
  assert.ok(closed[0].charge.doneAt);
  assert.equal(task(asked.charge.task).stage, 'done');
  // Второй приход уже ничего не закрывает
  assert.equal((await settleCharges({ contractId: id, thb: 500 }, manager)).length, 0);
});
