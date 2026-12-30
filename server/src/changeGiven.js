/**
 * ============================================================================
 * Сдача клиенту — не расход (решение владельца 30.12)
 * ============================================================================
 * Клиент дал 1 000 $, сдали 910 ฿, а бухгалтер записала приход 973 $ (уже без сдачи) и отдельно расход 910 ฿ «сhange».
 * Сдача вычиталась дважды, прибыль дня выходила меньше на 910 ฿.
 *
 * Одного слова мало: если приход записан целиком (1 000 $), расход «сдача» — верный, без него прибыль вышла бы больше.
 * Поэтому нужны оба признака:
 *  1. пояснение говорит о сдаче и больше ни о чём: «change», «Change for client», «сдача 910», «เงินทอน» — с опечатками
 *     и русскими буквами среди латинских. «Change tire», «Change in company», «exchange» — не сдача;
 *  2. выручку за эту машину в те же дни посчитали без сдачи:
 *     'net'   — приход записан уже без неё: «Received 1000 USD change 910 THB», записано 973 $;
 *     'price' — выручка взята из цены в отчёте группы («Extension: 13,000 thb»), а не из полученных денег.
 *       Деньги из кассы при этом ушли: клиент дал 400 €, и записаны все 400 € (касса и деньги на руках — как были).
 * Нет второго признака — расход остаётся расходом. Записи бухгалтера не меняем, всё считается на лету.
 * ============================================================================
 */

import { portalMoneyRows } from './cashMoves.js';
import { twinMap } from './moneyTwins.js';
import { vehicleByPlate } from './fleetStore.js';
import { typos, unmix } from './journal/words.js';
import { digits } from './util.js';

const DAY_MS = 86400000;
const BANGKOK_MS = 7 * 3600000;
const NEAR_DAYS = 1;
// Статья, под которой пишут сдачу. «Ремонт · change» — замена детали
const CATEGORIES = new Set(['other', 'refunds']);
const dayNum = (ms) => Math.floor((ms + BANGKOK_MS) / DAY_MS);

/* ------------------------------------------------------------ 1. Слова */

const NAMES = ['change', 'сдача', 'сдачу', 'сдачи', 'сдачей'];
// Настоящие слова в одной букве от «change» и «сдача»
const NOT_CHANGE = new Set(['charge', 'chance', 'changed', 'changes', 'charged', 'chanel', 'удача', 'удачу', 'удачи', 'дача', 'дачу', 'дачи', 'задача', 'сдала', 'сдана', 'сдали', 'сдаю', 'сдать', 'сдано']);
const isChange = (w) => w.length >= 4 && !NOT_CHANGE.has(w) && NAMES.some((t) => w === t || (t.length >= 5 && w.length >= 4 && typos(w, t) <= 1));
const TH_CHANGE = /ทอน/;
// Слова рядом со сдачей, которые ничего не меняют: кому, за что, чем
const AROUND = new Set(`to for from the a an of in at and was is by with back return returned give given gave paid pay payment cash money rent rental deposit booking extension
  received client client's customer customer's guest renter him her thb bath baht usd usdt eur euro euros rub dollar dollars extra refund refunded expense other
  с со от за в на из по и это клиент клиенту клиента арендатору гостю аренда аренду аренды залог залога бронь брони продление наличными наличные нал дал дали выдал выдали отдал отдали вернул вернули
  бат бата батов баты батах доллар доллара долларов евро рубль рублей руб оплата оплаты оплату расход прочее`.split(/\s+/));
const TH_AROUND = /ทอน|เงินสด|เงิน|ลูกค้า|ผู้เช่า|ให้|บาท|ดอลลาร์|ยูโร|รูเบิล|คืน|ตังค์|จาก|ค่าเช่า|มัดจำ|ค่า/g;

/** В тексте есть слово «сдача» (с опечатками, на трёх языках) */
const mentions = (text) => TH_CHANGE.test(String(text || '')) || (unmix(text).toLowerCase().match(/[a-zа-яё]+/g) || []).some(isChange);

