// 🌐 Правка текстов kokoncar.com в Wix (#672): исправляется только ошибка из списка, прежний текст сохраняется,
// чужие поля и цены целы, без прав ключа ничего не меняется. Wix и Docker — подставные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fixText, describe, main, pageKey, EXIT } from '../src/wixTexts.js';
import { specConflict } from '../src/site/specCheck.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kokon-wix-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const repo = fileURLToPath(new URL('../..', import.meta.url));

const PRICES = 'High season prices, 20 Dec – 20 Jan, per day:\n1–2 days — 1.480฿\nDeposit — 6.000฿';
const MG3 = `Sporty and playful, the MG3 Max brings energy to your trip. 194 hp Hybrid+ gives you extra punch for road trips.\nConsumption less than 3l/100km\n✈️ Delivery to the client.\n${PRICES}`;
const HARLEY = '⚡Harley Davidson NEW Sportster S 1250 cc. ⚡\nThe new generation of Harley Davidson. The most complete package with a bunch of extras and accessories and tuning. 2023, without mileage.\nThe Harley-Davidson Sportster is a versatile range of motorcycles, each with its own unique characteristics. Sportsters are known for their classic styling, agility, and accessibility for riders of all levels.';

test('исправлено только неверное: цены и остальной текст на месте, второй запуск ничего не меняет', () => {
  const out = fixText(MG3, 'MG3 Max');
  assert.match(out, /The 1\.5 petrol engine \(106 hp\)/);
  assert.doesNotMatch(out, /Hybrid|194|3l\/100km/);
  assert.ok(out.endsWith(`✈️ Delivery to the client.\n${PRICES}`));
  assert.equal(fixText(out, 'MG3 Max'), out);
  assert.equal(specConflict('MG3', out), null, 'новый текст сходится с проверенными данными');
});

test('ошибка узнаётся с неразрывными пробелами и другим апострофом; похожая верная строка не тронута', () => {
  assert.equal(fixText('⚡Yamaha Niken GT⚡\nQuick shifter.\u00a0 The\u00a0engine is 900 cc.'), '⚡Yamaha Niken GT⚡\nQuick shifter.\u00a0 The engine is 847 cc.');
  assert.match(fixText('A compact SUV made for Phuket\'s mix. With 150 hp, it feels confident.\nConsumption less than 4l/100km\nx'), /With 110 hp, it feels confident\.\nx$/);
  const cruze = 'A steady sedan, the Chevrolet Cruze.\nConsumption less than 4l/100km';
  assert.equal(fixText(cruze, 'Cruze'), cruze, 'эта строка у Cruze — не из списка ошибок');
});

test('описание Harley снято только у Meteor; заголовки двух Honda меняются местами один раз', () => {
  assert.match(fixText(`${HARLEY}\n${PRICES}`, 'Meteor 350 YELLOW'), /^⚡ROYAL ENFIELD METEOR 350⚡[\s\S]*350cc single[\s\S]*Deposit — 6\.000฿$/);
  assert.equal(fixText(HARLEY, 'New Sportster S 1250 BLACK'), HARLEY);
  const cb = fixText('⚡HONDA CBR 650 RR Stage 2⚡\nThe Honda CB 650 R is a stylish naked bike.');
  const cbr = fixText('⚡HONDA CB 650 R stage 2 ⚡\nThe Honda CBR 650 RR is a sportier variant.');
  assert.match(cb, /^⚡HONDA CB 650 R Stage 2⚡/);
  assert.match(cbr, /^⚡HONDA CBR 650 RR stage 2 ⚡/);
  assert.equal(fixText(cb), cb);
  assert.equal(fixText(cbr), cbr);
});

test('описание без слов о технике получает первую строку, с описанием — нет', () => {
  assert.equal(fixText(PRICES, 'ADV-350 ULTRA'), `Honda ADV 350 — 330 cm³ automatic scooter.\n${PRICES}`);
  assert.equal(fixText(PRICES, 'Click 160'), PRICES);
});

// Подставной Wix: коллекции, переводы, права ключа
function wix({ translations = true, writable = true, broken = null } = {}) {
  const db = {
    Cars: [{ _id: 'c1', title: 'MG', model: 'MG3 Max', longDescription: MG3, price: 'from 680฿', 'link-cars-1-model-2': '/cars-1/mg3-max' }],
    Items: [{ _id: 'm1', title: 'Meteor 350 YELLOW', brand: 'Royal Enfild', shortDescription: `${HARLEY}\n${PRICES}` }],
    Scooters: [{ _id: 's1', model1: 'V200', shortDescription: `Lambretta V200 — 200 cm³ scooter.\n${PRICES}` }]
  };
  const contents = [{ id: 't1', schemaId: 'sc', entityId: 'c1', locale: 'ru', publishStatus: 'PUBLISHED',
    fields: { longDescription: { textValue: 'MG3 Max добавит энергии. 194-сильный гибрид+ обеспечит дополнительную мощность для дальних поездок.\nРасход топлива менее 3 л/100 км\nЗалог — 6.000฿' }, price: { textValue: 'от 680฿' } } }];
  const calls = [];
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => structuredClone(body), text: async () => JSON.stringify(body) });
  const fetchImpl = async (url, { method, headers, body }) => {
    const p = new URL(url).pathname;
    const b = body ? JSON.parse(body) : null;
    calls.push(`${method} ${p}`);
    if (headers.Authorization !== 'good') return reply(403, {});
    if (p.startsWith('/translation-content') && !translations) return reply(403, {});
    if (p === '/wix-data/v2/items/query') return reply(200, { dataItems: db[b.dataCollectionId].slice(b.query.paging.offset).map((data) => ({ id: data._id, data })) });
    if (p === '/translation-content/v1/contents/query') {
      const f = b.query.filter || {};
      return reply(200, { contents: contents.filter((c) => (!f.locale || c.locale === f.locale) && (!f.id || c.id === f.id)), pagingMetadata: { cursors: {} } });
    }
    if (method !== 'PATCH' || !writable) return reply(403, {});
    if (p.startsWith('/wix-data/')) {
      const it = db[b.dataCollectionId].find((x) => x._id === b.patch.dataItemId);
      if (it._id === broken) return reply(500, { message: 'oops' });
      for (const m of b.patch.fieldModifications) it[m.fieldPath] = m.setFieldOptions.value;
      return reply(200, { dataItem: { id: it._id, data: it } });
    }
    // Строгий Wix: чего нет в запросе, то пропадает
    contents.find((c) => c.id === b.content.id).fields = b.content.fields;
    return reply(200, { content: {} });
  };
  return { db, contents, calls, fetchImpl };
}

