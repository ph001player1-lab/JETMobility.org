/**
 * ============================================================================
 * Открытое API для сайта (jetmobility.org, kokoncar.com)
 * ============================================================================
 *   GET  /api/public/catalog                         — модели, цены, фото,
 *                                                     свободна ли сейчас
 *   GET  /api/public/availability?type=&from=&to=   — что свободно на даты (и что занято — «свободен с»);
 *                                                     цены на даты — по ним сайт фильтрует «💰 Ваш бюджет»
 *   GET  /api/public/quote?model=&from=&to=          — расчёт цены модели на даты
 *                                                     (карточка на странице модели)
 *   POST /api/public/request                         — заявка с сайта без бота (kokoncar); на jetmobility.org — только WhatsApp и Telegram
 *                                                     (уходит в рабочую группу)
 *   POST /api/public/draft                           — бронь через WhatsApp / Telegram:
 *                                                     черновик под кодом (siteDrafts.js)
 *   POST /api/public/hit                             — счётчик kokoncar.com (сайт на Wix):
 *                                                     открытия страниц и нажатия кнопок связи
 *   GET  /api/public/board                           — табло для телевизора в офисе (/tv, monitor.js)
 *   GET  /api/public/tv, /api/public/tv/file?f=      — ролик, музыка и фото для него, раз в сутки не больше потолка (tvMedia.js)
 * Госномера и количество единиц наружу не отдаём (кроме табло: там госномера разрешил владелец).
 * ============================================================================
 */

import { publicSign } from './documents.js';
import { HttpError, sendJson, readJson, readBody, clientIp, rateLimiter } from './http.js';
import { config } from './config.js';
import { recordHit } from './siteStats.js';
import { bangkokDay } from './util.js';
import { findAvailableModels, busyModels, budgetModels, getFleet, sheetsEnabled, portalSnapshotNow, wantedModelOffer, plateKey, clientHiddenPlates } from './fleet.js';
import { isPaused } from './saleStop.js';
import { quoteDetail, seasonFor } from './pricing.js';
import { seasonLook } from './site/data.js';
import { soldList } from './sold.js';
import { sourceByCode, countVisit, resolveSiteRefs } from './marketing.js';
import { placeSiteRequest, attachCombo } from './requestMerge.js';
import { isDraftCode, saveDraft } from './siteDrafts.js';
import { comboPlan, comboOf, comboPlates } from './combo.js';
import { todayIso } from './dates.js';
import { VEHICLE_TYPES } from './format.js';
import { LANGUAGES } from './i18n.js';
import { isValidEmail } from './staffUsers.js';
import { slugify, TYPE_ORDER } from './site/urls.js';
import { brandForHost } from './site/brands.js';
import { withStories } from './site/stories.js';
import { safePhoto, photoExists, thumbOf, parseGallery, MAX_GALLERY } from './photos.js';
// Доставка по Пхукету за одну поездку (привезти или забрать) — «Настройки» → «📚 База знаний»
import { deliveryThb, deliveryPrices } from './kb.js';
import { tvListRoute, tvFileRoute } from './tvMedia.js';

const CATALOG_CACHE_MS = 60 * 1000;
const AVAILABILITY_CACHE_MS = 2 * 60 * 1000;
const MAX_RENTAL_DAYS = 365;

const availabilityLimiter = rateLimiter(60 * 1000, 30);
// Калькулятор на странице модели пересчитывает при каждой смене дат
const quoteLimiter = rateLimiter(60 * 1000, 60);
const requestLimiter = rateLimiter(60 * 60 * 1000, 5);
// С одного номера телефона — не больше 3 заявок в час (с любых адресов)
const phoneLimiter = rateLimiter(60 * 60 * 1000, 3);
// Форму заполнили быстрее 2 секунд — так отправляет робот; человек просто нажмёт ещё раз
const MIN_FILL_MS = 2000;
const visitLimiter = rateLimiter(60 * 60 * 1000, 60);
// Черновики брони для WhatsApp / Telegram: с одного адреса — не больше 30 в час (без контактов, заявку не создают)
const draftLimiter = rateLimiter(60 * 60 * 1000, 30);
// Домены сайтов: по ним заявка без реферального кода относится к своему сайту
const SITE_HOSTS = ['jetmobility.org', 'kokoncar.com'];
const siteHostOf = (req) => {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '');
  return SITE_HOSTS.includes(host) ? host : null;
};

