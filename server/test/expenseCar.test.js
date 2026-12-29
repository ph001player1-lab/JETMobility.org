// Налог и страховка — за конкретную машину (решение владельца 29.12): без номера или отметки расход не сохраняется,
// в какой бы статье они ни прятались и с какими бы опечатками их ни написали. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
const db = await import('../src/db.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { needsCar, carsInNote, carFor } = await import('../src/expenseCar.js');
const ops = await import('../src/operations.js');
const reg = await import('../src/opsRegistry.js');
const acc = await import('../src/accounts.js');

const boss = { email: 'boss@test', name: 'Boss', role: 'admin' };
const adv = saveVehicle({ type: 'scooter', brand: 'Honda', model: 'ADV 350', plate: '1กก 8811' }, boss.email);
const jol = saveVehicle({ type: 'car', brand: 'Haval', model: 'Jolion', plate: '7702' }, boss.email);
const now = () => new Date().toISOString();
const run = (sql, ...a) => db.raw.prepare(sql).run(...a);
const row = (id) => db.raw.prepare('SELECT * FROM expenses WHERE id = ?').get(id);
const req = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
const res = () => ({ status: 0, body: null, headersSent: false, setHeader() {}, writeHead(s) { this.status = s; return this; }, end(b) { this.body = b ? JSON.parse(String(b)) : null; } });
let sum = 1000;
/** Провести расход через «＋ Операцию» → запись; ошибка — код */
async function spend(expense, { note = '', form = {} } = {}) {
  const id = Number(run("INSERT INTO op_drafts (staff_email, hint, note, status, created_at, updated_at) VALUES (?, 'expense', ?, 'open', ?, ?)", boss.email, note, now(), now()).lastInsertRowid);
  await ops.opDraftApply(boss, req({ id, form: { kind: 'expense', ...form, expense: { amount: String(++sum), method: 'cash', ...expense } } }), res());
  return db.raw.prepare('SELECT * FROM expenses WHERE op_id = ?').get(id);
}
const refused = (p, code = 'car_required') => assert.rejects(p, (err) => err.code === code || assert.fail(`${err.code || err.message}, а нужно ${code}`));

test('налог и страховку машины узнаём с опечатками и на трёх языках', () => {
  for (const s of ['cash=5000+tax+compulsory insurance=645+taxi=300', 'Tax & insurence 645', 'compulsary', 'insuranse', 'insurrance', 'taxes', 'tах (русская «а»)', 'PRB', 'por ror bor', 'road tax',
    'พรบ', 'พ.ร.บ. 645', 'ภาษีรถ', 'ต่อภาษี', 'ประกันภัย', 'ต่อทะเบียน', 'налог', 'Налогг', 'налоги и мойка', 'старховка', 'страховк', 'ОСАГО', 'каско', 'income tax 500 + insurance ADV']) assert.equal(needsCar('personal', s), true, s);
});

test('такси, залог, наличные, налоги компании и медицина номера не требуют', () => {
  for (const s of ['taxi', 'taxi=300', 'tax invoice', 'VAT 7%', 'tax 7%', 'parts, 7% tax', 'withholding tax', 'company tax', 'oil change including tax', 'social security', 'health insurance', 'text', 'computer repair', 'composite kit',
    'ภ.ง.ด. 53', 'ใบกำกับภาษี', 'ภาษีมูลค่าเพิ่ม', 'ชำระเงินสมทบประกันสังคม มาตรา 33', 'налом', 'залог', 'аналог', 'наличные', 'такси', 'НДС', 'соцстрах', 'налог на прибыль', 'налог с зарплаты', 'медицинская страховка', '']) assert.equal(needsCar('other', s), false, s);
  assert.equal(needsCar('tax', ''), true, 'статья «Налог» без пояснения');
  assert.equal(needsCar('insurance', 'compulsory insurance'), true);
  assert.equal(needsCar('tax', 'ภ.ง.ด. 53'), false, 'налог компании в статье «Налог»');
});

test('номер, написанный в пояснении, портал ставит сам; сумма номером не считается', () => {
  const plates = (s) => carsInNote(s).map((v) => v.id);
  assert.deepEqual(plates('tax #7702'), [jol.id]);
  assert.deepEqual(plates('ภาษี ทะเบียน 1กก 8811'), [adv.id]);
  assert.deepEqual(plates('налог Jolion 7702'), [jol.id], 'без решётки, но с моделью');
  assert.deepEqual(plates('tax 7702'), [], 'просто число — может быть сумма');
  assert.deepEqual(plates('tax Jolion = 7702 thb'), []);
  assert.equal(carFor({ category: 'tax', note: 'tax #7702 and #18811' }).ok, false, 'две машины — пусть выберет человек');
  assert.equal(carFor({ category: 'personal', note: 'налог за личный байк' }).noCar, 'private');
  assert.equal(carFor({ category: 'tax', note: 'ภาษีรถส่วนตัว' }).noCar, 'private');
  assert.equal(carFor({ category: 'personal', note: 'personal tax' }).ok, false, '«личные» — не про машину');
});

test('«＋ Операция»: без номера не сохраняем, с номером или отметкой — да', async () => {
  const before = db.raw.prepare('SELECT COUNT(*) n FROM expenses').get().n;
  await refused(spend({ category: 'personal', note: 'cash=5000+tax+compulsory insurance=645+taxi=300' }));
  await refused(spend({ category: 'tax' }));
  await refused(spend({ category: 'other', note: 'service' }, { note: 'Tax & insurence' }), 'car_required');
  await refused(spend({ category: 'office', vendor: 'Muang Thai insurance' }));
  await refused(spend({ category: 'insurance', noCar: 'whatever' }));
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM expenses').get().n, before, 'ничего не записалось');
  const a = await spend({ category: 'tax', note: 'road tax' }, { form: { vehicleId: jol.id } });
  assert.deepEqual([a.plate, a.vehicle_id, a.no_car], ['7702', jol.id, null]);
  const b = await spend({ category: 'personal', note: 'tax for scooter', noCar: 'private' });
  assert.deepEqual([b.plate, b.no_car], [null, 'private']);
  const c = await spend({ category: 'insurance', note: 'compulsory insurance #7702' });
  assert.deepEqual([c.plate, c.vehicle_id], ['7702', jol.id], 'номер взят из пояснения');
  const d = await spend({ category: 'tax', note: 'ภ.ง.ด. 53' });
  assert.equal(d.vehicle_id, null);
  const e = await spend({ category: 'wash', note: 'taxi and washing' });
  assert.equal(e.vehicle_id, null, 'обычный расход — как раньше');
});

test('отменённая попытка не портит черновик: выбрали машину — та же операция проводится', async () => {
  const id = Number(run("INSERT INTO op_drafts (staff_email, hint, note, status, created_at, updated_at) VALUES (?, 'expense', 'tax', 'open', ?, ?)", boss.email, now(), now()).lastInsertRowid);
  const send = (form) => ops.opDraftApply(boss, req({ id, form: { kind: 'expense', ...form, expense: { amount: '2300', method: 'cash', category: 'other' } } }), res());
  await refused(send({}));
  assert.equal(db.raw.prepare('SELECT status FROM op_drafts WHERE id = ?').get(id).status, 'open');
  await send({ vehicleId: adv.id });
  assert.equal(db.raw.prepare('SELECT vehicle_id v FROM expenses WHERE op_id = ?').get(id).v, adv.id);
});

test('правка: старую запись без номера можно трогать, а налог без машины — нет; номер добавляется', async () => {
  const x = await spend({ category: 'other', note: 'office lamp' });
  const edit = async (changes) => { const r = res(); await reg.opsEdit(boss, req({ id: `op${x.op_id}`, changes }), r); return r.body; };
  await refused(edit({ category: 'tax' }));
  await refused(edit({ note: 'road tax' }));
  await refused(edit({ category: 'tax', plate: '9999' }), 'unknown_plate');
  await edit({ category: 'tax', plate: '7702' });
  assert.deepEqual([row(x.id).plate, row(x.id).vehicle_id, row(x.id).category], ['7702', jol.id, 'tax']);
  // Запись из прошлого: налог без машины. Сумму поправить можно, отметку поставить — тоже
  const old = await spend({ category: 'other', note: 'lamp' });
  run("UPDATE expenses SET category = 'tax', note = 'tax' WHERE id = ?", old.id);
  const fix = (changes) => reg.opsEdit(boss, req({ id: `op${old.op_id}`, changes }), res());
  await fix({ amount: '777' });
  assert.equal(row(old.id).amount, 777);
  await fix({ noCar: 'company' });
  assert.deepEqual([row(old.id).no_car, row(old.id).vehicle_id], ['company', null]);
  await fix({ plate: '8811' }).catch(() => fix({ plate: '18811' }));
  assert.deepEqual([row(old.id).no_car, row(old.id).vehicle_id], [null, adv.id], 'номер важнее отметки');
});

test('«🏦 Счета»: расход со счёта — то же правило', async () => {
  const pay = (x) => acc.addAccountMove({ type: 'expense', account: 'alexey_thb', amount: 2300, ...x }, boss);
  await refused(pay({ note: 'налог и страховка' }));
  await refused(pay({ category: 'insurance' }));
  const a = await pay({ note: 'налог', plate: '7702' });
  assert.equal(row(Number(a.id.slice(1))).vehicle_id, jol.id);
  const b = await pay({ category: 'tax', noCar: 'company' });
  assert.equal(row(Number(b.id.slice(1))).no_car, 'company');
});

test('правка операции: на отказ «нужна машина» окно перерисовывается — иначе просим номер, а вписать его негде', () => {
  const js = fs.readFileSync(new URL('../../web/staff/ops.js', import.meta.url), 'utf8');
  const line = js.split('\n').find((l) => l.includes("err.code === 'car_required'"));
  assert.match(line, /st\.carAsk = true/);
  assert.match(line, /renderCard\(\);.*keepValues\(f2, keep\).*plate\?\.focus\(\)/, 'сначала поле, потом введённое и курсор');
});
