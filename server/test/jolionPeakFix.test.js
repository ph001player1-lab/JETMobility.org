// Разовая правка цены: Haval Jolion, «Пик», от 28 дней — 1 390 → 1 590 ฿; остальное не трогаем
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
await import('../src/staffPortal.js');
const db = await import('../src/db.js');
const price = await import('../src/price.js');
const { fixJolionPeak } = await import('../src/oneOffFixes.js');

const BY = { email: 'test@example.com', name: 'Test' };
const rate = (seasonId, scope, key) => price.allRates().get(`${seasonId}|${scope}|${key}`);

test('Пик / Haval Jolion / 28+: 1390 → 1590 через историю «Прайса», один раз', () => {
  price.applyChanges({ seasons: [
    { name: 'Пик', color: '#c0392b', periods: [{ from: '20.12', to: '20.01' }] },
    { name: 'Средний', color: '#2e86c1', periods: [{ from: '02.03', to: '31.05' }, { from: '01.11', to: '19.12' }] }
  ] }, BY);
  const [peak, mid] = price.listSeasons();
  price.applyChanges({ rates: [
    { seasonId: peak.id, scope: 'model', key: 'Haval Jolion', model: 'Haval Jolion', tiers: [3280, 2880, 2480, 1980, 1390], deposit: 10000, overKm: 5 },
    { seasonId: peak.id, scope: 'plate', key: '7777', model: 'Haval Jolion', tiers: [3000, 2800, 2400, 1900, 1500], deposit: 10000, overKm: 5 },
    { seasonId: peak.id, scope: 'model', key: 'Honda CR-V', model: 'Honda CR-V', tiers: [3280, 2880, 2480, 1980, 1390], deposit: 10000, overKm: 5 },
    { seasonId: mid.id, scope: 'model', key: 'Haval Jolion', model: 'Haval Jolion', tiers: [1890, 1580, 1280, 1080, 1390], deposit: 10000, overKm: 3 }
  ] }, BY);

  return fixJolionPeak().then(async () => {
    const j = rate(peak.id, 'model', 'Haval Jolion');
    assert.deepEqual(j.tiers, [3280, 2880, 2480, 1980, 1590]);
    assert.equal(j.deposit, 10000);
    assert.equal(j.overKm, 5);
    // Своя цена машины в пике (не 1 390), другая модель и другой сезон — как были
    assert.equal(rate(peak.id, 'plate', '7777').tiers[4], 1500);
    assert.equal(rate(peak.id, 'model', 'Honda CR-V').tiers[4], 1390);
    assert.equal(rate(mid.id, 'model', 'Haval Jolion').tiers[4], 1390);
    // В истории «Прайса» — с автором «Разовая правка», её можно отменить
    const h = db.raw.prepare('SELECT * FROM price_history ORDER BY id DESC LIMIT 1').get();
    assert.match(h.by_name, /Разовая правка/);
    assert.match(h.summary, /Jolion.*1 390 → 1 590/);
    assert.match(db.getSetting('oneoff_jolion_peak_1590'), /^done .*history #/);

    // Второй раз не выполняется, даже если цену вернули
    price.revertChange(h.id, BY);
    assert.equal(rate(peak.id, 'model', 'Haval Jolion').tiers[4], 1390);
    await fixJolionPeak();
    assert.equal(rate(peak.id, 'model', 'Haval Jolion').tiers[4], 1390);

    // Цену уже поменяли вручную — не трогаем
    db.setSetting('oneoff_jolion_peak_1590', '');
    price.applyChanges({ rates: [{ ...rate(peak.id, 'model', 'Haval Jolion'), tiers: [3280, 2880, 2480, 1980, 1690] }] }, BY);
    await fixJolionPeak();
    assert.equal(rate(peak.id, 'model', 'Haval Jolion').tiers[4], 1690);
    assert.match(db.getSetting('oneoff_jolion_peak_1590'), /nothing to change/);
  });
});
