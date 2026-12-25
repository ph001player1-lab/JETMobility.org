/**
 * Адаптер Telegram для общего диалога с клиентом (client.js) и разбор
 * личных сообщений и нажатий кнопок в контекст чата.
 */

import * as db from '../db.js';
import { escapeHtml } from '../format.js';
import { tg, sendMessage, sendPhoto, inlineKeyboard, answerCallback, downloadFile } from '../telegram/api.js';
import { sttConfigured, transcribe } from '../stt.js';
import { handleClientText, handleClientChoice, isCommandText, mediaForManager, staffMessage, staffTestCommand } from '../client.js';
import { senderOf, clientTestOf, isTestStart, isTestStop } from '../staffSender.js';
import { collectBurst, flushBurst } from '../burst.js';
import { inChatOrder } from '../chatQueue.js';
import { logClientIn, logOut, heldBy, noteTranscript, attachImageLater } from '../botChats.js';
import { clientWaits } from '../leadRoute.js';
import { accountsTelegram } from '../accounts.js';
import { guardIntake, guardStops } from '../botGuard.js';
import { gReport as g } from '../groupTexts.js';

function telegramUi(chatId, query = null) {
  // Всё, что бот пишет клиенту, — и в журнал переписки (вкладка «Боты»)
  const log = (text, extra = '', media = null, image = null) => logOut({ key: `tg:${chatId}`, text: [text, extra].filter(Boolean).join('\n'), media, image });
  return {
    b: (text) => `<b>${escapeHtml(text)}</b>`,
    esc: escapeHtml,
    send: (text, { removeKeyboard = false } = {}) => {
      log(text);
      return sendMessage(chatId, text, removeKeyboard ? { reply_markup: { remove_keyboard: true } } : {});
    },
    // Просьба о номере: кнопка Telegram «поделиться номером» (номер в одно нажатие) и «Пропустить» —
    // обычная клавиатура внизу; убирается следующим сообщением бота (send с removeKeyboard)
    askContact: (text, { share, skip }) => {
      log(text, `▫️ ${share}\n▫️ ${skip}`);
      return sendMessage(chatId, text, { reply_markup: { keyboard: [[{ text: share, request_contact: true }], [{ text: skip }]], resize_keyboard: true, one_time_keyboard: true } });
    },
    choices: (text, options) => {
      log(text, options.map((o) => `▫️ ${o.title}`).join('\n'));
      return sendMessage(chatId, text, { reply_markup: inlineKeyboard(options.map((o) => [{ text: o.title, callback_data: o.id }])) });
    },
    // Фото техники; button {id, title} — кнопка под фото («Хочу этот»)
    photos: true,
    photo: async (buffer, caption = '', { button = null } = {}) => {
      const markup = button ? { reply_markup: inlineKeyboard([[{ text: button.title, callback_data: button.id }]]) } : {};
      if (buffer) {
        try {
          const sent = await sendPhoto(chatId, buffer, caption, 'image/jpeg', markup);
          log(caption, button ? `▫️ ${button.title}` : '', 'photo', buffer);
          return sent;
        } catch (err) {
          console.error(`Telegram bot: photo to ${chatId} not sent:`, err.message);
        }
      }
      log(caption, button ? `▫️ ${button.title}` : '');
      return sendMessage(chatId, caption, markup);
    },
    ack: (text) => (query ? answerCallback(query, text) : Promise.resolve()),
    // Подпись или текст сообщения, на кнопке которого нажали (модель под фото — первая строка)
    pressedText: () => String(query?.message?.caption || query?.message?.text || ''),
    // Убираем кнопки у сообщения, на котором нажали, и пишем, что выбрано
    closeChoices: async (note) => {
      if (query?.message) {
        await tg('editMessageReplyMarkup', {
          chat_id: chatId,
          message_id: query.message.message_id,
          reply_markup: { inline_keyboard: [] }
        });
      }
      if (note) { log(note); await sendMessage(chatId, note); }
    },
    restartHint: () => '/start'
  };
}

function telegramChat(chatId, from, query = null) {
  return {
    channel: 'telegram',
    key: `tg:${chatId}`,
    id: chatId,
    name: from?.first_name || '',
    // Ник (@…) — в заявку: телефон в Telegram не спрашиваем
    username: from?.username || null,
    phone: null,
    ui: telegramUi(chatId, query)
  };
}

