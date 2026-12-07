// «🤝 Передать» заявку другому сотруднику: кто может и кому, что видит клиент, кому идут ответы клиента
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Telegram-заглушка: что ушло клиенту
const tgSent = [];
const tgServer = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    tgSent.push({ method: req.url.split('/').pop(), ...body });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: { message_id: tgSent.length } }));
  });
});
await new Promise((r) => tgServer.listen(0, '127.0.0.1', r));
process.env.TELEGRAM_BOT_TOKEN = '1:test';
process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${tgServer.address().port}`;

// Порядок загрузки — как у сервера (index.js → staffPortal.js)
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const w = await import('../src/requestWork.js');
const c = await import('../src/botChats.js');
const push = await import('../src/push.js');
const { takerEmail } = await import('../src/access.js');
const { setDirect, directOf } = await import('../src/requestDirect.js');

const at = new Date().toISOString();
const addStaff = db.raw.prepare(`INSERT INTO access_staff (name, email, telegram_id, whatsapp, role_id, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`);
const id = {
  jackie: Number(addStaff.run('Джеки (LuckyJack)', 'jackie@test', '5005', '+66 81 000 1111', 'manager', at, at).lastInsertRowid),
  nic: Number(addStaff.run('Николай', 'nic@test', '1313', null, 'admin', at, at).lastInsertRowid),
  anna: Number(addStaff.run('Анна', 'anna@test', null, null, 'manager', at, at).lastInsertRowid),
  mech: Number(addStaff.run('Mech', 'mech@test', null, null, 'service', at, at).lastInsertRowid)
};
const jackie = { email: 'jackie@test', name: 'Джеки (LuckyJack)', role: 'manager' };
const nic = { email: 'nic@test', name: 'Николай', role: 'admin' };
const anna = { email: 'anna@test', name: 'Анна', role: 'manager' };
const notes = (rid) => db.raw.prepare('SELECT kind, text, by_name FROM request_notes WHERE request_id = ? ORDER BY id').all(rid);
const tgRequest = (chat) => db.createRequest({ channel: 'telegram', clientChatId: chat, clientName: 'Владимир', model: 'Honda Forza 300', dateFrom: '2026-12-12', dateTo: '2026-12-21', lang: 'ru' });
const toClient = (chat) => tgSent.filter((x) => x.method === 'sendMessage' && String(x.chat_id) === String(chat));
const code = async (p) => { try { await p; return 'ok'; } catch (err) { return err.code; } };

test('имя для клиента и кто ведёт заявку (портал, Telegram, WhatsApp, по имени)', () => {
  assert.equal(c.firstName('Джеки (LuckyJack)'), 'Джеки');
  assert.equal(c.firstName('boss@jet.test'), '', 'почту клиенту не показываем');
  assert.equal(c.firstName(''), '');
  assert.equal(takerEmail('portal:anna@test', 'Анна'), 'anna@test');
  assert.equal(takerEmail('5005', 'кто угодно'), 'jackie@test', 'взял кнопкой в группе Telegram');
  assert.equal(takerEmail('wa:66810001111@s.whatsapp.net', '+'), 'jackie@test', 'взял «+» в группе WhatsApp');
  assert.equal(takerEmail('999', 'Анна'), 'anna@test');
  assert.equal(takerEmail('999', 'Никто'), null);
});

test('клиенту при «взяли» — короткое имя, как в подписи («Джеки», без ника)', async () => {
  const r = tgRequest(701);
  await w.takeFromPortal(r.id, jackie);
  const sent = toClient(701).pop();
  assert.match(sent.text, /занимается менеджер <b>Джеки<\/b>\./);
  assert.doesNotMatch(sent.text, /LuckyJack/);
});

test('кому можно передать: у кого открыты «Заявки», админ и владелец; кто может передавать', async () => {
  const team = w.handoverTeam(jackie);
  assert.deepEqual(team.map((x) => x.name), ['Джеки (LuckyJack)', 'Анна', 'Николай'], 'сначала я; без механика (заявки ему не открыты)');
  assert.ok(team[0].me);

  const r = tgRequest(702);
  db.takeRequest(r.id, '5005', 'Джеки (LuckyJack)');   // взял в группе Telegram
  assert.equal(await code(w.handoverRequest(r.id, anna, { to: id.anna }, false)), 'not_yours', 'чужую менеджер не передаёт');
  assert.equal(await code(w.handoverRequest(r.id, jackie, { to: id.mech }, false)), 'bad_target', 'механику — нельзя');
  assert.equal(await code(w.handoverRequest(r.id, jackie, { to: id.jackie }, false)), 'same');
  assert.equal(await code(w.handoverRequest(r.id, jackie, { to: 99999 }, false)), 'bad_target');

  const fresh = tgRequest(703);
  assert.equal(await code(w.handoverRequest(fresh.id, jackie, { to: id.anna }, false)), 'not_yours', 'новую назначает только админ и владелец');
  const out = await w.handoverRequest(fresh.id, nic, { to: id.anna, tell: true }, true);
  assert.equal(out.request.status, 'taken');
  assert.equal(out.request.taken_by_name, 'Анна');
  assert.ok(out.request.taken_at);
  assert.equal(notes(fresh.id).at(-1).text, '— → Анна');
  assert.match(toClient(703).pop().text, /Вашей заявкой #\d+ занимается менеджер <b>Анна<\/b>/, 'новую — клиенту как «взяли»');
});

test('передать: заявка, разговор и уведомления — новому; клиенту одно сообщение; личный номер — снять', async () => {
  // Устройства сотрудников (уведомления): что пришло кому
  const got = [];
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (x) => parts.push(x));
    req.on('end', () => { got.push({ to: req.url.slice(1), body: Buffer.concat(parts) }); res.writeHead(201); res.end(); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const devs = {};
  const subs = db.raw.prepare('INSERT INTO push_subs (endpoint, email, p256dh, auth, lang, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  for (const who of ['jackie', 'nic', 'anna']) {
    devs[who] = device();
    subs.run(`${base}/${who}`, `${who}@test`, devs[who].keys.p256dh, devs[who].keys.auth, 'ru', at);
  }
  const people = { 'jackie@test': jackie, 'nic@test': nic, 'anna@test': anna };
  push._test.setStaffLookup(async (email) => people[email] || null);
  const take = () => got.splice(0).map((g) => ({ to: g.to, ...decrypt(devs[g.to], g.body) }));
  await push.scan();
  take();

  // Владимир пишет боту; заявку ведёт Джеки (взяла в портале), отвечала ему из портала
  const r = tgRequest(777);
  c.logClientIn({ channel: 'telegram', key: 'tg:777', address: '777', name: 'Владимир', text: 'Можно с правами категории B?' });
  await w.takeFromPortal(r.id, jackie);
  const takenAt = db.getRequest(r.id).taken_at;
  c.logOut({ key: 'tg:777', text: 'Уточню и напишу', who: 'manager', staff: jackie });
  assert.equal(c.leaderOf('tg:777').email, 'jackie@test');
  setDirect(r.id, { channel: 'whatsapp', contact: '+66810001111' }, jackie);
  await push.scan();
  take();
  tgSent.length = 0;

  // Джеки передаёт Анне с комментарием
  const out = await w.handoverRequest(r.id, jackie, { to: id.anna, comment: '  Позвонить\nв 15:00 ', tell: true }, false);
  assert.equal(out.request.taken_by_id, 'portal:anna@test');
  assert.equal(out.request.taken_by_name, 'Анна');
  assert.equal(out.request.taken_at, takenAt, 'время «взяли» прежнее — скорость ответа не портится');
  assert.equal(out.told, true);
  assert.ok(out.directWas, 'вёл с личного номера — отметка снята');
  assert.equal(directOf(r.id), null);
  assert.deepEqual(notes(r.id).slice(-2).map((n) => [n.kind, n.text]), [['handover', 'Джеки (LuckyJack) → Анна: Позвонить в 15:00'], ['direct_off', null]]);
  // Клиенту — одно сообщение в тот же чат с ботом
  const msgs = toClient(777);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].text, `👋 Теперь вашей заявкой #${r.id} занимается менеджер <b>Анна</b>. Вся переписка сохранена — пишите сюда же.`);
  assert.equal(c.messagesOf('tg:777', 5).at(-1).who, 'bot', 'в переписке портала — от бота');
  // Разговор — Анне: бот молчит, ответы клиента — ей
  assert.equal(c.heldBy('tg:777').email, 'anna@test');
  assert.equal(c.leaderOf('tg:777').email, 'anna@test');
  await new Promise((res) => setTimeout(res, 300));
  let sent = take();
  assert.deepEqual(sent.map((x) => x.to), ['anna'], 'Анне; Джеки передала сама — ей не шлём');
  const toAnna = sent[0];
  assert.equal(toAnna.title, `🤝 Вам передали заявку №${r.id}`);
  assert.match(toAnna.body, /Honda Forza 300 · 12\.12–21\.12 · Владимир · Джеки \(LuckyJack\): Позвонить в 15:00$/);

  // Клиент ответил — уведомление Анне, не Джеки; на вкладке — тоже у Анны
  c.logClientIn({ channel: 'telegram', key: 'tg:777', address: '777', name: 'Владимир', text: 'Анна, а шлем дадите?' });
  await push.scan();
  sent = take();
  assert.deepEqual(sent.map((x) => x.to), ['anna']);
  assert.ok(push.attentionFor(anna).replies.some((x) => x.key === 'tg:777'));
  assert.ok(!push.attentionFor(jackie).replies.some((x) => x.key === 'tg:777'));
  server.closeAllConnections();
  server.close();
});

