// Заявка ↔ бронь или аренда, оформленная не из заявки: сам по телефону и нику, вопрос по имени, ручная
// привязка и отвязка, этап и «Просил → взял», ⚠ «Техника не привязана». Предложения Продажника по
// правилам «нужен ли ответ». Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/documents.js');
const journal = await import('../src/journal/journal.js');
const links = await import('../src/requestLinks.js');
const deals = await import('../src/requestDeals.js');
const jobs = await import('../src/teamJobs.js');
const { salesTools } = await import('../src/councilSales.js');
const { dashboardTranslator } = await import('../src/dashboardTexts.js');

const run = (sql, ...args) => db.raw.prepare(sql).run(...args);
const admin = { email: 'admin@test.dev', name: 'Test Admin', role: 'admin' };
const lena = { email: 'lena@test.dev', name: 'Test Lena', role: 'manager' };
const HOUR = 3600e3;
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();

function request(data, createdMs = now - 5 * HOUR) {
  const id = db.createRequest({ channel: 'whatsapp', vehicleType: 'bike', ...data }).id;
  run("UPDATE requests SET created_at = ?, status = 'taken', taken_by_id = ?, taken_by_name = ?, taken_at = ? WHERE id = ?",
    iso(createdMs), `portal:${lena.email}`, lena.name, iso(createdMs + 600e3), id);
  return id;
}

let n = 0;
const report = (text, ms = now - HOUR) => {
  const id = `T269_${++n}`;
  journal.storeMessage({ id, source: 'live', ts: iso(ms), author: '66800000009', authorName: 'Test Writer', text, mediaCount: 0 });
  return db.raw.prepare('SELECT id FROM wa_messages WHERE id = ?').get(id)?.id;
};
const RENT = (plate, contact) => `RENT\n\nHonda ADV 350 #${plate}\n\nDate: 10.12.26\nReturn: 17.12.26\nDay: 7\nContact: ${contact}`;

// Ответы маршрутов без HTTP-сервера
function fakeRes() {
  return { statusCode: 0, body: null, headers: {}, setHeader(k, v) { this.headers[k] = v; }, writeHead(s) { this.statusCode = s; return this; },
    end(b) { this.body = b ? JSON.parse(String(b)) : null; } };
}
const jsonReq = (obj) => {
  const buf = Buffer.from(JSON.stringify(obj));
  return { headers: { 'content-type': 'application/json', 'content-length': String(buf.length) }, async *[Symbol.asyncIterator]() { yield buf; },
    on(ev, fn) { if (ev === 'data') fn(buf); if (ev === 'end') fn(); return this; } };
};

test('отчёт RENT в группе с телефоном клиента — привязывается к его заявке сам; этап «Аренда», видно «просил → взял»', async () => {
  const id = request({ clientName: 'Test Ivan', clientPhone: '+66 81 222 3301', model: 'Honda Click 160' });
  const other = request({ clientName: 'Test Other', clientPhone: '+66 81 222 3399', model: 'Honda PCX' });
  const msg = report(RENT('9601', '+66 81 222 3301'));
  assert.ok(msg, 'report stored');
  const out = await links.scanRequestLinks(now);
  assert.equal(out.linked, 1);
  const l = links.linksByRequest().get(id);
  assert.equal(l.length, 1);
  assert.equal(l[0].ref, `group:${msg}`);
  assert.equal(l[0].kind, 'rent');
  assert.equal(l[0].plate, '9601');
  assert.equal(l[0].how, 'phone');
  assert.equal(links.linksByRequest().get(other), undefined);
  const r = db.getRequest(id);
  const d = deals.dealOf(r, await deals.dealContext());
  assert.equal(d.linked.ref, `group:${msg}`);
  assert.ok(['rent', 'done'].includes(d.stage));
  assert.deepEqual(d.swap, { asked: 'Honda Click 160', took: 'Honda ADV 350' });
  assert.equal(d.unlinked, false);
  // В истории заявки — запись «привязано» от портала
  const note = db.raw.prepare("SELECT * FROM request_notes WHERE request_id = ? AND kind = 'link'").get(id);
  assert.match(note.text, /^rent\|.*9601.*\|phone$/);
  assert.equal(note.by_name, '@auto');
  // Второй обход — ничего нового
  assert.deepEqual(await links.scanRequestLinks(now), { linked: 0, asked: 0 });
});

test('бронь портала с ником Telegram — привязка по нику; бронь, сделанная из самой заявки, не трогается', async () => {
  const id = request({ channel: 'telegram', clientName: 'Test Nick', clientUsername: 'test_nick_rider', model: 'Yamaha NMAX' });
  run("INSERT INTO vehicle_events (plate_key, plate, kind, by_email, by_name, at, date_from, date_to, client_name) VALUES ('9602', '9602', 'reserve', 'lena@test.dev', 'Test Lena', ?, '2026-12-20', '2026-12-25', 'Test Nick @test_nick_rider')", iso(now - 30 * 60e3));
  const out = await links.scanRequestLinks(now);
  assert.equal(out.linked, 1);
  const l = links.linksByRequest().get(id);
  assert.equal(l[0].kind, 'booking');
  assert.equal(l[0].how, 'nick');
  assert.equal(deals.dealOf(db.getRequest(id), await deals.dealContext()).stage, 'booked');
});

