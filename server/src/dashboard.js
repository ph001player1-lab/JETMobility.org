/**
 * ============================================================================
 * Дашборд сотрудников: проблемы и брони впереди
 * ============================================================================
 * Одни и те же проверки для окна «Проблемы» на сайте сотрудников и для
 * утренней сводки в рабочей группе Telegram (morning.js):
 * Четыре категории — у каждой свой ответственный:
 *   sales     — продажи: заявка без ответа дольше 30 минут рабочего времени
 *               (10:00–19:00 Бангкок) или не дошла до группы; бронь не выдана
 *               через 3 часа после времени выдачи;
 *   it        — сервер: Автопрокат, Google-таблица, рабочая группа, почта;
 *   marketing — сайт: модель без цены, фото, описания или перевода описания,
 *               прайс (госномер без цены, опечатка, сезоны без проверки,
 *               дни года без сезона);
 *   service   — парк: машина есть в Автопрокате, но нет в листе Vehicles,
 *               и наоборот; ремонт дольше 15 дней без даты окончания (в конце).
 * Тексты — на языке сайта сотрудников (dashboardTexts.js), сводка — на языке группы.
 * ============================================================================
 */

import * as db from './db.js';
import { workingMinutes } from './util.js';
import { getWsSnapshot, wsSyncStatus, wsCompareOn } from './ws/sync.js';
import { wsEnabled } from './ws/api.js';
import { getFleet, fleetStatus, sheetsEnabled, plateKey, portalSnapshotNow } from './fleet.js';
import { sameModel } from './vehicleStatus.js';
import { endedWsRents } from './wsMissing.js';
import { getCatalog } from './publicApi.js';
import { getStaffChatId, staffGroupFailure } from './staff.js';
import { mailEnabled, mailFailure } from './mail.js';
import { telegramEnabled } from './telegram/api.js';
import { wabotStatus, wabotSettings, wabotGroupFailure, waGroupChosen } from './wabot.js';
import { dashboardTranslator } from './dashboardTexts.js';
import { reconcile, GRACE_WORK_MINUTES } from './journal/reconcile.js';
import { observerStatus, observerConfigured } from './journal/observer.js';
import { liveSince, lastLiveAt } from './journal/journal.js';
import { staffPhones } from './staffUsers.js';
import { blacklistReports } from './crm.js';
import { taxAlerts } from './vehicleCare.js';
import { roleOf, can } from './roles.js';
import { agentAskProblems } from './agentMarks.js';
import { requestLinkProblems, allLinks } from './requestLinks.js';
import { analystProblems } from './analyst.js';
import { questionProblems, platelessProblems } from './analystQuestions.js';
import { fleetMarks } from './analystFleet.js';
import { lateParts } from './serviceJobs.js';

const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;
const BANGKOK_MS = 7 * HOUR_MS; // UTC+7, без перехода на летнее время

export const LIMITS = {
  bookingNotIssuedHours: 3,
  longServiceDays: 15,
  requestWaitMinutes: 30,
  workFromHour: 10,
  workToHour: 19,
  syncStaleMinutes: 30,
  // Наблюдатель WhatsApp: сообщение не расшифровалось и не пришло повторно за 10 минут;
  // из группы нет сообщений 4 часа рабочего времени
  waUnreadableMinutes: 10,
  waSilentWorkMinutes: 240
};

const LOAD_DAYS = 14;
const DESCRIPTION_LANGS = ['en', 'ru', 'th', 'zh'];

/** Начало дня по Бангкоку, в который попадает ms */
export const bangkokDayStart = (ms) => Math.floor((ms + BANGKOK_MS) / DAY_MS) * DAY_MS - BANGKOK_MS;
const bangkokIso = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);

/** Минуты рабочего времени (10:00–19:00 по Бангкоку) между from и to — util.js */
export { workingMinutes };

/**
 * Расхождение портала и WS ещё «ждёт WS»: WS вносят с опозданием, поэтому ошибкой оно станет
 * через 3 рабочих часа (10:00–19:00) после последнего изменения в портале или в WS
 */
export const checkWaiting = (car, now = Date.now()) =>
  Boolean(car?.needsCheck && car.checkSince) && workingMinutes(Date.parse(car.checkSince), now) < GRACE_WORK_MINUTES;

/** Даты будущей брони в портале и WS разные: первые 3 рабочих часа после изменения — «ждём WS» */
export const bookingCheckWaiting = (check, now = Date.now()) =>
  workingMinutes(Date.parse(check.since), now) < GRACE_WORK_MINUTES;

const carName = (car) => `${car.model || car.wsModel || 'Vehicle'} · ${car.plate}`;
const parsed = (car) => car.segments.map((s) => ({ kind: s.kind, from: Date.parse(s.from), to: Date.parse(s.to), late: Boolean(s.late) }));

/* ---------------------------------------------------------------- Проверки */

/** «29 Oct, 13:27 (12 h ago)»; начало раньше окна снимка — «больше 20 дней назад» */
function since(tx, ms, now, windowFrom) {
  if (ms <= windowFrom + 60000) return tx.t('time.longAgo');
  const hours = Math.floor((now - ms) / HOUR_MS);
  const ago = hours < 48 ? tx.t('time.hoursAgo', { n: hours }) : tx.t('time.daysAgo', { n: Math.floor(hours / 24) });
  return tx.t('time.at', { date: tx.dateTime(ms), ago });
}

function vehicleProblems(tx, snapshot, now) {
  const problems = [];
  const windowFrom = Date.parse(snapshot.windowFrom);
  const windowTo = Date.parse(snapshot.windowTo);
  for (const car of snapshot.cars) {
    const current = parsed(car).find((s) => s.from <= now && now < s.to);
    if (!current) continue;
    const target = { tab: 'fleet', q: car.plate };
    // Бронь в портале — по дням: время выдачи — час брони в Автопрокате или расчётный час (pickupAt), не 00:00
    const pickup = current.kind === 'reserve' ? Math.max(current.from, Date.parse(car.pickupAt) || 0) : null;
    if (current.kind === 'reserve' && now - pickup >= LIMITS.bookingNotIssuedHours * HOUR_MS) {
      problems.push({
        group: 'bookings', type: 'booking_not_issued', level: 'error', target,
        title: tx.t('bookingNotIssued.title', { car: carName(car) }),
        detail: tx.t('bookingNotIssued.detail', { when: since(tx, pickup, now, windowFrom) })
      });
    }
    // Срок аренды прошёл, а возврата в группе (или в портале) нет
    if (car.overdue && car.until) {
      problems.push({
        group: 'bookings', type: 'rent_overdue', level: 'error', target,
        title: tx.t('rentOverdue.title', { car: carName(car) }),
        detail: tx.t('rentOverdue.detail', { date: `${car.until.slice(8, 10)}.${car.until.slice(5, 7)}${car.returnAt ? ` ${new Date(Date.parse(car.returnAt) + 7 * 3600000).toISOString().slice(11, 16)}` : ''}` })
      });
    }
    if (current.kind === 'service') {
      // Проблема — только ремонт дольше 15 дней И без даты окончания
      // (окончание позже окна снимка в 30 дней считаем «без даты»)
      const noEnd = current.to >= windowTo - 60000;
      if (noEnd && now - current.from >= LIMITS.longServiceDays * DAY_MS) {
        problems.push({
          group: 'service', type: 'long_service', level: 'warning', target,
          title: tx.t('longService.title', { car: carName(car) }),
          detail: tx.t('longService.detail', { when: since(tx, current.from, now, windowFrom), end: tx.t('longService.noEnd') })
        });
      }
    }
  }
  return problems;
}


