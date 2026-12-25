// Один кабинет на двоих (решение владельца 25.12): второй вход со своей почтой, именем и WhatsApp; права и данные — общие,
// видно, кто вошёл; номера обоих узнаём; разовое заведение «Сергей Режиссёр». Данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
const { staffRoute } = await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const a = await import('../src/access.js');
const { findStaff, staffPhones } = await import('../src/staffUsers.js');
const { saveSource, allSources } = await import('../src/marketing.js');
const { saveVehicle, listVehicles } = await import('../src/fleetStore.js');
const { senderOf } = await import('../src/staffSender.js');
const push = await import('../src/push.js');
const fixes = await import('../src/oneOffFixes.js');

const opt = { isAdminEmail: (e) => e === 'main@test.dev' };
const sourceId = saveSource({ name: 'Test Agent', kind: 'agent', costType: 'commission', costValue: 10 });
const boss = a.saveStaff({ name: 'Test Boss', email: 'boss@test.dev', roleId: 'admin' }, 'test', opt);
const first = a.saveStaff({ name: 'Test First', email: 'first@test.dev', whatsapp: '+7 900 000 00 01', roleId: 'agent', sourceId, investorPercent: '65' }, 'test', opt);
const other = a.saveStaff({ name: 'Test Other', email: 'other@test.dev', roleId: 'manager' }, 'test', opt);

const cookieFor = (email) => {
  const token = crypto.randomBytes(16).toString('hex');
  db.createStaffSession(crypto.createHash('sha256').update(token).digest('hex'), email, new Date(Date.now() + 3600e3).toISOString());
  return token;
};
const COOKIE = 'jr_staff';
const call = async (method, path, token, body = null) => {
  const url = new URL(`http://x${path}`);
  const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
  Object.assign(req, { method, url: path, socket: { remoteAddress: '127.0.0.1' }, headers: { cookie: `${COOKIE}=${token}; staff_session=${token}; session=${token}`, 'content-type': 'application/json', 'user-agent': 'test' } });
  const out = { status: 200, body: null };
  const res = { writeHead: (s) => { out.status = s; return res; }, end: (t) => { try { out.body = t ? JSON.parse(t) : null; } catch { out.body = t; } }, setHeader() {}, getHeader() {} };
  try { await staffRoute(method, url.pathname)(req, res, url); } catch (err) { out.status = err.status || 500; out.body = { error: err.code || err.message }; }
  return out;
};

