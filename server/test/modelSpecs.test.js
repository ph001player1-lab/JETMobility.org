// Характеристики моделей в каталоге: разовая правка неверных чисел и сверка при сохранении (#670)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const { saveVehicle, setCatalogFields, catalogEntry } = await import('../src/fleetStore.js');
const { saveDescription } = await import('../src/staffCatalog.js');
const { specConflict, knownSpecs } = await import('../src/site/specCheck.js');
const { catalogSpecs670 } = await import('../src/oneOffFixes.js');

const OLD = {
  MG3: ['Hybrid', 'Гибрид', 'ไฮบริด', '混合动力'],
  'Suzuki Boulevard': ['900 cm³', '900 см³', '900 ซีซี', '900 cc'],
  'Lambretta V200': ['200 cm³', '200 см³', '200 ซีซี', '200 cc'],
  'Yamaha XSR900': ['890 cm³', '890 см³', '890 ซีซี', '890 cc'],
  'Yamaha Tracer 9 GT': ['890 cm³', '890 см³', '890 ซีซี', '890 cc'],
  'Hyundai Staria': ['249 h.p. · 9–11 seats', '249 л.с. · 9–11 мест', '249 แรงม้า · 9–11 ที่นั่ง', '249马力 · 9–11座'],
  'Toyota C-HR': ['150 h.p. · Hybrid', '150 л.с. · Гибрид', '150 แรงม้า · ไฮบริด', '150马力 · 混合动力'],
  'Ford EcoSport': ['150 h.p.', '150 л.с.', '150 แรงม้า', '150马力'],
  'Haval Jolion': ['200 h.p. · Hybrid', '200 л.с. · Гибрид', '200 แรงม้า · ไฮบริด', '200马力 · 混合动力'],
  'MG HS': ['169 h.p.', '169 л.с.', '169 แรงม้า', '169马力'],
  'MG ZS': ['120 h.p.', '120 л.с.', '120 แรงม้า', '120马力']
};
const texts = (model) => { const r = catalogEntry(model); return [r.desc_en, r.desc_ru, r.desc_th, r.desc_zh]; };
const fields = ([description, descriptionRu, descriptionTh, descriptionZh]) => ({ description, descriptionRu, descriptionTh, descriptionZh });

let plate = 6700;
for (const [model, old] of Object.entries(OLD)) {
  saveVehicle({ plate: String(plate++), type: 'car', brand: model.split(' ')[0], model, clientModel: model }, 'admin670@test.dev');
  setCatalogFields(model, fields(old));
}

test('Прежние неверные описания ловятся на каждом языке', () => {
  for (const [model, old] of Object.entries(OLD)) for (const text of old) assert.ok(specConflict(model, text), `${model}: ${text}`);
});

test('Верные описания, «класс» из названия и модели без данных проходят', () => {
  const ok = [['Honda Forza 300', '300 cm³'], ['Honda ADV 350', '350 см³'], ['Cyclone 400', '400 ซีซี'], ['Honda CB500F', '500 cc'],
    ['Ducati XDiavel 1260', '1260 cm³'], ['Harley-Davidson Breakout', '1 870 см³'], ['Honda City', '119 h.p.'], ['Toyota Corolla Altis', '135 hp'],
    ['BYD Atto', '74 hp (55 kW) – Electric motor'], ['Deepal S07', '190 kW (258 PS), 485 km of range'], ['Yamaha Grand Filano', 'Hybrid 125 cm³'],
    ['Chevrolet Cruze', '153 h.p.'], ['Test Model 5', '900 h.p. · Hybrid'], ['MG3', ''], ['Toyota C-HR', '122 л. с. · гибридная']];
  for (const [model, text] of ok) assert.equal(specConflict(model, text), null, `${model}: ${text}`);
  assert.equal(knownSpecs('Test Model 5'), null);
});

test('Число пишут по-разному: пробелы, точки, латинская «c», кубы', () => {
  for (const text of ['150л.с', '150 л с', '150 л. c.', '150hp', '150 H.P.', '150 лошадей']) assert.equal(specConflict('Ford EcoSport', text)?.given, 150, text);
  for (const text of ['200cc', '200 cm3', '200 см3', '200 cм³', '200 кубов', '200 куб. см']) assert.equal(specConflict('Lambretta V200', text)?.given, 200, text);
  for (const text of ['Hybrid+', 'гибридный', 'Гибирд']) assert.equal(specConflict('MG3', text)?.what, 'hybrid', text);
});

const STAFF = { email: 'admin670@test.dev', name: 'Admin', role: 'admin', roleId: 'admin' };
async function save(body) {
  const out = { status: 0, body: '' };
  const res = { writeHead: (s) => { out.status = s; return res; }, setHeader() {}, end: (b) => { out.body = String(b || ''); } };
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
  await saveDescription(STAFF, req, res);
  return { status: out.status, data: JSON.parse(out.body) };
}

test('Разовая правка: меняет прежние значения, ручную правку не трогает, один раз', async () => {
  setCatalogFields('MG HS', { description: '162 h.p. · 2021', descriptionRu: '162 л.с. · 2021' });
  await catalogSpecs670();
  assert.deepEqual(texts('MG3'), ['1.5L petrol · 106 h.p.', 'Бензин 1,5 л · 106 л.с.', 'เบนซิน 1.5 ลิตร · 106 แรงม้า', '1.5升汽油 · 106马力']);
  assert.deepEqual(texts('Hyundai Staria')[1], '177 л.с. · 9–11 мест');
  assert.equal(texts('MG HS')[1], '162 л.с. · 2021');
  for (const model of Object.keys(OLD)) if (model !== 'MG HS') for (const text of texts(model)) assert.equal(specConflict(model, text), null, `${model}: ${text}`);
  const log = db.raw.prepare("SELECT * FROM catalog_changes WHERE model = 'MG3' AND by_name = 'Разовая правка'").all();
  assert.equal(log.length, 4);
  assert.ok(log.some((r) => r.old_value === 'Гибрид' && r.new_value === 'Бензин 1,5 л · 106 л.с.'));
  assert.match(db.getSetting('fix:catalog-specs-670'), /^done .*MG3.*left: MG HS$/);

  setCatalogFields('MG3', fields(OLD.MG3));
  await catalogSpecs670();
  assert.equal(texts('MG3')[0], 'Hybrid');
});

test('Сохранение в портале: расхождение — переспросить, подтвердили — сохранить', async () => {
  const no = await save({ model: 'Ford EcoSport', descriptions: { en: '150 h.p.', ru: '150 л.с.' } });
  assert.equal(no.status, 409);
  assert.deepEqual(no.data, { error: 'spec_conflict', what: 'power', given: 150, known: '110' });
  assert.equal(texts('Ford EcoSport')[0], '110 h.p.');
  assert.equal((await save({ model: 'Ford EcoSport', descriptions: { en: '110 h.p. · Titanium' } })).status, 200);
  assert.equal((await save({ model: 'Ford EcoSport', descriptions: { en: '150 h.p.' }, sure: true })).status, 200);
  assert.equal(texts('Ford EcoSport')[0], '150 h.p.');
});

test.after(() => db.closeDb?.());
