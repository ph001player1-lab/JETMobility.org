/**
 * «🎯 Техника продаж» клиентского бота (карточка «Консультант» во вкладке «Персонал»).
 *
 * Текст владельца: как бот ведёт клиента к брони и когда зовёт менеджера. Цель — меньше
 * времени менеджера на клиента и больше броней из начатых разговоров. Текст идёт в запрос ИИ
 * (botAi.js) вместо прежнего списка «Когда передавать менеджеру».
 *
 * Каждая правка — новая версия в team_job_versions (как инструкции ИИ-агентов): видно, кто и
 * когда менял. Пустой текст — «Вернуть стандартный». Стандартный текст меняется вместе с кодом:
 * у кого своей версии нет, подхватывается новый.
 *
 * Жёсткие границы — в коде (botHandoff.js), не в этом тексте: сразу к менеджеру бот передаёт
 * только просьбу о человеке, вопрос по текущей аренде или брони и жалобу; остальное — только
 * после «да» клиента.
 */
import * as db from './db.js';
import { HttpError } from './http.js';

const VERSIONS_ID = 'bot:client:sales';
// Прежний список «Когда передавать менеджеру» (до 18.12.2026): если владелец его правил — дописываем в технику
const OLD_HANDOFF_KEY = 'bots.client.handoff';

export const SALES_DEFAULT = `Цель: клиент бронирует прямо в этом чате, а менеджер тратит на него как можно меньше времени. Почти на все вопросы отвечаешь сам.

1. Выясни, что нужно: тип техники и даты. Пожелания (бюджет, вдвоём, багаж, дальние поездки, опыт) спрашивай, только если это помогает выбрать. Один вопрос за сообщение.
2. Тип и даты известны — покажи 2–3 свободных варианта с суммой за весь срок (сумму и залог даёт система). Сначала те, что лучше подходят клиенту; при прочих равных — дешевле.
3. Нужной модели нет на эти даты — сразу предложи ближайшие похожие свободные. Похожих нет — другой тип техники или другие даты.
4. Возражения:
   - «дорого», «есть дешевле?», бюджет не подходит — сразу модели дешевле на те же даты;
   - большой залог — модели с залогом меньше;
   - много ездить, дальняя поездка — безлимитный пробег за 2 000 ฿ на весь срок.
5. Клиент сомневается после цены («подумаю», «дороговато») — спроси: «Подобрать варианты выгоднее?». Если клиент просто замолчал, система сама спросит это один раз позже — только тех, кто писал сам.
6. Клиент торгуется, а варианты дешевле ему не подходят — предложи: «Могу передать менеджеру — он лично обсудит с вами цену. Передать?». Скидку сам не обещай. Клиент согласился — заявка уходит с пометкой «💸 Торг».
7. Не знаешь точного ответа (этого нет в фактах) — не выдумывай и не зови менеджера сразу. Скажи, что хочешь ответить точно и уточнишь у менеджера: он ответит, когда будет оформлять заявку. И в том же сообщении продолжи вопросом, который ведёт к брони. Вопрос попадёт в заявку.
8. Каждый ответ заканчивай вопросом, который ведёт к брони: даты, выбор модели, доставка или самовывоз.
9. Клиент выбрал модель — сразу к оформлению заявки, без лишних вопросов.
10. Сразу к менеджеру — только когда:
   - клиент сам просит менеджера или человека;
   - вопрос по его текущей аренде или брони: ДТП, поломка, полиция, продление, отмена, оплата, возврат денег, залог;
   - жалоба.
   Всё остальное отвечай сам — даже если клиент уже общается с менеджером.

Говори честно: не придумывай причин вроде «сегодня вносили изменения».`;

const q = {
  openProp: db.raw.prepare("SELECT * FROM job_proposals WHERE staff_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1"),
  oneProp: db.raw.prepare('SELECT * FROM job_proposals WHERE id = ?'),
  replaceProps: db.raw.prepare("UPDATE job_proposals SET status = 'replaced' WHERE staff_id = ? AND status = 'open'"),
  addProp: db.raw.prepare('INSERT INTO job_proposals (staff_id, text, reason, by_agent, asked_by, at) VALUES (?, ?, ?, ?, ?, ?)'),
  decideProp: db.raw.prepare('UPDATE job_proposals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?'),
  last: db.raw.prepare('SELECT id, text, at, by FROM team_job_versions WHERE staff_id = ? ORDER BY id DESC LIMIT 1'),
  list: db.raw.prepare('SELECT id, text, at, by FROM team_job_versions WHERE staff_id = ? ORDER BY id DESC LIMIT ?'),
  add: db.raw.prepare('INSERT INTO team_job_versions (staff_id, text, at, by) VALUES (?, ?, ?, ?)')
};

