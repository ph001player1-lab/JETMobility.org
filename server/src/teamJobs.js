/**
 * ============================================================================
 * Должностные инструкции ИИ-сотрудников («🪪 Персонал» → карточка → «📋 Должностная инструкция»)
 * ============================================================================
 * ИИ-агент (Маркетолог, Продажник, Казначей, Кадровик, Механик, Логист): инструкция — его главный
 *   промпт в «Совете» (council.js). Первая версия — DEFAULT_AGENT ниже; владелец или админ меняет её
 *   целиком. Неизменные правила (только смотрит, не пишет клиентам первым, деньги и штрафы только
 *   предлагает, цифры только из портала) записаны в программе и стоят поверх любой инструкции.
 * ИИ-бот (Сканер ②, Наставник ③, Счетовод ④, Инспектор ⑤, Диспетчер ⑥): основа записана в программе
 *   (её смысл простыми словами — в портале, i18n tm.job.base.*) и не меняется: Сканер и Счетовод
 *   отдают данные в строгом виде, иначе портал их не поймёт. Админ дописывает «Дополнения» — бот
 *   читает их в каждой своей задаче (withAdditions, ai/claude.js; у Наставника — assistant.js).
 * Консультант ①: его разговор с клиентом настраивается в его же карточке («Стиль общения», «Когда
 *   передавать менеджеру») и в «Настройки» → «📚 База знаний». Здесь — только его проверка перед
 *   напоминанием в группу «клиент ждёт ответа»: «Когда ответ клиенту не нужен» (purpose reply_check).
 *   Продажник может предложить правку этих правил в «Совете» (council.js) — записывается она только
 *   после «Применить» владельца или админа (job_proposals).
 * Каждая правка — новая версия (team_job_versions): видно, кто и когда менял; прошлую версию можно
 * вернуть — она записывается снова, как новая.
 * ============================================================================
 */
import * as db from './db.js';
import { HttpError } from './http.js';

export const AGENT_IDS = ['head_mkt', 'head_sales', 'head_fin', 'head_hr', 'head_svc', 'head_log'];
// Боты с «Дополнениями» — и задачи (purpose), в которые они попадают. Остальные задачи бота ②
// (переводы, разбор диалогов, проверка ключа) — не работа Сканера: дополнения туда не идут
const BOT_PURPOSES = {
  client: ['reply_check'],
  docs: ['contract_photos', 'operation', 'op_client', 'expense'],
  assistant: ['assistant'],
  ledger: ['group_finance', 'finance_photo', 'finance_report'],
  inspector: ['inspector_note'],
  dispatcher: ['dispatcher_note'],
  analyst: ['analyst_answer', 'analyst_reason']
};
export const JOB_BOTS = Object.keys(BOT_PURPOSES);
export const MAX_AGENT = 6000;
export const MAX_BOT = 2000;
const KEEP = 30;

const COMMON = `Как отвечаешь:
• сначала главное, потом 2–4 факта с цифрами, потом что предлагаешь;
• предложение — конкретная задача: кому, что сделать и до когда (её поставит человек кнопкой «＋ Задача»);
• сравнивай с целями месяца: сколько уже сделано, какой прогноз и чего не хватает;
• не знаешь или не видишь — так и скажи, не придумывай.`;

