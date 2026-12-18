// Уведомления на устройства: шифрование по RFC 8291, подпись VAPID, кому и когда уходит уведомление
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { tempDataDir } from './helpers.js';

tempDataDir();
const push = await import('../src/push.js');
const db = await import('../src/db.js');
const { logClientIn, logOut, holdChat } = await import('../src/botChats.js');

const b64u = (s) => Buffer.from(s, 'base64url');

test('шифрование совпадает с примером из RFC 8291 (приложение A)', () => {
  const body = push.encryptPayload(
    { keys: { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' } },
    'When I grow up, I want to be a watermelon',
    { salt: b64u('DGv6ra1nlYgDCS1FRnbzlw'), serverKey: b64u('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw') }
  );
  assert.equal(body.toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('подпись VAPID: JWT ES256, адресат — служба уведомлений, ключ — открытый ключ сервера', () => {
  const h = push.vapidHeader('https://fcm.googleapis.com/fcm/send/abc');
  const [, jwt, k] = h.match(/^vapid t=([^,]+), k=(.+)$/);
  const [head, body, sig] = jwt.split('.');
  const claims = JSON.parse(b64u(body).toString());
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.match(claims.sub, /^https:\/\//);
  assert.ok(claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 24 * 3600);
  const raw = b64u(k);
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${body}`), { key: pub, dsaEncoding: 'ieee-p1363' }, b64u(sig)));
  // Ключи создаются один раз
  assert.equal(push.vapidKeys().pub, k);
});

/* ---- устройство-приёмник: расшифровывает, что пришло ---- */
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

test('новая заявка — менеджеру сразу, админу через 15 минут; ответ клиента — менеджеру, который писал', async () => {
  const got = [];
  let status = 201;
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => { got.push({ path: req.url, headers: req.headers, body: Buffer.concat(parts) }); res.writeHead(status); res.end(); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const devs = { m: device(), b: device(), x: device() };
  const staff = { 'm@test': { email: 'm@test', name: 'Nic', role: 'manager' }, 'b@test': { email: 'b@test', name: 'Boss', role: 'admin' }, 'x@test': { email: 'x@test', name: 'Mech', role: 'service' } };
  push._test.setStaffLookup(async (email) => staff[email] || null);
  const add = db.raw.prepare('INSERT INTO push_subs (endpoint, email, p256dh, auth, lang, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  for (const [k, email, lang] of [['m', 'm@test', 'ru'], ['b', 'b@test', 'en'], ['x', 'x@test', 'ru']]) add.run(`${base}/${k}`, email, devs[k].keys.p256dh, devs[k].keys.auth, lang, new Date().toISOString());
  const take = () => got.splice(0).map((g) => ({ to: g.path.slice(1), headers: g.headers, data: decrypt(devs[g.path.slice(1)], g.body) }));

  await push.scan();
  assert.deepEqual(take(), [], 'старых заявок и сообщений нет — тихо');

  // Время заявки — рабочее (понедельник, 11:00 по Пхукету): «15 минут» считаются по рабочему времени
  const T = Date.parse('2026-12-07T11:00:00+07:00');
  const setAt = db.raw.prepare('UPDATE requests SET created_at = ? WHERE id = ?');
  const r = db.createRequest({ channel: 'whatsapp', clientName: 'Anna', model: 'Honda ADV 350', dateFrom: '2026-12-08', dateTo: '2026-12-15' });
  setAt.run(new Date(T).toISOString(), r.id);
  await push.scan(T + 60000);
  let sent = take();
  assert.equal(sent.length, 1, 'только менеджеру');
  assert.equal(sent[0].to, 'm');
  assert.equal(sent[0].data.title, `📨 Новая заявка №${r.id}`);
  assert.equal(sent[0].data.body, 'WhatsApp · Honda ADV 350 · 8.12–15.12 · Anna');
  assert.equal(sent[0].data.url, '/?open=requests');
  assert.equal(sent[0].headers['content-encoding'], 'aes128gcm');
  assert.match(sent[0].headers.authorization, /^vapid t=.+, k=.+/);
  assert.ok(Number(sent[0].headers.ttl) > 0);

  await push.scan(T + 2 * 60000);
  assert.deepEqual(take(), [], 'повторно не присылаем');

  await push.scan(T + 16 * 60000);
  sent = take();
  assert.equal(sent.length, 1, 'через 15 минут — админу');
  assert.equal(sent[0].to, 'b');
  assert.equal(sent[0].data.title, `⏰ Request #${r.id} not taken for 16 min`);

  // Заявка ночью (20:00): менеджеру сразу, админу — не через 15 минут, а утром, в 10:15
  const N = Date.parse('2026-12-07T20:00:00+07:00');
  const night = db.createRequest({ channel: 'telegram', clientName: 'Lee', model: 'MG ZS', dateFrom: '2026-12-10', dateTo: '2026-12-12' });
  setAt.run(new Date(N).toISOString(), night.id);
  await push.scan(N + 60000);
  assert.deepEqual(take().map((x) => x.to), ['m'], 'ночью — менеджеру');
  await push.scan(N + 3 * 3600000);
  assert.deepEqual(take(), [], 'в 23:00 админу не шлём — нерабочее время');
  await push.scan(Date.parse('2026-12-08T10:10:00+07:00'));
  assert.deepEqual(take(), [], 'в 10:10 рабочих минут ещё 10');
  await push.scan(Date.parse('2026-12-08T10:16:00+07:00'));
  sent = take();
  assert.equal(sent.length, 1, 'утром, в 10:15, — админу');
  assert.equal(sent[0].to, 'b');
  assert.equal(sent[0].data.title, `⏰ Request #${night.id} not taken for 16 min`);

  // Менеджер написал клиенту из портала, клиент ответил — уведомление этому менеджеру
  logClientIn({ channel: 'whatsapp', key: 'wa:66123', address: '66123@s.whatsapp.net', name: 'Rico', text: 'Hi' });
  await push.scan();
  assert.deepEqual(take(), [], 'клиент пишет боту — менеджеру не шлём');
  logOut({ key: 'wa:66123', text: 'Hello, this is Nic', who: 'manager', staff: staff['m@test'] });
  logClientIn({ channel: 'whatsapp', key: 'wa:66123', address: '66123@s.whatsapp.net', name: 'Rico', text: 'Great, can I take it tomorrow?' });
  await push.scan();
  sent = take();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'm');
  assert.equal(sent[0].data.title, '💬 Клиент ответил: Rico');
  assert.equal(sent[0].data.body, 'Great, can I take it tomorrow?');
  assert.equal(sent[0].data.url, `/?open=${encodeURIComponent('chat:wa:66123')}`);
  logClientIn({ channel: 'whatsapp', key: 'wa:66123', address: '66123@s.whatsapp.net', name: 'Rico', text: 'And helmets?' });
  await push.scan();
  assert.deepEqual(take(), [], 'пишет подряд — одно уведомление в 3 минуты');

  // На вкладке: у менеджера — новые заявки (дневная и ночная) и ответ клиента; у механика — ничего
  const att = push.attentionFor(staff['m@test']);
  assert.equal(att.requests, 2);
  assert.deepEqual(att.replies.map((x) => x.key), ['wa:66123']);
  assert.equal(push.attentionFor(staff['b@test']).replies.length, 0);
  assert.equal(push.attentionFor(staff['x@test']).total, 0);

  // Админ взял разговор — дальше сообщения клиента приходят и ему
  logClientIn({ channel: 'whatsapp', key: 'wa:7777', address: '7777@s.whatsapp.net', name: 'Tom', text: '', media: 'photo' });
  holdChat('wa:7777', staff['b@test']);
  await push.scan();
  sent = take();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'b');
  assert.equal(sent[0].data.body, '📷 photo');

  // «Спасибо» и 👍 — без уведомления; вопрос после них — с уведомлением
  const later = () => Date.now() + 4 * 60000;
  logClientIn({ channel: 'whatsapp', key: 'wa:7777', address: '7777@s.whatsapp.net', name: 'Tom', text: 'Спасибо 👍' });
  await push.scan(later());
  assert.deepEqual(take(), [], '«Спасибо 👍» — не беспокоим');
  logClientIn({ channel: 'whatsapp', key: 'wa:7777', address: '7777@s.whatsapp.net', name: 'Tom', text: 'When can I come?' });
  await push.scan(later());
  sent = take();
  assert.equal(sent.length, 1, 'вопрос — уведомление');
  assert.equal(sent[0].data.body, 'When can I come?');

  // Устройство отписалось (410) — подписку убираем
  status = 410;
  // Заявка на бронь (не вопрос): уходит в любое время суток — тест не зависит от часа запуска
  db.createRequest({ channel: 'telegram', clientName: 'Bo', model: 'MG ZS', dateFrom: '2026-12-20', dateTo: '2026-12-22' });
  await push.scan();
  assert.equal(take().length, 1);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM push_subs WHERE email = ?').get('m@test').n, 0);
  server.close();
});

test('ночью вопрос (❓) ждёт утра, бронь (🔥), торг (💸) и срочное (🆘) — сразу', async () => {
  const got = [];
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => { got.push({ path: req.url, body: Buffer.concat(parts) }); res.writeHead(201); res.end(); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dev = device();
  push._test.setStaffLookup(async (email) => (email === 'night@test' ? { email, name: 'Night', role: 'manager' } : null));
  db.raw.prepare('DELETE FROM push_subs').run();
  db.raw.prepare('INSERT INTO push_subs (endpoint, email, p256dh, auth, lang, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`http://127.0.0.1:${server.address().port}/n`, 'night@test', dev.keys.p256dh, dev.keys.auth, 'ru', new Date().toISOString());
  const titles = () => got.splice(0).map((g) => decrypt(dev, g.body).title);
  const setAt = db.raw.prepare('UPDATE requests SET created_at = ? WHERE id = ?');
  const N = Date.parse('2026-12-09T21:00:00+07:00');
  const make = (extra) => {
    const r = db.createRequest({ channel: 'whatsapp', clientName: 'Night Client', ...extra });
    setAt.run(new Date(N).toISOString(), r.id);
    return r;
  };
  const question = make({ kind: 'question', priority: 'question' });
  const oldQuestion = make({ kind: 'question' });
  const booking = make({ kind: 'question', priority: 'booking' });
  const bargain = make({ model: 'Honda ADV 350', dateFrom: '2026-12-20', dateTo: '2026-12-25', priority: 'bargain' });
  const urgent = make({ kind: 'question', priority: 'urgent' });
  await push.scan(N + 60000);
  const night = titles();
  for (const r of [booking, bargain, urgent]) assert.ok(night.some((t) => t.includes(`№${r.id}`)), `№${r.id} — сразу`);
  for (const r of [question, oldQuestion]) assert.ok(!night.some((t) => t.includes(`№${r.id}`)), `вопрос №${r.id} ночью — не будим`);
  await push.scan(Date.parse('2026-12-10T08:00:00+07:00'));
  assert.ok(!titles().some((t) => t.includes(`№${question.id}`)), 'в 8 утра ещё нерабочее время');
  await push.scan(Date.parse('2026-12-10T10:01:00+07:00'));
  const morning = titles();
  for (const r of [question, oldQuestion]) assert.ok(morning.some((t) => t.includes(`№${r.id}`)), `вопрос №${r.id} — утром, в начале рабочего дня`);
  server.close();
});

const UA = {
  samsung: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36',
  chrome: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'
};

test('«Доступы»: у кого включены уведомления — сколько устройств, когда дошло последнее, сколько раз подряд не дошло', () => {
  const add = db.raw.prepare('INSERT INTO push_subs (endpoint, email, p256dh, auth, created_at, last_ok, fails, ua) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  add.run('https://push.test/a1', 'Ann@Test', 'k', 'a', '2026-12-01T00:00:00Z', '2026-12-05T10:00:00Z', 0, UA.samsung);
  add.run('https://push.test/a2', 'ann@test', 'k', 'a', '2026-12-01T00:00:00Z', '2026-12-06T09:00:00Z', 2, UA.chrome);
  add.run('https://push.test/z1', 'zed@test', 'k', 'a', '2026-12-01T00:00:00Z', null, 3, null);
  const d = push.pushDevices();
  assert.deepEqual(d.get('ann@test'), { devices: 2, lastOk: '2026-12-06T09:00:00Z', fails: 2, apps: ['Samsung Internet · Android', 'Chrome · Android'] });
  assert.deepEqual(d.get('zed@test'), { devices: 1, lastOk: null, fails: 3, apps: [] });
  assert.equal(d.get('nobody@test'), undefined);
});

test('браузер устройства: Samsung Internet отдельно от Chrome (у него свои настройки уведомлений)', () => {
  assert.equal(push.browserOf(UA.samsung), 'Samsung Internet · Android');
  assert.equal(push.browserOf(UA.chrome), 'Chrome · Android');
  assert.equal(push.browserOf(UA.iphone), 'Safari · iPhone');
  assert.equal(push.browserOf(UA.edge), 'Edge · Windows');
  assert.equal(push.browserOf(''), '');
  assert.equal(push.browserOf(null), '');
});
