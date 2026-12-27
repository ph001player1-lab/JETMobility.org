// jetmobility.org: у каждой модели своя страница — тексты на 4 языках, цвет, место в подборках главной.
// Проверяем полноту и правила текстов (без цен, страховки и тире), одинаковые числа на всех языках,
// вид страниц и то, что kokoncar.com остался прежним. Модели в парке теста — настоящие, данные выдуманные
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
delete process.env.ANTHROPIC_API_KEY;
await import('../src/staffPortal.js');
const { STORIES, LOOKS, MOODS, contrast, inkFor } = await import('../src/site/stories.js');
const { storyDetails } = await import('../src/site/storyPage.js');
const { handleSite } = await import('../src/site/index.js');
const { publicRoute, getCatalog } = await import('../src/publicApi.js');
const { saveVehicle } = await import('../src/fleetStore.js');
const db = await import('../src/db.js');

const LANGS = ['en', 'ru', 'th', 'zh'];
const KEYS = ['title', 'desc', 'h1', 'tag', 'spec', 'lead', 'blocks', 'facts', 'yes', 'no', 'qa'];
const flat = (x) => KEYS.flatMap((k) => (Array.isArray(x[k]) ? x[k].flat() : [x[k]]));
/** Числа текста: «1,252» и «1252», «1,5» и «1.5» — одно и то же; малые числа бывают словами («пять мест») */
const numbers = (list) => [...new Set((list.join(' | ').replace(/(\d)[,  ](?=\d{3}(?!\d))/g, '$1').replace(/(\d),(\d)/g, '$1.$2')
  .match(/\d+(?:\.\d+)?/g) || []).map(Number).filter((n) => n > 20))].sort((a, b) => a - b);

test('Тексты: у каждой модели все поля на четырёх языках, нужной длины и по правилам', () => {
  assert.deepEqual([...STORIES.keys()].sort(), MOODS.flatMap((m) => m.models).sort(), 'рассказ и место на главной есть у каждой модели');
  for (const [slug, story] of STORIES) {
    assert.deepEqual(Object.keys(story.lang).sort(), [...LANGS].sort(), slug);
    assert.ok(story.sources?.length, `${slug}: нет источников чисел`);
    assert.ok(story.alt?.length && story.alt.every((s) => STORIES.has(s) && s !== slug), `${slug}: alt ${story.alt}`);
    for (const lang of LANGS) {
      const x = story.lang[lang];
      const at = `${slug}/${lang}`;
      assert.deepEqual(Object.keys(x).sort(), [...KEYS].sort(), at);
      assert.equal(x.blocks.length, 3, at);
      assert.equal(x.facts.length, 4, at);
      assert.equal(x.qa.length, 2, at);
      assert.ok(x.blocks.concat(x.qa).every((p) => p.length === 2), at);
      for (const s of flat(x)) assert.ok(typeof s === 'string' && s.trim().length > 1 && s === s.trim(), `${at}: ${s}`);
      assert.ok(x.title.length <= 68 && x.title.endsWith('| Jet Mobility'), `${at}: ${x.title}`);
      assert.ok(x.desc.length <= 170, `${at}: описание ${x.desc.length}`);
      assert.ok(x.spec.length <= 32, `${at}: ${x.spec}`);
      const text = flat(x).join('\n');
      const bad = text.match(/страхов|insur|ประกัน|保险(?!杠)|залог|deposit|มัดจำ|押金|฿|\bbaht\b|\bбат(?:а|ов)?(?![а-я])|บาท|泰铢|скидк|discount|ส่วนลด|折扣|[!！—]|\s–\s/i) || (lang !== 'zh' && text.match(/[“”]/));
      assert.equal(bad?.[0], undefined, `${at}: …${text.slice(Math.max(0, (bad?.index || 0) - 40), (bad?.index || 0) + 40)}…`);
    }
    for (const lang of LANGS.slice(1)) {
      assert.deepEqual(numbers(story.lang[lang].facts), numbers(story.lang.en.facts), `${slug}: числа «Коротко» en и ${lang} разные`);
    }
  }
});

test('Слоганы и заголовки не повторяются у разных моделей', () => {
  for (const lang of LANGS) {
    const seen = new Map();
    for (const [slug, story] of STORIES) {
      for (const s of [story.lang[lang].tag, story.lang[lang].title, ...story.lang[lang].blocks.map((b) => b[0])]) {
        assert.ok(!seen.has(s), `${lang}: «${s}» — ${seen.get(s)} и ${slug}`);
        seen.set(s, slug);
      }
    }
  }
});

test('Каждая модель — ровно в одной подборке главной; цвет — только у весёлых скутеров, текст на нём читается', () => {
  const placed = MOODS.flatMap((m) => m.models);
  assert.equal(new Set(placed).size, placed.length);
  for (const slug of Object.keys(LOOKS)) assert.ok(STORIES.has(slug), slug);
  const bright = Object.entries(LOOKS).filter(([, x]) => x.color);
  assert.deepEqual(bright.map(([slug]) => slug).sort(), ['honda-click-160', 'lambretta-v200', 'yamaha-grand-filano']);
  for (const [slug, { color }] of bright) assert.ok(contrast(color, inkFor(color)) >= 4.5, `${slug}: ${color}`);
});