/** Заказ запчастей: заказано, а дата «ждём» прошла — механику (отдел «Сервис»): отметить «Пришло» или новую дату */
function partsProblems(tx, now) {
  const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
  const today = new Date(now + 7 * 3600000).toISOString().slice(0, 10);
  return lateParts(today).map((x) => ({
    group: 'service', code: 'parts_late', level: 'warning', plate: x.plate, target: { tab: 'service', q: x.plate || '', job: x.id },
    title: tx.t('partsLate.title', { car: x.plate ? `#${x.plate}` : `S-${x.id}` }),
    detail: tx.t('partsLate.detail', { what: x.title, date: dm(x.expected), id: x.id })
  }));
}

/**
 * Ремонт из карточки: в ремонте без даты «до» — предупреждение механику (указать); дата прошла, а техника
 * ещё в ремонте — предупреждение (продлить или «Свободна»); ремонт с датой пересекается с арендой или бронью — ошибка
 * продажам (клиенту нужна другая машина или ремонт короче)
 */
function repairProblems(tx, snapshot) {
  const problems = [];
  const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
  for (const car of snapshot.cars) {
    const r = car.repair;
    if (!r) continue;
    const target = { tab: 'fleet', q: car.plate };
    if (r.noDate) problems.push({ group: 'service', code: 'repair_no_date', level: 'warning', target, title: tx.t('repairNoDate.title', { car: carName(car) }), detail: tx.t('repairNoDate.detail') });
    if (r.late) problems.push({ group: 'service', code: 'repair_late', level: 'warning', target, title: tx.t('repairLate.title', { car: carName(car) }), detail: tx.t('repairLate.detail', { date: dm(r.until) }) });
    const plan = car.plan || [];
    for (const [i, j] of car.conflicts || []) {
      const svc = plan[i]?.kind === 'service' ? plan[i] : plan[j]?.kind === 'service' ? plan[j] : null;
      if (!svc) continue;
      const other = svc === plan[i] ? plan[j] : plan[i];
      const kind = other.kind === 'rent' ? 'rent' : 'reserve';
      const client = other.client?.name ? ` (${other.client.name})` : '';
      problems.push({
        group: 'bookings', code: 'repair_overlap', level: 'error', target,
        title: tx.t('repairOverlap.title', { car: carName(car), what: tx.t(`repairOverlap.${kind}`) }),
        detail: tx.t('repairOverlap.detail', { until: dm(r.until || svc.to), what: tx.t(`repairOverlap.${kind}`), whatNom: tx.t(`repairOverlap.${kind}Nom`), from: dm(other.from), client })
      });
    }
  }
  return problems;
}

/**
 * Даты будущей брони в портале и в Автопрокате разные (пересекаются, а дни другие) — ошибка продажам.
 * WS вносят с опозданием: первые 3 рабочих часа после изменения брони или WS не показываем
 */
function bookingDateProblems(tx, snapshot, now) {
  const problems = [];
  const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
  for (const car of snapshot.cars) {
    for (const c of car.bookingChecks || []) {
      if (c.checked || bookingCheckWaiting(c, now)) continue;
      const ws = c.wsTo ? `${dm(c.wsFrom)}–${dm(c.wsTo)}` : tx.t('bookingDates.open', { from: dm(c.wsFrom), seen: dm(c.wsSeen) });
      problems.push({
        group: 'reconcile', code: 'booking_dates', level: 'error', target: { tab: 'fleet', q: car.plate }, plate: car.plate,
        title: tx.t('bookingDates.title', { car: carName(car) }),
        detail: tx.t('bookingDates.detail', { portal: `${dm(c.portalFrom)}–${dm(c.portalTo)}`, ws })
      });
    }
  }
  return problems;
}

/**
 * В портале бронь пересекается с арендой или с другой бронью (не с ремонтом — это repair_overlap) — ошибка продажам:
 * тот же клиент взял раньше, дубль брони или клиенту нужна другая машина. Аналитик спрашивает владельца (analystBookings.js)
 */
function bookingOverlapProblems(tx, snapshot) {
  const problems = [];
  const dm = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : '…');
  for (const car of snapshot.cars) {
    const plan = car.plan || [];
    for (const [i, j] of car.conflicts || []) {
      const a = plan[i];
      const b = plan[j];
      if (!a || !b || a.kind === 'service' || b.kind === 'service' || (a.kind !== 'reserve' && b.kind !== 'reserve')) continue;
      const [x, y] = b.kind === 'rent' ? [b, a] : [a, b];
      const what = (p) => `${tx.t(p.kind === 'rent' ? 'bookingOverlap.rent' : 'bookingOverlap.reserve')} ${dm(p.from)}–${dm(p.to)}`;
      problems.push({
        group: 'bookings', code: 'booking_overlap', level: 'error', target: { tab: 'fleet', q: car.plate }, plate: car.plate,
        // Клиента пересадили на эту машину, а дальше она забронирована (решение 28.12): вернуть его или перенести бронь
        ...(x.swapFrom && x.kind === 'rent' ? { swapFrom: x.swapFrom, title: tx.t('bookingOverlap.titleSwap', { car: carName(car) }),
          detail: tx.t('bookingOverlap.detailSwap', { from: `#${x.swapFrom}`, to: dm(x.to), b: `${dm(y.from)}–${dm(y.to)}`, day: dm(y.from) }) }
          : { title: tx.t('bookingOverlap.title', { car: carName(car) }),
            detail: tx.t(x.kind === 'rent' ? 'bookingOverlap.detailRent' : 'bookingOverlap.detail', { a: what(x), b: what(y) }) })
      });
    }
  }
  return problems;
}

