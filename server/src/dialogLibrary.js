/**
 * ============================================================================
 * 💬 Библиотека диалогов клиентского бота (решение владельца 30.12, авиационная система)
 * ============================================================================
 *  - Случаи из настоящих диалогов без личных данных лежат в test/fixtures/dialogs.json. GitHub проверяет их на каждую
 *    правку кода (test/dialogLibrary.test.js), и версия, которая снова так ошибётся, не выкатится. Целые разговоры
 *    с заглушкой ИИ — test/botDialogue.test.js.
 *  - Счёт ошибок по неделям для «Настройки → 🧠 Обучение → Клиентский бот»: сколько диалогов ИИ-Продажник отметил
 *    ошибкой бота, и что из этого код видит сам: повтор, приветствие посреди разговора, не тот язык.
 *  - Цель: меньше 10 диалогов с ошибкой из 100 две полные недели подряд. После этого начинаем автоматическое оформление.
 * Клиентам и в группы отсюда ничего не отправляется.
 * ============================================================================
 */
import { saysAccident } from './accidentTalk.js';
import { dayFlaws } from './daySpeak.js';
import { depositFlaws } from './depositRule.js';
import { zoneFlaws } from './deliveryZone.js';
import { asksChange } from './rentChange.js';
import { notOurAsk } from './requestFollowup.js';
import { numberIsChoice } from './channels/wabot.js';
import { agreesTo, numberOf } from './answerWords.js';
import * as db from './db.js';
import { alike, bare, draftWords, languageTalk, latinWords, scriptOf, withoutGreeting, SAME_SHARE, TALK_MS } from './botOutgoing.js';
import { chooseModel } from './botPick.js';
import { hasTime, joinWhen, whenForClient } from './botWhen.js';
import { askedAgain, saysNotUnderstood, stumblesSince } from './botStumbles.js';
import { handoffAnswer } from './botHandoff.js';
import { weekOf } from './errorLog.js';
import { GUARD_DEFAULTS, textHit, repeatHit, missedMessages } from './botGuard.js';

export const DIALOG_FAULTS = ['repeat', 'hello', 'language'];
/** Диалогов с ошибкой на 100: ниже — разговору можно доверять */
export const GOAL = 10;
export const GOAL_WEEKS = 2;
// Меньше 15 диалогов за неделю — доля ничего не говорит
const ENOUGH = 15;
const WEEKS = 9;
const DAY_MS = 86400000;

/* ------------------------------------------------ Что код видит в переписке */

/**
 * Ошибки бота в переписке: ['repeat', 'hello', 'language'] (каждая — один раз). messages — по порядку:
 * [{ who, text, at, auto, media }]; lang — язык чата; names — названия моделей (их пишут латиницей на всех языках)
 */
export function faultsOf(messages, lang, names = []) {
  const found = new Set();
  const allowed = latinWords(names, messages.filter((m) => m.who === 'client').map((m) => m.text));
  const said = [];
  let last = null;   // на каком языке клиент написал последнее сообщение
  for (const m of messages) {
    if (m.who === 'client' && !String(m.text || '').startsWith('🔘')) last = scriptOf(m.text) || last;
    if (m.who !== 'bot') continue;
    if (languageTalk(m.text)) continue;   // «Choose your language» — ещё не разговор
    const at = Date.parse(m.at) || 0;
    const talk = said.filter((x) => at - x.at < TALK_MS);
    // Напоминания, подписи к фото и короткие «Готово» повторяться могут
    if (!m.auto && !m.media && bare(m.text).length >= 12) {
      const long = bare(m.text).length >= 40;
      if (talk.some((x) => (long || at - x.at < 90000) && !x.media && alike(x.text, m.text) >= SAME_SHARE)) found.add('repeat');
      if (talk.length && withoutGreeting(m.text) !== m.text) found.add('hello');
      // Язык чата могли сменить позже — ошибка, только если ответ не на языке чата и не на языке последнего сообщения клиента
      const langs = [...new Set([lang, last].filter(Boolean))];
      if (langs.length && langs.every((l) => draftWords(m.text, l, allowed))) found.add('language');
    }
    said.push({ text: m.text, at, media: m.media });
  }
  return DIALOG_FAULTS.filter((f) => found.has(f));
}

/* ------------------------------------------------ Случаи из библиотеки */

