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
