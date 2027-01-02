/**
 * 🛵 Автопилот, модуль «Курьеры» (решение владельца 01.01.2027). До сих пор задания «забрать», «поменять» и «отвезти» писал
 * курьерам один менеджер, руками, с рабочего телефона. Теперь это делает бот:
 *   — лично, в тот же чат, где писал менеджер (рабочий телефон), иначе в чат с номером компании; переписки нет — в группу с «@»;
 *   — в рабочую группу — одна короткая строка: кого спросили. Больше сообщений группа не получает;
 *   — назначенному в отчёте, а если никого не назвали — тем, кто на смене. Первый ответивший «ок» (слово, лайк, фото) едет,
 *     остальным — одной строкой, что дело уже взяли;
 *   — молчат 30 минут — запасной (Джеки), ещё 15 — красное на пульте (это умеет apTasks.js);
 *   — завтрашние — накануне с 17:00, сегодняшние — сразу, ночью не пишем;
 *   — перенесли, поменялся адрес или сумма — исправленная версия тому, кто едет; отменили — «ехать не нужно»;
 *   — кто везёт технику клиенту, получает договор PDF.
 * Одно дело — одно сообщение человеку (courierRuns.js). Что написал менеджер сам, бот не повторяет: ждёт 30 минут ответа.
 */
import * as db from './db.js';
import { bangkokDay, addDaysIso, BANGKOK_MS, nowIso } from './util.js';
import { isOn, recipients } from './autopilot.js';
import { registerModule, groupMissing, onAction, wa, courierHooks } from './apRegistry.js';
import { openEvent, closeEvent, logEvent } from './apEvents.js';
import { night, readReply } from './apPeople.js';
import { bookedReport } from './deliveries.js';
import { isTaskOff } from './courierTasks.js';
import { addRun, setRun, runById, runOfJob, openRuns, sigOf, jobText, copyText, offText, busyText, pdfText, severalText, carOf, headRu, whenOf } from './courierRuns.js';
import { chromiumPath } from './docs/pdf.js';
import { L, J } from './phrase.js';

const MODULE = 'couriers';
registerModule(MODULE, groupMissing);
// Запасному — то же задание на его языке, без перевода чужого текста
courierHooks.text = (batch, lang) => { const r = runById(Number(String(batch).slice(1))); return r?.data.t ? jobText(r.data.t, r.day, lang) : null; };

const MIN = 60000, HOUR = 60 * MIN;
/** С этого часа накануне раздаём завтрашние дела */
const EVENING_H = 17;
/** Написал человек с «@» — даём ему время получить «ок» */
const HAND_MS = 30 * MIN;
/** Дело из группы старше этого, которое мы видим впервые, не раздаём: его давно сделали или решили иначе */
const OLD_MS = 12 * HOUR;
/** Задания нет в списке дольше — значит, правда отменили, а не список мигнул */
const GONE_MS = 10 * MIN;
/** Задание группы живёт в списке двое суток (courierTasks.js) */
const LIST_MS = 47 * HOUR;
const STABLE_MS = MIN;
const UNCLEAR_MS = 30 * MIN;
const PER_TICK = 4;
const BOT = { email: 'autopilot', name: 'Автопилот' };

