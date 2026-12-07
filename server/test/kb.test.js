// База знаний: три правила из миграции (доставка, часы, права), текст для ботов, пункты сайта по языкам,
// перевод без ИИ (ключа нет) — пункт сохраняется, перевод руками — как есть
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
const { kbList, kbText, kbSite, kbSave, kbDelete, kbMove, kbVersion } = await import('../src/kb.js');

const boss = { email: 'boss@test', name: 'Boss' };
const empty = { en: { title: '', body: '' }, th: { title: '', body: '' }, zh: { title: '', body: '' } };

test('миграция: три правила для ботов и сайта, с переводами', () => {
  const items = kbList();
  assert.equal(items.length, 3);
  assert.ok(items.every((x) => x.client && x.staff && x.site));
  assert.match(kbText('client'), /Доставка по Пхукету: Доставка по Пхукету — 500 ฿ в одну сторону/);
  assert.match(kbText('staff'), /до 18:00/);
  for (const lang of ['ru', 'en', 'th', 'zh']) assert.equal(kbSite(lang).length, 3, lang);
  assert.match(kbSite('en')[0].body, /500 ฿/);
});

test('новый пункт для сайта без ИИ: сохранён, на других языках не показан', async () => {
  const v = kbVersion();
  const { item, trError } = await kbSave(boss, { icon: '🛵', title: 'Шлемы', body: 'Два шлема бесплатно.', client: true, staff: false, site: true, tr: empty });
  assert.equal(trError, 'ai_no_key');
  assert.ok(kbVersion() > v);
  assert.equal(item.title, 'Шлемы');
  assert.ok(kbText('client').includes('Шлемы: Два шлема бесплатно.'));
  assert.ok(!kbText('staff').includes('Шлемы'));
  assert.ok(kbSite('ru').some((x) => x.title === 'Шлемы'));
  assert.ok(!kbSite('en').some((x) => x.body.includes('helmet')));
  assert.equal(kbSite('en').length, 3);
});

test('перевод руками: сохраняется как есть, ИИ не нужен', async () => {
  const id = kbList().find((x) => x.title === 'Шлемы').id;
  const tr = { en: { title: 'Helmets', body: 'Two helmets free.' }, th: { title: 'หมวกกันน็อก', body: 'ฟรีสองใบ' }, zh: { title: '头盔', body: '免费两个头盔。' } };
  const { item, trError } = await kbSave(boss, { id, icon: '🛵', title: 'Шлемы', body: 'Два шлема бесплатно.', client: true, staff: false, site: true, tr });
  assert.equal(trError, null);
  assert.equal(item.tr.en.title, 'Helmets');
  assert.ok(kbSite('zh').some((x) => x.title === '头盔'));
});

test('русский текст поменяли, перевод не тронули, ИИ недоступен — старый перевод убран', async () => {
  const x = kbList().find((i) => i.title === 'Шлемы');
  const { trError, item } = await kbSave(boss, { ...x, body: 'Один шлем бесплатно.' });
  assert.equal(trError, 'ai_no_key');
  assert.equal(item.tr.en.body, '');
  assert.ok(!kbSite('en').some((i) => i.title === 'Helmets'));
});

test('ошибки, порядок, удаление', async () => {
  await assert.rejects(kbSave(boss, { title: '', body: 'x' }), /title_required/);
  await assert.rejects(kbSave(boss, { title: 'x', body: ' ' }), /body_required/);
  await assert.rejects(kbSave(boss, { id: 9999, title: 'x', body: 'y' }), /unknown_item/);
  const before = kbList().map((x) => x.id);
  const last = before.at(-1);
  kbMove(last, -1);
  const after = kbList().map((x) => x.id);
  assert.equal(after.at(-2), last);
  kbMove(after[0], -1); // первый выше не поднимается
  assert.deepEqual(kbList().map((x) => x.id), after);
  kbDelete(last);
  assert.ok(!kbList().some((x) => x.id === last));
  assert.throws(() => kbDelete(last), /unknown_item/);
});
