// 🌐 Вид kokoncar.com (#676): подписи карточек на языке страницы, числа прежние, заголовок меняется только с известного
// неверного, кнопки – после того, как Wix оживил страницу. Страница – подставная, скрипт – тот, что стоит на сайте.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SCRIPT = fs.readFileSync(new URL('../../web/site/kokon-counter.js', import.meta.url), 'utf8');

/** Узел страницы: строка — текст, react — Wix уже оживил, rich — текст, который Wix не сверяет */
function el(tag, { id = '', label = null, react = false, rich = false } = {}, ...kids) {
  const node = {
    tagName: tag.toUpperCase(), id, parentElement: null, attrs: label === null ? {} : { 'aria-label': label }, rich,
    getAttribute(k) { return this.attrs[k] ?? null; }, setAttribute(k, v) { this.attrs[k] = v; },
    get textContent() { return this.kids.map((k) => (k.kids ? k.textContent : k.data)).join(''); },
    closest(sel) { for (let e = this; e; e = e.parentElement) if (sel === '[aria-label]' ? 'aria-label' in e.attrs : e.rich) return e; return null; }
  };
  if (react) node.__reactFiber$x = {};
  node.kids = kids.map((k) => { const kid = typeof k === 'string' ? { data: k } : k; kid.parentElement = node; return kid; });
  return node;
}
const leaves = (n) => (n.kids ? n.kids.flatMap(leaves) : [n]);
const find = (n, id) => (n.id === id ? n : (n.kids || []).map((k) => find(k, id)).find(Boolean) || null);

function open(lang, ...kids) { return openWith(lang, null, ...kids); }
function openWith(lang, svg, ...kids) {
  const body = el('body', {}, ...kids);
  const timers = [];
  const styles = [];
  let changed = () => {};
  const document = {
    referrer: '', addEventListener() {}, body, documentElement: { lang }, head: { appendChild: (s) => styles.push(s.textContent) }, createElement: () => ({}),
    getElementById: (id) => find(body, id),
    querySelector: (sel) => (sel === '#comp-lmywt66d svg' ? svg : null), createElementNS: (ns, tag) => shape(tag),
    createTreeWalker: (root) => { const list = leaves(root); return { nextNode: () => list.shift() || null }; }
  };
  let clock = 0;
  const context = {
    Date: class extends Date { static now() { return clock; } }, URL, encodeURIComponent, setTimeout: (f, ms) => timers.push({ f, ms }), document, location: { hostname: 'www.kokoncar.com', pathname: '/', search: '', href: 'https://www.kokoncar.com/' },
    navigator: { sendBeacon: () => true }, sessionStorage: { getItem: () => '1', setItem() {} }, history: { pushState() {}, replaceState() {} },
    window: { addEventListener() {} }, MutationObserver: class { constructor(f) { changed = f; } observe() {} }
  };
  vm.runInNewContext(SCRIPT, context);
  return { body, styles, changed: () => changed(), tick: (ms = 0) => { clock += ms; for (const t of timers.splice(0)) t.f(); }, get waiting() { return timers.length; }, texts: () => leaves(body).map((x) => x.data) };
}
/** Рисунок главной: контуры и то, что скрипт в него добавил */
function shape(tag, attrs = {}) {
  return { tag, attrs, style: {}, kids: [], textContent: '', setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] ?? null; },
    appendChild(k) { k.parentNode = this; this.kids.push(k); }, removeChild(k) { this.kids.splice(this.kids.indexOf(k), 1); }, closest: () => null,
    querySelector(sel) { const d = /^path\[d\^="(.+)"\]$/.exec(sel)?.[1]; return this.kids.find((k) => (d ? k.attrs.d?.startsWith(d) : `.${k.attrs.class}` === sel)) || null; } };
}
const card = (...texts) => texts.map((t) => el('p', { rich: true }, t));

test('подписи карточек: русские и китайские, числа прежние; по-английски меняется только WhatsApp', () => {
  const source = ['from 1.290฿', '3.480฿/day', '780฿/per day', '190 h.p.', 'Electric, 258 hp', '349 cm³', 'Not available', '3 days', '1.5L petrol', "What'sApp", 'See more', 'Toyota', 'from Phuket with love', '+66 98 227 6467'];
  assert.deepEqual(open('ru', ...card(...source)).texts(), ['от 1.290฿', '3.480฿/день', '780฿/день', '190 л. с.', 'Электро, 258 л. с.', '349 см³', 'Нет в наличии', '3 дня', 'Бензин 1,5 л', 'WhatsApp', 'Подробнее', 'Toyota', 'from Phuket with love', '+66 98 227 6467']);
  assert.deepEqual(open('zh', ...card(...source)).texts(), ['1,290฿起', '3,480฿/天', '780฿/天', '190马力', '纯电，258马力', '349毫升', '暂无现车', '3天', '1.5升汽油', 'WhatsApp', '查看详情', 'Toyota', 'from Phuket with love', '+66 98 227 6467']);
  assert.deepEqual(open('en', ...card(...source)).texts(), source.map((t) => (t === "What'sApp" ? 'WhatsApp' : t)));
  const digits = (list) => list.map((t) => t.replace(/\D/g, ''));
  for (const lang of ['ru', 'zh']) assert.deepEqual(digits(open(lang, ...card(...source)).texts()), digits(source), 'ни одна цифра не изменилась');
});

