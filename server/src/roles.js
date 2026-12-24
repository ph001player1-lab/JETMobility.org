/**
 * ============================================================================
 * Права сотрудника на сайте сотрудников
 * ============================================================================
 * Админ — из Google-таблицы (лист Users, роль Admin): у него все права и
 * вкладка «Доступы». Остальным роль назначает админ в портале (access.js):
 * у роли по каждому разделу уровень «меняет / смотрит / нет», из него —
 * список прав вида «journal.view», «site.edit». Роль читается при каждом
 * запросе, поэтому изменения действуют сразу.
 * ============================================================================
 */

import { ADMIN_ROLE, DEFAULT_ROLE, GUEST_ROLE, adminPermissions, ceilPermissions, getRole, permissionsFromLevels } from './access.js';

/** Код роли сотрудника: 'admin' или код роли из портала */
export function roleOf(staff) {
  const role = String(staff?.role || '').trim().toLowerCase();
  if (role === ADMIN_ROLE) return ADMIN_ROLE;
  return getRole(staff?.role) ? staff.role : DEFAULT_ROLE;
}

/** Название роли для портала («Админ» — переводит портал) */
export function roleNameOf(staff) {
  const role = roleOf(staff);
  return role === ADMIN_ROLE ? null : getRole(role)?.name || null;
}

/**
 * Список прав сотрудника. Если сотрудника «представляет» ИИ-бот (staff.aiCeiling — например,
 * Помощник отвечает на вопрос), права ещё урезаются ролью этого бота во вкладке «Доступы»
 */
export function permissionsOf(staff) {
  const list = ownPermissions(staff);
  return staff?.aiCeiling ? ceilPermissions(list, staff.aiCeiling) : list;
}

function ownPermissions(staff) {
  const role = roleOf(staff);
  // «Игра» целиком (режим наблюдателя, журнал), «Боты» и контакты сайта — владелец и админ;
  // саму «Игру» с рабочим местом своей роли видят все (game.js, gameDesk.js)
  if (role === ADMIN_ROLE) return [...adminPermissions(), 'game.view', 'site.contacts', 'bots.view'];
  const found = getRole(role);
  const list = found ? permissionsFromLevels(found.perms) : [];
  return role === 'owner' ? [...list, 'game.view', 'site.contacts', 'bots.view'] : list;
}

/** Есть ли у сотрудника право perm */
export const can = (staff, perm) => permissionsOf(staff).includes(perm);

/** Есть ли хотя бы одно из прав */
export const canAny = (staff, perms) => {
  const list = permissionsOf(staff);
  return perms.some((p) => list.includes(p));
};

/** «Гость»: только посмотреть, список того, что ему открыто, — guestView.js */
export const isGuest = (staff) => roleOf(staff) === GUEST_ROLE;

/** Операции аренды по отдельности (вкладка «Доступы»): бронь, выдача, возврат, продление и замена */
export const RENT_RIGHTS = ['op_booking.edit', 'op_issue.edit', 'op_return.edit', 'op_extend.edit'];

/**
 * Агент вне офиса («Доступы» → «🤝 Агент»): только свои клиенты и свои операции, бронь — только
 * свободной техники, календарь — без имён клиентов, скидка без одобрения — до порога агентов.
 * Админ агентом не бывает
 */
export const isExternal = (staff) => roleOf(staff) !== ADMIN_ROLE && can(staff, 'agent_mode.on');

/**
 * Проверка статуса (что верно — портал или WS) и правка дат и клиента сделки: владелец и админ
 * («Парк: меняет») и менеджеры (кто оформляет брони или продления); агентам — нет. Курьеру с одной
 * выдачей и возвратом («🏠 Мой маршрут») — тоже нет: он отдаёт и забирает технику, сделки правит менеджер
 */
const DEAL_FIX_RIGHTS = ['op_booking.edit', 'op_extend.edit'];
export const canFixDeals = (staff) => can(staff, 'fleet.edit') || (!isExternal(staff) && canAny(staff, DEAL_FIX_RIGHTS));
/** Удалить статус (аренда, бронь, ремонт — поставили по ошибке): только админ, не ИИ от его имени */
export const canDeleteDeals = (staff) => roleOf(staff) === ADMIN_ROLE && !staff?.aiCeiling;

/**
 * Механик (сервис: «меняет» или «＋ Операция: сервис»): решает проверки статуса, где одна из сторон —
 * «сервис» (isServiceCheck в dashboard.js), и отмечает «Продлено» у налога и страховки (отдел «Сервис»)
 */
export const canServiceFix = (staff) => canAny(staff, ['service.edit', 'op_service.edit']);
