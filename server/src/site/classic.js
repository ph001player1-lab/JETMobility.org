/**
 * ============================================================================
 * Дизайн «как на старом kokoncar.com» (Wix): тёмный фон, бордовые плашки,
 * карусели моделей, блоки плавно появляются при прокрутке
 * ============================================================================
 * Данные, тексты, адреса страниц и SEO-теги — общие с новым дизайном
 * (common.js): какой дизайн показывать, решает настройка домена (brands.js).
 * Окно брони, подбор по датам и формы работают через тот же site.js.
 * ============================================================================
 */

import { SITE_LANGS } from './texts.js';
import { siteSourceShort } from '../marketing.js';
import { kbSite, deliveryThb, deliveryPrices } from '../kb.js';
import { TIER_LABELS, tierIndex } from '../pricing.js';
import { todayIso } from '../dates.js';
import { addDaysIso } from '../util.js';
import { pagePath, langPrefix, CATEGORY_BY_TYPE, slugify } from './urls.js';
import {
  NAV_KEY, esc, icon, isFullPhoto, waLink, tgLink, head, SPRITE, LOCK, crumbs, search,
  modelUrl, badge, photoTag, galleryBlock, descOf, REVIEWS, bookingDialog, dayMonth, homeMeta, categoryMeta, modelCrumbs, modelMeta, notFoundMeta,
  addressText, routeLink, headerPhones, mapBlock, contactMessenger
} from './common.js';
import { storyOf } from './stories.js';
import { moods, storyBlocks, storyDetails, storyHero, storyLd } from './storyPage.js';

// Как на старом сайте: меню — авто, мотоциклы, скутеры; на главной — мотоциклы, авто (бордовая полоса), скутеры
const NAV_ORDER = ['car', 'motorcycle', 'scooter'];
const HOME_ORDER = ['motorcycle', 'car', 'scooter'];
const SECTION_ID = { scooter: 'scooters', motorcycle: 'motorbikes', car: 'cars' };
const TWO_WORD_BRANDS = ['royal enfield', 'land rover', 'aston martin', 'alfa romeo'];

/** Цена как на старом сайте: «1,330฿» */
const baht = (n) => `${new Intl.NumberFormat('en-US').format(n)}฿`;

/** 'Triumph Bobber' → { brand: 'Triumph', name: 'Bobber' } — на карточках марка крупно, модель ниже */
function splitName(model) {
  const words = String(model).split(/\s+/);
  const two = words.slice(0, 2).join(' ').toLowerCase();
  const n = TWO_WORD_BRANDS.includes(two) ? 2 : 1;
  return { brand: words.slice(0, n).join(' '), name: words.slice(n).join(' ') };
}

/* ------------------------------------------------------ Значки и флаги */

const ICON_SPEC = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.4" d="M12 8.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6zm0-5.2 1.3 2.4 2.7-.6.6 2.7 2.4 1.3-1.2 2.5 1.2 2.5-2.4 1.3-.6 2.7-2.7-.6L12 21l-1.3-2.4-2.7.6-.6-2.7L5 15.2l1.2-2.5L5 10.2l2.4-1.3.6-2.7 2.7.6z"/></svg>';
const ICON_PRICE = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.4" d="M3.5 12.6 11.4 4.7a1.6 1.6 0 0 1 1.2-.5H19a.8.8 0 0 1 .8.8v6.4a1.6 1.6 0 0 1-.5 1.2l-7.9 7.9a1.6 1.6 0 0 1-2.3 0l-5.6-5.6a1.6 1.6 0 0 1 0-2.3zM16 8.1a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8zM9.6 13.3l3.1 3.1M8 15l1.8 1.8"/></svg>';
const QUOTE = '<svg viewBox="0 0 48 40" width="44" height="37" aria-hidden="true"><path fill="currentColor" d="M0 0h20v18c0 11-6 19-17 22l-2-6c6-2 9-6 9-11H0zm28 0h20v18c0 11-6 19-17 22l-2-6c6-2 9-6 9-11H28z"/></svg>';

