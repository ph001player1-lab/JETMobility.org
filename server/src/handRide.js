/**
 * 🛵 «Везу сам» (решение владельца 02.01.2027, авиационная система). Водители отдыхали, менеджер повёз мотоцикл сам и написал клиенту
 * «Coming», а пульт полдня показывал «Нужно сейчас, а курьера нет»: портал ждал «ок» только в рабочей группе.
 *
 * Дело взяли, если в день выдачи:
 *   — клиенту с рабочего телефона или из портала написал человек: «coming», «driver leaving now», «везу», «กำลังไป»;
 *   — задание с этим номером переслали курьеру (или тому, кого нет в «Доступах»), и он после этого ответил.
 * Опечатки, русский, английский, тайский. Только чтение.
 */
import * as db from './db.js';
import { bangkokDay, digits } from './util.js';
import { activeStaff } from './access.js';
import { personKey } from './apPeople.js';
import { plateKey } from './fleet.js';
import { nearest, unmix } from './journal/words.js';

const HOUR = 3600000;
/** Клиенту пишут «выезжаю» и чуть раньше, чем отчёт в группу */
const BEFORE_MS = 3 * HOUR;

const DRIVER = /(?<!\p{L})(?:drivers?|couriers?|he|she|hes|shes|his|her|водител\p{L}*|курьер\p{L}*|он|она)(?!\p{L})|คนขับ|คนส่ง/iu;
const GO_EN = /(?:^|(?<!\p{L})(?:i|im|i'm|i am|me|we|we're|we are|just|yes|ok|okay|sir|mam|now|already|driver|drivers|courier|he|she|is|are|'s)[\s,]+)(?:now\s+|already\s+|just\s+|is\s+|are\s+|also\s+)*(?:coming|arriving|leaving|arrived|heading\s+(?:to|there|now)|driving\s+to)(?!\s+(?:back|soon|weeks?|days?|hours?|months?|in\s+\d+\s+days?|home)(?!\p{L}))(?!\p{L})/iu;
const GO_MORE = /(?<!\p{L})(?:on\s+(?:my|the|his|her|our)\s+way\s*(?!back|home)|(?:he|she|drivers?)(?:\s+has|['’]?s)?\s+(?:just\s+|already\s+)*arrived|(?:i|we)(?:\s+(?:will|am|are)|['’]?ll|['’]?m|['’]?re)\s+(?:going\s+(?:to|out\s+to)\s+|gonna\s+)?(?:deliver(?:ing)?|bring(?:ing)?|drive|driving)(?!\p{L})|(?:i['’]?m|i\s+am|we\s+are|we['’]?re|im)\s+(?:just\s+|already\s+)?(?:here|outside|downstairs|at\s+(?:your|the)\s+(?:place|lobby|hotel|villa|condo|gate|reception|location)))(?!\p{L})/iu;
const GO_RU = /(?<!\p{L})(?:еду|едем|едет|выезжа(?:ю|ем|ет)|выехал[аи]?|в\s+пути|вез(?:у|ём|ем|ёт|ет)|привезу|привезём|привезем|подъезжа(?:ю|ем|ет)|подъехал[аи]?|доставлю|я\s+на\s+месте|(?:я|мы)\s+(?:уже\s+)?у\s+(?:вас|отеля|входа|ворот|виллы))(?!\p{L})/iu;
const GO_TH = /กำลัง(?:ไป|เดินทาง|ออก|จะไป|นำส่ง|เอา\S{0,12}ไปส่ง)|เดี๋ยวไป|ออกเดินทาง|ออกไปแล้ว|ถึงแล้ว|ใกล้ถึง/u;
/** Не сегодня — где бы ни стояло; «если», «можем ли», «не» — только перед «еду» */
const LATER = /(?<!\p{L})(?:tomorr?ow|next\s+(?:week|month)|after\s+work|завтра|послезавтра|на\s+следующей)(?!\p{L})|พรุ่งนี้/iu;
const MAYBE = /(?<!\p{L})(?:если|когда|можем|можно|if|when|before|can|could|maybe|should|would)(?!\p{L})|ถ้า/iu;
const NOT = /(?<!\p{L})(?:not|n['’]t|dont|cant|cannot|no\s+longer|не)(?!\p{L})|ไม่/iu;
const WORDS = ['coming', 'leaving', 'arriving', 'arrived', 'delivering', 'deliver', 'driver', 'bringing'];

/** Человек пишет, что уже едет или везёт: 'me' — сам, 'driver' — водитель; null — нет */
export function rideSaid(text) {
  const raw = unmix(String(text || '')).replace(/’/g, "'").toLowerCase();
  // Отчёт и прайс («Delivery: 500 thb») — не слова о том, что едут
  if (!raw.trim() || raw.length > 400 || /(?:^|\n)\s*(?:deposit|rent|delivery)[^\n]{0,20}:/i.test(raw)) return null;
  for (const c of raw.split(/(?<=[.!?…;\n])|,\s+(?=(?:but|and|so)\s)/u)) {
    const s = c.trim().replace(/[a-z]{5,}/g, (w) => nearest(w, WORDS) || w);
    if (!s || /[?？]/.test(s) || LATER.test(s)) continue;
    for (const re of [GO_EN, GO_MORE, GO_RU, GO_TH]) {
      const m = re.exec(s);
      const head = m && s.slice(0, m.index + m[0].length);
      if (m && !MAYBE.test(head) && !NOT.test(head)) return DRIVER.test(head) ? 'driver' : 'me';
    }
  }
  return null;
}

let Q = null;
const q = () => Q || (Q = {
  phone: db.raw.prepare(`SELECT w.at, w.text FROM wp_messages w WHERE w.chat = ? AND w.who = 'we' AND w.at >= ? AND w.at <= ? AND w.text IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM bot_messages b WHERE b.ext_id = w.id AND b.who = 'bot') ORDER BY w.at`),
  portal: db.raw.prepare("SELECT at, text, by_name FROM bot_messages WHERE chat_key = ? AND who = 'manager' AND deleted_at IS NULL AND at >= ? AND at <= ? AND text IS NOT NULL ORDER BY at"),
  sent: db.raw.prepare("SELECT chat, at, text FROM wp_messages WHERE who = 'we' AND at >= ? AND at <= ? AND chat LIKE 'wa:work:%' AND text LIKE ? ORDER BY at"),
  kind: db.raw.prepare('SELECT kind FROM wp_chats WHERE key = ?'),
  reply: db.raw.prepare("SELECT name FROM wp_messages WHERE chat = ? AND who = 'them' AND at > ? AND at <= ? ORDER BY at LIMIT 1"),
  named: db.raw.prepare("SELECT name FROM wp_messages WHERE chat = ? AND who = 'them' AND name IS NOT NULL AND name != '' ORDER BY at DESC LIMIT 1")
});

/** Телефоны из «Contact» задания: «+66 80 000 0001», «080 000 0001» */
const phonesIn = (text) => (String(text || '').match(/\+?\d[\d\s().-]{7,}\d/g) || []).map(digits).map((d) => (/^0\d{9}$/.test(d) ? `66${d.slice(1)}` : d)).filter((d) => d.length >= 9 && d.length <= 15);
/** Номер техники в пересланном задании: «#9370», а не часть телефона */
const hasPlate = (text, plate) => new RegExp(`(?<![\\d+])${digits(plate)}(?!\\d)`).test(String(text || '').replace(/\+?\d[\d ()-]{8,}\d/g, ' '));

/** Кто держит рабочий телефон: имя из «Доступов» */
function holder(staff) {
  let me = null;
  try { me = JSON.parse(db.getSetting('work_phone') || '{}')?.me; } catch { me = null; }
  const own = personKey(digits(String(me?.id || me?.phone || '').split(/[:@]/)[0]));
  return (own && staff.find((s) => (s.phones || []).some((p) => personKey(digits(p)) === own))?.name) || '';
}

/** Кто везёт это задание сам: { by, at, how: 'me' | 'driver' | 'sent' } или null. t — строка couriersNow / courierTasks / deliveries */
export function handRide(t, now = Date.now()) {
  const day = Date.parse(`${bangkokDay(now)}T00:00:00+07:00`);
  if (t.day) return null;
  const from = new Date(Math.max(day, (t.ts ? Date.parse(t.ts) : now) - BEFORE_MS)).toISOString(), to = new Date(now).toISOString();
  const staff = activeStaff(), clients = phonesIn(t.contact);
  for (const p of clients) {
    for (const m of q().phone.all(`wa:work:${p}`, from, to)) { const how = rideSaid(m.text); if (how) return { by: how === 'me' ? holder(staff) || 'менеджер' : 'водитель', at: m.at, how }; }
    for (const key of [`wa:${p}`, `wa:work:${p}`]) for (const m of q().portal.all(key, from, to)) { const how = rideSaid(m.text); if (how) return { by: how === 'me' ? m.by_name || 'менеджер' : 'водитель', at: m.at, how }; }
  }
  const plate = digits(plateKey(t.plate));
  if (plate.length < 2) return null;
  const sentFrom = new Date(Math.max(day, (t.ts ? Date.parse(t.ts) : now) - 15 * 60000)).toISOString();
  for (const r of q().sent.all(sentFrom, to, `%${plate}%`)) {
    if (!hasPlate(r.text, plate)) continue;
    const phone = digits(r.chat);
    if (clients.includes(phone)) continue;
    // Начальству, агентам и бухгалтеру пересылают для сведения; везёт курьер или тот, кого в «Доступах» ещё нет
    const s = staff.find((x) => (x.phones || []).some((p) => personKey(digits(p)) === personKey(phone)));
    if (s && !['courier', 'delivery', 'service'].includes(s.roleId)) continue;
    const kind = s ? null : q().kind.get(r.chat)?.kind;
    if (kind && kind !== 'unclear') continue;
    if (!q().reply.get(r.chat, r.at, to)) continue;
    return { by: s?.name || q().named.get(r.chat)?.name || 'водитель', at: r.at, how: 'sent' };
  }
  return null;
}
