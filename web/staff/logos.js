/**
 * Настоящие значки WhatsApp и Telegram (как на сайте) — для заявок, «Переписок», «Диалогов», CRM.
 * window.ChLogo.of('whatsapp' | 'telegram', размер) → SVG; для других каналов — пустая строка.
 */
(() => {
  const WA = 'M17.5 14.4c-.3-.1-1.8-.9-2-1s-.5-.1-.7.1-.8 1-.9 1.2-.3.2-.6.1a8.2 8.2 0 0 1-4-3.5c-.3-.5.3-.5.9-1.6.1-.2 0-.4 0-.5l-.9-2.2c-.2-.6-.5-.5-.7-.5h-.6a1.2 1.2 0 0 0-.8.4 3.5 3.5 0 0 0-1.1 2.6 6 6 0 0 0 1.3 3.2 13.8 13.8 0 0 0 5.3 4.7c2 .9 2.8.9 3.8.8.6-.1 1.8-.8 2.1-1.5s.3-1.3.2-1.5-.3-.2-.6-.3zM12 21.8a9.8 9.8 0 0 1-5-1.4l-.4-.2-3.7 1 1-3.6-.2-.4A9.8 9.8 0 1 1 12 21.8zM20.5 3.5A11.8 11.8 0 0 0 1.9 17.7L.2 24l6.4-1.7A11.8 11.8 0 0 0 24 12a11.7 11.7 0 0 0-3.5-8.5z';
  const TG = 'M9.78 18.65l.28-4.23 7.68-6.92c.34-.31-.07-.46-.52-.19L7.74 13.3 3.64 12c-.88-.25-.89-.86.2-1.3l15.97-6.16c.73-.33 1.43.18 1.15 1.3l-2.72 12.81c-.19.91-.74 1.13-1.5.71L12.6 16.3l-1.99 1.93c-.23.23-.42.42-.83.42z';
  const svg = (inner, size, label) => `<svg class="ch-logo" viewBox="0 0 24 24" width="${size}" height="${size}" role="img" aria-label="${label}"><title>${label}</title>${inner}</svg>`;
  const wa = (size = 16) => svg(`<circle cx="12" cy="12" r="12" fill="#25D366"/><path fill="#fff" transform="translate(4.2 4.2) scale(.65)" d="${WA}"/>`, size, 'WhatsApp');
  const tg = (size = 16) => svg(`<circle cx="12" cy="12" r="12" fill="#229ED9"/><path fill="#fff" transform="translate(2.9 3.6) scale(.72)" d="${TG}"/>`, size, 'Telegram');
  const of = (channel, size = 16) => (/^(whatsapp|wa|wabot)$/.test(channel) ? wa(size) : /^(telegram|tg)$/.test(channel) ? tg(size) : '');
  window.ChLogo = { wa, tg, of };
})();
