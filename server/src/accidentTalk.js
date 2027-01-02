/**
 * 🆘 Разговор при аварии — отвечает код, а не ИИ (решение владельца 02.01.2027, авиационная система).
 * 02.01 клиент написал об аварии, а бот на «Will you deal with this?» ответил про скидку, номер телефона ушёл
 * пустым («call our team now on .»), место спросил второй раз и пообещал звонок сотрудника без его согласия.
 * Теперь: первый ответ — все ли целы, 1669 / 191 / 1155, место, фото и рабочий номер; место и фото просим один раз;
 * «вы решите?», «позвоните» — рабочий номер; торга и обещаний за людей нет. Каждый шаг — менеджеру, срочно.
 * Узнаём по словам с опечатками на четырёх языках; «если будет авария?» — вопрос до аренды, сюда не идёт.
 */
import * as db from './db.js';
import { g } from './groupTexts.js';
import { nearest } from './journal/words.js';
import { jetmobilityDefaults } from './site/brands.js';
import { contractContacts } from './siteContacts.js';

/** Столько после последнего слова об аварии разговор ведёт код */
export const ACTIVE_MS = 3 * 3600000;
const HELP_MS = 10 * 60000;

const W = (s) => `(?<!\\p{L})(?:${s})(?!\\p{L})`;
/* ------------------------------------------------------------ Слова клиента */

const CRASH = new RegExp([
  W('дтп|авари\\p{L}*|врезал\\p{L}*|(?:въехал|ударил)\\p{L}*\\s+(?:мне|нам|меня|нас|в\\s+(?:меня|нас|мою|мой|нашу?|машин\\p{L}*|авто\\p{L}*|байк\\p{L}*|скутер\\p{L}*|стен\\p{L}*|столб\\p{L}*|забор\\p{L}*))|столкнул\\p{L}*\\s+(?:с\\s+(?:машин|авто|байк|скутер|мото|грузов|такси|друг)\\p{L}*|мы|я)|столкновени\\p{L}*|сбил\\p{L}*\\s+(?:меня|нас|человек\\p{L}*|пешеход\\p{L}*|собак\\p{L}*)|(?:упал|перевернул)\\p{L}*\\s+(?:с|на|вместе\\s+с)\\s+(?:байк|скутер|мото|мопед|дорог|асфальт|поворот)\\p{L}*'),
  W('accidents?|incidents?|crash(?:ed)?|collision|collided|(?:car|bike|truck|taxi|someone|somebody|he|she|they|we|i)\\s+(?:just\\s+|has\\s+|have\\s+)?(?:hit|bumped)\\s+(?:me|us|my|our|into|(?:a|an|the|another)\\s+(?:\\p{L}+\\s+)?(?:car|bike|motorbike|motorcycle|scooter|truck|van|taxi|bus|wall|pole|tree|dog|person|pedestrian|curb|vehicle|fence|rail))|(?:fell|fallen)\\s+(?:off|from|down)\\s+(?:the|my|a|our)?\\s*(?:bike|scooter|motorbike)'),
  'อุบัติเหตุ|รถชน|ชนกับ|ถูกชน|โดนชน|รถล้ม|事故|车祸|撞车|撞了|被撞|追尾'
].join('|'), 'iu');
const CRASH_WORDS = ['авария', 'аварию', 'аварии', 'accident', 'incident', 'collision'];
const typo = (s) => (String(s).toLowerCase().match(/\p{L}{6,}/gu) || []).some((w) => nearest(w, CRASH_WORDS, 1));
// «By accident», «app crashed», «accident insurance» — не беда
const NOT_CRASH = new RegExp(`${W('by\\s+accident|accidentally|случайно|(?:app|site|website|page|phone|browser|сайт|приложение|телефон)\\s+(?:has\\s+|just\\s+)?(?:crash\\p{L}*|упал\\p{L}*|авари\\p{L}*)|(?:no|without|never|zero)\\s+(?:had\\s+)?(?:any\\s+|an\\s+)?(?:accidents?|incidents?|crash\\p{L}*)|(?:без|ни\\s+одной|не\\s+было)\\s+(?:дтп|авари\\p{L}*)|(?:last|прошл\\p{L}*)\\s+(?:year|month|time|год\\p{L}*|месяц\\p{L}*|раз\\p{L}*)')}`, 'iu');
// «Если будет авария», «что при ДТП», «страховка от аварии» — вопрос до аренды
const MAYBE = new RegExp(`${W('если|вдруг|в\\s+случае|на\\s+случай|при\\s+(?:дтп|авари\\p{L}*)|if|in\\s+case|in\\s+(?:the\\s+)?event|what\\s+happens|would|should|could|can\\s+happen')}|如果|万一|ถ้า|หาก`, 'iu');
const COVER = new RegExp(`${W('страхов\\p{L}*|залог\\p{L}*|депозит\\p{L}*|insur\\p{L}*|deposit\\p{L}*|cover\\p{L}*')}|保险|押金|ประกัน|มัดจำ`, 'iu');
// Слова о том, что уже случилось: тогда и «залог», и «страховка» в той же фразе — про эту аварию
const FACT = new RegExp(`${W('попал\\p{L}*|случил\\p{L}*|произош\\p{L}*|у\\s+(?:меня|нас|клиента)|сейчас|только\\s+что|врезал\\p{L}*|въехал\\p{L}*|столкнул\\p{L}*|there\\s+(?:is|was|has)|(?:i|we|he|she|they)\\s+(?:had|have|got|was|were|am|are|just)|(?:i|we)[’\']?(?:ve|m|re)|just\\s+(?:had|now)|happened|hit|crashed|fell')}|เกิด|แล้ว|刚|发生|了`, 'iu');

