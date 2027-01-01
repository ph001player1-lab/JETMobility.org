/**
 * Курс валют по дням (решение владельца 01.01.2027): платёж в долларах, евро или рублях считаем в батах по курсу дня,
 * когда его заплатили. Раньше портал помнил только последний курс и каждый день пересчитывал по нему все прошлые
 * оплаты: выручка и расчёты с инвесторами за прошлые дни «плыли».
 *
 * fx_days — курс каждого дня. Записан один раз и больше не меняется. Прошлое (с 1 августа 2026) — из fxHistory.json.
 * Деньги, которые лежат у нас сейчас (касса, счета, залоги), по-прежнему оцениваем по сегодняшнему курсу.
 */

import fs from 'node:fs';
import * as db from './db.js';
import { bangkokDay } from './util.js';

const DAY_MS = 86400000;
/** Курса за этот день нет (сервер не работал) — берём последний известный, но не старше */
const BACK_DAYS = 10;

/* «Сегодняшний» курс из currentRates(): только его заменяем курсом дня. Курс, который назвали сами (закрытый день, одна
   мерка для двух отчётов), — обычный объект, его не трогаем */
const live = new WeakSet();
export const markLive = (rates) => { live.add(rates); return rates; };

let Q = null;
const q = () => Q || (Q = {
  all: db.raw.prepare('SELECT day, rates FROM fx_days'),
  add: db.raw.prepare('INSERT OR IGNORE INTO fx_days (day, rates, source) VALUES (?, ?, ?)')
});
let days = null;
const book = () => (days ||= new Map(q().all.all().map((r) => [r.day, JSON.parse(r.rates)])));

/** Запомнить курс дня; уже записанный не меняем. true — записали */
export function saveFxDay(day, rates, source = 'live') {
  const own = Object.fromEntries(Object.entries(rates).filter(([k, v]) => k !== 'THB' && Number(v) > 0));
  if (!(own.USD > 0) || book().has(day)) return false;
  q().add.run(day, JSON.stringify(own), source);
  days = null;
  return true;
}

/** Прошлые курсы из файла — при запуске сервера (повторно ничего не меняет). Возвращает, сколько дней записали */
export function seedFxDays(file = new URL('./fxHistory.json', import.meta.url)) {
  const { codes, days: past } = JSON.parse(fs.readFileSync(file, 'utf8'));
  let n = 0;
  for (const [day, list] of Object.entries(past)) {
    if (book().has(day)) continue;
    const rates = Object.fromEntries(codes.map((c, i) => [c, list[i]]));
    q().add.run(day, JSON.stringify({ ...rates, USDT: rates.USD }), 'history');
    n++;
  }
  if (n) days = null;
  return n;
}

const dayOf = (when) => {
  if (typeof when === 'string' && /^\d{4}-\d\d-\d\d$/.test(when)) return when;
  const ms = typeof when === 'number' ? when : Date.parse(when || '');
  return Number.isFinite(ms) ? bangkokDay(ms) : null;
};

/** Записанный курс дня (или последнего дня перед ним); null — не знаем */
export function fxDay(when) {
  const day = dayOf(when);
  if (!day) return null;
  for (let i = 0; i <= BACK_DAYS; i++) {
    const r = book().get(i ? new Date(Date.parse(day) - i * DAY_MS).toISOString().slice(0, 10) : day);
    if (r) return r;
  }
  return null;
}

/** Курсы для денег этого дня (день, время или дата записи): { THB: 1, USD, … } */
export function ratesOn(when, rates) {
  return live.has(rates) ? { ...rates, ...fxDay(when) } : rates;
}