async function run(cmd, w, dir, key = 'good', texts = {}) {
  const env = { DATA_DIR: process.env.DATA_DIR, WIX_TEXTS_KEY: process.env.WIX_TEXTS_KEY };
  Object.assign(process.env, { DATA_DIR: path.join(root, dir), WIX_TEXTS_KEY: key });
  const lines = [];
  try { return { code: await main([cmd], { fetchImpl: w.fetchImpl, log: (s) => lines.push(s), texts: texts.ru || texts.zh ? texts : { ru: texts }, wait: async () => {} }), get out() { return lines.join('\n'); } }; } finally {
    for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

test('показать → исправить → вернуть: прежние тексты восстанавливаются слово в слово', async () => {
  const w = wix();
  const before = structuredClone([w.db, w.contents]);
  const shown = await run('show', w, 'full');
  assert.equal(shown.code, EXIT.ok);
  assert.match(shown.out, /● MG3 Max \(английский\)\n {3}было: .*194 hp Hybrid\+/);
  assert.match(shown.out, /MG3 Max \(русский\)/);
  assert.match(shown.out, /Итого правок: 5\./);
  assert.ok(!w.calls.some((c) => c.startsWith('PATCH')), 'показ ничего не меняет');
  assert.deepEqual([w.db, w.contents], before);

  const done = await run('apply', w, 'full');
  assert.equal(done.code, EXIT.ok, done.out);
  assert.match(done.out, /Записано: правок: 5\. Повторная проверка: осталось — 0/);
  assert.match(w.db.Cars[0].longDescription, /106 hp/);
  assert.equal(w.db.Items[0].brand, 'Royal Enfield');
  assert.equal(w.db.Items[0].title, 'Meteor 350 YELLOW', 'из названия Wix делает адрес страницы');
  assert.match(w.contents[0].fields.longDescription.textValue, /106 л\. с\..*\nЗалог — 6\.000฿$/);
  assert.equal(w.contents[0].fields.price.textValue, 'от 680฿', 'остальные поля перевода целы');
  assert.equal((await run('show', w, 'full')).code, EXIT.nothing);

  w.db.Scooters[0].shortDescription = 'Новый текст, который вписали потом';
  const back = await run('undo', w, 'full');
  assert.match(back.out, /Вернул прежние тексты: 4\. Не трогал, их потом поменяли в Wix: V200/);
  assert.equal(w.db.Cars[0].longDescription, MG3);
  assert.deepEqual(w.contents, before[1]);
  assert.equal((await run('undo', w, 'full')).code, EXIT.nothing, 'второй раз возвращать нечего');
});

test('права ключа: нет доступа — ничего не меняем и говорим, к чему не пускает', async () => {
  const closed = wix();
  assert.equal((await run('show', closed, 'closed', 'bad')).code, EXIT.noItems);
  const partial = wix({ translations: false });
  const shown = await run('show', partial, 'partial');
  assert.equal(shown.code, EXIT.noTranslations);
  assert.match(shown.out, /Итого правок: 4\./);
  const readOnly = wix({ writable: false });
  const r = await run('apply', readOnly, 'readonly');
  assert.equal(r.code, EXIT.noItems);
  assert.match(r.out, /Записано 0 из 5/);
});

test('Wix сломался посередине: остановились, сделанное можно вернуть', async () => {
  const w = wix({ broken: 'm1' });
  const r = await run('apply', w, 'broken');
  assert.equal(r.code, EXIT.failed);
  assert.match(r.out, /Записано 1 из 5\.\n {3}остановился на «Meteor 350 YELLOW»/);
  assert.match(w.db.Scooters[0].shortDescription, /200 cm³/, 'после ошибки дальше не идём');
  assert.match((await run('undo', w, 'broken')).out, /Вернул прежние тексты: 1\./);
  assert.equal(w.db.Cars[0].longDescription, MG3);
});

test('длинная строка в показе сокращается до места, где она меняется', () => {
  const long = `${'слово '.repeat(60)}ОШИБКА${' конец'.repeat(60)}`;
  const text = describe([{ kind: 'item', name: 'X', lang: 'русский', field: 'f', before: long, after: long.replace('ОШИБКА', 'ВЕРНО') }]);
  assert.match(text, /было: {2}….*ОШИБКА.*…\n {3}стало: ….*ВЕРНО.*…/);
  assert.ok(text.length < 400);
});

// ── Русские описания (#673) ─────────────────────────────────────────────────
const WIX_RU = JSON.parse(fs.readFileSync(new URL('../src/wixRu.json', import.meta.url), 'utf8'));
const BIKE = '❗ Сейчас этой модели нет в наличии — напишите нам.\nHonda CB150R\nЛёгкий городской мотоцикл: 149 см³, механическая коробка на шесть передач.\nЗалог — 6.000฿';
const SCOOT = 'Honda X-ADV 750, 2023 г.\nБольшой скутер с характером мотоцикла: два цилиндра, 745 см³.\nЗалог — 30.000฿';
const CAR = 'BYD Atto 1, электромобиль\nКомпактный городской электромобиль: мотор 55 кВт (75 л. с.), запас хода 300 км.\nЗалог — 6.000฿';
const TEXTS = { 'cars-1/atto': CAR, 'motorbikes-1/cb-150-r': BIKE, 'scooters/x-adv750': SCOOT };

/**
 * Подставной Wix строже настоящего: чего нет в PATCH — пропадает, запись не по схеме — отказ.
 * scooters — перевод раздела «Скутеры»: 'schema' (настроен), 'off' (выключен), 'odd' (включён, но схемы не видно),
 * 'live' — как на сайте 28.12: перевод включён для других полей, а поля longDescription в разделе нет, хотя текст в карточках есть.
 * twice — как у 18 мотоциклов 28.12: у записи m1 есть прежний русский перевод под старой схемой, сайт его не читает; у новых m2 и m3 перевод один
 * hidden — чьи переводы сайт не показывает (true — все); cure — чем это лечится: 'publish', 'recreate', 'touch', null — ничем
 * lists — как Wix показывает схемы: 'all' (все сразу), 'pages' (сначала общие, разделы на второй странице), 'byId' (в списке их нет совсем)
 */
function wixRu({ scooters = 'schema', atto = null, broken = null, busy = 0, hidden = false, lists = 'all', wipes = false, twice = false, cure = null, lose = false } = {}) {
  const db = {
    Cars: [{ _id: 'c1', model: 'Atto', longDescription: 'BYD Atto 1 — Electric.\nDeposit — 6.000฿', 'link-cars-all': '/cars/', 'link-cars-1-model-2': '/cars-1/atto' }, { _id: 'c2', model: 'City', longDescription: 'Honda City' }],
    Items: [{ _id: 'm1', title: 'CB 150 R', shortDescription: '⚡HONDA CB 150 R⚡\nDeposit — 6.000฿' }],
    Scooters: [{ _id: 's1', model1: 'Honda', model: 'X-ADV 750', shortDescription: 'Honda X-ADV 750 — scooter.', longDescription: 'Honda X-ADV 750 — scooter.\nDeposit — 30.000฿', 'link-scooters-1-title': '/scooters/x-adv750' }]
  };
  const contents = [{ id: 't2', schemaId: 'cars', entityId: 'c2', locale: 'ru', publishStatus: 'PUBLISHED', fields: { longDescription: { textValue: 'Седан', published: true } } }];
  if (atto) contents.push({ id: 't1', schemaId: 'cars', entityId: 'c1', locale: 'ru', publishStatus: 'PUBLISHED', fields: { price: { textValue: 'от 480฿', published: true }, ...(atto === true ? {} : { longDescription: { textValue: atto, published: true } }) } });
  const schema = (id, entityType, field) => ({ id, key: { appId: 'data', entityType, scope: 'SITE' }, fields: { [field]: { type: 'LONG_TEXT' }, price: { type: 'SHORT_TEXT' } } });
  const schemas = [schema('cars', 'Cars', 'longDescription'), schema('items', 'Items', 'shortDescription'), schema('header', 'menu-items', 'label')];
  if (twice) {
    db.Items.push({ _id: 'm2', title: 'Versys 650', shortDescription: 'Kawasaki Versys 650 — motorbike.' }, { _id: 'm3', title: 'Bobber', shortDescription: '⚡Bobber⚡' });
    schemas.push(schema('items-old', 'ItemsOld', 'shortDescription'));
    contents.push({ id: 'o1', schemaId: 'items-old', entityId: 'm1', locale: 'ru', publishStatus: 'PUBLISHED', fields: { shortDescription: { textValue: '⚡HONDA CB 150 R⚡', published: true } } },
      ...['m2', 'm3'].map((id) => ({ id: `o${id}`, schemaId: 'items', entityId: id, locale: 'ru', publishStatus: 'PUBLISHED', fields: { price: { textValue: 'от 480฿', published: true } } })));
  }
  if (scooters === 'schema') schemas.push(schema('scooters', 'Scooters', 'longDescription'));
  if (scooters === 'live') {
    // Часть полей скутеров уже переведена: схема раздела есть, описания в ней нет
    schemas.push(schema('scooters', 'Scooters', 'shortDescription'));
    contents.push({ id: 't3', schemaId: 'scooters', entityId: 's1', locale: 'ru', publishStatus: 'PUBLISHED', fields: { shortDescription: { textValue: 'Скутер', published: true, updatedBy: 'USER' } } });
  }
  const multilingual = (...keys) => ({ type: 'MULTILINGUAL', multilingualOptions: { translatableFieldKeys: keys } });
  const live = scooters === 'live';
  const plugins = { Cars: [multilingual('longDescription', 'price')], Items: [multilingual('shortDescription', 'price')], Scooters: scooters === 'odd' ? [multilingual('longDescription')] : live ? [{ type: 'PUBLISH' }, multilingual('model', 'shortDescription')] : [{ type: 'PUBLISH' }] };
  const columns = { Cars: ['model', 'longDescription', 'price'], Items: ['title', 'shortDescription', 'price'], Scooters: ['model1', 'model', 'shortDescription', ...(live ? [] : ['longDescription'])] };
  const service = Array.from({ length: 12 }, (_, i) => schema(`common${i}`, `wixui.Part${i}`, 'text'));
  let fresh = 1;
  const calls = [];
  const gone = new Set();
  let pending = 2;
  const dark = new Set([].concat(hidden || []));
  const lit = (id, how) => { if (how === cure) dark.delete(id); };
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => structuredClone(body), text: async () => JSON.stringify(body) });
  const fetchImpl = async (url, { method, body }) => {
    const u = new URL(url);
    const p = u.pathname;
    const b = body ? JSON.parse(body) : null;
    if (method === 'GET') assert.equal(body, undefined, 'у GET нет тела');
    calls.push(`${method} ${p}`);
    if (busy > 0 && method === 'POST' && p === '/translation-content/v1/contents') { busy--; return reply(429, {}); }
    if (p === '/wix-data/v2/items/query') {
      return reply(200, { dataItems: db[b.dataCollectionId].slice(b.query.paging.offset).map((data) => {
        const tr = b.language && !dark.has(true) ? contents.find((c) => c.entityId === data._id && c.locale === b.language && c.schemaId !== 'items-old' && !dark.has(data._id)) : null;
        return { id: data._id, data: { ...data, ...Object.fromEntries(Object.entries(tr?.fields || {}).filter(([, v]) => v.published).map(([k, v]) => [k, v.textValue])) } };
      }) });
    }
    if (p === '/translation-schema/v1/schemas/site') {
      if (scooters === 'on' && --pending < 0) scooters = 'schema';
      const known = scooters === 'schema' && !schemas.some((s) => s.id === 'scooters') ? [...schemas, schema('scooters', 'Scooters', 'longDescription')] : schemas;
      if (lists === 'all') return reply(200, { schemas: known });
      const second = u.searchParams.get('paging.cursor') === 'next';
      return reply(200, { schemas: second && lists === 'pages' ? known : service, pagingMetadata: { cursors: second || lists === 'byId' ? {} : { next: 'next' } } });
    }
    if (p === '/translation-schema/v1/schemas/query') return reply(200, { schemas: [] });
    if (method === 'GET' && p.startsWith('/translation-schema/v1/schemas/')) {
      const [, entityType] = p.match(/app-id\/data\/entity-type\/(\w+)\/scope\/SITE$/) || [];
      const s = schemas.find((x) => (entityType ? x.key.entityType === entityType : x.id === p.split('/').at(-1)));
      return s ? reply(200, { schema: s }) : reply(404, {});
    }
    if (p === '/wix-data/v2/collections/create-field') {
      assert.deepEqual(b, { dataCollectionId: 'Scooters', field: { key: 'longDescription', displayName: 'Long description', type: 'TEXT' } });
      columns.Scooters.push('longDescription');
      if (wipes) db.Scooters[0].longDescription = '';
      return reply(200, {});
    }
    if (method === 'GET' && p.startsWith('/wix-data/v2/collections/')) return reply(200, { collection: { id: p.split('/').at(-1), plugins: plugins[p.split('/').at(-1)] || [], fields: columns[p.split('/').at(-1)].map((key) => ({ key, displayName: key })) } });
    if (/-multilingual-plugin$/.test(p)) {
      const keys = b.multilingualOptions.translatableFieldKeys;
      const on = plugins[b.dataCollectionId].some((x) => x.type === 'MULTILINGUAL');
      assert.equal(p.includes('/update-'), on, 'включённый перевод обновляем, выключенный — добавляем');
      // Новое поле Wix замечает не сразу
      if (live && (!columns.Scooters.includes('longDescription') || fresh-- > 0)) return reply(400, { message: 'WDE0147: Field [longDescription] is not in schema Scooters.' });
      plugins[b.dataCollectionId] = [multilingual(...keys)];
      if (live) schemas.find((x) => x.id === 'scooters').fields.longDescription = { type: 'LONG_TEXT' };
      else if (scooters !== 'odd') scooters = 'on';
      return reply(200, {});
    }
    if (p === '/translation-content/v1/contents/query') {
      const f = b.query.filter || {};
      return reply(200, { contents: contents.filter((c) => ['locale', 'id', 'entityId'].every((k) => !f[k] || (f[k].$in ? f[k].$in.includes(c[k]) : c[k] === f[k]))), pagingMetadata: { cursors: {} } });
    }
    if (p === '/translation-published-content/v3/published-contents/query') {
      const f = b.query.filter;
      assert.deepEqual([f['schemaKey.appId'], f['schemaKey.scope']], ['data', 'SITE'], 'Wix требует ключ схемы целиком');
      const id = schemas.find((x) => x.key.entityType === f['schemaKey.entityType']).id;
      return reply(200, { publishedContent: contents.filter((c) => c.schemaId === id && f.entityId.$in.includes(c.entityId) && !dark.has(c.entityId)).map((c) => ({ entityId: c.entityId, locale: c.locale, fields: Object.entries(c.fields).map(([k, v]) => ({ schemaFieldKey: k, textValue: v.textValue })) })) });
    }
    if (method === 'PATCH' && p.startsWith('/wix-data/v2/items/')) {
      const item = db[b.dataCollectionId].find((x) => x._id === b.patch.dataItemId);
      for (const m of b.patch.fieldModifications) item[m.fieldPath] = m.setFieldOptions.value;
      lit(item._id, 'touch');
      return reply(200, { dataItem: { data: item } });
    }
    const it = method === 'POST' ? b.content : contents.find((c) => c.id === p.split('/').at(-1));
    if (it.entityId === broken) return reply(500, { message: 'oops' });
    if (method === 'DELETE') { contents.splice(contents.indexOf(it), 1); gone.add(it.entityId); return reply(200, {}); }
    if (method === 'POST' && lose && gone.has(it.entityId)) return reply(500, { message: 'busy' });
    const known = [...schemas, schema('scooters', 'Scooters', 'longDescription')].find((s) => s.id === b.content.schemaId);
    if (!known || Object.entries(b.content.fields).some(([k, v]) => !known.fields[k] || (v.textValue && k !== 'price' && v.updatedBy !== 'USER'))) return reply(400, { message: 'schema' });
    const fields = Object.fromEntries(Object.entries(b.content.fields).filter(([, v]) => Object.keys(v).length));
    if (method === 'POST' && contents.some((c) => ['schemaId', 'entityId', 'locale'].every((k) => c[k] === b.content[k]))) return reply(409, { message: 'already exists' });
    if (method === 'POST') contents.push({ ...b.content, fields, id: `n${contents.length}`, publishStatus: 'PUBLISHED' });
    else {
      if (Object.keys(fields).some((k) => fields[k].published && it.fields[k]?.published === false)) lit(it.entityId, 'publish');
      it.fields = fields;
    }
    if (method === 'POST' && gone.has(it.entityId)) lit(it.entityId, 'recreate');
    return reply(200, { content: {} });
  };
  return { db, contents, calls, plugins, fetchImpl };
}
const ruOf = (w, id) => w.contents.find((c) => c.entityId === id && c.locale === 'ru')?.fields;

