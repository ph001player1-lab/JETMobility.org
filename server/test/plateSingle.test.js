// 🔎 Номера из отчёта нет в парке, а такая модель одна — Аналитик ставит эту машину сам; автор ответил номером машины —
// второй раз не спрашивает (решение владельца 26.12). WhatsApp-бот и ИИ — подставные, данные выдуманные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
const sent = [];
let wid = 0;
const stub = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (c) => { raw += c; });
  rq.on('end', () => {
    const id = `ps${++wid}`;
    if (rq.url === '/send') sent.push({ ...JSON.parse(raw || '{}'), id });
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify({ id }));
  });
});
await new Promise((ok) => stub.listen(0, '127.0.0.1', ok));
process.env.INTERNAL_SECRET = 'test';
process.env.WABOT_URL = `http://127.0.0.1:${stub.address().port}`;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_API_KEY_ANALYST;
after(() => stub.close());

const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const journal = await import('../src/journal/journal.js');
const an = await import('../src/analyst.js');
const aq = await import('../src/analystQuestions.js');
const { plateNow } = await import('../src/analystPlates.js');
const { recordOf, checkObserver, recheckMessage } = await import('../src/analystObserver.js');
const { contextOf } = await import('../src/groupReader.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { invalidateStatuses } = await import('../src/vehicleStatus.js');

db.setSetting('wabot_settings', JSON.stringify({ eventsGroup: '609@g.us' }));
db.setSetting('analyst.dry', '0');
db.setSetting('analyst.dry_exit', '1');

const DAY = 864e5;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const day = (k) => new Date(now + 7 * 3600e3 + k * DAY).toISOString().slice(0, 10);
const dot = (d) => `${d.slice(8)}.${d.slice(5, 7)}.${d.slice(2, 4)}`;
const admin = { email: 'admin@test', name: 'Admin', role: 'admin' };
const AUTHOR = '66800000609';
const fresh = () => { invalidateFleet(); invalidateStatuses(); };
const about = (id) => sent.filter((s) => s.quoted?.id === id);
let n = 0;
const msg = (text, extra = {}) => {
  const id = `T609_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(now - 10 * 60e3), author: AUTHOR, authorName: 'Test Writer', text, mediaCount: 0, ...extra });
  fresh();
  return id;
};
const row = (id) => db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
const plateOf = (id) => recordOf(row(id)).main[0] || null;
const action = (id, state = 'applied') => db.raw.prepare('SELECT * FROM analyst_actions WHERE target = ? AND state = ? ORDER BY id DESC').get(`msg:${id}`, state);
const booking = (car, from, to, phone) => `Booking & delivery\n\n${car}\n\nFrom: ${dot(day(from))}\nTo: ${dot(day(to))}\n${to - from + 1} days\n\nRent: 9,000 thb\nDeposit: 5,000 thb\n\nContact: ${phone}`;
const car = (plate, brand, model, extra = {}) => saveVehicle({ plate, type: 'car', brand, model, clientModel: `${brand} ${model}`, ...extra }, admin.email);
const answer = (to, text, at = Date.now() + 1000) => journal.storeMessage({ id: `T609_a${++n}`, source: 'live', ts: iso(at), author: AUTHOR, authorName: 'Test Writer', text, mediaCount: 0, quotedId: to });

car('6093', 'Honda', 'CR-V', { color: 'White' });
car('6101', 'Haval', 'Jolion');
car('6102', 'Haval', 'Jolion');
car('6200', 'Hyundai', 'Staria');
const veloz = car('6300', 'Toyota', 'Veloz');
fresh();

test('номера нет в парке, такая модель одна и свободна — ставит сам, автора не спрашивает; «Отменить» возвращает навсегда', async () => {
  sent.length = 0;
  const id = msg(booking('Honda CR-V #6909', 20, 25, '+66 80 000 6091'));
  await an.scanAnalyst(now);
  await aq.scanQuestions(now);
  assert.equal(plateOf(id), '6093');
  assert.equal(about(id).length, 0);
  const a = action(id);
  assert.equal(a.rule, 'plate_typo');
  const { typo } = JSON.parse(a.data);
  assert.deepEqual([typo.was, typo.now, typo.single, typo.why], ['6909', '6093', true, ['model', 'single']]);
  await an.undoAction(a.id, admin);
  assert.equal(plateOf(id), '6909');
  await an.scanAnalyst(now);
  assert.equal(await plateNow(id, an.proposeNow, now), false);
  assert.equal(plateOf(id), '6909', 'отменили — больше не навязывает');
  db.raw.prepare("UPDATE wa_messages SET status = 'ignored' WHERE id = ?").run(id);
  fresh();
});

test('отчёт противоречит — не ставит: машин несколько, другой цвет, занята другим клиентом, возврат без аренды', async () => {
  const tryIt = async (text) => { const id = msg(text); const ok = await plateNow(id, an.proposeNow, now); const p = plateOf(id); db.raw.prepare("UPDATE wa_messages SET status = 'ignored' WHERE id = ?").run(id); fresh(); return [ok, p]; };
  assert.deepEqual(await tryIt(booking('Haval Jolion #6990', 20, 25, '+66 80 000 6092')), [false, '6990']);
  assert.deepEqual(await tryIt(booking('Honda CR-V black #6909', 20, 25, '+66 80 000 6092')), [false, '6909']);
  assert.deepEqual(await tryIt(`Accepted\nHonda CR-V #6909\nMileage: 21000\nContact: +66 80 000 6092`), [false, '6909']);
  const busy = msg(booking('Honda CR-V #6093', 40, 50, '+66 80 000 6093'));
  assert.deepEqual(await tryIt(booking('Honda CR-V #6909', 45, 55, '+66 80 000 6094')), [false, '6909'], 'на эти дни бронь другого клиента');
  // Выдача тому же клиенту по его брони — номер просто написали с ошибкой
  const own = msg(`Rented\nHonda CR-V #6909\nFrom: ${dot(day(40))}\nTo: ${dot(day(50))}\nContact: +66 80 000 6093`);
  assert.equal(await plateNow(own, an.proposeNow, now), true);
  assert.deepEqual(JSON.parse(action(own).data).typo.why, ['model', 'single', 'client']);
  for (const id of [busy, own]) db.raw.prepare("UPDATE wa_messages SET status = 'ignored' WHERE id = ?").run(id);
  fresh();
});

