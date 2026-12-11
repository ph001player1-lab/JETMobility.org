// Заявка с сайта: та же бронь тем же телефоном — в открытую заявку (адрес доставки, доставка, комментарий), без новой карточки;
// другая бронь — новая заявка со ссылкой; адрес доставки — отдельное поле и строка в карточке группы
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const m = await import('../src/requestMerge.js');
const { formatStaffRequest } = await import('../src/format.js');
// Тексты для менеджеров здесь проверяем по-русски (по умолчанию — английский, см. requestsLang.test.js)
(await import('../src/groupTexts.js')).useRequestsLang(() => 'ru');

// Выдуманный клиент и номер
const phone = '+7 900 000 11 22';
const who = { channel: 'site', phone };
const site = (extra = {}) => ({ channel: 'site', clientName: 'Sam', clientPhone: phone, vehicleType: 'motorcycle', model: 'Test Cruiser 1250', dateFrom: '2027-02-13', dateTo: '2027-02-15', lang: 'en', ...extra });
const count = () => db.raw.prepare('SELECT COUNT(*) n FROM requests').get().n;
const notes = (id) => db.raw.prepare('SELECT text FROM request_notes WHERE request_id = ? ORDER BY id').all(id).map((x) => x.text);

test('первая заявка с сайта — новая, отель в своём поле и в карточке группы', async () => {
  const a = await m.placeSiteRequest(who, site({ comment: 'Sea Breeze Hotel', stay: null }));
  assert.equal(a.how, 'new');
  const b = await m.placeSiteRequest({ channel: 'site', phone: '+66 81 000 0000' }, site({ clientPhone: '+66 81 000 0000', stay: 'Hotel Test, Kata' }));
  assert.equal(b.how, 'new');
  assert.equal(db.getRequest(b.request.id).client_stay, 'Hotel Test, Kata');
  const card = formatStaffRequest(db.getRequest(b.request.id));
  assert.match(card, /📍 Адрес доставки: <b>Hotel Test, Kata<\/b>/);
});

test('та же бронь ещё раз — без новой карточки: доставка, отель и комментарий дописаны, запись в заявке', async () => {
  const before = count();
  const open = (await m.openRequestOf(who));
  const again = await m.placeSiteRequest(who, site({ stay: 'Sea Breeze Hotel', handover: 'delivery', handoverTime: 'привезти и забрать в конце', comment: 'Room 512' }));
  assert.equal(again.how, 'same');
  assert.equal(again.request.id, open.id);
  assert.equal(count(), before);
  const r = db.getRequest(open.id);
  assert.equal(r.client_stay, 'Sea Breeze Hotel');
  assert.equal(r.handover, 'delivery');
  assert.equal(r.handover_time, 'привезти и забрать в конце');
  assert.equal(r.comment, 'Sea Breeze Hotel\nRoom 512');
  assert.match(notes(open.id).at(-1), /ещё раз отправил эту бронь с сайта: адрес доставки — Sea Breeze Hotel; доставка — привезти и забрать в конце; комментарий — Room 512/);

  // Тот же текст ещё раз — комментарий не дублируется
  await m.placeSiteRequest(who, site({ comment: 'Room 512' }));
  assert.equal(db.getRequest(open.id).comment, 'Sea Breeze Hotel\nRoom 512');

  // Другой адрес и время — в заявке остаются прежние (менеджер мог их поправить), новое — в заметке
  await m.placeSiteRequest(who, site({ stay: 'Other Villa', handover: 'delivery', handoverTime: 'к 9 утра' }));
  const kept = db.getRequest(open.id);
  assert.equal(kept.client_stay, 'Sea Breeze Hotel');
  assert.equal(kept.handover_time, 'привезти и забрать в конце');
  assert.match(notes(open.id).at(-1), /новый адрес доставки — Other Villa \(в заявке оставлен прежний/);
  assert.match(notes(open.id).at(-1), /новое время доставки — к 9 утра/);
});

test('другие даты при открытой заявке — новая заявка со ссылкой на открытую', async () => {
  const open = await m.openRequestOf(who);
  const other = await m.placeSiteRequest(who, site({ dateFrom: '2027-02-20', dateTo: '2027-02-22', comment: 'second bike' }));
  assert.equal(other.how, 'another');
  assert.notEqual(other.request.id, open.id);
  assert.match(other.request.comment, new RegExp(`#${open.id}[\\s\\S]*second bike`));
  assert.match(notes(open.id).at(-1), new RegExp(`на сайте ещё одну заявку: #${other.request.id}`));
});

test('«Объединить» переносит отель из дубля в главную, если там пусто', async () => {
  const main = db.createRequest(site({ clientPhone: '+66 82 000 0000', dateFrom: '2027-03-01', dateTo: '2027-03-03' }));
  const dup = db.createRequest(site({ clientPhone: '+66 82 000 0000', dateFrom: '2027-03-01', dateTo: '2027-03-03', stay: 'Villa Test' }));
  await m.mergeRequests(main.id, dup.id, { email: 'boss@jetrental.test', name: 'Boss' });
  assert.equal(db.getRequest(main.id).client_stay, 'Villa Test');
});
