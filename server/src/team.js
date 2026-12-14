/**
 * Вкладка «👥 Персонал» (только владелец и админ): все сотрудники компании в одном списке —
 * люди из «Доступов», ИИ-агенты (по одному на отдел, отвечают в «🏛 Совете ИИ-агентов»), ИИ-боты
 * (①–⑥, делают свою работу сами) и скрипт-боты: «Охранник» и «Наблюдатель» (код, без ИИ).
 *
 * У каждого: тип (👤 человек / 🧠 ИИ-агент / 🤖 ИИ-бот / ⚙ скрипт-бот), отдел и статус — работает / приостановлен /
 * уволен. Статус действует сразу и по-настоящему:
 *   - человек: приостановлен или уволен — в портал не входит (как «Активен» в «Доступах»);
 *   - бот: выключается (тот же выключатель, что у бота в itSettings.js);
 *   - охранник: выключается (тот же, что в его настройках);
 *   - наблюдатель: не выключается — без него портал не видит рабочие группы, а пропущенные
 *     сообщения потом не вернуть (подчиняется напрямую админу).
 * У ИИ ещё: модель (Haiku / Sonnet / Opus), «глубина», лимит в месяц, расход (и на что ушло),
 * права его роли из «Доступов». Ключ Anthropic один общий на всех (свой ключ боту — по желанию).
 * Настройки самих ботов (стиль Консультанта, пороги Охранника и т. п.) — в их карточках здесь же.
 * ИИ-агент — такой же ИИ-сотрудник: выключатель, модель, глубина, лимит, своя роль-потолок в «Доступах».
 */

import * as db from './db.js';
import { config } from './config.js';
import { roleOf } from './roles.js';
import { allStaff, setStaffWorkStatus, getRole, AccessError, ADMIN_ROLE, aiRolesView } from './access.js';
import { AI_MODELS, AGENT_DEPTHS, ASSISTANT_EFFORTS, ASSISTANT_STEPS, BOT_DEPTHS, aiAllowed, aiBotModel, aiBotMonth, aiBotSettings, aiBotToday, saveAiBot, SettingsError } from './itSettings.js';
import { observerStatus } from './journal/observer.js';
import { observerAccuracyNow } from './analystObserver.js';
import { photoStats, setPhotoLimits } from './analystPhotos.js';
import { guardSettings, saveGuardSettings } from './botGuard.js';
import { HttpError, sendJson, readJson } from './http.js';
import { bangkokDay, BANGKOK_MS } from './util.js';
import { teamRules, saveTeamRules } from './teamRules.js';
import { jobView, jobVersion, saveJob, restoreJob, decideProposal } from './teamJobs.js';
import { goalsView, saveGoals } from './teamGoals.js';

/** Отделы (названия — в портале, i18n tm.dept.*) */
export const DEPTS = [
  { id: 'mkt', icon: '📣' }, { id: 'sales', icon: '💼' }, { id: 'fin', icon: '💰' },
  { id: 'hr', icon: '👥' }, { id: 'svc', icon: '🔧' }, { id: 'log', icon: '🚚' }
];
const DEPT_IDS = DEPTS.map((d) => d.id);

// Отдел человека по роли: руководство — над отделами, инвесторы — вне штата. Агенты (внештатные
// люди с кабинетом) — под Маркетологом: он смотрит, кто заходит в кабинет и сколько клиентов привёл
const ROLE_DEPT = { manager: 'sales', finance: 'fin', service: 'svc', courier: 'log', admin: 'top', owner: 'top', agent: 'mkt', investor: 'outside' };
export const deptOfRole = (roleId) => ROLE_DEPT[roleId] || 'none';
const OUTSIDE_ROLES = ['agent', 'investor'];

const SONNET = 'claude-sonnet-5-5';
const OPUS = 'claude-opus-5-5';
const HAIKU = 'claude-haiku-5-5';

/**
 * ИИ-сотрудники и скрипт-боты. tier 'head' — ИИ-агент отдела, 'bot' — ИИ-бот; bot — его запись в
 * itSettings.js (выключатель, модель, лимит). Без bot — вакансия. model — модель по умолчанию:
 * Opus только у Продажника, Haiku у простых проверок (Инспектор, Диспетчер), у остальных Sonnet.
 */
