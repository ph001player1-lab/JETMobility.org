/**
 * ============================================================================
 * Кузов техники для «Игры»: седан, хэтчбек, джип, кроссовер, минивэн, пикап;
 * скутер, мотоцикл, большой байк
 * ============================================================================
 * В карточке «Парка» кузов можно выбрать вручную (поле body). Пусто — берём по
 * модели: сначала по списку известных моделей (ниже), незнакомые модели один
 * раз спрашиваем у ИИ (если ключ есть) и запоминаем ответ. Ничего не знаем —
 * по типу техники (машина → седан, скутер → скутер, мотоцикл → мотоцикл).
 * ============================================================================
 */

import * as db from './db.js';
import { askStructured } from './ai/claude.js';
import { aiAllowed } from './itSettings.js';

export const CAR_BODIES = ['sedan', 'hatchback', 'suv', 'crossover', 'minivan', 'pickup'];
export const BIKE_BODIES = ['scooter', 'moto', 'bigbike'];
export const BODIES = [...CAR_BODIES, ...BIKE_BODIES];
// Анкета ответа ИИ (тип кузова по модели) — она же в «Проверить ИИ»
export const BODY_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['items'],
  properties: { items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'body'], properties: { id: { type: 'integer' }, body: { type: 'string', enum: BODIES } } } } }
};

/* Известные модели (Таиланд, прокат): часть названия → кузов. Порядок важен: точнее — выше */
const RULES = [
  // Машины
  [/hilux|ranger|triton|navara|d-?max|bt-?50|revo|vigo|l200|amarok|tundra|tacoma|colorado|ram\b/i, 'pickup'],
  [/fortuner|pajero|mu-?x|everest|land ?cruiser|prado|wrangler|jeep|defender|g-?class|patrol|4runner|terra\b|sport ?cross|rush\b/i, 'suv'],
  [/innova|xpander|veloz|avanza|alphard|vellfire|carnival|sienta|freed|ertiga|mobilio|hiace|commuter|staria|h-?1\b|odyssey|serena|voxy|noah|stargazer|mpv|minivan|van\b/i, 'minivan'],
  [/jolion|h6\b|cr-?v|hr-?v|wr-?v|br-?v|rav-?4|corolla cross|yaris cross|c-?hr|cx-?3|cx-?30|cx-?5|cx-?8|x-?trail|kicks|zs\b|hs\b|vs\b|tucson|creta|kona|seltos|sportage|sorento|outlander|eclipse cross|captur|tiguan|t-?cross|xc40|xc60|atto|seal u|forester|xv\b|crosstrek|crossover|suv/i, 'crossover'],
  [/jazz|fit\b|swift|march|mazda ?2 (sport|hatch)|yaris(?! ativ)|i10|i20|picanto|brio|celerio|polo|mg ?3|ora|dolphin|neta|hatch/i, 'hatchback'],
  [/city|civic|accord|vios|ativ|camry|corolla|altis|almera|sylphy|mazda ?3|mazda ?2|attrage|lancer|elantra|accent|cerato|3 series|5 series|c-?class|e-?class|a4\b|model 3|seal\b|sedan/i, 'sedan'],
  // Мотоциклы и скутеры
  [/gs\s?\d|africa twin|crf1100|tenere|tracer|z\s?(650|800|900|1000)|ninja\s?(650|1000|zx)|cb\s?(500|650|1000)|cbr\s?(500|650|1000)|mt-?(07|09|10)|r1\b|r6\b|r7\b|versys|v-?strom|harley|triumph|ducati|bmw r|rebel 1100|xadv|x-adv|t-?max|big ?bike|bigbike/i, 'bigbike'],
  [/click|pcx|adv\s?\d|scoopy|fino|filano|grand filano|nmax|n-?max|xmax|x-?max|aerox|lexi|forza|vespa|lambretta|zoomer|moove|qbix|giorno|burgman|address|spacy|lead|dio|vision|beat|mio|scooter/i, 'scooter'],
  [/cbr|cb\s?\d|crf|msx|grom|ninja|z\s?(125|250|300|400)|mt-?(03|15)|r15|r3\b|wave|dream|sonic|exciter|klx|ksr|duke|rc\s?\d|royal enfield|himalayan|classic|bullet|w175|xsr|monkey|super cub|ct125|rebel|scrambler|moto/i, 'moto']
];

const GAME_TYPE = { car: 'car', motorcycle: 'moto', moto: 'moto', scooter: 'scooter' };
const DEFAULT = { car: 'sedan', moto: 'moto', scooter: 'scooter' };
const fits = (body, gameType) => (gameType === 'car' ? CAR_BODIES.includes(body) : BIKE_BODIES.includes(body));

