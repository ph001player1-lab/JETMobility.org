// Фото при возврате: то же фото, что при выдаче (по отпечатку картинки, по файлу, из отчёта группы), не принимаем;
// снятое до дня выдачи — предупреждение. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import crypto from 'node:crypto';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/documents.js');
const db = await import('../src/db.js');
const pc = await import('../src/photoCheck.js');
const { archivePhotos } = await import('../src/vehicleMedia.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const { mediaDir } = await import('../src/journal/journal.js');
const { opDraftPhotoAdd } = await import('../src/operations.js');
const { HttpError } = await import('../src/http.js');

const jpeg = (seed) => Buffer.concat([Buffer.from([0xff, 0xd8]), crypto.createHash('sha256').update(String(seed)).digest(), Buffer.alloc(2000, seed.length)]);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const staff = { email: 'test@example.test', name: 'Test Staff' };
const DAY = 86400000;

test('отпечаток, sha и дата съёмки — только правильные значения', () => {
  assert.equal(pc.cleanPh('00FF00ff00ff00ff'), '00ff00ff00ff00ff');
  assert.equal(pc.cleanPh('xyz'), null);
  assert.equal(pc.cleanSha('a'.repeat(64)), 'a'.repeat(64));
  assert.equal(pc.cleanSha('a'.repeat(63)), null);
  assert.equal(pc.cleanShot('2026-12-05T10:00:00+07:00', Date.parse('2026-12-13T00:00:00Z')), '2026-12-05T03:00:00.000Z');
  assert.equal(pc.cleanShot('2031-01-01T00:00:00Z', Date.parse('2026-12-13T00:00:00Z')), null); // из будущего
  assert.equal(pc.cleanShot('1999-01-01T00:00:00Z'), null);
  assert.equal(pc.hamming('0000000000000000', '0000000000000000'), 0);
  assert.equal(pc.hamming('0000000000000000', 'f000000000000001'), 5);
});

test('то же фото: отпечаток отличается на ≤ 6 бит — совпадение; на 10 бит — другое фото', () => {
  const v = saveVehicle({ plate: '9701', model: 'Test Scooter', type: 'scooter', status: 'Free' }, 'test');
  const at = new Date(Date.now() - 3 * DAY).toISOString();
  archivePhotos(v, [{ buffer: jpeg('issue-1'), caption: 'front', ph: '0123456789abcdef', shot: at }], { kind: 'issue', at });
  const row = db.raw.prepare('SELECT hash, shot_at FROM vehicle_media WHERE vehicle_id = ?').get(v.id);
  assert.equal(row.hash, '0123456789abcdef');
  assert.equal(row.shot_at, at);
  // Пересжатое то же фото: 3 бита другие
  const same = pc.sameAsEarlier(v, { ph: '0123456789abcde8' }, jpeg('return-1'));
  assert.equal(same?.kind, 'issue');
  // Совсем другое фото
  assert.equal(pc.sameAsEarlier(v, { ph: 'fedcba9876543210' }, jpeg('return-2')), null);
});

test('старое фото карточки без отпечатка — совпадение только по самому файлу', () => {
  const v = saveVehicle({ plate: '9702', model: 'Test Car', type: 'car', status: 'Free' }, 'test');
  const old = jpeg('old-archive');
  archivePhotos(v, [{ buffer: old, caption: 'side' }], { kind: 'issue', at: new Date(Date.now() - 5 * DAY).toISOString() });
  assert.equal(pc.sameAsEarlier(v, { ph: '1111111111111111' }, Buffer.from(old))?.kind, 'issue');
  assert.equal(pc.sameAsEarlier(v, { ph: '1111111111111111' }, jpeg('new-photo')), null);
});

test('фото из отчёта группы о выдаче — узнаём по sha исходного файла', () => {
  const v = saveVehicle({ plate: '9703', model: 'Test Bike', type: 'motorcycle', status: 'Free' }, 'test');
  const original = jpeg('group-photo');
  fs.mkdirSync(path.join(mediaDir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(mediaDir, 'test', 'g1.jpg'), original);
  const ts = new Date(Date.now() - 2 * DAY).toISOString();
  db.raw.prepare("INSERT INTO wa_messages (id, source, ts, author, text, kind, status) VALUES ('tm1', 'group', ?, '000@s.whatsapp.net', 'Issue #9703', 'issue', 'parsed')").run(ts);
  db.raw.prepare("INSERT INTO wa_message_plates (message_id, plate, role) VALUES ('tm1', '9703', 'main')").run();
  db.raw.prepare("INSERT INTO wa_media (message_id, report_id, file, mime, bytes, created_at) VALUES ('tm1', 'tm1', 'test/g1.jpg', 'image/jpeg', ?, ?)").run(original.length, ts);
  const same = pc.sameAsEarlier(v, { ph: '2222222222222222', sha: sha(original) }, jpeg('reencoded'));
  assert.equal(same?.kind, 'issue');
  assert.equal(same?.at, ts);
  assert.equal(pc.sameAsEarlier(v, { ph: '2222222222222222', sha: sha(jpeg('other')) }, jpeg('x')), null);
  // День выдачи — из отчёта группы
  assert.equal(pc.lastIssueDay(v), new Date(Date.parse(ts) + 7 * 3600000).toISOString().slice(0, 10));
});

test('снято до дня выдачи — пометка «старое», снято после — без пометки', () => {
  const v = saveVehicle({ plate: '9704', model: 'Test Scooter', type: 'scooter', status: 'Free' }, 'test');
  archivePhotos(v, [{ buffer: jpeg('i4'), caption: 'front', ph: 'aaaaaaaaaaaaaaaa' }], { kind: 'issue', at: new Date(Date.now() - 4 * DAY).toISOString() });
  const flags = pc.returnPhotoFlags(v, [
    { ph: '5555555555555555', shot: new Date(Date.now() - 10 * DAY).toISOString() },
    { ph: '5555555555555555', shot: new Date().toISOString() },
    { ph: 'aaaaaaaaaaaaaaab' }
  ], () => jpeg('r'));
  assert.ok(flags[0]?.old);
  assert.equal(flags[1], null);
  assert.equal(flags[2]?.same?.kind, 'issue');
});

/* -------------------------------------------------------- Загрузка в черновик */

function upload(draftId, buffer, query = '') {
  const req = Readable.from([buffer]);
  req.headers = { 'content-length': String(buffer.length) };
  const res = { status: 0, body: '', writeHead(s) { this.status = s; }, end(b) { this.body = b; }, setHeader() {} };
  const url = new URL(`http://x/api/staff/op/draft/photo?id=${draftId}${query}`);
  return opDraftPhotoAdd(staff, req, res, url).then(() => ({ status: res.status, data: JSON.parse(res.body) }));
}
const newDraft = (form) => Number(db.raw.prepare('INSERT INTO op_drafts (staff_email, hint, form, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
  .run(staff.email, form.kind, JSON.stringify(form), new Date().toISOString(), new Date().toISOString()).lastInsertRowid);

test('черновик возврата: фото с выдачи не принимается, новое — принимается с меткой', async () => {
  const v = saveVehicle({ plate: '9705', model: 'Test Scooter', type: 'scooter', status: 'Free' }, 'test');
  archivePhotos(v, [{ buffer: jpeg('i5'), caption: 'front', ph: 'abcdefabcdefabcd' }], { kind: 'issue', at: new Date(Date.now() - 2 * DAY).toISOString() });
  const id = newDraft({ kind: 'return', vehicleId: v.id });
  await assert.rejects(upload(id, jpeg('r5'), '&ph=abcdefabcdefabcf'), (err) => err instanceof HttpError && err.code === 'photo_from_issue' && /^issue \d\d\.\d\d$/.test(err.detail));
  const ok = await upload(id, jpeg('r6'), `&ph=0000000000000000&shot=${encodeURIComponent(new Date().toISOString())}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.data.draft.photos.length, 1);
  assert.equal(ok.data.draft.photos[0].same, undefined);
  const stored = JSON.parse(db.raw.prepare('SELECT photos FROM op_drafts WHERE id = ?').get(id).photos);
  assert.equal(stored[0].ph, '0000000000000000');
  assert.ok(stored[0].shot);
  // Не возврат (расход) — фото не сверяем
  const exp = newDraft({ kind: 'expense', vehicleId: v.id });
  assert.equal((await upload(exp, jpeg('e1'), '&ph=abcdefabcdefabcd')).status, 200);
});