export const AI_STAFF = [
  { id: 'head_mkt', kind: 'ai', tier: 'head', dept: 'mkt', bot: 'head_mkt', model: SONNET },
  { id: 'head_sales', kind: 'ai', tier: 'head', dept: 'sales', bot: 'head_sales', model: OPUS },
  { id: 'head_fin', kind: 'ai', tier: 'head', dept: 'fin', bot: 'head_fin', model: SONNET },
  { id: 'head_hr', kind: 'ai', tier: 'head', dept: 'hr', bot: 'head_hr', model: SONNET },
  { id: 'head_svc', kind: 'ai', tier: 'head', dept: 'svc', bot: 'head_svc', model: SONNET },
  { id: 'head_log', kind: 'ai', tier: 'head', dept: 'log', bot: 'head_log', model: SONNET },
  { id: 'client', kind: 'ai', tier: 'bot', n: 1, dept: 'sales', bot: 'client', model: SONNET },
  { id: 'docs', kind: 'ai', tier: 'bot', n: 2, dept: 'hr', bot: 'docs', model: SONNET },
  { id: 'assistant', kind: 'ai', tier: 'bot', n: 3, dept: 'hr', bot: 'assistant', model: SONNET },
  { id: 'ledger', kind: 'ai', tier: 'bot', n: 4, dept: 'fin', bot: 'ledger', model: SONNET },
  { id: 'inspector', kind: 'ai', tier: 'bot', n: 5, dept: 'svc', bot: 'inspector', model: HAIKU },
  { id: 'dispatcher', kind: 'ai', tier: 'bot', n: 6, dept: 'log', bot: 'dispatcher', model: HAIKU },
  // Аналитик: сверка портала, группы и Автопроката для всех отделов — под Кадровиком, как Сканер
  { id: 'analyst', kind: 'ai', tier: 'bot', n: 7, dept: 'hr', bot: 'analyst', model: SONNET },
  { id: 'guard', kind: 'script', dept: 'sales' },
  // Наблюдатель: читает рабочие группы WhatsApp (сам ничего не пишет). С 13.12 — в отделе Кадровика:
  // его записи 4 раза в день проверяет Аналитик ⑦, точность — в карточке и у Кадровика
  { id: 'observer', kind: 'script', dept: 'hr', locked: true }
];
const aiDef = (id) => AI_STAFF.find((x) => x.id === id) || null;
export const STATUSES = ['active', 'paused', 'fired'];
const MODEL_IDS = AI_MODELS.map((m) => m.id);
// Глубина у ИИ-агентов и вакансий: быстро / обычно / глубоко / очень глубоко (Extra); у бота ③ — без Extra;
// у ботов ①②④⑤⑥ ещё «как задумано» ('')
const HEAD_DEPTHS = AGENT_DEPTHS;

const q = {
  holds: db.raw.prepare("SELECT COUNT(*) n FROM bot_guard_log WHERE action = 'held' AND at >= ? AND at < ?"),
  releases: db.raw.prepare("SELECT COUNT(*) n FROM bot_guard_log WHERE action = 'release' AND at >= ? AND at < ?")
};

/* ------------------------------------------------------------ Статусы ИИ */

// «Уволен» — пометка поверх выключателя: бот выключен, и видно, что это не временно
const firedKey = (id) => `team.fired.${id}`;
const isFired = (id) => db.getSetting(firedKey(id)) === '1';
const setFired = (id, on) => db.setSetting(firedKey(id), on ? '1' : '');

// Главное — выключатель: включили снова (здесь или в «Настройках») — работает, пометка «уволен» не мешает
function aiStatus(def) {
  if (def.locked) return 'active';
  if (def.kind !== 'script' && !def.bot) return 'vacant';
  const on = def.kind === 'script' ? guardSettings().on : aiBotSettings(def.bot).on;
  return on ? 'active' : isFired(def.id) ? 'fired' : 'paused';
}
/** Статус ИИ-сотрудника или скрипт-бота (для справки агенту о его команде) */
export const aiStatusOf = (def) => aiStatus(def);

// Настройки вакансии (модель, глубина, лимит) — заранее, до того как её построим
const vacantKey = (id) => `team.ai.${id}`;
function vacantSettings(def) {
  let saved = {};
  try { saved = JSON.parse(db.getSetting(vacantKey(def.id)) || '{}') || {}; } catch { saved = {}; }
  const budget = Number(saved.budgetUsd);
  return {
    model: MODEL_IDS.includes(saved.model) ? saved.model : def.model,
    depth: HEAD_DEPTHS.includes(saved.depth) ? saved.depth : 'medium',
    budgetUsd: Number.isFinite(budget) && budget >= 0 ? budget : 0
  };
}

