// Компьютер: слева — те же вкладки, что в верхней полосе, со словами (решение владельца 31.12)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const web = new URL('../../web/staff/', import.meta.url);
const read = (f) => readFileSync(new URL(f, web), 'utf8');
const js = read('staff.js');
const css = read('staff.css');
const list = (re) => [...js.match(re)[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
const all = list(/const ALL_TABS = \[([^\]]+)\]/);

test('столбик рисуется из того же списка, что и верхняя полоса: новая вкладка появится в обоих', () => {
  assert.match(read('index.html'), /<nav class="tabs tabs--side"/);
  const body = js.slice(js.indexOf('function renderTabs()'), js.indexOf('function moreMenu('));
  assert.match(body, /top\.innerHTML = html;/);
  assert.match(body, /renderSide\(list, button\)/);
  // «Ошибки и предложения» — внизу на виду, даже когда вкладки не помещаются по высоте
  assert.match(body, /<div class="side__pin">\$\{pinned\.map\(button\)/);
  assert.match(css, /\.side__pin \{ position: sticky; bottom:/);
  // Вкладка не из разделов не теряется — уходит в «Другое»
  assert.match(body, /\['other', list\.map/);
});

test('у каждой вкладки есть слово на трёх языках и значок', () => {
  assert.ok(all.length > 20, String(all.length));
  for (const lang of ['ru', 'en', 'th']) {
    const words = read(`i18n.${lang}.js`);
    for (const id of all) assert.match(words, new RegExp(`['"]tab\\.${id}['"]: ?['"][^'"]+['"]`), `${lang}: ${id}`);
    assert.match(words, /'app\.sectionsSide': '[^']+'/);
  }
  for (const id of all.filter((x) => x !== 'factory')) assert.match(js, new RegExp(`ICONS\\.${id} =|\\b${id}: '<svg`), `значок ${id}`);
});

test('на телефоне и планшете столбика нет, в «Игре» — тоже', () => {
  const [before] = css.split('@media (min-width: 1200px) {\n  body { --side:');
  assert.match(before, /\.tabs--side \{ display: none; \}\n$/);
  assert.match(css, /body\.in-game \{ --side: 0px; \}/);
  assert.match(css, /body:not\(\.in-game\) \.tabs--side \{\n\s+display: block;/);
});