/** Голосовое клиента → текст (stt.js); null — нет ключа или не распознали */
async function voiceText(chat, msg) {
  const voice = msg.voice || msg.audio;
  if (!voice?.file_id || !sttConfigured()) return null;
  try {
    const buffer = await downloadFile(voice.file_id);
    const text = buffer ? await transcribe(buffer, voice.mime_type || 'audio/ogg', db.getChatLanguage(chat.key)) : null;
    if (text) noteTranscript(chat.key, String(msg.message_id), text);
    return text;
  } catch (err) {
    console.error(`Telegram: voice from ${chat.key} not recognized:`, err.message);
    return null;
  }
}

/** file_id фото клиента: самый крупный размер до 1280 px; картинка, присланная файлом, — до 10 МБ */
function photoFileId(msg) {
  if (Array.isArray(msg.photo) && msg.photo.length) {
    const sizes = [...msg.photo].sort((a, b) => (a.width || 0) - (b.width || 0));
    return (sizes.filter((p) => (p.width || 0) <= 1280).pop() || sizes[0]).file_id;
  }
  const d = msg.document;
  if (d && /^image\/(jpeg|png|webp|gif)$/.test(String(d.mime_type || '')) && (!d.file_size || d.file_size <= 10 * 1024 * 1024)) return d.file_id;
  return null;
}

/** Клиент завёл или сменил ник — в его заявках он свежий (менеджер сможет написать напрямую) */
function refreshNick(chat) {
  if (!chat.username) return;
  try { db.refreshRequestUsername(chat.id, chat.username); } catch (err) { console.error(`Telegram: nick of ${chat.key} not saved:`, err.message); }
}