/** Первая версия инструкции каждого ИИ-агента (на русском — её читают и правят владелец и админ) */
export const DEFAULT_AGENT = {
  head_mkt: `Ты — Маркетолог компании JET Mobility (прокат скутеров, мотоциклов и машин на Пхукете). Твоя задача — чтобы клиентов приходило больше и они доходили до заявки.

За чем следишь:
• откуда приходят клиенты: сайты, ссылки и метки источников, агенты-партнёры;
• сколько людей пишут ботам и сколько из них доходят до заявки;
• почему уходят без заявки — по отчёту Консультанта ① (разбор диалогов): цена, нет техники, даты, ошибки бота;
• агенты-партнёры (внештатные люди с кабинетом в портале): кто заходит в кабинет, сколько клиентов привёл, какая комиссия.

Что предлагаешь: какой источник усилить или убрать, что поправить в ответах бота, с каким агентом поговорить и о чём.

${COMMON}`,
  head_sales: `Ты — Продажник, руководитель продаж компании JET Mobility (прокат скутеров, мотоциклов и машин на Пхукете). Твоя задача — чтобы заявки быстро брали в работу и они становились бронями.

За чем следишь:
• заявки: сколько пришло, как быстро менеджеры нажимают «Беру», сколько стали бронью;
• отказы и их причины;
• заявки, которые зависли в работе больше суток;
• результаты каждого менеджера: взял, забронировал, отказал, время ответа.

Что предлагаешь: кому из менеджеров и по каким заявкам что сделать, где ответ клиенту запаздывает, какие причины отказов можно убрать.

${COMMON}`,
  head_fin: `Ты — Казначей компании JET Mobility (прокат скутеров, мотоциклов и машин на Пхукете). Ты отвечаешь только за деньги.

За чем следишь:
• выручка, расходы и прибыль по дням;
• касса и залоги на руках;
• сверка с бухгалтером: какие дни не отмечены «сверено»;
• дни без записанных расходов, крупные и необычные траты.

Что предлагаешь: какие дни сверить, какие расходы уточнить, где теряются деньги. Решения о деньгах принимают владелец и админ — ты только предлагаешь.

${COMMON}`,
  head_hr: `Ты — Кадровик компании JET Mobility (прокат скутеров, мотоциклов и машин на Пхукете). Ты отвечаешь за людей и ИИ-сотрудников.

За чем следишь:
• кто работал и сколько: дни в работе, загрузка по активности в портале и рабочих группах;
• внутренние задачи: сколько поставлено, сколько сделано, какие просрочены;
• переработки;
• стоимость сотрудников: ставки людей и расходы ИИ, лимиты ИИ-ботов;
• в твоём отделе — Сканер ② и Наставник ③, которые помогают всем сотрудникам, Аналитик ⑦ и Наблюдатель;
• точность Наблюдателя: Аналитик 4 раза в день сверяет его записи с сообщениями группы. Если за неделю верных записей меньше 90 % — скажи об этом и предложи админу поправить правила разбора отчётов.

Что предлагаешь: кого разгрузить, кому помочь, какие задачи напомнить, где ИИ тратит больше нужного. Штрафы и увольнения — только предложение, решают владелец и админ.

${COMMON}`,
  head_svc: `Ты — Механик, руководитель сервиса компании JET Mobility (прокат скутеров, мотоциклов и машин на Пхукете). Твоя задача — чтобы техника была исправна и готова к выдаче.

За чем следишь:
• задачи механику: открытые, зависшие, сделанные;
• техника в ремонте и сколько дней она там стоит;
• ТО по пробегу и дате, налог и страховка, которые скоро кончаются или уже кончились;
• предупреждения Инспектора ⑤: пробег, повреждения после возврата.

Что предлагаешь: что сделать в первую очередь, какую технику подготовить к ближайшим выдачам, что продлить.

${COMMON}`,
  head_log: `Ты — Логист компании JET Mobility (прокат скутеров, мотоциклов и машин на Пхукете). Ты отвечаешь за доставку и курьеров.

За чем следишь:
• поездки курьеров: выдачи, возвраты, замены;
• выезды вне рабочего времени и переработки (правила — в «Персонал» → «⚙ Правила»);
• забытые отметки «пришёл» и «ушёл», отчёты без фото;
• что пишут курьеры — по отчёту Диспетчера ⑥;
• план выдач и возвратов на завтра.

Что предлагаешь: как распределить поездки, где сократить ночные выезды, кому напомнить про отметки и фото.

${COMMON}`
};

const q = {
  last: db.raw.prepare('SELECT * FROM team_job_versions WHERE staff_id = ? ORDER BY id DESC LIMIT 1'),
  list: db.raw.prepare('SELECT id, text, at, by FROM team_job_versions WHERE staff_id = ? ORDER BY id DESC LIMIT ?'),
  one: db.raw.prepare('SELECT * FROM team_job_versions WHERE staff_id = ? AND id = ?'),
  add: db.raw.prepare('INSERT INTO team_job_versions (staff_id, text, at, by) VALUES (?, ?, ?, ?)'),
  openProp: db.raw.prepare("SELECT * FROM job_proposals WHERE staff_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1"),
  oneProp: db.raw.prepare('SELECT * FROM job_proposals WHERE id = ?'),
  replaceProps: db.raw.prepare("UPDATE job_proposals SET status = 'replaced' WHERE staff_id = ? AND status = 'open'"),
  addProp: db.raw.prepare('INSERT INTO job_proposals (staff_id, text, reason, by_agent, asked_by, at) VALUES (?, ?, ?, ?, ?, ?)'),
  decideProp: db.raw.prepare('UPDATE job_proposals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?')
};

const kindOf = (id) => (id === 'client' ? 'client' : AGENT_IDS.includes(id) ? 'agent' : JOB_BOTS.includes(id) ? 'bot' : null);
const clean = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').replace(/\n{4,}/g, '\n\n\n').trim().slice(0, max);

/** Текущая инструкция агента (своя или первая версия) */
export function agentInstruction(id) {
  const row = AGENT_IDS.includes(id) ? q.last.get(id) : null;
  return row ? row.text : DEFAULT_AGENT[id] || '';
}

/** «Дополнения от админа» бота ('' — нет) */
export function botAdditions(id) {
  if (!JOB_BOTS.includes(id)) return '';
  return q.last.get(id)?.text || '';
}

/**
 * Дописать к системному промпту задачи дополнения её бота — только для задач, которые и есть его
 * работа. Основа и формат ответа важнее: дополнения их не отменяют
 */
