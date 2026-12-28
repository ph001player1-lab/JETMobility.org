/**
 * ============================================================================
 * Тексты kokoncar.com на Wix: точечная правка из терминала сервера (#672)
 * ============================================================================
 * Описания моделей на kokoncar.com лежат в коллекциях Wix (Cars, Items, Scooters),
 * русские — в переводах Wix Multilingual. Портал их не читает, поэтому прежние
 * ошибки («MG3 — гибрид 194 л. с.») жили там отдельно от каталога.
 *
 * Запускает deploy/wix-texts.sh:
 *   node src/wixTexts.js show   — что будет исправлено («было → стало»), ничего не меняя
 *   node src/wixTexts.js apply  — сохранить прежние тексты и исправить
 *   node src/wixTexts.js undo   — вернуть прежние тексты из последней копии
 *
 * Меняется только фраза, которая слово в слово совпала с ошибкой из RULES: цены,
 * названия, адреса страниц и дизайн не трогаем. После каждой записи читаем ответ
 * Wix: не то, что ждали, — останавливаемся.
 *
 * Второе дело той же команды — русские описания из wixRu.json (#673) для страниц, где
 * по-русски было пусто или стоял английский текст. Чужой русский текст не заменяем. У одной записи в Wix бывает два
 * русских перевода — прежний и нынешний, сайт читает один. Какой — узнаём по страницам, где русский текст уже виден
 * (liveAddress), и пишем туда же. Ключ: WIX_TEXTS_KEY (вводят на один
 * запуск, нигде не хранится) или WIX_API_KEY с сервера, если у него хватает прав.
 * ============================================================================
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const API = (process.env.WIX_API_BASE || 'https://www.wixapis.com').replace(/\/+$/, '');
const SITE_ID = process.env.WIX_SITE_ID || '3514409a-f62a-48fe-93f2-b49a0bed25c7';
const COLLECTIONS = ['Cars', 'Items', 'Scooters'];
const LOCALES = ['ru', 'zh'];
const LANG = { ru: 'русский', zh: 'китайский' };
const PAGE = 100;
const SECTION = { Cars: 'Машины', Items: 'Мотоциклы', Scooters: 'Скутеры' };
/** Русские описания: { 'scooters/v200': текст } — адрес страницы без языка */
const RU_TEXTS = JSON.parse(fs.readFileSync(new URL('./wixRu.json', import.meta.url), 'utf8'));

/** Коды выхода: по ним deploy/wix-texts.sh решает, что делать дальше */
export const EXIT = { ok: 0, failed: 1, noItems: 3, noTranslations: 4, nothing: 10 };

// ── Что исправляем ──────────────────────────────────────────────────────────
// from — ошибка слово в слово (пробелы любые), to — что вместо неё; line: true — убрать строку целиком.
// when — фраза того же описания, по которой узнаём модель, если ошибка встречается и у других.
// title — название модели в коллекции. Верные числа — site/stories/*.json, у каждой модели есть источники.
const METEOR = '⚡ROYAL ENFIELD METEOR 350⚡\nThe year 2023. Maximum configuration, a lot of extras, tuning. The condition of the new bike.\n'
  + 'The Royal Enfield Meteor 350 is a classic cruiser with a 350cc single-cylinder engine, perfect for a relaxed and enjoyable ride.';
const HARLEY = '⚡Harley Davidson NEW Sportster S 1250 cc. ⚡\nThe new generation of Harley Davidson. The most complete package with a bunch of extras and '
  + 'accessories and tuning. 2023, without mileage.\nThe Harley-Davidson Sportster is a versatile range of motorcycles, each with its own unique '
  + 'characteristics. Sportsters are known for their classic styling, agility, and accessibility for riders of all levels.';

