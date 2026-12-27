// Предупреждения перед сохранением (решение владельца 27.12): продление на чужую бронь, залога возвращают больше взятого.
// Операцию не запрещают — после подтверждения она проходит. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const ops = await import('../src/operations.js');
const { saveDocument } = await import('../src/documents.js');
const { extendClash, refundOver, depositTaken } = await import('../src/opWarnings.js');

const A = { name: 'Client A', phone: '+66800000001' };
const B = { name: 'Client B', phone: '+79000000002' };
const RATES = { THB: 1, USD: 33, EUR: 36 };
const car = (...bookings) => ({ until: '2026-12-30', holder: { kind: 'rent', from: '2026-12-20' },
  plan: [{ kind: 'rent', from: '2026-12-20', to: '2026-12-30', src: 'group', client: A }, ...bookings.map((b) => ({ kind: 'reserve', src: 'portal', ...b }))] });

test('продление заходит на чужую бронь — ближайшая бронь; до неё или впритык — тихо', () => {
  const c = car({ from: '2027-01-05', to: '2027-01-12', client: B }, { from: '2027-02-01', to: '2027-02-05', client: B });
  assert.deepEqual(extendClash(c, A, '2027-01-08'), { from: '2027-01-05', to: '2027-01-12', client: 'Client B', ws: false });
  assert.equal(extendClash(c, A, '2027-01-04'), null);
  assert.equal(extendClash(c, A, '2027-01-05'), null, 'в день возврата машину ещё успевают передать');
});

test('своя бронь продлению не мешает; бронь без клиента — предупреждаем', () => {
  assert.equal(extendClash(car({ from: '2027-01-02', to: '2027-01-12', client: A }), A, '2027-01-08'), null);
  assert.equal(extendClash(car({ from: '2027-01-02', to: '2027-01-12', client: null, src: 'ws' }), A, '2027-01-08').ws, true);
});

test('возврат залога больше взятого: своя валюта — точно, другая — с запасом на курс, неизвестно — молчим', () => {
  const thb = [{ amount: 6000, currency: 'THB' }];
  assert.deepEqual(refundOver(thb, 9000, 'THB', RATES), { taken: 6000, takenCur: 'THB', refund: 9000, refundCur: 'THB' });
  assert.equal(refundOver(thb, 6000, 'THB', RATES), null);
  assert.equal(refundOver(thb, 5000, 'THB', RATES), null);
  assert.equal(refundOver(thb, 190, 'USD', RATES), null, '190 $ ≈ 6 270 ฿ — разница курса');
  assert.equal(refundOver(thb, 300, 'USD', RATES).refund, 300);
  assert.equal(refundOver([...thb, { amount: 200, currency: 'USD' }], 200, 'USD', RATES), null, 'залог был на выбор');
  assert.equal(refundOver([], 9000, 'THB', RATES), null);
});

const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const req = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { 'content-type': 'application/json' } });
const res = () => { const r = { status: 0, body: null, writeHead(s) { r.status = s; return r; }, setHeader() {}, end(b) { r.body = b ? JSON.parse(String(b)) : null; } }; return r; };
const refunds = () => db.raw.prepare("SELECT amount FROM cash_moves WHERE kind = 'deposit_refund' AND deleted_at IS NULL").all().map((x) => x.amount);

test('форма возврата залога: сначала предупреждение и ничего не записано, после подтверждения — проходит', async () => {
  const v = saveVehicle({ plate: '8801', type: 'car', brand: 'Test', model: 'Car', clientModel: 'Test Car' }, 'boss@test');
  const contractId = saveDocument({ kind: 'contract', lang: 'en', data: { vehicleId: v.id, plate: '8801', model: 'Test Car', from: '2026-12-20T12:00', to: '2026-12-26T12:00',
    renter: A, deposit: 6000, depositCur: 'THB', baseTotal: 7000 } }, boss);
  assert.deepEqual(depositTaken({ contract: { data: { deposit: 6000, depositCur: 'THB' } } }), [{ amount: 6000, currency: 'THB' }]);
  const made = res();
  await ops.opDraftCreate(boss, req({ hint: 'deposit_refund' }), made);
  const id = made.body.draft.id;
  const form = { kind: 'deposit_refund', income: { contractId, vehicleId: v.id }, refundAmount: 9000, refundPay: 'cash' };
  const first = res();
  await ops.opDraftApply(boss, req({ id, form }), first);
  assert.equal(first.status, 409);
  assert.equal(first.body.error, 'warning');
  assert.deepEqual(first.body.warnings, [{ code: 'refund_over', taken: 6000, takenCur: 'THB', refund: 9000, refundCur: 'THB' }]);
  assert.deepEqual(refunds(), []);
  const second = res();
  await ops.opDraftApply(boss, req({ id, form, force: true }), second);
  assert.equal(second.status, 200);
  assert.deepEqual(refunds(), [9000]);
});
