/**
 * Статьи расходов и способы оплаты — отдельно, без импортов: список нужен при загрузке модулей ИИ
 * (схемы ответов), а «Финансы», «Инвесторы» и «Операции» ссылаются друг на друга.
 */
export const EXPENSE_CATEGORIES = ['fuel', 'repair', 'wash', 'delivery', 'office', 'insurance', 'tax', 'ads', 'it', 'salary', 'overtime', 'owners', 'refunds', 'agents', 'loan', 'vehicles', 'personal', 'other'];
export const PAY_METHODS = ['cash', 'transfer', 'card'];

/** Названия статей по-русски */
export const CATEGORY_RU = {
  fuel: 'Топливо', repair: 'Ремонт и мастерская', wash: 'Мойка', delivery: 'Доставка и такси', office: 'Офис', insurance: 'Страховки',
  tax: 'Налоги', ads: 'Реклама', it: 'IT и подписки', salary: 'Зарплата', overtime: 'Переработки сотрудников', owners: 'Выплаты владельцам машин', refunds: 'Возвраты за аренду', agents: 'Комиссия агентам', loan: 'Кредит',
  vehicles: 'Покупка машин и взносы', personal: 'Личные', other: 'Прочее'
};