/** Клиент пишет, что авария уже случилась */
export function saysAccident(text) {
  const s = String(text || '').trim();
  if (!s || s.length > 800 || NOT_CRASH.test(s) || !(CRASH.test(s) || typo(s))) return false;
  if (MAYBE.test(s)) return false;
  return !COVER.test(s) || FACT.test(s);
}

const HURT = new RegExp(`${W('пострадал\\p{L}*|ранен\\p{L}*|кровь|крови|скор(?:ая|ую|ой)|больниц\\p{L}*|перелом\\p{L}*|без\\s+сознания|injur\\p{L}*|hurt|bleeding|blood|hospital|ambulance|unconscious|broken\\s+(?:leg|arm|hand|bone)')}|บาดเจ็บ|เลือด|โรงพยาบาล|受伤|流血|医院|救护车`, 'iu');
const NOT_HURT = new RegExp(`${W('(?:никто|не|нет)\\s+(?:\\p{L}+\\s+)?(?:пострадал\\p{L}*|ранен\\p{L}*|больно)|пострадавших\\s+нет|(?:no|not|nobody|none|no\\s+one)\\s+(?:\\p{L}+\\s+)?(?:\\p{L}+\\s+)?(?:injur\\p{L}*|hurt|bleeding)')}|ไม่(?:มีใคร)?(?:บาดเจ็บ|เป็นอะไร)|没(?:有)?(?:人)?受伤`, 'iu');
const SAFE = new RegExp(`${NOT_HURT.source}|${W('(?:все|мы|я)\\s+(?:\\p{L}+\\s+)?(?:цел\\p{L}*|в\\s+порядке|норм\\p{L}*|хорошо|живы)|(?:everyone|everybody|all|we|i)(?:\\s+(?:is|are|am)|[’\']?(?:s|re|m))?\\s+(?:\\p{L}+\\s+)?(?:ok|okay|fine|safe|good|alright|unhurt)')}|ปลอดภัย|没事`, 'iu');
const PLACE = /https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps|(?:www\.)?google\.[a-z.]+\/maps|maps\.google\.|maps\.apple\.)\S*|-?\d{1,2}\.\d{4,}\s*,\s*-?\d{1,3}\.\d{4,}/i;
const HELP = new RegExp(`[?？]|${W('позвон\\p{L}*|номер|телефон|полици\\p{L}*|помо(?:гите|щь|жете)|приед\\p{L}*|менеджер\\p{L}*|call|phone|number|police|help|come|manager|someone|deal\\s+with|speak|talk|translat\\p{L}*')}|โทร|เบอร์|ตำรวจ|ช่วย|ผู้จัดการ|电话|警察|帮|经理|号码`, 'iu');
// Уже о другом: продлить, цена, другая модель — отвечает ИИ
const OTHER = new RegExp(`${W('продл\\p{L}*|забронир\\p{L}*|сколько\\s+стоит|цен[ауы]|прайс|extend|extension|book|booking|price|how\\s+much|another\\s+(?:bike|car|scooter)')}|ต่อสัญญา|จอง|ราคา|续租|预订|价格`, 'iu');
const SETTLED = new RegExp(`${W('вс[её]\\s+(?:решили|уладили|решено|закончили)|разобрались|уладили|(?:all|everything)(?:\\s+is|[’\']?s)?\\s+(?:\\p{L}+\\s+)?(?:settled|solved|sorted|resolved|finished)|problem\\s+solved')}|เรียบร้อยแล้ว|解决了`, 'iu');