/** Налог и ОСАГО техники: истёк — ошибка, истекает за 30 дней — предупреждение (продлить заранее) */
function taxProblems(tx, now) {
  const today = bangkokIso(now);
  const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
  return taxAlerts(today).map((a) => {
    const car = `${a.vehicle.clientModel || `${a.vehicle.brand} ${a.vehicle.model}`.trim()} #${a.vehicle.plate}`;
    return {
      group: 'docs', type: 'tax', level: a.level === 'expired' ? 'error' : 'warning', target: { tab: 'fleet', q: a.vehicle.plate },
      plate: a.vehicle.plate, until: a.until,
      title: tx.t(a.level === 'expired' ? 'taxExpired.title' : 'taxSoon.title', { car }),
      detail: tx.t(a.level === 'expired' ? 'taxExpired.detail' : 'taxSoon.detail', { date: dm(a.until), n: Math.abs(a.days) })
    };
  });
}

export function matchProblems(tx, snapshot, fleet) {
  const problems = [];
  // Решения владельца по вопросам Аналитика (analystFleet.js): «ждём Автопрокат», «та же машина», «не показывать»
  const marks = fleetMarks();
  const wait = (car, plate, key, vars) => problems.push({
    group: 'wswait', dept: 'sales', level: 'warning', quiet: true, code: 'ws_wait', target: { tab: 'fleet', q: plate }, plate,
    title: tx.t('wsWait.title', { car }), detail: tx.t(key, vars)
  });
  const wsCar = (c) => `${String(c.wsModel || 'Vehicle').replace(/\s*\(\d+\)\s*$/, '')}${c.plate ? ` · ${c.plate}` : ''}`;
  // Модель — из парка портала прямо сейчас (снимок WS обновляется раз в 10 минут)
  const unitByPlate = new Map((fleet?.units || []).map((u) => [plateKey(u.plate), u]));
  for (const car of snapshot.cars) {
    const unit = unitByPlate.get(plateKey(car.plate));
    if (!unit) {
      const m = marks[`w:${car.id}`];
      if (m?.kind === 'ignore') continue;
      // «Та же машина» — одна строка ожидания у карточки портала; без госномера — внести номер в Автопрокат
      if (m?.kind === 'same') continue;
      if (m?.kind === 'wsfix') { wait(wsCar(car), car.plate, 'wsWait.noPlate', {}); continue; }
      problems.push({
        group: 'data', type: 'not_in_sheet', level: 'warning', target: { tab: 'fleet', q: car.plate }, plate: car.plate || undefined, wsId: car.id,
        // Название из WS — без «(9999)» в конце: госномер и так рядом
        title: tx.t('notInSheet.title', { car: wsCar(car) }),
        detail: tx.t('notInSheet.detail')
      });
      continue;
    }
    // Разная модель в WS и в парке: ни одно название не входит в другое (Haval H6 ≠ Haval Jolion)
    const mm = marks[`m:${plateKey(car.plate)}`];
    if (!sameModel(car.wsModel, [unit.wsName, unit.model, mm?.kind === 'alias' ? mm.other : ''].filter(Boolean))) {
      if (mm?.kind === 'wsname') {
        wait(`${unit.model || unit.wsName} · ${car.plate}`, car.plate, 'wsWait.model', { ws: car.wsModel, portal: unit.wsName || unit.model });
        continue;
      }
      problems.push({
        group: 'data', type: 'model_diff', level: 'warning', target: { tab: 'fleet', q: car.plate },
        title: tx.t('modelDiff.title', { car: `${unit.model || unit.wsName} · ${car.plate}` }),
        detail: tx.t('modelDiff.detail', { ws: car.wsModel, portal: unit.wsName || unit.model })
      });
    }
  }
  if (!fleet) return problems;
  const wsPlates = new Set(snapshot.cars.map((c) => plateKey(c.plate)));
  for (const unit of fleet.units) {
    const key = plateKey(unit.plate);
    if (!key || wsPlates.has(key)) continue;
    const car = `${unit.model || 'Vehicle'} · ${unit.plate}`;
    const m = marks[`p:${key}`];
    if (m?.kind === 'keep') { wait(car, unit.plate, 'wsWait.addCar', {}); continue; }
    if (m?.kind === 'same') {
      wait(car, unit.plate, m.other ? 'wsWait.plate' : 'wsWait.noPlate', { other: m.other || '' });
      continue;
    }
    problems.push({
      group: 'data', type: 'not_in_ws', level: 'warning',
      target: { tab: 'fleet', q: unit.plate },
      title: tx.t('notInWs.title', { car }),
      detail: tx.t('notInWs.detail')
    });
  }
  return problems;
}

async function websiteProblems(tx, fleet) {
  const problems = [];
  if (!fleet) return problems;
  const unitModels = new Set(fleet.units.map((u) => u.model).filter(Boolean));
  for (const model of unitModels) {
    if (fleet.catalog.has(model)) continue;
    problems.push({
      group: 'website', level: 'warning', target: { tab: 'fleet', q: model },
      title: tx.t('notInCatalog.title', { model }),
      detail: tx.t('notInCatalog.detail')
    });
  }
  const { models } = await getCatalog();
  // Проданные модели («нет в наличии») — без напоминаний о цене, фото и переводах
  for (const m of models.filter((x) => !x.soldOut)) {
    // Описания до подстановки английского вместо перевода
    const own = fleet.catalog.get(m.model)?.descriptions || {};
    const untranslated = DESCRIPTION_LANGS.filter((l) => !own[l]);
    const hasDescription = untranslated.length < DESCRIPTION_LANGS.length;
    const missing = [!m.priceFrom && 'price', !m.photo && 'photo', !hasDescription && 'description'].filter(Boolean);
    const target = { tab: 'fleet', q: m.model };
    if (missing.length) {
      problems.push({
        group: 'website', level: 'warning', target: missing.includes('price') ? { tab: 'price', q: m.model } : target,
        title: tx.t('website.title', { model: m.model, missing: missing.map((k) => tx.t(`missing.${k}`)).join(tx.t('list.sep')) }),
        detail: tx.t(missing.includes('price') ? 'website.detailPrice' : 'website.detailOther')
      });
    }
    if (hasDescription && untranslated.length) {
      problems.push({
        group: 'website', level: 'warning', target,
        title: tx.t('translate.title', { model: m.model, langs: untranslated.map((l) => l.toUpperCase()).join(', ') }),
        detail: tx.t('translate.detail')
      });
    }
  }
  return problems;
}

