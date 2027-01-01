// 🧾 Расход сотрудника (решение владельца 01.01.2027, порог 0): записываем сразу, машину и работы спрашиваем обязательно,
// о каждом расходе владелец получает чек с кнопками. Данные выдуманные, Telegram и ИИ поддельные
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import sharp from 'sharp';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Рабочий день: ночью сотрудникам не пишем, а тест должен проходить в любое время суток
mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-03-10T11:00:00+07:00') });
const MIN = 60000;
const tg = [], edits = [], keys = [];
let tgDown = false;
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8'), method = req.url.split('/').pop();
    const field = (n) => new RegExp(`name="${n}"\\r\\n\\r\\n([\\s\\S]*?)\\r\\n--`).exec(raw)?.[1];
    const body = method === 'sendPhoto' ? { chat_id: field('chat_id'), text: field('caption'), photo: true, reply_markup: JSON.parse(field('reply_markup') || 'null') } : JSON.parse(raw || '{}');
    if (tgDown) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error_code: 400, description: 'down' })); return; }
    if (/^send/.test(method)) tg.push(body);
    if (/^editMessage(?:Text|Caption)/.test(method)) edits.push({ ...body, method });
    if (method === 'editMessageReplyMarkup') keys.push(body);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: { message_id: 100 + tg.length } }));
  });
});
await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
after(() => { server.closeAllConnections(); server.close(); });
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${server.address().port}`;
process.env.ANTHROPIC_API_KEY = 'key-test';
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9';

await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const access = await import('../src/access.js');
const ap = await import('../src/autopilot.js');
const ev = await import('../src/apEvents.js');
const { setLink } = await import('../src/apRegistry.js');
const alerts = await import('../src/apAlerts.js');
const staff = await import('../src/apStaff.js');
const cash = await import('../src/apCash.js');
const exp = await import('../src/apExpense.js');
const ops = await import('../src/operations.js');
const journal = await import('../src/journal/journal.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { invalidateFleet } = await import('../src/fleet.js');
const { logClientIn } = await import('../src/botChats.js');

const BOSS = { email: 'owner@example.com', name: 'Owner Test', role: 'admin', roleId: 'owner', perms: [] };
const add = (name, roleId, whatsapp, more = {}) => access.saveStaff({ name, email: `${name.toLowerCase().replace(/\W+/g, '')}@example.com`, roleId, whatsapp, active: true, ...more }, 'test', { isAdminEmail: () => false });
const owner = add('Owner Test', 'owner', '66800000001', { telegramId: '700001' });
add('Bee Courier', 'courier', '66800000002');
add('Jay Manager', 'manager', '66800000003');
add('Fay Desk', 'finance', '66800000005');
const BEE = '66800000002', JAY = '66800000003', FAY = '66800000005', OWNER = '66800000001';
for (const [plate, brand, model] of [['8311', 'Honda', 'ADV 350'], ['8312', 'Honda', 'ADV 350'], ['8313', 'Yamaha', 'Tracer 9 GT'], ['8314', 'Honda', 'CBR500R']]) saveVehicle({ plate, type: 'scooter', brand, model, clientModel: `${brand} ${model}` }, BOSS.email);
invalidateFleet();
const GROUP = '120363000000000009@g.us';
setLink(() => ({ connected: true, group: GROUP, me: '66800000099' }));
const sent = [];
staff.setStaffSend(async (to, text, quote) => { sent.push({ to, text, quote }); return `BOT${sent.length}`; });
cash.setCashReact(async () => {});
ap.setRecipients([String(owner.id)], BOSS);
ap.setModule('receipts', true, BOSS);
await cash.cashTick(Date.now());

const skip = (ms) => mock.timers.setTime(Date.now() + ms);
const tick = async (min = 1) => { skip(min * MIN); await cash.cashTick(Date.now()); };
let n = 0;
const write = (author, text, quotedId = null) => {
  n += 1; skip(MIN);
  journal.storeMessage({ id: `E${n}`, source: 'live', ts: new Date().toISOString(), author, authorName: 'Test', text, mediaCount: 0, quotedId });
  return `E${n}`;
};
const photoOf = async (id) => {
  journal.saveMedia(id, await sharp({ create: { width: 60, height: 40, channels: 3, background: '#432' } }).jpeg().toBuffer(), 'image/jpeg');
  return [db.raw.prepare('SELECT id FROM wa_media WHERE message_id = ?').get(id).id];
};
/** Счетовод прочитал сообщение: расход amount */
const spend = (id, amount, category, note = '', more = {}, photos = []) => {
  const m = db.raw.prepare('SELECT * FROM wa_messages WHERE id = ?').get(id);
  const move = { from: 'staff', fromName: '', to: 'expense', toName: '', amount: String(amount), currency: 'THB', method: 'cash', purpose: 'other', plate: '', category, note, ...more };
  db.raw.prepare(`INSERT INTO fin_ai (message_id, ts, author, author_name, kind, text, status, result, photo_ids, created_at, updated_at) VALUES (?, ?, ?, 'Test', ?, ?, 'done', ?, ?, ?, ?)`)
    .run(id, m.ts, m.author, m.kind, m.text, JSON.stringify({ relevant: true, moves: [move], balances: [] }), JSON.stringify(photos), m.ts, new Date(Date.now() + 1).toISOString());
  skip(1000);
};
const row = (id) => db.raw.prepare("SELECT * FROM ap_cash WHERE message_id = ? AND kind = 'expense'").get(id);
const data = (id) => JSON.parse(row(id).data);
const entry = (id) => db.raw.prepare('SELECT * FROM expenses WHERE id = ?').get(Number(String(row(id).ref).split(':')[1]));
const all = () => db.raw.prepare('SELECT * FROM expenses WHERE deleted_at IS NULL ORDER BY id').all();
const press = (act, id) => alerts.alertsCallback({ id: 'q', from: { id: 700001 }, message: { chat: { id: 700001 }, message_id: 1 } }, `cash:0:${act}:${row(id).id}`);
const buttons = (m) => m.reply_markup.inline_keyboard.flat().map((b) => b.text);

test('сразу видно, что понятно без вопроса: работа названа, номер или единственная модель; слова об оплате — не ответ', () => {
  for (const t of ['paid 450 for a lamp', 'замена масла', 'ТО', 'new tires', 'parking at the pier', 'เปลี่ยนน้ำมันเครื่อง']) assert.equal(exp.saysWork(t), true, t);
  for (const t of ['paid 1200 for repair', 'ремонт', 'repairr 7032', 'оплатил 500 бат за Honda ADV 350', 'receipt', 'ค่าซ่อมรถ 500 บาท', 'paid for the bike', 'то и это', 'repair by Andrey']) assert.equal(exp.saysWork(t), false, t);
  assert.equal(exp.carSaid('oil for tracer').car.plate, '8313', 'такая модель одна');
  assert.deepEqual(exp.carSaid('oil for adv 350').options.sort(), ['8311', '8312'], 'две — спросим номер');
  assert.equal(exp.carSaid('fuel 300').car, null);
});

test('всё сказано: записано без вопросов, владельцу пришёл чек с кнопками; «Ок» закрывает', async () => {
  const id = write(JAY, 'oil change 8314, 450');
  spend(id, 450, 'repair', 'замена масла', { plate: '8314' }, await photoOf(id));
  await tick();
  assert.deepEqual([entry(id).thb, entry(id).plate, entry(id).by_name], [450, '8314', 'Jay Manager']);
  assert.equal(sent.length, 0);
  assert.equal(tg.length, 1);
  assert.equal(tg[0].photo, true);
  assert.match(tg[0].text, /Расход 450 ฿<\/b>: ремонт, Honda CBR500R 8314/);
  assert.match(tg[0].text, /замена масла/);
  assert.match(tg[0].text, /Jay Manager, наличными\. Записано в «Финансы»/);
  assert.deepEqual(buttons(tg[0]).slice(0, 2), ['👍 Ок', 'Спросить, за что']);
  await press('seen', id);
  assert.match(JSON.stringify(keys.at(-1).reply_markup), /✅ Owner Test/);
  await tick(5);
  assert.equal(tg.length, 1, 'второй раз не пишем');
});

test('ничего не сказано: вопрос один, в группе цитатой; владельцу — через полчаса с пометкой, ответ обновляет сообщение', async () => {
  const before = tg.length;
  const id = write(BEE, 'paid 700 repair');
  spend(id, 700, 'repair', 'ремонт');
  await tick();
  assert.equal(entry(id).thb, 700, 'запись не ждёт ответа');
  assert.equal(sent.length, 0, 'номер часто дописывают следом: две минуты ждём');
  await tick(2);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, GROUP);
  assert.equal(sent[0].quote.id, id);
  await tick(5);
  assert.equal(tg.length, before);
  await tick(25);
  assert.equal(tg.length, before + 1);
  assert.match(tg.at(-1).text, /❓ Спросил: за что и какая машина\. Ответа пока нет/);
  write(BEE, 'dont know yet', 'BOT1');
  await tick();
  assert.equal(row(id).state, 'ask', '«не знаю» — не ответ');
  write(BEE, 'brake pads, tracer', 'BOT1');
  await tick();
  assert.equal(row(id).state, 'ok');
  assert.equal(entry(id).plate, '8313');
  assert.match(entry(id).note, /brake pads/);
  assert.match(edits.at(-1).text, /Yamaha Tracer 9 GT 8313/);
  assert.match(edits.at(-1).text, /💬 Bee Courier: .*brake pads/);
  assert.doesNotMatch(edits.at(-1).text, /❓/);
  assert.equal(sent.length, 1);
});

test('две одинаковые модели: в вопросе номера на выбор; номер следом за сообщением — вопроса нет', async () => {
  const before = sent.length;
  const a = write(JAY, 'fuel for adv 350 - 300');
  spend(a, 300, 'fuel', 'топливо');
  await tick(3);
  assert.equal(sent.length, before + 1);
  assert.match(sent.at(-1).text, /which vehicle\? Write the number\. We have 831[12], 831[12]/);
  write(JAY, '8312');
  await tick();
  assert.equal(entry(a).plate, '8312');
  const b = write(JAY, 'fuel 220');
  spend(b, 220, 'fuel', 'топливо');
  write(JAY, '8311');
  await tick(3);
  assert.equal(entry(b).plate, '8311');
  assert.equal(sent.length, before + 1);
});

test('«прочее»: «no» — не за машину; другое число в ответе — это новый расход', async () => {
  const a = write(BEE, 'paid 640');
  spend(a, 640, 'other');
  await tick(3);
  assert.match(sent.at(-1).text, /What was 640 ฿ for, and which vehicle\?.*Not for a vehicle\? Write «no»/s);
  write(BEE, 'also paid 90 baht for water');
  await tick();
  assert.equal(row(a).state, 'ask');
  write(BEE, 'no, printer paper for the office', `BOT${sent.length}`);
  await tick();
  assert.deepEqual([row(a).state, entry(a).plate, entry(a).no_car], ['ok', null, 'company']);
  assert.match(entry(a).note, /printer paper/);
});

test('переписка с ботом уже есть — вопрос лично, не в группу; ответ там же', async () => {
  logClientIn({ channel: 'whatsapp', key: `wa:${BEE}`, address: `${BEE}@s.whatsapp.net`, phone: BEE, text: 'hi', name: 'Bee' });
  const id = write(BEE, 'repair 1500');
  spend(id, 1500, 'repair', 'ремонт');
  await tick(3);
  assert.equal(sent.at(-1).to, `${BEE}@s.whatsapp.net`);
  assert.match(sent.at(-1).text, /«repair 1500»[\s\S]*which vehicle and what was done/);
  const replies = [], count = sent.length;
  const direct = (text, more = {}) => staff.staffDirect({ key: `wa:${BEE}`, jid: `${BEE}@s.whatsapp.net`, phone: BEE, name: 'Bee' }, { id: `D${n += 1}`, text, ...more }, { kind: 'staff', name: 'Bee Courier' }, { reply: async (t) => { replies.push(t); return `R${replies.length}`; }, now: Date.now() });
  assert.equal(await direct('ok'), false, '«ок» — не ответ');
  assert.equal(await direct('8311, new front tyre', { quotedId: `BOT${count}` }), true);
  assert.match(replies.at(-1), /Recorded the expense: 1\s?500 ฿, Honda ADV 350 #8311/);
  assert.deepEqual([row(id).state, entry(id).plate], ['ok', '8311']);
  assert.match(entry(id).note, /new front tyre/);
});

test('«Спросить, за что»: вопрос сотруднику, ответ приходит владельцу новым сообщением и в пояснение', async () => {
  const id = write(JAY, 'fuel 8313 999');
  spend(id, 999, 'fuel', 'топливо', { plate: '8313' });
  await tick();
  const was = tg.length, asked = sent.length;
  await press('why', id);
  assert.equal(sent.length, asked + 1);
  assert.match(sent.at(-1).text, /999 ฿, fuel, Yamaha Tracer 9 GT #8313: what exactly was it for\? The owner asks/);
  assert.match(JSON.stringify(keys.at(-1).reply_markup), /⏳ Спросил: Jay Manager/);
  await press('why', id);
  assert.equal(sent.length, asked + 1, 'второй раз не спрашиваем');
  write(JAY, 'full tank before delivery to Khao Lak', `BOT${sent.length}`);
  await tick();
  assert.equal(tg.length, was + 1);
  assert.match(tg.at(-1).text, /^💬 <b>Расход 999 ฿/);
  assert.match(tg.at(-1).text, /full tank before delivery/);
  assert.match(entry(id).note, /full tank/);
  assert.equal(row(id).state, 'ok');
});

test('порог: меньше — записано, но владельцу не пишем; свой расход владельцу не присылаем', async () => {
  assert.equal(ap.expenseFrom(), 0);
  ap.setExpenseFrom('1 000', BOSS);
  const was = tg.length;
  const small = write(JAY, 'fuel 8311 150');
  spend(small, 150, 'fuel', 'топливо', { plate: '8311' });
  await tick();
  assert.equal(entry(small).thb, 150);
  assert.equal(tg.length, was);
  ap.setExpenseFrom(0, BOSS);
  await tick();
  assert.equal(tg.length, was, 'прошлые не досылаем');
  const own = write(OWNER, 'интернет 890');
  spend(own, 890, 'it', 'интернет', { fromName: 'Owner Test' });
  await tick();
  assert.equal(entry(own).thb, 890);
  assert.equal(tg.length, was);
  for (const bad of [-1, 'много', 2.5, 5000000]) assert.throws(() => ap.setExpenseFrom(bad, BOSS), /bad_sum/);
});

test('номер узнали из ответа, а расход уже внёс человек — наш убираем; два бака в разные дни — два расхода', async () => {
  const id = write(JAY, 'paid 2300 repair');
  spend(id, 2300, 'repair', 'ремонт');
  await tick(3);
  const ours = entry(id).id;
  await ops.addExpense({ amount: '2300', currency: 'THB', category: 'repair', method: 'cash', vehicleId: db.raw.prepare("SELECT id FROM fleet_vehicles WHERE plate = '8314'").get().id, note: 'chain', quiet: true }, { email: 'fay@example.com', name: 'Fay Desk' });
  write(JAY, '8314 new chain', `BOT${sent.length}`);
  await tick();
  assert.match(row(id).ref, /^twin:/);
  assert.ok(db.raw.prepare('SELECT deleted_at FROM expenses WHERE id = ?').get(ours).deleted_at);
  assert.equal(all().filter((e) => e.thb === 2300).length, 1);
  const a = write(BEE, 'fuel 8312 410');
  spend(a, 410, 'fuel', 'топливо', { plate: '8312' });
  await tick();
  skip(26 * 60 * MIN);
  const b = write(BEE, 'fuel 8312 410');
  spend(b, 410, 'fuel', 'топливо', { plate: '8312' });
  await tick();
  assert.equal(all().filter((e) => e.thb === 410).length, 2);
});

test('бухгалтера не спрашиваем; молчит сотрудник — назавтра строка на пульте, «Убрать расход» удаляет запись', async () => {
  const asked = sent.length;
  const fay = write(FAY, 'repair 3100');
  spend(fay, 3100, 'repair', 'ремонт');
  await tick(3);
  assert.equal(row(fay).state, 'ok');
  assert.equal(sent.length, asked);
  assert.match(tg.at(-1).text, /❓ Не сказано: за что и какая машина/);
  const id = write(JAY, 'repair 4200');
  spend(id, 4200, 'repair', 'ремонт');
  await tick(3);
  assert.equal(sent.length, asked + 1);
  await tick(3 * 60);
  assert.equal(sent.length, asked + 1, 'больше не пишем');
  skip(21 * 60 * MIN);
  await tick();
  const e = ev.liveEvents().find((x) => x.key === `cash:exp:${row(id).id}`);
  assert.match(e.text, /Расход записан\. Не знаем: за что, какая машина/);
  assert.equal(e.data.acts[0].label, 'Убрать расход');
  const { actions } = await import('../src/apRegistry.js');
  assert.match(await actions.get('cash')({ event: e, value: `skip:${row(id).id}`, who: { name: 'Owner Test' } }), /Убрал расход/);
  assert.ok(entry(id).deleted_at);
  assert.equal(ev.liveEvents().some((x) => x.key === e.key), false);
});

test('поправили в портале: машину поставили — спрашиваем только остаток; удалили — вопрос снят', async () => {
  const a = write(JAY, 'repair 5200');
  spend(a, 5200, 'repair', 'ремонт');
  await tick(1);
  db.raw.prepare("UPDATE expenses SET plate = '8314', vehicle_id = (SELECT id FROM fleet_vehicles WHERE plate = '8314') WHERE id = ?").run(entry(a).id);
  await tick(2);
  assert.match(sent.at(-1).text, /CBR500R #8314: what was done/);
  ops.dropExpenseById(entry(a).id, BOSS);
  await tick();
  assert.equal(row(a).state, 'off');
});

test('Telegram недоступен — повторяем, но не бесконечно; запись от этого не страдает', async () => {
  tgDown = true;
  const id = write(JAY, 'fuel 8314 777');
  spend(id, 777, 'fuel', 'топливо', { plate: '8314' });
  const error = mock.method(console, 'error', () => {});
  for (let i = 0; i < 8; i += 1) await tick();
  error.mock.restore();
  assert.equal(entry(id).thb, 777);
  assert.equal(data(id).notice, 'failed');
  tgDown = false;
});

test('порог меняет только владелец или админ, опечатка в сумме не проходит', async () => {
  const save = (value, staff = owner) => { try { return ap.setExpenseFrom(value, { ...staff, roleId: staff.role }); } catch (err) { return err.code; } };
  for (const bad of ['', 'abc', -1, 1.5, 2000000, null]) assert.equal(save(bad), 'bad_sum', String(bad));
  save(700); assert.equal(ap.expenseFrom(), 700);
  save('0'); assert.equal(ap.expenseFrom(), 0);
});
