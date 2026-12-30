/**
 * «🔎 Что свободно на даты» — подбор как на сайте, но в портале (решение владельца 30.12, #767):
 * «Кабинет» агента, «Прайс» сотрудников и гостя. Даты → все модели: цена за срок и в сутки, залог,
 * сколько штук свободно; занятые — с какого дня освободятся. Тип и бюджет отбирает браузер.
 * У каждой машины модели — календарь: выбранные даты и неделя до и после (window, units[].spans).
 * Срок на стыке сезонов — отрезки с ценой дня и суммой (seasons, models[].parts), как в калькуляторе сайта.
 * У занятой модели — ближайшие даты того же срока, когда она свободна (near), и комбо (combo.js), если есть.
 *
 * Кто что видит:
 * - агент и партнёр (и админ в просмотре кабинета) — то же, что клиент на сайте, и личную ссылку для
 *   текста клиенту. Госномеров нет, про чужих клиентов и брони — тоже: в календаре только «занята»;
 * - сотрудник с «Прайсом» или «Парком» — ещё и номера машин, и чем занята: аренда, бронь, ремонт;
 * - гость — только смотрит: без номеров, брони и ссылок.
 * Номера машин в базе (для кнопки «Забронировать») — только тому, кому можно бронировать.
 */

import { HttpError, sendJson } from './http.js';
import { can, canAny, isExternal, isGuest } from './roles.js';
import { mayKind } from './opPerms.js';
import { cabinetSource } from './agent.js';
import { sourceById, sourceLinks } from './marketing.js';
import { comboGrid, dateBoard } from './fleet.js';
import { planFrom, COMBO_MIN_DAYS } from './combo.js';
import { busySpans, freeChecker } from './vehicleStatus.js';
import { getCatalog } from './publicApi.js';
import { seasonFor } from './pricing.js';
import { seasonLook } from './site/data.js';
import { todayIso } from './dates.js';

const MAX_DAYS = 365;
// Календарь: столько дней видно до выдачи и после возврата; на столько же ищем ближайшие свободные даты
const AROUND = 7;
// Комбо на срок длиннее не собираем: перебор кусков растёт с квадратом дней, а менять машину раз в месяц незачем
const COMBO_MAX_DAYS = 62;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const daysFrom = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const isDay = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

/** Глазами кого собирать список и чья ссылка в тексте клиенту */
function viewOf(staff, url) {
  // «Кабинет» (cab=1) — всегда как агент, даже если это менеджер со своим кабинетом или просмотр админом
  if (url.searchParams.get('cab') === '1') {
    const { source, preview } = cabinetSource(staff, url);
    return { staffView: false, source, book: !preview && mayKind(staff, 'booking') };
  }
  if (!staff.sourceId && !canAny(staff, ['price.view', 'fleet.view', 'marketing.view', 'access.admin'])) throw new HttpError(403, 'no_section_access');
  if (isGuest(staff)) return { staffView: false, source: null, book: false };
  const staffView = !isExternal(staff) && (can(staff, 'price.view') || can(staff, 'fleet.view'));
  return { staffView, source: !staffView && staff.sourceId ? sourceById(staff.sourceId) : null, book: mayKind(staff, 'booking') };
}

/** Занятые дни для агента и гостя: только «занята», соседние аренды и брони — одним отрезком */
function merged(spans) {
  const out = [];
  for (const [, a, b] of spans) {
    const last = out[out.length - 1];
    if (last && a <= last[2] + 1) last[2] = Math.max(last[2], b);
    else out.push(['busy', a, b]);
  }
  return out;
}

/** Ближайшие даты того же срока, когда свободна хоть одна машина модели: { from, to, shift } или null */
function nearest(cars, from, to, today) {
  const checks = cars.map((x) => freeChecker(x.car));
  for (let k = 1; k <= AROUND; k += 1) {
    for (const shift of [k, -k]) {
      const a = addDays(from, shift);
      const b = addDays(to, shift);
      if (a >= today && checks.some((isFree) => isFree(a, b))) return { from: a, to: b, shift };
    }
  }
  return null;
}