/** Дни года (ММ-ДД) без сезона, подряд идущие — одним диапазоном */
function seasonGaps(seasons) {
  const covered = (md) => seasons.some((s) => (s.from <= s.to ? s.from <= md && md <= s.to : md >= s.from || md <= s.to));
  const gaps = [];
  let start = null;
  let prev = null;
  // 2024 — високосный: проверяем и 29 февраля
  for (let ms = Date.UTC(2024, 0, 1); ms < Date.UTC(2025, 0, 1); ms += DAY_MS) {
    const md = new Date(ms).toISOString().slice(5, 10);
    if (!covered(md)) {
      if (!start) start = md;
      prev = md;
    } else if (start) {
      gaps.push([start, prev]);
      start = null;
    }
  }
  if (start) gaps.push([start, prev]);
  return gaps;
}

const dm = (md) => `${md.slice(3)}.${md.slice(0, 2)}`;

/** Прайс в портале: проблемы по моделям и сезонам — со ссылкой на вкладку «Прайс» */
function portalPriceProblems(tx, fleet) {
  const { pricing } = fleet;
  const problems = [];
  const seasonNames = (keys) => [...new Set(keys.map((k) => pricing.seasons.find((s) => s.sheet === k)?.name || k))]
    .map((name) => { const label = tx.t(`season.${name}`); return `“${label === `season.${name}` ? name : label}”`; }).join(tx.t('list.sep'));
  const sheets = [...new Set(pricing.seasons.map((s) => s.sheet))];
  const byModel = new Map();
  for (const unit of fleet.units) {
    const plate = plateKey(unit.plate);
    if (!plate || !unit.model) continue;
    if (!byModel.has(unit.model)) byModel.set(unit.model, []);
    byModel.get(unit.model).push(plate);
  }
  for (const [model, plates] of byModel) {
    const entries = (sheet) => plates.map((p) => pricing.prices.get(sheet)?.get(p));
    const missing = sheets.filter((sheet) => entries(sheet).some((e) => !e));
    const empty = sheets.filter((sheet) => entries(sheet).some((e) => e && e.tiers.some((p) => !p)));
    const typos = sheets.filter((sheet) => entries(sheet).some((e) => e?.suspicious));
    const car = `${model} · ${plates.length}`;
    const target = { tab: 'price', q: model };
    if (missing.length || empty.length) {
      problems.push({ group: 'prices', level: 'warning', target, title: tx.t('noPrice.title', { car }), detail: tx.t('noPrice.detailP', { seasons: seasonNames([...missing, ...empty]) }) });
    }
    if (typos.length) problems.push({ group: 'prices', level: 'warning', target, title: tx.t('typo.title', { car }), detail: tx.t('typo.detailP', { seasons: seasonNames(typos) }) });
  }
  for (const name of [...new Set(pricing.seasons.filter((s) => !s.verified).map((s) => s.name))]) {
    const label = tx.t(`season.${name}`);
    problems.push({ group: 'prices', level: 'warning', target: { tab: 'price' }, title: tx.t('unverified.title', { name: label === `season.${name}` ? name : label }), detail: tx.t('unverified.detailP') });
  }
  for (const [from, to] of seasonGaps(pricing.seasons)) {
    problems.push({ group: 'prices', level: 'warning', target: { tab: 'price' }, title: tx.t('seasonGap.title', { range: from === to ? dm(from) : `${dm(from)}–${dm(to)}` }), detail: tx.t('seasonGap.detailP') });
  }
  return problems;
}

function priceProblems(tx, fleet) {
  const problems = [];
  const pricing = fleet?.pricing;
  if (!pricing) return problems;
  if (pricing.source === 'portal') return portalPriceProblems(tx, fleet);
  const sheets = [...new Set(pricing.seasons.map((s) => s.sheet))];
  const quoted = (list) => list.map((s) => `“${s}”`).join(tx.t('list.sep'));
  for (const unit of fleet.units) {
    const plate = plateKey(unit.plate);
    if (!plate) continue;
    const missing = sheets.filter((sheet) => !pricing.prices.get(sheet)?.has(plate));
    // Строка есть, но часть цен пустая — на такие сроки боты цену не посчитают
    const empty = sheets.filter((sheet) => pricing.prices.get(sheet)?.get(plate)?.tiers.some((p) => !p));
    const typos = sheets.filter((sheet) => pricing.prices.get(sheet)?.get(plate)?.suspicious);
    const car = `${unit.model || 'Vehicle'} · ${unit.plate}`;
    if (missing.length) {
      problems.push({
        group: 'prices', level: 'warning', target: { tab: 'fleet', q: unit.plate },
        title: tx.t('noPrice.title', { car }),
        detail: tx.t('noPrice.detail', { sheets: quoted(missing) })
      });
    }
    if (empty.length) {
      problems.push({
        group: 'prices', level: 'warning', target: { tab: 'fleet', q: unit.plate },
        title: tx.t('noPrice.title', { car }),
        detail: tx.t('emptyPrice.detail', { sheets: quoted(empty) })
      });
    }
    if (typos.length) {
      problems.push({
        group: 'prices', level: 'warning', target: { tab: 'fleet', q: unit.plate },
        title: tx.t('typo.title', { car }),
        detail: tx.t('typo.detail', { sheets: quoted(typos) })
      });
    }
  }
  for (const name of [...new Set(pricing.seasons.filter((s) => !s.verified).map((s) => s.name))]) {
    const label = tx.t(`season.${name}`);
    problems.push({
      group: 'prices', level: 'warning',
      title: tx.t('unverified.title', { name: label === `season.${name}` ? name : label }),
      detail: tx.t('unverified.detail')
    });
  }
  for (const [from, to] of seasonGaps(pricing.seasons)) {
    problems.push({
      group: 'prices', level: 'warning',
      title: tx.t('seasonGap.title', { range: from === to ? dm(from) : `${dm(from)}–${dm(to)}` }),
      detail: tx.t('seasonGap.detail')
    });
  }
  return problems;
}

/** Заявка ↔ бронь: «это бронь по заявке?» и заявка на «Бронь» / «Аренда» без техники (requestLinks.js) */
async function linkProblems(tx, now) {
  const { dealContext, dealOf } = await import('./requestDeals.js');
  const ctx = await dealContext();
  const deals = db.listActiveRequests().filter((r) => !r.merged_into && r.kind !== 'question').map((r) => ({ r, d: dealOf(r, ctx) }));
  return requestLinkProblems(tx, deals, now);
}

