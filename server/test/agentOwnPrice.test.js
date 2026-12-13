// «Своя цена» брони агента (решение владельца 13.12): не ниже прайса, доля компании — прайс × (100 − %),
// агенту — цена минус доля; при сокращении аренды доля — на фактические дни. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/documents.js');
const { saveSource, sourceById } = await import('../src/marketing.js');
const { agentPriceTerms, ownPriceShare, ownShareFor, rentalCommission } = await import('../src/agent.js');
const { bookingCommission } = await import('../src/bookingCalcView.js');

test('доля компании: прайс × (100 − %); при 0 % — весь прайс', () => {
  assert.equal(ownPriceShare(17879, 10), 16091);
  assert.equal(ownPriceShare(17879, 0), 17879);
  assert.equal(ownPriceShare(10000, 15), 8500);
});

test('пример владельца: цена 20 000 при прайсе 17 879 и 10 % — агенту 3 909; по прайсу — 1 788', () => {
  const share = ownPriceShare(17879, 10);
  assert.equal(20000 - share, 3909);
  assert.equal(17879 - share, 1788);
});

test('сокращённая аренда: доля компании — на фактические дни', () => {
  const own = { share: 9000, days: 9 };
  assert.equal(ownShareFor(own, 9), 9000);
  assert.equal(ownShareFor(own, 6), 6000);
  assert.equal(ownShareFor(own, 0), 9000);
});

test('условия агента: % источника и галочка «Своя цена» (по умолчанию включена)', () => {
  const id = saveSource({ name: 'Test Desk One', kind: 'agent', code: 'deskone', costType: 'commission', costValue: 10 });
  assert.equal(sourceById(id).ownPrice, true);
  assert.equal(sourceById(id).canAdvance, true);
  assert.deepEqual(agentPriceTerms({ sourceId: id }), { percent: 10, ownPrice: true });
  saveSource({ id, name: 'Test Desk One', kind: 'agent', code: 'deskone', costType: 'commission', costValue: 10, ownPrice: false, payoutTo: 'Test Bank 000' });
  assert.equal(sourceById(id).ownPrice, false);
  assert.equal(sourceById(id).payoutTo, 'Test Bank 000');
  // Сохранение без этих полей их не сбрасывает
  saveSource({ id, name: 'Test Desk One', kind: 'agent', code: 'deskone', costType: 'commission', costValue: 10 });
  assert.equal(sourceById(id).ownPrice, false);
  assert.equal(sourceById(id).payoutTo, 'Test Bank 000');
  assert.deepEqual(agentPriceTerms({}), { percent: 0, ownPrice: false });
});

test('начисление: «Своя цена» — аренда минус доля, не меньше 0; без неё — % от аренды', () => {
  const now = new Date().toISOString();
  const form = { agentPrice: { mode: 'own', list: 17879, percent: 10, share: 16091, agent: 3909, days: 9 } };
  const opId = Number(db.raw.prepare(`INSERT INTO op_drafts (staff_email, status, form, created_at, updated_at) VALUES ('agent@test.dev', 'done', ?, ?, ?)`)
    .run(JSON.stringify(form), now, now).lastInsertRowid);
  assert.deepEqual(rentalCommission({ opId, rent: 20000, from: '2027-01-10', to: '2027-01-19' }, 10), { amount: 3909, percent: 10, share: 16091 });
  // Сократили до 6 суток, клиент заплатил 12 000 — доля 10 727, агенту 1 273
  assert.deepEqual(rentalCommission({ opId, rent: 12000, from: '2027-01-10', to: '2027-01-16' }, 10), { amount: 1273, percent: 10, share: 10727 });
  // Заплатил меньше доли — агенту 0
  assert.equal(rentalCommission({ opId, rent: 9000, from: '2027-01-10', to: '2027-01-16' }, 10).amount, 0);
  assert.deepEqual(rentalCommission({ opId: null, rent: 20000, from: '2027-01-10', to: '2027-01-19' }, 10), { amount: 2000, percent: 10, share: null });
});

test('расчёт брони: строка комиссии «Своей цены» — владельцу и самому агенту', () => {
  const id = saveSource({ name: 'Test Desk Two', kind: 'agent', code: 'desktwo', costType: 'commission', costValue: 10 });
  const now = new Date().toISOString();
  db.raw.prepare(`INSERT INTO agent_marks (ref, kind, state, plates, source_id, agent_name, request_id, created_at, updated_at)
    VALUES ('op:9901', 'booking', 'set', '7777', ?, 'Test Agent', 1, ?, ?)`).run(id, now, now);
  const form = { agentPrice: { mode: 'own', list: 17879, percent: 10, share: 16091, days: 9 } };
  const c = bookingCommission(9901, 20000, { role: 'owner', email: 'owner@test.dev' }, form, 9);
  assert.equal(c.own, true);
  assert.equal(c.share, 16091);
  assert.equal(c.amount, 3909);
  assert.equal(bookingCommission(9901, 20000, { role: 'agent', sourceId: id }, form, 9).amount, 3909);
  assert.equal(bookingCommission(9901, 20000, { role: 'agent', sourceId: id + 100 }, form, 9), null);
  // Обычный %: 10 % от аренды
  assert.equal(bookingCommission(9901, 20000, { role: 'owner' }, {}, 9).amount, 2000);
});