export const RULES = [
  // MG3 — бензин 1,5 л, 106 л. с.
  { from: '194 hp Hybrid+ gives you extra punch for road trips.', to: 'The 1.5 petrol engine (106 hp) is lively enough for the island roads.' },
  { from: 'Consumption less than 3l/100km', line: true, when: 'MG3 Max' },
  { from: '194-сильный гибрид+ обеспечит дополнительную мощность для дальних поездок.', to: 'Бензиновый мотор 1,5 л (106 л. с.) бодро едет по дорогам острова.' },
  { from: 'Расход топлива менее 3 л/100 км', line: true, when: 'MG3 Max' },
  // Ford EcoSport — 110 л. с., расход «меньше 4 литров» — неправда
  { from: 'With 150 hp, it feels', to: 'With 110 hp, it feels', when: 'A compact SUV made for Phuket' },
  { from: 'Consumption less than 4l/100km', line: true, when: 'A compact SUV made for Phuket' },
  { from: '150 л.с. обеспечивают', to: '110 л. с. обеспечивают', when: 'Компактный внедорожник, созданный для' },
  { from: 'Расход топлива менее 4 л/100 км', line: true, when: 'Компактный внедорожник, созданный для' },
  // Haval Jolion — 190 л. с.
  { from: 'Haval Jolion ULTRA (Hybrid, 200 hp', to: 'Haval Jolion ULTRA (Hybrid, 190 hp' },
  { from: 'Haval Jolion ULTRA (Гибрид, 200 л.с.', to: 'Haval Jolion ULTRA (Гибрид, 190 л.с.' },
  // Lambretta V200 — 169 см³
  { from: 'Lambretta V200 — 200 cm³ scooter', to: 'Lambretta V200 — 169 cm³ scooter' },
  // Yamaha Tracer и Niken — 847 см³; у Tracer в английском описании стояла русская строка
  { from: '2022 год. Максимальная комплектация, много допов, тюнинга. Квик шифтер. Состояние нового байка. Двигатель 900 кубиков.',
    to: '2022. Top of the range, a lot of extras, tuning. Quick shifter. New bike condition. Engine 847 cc.' },
  { from: 'with a powerful 900cc engine', to: 'with a powerful 847cc engine', when: 'TRACER 900 GT' },
  { from: 'The engine is 900 cc.', to: 'The engine is 847 cc.', when: 'Yamaha Niken GT' },
  // Suzuki Boulevard — 805 см³
  { from: 'Engine 900 cubes.', to: 'Engine 805 cc.', when: 'Boulevard' },
  // Honda ADV 350 — обычный бензиновый мотор 330 см³, не гибрид
  { from: 'modern hybrid engine 350cc', to: 'modern 330 cc engine', when: 'HONDA ADV' },
  // У жёлтого Meteor стояло описание Harley Sportster; у самих Sportster оно верное — поэтому только по названию
  { from: HARLEY, to: METEOR, title: /meteor[\s-]*350/i },
  // Honda CB 650 R и CBR 650 RR: перепутаны заголовки
  { from: 'HONDA CBR 650 RR Stage 2', to: 'HONDA CB 650 R Stage 2', when: 'The Honda CB 650 R is' },
  { from: 'HONDA CB 650 R stage 2', to: 'HONDA CBR 650 RR stage 2', when: 'The Honda CBR 650 RR is' },
  // Опечатки и машинный перевод
  { from: 'KAWASAKI VULKAN S 650', to: 'KAWASAKI VULCAN S 650' },
  { from: 'The maximum combination with a Quickie, ABS, a lot of extras, tinning.', to: 'Top configuration with a quick shifter, ABS, a lot of extras, tuning.' },
  { from: 'New generation of Harley Devidson.', to: 'New generation of Harley Davidson.' },
  { from: 'a lot of special stages, tuning', to: 'a lot of extras, tuning' },
  { from: 'many special stages, tuning', to: 'many extras, tuning' },
  { from: 'Royal Enfild', to: 'Royal Enfield' },
  // Описание начиналось сразу с цен — ни слова о самой технике
  { start: 'High season prices', to: 'Honda ADV 350 — 330 cm³ automatic scooter.\n', title: /^adv[\s-]*350/i },
  { start: 'High season prices', to: 'Yamaha Grand Filano — 125 cm³ hybrid scooter, light and easy to ride.\n', title: /grand filano/i }
];

const loose = (s) => s.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, "['’]")).join('\\s*');
const words = (s) => s.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, "['’]")).join('\\s+');

/** Исправить один текст. name — название модели (для правил, которым одной фразы мало) */
export function fixText(text, name = '') {
  let out = String(text ?? '');
  for (const r of RULES) {
    if (r.title && !r.title.test(String(name).trim())) continue;
    if (r.when && !new RegExp(words(r.when), 'i').test(out)) continue;
    if (r.start) { if (new RegExp(`^\\s*${words(r.start)}`).test(out)) out = r.to + out.trimStart(); continue; }
    if (r.line) { out = out.replace(new RegExp(`(^|\\r?\\n)[^\\S\\n]*${loose(r.from)}[^\\S\\n]*\\.?(?=\\r?\\n|$)`, 'g'), ''); continue; }
    out = out.replace(new RegExp(words(r.from), 'g'), () => r.to);
  }
  return out;
}

// Названия моделей — из них Wix делает адреса страниц; ссылки и служебные поля тоже не трогаем
const KEEP = /^_|^link-|url$|^(form|title|model|model1|number|image|icon)$/i;
const isText = (key, v) => typeof v === 'string' && v.trim() !== '' && !KEEP.test(key) && !/^(https?|wix):/i.test(v);
const nameOf = (data) => String(data.model || data.model1 || data.title || '').trim();

// ── Wix ─────────────────────────────────────────────────────────────────────
class NoAccess extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function wixApi({ key, fetchImpl = fetch, wait = sleep } = {}) {
  return async (method, url, body) => {
    let res;
    for (let turn = 1; ; turn++) {
      res = await fetchImpl(`${API}${url}`, {
        method, headers: { Authorization: key, 'wix-site-id': SITE_ID, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30000)
      });
      // 429 — «слишком часто»: запрос не выполнен, повторить безопасно
      if (res.status !== 429 || turn > 4) break;
      await wait(turn * 5000);
    }
    if (res.status === 401 || res.status === 403) throw new NoAccess(`Wix не пустил с этим ключом (${res.status})`);
    if (!res.ok) throw new Error(`Wix ответил ${res.status}: ${(await res.text().catch(() => '')).slice(0, 400)}`);
    return res.json();
  };
}

async function readItems(call, extra = {}) {
  const items = [];
  for (const collection of COLLECTIONS) {
    for (let offset = 0; ; offset += PAGE) {
      const got = await call('POST', '/wix-data/v2/items/query', { dataCollectionId: collection, consistentRead: true, ...extra, query: { paging: { limit: PAGE, offset } } });
      const list = got.dataItems || [];
      for (const it of list) items.push({ collection, id: it.id || it.data?._id, data: it.data || {} });
      if (list.length < PAGE) break;
    }
  }
  return items;
}

async function readTranslations(call) {
  const out = [];
  for (const locale of LOCALES) {
    let cursor = null;
    do {
      const query = cursor ? { cursorPaging: { limit: PAGE, cursor } } : { filter: { locale }, cursorPaging: { limit: PAGE } };
      const got = await call('POST', '/translation-content/v1/contents/query', { query });
      out.push(...(got.contents || []));
      const next = got.pagingMetadata?.cursors?.next || null;
      cursor = (got.contents || []).length && next !== cursor ? next : null;
    } while (cursor);
  }
  return out;
}

