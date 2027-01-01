/**
 * 💬 ИИ-диспетчер в Telegram (решение владельца 01.01.2027): не вопрос, а решение — «Решение … На основании … Согласны?».
 *   ✅ Согласен · ❌ Не согласен (другие варианты или своими словами) · 🔎 Мало данных (покажет всё и уточнит сам) ·
 *   🤖 Дальше решай сам (делает предложенное и больше о таком не спрашивает).
 * Сделанное без вопроса — одним сообщением за минуту, без звука, с «Вернуть». Ничего не произошло — тишина.
 *
 * Куда: в группу «Диспетчер», если бот в ней (назвать группу «Диспетчер» и добавить бота или написать в ней /dispatcher),
 * иначе лично получателям тревог. Отвечать может владелец, админ и получатели тревог.
 */
import * as db from './db.js';
import { escapeHtml, digits } from './util.js';
import { config } from './config.js';
import { candidates } from './dailyReports.js';
import { recipients } from './autopilot.js';
import { tg, sendMessage, inlineKeyboard, answerCallback, parseCommand, telegramEnabled } from './telegram/api.js';
import { lineRequest } from './wabot.js';
import { phoneIds } from './workPhone.js';
import { settings, setGroup, caseById, caseByMessage, saveTg, markSaid, answerCase, answerWords, TRUST } from './desk.js';
import { checkedOf } from './deskCheck.js';

const h = escapeHtml;
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
/** Предел Telegram: режем по строке, чтобы не разорвать тег */
const fit = (s, n = 4000) => (s.length <= n ? s : s.slice(0, s.lastIndexOf('\n', n)));
const big = (s) => { const t = String(s || '').trim(); return t ? t[0].toUpperCase() + t.slice(1) : t; };
const sent = (row) => parse(row?.tg, []) || [];

/** Куда писать: группа «Диспетчер» или лично */
function places(to = null) {
  const g = settings().group;
  if (g?.id && !to) return [{ chat: String(g.id), group: true }];
  const seen = new Set();
  return (to || recipients()).map((c) => ({ chat: String(c.telegramId) })).filter((x) => x.chat && !seen.has(x.chat) && seen.add(x.chat));
}
async function post(text, { rows = [], silent = false, to = null, reply = null } = {}) {
  if (!telegramEnabled) return [];
  const out = [];
  const extra = { disable_web_page_preview: true, disable_notification: silent, ...(rows.length ? { reply_markup: inlineKeyboard(rows) } : {}) };
  const go = async (p) => {
    const quote = reply?.find((m) => m.chat === p.chat);
    const m = await sendMessage(p.chat, fit(text), { ...extra, ...(quote ? { reply_to_message_id: quote.id, allow_sending_without_reply: true } : {}) });
    out.push({ chat: p.chat, id: m?.message_id || null });
  };
  for (const p of places(to)) {
    try { await go(p); } catch (err) {
      console.error('AI dispatcher: Telegram message not sent:', err.message);
      // Из группы бота убрали — пишем лично, чтобы решение не потерялось
      if (p.group) for (const c of recipients()) await go({ chat: String(c.telegramId) }).catch(() => null);
    }
  }
  return out;
}

const openRow = (row) => {
  if (!config.staff?.url) return [];
  const open = row.chat_key ? `chat:${row.chat_key}` : '';
  return [{ text: 'Открыть', url: open ? `${config.staff.url}/?open=${encodeURIComponent(open)}` : `${config.staff.url}/#pult` }];
};
const toClient = (row) => { const o = parse(row.option, {}); return row.trust === 'ask_staff' || o.staff ? 'Сотруднику уйдёт' : 'Клиенту уйдёт'; };

