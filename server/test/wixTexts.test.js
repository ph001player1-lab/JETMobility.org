// 🌐 Правка текстов kokoncar.com в Wix (#672): исправляется только ошибка из списка, прежний текст сохраняется,
// чужие поля и цены целы, без прав ключа ничего не меняется. Wix и Docker — подставные.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fixText, describe, main, EXIT } from '../src/wixTexts.js';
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
    const b = JSON.parse(body);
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

async function run(cmd, w, dir, key = 'good') {
  const env = { DATA_DIR: process.env.DATA_DIR, WIX_TEXTS_KEY: process.env.WIX_TEXTS_KEY };
  Object.assign(process.env, { DATA_DIR: path.join(root, dir), WIX_TEXTS_KEY: key });
  const lines = [];
  try { return { code: await main([cmd], { fetchImpl: w.fetchImpl, log: (s) => lines.push(s) }), get out() { return lines.join('\n'); } }; } finally {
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
  assert.match(shown.out, /Итого правок: 5/);
  assert.ok(!w.calls.some((c) => c.startsWith('PATCH')), 'показ ничего не меняет');
  assert.deepEqual([w.db, w.contents], before);

  const done = await run('apply', w, 'full');
  assert.equal(done.code, EXIT.ok, done.out);
  assert.match(done.out, /Исправлено: 5\. Повторная проверка: осталось ошибок — 0/);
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
  assert.match(shown.out, /Итого правок: 4/);
  const readOnly = wix({ writable: false });
  const r = await run('apply', readOnly, 'readonly');
  assert.equal(r.code, EXIT.noItems);
  assert.match(r.out, /Исправлено 0 из 5/);
});

test('Wix сломался посередине: остановились, сделанное можно вернуть', async () => {
  const w = wix({ broken: 'm1' });
  const r = await run('apply', w, 'broken');
  assert.equal(r.code, EXIT.failed);
  assert.match(r.out, /Исправлено 1 из 5, остановился на «Meteor 350 YELLOW»/);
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

// ── Команда в терминале ─────────────────────────────────────────────────────
const DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$KOKON_HOME/calls"
echo "ключ:\${WIX_TEXTS_KEY:-нет}" >> "$KOKON_HOME/keys"
cmd="\${*: -1}"
if [[ "$WIX_TEXTS_KEY" == good ]]; then exit 0; fi
[[ "$WIX_TEXTS_KEY" == half ]] && { [[ "$cmd" == show ]] && exit 4; exit 0; }
exit "$(cat "$KOKON_HOME/stored" 2>/dev/null || echo 3)"
`;
function terminal(name, { stored = 3, input = '', args = [] } = {}) {
  const home = path.join(root, name);
  fs.mkdirSync(path.join(home, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(home, 'bin', 'docker'), DOCKER, { mode: 0o755 });
  fs.writeFileSync(path.join(home, 'stored'), String(stored));
  const r = spawnSync('bash', [path.join(repo, 'deploy', 'wix-texts.sh'), ...args], { env: { PATH: `${path.join(home, 'bin')}:${process.env.PATH}`, KOKON_HOME: home }, input, encoding: 'utf8' });
  const read = (f) => { try { return fs.readFileSync(path.join(home, f), 'utf8'); } catch { return ''; } };
  return { code: r.status, out: r.stdout + r.stderr, calls: read('calls'), keys: read('keys') };
}

test('команда: ключ с сервера подошёл — новый не просим; без «да» ничего не меняем', () => {
  const no = terminal('no', { stored: 0, input: 'нет\n' });
  assert.equal(no.code, 0);
  assert.match(no.out, /Ничего не менял/);
  assert.doesNotMatch(no.calls, /apply/);
  const yes = terminal('yes', { stored: 0, input: 'да\n' });
  assert.equal(yes.code, 0);
  assert.match(yes.calls, /wixTexts\.js apply/);
  assert.doesNotMatch(yes.out, /Вставьте ключ|manage\.wix/);
  assert.match(yes.out, /wix-texts\.sh --back/);
});

test('команда: нужен новый ключ — вводится скрыто и не попадает ни в команду, ни на экран', () => {
  const r = terminal('key', { input: ' good \r\nда\n' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /All site permissions/);
  assert.match(r.out, /Временный ключ удалите/);
  assert.match(r.keys, /ключ:нет\nключ:good\nключ:good/);
  assert.doesNotMatch(r.calls + r.out, /\bgood\b/);
  const half = terminal('half', { input: 'half\nда\n' });
  assert.equal(half.code, 0);
  assert.match(half.out, /Русские страницы этим ключом не исправить/);
  const empty = terminal('empty', { input: '\n' });
  assert.equal(empty.code, 1);
  assert.match(empty.out, /Без ключа тексты не открыть/);
  assert.doesNotMatch(empty.calls, /apply/);
});

test('команда --back возвращает тексты, непонятное слово не выполняется', () => {
  const back = terminal('back', { stored: 0, args: ['--back'] });
  assert.equal(back.code, 0);
  assert.match(back.calls, /wixTexts\.js undo/);
  const odd = terminal('odd', { stored: 0, args: ['--bak'] });
  assert.equal(odd.code, 2);
  assert.equal(odd.calls, '');
});