// Круглые флажки языков (как на старом сайте). Рисуем подробно, в сетке 512×512: у США 13 полос и
// 50 звёзд, у Китая большая звезда и 4 малые, повёрнутые к ней, — на телефоне флаг узнаётся с первого взгляда.
const r1 = (n) => Math.round(n * 10) / 10;
/** Пятиконечная звезда: центр, радиус, угол первого луча (по умолчанию — вверх) */
function starPath(cx, cy, r, angle = -Math.PI / 2) {
  const pts = [];
  for (let i = 0; i < 10; i += 1) {
    const rad = i % 2 ? r * 0.382 : r;
    const a = angle + (i * Math.PI) / 5;
    pts.push(`${r1(cx + rad * Math.cos(a))} ${r1(cy + rad * Math.sin(a))}`);
  }
  return `M${pts.join('L')}Z`;
}
/** Круг, рамка по краю (белые части видно и на тёмной шапке) и мягкий блик сверху */
function roundFlag(id, body) {
  return `<svg viewBox="0 0 512 512" width="22" height="22" aria-hidden="true" focusable="false"><defs><clipPath id="fc-${id}"><circle cx="256" cy="256" r="256"/></clipPath>`
    + `<linearGradient id="fg-${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".18"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".12"/></linearGradient></defs>`
    + `<g clip-path="url(#fc-${id})">${body}<rect width="512" height="512" fill="url(#fg-${id})"/></g>`
    + '<circle cx="256" cy="256" r="252" fill="none" stroke="#000" stroke-opacity=".22" stroke-width="8"/></svg>';
}
function usFlag() {
  const stripe = 512 / 13;
  const reds = Array.from({ length: 7 }, (_, i) => `M0 ${r1(i * 2 * stripe)}h512v${r1(stripe)}H0z`).join('');
  const cw = 256;
  const ch = r1(stripe * 7);
  const stars = [];
  for (let row = 0; row < 9; row += 1) {
    const y = (ch / 10) * (row + 1);
    const cols = row % 2 ? [2, 4, 6, 8, 10] : [1, 3, 5, 7, 9, 11];
    for (const c of cols) stars.push(starPath((cw / 12) * c, y, 10.5));
  }
  return roundFlag('en', `<rect width="512" height="512" fill="#fff"/><path fill="#b22234" d="${reds}"/>`
    + `<rect width="${cw}" height="${ch}" fill="#3c3b6e"/><path fill="#fff" d="${stars.join('')}"/>`);
}
function cnFlag() {
  // Сетка флага 30×20 клеток: большая звезда в (5;5) радиусом 3, малые — радиусом 1, лучом к большой
  const u = 25.6;
  const ox = 40;
  const oy = 44;
  const big = [5, 5];
  const at = ([x, y]) => [ox + x * u, oy + y * u];
  const [bx, by] = at(big);
  const small = [[10, 2], [12, 4], [12, 7], [10, 9]].map((p) => {
    const [sx, sy] = at(p);
    return starPath(sx, sy, u, Math.atan2(by - sy, bx - sx));
  });
  return roundFlag('zh', `<rect width="512" height="512" fill="#de2910"/><path fill="#ffde00" d="${starPath(bx, by, u * 3)}${small.join('')}"/>`);
}
const FLAGS = {
  en: usFlag(),
  ru: roundFlag('ru', '<rect width="512" height="171" fill="#fff"/><rect y="171" width="512" height="170" fill="#0039a6"/><rect y="341" width="512" height="171" fill="#d52b1e"/>'),
  th: roundFlag('th', '<rect width="512" height="512" fill="#a51931"/><rect y="85" width="512" height="342" fill="#f4f5f8"/><rect y="171" width="512" height="170" fill="#2d2a4a"/>'),
  zh: cnFlag()
};
const LANG_SHORT = { en: 'EN', ru: 'RU', th: 'TH', zh: 'ZH' };

/* -------------------------------------------------------- Шапка и подвал */

function navLinks(ctx) {
  const { lang, t } = ctx;
  return [
    ...NAV_ORDER.map((type) => `<a href="${pagePath(lang, { kind: 'category', type })}">${esc(t(NAV_KEY[type]))}</a>`),
    `<a href="#contact">${esc(t('nav.contact'))}</a>`
  ];
}

function header(ctx, alternates) {
  const { brand, lang, t } = ctx;
  const langs = SITE_LANGS.map((l) => {
    const href = alternates ? alternates[l] : pagePath(l, { kind: 'home' });
    return `<a href="${esc(href)}" hreflang="${l}" lang="${l}"${l === lang ? ' aria-current="true"' : ''}>${FLAGS[l]}<span>${LANG_SHORT[l]}</span></a>`;
  }).join('');
  return `
  <header class="cl-header" id="top">
    <div class="cl-wrap cl-header__inner">
      <a class="cl-logo" href="${pagePath(lang, { kind: 'home' })}">
        <img src="/${brand.assets}/logo-wordmark-light.webp" alt="${esc(brand.name)}" width="${brand.logo.width}" height="${brand.logo.height}" />
      </a>
      <nav class="cl-nav" id="nav" aria-label="Main">
        ${navLinks(ctx).join('\n        ')}
      </nav>
      <div class="cl-header__phones">${headerPhones(brand).map((p) => `<a href="tel:${esc(p.tel)}">${esc(p.short)}</a>`).join('')}</div>
      <div class="cl-header__msg">
        <a class="cl-pill cl-pill--wa" href="${esc(waLink(brand, t('wa.general')))}" target="_blank" rel="noopener">${icon('wa', 18)}<span>What'sApp</span></a>
        <a class="cl-pill cl-pill--tg" href="${tgLink(brand)}" target="_blank" rel="noopener" aria-label="Telegram">${icon('tg', 18)}<span>Telegram</span></a>
      </div>
      <nav class="cl-lang" aria-label="Language">${langs}</nav>
      <button class="burger" type="button" aria-label="${esc(t('nav.menu'))}" aria-expanded="false" aria-controls="nav"><span></span><span></span><span></span></button>
    </div>
  </header>`;
}