/**
 * Что исправить: { changes: [{ kind, name, lang, field, before, after, … }], translations, read }.
 * translations: false — ключ не пускает к переводам, русские страницы останутся прежними.
 * texts — русские описания по адресам страниц; notes — что с ними не сложилось, людям
 */
export async function plan(call, { texts = RU_TEXTS } = {}) {
  const items = await readItems(call);
  const changes = [];
  for (const it of items) {
    const name = nameOf(it.data);
    for (const [field, before] of Object.entries(it.data)) {
      if (!isText(field, before)) continue;
      const after = fixText(before, name);
      if (after !== before) changes.push({ kind: 'item', collection: it.collection, id: it.id, name, lang: 'английский', field, before, after });
    }
  }
  let list = [];
  let translations = true;
  try { list = await readTranslations(call); } catch (err) { if (!(err instanceof NoAccess)) throw err; translations = false; }
  const names = new Map(items.map((it) => [it.id, nameOf(it.data)]));
  for (const c of list) c.item = itemIn(c.entityId, names);
  for (const c of list) {
    const name = names.get(c.item) || '';
    for (const [field, value] of Object.entries(c.fields || {})) {
      const before = value?.textValue;
      if (!isText(field, before)) continue;
      const after = fixText(before, name);
      if (after !== before) changes.push({ kind: 'translation', id: c.id, name, lang: LANG[c.locale] || c.locale, field, before, after });
    }
  }
  const ru = translations ? await planRu(call, { items, list, texts }) : { changes: [], notes: [], trouble: false, stuck: [] };
  return { changes: [...ru.changes, ...changes], translations, notes: ru.notes, trouble: ru.trouble, stuck: ru.stuck || [], read: { items: items.length, translations: list.length } };
}

// ── Русские описания (#673) ─────────────────────────────────────────────────
/** Адрес страницы без мелочей: «/scooters/x-adv750» и «X-ADV 750» — одно и то же */
export const pageKey = (p) => {
  let s = String(p);
  try { s = decodeURIComponent(s); } catch { /* знак % в названии */ }
  const [section, ...rest] = s.toLowerCase().replace(/^\/+/, '').split('/');
  return `${section}/${rest.join('/').replace(/[^\p{L}\p{N}]+/gu, '')}`;
};
const PAGES = { Cars: 'cars-1', Items: 'motorbikes-1', Scooters: 'scooters' };
const keysOf = (it) => {
  const links = Object.entries(it.data).filter(([k, v]) => k.startsWith('link-') && typeof v === 'string' && pageKey(v).startsWith(`${PAGES[it.collection]}/`)).map(([, v]) => pageKey(v));
  const byLink = links.filter((k) => !k.endsWith('/'));
  return byLink.length ? [...new Set(byLink)] : [pageKey(`${PAGES[it.collection]}/${it.data[it.collection === 'Items' ? 'title' : 'model'] || nameOf(it.data)}`)];
};
/** Поле, которое стоит на странице модели: у скутеров их два, на странице — длинное */
const descField = (data) => (String(data.longDescription || '').trim() ? 'longDescription' : 'shortDescription');
const isRussian = (s) => { const t = String(s || ''); const ru = (t.match(/[а-яё]/gi) || []).length; return ru > 20 && ru > (t.match(/[a-z]/gi) || []).length; };

/** Чей это перевод: номер записи бывает и отдельно, и внутри длинной строки */
const itemIn = (entityId, ids) => (ids.has(entityId) ? entityId : (String(entityId).match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi) || []).find((x) => ids.has(x)) || null);
const norm = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Схемы переводов: общих (меню, кнопки) много, схемы разделов CMS могут прийти не на первой странице или только по scope=SITE */
async function siteSchemas(call) {
  const all = new Map();
  const soft = async (...a) => { try { return await call(...a); } catch { return {}; } };
  const read = async (ask) => {
    let cursor = '';
    for (let page = 0; page < 20; page++) {
      const got = await ask(cursor);
      for (const x of got.schemas || []) all.set(x.id, x);
      const next = got.pagingMetadata?.cursors?.next || '';
      if (!next || next === cursor || !got.schemas?.length) return;
      cursor = next;
    }
  };
  for (const scope of ['scope=SITE&', '']) await read((cursor) => soft('GET', `/translation-schema/v1/schemas/site?${scope}paging.limit=${PAGE}${cursor && `&paging.cursor=${encodeURIComponent(cursor)}`}`));
  await read((cursor) => soft('POST', '/translation-schema/v1/schemas/query', { query: cursor ? { cursorPaging: { limit: PAGE, cursor } } : { filter: { 'key.scope': 'SITE' }, cursorPaging: { limit: PAGE } } }));
  return [...all.values()];
}

/** Раздел CMS: поля и перевод. null — Wix не сказал */
async function sectionInfo(call, collection) {
  let c;
  try { c = (await call('GET', `/wix-data/v2/collections/${encodeURIComponent(collection)}`)).collection; } catch { return null; }
  if (!c) return null;
  const p = (c.plugins || []).find((x) => x.type === 'MULTILINGUAL');
  return { title: c.displayName || '', fields: c.fields?.length ? new Map(c.fields.map((f) => [f.key, f.displayName || ''])) : null, on: !!p, keys: p?.multilingualOptions?.translatableFieldKeys || [] };
}

/** Под каким именем поле раздела лежит в схеме перевода. null — его там нет */
function schemaKey(schema, field, title) {
  const keys = Object.entries(schema.fields || {});
  if (schema.fields?.[field]) return field;
  const alike = keys.filter(([k, v]) => norm(k) === norm(field) || (title && norm(v?.displayName) === norm(title)));
  return alike.length === 1 ? alike[0][0] : null;
}

