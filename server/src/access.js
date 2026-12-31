/**
 * ============================================================================
 * Доступы сайта сотрудников: роли, права по разделам, сотрудники
 * ============================================================================
 * Админы — только из Google-таблицы (лист Users, роль Admin): так админ не
 * потеряет вход, даже если роли в портале испортят, и никто не может сам
 * сделать себя админом. Остальные сотрудники и роли хранятся здесь, в базе,
 * и настраиваются админом на вкладке «Доступы».
 *
 * У роли по каждому разделу уровень: edit (меняет) / view (смотрит) / none.
 * Из уровней получается список прав вида «раздел.view», «раздел.edit» —
 * их проверяют сервер и портал. Изменения действуют сразу.
 * ============================================================================
 */

import * as db from './db.js';
import { config } from './config.js';

/** Главные админы — из настроек сервера (STAFF_EMAILS): их нельзя снять в портале */
const hasMainAdmins = () => config.staff.extraEmails.length > 0;

/** Разделы и какие уровни у них бывают (edit — только там, где есть что менять) */
export const SECTIONS = [
  { id: 'overview', levels: ['view', 'none'] },
  // «🤝 Агент (вне офиса)»: видит только своих клиентов и свои операции, бронирует только свободную
  // технику, календарь — без имён клиентов, скидка без одобрения — до порога агентов («Скидки»).
  // Уровень «on» — не «смотрит/меняет»: админу (первый уровень) этот режим не ставится
  { id: 'agent_mode', levels: ['none', 'on'] },
  // «Парк: меняет» — правка карточек техники, архив, удаление (владелец и админ)
  { id: 'fleet', levels: ['edit', 'view', 'none'] },
  { id: 'calendar', levels: ['view', 'none'] },
  { id: 'requests', levels: ['view', 'none'] },
  // «🔧 Сервис» — заявки механику: меняет — ведёт по этапам (механик, владелец); смотрит — видит, ставит заявки, пишет комментарии
  { id: 'service', levels: ['edit', 'view', 'none'] },
  { id: 'journal', levels: ['edit', 'view', 'none'] },
  { id: 'clients', levels: ['view', 'none'] },
  { id: 'timesheet', levels: ['view', 'none'] },
  { id: 'reconcile', levels: ['view', 'none'] },
  { id: 'whatsapp', levels: ['edit', 'view', 'none'] },
  { id: 'site', levels: ['edit', 'view', 'none'] },
  { id: 'finance', levels: ['view', 'none'] },
  { id: 'crm', levels: ['edit', 'view', 'none'] },
  { id: 'marketing', levels: ['edit', 'view', 'none'] },
  { id: 'price', levels: ['edit', 'view', 'none'] },
  { id: 'server', levels: ['view', 'none'] },
  // «Документы»: договоры, акты, квитанции (смотрит — открыть и распечатать; меняет — составлять, подписывать, отправлять)
  { id: 'docs', levels: ['edit', 'view', 'none'] },
  // «＋ Операция»: кто какие операции проводит. Аренда — по отдельности: бронь, выдача (ещё и
  // «Документы: меняет»), возврат, продление и замена; сервис — ремонт, ТО, пробег; деньги — приход,
  // возврат залога, выплата; расход — у сервиса и у денег
  { id: 'op_booking', levels: ['edit', 'none'] },
  { id: 'op_issue', levels: ['edit', 'none'] },
  { id: 'op_return', levels: ['edit', 'none'] },
  { id: 'op_extend', levels: ['edit', 'none'] },
  { id: 'op_service', levels: ['edit', 'none'] },
  { id: 'op_money', levels: ['edit', 'none'] },
  // «💬 Диалоги»: разговоры клиентов с ботами без заявки — воронка, причины ухода, разбор ИИ
  { id: 'dialogs', levels: ['view', 'none'] },
  // «Ошибки и предложения»: присылать могут все (смотрит — свои тикеты), разбирает — «меняет»
  { id: 'tickets', levels: ['edit', 'view'] }
];
const SECTION_IDS = SECTIONS.map((s) => s.id);
const LEVELS = Object.fromEntries(SECTIONS.map((s) => [s.id, s.levels]));

export const ADMIN_ROLE = 'admin';

// Готовые роли для старта; админ может переименовать, перенастроить и удалить
const V = 'view';
const E = 'edit';
const N = 'none';
const preset = (overview, fleet, calendar, requests, journal, clients, timesheet, reconcile, whatsapp, site, finance, server, crm = N, marketing = N, price = N, tickets = V) =>
  ({ overview, fleet, calendar, requests, journal, clients, timesheet, reconcile, whatsapp, site, finance, server, crm, marketing, price, tickets });
// «Кабинет» даёт не роль, а привязка к источнику (агент или партнёр) — так менеджер может быть
// и агентом: у него свои вкладки и ещё кабинет. Роль «Агент» — для тех, кто только агент:
// ни парка, ни чужих заявок, только кабинет и свои тикеты
// Агент бронирует сам (только свободную технику, только своим клиентам) и видит календарь занятости
const AGENT_ROLE = ['agent', 'Агент', { ...preset(N, N, V, N, N, N, N, N, N, N, N, N, N, N, N, V), op_booking: E, agent_mode: 'on' }];
// Инвестор: только свой кабинет (машины, загрузка, доход, доля) и свои тикеты
const INVESTOR_ROLE = ['investor', 'Инвестор', preset(N, N, N, N, N, N, N, N, N, N, N, N, N, N, N, V)];
/**
 * 👀 Гость (решение владельца 23.12): человек со стороны, только посмотреть — Игра, Парк, Календарь и цены,
 * без денег, клиентов и ремонтов. Права роли заперты: в «Доступах» их не поменять, раздел с правом менять ей
 * не дать. Что именно открыто на сервере — guestView.js (GUEST_ROUTES). Гость — не сотрудник: в списках
 * сотрудников (activeStaff, allStaff) его нет.
 */
export const GUEST_ROLE = 'guest';
const GUEST_NAME = 'Гость';
const guestPerms = () => ({ ...Object.fromEntries(SECTION_IDS.map((id) => [id, N])), fleet: V, calendar: V, price: V });
const DEFAULT_ROLES = [
  // CRM по умолчанию — только у владельца (и админа); остальным админ открывает сам
  // Прайс меняют только владелец и админ, менеджеры смотрят (называть цены клиентам)
  ['owner', 'Владелец', preset(V, E, V, V, E, V, V, V, V, E, V, V, E, E, E, E)],
  ['finance', 'Финансист', preset(V, V, V, N, V, V, N, V, N, N, V, N, N, N, V)],
  // Один «Менеджер» без отдела: разные права — разные роли, их админ создаёт сам
  ['manager', 'Менеджер', preset(V, V, V, V, E, V, N, V, N, E, N, N, N, N, V)],
  ['service', 'Работник сервиса', preset(N, V, V, N, V, N, N, N, N, N, N, N)],
  ['courier', 'Курьер', preset(N, V, V, N, V, V, N, N, N, N, N, N)],
  AGENT_ROLE,
  INVESTOR_ROLE,
  [GUEST_ROLE, GUEST_NAME, guestPerms()]
];
/** Роли нет (не выбрана или удалена): прав нет никаких — роль «Просмотр» убрана по решению владельца */
export const DEFAULT_ROLE = 'none';

const now = () => new Date().toISOString();