function requestProblems(tx, now) {
  const problems = [];
  // У заявки уже есть бронь или аренда (привязана) — «ждёт ответа» не показываем: с клиентом уже работают
  let linked = new Set();
  try { linked = new Set(allLinks().filter((l) => l.state === 'linked').map((l) => Number(l.request_id))); } catch { linked = new Set(); }
  for (const r of db.listActiveRequests()) {
    if (r.status !== 'new') continue;
    const created = Date.parse(r.created_at);
    const what = `${r.kind === 'question' ? '💬 ' : ''}#${r.id}${r.model ? ` · ${r.model}` : ''}${r.client_name ? ` · ${r.client_name}` : ''}`;
    // Каналы отдельно: WhatsApp-группа и Telegram-группа
    if (!r.staff_message_id && !r.wa_group_message_id) {
      const why = r.wa_post_error || r.tg_post_error
        ? `${tx.t('notDelivered.why', { wa: r.wa_post_error || tx.t('noGroup'), tg: r.tg_post_error || tx.t('noGroup') })} ` : '';
      problems.push({
        group: 'requests', type: 'req_not_delivered', req: r.id, level: 'error', target: { tab: 'requests' },
        title: tx.t('notDelivered.title', { what }),
        detail: `${why}${tx.t('notDelivered.detail', { when: tx.dateTime(created) })}`
      });
      continue;
    }
    if (r.wa_post_error && !r.wa_group_message_id) {
      problems.push({
        group: 'requests', type: 'req_not_delivered', req: r.id, level: 'warning', target: { tab: 'requests' },
        title: tx.t('notDeliveredWa.title', { what }), detail: tx.t('notDeliveredWa.detail', { error: r.wa_post_error })
      });
    }
    if (r.tg_post_error && !r.staff_message_id) {
      problems.push({
        group: 'requests', type: 'req_not_delivered', req: r.id, level: 'warning', target: { tab: 'requests' },
        title: tx.t('notDeliveredTg.title', { what }), detail: tx.t('notDeliveredTg.detail', { error: r.tg_post_error })
      });
    }
    const waited = workingMinutes(created, now);
    if (waited >= LIMITS.requestWaitMinutes && !linked.has(Number(r.id))) {
      problems.push({
        group: 'requests', type: 'req_no_answer', req: r.id, level: 'error', target: { tab: 'requests' },
        title: tx.t('noAnswer.title', { what }),
        detail: tx.t('noAnswer.detail', {
          wait: waited >= 120 ? tx.t('wait.hm', { h: Math.floor(waited / 60), m: waited % 60 }) : tx.t('wait.m', { m: waited }),
          when: tx.dateTime(created)
        })
      });
    }
  }
  return problems;
}

function systemProblems(tx, now) {
  const problems = [];
  const add = (level, key, detail) => problems.push({ group: 'system', code: key, level, title: tx.t(`${key}.title`, detail?.title), detail: detail?.text ?? tx.t(`${key}.detail`) });
  const failure = (f) => ({ text: tx.t('failure.detail', { when: tx.dateTime(Date.parse(f.at)), error: f.message }) });
  const sync = wsSyncStatus();
  if (!wsCompareOn()) {
    // «Не сверять с Автопрокатом»: связь с ним больше не нужна — её поломки не ошибка
  } else if (!wsEnabled) {
    add('error', 'wsOff');
  } else if (!sync.lastSyncAt) {
    add('error', 'wsNoData', { text: sync.error ? tx.t('wsNoData.error', { error: sync.error }) : tx.t('wsNoData.first') });
  } else {
    const age = Math.round((now - Date.parse(sync.lastSyncAt)) / 60000);
    if (age >= LIMITS.syncStaleMinutes) {
      add('error', 'wsStale', { title: { n: age }, text: sync.error ? tx.t('wsStale.error', { error: sync.error }) : tx.t('wsStale.hint') });
    } else if (sync.error) {
      add('warning', 'wsLastFailed', { text: sync.error });
    }
  }
  // Google-таблица нужна, только пока парк не перенесён в портал
  const sheets = fleetStatus();
  if (sheets.source === 'sheet' && sheets.error) add('error', 'sheetsError', { text: tx.t('sheetsError.detail', { error: sheets.error }) });
  // Telegram-группа нужна, если заявки идут не только в WhatsApp (или WhatsApp-бот не на связи)
  if (!getStaffChatId()) { if (telegramNeeded()) add('error', 'groupOff'); }
  else if (staffGroupFailure()) add('error', 'groupFailed', failure(staffGroupFailure()));
  problems.push(...wabotProblems(tx, now));
  if (!mailEnabled) add('warning', 'mailOff');
  else if (mailFailure()) add('warning', 'mailFailed', failure(mailFailure()));
  problems.push(...whatsappProblems(tx, now));
  return problems;
}

const telegramNeeded = () => !waGroupChosen() || !wabotStatus().connected || wabotSettings().telegramCopy;

/** WhatsApp-бот для клиентов (номер компании): на связи ли, выбрана ли группа, уходит ли в неё */
function wabotProblems(tx, now) {
  const bot = wabotStatus(now);
  // Ни разу не подключали — нечего проверять
  if (!bot.configured || (!bot.connected && !bot.lastOkAt)) return [];
  const target = { tab: 'marketing' };
  const add = (level, key, params = {}, detail = null) => ({ group: 'system', code: key, level, target, title: tx.t(`${key}.title`, params), detail: detail ?? tx.t(`${key}.detail`, params) });
  if (!bot.connected) return [['qr', 'logged_out'].includes(bot.status) ? add('error', 'wabotUnlinked') : add('error', 'wabotDown')];
  const problems = [];
  if (!bot.groupId) problems.push(add('warning', 'wabotNoGroup'));
  const failed = wabotGroupFailure();
  if (failed) problems.push(add('error', 'wabotGroupFailed', {}, tx.t('failure.detail', { when: tx.dateTime(Date.parse(failed.at)), error: failed.message })));
  const stuck = (bot.undecrypted || []).filter((u) => now - Date.parse(u.ts) >= 15 * 60000);
  if (stuck.length) problems.push(add('warning', 'wabotUndecrypted', { n: stuck.length, when: tx.dateTime(Math.max(...stuck.map((u) => Date.parse(u.ts)))) }));
  if (bot.limitedAt && now - Date.parse(bot.limitedAt) >= 30 * 60000) problems.push(add('warning', 'wabotLimited', { when: tx.dateTime(Date.parse(bot.limitedAt)) }));
  return problems;
}

