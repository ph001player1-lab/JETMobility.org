/**
 * ============================================================================
 * 🔎 Аналитик: карточки «Парка» и Автопроката (решение владельца 13.12)
 * ============================================================================
 * Предупреждения «Нет в Автопрокате», «Нет в парке портала» и «Разная модель». Аналитик карточки сам
 * не правит: он ищет машину в сообщениях рабочей группы (по госномеру, без номера — по модели), в
 * событиях портала и в Автопрокате, пишет вывод и ставит вопрос владельцу и админу. Что выбрал
 * человек — делает кнопка:
 *  - «Нет в Автопрокате»: машина работает (внести в Автопрокат → блок «🔄 Ждём Автопрокат»), это та же
 *    машина под другим номером в Автопрокате, или машины больше нет (в архив, вернуть можно в «Парке»);
 *  - «Нет в парке портала»: добавить карточку из данных Автопроката, та же машина под другим номером,
 *    в Автопрокате нет госномера (внести его туда), или машины больше нет (в архив / не показывать);
 *  - «Разная модель»: одна машина, просто названия разные (запомнить), или верна модель портала
 *    (исправить название в Автопрокате → блок «🔄 Ждём Автопрокат»).
 * Отметки решений — в настройке analyst.fleet_marks: { ключ: { kind, other?, at, by } }, ключи —
 * p:<цифры госномера> (карточка портала), w:<id машины Автопроката>, m:<цифры госномера> (модель).
 * ============================================================================
 */
import * as db from './db.js';
import { nowIso, DAY_MS } from './util.js';
import { HttpError } from './http.js';
import { getWsSnapshot } from './ws/sync.js';
import { getFleet, plateKey, invalidateFleet, portalSnapshotNow } from './fleet.js';
import { saveVehicle, listVehicles, TYPES } from './fleetStore.js';
import { markSold, isSold } from './sold.js';
import { modelKey, sameModel, invalidateStatuses } from './vehicleStatus.js';
import { changePlate, PlateError } from './plateAlias.js';
import { plateChangeValid, PLATE_RULES } from './analystPlates.js';

export const FLEET_RULES = { fleet_nows: 80, fleet_nosheet: 80, fleet_model: 75, fleet_plate: PLATE_RULES.fleet_plate };
const MARKS_KEY = 'analyst.fleet_marks';
const RECENT_DAYS = 30;
const LOOK_DAYS = 90;

const q = {
  byPlate: db.raw.prepare(`SELECT id, ts, author_name, text FROM wa_messages
    WHERE id IN (SELECT message_id FROM wa_message_plates WHERE plate = ? OR plate = ?) AND ts >= ? ORDER BY ts DESC LIMIT 40`),
  like: db.raw.prepare("SELECT id, ts, author_name, text FROM wa_messages WHERE ts >= ? AND text LIKE ? ORDER BY ts DESC LIMIT 400"),
  lastEvent: db.raw.prepare('SELECT kind, at, by_name FROM vehicle_events WHERE plate_key = ? ORDER BY at DESC LIMIT 1'),
  events: db.raw.prepare('SELECT COUNT(*) AS n FROM vehicle_events WHERE plate_key = ? AND at >= ?')
};

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const clip = (s, n = 200) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
// Название из Автопроката без «(9999)» в конце
const wsName = (s) => String(s || '').replace(/\s*\(\d+\)\s*$/, '').trim();

/* ------------------------------------------------------------ Отметки решений */

export function fleetMarks() {
  const m = parse(db.getSetting(MARKS_KEY), {});
  return m && typeof m === 'object' ? m : {};
}

function setMark(key, mark) {
  const m = fleetMarks();
  if (mark) m[key] = mark; else delete m[key];
  db.setSetting(MARKS_KEY, JSON.stringify(m));
}

/* ------------------------------------------------------------ Что известно о машине */

/** Модель без марки: «Honda CB500 X» → «cb500x» (короче 3 знаков — вся модель) */
function coreKey(name) {
  const words = wsName(name).split(/\s+/).filter(Boolean);
  const core = modelKey(words.slice(1).join(' '));
  return core.length >= 3 ? core : modelKey(words.join(' '));
}