let catalogCache = null;
const availabilityCache = new Map();

const DESCRIPTION_LANGS = ['en', 'ru', 'th', 'zh'];

/**
 * Описание на каждом языке сайта. Нет перевода — показываем английское,
 * а если и его нет — любое заполненное.
 */
function descriptionsFor(entry) {
  const own = entry.descriptions || { en: entry.description };
  const any = DESCRIPTION_LANGS.map((l) => own[l]).find(Boolean) || '';
  return Object.fromEntries(DESCRIPTION_LANGS.map((l) => [l, own[l] || own.en || any]));
}

async function buildCatalog() {
  if (!sheetsEnabled) return { updatedAt: null, models: [] };
  const { units, catalog, soldUnits = [] } = await getFleet();
  // «Свободно сейчас» — по статусам портала
  const snapshot = portalSnapshotNow();

  const unitCount = new Map();
  for (const unit of units) if (unit.model) unitCount.set(unit.model, (unitCount.get(unit.model) || 0) + 1);
  // Модели, все машины которых проданы: страница остаётся с надписью «нет в наличии»
  const soldModels = new Set([...soldUnits.map((u) => u.model), ...soldList().map((r) => r.model)].filter((m) => m && !unitCount.get(m)));
  const freeNow = new Map();
  // Карточки «нет в Автопрокате» сайт свободными не считает (fleet.js clientHiddenPlates)
  const hidden = await clientHiddenPlates(units);
  for (const car of snapshot?.cars || []) {
    if (car.model && car.status === 'free' && !hidden.has(plateKey(car.plate))) freeNow.set(car.model, (freeNow.get(car.model) || 0) + 1);
  }

  const models = [];
  for (const [model, entry] of catalog) {
    // Снята с продажи без даты (saleStop.js) — как проданная: в списках её нет, страница говорит «сейчас нет в наличии»
    const soldOut = soldModels.has(model) || isPaused(model);
    if ((!unitCount.get(model) && !soldOut) || !entry.type) continue;
    const tiers = [entry.pricePerDay, entry.pricePerDayWeek, entry.pricePerDayMonth].filter(Boolean);
    // Удалённые с сервера файлы не показываем; нет главного фото — берём первое из галереи
    const gallery = parseGallery(entry.gallery).filter(photoExists);
    const main = safePhoto(entry.photo);
    const photo = photoExists(main) ? main : gallery[0] || '';
    models.push({
      model,
      slug: slugify(model),
      type: entry.type,
      priceFrom: entry.priceFrom || (tiers.length ? Math.min(...tiers) : null),
      perDay: entry.pricePerDay,
      perDayWeek: entry.pricePerDayWeek,
      perDayMonth: entry.pricePerDayMonth,
      deposit: entry.deposit,
      descriptions: descriptionsFor(entry),
      description: descriptionsFor(entry).en,
      photo,
      // Кадры карусели на странице модели: главное фото, затем галерея
      gallery: [photo, ...gallery.filter((src) => src !== photo)].filter(Boolean).slice(0, MAX_GALLERY + 1)
        .map((src) => ({ src, thumb: thumbOf(src) })),
      // null — данных из Автопроката пока нет
      availableNow: soldOut ? false : snapshot ? (freeNow.get(model) || 0) > 0 : null,
      ...(soldOut ? { soldOut: true } : {})
    });
  }

  models.sort((a, b) =>
    TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type)
    || (a.priceFrom || Infinity) - (b.priceFrom || Infinity)
    || a.model.localeCompare(b.model));
  return { updatedAt: snapshot?.updatedAt || null, models };
}

