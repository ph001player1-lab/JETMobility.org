// «Взял и молчит»: заявку взяли, а клиенту за 1 рабочий час так и не написали — ведущему строка
// в «Мой день» и push; за 3 рабочих часа — ещё админу и владельцу. Ответ клиенту (портал, телефон
// компании), отметка «📱 Веду с личного номера» или новый этап — тишина. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/opsRegistry.js');
const deals = await import('../src/requestDeals.js');
const { logClientIn } = await import('../src/botChats.js');
const { setDirect } = await import('../src/requestDirect.js');

// Рабочий день: 10:00–19:00 по Бангкоку
const NOW = Date.parse('2030-01-15T15:00:00+07:00');
const at = (hhmm) => new Date(Date.parse(`2030-01-15T${hhmm}:00+07:00`)).toISOString();
let n = 0;

/** Клиент WhatsApp написал боту; заявка из этого чата, взятая в takenAt */
function takenRequest(takenAt, extra = {}) {
  n += 1;
  const address = `66800${n}@s.whatsapp.net`;
  logClientIn({ channel: 'whatsapp', key: `wa:66800${n}`, address, name: 'Test Client', text: 'Hi, I need a car' });
  db.raw.prepare('UPDATE bot_chats SET last_client_at = ? WHERE address = ?').run(at('11:00'), address);
  const r = db.createRequest({ channel: 'whatsapp', clientChatId: address, clientName: 'Test Client', vehicleType: 'car', model: 'Test EV', dateFrom: '2030-02-01', dateTo: '2030-02-05', ...extra });
  db.takeRequest(r.id, 'portal:lena@test.dev', 'Lena');
  db.raw.prepare('UPDATE requests SET taken_at = ? WHERE id = ?').run(takenAt, r.id);
  return { r: db.getRequest(r.id), address };
}
const silentIds = () => new Map(deals.silentRequests(NOW).map((x) => [x.r.id, x]));

test('взял и молчит час — ведущему; три часа — и админу с владельцем', () => {
  const fresh = takenRequest(at('14:30'));          // 30 рабочих минут — ещё рано
  const hour = takenRequest(at('13:30'));           // 90 минут
  const long = takenRequest(at('10:30'));           // 270 минут
  const question = takenRequest(at('13:00'), { kind: 'question', model: null, dateFrom: null, dateTo: null });
  const s = silentIds();
  assert.ok(!s.has(fresh.r.id), 'меньше часа — не напоминаем');
  assert.deepEqual([s.get(hour.r.id)?.silent.minutes, s.get(hour.r.id)?.silent.boss], [90, false]);
  assert.equal(s.get(hour.r.id)?.leader, 'lena@test.dev', 'push — тому, кто взял');
  assert.deepEqual([s.get(long.r.id)?.silent.minutes, s.get(long.r.id)?.silent.boss], [270, true]);
  assert.ok(s.has(question.r.id), 'вопрос клиента без модели и дат — тоже: клиент ждёт человека');
});

test('ночь не в счёт: взяли вечером, утром в 10:30 — только 30 рабочих минут', () => {
  const evening = takenRequest(new Date(Date.parse('2030-01-14T18:50:00+07:00')).toISOString());
  const morning = Date.parse('2030-01-15T10:30:00+07:00');
  const x = deals.silentRequests(morning).find((y) => y.r.id === evening.r.id);
  assert.equal(x, undefined, '10 минут вечером + 30 утром = 40 — ещё не молчит');
  const later = deals.silentRequests(Date.parse('2030-01-15T11:00:00+07:00')).find((y) => y.r.id === evening.r.id);
  assert.equal(later?.silent.minutes, 70);
});

test('написал клиенту, отметил «личный номер», внёс бронь или отказ — не молчит', () => {
  const wrote = takenRequest(at('12:00'));
  db.raw.prepare('UPDATE bot_chats SET last_human_at = ? WHERE address = ?').run(at('12:05'), wrote.address);
  const before = takenRequest(at('12:00'));
  db.raw.prepare('UPDATE bot_chats SET last_human_at = ? WHERE address = ?').run(at('09:00'), before.address);
  const direct = takenRequest(at('12:00'));
  setDirect(direct.r.id, { channel: 'whatsapp', contact: '' }, { email: 'lena@test.dev', name: 'Lena' });
  const lost = takenRequest(at('12:00'));
  db.raw.prepare("INSERT INTO request_stages (request_id, stage, stage_at, stage_by, lost_reason) VALUES (?, 'lost', ?, 'Lena', 'no_answer')").run(lost.r.id, at('12:30'));
  const staff = takenRequest(at('12:00'), { sender: 'staff' });
  const agentCabinet = takenRequest(at('12:00'), { channel: 'agent' });
  const s = silentIds();
  assert.ok(!s.has(wrote.r.id), 'ответил клиенту после того, как взял');
  assert.ok(s.has(before.r.id), 'старое сообщение (до того, как взял) не считается');
  assert.ok(!s.has(direct.r.id), '«📱 Веду с личного номера» — разговор идёт там');
  assert.ok(!s.has(lost.r.id), 'этап уже не «В работе»');
  assert.ok(!s.has(staff.r.id), 'вопрос сотрудника — не клиент');
  assert.ok(!s.has(agentCabinet.r.id), 'заявка из кабинета агента — агент и есть контакт');
});

test('ответ с телефона клиента находится по номеру, если заявка с сайта (без чата)', () => {
  const r = db.createRequest({ channel: 'site', clientName: 'Site Client', clientPhone: '+66 81 234 5670', vehicleType: 'car', model: 'Test EV', dateFrom: '2030-02-01', dateTo: '2030-02-05' });
  db.takeRequest(r.id, 'portal:lena@test.dev', 'Lena');
  db.raw.prepare('UPDATE requests SET taken_at = ? WHERE id = ?').run(at('12:00'), r.id);
  assert.ok(silentIds().has(r.id), 'с сайта, никто не писал — молчит');
  logClientIn({ channel: 'whatsapp', key: 'wa:66812345670', address: '66812345670@s.whatsapp.net', phone: '+66812345670', name: 'Site Client', text: 'hello' });
  db.raw.prepare('UPDATE bot_chats SET last_client_at = ?, last_human_at = ? WHERE address = ?').run(at('12:10'), at('12:20'), '66812345670@s.whatsapp.net');
  assert.ok(!silentIds().has(r.id), 'менеджер написал ему в WhatsApp — уже не молчит');
});

test('в карточке сделки — silent; через 7 дней уже не напоминаем', async () => {
  const old = takenRequest(new Date(NOW - 8 * 86400000).toISOString());
  assert.ok(!silentIds().has(old.r.id));
  const fresh = takenRequest(at('13:00'));
  const ctx = await deals.dealContext();
  const d = deals.dealOf(db.getRequest(fresh.r.id), { ...ctx, now: NOW });
  assert.equal(d.silent?.minutes, 120);
});