/** Сезоны выбранных дат по порядку: [{ name, color, from, to }]; один сезон — один отрезок */
function seasonsOf(pricing, from, to, colorOf) {
  const out = [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const s = seasonFor(pricing, day);
    if (!s) return [];
    const last = out[out.length - 1];
    if (last && last.id === (s.id ?? s.name)) last.to = day;
    else out.push({ id: s.id ?? s.name, name: s.name, color: colorOf(s.name, s.id ?? null), from: day, to: day });
  }
  return out.map(({ id, ...x }) => x);
}

/** GET /api/staff/free?from=&to=[&cab=1[&source=]] */
export async function freeBoard(staff, req, res, url) {
  const view = viewOf(staff, url);
  const from = String(url.searchParams.get('from') || '');
  const to = String(url.searchParams.get('to') || '');
  if (!isDay(from) || !isDay(to) || to <= from) throw new HttpError(400, 'bad_dates');
  if (from < todayIso()) throw new HttpError(400, 'date_past');
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  if (days > MAX_DAYS + 1) throw new HttpError(400, 'too_long');

  const [grid, catalog] = await Promise.all([comboGrid(from, to, { staff: view.staffView }), getCatalog().catch(() => ({ models: [] }))]);
  const rows = dateBoard(grid, from, to);
  const photos = new Map(catalog.models.map((m) => [m.model, m.gallery?.[0]?.thumb || m.photo || '']));
  const today = todayIso();
  const winFrom = addDays(from, -AROUND) < today ? today : addDays(from, -AROUND);
  const winTo = addDays(to, AROUND);
  const a = daysFrom(winFrom, from);
  const b = daysFrom(winFrom, to);

  /** Машины модели с календарём: свободные (дешёвая первой), потом те, у кого из ваших дней занято меньше */
  const unitsOf = (r) => r.cars.map((x) => {
    const spans = busySpans(x.car, winFrom, winTo, today);
    const taken = spans.reduce((n, [, s, e]) => n + Math.max(0, Math.min(e, b) - Math.max(s, a) + 1), 0);
    return { taken, unit: { free: x.free, spans: view.staffView ? spans : merged(spans),
      ...(view.staffView ? { id: x.unit.id, plate: x.unit.plate } : {}) } };
  }).sort((x, y) => Number(y.unit.free) - Number(x.unit.free) || x.taken - y.taken).map((x) => x.unit);

  const idOf = new Map(grid.units.map((u) => [u.plate, u.id]));
  /** Комбо занятой модели: её дни и замена на остальные — как на сайте и в форме брони */
  const comboOf = (r) => {
    if (r.units.length || days < COMBO_MIN_DAYS || days > COMBO_MAX_DAYS) return null;
    const plan = planFrom(grid, r.model, from, to, { vehicleType: r.type });
    return plan && {
      wantedDays: plan.wantedDays, sameModel: plan.sameModel, total: plan.total, deposit: plan.deposit,
      segments: plan.segments.map((s) => ({ from: s.from, to: s.to, days: s.days, model: s.model, wanted: Boolean(s.wanted), total: s.total || null,
        ...(view.staffView ? { plate: s.plate } : {}), ...(view.book ? { vehicleId: idOf.get(s.plate) } : {}) }))
    };
  };
  const look = seasonLook();
  const colorOf = (name, id) => look(name, id).color;
  // Весь срок в одном сезоне — цена одна, делить нечего
  const partsOf = (price) => (price?.parts?.length > 1
    ? price.parts.map((p) => ({ season: p.season, color: colorOf(p.season, p.seasonId), from: p.from, to: p.to, days: p.days, price: p.price, sum: p.sum })) : null);
  sendJson(res, 200, {
    from, to, days, window: { from: winFrom, to: winTo }, seasons: seasonsOf(grid.pricing, from, to, colorOf),
    link: view.source ? sourceLinks(view.source).site || null : null,
    models: rows.map((r) => ({
      model: r.model, type: r.type, photo: photos.get(r.model) || '',
      total: r.price?.total || null, perDay: r.price?.perDay || null, fromPerDay: r.price?.fromPerDay || null, deposit: r.price?.deposit || 0, parts: partsOf(r.price),
      free: r.units.length, count: r.count, freeFrom: r.freeFrom, units: unitsOf(r),
      ...(r.units.length ? {} : { near: nearest(r.cars, from, to, today), combo: comboOf(r) }),
      ...(view.book && r.units.length ? { vehicleId: r.units[0].id } : {})
    }))
  });
}