function footer(ctx) {
  const { brand, t } = ctx;
  return `
  <footer class="cl-footer">
    <div class="cl-wrap">
      <div class="cl-rule" aria-hidden="true"></div>
      <div class="cl-footer__inner">
        <div class="cl-footer__info">
          <p class="cl-footer__name">${esc(brand.wordmark || brand.name)}</p>
          <p>${esc(addressText(ctx))}<br>${esc(t('contact.country'))}</p>
          <p>${brand.phones.map((p) => `<a href="tel:${esc(p.tel)}">${esc(p.full)}</a>`).join('<br>')}</p>
          ${brand.email ? `<p><a href="mailto:${esc(brand.email)}">${esc(brand.email)}</a></p>` : ''}
          <p class="cl-footer__copy">© ${ctx.year} ${esc(brand.name)}</p>
        </div>
        <nav class="cl-footer__nav" aria-label="Footer">
          ${navLinks(ctx).join('\n          ')}
          <a class="cl-footer__staff" href="${brand.staffUrl}" rel="nofollow">${LOCK} Staff only</a>
        </nav>
      </div>
    </div>
  </footer>`;
}

function layout(ctx, meta, main) {
  const { brand, lang } = ctx;
  return `${head(ctx, meta)}
<body class="cl" data-whatsapp="${brand.whatsapp}" data-telegram="${brand.telegram}" data-brand="${brand.id}" data-brand-name="${esc(brand.name)}"${brand.whatsappBot ? ` data-wa-bot="1" data-site-ref="${esc(siteSourceShort(new URL(brand.origin).hostname) || '')}"` : ''} data-prefix="${langPrefix(lang)}" data-theme="classic">
  ${SPRITE}
${header(ctx, meta.alternates)}

  <main>${main}
  </main>
${footer(ctx)}
${bookingDialog(ctx)}

  <script src="${ctx.assetUrl('i18n.js')}"></script>
  <script src="${ctx.assetUrl('site.js')}"></script>
</body>
</html>
`;
}

/* ---------------------------------------------------------------- Блоки */

function hero(ctx) {
  const { lang, t } = ctx;
  // «Страховка» с главной картинки убрана: условий страховки на сайте нет (решение владельца 18.12)
  const labels = [['tr', 'cl.help'], ['bl', 'cl.delivery'], ['br', 'cl.service']]
    .map(([pos, key], i) => `<span class="cl-hero__label cl-hero__label--${pos}" style="--d:${0.5 + i * 0.15}s">${esc(t(key))}</span>`).join('');
  return `
    <section class="cl-hero">
      <div class="cl-wrap cl-hero__inner">
        <div class="cl-hero__text">
          <h1>${esc(t('hero.title1'))}<br>${esc(t('hero.title2'))}</h1>
          <p>${esc(t('hero.lead'))}</p>
          <div class="cl-hero__ctas">
            <a class="cl-btn cl-btn--red" href="${pagePath(lang, { kind: 'category', type: 'motorcycle' })}">${esc(t('hero.ctaMoto'))}</a>
            <a class="cl-btn cl-btn--red" href="${pagePath(lang, { kind: 'category', type: 'car' })}">${esc(t('hero.ctaCars'))}</a>
            <a class="cl-btn cl-btn--red" href="${pagePath(lang, { kind: 'category', type: 'scooter' })}">${esc(t('hero.ctaScooters'))}</a>
          </div>
        </div>
        <div class="cl-hero__visual" aria-hidden="true">
          <div class="cl-hero__circle"></div>
          <img class="cl-hero__car" src="/img/classic/hero-car.webp" alt="" width="900" height="444" fetchpriority="high" />
          <img class="cl-hero__moto" src="/img/classic/hero-moto.webp" alt="" width="680" height="600" />
          ${labels}
        </div>
      </div>
    </section>`;
}

function card(ctx, item) {
  const { brand, lang, t } = ctx;
  const href = modelUrl(lang, item);
  const { brand: make, name } = splitName(item.model);
  return `
        <article class="cl-card"${item.look ? ` style="${item.look}"` : ''} data-reveal>
          <a class="cl-card__media${isFullPhoto(item.photo) ? ' is-photo' : ''}" href="${esc(href)}" tabindex="-1" aria-hidden="true">${badge(ctx, item)}${photoTag(item)}</a>
          <h3 class="cl-card__title"><a href="${esc(href)}"><b>${esc(make)}</b> <span>${name ? esc(name) : '&nbsp;'}</span></a></h3>
          <ul class="cl-card__pills">
            ${descOf(ctx, item) ? `<li>${ICON_SPEC}<span>${esc(descOf(ctx, item))}</span></li>` : '<li class="is-empty" aria-hidden="true"></li>'}
            <li>${ICON_PRICE}<span>${item.priceFrom ? esc(t('cl.from', { price: baht(item.priceFrom) })) : esc(t('card.ask'))}</span></li>
          </ul>
          <div class="cl-card__actions">
            <a class="cl-btn cl-btn--dark" href="${esc(href)}">${esc(t('card.seeMore'))}</a>
            <a class="cl-btn cl-btn--wa cl-btn--round" href="${esc(waLink(brand, t('wa.model', { model: item.model })))}" target="_blank" rel="noopener" aria-label="WhatsApp" title="WhatsApp">${icon('wa', 22)}</a>
            <a class="cl-btn cl-btn--tg cl-btn--round" href="${esc(tgLink(brand))}" target="_blank" rel="noopener" aria-label="Telegram" title="Telegram">${icon('tg', 22)}</a>
          </div>
        </article>`;
}