test('совпало только имя — вопрос ведущему и ⚠; «Нет» снимает вопрос, «Да» привязывает', async () => {
  const id = request({ clientName: 'Test Olga Rider', model: 'Honda Click 160' });
  const msg = report(RENT('9603', 'Olga'), now - 40 * 60e3);
  const out = await links.scanRequestLinks(now);
  assert.equal(out.asked, 1);
  assert.equal(links.linksByRequest().get(id), undefined);
  const asks = links.asksByRequest().get(id);
  assert.equal(asks.length, 1);
  assert.equal(asks[0].ref, `group:${msg}`);
  const tx = dashboardTranslator('ru');
  const ctx = await deals.dealContext();
  const probs = links.requestLinkProblems(tx, [{ r: db.getRequest(id), d: deals.dealOf(db.getRequest(id), ctx) }], now);
  assert.equal(probs.length, 1);
  assert.equal(probs[0].code, 'req_link_ask');
  assert.equal(probs[0].dept, 'sales');
  // Ответ «Нет» — вопроса больше нет, повторный обход его не задаёт
  let res = fakeRes();
  await links.requestLinkSave(lena, jsonReq({ id, ref: `group:${msg}`, answer: 'no' }), res);
  assert.equal(res.body.ok, true);
  assert.equal(links.asksByRequest().get(id), undefined);
  assert.equal((await links.scanRequestLinks(now)).asked, 0);
  // Передумали: «Да» — привязали руками
  res = fakeRes();
  await links.requestLinkSave(lena, jsonReq({ id, ref: `group:${msg}`, answer: 'yes' }), res);
  assert.equal(links.linksByRequest().get(id)[0].how, 'name');
  // Отвязать — заметка «отвязано»
  res = fakeRes();
  await links.requestLinkSave(lena, jsonReq({ id, ref: `group:${msg}`, off: true }), res);
  assert.equal(links.linksByRequest().get(id), undefined);
  assert.ok(db.raw.prepare("SELECT 1 FROM request_notes WHERE request_id = ? AND kind = 'unlink'").get(id));
});

test('чужая заявка: привязать нельзя; бронь уже у другой заявки — 409', async () => {
  const id = request({ clientName: 'Test Pavel', model: 'Honda PCX' });
  const msg = report(RENT('9604', '+66 81 222 3404'), now - 20 * 60e3);
  const stranger = { email: 'kim@test.dev', name: 'Test Kim', role: 'manager' };
  await assert.rejects(links.requestLinkSave(stranger, jsonReq({ id, ref: `group:${msg}` }), fakeRes()), (e) => e.status === 403);
  await assert.rejects(links.requestLinkSave(lena, jsonReq({ id, ref: 'evil:1' }), fakeRes()), (e) => e.code === 'bad_ref');
  const res = fakeRes();
  await links.requestLinkSave(admin, jsonReq({ id, ref: `group:${msg}` }), res);
  assert.equal(links.linksByRequest().get(id)[0].how, 'manual');
  const second = request({ clientName: 'Test Pavel Two', model: 'Honda PCX' });
  await assert.rejects(links.requestLinkSave(admin, jsonReq({ id: second, ref: `group:${msg}` }), fakeRes()), (e) => e.status === 409);
  // Список «Уже оформлено»: своя бронь отмечена, совпавшие по телефону — первыми
  const list = fakeRes();
  await links.requestLinksRoute(admin, {}, list, new URL(`http://x/api/staff/requests/links?id=${id}`));
  const mine = list.body.list.find((x) => x.ref === `group:${msg}`);
  assert.equal(mine.linked, true);
  assert.equal(mine.src, 'group');
  const otherList = fakeRes();
  await links.requestLinksRoute(admin, {}, otherList, new URL(`http://x/api/staff/requests/links?id=${second}`));
  assert.equal(otherList.body.list.some((x) => x.ref === `group:${msg}`), false);
});

test('перенесли на «Аренда» руками без техники — «Техника не привязана», ⚠ только после 2 рабочих часов', async () => {
  const id = request({ clientName: 'Test Late', model: 'Honda Click 160' });
  const tx = dashboardTranslator('ru');
  // Ручной этап час назад (рабочее время не важно: считаем по workingMinutes)
  const at = now - HOUR;
  run('INSERT INTO request_stages (request_id, stage, stage_at, stage_by) VALUES (?, ?, ?, ?) ON CONFLICT(request_id) DO UPDATE SET stage = excluded.stage, stage_at = excluded.stage_at', id, 'rent', iso(at), lena.name);
  const d = deals.dealOf(db.getRequest(id), await deals.dealContext());
  assert.equal(d.stage, 'rent');
  assert.equal(d.unlinked, true);
  const later = links.requestLinkProblems(tx, [{ r: db.getRequest(id), d }], at + 3 * 24 * HOUR);
  assert.equal(later.length, 1);
  assert.equal(later[0].code, 'req_unlinked');
  assert.equal(links.requestLinkProblems(tx, [{ r: db.getRequest(id), d }], at + 60e3).length, 0);
});

