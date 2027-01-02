/**
 * Когда клиентский бот передаёт разговор менеджеру — проверка в коде, не только в тексте для ИИ.
 *
 * Сразу (заявка уходит без вопроса) — только:
 *   - client_asked: клиент сам просит менеджера или человека (слова клиента это подтверждают);
 *   - current_rental: вопрос по его текущей аренде или брони — у клиента есть своя бронь или
 *     открытая заявка, или в словах ДТП, поломка, полиция;
 *   - complaint: жалоба;
 *   - agent: пишет агент или посредник (отель, турдеск) — бронь для своего клиента, цена, техника;
 *   - b2b: предложение о сотрудничестве (не аренда): заявка с меткой «🏢 B2B».
 * Агенту и B2B бот не продаёт и не спрашивает «Передать?»: «Спасибо, передали менеджеру».
 * Остальное (торг, модель «под запросом», что-то ещё) — бот спрашивает «Передать?», и заявка
 * уходит только после «да» клиента. Чего бот не знает — не передаёт вовсе: продолжает разговор,
 * вопрос попадает в заявку и в список «Бот не знал ответа».
 *
 * Журнал: bot_handoffs (каждая передача и предложение), bot_unknown (вопросы без ответа).
 */
import { nearest } from './journal/words.js';
import * as db from './db.js';
import { g } from './groupTexts.js';

export const HANDOFF_REASONS = ['client_asked', 'current_rental', 'complaint', 'agent', 'b2b', 'bargain', 'held', 'other'];
export const NOW_REASONS = ['client_asked', 'current_rental', 'complaint', 'agent', 'b2b'];
// Предложение «Передать?» ждёт ответа клиента столько
export const PENDING_MS = 6 * 3600000;

// Клиент просит человека: менеджер, оператор, живой человек, позвоните
const ASK_HUMAN = /менеджер|оператор|человек|живой|сотрудник|администратор|позвон|созвон|manager|operator|human|real person|a person|someone|staff|call me|phone me|speak to|talk to|ผู้จัดการ|พนักงาน|เจ้าหน้าที่|คุยกับคน|โทรหา|人工|客服|真人|经理|打电话/iu;
// Действующая аренда: беда с техникой или полиция
const URGENT = /дтп|авари|разбил|сломал|слома|поломк|не заводит|не едет|заглох|прокол|спустил|колесо|полици|штраф|эвакуат|украл|угнал|accident|crash|broke|broken|won'?t start|doesn'?t start|not starting|flat tyre|flat tire|puncture|police|(?:traffic|parking|speeding|police|pay|paid|got|get|a|the)\s+(?:a\s+|the\s+)?fines?\b|\bfines?\s+(?:for|from|ticket|of)\b|towed|stolen|อุบัติเหตุ|ชน|รถเสีย|เสีย|สตาร์ทไม่ติด|ยางแบน|ตำรวจ|ถูกขโมย|事故|撞|坏了|爆胎|警察|罚款|被偷/iu;

const YES = /^(да|ага|угу|давай|давайте|передай|передайте|передавай|конечно|хорошо|ок|окей|ok|okay|yes|yeah|yep|yup|sure|please|pls|go ahead|of course|ใช่|ได้|โอเค|ตกลง|เอา|好|好的|是|可以|行|嗯)$/iu;
// Слова согласия своими словами: «Escalate it please», «передай ему», «connect me», «do it», «пусть напишет менеджер»
const YES_PHRASE = /^(?:(?:ну|тогда|да|yes|ok|okay|please|just)\s+)*(?:(?:escalate|forward|transfer|connect|pass)(?:\s+(?:it|me|this|him|us|to|the|a|with|manager|operator|on|please|pls|then|now))*|do (?:it|that|so)(?:\s+(?:please|pls|then|now))*|go for it|let(?:'|’)?s do (?:it|that)|i(?:'|’)?d like that|(?:передай|передайте|передавай|передавайте|переда[её]м|свяжи|свяжите|соедини|соедините|зови|зовите|позови|позовите)(?:\s+(?:меня|нас|это|ему|их|его|вопрос|с|со|менеджеру|менеджера|менеджером|человеку|человека|человеком|пожалуйста|плиз|тогда|сейчас))*|пусть\s+(?:менеджер|он|человек)?\s*(?:напишет|ответит|свяжется|позвонит)(?:\s+(?:мне|нам|менеджер))*)$/iu;
const NO = /^(нет|не надо|не нужно|неа|no|nope|no thanks|not now|later|ไม่|ไม่ต้อง|ไม่เป็นไร|不|不用|不要|算了)$/iu;

const words = (text) => String(text || '').trim().toLowerCase().replace(/[!.,)(?¿¡🙏👍🙂😊]+/gu, ' ').replace(/\s+/g, ' ').trim();