function emptyText(ctx, catalogError) {
  const { brand, t } = ctx;
  const link = `<a href="${esc(waLink(brand, t('wa.which')))}" target="_blank" rel="noopener">WhatsApp</a>`;
  return `<p class="cl-muted">${catalogError ? t('catalog.error', { link }) : t('catalog.empty', { link })}</p>`;
}

/** Карусель карточек: на компьютере — стрелки, на телефоне — листается пальцем */
function slider(ctx, items, data) {
  if (data.error || !items.length) return emptyText(ctx, data.error);
  return `
      <div class="cl-slider" data-slider>
        <button class="cl-slider__arrow cl-slider__arrow--prev" type="button" data-slide="-1" aria-label="Previous">‹</button>
        <div class="cl-slider__track">${items.map((item) => card(ctx, item)).join('')}
        </div>
        <button class="cl-slider__arrow cl-slider__arrow--next" type="button" data-slide="1" aria-label="Next">›</button>
      </div>`;
}

function catalogSection(ctx, type, data, { band = false } = {}) {
  const { lang, t } = ctx;
  const category = CATEGORY_BY_TYPE[type];
  const items = data.models.filter((m) => m.type === type && !m.soldOut);
  return `
    <section class="cl-section${band ? ' cl-band' : ''}" id="${SECTION_ID[type]}">
      <div class="cl-wrap">
        <div class="cl-head" data-reveal>
          <h2>${esc(t(NAV_KEY[type]))}</h2>
          <p>${esc(t(`sec.${category}`))}</p>
        </div>
        ${slider(ctx, items, data)}
        <a class="cl-more" href="${pagePath(lang, { kind: 'category', type })}">${esc(t(`more.${category}`))}</a>
      </div>
    </section>`;
}

function priority(ctx) {
  const { t } = ctx;
  return `
    <section class="cl-section cl-priority">
      <div class="cl-wrap cl-priority__inner">
        <div class="cl-priority__text" data-reveal>
          <div class="cl-rule" aria-hidden="true"></div>
          <h3>${esc(t('priority.eyebrow'))}</h3>
          <h2>${esc(t('priority.title'))}</h2>
          <p>${esc(t('priority.text'))}</p>
        </div>
        <img class="cl-priority__img" src="/img/classic/rider.jpg" alt="" width="1200" height="800" loading="lazy" data-reveal />
      </div>
    </section>`;
}

function services(ctx) {
  const { t } = ctx;
  const items = [['icon-seat', 's1'], ['icon-driver', 's2'], ['icon-helmet', 's3']].map(([img, key]) => `
          <article class="cl-service" data-reveal>
            <div class="cl-service__icon"><img src="/img/classic/${img}.png" alt="" width="90" height="90" loading="lazy" /></div>
            <h3>${esc(t(`${key}.title`))}</h3>
            <p>${esc(t(`${key}.text`))}</p>
          </article>`).join('');
  return `
    <section class="cl-section" id="services">
      <div class="cl-wrap cl-services">${items}
      </div>
    </section>`;
}

/** Условия аренды — пункты базы знаний портала с отметкой «на сайте» (на языке страницы) */
function terms(ctx) {
  const items = kbSite(ctx.lang);
  if (!items.length) return '';
  return `
    <section class="cl-section" id="terms">
      <div class="cl-wrap">
        <div class="cl-head" data-reveal><h2>${esc(ctx.t('terms.title'))}</h2></div>
        <div class="cl-terms">${items.map((x) => `
          <article class="cl-term" data-reveal>
            <span class="cl-term__icon" aria-hidden="true">${esc(x.icon || '•')}</span>
            <div><h3>${esc(x.title)}</h3><p>${esc(x.body)}</p></div>
          </article>`).join('')}
        </div>
      </div>
    </section>`;
}