/** Наблюдатель рабочей группы: на связи ли, всё ли прочитал, не подозрительно ли тихо */
export function whatsappProblems(tx, now = Date.now()) {
  const wa = observerStatus(now);
  if (!observerConfigured || !wa.everLinked) return [];
  const target = { tab: 'journal' };
  if (!wa.connected) {
    return [{ group: 'system', code: 'waDown', level: 'error', target, title: tx.t('waDown.title'), detail: tx.t('waDown.detail') }];
  }
  const problems = [];
  const stuck = (wa.unreadable || []).filter((u) => now - Date.parse(u.ts) >= LIMITS.waUnreadableMinutes * 60000);
  if (stuck.length) {
    const last = Math.max(...stuck.map((u) => Date.parse(u.ts)));
    problems.push({
      group: 'system', level: 'warning', target,
      title: tx.t('waUnreadable.title', { n: stuck.length }),
      detail: tx.t('waUnreadable.detail', { when: tx.dateTime(last) })
    });
  }
  const since = Math.max(lastLiveAt() || 0, liveSince() || 0);
  if (wa.groupChosen && since && workingMinutes(since, now) >= LIMITS.waSilentWorkMinutes) {
    problems.push({
      group: 'system', level: 'warning', target,
      title: tx.t('waSilent.title', { h: Math.floor(workingMinutes(since, now) / 60) }),
      detail: tx.t('waSilent.detail', { when: tx.dateTime(since) })
    });
  }
  return problems;
}

/** Бронь, выдача или продление клиенту из чёрного списка CRM — видно всем, кто видит главную */
function blacklistProblems(tx, now) {
  return blacklistReports(now).map((r) => ({
    group: 'bookings', type: 'blacklist', level: 'error', target: { tab: 'journal', q: r.plate || '' },
    title: tx.t('blacklist.title', { car: [r.model, r.plate ? `#${r.plate}` : ''].filter(Boolean).join(' ') || '—' }),
    detail: tx.t(`blacklist.${r.kind}`, { when: tx.dateTime(Date.parse(r.ts)), date: r.from ? r.from.split('-').reverse().join('.') : '—' })
  }));
}

/**
 * Сверка статусов портала с WS: «нужна проверка» (расхождение или статус только из WS —
 * проверяют владелец, админ и менеджеры; первые 3 рабочих часа ждём WS) и «в WS другое»
 * (проверено, но WS ещё не исправили).
 */
function statusProblems(tx, portal, now) {
  const problems = [];
  const lag = [];
  // Где одна из сторон — «сервис», разбирается механик (отдел «Сервис»), остальное — продажи
  const dept = (car) => (isServiceCheck(car) ? 'service' : 'sales');
  const st = (s) => tx.t(`ws.${s}`);
  const srcName = (car) => (car.source?.kind === 'ws' ? tx.t('src.none') : tx.t(`src.${car.source?.kind || 'none'}`));
  for (const car of portal.cars) {
    const target = { tab: 'fleet', q: car.plate };
    const dc = car.dateCheck;
    const dmy = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : '—');
    // В Автопрокате продлили — сразу (это не ошибка: техника занята по WS, нужно внести продление)
    if (car.needsCheck && dc?.kind === 'ws_longer') {
      problems.push({
        group: 'reconcile', level: 'warning', target, code: 'ws_extended', plate: car.plate,
        title: tx.t('wsExtended.title', { car: carName(car), date: dmy(dc.wsUntil) }),
        detail: tx.t('wsExtended.detail', { portal: dmy(dc.portalUntil) })
      });
      continue;
    }
    // Аренда сейчас только в Автопрокате (проверили «Верно: Автопрокат», а аренды в портале нет) — перенести
    // по скриншоту: блок «📥 Перенос из Автопроката». Без проверки это «нужна проверка» (ниже)
    if (car.wsRent && !car.needsCheck) {
      const w = car.wsRent;
      problems.push({
        group: 'reconcile', level: 'warning', target, code: 'ws_rent_only', plate: car.plate,
        title: tx.t('wsRentOnly.title', { car: carName(car) }),
        // Начало раньше окна Автопроката — дня не видно: «аренда началась раньше 28.11 и идёт до 14.03»
        detail: tx.t(w.fromOpen ? 'wsRentOnly.detailOpen' : 'wsRentOnly.detail', { from: dmy(w.from), to: w.to ? dmy(w.to) : `${dmy(w.seen)}+` })
      });
    }
    // Аренда без даты возврата, а в Автопрокате срок есть — сразу (Аналитик предложит внести дату)
    if (car.noDate && !car.needsCheck) {
      problems.push({
        group: 'reconcile', level: 'warning', target, code: 'rent_nodate', plate: car.plate,
        title: tx.t('rentNoDate.title', { car: carName(car) }),
        detail: tx.t(car.noDate.open ? 'rentNoDate.detailOpen' : 'rentNoDate.detail', { date: dmy(car.noDate.wsUntil) })
      });
    }
    if (car.needsCheck && dc) {
      if (checkWaiting(car, now)) continue;
      problems.push({
        group: 'reconcile', level: 'error', target, code: 'needs_check', plate: car.plate,
        title: tx.t('untilDiff.title', { car: carName(car) }),
        detail: tx.t('untilDiff.detail', { portal: dmy(dc.portalUntil), ws: dmy(dc.wsUntil) })
      });
      continue;
    }
    // Портал проверен, а Автопрокат ещё не исправили — в блок «🔄 Ждём Автопрокат» (ниже)
    if (!car.needsCheck && car.wsMismatch && dc) {
      lag.push({ dept: 'sales', car, portal: dmy(dc.portalUntil), ws: dmy(dc.wsUntil), dates: true });
      continue;
    }
    if (car.needsCheck) {
      if (checkWaiting(car, now)) continue;
      problems.push({
        group: 'reconcile', dept: dept(car), level: 'error', target, code: 'needs_check', plate: car.plate,
        title: tx.t('needsCheck.title', { car: carName(car) }),
        detail: car.source?.kind === 'ws'
          ? tx.t('needsCheck.wsOnly', { ws: st(car.wsStatus) })
          : tx.t('needsCheck.detail', { portal: st(car.portalStatus), src: srcName(car), ws: st(car.wsStatus) })
      });
    } else if (car.wsMismatch) {
      lag.push({ dept: [car.status, car.wsStatus].includes('service') ? 'service' : 'sales', car, portal: st(car.portalStatus || car.status), ws: st(car.wsStatus) });
    }
  }
  // Аренда в Автопрокате закончилась, а в портале её так и нет: ни клиента, ни оплаты. Висит, пока её не внесут
  // или не отметят «Ошибка в Автопрокате» (решение владельца 25.12; wsMissing.js)
  const byVehicle = new Map(portal.cars.map((c) => [c.vehicleId, c]));
  for (const r of endedWsRents(now)) {
    const car = byVehicle.get(r.vehicleId);
    if (!car) continue;
    const dmy = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
    problems.push({
      group: 'reconcile', level: 'warning', target: { tab: 'fleet', q: car.plate }, code: 'ws_rent_only', plate: car.plate,
      title: tx.t('wsRentOnly.titleEnded', { car: carName(car) }),
      detail: tx.t('wsRentOnly.detailEnded', { from: dmy(r.from), to: dmy(r.to) })
    });
  }
  // «🔄 Ждём Автопрокат»: портал проверен, Автопрокат ещё не исправили. Это не ошибка: строки идут
  // отдельным свёрнутым блоком внизу «Обзора», не входят в счётчик ⚠ и вкладок, без push (quiet)
  for (const x of lag) {
    problems.push({
      group: 'wswait', dept: x.dept, level: 'warning', quiet: true, code: 'ws_wait', target: { tab: 'fleet', q: x.car.plate }, plate: x.car.plate,
      title: tx.t('wsWait.title', { car: carName(x.car) }),
      detail: tx.t(x.dates ? 'wsWait.dates' : 'wsWait.status', { portal: x.portal, ws: x.ws })
    });
  }
  return problems;
}

