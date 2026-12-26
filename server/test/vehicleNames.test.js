// 🔎 Названия машин как пишут люди: по-русски и по-английски, слитно, с перепутанными буквами (решение владельца 26.12)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modelsNamed, coloursIn, colourFits, saysVehicle, vehicleModel } from '../src/vehicleNames.js';

const FLEET = ['Honda ADV 350', 'Honda X-ADV 750', 'Honda Forza 300', 'Honda Forza 350', 'Honda CB500F', 'Yamaha Tracer 9 GT', 'Yamaha Grand Filano',
  'Harley-Davidson Sportster S', 'Harley-Davidson Sportster 1250', 'Haval Jolion', 'MG ZS', 'MG HS', 'Toyota Veloz', 'Ford Everest', 'Lambretta V200'];
const one = (text) => { const r = modelsNamed(text, FLEET); return r.models.length === 1 ? r.models[0] : r.models; };

test('как пишут люди: русский, английский, слитно, с ошибками', () => {
  for (const [text, want] of [
    ['Tracer900', 'Yamaha Tracer 9 GT'], ['трейсер 900', 'Yamaha Tracer 9 GT'], ['серая адвшка', 'Honda ADV 350'], ['ADV350 (black)', 'Honda ADV 350'],
    ['хавал джолион', 'Haval Jolion'], ['Haval Jolien', 'Haval Jolion'], ['MG HS Supersport Turbo', 'MG HS'], ['икс адв', 'Honda X-ADV 750'],
    ['форза 350', 'Honda Forza 350'], ['тойота велоз', 'Toyota Veloz'], ['Ламбретта', 'Lambretta V200'], ['Need to bring the Haval', 'Haval Jolion']
  ]) assert.equal(one(text), want, text);
});

test('чего в парке нет или непонятно — не угадывает', () => {
  for (const text of ['PCX', 'CB500X', 'Yaris', 'NMAX 155', 'Civic', 'hello', '']) assert.deepEqual(modelsNamed(text, FLEET).models, [], text);
  assert.equal(modelsNamed('ADV 150', FLEET).number, 'off', 'другой объём — не наша ADV 350');
  assert.ok(modelsNamed('MG', FLEET).models.length === 2 && modelsNamed('MG', FLEET).how === 'brand', 'только марка — обе модели');
  assert.equal(modelsNamed('Forza', FLEET).models.length, 2, 'какая из двух — неизвестно');
});

test('цвета на двух языках; серый и серебристый — близкие', () => {
  assert.deepEqual(coloursIn('серая адвшка'), ['grey']);
  assert.deepEqual(coloursIn('the black one'), ['black']);
  assert.deepEqual(coloursIn('Honda ADV 350'), []);
  assert.equal(colourFits(['grey'], ['grey']), 2);
  assert.equal(colourFits(['grey'], ['silver']), 1);
  assert.equal(colourFits(['grey'], ['red']), 0);
});

test('номер и модель: та, другая, непонятно', () => {
  const v = (plate, m) => ({ plate, clientModel: m, brand: '', model: m });
  const cars = [v('5403', 'Honda CB500F'), v('5148', 'Honda ADV 350'), v('9245', 'Honda Forza 300')];
  assert.equal(vehicleModel(cars[1]), 'Honda ADV 350');
  assert.equal(saysVehicle('ADV-350', cars[1], cars), true);
  assert.equal(saysVehicle('Honda ADV 350', cars[0], cars), false);
  assert.equal(saysVehicle('something', cars[0], cars), null);
  assert.equal(saysVehicle('ADV 150', cars[1], cars), null);
  // Марки нет в списке, но она записана в карточке: «Test Ghost» — не наша «Test Atto»
  const rare = { plate: '3599', brand: 'Test', model: 'Atto', clientModel: 'Test Atto' };
  assert.equal(saysVehicle('Test Ghost', rare, [rare]), null);
  assert.equal(saysVehicle('Atto', rare, [rare]), true);
});
