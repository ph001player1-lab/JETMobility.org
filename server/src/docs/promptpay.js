/**
 * QR PromptPay с суммой (стандарт EMVCo): клиент сканирует в любом тайском банке, сумма уже вписана.
 * Текст для QR собираем сами, без сторонних сервисов: реквизиты никуда не уходят.
 */

import { digits } from '../util.js';

const field = (id, value) => `${id}${String(value.length).padStart(2, '0')}${value}`;

/** CRC-16/CCITT-FALSE — последние 4 знака кода */
export function crc16(text) {
  let crc = 0xffff;
  for (const c of Buffer.from(text, 'ascii')) {
    crc ^= c << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** Поля кода EMVCo по порядку: [['00', '01'], …]; null — строка не разбирается */
function fieldList(text) {
  const out = [];
  for (let i = 0; i < text.length;) {
    const n = Number(text.slice(i + 2, i + 4));
    if (!/^\d{4}$/.test(text.slice(i, i + 4)) || i + 4 + n > text.length) return null;
    out.push([text.slice(i, i + 2), text.slice(i + 4, i + 4 + n)]);
    i += 4 + n;
  }
  return out;
}
const fieldsOf = (text) => { const list = fieldList(text); return list && Object.fromEntries(list); };

/** QR магазина (K Shop и подобные): тайский, в батах, контрольная сумма сошлась. Опечатка в одном знаке не пройдёт */
export function shopQrOk(text) {
  const s = String(text || '');
  if (!/^000201[\x20-\x7e]{40,500}$/.test(s) || !/6304[0-9A-F]{4}$/.test(s) || crc16(s.slice(0, -4)) !== s.slice(-4)) return false;
  const f = fieldsOf(s);
  return Boolean(f) && f['53'] === '764' && f['58'] === 'TH' && ['29', '30', '31'].some((k) => f[k]);
}

/**
 * Тот же QR магазина, но с суммой: код становится одноразовым (01 = 12), сумма — поле 54, контрольная сумма — заново.
 * Получатель и метки магазина не меняются ни на знак. null — код не разобрался или сумма не годится
 */
export function shopQrWithSum(text, amount) {
  const sum = Math.round(Number(amount) * 100) / 100;
  if (!shopQrOk(text) || !(sum > 0) || sum > 9999999) return null;
  const list = fieldList(String(text)).filter(([k]) => !['01', '54', '63'].includes(k));
  const at = list.findIndex(([k]) => k === '53') + 1;
  const all = [list[0], ['01', '12'], ...list.slice(1, at), ['54', sum.toFixed(2)], ...list.slice(at)];
  const body = `${all.map(([k, v]) => field(k, v)).join('')}6304`;
  return `${body}${crc16(body)}`;
}

/** target — телефон 0XXXXXXXXX, налоговый номер (13 цифр) или кошелёк (15); amount — баты, без суммы — статичный код */
export function promptPayPayload(target, amount = 0) {
  const n = digits(target);
  const [tag, value] = n.length >= 15 ? ['03', n] : n.length >= 13 ? ['02', n] : ['01', n.replace(/^0/, '66').padStart(13, '0')];
  const sum = Number(amount) > 0 ? Number(amount).toFixed(2) : '';
  const body = [
    field('00', '01'),
    field('01', sum ? '12' : '11'),
    field('29', field('00', 'A000000677010111') + field(tag, value)),
    field('58', 'TH'),
    field('53', '764'),
    sum ? field('54', sum) : ''
  ].join('');
  return `${body}6304${crc16(`${body}6304`)}`;
}