function contact(ctx) {
  const { brand, t } = ctx;
  return `
    <section class="cl-section" id="contact">
      <div class="cl-wrap cl-contact">
        <div class="cl-contact__info" data-reveal>
          <ul>
            <li><b>${esc(addressText(ctx))}</b><br>${esc(t('contact.country'))}<br><a href="${esc(routeLink(brand))}" target="_blank" rel="noopener">${esc(t('contact.route'))}</a></li>
            <li>${brand.phones.map((p) => `<a href="tel:${esc(p.tel)}">${esc(p.full)}</a>`).join('<br>')}</li>
            ${brand.email ? `<li><a href="mailto:${esc(brand.email)}">${esc(brand.email)}</a></li>` : ''}
          </ul>
          <div class="cl-contact__msg">
            <a class="cl-pill cl-pill--wa" href="${esc(waLink(brand, t('wa.general')))}" target="_blank" rel="noopener">${icon('wa', 18)}<span>What'sApp</span></a>
            <a class="cl-pill cl-pill--tg" href="${tgLink(brand)}" target="_blank" rel="noopener">${icon('tg', 18)}<span>Telegram</span></a>
          </div>
        </div>
        <form class="cl-form" id="contact-form" novalidate data-reveal>
          <h2>${esc(t('contact.eyebrow'))}</h2>
          ${brand.whatsappBot ? `
          <label class="field"><span>${esc(t('form.message'))}</span><textarea name="message" rows="4" required maxlength="1000" placeholder="${esc(t('form.messagePh'))}"></textarea></label>
          <label class="hp" aria-hidden="true">Website<input name="website" tabindex="-1" autocomplete="off" /></label>
          ${contactMessenger(ctx, `
            <label class="field"><span>${esc(t('form.firstName'))}</span><input name="name" autocomplete="given-name" required maxlength="80" placeholder="${esc(t('form.firstNamePh'))}" /></label>
            <label class="field"><span>${esc(t('form.phone'))}</span><input name="phone" type="tel" autocomplete="tel" required placeholder="${esc(t('form.phonePh'))}" /></label>
            <label class="field"><span>${esc(t('form.email'))}</span><input name="email" type="email" autocomplete="email" placeholder="${esc(t('form.emailPh'))}" /></label>
            <button class="cl-submit" type="submit">${esc(t('form.submit'))}</button>`)}
          <p class="form__status" role="status"></p>` : `
          <label class="field"><span>${esc(t('form.firstName'))}</span><input name="name" autocomplete="given-name" required maxlength="80" placeholder="${esc(t('form.firstNamePh'))}" /></label>
          <label class="field"><span>${esc(t('form.phone'))}</span><input name="phone" type="tel" autocomplete="tel" required placeholder="${esc(t('form.phonePh'))}" /></label>
          <label class="field"><span>${esc(t('form.email'))}</span><input name="email" type="email" autocomplete="email" placeholder="${esc(t('form.emailPh'))}" /></label>
          <label class="field"><span>${esc(t('form.message'))}</span><textarea name="message" rows="4" required maxlength="1000" placeholder="${esc(t('form.messagePh'))}"></textarea></label>
          <label class="hp" aria-hidden="true">Website<input name="website" tabindex="-1" autocomplete="off" /></label>
          <button class="cl-submit" type="submit">${esc(t('form.submit'))}</button>
          <p class="form__status" role="status"></p>`}
        </form>
      </div>
      ${brand.map ? `<div class="cl-wrap">${mapBlock(ctx, 'cl-map')}</div>` : ''}
    </section>`;
}

function reviews() {
  return `
    <section class="cl-section">
      <div class="cl-wrap cl-reviews">${REVIEWS.map(([text, name]) => `
        <figure class="cl-review" data-reveal>
          <span class="cl-review__quote">${QUOTE}</span>
          <div>
            <blockquote lang="ru">${esc(text)}</blockquote>
            <figcaption>${esc(name)}</figcaption>
          </div>
        </figure>`).join('')}
      </div>
    </section>`;
}

/* --------------------------------------------------------------- Страницы */

export function renderHome(ctx, data) {
  const main = `${hero(ctx)}
${search(ctx)}
${moods(ctx, data)}
${HOME_ORDER.map((type) => catalogSection(ctx, type, data, { band: type === 'car' })).join('\n')}
${priority(ctx)}
${services(ctx)}
${terms(ctx)}
${contact(ctx)}
${reviews()}`;
  return layout(ctx, homeMeta(ctx), main);
}

/**
 * Ряд моделей на кнопке раздела — разные типы техники, а не только разные цены:
 * у скутеров маленький Filano, средний Click, большой ADV и длинный Forza; у машин
 * Haval (нет его — седан), пикап (оранжевый Ford Ranger), внедорожник (Deepal) и минивэн;
 * у мотоциклов дорожный, Suzuki Boulevard, Harley и «монстр». На каждом месте — первая модель парка,
 * подходящая под образцы (адрес модели на сайте), по порядку.
 */
