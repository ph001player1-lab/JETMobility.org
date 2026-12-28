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
 * Второе дело той же команды — русские и китайские описания из wixRu.json (#673) и wixZh.json (#677) для страниц, где
 * на этом языке было пусто или стоял английский текст. Чужой перевод не заменяем. У одной записи в Wix бывает два
 * русских перевода — прежний и нынешний, сайт читает один. Какой — узнаём по страницам, где русский текст уже виден
 * (liveAddress), и пишем туда же. Перевод записан верно, а страница английская — чиним показ (heal): пробуем на одной
 * записи и, только если помогло, повторяем на остальных. Ключ: WIX_TEXTS_KEY (вводят на один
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
const LANGS_OF = { ru: 'русских', zh: 'китайских' };
const PAGE = 100;
const SECTION = { Cars: 'Машины', Items: 'Мотоциклы', Scooters: 'Скутеры' };
/** Описания по языкам: { ru: { 'scooters/v200': текст }, zh: … } — адрес страницы без языка */
const TEXTS = Object.fromEntries([['ru', './wixRu.json'], ['zh', './wixZh.json']].map(([l, f]) => [l, JSON.parse(fs.readFileSync(new URL(f, import.meta.url), 'utf8'))]));

/** Коды выхода: по ним deploy/wix-texts.sh решает, что делать дальше */
export const EXIT = { ok: 0, failed: 1, noItems: 3, noTranslations: 4, nothing: 10 };

// ── Что исправляем ──────────────────────────────────────────────────────────
// from — ошибка слово в слово (пробелы любые), to — что вместо неё; line: true — убрать строку целиком.
// when — фраза того же описания, по которой узнаём модель, если ошибка встречается и у других.
// title — название модели в коллекции, field — поле карточки, если правило только для него. Верные числа — site/stories/*.json, у каждой модели есть источники.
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
  { from: '200 h.p.', to: '190 h.p.', title: /jolion/i, field: 'engineCapacity' },
  // Объём на карточке жёлтого Meteor — как у красного: мотор один
  { from: 'Varies', to: '350 cm³', title: /^meteor[\s-]*350/i, field: 'engineCapacity' },
  // На карточке одно, в описании другое — ставим число из описания (#690)
  { from: '168 h.p.', to: '213 h.p.', title: /^ranger[\s-]*4wd/i, field: 'engineCapacity' },
  { from: '160 h.p.', to: '132 h.p.', title: /^roadster/i, field: 'engineCapacity' },
  { from: '590 cm³', to: '649 cm³', title: /^vulcan[\s-]*orange/i, field: 'engineCapacity' },
  { from: '900 cm³', to: '805 cm³', title: /^boulevard/i, field: 'engineCapacity' },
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

/** Исправить один текст. name — название модели, field — поле карточки (для правил, которым одной фразы мало) */
export function fixText(text, name = '', field = '') {
  let out = String(text ?? '');
  for (const r of RULES) {
    if (r.field && r.field !== field) continue;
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
 * texts — описания по языкам и адресам страниц; notes — что с ними не сложилось, людям
 */
export async function plan(call, { texts = TEXTS } = {}) {
  const items = await readItems(call);
  const changes = [];
  for (const it of items) {
    const name = nameOf(it.data);
    for (const [field, before] of Object.entries(it.data)) {
      if (!isText(field, before)) continue;
      const after = fixText(before, name, field);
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
      const after = fixText(before, name, field);
      if (after !== before) changes.push({ kind: 'translation', id: c.id, name, lang: LANG[c.locale] || c.locale, field, before, after });
    }
  }
  const full = translations ? await planTexts(call, { items, list, texts }) : { changes: [], notes: [], trouble: false, stuck: [] };
  // Описание заменяем целиком — правка фразы в прежнем тексте легла бы поверх нового
  const whole = new Set(full.changes.filter((c) => c.id).map((c) => `${c.id} ${c.key}`));
  return { ...full, changes: [...full.changes, ...changes.filter((c) => c.kind !== 'translation' || !whole.has(`${c.id} ${c.field}`))], translations, read: { items: items.length, translations: list.length } };
}

// ── Описания на русском (#673) и китайском (#677) ───────────────────────────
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
/** Текст уже на языке страницы. В китайском иероглифов мало, а марки и модели — латиницей, поэтому сравнивать их нельзя */
const isIn = (locale, s) => (locale === 'zh' ? (String(s || '').match(/\p{Script=Han}/gu) || []).length > 20 : isRussian(s));
const languageOf = (s) => (isRussian(s) ? 'русский' : isIn('zh', s) ? 'китайский' : s ? 'английский' : 'пусто');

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

/** Записи так, как их читает страница на этом языке: номер записи → поля. null — Wix не дал прочитать */
async function readLive(call, locale) {
  try { return new Map((await readItems(call, { language: locale })).map((it) => [it.id, it.data])); } catch { return null; }
}

/**
 * Откуда сайт берёт перевод раздела: { schemaId, entity }. У записи может быть и второй русский перевод под другой
 * схемой: запись в него проходит, а страница остаётся английской. Верный адрес — у тех переводов, текст которых сайт уже
 * отдаёт. null — таких нет. 18 мотоциклов 28.12 — другой случай: перевод у них один и по верному адресу (см. heal)
 */
function liveAddress({ byItem, live, items, collection, field, key }) {
  if (!live) return null;
  const mine = new Map(items.filter((it) => it.collection === collection).map((it) => [it.id, it.data]));
  const votes = new Map();
  for (const [id, data] of mine) {
    const seen = live.get(id)?.[field];
    const all = (byItem.get(id) || []).filter((c) => c.fields?.[key]?.textValue && same(c.fields[key].textValue, seen));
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
const aboutContents = (id, all, key, seen) => `переводов ${all.length}: ${all.map((c) => `схема ${c.schemaId}, запись ${c.entityId.replace(id, '{id}')}, ${c.publishStatus || 'статус не указан'}, поля [${Object.entries(c.fields || {}).slice(0, 8).map(([k, v]) => `${k}${v?.published ? '' : ' (не опубликовано)'}`).join(', ')}], ${key}: ${String(c.fields?.[key]?.textValue || '').length} знаков`).join('; ') || 'нет'}; сайт отдаёт ${languageOf(seen)}`;

/** Описания на всех языках. Настройка раздела общая: включать перевод одного поля дважды незачем */
async function planTexts(call, { items, list, texts }) {
  const out = { changes: [], notes: [], trouble: false, stuck: [] };
  const known = new Map(); // адрес перевода один для всех языков: где русский виден, туда пишем и китайский
  for (const locale of LOCALES) {
    const one = await planLanguage(call, { items, list, wanted: Object.entries(texts[locale] || {}), locale, known });
    const on = (c) => c.kind === 'enable' && out.changes.some((x) => x.kind === 'enable' && x.collection === c.collection && x.field === c.field);
    out.changes.push(...one.changes.filter((c) => !on(c)));
    out.notes.push(...one.notes.filter((n) => !out.notes.includes(n)));
    out.stuck.push(...one.stuck);
    out.trouble ||= one.trouble;
  }
  return out;
}

async function planLanguage(call, { items, list, wanted, locale, known }) {
  const changes = [];
  const notes = [];
  let trouble = false;
  if (!wanted.length) return { changes, notes, trouble, stuck: [] };
  const byPage = new Map();
  for (const it of items) for (const k of keysOf(it)) byPage.set(k, [...(byPage.get(k) || []), it]);
  const byItem = new Map();
  for (const c of list) if (c.locale === locale && c.item) byItem.set(c.item, [...(byItem.get(c.item) || []), c]);
  const live = await readLive(call, locale);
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
  for (const [part, { collection, field, list: pages }] of [...parts].sort()) {
    const info = await sectionInfo(call, collection);
    const target = await targetOf(call, { collection, field, info, items, list });
    const key = target.key || field;
    const at = liveAddress({ byItem, live, items, collection, field, key }) || known.get(part);
    if (at) known.set(part, at);
    const mine = [];
    const silent = [];
    for (const { it, page, text } of pages) {
      const all = byItem.get(it.id) || [];
      const seen = live?.get(it.id)?.[field];
      if (live && same(seen, text)) continue;
      // Текст хозяина на этом языке виден на сайте — его не трогаем, в каком бы переводе он ни лежал
      const content = at ? all.find((c) => c.schemaId === at.schemaId && c.entityId === at.entity.replace('{id}', it.id)) : all.find((c) => c.fields?.[key]?.textValue) || all[0];
      const was = content?.fields?.[key]?.textValue ?? null;
      if (isIn(locale, seen) && !same(seen, it.data[field])) { foreign.push(nameOf(it.data)); continue; }
      if (same(was, text)) { if (live) silent.push({ locale, name: nameOf(it.data), page, itemId: it.id, entityId: content.entityId, schemaId: content.schemaId, key, field, text, about: aboutContents(it.id, all, key, seen) }); continue; }
      if (isIn(locale, was)) { foreign.push(nameOf(it.data)); continue; }
      mine.push({ kind: 'text', locale, collection, id: content?.id || null, schemaId: content?.schemaId || at?.schemaId || target.id, itemId: it.id, entityId: content?.entityId || (at?.entity || target.entity).replace('{id}', it.id), name: nameOf(it.data), page, lang: LANG[locale], field, key, before: was, english: String(it.data[field] || ''), after: text,
        ...(all.some((c) => c !== content && same(c.fields?.[key]?.textValue, text)) ? { unseen: true } : {}) });
    }
    if (silent.length) {
      // Рядом — страница того же раздела, где всё видно: разница и есть причина
      const seen = pages.filter(({ it, text }) => same(live.get(it.id)?.[field], text)).map(({ it }) => ({ itemId: it.id, name: nameOf(it.data), entityId: byItem.get(it.id)?.[0]?.entityId || it.id }));
      const good = seen[0];
      const s = { locale, collection, list: silent, good: good ? { name: good.name, about: aboutContents(good.itemId, byItem.get(good.itemId) || [], key, live.get(good.itemId)?.[field]) } : null };
      s.wix = await publishedAbout(call, s, seen);
      stuck.push(s);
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
  if (foreign.length) notes.push(`${locale === 'zh' ? 'Китайский' : 'Русский'} текст уже есть, не трогаю: ${foreign.join(', ')}.`);
  return { changes, notes, trouble, stuck };
}

/** Перевод записи на язык правки; их бывает два под разными схемами — нужен тот, куда пишем */
const contentOf = async (call, change) => {
  const { entityId, locale } = change;
  const all = ((await call('POST', '/translation-content/v1/contents/query', { query: { filter: { entityId, locale }, cursorPaging: { limit: PAGE } } })).contents || []).filter((c) => c.entityId === entityId && c.locale === locale);
  return change.schemaId ? all.find((c) => c.schemaId === change.schemaId) : all[0];
};

/**
 * Включить перевод описаний раздела и дождаться схемы: Wix создаёт её не сразу.
 * define — поля в разделе нет, хотя тексты в карточках есть: сначала возвращаем поле, иначе Wix отвечает WDE0147
 */
async function enable(call, change, changes, wait) {
  const { collection, field } = change;
  const mine = changes.filter((c) => c.kind === 'text' && c.collection === collection && c.field === field);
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

/** Записать описание на языке правки (value: null — убрать то, что добавили) */
async function writeText(call, change, value) {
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
  else await call('POST', '/translation-content/v1/contents', { content: { schemaId: change.schemaId, entityId: change.entityId, locale: change.locale, fields } });
  const saved = await contentOf(call, change);
  if (!same(saved?.fields?.[key]?.textValue, value)) throw new Error('Wix не подтвердил новый перевод');
  const lost = others.filter((k) => !saved.fields[k]);
  if (lost.length) throw new Error(`после записи пропали поля перевода: ${lost.join(', ')}`);
  if (saved.publishStatus && saved.publishStatus !== 'PUBLISHED') change.unpublished = true;
}

// ── Перевод записан, а страница английская ──────────────────────────────────
/**
 * Посетителям Wix отдаёт переводы из отдельного списка опубликованных и заполняет его сам. Одна строка: сколько в нём
 * записей, которых не видно, сколько видимых и что лежит у первой из них. По ней ясно, где перевод потерялся
 */
async function publishedAbout(call, { locale, list, good }, seen) {
  const first = list[0];
  const say = async (what, fn) => { try { return await fn(); } catch (err) { return `${what}: не прочитать (${err.message.slice(0, 160)})`; } };
  const published = await say('Опубликованные переводы', async () => {
    const k = (await call('GET', `/translation-schema/v1/schemas/${encodeURIComponent(first.schemaId)}`)).schema?.key;
    if (!k?.appId) return 'Опубликованные переводы: Wix не назвал схему';
    const ids = [...list, ...seen].map((x) => x.entityId);
    const got = (await call('POST', '/translation-published-content/v3/published-contents/query', { query: { filter: { 'schemaKey.appId': k.appId, 'schemaKey.entityType': k.entityType, 'schemaKey.scope': k.scope || 'SITE', entityId: { $in: ids.slice(0, 100) } }, cursorPaging: { limit: PAGE } } })).publishedContent || [];
    const has = (x) => got.some((c) => c.entityId === x.entityId && c.locale === locale);
    const tell = (x) => got.filter((c) => c.entityId === x.entityId).map((c) => `${c.locale}: ${(c.fields || []).slice(0, 6).map((f) => `${f.schemaFieldKey} ${String(f.textValue || '').length} знаков${isIn(locale, f.textValue) ? `, ${LANG[locale]}` : ''}`).join('; ') || 'без полей'}`).join(' | ') || 'нет';
    return `Опубликованные переводы Wix (${k.entityType}): из скрытых есть ${list.filter(has).length} из ${list.length}, из видимых ${seen.filter(has).length} из ${seen.length}. ${first.name} — ${tell(first)}${good && seen[0] ? `; ${good.name} — ${tell(seen[0])}` : ''}`;
  });
  const langs = await say('Записи на других языках', async () => {
    const got = (await call('POST', '/translation-content/v1/contents/query', { query: { filter: { entityId: { $in: [first, seen[0]].filter(Boolean).map((x) => x.entityId) } }, cursorPaging: { limit: PAGE } } })).contents || [];
    const tell = (x) => got.filter((c) => c.entityId === x.entityId).map((c) => `${c.locale}${c.schemaId === first.schemaId ? '' : ` (схема ${c.schemaId})`}`).sort().join(', ') || 'нет';
    return `Языки: ${first.name} — ${tell(first)}${seen[0] ? `; ${seen[0].name} — ${tell(seen[0])}` : ''}`;
  });
  return `${published}. ${langs}.`;
}

/** Способы вернуть перевод на страницу — от самого лёгкого. Ни один не меняет текст: ни перевод, ни английский */
const CURES = [
  { name: 'опубликовать перевод заново', does: 'Заново опубликовал перевод', async run(call, x) {
    for (const published of [false, true]) {
      const now = await contentOf(call, x);
      await call('PATCH', `/translation-content/v1/contents/${encodeURIComponent(now.id)}`, { content: { id: now.id, schemaId: now.schemaId, fields: { ...now.fields, [x.key]: { ...now.fields[x.key], textValue: x.text, updatedBy: 'USER', published } } } });
    }
  } },
  { name: 'удалить его и записать снова', does: 'Записал перевод заново', async run(call, x, wait) {
    const now = await contentOf(call, x);
    const fields = { ...now.fields, [x.key]: { ...now.fields[x.key], textValue: x.text, updatedBy: 'USER', published: true } };
    await call('DELETE', `/translation-content/v1/contents/${encodeURIComponent(now.id)}`);
    for (let turn = 1; ; turn++) {
      try { await call('POST', '/translation-content/v1/contents', { content: { schemaId: now.schemaId, entityId: now.entityId, locale: x.locale, ...(now.parentEntityId ? { parentEntityId: now.parentEntityId } : {}), fields } }); return; }
      catch (err) {
        if (await contentOf(call, x)) return;
        if (turn > 3) throw new Error(`перевод «${x.name}» удалён, а записать его снова Wix не дал: ${err.message}. Запустите команду ещё раз, она запишет текст`);
        await wait(5000);
      }
    }
  } },
  { name: 'пересохранить карточку модели без изменений', does: 'Пересохранил карточку', async run(call, x) {
    const item = (await readItems(call)).find((it) => it.id === x.itemId);
    await write(call, { kind: 'item', collection: item.collection, id: item.id, field: x.field }, item.data[x.field]);
  } }
];

/**
 * Починить показ. 28.12 у 18 мотоциклов из 28 перевод записан и опубликован так же, как у остальных, а страница английская;
 * причину Wix не сообщает. Поэтому проверяем делом: каждый способ — сначала на одной записи; помог — на остальных, нет — следующий.
 * Возвращает строки для человека и то, что так и не показалось
 */
export async function heal(call, stuck, { dir, now = new Date(), wait = sleep } = {}) {
  // Копия отдельно от копий текстов: «--back» возвращает тексты, а здесь они не меняются
  const at = path.join(dir, 'heal');
  fs.mkdirSync(at, { recursive: true });
  const all = (await readTranslations(call)).filter((c) => stuck.some((s) => s.list.some((x) => x.entityId === c.entityId)));
  fs.writeFileSync(path.join(at, `${now.toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`), JSON.stringify(all, null, 1), { mode: 0o600 });
  const lines = [];
  const left = [];
  for (const s of stuck) {
    let rest = s.list;
    const hidden = async (list, turns) => {
      for (let turn = 1; ; turn++) {
        const live = await readLive(call, s.locale);
        const still = list.filter((x) => !same(live?.get(x.itemId)?.[x.field], x.text));
        if (!still.length || turn >= turns) return still;
        await wait(5000);
      }
    };
    for (const cure of CURES) {
      if (!rest.length) break;
      const [first, ...others] = rest;
      try {
        await cure.run(call, first, wait);
        if ((await hidden([first], 5)).length) { lines.push(`${cure.does}: ${first.name} — не помогло.`); continue; }
        for (const x of others) await cure.run(call, x, wait);
        const still = await hidden(rest, 5);
        lines.push(`${cure.does}: помогло, ${LANG[s.locale]} теперь виден у ${rest.length - still.length} из ${rest.length}.`);
        rest = still;
      } catch (err) {
        if (err instanceof NoAccess) throw err;
        lines.push(`${cure.does}: остановился — ${err.message}.`);
        if (!(await contentOf(call, first).catch(() => true))) break; // перевод не на месте: дальше не экспериментируем
      }
    }
    left.push(...rest);
  }
  return { lines, left };
}

/** Чем не показанная страница отличается от показанной — это читает Claude */
const details = (s) => [`${s.list[0].name} — ${s.list[0].about}.`, s.good && `${s.good.name}, где ${LANG[s.locale]} виден, — ${s.good.about}.`, s.wix].filter(Boolean).map((l) => `\n   ${l}`).join('');

const describeStuck = (stuck) => stuck.map((s) => `● «${SECTION[s.collection]}»: ${LANG[s.locale]} текст записан, но сайт его не показывает (${s.list.length}): ${s.list.map((x) => x.name).join(', ')}.\n`
  + `   Тексты и цены не меняю. На одной модели (${s.list[0].name}) попробую по очереди: ${CURES.map((c) => c.name).join('; ')}.\n   Что поможет, сделаю для остальных.\n   Что видно в Wix:${details(s).replace(/\n {3}/g, '\n   · ')}`).join('\n\n');

/** Сколько описаний отдаёт сам сайт: читаем записи так же, как страница на этом языке. Языки, которые Wix не дал прочитать, пропускаем */
async function shownOnSite(call, changes) {
  const out = [];
  for (const locale of LOCALES) {
    const mine = [...new Map(changes.filter((c) => c.kind === 'text' && c.locale === locale).map((c) => [c.itemId, c])).values()];
    const live = mine.length ? await readLive(call, locale) : null;
    if (live) out.push({ locale, ok: mine.filter((c) => same(live.get(c.itemId)?.[c.field], c.after)).length, all: mine.length });
  }
  return out;
}

const same = (a, b) => String(a ?? '').replace(/\r\n/g, '\n').trim() === String(b ?? '').replace(/\r\n/g, '\n').trim();

const put = (call, c, value) => (c.kind === 'text' ? writeText(call, c, value) : write(call, c, value));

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
 * Сохранить прежние тексты и записать новые по одному. Ошибка в описаниях останавливает только свой раздел:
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
    const own = c.kind === 'text' || c.kind === 'enable';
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
  // Копии до 28.12 — только русские, вид правки там назывался ru
  const saved = JSON.parse(fs.readFileSync(path.join(dir, last), 'utf8')).map((c) => (c.kind === 'ru' ? { ...c, kind: 'text', locale: 'ru' } : c));
  const items = new Map((await readItems(call)).map((it) => [it.id, it.data]));
  const list = saved.some((c) => c.kind !== 'item') ? await readTranslations(call) : [];
  const contents = new Map(list.map((c) => [c.id, c.fields || {}]));
  const at = (c) => `${c.locale} ${c.schemaId} ${c.entityId}`;
  const texts = new Map(list.map((c) => [at(c), c.fields || {}]));
  let done = 0;
  const skipped = [];
  for (const c of saved) {
    if (c.kind === 'enable') continue; // включённый перевод раздела на сайте не виден, оставляем
    const current = c.kind === 'item' ? items.get(c.id)?.[c.field] : (c.kind === 'text' ? texts.get(at(c)) : contents.get(c.id))?.[c.key || c.field]?.textValue;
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
  const text = (locale) => changes.filter((c) => c.kind === 'text' && c.locale === locale);
  const ru = text('ru').map((c) => {
    const was = firstLine(c.before ?? c.english);
    if (c.unseen) return `● ${c.name} — /ru/${c.page}\n   русский текст записан, но сайт читает другой перевод и показывает английский. Запишу туда, откуда читает сайт.`;
    return `● ${c.name} — /ru/${c.page}\n   было:  ${was ? `по-английски «${around(was)}»` : 'пусто'}\n   стало: ${around(firstLine(c.after))} … (${c.after.length} знаков)`;
  });
  // Китайский список человеку читать незачем: перечень страниц и один текст целиком, чтобы увидеть, как он устроен
  const zh = text('zh');
  const chinese = zh.length ? [`● Китайские описания: ${zh.length}. Сейчас на китайских страницах стоит английский текст${zh.some((c) => c.unseen) ? ' (часть уже записана, но сайт читает другой перевод)' : ''}.\n   Модели: ${zh.map((c) => c.name).join(', ')}.\n`
    + `   Для примера ${zh[0].name} — /zh/${zh[0].page}:\n${zh[0].after.split('\n').map((l) => `      ${l}`).join('\n')}`] : [];
  const on = changes.filter((c) => c.kind === 'enable').map((c) => `● Раздел «${c.name}»: ${c.define ? 'вернуть в Wix поле описания и включить для него перевод. Тексты в карточках есть, на сайте они не изменятся, но само поле из раздела удалено, и перевод записать некуда.'
    : c.again ? 'заново сохранить настройку перевода. Она включена, но Wix не показывает, куда писать перевод.'
      : 'включить в Wix перевод описаний. Сейчас он выключен, без него переводы не записать.'}`);
  for (const c of changes) {
    if (c.kind === 'text' || c.kind === 'enable') continue;
    const { was, now } = diffLines(c.before, c.after);
    const key = JSON.stringify([c.lang, was, now]);
    if (!groups.has(key)) groups.set(key, { lang: c.lang, was, now, names: [] });
    groups.get(key).names.push(c.name || 'перевод');
  }
  return [...on, ...(ru.length ? [ru.join('\n')] : []), ...chinese, ...[...groups.values()].map((g) => [
    `● ${[...new Set(g.names)].join(', ')} (${g.lang})`,
    ...(g.was.length ? [] : ['   было:  описания нет, сразу цены']),
    ...g.was.map((s, i) => `   было:  ${around(s, g.now[i])}`),
    ...(g.now.length ? g.now.map((s, i) => `   стало: ${around(s, g.was[i])}`) : ['   стало: строка убрана'])
  ].join('\n'))].join('\n\n');
}

/** «русских описаний: 47, китайских описаний: 66, правок: 5» */
const count = (changes) => {
  const texts = LOCALES.map((l) => [l, changes.filter((c) => c.kind === 'text' && c.locale === l).length]);
  const on = changes.filter((c) => c.kind === 'enable').length;
  const fixes = changes.length - on - texts.reduce((n, [, k]) => n + k, 0);
  return [...texts.map(([l, n]) => n && `${LANGS_OF[l]} описаний: ${n}`), on && `настройка разделов: ${on}`, (fixes || changes.length === 0) && `правок: ${fixes}`].filter(Boolean).join(', ');
};
/** «русских и китайских» — языки, о которых речь */
const languages = (list) => LOCALES.filter((l) => list.some((x) => x.locale === l)).map((l) => LANGS_OF[l]).join(' и ');

export async function main(argv = process.argv.slice(2), { fetchImpl, log = console.log, texts, wait } = {}) {
  const key = process.env.WIX_TEXTS_KEY || process.env.WIX_API_KEY;
  if (!key) { log('Ключа Wix нет.'); return EXIT.noItems; }
  const call = wixApi({ key, ...(fetchImpl ? { fetchImpl } : {}), ...(wait ? { wait } : {}) });
  const dir = path.join(process.env.DATA_DIR || './data', 'wix-texts');
  const notes = (p, hidden = p.stuck) => {
    for (const n of p.notes) log(`⚠ ${n}`);
    for (const s of hidden) log(`⚠ «${SECTION[s.collection]}»: ${LANG[s.locale]} текст записан, но сайт его пока не показывает (${s.list.length}): ${s.list.map((x) => x.name).join(', ')}.${details(s)}`);
  };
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
      if (p.stuck.length) log(`\n${describeStuck(p.stuck)}`);
      notes(p, []);
      if (!p.translations) { log('К переводам этот ключ не пускает.'); return EXIT.noTranslations; }
      if (!p.changes.length && !p.stuck.length) { log(p.trouble ? 'Записать ничего не получится.' : 'Менять нечего: тексты на сайте уже правильные.'); return p.trouble ? EXIT.failed : EXIT.nothing; }
      return EXIT.ok;
    }
    const repair = async (stuck) => {
      log(`Чиню показ ${languages(stuck)} описаний, это займёт до пары минут…`);
      const h = await heal(call, stuck, { dir, ...(wait ? { wait } : {}) });
      for (const l of h.lines) log(`   ${l}`);
      return plan(call, { texts });
    };
    if (!p.changes.length) {
      if (!p.stuck.length) { log('Менять нечего: тексты на сайте уже правильные.'); return EXIT.nothing; }
      const after = await repair(p.stuck);
      log(after.stuck.length || after.changes.length ? '⚠ Перевод виден не везде.' : '✅ Описания видны на всех страницах.');
      notes(after);
      return after.stuck.length || after.changes.length ? EXIT.failed : EXIT.ok;
    }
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
    if (left.stuck.length) left = await repair(left.stuck);
    log(`✅ Записано: ${count(p.changes)}. Повторная проверка: осталось — ${left.changes.length}.`);
    for (const { locale, ok, all } of await shownOnSite(call, p.changes)) {
      const site = `${locale === 'zh' ? 'Китайская' : 'Русская'} версия сайта`;
      log(ok === all ? `${site} отдаёт новые описания: ${ok} из ${all}.` : `⚠ ${site} пока отдаёт ${ok} описаний из ${all}. Пришлите этот текст Claude.`);
    }
    if (r.unpublished) log(`⚠ Переводов, которые Wix ждёт опубликовать вручную: ${r.unpublished}.`);
    notes(left);
    if (!p.translations) log('Переводы не исправлены: ключ к ним не пускает.');
    return left.changes.length || left.stuck.length ? EXIT.failed : EXIT.ok;
  } catch (err) {
    log(`${err instanceof NoAccess ? '' : '⛔ '}${err.message}.`);
    return err instanceof NoAccess ? EXIT.noItems : EXIT.failed;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
