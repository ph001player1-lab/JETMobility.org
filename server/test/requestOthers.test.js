// Решение владельца 22.12: машину держит только бронь. Другие открытые заявки на ту же модель и даты —
// только подсказка сотруднику «есть ещё заявка №N (ведёт X)»: в карточке заявки и в форме брони.
// Вопрос, отказ, заявка сотрудника и B2B в подсказку не попадают. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const deals = await import('../src/requestDeals.js');

const make = (extra = {}) => db.createRequest({ channel: 'whatsapp', clientName: 'Test Client', vehicleType: 'car', model: 'Test MG3', dateFrom: '2027-02-10', dateTo: '2027-02-20', ...extra });

test('другие заявки на модель и даты: открытые клиентские, кто ведёт; вопрос, отказ, сотрудник, B2B, другие даты — нет', () => {
  const a = make();
  const b = make({ model: 'test mg3 (2024)' });
  db.takeRequest(b.id, 'portal:lena@test.dev', 'Lena');
  make({ kind: 'question' });
  make({ sender: 'staff' });
  make({ sender: 'b2b' });
  make({ dateFrom: '2027-03-01', dateTo: '2027-03-05' });
  make({ model: 'Test Haval' });
  const lost = make();
  db.raw.prepare("INSERT INTO request_stages (request_id, stage, stage_at, stage_by, lost_reason) VALUES (?, 'lost', ?, 'Lena', 'expensive')").run(lost.id, new Date().toISOString());

  const list = deals.otherRequests({ model: 'Test MG3', from: '2027-02-15', to: '2027-02-25', exceptId: a.id });
  assert.deepEqual(list.map((x) => [x.id, x.leader]), [[b.id, 'Lena']]);
  assert.deepEqual(deals.otherRequests({ model: 'Test MG3', from: '2027-02-15', to: '2027-02-25' }).map((x) => x.id), [a.id, b.id]);
  assert.deepEqual(deals.otherRequests({ model: '', from: '2027-02-15', to: '2027-02-25' }), []);
  // В карточке парка «MG3», в заявке «Test MG3»: форма брони даёт оба названия — подсказка находит заявку
  assert.deepEqual(deals.otherRequests({ model: ['MG3', 'Test MG3'], from: '2027-02-15', to: '2027-02-25', exceptId: a.id }).map((x) => x.id), [b.id]);
  assert.deepEqual(deals.otherRequests({ model: ['MG3', null, ''], from: '2027-02-15', to: '2027-02-25' }), [], 'чужое название — не совпадает');

  const map = deals.otherRequestsMap([db.getRequest(a.id), db.getRequest(b.id), db.getRequest(lost.id)]);
  assert.deepEqual(map.get(a.id).map((x) => x.id), [b.id]);
  assert.deepEqual(map.get(b.id).map((x) => [x.id, x.leader]), [[a.id, null]], 'невзятая — без ведущего');
  assert.deepEqual(map.get(lost.id).map((x) => x.id), [a.id, b.id], 'у закрытой подсказка тоже есть, UI покажет только у открытой');
});
