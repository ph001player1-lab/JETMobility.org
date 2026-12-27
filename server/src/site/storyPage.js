/**
 * Блоки jetmobility.org из историй моделей (stories.js): первый экран страницы
 * модели, рассказ, «коротко / кому подойдёт / вопросы» и подборки «по характеру» на главной,
 * где собраны названия всех страниц. Страницы собирает classic.js, стили — web/site/stories.css.
 */

import { esc, icon, crumbs, galleryBlock, isFullPhoto, photoTag, modelCrumbs, modelUrl, tgLink, waLink } from './common.js';
import { MOODS, STORIES, LOOKS, lookStyle } from './stories.js';

const baht = (n) => `${new Intl.NumberFormat('en-US').format(n)}฿`;

/** Чёрная техника на чёрном фоне: первым кадром — обычное фото, а не вырезанное */
function photosFor(item, look) {
  if (!look.photoFirst || !item.gallery?.length) return item;
  const first = item.gallery.find((g) => isFullPhoto(g.src));
  return first ? { ...item, gallery: [first, ...item.gallery.filter((g) => g !== first)] } : item;
}

export function storyHero(ctx, item, story, { hasPrices, similarId }) {
  const { brand, t } = ctx;
  const color = lookStyle(item.slug);
  const book = item.soldOut
    ? similarId ? `<a class="cl-btn cl-btn--big st-btn" href="#${similarId}">${esc(t('model.similar'))}</a>` : ''
    : `<button class="cl-btn cl-btn--big st-btn" type="button" data-book="${esc(item.model)}" data-type="${esc(item.type)}">${esc(t('card.book'))}</button>`;
  const price = item.soldOut
    ? `<div class="cl-model__soldout"><b>${esc(t('model.soldOut'))}</b><p>${esc(t('model.soldOutText'))}</p></div>`
    : `<p class="st-price"><b>${item.priceFrom ? esc(t('cl.from', { price: baht(item.priceFrom) })) : esc(t('card.ask'))}</b>${hasPrices ? ` <a href="#prices">${esc(t('calc.jump'))}</a>` : ''}</p>`;
  return `
    <section class="st-hero"${color ? ` style="${color}"` : ''}>
      <div class="cl-wrap">
        ${crumbs(ctx, modelCrumbs(ctx, item))}
        <div class="st-hero__grid">
          <div class="st-hero__media">
            ${galleryBlock(ctx, photosFor(item, story.look), { frame: 'st-media', photoClass: 'is-photo' })}
            ${story.look.stock ? `<p class="st-stock">${esc(t('st.stock'))}</p>` : ''}
          </div>
          <div class="st-hero__text">
            <h1>${esc(story.h1)}</h1>
            <p class="st-tag">${esc(story.tag)}</p>
            <p class="st-lead">${esc(story.lead)}</p>
            ${price}
            <div class="cl-model__actions">
              ${book}
              <a class="cl-btn cl-btn--big st-btn st-btn--line" href="${esc(waLink(brand, t('wa.model', { model: item.model })))}" target="_blank" rel="noopener">${icon('wa', 22)}What'sApp</a>
              <a class="cl-btn cl-btn--big st-btn st-btn--line" href="${tgLink(brand)}" target="_blank" rel="noopener">${icon('tg', 22)}Telegram</a>
            </div>
          </div>
        </div>
      </div>
    </section>`;
}

export function storyBlocks(story) {
  return `
    <section class="cl-section st-story">
      <div class="cl-wrap st-blocks">${story.blocks.map(([title, text]) => `
        <article data-reveal><h2>${esc(title)}</h2><p>${esc(text)}</p></article>`).join('')}
      </div>
    </section>`;
}

/** «Коротко», «Вам подойдёт», «Лучше другое» со ссылками на эти модели, «Вопросы» */
export function storyDetails(ctx, story, models) {
  const { lang, t } = ctx;
  const alt = story.alt.map((slug) => models.find((m) => m.slug === slug && !m.soldOut)).filter(Boolean);
  // Совет называет модели по именам: продали хоть одну — текст не показываем, остаются ссылки на живые
  const advice = alt.length === story.alt.length ? `<p>${esc(story.no)}</p>` : '';
  return `
    <section class="cl-section st-details">
      <div class="cl-wrap st-cols">
        <div data-reveal><h2>${esc(t('st.glance'))}</h2><ul>${story.facts.map((f) => `<li>${esc(f)}</li>`).join('')}</ul></div>
        <div data-reveal>
          <h2>${esc(t('st.yes'))}</h2><p>${esc(story.yes)}</p>
          ${alt.length ? `<h2>${esc(t('st.no'))}</h2>${advice}` : ''}
          ${alt.length ? `<p class="st-alt">${alt.map((m) => `<a href="${esc(modelUrl(lang, m))}">${esc(m.model)}</a>`).join(' ')}</p>` : ''}
        </div>
        <div data-reveal><h2>${esc(t('st.qa'))}</h2>${story.qa.map(([q, a]) => `
          <h3>${esc(q)}</h3><p>${esc(a)}</p>`).join('')}
        </div>
      </div>
    </section>`;
}

/** Разметка вопросов для поисковиков и ChatGPT */
export const storyLd = (story) => ({
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: story.qa.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } }))
});

/** Главная: весь парк по характеру — названия всех страниц моделей в одном месте */
export function moods(ctx, data) {
  if (!ctx.brand.stories) return '';
  const { lang, t } = ctx;
  const bySlug = new Map(data.models.filter((m) => !m.soldOut && STORIES.has(m.slug)).map((m) => [m.slug, m]));
  const tiles = MOODS.map(({ key, models }) => ({ key, items: models.map((slug) => bySlug.get(slug)).filter(Boolean) }))
    .filter((x) => x.items.length)
    .map(({ key, items }) => {
      // На плитке — вырезанное фото: обычное смотрелось бы заплаткой
      const lead = items.find((m) => m.photo && !isFullPhoto(m.photo) && !LOOKS[m.slug]?.photoFirst) || items[0];
      return `
        <article class="st-mood" data-reveal>
          <div class="st-mood__text">
            <h3>${esc(t(`mood.${key}`))}</h3>
            <p>${esc(t(`mood.${key}.text`))}</p>
          </div>
          <a class="st-mood__photo" href="${esc(modelUrl(lang, lead))}" tabindex="-1" aria-hidden="true">${photoTag(lead, { width: 640, height: 420 })}</a>
          <ul>${items.map((m) => `<li><a href="${esc(modelUrl(lang, m))}">${esc(m.model)}</a></li>`).join('')}</ul>
        </article>`;
    });
  if (!tiles.length) return '';
  return `
    <section class="cl-section" id="fleet">
      <div class="cl-wrap">
        <div class="cl-head" data-reveal><h2>${esc(t('moods.title'))}</h2><p>${esc(t('moods.text'))}</p></div>
        <div class="st-moods">${tiles.join('')}
        </div>
      </div>
    </section>`;
}
