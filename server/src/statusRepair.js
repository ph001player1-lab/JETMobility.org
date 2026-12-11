/**
 * Разовое исправление статусов (после обновления, один раз):
 *  1) аренда, которую портал только прятал за отметкой «Верно: Автопрокат» (в портале — без возврата),
 *     закрывается в самом портале датой этой отметки;
 *  2) аренда, которую не закрыл возврат из «＋ Операция» (возврат решил, что техника уже свободна, —
 *     так показывала отметка «Верно: Автопрокат»), закрывается временем этого возврата.
 * Закрытие — исправление: без отчёта в рабочую группу. Ждёт данных Автопроката (без них не понять, что прятала отметка).
 */
import * as db from './db.js';
import { getPortalSnapshot } from './fleet.js';
import { getWsSnapshot } from './ws/sync.js';
import { addCheck, closeHiddenRent } from './vehicleStatus.js';

const FLAG = 'status_fix_hidden_rents_v1';
const STAFF = { email: 'system', name: 'Портал (исправление)' };
const DAY_MS = 86400000;

const q = {
  // Проведённые операции (не отменённые) за последние дни — среди них возвраты
  done: db.raw.prepare("SELECT id, hint, form, done_at FROM op_drafts WHERE status = 'done' AND (state IS NULL OR state != 'cancelled') AND done_at >= ? ORDER BY done_at")
};

const parse = (v) => { try { return JSON.parse(v || 'null'); } catch { return null; } };
const ddmm = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 10).split('-').reverse().join('.');

/** Исправить сейчас: [{ plate, why: 'check' | 'return', at }] — что закрыто */
export async function fixHiddenRents(now = Date.now()) {
  const fixed = [];
  // 1) «Верно: Автопрокат» прячет аренду портала: в WS не аренда, в портале — аренда без возврата
  for (const car of (await getPortalSnapshot())?.cars || []) {
    const s = car.source || {};
    if (s.kind !== 'check' || s.choice !== 'ws' || car.portalStatus !== 'rent' || !car.wsStatus || car.wsStatus === 'rent') continue;
    const at = Date.parse(s.at) || now;
    // Та же отметка «Верно: Автопрокат» — уже с закрытой арендой (подпись портала новая, отметка остаётся в силе)
    addCheck(car, 'ws', STAFF, `разовое исправление: аренда закрыта на дату отметки ${ddmm(at)}`, at);
    fixed.push({ plate: car.plate, why: 'check', at: new Date(at).toISOString() });
  }
  // 2) Возврат из «＋ Операция» после начала аренды, а аренда в портале всё ещё открыта
  const returns = q.done.all(new Date(now - 90 * DAY_MS).toISOString())
    .map((r) => ({ id: r.id, at: Date.parse(r.done_at), form: parse(r.form) || {}, hint: r.hint }))
    .filter((r) => (r.form.kind || r.hint) === 'return' && Number(r.form.vehicleId) > 0);
  for (const car of (await getPortalSnapshot())?.cars || []) {
    if (car.portalStatus !== 'rent') continue;
    const rent = (car.plan || []).find((p) => p.kind === 'rent' && p.src !== 'ws' && p.active);
    if (!rent?.startTs) continue;
    const ret = returns.filter((r) => Number(r.form.vehicleId) === car.vehicleId && r.at > rent.startTs).pop();
    if (!ret) continue;
    closeHiddenRent(car, STAFF, ret.at, `Возврат из «＋ Операция» ${ddmm(ret.at)} — аренда в портале закрыта (исправление)`);
    fixed.push({ plate: car.plate, why: 'return', at: new Date(ret.at).toISOString() });
  }
  return fixed;
}

/** После старта: один раз, как только есть данные Автопроката (проверка раз в 2 минуты, не дольше 3 часов) */
export function startHiddenRentFix() {
  if (db.getSetting(FLAG)) return;
  let tries = 0;
  const timer = setInterval(async () => {
    tries += 1;
    if (tries > 90) return clearInterval(timer);
    if (!getWsSnapshot()) return;
    clearInterval(timer);
    try {
      const fixed = await fixHiddenRents();
      db.setSetting(FLAG, new Date().toISOString());
      console.log(`Status fix: ${fixed.length} portal rent(s) closed${fixed.length ? ` — ${fixed.map((f) => `${f.plate} (${f.why}, ${f.at.slice(0, 10)})`).join(', ')}` : ''}`);
    } catch (err) {
      console.error('Status fix failed:', err.message);
    }
  }, 2 * 60000);
  timer.unref?.();
}
