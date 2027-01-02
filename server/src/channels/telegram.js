/**
 * Адаптер Telegram для общего диалога с клиентом (client.js) и разбор
 * личных сообщений и нажатий кнопок в контекст чата.
 */

import { clientFile } from '../apContract.js';
import * as db from '../db.js';
import { escapeHtml } from '../format.js';
import { tg, telegramEnabled, sendMessage, sendPhoto, inlineKeyboard, answerCallback, downloadFile } from '../telegram/api.js';
import { sttConfigured, transcribe } from '../stt.js';
import { handleClientText, handleClientChoice, isCommandText, mediaForManager, questionForManager, staffMessage, staffTestCommand, accidentAnswer } from '../client.js';
import { senderOf, clientTestOf, isTestStart, isTestStop } from '../staffSender.js';
import { collectBurst, flushBurst, absorbBurst, isThinking } from '../burst.js';
import { repeats, noteSaid, forgetSaid } from '../botOutgoing.js';
import { inChatOrder } from '../chatQueue.js';
import { beginIncoming, doneIncoming, postponeIncoming, workOn } from '../inbox.js';
import { logClientIn, logOut, heldBy, noteTranscript, attachImageLater } from '../botChats.js';
import { clientWaits } from '../leadRoute.js';
import { accountsTelegram } from '../accounts.js';
import { alertsTelegram } from '../apAlerts.js';
import { guardIntake, guardStops } from '../botGuard.js';
import { noReplyNeeded } from '../thanksText.js';
import { gReport as g } from '../groupTexts.js';

function telegramUi(chatId, query = null, inId = null) {
  // Всё, что бот пишет клиенту, — и в журнал переписки (вкладка «Боты»), когда сообщение ушло:
  // по журналу видно, ответил ли бот (inbox.js после перезапуска не отвечает второй раз)
  const key = `tg:${chatId}`;
  const log = (text, extra = '', media = null, image = null) => logOut({ key, text: [text, extra].filter(Boolean).join('\n'), media, image });
  // Прямо перед отправкой: пока ИИ думал, разговор взял менеджер или бота остановил охранник — бот молчит
  const hushed = (ui) => {
    if (!ui.stopped?.()) return false;
    console.log(`Telegram bot: the answer to ${key} is not sent — the bot was stopped in this chat`);
    return true;
  };
  // Тот же текст второй раз подряд за полторы минуты не шлём (botOutgoing.js): клиент нажал «старт» или кнопку дважды
  const again = (ui, text) => {
    if (hushed(ui)) return true;
    if (ui.allowRepeat || !repeats(key, text)) return false;
    console.log(`Telegram bot: same reply to ${key} not repeated`);
    return true;
  };
  const ui = {
    b: (text) => `<b>${escapeHtml(text)}</b>`,
    esc: escapeHtml,
    send: async (text, { removeKeyboard = false } = {}) => {
      if (again(ui, text)) return null;
      const sent = await sendMessage(chatId, text, removeKeyboard ? { reply_markup: { remove_keyboard: true } } : {});
      noteSaid(key, text);
      log(text);
      return sent;
    },
    // Просьба о номере: кнопка Telegram «поделиться номером» (номер в одно нажатие) и «Пропустить» —
    // обычная клавиатура внизу; убирается следующим сообщением бота (send с removeKeyboard)
    askContact: async (text, { share, skip }) => {
      if (hushed(ui)) return null;
      const sent = await sendMessage(chatId, text, { reply_markup: { keyboard: [[{ text: share, request_contact: true }], [{ text: skip }]], resize_keyboard: true, one_time_keyboard: true } });
      log(text, `▫️ ${share}\n▫️ ${skip}`);
      return sent;
    },
    choices: async (text, options) => {
      if (again(ui, text)) return null;
      const sent = await sendMessage(chatId, text, { reply_markup: inlineKeyboard(options.map((o) => [{ text: o.title, callback_data: o.id }])) });
      noteSaid(key, text);
      log(text, options.map((o) => `▫️ ${o.title}`).join('\n'));
      return sent;
    },
    // Фото техники; button {id, title} — кнопка под фото («Хочу этот»)
    photos: true,
    photo: async (buffer, caption = '', { button = null } = {}) => {
      if (hushed(ui)) return null;
      forgetSaid(key);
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
      const sent = await sendMessage(chatId, caption, markup);
      log(caption, button ? `▫️ ${button.title}` : '');
      return sent;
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
        }).catch((err) => {
          // Кнопки уже убраны (нажатие обрабатываем ещё раз после перезапуска) — не ошибка
          if (!/message is not modified/i.test(err.message)) throw err;
        });
      }
      // Кнопки у прошлого вопроса сняты — задать его ещё раз можно
      forgetSaid(key);
      if (note && !hushed(ui)) {
        await sendMessage(chatId, note);
        log(note);
        // «Вы выбрали…» — ещё не ответ: сам ответ бот пишет следом
        beginIncoming(inId);
      }
    },
    restartHint: () => '/start'
  };
  return ui;
}

