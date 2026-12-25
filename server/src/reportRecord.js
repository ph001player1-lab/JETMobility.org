/**
 * ============================================================================
 * 📄 Запись отчёта: главное, что портал взял из сообщения группы
 * ============================================================================
 * Вид, машины, даты, залог, аренда, доставка, пробег, топливо. По ней Аналитик сверяет запись с текстом
 * (analystObserver.js), словарь ищет пропущенное (journal/learned.js), библиотека отчётов — старые ошибки
 * (reportLibrary.js).
 * ============================================================================
 */
import { partsOf } from './journal/parse.js';
import { isBack } from './reportProof.js';

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };

// Суммы записи: из каких строк отчёта. При возврате и заборе те же деньги названы иначе: залог — «Returned» /
// «To return», доставка — «Pick up» (первый ключ — под ним записываем новую сумму)
export const MONEY = [['deposit', ['deposit', 'deposit_received']], ['rent', ['rent', 'rent_delivery']], ['delivery', ['delivery']]];
const MONEY_BACK = [['deposit', ['returned', 'return_deposit', 'to_return', 'deposit', 'deposit_received']], ['rent', ['rent', 'rent_delivery', 'extension']], ['delivery', ['pickup_fee', 'delivery']]];
const MONEY_PICKUP = [['deposit', ['to_return', 'return_deposit', 'returned', 'deposit', 'deposit_received']], ...MONEY_BACK.slice(1)];
export const moneyKeys = (kind) => (kind === 'return' ? MONEY_BACK : kind === 'pickup_task' ? MONEY_PICKUP : MONEY);

export const moneyRow = (f, keys, back) => (back ? keys.map((k) => (f.money || []).find((x) => x.key === k)).find(Boolean)
  : (f.money || []).find((x) => keys.includes(x.key)));
export const moneyOf = (f, keys, back = false) => {
  const a = moneyRow(f, keys, back)?.amounts?.[0];
  return a && Number(a.amount) > 0 ? { amount: Number(a.amount), currency: a.currency || 'THB' } : null;
};

/** Запись Наблюдателя: вид, машины, даты, суммы, пробег, топливо */
export function recordOf(row, money = moneyKeys(row.kind)) {
  const data = parse(row.data, {});
  const plates = data.plates || [];
  const f = data.fields || {};
  const rec = {
    kind: row.kind, status: row.status,
    main: plates.filter((p) => p.role === 'main').map((p) => p.plate),
    from: plates.find((p) => p.role === 'from')?.plate || null,
    to: plates.find((p) => p.role === 'to')?.plate || null,
    model: plates.find((p) => p.model)?.model || f.model || null,
    dFrom: f.from || null, dTo: f.to || null,
    km: Number(f.mileage?.[0]?.km) || null,
    fuel: Number.isFinite(Number(f.fuel?.[0]?.percent)) && f.fuel?.length ? Number(f.fuel[0].percent) : null
  };
  for (const [k, keys] of money) rec[k] = moneyOf(f, keys, isBack(row.kind));
  // Аренда с пересадками («4596, потом 284, потом снова 4596»): части по порядку
  const parts = partsOf(data);
  if (parts) rec.parts = parts;
  return rec;
}