/** Пояснение — о сдаче и больше ни о чём. car — марка и модель машины: их рядом писать можно */
export function saysChange(text, car = '') {
  const s = unmix(text).toLowerCase();
  if (!mentions(s)) return false;
  const own = new Set(unmix(car).toLowerCase().match(/[a-zа-яё]+/g) || []);
  if (/[ก-๛]/.test(s.replace(TH_AROUND, ''))) return false;
  return (s.match(/[a-zа-яё]+(?:'s)?/g) || []).every((w) => w.length < 2 || isChange(w) || AROUND.has(w) || own.has(w));
}

/* ------------------------------------------------------------ 2. Как записан приход */

const numbers = (text) => [...String(text || '').matchAll(/(?<![\d.,])\d{1,3}(?:[ ,]\d{3})+(?![\d])|(?<![\d.,])\d+(?:\.\d{1,2})?(?![\d])/g)].map((m) => Number(m[0].replace(/[ ,]/g, ''))).filter((n) => n > 0);

/** Приход записан уже без сдачи: в его пояснении названо, сколько дал клиент, и разница — это сдача */
function withoutChange(row, thb) {
  const [c] = row.m.inCur || [];
  if (!c || !(c.amount > 0)) return false;
  const rate = row.m.moneyIn / c.amount;
  return numbers(`${row.note || ''} ${row.said || ''}`).some((n) => n > c.amount && Math.abs((n - c.amount) * rate - thb) <= Math.max(50, thb * 0.3));
}

/** В отчёте группы названа цена: выручка — она, а не сколько денег дал клиент */
const priced = (m) => m.rent > 0 && ['rent', 'rent_delivery', 'extension'].some((k) => (m.keysAll || m.keys || {})[k] > 0);

const memo = new WeakMap(); // склейка (новая после каждой записи) → Map(расход → ответ)

/**
 * Расход — это сдача клиенту: 'net' | 'price' | null (обычный расход).
 * e — { id, at (мс), thb, category, plate, note, car } (car — как машина названа в самой строке)
 */
export function changeKind(e) {
  if (!CATEGORIES.has(e.category) || !(e.thb > 0) || !mentions(e.note)) return null;
  const vehicle = e.plate ? vehicleByPlate(e.plate) : null;
  if (!saysChange(e.note, [e.car, vehicle?.brand, vehicle?.model, vehicle?.clientModel].filter(Boolean).join(' '))) return null;
  const map = twinMap();
  const known = memo.get(map) || memo.set(map, new Map()).get(map);
  const key = `${e.id}|${e.at}|${e.thb}|${e.plate}`;
  if (!known.has(key)) known.set(key, kindOf(e, map));
  return known.get(key);
}

/** То же для строки таблицы расходов (день — полдень по Бангкоку) */
export const changeOfExpense = (r) => changeKind({ id: r.id, at: Date.parse(`${r.date}T05:00:00Z`), thb: r.thb, category: r.category, plate: r.plate, note: [r.vendor, r.note].filter(Boolean).join(' ') });

/** То же для строки расходов в отчёте бухгалтера: «Yamaha … (5611) · сhange», статья Other */
export const changeOfReport = (x, day, thb) => (/^\s*(?:other|refund|прочее|возврат)/i.test(x.category || '')
  ? changeKind({ id: `r:${day}:${x.text}`, at: Date.parse(`${day}T05:00:00Z`), thb, category: 'other', plate: x.plate, note: x.text, car: x.vehicle || (/^(.*?)\(\d{2,5}\)\s*·/.exec(x.text || '') || [])[1] }) : null);

function kindOf(e, map) {
  const plate = digits(e.plate);
  const near = (at) => Math.abs(dayNum(at) - dayNum(e.at)) <= NEAR_DAYS;
  const rows = portalMoneyRows().filter((r) => r.m.moneyIn > 0 && !r.m.own && !r.m.sale && near(r.at) && (!plate || digits(r.m.plates[0]?.plate) === plate));
  if (rows.some((r) => withoutChange(r, e.thb))) return 'net';
  if (!plate) return null; // без машины не понять, чья это сдача
  return [...map.groups.values()].some((g) => near(g.at) && g.kind !== 'booking' && g.plates.includes(plate) && priced(g.m)) ? 'price' : null;
}