/** Другие варианты с последствиями: видны сразу, выбираются цифрой */
const altLines = (row) => (parse(row.option, {}).alts || []).map((a, i) => `${i + 1}. ${h(big(clip(a.label, 200)))}${a.effect ? ` – <i>${h(clip(a.effect, 120))}</i>` : ''}`);
/** Текст решения: что произошло, что проверил Аналитик, что предлагает и почему. Одинаковый в вопросе и в итоге */
function body(row, title) {
  const src = checkedOf(row).src;
  const ask = row.state === 'ask' ? altLines(row) : [];
  return [`${title} <b>${h(big(row.decision))}</b>`, `\n${h(clip(row.title, 200))}`, row.story ? `\n<b>Что произошло:</b> ${h(row.story)}` : '', src.length ? `\n<b>Аналитик проверил:</b> ${h(src.join(', '))}` : '', row.because ? `\n<b>На основании:</b> ${h(String(row.because).slice(0, 1400))}` : '', row.words ? `\n<b>${toClient(row)}:</b> «${h(clip(row.words, 700))}»` : '', ask.length ? `\n<b>Другие варианты:</b>\n${ask.join('\n')}` : ''].filter(Boolean).join('\n');
}
function askRows(row) {
  const always = TRUST[row.trust]?.risk === 'always';
  const b = (text, act) => ({ text, callback_data: `dp:${act}:${row.id}` });
  const alts = (parse(row.option, {}).alts || []).map((a, i) => ({ text: `Вариант ${i + 1}`, callback_data: `dp:alt:${row.id}:${i}` }));
  return [[b('✅ Согласен', 'yes'), b('❌ Не согласен', 'no')], ...(alts.length ? [alts] : []), [b('🔎 Мало данных', 'more'), ...(always ? [] : [b('🤖 Дальше решай сам', 'self')])], ...(openRow(row).length ? [openRow(row)] : [])];
}

/** Вопрос владельцу: решение, основание, «Согласны?». Возвращает, скольким ушло */
export async function sendAsk(row, { to = null } = {}) {
  const list = await post(`${body(row, '🤖 Решение:')}\n\nСогласны?`, { rows: askRows(row), to });
  if (list.length) saveTg(row.id, [...sent(row), ...list]);
  return list.length;
}

const URGENT = (row) => ['here', 'trouble'].includes(row.kind) || /^(?:🧪 Проба\. )?На сегодня/.test(row.title);
/** Напоминание — один раз. Дело сегодняшнее — тогда же спрашиваем и других владельцев */
export async function nudge(row) {
  const have = sent(row);
  const list = await post('Напоминаю: жду ответа по этому решению. Без него не сделаю.', { reply: have, to: have.length && !have.some((m) => m.chat.startsWith('-')) ? have.map((m) => ({ telegramId: m.chat })) : null });
  if (URGENT(row)) {
    const more = candidates().filter((c) => c.telegramId && ['owner', 'admin'].includes(c.role) && !have.some((m) => m.chat === String(c.telegramId)));
    if (more.length) await sendAsk(caseById(row.id), { to: more });
  }
  return list.length;
}

const STATE = { done: (r) => `✅ Сделал: ${h(r.result || '')}`, failed: (r) => `⚠️ Не вышло: ${h(r.result || '')}. Попробую иначе`, gone: (r) => `☑️ Ответ уже не нужен: ${h(r.result || 'решилось само')}`, no: () => '❌ Не согласны', more: () => '🔎 Уточняю', undone: () => '↩ Вернул как было', call: () => '', ask: () => '', doing: () => '⏳ Делаю' };
/** Итог в том же сообщении. next — решение, которое выбрали вместо этого */
export async function closeAsk(row, next = null) {
  const last = next || row;
  const o = parse(row.option, {});
  const pick = row.state === 'no' && !next && !/ничего не делать/.test(row.answer || '');
  const rows = pick ? [...(o.alts || []).map((a, i) => [{ text: clip(big(a.label), 60), callback_data: `dp:alt:${row.id}:${i}` }]), [{ text: 'Ничего не делать', callback_data: `dp:none:${row.id}` }]]
    : last.state === 'done' && last.act_id ? [[{ text: '↩ Вернуть как было', callback_data: `dp:undo:${last.id}` }]] : row.state === 'ask' ? askRows(row) : [];
  const tail = pick ? '❌ Не согласны. Выберите, что сделать, или ответьте на это сообщение своими словами.' : [last.answered_by && row.state !== 'gone' ? `${h(last.answered_by)}: ${h(clip(row.answer || last.answer || '', 160))}` : '', next && next.id !== row.id ? `Вместо этого: <b>${h(next.decision)}</b>` : '', STATE[last.state]?.(last) || ''].filter(Boolean).join('\n');
  const text = fit(`${body(row, '🤖 Решение:')}${tail ? `\n\n${tail}` : ''}`);
  for (const m of sent(row)) {
    await tg('editMessageText', { chat_id: m.chat, message_id: m.id, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: { inline_keyboard: rows } }).catch((err) => { if (!/not modified/i.test(err.message)) console.error('AI dispatcher: message not updated:', err.message); });
  }
}

