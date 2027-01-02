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

test('миграция: три правила для ботов и сайта + «Предоплата брони», «Пробег», «Страховка» (без сайта), «Документы» и «Поездки», с переводами', () => {
  const items = kbList();
  assert.equal(items.length, 12);
  assert.equal(items.filter((x) => x.key === 'prepay_terms').length, 1);
  const km = items.find((x) => x.key === 'mileage_terms');
  assert.equal(km.section, 'rent');
  assert.match(kbText('client'), /Пробег: В стоимость аренды включено 100 км в сутки\..*Безлимитный пробег на весь срок аренды можно приобрести за 2 000 ฿/);
  assert.match(kbText('staff'), /100 км в сутки/);
  assert.ok(kbSite('en').some((x) => x.title === 'Mileage' && /2,000 THB/.test(x.body)));
  assert.ok(kbSite('th').some((x) => x.title === 'ระยะทาง'));
  assert.ok(items.every((x) => x.client && x.staff));
  const offSite = ['insurance_terms', 'payment_terms', 'helmet_terms', 'child_seat_terms', 'islands_terms'];
  assert.ok(items.every((x) => x.site === !offSite.includes(x.key)), 'на сайте всё, кроме страховки и ответов на частые вопросы');
  assert.match(kbText('client'), /Доставка по Пхукету: Доставка и возврат по всему Пхукету, место не важно\. С 11:00 до 18:00 — 500 ฿ в одну сторону/);
  assert.match(kbText('client'), /В другое время — 900 ฿.*обычно это 800 ฿/);
  assert.match(kbText('staff'), /до 18:00/);
  for (const lang of ['ru', 'en', 'th', 'zh']) {
    assert.equal(kbSite(lang).length, 7, lang);
    assert.ok(!kbSite(lang).some((x) => /PRB|Por Ror Bor/.test(x.body)), `страховки нет на сайте (${lang})`);
  }
  // Страховка (миграция 68): полис PRB для автомобилей, скутеров и мотоциклов — текст владельца, переводы, не на сайте
  const ins = items.find((x) => x.key === 'insurance_terms');
  assert.equal(ins.section, 'rent');
  assert.equal(ins.icon, '🛡');
  assert.equal(ins.title, 'Страховка: автомобили, скутеры и мотоциклы');
  assert.equal(ins.updatedBy, 'система');
  assert.match(ins.body, /^Полис Por Ror Bor \(PRB\) включён в стоимость аренды всех автомобилей, скутеров и мотоциклов\.\n/);
  assert.match(ins.body, /1\. Автомобили\n- Повреждение арендованного автомобиля\. При страховом случае клиент оплачивает фактическую стоимость ремонта в пределах 20 000 бат\./);
  assert.match(ins.body, /2\. Скутеры\n- Повреждение арендованного скутера\. Клиент возмещает ущерб скутеру в полном объёме\./);
  assert.match(ins.body, /3\. Мотоциклы\n- Повреждение арендованного мотоцикла\./);
  assert.equal((ins.body.match(/Ущерб транспорту и другому имуществу третьих лиц не покрывается/g) || []).length, 2, 'скутеры и мотоциклы');
  assert.ok(!/80 000|500 000/.test(ins.body), 'старых сумм PRB нет');
  // Клиентскому боту — с пометкой «только на вопрос», сотрудникам — как есть
  assert.match(kbText('client'), /- \[Only when the client asks about insurance\] Страховка: автомобили, скутеры и мотоциклы: Полис Por Ror Bor/);
  assert.match(kbText('staff'), /\n- Страховка: автомобили, скутеры и мотоциклы: Полис Por Ror Bor/);
  assert.ok(!kbText('staff').includes('[Only when'));
  assert.equal(ins.tr.en.title, 'Insurance: cars, scooters and motorbikes');
  assert.match(ins.tr.en.body, /up to 20,000 THB/);
  assert.match(ins.tr.th.body, /20,000 บาท/);
  assert.match(ins.tr.zh.body, /20,000 泰铢/);
  for (const l of ['en', 'th', 'zh']) assert.equal(ins.tr[l].body.split('\n').length, ins.body.split('\n').length, `строк столько же (${l})`);
  assert.match(kbSite('en')[0].body, /500 ฿/);
  // Частые вопросы, на которые бот не знал ответа (миграция 101): слова владельца и менеджера, с переводами
  assert.match(kbText('client'), /Чем можно платить: .*Банковские карты не принимаем/);
  assert.match(kbText('client'), /Шлемы: К скутеру или мотоциклу один обычный шлем даём бесплатно.*200 ฿.*400 ฿.*500 ฿.*800 ฿/);
  assert.match(kbText('client'), /Детское кресло: .*500 ฿ за всю аренду.*1 000 ฿/);
  // Решение владельца 02.01: сами поехать на острова можно, доставка и забор — только по Пхукету
  assert.match(kbText('client'), /Панган, Самуи и другие острова: .*можно поехать на острова.*только по Пхукету/);
  assert.doesNotMatch(kbText('client'), /точную сумму считает менеджер/);
  for (const key of offSite.slice(1)) for (const l of ['en', 'th', 'zh']) assert.ok(items.find((x) => x.key === key).tr[l].body, `${key} ${l}`);
  // Документы и поездки за пределы Пхукета (миграция 70): ответы владельца 18.12 — для бота, сотрудников и сайта
  const doc = items.find((x) => x.key === 'documents_terms');
  assert.equal(doc.section, 'rent');
  assert.equal(doc.title, 'Документы для аренды');
  assert.ok(doc.client && doc.staff && doc.site);
  assert.match(doc.body, /паспорт или водительские права\. Подойдёт и фото документа\. Оригинал в залог не берём/);
  assert.match(doc.body, /Разрешение на работу \(work permit\) паспорт или права не заменяет/);
  assert.match(doc.body, /ни для скутеров и мотоциклов, ни для автомобилей/);
  const trip = items.find((x) => x.key === 'trips_terms');
  assert.equal(trip.title, 'Поездки за пределы Пхукета');
  assert.match(trip.body, /Предупреждать заранее не нужно, доплаты за выезд нет/);
  assert.match(trip.body, /100 км в сутки.*2 000 ฿/);
  assert.match(kbText('client'), /- Документы для аренды: Для аренды нужен документ/);
  assert.match(kbText('client'), /- Поездки за пределы Пхукета: На любой нашей технике/);
  assert.ok(!kbText('client').includes('[Only when the client asks about insurance] Документы'));
  assert.ok(kbSite('en').some((x) => x.title === 'Documents for rental' && /work permit/.test(x.body)));
  assert.ok(kbSite('th').some((x) => x.title === 'เดินทางออกนอกภูเก็ต'));
  assert.ok(kbSite('zh').some((x) => x.title === '离开普吉岛出行' && /2,000泰铢/.test(x.body)));
});