/**
 * Куда писать перевод поля: { id, key, entity }. key: null — схема есть, поля в ней ещё нет; id: null — схему не нашли.
 * Сначала — по уже переведённым моделям раздела, иначе — по названию раздела.
 */
async function targetOf(call, { collection, field, info, items, list }) {
  const ids = new Set(items.filter((it) => it.collection === collection).map((it) => it.id));
  let used = list.filter((c) => ids.has(c.item));
  if (!used.length && ids.size) {
    // Русских записей нет: Wix хранит рядом и записи на основном языке
    try {
      const got = await call('POST', '/translation-content/v1/contents/query', { query: { filter: { entityId: { $in: [...ids].slice(0, 50) } }, cursorPaging: { limit: PAGE } } });
      used = (got.contents || []).map((c) => ({ ...c, item: itemIn(c.entityId, ids) })).filter((c) => c.item);
    } catch { /* узнаем по названию */ }
  }
  const sample = used[0] || list.find((c) => c.item);
  const entity = sample ? sample.entityId.replace(sample.item, '{id}') : '{id}';
  const title = info?.fields?.get(field) || '';
  const schemas = await siteSchemas(call);
  const usedIds = [...new Set(used.map((c) => c.schemaId))];
  const mine = [];
  const byId = async (id) => {
    const known = schemas.find((x) => x.id === id);
    if (known) return known;
    try { return (await call('GET', `/translation-schema/v1/schemas/${encodeURIComponent(id)}`)).schema || null; } catch { return null; }
  };
  for (const id of usedIds) mine.push(await byId(id) || { id, blind: true });
  if (!usedIds.length) {
    const names = [collection, info?.title].filter(Boolean).map(norm);
    mine.push(...schemas.filter((x) => [x.key?.entityType, x.displayName].some((v) => names.some((nm) => norm(v).endsWith(nm)))));
  }
  if (!mine.length) {
    // Переводов в разделе нет и в списке его схемы тоже: спрашиваем по образцу соседнего раздела, где переводы есть
    const other = new Map(items.filter((it) => it.collection !== collection).map((it) => [it.id, it.collection]));
    const near = new Map(list.filter((c) => other.has(c.item)).map((c) => [c.schemaId, other.get(c.item)]));
    for (const [id, name] of near) {
      const { appId, entityType, scope } = (await byId(id))?.key || {};
      if (!appId || !String(entityType || '').includes(name)) continue;
      try {
        const got = await call('GET', `/translation-schema/v1/schemas/app-id/${encodeURIComponent(appId)}/entity-type/${encodeURIComponent(entityType.replace(name, collection))}/scope/${encodeURIComponent(scope || 'SITE')}`);
        if (got.schema) { mine.push(got.schema); break; }
      } catch { /* такой схемы нет */ }
    }
  }
  const seen = used.some((c) => c.fields?.[field]);
  const ready = mine.map((x) => ({ id: x.id, key: x.blind ? (seen || info?.keys.includes(field) ? field : null) : schemaKey(x, field, title) }));
  // Схем с нужным полем несколько — та, по которой в разделе уже больше переводов; поровну — не угадываем
  const weight = (x) => used.filter((c) => c.schemaId === x.id).length;
  const exact = ready.filter((x) => x.key).sort((a, b) => weight(b) - weight(a));
  const sure = exact.length === 1 || (exact.length > 1 && weight(exact[0]) > weight(exact[1]));
  const pick = sure ? exact[0] : !exact.length && ready.length === 1 ? ready[0] : { id: null, key: null };
  const about = () => {
    const cms = schemas.filter((x) => !/^(wixui|document|ecommerce)\./.test(x.key?.entityType || ''));
    return `Схем перевода: ${schemas.length}, из них не служебных: ${cms.length}${cms.length ? ` (${cms.slice(0, 8).map((x) => `${x.key?.entityType} «${x.displayName || ''}» [${Object.keys(x.fields || {}).slice(0, 5).join(', ')}]`).join('; ')})` : ''}. Переводов в разделе: ${used.length}${used.length ? `, схемы ${usedIds.join(', ')}, запись ${entity}, поля [${Object.keys(used[0].fields || {}).slice(0, 8).join(', ')}]` : ''}`;
  };
  return { ...pick, entity, about };
}

/** Записи так, как их читает русская страница: номер записи → поля. null — Wix не дал прочитать */
async function readLive(call) {
  try { return new Map((await readItems(call, { language: 'ru' })).map((it) => [it.id, it.data])); } catch { return null; }
}

/**
 * Откуда сайт берёт русский текст раздела: { schemaId, entity }. Записи, заведённые до смены настроек перевода, хранят
 * ещё и прежний русский перевод под другой схемой: запись в него проходит, а страница остаётся английской (28.12 так
 * не показывались 18 мотоциклов из 28). Верный адрес — у тех переводов, текст которых сайт уже отдаёт. null — таких нет
 */
function liveAddress({ ru, live, items, collection, field, key }) {
  if (!live) return null;
  const mine = new Map(items.filter((it) => it.collection === collection).map((it) => [it.id, it.data]));
  const votes = new Map();
  for (const [id, data] of mine) {
    const seen = live.get(id)?.[field];
    const all = (ru.get(id) || []).filter((c) => c.fields?.[key]?.textValue && same(c.fields[key].textValue, seen));
    // Тот же текст в обоих переводах или он совпал с английским — ничего не доказывает
    if (all.length !== 1 || same(seen, data[field])) continue;
    const at = JSON.stringify([all[0].schemaId, all[0].entityId.replace(id, '{id}')]);
    votes.set(at, (votes.get(at) || 0) + 1);
  }
  const best = [...votes].sort((a, b) => b[1] - a[1])[0];
  if (!best) return null;
  const [schemaId, entity] = JSON.parse(best[0]);
  return { schemaId, entity };
}