/** Сделал сам за минуту — одним сообщением, без звука */
export async function sayDone(rows) {
  if (!rows.length) return 0;
  const list = rows.filter((r) => r.state === 'done' && !r.answered_by);
  // Решения по ответу владельца он уже видел в своём сообщении, неудачи — в ленте пульта
  markSaid(rows.map((r) => r.id));
  if (!list.length) return 0;
  const text = ['🤖 <b>Решил сам</b>', ...list.map((r) => `• <b>${h(big(r.decision))}</b>\n${h(clip(r.title, 120))}${r.because ? `\n<i>На основании: ${h(clip(r.because, 260))}</i>` : ''}${r.words ? `\n«${h(clip(r.words, 220))}»` : ''}`)].join('\n\n');
  const undo = list.filter((r) => r.act_id).map((r) => [{ text: clip(`↩ Вернуть: ${r.decision}`, 60), callback_data: `dp:undo:${r.id}` }]);
  return (await post(text, { rows: undo, silent: true })).length;
}

/** Человеку нельзя написать самим: просим написать с рабочего телефона. Ссылка приходит на сам телефон, чтобы не ушло с личного */
export async function sendCall(row) {
  const o = parse(row.option, {});
  const url = `https://wa.me/${digits(o.phone)}?text=${encodeURIComponent(o.text)}`;
  let onPhone = false;
  const me = phoneIds().map((id) => digits(String(id).split(/[:@]/)[0])).find((d) => d.length >= 9);
  if (me) {
    try { await lineRequest(true, 'POST', '/send', { to: `${me}@s.whatsapp.net`, text: `Jet Mobility, диспетчер. Напишите, пожалуйста, с этого телефона: ${o.who}.\n${url}` }); onPhone = true; } catch (err) { console.error('AI dispatcher: note to the work phone not sent:', err.message); }
  }
  const text = [`📱 <b>Напишите, пожалуйста, с рабочего телефона: ${h(o.who)}</b>`, `\n${h(clip(row.title, 160))}`, `\nЛичной переписки с этим человеком ещё нет, первым бот писать не может. Ответит – дальше продолжу сам.`, `\n<code>${h(o.text)}</code>`, onPhone ? '\nТекст и ссылка уже в рабочем телефоне, в чате «Вы».' : `\n${h(url)}`].join('\n');
  const list = await post(text, { rows: [[{ text: '✅ Отправлено', callback_data: `dp:sent:${row.id}` }]] });
  if (list.length) saveTg(row.id, [...sent(row), ...list]);
  return list.length;
}

export async function sayReview({ n, summary, bad }) {
  const text = [`🔎 <b>Проверка решений: ${n}, ошибок: ${bad.length}</b>`, h(summary), ...bad.map((m) => `• ${h(big(m.row.decision))}: ${h(m.what)}${m.ask ? ' Такие решения снова буду согласовывать.' : ''}`)].filter(Boolean).join('\n\n');
  return (await post(text, { silent: !bad.length })).length;
}

const ONCE = 'dispatcher:once';
export async function once(key, text) {
  const list = parse(db.getSetting(ONCE), []) || [];
  if (list.includes(key)) return;
  db.setSetting(ONCE, JSON.stringify([...list.slice(-20), key]));
  await post(`🤖 ${h(text)}`);
}

/* ------------------------------------------------------------ Ответы */

/** Отвечать могут владелец, админ, получатели тревог и тот, кому вопрос пришёл лично */
function whoIs(from, row = null) {
  const id = String(from?.id || '');
  const c = id ? candidates().find((x) => x.telegramId === id) : null;
  if (!c) return null;
  return ['owner', 'admin'].includes(c.role) || recipients().some((r) => r.id === c.id) || sent(row).some((m) => m.chat === id) ? c : null;
}
const factsText = (r) => {
  const facts = (r.card?.facts || []).slice(0, 12).map(([k, v]) => `• ${h(k)}: ${h(clip(v, 200))}`);
  const WHO = { client: 'Клиент', assistant: 'Бот', colleague: 'Менеджер' };
  const talk = (r.talk || []).map((m) => `<b>${WHO[m.who] || h(m.who)}</b>, ${h(m.at)}: ${h(clip(m.text, 300))}`);
  const found = (r.checked || []).map(([k, list]) => `<b>${h(k)}</b>\n${list.map((t) => `• ${h(clip(t, 320))}`).join('\n')}`);
  return [facts.length ? `<b>Что известно</b>\n${facts.join('\n')}` : '', talk.length ? `<b>Переписка</b>\n${talk.join('\n')}` : '', ...found, h(r.said)].filter(Boolean).join('\n\n');
};

