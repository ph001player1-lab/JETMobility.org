// Внешность персонажей «Игры»: своя — каждому, любая — владельцу и админу; проверка значений;
// разовая настройка Алексея (владелец, блондин), Джеки и Панидак (женская фигура)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
// Порядок загрузки — как у сервера (index.js → staffPortal.js): у модулей есть взаимные импорты
await import('../src/staffPortal.js');
const access = await import('../src/access.js');
const db = await import('../src/db.js');
const { avatarsGet, avatarSave, cleanAvatar } = await import('../src/avatars.js');
const { presetAvatars } = await import('../src/oneOffFixes.js');

const req = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { 'content-type': 'application/json' } });
const res = () => {
  const r = { status: 0, body: null, writeHead(s) { r.status = s; return r; }, setHeader() {}, end(b) { r.body = b ? JSON.parse(String(b)) : null; } };
  return r;
};
const add = (name, email, roleId) => access.saveStaff({ name, email, roleId, active: true }, 'test', { isAdminEmail: () => false });
const alex = add('Алексей', 'alex@jet.test', 'owner');
const jackie = add('Джеки', 'jackie@jet.test', 'manager');
const pani = add('Панидак', 'pani@jet.test', 'manager');
const nic = add('Николай', 'nic@jet.test', 'manager');
add('Инвестор Иван', 'inv@jet.test', 'investor');
const asStaff = (s, role) => ({ email: s.email, name: s.name, role, staffId: s.id });

test('проверка внешности: только известные значения и цвета #rrggbb', () => {
  assert.deepEqual(cleanAvatar({ body: 'f', skin: '#F6D7BF', hair: 'red', hairLen: 'xxl', shirt: '#2f6fd0', extra: 1 }),
    { body: 'f', hairLen: 'long', skin: '#f6d7bf', shirt: '#2f6fd0' });
  assert.deepEqual(cleanAvatar({ hairLen: 'none' }), { body: 'm', hairLen: 'none' });
  assert.equal(cleanAvatar(null), null);
  assert.equal(cleanAvatar('x'), null);
});

test('разовая настройка: Алексей — светлая кожа и светлые волосы, Джеки и Панидак — женская фигура; второй раз не выполняется', () => {
  presetAvatars();
  const by = (id) => access.staffById(id).avatar;
  assert.deepEqual(by(alex.id), { body: 'm', hairLen: 'short', skin: '#f6d7bf', hair: '#e6cf8b' });
  assert.deepEqual(by(jackie.id), { body: 'f', hairLen: 'long' });
  assert.deepEqual(by(pani.id), { body: 'f', hairLen: 'long' });
  assert.equal(by(nic.id), null);
  assert.match(db.getSetting('fix:avatars-1'), /Алексей, Джеки, Панидак/);
  access.setStaffAvatar(jackie.id, { body: 'f', hairLen: 'medium' }, 'test');
  presetAvatars();
  assert.equal(by(jackie.id).hairLen, 'medium', 'повторно не перезаписывает');
});

test('сотрудник видит и меняет только себя; владелец и админ — всех с персонажем в игре', async () => {
  let r = res();
  await avatarsGet(asStaff(nic, 'manager'), req({}), r);
  assert.deepEqual(r.body.list.map((x) => x.name), ['Николай']);
  assert.equal(r.body.me, nic.id);
  assert.equal(r.body.all, false);

  r = res();
  await avatarSave(asStaff(nic, 'manager'), req({ id: nic.id, avatar: { body: 'm', skin: '#8d5a3b', hair: '#0e0b09', hairLen: 'none', shirt: '#e84393' } }), r);
  assert.equal(r.status, 200);
  assert.deepEqual(access.staffById(nic.id).avatar, { body: 'm', hairLen: 'none', skin: '#8d5a3b', hair: '#0e0b09', shirt: '#e84393' });
  await assert.rejects(avatarSave(asStaff(nic, 'manager'), req({ id: jackie.id, avatar: { body: 'm' } }), res()), /not_yours/);
  await assert.rejects(avatarSave(asStaff(nic, 'manager'), req({ id: nic.id, avatar: 'x' }), res()), /bad_avatar/);

  r = res();
  await avatarsGet(asStaff(alex, 'owner'), req({}), r);
  assert.equal(r.body.all, true);
  assert.deepEqual(r.body.list.map((x) => x.name).sort(), ['Алексей', 'Джеки', 'Николай', 'Панидак'], 'у «просмотра» персонажа нет');
  r = res();
  await avatarSave({ email: 'boss@test', name: 'Boss', role: 'admin' }, req({ id: nic.id, avatar: null }), r);
  assert.equal(r.status, 200);
  assert.equal(access.staffById(nic.id).avatar, null, '«Как подберёт игра» — внешность сброшена');
  assert.ok(access.accessOverview([]).log.some((e) => e.action === 'staff.avatar' && e.details.staff === 'Николай'));
});
