/**
 * ============================================================================
 * 🔎 Аналитик ⑦ — сверка данных портала (решение владельца 12.12)
 * ============================================================================
 * ИИ-бот под Кадровиком (почти всё — правилами, без ИИ). Сверяет портал, рабочую группу WhatsApp
 * и Автопрокат (WS); шаг 2 (13.12) — деньги: касса портала, отчёты групп, договоры, отчёт бухгалтера
 * и записи Счетовода (правила pay_* / exp_* / money_check — в analystMoney.js).
 * Уверен (не ниже порога, по умолчанию 90 %) — делает сам и пишет в журнал с «Отменить».
 * Не уверен — гипотеза: строка в ⚠ (владелец и админ) и во вкладке «🔎 Аналитик» с вариантами ответа.
 *
 * Правила (уверенность):
 *  - link_model_dates  — модель и даты брони или аренды совпали ровно с одной открытой заявкой
 *                        (и у заявки — ровно одна такая бронь): 95, даты ±1 день — 93, только начало — 91;
 *  - link_plate_dates  — госномер из заявки и даты: 96;
 *  - link_name_plus    — имя клиента и ещё модель или даты: 92 / 94, имя, модель и даты — 97;
 *  - link_latest       — тот же телефон или ник у нескольких открытых заявок одного клиента: бронь —
 *                        к последней (93), остальные — гипотеза «объединить»;
 *  - group_over_ws / portal_over_ws — портал (отчёт группы или действие в портале) и Автопрокат
 *                        расходятся 3 рабочих часа, Автопрокат после этого не менялся — «Верно: портал» (93 / 92);
 *  - fill_vin / fill_color / fill_mileage / fill_year — пустое поле карточки техники, значение есть
 *                        в договорах (VIN, цвет, пробег) или в Автопрокате (год): 95 / 93 / 95 / 92;
 *  - doc_*             — новый срок налога и страховки: дата в сообщении группы 95, ответ в группе 95,
 *                        фото документа (читает ИИ) 93, расход «Налог»/«Страховка» 92, догадка 80 (analystDocs.js);
 *  - obs_fix           — запись Наблюдателя (вид, госномер, даты) расходится с текстом сообщения группы:
 *                        уверенность — от ИИ; 4 раза в день, сообщения за 2 дня (analystObserver.js).
 *  - obs_text          — то же, но новая запись прямо написана в отчёте («Delivery: 900 thb»): 97 (reportProof.js);
 *  - booking_unissued  — бронь так и не выдали: закрывает сам, 95 (analystStale.js, решение 25.12);
 *  - booking_issued    — выдали, а отчёта нет (аренда в Автопрокате, задание забрать): вносит аренду, 95 (analystIssued.js);
 *  - money_return / rent_stale — аренда закончилась, а возврата нет: вернули залог — 92, просрочка больше
 *                        двух недель и в Автопрокате свободна — 92 (analystStatus.js, решение 25.12);
 * Учится: по каждому правилу считает сделано / отменено / подтвердилось / не подтвердилось.
 * Правило, которое часто поправляют (больше 20 % из 5 и больше), теряет 15 пунктов — дальше спрашивает.
 * Перепроверка раз в час: привязку не отвязали за 3 дня — подтвердилась; Автопрокат догнал портал —
 * подтвердилось; человек поставил «Верно: Автопрокат» или исправил поле — не подтвердилось.
 * Деньги: деньги без машины → к аренде, расход без машины → к машине, после аренды — договор, группа,
 * портал и бухгалтер сходятся? (не сходятся — вопрос; не хватает в портале — просьба бухгалтеру внести). Суммы не меняет.
 * Пробный режим (analyst.dry): только план, «Применить» нажимает владелец или админ. С 13.12 выключен: при
 * первом обходе после обновления план применяется один раз (analyst.dry_exit), дальше Аналитик работает сам.
 * Никогда: не удаляет, не меняет суммы и то, что ввели люди, не пишет клиентам. Брони отменяет только по ответу
 * сотрудника (решение 22.12) и те, что так и не выдали (решение 25.12), — всегда с «↩ Отменить».
 * Таблицы: analyst_actions, analyst_hypotheses, analyst_rules (миграция 53).
 * ============================================================================
 */
import * as db from './db.js';
import { nowIso, DAY_MS, workingMinutes } from './util.js';
import { HttpError, sendJson, readJson } from './http.js';
import { isOwnerOrAdmin } from './opPerms.js';
import { aiBotSettings } from './itSettings.js';
import { aiRolePerms, AI_ANALYST_ROLE } from './access.js';
import { allCandidates, scanSince, matchOf, modelKey, linkRequest, unlinkRequest, linkState, allLinks, openRequests, sameTrip, fitScore, wheels } from './requestLinks.js';
import { unmergeRequest, wasSplit } from './requestMerge.js';
import { getPortalSnapshot, portalSnapshotNow, invalidateFleet, plateKey } from './fleet.js';
import { addCheck, lastCheckOf, checksAfter, removeCheck, getEvent, setEventWa, statusChangeText } from './vehicleStatus.js';
import { postFleetEvent } from './wabot.js';
import { portalMark } from './groupReport.js';
import { logEvent } from './apEvents.js';
import { L } from './phrase.js';
import { listVehicles, fillVehicleField, clearFilledField, getVehicle } from './fleetStore.js';
import { isSold } from './sold.js';
import { tail9 } from './agentClients.js';
import * as ws from './ws/api.js';
import { STATUS_RULES, statusRuleProposals, statusOptions, statusView, optionOf, bestKey, applyStatusOption, undoEndService, undoRentUntil, statusRuleValid, doneMsgApplied, MONEY_MODES } from './analystStatus.js';
import { unmarkWsMistake } from './wsMissing.js';
import { isBookingMode, undoBooking, movesBooking, stillClash, movedText } from './analystBookings.js';
import { oldMatter } from './analystQuiet.js';
import { staleProposals, staleOpen, closeStale, issuedAfterClose } from './analystStale.js';
import { issueStale, undoIssued, issuedUndone } from './analystIssued.js';
import { repairCostOpen } from './repairCosts.js';
import { MONEY_RULES, MONEY_KINDS, FIN_KINDS, isAccountant, mayAnswerKind, moneyProposals, moneyStillValid, moneyApply, moneyUndo, MONEY_ANSWERS, moneyDecide, moneyVerdict, moneyWhat } from './analystMoney.js';
import { dupExpense } from './moneyReplaced.js';
import { DOC_RULES, docProposals, renewalValid, writeDoc, undoDoc } from './analystDocs.js';
import { PHOTO_RULES } from './analystPhotoRules.js';
import { YEAR_RULES } from './yearAsk.js';
import { photoProposals, photoStillValid, photoApply, photoUndo, photoDecide, photoTick } from './analystPhotos.js';
import { FLEET_RULES, fleetProposals, FLEET_ANSWERS, fleetStillValid, fleetDecide } from './analystFleet.js';
import { PLATE_RULES, plateProposals, strangerProposals, strangerValid } from './analystPlates.js';
import { VEHICLE_RULES, vehicleProposals } from './analystVehicle.js';
import { DATE_RULES, dateTypoProposals } from './analystDateTypos.js';
import { OBS_RULES, obsStillValid, obsApply, obsUndo, OBS_ANSWERS, obsDecide, obsVerdict, obsGone, observerTick, checkObserver } from './analystObserver.js';
import { setReader, readMissed } from './groupReader.js';
import { foldSameRents } from './analystSameRent.js';
import { serviceBySwap } from './analystSwap.js';
import { ACT_RULES, actStillValid, actApply, actUndo, ACT_ANSWERS, actDecide, actVerdict, actTick, cashExists, repairProposals, agentProposals } from './analystActs.js';

export const BY = { email: 'ai:analyst', name: '🔎 Аналитик' };

/**
 * Аналитик поменял статус не по сообщению группы (по деньгам или по ответу во вкладке) — в рабочую группу
 * «Status update»: сейчас, было, причина, как исправление вручную. По ответу в группе — не пишем: там всё уже есть.
 */
async function groupStatusUpdate(eventId, vehicle, before, reason, who = 'Analyst') {
  const e = getEvent(eventId);
  if (!e) return;
  try {
    const wa = await postFleetEvent(statusChangeText(e, vehicle, before, reason, who));
    setEventWa(e.id, wa.status, wa.error || null);
  } catch (err) { console.error(`Analyst status update #${eventId}:`, err.message); }
}

/**
 * Бронь перенесли сами на такую же технику (решение владельца 01.01.2027) — рабочая группа и пульт узнают сразу:
 * курьер повезёт ту, что в сообщении. undone — кто отменил перенос
 */
function tellMoved(d, undone = null) {
  const id = d.moveTo?.added?.[0] || d.moveTo?.moved?.[0]?.id || null;
  const text = movedText(d, { mark: portalMark(id, undone?.name || 'Analyst'), back: Boolean(undone) });
  if (!text) return;
  logEvent({ module: 'alerts', kind: 'moved', plate: d.plate,
    title: undone ? L`Перенос брони отменён: ${d.model} ${d.moveTo?.to || ''} → ${d.plate}` : L`Бронь перенесена сама: ${d.model} ${d.plate} → ${d.moveTo?.to || ''}`,
    text: undone ? '' : 'Модель та же, все дни свободна. Отменить: «Аналитик» → «Сделал сам».', by: undone?.name || BY.name });
  postFleetEvent(text).catch((err) => console.error('Analyst: moved booking not told to the group:', err.message));
}

/** Причина возврата по деньгам — для группы, по-английски */
function moneyReason(d) {
  if (d.mode === 'rent_stale') return `rental ended ${String(d.until).slice(8, 10)}.${String(d.until).slice(5, 7)}, no extension and no return report for ${d.days} days, free in Avtoprokat — closed by the Analyst`;
  const r = d.refund;
  const when = r?.at ? ` ${String(r.at).slice(8, 10)}.${String(r.at).slice(5, 7)}` : '';
  return `deposit returned${when}${r ? ` (${r.amount} ${String(r.currency || '').toLowerCase()})` : ''}, no return report in the group — found by the Analyst`;
}

/** Почему снят ремонт — заметка к «свободна» в карточке машины */
function repairNote(d) {
  const said = d.text ? `в рабочей группе «${String(d.text).slice(0, 120)}»` : '';
  if (d.why !== 'rent') return `🔎 Аналитик: ${said || 'ремонт закончен'}`;
  const end = d.endSrc === 'group' ? said : d.endSrc === 'job' ? `заявку на ремонт S-${d.jobId} закрыл ${d.jobBy}` : 'конец ремонта — день перед выдачей';
  return `🔎 Аналитик: ремонт закончен — машину выдали клиенту, аренда оплачена; ${end}`;
}
const SCAN_BACK_MS = 14 * DAY_MS;
const WAIT_MIN = 180;                 // рабочих минут расхождения с Автопрокатом до «Верно: портал»
const LINK_OK_MS = 3 * DAY_MS;        // привязку не отвязали за 3 дня — подтвердилась
const FIELD_OK_MS = 7 * DAY_MS;       // поле не исправили за неделю — подтвердилось
const DEMOTE = 15;