/** Сбросить кэш каталога (после правки фото или описания) */
export function resetCatalog() {
  catalogCache = null;
}

/** Версия каталога: меняется при каждой пересборке — по ней обновляются страницы сайта */
export function catalogVersion() {
  return catalogCache?.at || 0;
}

/** Каталог для API и страниц сайта (кэш на минуту) */
export async function getCatalog() {
  if (!catalogCache || Date.now() - catalogCache.at > CATALOG_CACHE_MS) {
    catalogCache = { at: Date.now(), data: await buildCatalog() };
  }
  return catalogCache.data;
}

async function catalog(req, res) {
  // Окну брони проданные модели не нужны (их страницы сайт показывает сам)
  const data = await getCatalog();
  const models = data.models.filter((m) => !m.soldOut);
  sendJson(res, 200, { ...data, models: brandForHost(req.headers.host)?.stories ? withStories(models) : models }, { 'Cache-Control': 'public, max-age=60', Vary: 'Host' });
}

function isIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Проверка дат аренды; возвращает число суток — все дни по календарю (с 28 по 30 — 3) */
function checkDates(from, to) {
  if (!isIsoDate(from) || !isIsoDate(to)) throw new HttpError(400, 'invalid_dates');
  if (from < todayIso()) throw new HttpError(400, 'date_past');
  const diff = Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
  if (diff < 1) throw new HttpError(400, 'date_order');
  if (diff > MAX_RENTAL_DAYS) throw new HttpError(400, 'too_long');
  return diff + 1;
}

async function availableOptions(type, from, to) {
  const key = `${type}|${from}|${to}`;
  const cached = availabilityCache.get(key);
  if (cached && Date.now() - cached.at < AVAILABILITY_CACHE_MS) return cached.options;
  const options = sheetsEnabled ? await findAvailableModels(type, from, to) : [];
  availabilityCache.set(key, { at: Date.now(), options, busy: null });
  if (availabilityCache.size > 500) {
    for (const [k, v] of availabilityCache) if (Date.now() - v.at > AVAILABILITY_CACHE_MS) availabilityCache.delete(k);
  }
  return options;
}

/**
 * Занятые на даты модели (под свободными на сайте) — в том же кэше, что и свободные.
 * С ценой на эти даты: фильтр «💰 Ваш бюджет» отбирает и занятые
 */
async function busyOptions(type, from, to, options) {
  const entry = availabilityCache.get(`${type}|${from}|${to}`);
  if (entry?.busy) return entry.busy;
  const list = sheetsEnabled ? await busyModels(type, from, to, options.map((o) => o.model)) : [];
  const prices = new Map((sheetsEnabled ? await budgetModels(from, to, { type }).catch(() => []) : []).map((m) => [m.model, m]));
  const busy = list.map((b) => {
    const p = prices.get(b.model);
    return p ? { ...b, price: { total: p.total, perDay: p.perDay } } : b;
  });
  if (entry) entry.busy = busy;
  return busy;
}

/** План комбо для сайта (те же правила, что у бота); ошибка расчёта — без комбо */
async function siteComboPlan(model, from, to, type) {
  if (!sheetsEnabled) return null;
  return comboPlan(model, from, to, { vehicleType: type }).catch((err) => {
    console.error('Site combo failed:', err.message);
    return null;
  });
}

/** Комбо без госномеров — для страницы сайта */
const publicCombo = (c) => ({
  model: c.model, days: c.days, wantedDays: c.wantedDays, sameModel: Boolean(c.sameModel), total: c.total || null, deposit: c.deposit || null,
  segments: c.segments.map((x) => ({ from: x.from, to: x.to, days: x.days, model: x.model, wanted: Boolean(x.wanted), total: x.total || null }))
});

/**
 * Клиент отметил на сайте «Бронировать комбо»: план считаем заново на сервере (сайту не верим),
 * только если модель не свободна на весь срок. null — комбо нет
 */
async function chosenCombo(body, type, model, match) {
  if (!body.combo || match || !type || !model) return null;
  return comboOf(await siteComboPlan(model, body.from, body.to, type));
}