let second = null;
test('второй вход добавляет админ; почты не пересекаются; у админа второго входа нет', async () => {
  const admin = cookieFor('boss@test.dev');
  const r = await call('POST', '/api/staff/access/login', admin, { staffId: first.id, name: 'Test Second', email: 'Second@Test.dev', whatsapp: '+66 80 000 0002' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  second = r.body.login;
  assert.deepEqual([second.email, second.whatsapp, second.active], ['second@test.dev', '66800000002', true]);
  assert.equal((await call('POST', '/api/staff/access/login', cookieFor('other@test.dev'), { staffId: first.id, name: 'X', email: 'x@test.dev' })).status, 403, 'не админ — нельзя');
  const refuse = (input, code) => assert.throws(() => a.saveLogin(input, 'test', opt), (e) => e.code === code || e.message === code, code);
  refuse({ staffId: first.id, name: 'X', email: 'other@test.dev' }, 'email_taken');
  refuse({ staffId: other.id, name: 'X', email: 'second@test.dev' }, 'email_taken');
  refuse({ staffId: first.id, name: 'X', email: 'main@test.dev' }, 'is_admin');
  refuse({ staffId: first.id, name: 'X', email: 'не почта' }, 'invalid_email');
  refuse({ staffId: boss.id, name: 'X', email: 'x@test.dev' }, 'login_admin');
  assert.throws(() => a.saveStaff({ name: 'Y', email: 'second@test.dev', roleId: 'manager' }, 'test', opt), (e) => (e.code || e.message) === 'email_taken');
  const list = (await call('GET', '/api/staff/access', admin)).body.staff.find((s) => s.id === first.id);
  assert.equal(list.logins.length, 1);
});

test('второй человек видит тот же кабинет агента и инвестора, а имя — своё', async () => {
  const me = (await call('GET', '/api/staff/me', cookieFor('second@test.dev'))).body.user;
  assert.deepEqual([me.name, me.email, me.loginEmail, me.sourceId, me.investor], ['Test Second', 'first@test.dev', 'second@test.dev', sourceId, true]);
  const main = (await call('GET', '/api/staff/me', cookieFor('first@test.dev'))).body.user;
  assert.deepEqual([main.name, main.loginEmail], ['Test First', 'first@test.dev']);
  assert.deepEqual(me.permissions, main.permissions);
  for (const path of ['/api/staff/agent', '/api/staff/investor']) {
    if (!staffRoute('GET', path)) continue;
    const [x, y] = [await call('GET', path, cookieFor('first@test.dev')), await call('GET', path, cookieFor('second@test.dev'))];
    assert.equal(y.status, 200, path);
    assert.deepEqual(y.body, x.body, `${path}: одно и то же`);
  }
});

test('по номеру узнаём обоих: агент, имя — того, чей номер', async () => {
  const phones = await staffPhones();
  assert.deepEqual([phones.get('79000000001'), phones.get('66800000002')], ['Test First', 'Test Second']);
  const s = a.activeStaff().find((x) => x.id === first.id);
  assert.deepEqual(s.phones, ['79000000001', '66800000002']);
  const who = await senderOf({ phone: '+66800000002' });
  assert.deepEqual([who?.kind, who?.name], ['agent', 'Test Second']);
  assert.equal(a.takerEmail('wa:66800000002@s.whatsapp.net', '+'), 'first@test.dev');
});

test('выключили второй вход — его выкидывает, первый работает; номер больше не агента', async () => {
  const token = cookieFor('second@test.dev');
  a.saveLogin({ ...second, active: false }, 'test', opt);
  assert.equal((await call('GET', '/api/staff/me', token)).status, 401);
  assert.equal(await findStaff('second@test.dev'), null);
  assert.ok(await findStaff('first@test.dev'));
  assert.deepEqual(a.staffById(first.id).phones, ['79000000001']);
  a.saveLogin({ ...second, active: true }, 'test', opt);
  assert.ok(await findStaff('second@test.dev'));
  a.saveStaff({ ...a.staffById(first.id), active: false }, 'test', opt);
  assert.equal(await findStaff('second@test.dev'), null, 'выключили кабинет — не входит никто');
  a.saveStaff({ ...a.staffById(first.id), active: true }, 'test', opt);
});

test('удалили человека — второго входа тоже нет, почта свободна', () => {
  const temp = a.saveStaff({ name: 'Temp', email: 'temp@test.dev', roleId: 'manager' }, 'test', opt);
  a.saveLogin({ staffId: temp.id, name: 'Temp 2', email: 'temp2@test.dev' }, 'test', opt);
  a.deleteStaff(temp.id, 'test');
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM access_logins WHERE staff_id = ?').get(temp.id).n, 0);
  assert.ok(a.saveStaff({ name: 'Temp 3', email: 'temp2@test.dev', roleId: 'manager' }, 'test', opt));
});

/** Как шифровал разработчик: открытым ключом сервера */
const seal = (text) => {
  const pub = Buffer.from(push.vapidKeys().pub, 'base64url');
  const e = crypto.createECDH('prime256v1');
  e.generateKeys();
  const eph = e.getPublicKey();
  const key = Buffer.from(crypto.hkdfSync('sha256', e.computeSecret(pub), Buffer.concat([eph, pub]), 'kokon one-off sealed', 32));
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(text), c.final()]);
  return Buffer.concat([eph, iv, c.getAuthTag(), ct]).toString('base64url');
};

test('разово: «Сергей Режиссёр» — агент 10 %, инвестор 65 % двух машин с декабря, два входа', async () => {
  saveVehicle({ plate: '9321', type: 'car', brand: 'BYD', model: 'Atto 2', year: '2026' }, 'test');
  saveVehicle({ plate: '5811', type: 'car', brand: 'Deepal', model: 'S07', year: '2025' }, 'test');
  await fixes.sharedCabinet544(seal(JSON.stringify([{ email: 'dir@test.dev', whatsapp: '79000000011' }, { email: 'help@test.dev', whatsapp: '66800000022' }])));
  const s = a.activeStaff().find((x) => x.name === 'Сергей Режиссёр');
  const source = allSources().find((x) => x.name === 'Сергей Режиссёр');
  assert.deepEqual([s.email, s.roleId, s.sourceId, s.investorPercent, s.investorSince], ['dir@test.dev', 'agent', source.id, 65, '2026-12']);
  assert.deepEqual([source.kind, source.costType, source.costValue], ['agent', 'commission', 10]);
  assert.ok(Number.isInteger(source.col), 'стоит на карте');
  assert.deepEqual(s.phones, ['79000000011', '66800000022']);
  assert.deepEqual(listVehicles().filter((v) => v.investorId === s.id).map((v) => v.plate).sort(), ['5811', '9321']);
  assert.equal((await findStaff('help@test.dev')).name, 'Сергей (сотрудник Режиссёра)');
  await fixes.sharedCabinet544();
  assert.equal(a.activeStaff().filter((x) => x.name === 'Сергей Режиссёр').length, 1, 'второй раз не заводится');
  await fixes.investorStart546();
  assert.equal(a.staffById(s.id).investorSince, '2026-11-15', 'доля — с 15 ноября');
  db.raw.prepare("UPDATE access_staff SET investor_since = '2026-12' WHERE id = ?").run(s.id);
  await fixes.investorStart546();
  assert.equal(a.staffById(s.id).investorSince, '2026-12', 'разовая правка — один раз');
  assert.throws(() => push.openSealed(seal('x').slice(0, -4)), 'испорченная запись не читается');
});