/* --------------------------------------------------------------- Сроки */

// Текущий месяц по Бангкоку (ISO)
function monthFrom(now) {
  const [y, m] = bangkokDay(now).slice(0, 7).split('-').map(Number);
  return { from: new Date(Date.UTC(y, m - 1, 1) - BANGKOK_MS).toISOString(), to: new Date(Date.UTC(y, m, 1) - BANGKOK_MS).toISOString() };
}

/* ------------------------------------------------------------- Список */

/** Один ИИ-сотрудник или скрипт для портала */
function aiView(def, now) {
  const out = { id: def.id, kind: def.kind, tier: def.tier || null, n: def.n || null, dept: def.dept, status: aiStatus(def), built: Boolean(def.bot) || def.kind === 'script', defaultModel: def.model || null };
  if (def.id === 'observer') {
    const o = observerStatus(now);
    out.locked = true;
    out.observer = { configured: Boolean(o.configured), connected: o.connected, link: o.link, group: o.groupSubject || null, finGroup: o.financeGroupSubject || null,
      today: o.today?.received ?? 0, lastMessageAt: o.lastMessageAt || null };
    try { out.accuracy = observerAccuracyNow(now); } catch { out.accuracy = null; }
    return out;
  }
  if (def.kind === 'script') {
    const { from, to } = monthFrom(now);
    out.month = { holds: q.holds.get(from, to).n, releases: q.releases.get(from, to).n };
    return out;
  }
  if (def.bot) {
    const s = aiBotSettings(def.bot);
    const allowed = aiAllowed(def.bot);
    const head = def.tier === 'head';
    Object.assign(out, {
      model: aiBotModel(def.bot), modelSet: Boolean(s.model),
      depth: def.bot === 'assistant' ? s.effort : head ? s.depth || 'medium' : s.depth,
      depths: def.bot === 'assistant' ? ASSISTANT_EFFORTS : head ? HEAD_DEPTHS : BOT_DEPTHS,
      budgetUsd: s.budgetUsd, month: aiBotMonth(def.bot, now), today: aiBotToday(def.bot, now),
      ready: allowed.ok, reason: allowed.code || null, ownKey: s.ownKey, keyName: s.keyName,
      // Права его роли из «Доступов» (что видит в портале) — для карточки
      role: aiRolesView().find((r) => r.bot === def.bot) || null
    });
    // Помощник ③: сколько раз за один вопрос может заглянуть в портал
    if (def.bot === 'assistant') Object.assign(out, { steps: s.steps, stepsList: ASSISTANT_STEPS });
    // Аналитик ⑦: фото рабочей группы — лимиты на день, сделано сегодня, старые фото за год
    if (def.id === 'analyst') { try { out.photos = photoStats(now); } catch { out.photos = null; } }
    return out;
  }
  return Object.assign(out, vacantSettings(def), { depths: HEAD_DEPTHS, month: { usd: 0, requests: 0 }, today: { usd: 0, requests: 0 } });
}

/**
 * Для «Игры»: какие ИИ-сотрудники и скрипт-боты есть и в каком они состоянии.
 * budget — кончился лимит (свой или общий на ИИ): у робота жёлтые глаза
 */
export function aiRoster() {
  return AI_STAFF.map((def) => {
    const status = aiStatus(def);
    const code = def.bot && status === 'active' ? aiAllowed(def.bot).code : null;
    return { id: def.id, kind: def.kind, tier: def.tier || 'script', dept: def.dept, n: def.n || null, status, budget: code === 'ai_bot_budget' || code === 'ai_limit' };
  });
}

/** Люди: из «Доступов» и главные админы из настроек сервера (их статус не меняется) */
function peopleView(me) {
  const self = String(me?.email || '').trim().toLowerCase();
  const list = allStaff().map((s) => ({
    id: s.id, kind: 'person', name: s.name, roleId: s.roleId,
    roleName: s.roleId === ADMIN_ROLE ? null : getRole(s.roleId)?.name || s.roleId,
    dept: deptOfRole(s.roleId), outside: OUTSIDE_ROLES.includes(s.roleId), status: s.workStatus, connected: s.connected, telegram: Boolean(s.telegramId),
    avatar: s.avatar, me: Boolean(self && s.email === self),
    // Админ над владельцем: статус админа меняет только админ
    adminLock: s.roleId === ADMIN_ROLE && roleOf(me) !== ADMIN_ROLE
  }));
  // Главные админы (из настроек сервера) в «Доступах» не записаны: имени нет — показываем почту
  const main = (config.staff.extraEmails || []).map((email, i) => ({ id: `main${i}`, kind: 'person', name: email, roleId: ADMIN_ROLE, roleName: null, dept: 'top', status: 'active', connected: true,
      telegram: false, avatar: null, main: true, me: email === self }));
  return [...main, ...list];
}