// Базовая уверенность правил (без поправки на точность)
export const RULES = {
  link_model_dates: 95, link_plate_dates: 96, link_name_plus: 94, link_latest: 93, merge_rent: 95,
  group_over_ws: 93, portal_over_ws: 92,
  fill_vin: 95, fill_color: 93, fill_mileage: 95, fill_year: 92,
  ...STATUS_RULES,
  ...MONEY_RULES,
  ...DOC_RULES,
  ...PHOTO_RULES,
  ...YEAR_RULES,
  ...FLEET_RULES,
  ...PLATE_RULES,
  ...VEHICLE_RULES,
  ...DATE_RULES,
  ...OBS_RULES,
  ...ACT_RULES,
  // Перенос брони из Автопроката по скриншоту (wsImport.js): совпали госномер и даты, есть имя и телефон
  ws_import: 95,
  // Бронь отменена или перенесена по ответу сотрудника на вопрос Аналитика (analystBookingAnswer.js)
  book_answer: 95,
  booking_unissued: 95,
  // Бронь выдали без отчёта: аренда в Автопрокате или задание забрать технику (analystIssued.js)
  booking_issued: 95
};
const TASK_OF_RULE = (rule) => (rule.startsWith('link_') || rule === 'merge_rent' || rule === 'agent_detect' ? 'links'
  : rule in MONEY_RULES || rule === 'cash_msg' ? 'money'
    : rule.endsWith('_over_ws') || rule in STATUS_RULES || rule in OBS_RULES || rule in ACT_RULES || rule in DATE_RULES || rule === 'ws_import' || rule === 'book_answer' || rule === 'booking_unissued' || rule === 'booking_issued' ? 'status' : 'fields');

// Пустые поля карточки, которые показываем в «Чего не хватает» (часть Аналитик заполняет сам)
export const MISSING_FIELDS = ['vin', 'mileage', 'year', 'color', 'taxUntil', 'cascoUntil', 'serviceDate'];

