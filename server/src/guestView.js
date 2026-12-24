/**
 * ============================================================================
 * 👀 Роль «Гость»: человек со стороны, только посмотреть (решение владельца 23.12)
 * ============================================================================
 * Видит: «Игру» (карта, техника, фигурки с должностью без имён), «Парк» (модель,
 * номер, год, фото, свободна или занята и до какого числа), «Календарь» занятости
 * и «Прайс» с калькулятором — то, что и так есть на сайте.
 * Не видит: деньги компании, клиентов, заявки, переписки, договоры, ремонты,
 * расходы, страховки, правила и настройки. Менять не может ничего.
 *
 * Запрет — здесь и в requireStaff (staffPortal.js), а не в кнопках портала: гостю
 * открыты только запросы из GUEST_ROUTES. Новый раздел портала для него закрыт сам,
 * пока его не впишут сюда. Права роли в «Доступах» не меняются (access.js).
 * Гость — не сотрудник: его нет в «Персонале», сменах, мотивации и уведомлениях.
 * ============================================================================
 */

const DAY_MS = 86400000;
const BKK_MS = 7 * 3600000;

/** Всё, что гость может запросить у сервера. Остальное — 403, и новые запросы тоже */
export const GUEST_ROUTES = new Set([
  'GET /api/staff/me',
  'GET /api/staff/fleet',
  'GET /api/staff/fleet/calendar',
  'GET /api/staff/game/state',
  'GET /api/staff/game/desk',
  'GET /api/staff/guest/prices',
  'GET /api/staff/price/quote',
  'GET /api/staff/price/fit',
  // «Я здесь»: у гостя сервер ничего не записывает
  'POST /api/staff/pulse'
]);
export const guestMay = (route) => GUEST_ROUTES.has(String(route || ''));

const dayStart = (ms) => Math.floor((ms + BKK_MS) / DAY_MS) * DAY_MS - BKK_MS;
const dayOf = (ms) => new Date(ms + BKK_MS).toISOString().slice(0, 10);

/**
 * Занятость без подробностей: аренда, бронь и ремонт — одно «занята», соседние отрезки слиты
 * (по полосе не понять, где кончился один клиент и начался другой). Прошлое не показываем.
 */
export function busyRanges(segments, now) {
  const fromMs = dayStart(now);
  const list = (segments || [])
    .map((s) => ({ from: Math.max(Date.parse(s.from), fromMs), to: Date.parse(s.to) }))
    .filter((s) => Number.isFinite(s.from) && Number.isFinite(s.to) && s.to > s.from)
    .sort((a, b) => a.from - b.from);
  const out = [];
  for (const s of list) {
    const last = out[out.length - 1];
    // Утром вернули, днём выдали — для гостя это одна занятость (но вернули и сейчас свободна — не сливаем)
    if (last && s.from - last.to < DAY_MS && !(last.to <= now && s.from > now)) last.to = Math.max(last.to, s.to);
    else out.push({ ...s });
  }
  return out;
}
const asSegments = (ranges) => ranges.map((r) => ({ kind: 'busy', from: new Date(r.from).toISOString(), to: new Date(r.to).toISOString() }));

/** Занята ли машина сейчас и до какого дня (null — срок неизвестен или дальше окна календаря) */
function busyNow(car, now, windowToMs) {
  if (car.status === 'free') return { busy: false, until: null };
  const range = busyRanges(car.segments, now).find((r) => r.from <= now && now < r.to);
  const known = range && !car.overdue && range.to > now && !(Number.isFinite(windowToMs) && range.to >= windowToMs - 60000);
  return { busy: true, until: known ? dayOf(range.to - 1) : null };
}

/** Машина «Парка» для гостя. vehicle — карточка из портала, photo — фото модели с сайта */
export function guestCar(car, { vehicle = null, photo = '', now = Date.now(), windowTo = null } = {}) {
  const { busy, until } = busyNow(car, now, Date.parse(windowTo || ''));
  return {
    id: car.id, plate: car.plate, model: car.model || car.wsModel || '', type: car.type || null, year: vehicle?.year || null, photo: photo || '',
    status: busy ? 'busy' : 'free', until, segments: asSegments(busyRanges(car.segments, now))
  };
}

/** «Календарь» на свои даты: только «занята», не раньше сегодняшнего дня */
export const guestCalendar = (cars, now = Date.now()) => cars.map((c) => ({ plate: c.plate, segments: asSegments(busyRanges(c.segments, now)) }));

/** Тариф на сегодня — без отметок «проверен», «похоже на опечатку»: это для сотрудников */
export const guestTariffs = (tariffs) => Object.fromEntries(Object.entries(tariffs || {})
  .map(([id, t]) => [id, { season: t.season, tiers: t.tiers, deposit: t.deposit, overKm: t.overKm }]));

/* ------------------------------------------------------------ «Игра» */

// Фигурка подписана должностью: название своей роли в «Доступах» могло бы выдать имя
const ROLE_TITLE = { owner: 'Владелец', admin: 'Админ', manager: 'Менеджер', finance: 'Финансист', service: 'Механик', delivery: 'Курьер', marketing: 'Маркетолог' };

/** Мир «Игры» для гостя: карта, техника и фигурки; денег, клиентов, заявок, переписок и ленты нет */
export function guestWorld(world) {
  return {
    now: world.now, cursor: world.cursor, day: world.day,
    scope: { full: false, cash: false, requests: false, outsider: true, guest: true, me: null },
    // Без времени прихода и ухода, без «чем занят», кошелька и раздела портала
    staff: (world.staff || []).map((s) => ({
      id: s.id, name: ROLE_TITLE[s.role] || ROLE_TITLE.manager, role: s.role, roleName: ROLE_TITLE[s.role] || ROLE_TITLE.manager,
      present: Boolean(s.present), since: null, left: null, home: Boolean(s.home), remote: Boolean(s.remote),
      lastAction: null, wallet: null, avatar: s.avatar || null, onBreak: null, live: null, act: null, idleMin: null,
      mode: s.present ? 'work' : 'home'
    })),
    cars: (world.cars || []).map((c) => ({
      id: c.id, vehicleId: null, plate: c.plate, model: c.model, type: c.type, status: c.status === 'free' ? 'free' : 'rent',
      until: null, client: null, holderKind: null, overdue: false, needsRepair: false, color: c.color, body: c.body, parking: null, plan: null
    })),
    requests: [],
    finance: { source: 'none', hidden: true, cashToday: 0, depositsHeld: 0, wallets: [] },
    site: { online: 0, sources: [], sites: [], devices: [] },
    chats: { active: 0, byChannel: {} },
    events: [],
    robots: null
  };
}

/** Рабочее место гостя в «Игре»: сколько техники занято — больше ничего */
export function guestDesk(cars) {
  const busy = cars.filter((c) => c.status !== 'free').length;
  return {
    inbox: [], money: [], panel: { kind: 'guest', total: cars.length, free: cars.length - busy },
    gauges: [{ k: 'occupancy', v: cars.length ? Math.round((busy / cars.length) * 100) : 0, n: busy, of: cars.length }]
  };
}