export function teamView(me, now = Date.now()) {
  return {
    depts: DEPTS,
    people: peopleView(me),
    ai: AI_STAFF.map((def) => aiView(def, now)),
    models: AI_MODELS.map((m) => ({ id: m.id, name: m.name })),
    rules: teamRules()
  };
}

/* ------------------------------------------------------------ Изменения */

/** Сменить статус: kind 'person' | 'ai' | 'script' */
export function setTeamStatus({ kind, id, status }, staff) {
  if (!STATUSES.includes(status)) throw new HttpError(400, 'bad_status');
  const by = staff?.email || staff?.name || 'admin';
  if (kind === 'person') {
    if (String(id).startsWith('main')) throw new HttpError(400, 'main_admin');
    // Админ над владельцем: приостановить, уволить или вернуть админа может только админ
    const target = allStaff().find((p) => String(p.id) === String(id));
    if (target?.roleId === ADMIN_ROLE && roleOf(staff) !== ADMIN_ROLE) throw new HttpError(403, 'admin_above');
    try {
      return setStaffWorkStatus(id, status, by, { selfEmail: staff?.email || '' });
    } catch (err) {
      if (err instanceof AccessError) throw new HttpError(400, err.code);
      throw err;
    }
  }
  const def = aiDef(String(id));
  if (!def || (kind === 'script') !== (def.kind === 'script')) throw new HttpError(400, 'unknown_staff');
  if (def.kind !== 'script' && !def.bot) throw new HttpError(409, 'not_built');
  // Наблюдатель не выключается: пропущенные сообщения рабочих групп потом не вернуть
  if (def.locked) throw new HttpError(409, 'locked');
  const on = status === 'active';
  if (def.kind === 'script') saveGuardSettings({ on });
  else saveAiBot(def.bot, { on });
  setFired(def.id, status === 'fired');
  return aiView(def, Date.now());
}

/** Модель, глубина, лимит ИИ-сотрудника; у Помощника ③ ещё «сколько раз заглянуть в портал» */
export function saveTeamAi({ id, model, depth, budgetUsd, steps }) {
  const def = aiDef(String(id));
  if (!def || def.kind !== 'ai') throw new HttpError(400, 'unknown_staff');
  if (model !== undefined && !MODEL_IDS.includes(model)) throw new HttpError(400, 'bad_model');
  let budget;
  if (budgetUsd !== undefined && budgetUsd !== '') {
    // «12,5» — это 12.5 (запятая — десятичная, как пишут по-русски)
    budget = Number(String(budgetUsd).replace(/\s/g, '').replace(',', '.'));
    if (!Number.isFinite(budget) || budget < 0 || budget > 100000) throw new HttpError(400, 'bad_limit');
    budget = Math.round(budget * 100) / 100;
  }
  if (def.bot) {
    const body = {};
    if (model !== undefined) body.model = model;
    if (budget !== undefined) body.budgetUsd = budget;
    if (steps !== undefined && steps !== '' && steps !== null && def.bot === 'assistant') {
      if (!ASSISTANT_STEPS.includes(Number(steps))) throw new HttpError(400, 'bad_steps');
      body.steps = Number(steps);
    }
    if (depth !== undefined) {
      if (def.bot === 'assistant') {
        if (!ASSISTANT_EFFORTS.includes(depth)) throw new HttpError(400, 'bad_depth');
        body.effort = depth;
      } else if (def.tier === 'head') {
        if (!HEAD_DEPTHS.includes(depth)) throw new HttpError(400, 'bad_depth');
        body.depth = depth;
      } else {
        if (!BOT_DEPTHS.includes(depth)) throw new HttpError(400, 'bad_depth');
        body.depth = depth;
      }
    }
    try {
      saveAiBot(def.bot, body);
    } catch (err) {
      if (err instanceof SettingsError) throw new HttpError(400, err.code);
      throw err;
    }
    return aiView(def, Date.now());
  }
  const next = vacantSettings(def);
  if (model !== undefined) next.model = model;
  if (budget !== undefined) next.budgetUsd = budget;
  if (depth !== undefined) {
    if (!HEAD_DEPTHS.includes(depth)) throw new HttpError(400, 'bad_depth');
    next.depth = depth;
  }
  db.setSetting(vacantKey(def.id), JSON.stringify(next));
  return aiView(def, Date.now());
}


