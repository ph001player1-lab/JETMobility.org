// Перевод переписки: письменность текста, нужен ли перевод ответа, перевод из базы
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
await import('../src/staffPortal.js');
const tr = await import('../src/chatTranslate.js');

test('письменность: кириллица, тайский, китайский, латиница; без букв — null', () => {
  assert.equal(tr.scriptOf('Привет, нужен скутер'), 'ru');
  assert.equal(tr.scriptOf('สวัสดีค่ะ'), 'th');
  assert.equal(tr.scriptOf('你好'), 'zh');
  assert.equal(tr.scriptOf('Hello, Honda Click'), 'latin');
  assert.equal(tr.scriptOf('👍 100 500'), null);
  // Русский текст с названием модели — всё равно русский
  assert.equal(tr.scriptOf('Хочу Honda ADV на неделю'), 'ru');
});

test('перевод ответа: язык клиента по его последнему сообщению', () => {
  const msgs = (text) => [{ who: 'client', text }, { who: 'bot', text: 'ok' }];
  assert.equal(tr.replyLangOf(msgs('Can you deliver?'), 'en', 'ru').differs, true);
  assert.equal(tr.replyLangOf(msgs('Можно доставку?'), 'ru', 'ru').differs, false);
  assert.equal(tr.replyLangOf(msgs('Can you deliver?'), 'en', 'en').differs, false);
  assert.equal(tr.replyLangOf(msgs('ส่งได้ไหม'), 'th', 'en').differs, true);
  // Клиент писал только эмодзи — по языку чата у бота
  assert.equal(tr.replyLangOf(msgs('👍'), 'th', 'ru').differs, true);
  assert.equal(tr.replyLangOf([], null, 'ru').differs, false);
  // Язык клиента известен — ответ переводится при отправке
  assert.equal(tr.replyLangOf(msgs('Можно доставку?'), 'ru', 'ru').known, true);
  assert.equal(tr.replyLangOf([], null, 'ru').known, false);
});

test('ответ на язык клиента: без ИИ, когда переводить нечего; иначе — ИИ', async () => {
  const msgs = (text) => [{ who: 'client', text }];
  const opts = (text, chatLang = null) => ({ messages: msgs(text), chatLang, staffLang: 'en' });
  // Клиент пишет кириллицей, менеджер тоже — уходит как есть
  assert.deepEqual(await tr.translateForClient('Да, доставим', opts('Можно доставку?')), { text: 'Да, доставим', translated: false });
  // Без букв (эмодзи, цифры) — как есть
  assert.deepEqual(await tr.translateForClient('👍 500', opts('Можно доставку?')), { text: '👍 500', translated: false });
  // Язык клиента неизвестен — как есть
  assert.deepEqual(await tr.translateForClient('Thank you', { messages: [], chatLang: null, staffLang: 'en' }), { text: 'Thank you', translated: false });
  // Нужен перевод, а ключа ИИ нет — ошибка (сообщение не уходит непереведённым)
  await assert.rejects(tr.translateForClient('Thank you', opts('Можно доставку?')), (err) => err.code === 'ai_no_key');
  // Латиница у обоих — решает ИИ (может быть немецкий)
  await assert.rejects(tr.translateForClient('Thank you', opts('Danke schön')), (err) => err.code === 'ai_no_key');
});

test('переводы из базы; на своём языке — не переводим; без ключа ИИ — причина', () => {
  tr.rememberTranslation('Can you deliver?', 'ru', 'Можете доставить?');
  tr.rememberTranslation('OK, thanks', 'ru', '');
  const messages = [
    { id: 1, who: 'client', text: 'Can you deliver?' },
    { id: 2, who: 'manager', text: 'Да, доставим' },
    { id: 3, who: 'client', text: 'OK, thanks' },
    { id: 4, who: 'client', text: 'Tomorrow at 10?' }
  ];
  const out = tr.translationsFor(messages, 'ru');
  assert.deepEqual(out.translations, { 1: 'Можете доставить?' });
  assert.equal(out.error, 'ai_no_key');
  // Язык портала не из списка — ничего
  assert.deepEqual(tr.translationsFor(messages, 'de').translations, {});
});
