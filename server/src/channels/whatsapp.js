/**
 * Адаптер WhatsApp для общего диалога с клиентом (client.js): как в этом
 * канале выделять текст, отправлять кнопки и списки.
 */

import * as wa from '../whatsapp/api.js';
import { t } from '../i18n.js';

export function whatsappUi(phone) {
  return {
    b: (text) => `*${String(text ?? '')}*`,
    esc: (text) => String(text ?? ''),
    send: (text) => wa.sendText(phone, text),
    choices: (text, all, { listButton = 'Choose', sectionTitle } = {}) => {
      const options = all.filter((o) => !o.back);
      if (!options.length) return wa.sendText(phone, text);
      return options.length <= 3
        ? wa.sendButtons(phone, text, options)
        : wa.sendList(phone, text, listButton, options, sectionTitle);
    },
    // Выбор клиента WhatsApp сам показывает его ответом в чате
    ack: async () => {},
    closeChoices: async () => {},
    restartHint: (lang) => t(lang, 'restart_whatsapp')
  };
}