/** Одна строка о переводе записи: по ней видно, чем не показанная страница отличается от показанной */
const aboutContents = (id, all, key, seen) => `переводов ${all.length}: ${all.map((c) => `схема ${c.schemaId}, запись ${c.entityId.replace(id, '{id}')}, ${c.publishStatus || 'статус не указан'}, поля [${Object.entries(c.fields || {}).slice(0, 8).map(([k, v]) => `${k}${v?.published ? '' : ' (не опубликовано)'}`).join(', ')}], ${key}: ${String(c.fields?.[key]?.textValue || '').length} знаков`).join('; ') || 'нет'}; сайт отдаёт ${isRussian(seen) ? 'русский' : seen ? 'английский' : 'пусто'}`;

async function planRu(call, { items, list, texts }) {
  const changes = [];
  const notes = [];
  const wanted = Object.entries(texts);
  let trouble = false;
  if (!wanted.length) return { changes, notes, trouble, stuck: [] };
  const byPage = new Map();
  for (const it of items) for (const k of keysOf(it)) byPage.set(k, [...(byPage.get(k) || []), it]);
  const ruOf = new Map();
  for (const c of list) if (c.locale === 'ru' && c.item) ruOf.set(c.item, [...(ruOf.get(c.item) || []), c]);
  const live = await readLive(call);
  const stuck = [];
  const missing = [];
  const foreign = [];
  const parts = new Map();
  for (const [page, text] of wanted) {
    const found = byPage.get(pageKey(page)) || [];
    if (found.length !== 1) { missing.push(found.length ? `${page} (записей: ${found.length})` : page); continue; }
    const it = found[0];
    const field = descField(it.data);
    const key = `${COLLECTIONS.indexOf(it.collection)} ${field}`;
    if (!parts.has(key)) parts.set(key, { collection: it.collection, field, list: [] });
    parts.get(key).list.push({ it, page, text });
  }
  if (missing.length) trouble = !!notes.push(`Не нашёл в Wix страницы: ${missing.join(', ')}.`);
  for (const [, { collection, field, list: pages }] of [...parts].sort()) {
    const info = await sectionInfo(call, collection);
    const target = await targetOf(call, { collection, field, info, items, list });
    const key = target.key || field;
    const at = liveAddress({ ru: ruOf, live, items, collection, field, key });
    const mine = [];
    const silent = [];
    for (const { it, page, text } of pages) {
      const all = ruOf.get(it.id) || [];
      const seen = live?.get(it.id)?.[field];
      if (live && same(seen, text)) continue;
      // Русский текст хозяина виден на сайте — его не трогаем, в каком бы переводе он ни лежал
      const content = at ? all.find((c) => c.schemaId === at.schemaId && c.entityId === at.entity.replace('{id}', it.id)) : all.find((c) => c.fields?.[key]?.textValue) || all[0];
      const was = content?.fields?.[key]?.textValue ?? null;
      if (isRussian(seen) && !same(seen, it.data[field])) { foreign.push(nameOf(it.data)); continue; }
      if (same(was, text)) { if (live) silent.push({ name: nameOf(it.data), page, about: aboutContents(it.id, all, key, seen) }); continue; }
      if (isRussian(was)) { foreign.push(nameOf(it.data)); continue; }
      mine.push({ kind: 'ru', collection, id: content?.id || null, schemaId: content?.schemaId || at?.schemaId || target.id, itemId: it.id, entityId: content?.entityId || (at?.entity || target.entity).replace('{id}', it.id), name: nameOf(it.data), page, lang: 'русский', field, key, before: was, english: String(it.data[field] || ''), after: text,
        ...(all.some((c) => c !== content && same(c.fields?.[key]?.textValue, text)) ? { unseen: true } : {}) });
    }
    if (silent.length) {
      // Рядом — страница того же раздела, где всё видно: разница и есть причина
      const good = pages.find(({ it, text }) => same(live.get(it.id)?.[field], text));
      stuck.push({ collection, list: silent, good: good ? { name: nameOf(good.it.data), about: aboutContents(good.it.id, ruOf.get(good.it.id) || [], key, live.get(good.it.id)?.[field]) } : null });
    }
    if (!mine.length) continue;
    const define = !!info?.fields && !info.fields.has(field);
    if (!target.key || define) {
      if (!info) { trouble = !!notes.push(`«${SECTION[collection]}»: не понял, как Wix хранит перевод, описания (${mine.length}) пропускаю. Раздел не читается, поле ${field}. ${target.about()}.`); continue; }
      const has = info.keys.includes(field);
      changes.push({ kind: 'enable', collection, field, define, again: has && !define, keys: has ? info.keys : [...info.keys, field], existed: info.on, about: target.about(), name: SECTION[collection], lang: 'настройка', before: '', after: '' });
    }
    changes.push(...mine);
  }
  if (foreign.length) notes.push(`Русский текст уже есть, не трогаю: ${foreign.join(', ')}.`);
  for (const s of stuck) {
    notes.push(`«${SECTION[s.collection]}»: русский текст записан, но сайт его пока не показывает (${s.list.length}): ${s.list.map((x) => x.name).join(', ')}.\n   ${s.list[0].name} — ${s.list[0].about}.${s.good ? `\n   ${s.good.name}, где русский виден, — ${s.good.about}.` : ''}`);
  }
  return { changes, notes, trouble, stuck };
}