test('русские описания: показать → записать → вернуть; второй запуск ничего не меняет', async () => {
  const w = wixRu({ atto: true });
  const before = structuredClone([w.db, w.contents]);
  const shown = await run('show', w, 'ru', 'good', TEXTS);
  assert.equal(shown.code, EXIT.ok, shown.out);
  assert.match(shown.out, /● CB 150 R — \/ru\/motorbikes-1\/cb-150-r\n {3}было: {2}по-английски «⚡HONDA CB 150 R⚡»\n {3}стало: Honda CB150R … \(\d+ знаков\)/);
  assert.match(shown.out, /Итого русских описаний: 3\./);
  assert.deepEqual([w.db, w.contents], before, 'показ ничего не меняет');

  const done = await run('apply', w, 'ru', 'good', TEXTS);
  assert.equal(done.code, EXIT.ok, done.out);
  assert.match(done.out, /Записано: русских описаний: 3\. Повторная проверка: осталось — 0\.\nРусская версия сайта отдаёт новые описания: 3 из 3/);
  assert.equal(ruOf(w, 'c1').longDescription.textValue, CAR);
  assert.equal(ruOf(w, 'c1').price.textValue, 'от 480฿', 'прежний перевод цены цел');
  assert.equal(ruOf(w, 'm1').shortDescription.textValue, BIKE);
  assert.equal(ruOf(w, 's1').longDescription.textValue, SCOOT, 'у скутеров на странице стоит длинное описание');
  assert.equal(ruOf(w, 's1').shortDescription, undefined);
  assert.deepEqual(w.db, before[0], 'английские тексты не тронуты');
  assert.equal((await run('show', w, 'ru', 'good', TEXTS)).code, EXIT.nothing);

  ruOf(w, 'm1').shortDescription.textValue = 'Текст, который потом поправили в Wix';
  const back = await run('undo', w, 'ru', 'good', TEXTS);
  assert.match(back.out, /Вернул прежние тексты: 2\. Не трогал, их потом поменяли в Wix: CB 150 R/);
  assert.deepEqual(w.contents.filter((c) => c.entityId !== 'm1'), before[1]);
});

