/**
 * Клиент просит не писать: «стоп», «не пишите мне больше», «stop texting me», «别再发了».
 * После этого бот больше никогда не пишет ему сам (autoSend.js) — только отвечает, если клиент напишет.
 * Короткое слово («стоп», «stop») — только когда в сообщении больше ничего нет: «Stop Bar» или «non-stop» не считаются.
 * «Хватит» («100 км хватит») и «не нужно присылать», «ไม่ต้องส่งมา» (про доставку) — тоже нет.
 */
const POLITE = /(^|\s)(пожалуйста|плиз|спасибо|please|pls|thanks|thank you|ครับ|ค่ะ|คะ)(?=\s|$)/g;

const WHOLE = new Set([
  'стоп', 'отпишите', 'отпишите меня', 'отписаться', 'отстаньте', 'не пишите', 'не пиши', 'больше не пишите', 'не пишите больше',
  'не надо писать', 'не нужно писать', 'не беспокойте', 'не беспокоить',
  'stop', 'stop it', 'unsubscribe', 'opt out', 'leave me alone', 'no more messages', 'do not disturb', 'stop messaging', 'stop texting', 'stop writing',
  'หยุดส่ง', 'อย่าส่งมาอีก', '停止', '退订', '别发了', '不要发了'
]);

const INSIDE = [
  /не\s+(надо\s+|нужно\s+)?(пиши|пишите|писать|беспокойте|беспокоить)\s+(мне|меня|нам|нас|сюда)(\s|$)/,
  /не\s+(надо|нужно)\s+(мне|нам|меня|нас)\s+(больше\s+)?(писать|беспокоить)(\s|$)/,
  /(мне|нам|сюда)\s+(больше\s+)?не\s+(надо\s+|нужно\s+)?(пиши|пишите|писать)(\s|$)/,
  /(больше\s+не\s+(пишите|пиши|беспокойте)|перестаньте\s+(мне\s+)?(писать|присылать)|хватит\s+(мне\s+)?(писать|присылать))(\s|$)/,
  /(stop|quit)\s+(writing|texting|messaging|spamming|contacting)(\s+to)?\s+(me|us)(\s|$)/,
  /(do\s+not|don\s?t|dont|never)\s+(write|text|message|contact|spam|disturb)(\s+to)?\s+(me|us)(\s|$)/,
  /(อย่า|หยุด|ไม่ต้อง|เลิก)(ส่งข้อความ|ทักมา)/,
  /(别|不要|不用)再?(给我)?(发消息|发信息|联系我|打扰我|发了)/
];
const MAX_LENGTH = 200;

export function asksStop(text) {
  const s = String(text || '').toLowerCase().normalize('NFC').replace(/[^\p{L}\p{M}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!s || s.length > MAX_LENGTH) return false;
  const core = s.replace(POLITE, ' ').replace(/\s+/g, ' ').trim();
  return WHOLE.has(core) || WHOLE.has(s) || INSIDE.some((re) => re.test(s));
}