/** Прежняя сверка «группа ↔ WS» (вкладка «Журнал → Сверка»); в «Обзоре» её заменила statusProblems */
export async function reconcileProblems(tx, now) {
  const result = reconcile(now);
  if (!result.available) return [];
  const phones = await staffPhones();
  return result.items.filter((i) => i.state === 'mismatch').map((item) => {
    const car = `${item.model || 'Vehicle'} · ${item.plate}`;
    const ws = tx.t(`ws.${item.ws.status}`);
    const target = { tab: 'journal', q: item.plate };
    // Дольше рабочего дня — ошибка (красный), иначе предупреждение
    const level = item.severity === 'overdue' ? 'error' : 'warning';
    if (item.reason === 'ws_only') {
      return { group: 'reconcile', level, target, title: tx.t('reconcile.ws_only.title', { car }), detail: tx.t('reconcile.wsOnlyDetail', { when: tx.dateTime(Date.parse(item.ws.from)) }) };
    }
    const who = phones.get(item.group.author) || item.group.authorName || item.group.author;
    return {
      group: 'reconcile', level, target,
      title: tx.t(`reconcile.${item.reason}.title`, { car, ws }),
      detail: tx.t('reconcile.detail', { when: tx.dateTime(Date.parse(item.group.at)), who })
    };
  });
}

/**
 * Проверка статуса, где одна из сторон — «сервис» (ремонт): её разбирает и механик.
 * Расхождение дат аренды — всегда продажи.
 */
export const isServiceCheck = (car) => Boolean(car?.needsCheck) && !car.dateCheck
  && (car.portalStatus === 'service' || car.wsStatus === 'service');

// Вид проверки → отдел, который отвечает (решение владельца): продажи — заявки, брони, аренды,
// расхождения с Автопрокатом по аренде и брони; сервис — налог и страховка, долгий ремонт,
// проверки статуса со словом «сервис»; маркетинг — сайт и цены; IT и карточки парка — админ.
// Порядок групп — порядок в списке: долгий ремонт — в самом конце
const CATEGORY_OF = { requests: 'sales', bookings: 'sales', reconcile: 'sales', system: 'it', data: 'it', analyst: 'it', wswait: 'sales', website: 'marketing', prices: 'marketing', docs: 'service', service: 'service' };
export const CATEGORIES = ['sales', 'service', 'marketing', 'it'];
const GROUP_ORDER = ['requests', 'bookings', 'reconcile', 'docs', 'system', 'data', 'analyst', 'website', 'prices', 'service', 'wswait'];
export const categoryOf = (p) => p.dept || CATEGORY_OF[p.group] || 'it';

/**
 * Все проблемы по категориям: [{ category, group, level, title, detail, target? }],
 * внутри категории сначала ошибки. lang — язык текстов (en / ru / th).
 */
export async function collectProblems(now = Date.now(), lang = 'en') {
  const tx = dashboardTranslator(lang);
  // WS — только для сверки (matchProblems); статусы и брони — из портала
  const snapshot = getWsSnapshot();
  const fleet = sheetsEnabled ? await getFleet().catch(() => null) : null;
  const portal = portalSnapshotNow();
  const problems = [
    ...systemProblems(tx, now),
    ...requestProblems(tx, now),
    ...blacklistProblems(tx, now),
    ...(portal ? vehicleProblems(tx, portal, now) : []),
    ...(portal ? repairProblems(tx, portal) : []),
    ...(portal ? bookingDateProblems(tx, portal, now) : []),
    ...(portal ? bookingOverlapProblems(tx, portal) : []),
    // Бронь из группы без госномера — ошибка продаж, с выбором свободной машины (решение владельца 22.12)
    ...(portal ? (() => { try { return platelessProblems(tx, now, portal); } catch (err) { console.error('Plate-less bookings failed:', err.message); return []; } })() : []),
    ...(snapshot ? matchProblems(tx, snapshot, fleet) : []),
    ...priceProblems(tx, fleet),
    ...(await websiteProblems(tx, fleet).catch(() => [])),
    ...(portal ? statusProblems(tx, portal, now) : []),
    ...taxProblems(tx, now),
    ...partsProblems(tx, now),
    ...agentAskProblems(tx),
    ...analystProblems(tx),
    ...questionProblems(tx, now),
    ...(await linkProblems(tx, now).catch((err) => { console.error('Request link problems failed:', err.message); return []; }))
  ];
  const level = (p) => (p.level === 'error' ? 0 : 1);
  return problems
    .map(({ dept, ...p }) => ({ category: categoryOf({ dept, ...p }), ...p }))
    .sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category)
      || (a.group === 'service') - (b.group === 'service')
      || level(a) - level(b)
      || GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
}

// Список проблем — не старше 30 секунд: его спрашивают ⚠ в шапке у всех, «Обзор», «Игра», «Совет» и push
// (правки парка из портала сбрасывают его сразу — staffPortal.js)
const PROBLEMS_TTL_MS = 30 * 1000;
const problemsCache = new Map();   // язык → { at, promise }
export function problemsCached(lang = 'en', now = Date.now()) {
  const hit = problemsCache.get(lang);
  if (hit && now - hit.at < PROBLEMS_TTL_MS) return hit.promise;
  const promise = collectProblems(now, lang).catch((err) => { problemsCache.delete(lang); throw err; });
  problemsCache.set(lang, { at: now, promise });
  return promise;
}
export const resetProblemsCache = () => problemsCache.clear();