test('чужой русский текст не заменяем, английский на его месте — заменяем', async () => {
  const mine = wixRu({ atto: 'Маленький электромобиль, который владелец описал сам и просил не менять' });
  const shown = await run('show', mine, 'ru-mine', 'good', TEXTS);
  assert.match(shown.out, /Итого русских описаний: 2\.\n⚠ Русский текст уже есть, не трогаю: Atto\./);
  await run('apply', mine, 'ru-mine', 'good', TEXTS);
  assert.match(ruOf(mine, 'c1').longDescription.textValue, /владелец описал сам/);
  assert.equal((await run('show', mine, 'ru-mine', 'good', TEXTS)).code, EXIT.nothing, 'свой текст владельца — не поломка');
  const english = wixRu({ atto: 'BYD Atto 1 — Electric.' });
  await run('apply', english, 'ru-english', 'good', TEXTS);
  assert.equal(ruOf(english, 'c1').longDescription.textValue, CAR);
  await run('undo', english, 'ru-english', 'good', TEXTS);
  assert.equal(ruOf(english, 'c1').longDescription.textValue, 'BYD Atto 1 — Electric.');
});

test('перевод раздела выключен: говорим об этом до «да», включаем и дожидаемся Wix', async () => {
  const w = wixRu({ scooters: 'off', busy: 1 });
  const shown = await run('show', w, 'ru-off', 'good', TEXTS);
  assert.match(shown.out, /● Раздел «Скутеры»: включить в Wix перевод описаний/);
  assert.match(shown.out, /Итого русских описаний: 3, настройка разделов: 1\./);
  assert.ok(!w.calls.some((c) => /plugin/.test(c)));
  const done = await run('apply', w, 'ru-off', 'good', TEXTS);
  assert.equal(done.code, EXIT.ok, done.out);
  assert.equal(ruOf(w, 's1').longDescription.textValue, SCOOT);
  assert.match((await run('undo', w, 'ru-off', 'good', TEXTS)).out, /Вернул прежние тексты: 3\./);
});