const q = {
  action: db.raw.prepare('SELECT * FROM analyst_actions WHERE id = ?'),
  actionByKey: db.raw.prepare('SELECT id FROM analyst_actions WHERE key = ?'),
  addAction: db.raw.prepare(`INSERT INTO analyst_actions (at, key, rule, kind, target, data, confidence, state, applied_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  setAction: db.raw.prepare('UPDATE analyst_actions SET state = ?, data = ?, applied_at = ? WHERE id = ?'),
  setActionData: db.raw.prepare('UPDATE analyst_actions SET data = ? WHERE id = ?'),
  undoAction: db.raw.prepare("UPDATE analyst_actions SET state = 'undone', undone_at = ?, undone_by = ?, verdict = 'wrong', checked_at = ? WHERE id = ?"),
  verdict: db.raw.prepare('UPDATE analyst_actions SET verdict = ?, checked_at = ? WHERE id = ?'),
  // Сам снял своё закрытие брони: не ошибка правила
  reopened: db.raw.prepare("UPDATE analyst_actions SET state = 'undone', undone_at = ?, undone_by = ? WHERE id = ? AND state = 'applied'"),
  planned: db.raw.prepare("SELECT * FROM analyst_actions WHERE state = 'planned' ORDER BY id"),
  unchecked: db.raw.prepare("SELECT * FROM analyst_actions WHERE state = 'applied' AND verdict IS NULL ORDER BY id"),
  journal: db.raw.prepare("SELECT * FROM analyst_actions WHERE state != 'planned' ORDER BY id DESC LIMIT ?"),
  // Сделанные действия по сообщениям группы за 30 дней (поломка у клиента: задача менеджеру → заявка механику)
  recentActs: db.raw.prepare("SELECT id, data FROM analyst_actions WHERE kind = 'act' AND state = 'applied' AND applied_at > ?"),
  yesActHyps: db.raw.prepare("SELECT id, data FROM analyst_hypotheses WHERE kind = 'act' AND state = 'yes' AND decided_at > ?"),
  between: db.raw.prepare("SELECT id, at, applied_at, kind, rule, target, state FROM analyst_actions WHERE state IN ('applied', 'undone') AND applied_at > ? AND applied_at <= ? ORDER BY applied_at DESC LIMIT ?"),
  hyp: db.raw.prepare('SELECT * FROM analyst_hypotheses WHERE id = ?'),
  hypByKey: db.raw.prepare('SELECT id, state FROM analyst_hypotheses WHERE key = ?'),
  actionDataByKey: db.raw.prepare('SELECT data FROM analyst_actions WHERE key = ?'),
  hypsOfTarget: db.raw.prepare('SELECT key, state, answer, data FROM analyst_hypotheses WHERE kind = ? AND target = ? ORDER BY id DESC LIMIT 20'),
  hypDataByKey: db.raw.prepare('SELECT data FROM analyst_hypotheses WHERE key = ?'),
  addHyp: db.raw.prepare(`INSERT INTO analyst_hypotheses (at, key, rule, kind, target, data, confidence) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO NOTHING`),
  openHyps: db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE state = 'open' ORDER BY id"),
  fixedSinceN: db.raw.prepare("SELECT COUNT(*) AS n FROM analyst_actions WHERE state = 'applied' AND applied_at > ?"),
  decidedHyps: db.raw.prepare("SELECT * FROM analyst_hypotheses WHERE state != 'open' ORDER BY decided_at DESC LIMIT ?"),
  hypsBetween: db.raw.prepare("SELECT id, decided_at, kind, state FROM analyst_hypotheses WHERE state IN ('yes', 'no') AND decided_by = ? AND decided_at > ? AND decided_at <= ? LIMIT ?"),
  decide: db.raw.prepare('UPDATE analyst_hypotheses SET state = ?, answer = ?, decided_by = ?, decided_at = ? WHERE id = ? AND state = ?'),
  // «Нет, по-другому» — почему (кнопка-причина или свои слова): Аналитик учится и видно в «Решённых»
  setReason: db.raw.prepare('UPDATE analyst_hypotheses SET reason = ? WHERE id = ?'),
  gone: db.raw.prepare("UPDATE analyst_hypotheses SET state = 'gone', decided_at = ? WHERE id = ? AND state = 'open'"),
  reopen: db.raw.prepare("UPDATE analyst_hypotheses SET state = 'open', decided_at = NULL WHERE id = ? AND state = 'gone'"),
  hypFull: db.raw.prepare('SELECT id, state, data FROM analyst_hypotheses WHERE key = ?'),
  goneKey: db.raw.prepare("UPDATE analyst_hypotheses SET state = 'gone', decided_at = ? WHERE key = ? AND state = 'open'"),
  setHypData: db.raw.prepare('UPDATE analyst_hypotheses SET data = ? WHERE id = ?'),
  rule: db.raw.prepare('SELECT * FROM analyst_rules WHERE rule = ?'),
  rules: db.raw.prepare('SELECT * FROM analyst_rules'),
  bump: (col) => db.raw.prepare(`INSERT INTO analyst_rules (rule, ${col}) VALUES (?, 1) ON CONFLICT(rule) DO UPDATE SET ${col} = ${col} + 1`),
  docs: db.raw.prepare("SELECT id, kind, contract_id, data, created_at FROM documents WHERE kind IN ('contract', 'return') ORDER BY id")
};
const bumpQ = {};
const bump = (rule, col) => (bumpQ[col] ||= q.bump(col)).run(rule);

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
/** Предложение по полю — продление срока (налог, страховка): в карточке уже есть старый срок или он пуст, но записан в old */
const isRenewal = (d) => d && Object.prototype.hasOwnProperty.call(d, 'old') && ['taxUntil', 'cascoUntil'].includes(d.field);
// ⚠ пересчитать сразу после действия (dashboard.js сам импортирует этот модуль — поэтому позже)
// ⚠ и «неуверенность данных» — пересчитать после ответа или действия
const freshProblems = () => Promise.all([
  import('./dashboard.js').then((m) => m.resetProblemsCache()).catch(() => null),
  import('./uncertainty.js').then((m) => m.invalidateUncertainty()).catch(() => null)
]);
const pctOf = (n, d) => (d ? Math.round((n / d) * 100) : null);

/* ------------------------------------------------------------ Настройки */

export const analystOn = () => aiBotSettings('analyst').on;
export const isDry = () => db.getSetting('analyst.dry') === '1';
export function threshold() {
  const n = Number(db.getSetting('analyst.threshold'));
  return Number.isFinite(n) && n >= 80 && n <= 99 ? Math.round(n) : 90;
}
/** Что Аналитику разрешено ролью «🔎 ИИ: Аналитик» в «Доступах»: { links, status, fields, questions, money } */
export function analystTasks() {
  const p = aiRolePerms(AI_ANALYST_ROLE);
  return { links: p.links === 'on', status: p.status === 'on', fields: p.fields === 'on', questions: p.questions === 'on', money: p.money === 'on' };
}

/** Уверенность правила с поправкой на точность: часто поправляют — на 15 меньше */
export function confidenceOf(rule, base = RULES[rule] ?? 80) {
  const r = q.rule.get(rule);
  if (!r) return base;
  const bad = r.undone + r.rejected;
  const total = r.applied + r.rejected;
  return total >= 5 && bad / total > 0.2 ? base - DEMOTE : base;
}

/* ------------------------------------------------------------ Даты и модели */

/** День 'YYYY-MM-DD' из 'YYYY-MM-DD…' или 'DD.MM.YYYY' */
export function dayOf(v) {
  const s = String(v || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})/.exec(s);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
}
const dayDiff = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS);

/** Те же даты: 'exact' — оба дня; 'near' — начало то же, конец ±1 день; 'start' — конца у брони нет; null — нет */
export function datesMatch(c, r) {
  const cf = dayOf(c.from);
  const rf = dayOf(r.date_from);
  if (!cf || !rf || cf !== rf) return null;
  const ct = dayOf(c.to);
  const rt = dayOf(r.date_to);
  if (!ct || !rt) return 'start';
  if (ct === rt) return 'exact';
  return Math.abs(dayDiff(ct, rt)) <= 1 ? 'near' : null;
}

/** Та же модель: «Honda ADV 350 (2024)» = «ADV 350»; короткое название — с цифрой или из двух слов */
export function modelMatch(a, b) {
  const x = modelKey(a);
  const y = modelKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x.split(' '), y.split(' ')] : [y.split(' '), x.split(' ')];
  if (!(short.some((w) => /\d/.test(w)) || short.length >= 2)) return false;
  return short.every((w) => long.includes(w));
}

const plateIn = (plate, text) => {
  const k = plateKey(plate);
  return Boolean(k) && k.length >= 3 && new RegExp(`(^|\\D)${k}(\\D|$)`).test(String(text || '').replace(/[\s-]/g, ''));
};
const brief = (c) => ({ ref: c.ref, kind: c.kind, plate: c.plate || '', model: c.model || '', from: c.from || null, to: c.to || null, name: c.name || '', at: c.at, by: c.by || null });
const reqBrief = (r) => ({ id: r.id, name: r.client_name || '', model: r.model || '', from: dayOf(r.date_from), to: dayOf(r.date_to), status: r.status, at: r.created_at });

/* ------------------------------------------------------------ Предложения: заявки */

/**
 * Брони и аренды без заявки → открытые заявки. Обход «по телефону и нику» (requestLinks.js)
 * уже привязал однозначные; здесь — то, что он пропустил.
 */
async function linkProposals(now, out, hyps) {
  const open = openRequests(now);
  if (!open.length) return;
  // С создания самой старой открытой заявки (решение 22.12): вопросы, заявки без модели и дат, брони только в Автопрокате
  const list = await allCandidates(Math.min(now - SCAN_BACK_MS, scanSince(open, now)), now);
  if (!list.length) return;
  const links = allLinks();
  const taken = new Set(links.filter((l) => l.state === 'linked').map((l) => l.ref));
  const refused = new Set(links.filter((l) => l.state === 'no').map((l) => `${l.request_id}|${l.ref}`));
  const hasKind = new Set(links.filter((l) => l.state === 'linked').map((l) => `${l.request_id}|${l.kind}`));
  const fresh = list.filter((c) => !c.owner && !taken.has(c.ref));
  // Пары «бронь — заявка» и как совпали
  const pairs = [];
  for (const c of fresh) {
    for (const r of open) {
      if (Date.parse(r.created_at) > Date.parse(c.at) + DAY_MS) continue;     // заявка — до брони (не позже суток после)
      if (refused.has(`${r.id}|${c.ref}`) || hasKind.has(`${r.id}|${c.kind}`)) continue;
      const who = matchOf(c, r);
      const dates = datesMatch(c, r);
      const model = modelMatch(c.model, r.model);
      const plate = c.plate && (plateIn(c.plate, r.comment) || plateIn(c.plate, r.free_units));
      pairs.push({ c, r, who, dates, model, plate });
    }
  }
  const byRef = new Map();
  for (const p of pairs) {
    if (!byRef.has(p.c.ref)) byRef.set(p.c.ref, []);
    byRef.get(p.c.ref).push(p);
  }

  // 1) Тот же телефон или ник у нескольких заявок одного клиента — к той, что подходит по датам и модели
  //    (одинаково подходят — к последней). Аренда: остальные на те же даты объединит clientRequests.js; бронь — «объединить?»
  for (const [ref, ps] of byRef) {
    const sure = ps.filter((p) => p.who === 'phone' || p.who === 'nick');
    if (sure.length < 2) continue;
    const phones = new Set(sure.map((p) => tail9(p.r.client_phone) || p.r.client_username || p.r.client_chat_id));
    if (phones.size !== 1) continue;
    const latest = sure.reduce((a, b) => ((fitScore(b.c, b.r) - fitScore(a.c, a.r) || b.r.id - a.r.id) > 0 ? b : a));
    out.push(linkProp('link_latest', latest, RULES.link_latest));
    byRef.delete(ref);
    // Заявка на другие даты или машина вместо мото — это другая аренда, про неё не спрашиваем
    const twins = sure.filter((p) => p !== latest && sameTrip(p.c, p.r) !== false && !(wheels(p.r.vehicle_type) && wheels(p.c.type) && wheels(p.r.vehicle_type) !== wheels(p.c.type)));
    const others = twins.map((p) => p.r.id).sort((a, b) => a - b);
    if (!others.length || (latest.c.kind === 'rent' && mayMerge())) continue;
    hyps.push({ key: `merge:${latest.r.id}:${others.join(',')}`, rule: 'link_latest', kind: 'merge', target: `req:${latest.r.id}`,
      data: { mainId: latest.r.id, others, name: latest.r.client_name || '', requests: [latest, ...twins].map((p) => reqBrief(p.r)) }, confidence: 70 });
  }

  // 2) Без телефона и ника: модель, даты, госномер, имя
  const scored = [];
  for (const [, ps] of byRef) {
    if (ps.some((p) => p.who === 'phone' || p.who === 'nick')) continue;     // это делает обход requestLinks
    for (const p of ps) {
      const s = score(p);
      if (s) scored.push({ ...p, ...s });
    }
  }
  // Однозначно: у брони — одна подходящая заявка, у заявки — одна подходящая бронь
  const perRef = new Map();
  const perReq = new Map();
  for (const s of scored) {
    perRef.set(s.c.ref, (perRef.get(s.c.ref) || 0) + 1);
    perReq.set(`${s.r.id}|${s.c.kind}`, (perReq.get(`${s.r.id}|${s.c.kind}`) || 0) + 1);
  }
  const doneRefs = new Set();
  for (const s of scored) {
    if (perRef.get(s.c.ref) === 1 && perReq.get(`${s.r.id}|${s.c.kind}`) === 1) {
      out.push(linkProp(s.rule, s, s.confidence));
      doneRefs.add(s.c.ref);
    }
  }
  // Несколько заявок подходят к одной брони — спросить, к какой (не больше 4 вариантов)
  for (const [ref, n] of perRef) {
    if (n < 2 || doneRefs.has(ref)) continue;
    const ss = scored.filter((s) => s.c.ref === ref).sort((a, b) => b.confidence - a.confidence || b.r.id - a.r.id).slice(0, 4);
    const best = ss[0].confidence > ss[1].confidence ? ss[0].r.id : null;
    hyps.push({ key: `link:${ref}`, rule: ss[0].rule, kind: 'link', target: `ref:${ref}`,
      data: { c: brief(ss[0].c), requests: ss.map((s) => ({ ...reqBrief(s.r), why: s.why })), best }, confidence: Math.min(...ss.map((s) => s.confidence)) - 20 });
  }
}

/** Насколько бронь похожа на заявку без телефона и ника: { rule, confidence, why } или null */
function score(p) {
  const why = [];
  if (p.plate) why.push('plate');
  if (p.who === 'name') why.push('name');
  if (p.model) why.push('model');
  if (p.dates) why.push(`dates_${p.dates}`);
  if (p.plate && p.dates) return { rule: 'link_plate_dates', confidence: RULES.link_plate_dates - (p.dates === 'exact' ? 0 : 3), why };
  if (p.who === 'name' && (p.model || p.dates)) {
    const conf = p.model && p.dates === 'exact' ? 97 : p.model && p.dates ? 95 : p.dates === 'exact' ? 94 : p.dates ? 92 : 92;
    return { rule: 'link_name_plus', confidence: conf, why };
  }
  if (p.model && p.dates) return { rule: 'link_model_dates', confidence: p.dates === 'exact' ? 95 : p.dates === 'near' ? 93 : 91, why };
  return null;
}

function linkProp(rule, p, confidence) {
  return { key: `link:${p.c.ref}`, rule, kind: 'link', target: `req:${p.r.id}`, confidence,
    data: { requestId: p.r.id, ref: p.c.ref, c: brief(p.c), request: reqBrief(p.r), why: p.why || [p.who || 'phone'] } };
}

/* ------------------------------------------------------------ Предложения: статус техники */

/**
 * Портал и Автопрокат расходятся 3 рабочих часа, Автопрокат после отчёта группы или действия в портале
 * не менялся — портал прав («Верно: портал»). Автопрокат менялся позже — спросить владельца или админа.
 */
async function statusProposals(now, out, hyps) {
  const snap = await getPortalSnapshot().catch(() => null);
  // «Ремонт закончен» в группе и брони только в Автопрокате (analystStatus.js); по этим машинам — один вопрос
  const handled = new Set();
  // Повтор предоплаты на другой машине (решение 22.12): клиента перенесли — бронь по первому отчёту закрыть
  const repeats = await import('./finance.js').then((m) => m.prepayRepeatPairs(now)).catch(() => []);
  statusRuleProposals(snap, now, out, hyps, handled, { repeats });
  for (const car of snap?.cars || []) {
    if (handled.has(plateKey(car.plate))) continue;
    if (!car.needsCheck || car.dateCheck || !car.wsStatus || !car.checkSince) continue;
    if (workingMinutes(Date.parse(car.checkSince), now) < WAIT_MIN) continue;
    const src = car.source?.kind;
    const key = `status:${plateKey(car.plate)}:${car.portalSig}:${car.wsSig}`;
    const brief0 = { plate: car.plate, model: car.model || '', portalStatus: car.portalStatus, wsStatus: car.wsStatus,
      src, srcAt: car.source?.at || null, srcBy: car.source?.by || null, portalSig: car.portalSig, wsSig: car.wsSig, since: car.checkSince };
    if (serviceBySwap(car)) {
      out.push({ key: `${key}:swap`, rule: 'portal_over_ws', kind: 'status', target: `car:${plateKey(car.plate)}`, confidence: RULES.portal_over_ws, data: { ...brief0, choice: 'portal' } });
      continue;
    }
    const wsLater = car.source?.at && Date.parse(car.checkSince) > Date.parse(car.source.at) + 60 * 1000;
    if ((src === 'group' || src === 'portal') && !wsLater) {
      const rule = src === 'group' ? 'group_over_ws' : 'portal_over_ws';
      out.push({ key, rule, kind: 'status', target: `car:${plateKey(car.plate)}`, confidence: RULES[rule], data: { ...brief0, choice: 'portal' } });
    } else {
      hyps.push({ key, rule: 'group_over_ws', kind: 'status', target: `car:${plateKey(car.plate)}`, confidence: 60, data: { ...brief0, best: null } });
    }
  }
}

/* ------------------------------------------------------------ Предложения: пустые поля */

/** Значения полей из договоров и актов возврата: Map(vehicleId → { vin: Map(значение → № договора), color, mileage }) */
function docValues(vehicles) {
  const byKey = new Map(vehicles.map((v) => [plateKey(v.plate), v.id]));
  const ofContract = new Map();
  const out = new Map();
  const add = (vid, field, value, from) => {
    if (!vid || value === null || value === undefined || String(value).trim() === '') return;
    if (!out.has(vid)) out.set(vid, { vin: new Map(), color: new Map(), mileage: [] });
    const o = out.get(vid);
    if (field === 'mileage') { const n = Math.round(Number(value)); if (n > 0 && n < 2000000) o.mileage.push({ value: n, from }); return; }
    const v = field === 'vin' ? String(value).toUpperCase().replace(/[^A-Z0-9]/g, '') : String(value).trim().toLowerCase().replace(/\s+/g, ' ');
    if (field === 'vin' && v.length < 6) return;
    if (!v) return;
    if (!o[field].has(v)) o[field].set(v, { value: field === 'vin' ? v : String(value).trim(), from });
  };
  for (const d of q.docs.all()) {
    const data = parse(d.data, {});
    let vid = null;
    if (d.kind === 'contract') {
      vid = Number(data.vehicleId) || byKey.get(plateKey(data.plate)) || null;
      ofContract.set(d.id, vid);
      add(vid, 'vin', data.vin, `contract:${d.id}`);
      add(vid, 'color', data.color, `contract:${d.id}`);
      add(vid, 'mileage', data.mileage, `contract:${d.id}`);
    } else {
      vid = ofContract.get(d.contract_id) || Number(data.vehicleId) || null;
      add(vid, 'mileage', data.mileage, `return:${d.id}`);
    }
  }
  return out;
}

async function fieldProposals(now, out, hyps) {
  const vehicles = listVehicles().filter((v) => !isSold(v.plate));
  const docs = docValues(vehicles);
  let wsYears = new Map();
  if (vehicles.some((v) => !v.year)) {
    try { wsYears = new Map((await ws.getCars()).map((c) => [plateKey(c.number), String(c.year || '')])); } catch { wsYears = new Map(); }
  }
  for (const v of vehicles) {
    const d = docs.get(v.id);
    const key = (field) => `field:${v.id}:${field}`;
    const base = { vehicleId: v.id, plate: v.plate, model: v.clientModel || `${v.brand} ${v.model}`.trim() };
    for (const field of ['vin', 'color']) {
      if (v[field] || !d || !d[field].size) continue;
      const vals = [...d[field].values()];
      if (vals.length === 1) out.push({ key: key(field), rule: `fill_${field}`, kind: 'field', target: `veh:${v.id}`, confidence: RULES[`fill_${field}`], data: { ...base, field, value: vals[0].value, from: vals[0].from } });
      else hyps.push({ key: `${key(field)}:${vals.length}`, rule: `fill_${field}`, kind: 'field', target: `veh:${v.id}`, confidence: 60, data: { ...base, field, values: vals.slice(0, 4), best: null } });
    }
    if ((v.mileage === null || v.mileage === undefined) && d?.mileage.length) {
      const top = d.mileage.reduce((a, b) => (b.value > a.value ? b : a));
      out.push({ key: key('mileage'), rule: 'fill_mileage', kind: 'field', target: `veh:${v.id}`, confidence: RULES.fill_mileage, data: { ...base, field: 'mileage', value: top.value, from: top.from } });
    }
    if (!v.year) {
      const y = wsYears.get(plateKey(v.plate));
      if (/^(19[89]\d|20[0-3]\d)$/.test(y || '')) out.push({ key: key('year'), rule: 'fill_year', kind: 'field', target: `veh:${v.id}`, confidence: RULES.fill_year, data: { ...base, field: 'year', value: y, from: 'ws' } });
    }
  }
}

/** Чего не хватает в карточках техники: [{ field, n, cars: [{ id, plate, model }] }] */
export function missingData() {
  const vehicles = listVehicles().filter((v) => !isSold(v.plate));
  const empty = (v, f) => (f === 'mileage' ? v.mileage === null || v.mileage === undefined : !v[f]);
  return {
    total: vehicles.length,
    fields: MISSING_FIELDS.map((field) => {
      const cars = vehicles.filter((v) => empty(v, field)).map((v) => ({ id: v.id, plate: v.plate, model: v.clientModel || `${v.brand} ${v.model}`.trim() }));
      return { field, n: cars.length, cars };
    })
  };
}

/* ------------------------------------------------------------ Сделать и отменить */

/** Ещё в силе? (пробный план и гипотезы проверяются перед действием) */
function stillValid(p, snap) {
  if (MONEY_KINDS.has(p.kind)) return moneyStillValid(p);
  if (p.kind === 'link') {
    const d = p.data;
    if (linkState(d.requestId, d.ref) === 'linked' || allLinks().some((l) => l.ref === d.ref && l.state === 'linked')) return false;
    return openRequests().some((r) => r.id === d.requestId);
  }
  if (p.kind === 'status') {
    const car = (snap?.cars || []).find((c) => plateKey(c.plate) === plateKey(p.data.plate));
    const own = statusRuleValid(p.data, car);
    if (own !== null) return own;
    return Boolean(car && car.needsCheck && car.portalSig === p.data.portalSig && car.wsSig === p.data.wsSig);
  }
  if (p.kind === 'field') {
    // С фото рабочей группы (панель, техпаспорт) — analystPhotos.js
    if (p.data?.photo) return photoStillValid(p.data);
    // Продление налога или страховки (есть old) — в силе, пока в карточке старый срок
    if (isRenewal(p.data)) return renewalValid(p.data);
    const v = getVehicle(p.data.vehicleId);
    if (!v) return false;
    return p.data.field === 'mileage' ? v.mileage === null || v.mileage === undefined : !v[p.data.field];
  }
  // Невыданная бронь: ещё открыта (не выдана, не отменена)
  if (p.kind === 'bookans') return ['stale', 'issued'].includes(p.data.mode) && staleOpen(p.data);
  if (p.kind === 'fleet') return fleetStillValid(p.data);
  if (p.kind === 'obs') return obsStillValid(p.data) && !(p.data.typo?.other && !strangerValid(p.data));
  if (p.kind === 'act') return actStillValid(p.data, snap);
  // Деньги из сообщения: пока такой суммы нет в «Финансах»
  if (p.kind === 'cash' && p.data.mode === 'repair_cost') return repairCostOpen(p.data, getVehicle(p.data.vehicleId));
  if (p.kind === 'cash') return !cashExists(p.data);
  if (p.kind === 'merge') {
    const open = new Set(openRequests().map((r) => r.id));
    return open.has(p.data.mainId) && p.data.others.some((id) => open.has(id));
  }
  return false;
}

/** Сделать предложение; data дополняется тем, что нужно для отмены (номер проверки). false — уже не в силе */
async function apply(p, snap) {
  if (p.data?.tell) {
    // Переносит бронь сам: за этот же обход её могли уже перенести или отменить, а из чтения отчёта снимка нет — смотрим на сейчас
    invalidateFleet();
    snap = await getPortalSnapshot();
    if (!stillClash(p.data, snap?.cars)) return false;
  }
  if (!stillValid(p, snap)) return false;
  const d = p.data;
  if (MONEY_KINDS.has(p.kind)) return moneyApply(p, BY);
  // Бронь так и не выдали — «отменена: не выдана», техника свободна, деньги как есть (analystStale.js)
  // (выдали, а отчёта нет — внести аренду, analystIssued.js)
  if (p.kind === 'bookans') return d.mode === 'issued' ? issueStale(d, BY) : closeStale(d, BY);
  // Запись Наблюдателя: исправить (что было — в data.before для «Отменить»)
  if (p.kind === 'obs') return obsApply(d, BY);
  // Ремонт, сервисная книжка, поломка, доставка, агент — analystActs.js (деньги сам никогда не вносит)
  if (p.kind === 'act') return actApply(d, BY);
  if (p.kind === 'link') {
    const c = (await allCandidates(Date.now() - 4 * SCAN_BACK_MS)).find((x) => x.ref === d.ref);
    if (!c || c.owner) return false;
    try { linkRequest(d.requestId, c, 'analyst', BY); } catch (err) { console.error(`Analyst link ${d.ref}:`, err.message); return false; }
    return true;
  }
  // Даты брони: перенести бронь портала на даты группы и Автопроката или «Верно: портал» (analystBookings.js)
  if (p.kind === 'status' && isBookingMode(d)) {
    const car = snap?.cars.find((x) => plateKey(x.plate) === plateKey(d.plate)) || null;
    const o = optionOf(d, statusOptions(d, car), d.auto);
    if (!o || o.act === 'form') return false;
    const done = applyStatusOption(o, { car, d, by: BY });
    if (!done) return false;
    Object.assign(d, done);
    invalidateFleet();
    if (d.tell) tellMoved(d);
    return true;
  }
  // Деньги как факты: «вернули» (событие «свободна») или «продлили до даты Автопроката» («Верно: Автопрокат»)
  if (p.kind === 'status' && MONEY_MODES.has(d.mode)) {
    const car = snap?.cars.find((x) => plateKey(x.plate) === plateKey(d.plate)) || null;
    const o = optionOf(d, statusOptions(d, car), d.best);
    if (!o || o.act === 'keep' || ((o.act === 'ws' || o.act === 'portal') && !car)) return false;
    const vehicle = car ? getVehicle(car.vehicleId) : null;
    const done = applyStatusOption(o, { car, d, by: BY, note: d.mode === 'money_extend' ? '🔎 Аналитик: продление оплачено, в Автопрокате срок позже' : null });
    if (!done) return false;
    Object.assign(d, done);
    invalidateFleet();
    // Вернули по деньгам, отчёта в группе нет — группа узнаёт «Status update» с причиной
    if (done.eventId) await groupStatusUpdate(done.eventId, vehicle, car, moneyReason(d));
    return true;
  }
  // Аренда без даты возврата — срок как в Автопрокате (сам — только когда точность правила выросла до 90%)
  if (p.kind === 'status' && d.mode === 'rent_nodate') {
    const car = snap?.cars.find((x) => plateKey(x.plate) === plateKey(d.plate)) || null;
    if (!statusRuleValid(d, car)) return false;
    const o = optionOf(d, statusOptions(d, car), 'rent_ws');
    const done = o ? applyStatusOption(o, { car, d, by: BY }) : null;
    if (!done) return false;
    Object.assign(d, done);
    invalidateFleet();
    return true;
  }
  if (p.kind === 'status' && d.mode === 'service_done') {
    const car = snap?.cars.find((x) => plateKey(x.plate) === plateKey(d.plate)) || null;
    const done = applyStatusOption({ act: 'end_service' }, { car, d, by: BY, note: repairNote(d) });
    if (!done) return false;
    Object.assign(d, done);
    invalidateFleet();
    return true;
  }
  if (p.kind === 'status') {
    const car = snap.cars.find((x) => plateKey(x.plate) === plateKey(d.plate));
    addCheck(car, 'portal', BY, d.src === 'group'
      ? '🔎 Аналитик: в рабочей группе так, Автопрокат 3 рабочих часа не менялся'
      : '🔎 Аналитик: в портале так, Автопрокат 3 рабочих часа не менялся');
    d.checkId = lastCheckOf(d.plate)?.id || null;
    return true;
  }
  if (p.kind === 'field') {
    const ok = d.photo ? photoApply(d, BY.email)
      : isRenewal(d) ? writeDoc(d.vehicleId, d.field, d.value, BY.email) : fillVehicleField(d.vehicleId, d.field, d.value, BY.email);
    if (ok) invalidateFleet();
    return ok;
  }
  return false;
}

function saveAction(p, conf, state) {
  const at = nowIso();
  const info = q.addAction.run(at, p.key, p.rule, p.kind, p.target || null, JSON.stringify(p.data), conf, state, state === 'applied' ? at : null);
  if (state === 'applied') bump(p.rule, 'applied');
  return Number(info.lastInsertRowid);
}

/** Дубль расхода не считать (решение владельца) — запись в «Сделал сам» с «Отменить»; false — не то или уже решали */
export function dropDupExpense(ref, keep) {
  const key = `repl:${ref}`;
  const data = q.actionByKey.get(key) ? null : dupExpense(ref, keep);
  if (!data) return false;
  const p = { key, rule: 'replaced', kind: 'replaced', target: key, data };
  if (!moneyApply(p, BY)) return false;
  saveAction(p, confidenceOf('replaced'), 'applied');
  return true;
}

/**
 * Аналитик сам перенёс бронь из Автопроката (wsImport.js) — запись в «Сделал сам» с «Отменить».
 * Возвращает id действия
 */
export function recordWsImport(importId, data) {
  const key = `wsimport:${importId}`;
  const old = q.actionByKey.get(key);
  if (old) return old.id;
  return saveAction({ key, rule: 'ws_import', kind: 'wsimport', target: data.opId ? `op:${data.opId}` : null, data }, confidenceOf('ws_import'), 'applied');
}

/**
 * Бронь отменена или перенесена по ответу сотрудника на вопрос Аналитика: в «Сделал сам» с «↩ Отменить».
 * data — { mode: 'cancel' | 'move', plate, vehicleId, from, to, by, where, answer, code, refund, undo, questionId }
 */
export function recordBookingAnswer(questionId, data) {
  const key = `bookans:${questionId}`;
  const old = q.actionByKey.get(key);
  if (old) return old.id;
  return saveAction({ key, rule: 'book_answer', kind: 'bookans', target: data.plate ? `car:${plateKey(data.plate)}` : null, data: { ...data, questionId } },
    confidenceOf('book_answer'), 'applied');
}

/**
 * Бронь закрыли «не выдана», а отчёт о выдаче пришёл позже — закрытие снимается само, бронь станет «выдана».
 * Точность правила не страдает: закрыли по сроку, как договорились. Возвращает, сколько вернул
 */
export async function reopenIssued(now = Date.now()) {
  let n = 0;
  for (const { action, data } of issuedAfterClose(now)) if (await reopenStale(action, data, 'пришёл отчёт о выдаче')) n += 1;
  return n;
}

/** Снять своё закрытие брони (строка analyst_actions и её data): бронь снова открыта. why — для журнала */
export async function reopenStale(a, d, why) {
  try {
    const { undoCancelByAnswer } = await import('./analystBookingAnswer.js');
    await undoCancelByAnswer(d.undo, BY);
  } catch (err) { console.error(`Analyst: booking #${d.plate} ${d.from} not reopened:`, err.message); return false; }
  q.reopened.run(nowIso(), `${BY.name}: ${why}`, a.id);
  await freshProblems();
  console.log(`Analyst: booking #${d.plate} ${d.from} is open again (${why})`);
  return true;
}

/** Аналитик сейчас объединяет заявки сам: включён, не пробный режим, задача «привязки» и правило не часто поправляют */
export const mayMerge = () => analystOn() && !isDry() && analystTasks().links && confidenceOf('merge_rent') >= threshold();

const mergeKey = (mainId, otherId) => `clientmerge:${mainId}:${otherId}`;
/** Эти заявки уже объединяли (и разъединили) или на «Объединить?» ответили «нет» — сам больше не объединяет */
export function mergeSeen(mainId, otherId) {
  if (wasSplit(mainId, otherId) || q.actionByKey.get(mergeKey(mainId, otherId)) || q.actionByKey.get(mergeKey(otherId, mainId))) return true;
  return [mainId, otherId].some((id) => q.hypsOfTarget.all('merge', `req:${id}`).some((h) => {
    const d = parse(h.data, {});
    const ids = [d.mainId, ...(d.others || [])].map(Number);
    return h.state === 'no' && ids.includes(Number(mainId)) && ids.includes(Number(otherId));
  }));
}

/** «✂ Разъединить» в карточке, а объединял Аналитик — отменяем его действие, как «↩ Отменить» у него. false — объединял не он */
export function undoMergeOf(mainId, otherId, staff) {
  const a = q.actionByKey.get(mergeKey(mainId, otherId));
  return Boolean(a && a.state === 'applied' && undoAction(a.id, staff));
}

/** Нашлась аренда — заявку клиента на те же даты объединил с той, у которой аренда (clientRequests.js) */
export function recordMerge({ main, other, rent, undo }) {
  return saveAction({ key: mergeKey(main.id, other.id), rule: 'merge_rent', kind: 'merge', target: `req:${main.id}`,
    data: { mainId: main.id, others: [other.id], name: main.client_name || other.client_name || '', requests: [reqBrief(other)], c: brief(rent), undo } },
  confidenceOf('merge_rent'), 'applied');
}

/** Отменить своё действие (владелец, админ). Сам больше не повторит: ссылка помечена «нет», ключ занят */
export function undoAction(id, staff) {
  const a = q.action.get(Number(id) || 0);
  if (!a) throw new HttpError(404, 'not_found');
  if (a.state !== 'applied') throw new HttpError(409, 'not_applied');
  const d = parse(a.data, {});
  const by = { email: staff.email, name: staff.name || staff.email };
  if (a.kind === 'link') unlinkRequest(d.requestId, d.ref, by);
  else if (a.kind === 'merge') { if (!unmergeRequest(d.undo, staff)) throw new HttpError(409, 'not_applied'); }
  else if (a.kind === 'status') {
    if (isBookingMode(d)) { undoBooking(d, staff); if (d.tell) tellMoved(d, by); }
    if (d.eventId || d.logId) undoEndService(d, staff);
    if (d.checkId) removeCheck(d.checkId, staff);
    if (d.wsMistake) unmarkWsMistake(d.wsMistake);
    if (d.fixRef) undoRentUntil(d);
    invalidateFleet();
  }
  else if (a.kind === 'field') {
    const done = d.photo ? photoUndo(d, staff.email)
      : isRenewal(d) ? undoDoc(d, staff.email) : clearFilledField(d.vehicleId, d.field, d.value, staff.email);
    if (done) invalidateFleet();
  }
  else if (MONEY_KINDS.has(a.kind)) moneyUndo(a.kind, d);
  else if (a.kind === 'obs') obsUndo(d);
  const finish = () => {
    q.undoAction.run(nowIso(), by.name, nowIso(), a.id);
    bump(a.rule, 'undone');
    console.log(`Analyst: action #${a.id} (${a.rule}) undone by ${staff.email}`);
    return true;
  };
  // Действия по сообщениям группы (задачи, ремонт, сервисная книжка) — отмена асинхронная
  if (a.kind === 'act') return actUndo(d, staff).then(finish);
  // Бронь из Автопроката — тихо отменить бронь портала (без группы), перенос — «отменён»
  if (a.kind === 'wsimport') return import('./wsImport.js').then((m) => m.undoImport(d.importId, staff, true)).then(finish);
  // Бронь, отменённая или перенесённая по ответу в группе или портале — снова как была
  if (a.kind === 'bookans') {
    if (d.mode === 'issued') { undoIssued(d, staff); return finish(); }
    // Аренда из Автопроката, внесённая по ответу в группе
    if (d.mode === 'ws_rent') return import('./wsMissing.js').then((m) => m.undoWsRent(d.undo || {}, staff)).then(finish);
    return import('./analystBookingAnswer.js')
      .then((m) => (d.mode === 'move' ? m.undoMoveByAnswer(d.undo, staff) : m.undoCancelByAnswer(d.undo, staff)))
      .then(finish);
  }
  return finish();
}

/** «Применить» пробный план: всё запланированное (что ещё в силе) — сделать, пробный режим — выключить */
export async function applyPlanned(staff) {
  const snap = await getPortalSnapshot().catch(() => null);
  let applied = 0;
  let skipped = 0;
  for (const a of q.planned.all()) {
    const p = { ...a, data: parse(a.data, {}) };
    let ok = false;
    try { ok = await apply(p, snap); } catch (err) { console.error(`Analyst apply #${a.id}:`, err.message); }
    q.setAction.run(ok ? 'applied' : 'skipped', JSON.stringify(p.data), ok ? nowIso() : null, a.id);
    if (ok) { applied += 1; bump(a.rule, 'applied'); } else skipped += 1;
  }
  db.setSetting('analyst.dry', '0');
  console.log(`Analyst: plan applied by ${staff.email} — ${applied} done, ${skipped} no longer needed`);
  return { applied, skipped };
}

/* ------------------------------------------------------------ Гипотезы */

const HYP_ANSWERS = {
  link: (h, a) => a === 'none' || h.data.requests.some((r) => String(r.id) === a),
  merge: (h, a) => ['yes', 'no'].includes(a),
  // Бронь: «куда переносим?» — ещё 'to:<госномер>', 'combo', 'cancel' (решение 22.12)
  status: (h, a) => (isBookingMode(h.data) ? ['portal', 'ws', 'group', 'two', 'none', 'done', 'other', 'keepA', 'keepB', 'noshow', 'moved', 'combo', 'cancel', 'back', 'dropA'].includes(a)
    || /^(?:to|a):\S+$/.test(a) : ['portal', 'ws', 'none', 'free', 'rent', 'reserve', 'service'].includes(a)
    // Варианты самого вопроса («до 06.01», «срок портала») и дата, названная в ответе («until:2027-01-10»)
    || Boolean(optionOf(h.data, statusOptions(h.data, null), a))),
  field: (h, a) => a === 'none' || h.data.values.some((v) => v.value === a),
  fleet: FLEET_ANSWERS,
  obs: OBS_ANSWERS,
  act: ACT_ANSWERS,
  cash: ACT_ANSWERS,
  ...MONEY_ANSWERS
};

/** Ответ владельца или админа на гипотезу */
export async function decideHypothesis(id, answer, staff, reason = '', { formDone = false } = {}) {
  const row = q.hyp.get(Number(id) || 0);
  if (!row) throw new HttpError(404, 'not_found');
  if (row.state !== 'open') throw new HttpError(409, 'already_decided');
  const h = { ...row, data: parse(row.data, {}) };
  const a = String(answer || '');
  if (!HYP_ANSWERS[h.kind]?.(h, a)) throw new HttpError(400, 'bad_answer');
  const by = { email: staff.email, name: staff.name || staff.email };
  let yes = a !== 'none' && a !== 'no';
  if (h.kind === 'link' && yes) {
    const c = (await allCandidates(Date.now() - 4 * SCAN_BACK_MS)).find((x) => x.ref === h.data.c.ref);
    if (!c) throw new HttpError(409, 'gone');
    linkRequest(Number(a), c, 'manual', by);
  } else if (h.kind === 'merge' && yes) {
    const { mergeRequests } = await import('./requestMerge.js');
    for (const other of h.data.others) {
      try { await mergeRequests(h.data.mainId, other, staff); } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(409, err.code || err.message);
      }
    }
  } else if (h.kind === 'status' && formDone) {
    // Окно портала (выдача, бронь, смена статуса) уже сохранил человек — портал изменён им; ответ только записываем
    const d = h.data;
    const best = d.best === 'portal' ? d.portalStatus : d.best === 'ws' ? d.wsStatus : d.best;
    if (best !== undefined && best !== null) bump(h.rule, String(best) === a ? 'confirmed' : 'rejected');
    h.data.applied = { form: true, by: by.name, at: nowIso() };
  } else if (h.kind === 'status') {
    // Ответ — статус словами (или старый «portal» / «ws»): что он меняет в портале — analystStatus.js
    const snap = await getPortalSnapshot();
    if (!stillValid(h, snap)) throw new HttpError(409, 'gone');
    const car = snap.cars.find((x) => plateKey(x.plate) === plateKey(h.data.plate)) || null;
    const o = optionOf(h.data, statusOptions(h.data, car), a);
    if (!o) throw new HttpError(400, 'bad_answer');
    if (o.act === 'form' || o.act === 'card' || o.act === 'shot') throw new HttpError(409, 'use_form');
    if ((o.act === 'portal' || o.act === 'ws') && !car) throw new HttpError(409, 'gone');
    const vehicle = car ? getVehicle(car.vehicleId) : h.data.vehicleId ? getVehicle(h.data.vehicleId) : null;
    const done = applyStatusOption(o, { car, d: h.data, by, note: '🔎 Аналитик спросил, ответ — в его вкладке' });
    if (done) h.data.applied = { ...done, by: by.name, at: nowIso() };
    // «Куда переносим?»: перенос или отмена брони — в «Сделал сам» с «↩ Отменить» (решение 22.12)
    if (movesBooking(h.data) && (done?.moveTo || done?.cancelId)) {
      saveAction({ key: `bahead-done:${h.id}`, rule: h.rule, kind: 'status', target: h.target,
        data: { ...h.data, ...(o.side === 'a' ? { a: h.data.b, b: h.data.a } : {}), ...done, auto: a, by: by.name, hypId: h.id } }, h.confidence, 'applied');
    }
    invalidateFleet();
    // Ответ во вкладке поменял статус — в группе этого никто не писал: «Status update» с причиной
    if (done?.eventId) await groupStatusUpdate(done.eventId, vehicle, car, 'answer to the Analyst\'s question in the portal', by.name);
    yes = o.act !== 'no_booking' && o.act !== 'book_other' && o.act !== 'keep' && o.act !== 'no_rent';
    // Учёба: старые ответы «portal» / «ws» — к ключу статуса
    const best = bestKey(h.data, statusOptions(h.data, car));
    if (best) bump(h.rule, best === o.key ? 'confirmed' : 'rejected');
  } else if (h.kind === 'field' && h.data.photo) {
    // С фото: «чей техпаспорт», «в карточке так, на фото так», пробег текста или фото
    if (!photoStillValid(h.data)) throw new HttpError(409, 'gone');
    const done = photoDecide(h, a, by);
    if (done && a !== 'none') h.data.applied = { by: by.name, at: nowIso() };
    yes = a !== 'none';
    invalidateFleet();
  } else if (h.kind === 'field' && yes) {
    if (isRenewal(h.data) && !renewalValid(h.data)) throw new HttpError(409, 'gone');
    if (isRenewal(h.data) ? writeDoc(h.data.vehicleId, h.data.field, a, staff.email) : fillVehicleField(h.data.vehicleId, h.data.field, a, staff.email)) invalidateFleet();
  } else if (MONEY_KINDS.has(h.kind)) {
    yes = await moneyDecide(h, a, by);
  } else if (h.kind === 'fleet') {
    // Карточки «Парка» и Автопроката: делает выбранное (добавить, в архив, отметка «ждём Автопрокат»)
    const done = fleetDecide(h, a, by);
    if (done) h.data.applied = { ...done, by: by.name, at: nowIso() };
    yes = Boolean(done);
  } else if (h.kind === 'obs') {
    // Запись Наблюдателя: «как думает ИИ» — исправить (от имени ответившего), «верно у Наблюдателя» — оставить
    const done = obsDecide(h, a, by);
    if (done) h.data.applied = { ...done, by: by.name, at: nowIso() };
    yes = a !== 'keep';
  } else if (h.kind === 'act' || h.kind === 'cash') {
    // Ремонт, поломка, доставка, агент — делает от имени ответившего; деньги — только после окна «＋ Операция»
    const r = await actDecide(h, a, by, { formDone });
    if (r.applied) h.data.applied = { ...r.applied, by: by.name, at: nowIso() };
    yes = r.yes;
  }
  const changed = q.decide.run(yes ? 'yes' : 'no', a, by.name, nowIso(), h.id, 'open').changes;
  if (!changed) throw new HttpError(409, 'already_decided');
  const why = String(reason || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (why) q.setReason.run(why, h.id);
  if (h.data.applied || h.data.right) q.setHypData.run(JSON.stringify(h.data), h.id);
  // Учёба: совпал ли ответ человека с тем, что Аналитик считал вероятнее
  if (h.kind !== 'status' && h.data.best !== undefined && h.data.best !== null) bump(h.rule, String(h.data.best) === a ? 'confirmed' : 'rejected');
  return true;
}

/** Гипотезы, которые уже не нужны (бронь привязали, статус проверили, поле заполнили) — убрать */
export function tidyHypotheses(snap) {
  for (const row of q.openHyps.all()) {
    const h = { ...row, data: parse(row.data, {}) };
    let valid = true;
    if (h.kind === 'link') {
      valid = !allLinks().some((l) => l.ref === h.data.c.ref && l.state === 'linked')
        && openRequests().some((r) => h.data.requests.some((x) => x.id === r.id));
    } else valid = stillValid(h, snap) && !(h.kind === 'obs' && doneMsgApplied(h.data));
    // Делу больше двух недель: никого не спрашиваем, остаётся как записано (решение 25.12)
    if (valid && oldMatter(h)) valid = false;
    if (!valid) {
      q.gone.run(nowIso(), h.id);
      if (h.kind === 'obs') obsGone(h.data);
    }
  }
}

/* ------------------------------------------------------------ Обход и перепроверка */

let running = false;
const aiSeen = new Map();
// Факты портала, а не прочитанное сообщение: мнение ИИ не нужно
// (photo_km — пробег на фото немного больше карточки: раньше спрашивал, теперь ставит сам — решение 27.12)
const FACT_RULES = new Set(['rent_ends_repair', 'money_return', 'rent_stale', 'photo_km', 'booking_same_car']);

/** Обход: найти, сделать (или запланировать), спросить. { applied, planned, asked } */
export async function scanAnalyst(now = Date.now()) {
  if (!analystOn() || running) return { off: !analystOn() };
  running = true;
  try {
    const tasks = analystTasks();
    const props = [];
    const hyps = [];
    if (tasks.links) await linkProposals(now, props, hyps).catch((err) => console.error('Analyst links:', err.message));
    // Брони, которые так и не выдали: закрыть сам (и вернуть, если отчёт о выдаче всё-таки пришёл) — решение 25.12
    const stale = [];
    if (tasks.status) {
      try {
        if (!isDry()) await reopenIssued(now);
        const { isComboBooking } = await import('./analystBookingAnswer.js');
        staleProposals(await getPortalSnapshot().catch(() => null), now, stale, isComboBooking);
      } catch (err) { console.error('Analyst unissued bookings:', err.message); }
    }
    if (tasks.status) await statusProposals(now, props, hyps).catch((err) => console.error('Analyst status:', err.message));
    // Ту же бронь снимает точнее: «перенесли на другую машину», «тот же клиент — выполнена»
    const exact = new Set(props.filter((p) => ['booking_moved', 'booking_same_client'].includes(p.rule) && p.data?.auto && confidenceOf(p.rule, p.confidence) >= threshold())
      .map((p) => `${plateKey(p.data.plate)}:${p.data.b?.from}`));
    props.push(...stale.filter((p) => !exact.has(`${plateKey(p.data.plate)}:${p.data.from}`)));
    // Ошибка в месяце в датах отчёта («To: 04.11» вместо 04.12): сверка с днями, суммой, прошлой арендой, Автопрокатом
    if (tasks.status) { try { dateTypoProposals(now, props, hyps); } catch (err) { console.error('Analyst date typos:', err.message); } }
    // Шаг 3: ремонт без даты — дата из сообщений группы; ремонт поперёк брони — вопрос
    if (tasks.status) {
      const rsnap = await getPortalSnapshot().catch(() => null);
      if (rsnap) await repairProposals(rsnap, now, props, hyps).catch((err) => console.error('Analyst repairs:', err.message));
    }
    // Шаг 4: «Agent» в отчёте без имени — какой агент
    if (tasks.links) await agentProposals(now, props, hyps).catch((err) => console.error('Analyst agents:', err.message));
    if (tasks.fields) await fieldProposals(now, props, hyps).catch((err) => console.error('Analyst fields:', err.message));
    if (tasks.fields) await docProposals(now, props, hyps).catch((err) => console.error('Analyst tax/insurance:', err.message));
    // Фото рабочей группы: пробег с панели, VIN и год с техпаспорта (прочитаны в часы проверки)
    if (tasks.fields) { try { photoProposals(now, props, hyps); } catch (err) { console.error('Analyst photos:', err.message); } }
    // Карточки «Парка» и Автопроката — только вопросы владельцу (сам Аналитик их не правит)
    if (tasks.fields) await fleetProposals(now, props, hyps).catch((err) => console.error('Analyst fleet cards:', err.message));
    // Отчёт с госномером, которого нет в парке: опечатка — исправить запись, сменили номер — вопрос, иначе — автору
    if (tasks.fields) {
      const ask = isDry() ? null : async (row, text) => (await import('./analystQuestions.js')).askAboutMessage(row, text, now);
      await plateProposals(now, props, hyps, { ask }).catch((err) => console.error('Analyst unknown plates:', err.message));
      // Номера нет, а модель, цвет и даты говорят, какая это машина; номер от машины другой модели
      const { platelessBookings } = await import('./analystQuestions.js');
      const upcoming = (() => { try { return platelessBookings(now, portalSnapshotNow()); } catch { return []; } })();
      await vehicleProposals(now, props, { ask, upcoming }).catch((err) => console.error('Analyst vehicles by model:', err.message));
      // Номер наш, но не того клиента («забрать #6164», а клиент ездит на #3136)
      // ИИ уже спросил об этой записи — второй вопрос не нужен
      try {
        const list = [];
        strangerProposals(now, list);
        props.push(...list.filter((p) => q.hypByKey.get(`obs:${p.data.messageId}`)?.state !== 'open'));
      } catch (err) { console.error('Analyst plates of another client:', err.message); }
    }
    if (tasks.money) {
      const open = q.openHyps.all();
      const ctx = { openMoney: open.filter((h) => MONEY_KINDS.has(h.kind)).length, openKeys: open.map((h) => h.key),
        gone: (key) => q.goneKey.run(nowIso(), key),
        prev: (target) => q.hypsOfTarget.all('money', target).map((h) => ({ ...h, data: parse(h.data, {}) })) };
      await moneyProposals(now, props, hyps, ctx).catch((err) => console.error('Analyst money:', err.message));
    }
    const snap = props.some((p) => p.kind === 'status') ? await getPortalSnapshot().catch(() => null) : portalSnapshotNow();
    const thr = threshold();
    const dry = isDry();
    let applied = 0;
    let planned = 0;
    let asked = 0;
    let statusDone = false;
    for (const p of props) {
      const conf = confidenceOf(p.rule, p.confidence);
      // Спрашивали, а фактов стало больше (в Автопрокате освободилась, срок вышел) — ответ уже не нужен, делает сам
      const was = q.hypByKey.get(p.key);
      // Даты нашлись в заявке или переписке клиента уже после вопроса — тоже; доказано, что деньги одни (залог сошёлся), — тоже
      // Ответ нашёлся в кассе Автопроката (решение 30.12) — людям отвечать уже не нужно
      const sure = was?.state === 'open' && (FACT_RULES.has(p.rule) || p.kind === 'twin' || p.data?.dateTypo?.proof || p.data?.why?.includes?.('cash')) && conf >= thr && !dry;
      if (q.actionByKey.get(p.key) || (was && !sure) || sameUnderOldKey(p)) continue;
      if (conf < thr) {
        // Не уверен — спросить: варианты «да» (то, что он нашёл) и «нет»
        const h = toHypothesis(p, conf);
        if (h && q.addHyp.run(nowIso(), h.key, h.rule, h.kind, h.target, JSON.stringify(h.data), h.confidence).changes) asked += 1;
        continue;
      }
      // В: статус сам меняет, только если ИИ согласен (ИИ выключен — по правилам). Не согласен — вопрос с обоими ответами
      // Выдали клиенту и получили деньги — это факт, а не прочитанное сообщение: мнение ИИ не нужно
      // Так же возврат залога и просрочка больше двух недель, когда в Автопрокате свободна (решение 25.12)
      if (p.kind === 'status' && !FACT_RULES.has(p.rule)) {
        const { aiSecondOpinion } = await import('./analystReason.js');
        // Один вопрос ИИ на одно предложение за 6 часов (не сделалось — не спрашиваем ИИ каждые 5 минут)
        const seen = aiSeen.get(p.key);
        const ai = seen && now - seen.at < 6 * 3600000 ? seen.ai : await aiSecondOpinion(p);
        if (!seen || now - seen.at >= 6 * 3600000) aiSeen.set(p.key, { at: now, ai });
        if (aiSeen.size > 500) aiSeen.clear();
        if (ai && !ai.agree) {
          const h = toHypothesis(p, conf);
          h.data = { ...h.data, aiPick: ai.aiPick, aiDoubt: ai.doubt };
          if (q.addHyp.run(nowIso(), h.key, h.rule, h.kind, h.target, JSON.stringify(h.data), h.confidence).changes) asked += 1;
          continue;
        }
      }
      if (dry) { saveAction(p, conf, 'planned'); planned += 1; continue; }
      let ok = false;
      try { ok = await apply(p, snap); } catch (err) { console.error(`Analyst ${p.rule} ${p.key}:`, err.message); }
      if (ok) { saveAction(p, conf, 'applied'); applied += 1; if (p.kind === 'status' || p.kind === 'bookans') statusDone = true; }
    }
    // Бронь закрывает сам — «клиент не пришёл?» о ней не спрашиваем
    const closing = new Set(stale.map((p) => `${plateKey(p.data.plate)}:${p.data.from}`));
    for (const h of hyps) {
      if (h.data?.case === 'noshow' && closing.has(`${plateKey(h.data.plate)}:${h.data.b?.from}`)) continue;
      if (h.data?.mode === 'ws_rent' && freshWsRentHyp(h)) continue;
      if (q.actionByKey.get(h.key) || q.hypByKey.get(h.key) || sameUnderOldKey(h)) continue;
      if (q.addHyp.run(nowIso(), h.key, h.rule, h.kind, h.target, JSON.stringify(h.data), h.confidence).changes) asked += 1;
    }
    // Сам поменял статус или бронь — вопросы, которые это решило, закрыть сейчас, а не через обход (снимок свежий)
    tidyHypotheses(statusDone ? await getPortalSnapshot().catch(() => snap) : snap);
    if (applied || planned || asked) console.log(`Analyst: ${applied} done, ${planned} planned, ${asked} asked`);
    return { applied, planned, asked };
  } finally {
    running = false;
  }
}

/**
 * Аренда только в Автопрокате уже спрашивалась: даты в догадке — как в Автопрокате сейчас (срок поменяли, аренда
 * закончилась). Закрылась сама, потому что аренда кончилась, а её так и не внесли, — открыть снова (решение 25.12).
 * true — догадка есть, вторую не заводим
 */
function freshWsRentHyp(h) {
  // Сначала — под своим ключом; под «раньше окна» (начала не было видно) — та же аренда, если она ещё не решена
  const own = q.hypFull.get(h.key);
  const alias = !own && h.alias ? q.hypFull.get(h.alias) : null;
  const row = own || (alias?.state === 'open' ? alias : null);
  if (!row) return false;
  if (row.state === 'gone') q.reopen.run(row.id);
  else if (row.state !== 'open') return true;
  const old = parse(row.data, {});
  // «Закончилась» — только если так и сейчас: в Автопрокате могли продлить
  const { ended, alias: _a, startAt, endAt, ...keep } = old;
  const next = { ...keep, ...h.data };
  if (JSON.stringify(old) !== JSON.stringify(next)) q.setHypData.run(JSON.stringify(next), row.id);
  return true;
}

/**
 * «Бронь перенесена» раньше жила под ключом пары (bover2:…), теперь — под своим (bmoved:…, решение 22.12).
 * Тот же вопрос или то же действие под старым ключом уже есть — второй раз не спрашиваем
 */
function sameUnderOldKey(p) {
  if (p.data?.case !== 'moved' || !p.data?.pair) return false;
  const old = `bover2:${plateKey(p.data.plate)}:${p.data.pair}`;
  if (old === p.key) return false;
  const row = q.actionDataByKey.get(old) || q.hypDataByKey.get(old);
  return Boolean(row) && parse(row.data, {}).case === 'moved';
}

/**
 * Одно предложение сразу (ответ в рабочей группе): как в обходе — уверен и не пробный режим — делает,
 * пробный — в план, не уверен — вопрос владельцу и админу. 'applied' | 'planned' | 'asked' | 'exists' | 'skipped'
 */
export async function proposeNow(p) {
  if (q.actionByKey.get(p.key) || q.hypByKey.get(p.key)) return 'exists';
  const conf = confidenceOf(p.rule, p.confidence);
  let out = 'skipped';
  // p.ask — сам не делает в любом случае (например, сообщению Наблюдателя больше 2 дней)
  if (conf < threshold() || p.ask) {
    const h = toHypothesis(p, conf);
    out = h && q.addHyp.run(nowIso(), h.key, h.rule, h.kind, h.target, JSON.stringify(h.data), h.confidence).changes ? 'asked' : 'exists';
  } else if (isDry()) {
    saveAction(p, conf, 'planned');
    out = 'planned';
  } else {
    let ok = false;
    try { ok = await apply(p, null); } catch (err) { console.error(`Analyst ${p.rule} ${p.key}:`, err.message); }
    if (ok) { saveAction(p, conf, 'applied'); out = 'applied'; }
  }
  await freshProblems();
  return out;
}

/** Предложение ниже порога → гипотеза с тем же ключом */
function toHypothesis(p, conf) {
  const d = p.data;
  if (p.kind === 'link') return { key: p.key, rule: p.rule, kind: 'link', target: p.target, confidence: conf, data: { c: d.c, requests: [{ ...d.request, why: d.why }], best: d.requestId } };
  if (p.kind === 'status') return { key: p.key, rule: p.rule, kind: 'status', target: p.target, confidence: conf, data: { ...d, best: d.best || 'portal' } };
  if (p.kind === 'field') {
    // Пробег: рядом — что в карточке сейчас, иначе «который верный?» с одной цифрой не понять
    const card = d.field === 'mileage' && Number(d.old) > 0 ? [{ value: String(d.old), from: 'card' }] : [];
    return { key: p.key, rule: p.rule, kind: 'field', target: p.target, confidence: conf,
      data: { ...d, values: [...card, { value: String(d.value), from: d.from, ...(d.note ? { note: d.note } : {}) }], best: String(d.value) } };
  }
  if (p.kind === 'pay') return { key: p.key, rule: p.rule, kind: 'pay', target: p.target, confidence: conf, data: { pay: d.pay, rentals: d.variants, nonePct: d.nonePct, best: d.rentalKey } };
  if (p.kind === 'expense') return { key: p.key, rule: p.rule, kind: 'expense', target: p.target, confidence: conf, data: { expense: d.expense, cars: d.variants, nonePct: d.nonePct, best: String(d.vehicleId) } };
  if (p.kind === 'invpay') return { key: p.key, rule: p.rule, kind: 'invpay', target: p.target, confidence: conf, data: { pay: d.pay, people: d.people, best: String(d.staffId) } };
  if (p.kind === 'obs') return { key: p.key, rule: p.rule, kind: 'obs', target: p.target, confidence: conf, data: { ...d, best: d.best === undefined ? 'fix' : d.best } };
  if (p.kind === 'act' || p.kind === 'cash') return { key: p.key, rule: p.rule, kind: p.kind, target: p.target, confidence: conf, data: { ...d, best: d.best || 'yes' } };
  return null;
}

/** Перепроверка сделанного: подтвердилось или нет (учёба) */
export async function recheckAnalyst(now = Date.now()) {
  const snap = await getPortalSnapshot().catch(() => null);
  let ok = 0;
  let wrong = 0;
  const cache = {};
  for (const a of q.unchecked.all()) {
    const d = parse(a.data, {});
    const age = now - Date.parse(a.applied_at || a.at);
    let verdict = null;
    if (MONEY_KINDS.has(a.kind)) {
      let r;
      try { r = await moneyVerdict(a, d, now, cache); } catch (err) { console.error(`Analyst recheck #${a.id}:`, err.message); continue; }
      if (r.flip) { moneyFlip(a, d, r.flip); wrong += 1; continue; }
      verdict = r.verdict;
    } else if (a.kind === 'link') {
      if (linkState(d.requestId, d.ref) === 'no') verdict = 'wrong';
      else if (age > LINK_OK_MS) verdict = 'ok';
    } else if (a.kind === 'merge') {
      // Объединение не отменили за 3 дня — подтвердилось («↩ Отменить» сам ставит «ошибся»)
      if (age > LINK_OK_MS) verdict = 'ok';
    } else if (a.kind === 'status' && isBookingMode(d)) {
      // Даты брони: человек не отменил за неделю — подтвердилось
      if (age > FIELD_OK_MS) verdict = 'ok';
    } else if (a.kind === 'status') {
      const later = d.checkId ? checksAfter(d.plate, d.checkId) : [];
      const car = (snap?.cars || []).find((c) => plateKey(c.plate) === plateKey(d.plate));
      if (later.some((c) => c.choice === 'ws' && c.by_email !== BY.email)) verdict = 'wrong';
      else if (car && car.wsStatus && car.wsStatus === car.status && !car.needsCheck) verdict = 'ok';      // Автопрокат догнал портал
      else if (age > FIELD_OK_MS) verdict = 'ok';
    } else if (a.kind === 'field') {
      const v = getVehicle(d.vehicleId);
      // Машина проехала дальше — это не ошибка; ошибся, если пробег потом уменьшили
      if (v && d.field === 'mileage' && Number(v.mileage) > Number(d.value)) verdict = 'ok';
      else if (v && String(v[d.field] ?? '') !== String(d.value)) verdict = 'wrong';
      else if (age > FIELD_OK_MS) verdict = 'ok';
    } else if (a.kind === 'obs') {
      verdict = obsVerdict(a, d, now);
    } else if (a.kind === 'wsimport') {
      // Бронь из Автопроката: отменили бронь портала (не Аналитик) — ошибся; неделя без отмены — подтвердилось
      const op = d.opId ? db.raw.prepare('SELECT state, status FROM op_drafts WHERE id = ?').get(d.opId) : null;
      // Аренда из Автопроката: кто-то отменил событие аренды — ошибся
      const ev = d.eventId ? db.raw.prepare('SELECT undone_at FROM vehicle_events WHERE id = ?').get(d.eventId) : null;
      if (op && (op.state || op.status) === 'cancelled') verdict = 'wrong';
      else if (ev?.undone_at) verdict = 'wrong';
      else if (age > FIELD_OK_MS) verdict = 'ok';
    } else if (a.kind === 'act') {
      try { verdict = await actVerdict(a, d, now); } catch (err) { console.error(`Analyst recheck #${a.id}:`, err.message); continue; }
    } else if (a.kind === 'bookans') {
      // Отменил или перенёс по ответу человека: неделя без «↩ Отменить» — подтвердилось
      if (d.mode === 'issued' && issuedUndone(d)) verdict = 'wrong';
      // Аренду только из Автопроката внёс по ответу: кто-то отменил событие аренды — ошибся
      else if (d.mode === 'ws_rent' && d.undo?.eventId && db.raw.prepare('SELECT undone_at FROM vehicle_events WHERE id = ?').get(d.undo.eventId)?.undone_at) verdict = 'wrong';
      else if (age > FIELD_OK_MS) verdict = 'ok';
    }
    if (!verdict) continue;
    q.verdict.run(verdict, nowIso(), a.id);
    bump(a.rule, verdict === 'ok' ? 'confirmed' : 'rejected');
    if (verdict === 'ok') ok += 1; else wrong += 1;
  }
  return { ok, wrong };
}

/**
 * Аналитик сам поправил своё после проверки: деньги — отвязал (аренда оплачена и без них) и спросил снова;
 * расход — у бухгалтера он у другой машины, перенёс (новое действие в журнал)
 */
function moneyFlip(a, d, flip) {
  if (flip.undo) moneyUndo(a.kind, d);
  q.setActionData.run(JSON.stringify({ ...d, selfUndo: flip.note }), a.id);
  q.undoAction.run(nowIso(), BY.name, nowIso(), a.id);
  bump(a.rule, 'rejected');
  if (flip.hyp && !q.hypByKey.get(flip.hyp.key)) {
    q.addHyp.run(nowIso(), flip.hyp.key, flip.hyp.rule, flip.hyp.kind, flip.hyp.target, JSON.stringify(flip.hyp.data), flip.hyp.confidence);
  }
  if (flip.action && !q.actionByKey.get(flip.action.key)) saveAction(flip.action, flip.action.confidence, 'applied');
  console.log(`Analyst: #${a.id} (${a.rule}) corrected by itself — ${flip.note}`);
}

/** Поломка у клиента: менеджер решил замену (закрыл задачу) — заявка механику в «🔧 Сервис» */
export async function breakdownTick(now = Date.now()) {
  const since = new Date(now - 30 * DAY_MS).toISOString();
  const made = await actTick(q.recentActs.all(since), (id, d) => q.setActionData.run(JSON.stringify(d), id))
    + await actTick(q.yesActHyps.all(since), (id, d) => {
      const row = q.hyp.get(id);
      const hd = parse(row?.data, {});
      q.setHypData.run(JSON.stringify({ ...hd, jobId: d.jobId }), id);
    });
  if (made) await freshProblems();
  return made;
}

let timer = null;
/**
 * Пробный режим больше не нужен (решение владельца 13.12): один раз применить план и работать самому.
 * Если потом владелец или админ включит пробный режим сам — он остаётся (второй раз не выключаем)
 */
export async function leaveDryOnce() {
  if (db.getSetting('analyst.dry_exit') || !analystOn()) return null;
  const out = isDry() ? await applyPlanned(BY) : null;
  db.setSetting('analyst.dry_exit', nowIso());
  return out || { applied: 0 };
}

export function startAnalyst() {
  if (timer) return;
  setReader(proposeNow);
  let n = 0;
  const run = async () => {
    try {
      await leaveDryOnce();
      await scanAnalyst();
      // Отчёты группы ИИ читает сразу (groupReader.js); что не прочитал (был недоступен) — здесь, раз в 5 минут.
      // 11:00, 14:00, 17:00, 20:00 — подстраховка: всё непроверенное за 60 дней (задача «Статусы» роли Аналитика)
      if (analystOn() && analystTasks().status) { await readMissed(proposeNow); await observerTick(proposeNow); }
      // Одна аренда — одна выдача: «Booking» и «Rented» об одной аренде — не две выручки (analystSameRent.js)
      if (analystOn()) await foldSameRents(proposeNow);
      if (analystOn() && analystTasks().fields) await photoTick();
      // Поломка у клиента: менеджер закрыл задачу — заявка механику
      if (analystOn()) await breakdownTick();
      if (n++ % 12 === 0) await recheckAnalyst();
    } catch (err) { console.error('Analyst run failed:', err.message); }
  };
  setTimeout(run, 3 * 60 * 1000).unref();
  timer = setInterval(run, 5 * 60 * 1000);
  timer.unref();
}

/* ------------------------------------------------------------ ⚠ и журнал */

/** ⚠ (владелец и админ): вопросы Аналитика и пробный план, который ждёт «Применить» */
export function analystProblems(tx) {
  if (!analystOn()) return [];
  const out = [];
  const target = { tab: 'analyst' };
  for (const row of q.openHyps.all()) {
    if (toGroup(row)) continue;
    const d = parse(row.data, {});
    const what = row.kind === 'link' ? [d.c?.model, d.c?.plate ? `#${d.c.plate}` : '', d.c?.name].filter(Boolean).join(' · ')
      : row.kind === 'merge' ? d.requests?.map((r) => `#${r.id}`).join(', ')
        : MONEY_KINDS.has(row.kind) ? moneyWhat(row.kind, d)
          : row.kind === 'cash' && d.mode !== 'repair_cost' ? [`${d.amount} ${d.currency === 'THB' || !d.currency ? '฿' : d.currency}`, d.plate ? `#${d.plate}` : ''].filter(Boolean).join(' · ')
            : [d.model, d.plate].filter(Boolean).join(' · ');
    // Действие по сообщению: свой заголовок у «какой агент?» и «ремонт задевает бронь»
    const key = (row.kind === 'act' && ['agent', 'repair_overlap'].includes(d.mode)) || d.mode === 'repair_cost' ? `analystHyp.${row.kind}_${d.mode}` : `analystHyp.${row.kind}`;
    out.push({ dept: 'it', group: 'analyst', code: 'analyst_hyp', hyp: row.id, level: 'warning', target,
      title: tx.t(key, { what: what || '—' }), detail: tx.t('analystHyp.detail') });
  }
  const plan = q.planned.all().length;
  if (plan) out.push({ dept: 'it', group: 'analyst', code: 'analyst_plan', level: 'warning', target, title: tx.t('analystPlan.title', { n: plan }), detail: tx.t('analystPlan.detail') });
  return out;
}

/** Вопросы «как верно записать отчёт» Аналитик задаёт автору в группе — владельцу они не идут (решение 24.12) */
const toGroup = (h) => h.kind === 'obs' && analystTasks().questions;

/** Для журнала «Персонала» и «Игры»: что Аналитик сделал и о чём спросил за (from, to] */
export function analystEvents(fromIso, toIso, limit = 500) {
  try {
    return q.between.all(fromIso, toIso, limit).map((r) => ({ id: `an${r.id}`, at: r.applied_at, kind: r.kind, rule: r.rule, undone: r.state === 'undone' }));
  } catch { return []; }
}

/* ------------------------------------------------------------ API */

const view = (a) => ({ id: a.id, at: a.at, appliedAt: a.applied_at, rule: a.rule, kind: a.kind, state: a.state, confidence: a.confidence,
  verdict: a.verdict, undoneAt: a.undone_at, undoneBy: a.undone_by, data: parse(a.data, {}) });
const hypView = (h) => ({ id: h.id, at: h.at, rule: h.rule, kind: h.kind, confidence: h.confidence, state: h.state, answer: h.answer,
  decidedBy: h.decided_by, decidedAt: h.decided_at, reason: h.reason || null, data: parse(h.data, {}) });

function guard(staff) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_or_admin');
}
/** Вопрос Аналитика: владелец и админ — любой, бухгалтер — денежный (решение 14.12) */
export function guardHyp(staff, id) {
  if (isOwnerOrAdmin(staff)) return;
  const row = q.hyp.get(Number(id) || 0);
  if (!row || !mayAnswerKind(staff, row.kind)) throw new HttpError(403, 'owner_or_admin');
}