/** Отделы сотрудника для ⚠ и push: владелец и админ — все; менеджер — продажи; механик — сервис; маркетинг — кому открыт «Маркетинг: меняет» */
export function deptsOf(staff) {
  if (!staff) return [];
  if (['admin', 'owner'].includes(roleOf(staff)) || can(staff, 'access.admin')) return [...CATEGORIES];
  const out = [];
  if (can(staff, 'requests.view')) out.push('sales');
  if (can(staff, 'service.edit') || can(staff, 'op_service.edit')) out.push('service');
  if (can(staff, 'marketing.edit')) out.push('marketing');
  return out;
}

/** Значок на вкладке «Обзор»: сколько там ошибок (●) и предупреждений (▲) — всё, что показывает «Обзор» */
export function overviewCounts(problems) {
  let errors = 0;
  let warns = 0;
  for (const p of problems || []) {
    if (p.quiet) continue;   // «🔄 Ждём Автопрокат» — не в счётчике
    if (p.level === 'error') errors += 1;
    else warns += 1;
  }
  return { errors, warns };
}

/** Ключ проблемы, чтобы узнать её снова (push «новая ошибка»): вид + куда ведёт + заголовок (en) */
export const problemKey = (p) => [p.group, p.code || '', p.target?.tab || '', p.target?.q || '', p.title].join('|');

/* ----------------------------------------------------------------- Заявки */

// Каналы заявок: подключённые считаем, остальные показываем как «не подключён»,
// чтобы было видно, какие маркетинговые каналы ещё не приходят в дашборд
// error — есть ошибка канала (подробно — в «Проблемах»)
const wabotLinked = () => { const b = wabotStatus(); return b.connected || Boolean(b.lastOkAt); };
const REQUEST_SOURCES = [
  { id: 'telegram', connected: () => telegramEnabled, error: () => Boolean(staffGroupFailure()) || (!getStaffChatId() && telegramNeeded()) },
  { id: 'site', connected: () => true },
  { id: 'whatsapp', connected: () => wabotLinked(), error: () => wabotLinked() && (!wabotStatus().connected || Boolean(wabotGroupFailure())) },
  { id: 'instagram', connected: () => false },
  { id: 'facebook', connected: () => false }
];

/**
 * Заявки на дашборде: новые (не взяты в работу), взятые сегодня, всего за
 * сегодня; по каналам — сегодня и за 30 дней. «Сегодня» — по Бангкоку.
 */
export function requestStats(now = Date.now()) {
  const today = new Date(bangkokDayStart(now)).toISOString();
  const since30 = new Date(now - 30 * DAY_MS).toISOString();
  const rows = db.requestsForStats(since30 < today ? since30 : today);
  // Вопросы («Связаться с менеджером») и заявки сотрудников ждут ответа, но в счёт заявок по каналам не идут
  const leads = rows.filter((r) => r.kind !== 'question' && r.sender !== 'staff' && r.sender !== 'b2b');
  const createdToday = leads.filter((r) => r.created_at >= today);
  return {
    waiting: rows.filter((r) => r.status === 'new').length,
    takenToday: rows.filter((r) => r.taken_at && r.taken_at >= today).length,
    today: createdToday.length,
    sources: REQUEST_SOURCES.map((s) => ({
      id: s.id,
      connected: s.connected(),
      error: Boolean(s.error?.()),
      today: createdToday.filter((r) => r.channel === s.id).length,
      days30: leads.filter((r) => r.channel === s.id && r.created_at >= since30).length
    }))
  };
}

/* ------------------------------------------------------------ Брони впереди */

/**
 * Брони и загрузка парка по статусам портала (отчёты группы и события портала).
 * Считаем и машины, и дни: две брони встык — это два куска.
 */
export function bookingOutlook(now = Date.now()) {
  const snapshot = portalSnapshotNow();
  if (!snapshot) return null;
  const cars = snapshot.cars.map((car) => ({ car, segments: parsed(car) }));
  const ahead = (days) => {
    const until = now + days * DAY_MS;
    const found = cars.flatMap(({ car, segments }) => segments
      .filter((s) => s.kind === 'reserve' && s.from > now && s.from <= until).map(() => car.id));
    return { bookings: found.length, vehicles: new Set(found).size };
  };
  const overlap = (s, from, to) => Math.max(0, Math.min(s.to, to) - Math.max(s.from, from));
  const until30 = now + 30 * DAY_MS;
  const bookedMs = cars.reduce((sum, { segments }) => sum + segments
    .filter((s) => s.kind === 'reserve').reduce((acc, s) => acc + overlap(s, now, until30), 0), 0);

  const todayStart = bangkokDayStart(now);
  const todayEnd = todayStart + DAY_MS;
  const today = { pickups: 0, returns: 0 };
  for (const { segments } of cars) {
    for (const s of segments) {
      if (s.kind === 'reserve' && s.from >= todayStart && s.from < todayEnd) today.pickups++;
      // Аренда, которая сразу продолжается (обрезка проверкой «Верно: WS»), — не возврат
      // «После срока» (late) — та же аренда без возврата: возврат по плану сегодня считаем
      const goesOn = segments.some((o) => o !== s && !o.late && o.kind === 'rent' && o.from <= s.to + 60000 && o.to > s.to);
      if (s.kind === 'rent' && !s.late && s.to >= todayStart && s.to < todayEnd && !goesOn) today.returns++;
    }
  }

  // Загрузка по дням: доля «машино-часов» в аренде, в брони и в сервисе
  const capacity = Math.max(1, cars.length) * DAY_MS;
  const load = Array.from({ length: LOAD_DAYS }, (_, i) => {
    const from = todayStart + i * DAY_MS;
    const to = from + DAY_MS;
    const share = (kind) => Math.round((cars.reduce((sum, { segments }) => sum + segments
      .filter((s) => s.kind === kind).reduce((acc, s) => acc + overlap(s, from, to), 0), 0) / capacity) * 100);
    return { date: bangkokIso(from), rent: share('rent'), reserve: share('reserve'), service: share('service') };
  });

  return {
    vehicles: cars.length,
    waitingNow: cars.filter(({ segments }) => segments.some((s) => s.kind === 'reserve' && s.from <= now && now < s.to)).length,
    next7: ahead(7),
    next30: ahead(30),
    bookedDays30: Math.round(bookedMs / DAY_MS),
    today,
    load
  };
}
