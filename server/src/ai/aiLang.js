/**
 * ============================================================================
 * Язык текстов для сотрудника: предупреждения ИИ и портала, заметки, описания
 * ============================================================================
 * Сотрудник видит их на языке своего интерфейса (en / ru / th). Подсказка ИИ
 * (system) от языка не зависит — Claude помнит её сутки; язык — строкой в запросе.
 * ============================================================================
 */

export const AI_LANGS = ['ru', 'en', 'th'];
/** Язык из запроса браузера; без него — русский (как было) */
export const aiLang = (v) => (AI_LANGS.includes(v) ? v : 'ru');

const NAME = { ru: 'Russian', en: 'English', th: 'Thai' };
/** Строка в запрос к ИИ: на каком языке писать тексты для людей */
export const langLine = (lang) => `Staff language: ${NAME[aiLang(lang)]}. Write every text meant for people (warnings, notes, descriptions of damage or work) in ${NAME[aiLang(lang)]}.`;

/** Правило в подсказке ИИ: язык — из запроса */
export const LANG_RULE = 'the staff language named in the message';

// Предупреждения портала (не ИИ): { ключ: { ru, en, th } }
const W = {
  plateMismatch: {
    ru: (p) => `На фото номер ${p.seen}, а выбрана ${p.chosen} — проверьте.`,
    en: (p) => `The photo shows plate ${p.seen}, but ${p.chosen} is chosen — please check.`,
    th: (p) => `ในรูปเป็นทะเบียน ${p.seen} แต่เลือก ${p.chosen} ไว้ — โปรดตรวจสอบ`
  },
  nameMismatch: {
    ru: (p) => `В документах ${p.doc}, а выбран клиент ${p.chosen} — проверьте.`,
    en: (p) => `The documents show ${p.doc}, but the chosen client is ${p.chosen} — please check.`,
    th: (p) => `ในเอกสารเป็น ${p.doc} แต่เลือกลูกค้า ${p.chosen} ไว้ — โปรดตรวจสอบ`
  },
  noContractReturn: {
    ru: () => 'Договор на эту технику не нашёл: будет только статус «Свободна».',
    en: () => 'No contract found for this vehicle: only the status will change to «Free».',
    th: () => 'ไม่พบสัญญาของรถคันนี้: จะเปลี่ยนเฉพาะสถานะเป็น «ว่าง»'
  },
  returnedAlready: {
    ru: (p) => `По договору ${p.number} акт возврата уже есть.`,
    en: (p) => `Contract ${p.number} already has a return act.`,
    th: (p) => `สัญญา ${p.number} มีบันทึกการคืนรถแล้ว`
  },
  noContractExtend: {
    ru: () => 'Эта техника сейчас не в аренде — продлевать нечего.',
    en: () => 'This vehicle is not rented now — there is nothing to extend.',
    th: () => 'รถคันนี้ไม่ได้ถูกเช่าอยู่ — ไม่มีอะไรให้ต่อเวลา'
  },
  noContractExtendRent: {
    ru: () => 'Договора в портале на эту аренду нет: продлим саму аренду (новая дата возврата и оплата), без допсоглашения.',
    en: () => 'This rental has no contract in the portal: the rental itself is extended (new return date and payment), without an addendum.',
    th: () => 'การเช่านี้ไม่มีสัญญาในพอร์ทัล: จะต่อเวลาการเช่าเอง (วันคืนใหม่และการชำระเงิน) โดยไม่มีเอกสารแนบท้าย'
  },
  overlap: {
    ru: (p) => `Эта техника ${p.rent ? 'в аренде' : 'уже в брони'} до ${p.to} — даты пересекаются.`,
    en: (p) => `This vehicle is ${p.rent ? 'rented' : 'already booked'} until ${p.to} — the dates overlap.`,
    th: (p) => `รถคันนี้${p.rent ? 'ถูกเช่าอยู่' : 'ถูกจองแล้ว'}ถึง ${p.to} — วันที่ทับซ้อนกัน`
  },
  rentNow: {
    ru: (p) => `Эта техника сейчас в аренде${p.name ? ` у ${p.name}` : ''}${p.to ? ` до ${p.to}` : ''}. Проверьте номер.`,
    en: (p) => `This vehicle is rented now${p.name ? ` by ${p.name}` : ''}${p.to ? ` until ${p.to}` : ''}. Check the plate.`,
    th: (p) => `รถคันนี้กำลังถูกเช่าอยู่${p.name ? ` โดย ${p.name}` : ''}${p.to ? ` ถึง ${p.to}` : ''} โปรดตรวจสอบทะเบียน`
  },
  bookedOther: {
    ru: (p) => `Эта техника забронирована на другого клиента: ${p.name} (${p.from} – ${p.to}).`,
    en: (p) => `This vehicle is booked for another client: ${p.name} (${p.from} – ${p.to}).`,
    th: (p) => `รถคันนี้ถูกจองให้ลูกค้าคนอื่น: ${p.name} (${p.from} – ${p.to})`
  },
  plateMany: {
    ru: (p) => `Номер ${p.plate} подходит к нескольким машинам — выберите технику.`,
    en: (p) => `Plate ${p.plate} matches several vehicles — choose the vehicle.`,
    th: (p) => `ทะเบียน ${p.plate} ตรงกับรถหลายคัน — โปรดเลือกรถ`
  },
  plateNone: {
    ru: (p) => `Техники с номером ${p.plate} нет в «Парке» — выберите вручную.`,
    en: (p) => `No vehicle with plate ${p.plate} in the Fleet — choose it manually.`,
    th: (p) => `ไม่มีรถทะเบียน ${p.plate} ในรายการรถ — โปรดเลือกเอง`
  }
};

/** Предупреждение портала на языке сотрудника */
export const warnText = (lang, key, p = {}) => (W[key][aiLang(lang)] || W[key].ru)(p);
