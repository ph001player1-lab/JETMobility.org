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
 * Цвет страницы и карточки: на нём техника с вырезанного фото хорошо видна.
 * photoFirst — чёрная техника на почти чёрном: первым кадром ставим обычное фото.
 * stock — в каталоге фото для примера, не наша техника (пишем об этом под фото).
 * ownPhoto — главное фото каталога показывает другую машину, а дальше в галерее настоящие:
 * берём только их, и на карточку тоже.
 */
export const LOOKS = {
  // Скутеры
  'honda-click-160': { color: '#ffcf1f' },
  'yamaha-grand-filano': { color: '#f5a8a2' },
  'lambretta-v200': { color: '#0fb3c4' },
  'honda-adv-160': { color: '#1b8046' },
  'honda-forza-300': { color: '#4a2fd0' },
  'honda-forza-350': { color: '#0b5c8a', stock: true },
  'honda-adv-350': { color: '#d8c48a' },
  'yamaha-xmax': { color: '#ff7a2b' },
  'honda-x-adv-750': { color: '#f2b705' },
  // Мотоциклы
  'honda-cb150r': { color: '#ffd24a' },
  'yamaha-xsr155': { color: '#17756a' },
  'cyclone-400': { color: '#efe3cb' },
  'honda-rebel-300': { color: '#ff6a45' },
  'honda-rebel-500': { color: '#f2708f' },
  'royal-enfield-meteor-350': { color: '#a9d3c5' },
  'honda-cb500f': { color: '#8ec5ff', stock: true },
  'honda-cb650r': { color: '#c79a5b' },
  'honda-cbr500r': { color: '#e8e337' },
  'honda-cbr650r': { color: '#5b2bd9' },
  'kawasaki-versys-650': { color: '#e07a4f' },
  'kawasaki-vulcan-s-650': { color: '#2b59c3' },
  'suzuki-boulevard': { color: '#a81c2a' },
  'triumph-trident-660': { color: '#0f5a3c' },
  'triumph-bobber': { color: '#d08a32' },
  'yamaha-tracer-9-gt': { color: '#ffb21a' },
  'yamaha-xsr900': { color: '#ffc600' },
  'yamaha-niken-gt': { color: '#ff6fab' },
  'ducati-hypermotard-950': { color: '#35d0ba' },
  'ducati-monster-937': { color: '#f4f1ea' },
  'ducati-xdiavel-1260': { color: '#b5121b' },
  'harley-davidson-sportster-s-1250': { color: '#101214', photoFirst: true },
  'harley-davidson-breakout': { color: '#d6a12a' },
  // Машины
  'honda-city': { color: '#ff7657', ownPhoto: true },
  mg3: { color: '#4fb0ff' },
  'toyota-corolla-altis': { color: '#ffcf9e' },
  'byd-atto': { color: '#12805a' },
  'ford-ecosport': { color: '#bfe3ff' },
  'mg-zs': { color: '#7fd3a8' },
  'toyota-c-hr': { color: '#d7d2ff' },
  'mg-hs': { color: '#f07a68' },
  'haval-jolion': { color: '#1c4fd7' },
  'honda-cr-v': { color: '#466b4c' },
  'toyota-veloz': { color: '#7cc6fe' },
  'ford-ranger-4wd': { color: '#0e4a54' },
  'ford-ranger-expedition-ultra': { color: '#dccaa3' },
  'ford-everest-titanium': { color: '#86b96f' },
  'deepal-s07': { color: '#cbe52a' },
  'hyundai-staria': { color: '#b7a6ff' },
  'chevrolet-captiva': { color: '#f2a65a' },
  'chevrolet-cruze': { color: '#ff9550' },
  'nissan-sylphy': { color: '#9ad0ec', stock: true }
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

/** Переменные цвета для style="…" (пусто — у модели нет своего цвета) */
export function lookStyle(slug) {
  const color = LOOKS[slug]?.color;
  return color ? `--f:${color};--t:${inkFor(color)}` : '';
}

/**
 * Каталог для jetmobility.org (страницы и подбор по датам): короткая характеристика и цвет —
 * из истории модели, фото — только нашей техники. kokoncar.com получает каталог как есть.
 */
export function withStories(models) {
  return models.map((m) => {
    const story = STORIES.get(m.slug);
    if (!story) return m;
    const descriptions = Object.fromEntries(Object.entries(story.lang).map(([l, x]) => [l, x.spec]));
    const own = LOOKS[m.slug]?.ownPhoto ? (m.gallery || []).filter((g) => isFullPhoto(g.src)) : [];
    return {
      ...m, descriptions, description: descriptions.en, look: lookStyle(m.slug),
      ...(own.length ? { photo: own[0].src, gallery: own } : {})
    };
  });
}
