// База знаний: три правила из миграции (доставка, часы, права), предоплата и пробег, текст для ботов, пункты сайта по языкам,
// перевод без ИИ (ключа нет) — пункт сохраняется, перевод руками — как есть
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
const kb = await import('../src/kb.js');
const { kbList, kbText, kbSite, kbSave, kbDelete, kbMove, kbVersion, deliveryThb, setDeliveryThb } = kb;

const boss = { email: 'boss@test', name: 'Boss' };
const empty = { en: { title: '', body: '' }, th: { title: '', body: '' }, zh: { title: '', body: '' } };

test('миграция: три правила для ботов и сайта + «Предоплата брони», «Пробег» и «Страховка», с переводами', () => {
  const items = kbList();
  assert.equal(items.length, 6);
  assert.equal(items.filter((x) => x.key === 'prepay_terms').length, 1);
  const km = items.find((x) => x.key === 'mileage_terms');
  assert.equal(km.section, 'rent');
  assert.match(kbText('client'), /Пробег: В стоимость аренды включено 100 км в сутки\..*Безлимитный пробег на весь срок аренды можно приобрести за 2 000 ฿/);
  assert.match(kbText('staff'), /100 км в сутки/);
  assert.ok(kbSite('en').some((x) => x.title === 'Mileage' && /2,000 THB/.test(x.body)));
  assert.ok(kbSite('th').some((x) => x.title === 'ระยะทาง'));
  assert.ok(items.every((x) => x.client && x.staff && x.site));
  assert.match(kbText('client'), /Доставка по Пхукету: Доставка и возврат по всему Пхукету, место не важно\. С 11:00 до 18:00 — 500 ฿ в одну сторону/);
  assert.match(kbText('client'), /В другое время — 900 ฿.*обычно это 800 ฿/);
  assert.match(kbText('staff'), /до 18:00/);
  for (const lang of ['ru', 'en', 'th', 'zh']) assert.equal(kbSite(lang).length, 6, lang);
  // Страховка: только мотоциклы и скутеры, Por Ror Bor, «оплачивает арендатор — по договору»
  const ins = items.find((x) => x.key === 'insurance_terms');
  assert.equal(ins.section, 'rent');
  assert.equal(ins.icon, '🛡');
  assert.match(kbText('client'), /Страховка мотоциклов и скутеров: Наши мотоциклы и скутеры застрахованы обязательной страховкой Por Ror Bor/);
  assert.match(kbText('client'), /лечение — до 80 000 ฿ на человека/);
  assert.match(kbText('client'), /оплачивает арендатор — по договору/);
  assert.match(kbText('staff'), /Por Ror Bor/);
  assert.ok(kbSite('en').some((x) => x.title === 'Motorbike and scooter insurance' && /under the rental agreement/.test(x.body) && x.body.includes('\n')));
  assert.ok(kbSite('th').some((x) => /พ\.ร\.บ\./.test(x.body)));
  assert.ok(kbSite('zh').some((x) => x.title === '摩托车和踏板车保险'));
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
  assert.equal(kbSite('en').length, 6);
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
  // Порядок — внутри раздела «Правил»: второй пункт того же раздела встаёт выше первого
  await kbSave(boss, { icon: '📌', title: 'Порядок', body: 'Тест порядка.', client: false, staff: true, site: false, tr: empty });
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

test('цена доставки: по умолчанию 500, новая цена правит пункт о доставке и переводы', () => {
  assert.equal(deliveryThb(), 500);
  assert.match(kbText('client'), /Цена доставки \(из настроек, точная\): по всему Пхукету, место не важно\. С 11:00 до 18:00 — 500 ฿ за одну поездку/);
  assert.match(kbText('client'), /В другое время \(сверхурочно\) — 900 ฿ за поездку.*обычно 800 ฿/);
  assert.throws(() => setDeliveryThb(boss, -1), /bad_price/);
  assert.throws(() => setDeliveryThb(boss, 12.5), /bad_price/);
  assert.throws(() => setDeliveryThb(boss, ''), /bad_price/);
  assert.throws(() => setDeliveryThb(boss, 'abc'), /bad_price/);
  assert.equal(deliveryThb(), 500);
  const v = kbVersion();
  const out = setDeliveryThb(boss, 1500);
  assert.deepEqual(out, { price: 1500, kbUpdated: 1, kbMissing: false });
  assert.equal(deliveryThb(), 1500);
  assert.ok(kbVersion() > v);
  const item = kbList().find((x) => /Доставка/.test(x.title));
  assert.match(item.body, /С 11:00 до 18:00 — 1\s500 ฿ в одну сторону.*900 ฿.*800 ฿/);
  assert.match(item.tr.en.body, /1,500 ฿ each way/);
  assert.match(item.tr.th.body, /1,500 ฿/);
  assert.match(item.tr.zh.body, /1,500 ฿/);
  assert.equal(item.updatedBy, 'Boss');
  assert.match(kbText('client'), /1\s500 ฿ за одну поездку/);
  // Обратно: «1 500» и «1,500» в тексте узнаются как старая цена
  assert.deepEqual(setDeliveryThb(boss, '600'), { price: 600, kbUpdated: 1, kbMissing: false });
  const back = kbList().find((x) => x.id === item.id);
  assert.match(back.body, /— 600 ฿ в одну сторону/);
  assert.match(back.tr.en.body, /600 ฿ each way/);
  // Та же цена — ничего не меняем
  assert.deepEqual(setDeliveryThb(boss, 600), { price: 600, kbUpdated: 0, kbMissing: false });
});

test('цены доставки в другое время и к открытию: правят пункт разом, без двойной замены', () => {
  const { deliveryPrices, setDeliveryPrices } = kb;
  assert.deepEqual(deliveryPrices(), { day: 600, overtime: 900, early: 800 });
  assert.throws(() => setDeliveryPrices(boss, { overtime: -5 }), /bad_price/);
  // Новая «ранняя» равна старой «сверхурочной» — заменяется один раз
  const out = setDeliveryPrices(boss, { overtime: 1000, early: 900 });
  assert.deepEqual(out, { prices: { day: 600, overtime: 1000, early: 900 }, kbUpdated: 1, kbMissing: false });
  const item = kbList().find((x) => /Доставка/.test(x.title));
  assert.match(item.body, /В другое время — 1\s000 ฿.*обычно это 900 ฿/);
  assert.match(item.tr.en.body, /other times — 1,000 ฿.*usually 900 ฿/);
  assert.match(kbText('client'), /сверхурочно\) — 1\s000 ฿ за поездку.*обычно 900 ฿/);
  assert.deepEqual(setDeliveryPrices(boss, { overtime: 900, early: 800 }).prices, { day: 600, overtime: 900, early: 800 });
});

test('цена доставки: в базе знаний старой цены нет — сообщаем', async () => {
  const item = kbList().find((x) => /Доставка/.test(x.title));
  await kbSave(boss, { ...item, body: 'Доставка по Пхукету — уточняйте у менеджера.', tr: item.tr });
  const out = setDeliveryThb(boss, 700);
  assert.equal(out.kbMissing, true);
  assert.equal(deliveryThb(), 700);
});
