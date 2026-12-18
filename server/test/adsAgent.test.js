// Реклама агента (решение владельца 18.12): «📣 Реклама Facebook» привязана к агенту — заявки с неё
// в его кабинете и в его клиентах, комиссия ему; чужого агента реклама не перебивает; ответ «Реклама»
// на «откуда узнали» агенту не засчитывается. Данные выдуманные.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDataDir } from './helpers.js';

tempDataDir();
const db = await import('../src/db.js');
await import('../src/documents.js');
const m = await import('../src/marketing.js');
const { agentCabinetData } = await import('../src/agent.js');
const { ownClientTails } = await import('../src/agentClients.js');

const agentId = m.saveSource({ name: 'Test Agent Ads', kind: 'agent', code: 'testagentads', costType: 'commission', costValue: 10 });
const otherId = m.saveSource({ name: 'Test Agent Other', kind: 'agent', code: 'testagentother', costType: 'commission', costValue: 10 });
const adsId = m.saveSource({ name: 'Test Ads', kind: 'ads', code: 'testfbads', channels: ['wa'], agentSourceId: agentId });

test('рекламный источник привязан к агенту; привязать можно только к агенту или партнёру', () => {
  assert.equal(m.sourceById(adsId).agentSourceId, agentId);
  assert.equal(m.creditedSource('testfbads').id, agentId);
  assert.equal(m.creditedSource('testagentother').id, otherId);
  assert.deepEqual(JSON.parse(m.agentCodes('testagentads')), ['testagentads', 'testfbads']);
  assert.deepEqual(JSON.parse(m.agentCodes('testagentother')), ['testagentother']);
  assert.throws(() => m.saveSource({ name: 'Bad', kind: 'ads', code: 'badads', agentSourceId: adsId }), /bad_agent/);
  // Не реклама — привязки нет
  const siteId = m.saveSource({ name: 'Test Site', kind: 'site', code: 'testsite', host: 'test.example', agentSourceId: agentId });
  assert.equal(m.sourceById(siteId).agentSourceId, null);
});

test('карточка объявления в первом сообщении: чат — с рекламы, объявление запомнено', () => {
  const code = m.rememberChatAd('wa:10000000001', { app: 'instagram', adId: '1201', title: 'Скутеры от 250 ฿', url: 'https://fb.me/x' });
  assert.equal(code, 'testfbads');
  assert.equal(m.chatRefOf('wa:10000000001'), 'testfbads');
  const ad = m.adOfChat('wa:10000000001');
  assert.equal(ad.app, 'Instagram');
  assert.equal(ad.title, 'Скутеры от 250 ฿');
  assert.equal(m.adOfChat('wa:10000000009'), null);
});

test('клиента другого агента реклама не забирает; сайт не перебивает рекламу агента', () => {
  m.rememberChatRef('wa:10000000002', 'hi [ref:testagentother]');
  m.rememberChatAd('wa:10000000002', { app: 'facebook', adId: '1202' });
  assert.equal(m.chatRefOf('wa:10000000002'), 'testagentother');
  m.rememberChatAd('wa:10000000003', { app: 'facebook', adId: '1203' });
  m.rememberChatRef('wa:10000000003', '[ref:testsite]');
  assert.equal(m.chatRefOf('wa:10000000003'), 'testfbads');
});

test('ответ «Реклама» на «откуда узнали» агенту не засчитывается', () => {
  assert.equal(m.resolveHeard('ads').code, null);
});

test('заявки с рекламы — в кабинете агента и среди его клиентов', async () => {
  db.createRequest({ channel: 'whatsapp', clientName: 'Test Client', clientPhone: '+10000000001', model: 'Test Scooter', sourceRef: 'testfbads' });
  db.createRequest({ channel: 'whatsapp', clientName: 'Test Other', clientPhone: '+10000000002', sourceRef: 'testagentother' });
  const data = await agentCabinetData({ email: 'agent@example.test', role: 'agent', sourceId: agentId }, new URL('http://x/'));
  const clients = (data.requests || []).map((r) => r.clientName || r.client || r.client_name);
  assert.ok(clients.includes('Test Client'), JSON.stringify(data.requests));
  assert.ok(!clients.includes('Test Other'));
  assert.ok(ownClientTails({ sourceId: agentId }).has('000000001'));
  assert.ok(!ownClientTails({ sourceId: agentId }).has('000000002'));
});

test('удалили агента — реклама остаётся без агента', () => {
  const tmpAgent = m.saveSource({ name: 'Tmp Agent', kind: 'agent', code: 'tmpagent' });
  const tmpAds = m.saveSource({ name: 'Tmp Ads', kind: 'ads', code: 'tmpads', agentSourceId: tmpAgent });
  m.deleteSource(tmpAgent);
  assert.equal(m.sourceById(tmpAds).agentSourceId, null);
});

test('разовая правка: источник «📣 Реклама Facebook» создаётся; без агента-источника №16 — без привязки', async () => {
  const { adsAgentSource } = await import('../src/oneOffFixes.js');
  adsAgentSource();
  const s = m.sourceByCode('fbads');
  assert.equal(s.kind, 'ads');
  assert.ok(s.channels.includes('wa'));
  // В тестовой базе №16 — не агент с 10 %: привязки нет, заявку #105 не трогаем
  assert.equal(s.agentSourceId, m.sourceById(16)?.kind === 'agent' && m.sourceById(16)?.costValue === 10 ? 16 : null);
  adsAgentSource();
  assert.equal(m.allSources().filter((x) => x.code === 'fbads').length, 1);
});
