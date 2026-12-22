/**
 * Тексты и форматирование: типы техники, даты, карточка заявки для группы.
 * Карточка для сотрудников — на языке сообщений о заявках (groupTexts.js, настройка портала).
 */

import { config } from './config.js';
import { escapeHtml } from './util.js';
import { LANGUAGES, t } from './i18n.js';
import { g, gn, requestsLang, clientLangName } from './groupTexts.js';
import { comboOf } from './comboText.js';

export const VEHICLE_TYPES = {
  scooter: { label: 'Скутер', icon: '🛵' },
  motorcycle: { label: 'Мотоцикл', icon: '🏍' },
  car: { label: 'Автомобиль', icon: '🚗' }
};

/** Тип техники для сотрудников: '🛵 Скутер' */
export function vehicleTypeLabel(type) {
  return VEHICLE_TYPES[type] ? t(requestsLang(), `type_${type}`) : '—';
}

// Экранирование для HTML и Telegram — общее, в util.js (здесь — для старых импортов)
export { escapeHtml };

/** '2026-11-05' → '05.11' */
export function formatShortDate(isoDate) {
  if (!isoDate) return '—';
  const [, m, d] = isoDate.split('-');
  return `${d}.${m}`;
}

/**
 * Суток аренды — все дни по календарю, включая день выдачи и день возврата:
 * с 28 по 30 число — 3 суток (так решил владелец).
 */
export function rentalDays(fromIso, toIso) {
  return Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 86400000) + 1;
}

/** Время в часовом поясе Бангкока: '14:32' */
export function formatTime(isoDateTime) {
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: config.timezone,
    hour: '2-digit',
    minute: '2-digit'
  }).format(new Date(isoDateTime));
}

/**
 * Карточка заявки для рабочей группы (HTML-разметка Telegram).
 */
export function formatStaffRequest(request) {
  const lines = [];
  const isTest = request.channel === 'test';

  // Срочность от бота: 🆘 текущая аренда, 🔥 готов бронировать, 💸 торг (у вопроса «вопрос» уже в заголовке)
  const prio = request.priority && !(request.kind === 'question' && request.priority === 'question') ? ` · ${g(`card.prio.${request.priority}`)}` : '';
  lines.push(`${g(request.kind === 'question' ? 'card.question' : 'card.title', { id: request.id })}${prio}${isTest ? g('card.test') : ''}`);
  // Написал сотрудник, агент или предлагают сотрудничество — «🏢 B2B» (staffSender.js)
  const SENDER_CARD = { staff: 'card.staffSender', agent: 'card.agentSender', b2b: 'card.b2bSender' };
  if (SENDER_CARD[request.sender]) lines.push(g(SENDER_CARD[request.sender], { note: request.sender_note ? ` · ${escapeHtml(request.sender_note)}` : '' }));
  if (request.model) lines.push(`${vehicleTypeLabel(request.vehicle_type)} · <b>${escapeHtml(request.model)}</b>`);
  else if (request.vehicle_type) lines.push(vehicleTypeLabel(request.vehicle_type));

  if (request.date_from && request.date_to) {
    const days = rentalDays(request.date_from, request.date_to);
    lines.push(`📅 ${formatShortDate(request.date_from)} – ${formatShortDate(request.date_to)} (${gn('card.days', days)})`);
  }

  if (request.estimate_thb) lines.push(g('card.total', { sum: formatThb(request.estimate_thb) }));
  // Комбо: нужная модель на часть срока и замена — куски по датам с машинами (combo.js)
  const combo = comboOf(request.combo);
  if (combo) {
    lines.push(g('card.combo', { n: combo.segments.length - 1 }));
    for (const s of combo.segments) {
      lines.push(g('card.comboLine', { period: `${formatShortDate(s.from)}–${formatShortDate(s.to)}`, model: escapeHtml(s.model), plate: escapeHtml(s.plate), sum: s.total ? ` · ${formatThb(s.total)}` : '' }));
    }
  } else if (request.free_units) lines.push(g('card.free', { plates: escapeHtml(request.free_units) }));
  // Когда и как клиенту нужна техника: доставка (куда, к какому времени) или сам заберёт в офисе
  if (request.handover_time) lines.push(g(request.handover === 'delivery' ? 'card.delivery' : request.handover === 'pickup' ? 'card.pickup' : 'card.handover', { time: escapeHtml(request.handover_time) }));
  // Отель или адрес клиента (форма брони на сайте)
  if (request.client_stay) lines.push(g('card.stay', { stay: escapeHtml(request.client_stay) }));

  const contact = [request.client_name, request.client_phone, request.client_username ? `@${request.client_username}` : null].filter(Boolean).map(escapeHtml).join(' · ');
  if (contact) lines.push(`👤 ${contact}`);
  if (request.comment) lines.push(g('card.comment', { text: escapeHtml(request.comment) }));
  const lang = LANGUAGES[request.lang];
  lines.push(`${g('card.source', { channel: channelLabel(request.channel) })}${lang ? g('card.clientLang', { lang: clientLangName(request.lang, lang.title) }) : ''}`);

  if (request.status === 'taken') {
    lines.push('');
    lines.push(g('card.taken', { name: escapeHtml(request.taken_by_name), time: formatTime(request.taken_at) }));
  } else if (request.declined_by) {
    lines.push('');
    lines.push(g('card.cant', { names: escapeHtml(request.declined_by.split('\n').join(', ')) }));
  }

  return lines.join('\n');
}

/** 8400 → '8 400 ฿' */
export function formatThb(amount) {
  return `${new Intl.NumberFormat('ru-RU').format(amount).replace(/[\u00a0\u202f]/g, ' ')} ฿`;
}

function channelLabel(channel) {
  switch (channel) {
    case 'telegram': return 'Telegram';
    case 'whatsapp': return 'WhatsApp';
    case 'site': return g('channel.site');
    case 'agent': return g('channel.agent');
    case 'test': return g('channel.test');
    default: return channel;
  }
}
