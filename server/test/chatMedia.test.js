// Фото в переписке: только настоящие картинки, одно и то же фото — один файл, ссылка у сообщения
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const { saveChatImage, chatImageFile } = await import('../src/chatMedia.js');
const { logOut, logClientIn, messagesOf, messageMedia, attachImageLater } = await import('../src/botChats.js');

const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('fake jpeg body for test')]);
const png = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\u001a\n'), Buffer.from('png body')]);

test('сохраняем только картинки; одинаковое фото — один файл', () => {
  const a = saveChatImage(jpeg);
  assert.match(a, /^file:[0-9a-f]{32}\.jpg$/);
  assert.equal(saveChatImage(Buffer.from(jpeg)), a);
  assert.match(saveChatImage(png), /\.png$/);
  assert.equal(saveChatImage(Buffer.from('<svg onload=alert(1)>')), null);
  assert.equal(saveChatImage(null), null);
  assert.equal(chatImageFile(a).mime, 'image/jpeg');
  assert.equal(chatImageFile('file:../../etc/passwd'), null);
});

test('фото бота и фото клиента — в переписке миниатюрой', async () => {
  const out = logOut({ key: 'tg:1', address: '1', channel: 'telegram', text: 'MG ZS', media: 'photo', image: jpeg });
  assert.ok(messageMedia(out).media_ref);
  const inId = logClientIn({ channel: 'telegram', key: 'tg:1', address: '1', name: 'K', text: '', media: 'photo' });
  assert.equal(messagesOf('tg:1').find((x) => x.id === inId).photo, false);
  attachImageLater(inId, async () => png);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(messagesOf('tg:1').find((x) => x.id === inId).photo, true);
  // Не скачалось — остаётся «📷 фото» без миниатюры
  const bad = logClientIn({ channel: 'telegram', key: 'tg:1', address: '1', name: 'K', text: '', media: 'photo' });
  attachImageLater(bad, async () => { throw new Error('gone'); });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(messagesOf('tg:1').find((x) => x.id === bad).photo, false);
});