test('сопоставление: разные телефоны — не тот же человек даже с тем же именем; имя латиницей и кириллицей', () => {
  assert.equal(links.sameName('Иван Петров', 'Ivan'), true);
  assert.equal(links.sameName('Test Anna', 'Test Maria'), false);
  const r = { client_name: 'Test Ivan', client_phone: '+66 81 222 3301', client_username: null };
  assert.equal(links.matchOf({ phone: '812223301', name: '', nick: '' }, r), 'phone');
  assert.equal(links.matchOf({ phone: '819999999', name: 'Test Ivan', nick: '' }, r), null);
  assert.equal(links.matchOf({ phone: '', name: 'Ivan', nick: '' }, r), 'name');
});

test('Продажник: читает заявку с перепиской и решениями проверки; предлагает правила — владелец применяет или отклоняет', async () => {
  const id = request({ clientName: 'Test Chat Client', clientPhone: '+66 81 222 3501', model: 'Honda Click 160' });
  run('INSERT INTO reply_checks (chat_key, request_id, at, needs_reply, moved, reason) VALUES (?, ?, ?, ?, ?, ?)', 'wa:66812223501', id, iso(now), 1, null, 'Клиент просит написать на второй номер');
  const agent = { id: 'head_sales', dept: 'sales' };
  const ceiling = { ...admin, aiCeiling: 'head_sales' };
  const tools = salesTools(agent, ceiling, admin);
  assert.deepEqual(tools.map((t) => t.name), ['request_chat', 'propose_reply_rules', 'sales_technique', 'propose_sales_technique']);
  assert.equal(salesTools({ id: 'head_mkt', dept: 'mkt' }, ceiling, admin).length, 0);
  const view = JSON.parse(await tools[0].run({ request: id }));
  assert.equal(view.request.number, id);
  assert.equal(view.replyChecks[0].decided, 'reply needed — group told');
  assert.match(view.rules.base, /30 working minutes/);
  assert.equal(JSON.stringify(view).includes('222 3501'), false, 'no client phone');
  assert.equal(JSON.stringify(view).includes('Test Chat Client'), false, 'no client name');
  assert.equal(JSON.parse(await tools[0].run({ request: 999999 })).error, 'not_found');
  // Предложение — ничего не меняет, пока не нажали «Применить»
  const p1 = JSON.parse(await tools[1].run({ text: 'Просьба написать на другой номер — это действие, ответ нужен.', reason: 'Разбор #72' }));
  assert.equal(p1.ok, true);
  assert.equal(jobs.botAdditions('client'), '');
  const p2 = JSON.parse(await tools[1].run({ text: '«Ок, жду» после отправленной брони — ответ не нужен.', reason: 'Точнее' }));
  const job = jobs.jobView('client');
  assert.equal(job.kind, 'client');
  assert.equal(job.proposal.id, p2.proposal, 'the newer proposal replaces the older one');
  assert.throws(() => jobs.decideProposal('client', p1.proposal, 'apply', admin), (e) => e.code === 'already_decided');
  const applied = jobs.decideProposal('client', p2.proposal, 'apply', admin);
  assert.equal(applied.text, '«Ок, жду» после отправленной брони — ответ не нужен.');
  assert.equal(applied.proposal, null);
  assert.equal(applied.versions.length, 1);
  // Дополнения попадают только в проверку «нужен ли ответ», не в другие задачи бота ①
  assert.match(jobs.withAdditions('base', 'client', 'reply_check'), /Ок, жду/);
  assert.equal(jobs.withAdditions('base', 'client', 'client_chat'), 'base');
  // Отклонить
  const p3 = JSON.parse(await tools[1].run({ text: 'Ещё одно правило для проверки ответа.', reason: 'Тест' }));
  const rejected = jobs.decideProposal('client', p3.proposal, 'reject', admin);
  assert.equal(rejected.text, '«Ок, жду» после отправленной брони — ответ не нужен.');
  assert.equal(rejected.proposal, null);
  // Свой текст и откат версии — как у других ботов
  jobs.saveJob('client', 'Своё правило админа про ответы.', admin);
  assert.equal(jobs.jobView('client').versions.length, 2);
  jobs.restoreJob('client', applied.versions[0].id, admin);
  assert.equal(jobs.botAdditions('client'), '«Ок, жду» после отправленной брони — ответ не нужен.');
});
