// «Два сайта»: откуда аренды по месяцам и когда можно отпустить kokoncar.com (решение владельца 27.12) —
// источник из заявки, переписки, той же поездки; неизвестные считаем будто с kokoncar.com. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/documents.js');
await import('../src/analyst.js');
const journal = await import('../src/journal/journal.js');
await import('../src/marketing.js');
const { invalidateCrm } = await import('../src/crm.js');
const { siteShift, verdictOf } = await import('../src/siteShift.js');

const bkk = (day, hm) => new Date(Date.parse(`${day}T${hm}:00+07:00`)).toISOString();
let n = 0;
const rent = (plate, from, to, days, contact) => journal.storeMessage({
  id: `SHIFT_${++n}`, source: 'live', ts: bkk(from.iso, '11:00'), author: `668000010${String(n).padStart(2, '0')}`, authorName: `Test ${n}`, mediaCount: 0,
  text: `RENT\n\nHonda Click #${plate}\n\nDate: ${from.text}\nReturn: ${to}\nDay: ${days}${contact ? `\nContact: ${contact}` : ''}\nPrice: 1.000 * ${days} = ${days}.000 thb`
});
const d = (iso) => ({ iso, text: `${Number(iso.slice(8))}.${Number(iso.slice(5, 7))}.${iso.slice(2, 4)}` });
const chat = (phone, code) => {
  db.raw.prepare("INSERT INTO bot_chats (chat_key, channel, address, name, phone, created_at, last_at) VALUES (?, 'whatsapp', ?, 'Client', ?, ?, ?)").run(`wa:${phone}`, `${phone}@s.whatsapp.net`, `+${phone}`, bkk('2027-01-02', '10:00'), bkk('2027-01-02', '10:00'));
  if (code) db.raw.prepare('INSERT INTO chat_refs (chat_key, code, at) VALUES (?, ?, ?)').run(`wa:${phone}`, code, new Date().toISOString());
};

test('порог: больше трети — рано; неизвестные мешают — неясно; с запасом выдержан — да', () => {
  assert.equal(verdictOf({ total: 0, old: 0, unknown: 0 }), 'empty');
  assert.equal(verdictOf({ total: 10, old: 4, unknown: 0 }), 'over');
  assert.equal(verdictOf({ total: 10, old: 2, unknown: 3 }), 'unsure');
  assert.equal(verdictOf({ total: 9, old: 2, unknown: 1 }), 'ok');
});

test('источник аренды: заявка, переписка, та же поездка, напрямую, неизвестно', async () => {
  // Заявка с kokoncar.com → аренда; через два дня клиент сменил байк — та же поездка, тот же источник
  const r = db.createRequest({ channel: 'whatsapp', clientChatId: '66800009001@s.whatsapp.net', clientName: 'One', clientPhone: '+66800009001', vehicleType: 'scooter', sourceRef: 'kokoncar' });
  db.raw.prepare('UPDATE requests SET created_at = ? WHERE id = ?').run(bkk('2027-01-03', '10:00'), r.id);
  rent('7801', d('2027-01-04'), '6.1.27', 2, '+66 81 000 9001');
  rent('7802', d('2027-01-06'), '9.1.27', 3, '+66 81 000 9001');
  // Заявки нет, но с ботом переписывался по метке jetmobility.org
  chat('66800009002', 'jetmobility');
  rent('7803', d('2027-01-05'), '7.1.27', 2, '+66 81 000 9002');
  // Переписка без источника; телефона нет; бот этого человека не знает
  chat('66800009003', null);
  rent('7804', d('2027-01-05'), '7.1.27', 2, '+66 81 000 9003');
  rent('7805', d('2027-01-05'), '7.1.27', 2, '');
  rent('7806', d('2027-01-05'), '7.1.27', 2, '+66 81 000 9004');
  invalidateCrm?.();
  const s = await siteShift(Date.parse(bkk('2027-02-10', '12:00')));
  const jan = s.months.find((x) => x.month === '2027-01');
  assert.equal(jan.total, 6);
  assert.deepEqual({ old: jan.by.old, new: jan.by.new, direct: jan.by.direct, unknown: jan.by.unknown }, { old: 2, new: 1, direct: 1, unknown: 2 });
  assert.equal(jan.full, true);
  assert.equal(jan.verdict, 'unsure', '2 из 6 — ровно треть, но неизвестных двое');
  assert.deepEqual(jan.unknown.map((x) => x.plate).sort(), ['7804', '7805']);
  assert.equal(s.state, 'wait');
});

test('два полных месяца подряд — готовим, три — можно; текущий месяц и декабрь 2026 не в счёт', async () => {
  // Февраль и март: только прямые клиенты
  for (const [i, iso] of ['2027-02-05', '2027-02-08', '2027-03-04', '2027-04-05', '2026-12-10'].entries()) rent(`79${10 + i}`, d(iso), `${Number(iso.slice(8)) + 2}.${Number(iso.slice(5, 7))}.${iso.slice(2, 4)}`, 2, `+66 81 000 95${10 + i}`);
  invalidateCrm?.();
  const at = async (iso) => { const s = await siteShift(Date.parse(bkk(iso, '12:00'))); return [s.streak, s.state]; };
  assert.deepEqual(await at('2027-03-20'), [1, 'wait']);
  assert.deepEqual(await at('2027-04-20'), [2, 'prepare']);
  assert.deepEqual(await at('2027-05-20'), [3, 'ready']);
  const s = await siteShift(Date.parse(bkk('2027-04-20', '12:00')));
  assert.equal(s.months.find((x) => x.month === '2026-12').full, false);
  assert.equal(s.months.find((x) => x.month === '2027-04').full, false);
});
