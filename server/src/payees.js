/**
 * Деньги в операциях портала — общее для «＋ Операция» (operations.js) и вкладки «Операции» (opsRegistry.js):
 * какие статьи — выплата сотруднику, какие операции только про деньги, кому можно выплатить.
 */
import { activeStaff, staffById } from './access.js';
import { staffDisplayName } from './staffNames.js';
import { lidPhones } from './journal/journal.js';
import { can, isExternal } from './roles.js';

// Зарплата и переработка — выплата сотруднику: кому — обязательно, к технике не привязываем
export const STAFF_PAY = new Set(['salary', 'overtime']);

// Операции только про деньги: отчёт о них — в группу бухгалтера (если выбрана), не в рабочую
export const MONEY_KINDS = new Set(['expense', 'income', 'deposit_refund', 'payout']);

/** Кому можно выплатить зарплату: сотрудники из «Доступов» (и без входа в портал). Имя — как его знают
 *  в группе: у кого в «Доступах» только номер — имя из WhatsApp, иначе бухгалтер видит одни телефоны */
export function payees() {
  const lids = lidPhones();
  return activeStaff().filter((s) => s.name || s.whatsapp).map((s) => ({ id: s.id, name: staffDisplayName(s, lids) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Сотрудник-получатель по id или null (уволен, не найден); name — как в списке выбора */
export function payeeOf(id) {
  const s = Number(id) ? staffById(id) : null;
  return s?.active && (s.name || s.whatsapp) ? { ...s, name: staffDisplayName(s) } : null;
}

/* --------------------------------------------- Кто вёз (курьер поездки) */

// Курьеры — роль отдела «Логистика» (Диспетчер ⑥ считает их поездки) и агенты вне офиса, которые
// сами выдают или принимают технику: они тоже возят её клиентам
const asStaff = (s) => ({ role: s.roleId });
const agentDriver = (s) => isExternal(asStaff(s)) && (can(asStaff(s), 'op_issue.edit') || can(asStaff(s), 'op_return.edit'));
const isCourier = (s) => Boolean(s) && (s.roleId === 'courier' || agentDriver(s)) && s.active !== false && s.workStatus !== 'fired';

/** Кого выбрать в «Кто вёз»: курьеры и агенты-водители (без уволенных); имя — как в группе */
export function courierPicks() {
  const lids = lidPhones();
  return activeStaff().filter(isCourier).filter((s) => s.name || s.whatsapp).map((s) => ({ id: s.id, name: staffDisplayName(s, lids) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Курьер по id или null; name — как в списке выбора */
export function courierOf(id) {
  const s = Number(id) ? staffById(id) : null;
  return isCourier(s) && (s.name || s.whatsapp) ? { ...s, name: staffDisplayName(s) } : null;
}

/** Строка отчёта в группу: «Courier: имя» — Диспетчер засчитает поездку этому курьеру */
export const courierLine = (id) => { const c = courierOf(id); return c ? `Courier: ${c.name}` : ''; };

