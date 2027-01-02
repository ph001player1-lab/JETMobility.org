/**
 * Тот же ли номер телефона.
 *
 * Местный номер без кода страны (081…, 8 900…) сравниваем по последним 9 цифрам — так «081…»
 * и «+66 81…» совпадут. Если у обоих номеров есть код страны (+…, 00…, номер чата WhatsApp или
 * контакт из Telegram — они всегда с кодом) — сравниваем целиком: у номеров из разных стран
 * последние 9 цифр могут совпасть, а это разные люди.
 */

/** { tail, full }: full — все цифры с кодом страны (только если номер международный); null — не номер */
export function phoneKey(raw, intl = false) {
  const s = String(raw || '').trim();
  const d = s.replace(/\D/g, '');
  if (d.length < 8) return null;
  const international = intl || /^(\+|00)/.test(s);
  return { tail: d.slice(-9), full: international ? d.replace(/^00/, '') : null };
}

/** a, b — номера; aIntl / bIntl — номер точно с кодом страны (чат WhatsApp, контакт Telegram) */
export function samePhone(a, b, { aIntl = false, bIntl = false } = {}) {
  const x = phoneKey(a, aIntl);
  const y = phoneKey(b, bIntl);
  if (!x || !y) return false;
  if (x.full && y.full) return x.full === y.full;
  return x.tail === y.tail;
}

/** Хвост номера для сравнения: последние 9 цифр (код страны и «0» в начале не мешают) */
export const tail9 = (phone) => {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 6 ? digits.slice(-9) : null;
};