const LINEUP_SLOTS = {
  scooter: [
    [/filano/, /fino|scoopy|giorno|fascino/],
    [/click/, /vario|pcx|nmax|aerox|lambretta/],
    [/^honda-adv-350/, /^(?!.*x-adv).*adv-\d/],
    [/forza-350/, /forza|xmax|tmax/]
  ],
  car: [
    [/haval/, /corolla|sylphy|civic|camry|city|cruze|almera|yaris|mg3/],
    [/ford-ranger-4wd/, /ranger|hilux|navara|triton|d-max/],
    [/deepal/, /everest|fortuner|captiva|cr-v|mg-hs|c-hr|ecosport|mg-zs|byd/],
    [/staria/, /veloz|innova|alphard|carnival|xpander/]
  ],
  motorcycle: [
    [/tracer/, /versys|niken|cbr|ninja|cb650|cb500|trident|xsr/],
    [/boulevard/, /hypermotard|crf|klx|ktm|enduro|scrambler/],
    [/harley/, /vulcan|rebel|bobber|meteor/],
    [/monster/, /diavel|streetfighter|mt-|z900/]
  ]
};

/**
 * До n моделей раздела для ряда на кнопке: сначала по местам из LINEUP_SLOTS;
 * не нашлось модели на место (нет в парке) — добираем остальными с разбросом
 * по цене. Вырезанные фото на прозрачном фоне — в приоритете: в ряду они смотрятся ровнее.
 */
function lineup(list, n, type) {
  const cut = list.filter((m) => !isFullPhoto(m.photo));
  const pool = cut.length >= 2 ? cut : list;
  const slugOf = (m) => m.slug || slugify(m.model);
  const picks = [];
  for (const slot of LINEUP_SLOTS[type] || []) {
    if (picks.length >= n) break;
    for (const re of slot) {
      const m = pool.find((x) => !picks.includes(x) && re.test(slugOf(x)));
      if (m) { picks.push(m); break; }
    }
  }
  const need = n - picks.length;
  if (need <= 0) return picks;
  const rest = pool.filter((m) => !picks.includes(m));
  const priced = rest.filter((m) => m.priceFrom).sort((a, b) => a.priceFrom - b.priceFrom);
  const base = [...priced, ...rest.filter((m) => !m.priceFrom)];
  if (base.length <= need) return [...picks, ...base];
  const spread = [];
  for (let i = 0; i < need; i += 1) spread.push(base[need === 1 ? 0 : Math.round((i * (base.length - 1)) / (need - 1))]);
  return [...picks, ...new Set(spread)];
}

/**
 * Внизу страницы раздела — крупные кнопки на два других раздела (долистал до низа
 * мотоциклов — сразу видно скутеры и автомобили). На кнопке — ряд моделей раздела.
 */
function otherCategories(ctx, data, type) {
  const { lang, t } = ctx;
  const tiles = NAV_ORDER.filter((x) => x !== type).map((other) => {
    const list = (data.models || []).filter((m) => m.type === other && !m.soldOut && m.photo);
    const picks = lineup(list, 4, other);
    const full = picks.length > 0 && picks.every((m) => isFullPhoto(m.photo));
    const category = CATEGORY_BY_TYPE[other];
    const row = picks.length
      ? picks.map((m) => `<span class="cl-other__pic">${photoTag(m, { width: 200, height: 140 })}</span>`).join('')
      : `<span class="cl-other__pic">${photoTag({ type: other })}</span>`;
    return `
          <a class="cl-other" href="${pagePath(lang, { kind: 'category', type: other })}" data-reveal>
            <span class="cl-other__text"><b>${esc(t(NAV_KEY[other]))} <span aria-hidden="true">→</span></b><small>${esc(t(`sec.${category}`))}</small></span>
            <span class="cl-other__row${other === 'car' ? ' is-car' : ''}${full ? ' is-photo' : ''}" aria-hidden="true">${row}</span>
          </a>`;
  }).join('');
  return `
    <section class="cl-section cl-others-wrap">
      <div class="cl-wrap">
        <h2 class="cl-others__title" data-reveal>${esc(t('others.title'))}</h2>
        <div class="cl-others">${tiles}
        </div>
      </div>
    </section>`;
}

export function renderCategory(ctx, data, type) {
  const { t } = ctx;
  const category = CATEGORY_BY_TYPE[type];
  const items = data.models.filter((m) => m.type === type && !m.soldOut);
  const main = `
    <section class="cl-section cl-page">
      <div class="cl-wrap">
        ${crumbs(ctx, [{ label: t(NAV_KEY[type]) }])}
        <div class="cl-head" data-reveal>
          <h1>${esc(t(`page.${category}.h1`))}</h1>
          <p>${esc(t(`page.${category}.lead`))}</p>
        </div>
      </div>
    </section>
${search(ctx, type, true)}
    <section class="cl-section" id="${SECTION_ID[type]}">
      <div class="cl-wrap">
        ${data.error || !items.length ? emptyText(ctx, data.error) : `<div class="cl-grid" data-more-list data-type="${type}">${items.map((item) => card(ctx, item)).join('')}\n        </div>`}
      </div>
    </section>
${otherCategories(ctx, data, type)}
${services(ctx)}
${terms(ctx)}
${contact(ctx)}
${reviews()}`;
  return layout(ctx, categoryMeta(ctx, data, type, category), main);
}