function telegramChat(chatId, from, query = null, inId = null) {
  const key = `tg:${chatId}`;
  const chat = {
    channel: 'telegram',
    key,
    id: chatId,
    name: from?.first_name || '',
    // Ник (@…) — в заявку: телефон в Telegram не спрашиваем
    username: from?.username || null,
    phone: null,
    ui: telegramUi(chatId, query, inId),
    // Клиент дописал, пока ИИ думал: забираем — ответим на всё одним сообщением (client.js, withAll)
    more: null,
    absorb: () => {
      const got = absorbBurst(key);
      if (!got) return null;
      if (chat.more) chat.more(got.ids); else got.ids.forEach(doneIncoming);
      return got.parts.map((p) => String(p || '').trim()).filter(Boolean).join('\n');
    },
    // Пока ИИ думал, разговор взял менеджер или охранник остановил бота — бот молчит (сотрудника в тесте не касается)
    stopped: () => heldBy(key) || (guardStops(key) && !clientTestOf({ channel: 'telegram', chatId }))
  };
  chat.ui.stopped = chat.stopped;
  return chat;
}

/** Ответ на накопленные сообщения (burst.js): одним сообщением, в очереди этого чата */
const answerBurst = (chat) => (parts, direct, ids) => {
  const go = () => workOn(ids, async (more) => {
    if (chat.stopped()) return undefined;
    chat.more = more;
    return handleClientText(chat, parts.join('\n'));
  });
  return direct ? go() : inChatOrder(chat.key, go);
};

/** Чат клиента без его сообщения: автопилот пишет сам, в уже начатую клиентом переписку (apChat.js) */
export async function clientChatTg({ address, name }) {
  if (!telegramEnabled) return null;
  // Ник — у самого Telegram: он нужен заявке, а в переписке его нет
  const who = await tg('getChat', { chat_id: address }).catch(() => null);
  return telegramChat(Number(address), { id: Number(address), first_name: who?.first_name || name || '', username: who?.username || null });
}