/** «on my way», «I'll take», «ไปเดี๋ยวนี้» — тоже «беру», а «what time?» — нет */
const GO = /^(?:(?:i(?:'?m|\s+am|\s+will|'?ll|\s+can)?\s+)?(?:on\s+(?:my|the)\s+way|going|go|coming|can(?:\s+do)?|will\s+(?:do|go|take)|take(?:\s+it)?|еду|поеду|беру|возьму|смогу|сделаю)(?!\p{L})|เดี๋ยวไป|กำลังไป|ไปได้|ไปเอง|รับงาน|จัดการให้)/iu;
/** Отказ посреди фразы: «sorry, cannot», «I can't today», «ไม่ว่างค่ะ». «No problem» — это «да» */
const CANT = /(?<!\p{L})(?:can\s*not|can['’]?t|cant|unable|not\s+(?:possible|available|free)|busy|не\s+(?:могу|смогу|получится|успе\p{L}+)|занят\p{L}*)(?!\p{L})|ไม่ได้|ไม่ว่าง|ไม่สะดวก|ติดงาน/iu;
const says = (text) => { const r = readReply(text); return r === 'ok' || r === 'no' ? r : CANT.test(String(text || '')) ? 'no' : GO.test(String(text || '').trim()) || /^no\s+problem/i.test(String(text || '').trim()) ? 'ok' : r; };
const low = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
const hourOf = (now) => new Date(now + BANGKOK_MS).getUTCHours();
const clock = (now) => new Date(now + BANGKOK_MS).toISOString().slice(11, 16);

let Q = null;
const q = () => Q || (Q = {
  replies: db.raw.prepare('SELECT text FROM wa_messages WHERE quoted_id = ? LIMIT 20'),
  hand: db.raw.prepare("SELECT text FROM wp_messages WHERE chat = ? AND who = 'we' AND at > ? AND text LIKE ? LIMIT 20")
});

const tasksApi = () => import('./apTasks.js');
const sayApi = () => import('./apStaff.js');
let toFiles = async (to, files, caption) => (await import('./wabot.js')).wabotSendFiles(to, { files, caption, logText: caption }, { who: 'bot' });
let makePdf = async (row) => (await import('./documents.js')).documentPdf(row);
let canPdf = () => Boolean(chromiumPath());
/** Тестам: свой путь для файла и свой PDF */
export const setCourierFiles = (send, pdf) => { toFiles = send; makePdf = pdf; canPdf = () => true; };

/* ------------------------------------------------------------ Что и кому */

/** Деньги доставки: в отчёте о брони они все (аренда, залог, итого, что уже заплатили); телефоны получателей курьеру не нужны */
function withMoney(t, day) {
  if (t.task !== 'deliver') return t;
  let lines = [];
  try { lines = (JSON.parse(bookedReport(t.plate, day)?.row?.data || '{}').fields?.money || []).map((m) => m.text); } catch { /* останутся строки задания */ }
  lines = lines.map((s) => String(s || '').replace(/[\u2066-\u2069]/g, '').replace(/\s*(?:to|by)?\s*@\+?\S+/giu, '').replace(/\(\s*\)/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 9);
  return lines.length ? { ...t, money: lines } : t;
}

const phoneOf = (p) => p.phones[0];
/** Лично — сначала рабочий телефон: там курьерам писал менеджер */
const directOf = (p) => ['work', 'bot'].map((id) => p.channels.find((c) => c.id === id && c.state === 'open')).find(Boolean) || null;

/** Кого спросить: назван в отчёте → кто на смене → кто был на связи со вчера → все курьеры, с кем есть переписка */
function crewFor(who, people, list) {
  const named = who.map((n) => list.find((x) => low(x.name) === low(n))).filter(Boolean);
  if (named.length) return named;
  const find = (p) => list.find((x) => x.staffId === p.id);
  // У кого сегодня выходной, того не дёргаем
  const free = people.filter((p) => !p.off), on = free.filter((p) => p.shift), seen = free.filter((p) => p.at);
  return (on.length ? on : seen.length ? seen : free).map(find).filter((p) => p && (on.length || seen.length || directOf(p)));
}

/** Уже написал человек: с рабочего телефона курьеру ушло сообщение с этим номером или задание поручили с пульта */
const SAME_WORK = { deliver: /отвез|достав|deliver|ส่ง/iu, pickup: /забр|забер|pick|collect|รับ/iu, change: /помен|замен|chang|swap|เปลี่ยน/iu };
const byHand = (t, crew, given, now) => given.some((x) => x.kind === 'task' && !x.batch && SAME_WORK[t.task]?.test(`${x.ru || ''} ${x.text}`) && ['wait', 'taken', 'answered'].includes(x.state) && now - Date.parse(x.at) < 20 * HOUR) || crew.some((p) => p.phones.some((d) => q().hand.all(`wa:work:${d}`, new Date(now - 20 * HOUR).toISOString(), `%${t.plate}%`).some((m) => SAME_WORK[t.task]?.test(m.text))));

/** Спросить этих людей об этом деле. Возвращает имена, кому ушло */
async function ask(run, t, crew, now) {
  const { send, setBatch } = await tasksApi();
  const { say } = await sayApi();
  const { group, connected } = wa.link();
  const batch = `c${run.id}`, title = `${headRu(t.task)}: ${carOf(t)}`, ru = jobText(t, run.day, 'ru');
  const base = { card: t.vehicleId ? `v:${t.vehicleId}` : null, kind: 'task', ready: true, ru, title, plate: t.plate, vehicleId: t.vehicleId };
  const direct = crew.map((p) => ({ p, c: directOf(p) })).filter((x) => x.c);
  const sent = [];
  for (const { p, c } of direct) {
    try {
      const task = await send({ ...base, to: { type: 'person', key: p.key }, channel: c.id, text: jobText(t, run.day, p.lang) }, BOT, now);
      setBatch(task.id, batch, run.copy_id);
      sent.push({ p, id: task.id });
    } catch (err) { console.error(`Couriers: ${t.task} ${t.plate} not sent to ${p.name}:`, err.code || err.message); }
  }
  if (sent.length) {
    // Копия — один раз на дело. Кому лично написать нельзя, того отмечаем здесь
    if (!run.copy_id && group && connected) {
      const rest = crew.filter((p) => !direct.some((x) => x.p === p));
      try {
        const copy = await say({ place: 'group', to: group, text: copyText(t, run.day, sent.map((x) => x.p.name), rest.map(phoneOf)), kind: 'answer', ask: false, raw: true, mentions: rest.map(phoneOf) }, now);
        if (copy) { run.copy_id = copy; setRun(run.id, { copy_id: copy }); for (const x of sent) setBatch(x.id, batch, copy); }
      } catch (err) { console.error('Couriers: group copy not sent:', err.code || err.message); }
    }
    return sent.map((x) => x.p.name);
  }
  if (!crew.length || !group || !connected) return [];
  const th = crew.some((p) => p.lang === 'th');
  const text = [...(th ? [jobText(t, run.day, 'th')] : []), jobText(t, run.day, 'en')].join('\n\n').slice(0, 1480);
  try {
    const task = await send({ ...base, to: { type: 'group', keys: crew.map((p) => p.key) }, channel: 'group', text }, BOT, now);
    setBatch(task.id, batch);
    return crew.map((p) => p.name);
  } catch (err) { console.error(`Couriers: ${t.task} ${t.plate} not sent to the group:`, err.code || err.message); return []; }
}

/** Пора ли раздавать это дело впервые: 'send' | 'wait' | 'skip' */
function timeTo(t, day, now) {
  const today = bangkokDay(now), group = !/^[dr]:/.test(t.id), age = t.ts ? now - Date.parse(t.ts) : 0;
  if (day < today) return 'skip';
  if (group || t.now) {
    // Кто-то уже ответил «ок» под заданием в группе: дело взяли
    if (age > OLD_MS || q().replies.all(t.msg || t.id).some((m) => readReply(m.text) === 'ok')) return 'skip';
    // Человек отметил курьера сам: через полчаса без ответа напоминаем лично
    return t.who.length && age < HAND_MS ? 'wait' : 'send';
  }
  if (day === today) return t.at && t.at < clock(now - HOUR) ? 'skip' : 'send';
  return hourOf(now) >= EVENING_H ? 'send' : 'wait';
}

async function first(t, view, list, now) {
  const day = t.job.split(':').pop();
  const when = timeTo(t, day, now);
  if (when !== 'send') return false;
  const full = withMoney(t, day), crew = crewFor(t.who, view.people, list);
  const facts = { t: full, crew: crew.map((p) => p.key) };
  if (t.hand || byHand(t, crew, t.vehicleId ? (await tasksApi()).tasksOfCard(`v:${t.vehicleId}`, now) : [], now)) { addRun({ job: t.job, task: t.task, day, state: 'hand', sig: sigOf(full), data: facts }, now); return false; }
  const run = addRun({ job: t.job, task: t.task, day, sig: sigOf(full), data: facts }, now);
  const names = await ask(run, full, crew, now);
  setRun(run.id, { data: { ...facts, names } });
  if (!names.length) await nobody({ ...run, data: { ...facts, names } }, now);
  else console.log(`Couriers: ${t.task} ${t.plate} for ${day} -> ${names.join(', ')}`);
  return true;
}

/* ------------------------------------------------------------ Ответили */

const accepted = (x) => x.state === 'taken' || (x.state === 'answered' && says(x.answer) === 'ok');
const declined = (x) => x.state === 'answered' && says(x.answer) === 'no';
const refusedLater = (x) => { try { return JSON.parse(x.talk || '[]').some((m) => says(m.text) === 'no'); } catch { return false; } };

async function tellDirect(x, text, now) {
  const { say } = await sayApi();
  if (x.channel === 'group') return;
  await say({ place: 'direct', to: x.address, key: x.who, text, lang: x.lang, kind: 'answer', ask: false }, now).catch((err) => console.error('Couriers: note not sent:', err.code || err.message));
}

/** Куда писать тому, кто едет: за спрошенного мог взять запасной — тогда это его чат, а не чат спрошенного */
function addressed(x, run, list) {
  if (run.state !== 'taken' || x.who === run.taken_key || x.channel === 'group') return x;
  const p = list.find((y) => y.key === run.taken_key), c = p && directOf(p);
  return c ? { ...x, who: p.key, address: c.address, channel: c.id, lang: p.lang } : null;
}

/** Одним «ок» взял несколько дел: перечисляем их одной строкой, чтобы лишнее он сразу вернул */
let justTook = [];
async function several(now) {
  const byAnswer = Map.groupBy(justTook.filter(({ x }) => x.answer_id), ({ x }) => `${x.answer_key}:${x.answer_id}`);
  justTook = [];
  for (const list of byAnswer.values()) if (list.length > 1) await tellDirect(list[0].x, severalText(list.map(({ run }) => run), list[0].x.lang), now);
}

/** Первый, кто взял, едет; остальным — что ехать не нужно */
async function took(run, rows, x, list, now) {
  const { closeTask } = await tasksApi();
  const name = list.find((p) => p.key === x.answer_key)?.name || x.answer_by || x.name;
  justTook.push({ run, x });
  setRun(run.id, { state: 'taken', taken_by: name, taken_key: x.answer_key || x.who, taken_at: x.answer_at || new Date(now).toISOString() });
  for (const r of rows) {
    if (!['wait', 'taken', 'answered'].includes(r.state)) continue;
    if (r.id !== x.id) closeTask(r.id, BOT, 'done');
    if (r.who !== (x.answer_key || x.who)) await tellDirect(r, busyText(run.data.t, name, r.lang), now);
  }
  closeEvent(`nocrew:${run.id}`, { answer: `взял ${name}` });
}

/** Отказались все, кого спросили, или ответили не про то: следующий по смене, потом запасной, потом диспетчер */
async function next(run, view, list, now) {
  const { backupPerson } = await tasksApi();
  const was = new Set(run.data.crew || []);
  const more = view.people.filter((p) => p.shift).map((p) => list.find((x) => x.staffId === p.id)).filter((p) => p && !was.has(p.key));
  const p = more[0] || [backupPerson(list)].find((x) => x && !was.has(x.key)) || null;
  if (!p) return nobody(run, now);
  const names = await ask(run, run.data.t, [p], now);
  setRun(run.id, { data: { ...run.data, crew: [...was, p.key], names: [...(run.data.names || []), ...names], asked_at: new Date(now).toISOString() } });
}

const NO_CREW = { deliver: (c) => L`Курьера нет, нужно отвезти: ${c}`, pickup: (c) => L`Курьера нет, нужно забрать: ${c}`, change: (c) => L`Курьера нет, нужно поменять: ${c}` };
async function nobody(run, now) {
  const t = run.data.t;
  if (run.data.red) return;
  setRun(run.id, { data: { ...run.data, red: new Date(now).toISOString() } });
  const e = openEvent({ module: MODULE, kind: 'nocrew', level: 'red', key: `nocrew:${run.id}`, title: NO_CREW[t.task](carOf(t)), plate: t.plate,
    text: J([L`Время: ${whenOf(t, run.day)}`, t.location ? L`Место: ${t.location}` : '', run.data.names?.length ? L`Спросили: ${run.data.names.join(', ')}. Никто не взял.` : 'Спросить некого: на смене никого, личной переписки нет.'], '\n'),
    data: { vehicleId: t.vehicleId, deliver: t.task === 'deliver', runId: run.id } });
  const to = recipients();
  if (e.fresh && to.length) await (await import('./apAlerts.js')).notify(e, { to }).catch((err) => console.error('Couriers: owner not told:', err.message));
}

/** Ответ есть, но это не «ок» и не «нет»: «what time?». Решает человек одной кнопкой; молчит полчаса — спрашиваем следующего */
function unclear(run, x) {
  const t = run.data.t;
  openEvent({ module: MODULE, kind: 'courierword', level: 'yellow', key: `word:${run.id}:${x.id}`, title: L`Курьер спрашивает: ${carOf(t)}`, plate: t.plate, text: `${x.answer_by || x.name}: «${x.answer_ru || x.answer}»`,
    data: { vehicleId: t.vehicleId, deliver: t.task === 'deliver', runId: run.id, taskId: x.id, acts: [{ act: 'couriertook', value: '1', label: 'Да, едет', main: true }, { act: 'couriernext', value: '1', label: 'Спросить другого' }] } });
}
onAction('couriertook', async ({ event }) => {
  const run = openRuns().find((r) => r.id === event.data?.runId);
  const rows = run ? (await tasksApi()).batchOf(`c${run.id}`) : [];
  const x = rows.find((r) => r.id === event.data.taskId);
  if (!run || run.state !== 'asked' || !x) return 'Это дело уже решено';
  await took(run, rows, x, (await tasksApi()).roster(), Date.now());
  return `Хорошо, едет ${x.answer_by || x.name}`;
});
onAction('couriernext', ({ event }) => {
  const run = openRuns().find((r) => r.id === event.data?.runId);
  if (!run || run.state !== 'asked') return 'Это дело уже решено';
  setRun(run.id, { data: { ...run.data, skip: [...(run.data.skip || []), event.data.taskId] } });
  return 'Хорошо, спрошу следующего';
});

async function answers(run, view, list, now) {
  const { batchOf, refuseTask } = await tasksApi();
  const rows = batchOf(`c${run.id}`);
  if (run.state === 'taken') {
    const mine = rows.find((x) => x.answer_at && (x.answer_key || x.who) === run.taken_key && ['taken', 'answered'].includes(x.state));
    if (!mine || !refusedLater(mine)) return run;
    refuseTask(mine.id);
    run = setRun(run.id, { state: 'asked', taken_by: null, taken_key: null, taken_at: null });
    logEvent({ module: MODULE, kind: 'refused', title: `${mine.answer_by || mine.name} не едет: ${carOf(run.data.t)}`, plate: run.data.t.plate });
    if (!night(now)) await next(run, view, list, now);
    return runOfJob(run.job);
  }
  for (const x of rows.filter(declined)) { refuseTask(x.id); x.state = 'no'; }
  const hit = rows.filter(accepted).sort((a, b) => String(a.answer_at).localeCompare(String(b.answer_at)))[0];
  if (hit) { await took(run, rows, hit, list, now); for (const x of rows) closeEvent(`word:${run.id}:${x.id}`, { answer: 'взяли' }); return runOfJob(run.job); }
  const skip = new Set(run.data.skip || []);
  const odd = rows.filter((x) => x.state === 'answered' && !skip.has(x.id));
  if (rows.some((x) => x.state === 'wait' && x.red_at)) { await nobody(run, now); return runOfJob(run.job); }
  const fresh = odd.filter((x) => now - Date.parse(x.answer_at) < UNCLEAR_MS);
  for (const x of fresh) unclear(run, x);
  if (rows.length && !rows.some((x) => x.state === 'wait') && !fresh.length && !night(now) && !run.data.red) {
    for (const x of odd) closeEvent(`word:${run.id}:${x.id}`, { answer: 'спросили другого' });
    await next(run, view, list, now);
  }
  return runOfJob(run.job);
}

/* ------------------------------------------------------------ Изменилось, отменили, сделали */

/** Кому сообщать о перемене: кто едет, а пока никто не взял — всем, кого спросили */
const holders = (run, rows, list) => rows.filter((x) => (run.state === 'taken' ? (x.answer_key || x.who) === run.taken_key && ['taken', 'answered'].includes(x.state) : x.state === 'wait')).map((x) => addressed(x, run, list)).filter(Boolean);

async function changed(run, t, list, now) {
  const sig = sigOf(t);
  if (sig === run.sig) { if (run.data.next) setRun(run.id, { data: { ...run.data, next: null, gone: null } }); return; }
  // Форму правят по полю: ждём, пока новая версия постоит минуту
  if (run.data.next?.sig !== sig) { setRun(run.id, { data: { ...run.data, next: { sig, at: now }, gone: null } }); return; }
  if (now - run.data.next.at < STABLE_MS) return;
  const { batchOf } = await tasksApi();
  for (const x of holders(run, batchOf(`c${run.id}`), list)) {
    if (x.channel !== 'group') await tellDirect(x, jobText(t, run.day, x.lang, { changed: true }), now);
    else await (await sayApi()).say({ place: 'group', to: x.address, text: jobText(t, run.day, 'en', { changed: true }), kind: 'answer', ask: false, raw: true }, now).catch((err) => console.error('Couriers: change not sent:', err.code || err.message));
  }
  setRun(run.id, { sig, data: { ...run.data, t, next: null, gone: null } });
  logEvent({ module: MODULE, kind: 'changed', title: `Курьеру ушло изменение: ${carOf(t)}`, plate: t.plate });
}

/** Задания больше нет: выдали или приняли — дело сделано; иначе его отменили, и курьеру надо об этом знать */
async function gone(run, cars, list, now) {
  const t = run.data.t;
  const finish = async (state) => {
    const { batchOf, closeTask } = await tasksApi();
    const rows = batchOf(`c${run.id}`);
    if (state === 'cancelled') for (const x of holders(run, rows, list)) await tellDirect(x, offText(t, run.day, x.lang), now);
    for (const x of rows) { if (x.state === 'wait') closeTask(x.id, BOT, 'done'); closeEvent(`word:${run.id}:${x.id}`, { answer: 'дело закрыто' }); }
    closeEvent(`nocrew:${run.id}`, { answer: 'дело закрыто' });
    setRun(run.id, { state, done_at: new Date(now).toISOString() });
  };
  // Вчерашнее и старое сообщение группы просто вышли из списка
  if (run.day < bangkokDay(now) || (t.ts && !/^[dr]:/.test(t.id) && now - Date.parse(t.ts) > LIST_MS)) return finish('done');
  if (!run.data.gone) { setRun(run.id, { data: { ...run.data, gone: now } }); return undefined; }
  if (now - run.data.gone < GONE_MS) return undefined;
  const rent = cars.find((c) => c.plate === t.plate)?.status === 'rent';
  const done = !isTaskOff(t.id) && (t.task === 'deliver' ? rent : t.task === 'pickup' ? !rent : true);
  if (!done && night(now)) return undefined;
  return finish(done ? 'done' : 'cancelled');
}

/** Везёт технику клиенту: договор PDF, как только он готов. Три неудачи — больше не пробуем, договор есть в портале */
async function contract(run, list, now) {
  if (run.task !== 'deliver' || run.state !== 'taken' || run.pdf_at || night(now) || (run.data.pdf || 0) >= 3) return;
  const p = list.find((x) => x.key === run.taken_key), c = p && directOf(p);
  if (!c) return;
  const docs = await import('./documents.js');
  const row = docs.contractToIssue(run.data.t.plate, run.day);
  if (!row || !canPdf()) return;
  try {
    const buffer = await makePdf(row);
    await toFiles(c.address, [{ buffer, name: docs.fileName(row), mime: 'application/pdf', ext: 'pdf' }], pdfText(run.data.t, p.lang));
    setRun(run.id, { pdf_at: nowIso() });
  } catch (err) {
    console.error(`Couriers: contract ${run.data.t.plate} not sent:`, err.code || err.message);
    setRun(run.id, { data: { ...run.data, pdf: (run.data.pdf || 0) + 1 } });
  }
}

/* ------------------------------------------------------------ Каждые 20 секунд */

let busy = false;
/** Возвращает, сколько новых дел роздали. view, cars — тестам */
export async function couriersTick(now = Date.now(), given = {}) {
  if (!isOn(MODULE) || busy) return 0;
  busy = true;
  try {
    const cars = given.cars || await (await import('./gameDesk.js')).fleetNow();
    const { couriersNow } = await import('./pultFacts.js');
    const view = given.view || await couriersNow(cars, now);
    const list = (await tasksApi()).roster(now);
    const live = new Map();
    for (const t of view.tasks) if (!live.has(t.job)) live.set(t.job, t);
    for (const r of openRuns()) {
      const run = await answers(r, view, list, now);
      if (!run || !['asked', 'taken'].includes(run.state)) continue;
      const t = live.get(run.job);
      if (t) { if (!night(now)) await changed(run, withMoney(t, run.day), list, now); } else if (!view.failed) await gone(run, cars, list, now);
      await contract(runOfJob(run.job) || run, list, now);
    }
    await several(now);
    if (night(now)) return 0;
    let n = 0;
    for (const [job, t] of live) {
      if (n >= PER_TICK) break;
      if (!runOfJob(job) && await first(t, view, list, now)) n += 1;
    }
    return n;
  } finally { busy = false; }
}

/** Дела, которые уже розданы на сегодня и завтра, — экрану модуля */
export const runsNow = (now = Date.now()) => openRuns().filter((r) => r.day >= bangkokDay(now) && r.day <= addDaysIso(bangkokDay(now), 1)).length;

export function startCouriers() {
  setInterval(() => couriersTick().catch((err) => console.error('Couriers:', err.message)), 20000).unref();
}