/** Сообщения рабочей группы: по госномеру, без номера — по модели в тексте */
function groupMessages({ plate, model }, now) {
  const since = new Date(now - LOOK_DAYS * DAY_MS).toISOString();
  const key = plateKey(plate);
  let rows = [];
  let by = 'plate';
  if (key) rows = q.byPlate.all(plate, key, since);
  else {
    by = 'model';
    const core = coreKey(model);
    // Предварительно — по цифрам модели (или самому длинному слову), точно — по модели без пробелов
    const hint = (/\d+/.exec(core) || [])[0] || wsName(model).split(/\s+/).sort((a, b) => b.length - a.length)[0] || '';
    if (core && hint) rows = q.like.all(since, `%${hint}%`).filter((r) => modelKey(r.text).includes(core)).slice(0, 40);
  }
  const msgs = rows.map((r) => ({ id: r.id, ts: r.ts, author: clip(r.author_name, 40), text: clip(r.text, 300) }));
  const age = (m) => now - Date.parse(m.ts);
  return {
    by, n30: msgs.filter((m) => age(m) <= RECENT_DAYS * DAY_MS).length, n90: msgs.length,
    lastAt: msgs[0]?.ts || null, list: msgs.slice(0, 5)
  };
}

/** События портала по машине (выдача, возврат, бронь, ремонт…) */
function portalEvents(plate, now) {
  const key = plateKey(plate);
  if (!key) return { n90: 0, last: null };
  const last = q.lastEvent.get(key) || null;
  return { n90: q.events.get(key, new Date(now - LOOK_DAYS * DAY_MS).toISOString()).n,
    last: last ? { kind: last.kind, at: last.at, by: clip(last.by_name, 40) || null } : null };
}

/** Занята ли машина в Автопрокате сейчас или дальше (аренда, бронь, ремонт) */
function wsBusy(car, now) {
  return (car.segments || []).filter((s) => Date.parse(s.to) > now).map((s) => ({ kind: s.kind, from: s.from, to: s.to })).slice(0, 4);
}

/** Госномера отличаются одной цифрой (замена, лишняя или пропущенная) или две соседние переставлены */
export function nearPlate(a, b) {
  a = plateKey(a);
  b = plateKey(b);
  if (!a || !b || a === b) return false;
  if (a.length === b.length) {
    const diff = [...a].map((c, i) => (c === b[i] ? -1 : i)).filter((i) => i >= 0);
    if (diff.length === 1) return true;
    return diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]];
  }
  if (Math.abs(a.length - b.length) !== 1) return false;
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  for (let i = 0; i < l.length; i += 1) if (l.slice(0, i) + l.slice(i + 1) === s) return true;
  return false;
}

/* ------------------------------------------------------------ Вид техники для новой карточки */

const CAR_WORDS = /\b(mg|haval|toyota|ford|deepal|byd|mazda|nissan|mitsubishi|isuzu|hyundai|kia|chevrolet|gwm|ora|neta|tesla|suzuki swift|honda (city|jazz|civic|hr-?v|cr-?v)|mercedes|bmw [x\d]|audi|lexus|volvo|omoda|changan|aion)\b/i;
const SCOOTER_WORDS = /\b(click|pcx|adv|nmax|xmax|forza|lambretta|vespa|aerox|scoopy|fino|filano|lead|giorgio|zoomer|qbix|stylo|grand filano|sh ?\d+|x-?max|n-?max)\b/i;

/** Карточка-образец: в портале уже есть такая модель — берём её вид и названия */
function cardFor(car, units) {
  const same = units.find((u) => coreKey(u.wsName || u.model) && coreKey(u.wsName || u.model) === coreKey(car.wsModel));
  const name = wsName(car.wsModel) || 'Vehicle';
  if (same) {
    const v = listVehicles().find((x) => x.id === same.id);
    return { type: v?.type || same.type, brand: v?.brand || same.brand || '', model: v?.model || '', clientModel: v?.clientModel || same.model, like: same.plate };
  }
  const [brand, ...rest] = name.split(/\s+/);
  const type = CAR_WORDS.test(name) ? 'car' : SCOOTER_WORDS.test(name) ? 'scooter' : 'motorcycle';
  return { type, brand: brand || '', model: rest.join(' '), clientModel: name, like: null };
}

/* ------------------------------------------------------------ Вопросы */