test('админ написал клиенту в чужую заявку: ответ клиента — и ему, и тому, кто ведёт; «Взять себе»', async () => {
  const got = [];
  const server = http.createServer((req, res) => { req.resume(); req.on('end', () => { got.push(req.url.slice(1)); res.writeHead(201); res.end(); }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  db.raw.prepare('UPDATE push_subs SET endpoint = ? || substr(endpoint, instr(substr(endpoint, 8), \'/\') + 7)').run(`http://127.0.0.1:${server.address().port}`);
  await push.scan();
  got.length = 0;

  const r = tgRequest(888);
  c.logClientIn({ channel: 'telegram', key: 'tg:888', address: '888', name: 'Катя', text: 'Здравствуйте' });
  db.takeRequest(r.id, 'portal:jackie@test', 'Джеки (LuckyJack)');
  c.logOut({ key: 'tg:888', text: 'Добрый день! Это Николай', who: 'manager', staff: nic });
  c.holdChat('tg:888', nic);
  c.logClientIn({ channel: 'telegram', key: 'tg:888', address: '888', name: 'Катя', text: 'А доставка в Сурин?' });
  await push.scan();
  assert.deepEqual(got.splice(0).sort(), ['jackie', 'nic'], 'и админу (ведёт разговор), и Джеки (ведёт заявку)');
  assert.ok(push.attentionFor(jackie).replies.some((x) => x.key === 'tg:888'));
  assert.ok(push.attentionFor(nic).replies.some((x) => x.key === 'tg:888'));

  // Разговор вернули боту — дальше ответы только Джеки
  c.releaseChat('tg:888');
  c.logClientIn({ channel: 'telegram', key: 'tg:888', address: '888', name: 'Катя', text: 'Сколько стоит?' });
  await push.scan(Date.now() + 4 * 60000);
  assert.deepEqual(got.splice(0), ['jackie']);

  // «Взять себе» (админ, из переписки): клиенту отдельно не пишем
  tgSent.length = 0;
  const out = await w.handoverRequest(r.id, nic, { to: 'me', tell: false }, true);
  assert.equal(out.request.taken_by_name, 'Николай');
  assert.equal(out.told, false);
  assert.equal(toClient(888).length, 0);
  assert.ok(w.isLeader(db.getRequest(r.id), nic));
  assert.ok(!w.isLeader(db.getRequest(r.id), jackie));
  await new Promise((res) => setTimeout(res, 300));
  assert.deepEqual(got.splice(0), ['jackie'], 'Джеки узнаёт, что заявку забрали; себе не шлём');
  for (const s of [server, tgServer]) { s.closeAllConnections(); s.close(); }
});

/* ---- устройство-приёмник уведомлений (как в push.test.js) ---- */
function device() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, auth, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
}
function decrypt(dev, body) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const shared = dev.ecdh.computeSecret(asPublic);
  const hk = (ikm, s, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, len));
  const ikm = hk(shared, dev.auth, Buffer.concat([Buffer.from('WebPush: info\0'), dev.ecdh.getPublicKey(), asPublic]), 32);
  const d = crypto.createDecipheriv('aes-128-gcm', hk(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hk(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const data = body.subarray(21 + idlen);
  d.setAuthTag(data.subarray(data.length - 16));
  const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
  return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString());
}
