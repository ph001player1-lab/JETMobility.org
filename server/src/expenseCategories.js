/**
 * Статьи расходов и способы оплаты — отдельно, без импортов: список нужен при загрузке модулей ИИ
 * (схемы ответов), а «Финансы», «Инвесторы» и «Операции» ссылаются друг на друга.
 */
export const EXPENSE_CATEGORIES = ['fuel', 'repair', 'wash', 'delivery', 'office', 'insurance', 'tax', 'ads', 'it', 'salary', 'overtime', 'owners', 'refunds', 'agents', 'loan', 'vehicles', 'personal', 'other'];
export const PAY_METHODS = ['cash', 'transfer', 'card'];