/* ------------------------------------------------------------ Ответы */

const TEXT = {
  en: {
    first: 'I am sorry this happened. First of all: is everyone OK?',
    hurt: 'If anyone is hurt, call 1669 (ambulance) now.',
    stay: 'Please stay there and do not move the vehicle until the police arrive. Police: 191. Tourist police, they speak English: 1155.',
    send: 'Send me:', place: '📍 your location', photo: '📷 photos of the damage and of the other vehicle',
    told: 'Our staff has been told.', call: 'You can call us now: {phone}',
    gotPlace: 'Thank you, we have your location.', gotPhoto: 'Thank you, we have the photos.', more: 'When it is safe, please also send {what}.',
    safe: 'Good to hear that everyone is safe.', now: 'Call 1669 (ambulance) right now, then tell us where you are. Our number: {phone}',
    help: 'Yes, we are dealing with it: our staff sees all your messages. To speak to us now, call {phone}. If the police do not speak English, call the tourist police: 1155.',
    again: 'Our staff has your message. To speak to us now, call {phone}.', settled: 'Thank you for telling us. Our staff will write to you about the next steps.'
  },
  ru: {
    first: 'Очень жаль, что так случилось. Сначала главное: все целы?',
    hurt: 'Если кто-то пострадал, сразу звоните 1669 (скорая).',
    stay: 'Оставайтесь на месте и не двигайте технику до приезда полиции. Полиция: 191. Туристическая полиция, говорят по-английски: 1155.',
    send: 'Пришлите, пожалуйста:', place: '📍 ваше местоположение', photo: '📷 фото повреждений и второй машины',
    told: 'Сотрудникам уже сообщил.', call: 'Позвонить нам можно сейчас: {phone}',
    gotPlace: 'Спасибо, место получили.', gotPhoto: 'Спасибо, фото получили.', more: 'Когда будет безопасно, пришлите ещё {what}.',
    safe: 'Хорошо, что все целы.', now: 'Сразу звоните 1669 (скорая), потом напишите, где вы. Наш номер: {phone}',
    help: 'Да, мы этим занимаемся: сотрудники видят все ваши сообщения. Поговорить с нами сейчас: {phone}. Если полиция не говорит по-английски, звоните в туристическую полицию: 1155.',
    again: 'Сотрудники видят ваше сообщение. Поговорить с нами сейчас: {phone}.', settled: 'Спасибо, что сообщили. О следующих шагах вам напишут наши сотрудники.'
  },
  th: {
    first: 'เสียใจด้วยค่ะที่เกิดเหตุ ก่อนอื่นทุกคนปลอดภัยไหมคะ',
    hurt: 'หากมีผู้บาดเจ็บ โทร 1669 (รถพยาบาล) ทันทีค่ะ',
    stay: 'กรุณาอยู่ที่เกิดเหตุและอย่าเคลื่อนย้ายรถจนกว่าตำรวจจะมา ตำรวจ: 191 ตำรวจท่องเที่ยว: 1155',
    send: 'กรุณาส่ง:', place: '📍 ตำแหน่งของคุณ', photo: '📷 รูปความเสียหายและรถคู่กรณี',
    told: 'แจ้งเจ้าหน้าที่ของเราแล้วค่ะ', call: 'โทรหาเราได้เลย: {phone}',
    gotPlace: 'ได้รับตำแหน่งแล้ว ขอบคุณค่ะ', gotPhoto: 'ได้รับรูปแล้ว ขอบคุณค่ะ', more: 'เมื่อปลอดภัยแล้ว กรุณาส่ง {what} ด้วยค่ะ',
    safe: 'ดีใจที่ทุกคนปลอดภัยค่ะ', now: 'โทร 1669 (รถพยาบาล) ทันที แล้วแจ้งเราว่าคุณอยู่ที่ไหนค่ะ เบอร์ของเรา: {phone}',
    help: 'เรากำลังดูแลเรื่องนี้ค่ะ เจ้าหน้าที่เห็นข้อความทั้งหมดของคุณแล้ว โทรคุยกับเราได้เลย: {phone} ตำรวจท่องเที่ยว: 1155',
    again: 'เจ้าหน้าที่เห็นข้อความของคุณแล้วค่ะ โทรคุยกับเราได้เลย: {phone}', settled: 'ขอบคุณที่แจ้งค่ะ เจ้าหน้าที่จะเขียนถึงคุณเรื่องขั้นตอนต่อไป'
  },
  zh: {
    first: '很抱歉发生这样的事。首先：大家都没事吧？',
    hurt: '如果有人受伤，请立即拨打1669（救护车）。',
    stay: '请留在原地，警察到达之前不要移动车辆。警察：191。旅游警察（会说英语）：1155。',
    send: '请发给我：', place: '📍 您的位置', photo: '📷 损坏处和对方车辆的照片',
    told: '已经通知我们的工作人员。', call: '您现在可以打电话给我们：{phone}',
    gotPlace: '谢谢，位置已收到。', gotPhoto: '谢谢，照片已收到。', more: '安全的时候，请再发{what}。',
    safe: '大家都没事就好。', now: '请立即拨打1669（救护车），然后告诉我们您在哪里。我们的电话：{phone}',
    help: '我们正在处理：工作人员能看到您的所有消息。现在想和我们通话，请拨打{phone}。如果警察不会说英语，请拨打旅游警察电话1155。',
    again: '工作人员已看到您的消息。现在想和我们通话，请拨打{phone}。', settled: '谢谢您告诉我们。后续步骤工作人员会写信给您。'
  }
};