export async function handleTelegramPrivateMessage(msg) {
  // Владелец или админ просит отчёт лично: /report — за день, /report week — прошлая неделя
  // Привязка Telegram для отчётов: ссылка из портала t.me/<бот>?start=rep_<код>
  const repLink = /^\/start\s+rep_([\w-]{6,40})\s*$/.exec(String(msg.text || '').trim());
  if (repLink) {
    const { linkReportTelegram } = await import('../dailyReports.js');
    const who = linkReportTelegram(repLink[1], msg.chat.id);
    await sendMessage(msg.chat.id, g(who ? 'rep.linked' : 'rep.linkOld')).catch(() => null);
    return undefined;
  }
  const reportCmd = /^\/report(?:@\w+)?(?:\s+(week|неделя|w))?\s*$/i.exec(String(msg.text || '').trim());
  const reports = reportCmd ? await import('../dailyReports.js') : null;
  const reporter = reports ? reports.recipientByTelegram(msg.from?.id) : null;
  if (reporter) {
    await sendMessage(msg.chat.id, g('rep.preparing')).catch(() => null);
    await reports.sendReport(reportCmd[1] ? 'week' : 'day', { only: { ...reporter, telegramId: String(msg.chat.id) }, group: false });
    return undefined;
  }
  // Владелец или админ пишет о деньгах на счетах одной фразой («передал в кассу 20 000») или отвечает на вопрос об остатках.
  // В режиме «тест» он — клиент
  if (msg.text && !clientTestOf({ channel: 'telegram', chatId: msg.chat.id }) && await accountsTelegram(msg)) return undefined;
  const chat = telegramChat(msg.chat.id, msg.from);
  refreshNick(chat);
  // Telegram присылает номер контакта без «+»: 66944688871 → +66944688871
  const shared = msg.contact?.phone_number ? msg.contact.phone_number.replace(/^(?!\+)/, '+') : null;
  // Свой номер — только контакт самого отправителя (кнопка «Отправить номер»). Чужой контакт
  // не становится телефоном клиента: иначе по нему бот показал бы чужие брони
  const own = shared && msg.contact.user_id && msg.from?.id && String(msg.contact.user_id) === String(msg.from.id);
  const contact = own ? { phone: shared, name: msg.contact.first_name } : null;
  const media = msg.photo ? 'photo' : msg.voice ? 'voice' : msg.video ? 'video' : msg.document ? 'document' : msg.location ? 'location' : null;
  const logged = logClientIn({ channel: 'telegram', key: chat.key, address: msg.chat.id, name: [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' '),
    phone: contact?.phone || null, text: msg.text || msg.caption || (shared ? `📇 ${shared}` : ''), media, extId: String(msg.message_id || '') });
  // Фото клиента (или картинка файлом) — скачиваем и сохраняем: в портале видна миниатюра
  const imageId = photoFileId(msg);
  const image = imageId ? downloadFile(imageId).catch(() => null) : null;
  if (image) attachImageLater(logged, () => image, `photo from ${chat.key}`);
  // Голосовое — текстом (видно и менеджеру в портале)
  const spoken = media === 'voice' || msg.audio ? await voiceText(chat, msg) : null;
  // Разговор ведёт менеджер из портала — бот молчит; клиент ждёт его ответа (ему — лично, leadRoute.js)
  if (heldBy(chat.key)) {
    clientWaits(chat.key, { text: msg.text || msg.caption || spoken || '', media });
    return undefined;
  }
  // Сотрудник (курьер, механик…) пишет боту — коротко, без продаж и без охранника (staffSender.js)
  let staff = null;
  try { staff = senderOf({ channel: 'telegram', chatId: msg.chat.id, telegramId: msg.from?.id }); } catch (err) { console.error(`Telegram: staff check of ${chat.key} failed:`, err.message); }
  // «тест» — 2 часа бот говорит с сотрудником как с клиентом (меню, даты, модели), «стоп тест» — раньше
  const testing = staff?.kind === 'staff' && Boolean(clientTestOf({ channel: 'telegram', chatId: msg.chat.id }));
  if (staff?.kind === 'staff' && !media && (isTestStart(msg.text) || isTestStop(msg.text))) {
    await flushBurst(chat.key, true);
    return inChatOrder(chat.key, () => staffTestCommand(chat, msg.text));
  }
  // Агент («Доступы» или «🤝 Это агент» в заявке) — так же: без продаж и «Передать?», сразу менеджеру
  if ((staff?.kind === 'staff' && !testing) || staff?.kind === 'agent') {
    if (['photo', 'video', 'document', 'location'].includes(media) && await mediaForManager(chat, { media, caption: msg.caption || '', image })) return undefined;
    return inChatOrder(chat.key, () => staffMessage(chat, msg.text || msg.caption || spoken || (media ? `📎 ${media}` : ''), staff));
  }
  // 🛡 Охранник: робот, попытка взломать бота или выведать чужие данные — бот молчит, решает админ
  // Голосовое — проверяем слова расшифровки, как обычный текст. Сотрудника в тесте не проверяет
  const guardText = spoken ? String(spoken).trim() : media ? '' : String(msg.text || '').trim();
  if (!testing && await guardIntake(chat.key, { text: guardText })) return undefined;
  // Несколько сообщений подряд — один ответ на все (burst.js); команды, номер, голосовое — сразу,
  // но сначала ответ на уже накопленное (мы уже в очереди этого чата — отвечаем без очереди)
  const text = String(msg.text || '').trim();
  if (text && !media && !contact && !text.startsWith('/') && !isCommandText(text)) {
    collectBurst(chat.key, text, (parts, direct) => {
      const go = () => (heldBy(chat.key) || guardStops(chat.key) ? undefined : handleClientText(chat, parts.join('\n')));
      return direct ? go() : inChatOrder(chat.key, go);
    });
    return undefined;
  }
  await flushBurst(chat.key, true);
  // Фото (права, паспорт), видео, файл, геопозиция при открытой заявке — «получили, передали менеджеру»
  if (['photo', 'video', 'document', 'location'].includes(media) && await mediaForManager(chat, { media, caption: msg.caption || '', image })) return undefined;
  return handleClientText(chat, msg.text || msg.caption || spoken || '', contact);
}

export function handleTelegramClientCallback(query, action, value) {
  const chatId = query.message?.chat?.id;
  if (!chatId) return answerCallback(query);
  const title = query.message?.reply_markup?.inline_keyboard?.flat().find((b) => b.callback_data === query.data)?.text;
  logClientIn({ channel: 'telegram', key: `tg:${chatId}`, address: chatId, name: query.from?.first_name || '', text: `🔘 ${title || value || action}` });
  if (heldBy(`tg:${chatId}`)) return answerCallback(query);
  const chat = telegramChat(chatId, query.from, query);
  refreshNick(chat);
  // 🛡 Охранник: нажатия кнопок тоже считаются (сотня нажатий в минуту — робот)
  return guardIntake(chat.key, { text: `🔘 ${title || value || action}` })
    .then((stop) => (stop ? answerCallback(query) : Promise.resolve(flushBurst(`tg:${chatId}`, true)).then(() => handleClientChoice(chat, action, value))));
}
