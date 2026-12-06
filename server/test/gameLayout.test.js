// Расстановка блоков «Игры»: своя у сотрудника (по ролям), стандарт роли — только у админа и владельца
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
const { normLayout, layoutsFor, saveMyLayout, saveRoleLayout } = await import('../src/gameLayout.js');

const req = (body) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { 'content-type': 'application/json' } });
const res = () => {
  const r = { status: 0, body: null, writeHead(s) { r.status = s; return r; }, setHeader() {}, end(b) { r.body = b ? JSON.parse(String(b)) : null; } };
  return r;
};
const L = { W: 1400, H: 700, b: { top: [10, 10, 520, 40], panel: [1070, 10, 320, 560] } };

test('раскладка проверяется: только известные блоки, целые числа, разумный размер экрана', () => {
  assert.deepEqual(normLayout({ ...L, b: { ...L.b, junk: [1, 2, 3, 4] } }), L);
  assert.equal(normLayout(null), null);
  for (const bad of [{ W: 1400, H: 700, b: {} }, { W: 100, H: 700, b: L.b }, { W: 1400, H: 700, b: { top: [1, 2, 3] } }, { W: 1400, H: 700, b: { top: [-5, 0, 10, 10] } }, 'x']) {
    assert.throws(() => normLayout(bad), /bad_layout/);
  }
});

test('своя раскладка — для своей роли; стандарт роли — только у руководства; «как было» убирает свою', async () => {
  const nic = { email: 'Nic@Test', name: 'Nic' };
  const boss = { email: 'boss@test', name: 'Boss' };
  const onlyManager = { allowed: (role) => role === 'manager' };
  let r = res();
  await assert.rejects(saveMyLayout(nic, req({ role: 'finance', layout: L }), r, onlyManager), /forbidden/);
  await saveMyLayout(nic, req({ role: 'manager', layout: L }), r = res(), onlyManager);
  assert.deepEqual(layoutsFor({ email: 'nic@test' }, 'manager'), { mine: L, role: null });

  await assert.rejects(saveRoleLayout(nic, req({ role: 'manager', layout: L }), res(), { boss: false }), /admin_only/);
  const std = { ...L, b: { panel: [10, 10, 320, 560] } };
  await saveRoleLayout(boss, req({ role: 'manager', layout: std }), r = res(), { boss: true });
  assert.deepEqual(layoutsFor(nic, 'manager'), { mine: L, role: std });
  assert.deepEqual(layoutsFor({ email: 'bo@test' }, 'manager'), { mine: null, role: std }, 'другой менеджер видит стандарт роли');
  assert.deepEqual(layoutsFor(nic, 'finance'), { mine: null, role: null });

  await saveMyLayout(nic, req({ role: 'manager', layout: null }), res(), onlyManager);
  assert.deepEqual(layoutsFor(nic, 'manager'), { mine: null, role: std });
});
