/**
 * Деньги в операциях портала — общее для «＋ Операция» (operations.js) и вкладки «Операции» (opsRegistry.js):
 * какие статьи — выплата сотруднику, какие операции только про деньги, кому можно выплатить.
 */
import { activeStaff, staffById } from './access.js';

// Зарплата и переработка — выплата сотруднику: кому — обязательно, к технике не привязываем
export const STAFF_PAY = new Set(['salary', 'overtime']);

// Операции только про деньги: отчёт о них — в группу бухгалтера (если выбрана), не в рабочую
export const MONEY_KINDS = new Set(['expense', 'income', 'deposit_refund', 'payout']);

/** Кому можно выплатить зарплату: сотрудники из «Доступов» (и без входа в портал) */
export const payees = () => activeStaff().filter((s) => s.name).map((s) => ({ id: s.id, name: s.name }));

/** Сотрудник-получатель по id или null (уволен, не найден) */
export function payeeOf(id) {
  const s = Number(id) ? staffById(id) : null;
  return s?.active && s.name ? s : null;
}