/* ------------------------------------------------------------- Маршруты */

const isBoss = (staff) => ['admin', 'owner'].includes(roleOf(staff));
const need = (staff) => { if (!isBoss(staff)) throw new HttpError(403, 'forbidden'); };

/** GET /api/staff/team */
export async function teamRoute(staff, req, res) {
  need(staff);
  sendJson(res, 200, teamView(staff));
}

/** POST /api/staff/team/status { kind, id, status } */
export async function teamStatusRoute(staff, req, res) {
  need(staff);
  const body = await readJson(req);
  setTeamStatus({ kind: String(body.kind || ''), id: body.id, status: String(body.status || '') }, staff);
  sendJson(res, 200, teamView(staff));
}

/** POST /api/staff/team/rules { dayFrom?, dayTo?, overtimeHours? } — «⚙ Правила» */
export async function teamRulesRoute(staff, req, res) {
  need(staff);
  const body = await readJson(req);
  saveTeamRules({ dayFrom: body.dayFrom, dayTo: body.dayTo, overtimeHours: body.overtimeHours });
  sendJson(res, 200, teamView(staff));
}

/** POST /api/staff/team/ai { id, model?, depth?, budgetUsd?, steps?, photoSort?, photoRead?, photoBack? } */
export async function teamAiRoute(staff, req, res) {
  need(staff);
  const body = await readJson(req);
  saveTeamAi({ id: body.id, model: body.model, depth: body.depth, budgetUsd: body.budgetUsd, steps: body.steps });
  if (body.id === 'analyst' && ['photoSort', 'photoRead', 'photoBack'].some((k) => body[k] !== undefined)) {
    setPhotoLimits({ sort: body.photoSort, read: body.photoRead, back: body.photoBack });
  }
  sendJson(res, 200, teamView(staff));
}

/* --------------------------------------- Должностная инструкция и цели */

const aiId = (v) => { const def = aiDef(String(v || '')); if (!def || def.kind !== 'ai') throw new HttpError(400, 'unknown_staff'); return def.id; };

/** GET /api/staff/team/job?id= — инструкция (агент) или дополнения (бот) с историей версий */
export async function teamJobRoute(staff, req, res, url) {
  need(staff);
  sendJson(res, 200, { id: aiId(url.searchParams.get('id')), job: jobView(aiId(url.searchParams.get('id'))) });
}

/** GET /api/staff/team/job/version?id=&v= — текст прошлой версии */
export async function teamJobVersionRoute(staff, req, res, url) {
  need(staff);
  sendJson(res, 200, jobVersion(aiId(url.searchParams.get('id')), url.searchParams.get('v')));
}

/** POST /api/staff/team/job { id, text } — записать; { id, restore } — вернуть прошлую версию */
export async function teamJobSaveRoute(staff, req, res) {
  need(staff);
  const body = await readJson(req, 64 * 1024);
  const id = aiId(body.id);
  const job = body.restore ? restoreJob(id, body.restore, staff) : saveJob(id, body.text, staff);
  sendJson(res, 200, { id, job });
}

/** POST /api/staff/team/job/proposal { id, proposal, decision: 'apply'|'reject' } — предложение ИИ-агента */
export async function teamJobProposalRoute(staff, req, res) {
  need(staff);
  const body = await readJson(req);
  const id = aiId(body.id);
  sendJson(res, 200, { id, job: decideProposal(id, body.proposal, String(body.decision || ''), staff) });
}

/** GET /api/staff/team/goals?id=head_mkt&month=YYYY-MM — цели агента, факт и прогноз */
export async function teamGoalsRoute(staff, req, res, url) {
  need(staff);
  const id = aiId(url.searchParams.get('id'));
  sendJson(res, 200, { id, ...(await goalsView(id, String(url.searchParams.get('month') || ''))) });
}

/** POST /api/staff/team/goals { id, month, goals: [{ metric, plan }] } */
export async function teamGoalsSaveRoute(staff, req, res) {
  need(staff);
  const body = await readJson(req, 16 * 1024);
  const id = aiId(body.id);
  saveGoals(id, String(body.month || ''), body.goals, staff);
  sendJson(res, 200, { id, ...(await goalsView(id, String(body.month || ''))) });
}

export { DEPT_IDS };