/**
 * Вопросы владельцу по карточкам «Парка» и Автопроката — только в hyps (сам Аналитик ничего не меняет).
 * Без сравнения с Автопрокатом (галочка «Не сверять») — ничего
 */
export async function fleetProposals(now, out, hyps) {
  const snap = getWsSnapshot();
  if (!snap) return;
  const fleet = await getFleet().catch(() => null);
  if (!fleet) return;
  const units = fleet.units || [];
  const marks = fleetMarks();
  const portal = portalSnapshotNow();
  const portalCar = (plate) => (portal?.cars || []).find((c) => plateKey(c.plate) === plateKey(plate)) || null;
  const wsPlates = new Set(snap.cars.map((c) => plateKey(c.plate)).filter(Boolean));
  const unitKeys = new Set(units.map((u) => plateKey(u.plate)).filter(Boolean));
  const noWs = units.filter((u) => plateKey(u.plate) && !wsPlates.has(plateKey(u.plate)));
  const noSheet = snap.cars.filter((c) => !unitKeys.has(plateKey(c.plate)));
  const vehicles = new Map(listVehicles().map((v) => [plateKey(v.plate), v]));

  // «Нет в Автопрокате»: карточка портала. Пара «та же машина» — один вопрос (со стороны портала)
  const covered = new Set();
  for (const u of noWs) {
    const pk = plateKey(u.plate);
    if (marks[`p:${pk}`] || isSold(u.plate)) continue;
    const msgs = groupMessages({ plate: u.plate }, now);
    const ev = portalEvents(u.plate, now);
    const pc = portalCar(u.plate);
    const busy = Boolean(pc && ['rent', 'reserve', 'service'].includes(pc.status));
    // Та же машина в Автопрокате под другим номером (опечатка) или вовсе без номера
    const similar = noSheet.filter((c) => sameModel(c.wsModel, [u.wsName, u.model]) && (nearPlate(c.plate, u.plate) || !plateKey(c.plate)))
      .slice(0, 3).map((c) => ({ key: `same:${c.id}`, wsId: c.id, plate: c.plate || '', model: wsName(c.wsModel), typo: Boolean(plateKey(c.plate)) }));
    for (const x of similar) covered.add(x.wsId);
    const recent = msgs.n30 > 0 || busy || ev.n90 > 0;
    const quiet = !msgs.n90 && !ev.n90 && !busy;
    let best = 'keep';
    let conf = recent ? 85 : 70;
    const why = [];
    if (similar.length === 1) { best = similar[0].key; conf = similar[0].typo ? 85 : 80; why.push(similar[0].typo ? 'typo' : 'ws_no_plate'); }
    else if (quiet) { best = 'archive'; conf = 70; why.push('quiet'); }
    else why.push(busy ? 'portal_busy' : msgs.n30 ? 'group_recent' : 'portal_events');
    hyps.push({
      key: `fleet:nows:${pk}:${similar.map((s) => s.wsId).join(',')}`, rule: 'fleet_nows', kind: 'fleet', target: `car:${pk}`, confidence: conf,
      data: { mode: 'nows', plate: u.plate, model: u.model, vehicleId: vehicles.get(pk)?.id || u.id || null, portalStatus: pc?.status || null,
        msgs, portal: ev, similar, why, best, options: ['keep', 'rented', ...similar.map((s) => s.key), 'archive', 'none'] }
    });
  }

  // «Нет в парке портала»: машина Автопроката
  for (const c of noSheet) {
    const pk = plateKey(c.plate);
    if (marks[`w:${c.id}`] || (pk && isSold(c.plate)) || covered.has(c.id)) continue;
    const msgs = groupMessages({ plate: c.plate, model: c.wsModel }, now);
    const busy = wsBusy(c, now);
    const similar = noWs.filter((u) => sameModel(c.wsModel, [u.wsName, u.model]) && (pk ? nearPlate(c.plate, u.plate) : true))
      .slice(0, 3).map((u) => ({ key: `same:${vehicles.get(plateKey(u.plate))?.id || u.id}`, vehicleId: vehicles.get(plateKey(u.plate))?.id || u.id, plate: u.plate, model: u.model, typo: Boolean(pk) }));
    const card = pk ? cardFor(c, units) : null;
    // Другие машины этой модели в портале: без госномера сообщения о модели могут быть про них
    const twins = units.filter((u) => coreKey(u.wsName || u.model) === coreKey(c.wsModel)).map((u) => u.plate).slice(0, 5);
    const recent = msgs.n30 > 0 || busy.length > 0;
    const quiet = !msgs.n90 && !busy.length;
    let best;
    let conf;
    const why = [];
    if (similar.length === 1) { best = similar[0].key; conf = similar[0].typo ? 85 : 80; why.push(similar[0].typo ? 'typo' : 'ws_no_plate'); }
    else if (pk && recent) { best = 'add'; conf = 85; why.push(busy.length ? 'ws_busy' : 'group_recent'); }
    else if (pk && !quiet) { best = 'add'; conf = 70; why.push('group_old'); }
    else if (!pk && busy.length) { best = 'wsfix'; conf = 75; why.push('ws_busy'); }
    else { best = 'ignore'; conf = 70; why.push('quiet'); }
    const options = [...(pk ? ['add'] : []), ...similar.map((s) => s.key), ...(pk ? [] : ['wsfix']), 'ignore', 'none'];
    hyps.push({
      key: `fleet:nosheet:${c.id}:${pk}:${similar.map((s) => s.vehicleId).join(',')}`, rule: 'fleet_nosheet', kind: 'fleet', target: pk ? `car:${pk}` : `ws:${c.id}`, confidence: conf,
      data: { mode: 'nosheet', plate: c.plate || '', model: wsName(c.wsModel), wsId: c.id, wsStatus: c.status || null, wsBusy: busy,
        msgs, similar, twins, card, why, best, options }
    });
  }

  // «Разная модель»: одна машина, а названия в портале и Автопрокате разные
  const unitByKey = new Map(units.map((u) => [plateKey(u.plate), u]));
  for (const c of snap.cars) {
    const pk = plateKey(c.plate);
    const u = pk ? unitByKey.get(pk) : null;
    if (!u || marks[`m:${pk}`] || sameModel(c.wsModel, [u.wsName, u.model])) continue;
    const msgs = groupMessages({ plate: c.plate }, now);
    const pCore = coreKey(u.wsName || u.model);
    const wCore = coreKey(c.wsModel);
    const said = { portal: 0, ws: 0 };
    for (const m of msgs.list) {
      const k = modelKey(m.text);
      if (pCore && k.includes(pCore)) said.portal += 1;
      if (wCore && k.includes(wCore)) said.ws += 1;
    }
    // Группа называет модель портала — неверно название в Автопрокате; модель Автопроката — карточку правите вы
    const best = said.ws > said.portal ? 'card' : said.portal > said.ws ? 'portal' : 'alias';
    const conf = best === 'alias' ? 60 : 75;
    hyps.push({
      key: `fleet:model:${pk}:${modelKey(c.wsModel)}`, rule: 'fleet_model', kind: 'fleet', target: `car:${pk}`, confidence: conf,
      data: { mode: 'model', plate: c.plate, model: u.model, wsModel: wsName(c.wsModel), vehicleId: vehicles.get(pk)?.id || u.id || null,
        msgs, said, why: [best === 'alias' ? 'no_mentions' : 'group_names'], best, options: ['alias', 'portal', 'card', 'none'] }
    });
  }
}