test('как на сайте 28.12: поле удалено из раздела, схемы не в списке — возвращаем поле и пишем все три раздела', async () => {
  for (const lists of ['pages', 'byId']) {
    const w = wixRu({ scooters: 'live', lists, atto: true });
    // Мотоциклы ещё никто не переводил: рядом лежит запись на основном языке, а без неё — схема по образцу соседнего раздела
    if (lists === 'pages') w.contents.push({ id: 'en1', schemaId: 'items', entityId: 'm1', locale: 'en', fields: { shortDescription: { textValue: 'HONDA' } } });
    const before = structuredClone([w.db, w.contents]);
    const shown = await run('show', w, `live-${lists}`, 'good', TEXTS);
    assert.equal(shown.code, EXIT.ok, shown.out);
    assert.match(shown.out, /● Раздел «Скутеры»: вернуть в Wix поле описания и включить для него перевод/);
    assert.match(shown.out, /Итого русских описаний: 3, настройка разделов: 1\./);
    assert.doesNotMatch(shown.out, /⚠/);
    assert.ok(!w.calls.some((c) => /create-field|plugin/.test(c)), 'до «да» ничего не меняем');
    const done = await run('apply', w, `live-${lists}`, 'good', TEXTS);
    assert.equal(done.code, EXIT.ok, done.out);
    assert.match(done.out, /Русская версия сайта отдаёт новые описания: 3 из 3/);
    assert.equal(ruOf(w, 'c1').longDescription.textValue, CAR);
    assert.equal(ruOf(w, 'm1').shortDescription.textValue, BIKE);
    assert.equal(ruOf(w, 's1').longDescription.textValue, SCOOT);
    assert.equal(ruOf(w, 's1').shortDescription.textValue, 'Скутер', 'прежний перевод цел');
    assert.deepEqual(w.plugins.Scooters[0].multilingualOptions.translatableFieldKeys, ['model', 'shortDescription', 'longDescription'], 'прежние поля перевода на месте');
    assert.deepEqual(w.db, before[0], 'английские тексты не тронуты');
    assert.equal((await run('show', w, `live-${lists}`, 'good', TEXTS)).code, EXIT.nothing);
    assert.match((await run('undo', w, `live-${lists}`, 'good', TEXTS)).out, /Вернул прежние тексты: 3\./);
    assert.deepEqual(w.contents, before[1]);
  }
});

test('вернули поле, а английский текст изменился — говорим и дальше раздел не трогаем', async () => {
  const w = wixRu({ scooters: 'live', wipes: true });
  const r = await run('apply', w, 'ru-wipes', 'good', TEXTS);
  assert.equal(r.code, EXIT.failed);
  assert.match(r.out, /остановился на «Скутеры» \(настройка\): поле вернул, но изменились английские тексты: X-ADV 750/);
  assert.ok(!w.calls.some((c) => /plugin/.test(c)));
});

test('Wix устроен не так, как ждали, — раздел пропускаем и объясняем, остальное пишем', async () => {
  const w = wixRu({ scooters: 'odd' });
  const done = await run('apply', w, 'ru-odd', 'good', { ...TEXTS, 'scooters/no-such': SCOOT });
  assert.equal(done.code, EXIT.failed, done.out);
  assert.match(done.out, /⛔ Записано 2 из 4\.\n {3}остановился на «Скутеры» \(настройка\): перевод раздела включён, но Wix не показывает, куда писать\. Схем перевода: 3.*Cars «» \[longDescription, price\]/);
  assert.match((await run('show', wixRu({ scooters: 'odd' }), 'ru-odd-show', 'good', { ...TEXTS, 'scooters/no-such': SCOOT })).out, /Не нашёл в Wix страницы: scooters\/no-such\./);
  assert.equal(ruOf(w, 'c1').longDescription.textValue, CAR);
  assert.equal(ruOf(w, 's1'), undefined);
  assert.match((await run('show', w, 'ru-odd', 'good', TEXTS)).out, /● Раздел «Скутеры»: заново сохранить настройку перевода/);
});

test('Wix сломался или не показывает перевод на сайте — говорим прямо', async () => {
  const w = wixRu({ broken: 'm1' });
  const r = await run('apply', w, 'ru-broken', 'good', TEXTS);
  assert.equal(r.code, EXIT.failed);
  assert.match(r.out, /Записано 2 из 3\.\n {3}«Мотоциклы», остановился на «CB 150 R» \(русский\)/);
  assert.equal(ruOf(w, 's1').longDescription.textValue, SCOOT, 'ошибка в одном разделе не мешает другому');
  assert.match((await run('undo', w, 'ru-broken', 'good', TEXTS)).out, /Вернул прежние тексты: 2\./);
  assert.equal(ruOf(w, 'c1'), undefined);
  const hidden = await run('apply', wixRu({ hidden: true }), 'ru-hidden', 'good', TEXTS);
  assert.match(hidden.out, /⚠ Русская версия сайта пока отдаёт 0 описаний из 3/);
});

test('28.12: у старых записей два перевода, сайт читает новый — пишем туда, откуда он читает', async () => {
  const VERSYS = 'Kawasaki Versys 650\nВысокий мотоцикл для дальних дорог: 649 см³, прямая посадка, мягкая подвеска.\nЗалог — 9.000฿';
  const texts = { 'motorbikes-1/cb-150-r': BIKE, 'motorbikes-1/versys-650': VERSYS };
  const at = (w, id, schemaId) => w.contents.find((c) => c.entityId === id && c.schemaId === schemaId)?.fields.shortDescription?.textValue;
  // С нуля: верный перевод находится сам, второй раз «да» не нужно
  const w = wixRu({ twice: true });
  const before = structuredClone([w.db, w.contents]);
  const done = await run('apply', w, 'ru-twice', 'good', texts);
  assert.equal(done.code, EXIT.ok, done.out);
  assert.match(done.out, /Русская версия сайта отдаёт новые описания: 2 из 2/);
  assert.deepEqual([at(w, 'm1', 'items'), at(w, 'm2', 'items')], [BIKE, VERSYS]);
  assert.equal((await run('show', w, 'ru-twice', 'good', texts)).code, EXIT.nothing);
  // Вернуть — два раза: сначала второй шаг, потом первый
  await run('undo', w, 'ru-twice', 'good', texts);
  await run('undo', w, 'ru-twice', 'good', texts);
  for (const c of w.contents) for (const v of Object.values(c.fields)) delete v.updatedBy;
  assert.deepEqual([w.db, w.contents], before);

  // Как сейчас на сервере: прошлый запуск записал текст в прежний перевод
  const now = wixRu({ twice: true });
  now.contents.find((c) => c.id === 'o1').fields.shortDescription.textValue = BIKE;
  now.contents.find((c) => c.id === 'om2').fields.shortDescription = { textValue: VERSYS, published: true };
  const shown = await run('show', now, 'ru-twice-now', 'good', texts);
  assert.equal(shown.code, EXIT.ok, shown.out);
  assert.match(shown.out, /● CB 150 R — \/ru\/motorbikes-1\/cb-150-r\n {3}русский текст записан, но сайт читает другой перевод/);
  assert.match(shown.out, /Итого русских описаний: 1\./);
  assert.equal((await run('apply', now, 'ru-twice-now', 'good', texts)).code, EXIT.ok);
  assert.equal(at(now, 'm1', 'items'), BIKE);
});

