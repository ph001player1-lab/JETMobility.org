// Договор: поля для принтера, подписи с именами, лист «Памятка арендатора» с QR-кодом и экстренными
// номерами; контакты — из «Настройки → Сайт: контакты → В договоре» (данные выдуманные)
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
const { contractContacts, contractContactsSave, phoneDisplay, EMERGENCY_DEFAULT, CONTRACT_PHONE } = await import('../src/siteContacts.js');
const { docContacts } = await import('../src/documents.js');
const { renderDocument } = await import('../src/docs/templates.js');
const { qrSvg } = await import('../src/docs/qr.js');

const brand = { id: 'jetmobility', whatsapp: '66000000001', phones: [{ tel: '+66000000002', full: '+66 00 000 0002' }] };

const sample = (contacts) => ({
  no: 'JM-TEST-0001', contractNo: 'JM-TEST-0001', date: '12.12.2026', staff: 'Test Manager', lang: 'en',
  renter: { name: 'TEST RENTER', phone: '+10000000000' },
  vehicle: { type: 'bike', model: 'Test Scooter', plate: '0000', color: 'Red', vin: '' },
  handover: { mileage: 100, fuel: 8, equipment: [] },
  penalties: [], rules: [],
  period: { from: '12.12.2026 12:00', to: '14.12.2026 12:00', pickupPlace: 'Office', returnPlace: 'Office' },
  money: { days: 2, perDay: 500, rent: 1000, total: 1000, deposit: 100, depositCur: 'USD', paid: 1000, prepaid: 0, extras: [] },
  contacts, signatures: {}
});

test('номер для людей: +66 98 765 4321', () => {
  assert.equal(phoneDisplay('66987654321'), '+66 98 765 4321');
  assert.equal(phoneDisplay('+7 900 000 00 00'), '+7 900 000 00 00');
  assert.equal(phoneDisplay(''), '');
});

test('по умолчанию: WhatsApp как на кнопках сайта, телефон компании, экстренные номера Таиланда', () => {
  const c = contractContacts(brand);
  assert.equal(c.whatsapp, '+66 00 000 0001');
  assert.equal(c.whatsappDigits, '66000000001');
  assert.equal(c.phone, CONTRACT_PHONE);
  assert.equal(c.site, 'jetmobility.org');
  assert.deepEqual(c.emergency.map((x) => x.n), ['1155', '191', '1669', '199']);
  assert.equal(c.saved, false);
});

const post = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
async function save(staff, body) {
  let sent = null;
  const res = { writeHead() {}, setHeader() {}, end(b) { sent = JSON.parse(b); } };
  await contractContactsSave(staff, post(body), res);
  return sent;
}
const admin = { email: 'admin@test', name: 'Test Admin', role: 'admin' };
const manager = { email: 'manager@test', name: 'Test Manager', role: 'manager' };

test('настройки «В договоре»: меняют только владелец и админ; пустое — как было; плохой номер — ошибка', async () => {
  await assert.rejects(save(manager, { whatsapp: '66000000009' }), (e) => e.status === 403);
  await assert.rejects(save(admin, { whatsapp: '123' }), (e) => e.message === 'bad_whatsapp');
  await assert.rejects(save(admin, { emergency: [{ n: 'abc', en: 'X' }] }), (e) => e.message === 'bad_emergency');
  await assert.rejects(save(admin, { site: 'not a site' }), (e) => e.message === 'bad_site');
  assert.equal((await save(admin, { whatsapp: '+66 00 000 0009', phone: '', site: 'https://example.org/', emergency: [{ n: '1155', en: 'Tourist Police', ru: '', th: '' }] })).ok, true);
  const c = contractContacts(brand);
  assert.equal(c.whatsapp, '+66 00 000 0009');
  assert.equal(c.phone, CONTRACT_PHONE, 'пустой телефон — как было');
  assert.equal(c.site, 'example.org');
  assert.deepEqual(c.emergency.map((x) => x.n), ['1155']);
  assert.equal(c.saved, true);
  await save(admin, { emergency: [] });
  assert.deepEqual(contractContacts(brand).emergency, EMERGENCY_DEFAULT, 'пустой список — стандартные номера');
  assert.equal(contractContacts(brand).whatsapp, '+66 00 000 0001', 'пустой WhatsApp — как на кнопках сайта');
});

test('QR-код: SVG с WhatsApp и номером договора в тексте', () => {
  const svg = qrSvg('https://wa.me/66000000001?text=Hello');
  assert.match(svg, /^<svg[\s\S]*<\/svg>$/);
  const c = docContacts('JM-TEST-0001', 'en');
  assert.match(c.qr, /<svg/);
  assert.equal(docContacts(null, 'en').qr, undefined, 'QR — только на памятке договора');
});

test('договор: подписи с именами в первом листе, второй лист — памятка, внизу — контакты из настроек', () => {
  const contacts = { whatsapp: '+66 00 000 0001', phone: '+66 00 000 0002', site: 'example.org', emergency: EMERGENCY_DEFAULT, qr: qrSvg('https://wa.me/66000000001') };
  const html = renderDocument('contract', sample(contacts), 'en');
  const pages = html.split('<section class="page').length - 1;
  assert.equal(pages, 2, 'договор + памятка');
  const [first, memo] = html.split('page--memo');
  assert.match(first, /class="sa sa--stack"[\s\S]*TEST RENTER[\s\S]*Test Manager/, 'подписи арендатора и менеджера с именами');
  assert.match(memo, /\+66 00 000 0001/);
  assert.match(memo, /JM-TEST-0001/);
  for (const n of ['1155', '191', '1669', '199']) assert.match(memo, new RegExp(`<b>${n}</b>`));
  assert.match(memo, /memo__qr[\s\S]*<svg/);
  assert.match(html, /example\.org/);
  assert.match(html, /@page \{ size: A4; margin: 9mm 11mm 24mm; \}/, 'снизу 24 мм — принтер не обрезает подписи');
});

test('без экстренных номеров и QR памятка всё равно печатается (WhatsApp, номер договора)', () => {
  const html = renderDocument('contract', sample({ whatsapp: '+66 00 000 0001', phone: '', site: '', emergency: [] }), 'ru');
  assert.match(html, /page--memo/);
  assert.doesNotMatch(html, /class="memo__sos"/);
  assert.doesNotMatch(html, /class="memo__qr"/);
});
