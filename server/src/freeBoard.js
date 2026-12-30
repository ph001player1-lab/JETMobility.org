/**
 * «🔎 Что свободно на даты» — подбор как на сайте, но в портале (решение владельца 30.12, #767):
 * «Кабинет» агента, «Прайс» сотрудников и гостя. Даты → все модели: цена за срок и в сутки, залог,
 * сколько штук свободно; занятые — с какого дня освободятся. Тип и бюджет отбирает браузер.
 *
 * Кто что видит:
 * - агент и партнёр (и админ в просмотре кабинета) — то же, что клиент на сайте, и личную ссылку для
 *   текста клиенту. Госномеров нет, про чужих клиентов и брони — тоже;
 * - сотрудник с «Прайсом» или «Парком» — ещё и номера свободных машин;
 * - гость — только смотрит: без номеров, брони и ссылок.
 * vehicleId (для кнопки «Забронировать») — только тому, кому можно бронировать.
 */

import { HttpError, sendJson } from './http.js';
import { can, canAny, isExternal, isGuest } from './roles.js';
import { mayKind } from './opPerms.js';
import { cabinetSource } from './agent.js';
import { sourceById, sourceLinks } from './marketing.js';
import { dateBoard } from './fleet.js';
import { getCatalog } from './publicApi.js';
import { todayIso } from './dates.js';

const MAX_DAYS = 365;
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

/** GET /api/staff/free?from=&to=[&cab=1[&source=]] */
export async function freeBoard(staff, req, res, url) {
  const view = viewOf(staff, url);
  const from = String(url.searchParams.get('from') || '');
  const to = String(url.searchParams.get('to') || '');
  if (!isDay(from) || !isDay(to) || to <= from) throw new HttpError(400, 'bad_dates');
  if (from < todayIso()) throw new HttpError(400, 'date_past');
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  if (days > MAX_DAYS + 1) throw new HttpError(400, 'too_long');

  const [rows, catalog] = await Promise.all([dateBoard(from, to, { staff: view.staffView }), getCatalog().catch(() => ({ models: [] }))]);
  const photos = new Map(catalog.models.map((m) => [m.model, m.gallery?.[0]?.thumb || m.photo || '']));
  sendJson(res, 200, {
    from, to, days,
    link: view.source ? sourceLinks(view.source).site || null : null,
    models: rows.map((r) => ({
      model: r.model, type: r.type, photo: photos.get(r.model) || '',
      total: r.price?.total || null, perDay: r.price?.perDay || null, fromPerDay: r.price?.fromPerDay || null, deposit: r.price?.deposit || 0,
      free: r.units.length, count: r.count, freeFrom: r.freeFrom,
      ...(view.book && r.units.length ? { vehicleId: r.units[0].id } : {}),
      ...(view.staffView ? { plates: r.units.map((u) => ({ id: u.id, plate: u.plate })) } : {})
    }))
  });
}