test('текст записан куда надо, а страница английская — пробуем на одной модели, помогло — на остальных', async () => {
  const M2 = `Kawasaki Versys 650\n${BIKE}`;
  const M3 = `Triumph Bobber\n${BIKE}`;
  const texts = { 'motorbikes-1/cb-150-r': BIKE, 'motorbikes-1/versys-650': M2, 'motorbikes-1/bobber': M3 };
  // Как на сайте 28.12: у всех переводов один адрес, часть страниц английские
  const world = (o) => {
    const w = wixRu({ twice: true, hidden: ['m2', 'm3'], ...o });
    w.contents.splice(0, w.contents.length, ...[['m1', BIKE], ['m2', M2], ['m3', M3]].map(([id, textValue]) => ({ id: `r${id}`, schemaId: 'items', entityId: id, locale: 'ru', publishStatus: 'PUBLISHED', fields: { shortDescription: { textValue, published: true, updatedBy: 'USER' } } })));
    return w;
  };
  const clean = (w) => [w.db, w.contents.map(({ id, ...c }) => c).sort((x, y) => x.entityId.localeCompare(y.entityId))];
  const tries = { publish: 'Заново опубликовал перевод', recreate: 'Записал перевод заново', touch: 'Пересохранил карточку' };
  for (const [i, cure] of Object.keys(tries).entries()) {
    const w = world({ cure });
    const before = structuredClone(clean(w));
    const shown = await run('show', w, `ru-heal-${cure}`, 'good', texts);
    assert.equal(shown.code, EXIT.ok, shown.out);
    assert.match(shown.out, /● «Мотоциклы»: русский текст записан, но сайт его не показывает \(2\): Versys 650, Bobber\.\n {3}Тексты и цены не меняю\. На одной модели \(Versys 650\)/);
    assert.match(shown.out, /из скрытых есть 0 из 2, из видимых 1 из 1\. Versys 650 — нет; CB 150 R — ru: shortDescription \d+ знаков, русский\. Языки: Versys 650 — ru; CB 150 R — ru\./);
    assert.ok(!w.calls.some((c) => /^(PATCH|DELETE)/.test(c)), 'без «да» ничего не меняем');
    const done = await run('apply', w, `ru-heal-${cure}`, 'good', texts);
    assert.equal(done.code, EXIT.ok, done.out);
    assert.match(done.out, new RegExp(`${tries[cure]}: помогло, русский теперь виден у 2 из 2\\.`));
    assert.equal((done.out.match(/Versys 650 — не помогло/g) || []).length, i);
    assert.match(done.out, /✅ Описания видны на всех страницах/);
    assert.deepEqual(clean(w), before, 'тексты и карточки те же слово в слово');
    assert.equal((await run('show', w, `ru-heal-${cure}`, 'good', texts)).code, EXIT.nothing);
    assert.equal((await run('undo', w, `ru-heal-${cure}`, 'good', texts)).code, EXIT.nothing, 'починка показа — не правка текста');
  }
  // Не помогло ничего: вторую модель не трогаем, говорим, что видно
  const w = world({});
  const before = structuredClone(clean(w));
  const none = await run('apply', w, 'ru-heal-none', 'good', texts);
  assert.equal(none.code, EXIT.failed);
  assert.equal((none.out.match(/Versys 650 — не помогло/g) || []).length, 3);
  assert.match(none.out, /⚠ Перевод виден не везде\.\n⚠ «Мотоциклы»: русский текст записан, но сайт его пока не показывает \(2\)/);
  assert.deepEqual(clean(w), before);
  assert.equal(w.calls.filter((c) => /rm3$/.test(c)).length, 0);
  // Wix удалил перевод, а записать не дал: дальше не экспериментируем, следующий запуск предлагает записать текст
  const lost = world({ lose: true });
  const fail = await run('apply', lost, 'ru-heal-lost', 'good', texts);
  assert.equal(fail.code, EXIT.failed);
  assert.match(fail.out, /перевод «Versys 650» удалён, а записать его снова Wix не дал: .*Запустите команду ещё раз/);
  assert.ok(!/Пересохранил/.test(fail.out));
  assert.match((await run('show', lost, 'ru-heal-lost', 'good', texts)).out, /● Versys 650 — \/ru\/motorbikes-1\/versys-650\n {3}было: {2}по-английски/);
});

test('записали тексты, а сайт их не показал — показ чинится тем же запуском', async () => {
  const w = wixRu({ twice: true, hidden: 'm3', cure: 'recreate' });
  const texts = { 'motorbikes-1/bobber': BIKE, 'motorbikes-1/versys-650': SCOOT };
  const done = await run('apply', w, 'ru-stuck', 'good', texts);
  assert.equal(done.code, EXIT.ok, done.out);
  assert.match(done.out, /Записал перевод заново: помогло, русский теперь виден у 1 из 1\./);
  assert.match(done.out, /Русская версия сайта отдаёт новые описания: 2 из 2/);
  assert.equal(w.contents.find((c) => c.entityId === 'm3').fields.price.textValue, 'от 480฿', 'чужие поля перевода на месте');
  assert.match((await run('undo', w, 'ru-stuck', 'good', texts)).out, /Вернул прежние тексты: 2\./);
});

test('47 русских описаний: адреса не путаются, контакты верные, прежние ошибки не вернулись', () => {
  const pages = Object.keys(WIX_RU);
  assert.equal(pages.length, 47);
  assert.equal(new Set(pages.map(pageKey)).size, 47);
  assert.equal(pageKey('/scooters/x-adv750'), pageKey('scooters/X-ADV 750'));
  assert.equal(pageKey('motorbikes-1/rebel-300%2F500'), pageKey('/motorbikes-1/Rebel 300/500'));
  for (const [page, text] of Object.entries(WIX_RU)) {
    assert.equal(fixText(text, page), text, page);
    assert.match(text, /WhatsApp: \+66 98 227 6467\nTelegram: @JetRental_bot/, page);
    if (!text.startsWith('❗')) assert.match(text, /Залог — [\d.]+฿/, page);
    assert.doesNotMatch(text, /\+7|AlexeyMoscow|страхов/i, page);
  }
});