/** Охранник отпустил бота («Пропустить»): ответить на то, что клиент написал, пока бот молчал (guardAfter.js) */
export async function answerMissedTg(row, text) {
  const chat = await clientChatTg(row);
  if (!chat) return false;
  collectBurst(chat.key, text, answerBurst(chat));
  return true;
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

export async function handleTelegramPrivateMessage(msg, inId = null) {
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
  if (msg.text && !clientTestOf({ channel: 'telegram', chatId: msg.chat.id })) {
    // Своя цифра по скидке: ждали её после кнопки (apAlerts.js) — раньше денег, «9 500» туда же не попадёт
    if (await alertsTelegram(msg)) return undefined;
    if (await accountsTelegram(msg)) return undefined;
  }
  const chat = telegramChat(msg.chat.id, msg.from);
  refreshNick(chat);
  // Telegram присылает номер контакта без «+»: 66800000001 → +66800000001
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
  // Сотрудник (курьер, механик…) пишет боту — коротко, без продаж и без охранника (staffSender.js).
  // Мы уже в очереди этого чата (index.js): отвечаем сразу, ещё раз в неё не встаём — иначе ждали бы сами себя
  let staff = null;
  try { staff = senderOf({ channel: 'telegram', chatId: msg.chat.id, telegramId: msg.from?.id }); } catch (err) { console.error(`Telegram: staff check of ${chat.key} failed:`, err.message); }
  // «тест» — 2 часа бот говорит с сотрудником как с клиентом (меню, даты, модели), «стоп тест» — раньше
  const testing = staff?.kind === 'staff' && Boolean(clientTestOf({ channel: 'telegram', chatId: msg.chat.id }));
  if (staff?.kind === 'staff' && !media && (isTestStart(msg.text) || isTestStop(msg.text))) {
    await flushBurst(chat.key, true);
    return staffTestCommand(chat, msg.text);
  }
  // Агент («Доступы» или «🤝 Это агент» в заявке) — так же: без продаж и «Передать?», сразу менеджеру
  if ((staff?.kind === 'staff' && !testing) || staff?.kind === 'agent') {
    if (['photo', 'video', 'document', 'location'].includes(media) && await mediaForManager(chat, { media, caption: msg.caption || '', image })) return undefined;
    return staffMessage(chat, msg.text || msg.caption || spoken || (media ? `📎 ${media}` : ''), staff);
  }
  // 🛡 Охранник: робот, попытка взломать бота или выведать чужие данные — бот молчит, решает админ
  // Голосовое — проверяем слова расшифровки, как обычный текст. Сотрудника в тесте не проверяет
  const guardText = spoken ? String(spoken).trim() : media ? '' : String(msg.text || '').trim();
  if (!testing && await guardIntake(chat.key, { text: guardText })) return undefined;
  // Несколько сообщений подряд — один ответ на все (burst.js); команды, номер, голосовое — сразу,
  // но сначала ответ на уже накопленное (мы уже в очереди этого чата — отвечаем без очереди)
  const text = String(msg.text || '').trim();
  if (text && !media && !contact && !text.startsWith('/') && !isCommandText(text)) {
    postponeIncoming(inId);
    collectBurst(chat.key, text, answerBurst(chat), inId);
    return undefined;
  }
  await flushBurst(chat.key, true);
  // 🆘 Идёт разговор об аварии: место и фото принимает код (accidentTalk.js)
  if (media && !testing && await accidentAnswer(chat, { text: msg.caption || spoken || '', media })) return undefined;
  // Чек об оплате: бронь ставит автопилот (apDeal.js). Не чек — обычный путь
  // Паспорт и права к договору — apContract.js
  if (['photo', 'document'].includes(media) && await clientFile(chat, {
    media, mime: msg.document?.mime_type || null, load: () => image || (msg.document ? downloadFile(msg.document.file_id) : null)
  })) return undefined;
  // Фото (права, паспорт), видео, файл, геопозиция при открытой заявке — «получили, передали менеджеру»
  if (['photo', 'video', 'document', 'location'].includes(media) && await mediaForManager(chat, { media, caption: msg.caption || '', image })) return undefined;
  return handleClientText(chat, msg.text || msg.caption || spoken || '', contact);
}

/** Простой текст клиента, пока ИИ думает над его прошлым сообщением: принимаем вне очереди чата — войдёт в тот же ответ */
export function joinsThinking(update) {
  const m = update?.message;
  return Boolean(m?.chat?.id != null && m.text && !m.contact && !/^\s*\//.test(m.text) && !isCommandText(m.text) && isThinking(`tg:${m.chat.id}`));
}

// Последнее нажатие в чате: та же кнопка того же сообщения второй раз подряд за 20 секунд — одно нажатие
const DOUBLE_MS = 20000;
const lastPress = new Map();
function doublePress(key, query) {
  const press = `${query.message?.message_id}:${query.data}`;
  const last = lastPress.get(key);
  lastPress.delete(key);
  lastPress.set(key, { press, at: Date.now() });
  if (lastPress.size > 2000) lastPress.delete(lastPress.keys().next().value);
  return Boolean(last && last.press === press && Date.now() - last.at < DOUBLE_MS);
}

export function handleTelegramClientCallback(query, action, value, inId = null) {
  const chatId = query.message?.chat?.id;
  if (!chatId) return answerCallback(query);
  const double = doublePress(`tg:${chatId}`, query);
  const title = query.message?.reply_markup?.inline_keyboard?.flat().find((b) => b.callback_data === query.data)?.text;
  logClientIn({ channel: 'telegram', key: `tg:${chatId}`, address: chatId, name: query.from?.first_name || '', text: `🔘 ${title || value || action}`, extId: `cb${query.id}` });
  if (heldBy(`tg:${chatId}`)) return answerCallback(query);
  const chat = telegramChat(chatId, query.from, query, inId);
  refreshNick(chat);
  // 🛡 Охранник: нажатия кнопок тоже считаются (сотня нажатий в минуту — робот)
  return guardIntake(chat.key, { text: `🔘 ${title || value || action}` })
    .then((stop) => (stop || double ? answerCallback(query) : Promise.resolve(flushBurst(`tg:${chatId}`, true)).then(() => handleClientChoice(chat, action, value))));
}

/**
 * Бот уже не ответит (inbox.js: прошло больше 3 часов или не вышло дважды) — клиента ведёт человек: ведущему лично,
 * без ведущего — вопросом в рабочую группу. Клиенту отсюда ничего не пишем
 */
export async function telegramWaits(update) {
  const msg = update.message;
  const query = update.callback_query;
  const chatId = msg?.chat?.id ?? query?.message?.chat?.id;
  const from = msg?.from || query?.from;
  if (!chatId || !from) return;
  const key = `tg:${chatId}`;
  const text = msg ? String(msg.text || msg.caption || '').trim()
    : String(query.message?.reply_markup?.inline_keyboard?.flat().find((b) => b.callback_data === query.data)?.text || '').trim();
  const media = msg && !text ? 'photo' : null;
  if (clientWaits(key, { text, media })) return;
  if (senderOf({ channel: 'telegram', chatId, telegramId: from.id }) || (msg && !media && noReplyNeeded(text)) || text.startsWith('/')) return;
  await questionForManager(telegramChat(chatId, from), text || '📎');
}