/** Русский перевод записи; их бывает два под разными схемами — нужен тот, куда пишем */
const contentOf = async (call, change) => {
  const all = ((await call('POST', '/translation-content/v1/contents/query', { query: { filter: { entityId: change.entityId, locale: 'ru' }, cursorPaging: { limit: PAGE } } })).contents || []).filter((c) => c.entityId === change.entityId && c.locale === 'ru');
  return change.schemaId ? all.find((c) => c.schemaId === change.schemaId) : all[0];
};

/**
 * Включить перевод описаний раздела и дождаться схемы: Wix создаёт её не сразу.
 * define — поля в разделе нет, хотя тексты в карточках есть: сначала возвращаем поле, иначе Wix отвечает WDE0147
 */
async function enable(call, change, changes, wait) {
  const { collection, field } = change;
  const mine = changes.filter((c) => c.kind === 'ru' && c.collection === collection && c.field === field);
  if (change.define) {
    await call('POST', '/wix-data/v2/collections/create-field', { dataCollectionId: collection, field: { key: field, displayName: field === 'longDescription' ? 'Long description' : 'Short description', type: 'TEXT' } });
    const now = new Map((await readItems(call)).map((it) => [it.id, it.data]));
    const lost = mine.filter((c) => !same(now.get(c.itemId)?.[field], c.english));
    if (lost.length) throw new Error(`поле вернул, но изменились английские тексты: ${lost.map((c) => c.name).join(', ')}`);
  }
  for (let turn = 1; ; turn++) {
    try { await call('POST', `/wix-data/v2/collections/${change.existed ? 'update' : 'add'}-multilingual-plugin`, { dataCollectionId: collection, multilingualOptions: { translatableFieldKeys: change.keys } }); break; }
    // Новое поле видно не сразу
    catch (err) { if (!/WDE0147/.test(err.message) || turn > 5) throw err; await wait(5000); }
  }
  let target;
  for (let turn = 0; turn < 12; turn++) {
    const items = await readItems(call);
    const ids = new Set(items.map((it) => it.id));
    const list = (await readTranslations(call)).map((c) => ({ ...c, item: itemIn(c.entityId, ids) }));
    target = await targetOf(call, { collection, field, info: await sectionInfo(call, collection), items, list });
    if (target.key) {
      for (const c of mine) Object.assign(c, { schemaId: c.id ? c.schemaId : target.id, key: target.key, entityId: c.id ? c.entityId : target.entity.replace('{id}', c.itemId) });
      return;
    }
    await wait(5000);
  }
  throw new Error(`перевод раздела включён, но Wix не показывает, куда писать. ${target.about()}`);
}

/** Записать русское описание (value: null — убрать то, что добавили) */
async function writeRu(call, change, value) {
  const key = change.key || change.field;
  const now = await contentOf(call, change);
  const others = Object.keys(now?.fields || {}).filter((k) => k !== key);
  if (value === null) {
    if (!now) return;
    if (!others.length) await call('DELETE', `/translation-content/v1/contents/${encodeURIComponent(now.id)}`);
    else await call('PATCH', `/translation-content/v1/contents/${encodeURIComponent(now.id)}`, { content: { id: now.id, schemaId: now.schemaId, fields: { ...now.fields, [key]: {} } } });
    const left = (await contentOf(call, change))?.fields?.[key]?.textValue;
    if (left) throw new Error('Wix не убрал перевод');
    return;
  }
  const fields = { ...now?.fields, [key]: { ...now?.fields?.[key], textValue: value, updatedBy: 'USER', published: true } };
  if (now) await call('PATCH', `/translation-content/v1/contents/${encodeURIComponent(now.id)}`, { content: { id: now.id, schemaId: now.schemaId, fields } });
  else await call('POST', '/translation-content/v1/contents', { content: { schemaId: change.schemaId, entityId: change.entityId, locale: 'ru', fields } });
  const saved = await contentOf(call, change);
  if (!same(saved?.fields?.[key]?.textValue, value)) throw new Error('Wix не подтвердил новый перевод');
  const lost = others.filter((k) => !saved.fields[k]);
  if (lost.length) throw new Error(`после записи пропали поля перевода: ${lost.join(', ')}`);
  if (saved.publishStatus && saved.publishStatus !== 'PUBLISHED') change.unpublished = true;
}

/** Сколько русских описаний отдаёт сам сайт: читаем записи так же, как русская страница */
async function shownInRussian(call, changes) {
  const ru = [...new Map(changes.filter((c) => c.kind === 'ru').map((c) => [c.itemId, c])).values()];
  const live = ru.length ? await readLive(call) : null;
  return live && { ok: ru.filter((c) => same(live.get(c.itemId)?.[c.field], c.after)).length, all: ru.length };
}

const same = (a, b) => String(a ?? '').replace(/\r\n/g, '\n').trim() === String(b ?? '').replace(/\r\n/g, '\n').trim();

const put = (call, c, value) => (c.kind === 'ru' ? writeRu(call, c, value) : write(call, c, value));