/* ------------------------------------- Цена на даты (страница модели) */

// Высота самого высокого столбика «ступеней», px; остальные — по цене относительно него
const STAIR_PX = 140;
const nf = (n) => new Intl.NumberFormat('en-US').format(n);
// В блоке цены — как в расчёте (site.js): «10,000 ฿»
const thb = (n) => `${nf(n)} ฿`;
const inRange = (md, r) => (r.from <= r.to ? r.from <= md && md <= r.to : md >= r.from || md <= r.to);

/**
 * «Ступени» сезона: 5 столбиков — цена за сутки по длине аренды (чем дольше, тем ниже),
 * «฿ за сутки» — один раз в заголовке. Все сезоны в разметке (видны поисковикам), на экране —
 * один: сезон дня получения, другие — кнопками. Высота — от самой высокой цены модели.
 */
function stepsBlock(ctx, tariffs, current, tier) {
  const { lang, t } = ctx;
  const max = Math.max(...tariffs.flatMap((s) => s.tiers.filter(Boolean)));
  const chips = tariffs.map((s, i) => `<button class="cl-chip" type="button" data-season-chip="${i}" data-name="${esc(s.name)}" aria-pressed="${i === current}"><i class="cl-dot" style="background:${esc(s.color)}"></i>${esc(s.key ? t(`season.${s.key}`) : s.name)}</button>`).join('');
  const seasons = tariffs.map((s, i) => {
    const ranges = s.ranges.map((r) => `${dayMonth(lang, r.from)} – ${dayMonth(lang, r.to)}`).join(', ');
    const bars = s.tiers.map((price, j) => `
              <div class="cl-st${j === tier ? ' is-on' : ''}" data-tier="${j}">
                <em>${esc(t('steps.yours'))}</em>
                <b>${price ? nf(price) : '—'}</b>
                <i style="height:${price ? Math.max(8, Math.round((price / max) * STAIR_PX)) : 4}px"></i>
                <small>${TIER_LABELS[j]}</small>
              </div>`).join('');
    return `
            <div class="cl-steps__season" data-season="${i}"${i === current ? '' : ' hidden'}>
              <p class="cl-steps__dates">${esc(ranges)}</p>
              <div class="cl-stairs">${bars}
              </div>
              <p class="cl-steps__unit">${esc(t('steps.unit'))}</p>
              <div class="cl-steps__facts">
                ${s.deposit ? `<span>${t('steps.deposit', { amount: `<b>${thb(s.deposit)}</b>` })}</span>` : ''}
                <span>${t('steps.delivery', { price: `<b>${thb(deliveryThb())}</b>` })}</span>
              </div>
            </div>`;
  }).join('');
  return `
          <div class="cl-steps">
            <div class="cl-steps__head"><h3>${esc(t('steps.title'))}</h3><span>${esc(t('steps.lead'))}</span></div>
            <div class="cl-chips" role="group" aria-label="${esc(t('steps.seasons'))}">${chips}</div>${seasons}
          </div>`;
}

/**
 * Цена на ваши даты: слева «ступени» сезона, справа карточка расчёта — даты, итог, сезоны
 * по дням, доставка (привезти / забрать, за каждую поездку), залог, «Забронировать на эти даты».
 * Считает сервер тем же кодом, что калькулятор портала (GET /api/public/quote, site.js).
 */
function priceBlock(ctx, item, tariffs) {
  const { t } = ctx;
  if (!tariffs.length) return `<p class="cl-muted">${esc(t('model.noPrices'))}</p>`;
  // Без скрипта и до первого расчёта: получение завтра, неделя (как в окне брони)
  const from = addDaysIso(todayIso(), 1);
  const days = 8;
  const current = Math.max(0, tariffs.findIndex((s) => s.ranges.some((r) => inRange(from.slice(5), r))));
  const trip = `<b>+${thb(deliveryThb())}</b>`;
  return `
        <div class="cl-calc" data-calc data-model="${esc(item.model)}" data-type="${esc(item.type)}" data-delivery="${deliveryThb()}">
          ${stepsBlock(ctx, tariffs, current, tierIndex(days))}
          <form class="cl-calc__box" novalidate>
            <div class="cl-calc__dates">
              <label><span>${esc(t('search.pickup'))}</span><input type="date" name="from" required /></label>
              <label><span>${esc(t('search.return'))}</span><input type="date" name="to" required /></label>
            </div>
            <p class="cl-calc__hint">${esc(t('calc.hours'))}</p>
            <div class="cl-calc__out" aria-live="polite"></div>
            <label class="cl-calc__opt"><input type="checkbox" name="deliverTo" /><span>${esc(t('calc.deliverTo'))}</span>${trip}</label>
            <label class="cl-calc__opt"><input type="checkbox" name="deliverBack" /><span>${esc(t('calc.deliverBack'))}</span>${trip}</label>
            <p class="cl-calc__hint">${t('calc.deliverNote', { over: `<b>${thb(deliveryPrices().overtime)}</b>` })}</p>
            <p class="cl-calc__deposit" hidden></p>
            <button class="cl-btn cl-calc__book" type="button" data-book="${esc(item.model)}" data-type="${esc(item.type)}">${esc(t('calc.book'))}</button>
          </form>
        </div>
        <p class="cl-muted cl-calc__note">${esc(t('calc.note'))}</p>`;
}