// ── Китайские описания и цифры на карточках (#677) ─────────────────────────
const WIX_ZH = JSON.parse(fs.readFileSync(new URL('../src/wixZh.json', import.meta.url), 'utf8'));
const zhOf = (w, id) => w.contents.find((c) => c.entityId === id && c.locale === 'zh')?.fields;
const ZH = { 'cars-1/atto': WIX_ZH['cars-1/atto'], 'motorbikes-1/cb-150-r': WIX_ZH['motorbikes-1/cb-150-r'], 'scooters/x-adv750': WIX_ZH['scooters/x-adv750'] };

test('китайские описания: пишем рядом с русскими, русские и английские целы, вернуть можно', async () => {
  const w = wixRu({ atto: true });
  w.contents.push({ id: 'z1', schemaId: 'cars', entityId: 'c1', locale: 'zh', publishStatus: 'PUBLISHED', fields: { price: { textValue: '从 480฿', published: true }, longDescription: { textValue: 'BYD Atto 1 — Electric.', published: true, updatedBy: 'USER' } } });
  const before = structuredClone([w.db, w.contents]);
  const both = { ru: TEXTS, zh: ZH };
  const shown = await run('show', w, 'zh', 'good', both);
  assert.match(shown.out, /● Китайские описания: 3\. Сейчас на китайских страницах стоит английский текст\.\n {3}Модели: Atto, CB 150 R, X-ADV 750\./);
  assert.match(shown.out, /Итого русских описаний: 3, китайских описаний: 3\./);
  assert.deepEqual([w.db, w.contents], before, 'показ ничего не меняет');
  const done = await run('apply', w, 'zh', 'good', both);
  assert.equal(done.code, EXIT.ok, done.out);
  assert.match(done.out, /Русская версия сайта отдаёт новые описания: 3 из 3\.\nКитайская версия сайта отдаёт новые описания: 3 из 3\./);
  assert.equal(ruOf(w, 'c1').longDescription.textValue, CAR);
  assert.equal(zhOf(w, 'c1').longDescription.textValue, ZH['cars-1/atto']);
  assert.equal(zhOf(w, 'c1').price.textValue, '从 480฿', 'прежний перевод цены цел');
  assert.equal(zhOf(w, 's1').longDescription.textValue, ZH['scooters/x-adv750']);
  assert.deepEqual(w.db, before[0]);
  assert.equal((await run('show', w, 'zh', 'good', both)).code, EXIT.nothing);
  assert.match((await run('undo', w, 'zh', 'good', both)).out, /Вернул прежние тексты: 6\./);
  assert.deepEqual(w.contents, before[1]);
});

test('китайский: раздел без перевода включаем один раз; свой китайский текст не трогаем; пишем туда, откуда сайт читает русский', async () => {
  const off = wixRu({ scooters: 'off' });
  const done = await run('apply', off, 'zh-off', 'good', { ru: TEXTS, zh: ZH });
  assert.equal(done.code, EXIT.ok, done.out);
  assert.equal(off.calls.filter((c) => /plugin/.test(c)).length, 1);
  assert.equal(zhOf(off, 's1').longDescription.textValue, ZH['scooters/x-adv750']);
  const mine = wixRu();
  mine.contents.push({ id: 'z1', schemaId: 'cars', entityId: 'c1', locale: 'zh', publishStatus: 'PUBLISHED', fields: { longDescription: { textValue: '这是车主自己写的中文说明，请不要替换这段文字，谢谢大家的配合。', published: true } } });
  assert.match((await run('show', mine, 'zh-mine', 'good', { zh: ZH })).out, /Итого китайских описаний: 2\.\n⚠ Китайский текст уже есть, не трогаю: Atto\./);
  // У записи два перевода под разными схемами: русский виден в новой — туда и китайский
  const twice = wixRu({ twice: true });
  const ru = { 'motorbikes-1/cb-150-r': BIKE, 'motorbikes-1/versys-650': SCOOT };
  assert.equal((await run('apply', twice, 'zh-twice-ru', 'good', ru)).code, EXIT.ok);
  twice.contents.push({ id: 'z0', schemaId: 'items-old', entityId: 'm1', locale: 'zh', publishStatus: 'PUBLISHED', fields: { shortDescription: { textValue: '⚡HONDA CB 150 R⚡', published: true } } });
  const texts = { ru, zh: { 'motorbikes-1/cb-150-r': ZH['motorbikes-1/cb-150-r'] } };
  const first = await run('apply', twice, 'zh-twice', 'good', texts);
  assert.equal(first.code, EXIT.ok, first.out);
  assert.match(first.out, /Китайская версия сайта отдаёт новые описания: 1 из 1/);
});

test('на карточках число из описания: Jolion, жёлтый Meteor, Ranger 4WD, Roadster, Vulcan Orange, Boulevard; у других моделей и в описании ничего', async () => {
  for (const [name, was, now] of [['Jolion Ultra White', '200 h.p.', '190 h.p.'], ['Meteor 350 YELLOW', 'Varies', '350 cm³'], ['Ranger Expedition ULTRA', '200 h.p.', '200 h.p.'], ['RANGER 4WD MAX', '168 h.p.', '213 h.p.'], ['Roadster', '160 h.p.', '132 h.p.'], ['Vulcan Orange', '590 cm³', '649 cm³'], ['Boulevard 900 GT', '900 cm³', '805 cm³'], ['Vulcan S 650', '650 cm³', '650 cm³'], ['TRACER 900 GT', '900 cm³', '900 cm³'], ['Rebel 300/500', 'Varies', 'Varies']]) {
    assert.equal(fixText(was, name, 'engineCapacity'), now, name);
    assert.equal(fixText(now, name, 'engineCapacity'), now, name);
  }
  assert.equal(fixText('Varies by year', 'Meteor 350 RED', 'shortDescription'), 'Varies by year');
  const w = wix();
  w.db.Cars.push({ _id: 'j1', model: 'Jolion Ultra Red', engineCapacity: '200 h.p.' });
  const shown = await run('show', w, 'jolion');
  assert.match(shown.out, /● Jolion Ultra Red \(английский\)\n {3}было: {2}200 h\.p\.\n {3}стало: 190 h\.p\./);
  await run('apply', w, 'jolion');
  assert.equal(w.db.Cars.at(-1).engineCapacity, '190 h.p.');
  await run('undo', w, 'jolion');
  assert.equal(w.db.Cars.at(-1).engineCapacity, '200 h.p.');
});

