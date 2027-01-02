/**
 * Адаптер WhatsApp-бота (номер компании через контейнер wabot) для общего
 * диалога с клиентом (client.js).
 *
 * В неофициальном WhatsApp нет кнопок, поэтому варианты — нумерованным
 * списком, клиент отвечает цифрой или словом. Всё, что бот хочет сказать в
 * ответ на одно сообщение клиента, уходит ОДНИМ сообщением — как у человека
 * (фото техники — отдельными сообщениями между текстом).
 */

import * as db from '../db.js';
import { t } from '../i18n.js';
import { numberOf } from '../answerWords.js';

const KEYCAPS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];
const CHOICE_TTL_MS = 24 * 3600 * 1000;

const q = {
  get: db.raw.prepare('SELECT options, at FROM wa_choices WHERE chat_key = ?'),
  set: db.raw.prepare(`INSERT INTO wa_choices (chat_key, options, at) VALUES (?, ?, ?)
    ON CONFLICT(chat_key) DO UPDATE SET options = excluded.options, at = excluded.at`),
  del: db.raw.prepare('DELETE FROM wa_choices WHERE chat_key = ?')
};

/** «🛵 Скутер» → «скутер»: без эмодзи и знаков, для сравнения с ответом клиента */
const plain = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** «2», «2️⃣», «1✅», «1 да» → номер варианта (с 1); иначе null. Правило одно для WhatsApp и Telegram (answerWords.js) */
export { numberOf };

const tight = (s) => plain(s).replace(/ /g, '');
const isPickSet = (options) => Array.isArray(options) && options.length > 0 && options.every((o) => String(o?.id || '').startsWith('pick:'));

/** Номер — выбор из списка, только если пришёл после него. sent и shown — время сообщения клиента и показа списка */
export const numberIsChoice = (text, sent, shown) => numberOf(text) > 0 && new Date(sent).getTime() >= new Date(shown).getTime();

/** «1 Yes, send», «2. Изменить» — номер вместе с названием этого же варианта */
function titled(text, options) {
  const m = /^\D{0,3}(\d{1,2})(?!\d)([\s\S]{2,60})$/u.exec(String(text || '').replace(/[\uFE0F\u20E3]/gu, '').trim());
  const o = m ? options[Number(m[1]) - 1] : null;
  const rest = plain(m?.[2]);
  return o && rest.length >= 2 && (plain(o.title) === rest || (rest.length >= 3 && plain(o.title).startsWith(rest))) ? o : null;
}

/** Ждёт ли бот номер из списка: меню или фото с номерами показаны и ещё действуют */
export function menuWaits(chatKey) {
  const row = q.get.get(chatKey);
  return Boolean(row && Date.now() - Date.parse(row.at) <= CHOICE_TTL_MS);
}

/**
 * Вариант, который выбрал клиент: по номеру или по названию. sentAt — когда пришло сообщение: номер, присланный раньше списка, —
 * не выбор из него (01.01.2027: «А XMAX?», следом «2» — два скутера, а бот оформил второй из списка, который ещё не показал)
 */
export function pickChoice(chatKey, text, sentAt = null) {
  const row = q.get.get(chatKey);
  if (!row || Date.now() - Date.parse(row.at) > CHOICE_TTL_MS) return null;
  if (sentAt && numberOf(text) && !numberIsChoice(text, sentAt, row.at)) return null;
  let options;
  try { options = JSON.parse(row.options); } catch { return null; }
  const n = numberOf(text);
  let found = n ? options[n - 1] : titled(text, options);
  if (!found && !n) {
    const v = plain(text);
    if (v) {
      // «MG3», «mg 3» — название модели целиком
      found = options.find((o) => plain(o.title) === v || tight(o.title) === tight(v)) || null;
      if (!found && v.length >= 3) {
        const starts = options.filter((o) => plain(o.title).startsWith(v));
        if (starts.length === 1) [found] = starts;
      }
    }
  }
  if (!found) return null;
  q.del.run(chatKey);
  const at = String(found.id).indexOf(':');
  return { action: String(found.id).slice(0, at), value: String(found.id).slice(at + 1) };
}

/**
 * Варианты без ответа бота на сообщение клиента (бот пишет сам: «аренда ещё актуальна?», requestFollowup.js):
 * запомнить номера 1…N и вернуть текст с ними — так же, как wabotUi().choices
 */
export function offerChoices(chatKey, lang, text, options) {
  q.set.run(chatKey, JSON.stringify(options.map((o) => ({ id: o.id, title: o.title }))), new Date().toISOString());
  const lines = options.map((o, i) => `${KEYCAPS[i] || `${i + 1}.`} ${o.title}`);
  return [text, lines.join('\n'), t(lang, 'reply_number')].join('\n\n');
}

