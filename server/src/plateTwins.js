/**
 * Две машины с одинаковыми цифрами на номере (решение владельца 29.12): у «1กย 1455» и «2กง 1455» отличаются только
 * буквы, а в группе обе пишут «#1455». Вторая машина заведена в «Парк» с полным номером («2กง 1455», ключ 21455),
 * и чужой отчёт раньше попадал к первой.
 *
 * Какую назвали, решает код, до ИИ: буквы номера в тексте, потом модель рядом с номером («Filano #1455», с опечатками
 * и по-русски — vehicleNames.js), потом модель строкой выше, потом единственная из двух, названная во всём сообщении.
 * Нет ничего — номер не трогаем, а о свежем отчёте Аналитик коротко спрашивает автора (analystPlates.js).
 *
 * Пары портал находит сам: новая машина с такими же цифрами и другими буквами работает сразу.
 */
import * as db from './db.js';
import { fleetNames, modelsNamed, vehicleModel } from './vehicleNames.js';

const digits = (v) => String(v || '').replace(/\D/g, '');
const LETTERS = '[\\u0E01-\\u0E2E]{1,3}';
const THAI = new RegExp(`(\\d?)\\s*(${LETTERS})\\s*-?\\s*(\\d{1,4})(?!\\d)`);

/** «2กง 1455» → { letters: '2กง', tail: '1455' }; номер без букв → { letters: '', tail: все цифры } */
export function plateParts(plate) {
  const m = THAI.exec(String(plate || ''));
  return m ? { letters: `${m[1]}${m[2]}`, tail: m[3] } : { letters: '', tail: digits(plate) };
}

let stmt = null;
/** Map('1455' → [{ key, letters, name, v }]) — только цифры, которые есть у двух машин и больше */
export function plateTwins() {
  const map = new Map();
  try {
    stmt ||= db.raw.prepare('SELECT id, plate, brand, model, client_model AS clientModel, color FROM fleet_vehicles');
    const rows = stmt.all();
    if (!rows.some((r) => /[\u0E01-\u0E2E]/.test(r.plate))) return map;
    for (const v of rows) {
      const { letters, tail } = plateParts(v.plate);
      if (tail.length >= 2) map.set(tail, [...(map.get(tail) || []), { key: digits(v.plate), letters, name: vehicleModel(v), v }]);
    }
  } catch { return map; }
  for (const [tail, list] of map) if (list.length < 2) map.delete(tail);
  return map;
}

/** Которая из машин названа в тексте; обе или ни одной — null */
function named(list, text) {
  if (!String(text || '').trim()) return null;
  const { models } = modelsNamed(text, fleetNames(list.map((x) => x.v)));
  const hit = list.filter((x) => models.includes(x.name));
  return hit.length === 1 ? hit[0] : null;
}

// Число после этих слов — пробег, сумма или телефон, а не номер машины
const VALUE_LINE = /^\W*(?:mil|odo|km|fuel|rent\s*:|total|deposit|delivery|received|left|contact|price|пробег|сумма|аренда|залог|итог)/i;
const AFTER = '(?![\\d:/]|[.,]\\d|\\s*(?:thb|baht|usdt?|rub|eur|days?|km|дн|бат|км|฿|\\$|€|₽|%))';

/** { text — номера ключами машин, unsure — машины, между которыми выбрать не по чему } */
function resolve(text, context, twins) {
  let out = String(text || '');
  let unsure = null;
  for (const [tail, list] of twins) {
    if (!out.includes(tail)) continue;
    const re = new RegExp(`(?<![\\d.,:/])([#№(]\\s*)?(?:(\\d?)\\s?(${LETTERS})\\s?-?\\s?)?${tail}${AFTER}`, 'gi');
    const all = named(list, `${out}\n${context}`.replaceAll(tail, ' '));
    let above = null;
    out = out.split('\n').map((line) => {
      const hits = [...line.matchAll(re)];
      let res = '';
      let at = 0;
      hits.forEach((m, i) => {
        const before = line.slice(at, m.index);
        const after = line.slice(m.index + m[0].length, hits[i + 1]?.index ?? line.length);
        const near = named(list, before) || named(list, after);
        let hit = null;
        if (m[3]) hit = list.find((x) => x.letters === `${m[2] || ''}${m[3]}`) || list.find((x) => x.letters.replace(/\d/g, '') === m[3]);
        // Число без «#» — номер, только если рядом названа сама машина и это не пробег и не сумма
        else if (m[1] || (near && !VALUE_LINE.test(line))) {
          hit = near || above || all;
          if (!hit) unsure = list;
        }
        res += before + (hit ? `${m[1] || ''}${hit.key}` : m[0]);
        at = m.index + m[0].length;
      });
      above = named(list, line.replaceAll(tail, ' ')) || above;
      return res + line.slice(at);
    }).join('\n');
  }
  return { text: out, unsure };
}

/** Текст, где номер каждой из таких машин записан её ключом: «Filano #1455» → «Filano #21455». context — остальная переписка */
export const twinText = (text, context = '', twins = plateTwins()) => resolve(text, context, twins).text;

/** Номер в отчёте один на две машины, а которая — не сказано: [{ key, name, v }] или null */
export const twinDoubt = (text, context = '') => resolve(text, context, plateTwins()).unsure;

/** Которая из машин: plate — номер, как прочитан ИИ или на фото, said — модель рядом, text — всё сообщение. Не ясно — null */
export function twinPick(plate, said = '', text = '') {
  const twins = plateTwins();
  const list = twins.size && plate ? twins.get(plateParts(plate).tail) : null;
  if (!list) return null;
  const r = resolve(`${said || ''} #${String(plate).replace(/^#\s*/, '')}`, text, twins);
  const key = /#(\d+)\s*$/.exec(r.text)?.[1];
  return !r.unsure && list.some((x) => x.key === key) ? key : null;
}
export const twinKey = (plate, said, text) => twinPick(plate, said, text) || plate;

/** Как номер пишут люди: 21455 → '1455'; у машины такого двойника нет — null */
export function twinTail(key) {
  for (const [tail, list] of plateTwins()) if (tail !== String(key) && list.some((x) => x.key === String(key))) return tail;
  return null;
}

/** Разбор текста с такими машинами: в номерах — ключи, в текстах отчёта — как написал автор */
export function withTwins(parse) {
  return (text, ...rest) => {
    const twins = plateTwins();
    if (!twins.size) return parse(text, ...rest);
    const next = twinText(text, typeof rest[0] === 'string' ? rest[0] : '', twins);
    const more = typeof rest[0] === 'string' ? [twinText(rest[0], text, twins), ...rest.slice(1)] : rest;
    const parsed = parse(next, ...more);
    if (next === text || !parsed) return parsed;
    let json = JSON.stringify(parsed);
    for (const [tail, list] of twins) for (const x of list) if (x.key !== tail) json = json.replace(new RegExp(`([#№(]\\s?)${x.key}(?!\\d)`, 'g'), `$1${tail}`);
    return JSON.parse(json);
  };
}