test('китайское описание целиком и правка фразы в нём же не спорят; прежняя копия (вид «ru») возвращается', async () => {
  const w = wixRu();
  const wrong = 'Haval Jolion ULTRA (Hybrid, 200 hp)';
  w.contents.push({ id: 'z1', schemaId: 'cars', entityId: 'c1', locale: 'zh', publishStatus: 'PUBLISHED', fields: { longDescription: { textValue: wrong, published: true } } });
  const done = await run('apply', w, 'zh-one', 'good', { zh: ZH });
  assert.equal(done.code, EXIT.ok, done.out);
  assert.equal(zhOf(w, 'c1').longDescription.textValue, ZH['cars-1/atto']);
  const old = wixRu({ atto: CAR });
  fs.mkdirSync(path.join(root, 'old-copy', 'wix-texts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'old-copy', 'wix-texts', '2026-12-28-05-00-00.json'), JSON.stringify([{ kind: 'ru', collection: 'Cars', id: 't1', schemaId: 'cars', itemId: 'c1', entityId: 'c1', name: 'Atto', field: 'longDescription', key: 'longDescription', before: 'BYD Atto 1 — Electric.', after: CAR }]));
  assert.match((await run('undo', old, 'old-copy')).out, /Вернул прежние тексты: 1\./);
  assert.equal(ruOf(old, 'c1').longDescription.textValue, 'BYD Atto 1 — Electric.');
});

test('66 китайских описаний: те же страницы, цены и залоги, что в русских; контакты верные', () => {
  const pages = Object.keys(WIX_ZH);
  assert.equal(pages.length, 66);
  assert.equal(new Set(pages.map(pageKey)).size, 66);
  const sums = (text) => (text.match(/[\d.,]+(?=฿)/g) || []).map((s) => s.replace(/[.,]/g, ''));
  for (const [page, text] of Object.entries(WIX_RU)) assert.deepEqual(sums(WIX_ZH[page]), sums(text), page);
  for (const [page, text] of Object.entries(WIX_ZH)) {
    assert.equal(fixText(text, page), text, page);
    assert.match(text, /WhatsApp: \+66 98 227 6467\nTelegram: @JetRental_bot\nKokon Car 现已更名为 Jet Mobility。$/, page);
    if (!text.startsWith('❗')) assert.match(text, /押金 — [\d,]+฿/, page);
    assert.doesNotMatch(text, /[а-яё]|\d\.\d{3}฿|保险|undefined/i, page);
  }
});

// ── Команда в терминале ─────────────────────────────────────────────────────
const DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$KOKON_HOME/calls"
echo "ключ:\${WIX_TEXTS_KEY:-нет}" >> "$KOKON_HOME/keys"
if [[ "$WIX_TEXTS_KEY" == good ]]; then exit 0; fi
# stored — ответы ключу сервера по очереди, последний повторяется
next="$(head -1 "$KOKON_HOME/stored")"
[[ "$(wc -l < "$KOKON_HOME/stored")" -gt 1 ]] && sed -i 1d "$KOKON_HOME/stored"
exit "$next"
`;
function terminal(name, { stored = [3], input = '', args = [], env = 'WIX_API_KEY=secret-on-server\n' } = {}) {
  const home = path.join(root, name);
  fs.mkdirSync(path.join(home, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(home, 'bin', 'docker'), DOCKER, { mode: 0o755 });
  fs.writeFileSync(path.join(home, 'stored'), `${stored.join('\n')}\n`);
  fs.writeFileSync(path.join(home, '.env'), env);
  const r = spawnSync('bash', [path.join(repo, 'deploy', 'wix-texts.sh'), ...args], { env: { PATH: `${path.join(home, 'bin')}:${process.env.PATH}`, KOKON_HOME: home }, input, encoding: 'utf8' });
  const read = (f) => { try { return fs.readFileSync(path.join(home, f), 'utf8'); } catch { return ''; } };
  return { code: r.status, out: r.stdout + r.stderr, calls: read('calls'), keys: read('keys') };
}

test('команда: ключ с сервера подошёл — новый не просим; без «да» ничего не меняем', () => {
  const no = terminal('no', { stored: [0], input: 'нет\n' });
  assert.equal(no.code, 0);
  assert.match(no.out, /Ничего не менял/);
  assert.doesNotMatch(no.calls, /apply/);
  const yes = terminal('yes', { stored: [0], input: 'да\n' });
  assert.equal(yes.code, 0);
  assert.match(yes.calls, /wixTexts\.js apply/);
  assert.doesNotMatch(yes.out, /нажмите Enter|manage\.wix/);
  assert.match(yes.out, /wix-texts\.sh --back/);
});

test('команда: ключу сервера добавили права — второй ключ не нужен', () => {
  const r = terminal('rights', { stored: [3, 0, 0], input: '\nда\n' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Новый ключ не нужен, добавьте права этому/);
  assert.match(r.out, /«Rotate» не нажимайте/);
  assert.match(r.out, /права у ключа можно снять/);
  assert.equal(r.keys, 'ключ:нет\n'.repeat(3), 'всё сделано ключом с сервера');
  assert.match(r.calls, /apply/);
  assert.doesNotMatch(r.out, /secret-on-server|Generate API Key/);
  // Права видны не сразу; вместо Enter написали «готово»
  const slow = terminal('slow', { stored: [4, 4, 0], input: 'готово\n\nда\n' });
  assert.equal(slow.code, 0, slow.out);
  assert.match(slow.out, /подождите минуту/);
  // Читать можно, менять нельзя: подсказка перед самой правкой
  const write = terminal('write', { stored: [0, 3, 0], input: 'да\n\n' });
  assert.equal(write.code, 0, write.out);
  assert.match(write.out, /добавьте права этому[\s\S]*Вернуть как было/);
});

test('команда: доступа нет или отказались — ничего не меняем', () => {
  for (const [name, input] of [['no-word', 'нет\n'], ['closed', ''], ['tired', '\n\n\nда\n']]) {
    const r = terminal(name, { input });
    assert.equal(r.code, 1, name);
    assert.match(r.out, /Без доступа к Wix тексты не открыть/);
    assert.doesNotMatch(r.calls, /apply/);
  }
  // К русским страницам не пускает, добавлять права не стали: остальное исправить можно
  const half = terminal('half', { stored: [4, 0], input: 'нет\nда\n' });
  assert.equal(half.code, 0, half.out);
  assert.match(half.out, /Русские и китайские страницы этим ключом не исправить/);
});

test('команда: другой ключ вводится скрыто и не попадает ни в команду, ни на экран', () => {
  const r = terminal('key', { env: '', input: ' good \r\nда\n' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Ключа Wix на сервере нет[\s\S]*Generate API Key[\s\S]*All site permissions/);
  assert.match(r.out, /Вставленный ключ больше не нужен, удалите/);
  assert.match(r.keys, /ключ:нет\nключ:good\nключ:good/);
  assert.doesNotMatch(r.calls + r.out, /\bgood\b/);
});

test('команда --back возвращает тексты, непонятное слово не выполняется', () => {
  const back = terminal('back', { stored: [0], args: ['--back'] });
  assert.equal(back.code, 0);
  assert.match(back.calls, /wixTexts\.js undo/);
  const odd = terminal('odd', { stored: [0], args: ['--bak'] });
  assert.equal(odd.code, 2);
  assert.equal(odd.calls, '');
});