/** Кузов по списку известных моделей или null */
export function ruleBody(type, model) {
  const t = GAME_TYPE[type] || type;
  const name = String(model || '');
  for (const [re, body] of RULES) if (re.test(name) && fits(body, t)) return body;
  return null;
}

db.raw.exec(`
  CREATE TABLE IF NOT EXISTS model_bodies (
    model TEXT PRIMARY KEY,
    body  TEXT,
    at    TEXT NOT NULL
  );
`);
const q = {
  all: db.raw.prepare('SELECT model, body FROM model_bodies'),
  put: db.raw.prepare('INSERT INTO model_bodies (model, body, at) VALUES (?, ?, ?) ON CONFLICT(model) DO UPDATE SET body = excluded.body, at = excluded.at')
};
const keyOf = (type, model) => `${GAME_TYPE[type] || type}|${String(model || '').trim().toLowerCase()}`;
let learned = null;
const learnedMap = () => (learned ||= new Map(q.all.all().map((r) => [r.model, r.body])));

/** Кузов для «Игры»: выбран в карточке → по известным моделям → ответ ИИ → по типу */
export function bodyOf(type, model, saved) {
  const t = GAME_TYPE[type] || type;
  if (saved && fits(saved, t)) return saved;
  const byRule = ruleBody(t, model);
  if (byRule) return byRule;
  const ai = learnedMap().get(keyOf(t, model));
  if (ai && fits(ai, t)) return ai;
  return DEFAULT[t] || 'sedan';
}

/** Как определили (для подсказки в карточке «Парка»): { body, by: 'rule' | 'ai' | 'type' } */
export function guessBody(type, model) {
  const t = GAME_TYPE[type] || type;
  const byRule = ruleBody(t, model);
  if (byRule) return { body: byRule, by: 'rule' };
  const ai = learnedMap().get(keyOf(t, model));
  if (ai && fits(ai, t)) return { body: ai, by: 'ai' };
  return { body: DEFAULT[t] || 'sedan', by: 'type' };
}

/* -------------------------------------------------- Незнакомые модели → ИИ */

let asking = false;
let lastAsk = 0;
const ASK_EVERY_MS = 60 * 60 * 1000;   // не чаще раза в час
const MAX_MODELS = 40;

/**
 * Незнакомые модели (не по списку и ещё не спрашивали) — одним запросом к ИИ.
 * Без ключа или при лимите расходов — молча пропускаем (останется кузов по типу).
 * list: [{ type, model }]
 */
export async function learnBodies(list) {
  if (asking || Date.now() - lastAsk < ASK_EVERY_MS) return;
  const known = learnedMap();
  const todo = new Map();
  for (const x of list || []) {
    const t = GAME_TYPE[x.type] || x.type;
    const model = String(x.model || '').trim();
    if (!model || !DEFAULT[t] || ruleBody(t, model) || known.has(keyOf(t, model))) continue;
    todo.set(keyOf(t, model), { type: t, model });
  }
  if (!todo.size || !aiAllowed().ok) return;
  asking = true;
  lastAsk = Date.now();
  const items = [...todo.values()].slice(0, MAX_MODELS);
  try {
    const { result } = await askStructured({
      system: 'You classify rental vehicles in Thailand by body type for a game picture. Answer for every item, keep the given id.',
      content: [{ type: 'text', text: `Body types for cars: ${CAR_BODIES.join(', ')}. For motorbikes: scooter (step-through, incl. maxi-scooters), moto (ordinary motorcycle up to ~400 cc), bigbike (500 cc and more, adventure/touring/sport).\n\n${items.map((x, i) => `${i}. ${x.type === 'car' ? 'car' : 'motorbike'}: ${x.model}`).join('\n')}` }],
      schema: BODY_SCHEMA,
      purpose: 'vehicle_body',
      model: 'claude-haiku-5-5',
      effort: 'low'
    });
    const at = new Date().toISOString();
    for (const r of result.items || []) {
      const x = items[r.id];
      if (!x || !fits(r.body, x.type)) continue;
      q.put.run(keyOf(x.type, x.model), r.body, at);
      known.set(keyOf(x.type, x.model), r.body);
    }
    // Что ИИ не вернул — запоминаем «по типу», чтобы не спрашивать снова
    for (const x of items) if (!known.has(keyOf(x.type, x.model))) { q.put.run(keyOf(x.type, x.model), DEFAULT[x.type], at); known.set(keyOf(x.type, x.model), DEFAULT[x.type]); }
    console.log(`Vehicle bodies: AI classified ${items.length} model(s)`);
  } catch (err) {
    console.error('Vehicle bodies: AI failed:', err.code || err.message);
  } finally {
    asking = false;
  }
}