/** Кнопка dp:<что>:<решение>[:<вариант>] */
export async function deskCallback(query, value) {
  const [act, id, i] = String(value).split(':');
  const row = caseById(id);
  const who = whoIs(query.from, row);
  if (!who || !row) return answerCallback(query);
  // Действие может занять до полуминуты: Telegram ждать не будет, итог покажем в самом сообщении
  await answerCallback(query, { yes: 'Делаю', self: 'Делаю, дальше сам', no: 'Понял', more: 'Собираю', alt: 'Делаю', none: 'Не трогаю', undo: 'Возвращаю', sent: 'Спасибо' }[act] || '').catch(() => null);
  const r = await answerCase(row.id, act, who, { index: Number(i) || 0 });
  if (act === 'more') {
    await post(factsText(r), { to: query.message?.chat && !String(query.message.chat.id).startsWith('-') ? [{ telegramId: query.message.chat.id }] : null, reply: sent(row) });
    await closeAsk(caseById(row.id));
    return undefined;
  }
  await closeAsk(caseById(row.id), r.row && r.row.id !== row.id ? r.row : null);
  // «Вернуть» из сводки: своего сообщения у решения нет
  if (act === 'undo' && !sent(row).length) await post(h(r.said), { to: query.message?.chat && !String(query.message.chat.id).startsWith('-') ? [{ telegramId: query.message.chat.id }] : null });
  return undefined;
}

const NAME = /^\s*\/?\s*(?:диспетч[еи]р|dispatcher|dispetcher)(?![\p{L}])/iu;
const named = (s) => /диспетч|dispatch|dispetch/i.test(String(s || ''));
async function bind(chat, from) {
  if (!whoIs(from)) return false;
  setGroup({ id: String(chat.id), title: chat.title || 'Диспетчер' });
  await sendMessage(chat.id, '🤖 Подключился. Сюда буду писать, что решил сам, и присылать решения на согласование. Ответить можно кнопкой или ответом на сообщение своими словами.');
  return true;
}

/** Сообщение в личке или в группе: ответ на решение своими словами, привязка группы. true — разобрано */
export async function deskMessage(msg) {
  const chat = msg.chat || {};
  const group = ['group', 'supergroup'].includes(chat.type);
  const mine = settings().group?.id;
  if (group && msg.migrate_to_chat_id) { if (String(mine) === String(chat.id)) setGroup({ ...settings().group, id: String(msg.migrate_to_chat_id) }); return false; }
  const text = String(msg.text || '').trim();
  if (!text) return false;
  if (group && (NAME.test(text) || ['dispatcher', 'dispetcher'].includes(parseCommand(text))) && text.length < 40) return bind(chat, msg.from);
  const to = msg.reply_to_message?.message_id;
  const row = to && !text.startsWith('/') ? caseByMessage(chat.id, to) : null;
  if (!row) return false;
  const who = whoIs(msg.from, row);
  if (!who) return false;
  const r = await answerWords(row.id, text.slice(0, 900), who);
  const fresh = caseById(row.id);
  await closeAsk(fresh, r.row && r.row.id !== row.id ? r.row : null);
  await sendMessage(chat.id, h(r.said), { reply_to_message_id: msg.message_id, allow_sending_without_reply: true }).catch(() => null);
  return true;
}
/** Бота добавили в группу с названием «Диспетчер» — привязываем сами; убрали — пишем лично. true — это наша группа */
export async function deskMember(update) {
  if (!['group', 'supergroup'].includes(update.chat?.type)) return false;
  const inside = ['member', 'administrator'].includes(update.new_chat_member?.status);
  if (!inside) { if (String(settings().group?.id) === String(update.chat.id)) setGroup(null); return false; }
  if (!named(update.chat.title) || String(settings().group?.id) === String(update.chat.id)) return String(settings().group?.id) === String(update.chat.id);
  return bind(update.chat, update.from);
}
