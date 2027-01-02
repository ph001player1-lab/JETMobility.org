// 🛵 «Везу сам» (решение владельца 02.01.2027, авиационная система). Случай: водители отдыхали, менеджер повёз мотоцикл сам и написал
// клиенту «Coming», а пульт показывал «Нужно сейчас, а курьера нет». Фразы из переписок, имена и номера выдуманные.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-03-10T12:30:00+07:00') });
const MIN = 60000;
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateStatuses } = await import('../src/vehicleStatus.js');
const fleet = await import('../src/fleet.js');
const { storeMessage } = await import('../src/journal/journal.js');
const { fleetNow, forgetFleetNow } = await import('../src/gameDesk.js');
const { couriersNow } = await import('../src/pultFacts.js');
const { rideSaid } = await import('../src/handRide.js');
const alerts = await import('../src/apAlerts.js');
const ev = await import('../src/apEvents.js');
const { cardOf } = await import('../src/pultCard.js');
const { dropPultCache } = await import('../src/pult.js');
const { _setWsSnapshot } = await import('../src/ws/sync.js');

test('слова «еду» и «везу»: сам или водитель; опечатки, RU, EN, TH', () => {
  for (const s of ['Coming.', 'Ok sir. Im just outside. Coming now, 1 min.', 'Comming now', 'Its me, I will deliver the bike. We dont have drivers today', 'On my way', 'We are delivering now', 'Везу вам мотоцикл', 'Выезжаю', 'กำลังไปส่งครับ']) assert.equal(rideSaid(s), 'me', s);
  for (const s of ['Driver leaving now sir', 'He coming', 'Shes on the way to you, ETA 17 mins if the traffic is normal.', 'She has arrived', 'Driver is coming now, dont worry', 'Jack is on his way to you', 'Водитель уже выехал']) assert.equal(rideSaid(s), 'driver', s);
  for (const s of ['For coming week, we dont have any big bike available.', 'Can we deliver now ?', 'Yes, It ok sir. Delivery fee will be 500 thb.', 'Ok sir. I think driver can arrive to your hotel around 19:30 sir.', 'Our driver will text you and pick you up at the airport sir.',
    'Are you coming to our office to return the bike today', 'Delivery/ pick up fee (each way)\n11am-6pm: 500 THB\nOvertime: 900 THB', 'We will check all the bikes before we deliver sir.', 'Yes, we can deliver to your place sir', 'I will deliver it tomorrow', 'не еду', 'Завтра привезу',
    'Если приеду, напишу', 'Not arrived yet', 'Driver will text you when he arrives.', 'Coming back to you soon', 'Ok sir. Then I will assign driver to deliver the bike', '']) assert.equal(rideSaid(s), null, s);
});

const BOSS = { id: 1, email: 'owner@example.com', name: 'Owner Test', role: 'owner', roleId: 'owner', perms: [] };
const add = (name, roleId, whatsapp) => access.saveStaff({ name, email: `${name.toLowerCase().replace(/\W+/g, '')}@example.com`, roleId, whatsapp, active: true }, 'test', { isAdminEmail: () => false });
const MGR = '66800000003', ONE = '66800000061', BOSS_WA = '66800000001';
add('Owner Test', 'owner', BOSS_WA); add('Jay Manager', 'manager', MGR); add('Rider One', 'courier', ONE);
db.setSetting('work_phone', JSON.stringify({ me: { id: `${MGR}:5@s.whatsapp.net` } }));
_setWsSnapshot({ updatedAt: new Date().toISOString(), windowFrom: '2027-02-01T00:00:00Z', windowTo: '2027-06-01T00:00:00Z', cars: [] });
let n = 0;
const wp = (tel, who, text, min = 0, name = null) => { n += 1; db.raw.prepare('INSERT INTO wp_messages (id, chat, at, who, name, text) VALUES (?, ?, ?, ?, ?, ?)').run(`R${n}`, `wa:work:${tel}`, new Date(Date.now() + min * MIN).toISOString(), who, name, text); return `R${n}`; };
const report = (plate) => {
  const v = saveVehicle({ plate, type: 'motorcycle', brand: 'Test', model: `Moto ${plate}`, clientModel: `Test Moto ${plate}` }, BOSS.email);
  const text = `Booking & delivery\nTest Moto ${plate} #${plate}\n\nFrom: 10.03.27\nTo: 14.03.27\n\nRent: 3,000 thb\nDeposit: 2,000 thb\n\nTime: now\nLocation: Test Villa\n\nContact\n+66 80 001 ${plate}`;
  storeMessage({ id: `G${plate}`, source: 'live', ts: new Date(Date.now() - 20 * MIN).toISOString(), author: MGR, authorName: 'Jay Manager', text, mediaCount: 0 });
  return { v, text, tel: `6680001${plate}` };
};
const fresh = () => { invalidateStatuses(); fleet.invalidateFleet(); forgetFleetNow(); dropPultCache(); };
const task = async (plate) => { fresh(); return (await couriersNow(await fleetNow(), Date.now())).tasks.find((t) => t.plate === plate); };
const alarm = async (plate) => { fresh(); await alerts.alertsTick(); return ev.liveEvents().some((e) => e.kind === 'courier' && e.plate === plate); };

test('никто не отозвался — красное; менеджер написал клиенту «Coming» — везёт он, красное гаснет, на карточке видно кто', async () => {
  const a = report('7941');
  assert.equal((await task('7941')).nobody, true);
  assert.equal(await alarm('7941'), true);
  const bot = wp(a.tel, 'we', 'Coming now', -12);
  db.raw.prepare("INSERT INTO bot_messages (chat_key, at, who, text, ext_id) VALUES (?, ?, 'bot', 'Coming now', ?)").run(`wa:work:${a.tel}`, new Date().toISOString(), bot);
  assert.equal((await task('7941')).nobody, true, 'это написал бот, а не человек');
  wp(a.tel, 'we', 'Coming.', -10);
  const t = await task('7941');
  assert.equal(t.nobody, false);
  assert.deepEqual([t.hand.how, t.hand.by], ['me', 'Jay Manager']);
  assert.equal(await alarm('7941'), false);
  const card = await cardOf({ v: a.v.id, d: 'out', o: 0 }, BOSS, Date.now());
  assert.match(JSON.stringify(card.facts), /везёт сам\(а\), клиенту написали/);
});

test('задание переслали тому, кого в «Доступах» ещё нет: взял после ответа; начальству и клиенту — не в счёт', async () => {
  const b = report('7942');
  wp(BOSS_WA, 'we', b.text, -9); wp(BOSS_WA, 'them', 'ok', -8);
  wp(b.tel, 'we', b.text, -9); wp(b.tel, 'them', 'Great', -8);
  assert.equal((await task('7942')).nobody, true);
  wp('66800000088', 'we', b.text, -7);
  assert.equal((await task('7942')).nobody, true, 'ещё не ответил');
  wp('66800000088', 'them', 'ok', -2, 'Som');
  const t = await task('7942');
  assert.deepEqual([t.nobody, t.hand.how, t.hand.by], [false, 'sent', 'Som']);
  assert.equal(await alarm('7942'), false);
});