/** Старый список владельца «Когда передавать менеджеру» — дописка к стандартной технике */
function legacyText() {
  const old = String(db.getSetting(OLD_HANDOFF_KEY) || '').trim();
  return old ? `${SALES_DEFAULT}\n\nИз прежнего списка «Когда передавать менеджеру»:\n${old}` : '';
}

/** Текущая техника продаж: { text, custom } — своя версия владельца или стандартная */
export function salesTechnique() {
  const last = q.last.get(VERSIONS_ID);
  if (last) return last.text.trim() ? { text: last.text, custom: true } : { text: SALES_DEFAULT, custom: false };
  const legacy = legacyText();
  return legacy ? { text: legacy, custom: true } : { text: SALES_DEFAULT, custom: false };
}

/** Текст для запроса ИИ */
export const salesText = () => salesTechnique().text;

/**
 * Сохранить технику: пусто или как стандартная — «вернуть стандартный». Та же, что сейчас, —
 * без новой версии. Ответ: true — записана новая версия.
 */
export function saveSalesTechnique(text, by = null) {
  let value = String(text ?? '').replace(/\r\n/g, '\n').slice(0, 20000);
  if (!value.trim() || value.trim() === SALES_DEFAULT.trim()) value = '';
  const now = salesTechnique();
  if ((value || SALES_DEFAULT).trim() === now.text.trim() && Boolean(value) === now.custom) return false;
  q.add.run(VERSIONS_ID, value, new Date().toISOString(), by ? String(by).slice(0, 120) : null);
  return true;
}

/** Журнал правок: кто и когда (последние сверху); reset — вернули стандартный */
export function salesVersions(limit = 20) {
  return q.list.all(VERSIONS_ID, limit).map((v) => ({ id: v.id, at: v.at, by: v.by, reset: !v.text.trim(), length: v.text.length }));
}

/* ------------------------------------- Предложение Продажника (раз в неделю или по просьбе в «Совете») */

const MAX_TEXT = 20000;
const clean = (s, max) => String(s ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const nameOf = (staff) => (staff?.name && !String(staff.name).includes('@') ? staff.name : staff?.email || null);

/** Открытое предложение правки техники ({ id, text, reason, byAgent, askedBy, at } или null) */
export function openSalesProposal() {
  const r = q.openProp.get(VERSIONS_ID);
  return r ? { id: r.id, text: r.text, reason: r.reason || '', byAgent: r.by_agent, askedBy: r.asked_by || null, at: r.at } : null;
}

/**
 * Продажник предлагает новый текст техники. Прежнее открытое предложение заменяется. Техника
 * меняется только после «Принять» владельца или админа. Тот же текст, что сейчас, — не предложение.
 */
export function proposeSales({ text, reason, byAgent = 'head_sales', askedBy = null, now = new Date() } = {}) {
  const next = clean(text, MAX_TEXT);
  if (next.length < 50) throw new HttpError(400, 'too_short');
  if (next === salesTechnique().text.trim()) return null;
  q.replaceProps.run(VERSIONS_ID);
  const at = now.toISOString();
  const why = clean(reason, 600);
  const row = q.addProp.run(VERSIONS_ID, next, why, String(byAgent || 'head_sales'), askedBy || null, at);
  return { id: Number(row.lastInsertRowid), text: next, reason: why, byAgent, askedBy, at };
}

/** «Принять» (новая версия техники) или «Отклонить» предложение Продажника */
export function decideSalesProposal(proposalId, decision, staff) {
  const r = q.oneProp.get(Number(proposalId) || 0);
  if (!r || r.staff_id !== VERSIONS_ID) throw new HttpError(404, 'not_found');
  if (r.status !== 'open') throw new HttpError(409, 'already_decided');
  if (!['apply', 'reject'].includes(decision)) throw new HttpError(400, 'bad_decision');
  const who = nameOf(staff);
  if (decision === 'apply') saveSalesTechnique(r.text, `${who || '?'} (предложение Продажника)`);
  q.decideProp.run(decision === 'apply' ? 'applied' : 'rejected', who, new Date().toISOString(), r.id);
  return openSalesProposal();
}