test('кнопку меняем только после оживления страницы; соседняя страница и догруженные карточки тоже переводятся', () => {
  const button = el('span', {}, 'See more');
  const link = el('a', { label: 'See more' }, button);
  const p = open('ru', link);
  assert.deepEqual(p.texts(), ['See more'], 'пока Wix не сверил страницу, текст прежний – его закрывает стиль');
  assert.match(p.styles[0], /html\[lang="ru"\] \[aria-label="See more"\][^{]*::after\{content:"Подробнее"/);
  button.__reactFiber$x = {};
  p.tick();
  assert.deepEqual([p.texts(), link.attrs['aria-label']], [['Подробнее'], 'Подробнее']);
  assert.equal(p.waiting, 0, 'всё переведено – больше не ждём');
  const late = el('p', { rich: true }, 'from 950฿');
  late.parentElement = p.body;
  p.body.kids.push(late);
  p.changed();
  p.tick();
  assert.deepEqual(p.texts(), ['Подробнее', 'от 950฿']);
});

test('заголовок меняем, только если там известный неверный текст; исправленное в Wix не трогаем', () => {
  const heads = (cars, scooters) => open('zh', el('div', { id: 'comp-lonkcnzi', rich: true }, el('span', {}, cars)), el('div', { id: 'comp-lonso2vl', rich: true }, el('span', {}, scooters))).texts();
  assert.deepEqual(heads('摩托车 ', '摩托车'), ['汽车', '踏板车']);
  assert.deepEqual(heads('豪华汽车', '踏板车'), ['豪华汽车', '踏板车']);
  const line = open('zh', el('div', { id: 'comp-lonkcnzl1', rich: true }, el('p', {}, '各种摩托车 '), el('span', {}, '初学者,中间 和 高级骑手')));
  assert.deepEqual(line.texts(), ['多种级别的汽车，满足不同出行需求', '']);
});

test('рамка фото одна у всех карточек: списки – на компьютере, ленты главной – везде', () => {
  const [css] = open('en').styles;
  const [ribbons, lists] = css.split('@media(min-width:751px)');
  for (const id of ['comp-mxx34o2z', 'comp-mxx7heyi', 'comp-mxx5uvv1']) assert.ok(ribbons.includes(`[id^="${id}__"]`), id);
  for (const id of ['comp-lonkcntu1', 'comp-lonso2qo1', 'comp-lniwmeth1']) assert.ok(lists.includes(`[id^="${id}__"]`) && !ribbons.includes(id), id);
  assert.equal((css.match(/aspect-ratio:1\.46\/1!important/g) || []).length, 2);
});

test('слова на рисунке главной: текст на языке страницы вместо контуров; пока Wix не оживил и у чужого рисунка – ничего', () => {
  const picture = (...starts) => { const svg = shape('svg'); for (const d of starts) svg.appendChild(shape('path', { d: `${d}h1` })); return svg; };
  const OURS = ['M25.227 87.546V105', 'M554.114 105V87.546', 'M2.114 493v-17.455', 'M563.659 479.909'];
  const words = (svg) => (svg.querySelector('.kokon-signs')?.kids || []).map((t) => t.textContent);
  const hidden = (svg) => svg.kids.filter((k) => k.tag === 'path' && k.style.display === 'none').length;
  const now = (lang, svg) => { svg.__reactFiber$x = {}; openWith(lang, svg); return words(svg); };

  assert.deepEqual(now('ru', picture(...OURS)), ['Страховка', 'Помощь', 'на дороге', 'Быстрая', 'доставка', 'Поддержка', '24/7']);
  assert.deepEqual(now('zh', picture(...OURS)), ['保险', '道路救援', '快速送车', '24小时服务']);
  const en = picture(...OURS);
  assert.deepEqual(now('en', en), ['Insurance', 'Help on the', 'road', 'Fast delivery', 'Service 24/7'], 'без опечатки «Insuarance»');
  assert.equal(hidden(en), 4);
  assert.equal(now('en', en).length, 5, 'второй раз не добавляем');
  assert.deepEqual([now('ru', en)[0], en.kids.filter((k) => k.tag === 'g').length], ['Страховка', 1], 'язык сменили – слова новые, старых нет');

  const other = picture('M1 1', 'M2 2');
  assert.deepEqual([now('ru', other), hidden(other)], [[], 0], 'другой рисунок не трогаем');

  const early = picture(...OURS);
  const p = openWith('ru', early);
  assert.deepEqual([words(early), hidden(early)], [[], 0]);
  early.__reactFiber$x = {};
  p.tick();
  assert.equal(words(early).length, 7);
});

test('медленный интернет: 20 секунд ждём Wix, через минуту меняем всё равно', () => {
  const p = open('ru', el('span', {}, 'See more'));
  p.tick(20000);
  assert.deepEqual([p.texts(), p.waiting], [['See more'], 1], 'раньше Wix менять нельзя: он перерисует страницу');
  p.tick(41000);
  assert.deepEqual([p.texts(), p.waiting], [['Подробнее'], 0]);
});