test('новый пункт для сайта без ИИ: сохранён, на других языках не показан', async () => {
  const v = kbVersion();
  const { item, trError } = await kbSave(boss, { icon: '🛵', title: 'Шлемы-тест', body: 'Два шлема бесплатно.', client: true, staff: false, site: true, tr: empty });
  assert.equal(trError, 'ai_no_key');
  assert.ok(kbVersion() > v);
  assert.equal(item.title, 'Шлемы-тест');
  assert.ok(kbText('client').includes('Шлемы-тест: Два шлема бесплатно.'));
  assert.ok(!kbText('staff').includes('Шлемы-тест'));
  assert.ok(kbSite('ru').some((x) => x.title === 'Шлемы-тест'));
  assert.ok(!kbSite('en').some((x) => x.body.includes('helmet')));
  assert.equal(kbSite('en').length, 7);
});

test('перевод руками: сохраняется как есть, ИИ не нужен', async () => {
  const id = kbList().find((x) => x.title === 'Шлемы-тест').id;
  const tr = { en: { title: 'Helmets', body: 'Two helmets free.' }, th: { title: 'หมวกกันน็อก', body: 'ฟรีสองใบ' }, zh: { title: '头盔', body: '免费两个头盔。' } };
  const { item, trError } = await kbSave(boss, { id, icon: '🛵', title: 'Шлемы-тест', body: 'Два шлема бесплатно.', client: true, staff: false, site: true, tr });
  assert.equal(trError, null);
  assert.equal(item.tr.en.title, 'Helmets');
  assert.ok(kbSite('zh').some((x) => x.title === '头盔'));
});

test('русский текст поменяли, перевод не тронули, ИИ недоступен — старый перевод убран', async () => {
  const x = kbList().find((i) => i.title === 'Шлемы-тест');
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

test('миграция 68 на базе прода: ручной текст страховки заменён, с сайта снят, пример в сохранённом стиле бота — новый', async () => {
  const { MIGRATIONS, STYLE_INS_NEW } = await import('../src/migrations.js');
  const { CLIENT_STYLE_DEFAULT } = await import('../src/botStyle.js');
  const { raw } = await import('../src/db.js');
  const old = '> **JET Mobility:** I’ll check the policy for your car and the terms of your rental, including any excess. I’ll confirm what applies to scratches once I’ve checked both.';
  // Как на сервере: правило поправили руками, оно на сайте; стиль бота сохранён со старым примером
  raw.prepare("UPDATE kb_items SET title = 'Страховка мотоциклов, скутеров и автомобилей', body = 'Ручной текст', for_site = 1, updated_by = 'Админ' WHERE key = 'insurance_terms'").run();
  raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('bots.client.style', ?)").run(`Мой стиль\n${old}\nконец`);
  const logs = raw.prepare('SELECT COUNT(*) n FROM rules_log').get().n;
  MIGRATIONS.find((m) => m.version === 68).up(raw);
  const ins = kbList().find((x) => x.key === 'insurance_terms');
  assert.equal(ins.title, 'Страховка: автомобили, скутеры и мотоциклы');
  assert.equal(ins.site, false);
  assert.ok(ins.client && ins.staff);
  assert.match(ins.body, /^Полис Por Ror Bor/);
  assert.equal(raw.prepare('SELECT COUNT(*) n FROM rules_log').get().n, logs + 1);
  assert.match(raw.prepare('SELECT what FROM rules_log ORDER BY id DESC LIMIT 1').get().what, /изменён текст/);
  assert.equal(raw.prepare("SELECT value FROM settings WHERE key = 'bots.client.style'").get().value, `Мой стиль\n${STYLE_INS_NEW}\nконец`);
  assert.ok(CLIENT_STYLE_DEFAULT.includes(STYLE_INS_NEW), 'стандартный стиль — с тем же примером');
  assert.ok(!CLIENT_STYLE_DEFAULT.includes(old));
  // Владелец свой пример переписал — стиль не трогаем; правила нет — создаётся заново
  raw.prepare("UPDATE settings SET value = 'Свой стиль' WHERE key = 'bots.client.style'").run();
  raw.prepare("DELETE FROM kb_items WHERE key = 'insurance_terms'").run();
  MIGRATIONS.find((m) => m.version === 68).up(raw);
  assert.equal(raw.prepare("SELECT value FROM settings WHERE key = 'bots.client.style'").get().value, 'Свой стиль');
  assert.equal(kbList().filter((x) => x.key === 'insurance_terms' && !x.site).length, 1);
});