/** Бухгалтеру — только денежные вопросы, решения и сделанное по деньгам (окно карточки из «Финансов») */
function accountantView(staff, res) {
  const fin = (x) => FIN_KINDS.has(x.kind);
  const journal = q.journal.all(200).map(view).filter((a) => a.state !== 'skipped' && fin(a)).slice(0, 60);
  sendJson(res, 200, {
    limited: true, on: aiBotSettings('analyst').on, dry: isDry(), threshold: threshold(), tasks: analystTasks(), model: '',
    summary: { planned: 0, hypotheses: q.openHyps.all().filter(fin).length, applied24h: 0, undone: 0 },
    plan: [], journal, hypotheses: q.openHyps.all().map(hypView).filter(fin), decided: q.decidedHyps.all(60).map(hypView).filter(fin).slice(0, 30),
    rules: [], missing: { total: 0, fields: [] }, wsCompare: true, wsOnly: { n: 0, list: [] }, questions: { on: false, list: [] }
  });
}

/** Точность правил: [{ rule, base, now, applied, undone, confirmed, rejected, pct }] */
export function ruleStats() {
  const rows = new Map(q.rules.all().map((r) => [r.rule, r]));
  return Object.keys(RULES).map((rule) => {
    const r = rows.get(rule) || { applied: 0, undone: 0, confirmed: 0, rejected: 0 };
    const total = r.applied + r.rejected;
    return { rule, base: RULES[rule], now: confidenceOf(rule), applied: r.applied, undone: r.undone, confirmed: r.confirmed, rejected: r.rejected,
      pct: pctOf(total - r.undone - r.rejected, total), task: TASK_OF_RULE(rule) };
  });
}