async function availability(req, res, url) {
  const type = url.searchParams.get('type');
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  if (!VEHICLE_TYPES[type]) throw new HttpError(400, 'invalid_type');
  const days = checkDates(from, to);
  if (!availabilityLimiter.hit(clientIp(req))) throw new HttpError(429, 'too_many_requests');

  const options = await availableOptions(type, from, to);
  // Модель из окна бронирования не свободна на весь срок: сколько дней свободна и похожие варианты
  const model = String(url.searchParams.get('model') || '').trim().slice(0, 80);
  let wanted = null;
  if (model && !options.some((o) => o.model === model)) {
    try {
      const w = await wantedModelOffer(model, from, to, type);
      wanted = { model, days: w.days, freeDays: w.freeDays, partial: w.partial, ranges: w.ranges, similar: w.similar.map((o) => ({ model: o.model, price: o.price || null })) };
      // Комбо: модель свободна часть срока (от трети) — эти дни и замена на остальные (combo.js).
      // Госномера сайту не отдаём: только модели, даты и цены кусков
      const combo = await siteComboPlan(model, from, to, type);
      if (combo) wanted.combo = publicCombo(combo);
    } catch (err) {
      console.error('Wanted model check failed:', err.message);
    }
  }
  sendJson(res, 200, {
    type,
    from,
    to,
    days,
    models: options.map((o) => ({ model: o.model, price: o.price || null })),
    // Занятые на эти даты: сайт показывает их ниже — «свободен с …»
    busy: await busyOptions(type, from, to, options).catch((err) => { console.error('Busy models failed:', err.message); return []; }),
    ...(wanted ? { wanted } : {})
  });
}

/**
 * Расчёт модели на даты для калькулятора сайта — тот же код, что у калькулятора портала
 * (quoteDetail): ступень по всей длине, каждый день — по своему сезону, залог — по дню выдачи.
 * Модель свободна — считаем по самой дешёвой свободной единице (как в подборе и заявке),
 * занята — по самой дешёвой из всех и free: false. Госномера наружу не отдаём.
 */
async function quote(req, res, url) {
  const model = String(url.searchParams.get('model') || '').trim().slice(0, 80);
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  const days = checkDates(from, to);
  if (!quoteLimiter.hit(clientIp(req))) throw new HttpError(429, 'too_many_requests');
  const { units, pricing } = await getFleet();
  const mine = model ? units.filter((u) => u.model === model) : [];
  if (!mine.length) throw new HttpError(404, 'unknown_model');
  const options = await availableOptions(mine[0].type, from, to).catch(() => []);
  const option = options.find((o) => o.model === model);
  const plates = option?.freePlates?.length ? option.freePlates : mine.map((u) => u.plate);
  const best = plates.map((p) => quoteDetail(pricing, plateKey(p), from, to)).filter(Boolean).sort((a, b) => a.total - b.total)[0] || null;
  const look = seasonLook();
  sendJson(res, 200, {
    model,
    from,
    to,
    days,
    free: Boolean(option),
    // Сезон дня выдачи — его «ступени» показывает страница
    season: seasonFor(pricing, from)?.name || null,
    delivery: deliveryThb(),
    quote: best ? {
      tier: best.tier,
      total: best.total,
      perDay: best.perDay,
      deposit: best.deposit,
      parts: best.parts.map((p) => ({ name: p.season, ...look(p.season, p.seasonId), from: p.from, to: p.to, days: p.days, price: p.price, sum: p.sum }))
    } : null
  });
}

const cleanText = (value, max) => String(value ?? '').replace(/[\u0000-\u0009\u000b-\u001f]/g, '').trim().slice(0, max);