const MODELS = [['7951', 'scooter', 'Lambretta', 'Lambretta V200'], ['7952', 'car', 'Deepal', 'Deepal S07'], ['7953', 'scooter', 'Test', 'Test Story 125']];
for (const [plate, type, brand, clientModel] of MODELS) saveVehicle({ plate, type, brand, model: clientModel, clientModel }, 'admin667@test.dev');

const ask = async (fn, host, path) => {
  const out = { status: 0, body: '' };
  const res = { writeHead: (s) => { out.status = s; return res; }, setHeader() {}, end: (b) => { out.body = String(b || ''); } };
  const req = { method: 'GET', url: path, headers: { host }, socket: { remoteAddress: '203.0.113.67' } };
  await fn(req, res, new URL(path, `https://${host}`));
  return out;
};
const page = (host, path) => ask(handleSite, host, path);

test('Страница модели: рассказ, цвет и вопросы — на языке страницы', async () => {
  assert.ok((await getCatalog()).models.some((m) => m.slug === 'lambretta-v200'));
  for (const lang of LANGS) {
    const x = STORIES.get('lambretta-v200').lang[lang];
    const { status, body } = await page('jetmobility.org', `${lang === 'en' ? '' : `/${lang}`}/scooters/lambretta-v200`);
    assert.equal(status, 200, lang);
    assert.match(body, new RegExp(`<title>${x.title.replace('|', '\\|')}</title>`));
    for (const s of [x.tag, x.blocks[2][0], x.facts[0], x.qa[1][0]]) assert.ok(body.includes(s.replace(/'/g, '&#39;')) || body.includes(s), `${lang}: ${s}`);
    assert.ok(body.includes('class="st-hero" style="--f:#0fb3c4;--t:#0b1416"'));
    assert.ok(body.includes('stories.css'));
    const ld = [...body.matchAll(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs)].map((m) => JSON.parse(m[1])).flat();
    assert.equal(ld.find((o) => o['@type'] === 'FAQPage')?.mainEntity.length, 2);
    assert.equal((body.match(/<h1/g) || []).length, 1);
  }
});

test('Совет «лучше другое» — только пока все названные модели есть в парке', async () => {
  const story = { ...STORIES.get('lambretta-v200').lang.en, alt: ['one', 'two'] };
  const show = (models) => storyDetails({ lang: 'en', t: (k) => k }, story, models);
  const one = { slug: 'one', model: 'Model One', type: 'scooter' };
  const two = { slug: 'two', model: 'Model Two', type: 'scooter' };
  const no = story.no.replace(/&/g, '&amp;').replace(/'/g, '&#39;');
  assert.ok(show([one, two]).includes(no));
  for (const models of [[one], [one, { ...two, soldOut: true }]]) {
    assert.ok(!show(models).includes(no) && show(models).includes('Model One') && !show(models).includes('Model Two'));
  }
  assert.ok(!show([]).includes('st.no'));
});

test('Модель без рассказа остаётся на прежней странице', async () => {
  const { status, body } = await page('jetmobility.org', '/ru/scooters/test-story-125');
  assert.equal(status, 200);
  assert.ok(!body.includes('st-hero') && body.includes('cl-model__info'));
});

test('Главная: подборки по характеру — только модели, которые есть в парке', async () => {
  const { body } = await page('jetmobility.org', '/ru');
  assert.equal((body.match(/class="st-mood"/g) || []).length, 2);
  assert.ok(body.includes('/ru/scooters/lambretta-v200') && body.includes('/ru/cars/deepal-s07'));
  assert.ok(!body.includes('/ru/motorbikes/ducati'));
  assert.ok(!/>(?:st|mood|moods)\.[a-z]/.test(body), 'нет перевода у подписи');
  // Главная, списки и страницы остальных моделей — на чёрном (#671)
  for (const path of ['/ru', '/ru/scooters', '/ru/cars/deepal-s07']) assert.ok(!(await page('jetmobility.org', path)).body.includes('--f:#'), path);
  assert.ok((await page('jetmobility.org', '/ru/cars/deepal-s07')).body.includes('class="st-hero">'));
});

test('kokoncar.com — прежний вид и тексты каталога, без рассказов', async () => {
  for (const path of ['/ru', '/ru/scooters/lambretta-v200']) {
    const { status, body } = await page('www.kokoncar.com', path);
    assert.equal(status, 200, path);
    assert.ok(!/st-hero|st-mood|stories\.css|--f:#/.test(body), path);
  }
});

test('Подбор по датам: характеристика из рассказа — только на jetmobility.org', async () => {
  const catalog = async (host) => JSON.parse((await ask(publicRoute('GET', '/api/public/catalog'), host, '/api/public/catalog')).body).models.find((m) => m.slug === 'lambretta-v200');
  const jet = await catalog('jetmobility.org');
  assert.equal(jet.descriptions.ru, STORIES.get('lambretta-v200').lang.ru.spec);
  assert.notEqual((await catalog('www.kokoncar.com')).descriptions?.ru, jet.descriptions.ru);
});

test.after(() => db.closeDb?.());