/** Как нынешний код решает случай из библиотеки. Ответ сравнивают с c.want (test/dialogLibrary.test.js) */
export function solve(c) {
  switch (c.rule) {
    case 'faults': return faultsOf(c.messages.map((m, i) => ({ at: new Date(Date.UTC(2026, 11, 1) + i * 20000).toISOString(), ...m })), c.lang, c.names);
    case 'draft': return draftWords(c.text, c.lang, latinWords(c.names || [], c.client || []));
    case 'greeting': return withoutGreeting(c.text);
    // Дни, которые бот не может обещать: календарь не подтвердил или офис закрыт
    case 'days': return dayFlaws(c.text, { change: c.change || null, now: Date.parse(c.now), off: (d) => (c.off || []).includes(d) }).map((f) => `${f.day} ${f.why}`);
    case 'deposit': return depositFlaws(c.text, { client: c.client || '', before: c.before || '' })[0]?.why || null;
    case 'zone': return zoneFlaws(c.text, { client: c.client || '', before: c.before || '' })[0]?.why || null;
    case 'change': return asksChange(c.text);
    // «Аренда ещё актуальна?» — только когда ход за клиентом; номер — выбор, только если список уже был показан
    case 'relevance': return notOurAsk(c);
    case 'number': return numberIsChoice(c.text, c.sent, c.shown);
    // Ответ под карточкой или комбо: номер варианта, 'yes' — согласие словами или просьба реквизитов, null — разбирает ИИ
    case 'confirm': return numberOf(c.text) ?? (agreesTo(c.text) ? 'yes' : null);
    case 'pick': { const r = chooseModel(c); return r?.ask ? { ask: r.ask } : r?.model || null; }
    case 'when': return whenForClient(c, c.lang, latinWords(c.names || [], c.own || ''));
    case 'join': return joinWhen(c.before, c.now);
    case 'time': return hasTime(c.text);
    case 'answer': return handoffAnswer(c.text);
    case 'not_understood': return saysNotUnderstood(c.text);
    case 'again': return askedAgain(c.text, c.messages.map((m, i) => ({ at: new Date(Date.now() - i * 30000).toISOString(), ...m })));
    // Охранник: останавливать ли бота на этом сообщении (texts — что клиент написал за час) и на что клиенту не ответили
    case 'guard': return (textHit(c.text, GUARD_DEFAULTS) || repeatHit(c.texts || [c.text], c.text, GUARD_DEFAULTS))?.reason || null;
    // Авария: отвечает код, без торга и обещаний (accidentTalk.js); «accident insurance» и «без аварий» — не авария
    case 'accident': return saysAccident(c.text);
    case 'missed': return missedMessages(c.messages, c.stopped).map((m) => m.text);
    default: throw new Error(`unknown rule ${c.rule}`);
  }
}

/* ------------------------------------------------ По неделям */

let Q = null;
const q = () => Q || (Q = {
  verdicts: db.raw.prepare(`SELECT v.chat_key, v.bot_error, v.reason, v.upto, c.name, c.channel, c.address FROM dialog_verdicts v
    LEFT JOIN bot_chats c ON c.chat_key = v.chat_key WHERE v.upto >= ? AND v.outcome != 'other' ORDER BY v.upto DESC`),
  messages: db.raw.prepare(`SELECT chat_key, who, text, media, auto, at FROM bot_messages WHERE at >= ? AND deleted_at IS NULL ORDER BY id`),
  models: db.raw.prepare('SELECT model FROM catalog_models')
});

/**
 * { goal, weeks: [{ week, dialogs, wrong, per100, faults: { repeat, hello, language }, called }], good — полных недель подряд
 * лучше цели, ready, last: [{ at, key, name, text }] }. Недели — от новой к старой; первая ещё идёт
 */
export function dialogErrors(now = Date.now(), weeks = WEEKS) {
  const current = weekOf(new Date(now).toISOString());
  const since = new Date(Date.parse(`${current}T00:00:00Z`) - 7 * 3600000 - (weeks - 1) * 7 * DAY_MS).toISOString();
  const map = new Map();
  const at = (iso) => {
    const w = weekOf(iso);
    if (!map.has(w)) map.set(w, { week: w, dialogs: 0, wrong: 0, faults: Object.fromEntries(DIALOG_FAULTS.map((f) => [f, 0])), called: 0 });
    return map.get(w);
  };
  const rows = q().verdicts.all(since);
  for (const v of rows) { const w = at(v.upto); w.dialogs += 1; if (v.bot_error) w.wrong += 1; }
  let names = [];
  try { names = q().models.all().map((r) => r.model); } catch { /* каталога ещё нет */ }
  const talks = new Map();
  for (const m of q().messages.all(since)) {
    const k = `${m.chat_key}|${weekOf(m.at)}`;
    if (!talks.has(k)) talks.set(k, []);
    talks.get(k).push(m);
  }
  for (const [k, list] of talks) {
    if (!list.some((m) => m.who === 'client')) continue;
    const faults = faultsOf(list, db.getChatLanguage(k.slice(0, k.lastIndexOf('|'))), names);
    for (const f of faults) at(list[0].at).faults[f] += 1;
  }
  for (const s of stumblesSince(since)) if (s.called) at(s.at).called += 1;
  const list = [...map.values()].sort((a, b) => b.week.localeCompare(a.week))
    .map((w) => ({ ...w, per100: w.dialogs >= ENOUGH ? Math.round((100 * w.wrong) / w.dialogs) : null }));
  // Диалоги начали разбирать не сразу: недели до этого — без долей, их не показываем
  while (list.length > 1 && !list.at(-1).dialogs) list.pop();
  let good = 0;
  for (const w of list.filter((x) => x.week < current)) { if (w.per100 === null || w.per100 >= GOAL) break; good += 1; }
  return {
    goal: GOAL, goalWeeks: GOAL_WEEKS, current, weeks: list, good, ready: good >= GOAL_WEEKS,
    last: rows.filter((v) => v.bot_error).slice(0, 12).map((v) => ({ at: v.upto, key: v.chat_key, name: v.name || '', channel: v.channel || '', text: v.bot_error }))
  };
}