async function createSiteRequest(req, res) {
  const body = await readJson(req);
  // Скрытое поле-ловушка: люди его не видят, боты заполняют
  if (body.website) return sendJson(res, 200, { ok: true });
  // Сайт с ботом: заявка — только сообщением в WhatsApp или Telegram. Один телефон не принимаем: писать
  // такому клиенту первыми нельзя, а через форму шёл спам (решение владельца 01.01.2027)
  if (brandForHost(req.headers.host)?.whatsappBot) throw new HttpError(400, 'messenger_only');

  const name = cleanText(body.name, 80);
  const phone = cleanText(body.phone, 30);
  const email = cleanText(body.email, 200);
  const message = cleanText(body.message, 1000);
  const model = cleanText(body.model, 80) || null;
  const type = body.type ? String(body.type) : null;
  const digits = phone.replace(/\D/g, '');

  if (!name) throw new HttpError(400, 'name_required');
  if (digits.length < 7 || digits.length > 15) throw new HttpError(400, 'invalid_phone');
  if (email && !isValidEmail(email)) throw new HttpError(400, 'invalid_email');
  if (type && !VEHICLE_TYPES[type]) throw new HttpError(400, 'invalid_type');
  const hasDates = Boolean(body.from || body.to);
  if (hasDates) checkDates(body.from, body.to);
  if (!hasDates && !message && !model) throw new HttpError(400, 'message_required');
  // Время заполнения присылает сайт (site.js); старые открытые страницы его не знают — пропускаем
  const fillMs = Number(body.ms);
  if (body.ms != null && Number.isFinite(fillMs) && fillMs < MIN_FILL_MS) throw new HttpError(400, 'too_fast');
  if (!requestLimiter.hit(clientIp(req))) throw new HttpError(429, 'too_many_requests');
  if (!phoneLimiter.hit(digits)) throw new HttpError(429, 'too_many_requests');

  // Оценка и свободные госномера — для карточки в рабочей группе
  let estimateThb = null;
  let freeUnits = null;
  let combo = null;
  if (type && model && hasDates) {
    const match = (await availableOptions(type, body.from, body.to).catch(() => [])).find((o) => o.model === model);
    estimateThb = match?.price?.total || null;
    freeUnits = match?.freePlates?.join(', ') || null;
    // Комбо с сайта: куски по датам — в заявку (как у бота), цена — сумма кусков
    combo = await chosenCombo(body, type, model, match);
    if (combo) {
      estimateThb = combo.total || null;
      freeUnits = comboPlates(combo) || null;
    }
  }

  const { deliveryNote } = deliveryOf(body);
  // Адрес доставки (отель или адрес) — отдельной строкой «📍 Адрес доставки» в карточке.
  // Клиент указал адрес — значит, хочет доставку, даже если в калькуляторе её не отметил
  const stay = String(body.stay || '').trim().slice(0, 200);

  // Тот же клиент (телефон) уже прислал эту бронь — дописываем в открытую заявку, новой карточки нет
  const placed = await placeSiteRequest({ channel: 'site', phone }, {
    channel: 'site',
    clientName: name,
    clientPhone: phone,
    vehicleType: type,
    dateFrom: hasDates ? body.from : null,
    dateTo: hasDates ? body.to : null,
    model,
    estimateThb,
    freeUnits,
    comment: [message, email && `email: ${email}`].filter(Boolean).join('\n') || null,
    stay: stay || null,
    handover: deliveryNote || stay ? 'delivery' : null,
    handoverTime: deliveryNote,
    lang: LANGUAGES[body.lang] ? body.lang : null,
    // Реферальный код (ссылка ?ref=… агента, рекламы, соцсети) и домен сайта
    // (сайт присылает все запомненные коды; агент важнее рекламы, срок — из настроек «Маркетинга»)
    sourceRef: resolveSiteRefs(body.refs) || activeCode(body.ref),
    siteHost: siteHostOf(req)
  });
  attachCombo(placed.request, combo);
  await placed.post();
  sendJson(res, 200, { ok: true, id: placed.request.id });
}

/**
 * Доставка из калькулятора сайта: привезти и/или забрать (за каждую поездку — цена из настроек).
 * В заявке — строкой «🚚 Доставка: …» (как у бота), а не в комментарии
 */