test('автор ответил «#6093?» — записывает сразу, второго вопроса нет; ИИ номер из текста обратно не вернёт', async () => {
  sent.length = 0;
  // Машина на эти дни занята — сам не ставит, спрашивает
  const busy = msg(booking('Honda CR-V #6093', 60, 63, '+66 80 000 6095'));
  const id = msg(booking('Honda CR-V #6909', 62, 70, '+66 80 000 6096'));
  await an.scanAnalyst(now);
  await aq.scanQuestions(now);
  assert.equal(about(id).length, 1);
  const [ask] = about(id);
  assert.match(ask.text, /#6909 is not in our fleet/);
  sent.length = 0;
  answer(ask.id, '#6093?');
  await aq.scanQuestions(Date.now() + 2000);
  assert.equal(plateOf(id), '6093');
  assert.equal(JSON.parse(action(id).data).typo.said, true);
  assert.equal(JSON.parse(db.raw.prepare('SELECT data FROM analyst_questions WHERE key = ?').get(`msg:${id}`).data).result, 'plate');

  // ИИ перечитывает отчёт: номер — как в тексте, зато залог исправляет
  assert.ok(contextOf(row(id), { now }).some((x) => /#6909 in the text is the author's mistake: the vehicle is #6093/.test(x)));
  recheckMessage(id);
  const asks = [];
  const r = recordOf(row(id));
  const out = await checkObserver({ now, ids: [id], propose: an.proposeNow, askNow: async (h) => asks.push(h), askAuthor: async (m, q) => { asks.push(q); return true; },
    ask: async () => [{ id: 'M1', verdict: 'fix', kind: 'booking', plate: '6909', plateFrom: '', plateTo: '', from: r.dFrom, to: r.dTo, parts: [], deposit: '', rent: '', delivery: '', km: '', fuel: '',
      action: 'ask', question: 'Which vehicle is #6909?', confidence: 65, why: 'номера нет в парке' }] });
  assert.equal(out.checked, 1);
  assert.deepEqual(asks, []);
  assert.equal(plateOf(id), '6093');
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM analyst_hypotheses WHERE target = ? AND state = 'open'").get(`msg:${id}`).n, 0);
  await an.scanAnalyst(now);
  await aq.scanQuestions(Date.now() + 4000);
  assert.equal(sent.filter((s) => /6909/.test(s.text)).length, 0, 'второй раз не спрашивает');
  for (const x of [busy, id]) db.raw.prepare("UPDATE wa_messages SET status = 'ignored' WHERE id = ?").run(x);
  fresh();
});

test('ответ не о номере машины парка или о машине другой модели — сам не записывает', async () => {
  const amend = async (text) => {
    const id = msg(booking('Haval Jolion #6990', 20, 25, '+66 80 000 6097'));
    journal.amendReport(id, text);
    const ok = await plateNow(id, an.proposeNow, now);
    const p = plateOf(id);
    db.raw.prepare("UPDATE wa_messages SET status = 'ignored' WHERE id = ?").run(id);
    fresh();
    return [ok, p];
  };
  assert.deepEqual(await amend('6102 sorry'), [true, '6102']);
  assert.deepEqual(await amend('#6093'), [false, '6990'], 'это CR-V, а не Jolion');
  assert.deepEqual(await amend('6101 or 6102'), [false, '6990']);
  assert.deepEqual(await amend('client pays 6102 thb'), [false, '6990']);
  assert.deepEqual(await amend('It has a new plate, old plate #6101'), [false, '6990'], 'сменили номер — отдельный вопрос');
});

test('номер от машины другой модели, автор ответил верным — записывает сразу', async () => {
  const id = msg(booking('Haval Jolion #6093', 80, 85, '+66 80 000 6098'));
  journal.amendReport(id, '#6101');
  assert.equal(await plateNow(id, an.proposeNow, now), true);
  assert.equal(plateOf(id), '6101');
  db.raw.prepare("UPDATE wa_messages SET status = 'ignored' WHERE id = ?").run(id);
  fresh();
});

test('совсем другой номер: у второго клиента тот же — машину ставит, но спрашивает, не сменили ли номер', async () => {
  const changes = () => db.raw.prepare("SELECT data FROM analyst_hypotheses WHERE rule = 'fleet_plate'").all().map((h) => JSON.parse(h.data)).filter((d) => d.newPlate === '8145');
  const one = msg(booking('Toyota Veloz #8145', 20, 22, '+66 80 000 6081'));
  await an.scanAnalyst(now);
  await an.scanAnalyst(now);
  assert.equal(plateOf(one), '6300');
  assert.equal(changes().length, 0, 'первый раз — просто ошибка');
  const two = msg(booking('Toyota Veloz #8145', 30, 32, '+66 80 000 6082'));
  await an.scanAnalyst(now);
  await an.scanAnalyst(now);
  assert.equal(plateOf(two), '6300');
  assert.equal(changes().length, 1);
  assert.equal(changes()[0].vehicleId, veloz.id);
});

test('сообщение потом исправили в WhatsApp, а номер остался прежним — ставит ту же машину снова', async () => {
  const text = booking('Hyundai Staria #6020', 20, 25, '+66 80 000 6099');
  const id = msg(text);
  assert.equal(await plateNow(id, an.proposeNow, now), true);
  assert.equal(plateOf(id), '6200');
  journal.editMessage(id, text.replace('9,000', '9,500'));
  fresh();
  assert.equal(plateOf(id), '6020');
  assert.equal(await plateNow(id, an.proposeNow, now), true);
  assert.equal(plateOf(id), '6200');
  // Человек отменил, а сообщение правят ещё раз — не навязывает
  await an.undoAction(action(id).id, admin);
  db.raw.prepare('UPDATE wa_messages SET wa_edit_at = ? WHERE id = ?').run(iso(now + 5000), id);
  fresh();
  await an.scanAnalyst(now);
  assert.equal(plateOf(id), '6020');
  db.raw.prepare("UPDATE wa_messages SET status = 'ignored' WHERE id = ?").run(id);
  fresh();
});
