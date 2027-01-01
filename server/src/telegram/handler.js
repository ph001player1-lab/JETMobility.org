/**
 * Маршрутизация обновлений Telegram: личка → диалог с клиентом,
 * группа → ассистент сотрудников, кнопки → соответствующий обработчик.
 */

import { handleTelegramPrivateMessage, handleTelegramClientCallback } from '../channels/telegram.js';
import { handleGroupMessage, handleStaffCallback, handleMyChatMember } from '../staff.js';
import { answerCallback } from './api.js';
import { accountsCallback } from '../accounts.js';
import { alertsCallback } from '../apAlerts.js';
import { deskCallback, deskMessage, deskMember } from '../deskTg.js';

/** inId — номер обновления в inbox.js (ещё не обработанные сообщения переживают перезапуск) */
export async function handleUpdate(update, inId = null) {
  if (update.callback_query) return handleCallbackQuery(update.callback_query, inId);
  // Бота добавили в группу «Диспетчер» — это группа решений ИИ-диспетчера, а не сотрудников
  if (update.my_chat_member) return (await deskMember(update.my_chat_member)) ? undefined : handleMyChatMember(update.my_chat_member);

  const msg = update.message;
  if (!msg || !msg.from) return;

  // Ответ на решение ИИ-диспетчера своими словами и привязка его группы
  if (await deskMessage(msg)) return undefined;

  const chatType = msg.chat.type;
  if (chatType === 'private') return handleTelegramPrivateMessage(msg, inId);
  if (chatType === 'group' || chatType === 'supergroup') return handleGroupMessage(msg);
}

async function handleCallbackQuery(query, inId) {
  // «pick:MG ZS» — значение всё, что после первого двоеточия
  const [action, ...rest] = String(query.data || '').split(':');
  const value = rest.join(':');

  if (['lang', 'type', 'model', 'heard', 'back', 'pick', 'when', 'confirm', 'fu', 'pay'].includes(action)) return handleTelegramClientCallback(query, action, value, inId);
  if (action === 'take' || action === 'decline') return handleStaffCallback(query, action, Number(value));

  // «↩ Отменить» под записью о счетах
  if (action === 'acc') return accountsCallback(query, value);
  // Кнопки диспетчера под тревогой, скидкой и оплатой
  if (action === 'ap') return alertsCallback(query, value);
  // Решения ИИ-диспетчера: согласен, не согласен, мало данных, решай сам
  if (action === 'dp') return deskCallback(query, value);

  return answerCallback(query);
}
