/**
 * Характеристика модели против проверенных данных (#670)
 *
 * Описание из каталога бот называет клиенту дословно: «MG3 — гибрид», «Suzuki — 900 см³». Проверенные
 * числа лежат в рассказах моделей (stories/*.json, поле facts, источники — sources). Перед сохранением описания
 * сервер сравнивает мощность, объём и «гибрид» на всех языках и переспрашивает, если они расходятся.
 */

import { STORIES } from './stories.js';
import { slugify } from './urls.js';

// «100 л. с.», «100 л.c.» (латинская c), «100hp», «100 h.p.», «100 แรงม้า», «100 (公制)马力»
const POWER = /(\d{2,3})(?:[.,]\d+)?\s*(?:h\s*\.?\s*p\b|ps\b|л\s*\.?\s*[сc](?![а-яёa-z])|лошад|แรงม้า|(?:公制)?马力|匹)/gi;
const VOLUME = /(\d{1,2}[ ,.\u00a0]\d{3}|\d{2,4})\s*(?:cc\b|c\.c\.|[cс][mм]\s*[³3]|куб|ซีซี|毫升)/gi;
const HYBRID = /hybrid|hibrid|гибрид|гибирд|ไฮบริด|混/i;

// Мощность округляют до 1–2 сил; объём пишут «классом» («Forza 300» при 279 см³) — если он есть в названии модели
const POWER_GAP = 0.025;
const VOLUME_GAP = 0.04;
const CLASS_GAP = 0.1;

const all = (re, text) => [...String(text || '').matchAll(re)].map((m) => Number(m[1].replace(/\D/g, '')));
const gap = (a, b) => Math.abs(a - b) / b;

/** Проверенные данные модели: { power: [..], volume: [..], hybrid } или null — рассказа нет */
export function knownSpecs(model) {
  const story = STORIES.get(slugify(model));
  if (!story) return null;
  const { spec = '', facts = [] } = story.lang.en;
  const text = [spec, ...facts].join(' · ');
  // «152 to 160 hp depending on the year» — подходит всё между ними
  const range = text.match(/(\d{2,3}) to (\d{2,3}) hp/);
  return {
    power: range ? [Number(range[1]), Number(range[2])] : all(POWER, text).slice(0, 1),
    volume: all(VOLUME, text).slice(0, 1),
    hybrid: HYBRID.test(text.replace(/not a hybrid/gi, ''))
  };
}

/**
 * Что в описании не сходится: { what: 'power'|'volume'|'hybrid', given, known } или null.
 * descriptions — { en, ru, th, zh } или одна строка
 */
export function specConflict(model, descriptions) {
  const known = knownSpecs(model);
  if (!known) return null;
  const texts = (typeof descriptions === 'string' ? [descriptions] : Object.values(descriptions || {})).filter(Boolean);
  for (const text of texts) {
    if (known.power.length) {
      const [low, high = low] = known.power;
      const bad = all(POWER, text).find((n) => (n < low && gap(n, low) > POWER_GAP) || (n > high && gap(n, high) > POWER_GAP));
      if (bad) return { what: 'power', given: bad, known: known.power.join('–') };
    }
    if (known.volume.length) {
      const bad = all(VOLUME, text).find((n) => gap(n, known.volume[0]) > (String(model).includes(String(n)) ? CLASS_GAP : VOLUME_GAP));
      if (bad) return { what: 'volume', given: bad, known: String(known.volume[0]) };
    }
    if (!known.hybrid && HYBRID.test(text)) return { what: 'hybrid', given: true, known: '' };
  }
  return null;
}