/** Записать одно поле. Чужие поля перевода отправляем как были: Wix не обещает, что сохранит то, чего нет в запросе */
async function write(call, change, value) {
  if (change.kind === 'item') {
    const got = await call('PATCH', `/wix-data/v2/items/${encodeURIComponent(change.id)}`, {
      dataCollectionId: change.collection,
      patch: { dataItemId: change.id, fieldModifications: [{ fieldPath: change.field, action: 'SET_FIELD', setFieldOptions: { value } }] }
    });
    if (!same(got.dataItem?.data?.[change.field], value)) throw new Error('Wix не подтвердил новый текст');
    return;
  }
  const find = async () => (await call('POST', '/translation-content/v1/contents/query', { query: { filter: { id: change.id }, cursorPaging: { limit: 1 } } })).contents?.[0];
  const now = await find();
  if (!now) throw new Error('перевод не нашёлся');
  await call('PATCH', `/translation-content/v1/contents/${encodeURIComponent(change.id)}`, {
    content: { id: now.id, schemaId: now.schemaId, fields: { ...now.fields, [change.field]: { ...now.fields[change.field], textValue: value } } }
  });
  const saved = await find();
  if (!same(saved?.fields?.[change.field]?.textValue, value)) throw new Error('Wix не подтвердил новый перевод');
  const lost = Object.keys(now.fields).filter((k) => !saved.fields[k]);
  if (lost.length) throw new Error(`после записи пропали поля перевода: ${lost.join(', ')}`);
  if (now.publishStatus === 'PUBLISHED' && saved.publishStatus && saved.publishStatus !== 'PUBLISHED') change.unpublished = true;
}

/**
 * Сохранить прежние тексты и записать новые по одному. Ошибка в русских описаниях останавливает только свой раздел:
 * у каждого раздела в Wix своё устройство. Любая другая — всю правку
 */
