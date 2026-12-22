// Аналитик привязывает каждую открытую заявку (решение владельца 22.12): вопросы тоже, бронь или аренда —
// в любой момент после создания заявки, брони только в Автопрокате — по модели и датам; бронь перенесли
// из Автопроката в портал — ссылка переходит на неё. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const links = await import('../src/requestLinks.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { addStatusEvent, invalidateStatuses } = await import('../src/vehicleStatus.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');
const { bangkokDay } = await import('../src/util.js');

const DAY = 86400e3;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const dayIso = (offset) => bangkokDay(now + offset * DAY);
const at = (day) => Date.parse(`${day}T14:00:00+07:00`);
const admin = { email: 'admin456@test.dev', name: 'Test Admin', role: 'admin' };
const fresh = () => { invalidateStatuses(); invalidateFleet(); };
const ago = (id, days) => db.raw.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(iso(now - days * DAY), id);

test('заявка-вопрос: аренда с тем же телефоном три недели спустя — привязана (окно от создания заявки)', async () => {
  const r = db.createRequest({ channel: 'whatsapp', kind: 'question', clientName: 'Test Ubi', clientPhone: '+13230004560', comment: 'how much is a car?' });
  ago(r.id, 30);
  journal.storeMessage({ id: 'T456_rent', source: 'live', ts: iso(now - 20 * DAY), author: '66800000456', authorName: 'Test Manager', mediaCount: 0,
    text: `RENT\n#4561 Test Jolion\n${dayIso(-20).slice(8, 10)}.${dayIso(-20).slice(5, 7)} - ${dayIso(10).slice(8, 10)}.${dayIso(10).slice(5, 7)}\nContact: Test Ubi +1 323 000 4560\nPrice 30000` });
  db.setSetting('request_links_since', iso(now - 2 * DAY));     // обход стартовал недавно — окно всё равно от заявки
  const res = await links.scanRequestLinks(now);
  assert.equal(res.linked, 1, JSON.stringify(res));
  const l = links.linksByRequest().get(r.id)?.[0];
  assert.equal(l?.kind, 'rent');
  assert.equal(l?.how, 'phone');
});

test('бронь только в Автопрокате: та же модель и даты — привязана; перенесли в портал — ссылка переходит', async () => {
  const v = saveVehicle({ plate: '4562', type: 'car', brand: 'Test', model: 'MG3', clientModel: 'Test MG3' }, admin.email);
  fresh();
  const from = dayIso(5);
  const to = dayIso(12);
  _setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 60 * DAY),
    cars: [{ id: 'w4562', plate: '4562', model: 'MG3', status: 'free', segments: [{ kind: 'reserve', from: iso(at(from)), to: iso(at(to)) }] }] });
  fresh();
  const ws = await links.wsCandidates(now);
  assert.equal(ws.length, 1);
  assert.equal(ws[0].model, 'Test MG3');
  const r = db.createRequest({ channel: 'whatsapp', clientName: 'Test Robert', clientPhone: '+66810004562', vehicleType: 'car', model: 'Test MG3', dateFrom: from, dateTo: to });
  ago(r.id, 3);
  const res = await links.recheckRequest(r.id, now);
  assert.equal(res.how, 'model_dates');
  assert.ok(String(res.linked?.ref).startsWith('ws:'), JSON.stringify(res));
  assert.equal((await links.recheckRequest(r.id, now)).linked.ref, res.linked.ref, 'второй раз — та же ссылка');

  // Бронь внесли в портал, в Автопрокате она больше не «только там» — ссылка переходит на бронь портала
  addStatusEvent(v, { kind: 'reserve', from, to, clientName: 'Test Robert', clientPhone: '+66810004562' }, admin, now - 60e3);
  fresh();
  assert.equal((await links.wsCandidates(now)).length, 0, 'в портале есть — уже не «только в Автопрокате»');
  await links.scanRequestLinks(now);
  const l = links.linksByRequest().get(r.id) || [];
  assert.equal(l.length, 1);
  assert.ok(l[0].ref.startsWith('portal:'), JSON.stringify(l));
  assert.equal(l[0].how, 'ws_moved');
});

test('две заявки на ту же модель и даты — по модели и датам не привязываем (спросит Аналитик в группе)', async () => {
  saveVehicle({ plate: '4563', type: 'car', brand: 'Test', model: 'Haval', clientModel: 'Test Haval' }, admin.email);
  fresh();
  const from = dayIso(20);
  const to = dayIso(25);
  _setWsSnapshot({ updatedAt: iso(now), windowFrom: iso(now - 20 * DAY), windowTo: iso(now + 60 * DAY),
    cars: [{ id: 'w4563', plate: '4563', model: 'Haval', status: 'free', segments: [{ kind: 'reserve', from: iso(at(from)), to: iso(at(to)) }] }] });
  fresh();
  const a = db.createRequest({ channel: 'whatsapp', clientName: 'Test One', clientPhone: '+66810004563', vehicleType: 'car', model: 'Test Haval', dateFrom: from, dateTo: to });
  db.createRequest({ channel: 'telegram', clientName: 'Test Two', clientPhone: '+66810004564', vehicleType: 'car', model: 'Test Haval', dateFrom: from, dateTo: to });
  const res = await links.recheckRequest(a.id, now);
  assert.equal(res.linked, null);
});

test('заявка без модели и дат — только по телефону или нику; чужой телефон — нет', async () => {
  const r = db.createRequest({ channel: 'whatsapp', kind: 'question', clientName: 'Test Quiet', clientPhone: '+66810004565' });
  const res = await links.recheckRequest(r.id, now);
  assert.equal(res.linked, null);
});