/* ------------------------------------------------------------ Ответ и проверка */

// «В аренде» (решение 22.12) — и у догадок, заведённых раньше (их варианты в базе без него)
export const FLEET_ANSWERS = (h, a) => (h.data.options || []).includes(a) || (h.data.mode === 'nows' && a === 'rented');

/** Вопрос ещё в силе: предупреждение есть и решения по нему нет */
export function fleetStillValid(d) {
  // «Сменили госномер» (analystPlates.js) — без Автопроката
  if (d.mode === 'plate') return plateChangeValid(d);
  const snap = getWsSnapshot();
  if (!snap) return false;
  const marks = fleetMarks();
  const pk = plateKey(d.plate);
  const ws = snap.cars.find((c) => (d.wsId ? c.id === d.wsId : plateKey(c.plate) === pk)) || null;
  const card = pk ? listVehicles().find((v) => plateKey(v.plate) === pk) : null;
  if (d.mode === 'nows') return Boolean(card) && !marks[`p:${pk}`] && !isSold(d.plate) && !snap.cars.some((c) => plateKey(c.plate) === pk);
  if (d.mode === 'nosheet') return Boolean(ws) && !marks[`w:${d.wsId}`] && !(pk && (card || isSold(d.plate)));
  if (d.mode === 'model') return Boolean(ws && card) && !marks[`m:${pk}`] && !sameModel(ws.wsModel, [`${card.brand || ''} ${card.model || ''}`.trim(), card.clientModel]);
  return false;
}