export async function apply(call, changes, { dir, now = new Date(), wait = sleep } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${now.toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`);
  const keep = () => fs.writeFileSync(file, JSON.stringify(changes, null, 1), { mode: 0o600 });
  keep();
  let done = 0;
  const failed = [];
  for (const c of changes) {
    const own = c.kind === 'ru' || c.kind === 'enable';
    if (own && failed.some((f) => f.at.collection === c.collection)) continue;
    try {
      // После настройки раздела адрес перевода может стать другим: обновляем копию, иначе --back его не найдёт
      if (c.kind === 'enable') { await enable(call, c, changes, wait); keep(); } else await put(call, c, c.after);
      done++;
    } catch (error) {
      failed.push({ at: c, error });
      if (!own || error instanceof NoAccess) break;
    }
  }
  return { done, file, failed, unpublished: changes.filter((c) => c.unpublished).length };
}

/** Вернуть прежние тексты из последней копии. Текст, который потом поменяли в Wix, не трогаем */
export async function undo(call, { dir }) {
  const last = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => f.endsWith('.json')).sort().at(-1);
  if (!last) return { none: true };
  const saved = JSON.parse(fs.readFileSync(path.join(dir, last), 'utf8'));
  const items = new Map((await readItems(call)).map((it) => [it.id, it.data]));
  const list = saved.some((c) => c.kind !== 'item') ? await readTranslations(call) : [];
  const contents = new Map(list.map((c) => [c.id, c.fields || {}]));
  const at = (c) => `${c.schemaId} ${c.entityId}`;
  const russian = new Map(list.filter((c) => c.locale === 'ru').map((c) => [at(c), c.fields || {}]));
  let done = 0;
  const skipped = [];
  for (const c of saved) {
    if (c.kind === 'enable') continue; // включённый перевод раздела на сайте не виден, оставляем
    const current = c.kind === 'item' ? items.get(c.id)?.[c.field] : (c.kind === 'ru' ? russian.get(at(c)) : contents.get(c.id))?.[c.key || c.field]?.textValue;
    if (same(current, c.before)) continue;
    if (!same(current, c.after)) { skipped.push(c.name || c.field); continue; }
    await put(call, c, c.before);
    done++;
  }
  fs.renameSync(path.join(dir, last), path.join(dir, `${last}.undone`));
  return { done, skipped, file: last };
}

// ── Терминал ────────────────────────────────────────────────────────────────
/** Только изменившиеся строки: «было» и «стало» */
export function diffLines(before, after) {
  const a = before.split(/\r?\n/).map((s) => s.trim());
  const b = after.split(/\r?\n/).map((s) => s.trim());
  return { was: a.filter((s) => s && !b.includes(s)), now: b.filter((s) => s && !a.includes(s)) };
}

/** Из длинной строки — только место, которое отличается от другой */
function around(s, other) {
  if (s.length <= 160) return s;
  let a = 0;
  while (other && a < s.length && s[a] === other[a]) a++;
  let b = 0;
  while (other && b < s.length - a && b < other.length - a && s.at(-1 - b) === other.at(-1 - b)) b++;
  const from = Math.max(0, a - 40);
  const to = Math.min(s.length, Math.max(s.length - b + 40, from + 60));
  return `${from ? '…' : ''}${s.slice(from, to)}${to < s.length ? '…' : ''}`;
}

/** Первая содержательная строка: «нет в наличии» стоит над названием модели */
const firstLine = (text) => String(text || '').split(/\r?\n/).map((x) => x.trim()).find((x) => x && !x.startsWith('❗')) || '';

export function describe(changes) {
  const groups = new Map();
  const ru = changes.filter((c) => c.kind === 'ru').map((c) => {
    const was = firstLine(c.before ?? c.english);
    if (c.unseen) return `● ${c.name} — /ru/${c.page}\n   русский текст записан, но сайт читает другой перевод и показывает английский. Запишу туда, откуда читает сайт.`;
    return `● ${c.name} — /ru/${c.page}\n   было:  ${was ? `по-английски «${around(was)}»` : 'пусто'}\n   стало: ${around(firstLine(c.after))} … (${c.after.length} знаков)`;
  });
  const on = changes.filter((c) => c.kind === 'enable').map((c) => `● Раздел «${c.name}»: ${c.define ? 'вернуть в Wix поле описания и включить для него перевод. Тексты в карточках есть, на сайте они не изменятся, но само поле из раздела удалено, и русский текст записать некуда.'
    : c.again ? 'заново сохранить настройку перевода. Она включена, но Wix не показывает, куда писать русский текст.'
      : 'включить в Wix перевод описаний. Сейчас он выключен, без него русский текст не записать.'}`);
  for (const c of changes) {
    if (c.kind === 'ru' || c.kind === 'enable') continue;
    const { was, now } = diffLines(c.before, c.after);
    const key = JSON.stringify([c.lang, was, now]);
    if (!groups.has(key)) groups.set(key, { lang: c.lang, was, now, names: [] });
    groups.get(key).names.push(c.name || 'перевод');
  }
  return [...on, ...(ru.length ? [ru.join('\n')] : []), ...[...groups.values()].map((g) => [
    `● ${[...new Set(g.names)].join(', ')} (${g.lang})`,
    ...(g.was.length ? [] : ['   было:  описания нет, сразу цены']),
    ...g.was.map((s, i) => `   было:  ${around(s, g.now[i])}`),
    ...(g.now.length ? g.now.map((s, i) => `   стало: ${around(s, g.was[i])}`) : ['   стало: строка убрана'])
  ].join('\n'))].join('\n\n');
}

/** «русских описаний 47, исправлений 5» */
const count = (changes) => {
  const ru = changes.filter((c) => c.kind === 'ru').length;
  const on = changes.filter((c) => c.kind === 'enable').length;
  const fixes = changes.length - ru - on;
  return [ru && `русских описаний: ${ru}`, on && `настройка разделов: ${on}`, (fixes || !(ru + on)) && `правок: ${fixes}`].filter(Boolean).join(', ');
};

export async function main(argv = process.argv.slice(2), { fetchImpl, log = console.log, texts, wait } = {}) {
  const key = process.env.WIX_TEXTS_KEY || process.env.WIX_API_KEY;
  if (!key) { log('Ключа Wix нет.'); return EXIT.noItems; }
  const call = wixApi({ key, ...(fetchImpl ? { fetchImpl } : {}), ...(wait ? { wait } : {}) });
  const dir = path.join(process.env.DATA_DIR || './data', 'wix-texts');
  const notes = (p) => { for (const n of p.notes) log(`⚠ ${n}`); };
  try {
    if (argv[0] === 'undo') {
      const r = await undo(call, { dir });
      if (r.none) { log('Копии прежних текстов нет — возвращать нечего.'); return EXIT.nothing; }
      log(`Вернул прежние тексты: ${r.done}.${r.skipped.length ? ` Не трогал, их потом поменяли в Wix: ${r.skipped.join(', ')}.` : ''}`);
      return EXIT.ok;
    }
    const p = await plan(call, { texts });
    if (argv[0] !== 'apply') {
      log(`Прочитал в Wix: моделей ${p.read.items}, переводов ${p.read.translations}.`);
      if (p.changes.length) log(`\n${describe(p.changes)}\n\nИтого ${count(p.changes)}.`);
      notes(p);
      if (!p.translations) { log('К русским переводам этот ключ не пускает.'); return EXIT.noTranslations; }
      if (!p.changes.length) { log(p.trouble || p.stuck.length ? 'Записать ничего не получится.' : 'Менять нечего: тексты на сайте уже правильные.'); return p.trouble || p.stuck.length ? EXIT.failed : EXIT.nothing; }
      return EXIT.ok;
    }
    if (!p.changes.length) { log('Менять нечего: тексты на сайте уже правильные.'); return EXIT.nothing; }
    let r = await apply(call, p.changes, { dir, ...(wait ? { wait } : {}) });
    if (r.failed.length) {
      log(`⛔ Записано ${r.done} из ${p.changes.length}.`);
      for (const { at, error } of r.failed) log(`   ${at.collection && at.kind !== 'item' && at.kind !== 'enable' ? `«${SECTION[at.collection]}», ` : ''}остановился на «${at.name || at.field}» (${at.lang}): ${error.message}.`);
      return r.failed[0].error instanceof NoAccess && !r.done ? EXIT.noItems : EXIT.failed;
    }
    let left = await plan(call, { texts });
    // Часть записей хранит два перевода, и сайт читает не тот, куда записали: теперь видно, какой верный, — пишем и туда
    const again = left.changes.filter((c) => c.unseen);
    if (again.length && again.length === left.changes.length) {
      const next = await apply(call, again, { dir, now: new Date(Date.now() + 1000), ...(wait ? { wait } : {}) });
      r = { ...next, unpublished: r.unpublished + next.unpublished };
      left = await plan(call, { texts });
    }
    // Новый текст Wix отдаёт не сразу: подождать, прежде чем говорить, что его не видно
    for (let turn = 0; turn < 3 && left.stuck.length; turn++) { await (wait || sleep)(5000); left = await plan(call, { texts }); }
    log(`✅ Записано: ${count(p.changes)}. Повторная проверка: осталось — ${left.changes.length}.`);
    const shown = await shownInRussian(call, p.changes);
    if (shown) log(shown.ok === shown.all ? `Русская версия сайта отдаёт новые описания: ${shown.ok} из ${shown.all}.` : `⚠ Русская версия сайта пока отдаёт ${shown.ok} описаний из ${shown.all}. Пришлите этот текст Claude.`);
    if (r.unpublished) log(`⚠ Переводов, которые Wix ждёт опубликовать вручную: ${r.unpublished}.`);
    notes(left);
    if (!p.translations) log('Русские переводы не исправлены: ключ к ним не пускает.');
    return left.changes.length || left.stuck.length ? EXIT.failed : EXIT.ok;
  } catch (err) {
    log(`${err instanceof NoAccess ? '' : '⛔ '}${err.message}.`);
    return err instanceof NoAccess ? EXIT.noItems : EXIT.failed;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