/** Рабочий номер, который даём клиенту: «Настройки» → контакты в договоре, иначе телефон компании */
export function helpPhone() {
  try { const c = contractContacts(jetmobilityDefaults()); return c.phone || c.whatsapp || ''; } catch { return ''; }
}
const fill = (text) => { const phone = helpPhone(); return phone ? text.replace('{phone}', phone) : text.split(/(?<=[.。])\s*/u).filter((s) => !s.includes('{phone}')).join(' '); };

/* ------------------------------------------------------------ Что уже известно */

const key = (chatKey) => `bot.accident:${chatKey}`;
/** Идёт ли разговор об аварии: { at, place, photo, safe, helpAt } или null */
export function accidentOf(chatKey, now = Date.now()) {
  try {
    const s = JSON.parse(db.getSetting(key(chatKey)) || 'null');
    return s?.at && now - Date.parse(s.at) < ACTIVE_MS ? s : null;
  } catch { return null; }
}
const save = (chatKey, s) => db.setSetting(key(chatKey), s ? JSON.stringify(s) : '');

/**
 * Что ответить на сообщение — чистая функция: { reply, state, note } или null (сообщение не об аварии).
 * reply: null — отвечать нечего, но ИИ тоже молчит. note — строка менеджеру
 */
export function accidentTurn({ text = '', media = '', state = null, lang = 'en', now = Date.now() }) {
  const t = TEXT[lang] || TEXT.en;
  const said = String(text || '').trim();
  const at = new Date(now).toISOString();
  const place = media === 'location' || PLACE.test(said);
  const photo = media === 'photo' || media === 'video';
  const hurt = HURT.test(said) && !NOT_HURT.test(said);
  const need = (s) => [!s.place && t.place, !s.photo && t.photo].filter(Boolean);
  if (!state) {
    if (!saysAccident(said)) return null;
    const s = { at, since: at, place, photo, safe: SAFE.test(said) };
    const ask = need(s);
    const reply = [s.safe ? `${t.first.split(/[.。]/u)[0]}${/[。]/u.test(t.first) ? '。' : '.'} ${t.safe}` : t.first, [s.safe ? '' : t.hurt, t.stay].filter(Boolean).join(' '),
      ask.length ? [t.send, ...ask].join('\n') : '', [t.told, fill(t.call)].filter(Boolean).join(' ')].filter(Boolean).join('\n\n');
    return { reply, state: s, note: said, first: true };
  }
  // Договор, паспорт, чек файлом — обычный путь
  if (media === 'document') return null;
  if (SETTLED.test(said)) return { reply: t.settled, state: null, note: said };
  if (!place && !photo && !media && OTHER.test(said) && !saysAccident(said)) return null;
  const s = { ...state, at, place: state.place || place, photo: state.photo || photo, safe: state.safe || SAFE.test(said) };
  if (hurt && !state.hurt) return { reply: fill(t.now), state: { ...s, hurt: true }, note: said };
  const more = () => { const what = need(s); return what.length ? t.more.replace('{what}', what.join(', ')) : ''; };
  if (place && !state.place) return { reply: [t.gotPlace, more()].filter(Boolean).join(' '), state: s, note: said || '📍' };
  if (photo && !state.photo) return { reply: [t.gotPhoto, more()].filter(Boolean).join(' '), state: s, note: said || '📷' };
  if (HELP.test(said)) {
    const last = state.helpAt ? now - Date.parse(state.helpAt) : Infinity;
    return { reply: last < 60000 ? null : fill(last < HELP_MS ? t.again : t.help), state: { ...s, helpAt: at }, note: said };
  }
  if (s.safe && !state.safe) return { reply: [t.safe, more()].filter(Boolean).join(' '), state: s, note: said };
  return { reply: null, state: s, note: '' };
}

/**
 * Сообщение клиента при аварии. deps: lang — язык ответа, tell(note) — срочно менеджеру (клиенту не пишет).
 * true — ответили здесь (или промолчали намеренно), ИИ и торг не нужны
 */
export async function accidentReply(chat, { text = '', media = '' }, { lang = 'en', tell, now = Date.now() }) {
  const state = accidentOf(chat.key, now);
  const turn = accidentTurn({ text, media, state, lang, now });
  if (!turn) return false;
  save(chat.key, turn.state);
  console.log(`Client bot: ${chat.key} — accident talk${turn.first ? ' started' : ''}, answered by code`);
  chat.lastIntent = 'manager';
  if (turn.reply) { if (turn.first) chat.ui.allowRepeat = true; await chat.ui.send(chat.ui.esc ? chat.ui.esc(turn.reply) : turn.reply); }
  if (turn.note && tell) {
    await Promise.resolve(tell(g('bot.accident', { text: String(turn.note).slice(0, 300) })))
      .catch((err) => console.error(`Accident of ${chat.key}: the manager was not told:`, err.message));
  }
  return true;
}