function deliveryOf(body) {
  const trips = Array.isArray(body.delivery) ? [...new Set(body.delivery.filter((d) => d === 'to' || d === 'back'))] : [];
  const deliveryNote = trips.length
    ? `${trips.map((d) => (d === 'to' ? 'привезти' : 'забрать в конце')).join(' и ')} (+${new Intl.NumberFormat('ru-RU').format(trips.length * deliveryThb())} ฿`
      + ` с 11:00 до 18:00; в другое время — ${new Intl.NumberFormat('ru-RU').format(deliveryPrices().overtime)} ฿ за поездку)`
    : null;
  return { trips, deliveryNote };
}

/**
 * POST /api/public/draft { code, via: 'wa'|'tg', type, model, from, to, delivery, stay, message, lang, refs }
 * Бронь с сайта через WhatsApp или Telegram (siteDrafts.js): черновик под кодом, который сайт сам придумал
 * и уже вставил в ссылку мессенджера. Контактов нет — заявку создаст бот, когда клиент пришлёт код.
 */
async function createSiteDraft(req, res) {
  const body = await readJson(req);
  if (body.website) return sendJson(res, 200, { ok: true });
  const code = String(body.code || '').toUpperCase();
  if (!isDraftCode(code)) throw new HttpError(400, 'invalid_code');
  const via = body.via === 'tg' ? 'tg' : 'wa';
  const lang = LANGUAGES[body.lang] ? body.lang : null;
  const sourceRef = resolveSiteRefs(body.refs) || activeCode(body.ref);
  // Вопрос из формы «Связаться с нами» → Telegram: бот получит его текст как первое сообщение клиента
  if (body.kind === 'question') {
    const message = cleanText(body.message, 1000);
    if (!message) throw new HttpError(400, 'message_required');
    if (!draftLimiter.hit(clientIp(req))) throw new HttpError(429, 'too_many_requests');
    saveDraft(code, { kind: 'question', message, lang, sourceRef, host: siteHostOf(req) }, via);
    return sendJson(res, 200, { ok: true, code });
  }
  const type = body.type ? String(body.type) : null;
  const model = cleanText(body.model, 80) || null;
  if (!type || !VEHICLE_TYPES[type] || !model) throw new HttpError(400, 'invalid_type');
  checkDates(body.from, body.to);
  if (!draftLimiter.hit(clientIp(req))) throw new HttpError(429, 'too_many_requests');
  const match = (await availableOptions(type, body.from, body.to).catch(() => [])).find((o) => o.model === model);
  const combo = await chosenCombo(body, type, model, match);
  const { trips, deliveryNote } = deliveryOf(body);
  const stay = String(body.stay || '').trim().slice(0, 200) || null;
  saveDraft(code, {
    type, model, from: body.from, to: body.to, delivery: trips, stay,
    message: cleanText(body.message, 1000) || null,
    lang,
    sourceRef,
    host: siteHostOf(req),
    estimateThb: combo?.total || match?.price?.total || null,
    freeUnits: (combo ? comboPlates(combo) : match?.freePlates?.join(', ')) || null,
    // Комбо (клиент отметил на сайте): бот по коду положит его в заявку
    ...(combo ? { combo } : {}),
    handover: (deliveryNote || stay) ? 'delivery' : null,
    handoverTime: deliveryNote
  }, via);
  return sendJson(res, 200, { ok: true, code });
}

/** Код из заявки сайта (?ref= или короткий) → внутренний код включённого источника */
function activeCode(ref) {
  const s = ref ? sourceByCode(String(ref).slice(0, 24)) : null;
  return s?.active ? s.code : null;
}

/** POST /api/public/visit { ref } — переход по реферальной ссылке (сайт шлёт один раз за посещение) */
async function visit(req, res) {
  const body = await readJson(req).catch(() => ({}));
  if (!visitLimiter.hit(clientIp(req))) throw new HttpError(429, 'too_many_requests');
  sendJson(res, 200, { ok: countVisit(String(body.ref || '').slice(0, 24)) });
}