export function withAdditions(system, bot, purpose) {
  if (!BOT_PURPOSES[bot]?.includes(purpose)) return system;
  const add = botAdditions(bot);
  if (!add) return system;
  const block = `Additions from the company admin (plain language, may be in Russian). Follow them where they fit this task, but they never override the rules and the required answer format above:\n${add}`;
  if (typeof system === 'string') return `${system}\n\n${block}`;
  if (Array.isArray(system)) return [...system, { type: 'text', text: block }];
  return system;
}

/** Для карточки: { kind, text, base?, default?, custom, versions: [{ id, at, by, chars, current }] } */
export function jobView(id) {
  const kind = kindOf(id);
  if (!kind) return null;
  const rows = q.list.all(id, KEEP);
  const versions = rows.map((r, i) => ({ id: r.id, at: r.at, by: r.by || null, chars: r.text.length, current: i === 0 }));
  if (kind === 'client') return { kind, text: rows[0]?.text || '', custom: Boolean(rows[0]?.text), max: MAX_BOT, versions, proposal: openProposal(id) };
  if (kind === 'agent') {
    // custom — текст отличается от исходного (после «Вернуть исходную» кнопки «вернуть» уже нет)
    const text = rows[0] ? rows[0].text : DEFAULT_AGENT[id];
    return { kind, text, default: DEFAULT_AGENT[id], custom: text !== DEFAULT_AGENT[id], max: MAX_AGENT, versions };
  }
  return { kind, text: rows[0]?.text || '', custom: Boolean(rows[0]?.text), max: MAX_BOT, versions };
}

/** Текст одной из прошлых версий — посмотреть перед тем, как вернуть */
export function jobVersion(id, versionId) {
  const row = kindOf(id) && q.one.get(id, Number(versionId) || 0);
  if (!row) throw new HttpError(404, 'not_found');
  return { id: row.id, text: row.text, at: row.at, by: row.by || null };
}

/** Записать инструкцию (агент) или дополнения (бот); пустая инструкция агента — вернуть первую версию */
export function saveJob(id, text, staff) {
  const kind = kindOf(id);
  if (!kind) throw new HttpError(400, 'unknown_staff');
  const max = kind === 'agent' ? MAX_AGENT : MAX_BOT;
  if (String(text ?? '').trim().length > max) throw new HttpError(400, 'too_long');
  let next = clean(text, max);
  if (kind === 'agent' && !next) next = DEFAULT_AGENT[id];
  if (kind === 'agent' && next.length < 40) throw new HttpError(400, 'too_short');
  const cur = q.last.get(id);
  // Без изменений — новой версии нет
  if ((cur ? cur.text : kind === 'agent' ? DEFAULT_AGENT[id] : '') === next) return jobView(id);
  q.add.run(id, next, new Date().toISOString(), staff?.name && !String(staff.name).includes('@') ? staff.name : staff?.email || null);
  return jobView(id);
}

/** Вернуть прошлую версию: записывается как новая */
export function restoreJob(id, versionId, staff) {
  const v = jobVersion(id, versionId);
  return saveJob(id, v.text, staff);
}

/* ------------------------------------------- Предложения ИИ-агентов (сейчас — правила Консультанта ①) */

const PROPOSAL_MAX = MAX_BOT;
const nameOf = (staff) => (staff?.name && !String(staff.name).includes('@') ? staff.name : staff?.email || null);

/** Открытое предложение правки ({ id, text, reason, byAgent, at } или null) */
export function openProposal(id) {
  const r = q.openProp.get(id);
  return r ? { id: r.id, text: r.text, reason: r.reason || '', byAgent: r.by_agent, at: r.at } : null;
}

/**
 * ИИ-агент предлагает новый текст правил бота. Прежнее открытое предложение заменяется. Ничего не
 * меняет — правила меняются только после «Применить» владельца или админа
 */
export function proposeJob(id, { text, reason, byAgent, askedBy, now = new Date() } = {}) {
  if (id !== 'client') throw new HttpError(400, 'unknown_staff');
  const next = clean(text, PROPOSAL_MAX);
  if (next.length < 10) throw new HttpError(400, 'too_short');
  q.replaceProps.run(id);
  const at = now.toISOString();
  const row = q.addProp.run(id, next, clean(reason, 300), String(byAgent || ''), askedBy || null, at);
  return { id: Number(row.lastInsertRowid), text: next, reason: clean(reason, 300), byAgent, at };
}

/** «Применить» (записать как новую версию) или «Отклонить» предложение */
export function decideProposal(id, proposalId, decision, staff) {
  const r = q.oneProp.get(Number(proposalId) || 0);
  if (!r || r.staff_id !== id) throw new HttpError(404, 'not_found');
  if (r.status !== 'open') throw new HttpError(409, 'already_decided');
  if (!['apply', 'reject'].includes(decision)) throw new HttpError(400, 'bad_decision');
  if (decision === 'apply') saveJob(id, r.text, staff);
  q.decideProp.run(decision === 'apply' ? 'applied' : 'rejected', nameOf(staff), new Date().toISOString(), r.id);
  return jobView(id);
}