/** Забыть меню чата целиком (сотрудник начал или закончил «тест») */
export function clearChoices(chatKey) {
  q.del.run(chatKey);
}

/** Забыть меню чата, только если оно целиком из вариантов этого действия (fu:… — вопрос «ещё актуально?») */
export function clearChoicesOf(chatKey, action) {
  const row = q.get.get(chatKey);
  if (!row) return;
  let options = null;
  try { options = JSON.parse(row.options); } catch { /* испорчено — убираем */ }
  if (!Array.isArray(options) || options.every((o) => String(o?.id || '').startsWith(`${action}:`))) q.del.run(chatKey);
}

/** Номера фото моделей (pick:…) больше не действуют; обычное меню не трогаем */
export function clearPickSet(chatKey) {
  const row = q.get.get(chatKey);
  if (!row) return;
  let options = null;
  try { options = JSON.parse(row.options); } catch { /* испорчено — убираем */ }
  if (!options || isPickSet(options)) q.del.run(chatKey);
}

/**
 * sendPhoto(buffer JPEG, caption) — фото техники от бота; без него фото
 * уходят подписью (текстом).
 */
export function wabotUi(chatKey, send, sendPhoto = null) {
  const out = [];
  let footer = '';
  // В этом ответе бот дал новый выбор (меню или номера на фото)
  let offered = false;
  const lang = () => db.getChatLanguage(chatKey);
  return {
    // client.js: варианты текстом — не дублировать их в самом сообщении
    textChoices: true,
    b: (text) => `*${String(text ?? '')}*`,
    esc: (text) => String(text ?? ''),
    send: async (text) => { out.push(String(text)); },
    // Фото — отдельным сообщением в том же порядке, что и текст
    photos: Boolean(sendPhoto),
    photo: async (buffer, caption = '') => { out.push(sendPhoto && buffer ? { photo: buffer, caption: String(caption) } : String(caption)); },
    choices: async (text, options) => {
      // «Назад» — всегда «0», остальные варианты по порядку с 1
      const main = options.filter((o) => !o.back);
      const back = options.find((o) => o.back);
      q.set.run(chatKey, JSON.stringify(main.map((o) => ({ id: o.id, title: o.title }))), new Date().toISOString());
      offered = true;
      const lines = main.map((o, i) => `${KEYCAPS[i] || `${i + 1}.`} ${o.title}${o.description ? ` — ${o.description}` : ''}`);
      if (back) lines.push(`0️⃣ ${back.title}`);
      // До выбора языка подсказка на двух языках
      const hint = lang() ? t(lang(), 'reply_number') : `${t('en', 'reply_number').replace(/\s*👆$/u, '')} · ${t('ru', 'reply_number')}`;
      out.push([text, lines.join('\n'), main.length ? hint : ''].filter(Boolean).join('\n\n'));
    },
    /** Фото моделей с номерами 1️⃣ 2️⃣ 3️⃣: цифра или название модели в ответе — точный выбор (без ИИ) */
    pickSet: (models) => {
      q.set.run(chatKey, JSON.stringify(models.map((m) => ({ id: `pick:${m}`, title: m }))), new Date().toISOString());
      offered = true;
    },
    ack: async () => {},
    // «Вы выбрали: …» — подтверждение в начале следующего ответа
    closeChoices: async (note) => { if (note) out.push(String(note)); },
    restartHint: (l) => t(l, 'restart_whatsapp'),
    setFooter: (text) => { footer = text; },
    /** Отправить накопленное: текст подряд — одним сообщением, фото — каждое отдельно */
    flush: async () => {
      if (!out.length) return;
      // Разговор ушёл дальше (бот ответил на что-то другое) — номера фото больше не ловим:
      // «2» в ответ на «сколько шлемов?» — не «вторая машина» (ИИ видит номера в переписке)
      if (!offered) clearPickSet(chatKey);
      const items = [...out.splice(0), footer].filter(Boolean);
      footer = '';
      let text = [];
      const sendText = async () => {
        if (text.length) await send(text.join('\n\n'));
        text = [];
      };
      for (const item of items) {
        if (typeof item === 'string') { text.push(item); continue; }
        await sendText();
        try {
          await sendPhoto(item.photo, item.caption);
        } catch (err) {
          console.error(`WhatsApp bot: photo to ${chatKey} not sent:`, err.code || err.message);
          if (item.caption) await send(item.caption);
        }
      }
      await sendText();
    }
  };
}