/**
 * GET /api/public/short?codes=a,b — короткие коды вместо прежних. Браузер клиента мог запомнить старый код
 * (?ref=phuketnick) — чтобы имя агента не попало в сообщение WhatsApp, сайт меняет его на короткий
 */
function shortCodes(req, res, url) {
  if (!visitLimiter.hit(clientIp(req))) throw new HttpError(429, 'too_many_requests');
  const out = {};
  for (const c of String(url.searchParams.get('codes') || '').toLowerCase().split(',').slice(0, 10)) {
    const s = /^[a-z0-9_-]{3,24}$/.test(c) ? sourceByCode(c) : null;
    if (s?.active && s.short) out[c] = s.short;
  }
  res.setHeader('Cache-Control', 'no-store');
  sendJson(res, 200, { ok: true, short: out });
}

// Счётчик kokoncar.com: с одного адреса — не больше 400 событий в час (лишние молча не считаем)
const hitLimiter = rateLimiter(60 * 60 * 1000, 400);
const MAX_HIT_BYTES = 2048;
const originHost = (origin) => {
  try { return new URL(String(origin)).hostname.toLowerCase(); } catch { return ''; }
};

/**
 * POST /api/public/hit { e: 'view' | 'click' | 'seen', p, r, q, f, t } — счётчик сайтов.
 * kokoncar.com — сайт на Wix, скрипт добавлен в «Настройки» → «Свой код»; шлёт
 * navigator.sendBeacon (text/plain, без предзапроса CORS): страницы и нажатия.
 * jetmobility.org — только «seen» из site.js: страница открылась у человека
 * (страницы там считает журнал Caddy). Принимаем только со своих сайтов (Origin).
 * Ответ всегда 204: скрипту ответ не нужен, а постороннему — нечего узнавать.
 */
async function siteHit(req, res) {
  const origin = originHost(req.headers.origin);
  const site = config.site.kokonHosts.includes(origin) ? 'kokoncar.com' : config.site.jetmobilityHosts.includes(origin) ? 'jetmobility.org' : null;
  let body = null;
  try {
    body = JSON.parse((await readBody(req, MAX_HIT_BYTES)).toString('utf8'));
  } catch { /* пусто или не JSON — не считаем */ }
  const ip = clientIp(req);
  const okEvent = site === 'kokoncar.com' ? ['view', 'click', 'seen'] : ['seen'];
  if (site && body && typeof body === 'object' && !Array.isArray(body) && okEvent.includes(body.e) && hitLimiter.hit(ip)) {
    const view = body.e === 'view';
    recordHit({
      site, ip, event: body.e,
      path: body.p, ref: body.r, query: body.q, first: Boolean(body.f), target: String(body.t || ''),
      ua: String(req.headers['user-agent'] || ''), at: Date.now()
    }, bangkokDay());
    // Ссылка с кодом источника (?ref=…) — как переход на jetmobility.org (POST /api/public/visit)
    const code = view && body.f ? new URLSearchParams(String(body.q || '').slice(0, 400)).get('ref') : null;
    if (code && visitLimiter.hit(ip)) countVisit(code.slice(0, 24));
  }
  if (!res.headersSent) {
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
  }
}

const ROUTES = {
  // Табло в офис: модуль берёт данные из портала — подключаем при первом обращении, чтобы не замыкать импорт
  'GET /api/public/board': async (req, res) => (await import('./monitor.js')).boardRoute(req, res),
  'GET /api/public/tv': tvListRoute,
  'GET /api/public/tv/file': tvFileRoute,
  // Подпись документа клиентом по ссылке (documents.js)
  'POST /api/public/sign': (req, res) => publicSign(req, res),
  'POST /api/public/visit': visit,
  'GET /api/public/short': shortCodes,
  'POST /api/public/hit': siteHit,
  'GET /api/public/catalog': catalog,
  'GET /api/public/availability': availability,
  'GET /api/public/quote': quote,
  'POST /api/public/request': createSiteRequest,
  'POST /api/public/draft': createSiteDraft
};

export function publicRoute(method, pathname) {
  return ROUTES[`${method} ${pathname}`] || null;
}