/** GET /api/staff/analyst — всё для вкладки «🔎 Аналитик» */
export async function analystRoute(staff, req, res) {
  if (!isOwnerOrAdmin(staff) && isAccountant(staff)) return accountantView(staff, res);
  guard(staff);
  const bot = aiBotSettings('analyst');
  const journal = q.journal.all(200).map(view);
  const today = new Date(Date.now() - DAY_MS).toISOString();
  let extra = {};
  try { extra = (await import('./analystQuestions.js')).questionsView?.() || {}; } catch { extra = {}; }
  // «Есть только в Автопрокате: N» — видно, можно ли ставить «Не сверять с Автопрокатом» (Настройки → Связь)
  const { wsOnlySummary } = await import('./wsSettings.js');
  const { wsCompareOn } = await import('./ws/sync.js');
  const wsOnly = await wsOnlySummary().catch(() => ({ n: 0, list: [] }));
  // Вопросы о статусе — словами: варианты по нынешнему снимку портала (analystStatus.js)
  const snap = await getPortalSnapshot().catch(() => null);
  const carOf = (plate) => (snap?.cars || []).find((c) => plateKey(c.plate) === plateKey(plate)) || null;
  const withStatus = (h) => (h.kind === 'status' ? { ...h, status: statusView(h.data, carOf(h.data.plate)) } : h);
  sendJson(res, 200, {
    on: bot.on, dry: isDry(), threshold: threshold(), tasks: analystTasks(), model: bot.model || '',
    summary: {
      planned: q.planned.all().length,
      hypotheses: q.openHyps.all().filter((h) => !toGroup(h)).length,
      applied24h: journal.filter((a) => a.appliedAt && a.appliedAt > today && a.state === 'applied').length,
      undone: journal.filter((a) => a.state === 'undone').length,
      // «🔎 Аналитик сегодня: закрыл N, новых M, ждут людей K» (решение 22.12)
      score: await import('./analystAsk.js').then((m) => m.dayScore()).catch(() => null)
    },
    plan: q.planned.all().map(view),
    journal: journal.filter((a) => a.state !== 'skipped').slice(0, 100),
    hypotheses: q.openHyps.all().map(hypView).map(withStatus).map((h) => (toGroup(h) ? { ...h, toGroup: true } : h)),
    decided: q.decidedHyps.all(30).map(hypView),
    rules: ruleStats(),
    missing: missingData(),
    wsCompare: wsCompareOn(), wsOnly,
    ...extra
  });
}

