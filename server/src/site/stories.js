/**
 * ============================================================================
 * Истории моделей для jetmobility.org: тексты, цвет страницы и подборки главной
 * ============================================================================
 * Тексты — в stories/<адрес модели>.json: на каждом языке свой, не перевод слово в
 * слово. Поля: title, desc (для поиска), h1, tag (слоган), spec (коротко для карточки),
 * lead, blocks [[заголовок, текст]], facts, yes / no (кому подойдёт / кому другое),
 * qa [[вопрос, ответ]]; alt — модели, которые советуем вместо этой; sources — откуда
 * числа (на сайте не показываем). Нет файла — страница модели остаётся прежней.
 * Только для бренда с stories: true (brands.js); kokoncar.com этого не видит.
 * ============================================================================
 */

import fs from 'node:fs';
import { isFullPhoto } from './urls.js';

const DIR = new URL('./stories/', import.meta.url);

export const STORIES = new Map(fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).sort()
  .map((f) => [f.slice(0, -5), JSON.parse(fs.readFileSync(new URL(f, DIR), 'utf8'))]));

/**
 * Сайт чёрно-оранжевый (решение владельца, #671). Свой цвет — только у первого экрана страницы
 * весёлых скутеров; главная, списки и остальные модели — на чёрном.
 *   color      цвет первого экрана страницы модели;
 *   photoFirst чёрная техника на чёрном: первым кадром ставим обычное фото;
 *   stock      в каталоге фото для примера, не наша техника (пишем об этом под фото);
 *   ownPhoto   главное фото каталога показывает другую машину, а дальше в галерее настоящие:
 *              берём только их, и на карточку тоже.
 */
export const LOOKS = {
  'honda-click-160': { color: '#ffcf1f' },
  'yamaha-grand-filano': { color: '#f5a8a2' },
  'lambretta-v200': { color: '#0fb3c4' },
  'harley-davidson-sportster-s-1250': { photoFirst: true },
  'honda-forza-350': { stock: true },
  'honda-cb500f': { stock: true },
  'nissan-sylphy': { stock: true },
  'honda-city': { ownPhoto: true }
};

/** Подборки главной «по характеру»: в них — все модели парка, у которых есть история. Первая — на фото. */
export const MOODS = [
  { key: 'retro', models: ['lambretta-v200', 'yamaha-grand-filano', 'cyclone-400', 'yamaha-xsr155', 'royal-enfield-meteor-350', 'toyota-corolla-altis'] },
  { key: 'loud', models: ['ducati-xdiavel-1260', 'harley-davidson-sportster-s-1250', 'harley-davidson-breakout', 'triumph-bobber', 'suzuki-boulevard', 'kawasaki-vulcan-s-650', 'honda-rebel-500', 'honda-rebel-300'] },
  { key: 'bends', models: ['ducati-monster-937', 'ducati-hypermotard-950', 'honda-cbr650r', 'honda-cbr500r', 'honda-cb650r', 'honda-cb500f', 'triumph-trident-660', 'yamaha-xsr900', 'honda-cb150r'] },
  { key: 'faces', models: ['deepal-s07', 'toyota-c-hr', 'mg-hs', 'mg-zs', 'byd-atto', 'ford-ecosport', 'mg3', 'honda-city', 'chevrolet-cruze', 'nissan-sylphy'] },
  { key: 'island', models: ['honda-adv-350', 'yamaha-xmax', 'honda-forza-350', 'honda-forza-300', 'honda-adv-160', 'honda-click-160'] },
  { key: 'crew', models: ['hyundai-staria', 'ford-everest-titanium', 'toyota-veloz', 'haval-jolion', 'honda-cr-v', 'chevrolet-captiva'] },
  { key: 'bridge', models: ['ford-ranger-4wd', 'ford-ranger-expedition-ultra', 'yamaha-tracer-9-gt', 'kawasaki-versys-650', 'yamaha-niken-gt', 'honda-x-adv-750'] }
];

const DARK = '#0b1416';
const LIGHT = '#ffffff';
const luminance = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
/** Контраст двух цветов (WCAG): 4,5 и больше — обычный текст читается */
export const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** Цвет текста на цвете модели: тёмный или белый, какой читается лучше */
export const inkFor = (color) => (contrast(color, DARK) >= contrast(color, LIGHT) ? DARK : LIGHT);

/** История модели на языке страницы: { …тексты, alt, look } или null (другой бренд, нет текста) */
export function storyOf(ctx, slug) {
  if (!ctx.brand.stories) return null;
  const story = STORIES.get(slug);
  const text = story?.lang[ctx.lang] || story?.lang.en;
  return text ? { ...text, alt: story.alt || [], look: LOOKS[slug] || {} } : null;
}

/** Переменные цвета для style="…" первого экрана (пусто — страница чёрная, как весь сайт) */
export function lookStyle(slug) {
  const color = LOOKS[slug]?.color;
  return color ? `--f:${color};--t:${inkFor(color)}` : '';
}

/**
 * Каталог для jetmobility.org (страницы и подбор по датам): короткая характеристика — из
 * истории модели, фото — только нашей техники. kokoncar.com получает каталог как есть.
 */
export function withStories(models) {
  return models.map((m) => {
    const story = STORIES.get(m.slug);
    if (!story) return m;
    const descriptions = Object.fromEntries(Object.entries(story.lang).map(([l, x]) => [l, x.spec]));
    const own = LOOKS[m.slug]?.ownPhoto ? (m.gallery || []).filter((g) => isFullPhoto(g.src)) : [];
    return {
      ...m, descriptions, description: descriptions.en,
      ...(own.length ? { photo: own[0].src, gallery: own } : {})
    };
  });
}