/** Сделать выбранное. Возвращает, что сделано (для «Решено»), или null («по-другому» — ничего) */
export function fleetDecide(h, a, by) {
  const d = h.data;
  if (!fleetStillValid(d)) throw new HttpError(409, 'gone');
  const pk = plateKey(d.plate);
  const mark = (kind, extra = {}) => ({ kind, at: nowIso(), by: by.name, ...extra });
  const note = `🔎 ${by.name}`;
  if (a === 'none') return null;
  if (d.mode === 'plate') {
    if (a !== 'change') throw new HttpError(400, 'bad_answer');
    try {
      changePlate(d.vehicleId, d.newPlate, by.email);
    } catch (err) {
      if (err instanceof PlateError) throw new HttpError(409, err.code);
      throw err;
    }
    invalidateFleet();
    invalidateStatuses();
    import('./deals.js').then((m) => m.invalidateDeals()).catch(() => null);
    import('./publicApi.js').then((m) => m.resetCatalog()).catch(() => null);
    return { act: 'plate', other: d.newPlate };
  }
  if (d.mode === 'nows') {
    if (a === 'keep') { setMark(`p:${pk}`, mark('keep')); return { act: 'keep' }; }
    // Наша, но в аренде: портал этого не знает (показывает свободной) — клиентам не предлагать, пока не внесут
    // в Автопрокат с арендой (fleet.js clientHiddenPlates); дальше сверка статуса с Автопрокатом как обычно
    if (a === 'rented') { setMark(`p:${pk}`, mark('keep', { rented: true })); return { act: 'keep', rented: true }; }
    if (a === 'archive') {
      markSold({ plate: d.plate, reason: 'other', model: d.model, note: `${note}: нет в Автопрокате, без движения` }, by.email);
      invalidateFleet();
      return { act: 'archive' };
    }
    const s = (d.similar || []).find((x) => x.key === a);
    if (!s) throw new HttpError(400, 'bad_answer');
    setMark(`p:${pk}`, mark('same', { other: s.plate, ws: s.wsId }));
    setMark(`w:${s.wsId}`, mark('same', { other: d.plate }));
    return { act: 'same', other: s.plate || null };
  }
  if (d.mode === 'nosheet') {
    if (a === 'add') {
      const c = d.card || {};
      if (!pk || !TYPES.includes(c.type)) throw new HttpError(409, 'gone');
      const v = saveVehicle({ plate: d.plate, type: c.type, brand: c.brand, model: c.model, clientModel: c.clientModel,
        comment: `🔎 Добавлено по данным Автопроката (${d.model}), решение: ${by.name}` }, by.email);
      invalidateFleet();
      return { act: 'add', vehicleId: v?.id || null };
    }
    if (a === 'wsfix') { setMark(`w:${d.wsId}`, mark('wsfix')); return { act: 'wsfix' }; }
    if (a === 'ignore') {
      if (pk) {
        markSold({ plate: d.plate, reason: 'other', wsModel: d.model, note: `${note}: нет в парке портала, в Автопрокате без движения` }, by.email);
        invalidateFleet();
      } else setMark(`w:${d.wsId}`, mark('ignore'));
      return { act: 'ignore' };
    }
    const s = (d.similar || []).find((x) => x.key === a);
    if (!s) throw new HttpError(400, 'bad_answer');
    setMark(`w:${d.wsId}`, mark('same', { other: s.plate }));
    setMark(`p:${plateKey(s.plate)}`, mark('same', { other: d.plate, ws: d.wsId }));
    return { act: 'same', other: s.plate };
  }
  if (d.mode === 'model') {
    if (a === 'alias') { setMark(`m:${pk}`, mark('alias', { other: d.wsModel })); return { act: 'alias' }; }
    if (a === 'portal') { setMark(`m:${pk}`, mark('wsname', { other: d.model })); return { act: 'wsname' }; }
    if (a === 'card') return null;
  }
  throw new HttpError(400, 'bad_answer');
}