/**
 * Строка Аналитика в «Обзоре» (владелец и админ): сколько исправил сам за сутки и сколько ждёт ответа.
 * Нажатие ведёт во вкладку к этим карточкам (решение 13.12)
 */
export function analystCounts(now = Date.now()) {
  return { fixed24h: q.fixedSinceN.get(new Date(now - DAY_MS).toISOString()).n, waiting: q.openHyps.all().filter((h) => !toGroup(h)).length };
}

/** GET /api/staff/analyst/action?id= — одно действие: что сделал, почему и по какому вопросу (окно из «Обзора») */
export async function analystActionRoute(staff, req, res, url) {
  guard(staff);
  const a = q.action.get(Number(url.searchParams.get('id')) || 0);
  if (!a) throw new HttpError(404, 'not_found');
  const action = view(a);
  const { questionOfAnswer } = await import('./analystQuestions.js');
  sendJson(res, 200, { action, question: questionOfAnswer(action.data.from) });
}

/** POST /api/staff/analyst/apply — «Применить» пробный план */
export async function analystApplyRoute(staff, req, res) {
  guard(staff);
  await readJson(req, 1024).catch(() => ({}));
  await freshProblems();
  sendJson(res, 200, { ok: true, ...(await applyPlanned(staff)) });
}

/** POST /api/staff/analyst/undo { id } */
export async function analystUndoRoute(staff, req, res) {
  guard(staff);
  const body = await readJson(req, 1024);
  await undoAction(body.id, staff);
  await freshProblems();
  sendJson(res, 200, { ok: true });
}

