/**
 * 🔎 Аналитик: правила чтения фото рабочей группы и их уверенность (решение владельца 14.12).
 * Отдельный файл без импортов: analyst.js читает правила при загрузке, а analystPhotos.js
 * через свои импорты сам приходит к analyst.js — так порядок загрузки не важен.
 */
export const PHOTO_RULES = { photo_vin: 93, photo_year: 92, photo_color: 90, photo_colour: 92, photo_km: 92, photo_check: 60 };