/**
 * Ответ на «Передать?»: 'yes', 'no' или null (другое — разговор идёт дальше).
 * «Да, передайте, пожалуйста» — тоже да: первые слова — согласие, вопроса нет.
 */
export function handoffAnswer(text) {
  const v = words(text);
  if (!v || v.length > 60 || /[?？]/.test(String(text))) return null;
  if (YES.test(v) || NO.test(v)) return YES.test(v) ? 'yes' : 'no';
  const [first, second] = v.split(' ');
  if (NO.test(first) || NO.test(`${first} ${second || ''}`.trim())) return 'no';
  if (YES.test(first) || YES_PHRASE.test(v)) return 'yes';
  return null;
}

export const asksHuman = (text) => ASK_HUMAN.test(String(text || ''));
// Те же слова с опечаткой или с латинской буквой внутри («авaрию», «ававрия», «сломлася», «acident»)
const URGENT_WORDS = ['авария', 'аварию', 'аварии', 'сломался', 'сломалась', 'сломалось', 'accident'];
const CYR = { a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у' };
const urgentTypo = (text) => (String(text).toLowerCase().match(/\p{L}{6,}/gu) || [])
  .map((w) => (/[а-яё]/.test(w) ? w.replace(/[a-z]/g, (c) => CYR[c] || c) : w)).some((w) => nearest(w, URGENT_WORDS, 1));
export const urgentWords = (text) => URGENT.test(String(text || '')) || urgentTypo(text || '');

/**
 * Можно ли передать менеджеру сразу. reason — причина от ИИ; text — сообщение клиента;
 * ownBooking — у клиента есть своя бронь, аренда или открытая заявка; pending — клиент уже
 * видел «Передать?»; button — клиент нажал «Позвать менеджера».
 * Ответ: 'now' — сразу, 'offer' — сначала спросить клиента.
 */
export function handoffGate({ reason, text = '', ownBooking = false, pending = false, button = false } = {}) {
  if (button || pending) return 'now';
  if (reason === 'client_asked') return asksHuman(text) ? 'now' : 'offer';
  if (reason === 'current_rental') return ownBooking || urgentWords(text) ? 'now' : 'offer';
  if (reason === 'complaint' || reason === 'agent' || reason === 'b2b') return 'now';
  // ИИ не назвал причину, а клиент прямо просит человека или пишет про аварию — тоже сразу
  if (!HANDOFF_REASONS.includes(reason) && (asksHuman(text) || urgentWords(text))) return 'now';
  return 'offer';
}

/** Метка заявки по причине передачи: агент («🤝 Агент») или сотрудничество («🏢 B2B»), иначе клиент (null) */
export const senderOfReason = (reason) => (reason === 'agent' || reason === 'b2b' ? reason : null);

/** Срочность заявки по причине передачи */
export function priorityOf(reason) {
  if (reason === 'current_rental' || reason === 'complaint') return 'urgent';
  if (reason === 'bargain') return 'bargain';
  return 'question';
}

/* -------------------------------------------- «Передать?» ждёт ответа клиента */

const pendingKey = (chatKey) => `bot.pending:${chatKey}`;

/** Бот спросил «Передать?»: причина, заметка для менеджера */
export function setPending(chatKey, { reason, note = '' }, now = Date.now()) {
  db.setSetting(pendingKey(chatKey), JSON.stringify({ reason, note: String(note || '').slice(0, 300), at: new Date(now).toISOString() }));
}

/** Ждёт ли бот ответа на «Передать?» (старше 6 часов — уже нет) */
export function pendingOf(chatKey, now = Date.now()) {
  try {
    const p = JSON.parse(db.getSetting(pendingKey(chatKey)) || 'null');
    return p && now - Date.parse(p.at || 0) < PENDING_MS ? p : null;
  } catch {
    return null;
  }
}

export const clearPending = (chatKey) => db.setSetting(pendingKey(chatKey), '');

const q = {
  handoff: db.raw.prepare('INSERT INTO bot_handoffs (chat_key, reason, asked, outcome, request_id, at) VALUES (?, ?, ?, ?, ?, ?)'),
  unknown: db.raw.prepare('INSERT INTO bot_unknown (chat_key, request_id, question, lang, at) VALUES (?, ?, ?, ?, ?)'),
  unknownLink: db.raw.prepare('UPDATE bot_unknown SET request_id = ? WHERE chat_key = ? AND request_id IS NULL AND at >= ?'),
  unknownOpen: db.raw.prepare('SELECT question FROM bot_unknown WHERE chat_key = ? AND request_id IS NULL AND at >= ? ORDER BY id'),
  stats: db.raw.prepare('SELECT reason, outcome, COUNT(*) n FROM bot_handoffs WHERE at >= ? GROUP BY reason, outcome'),
  unknownCount: db.raw.prepare('SELECT COUNT(*) n FROM bot_unknown WHERE at >= ?'),
  unknownList: db.raw.prepare('SELECT id, chat_key, request_id, question, lang, at FROM bot_unknown WHERE at >= ? ORDER BY id DESC LIMIT ?'),
  handed: db.raw.prepare("SELECT 1 FROM bot_handoffs WHERE chat_key = ? AND outcome IN ('now', 'accepted') AND at >= ? LIMIT 1"),
  passed: db.raw.prepare('SELECT question FROM bot_unknown WHERE chat_key = ? AND request_id IS NOT NULL AND at >= ?'),
  unknownChats: db.raw.prepare('SELECT DISTINCT chat_key FROM bot_unknown WHERE at >= ?')
};

/**
 * Передачи менеджеру с даты since (ISO): сразу (now), спросил «Передать?» (offered),
 * клиент согласился (accepted) или отказался (declined); по причинам — сколько дошло до
 * менеджера (сразу + согласился); unknown — сколько раз бот не знал ответа
 */
export function handoffStats(since) {
  const out = { now: 0, offered: 0, accepted: 0, declined: 0, byReason: {}, unknown: 0 };
  for (const r of q.stats.all(since)) {
    if (r.outcome in out) out[r.outcome] += r.n;
    if (r.outcome === 'now' || r.outcome === 'accepted') out.byReason[r.reason] = (out.byReason[r.reason] || 0) + r.n;
  }
  out.unknown = q.unknownCount.get(since).n;
  return out;
}

/** Вопросы, на которые бот не знал ответа и которые за последние сутки уже ушли менеджеру */
export function passedQuestions(chatKey, now = Date.now()) {
  try { return q.passed.all(String(chatKey), new Date(now - 24 * 3600000).toISOString()).map((r) => r.question); } catch { return []; }
}

/** Вопрос этого клиента уже передан менеджеру за последние сутки — «Передать?» больше не спрашиваем */
export function handedOver(chatKey, now = Date.now()) {
  try { return Boolean(q.handed.get(String(chatKey), new Date(now - 24 * 3600000).toISOString())) || passedQuestions(chatKey, now).length > 0; } catch { return false; }
}

/** Последние вопросы, на которые бот не знал ответа (список в карточке Консультанта и фильтр «Переписок») */
export const unknownQuestions = (since, limit = 30) => q.unknownList.all(since, limit)
  .map((r) => ({ id: r.id, chatKey: r.chat_key, requestId: r.request_id, question: r.question, lang: r.lang, at: r.at }));
export const unknownChatKeys = (since) => new Set(q.unknownChats.all(since).map((r) => r.chat_key));

/**
 * Журнал передач. outcome: 'now' — передал сразу, 'offered' — спросил «Передать?»,
 * 'accepted' — клиент согласился, 'declined' — отказался
 */
export function logHandoff(chatKey, reason, outcome, { asked = false, requestId = null } = {}) {
  try {
    q.handoff.run(String(chatKey), HANDOFF_REASONS.includes(reason) ? reason : 'other', asked ? 1 : 0, outcome, requestId, new Date().toISOString());
  } catch (err) {
    console.error('Hand-off log failed:', err.message);
  }
}

/** Вопрос клиента, на который бот не знал ответа (для списка «Бот не знал ответа» и заявки) */
export function logUnknown(chatKey, question, lang = null) {
  const text = String(question || '').trim().slice(0, 300);
  if (!text) return;
  try {
    q.unknown.run(String(chatKey), null, text, lang, new Date().toISOString());
  } catch (err) {
    console.error('Unknown question log failed:', err.message);
  }
}

/** Заявка создана — вопросы без ответа за последние сутки привязываем к ней */
export function linkUnknown(chatKey, requestId, now = Date.now()) {
  try {
    q.unknownLink.run(Number(requestId), String(chatKey), new Date(now - 24 * 3600000).toISOString());
  } catch (err) {
    console.error('Unknown questions not linked:', err.message);
  }
}

/** Вопросы клиента без ответа за сутки, ещё не попавшие в заявку */
export function unknownFor(chatKey, now = Date.now()) {
  try {
    return q.unknownOpen.all(String(chatKey), new Date(now - 24 * 3600000).toISOString()).map((r) => r.question);
  } catch {
    return [];
  }
}

/** Строка для комментария заявки: «❓ Бот не знал ответа: …» (null — вопросов нет) */
export function questionsLine(questions = []) {
  const list = [...new Set((questions || []).map((x) => String(x || '').trim()).filter(Boolean))].slice(-5);
  return list.length ? g('bot.unknown', { list: list.join(' · ') }) : null;
}

/** Заметка для менеджера + вопросы, на которые бот не знал ответа */
export function noteWithQuestions(note, chatKey) {
  const line = questionsLine(unknownFor(chatKey));
  return [String(note || '').trim(), line].filter(Boolean).join('\n') || null;
}