/** POST /api/staff/analyst/decide { id, answer, reason?, formDone? } — formDone: окно портала уже сохранено */
export async function analystDecideRoute(staff, req, res) {
  const body = await readJson(req, 2048);
  guardHyp(staff, body.id);
  await decideHypothesis(body.id, body.answer, staff, body.reason, { formDone: body.formDone === true });
  await freshProblems();
  sendJson(res, 200, { ok: true });
}

/** POST /api/staff/analyst/question { id, action, date?, text? } — ответ на вопрос Аналитика прямо в портале */
export async function analystQuestionRoute(staff, req, res) {
  guard(staff);
  const body = await readJson(req, 4096);
  const { answerInPortal } = await import('./analystQuestions.js');
  const out = await answerInPortal(body.id, body, staff);
  await freshProblems();
  sendJson(res, 200, { ok: true, ...out });
}

/** POST /api/staff/analyst/settings { dry?, threshold? } */
export async function analystSettingsRoute(staff, req, res) {
  guard(staff);
  const body = await readJson(req, 2048);
  if (body.dry !== undefined) db.setSetting('analyst.dry', body.dry ? '1' : '0');
  if (body.threshold !== undefined) {
    const n = Math.round(Number(body.threshold));
    if (!(n >= 80 && n <= 99)) throw new HttpError(400, 'bad_threshold');
    db.setSetting('analyst.threshold', String(n));
  }
  sendJson(res, 200, { ok: true, dry: isDry(), threshold: threshold() });
}

/** POST /api/staff/analyst/run — проверить сейчас */
export async function analystRunRoute(staff, req, res) {
  guard(staff);
  await readJson(req, 1024).catch(() => ({}));
  if (!analystOn()) throw new HttpError(409, 'analyst_off');
  await leaveDryOnce();
  const out = await scanAnalyst();
  // «Проверить сейчас» — и записи Наблюдателя (только ещё не проверенные)
  const observer = analystTasks().status ? await checkObserver({ propose: proposeNow }) : null;
  await recheckAnalyst();
  await freshProblems();
  sendJson(res, 200, { ok: true, ...out, observer });
}