export function renderModel(ctx, data, item, tariffs) {
  const { brand, lang, t } = ctx;
  const type = item.type;
  const { brand: make, name } = splitName(item.model);
  const others = data.models.filter((m) => m.type === type && m.model !== item.model && !m.soldOut);
  const story = storyOf(ctx, item.slug);
  const top = story ? `${storyHero(ctx, item, story, { hasPrices: tariffs.length > 0, similarId: others.length ? SECTION_ID[type] : null })}
${storyBlocks(story)}` : `
    <section class="cl-section cl-page">
      <div class="cl-wrap">
        ${crumbs(ctx, modelCrumbs(ctx, item))}
        <div class="cl-model">
          ${galleryBlock(ctx, item, { frame: 'cl-model__media', photoClass: 'is-photo' })}
          <div class="cl-model__info" data-reveal>
            <h1><b>${esc(make)}</b>${name ? ` <span>${esc(name)}</span>` : ''}</h1>
            ${item.soldOut
              ? `<div class="cl-model__soldout"><b>${esc(t('model.soldOut'))}</b><p>${esc(t('model.soldOutText'))}</p></div>`
              : `<p class="cl-model__from">${item.priceFrom ? esc(t('cl.from', { price: baht(item.priceFrom) })) : esc(t('card.ask'))}${tariffs.length ? ` <a class="cl-model__calc" href="#prices">${esc(t('calc.jump'))}</a>` : ''}</p>`}
            ${descOf(ctx, item) ? `<p class="cl-model__spec">${ICON_SPEC}<span>${esc(descOf(ctx, item))}</span></p>` : ''}
            <p class="cl-model__lead">${esc(t(`model.lead.${type}`, { model: item.model }))}</p>
            <div class="cl-model__actions">
              ${item.soldOut && others.length
                ? `<a class="cl-btn cl-btn--red cl-btn--big" href="#${SECTION_ID[type]}">${esc(t('model.similar'))}</a>`
                : item.soldOut ? '' : `<button class="cl-btn cl-btn--red cl-btn--big" type="button" data-book="${esc(item.model)}" data-type="${esc(type)}">${esc(t('card.book'))}</button>`}
              <a class="cl-btn cl-btn--tg cl-btn--big" href="${tgLink(brand)}" target="_blank" rel="noopener">${icon('tg', 22)}Telegram</a>
              <a class="cl-btn cl-btn--wa2 cl-btn--big" href="${esc(waLink(brand, t('wa.model', { model: item.model })))}" target="_blank" rel="noopener">${icon('wa', 22)}What'sApp</a>
            </div>
          </div>
        </div>
      </div>
    </section>`;
  const main = `${top}

${item.soldOut ? '' : `
    <section class="cl-section" id="prices">
      <div class="cl-wrap">
        <div class="cl-head" data-reveal><h2>${esc(t('calc.title'))}</h2></div>
        ${priceBlock(ctx, item, tariffs)}
      </div>
    </section>`}
${story ? storyDetails(ctx, story, data.models) : ''}
${terms(ctx)}
${others.length ? `
    <section class="cl-section" id="${SECTION_ID[type]}">
      <div class="cl-wrap">
        <div class="cl-head" data-reveal><h2>${esc(t('model.more'))}</h2></div>
        ${slider(ctx, others, data)}
        <a class="cl-more" href="${pagePath(lang, { kind: 'category', type })}">${esc(t(`more.${CATEGORY_BY_TYPE[type]}`))}</a>
      </div>
    </section>` : ''}
${contact(ctx)}`;
  const meta = modelMeta(ctx, item);
  if (story) meta.ld.push(storyLd(story));
  return layout(ctx, meta, main);
}

export function renderNotFound(ctx) {
  const { lang, t } = ctx;
  const main = `
    <section class="cl-section cl-page">
      <div class="cl-wrap cl-head">
        <p class="cl-muted" data-not-found>404</p>
        <h1>${esc(t('nf.title'))}</h1>
        <p>${esc(t('nf.text'))}</p>
        <div class="cl-hero__ctas">
          <a class="cl-btn cl-btn--red" href="${pagePath(lang, { kind: 'home' })}">${esc(t('nf.home'))}</a>
          ${NAV_ORDER.map((type) => `<a class="cl-btn cl-btn--dark" href="${pagePath(lang, { kind: 'category', type })}">${esc(t(NAV_KEY[type]))}</a>`).join('\n          ')}
        </div>
      </div>
    </section>
${contact(ctx)}`;
  return layout(ctx, notFoundMeta(ctx), main);
}