const q = {
  roles: db.raw.prepare('SELECT * FROM access_roles ORDER BY sort, created_at'),
  role: db.raw.prepare('SELECT * FROM access_roles WHERE id = ?'),
  addRole: db.raw.prepare('INSERT INTO access_roles (id, name, perms, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'),
  updateRole: db.raw.prepare('UPDATE access_roles SET name = ?, perms = ?, updated_at = ? WHERE id = ?'),
  deleteRole: db.raw.prepare('DELETE FROM access_roles WHERE id = ?'),
  roleUse: db.raw.prepare('SELECT COUNT(*) n FROM access_staff WHERE role_id = ?'),
  staff: db.raw.prepare('SELECT * FROM access_staff ORDER BY active DESC, name COLLATE NOCASE'),
  staffById: db.raw.prepare('SELECT * FROM access_staff WHERE id = ?'),
  staffByEmail: db.raw.prepare('SELECT * FROM access_staff WHERE email = ?'),
  addStaff: db.raw.prepare(`INSERT INTO access_staff (name, email, telegram_id, whatsapp, role_id, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
  updateStaff: db.raw.prepare(`UPDATE access_staff SET name = ?, email = ?, telegram_id = ?, whatsapp = ?, role_id = ?, active = ?, updated_at = ?
    WHERE id = ?`),
  setRate: db.raw.prepare('UPDATE access_staff SET rate = ? WHERE id = ?'),
  setDayRate: db.raw.prepare('UPDATE access_staff SET day_rate = ? WHERE id = ?'),
  setSource: db.raw.prepare('UPDATE access_staff SET source_id = ? WHERE id = ?'),
  setInvestor: db.raw.prepare('UPDATE access_staff SET investor_percent = ?, investor_since = COALESCE(investor_since, ?) WHERE id = ?'),
  setNegative: db.raw.prepare('UPDATE access_staff SET investor_negative = ? WHERE id = ?'),
  setGame: db.raw.prepare('UPDATE access_staff SET game = ? WHERE id = ?'),
  setAvatar: db.raw.prepare('UPDATE access_staff SET avatar = ? WHERE id = ?'),
  setWork: db.raw.prepare('UPDATE access_staff SET active = ?, work_status = ?, updated_at = ? WHERE id = ?'),
  bySource: db.raw.prepare('SELECT * FROM access_staff WHERE source_id = ? AND active = 1'),
  deleteStaff: db.raw.prepare('DELETE FROM access_staff WHERE id = ?'),
  logins: db.raw.prepare('SELECT * FROM access_logins ORDER BY id'),
  loginById: db.raw.prepare('SELECT * FROM access_logins WHERE id = ?'),
  loginByEmail: db.raw.prepare('SELECT * FROM access_logins WHERE email = ?'),
  addLogin: db.raw.prepare('INSERT INTO access_logins (staff_id, name, email, whatsapp, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  updateLogin: db.raw.prepare('UPDATE access_logins SET name = ?, email = ?, whatsapp = ?, active = ?, updated_at = ? WHERE id = ?'),
  deleteLogin: db.raw.prepare('DELETE FROM access_logins WHERE id = ?'),
  deleteLoginsOf: db.raw.prepare('DELETE FROM access_logins WHERE staff_id = ?'),
  log: db.raw.prepare('INSERT INTO access_log (at, by, action, details) VALUES (?, ?, ?, ?)'),
  lastLog: db.raw.prepare('SELECT * FROM access_log ORDER BY id DESC LIMIT ?')
};

// Готовые роли — один раз, при первом запуске
if (!db.raw.prepare('SELECT COUNT(*) n FROM access_roles').get().n) {
  DEFAULT_ROLES.forEach(([id, name, perms], i) => q.addRole.run(id, name, JSON.stringify(perms), i, now(), now()));
}

// Разделы «CRM» и «Маркетинг» появились позже: в уже созданной роли «Владелец» открываем
// их один раз, у остальных ролей они «нет доступа» (так решил владелец бизнеса)
for (const section of ['crm', 'marketing']) {
  if (db.getSetting(`access_${section}_section`) === '1') continue;
  const owner = q.role.get('owner');
  if (owner) {
    const perms = JSON.parse(owner.perms || '{}');
    if (!perms[section]) q.updateRole.run(owner.name, JSON.stringify({ ...perms, [section]: 'edit' }), now(), owner.id);
  }
  db.setSetting(`access_${section}_section`, '1');
}

// Роль «Просмотр» убрана (решение владельца): удаляем, если на ней никого. Если кто-то на ней есть —
// роль остаётся обычной ролью в «Доступах», админ переведёт людей и удалит её сам
if (db.getSetting('access_viewer_removed') !== '1') {
  if (q.role.get('viewer') && !q.roleUse.get('viewer').n) q.deleteRole.run('viewer');
  db.setSetting('access_viewer_removed', '1');
}

// Раздел «Прайс» появился позже: один раз открываем его в уже созданных ролях —
// владельцу «меняет», менеджеру и финансисту — «смотрит» (и «Просмотру», пока эта роль была)
if (db.getSetting('access_price_section') !== '1') {
  for (const [roleId, level] of [['owner', 'edit'], ['manager', 'view'], ['finance', 'view'], ['viewer', 'view']]) {
    const role = q.role.get(roleId);
    if (!role) continue;
    const perms = JSON.parse(role.perms || '{}');
    if (!perms.price) q.updateRole.run(role.name, JSON.stringify({ ...perms, price: level }), now(), role.id);
  }
  db.setSetting('access_price_section', '1');
}

// Роль «Инвестор» появилась позже — добавляем один раз
if (db.getSetting('access_investor_role') !== '1') {
  if (!q.role.get(INVESTOR_ROLE[0])) q.addRole.run(INVESTOR_ROLE[0], INVESTOR_ROLE[1], JSON.stringify(INVESTOR_ROLE[2]), 51, now(), now());
  db.setSetting('access_investor_role', '1');
}

// Роль «Гость» появилась позже — добавляем один раз
if (db.getSetting('access_guest_role') !== '1') {
  if (!q.role.get(GUEST_ROLE)) q.addRole.run(GUEST_ROLE, GUEST_NAME, JSON.stringify(guestPerms()), 52, now(), now());
  db.setSetting('access_guest_role', '1');
}

// Правка парка в портале появилась позже: один раз открываем её владельцу
if (db.getSetting('access_fleet_edit') !== '1') {
  const owner = q.role.get('owner');
  if (owner) {
    const perms = JSON.parse(owner.perms || '{}');
    if (perms.fleet !== 'edit') q.updateRole.run(owner.name, JSON.stringify({ ...perms, fleet: 'edit' }), now(), owner.id);
  }
  db.setSetting('access_fleet_edit', '1');
}

// Роль «Агент» появилась позже — добавляем один раз
if (db.getSetting('access_agent_role') !== '1') {
  if (!q.role.get(AGENT_ROLE[0])) q.addRole.run(AGENT_ROLE[0], AGENT_ROLE[1], JSON.stringify(AGENT_ROLE[2]), 50, now(), now());
  db.setSetting('access_agent_role', '1');
}

// Раздел «Диалоги» появился позже: один раз открываем его владельцу (админу открыто всё)
if (db.getSetting('access_dialogs_section') !== '1') {
  const owner = q.role.get('owner');
  if (owner) {
    const perms = JSON.parse(owner.perms || '{}');
    if (!perms.dialogs) q.updateRole.run(owner.name, JSON.stringify({ ...perms, dialogs: 'view' }), now(), owner.id);
  }
  db.setSetting('access_dialogs_section', '1');
}

// Раздел «Документы» появился позже: один раз открываем его — владельцу и менеджеру «меняет»
// (менеджеры составляют договоры), финансисту — «смотрит»
if (db.getSetting('access_docs_section') !== '1') {
  for (const [roleId, level] of [['owner', 'edit'], ['manager', 'edit'], ['finance', 'view']]) {
    const role = q.role.get(roleId);
    if (!role) continue;
    const perms = JSON.parse(role.perms || '{}');
    if (!perms.docs) q.updateRole.run(role.name, JSON.stringify({ ...perms, docs: level }), now(), role.id);
  }
  db.setSetting('access_docs_section', '1');
}

// Раздел «Ошибки и предложения» появился позже: разбирать тикеты один раз открываем владельцу
// (остальным он и так открыт как «смотрит» — присылать тикеты могут все)
if (db.getSetting('access_tickets_section') !== '1') {
  const owner = q.role.get('owner');
  if (owner) {
    const perms = JSON.parse(owner.perms || '{}');
    if (!perms.tickets) q.updateRole.run(owner.name, JSON.stringify({ ...perms, tickets: 'edit' }), now(), owner.id);
  }
  db.setSetting('access_tickets_section', '1');
}

// Права на «＋ Операция» появились позже: один раз — как было (аренда: «Парк» и «Документы» меняет;
// сервис: «Парк» меняет; деньги: «Финансы» или «Парк» меняет), и сверх того менеджеру — аренда,
// работнику сервиса — сервис, владельцу — всё. Дальше админ настраивает сам во вкладке «Доступы»
if (db.getSetting('access_op_sections') !== '1') {
  const extra = { owner: ['op_rent', 'op_service', 'op_money'], manager: ['op_rent'], service: ['op_service'], finance: ['op_money'] };
  for (const role of q.roles.all()) {
    const perms = JSON.parse(role.perms || '{}');
    if (perms.op_rent || perms.op_service || perms.op_money) continue;
    const on = new Set(extra[role.id] || []);
    if (perms.fleet === 'edit' && perms.docs === 'edit') on.add('op_rent');
    if (perms.fleet === 'edit') on.add('op_service');
    if (perms.finance === 'view' || perms.fleet === 'edit') on.add('op_money');
    const next = { ...perms };
    for (const id of ['op_rent', 'op_service', 'op_money']) next[id] = on.has(id) ? 'edit' : 'none';
    q.updateRole.run(role.name, JSON.stringify(next), now(), role.id);
  }
  db.setSetting('access_op_sections', '1');
}

// «＋ Операция: аренда» разделена на четыре галочки (бронь, выдача, возврат, продление и замена):
// один раз — у кого была аренда, у того все четыре. Роль «Агент» — бронирует сама (только свободное,
// только своим клиентам) и видит календарь занятости без имён (решение владельца)
if (db.getSetting('access_rent_split') !== '1') {
  for (const role of q.roles.all()) {
    const perms = JSON.parse(role.perms || '{}');
    const next = { ...perms };
    const rent = perms.op_rent === 'edit';
    delete next.op_rent;
    for (const id of ['op_booking', 'op_issue', 'op_return', 'op_extend']) if (!next[id]) next[id] = rent ? 'edit' : 'none';
    if (role.id === AGENT_ROLE[0]) Object.assign(next, { op_booking: 'edit', agent_mode: 'on', calendar: 'view' });
    q.updateRole.run(role.name, JSON.stringify(next), now(), role.id);
  }
  db.setSetting('access_rent_split', '1');
}

// Раздел «🔧 Сервис» появился позже: один раз — владельцу и работнику сервиса «меняет» (и ролям, где
// «＋ Операция: сервис»), менеджеру «смотрит» (видит заявки механику и ставит их). Дальше — «Доступы»
if (db.getSetting('access_service_section') !== '1') {
  for (const role of q.roles.all()) {
    const perms = JSON.parse(role.perms || '{}');
    if (perms.service) continue;
    const level = role.id === 'owner' || role.id === 'service' || (perms.op_service === 'edit' && role.id !== 'manager') ? 'edit'
      : role.id === 'manager' ? 'view' : 'none';
    q.updateRole.run(role.name, JSON.stringify({ ...perms, service: level }), now(), role.id);
  }
  db.setSetting('access_service_section', '1');
}

// Курьер сам выдаёт и забирает технику и берёт деньги («🏠 Мой маршрут», решение владельца): один раз —
// ролям курьера «＋ Операция: выдача, возврат, деньги» и «Документы: меняет» (выдача — это договор).
// Дальше — «Доступы»
if (db.getSetting('access_courier_ops') !== '1') {
  for (const role of q.roles.all()) {
    if (!/courier|курьер/i.test(`${role.id} ${role.name}`)) continue;
    const perms = JSON.parse(role.perms || '{}');
    q.updateRole.run(role.name, JSON.stringify({ ...perms, op_issue: 'edit', op_return: 'edit', op_money: 'edit', docs: 'edit' }), now(), role.id);
  }
  db.setSetting('access_courier_ops', '1');
}

/* ------------------------------------------------------- Роли трёх ИИ-ботов */

/**
 * У каждого ИИ-бота (карточка во вкладке «Персонал») — своя роль во вкладке «Доступы».
 * Людям эти роли не даются и не удаляются; проверяет их сервер — бот получает только то,
 * что открыто его роли.
 *
 * ① «🤖 ИИ-бот» (ai_bot) — бот для клиентов в WhatsApp и Telegram. Только «смотрит» или «нет»
 *   и только календарь (свободные даты), парк (сколько штук свободно), прайс (цены и залоги),
 *   заявки (брони самого клиента — только того, кто пишет, по его номеру или нику). Менять не
 *   может ничего. Имён, телефонов, ников, адресов, комментариев и переписок других клиентов,
 *   денег компании и госномеров бот не получает — это отсекают и сами функции данных для бота
 *   (aiClientData.js), а не только роль.
 * ② «📄 ИИ: распознавание» (ai_docs) — какие задачи боту разрешены (договоры по фото, операции и
 *   чеки, фото техники, переводы, разбор диалогов). Сверх того — права сотрудника, который нажал
 *   «Распознать»: без права на операцию её не распознать. Денег в группах не видит — это ④.
 * ③ «🧑‍💼 ИИ: Помощник» (ai_assistant) — потолок: Помощник видит раздел, только если он открыт и
 *   этой роли, и роли сотрудника, который спрашивает (берётся меньшее). Закрыли Помощнику
 *   «Финансы» — кассу через него не узнает никто, даже админ.
 * ④ «💰 ИИ: Счетовод» (ai_ledger) — задачи: все сообщения рабочей группы, фото чеков и переводов,
 *   отчёт бухгалтера. Находит в них деньги; паспортов и документов клиентов не видит (фото к
 *   выдаче и брони — «чувствительные» — ему не отправляются).
 * ⑤ «🔍 ИИ: Инспектор» (ai_inspector) — проверки для механика: налог и страховка, пробег,
 *   повреждения при возврате (заметки читает ИИ). Только список в «🔧 Сервис», сам ничего не меняет.
 * ⑥ «🚚 ИИ: Диспетчер» (ai_dispatcher) — отчёт по курьерам во вкладке «🚚 Логистика»: поездки,
 *   смены и переработки, отчёты без фото, сообщения курьеров (их читает ИИ). Сам ничего не меняет.
 * ⑦ «🔎 ИИ: Аналитик» (ai_analyst) — сверка портала, рабочей группы и Автопроката: задачи «заявки»,
 *   «статус», «поля карточек», «вопросы в группе», «деньги». Меняет только это — и с «Отменить» в своей вкладке.
 * 🧠 ИИ-агенты отделов (ai_agent_mkt … ai_agent_log) — потолок, как у ③: агент в «Совете» видит раздел,
 *   только если он открыт его роли (и тому, кто спрашивает — это владелец или админ). Только «смотрит»
 *   или «нет»: менять в портале агент не может ничего, задачи ставит человек от своего имени.
 */
export const AI_ROLE = 'ai_bot';
export const AI_SECTIONS = ['calendar', 'fleet', 'price', 'requests'];
export const AI_DOCS_ROLE = 'ai_docs';
export const AI_ASSISTANT_ROLE = 'ai_assistant';
export const AI_LEDGER_ROLE = 'ai_ledger';
export const AI_INSPECTOR_ROLE = 'ai_inspector';
export const AI_DISPATCHER_ROLE = 'ai_dispatcher';
export const AI_ANALYST_ROLE = 'ai_analyst';
// Задачи бота ② и какие запросы к ИИ (purpose в ai_usage) к ним относятся
export const AI_DOCS_TASKS = [
  { id: 'contracts', purposes: ['contract_photos', 'op_client'] },
  { id: 'ops', purposes: ['operation', 'expense'] },
  { id: 'vehicles', purposes: ['vehicle_body'] },
  { id: 'translate', purposes: ['chat_translate', 'kb_translate', 'pay_categories'] },
  { id: 'dialogs', purposes: ['daily_report'] }
];
// Задачи бота ④ Счетовода: все сообщения рабочей группы, фото чеков и переводов (с суммой в подписи
// или рядом), отчёт бухгалтера. Паспорта и документы клиентов он не видит — это бот ②
export const AI_LEDGER_TASKS = [
  { id: 'group', purposes: ['group_finance'] },
  { id: 'photos', purposes: ['finance_photo'] },
  { id: 'accountant', purposes: ['finance_report'] },
  // Раз в месяц: рыночная оценка техники по объявлениям в интернете (vehicleValues.js) — для «💼 Баланса»
  { id: 'values', purposes: ['vehicle_value'] }
];
// Проверки Инспектора ⑤: налог и страховка, пробег (по правилам, без ИИ), повреждения при возврате (ИИ)
export const AI_INSPECTOR_TASKS = [
  { id: 'docs', purposes: [] },
  { id: 'mileage', purposes: [] },
  { id: 'damage', purposes: ['inspector_note'] }
];
// Что считает Диспетчер ⑥: поездки, смены и переработки, отчёты без фото (правилами, без ИИ),
// сообщения курьеров, которые портал не понял (ИИ)
export const AI_DISPATCHER_TASKS = [
  { id: 'trips', purposes: [] },
  { id: 'shifts', purposes: [] },
  { id: 'photos', purposes: [] },
  { id: 'notes', purposes: ['dispatcher_note'] }
];
// Что делает Аналитик ⑦ (analyst.js): привязывает брони и аренды к заявкам, ставит «Верно: портал», когда
// Автопрокат отстаёт от группы, заполняет пустые поля карточек, спрашивает в рабочей группе (ИИ читает ответ),
// относит деньги без машины к аренде и расходы без машины к машине (analystMoney.js).
// Не может: удалять, менять суммы и то, что ввели люди, отменять брони, писать клиентам
export const AI_ANALYST_TASKS = [
  { id: 'links', purposes: [] },
  { id: 'status', purposes: [] },
  { id: 'fields', purposes: [] },
  { id: 'questions', purposes: ['analyst_answer'] },
  { id: 'money', purposes: [] }
];
const RANK = { none: 0, view: 1, on: 1, edit: 2 };
const maxLevels = () => Object.fromEntries(SECTIONS.map((sec) => [sec.id, sec.levels[0]]));
// ИИ-агенты: разделы, которые можно «смотреть» (операции «＋» — только «меняет», агенту не нужны)
const AGENT_SECTIONS = SECTION_IDS.filter((id) => LEVELS[id].includes('view'));
const agentLevels = (id) => (LEVELS[id].includes('none') ? ['view', 'none'] : ['view']);
// Что агент видит по умолчанию — разделы его отдела (меняется в «Доступах»)
const AGENT_SEES = {
  mkt: ['overview', 'requests', 'marketing', 'site', 'dialogs', 'calendar', 'fleet', 'price'],
  sales: ['overview', 'requests', 'calendar', 'fleet', 'price', 'clients', 'crm', 'dialogs', 'marketing', 'whatsapp'],
  fin: ['overview', 'finance', 'reconcile', 'journal', 'timesheet', 'price', 'fleet', 'calendar', 'requests'],
  hr: ['overview', 'journal', 'timesheet', 'requests', 'service', 'whatsapp', 'tickets', 'docs'],
  svc: ['overview', 'fleet', 'service', 'calendar', 'journal'],
  log: ['overview', 'calendar', 'fleet', 'journal', 'timesheet', 'requests', 'whatsapp']
};
const AGENT_NAMES = { mkt: 'Маркетолог', sales: 'Продажник', fin: 'Казначей', hr: 'Кадровик', svc: 'Механик', log: 'Логист' };
const agentDefaults = (dept) => () => Object.fromEntries(AGENT_SECTIONS.map((id) => [id, AGENT_SEES[dept].includes(id) || !agentLevels(id).includes('none') ? 'view' : 'none']));
export const agentRoleOf = (dept) => `ai_agent_${dept}`;
const AI_ROLES = {
  // ① бот для клиентов
  [AI_ROLE]: { bot: 'client', name: '🤖 ИИ-бот', sections: AI_SECTIONS, levels: () => ['view', 'none'],
    defaults: () => ({ calendar: 'view', fleet: 'view', price: 'view', requests: 'view' }) },
  // ② распознавание и обработка: «работает» / «нет» по задачам
  [AI_DOCS_ROLE]: { bot: 'docs', name: '📄 ИИ: распознавание', sections: AI_DOCS_TASKS.map((x) => x.id), levels: () => ['on', 'none'],
    defaults: () => Object.fromEntries(AI_DOCS_TASKS.map((x) => [x.id, 'on'])) },
  // ③ Помощник: потолок по всем разделам; по умолчанию — без ограничений (как у того, кто спрашивает)
  [AI_ASSISTANT_ROLE]: { bot: 'assistant', name: '🧑‍💼 ИИ: Помощник', sections: SECTION_IDS, levels: (id) => LEVELS[id], defaults: maxLevels },
  // ④ Счетовод: «работает» / «нет» по задачам
  [AI_LEDGER_ROLE]: { bot: 'ledger', name: '💰 ИИ: Счетовод', sections: AI_LEDGER_TASKS.map((x) => x.id), levels: () => ['on', 'none'],
    defaults: () => Object.fromEntries(AI_LEDGER_TASKS.map((x) => [x.id, 'on'])) },
  // ⑤ Инспектор: «работает» / «нет» по проверкам
  [AI_INSPECTOR_ROLE]: { bot: 'inspector', name: '🔍 ИИ: Инспектор', sections: AI_INSPECTOR_TASKS.map((x) => x.id), levels: () => ['on', 'none'],
    defaults: () => Object.fromEntries(AI_INSPECTOR_TASKS.map((x) => [x.id, 'on'])) },
  // ⑥ Диспетчер: «работает» / «нет» по частям отчёта
  [AI_DISPATCHER_ROLE]: { bot: 'dispatcher', name: '🚚 ИИ: Диспетчер', sections: AI_DISPATCHER_TASKS.map((x) => x.id), levels: () => ['on', 'none'],
    defaults: () => Object.fromEntries(AI_DISPATCHER_TASKS.map((x) => [x.id, 'on'])) },
  // ⑦ Аналитик: «работает» / «нет» по задачам
  [AI_ANALYST_ROLE]: { bot: 'analyst', name: '🔎 ИИ: Аналитик', sections: AI_ANALYST_TASKS.map((x) => x.id), levels: () => ['on', 'none'],
    defaults: () => Object.fromEntries(AI_ANALYST_TASKS.map((x) => [x.id, 'on'])) },
  // 🧠 ИИ-агенты отделов: потолок «смотрит» / «нет» по разделам
  ...Object.fromEntries(Object.keys(AGENT_NAMES).map((dept) => [agentRoleOf(dept), { bot: `head_${dept}`, name: `🧠 ИИ-агент: ${AGENT_NAMES[dept]}`,
    sections: AGENT_SECTIONS, levels: agentLevels, defaults: agentDefaults(dept), ceiling: true, agent: dept }]))
};
// Помощник ③ — тоже потолок
AI_ROLES[AI_ASSISTANT_ROLE].ceiling = true;
const TASK_ROLES = [AI_DOCS_ROLE, AI_LEDGER_ROLE, AI_INSPECTOR_ROLE, AI_DISPATCHER_ROLE, AI_ANALYST_ROLE];
export const AI_ROLE_IDS = Object.keys(AI_ROLES);
export const isAiRole = (id) => AI_ROLE_IDS.includes(String(id || ''));
const aiRoleOfBot = (bot) => AI_ROLE_IDS.find((id) => AI_ROLES[id].bot === bot) || null;

/** Уровни роли ИИ: только её разделы и допустимые уровни; «меняет» у бота ① и ② не бывает */
function cleanAiPerms(roleId, input) {
  const def = AI_ROLES[roleId];
  const base = def.defaults();
  const perms = {};
  for (const id of def.sections) {
    const levels = def.levels(id);
    let level = input?.[id];
    // Старые и чужие значения: «меняет» у бота ① — «смотрит», «смотрит» у задач ② — «работает»
    if ((roleId === AI_ROLE || def.agent) && level === 'edit') level = 'view';
    if (TASK_ROLES.includes(roleId) && (level === 'view' || level === 'edit')) level = 'on';
    perms[id] = levels.includes(level) ? level : base[id];
  }
  return perms;
}

for (const id of AI_ROLE_IDS) {
  if (q.role.get(id)) continue;
  const perms = AI_ROLES[id].defaults();
  // Счетовод выделен из бота ②: если у ② была выключена задача «деньги» — у Счетовода она тоже выключена
  if (id === AI_LEDGER_ROLE) {
    let docs = {};
    try { docs = JSON.parse(q.role.get(AI_DOCS_ROLE)?.perms || '{}') || {}; } catch { docs = {}; }
    if (docs.money === 'none') { perms.group = 'none'; perms.photos = 'none'; perms.accountant = 'none'; }
  }
  q.addRole.run(id, AI_ROLES[id].name, JSON.stringify(perms), 90 + AI_ROLE_IDS.indexOf(id), now(), now());
}

/** Уровни роли ИИ: { раздел: уровень } */
export function aiRolePerms(roleId = AI_ROLE) {
  if (!isAiRole(roleId)) return {};
  const row = q.role.get(roleId);
  return cleanAiPerms(roleId, row ? JSON.parse(row.perms || '{}') : AI_ROLES[roleId].defaults());
}

/** Может ли бот для клиентов смотреть раздел (только «смотрит»; «меняет» у бота не бывает) */
export const aiCan = (section) => AI_SECTIONS.includes(section) && aiRolePerms(AI_ROLE)[section] === 'view';

/** Права бота ① как у «сотрудника» — только «раздел.view» */
export const aiPermissions = () => AI_SECTIONS.filter(aiCan).map((id) => `${id}.view`);

/** Разрешена ли боту ② задача запроса (purpose); неизвестная задача — разрешена (её держит выключатель бота) */
export function aiDocsTaskAllowed(purpose) {
  const task = AI_DOCS_TASKS.find((x) => x.purposes.includes(purpose));
  return !task || aiRolePerms(AI_DOCS_ROLE)[task.id] === 'on';
}

/** То же для бота ④ Счетовода */
export function aiLedgerTaskAllowed(purpose) {
  const task = AI_LEDGER_TASKS.find((x) => x.purposes.includes(purpose));
  return !task || aiRolePerms(AI_LEDGER_ROLE)[task.id] === 'on';
}

/** То же для бота ⑤ Инспектора */
export function aiInspectorTaskAllowed(purpose) {
  const task = AI_INSPECTOR_TASKS.find((x) => x.purposes.includes(purpose));
  return !task || aiRolePerms(AI_INSPECTOR_ROLE)[task.id] === 'on';
}

/** То же для бота ⑥ Диспетчера */
export function aiDispatcherTaskAllowed(purpose) {
  const task = AI_DISPATCHER_TASKS.find((x) => x.purposes.includes(purpose));
  return !task || aiRolePerms(AI_DISPATCHER_ROLE)[task.id] === 'on';
}

/** То же для бота ⑦ Аналитика */
export function aiAnalystTaskAllowed(purpose) {
  const task = AI_ANALYST_TASKS.find((x) => x.purposes.includes(purpose));
  return !task || aiRolePerms(AI_ANALYST_ROLE)[task.id] === 'on';
}

/**
 * Права сотрудника, урезанные ролью бота (потолок): «раздел.view» остаётся, только если роль бота
 * «смотрит» или «меняет» этот раздел, «раздел.edit» — только если «меняет». Права, производные от
 * разделов (журнал: личное, табель, админ), — вслед за своими разделами.
 */
export function ceilPermissions(list, bot) {
  const roleId = aiRoleOfBot(bot);
  if (!roleId || !AI_ROLES[roleId].ceiling) return list;
  const cap = aiRolePerms(roleId);
  const kept = list.filter((p) => {
    const m = /^([a-z_]+)\.(view|edit)$/.exec(p);
    if (!m || !SECTION_IDS.includes(m[1])) return true;
    return (RANK[cap[m[1]]] || 0) >= RANK[m[2]];
  });
  const derived = { 'journal.private': 'clients.view', 'journal.timesheet': 'timesheet.view', 'journal.admin': 'whatsapp.edit' };
  return kept.filter((p) => !derived[p] || kept.includes(derived[p]));
}

/** Для «Доступов» и «Настроек»: роль ① (по-старому) и все три */
export const aiRoleView = (roleId = AI_ROLE) => ({ id: roleId, bot: AI_ROLES[roleId].bot, name: AI_ROLES[roleId].name, agent: AI_ROLES[roleId].agent || null,
  sections: AI_ROLES[roleId].sections, levels: Object.fromEntries(AI_ROLES[roleId].sections.map((id) => [id, AI_ROLES[roleId].levels(id)])),
  perms: aiRolePerms(roleId) });
export const aiRolesView = () => AI_ROLE_IDS.map((id) => aiRoleView(id));

/** Уровни роли по всем разделам (неизвестное и недопустимое — «нет доступа»,
 *  а где «нет доступа» не бывает — самый низкий уровень) */
function cleanPerms(input) {
  const perms = {};
  for (const id of SECTION_IDS) {
    const level = input?.[id];
    const levels = LEVELS[id];
    perms[id] = levels.includes(level) ? level : levels.includes('none') ? 'none' : levels[levels.length - 1];
  }
  return perms;
}

// У «Гостя» права всегда одни и те же, что бы ни лежало в базе
const parseRole = (row) => row && (row.id === GUEST_ROLE
  ? { id: row.id, name: row.name, perms: guestPerms(), fixed: true }
  : { id: row.id, name: row.name, perms: cleanPerms(JSON.parse(row.perms || '{}')) });

export const getRole = (id) => (isAiRole(id) ? null : parseRole(q.role.get(String(id || ''))));

/** Права из уровней: «раздел.view», «раздел.edit» и прежние названия, которые уже есть в коде */
export function permissionsFromLevels(perms) {
  const list = [];
  for (const id of SECTION_IDS) {
    const level = perms[id];
    if (level === 'view' || level === 'edit') list.push(`${id}.view`);
    if (level === 'edit') list.push(`${id}.edit`);
    if (level === 'on') list.push(`${id}.on`);
  }
  const has = (p) => list.includes(p);
  if (has('clients.view')) list.push('journal.private');
  if (has('timesheet.view')) list.push('journal.timesheet');
  if (has('whatsapp.edit')) list.push('journal.admin');
  return list;
}

/** Все права — у админа: все разделы, настройки сервера и вкладка «Доступы» */
export function adminPermissions() {
  const all = Object.fromEntries(SECTIONS.map((s) => [s.id, s.levels[0]]));
  return [...permissionsFromLevels(all), 'settings', 'access.admin'];
}

/* ----------------------------------------------------------- Сотрудники */

// Гость — не сотрудник: в списки сотрудников он не попадает
const notGuest = (row) => row.role_id !== GUEST_ROLE;

const digitsOnly = (value) => String(value || '').replace(/\D/g, '');

/**
 * «Ещё один вход» (решение владельца 25.12): один кабинет на двоих. Учётная запись одна — права, источник, доля
 * инвестора, заявки и «своё» общие, а у второго человека свои имя, почта (код входа) и WhatsApp.
 * Списки сотрудников собирают на каждый запрос, поэтому входы держим в памяти до первой правки.
 */
let loginMemo = null;
function loginsByStaff() {
  if (loginMemo) return loginMemo;
  loginMemo = new Map();
  for (const r of q.logins.all()) {
    const x = { id: r.id, name: r.name, email: r.email, whatsapp: r.whatsapp || '', active: Boolean(r.active) };
    loginMemo.set(r.staff_id, [...(loginMemo.get(r.staff_id) || []), x]);
  }
  return loginMemo;
}
// Номер могли записать с пробелами («+66 81 …») — это один номер, а не три; длиннее 15 цифр — несколько номеров через пробел
const phoneList = (value) => String(value || '').split(/[,;/]+/).flatMap((x) => (digitsOnly(x).length > 15 ? x.split(/\s+/) : [x])).map(digitsOnly).filter((x) => x.length >= 8);

// Без почты сотрудник есть в списке, но войти в портал не может («не подключён»)
const publicStaff = (row) => ({
  // Ещё входы в тот же кабинет; phones — все номера WhatsApp, по которым узнаём этого человека (и второго тоже)
  logins: loginsByStaff().get(row.id) || [],
  phones: [...new Set([row.whatsapp, ...(loginsByStaff().get(row.id) || []).filter((x) => x.active).map((x) => x.whatsapp)].flatMap(phoneList))],
  id: row.id, name: row.name, email: row.email || '', telegramId: row.telegram_id || '', whatsapp: row.whatsapp || '',
  roleId: row.role_id, active: Boolean(row.active), connected: Boolean(row.email), rate: row.rate || 0, dayRate: row.day_rate || 0,
  sourceId: row.source_id || null,
  // Инвестор: доля, % от аренды машины (null — не инвестор)
  investorPercent: row.investor_percent ?? null, investorSince: row.investor_since || null, investorDebtFrom: row.investor_debt_from || null, investorCheckedOn: row.investor_checked_on || null, investorOpening: row.investor_opening || 0, investorInBalance: Boolean(row.investor_in_balance),
  investorNegative: row.investor_negative === 'zero' ? 'zero' : 'carry',
  // Когда завели: инвестор, заведённый до начала расчётов, — до этого дня его машины были нашими (investor.js)
  createdAt: row.created_at || null,
  // «Игра» открыта (админу — всегда, галочка у него не действует)
  game: row.game !== 0,
  // Внешность персонажа в «Игре» (avatars.js); null — подбирает игра
  avatar: parseAvatar(row.avatar),
  // «Персонал»: работает / приостановлен / уволен (выключенный без пометки — приостановлен)
  workStatus: row.active ? 'active' : row.work_status === 'fired' ? 'fired' : 'paused'
});

function parseAvatar(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

/** Сохранить внешность персонажа (уже проверенную в avatars.js); null — снова «как подберёт игра» */
export function setStaffAvatar(id, avatar, by) {
  const row = q.staffById.get(Number(id) || 0);
  if (!row) return false;
  q.setAvatar.run(avatar ? JSON.stringify(avatar) : null, row.id);
  logChange(by, 'staff.avatar', { staff: row.name });
  return true;
}

/** Сотрудник по id (кабинет инвестора, уведомления) или null */
export const staffById = (id) => { const r = q.staffById.get(Number(id) || 0); return r ? publicStaff(r) : null; };

/** Инвесторы (для выбора в карточке техники и начислений): активные, с долей */
export const investors = () => q.staff.all().filter((r) => r.active && r.investor_percent !== null && r.investor_percent !== undefined).map(publicStaff);

/** Кабинеты источника: активные агенты, привязанные к нему (для уведомлений) */
export const agentsOfSource = (sourceId) => q.bySource.all(Number(sourceId) || 0).filter(notGuest).map(publicStaff);

/** Ставки в час для зарплаты по табелю: [{ name, whatsapp, rate }] */
export const staffRates = () => q.staff.all().filter((r) => r.active && notGuest(r) && r.rate > 0)
  .map((r) => ({ name: r.name, whatsapp: r.whatsapp || '', rate: r.rate }));

/** Почты сотрудников с ролью roleId (и уволенных — их записи в портале остаются), в нижнем регистре */
export const staffEmailsWithRole = (roleId) => new Set(q.staff.all().filter((r) => r.role_id === roleId && r.email).map((r) => String(r.email).trim().toLowerCase()));

/**
 * Почта сотрудника, который ведёт заявку (или null): взял в портале — «portal:почта»,
 * в группе Telegram — его Telegram ID, в группе WhatsApp — «wa:номер»; иначе — по имени
 */
export function takerEmail(takenById, takenByName) {
  const id = String(takenById || '');
  if (id.startsWith('portal:')) return id.slice(7) || null;
  const rows = q.staff.all().filter((r) => r.active && r.email);
  const tail = (s) => String(s || '').replace(/\D/g, '').slice(-9);
  const row = (id.startsWith('wa:') && tail(id) && rows.find((r) => publicStaff(r).phones.some((x) => tail(x) === tail(id))))
    || (id && !id.startsWith('wa:') && rows.find((r) => String(r.telegram_id || '') === id))
    || (takenByName && rows.find((r) => r.name === takenByName))
    || null;
  return row ? row.email : null;
}

/** Активный сотрудник по почте (из базы) или null */
export function staffByEmail(email) {
  const key = String(email || '').trim().toLowerCase();
  if (!key) return null;
  const row = q.staffByEmail.get(key);
  return row && row.active ? publicStaff(row) : null;
}

/**
 * Второй вход по почте: { staff, login } или null. Выключен он сам или вся запись, у записи нет своей почты
 * (по ней общие данные кабинета) — не входит. Админу второй вход не даётся
 */
export function staffByLogin(email) {
  const key = String(email || '').trim().toLowerCase();
  const login = key ? q.loginByEmail.get(key) : null;
  const row = login?.active ? q.staffById.get(login.staff_id) : null;
  if (!row?.active || !row.email || row.role_id === ADMIN_ROLE) return null;
  return { staff: publicStaff(row), login: { id: login.id, name: login.name, email: login.email, whatsapp: login.whatsapp || '' } };
}

/** Имя того, чей это номер: у второго входа — своё */
export const nameByPhone = (s, phone) => {
  const tail = digitsOnly(phone).slice(-9);
  const second = tail.length >= 6 ? (s.logins || []).find((x) => x.active && digitsOnly(x.whatsapp).slice(-9) === tail) : null;
  return second?.name || s.name;
};

// Роль из таблицы при переезде: код, русское название или прежнее Editor
const ROLE_ALIASES = {
  editor: 'manager', admin: 'admin', 'админ': 'admin', 'инвестор': 'investor', 'менеджер': 'manager', 'владелец': 'owner', 'агент': 'agent', 'партнёр': 'agent', 'партнер': 'agent', 'финансист': 'finance', 'курьер': 'courier',
  'сервис': 'service', 'работник сервиса': 'service', 'гость': 'guest'
};

function roleFromText(value) {
  const text = String(value || '').trim().toLowerCase();
  const id = ROLE_ALIASES[text] || text;
  if (id === ADMIN_ROLE || getRole(id)) return id;
  return q.roles.all().find((r) => !isAiRole(r.id) && r.name.toLowerCase() === text)?.id || null;
}

/** Все сотрудники из базы, и выключенные тоже (вкладка «Персонал»); гостей нет */
export const allStaff = () => q.staff.all().filter(notGuest).map(publicStaff);

/**
 * «Персонал»: статус сотрудника — 'active' (работает, входит в портал), 'paused' (приостановлен)
 * или 'fired' (уволен). Приостановленный и уволенный в портал не входят сразу (как «Активен» в
 * «Доступах»). Себе статус не меняют; последнего админа не выключить.
 */
export function setStaffWorkStatus(id, status, by, { selfEmail = '' } = {}) {
  if (!['active', 'paused', 'fired'].includes(status)) throw new AccessError('bad_status');
  const row = q.staffById.get(Number(id) || 0);
  if (!row) throw new AccessError('unknown_staff');
  if (selfEmail && row.email && row.email === String(selfEmail).trim().toLowerCase()) throw new AccessError('self_status');
  const active = status === 'active' ? 1 : 0;
  if (!active && row.active && row.role_id === ADMIN_ROLE && row.email && portalAdmins() <= 1 && !hasMainAdmins()) throw new AccessError('last_admin');
  const before = row.active ? 'active' : row.work_status === 'fired' ? 'fired' : 'paused';
  if (before === status) return publicStaff(row);
  q.setWork.run(active, active ? null : status, now(), row.id);
  logChange(by, 'staff.status', { staff: row.name, status: `${before} → ${status}` });
  return publicStaff(q.staffById.get(row.id));
}

/** Все активные сотрудники из базы (для имён в журнале по номеру WhatsApp); гостей нет */
export const activeStaff = () => q.staff.all().filter((r) => r.active && notGuest(r)).map(publicStaff);
/** Все, кому открыт вход, — и гости тоже («смотреть как» у разработчика) */
export const activePeople = () => q.staff.all().filter((r) => r.active).map(publicStaff);

/**
 * Один раз при переезде: сотрудники из таблицы (кроме админов) — в базу.
 * Роль — по колонке «Роль» (Editor → «Менеджер», «Курьер», «Сервис»…); непонятная — без роли и без прав,
 * роль назначает админ в «Доступах».
 * Почта необязательна: без неё сотрудник в списке, но «не подключён».
 */
export function importLegacyStaff(rows) {
  if (db.getSetting('access_staff_imported') === '1') return 0;
  let n = 0;
  const known = q.staff.all();
  for (const row of rows) {
    const email = String(row.email || '').trim().toLowerCase() || null;
    const whatsapp = digitsOnly(row.whatsapp) || null;
    const name = String(row.name || '').trim() || email || (whatsapp ? `+${whatsapp}` : '');
    if (!name) continue;
    // Один человек — одна строка: по почте, иначе по номеру WhatsApp, иначе по имени
    if (known.some((k) => (email && k.email === email) || (!email && whatsapp && k.whatsapp === whatsapp) || (!email && !whatsapp && k.name === name))) continue;
    q.addStaff.run(name, email, digitsOnly(row.telegramId) || null, whatsapp, roleFromText(row.role) || DEFAULT_ROLE, 1, now(), now());
    known.push({ email, whatsapp, name });
    n++;
  }
  db.setSetting('access_staff_imported', '1');
  if (n) q.log.run(now(), 'system', 'staff.import', JSON.stringify({ count: n }));
  return n;
}

/**
 * Один раз при уходе от Google-таблицы: админы из листа Users → портал (роль «Админ»).
 * rows: [{ name, emails: [...], telegramId, whatsapp }]. Почта уже есть у сотрудника — он становится админом.
 */
export function importLegacyAdmins(rows) {
  if (db.getSetting('access_admins_imported') === '1') return 0;
  let n = 0;
  for (const row of rows) {
    for (const email of row.emails) {
      const old = q.staffByEmail.get(email);
      const name = String(row.name || '').trim() || email;
      if (old) {
        q.updateStaff.run(old.name || name, email, old.telegram_id || digitsOnly(row.telegramId) || null, old.whatsapp || digitsOnly(row.whatsapp) || null,
          ADMIN_ROLE, 1, now(), old.id);
      } else {
        q.addStaff.run(name, email, digitsOnly(row.telegramId) || null, digitsOnly(row.whatsapp) || null, ADMIN_ROLE, 1, now(), now());
      }
      n++;
    }
  }
  db.setSetting('access_admins_imported', '1');
  q.log.run(now(), 'system', 'admins.import', JSON.stringify({ count: n }));
  console.log(`Access: ${n} admin(s) moved from the Users sheet to the portal`);
  return n;
}

/** Сколько активных админов в портале (кроме главных из настроек сервера) */
const portalAdmins = () => q.staff.all().filter((r) => r.active && r.role_id === ADMIN_ROLE && r.email).length;

/* ---------------------------------------------------------- Изменения */

export class AccessError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function logChange(by, action, details) {
  q.log.run(now(), by, action, JSON.stringify(details));
}

/** Создать или изменить роль: { id?, name, perms } */
export function saveRole(input, by) {
  // Роль ИИ-бота: название не меняется, только её разделы и допустимые уровни
  if (isAiRole(input.id)) {
    const def = AI_ROLES[input.id];
    const old = aiRolePerms(input.id);
    const perms = cleanAiPerms(input.id, { ...old, ...(input.perms || {}) });
    q.updateRole.run(def.name, JSON.stringify(perms), now(), input.id);
    const changed = def.sections.filter((id) => old[id] !== perms[id]).map((id) => `${id}: ${old[id]} → ${perms[id]}`);
    logChange(by, 'role.update', { role: def.name, changed });
    return aiRoleView(input.id);
  }
  const name = String(input.name || '').trim().slice(0, 40);
  if (!name) throw new AccessError('name_required');
  // «Гость»: только посмотреть — права роли не меняются никем
  if (input.id === GUEST_ROLE) throw new AccessError('role_fixed');
  const perms = cleanPerms(input.perms);
  if (input.id) {
    const old = getRole(input.id);
    if (!old) throw new AccessError('unknown_role');
    q.updateRole.run(name, JSON.stringify(perms), now(), old.id);
    const changed = SECTION_IDS.filter((s) => old.perms[s] !== perms[s]).map((s) => `${s}: ${old.perms[s]} → ${perms[s]}`);
    logChange(by, 'role.update', { role: name, ...(old.name !== name ? { renamed: old.name } : {}), changed });
    return getRole(old.id);
  }
  // Две роли в одну миллисекунду не должны получить один номер
  let id = `r${Date.now().toString(36)}`;
  for (let i = 1; getRole(id); i++) id = `r${Date.now().toString(36)}${i}`;
  q.addRole.run(id, name, JSON.stringify(perms), 100, now(), now());
  logChange(by, 'role.create', { role: name });
  return getRole(id);
}

export function deleteRole(id, by) {
  if (isAiRole(id) || id === GUEST_ROLE) throw new AccessError('role_fixed');
  const role = getRole(id);
  if (!role) throw new AccessError('unknown_role');
  if (q.roleUse.get(role.id).n) throw new AccessError('role_in_use');
  q.deleteRole.run(role.id);
  logChange(by, 'role.delete', { role: role.name });
}

/** Создать или изменить сотрудника: { id?, name, email, telegramId, whatsapp, roleId, active } */
export function saveStaff(input, by, { isAdminEmail }) {
  const name = String(input.name || '').trim().slice(0, 60);
  // Почта необязательна: без неё сотрудник «не подключён» (в портал не войдёт)
  const email = String(input.email || '').trim().toLowerCase() || null;
  if (!name) throw new AccessError('name_required');
  if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200)) throw new AccessError('invalid_email');
  // Главного админа (из настроек сервера) сотрудником не сделать — он всегда админ
  if (email && isAdminEmail(email)) throw new AccessError('is_admin');
  // «Админ» — не роль из списка, у него все права; назначает его только админ (вкладка «Доступы»)
  const role = input.roleId === ADMIN_ROLE ? { id: ADMIN_ROLE, name: 'Админ' } : isAiRole(input.roleId) ? null : getRole(input.roleId);
  if (!role) throw new AccessError('unknown_role');
  const other = email ? q.staffByEmail.get(email) : null;
  if (other && other.id !== Number(input.id)) throw new AccessError('email_taken');
  if (email && q.loginByEmail.get(email)) throw new AccessError('email_taken');
  const telegramId = digitsOnly(input.telegramId).slice(0, 20) || null;
  const whatsapp = digitsOnly(input.whatsapp).slice(0, 20) || null;
  const active = input.active === false ? 0 : 1;
  // Ставка не передана (вставка списком) — прежняя остаётся
  const rate = input.rate === undefined ? undefined : Math.max(0, Math.min(100000, Math.round(Number(input.rate) || 0)));
  // Ставка за день — для «Показателей» в «Персонале» (дни × ставка); не передана — прежняя
  const dayRate = input.dayRate === undefined ? undefined : Math.max(0, Math.min(1000000, Math.round(Number(input.dayRate) || 0)));
  // Кабинет агента — источник из «Маркетинга» (не передан — прежний остаётся)
  const sourceId = input.sourceId === undefined ? undefined : (Number(input.sourceId) > 0 ? Math.round(Number(input.sourceId)) : null);
  // Кабинет инвестора — доля, % от аренды машин (пусто — не инвестор; не передан — прежняя)
  const rawPct = input.investorPercent === undefined ? undefined : String(input.investorPercent ?? '').replace(',', '.').trim();
  const investorPercent = rawPct === undefined ? undefined : rawPct === '' ? null : Number(rawPct);
  if (investorPercent !== undefined && investorPercent !== null && !(investorPercent >= 0 && investorPercent <= 100)) throw new AccessError('bad_percent');
  // Минус по машине за месяц: учитывать в выплатах или обнулять (не передано — прежнее)
  const investorNegative = ['carry', 'zero'].includes(input.investorNegative) ? input.investorNegative : undefined;
  // «Игра» для сотрудника: включена или нет (не передано — прежнее)
  const game = input.game === undefined ? undefined : (input.game === false || input.game === 0 || input.game === '0' ? 0 : 1);
  const month = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 7);
  if (input.id) {
    const old = q.staffById.get(Number(input.id));
    if (!old) throw new AccessError('unknown_staff');
    // Нельзя снять последнего админа (иначе в «Доступы» никто не войдёт)
    const losesAdmin = old.role_id === ADMIN_ROLE && old.active && old.email && (role.id !== ADMIN_ROLE || !active || !email);
    if (losesAdmin && portalAdmins() <= 1 && !hasMainAdmins()) throw new AccessError('last_admin');
    q.updateStaff.run(name, email, telegramId, whatsapp, role.id, active, now(), old.id);
    // Снова включили в «Доступах» — пометка «уволен» из «Персонала» снимается
    if (active && old.work_status) q.setWork.run(1, null, now(), old.id);
    if (rate !== undefined) q.setRate.run(rate || null, old.id);
    if (dayRate !== undefined) q.setDayRate.run(dayRate || null, old.id);
    if (sourceId !== undefined) q.setSource.run(sourceId, old.id);
    if (investorPercent !== undefined) q.setInvestor.run(investorPercent, investorPercent === null ? null : month, old.id);
    if (investorNegative !== undefined) q.setNegative.run(investorNegative, old.id);
    if (game !== undefined) q.setGame.run(game, old.id);
    const changes = {};
    if (game !== undefined && (old.game ?? 1) !== game) changes.game = game ? 'on' : 'off';
    if (sourceId !== undefined && (old.source_id || null) !== sourceId) changes.source = `${old.source_id || '—'} → ${sourceId || '—'}`;
    if (investorPercent !== undefined && (old.investor_percent ?? null) !== investorPercent) changes.investor = `${old.investor_percent ?? '—'} → ${investorPercent ?? '—'}%`;
    if (investorNegative !== undefined && (old.investor_negative || 'carry') !== investorNegative) changes.negative = `${old.investor_negative || 'carry'} → ${investorNegative}`;
    if (rate !== undefined && (old.rate || 0) !== rate) changes.rate = `${old.rate || 0} → ${rate}`;
    if (dayRate !== undefined && (old.day_rate || 0) !== dayRate) changes.dayRate = `${old.day_rate || 0} → ${dayRate}`;
    if (old.name !== name) changes.name = `${old.name} → ${name}`;
    if ((old.email || null) !== email) changes.email = `${old.email || '—'} → ${email || '—'}`;
    if (old.role_id !== role.id) changes.role = `${old.role_id === ADMIN_ROLE ? 'Админ' : getRole(old.role_id)?.name || old.role_id} → ${role.name}`;
    if (Boolean(old.active) !== Boolean(active)) changes.active = active ? 'on' : 'off';
    if ((old.telegram_id || null) !== telegramId) changes.telegram = true;
    if ((old.whatsapp || null) !== whatsapp) changes.whatsapp = true;
    logChange(by, 'staff.update', { staff: name, ...changes });
    return publicStaff(q.staffById.get(old.id));
  }
  const info = q.addStaff.run(name, email, telegramId, whatsapp, role.id, active, now(), now());
  if (rate) q.setRate.run(rate, Number(info.lastInsertRowid));
  if (dayRate) q.setDayRate.run(dayRate, Number(info.lastInsertRowid));
  if (sourceId) q.setSource.run(sourceId, Number(info.lastInsertRowid));
  if (investorPercent !== undefined && investorPercent !== null) q.setInvestor.run(investorPercent, month, Number(info.lastInsertRowid));
  if (investorNegative !== undefined) q.setNegative.run(investorNegative, Number(info.lastInsertRowid));
  if (game === 0) q.setGame.run(0, Number(info.lastInsertRowid));
  logChange(by, 'staff.create', { staff: name, role: role.name });
  return publicStaff(q.staffById.get(Number(info.lastInsertRowid)));
}

/** «Ещё один вход» в кабинет человека: { id?, staffId, name, email, whatsapp, active } */
export function saveLogin(input, by, { isAdminEmail }) {
  const old = input.id ? q.loginById.get(Number(input.id)) : null;
  if (input.id && !old) throw new AccessError('unknown_login');
  const person = q.staffById.get(old ? old.staff_id : Number(input.staffId) || 0);
  if (!person) throw new AccessError('unknown_staff');
  // Общие данные кабинета — по почте самой записи; админу второй вход не даём
  if (!person.email) throw new AccessError('login_no_email');
  if (person.role_id === ADMIN_ROLE) throw new AccessError('login_admin');
  const name = String(input.name || '').trim().slice(0, 60);
  const email = String(input.email || '').trim().toLowerCase();
  if (!name) throw new AccessError('name_required');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new AccessError('invalid_email');
  if (isAdminEmail(email)) throw new AccessError('is_admin');
  const same = q.loginByEmail.get(email);
  if (q.staffByEmail.get(email) || (same && same.id !== old?.id)) throw new AccessError('email_taken');
  const whatsapp = digitsOnly(input.whatsapp).slice(0, 20) || null;
  const active = input.active === false ? 0 : 1;
  let id = old?.id;
  if (old) q.updateLogin.run(name, email, whatsapp, active, now(), old.id);
  else id = Number(q.addLogin.run(person.id, name, email, whatsapp, active, now(), now()).lastInsertRowid);
  loginMemo = null;
  logChange(by, old ? 'login.update' : 'login.create', { staff: person.name, name: old && old.name !== name ? `${old.name} → ${name}` : name,
    email: old && old.email !== email ? `${old.email} → ${email}` : email, ...(old && Boolean(old.active) !== Boolean(active) ? { active: active ? 'on' : 'off' } : {}) });
  return publicStaff(q.staffById.get(person.id)).logins.find((x) => x.id === id);
}

export function deleteLogin(id, by) {
  const row = q.loginById.get(Number(id) || 0);
  if (!row) throw new AccessError('unknown_login');
  q.deleteLogin.run(row.id);
  loginMemo = null;
  logChange(by, 'login.delete', { staff: q.staffById.get(row.staff_id)?.name || '', name: row.name, email: row.email });
}

/**
 * Добавить или обновить сотрудников списком (вставка на вкладке «Доступы»).
 * Строка: «Имя; Роль; Почта; WhatsApp» (можно через табуляцию). Пустые поля не
 * трогают уже записанное. Тот же человек — по почте, иначе по WhatsApp, иначе по имени.
 */
export function importStaffList(text, by, { isAdminEmail }) {
  const result = { added: 0, updated: 0, errors: [] };
  const lines = String(text || '').split(/\r?\n/).slice(0, 300);
  lines.forEach((line, i) => {
    if (!line.trim() || line.trim().startsWith('#')) return;
    const [name = '', roleText = '', emailRaw = '', phone = ''] = line.split(/\t|;/).map((x) => x.trim());
    const email = emailRaw.toLowerCase() || null;
    const whatsapp = digitsOnly(phone) || null;
    const role = roleText ? roleFromText(roleText) : null;
    if (roleText && !role) {
      result.errors.push({ line: i + 1, error: 'unknown_role', text: roleText });
      return;
    }
    const all = q.staff.all();
    const same = (email && all.find((r) => r.email === email))
      || (whatsapp && all.find((r) => r.whatsapp === whatsapp))
      || (name && all.find((r) => r.name.toLowerCase() === name.toLowerCase()));
    try {
      if (same) {
        const old = publicStaff(same);
        saveStaff({
          ...old, name: name || old.name, email: email || old.email, whatsapp: whatsapp || old.whatsapp, roleId: role || old.roleId
        }, by, { isAdminEmail });
        result.updated++;
      } else {
        saveStaff({ name, email, whatsapp, roleId: role || DEFAULT_ROLE, active: true }, by, { isAdminEmail });
        result.added++;
      }
    } catch (err) {
      result.errors.push({ line: i + 1, error: err.code || 'failed', text: line.slice(0, 80) });
    }
  });
  return result;
}

export function deleteStaff(id, by) {
  const row = q.staffById.get(Number(id));
  if (!row) throw new AccessError('unknown_staff');
  if (row.role_id === ADMIN_ROLE && row.active && row.email && portalAdmins() <= 1 && !hasMainAdmins()) throw new AccessError('last_admin');
  q.deleteStaff.run(row.id);
  q.deleteLoginsOf.run(row.id);
  loginMemo = null;
  logChange(by, 'staff.delete', { staff: row.name });
}

/** Имя, под которым номер пишет в рабочей группе (из журнала наблюдателя) */
function whatsappName(phone) {
  if (!phone) return null;
  try {
    return db.raw.prepare("SELECT author_name FROM wa_messages WHERE author = ? AND author_name IS NOT NULL AND author_name != '' ORDER BY ts DESC LIMIT 1")
      .get(phone)?.author_name || null;
  } catch {
    return null;
  }
}

/** Всё для вкладки «Доступы» */
export function accessOverview(admins, sources = []) {
  const roleRows = q.roles.all().filter((r) => !isAiRole(r.id));
  const order = new Map(roleRows.map((r, i) => [r.id, i]));
  // Порядок: по ролям (владелец, финансист, менеджер, …), внутри — по имени
  const staff = q.staff.all().map(publicStaff).map((s) => ({ ...s, waName: whatsappName(s.whatsapp) }))
    .sort((a, b) => (a.roleId === ADMIN_ROLE ? -1 : order.get(a.roleId) ?? 99) - (b.roleId === ADMIN_ROLE ? -1 : order.get(b.roleId) ?? 99) || a.name.localeCompare(b.name));
  const roles = roleRows.map(parseRole).map((r) => ({ ...r, staffCount: staff.filter((s) => s.roleId === r.id).length }));
  const log = q.lastLog.all(40).map((r) => ({ at: r.at, by: r.by, action: r.action, details: JSON.parse(r.details || '{}') }));
  return { sections: SECTIONS, roles, staff, admins, log, sources, aiRole: aiRoleView(), aiRoles: aiRolesView() };
}
