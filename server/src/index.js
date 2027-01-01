/**
 * ============================================================================
 * KOKON BOT — HTTP-сервер
 * ============================================================================
 *   GET  /health             — проверка, что сервер жив (без секретов):
 *                              Telegram, рабочая группа, Google-таблица,
 *                              WS.Автопрокат
 *   POST /webhooks/telegram  — обновления от Telegram (проверяется секрет)
 *   /api/staff/*             — сайт сотрудников (staffPortal.js)
 *   /diag/*                  — служебная диагностика по ключу DIAG_TOKEN (diag.js)
 *   /api/public/*            — открытое API сайта (publicApi.js)
 *   остальные GET на доменах сайта (jetmobility.org, kokoncar.com) — страницы
 *                              сайта, sitemap.xml, robots.txt (site/index.js)
 * ============================================================================
 */

// Первым: журнал сервера пишется и в файл (для диагностики)
import './logCapture.js';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { config } from './config.js';
import { HttpError, sendJson, readBody, requestUrl } from './http.js';
import { staffRoute } from './staffPortal.js';
import { publicRoute } from './publicApi.js';
import { handleSite } from './site/index.js';
import { mailEnabled } from './mail.js';
import { telegramEnabled, webhookSecret, setupTelegram } from './telegram/api.js';
import { handleUpdate } from './telegram/handler.js';
import { inChatOrder } from './chatQueue.js';
import { getStaffChatId } from './staff.js';
import { fleetStatus, warmUpFleet } from './fleet.js';
import { applyPhotoFixes } from './photoFixes.js';
import { startWsSync, wsSyncStatus } from './ws/sync.js';
import { startWsRentHistory } from './ws/rentHistory.js';
import { startMorningSummary } from './morning.js';
import { startDailyReports } from './dailyReports.js';
import { startWixStats } from './wixStats.js';
import { startSalesReview } from './salesReview.js';
import { startServerStats, recordRequest, version, alertAdminsOnce } from './serverStats.js';
import { startAgents } from './agent.js';
import { startAgentPayouts } from './agentPayouts.js';
import { startAgentMarks } from './agentMarks.js';
import { startRequestLinks } from './requestLinks.js';
import { startAnalyst } from './analyst.js';
import { startUncertainty } from './uncertainty.js';
import { startLearning } from './learning.js';
import { startWabotLink, wabotInbox, staffLink } from './wabot.js';
import { keepIncoming, startInbox, inboxBusy, workOn } from './inbox.js';
import { pauseBursts } from './burst.js';
import { joinsThinking, telegramWaits } from './channels/telegram.js';
import { startAnalystQuestions } from './analystQuestions.js';
import { startInventory } from './inventory.js';
import { startGroupContracts } from './groupContracts.js';
import { startInvestors } from './investor.js';
import { startInvestorSheet, updateInvestorSheets } from './investorBook.js';
import { startItSettings } from './itSettings.js';
import { startBackups } from './backup.js';
import { startNightCopies } from './backupNight.js';
import { handleSignPage } from './documents.js';
import { startJournal } from './journal/start.js';
import { handleDiag } from './diag.js';
import { startGroupFinance } from './groupFinance.js';
import { startFinBot } from './finbot.js';
import { startFinDaily } from './finDaily.js';
import { startBalance } from './balance.js';
import { startAccounts } from './accounts.js';
import { startAlerts } from './apAlerts.js';
import { startDiscounts } from './apDiscount.js';
import { startDeals } from './apDeal.js';
import { startMoney } from './apMoney.js';
import { startPickup } from './apPickup.js';
import { startStaff } from './apStaff.js';
import { startTasks } from './apTasks.js';
import { startDesk } from './desk.js';
import { startCash } from './apCash.js';
import { startContract } from './apContract.js';
import { startCouriers } from './apCouriers.js';
import { startPhone } from './workPhone.js';
import { startVehicleValues } from './vehicleValues.js';
import { startVehicleCare } from './vehicleCare.js';
import { startServiceJobs } from './serviceJobs.js';
import { startMotivation } from './motivation.js';
import { startInspector } from './inspector.js';
import { startDispatcher } from './logistics.js';
import { startReminders } from './botReminders.js';
import { startFollowups } from './requestFollowup.js';
import { startSnatched } from './requestSnatched.js';
import { startPush } from './push.js';
import { startProblemPush } from './problemPush.js';
import { startLeadRoute } from './leadRoute.js';
import { startGuardAfter } from './guardAfter.js';
import { startOneOffFixes } from './oneOffFixes.js';
import { seedFxDays } from './fxDays.js';
import { keepRates } from './finance.js';
import { firstDaysOff } from './daysOff.js';
import { count, noteSlow, stopwatch, startMetrics, watchRequest } from './metrics.js';
import { startHiddenRentFix } from './statusRepair.js';

const STARTED_AT = new Date();
// Подключение к Telegram и другим сервисам: Node по умолчанию ждёт каждый адрес (IPv6/IPv4) всего 250 мс,
// при медленной сети все попытки обрываются («fetch failed»). Даём адресу до 2 с.
if (typeof net.setDefaultAutoSelectFamilyAttemptTimeout === 'function') net.setDefaultAutoSelectFamilyAttemptTimeout(2000);

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

async function handleTelegramWebhook(req, res) {
  if (!telegramEnabled || !safeEqual(req.headers['x-telegram-bot-api-secret-token'] || '', webhookSecret)) {
    return sendJson(res, 403, { error: 'Forbidden' });
  }

  let update;
  try {
    update = JSON.parse((await readBody(req)).toString('utf8'));
  } catch {
    return sendJson(res, 400, { error: 'Bad request' });
  }

  // Отвечаем Telegram сразу, иначе при медленной обработке он пришлёт обновление повторно.
  // Обновление лежит в inbox, пока его не обработали: перезапуск сервера его не сотрёт
  const { chatId, type } = chatOfUpdate(update);
  const inId = keepIncoming('tg', `tg:${update.update_id}`, type === 'private' && chatId != null ? `tg:${chatId}` : null, update);
  sendJson(res, 200, { ok: true });
  if (inId !== 0) runUpdate(update, inId);
}

/** Чат обновления и его вид */
const chatOfUpdate = (u) => ({
  chatId: u.message?.chat?.id ?? u.callback_query?.message?.chat?.id ?? u.callback_query?.from?.id ?? u.my_chat_member?.chat?.id,
  type: u.message?.chat?.type ?? u.callback_query?.message?.chat?.type ?? u.my_chat_member?.chat?.type ?? 'private'
});

/** Обработать обновление Telegram: сообщения одного чата — по очереди (быстрые сообщения клиента не перемешиваются) */
function runUpdate(update, inId = null) {
  const { chatId, type } = chatOfUpdate(update);
  // Счётчик схемы: из лички (клиенты и сотрудники) или из групп; время — обработка обновления
  const metricKey = type === 'private' ? 'tg.in.client' : 'tg.in.group';
  // Клиент пишет, пока ИИ думает над его прошлым сообщением: простой текст принимаем сразу, вне очереди чата, —
  // бот забирает его в тот же ответ (burst.js), а не отвечает вторым сообщением
  const joins = type === 'private' && joinsThinking(update);
  inChatOrder(chatId != null && !joins ? `tg:${chatId}` : null, async () => {
    const done = stopwatch(metricKey);
    try {
      await workOn(inId, () => handleUpdate(update, inId));
      done(true);
    } catch (err) {
      done(false, err);
      throw err;
    }
  }).catch((err) => {
    console.error(`Telegram update ${update.update_id} failed:`, err);
  });
}

/** Обработчик API: ошибки HttpError превращаются в JSON { error: код } */
async function handleApi(handler, req, res, url) {
  try {
    await handler(req, res, url);
  } catch (err) {
    if (res.headersSent) return;
    // detail — пояснение (например, текст ошибки от ИИ), если есть
    if (err instanceof HttpError) return sendJson(res, err.status, { error: err.code, ...(err.detail ? { detail: err.detail } : {}) });
    console.error(`${req.method} ${url.pathname} failed:`, err);
    sendJson(res, 500, { error: 'internal_error' });
  }
}

/** Табло для телевизора: частые быстрые запросы не должны портить счётчики и лампу «ОТКЛИК» */
const isBoard = (pathname) => pathname === '/api/public/board' || pathname.startsWith('/api/public/tv') || /^\/tv\/?$/i.test(pathname);

/** Станция схемы для запроса: портал, открытое API, страницы сайта; служебные — не считаем */
function metricKeyOf(method, pathname) {
  // Табло в офисе спрашивает само каждые 10 секунд — это не посетители сайта
  if (isBoard(pathname)) return null;
  if (pathname.startsWith('/api/staff/')) return 'portal.api';
  if (pathname.startsWith('/api/public/')) return 'site.api';
  if (pathname.startsWith('/webhooks/') || pathname.startsWith('/diag/') || pathname === '/health') return null;
  return method === 'GET' || method === 'HEAD' ? 'site.page' : null;
}

// Запросы в минуту и время ответа — для вкладки «Сервер»; портал и сайт — ещё и для «Схемы»
const server = http.createServer((req, res) => {
  const url = requestUrl(req);
  if (!url) return sendJson(res, 400, { error: 'bad_request' });
  const { pathname } = url;
  const metricKey = metricKeyOf(req.method, pathname);
  return watchRequest(req, res, () => safeRequest(req, res, url), ({ ms, wait, file, status }) => {
    // Лампа «ОТКЛИК» — как быстро портал готовит ответ: без отдачи фото и файлов и без ожидания ИИ
    recordRequest(file || isBoard(pathname) ? null : ms, status);
    if (!metricKey) return;
    count(metricKey, { ok: status < 500, ms: ms + wait, error: status >= 500 ? `HTTP ${status} ${req.method} ${pathname.slice(0, 60)}` : null });
    if (status < 400) noteSlow(req.method, pathname, ms, wait);
  });
});

/** Ошибка в обработке одного запроса — ответ 500 и строка в журнале */
function safeRequest(req, res, url) {
  try {
    return handleRequest(req, res, url);
  } catch (err) {
    console.error(`${req.method} ${url.pathname} failed:`, err);
    if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' });
  }
}

function handleRequest(req, res, url) {
  const { pathname } = url;

  if (pathname.startsWith('/api/staff/') || pathname.startsWith('/api/public/')) {
    const handler = pathname.startsWith('/api/staff/') ? staffRoute(req.method, pathname) : publicRoute(req.method, pathname);
    if (!handler) return sendJson(res, 404, { error: 'not_found' });
    return handleApi(handler, req, res, url);
  }

  if (pathname.startsWith('/diag/')) {
    return handleDiag(req, res, url).catch((err) => {
      console.error('Diag failed:', err);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' });
    });
  }

  if (req.method === 'GET' && pathname === '/health') {
    return sendJson(res, 200, {
      status: 'ok',
      service: 'kokon-bot',
      version: version.commit,
      startedAt: STARTED_AT.toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      telegram: { enabled: telegramEnabled, staffGroupBound: Boolean(getStaffChatId()) },
      sheets: fleetStatus(),
      avtoprokat: wsSyncStatus(),
      mail: { enabled: mailEnabled }
    });
  }

  if (req.method === 'POST' && pathname === '/webhooks/telegram') {
    return handleTelegramWebhook(req, res).catch((err) => {
      console.error('Telegram webhook error:', err);
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal error' });
    });
  }

  // Подпись документа клиентом: jetmobility.org/sign/<ссылка> (documents.js)
  if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/sign/')) {
    return handleSignPage(req, res, url).catch((err) => {
      console.error('Sign page failed:', err);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' });
    });
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    return handleSite(req, res, url)
      .then((handled) => { if (!handled) sendJson(res, 404, { error: 'Not found' }); })
      .catch((err) => {
        console.error(`Site page ${pathname} failed:`, err);
        if (!res.headersSent) sendJson(res, 500, { error: 'Internal error' });
      });
  }

  return sendJson(res, 404, { error: 'Not found' });
}

server.listen(config.port, () => {
  console.log(`kokon-bot listening on port ${config.port}`);
  // Очищенные копии загруженных фото моделей (белый фон между спицами и у руля)
  try { applyPhotoFixes(); } catch (err) { console.error('Photo fixes failed:', err.message); }
  // WhatsApp: рабочую группу помним, о связи спрашиваем бота сразу — ответы «+» после перезапуска не теряются
  startWabotLink();
  // 📥 Сообщения, на которые не успели ответить до перезапуска
  startInbox({ wa: wabotInbox.wa, wa_group: wabotInbox.wa_group, tg: (update, inId) => { if (telegramEnabled) runUpdate(update, inId); } },
    (row, body) => (row.kind === 'tg' ? telegramWaits(body) : wabotInbox.people(body)));
  warmUpFleet();
  startWsSync();
  // Разовое исправление: аренды, спрятанные за «Верно: Автопрокат» или не закрытые возвратом
  // 🧠 Обучение: словарь подключаем до чтения группы (startJournal ниже)
  startLearning();
  startHiddenRentFix();
  // Аренды Автопроката за год — для «Сверки аренд» (раз в сутки, ночью)
  startWsRentHistory();
  startMorningSummary();
  startDailyReports();
  startWixStats();
  // 🎯 Продажник: по понедельникам разбирает неделю и предлагает правки «Техники продаж»
  startSalesReview();
  startServerStats();
  startMetrics();
  startAgents();
  // Аванс агенту «после окончания аренды»: в день окончания — снова задача финансисту
  startAgentPayouts();
  startAgentMarks();
  startRequestLinks();
  // 🔎 Аналитик ⑦: сверка портала, группы и Автопроката (каждые 5 минут, перепроверка — раз в час)
  startAnalyst();
  // 🎯 Неуверенность данных: цифры дня в историю раз в час
  startUncertainty();
  startAnalystQuestions();
  startInventory();
  startGroupContracts();
  startInvestors();
  startInvestorSheet();
  startItSettings();
  startBackups();
  startNightCopies();
  startJournal();
  // ИИ читает сообщения группы про деньги → «Финансы», раздел «ИИ-касса» (тест)
  startGroupFinance();
  // Финансовый бот: отчёты бухгалтера, не разобранные до перезапуска
  startFinBot();
  startFinDaily();
  startBalance();
  // 🏦 Счета: по понедельникам спросить владельца об остатках
  startAccounts();
  // 🧭 Пульт: раз в минуту — где нужен человек (в Telegram — только при включённом модуле «Тревоги»)
  startAlerts();
  startDiscounts();
  startDeals();
  startMoney(); startPickup();
  startStaff(staffLink);
  // ❓ Вопросы и задания с пульта: ответы, запасной, красное
  startTasks();
  // 🤖 ИИ-диспетчер: раз в минуту решает тревоги пульта сам или присылает решение на согласование
  startDesk();
  startCash();
  startContract();
  startCouriers();
  startPhone();
  startVehicleValues();
  startVehicleCare();
  startServiceJobs();
  // «💰 Мотивация»: снимок ошибок отдела продаж раз в 30 минут (на ком сгорает недельная премия)
  startMotivation();
  startInspector();
  startDispatcher();
  startReminders();
  // Тихие заявки: бот сам спрашивает клиента «аренда ещё актуальна?», второй вопрос, архив
  startFollowups();
  startSnatched();
  startPush();
  startProblemPush();
  // Сообщения клиентов взятых заявок — ведущему лично; страховка «30 минут без ответа» — в группу
  startLeadRoute();
  // Охранник остановил бота, решения нет 15 минут — вопрос клиента уходит менеджеру
  startGuardAfter();
  try { const set = firstDaysOff(); if (set.length) console.log(`Days off: ${set.join(', ')} set, the bot tells clients the office is closed`); } catch (err) { console.error('Days off failed:', err.message); }
  // Курс валют по дням: прошлые — из файла, сегодняшний — раз в час (до разовых правок: они считают деньги)
  try { const n = seedFxDays(); if (n) console.log(`FX history: ${n} days saved`); } catch (err) { console.error('FX history failed:', err.message); }
  keepRates();
  setInterval(keepRates, 3600000).unref();
  // Таблицы инвесторов — сразу после разовых правок: ждать запасного таймера не нужно
  startOneOffFixes(updateInvestorSheets);

  if (telegramEnabled) {
    // Сразу после запуска контейнера сеть бывает ещё не готова — пробуем ещё 5 раз
    const trySetup = (attempt = 1) => setupTelegram()
      .then(() => console.log(`Telegram webhook set to ${config.publicBaseUrl}/webhooks/telegram${attempt > 1 ? ` (attempt ${attempt})` : ''}`))
      .catch((err) => {
        if (attempt >= 6) return console.error('Telegram setup failed:', err.message);
        console.warn(`Telegram setup failed (${err.message}), retry in 30 s`);
        setTimeout(() => trySetup(attempt + 1), 30000);
      });
    trySetup();
  } else {
    console.log('Telegram disabled: TELEGRAM_BOT_TOKEN is not set');
  }
});

// Docker останавливает контейнер сигналом SIGTERM — закрываемся аккуратно
// и дописываем начатые ответы клиентам (до 8 секунд: Docker ждёт 10). Остальное лежит в inbox и будет сделано после запуска
let stopping = false;
process.on('SIGTERM', () => {
  if (stopping) return;
  stopping = true;
  pauseBursts();
  let closed = false;
  server.close(() => { closed = true; });
  const until = Date.now() + 8000;
  const tick = () => {
    if ((closed && !inboxBusy()) || Date.now() > until) process.exit(0);
    setTimeout(tick, 100);
  };
  tick();
});

// Ошибка в фоне, которую никто не поймал (промис без catch): в журнал и админам (раз в 6 ч), сервер
// работает дальше — без этого Node остановил бы весь сервер
process.on('unhandledRejection', (err) => {
  console.error('Unhandled rejection:', err?.stack || err);
  alertAdminsOnce('unhandled_rejection', `⚠️ Сервер: необработанная ошибка в фоне — ${String(err?.message || err).slice(0, 200)}. Сервер работает дальше, подробности — в журнале («Сервер» → логи).`, 6 * 3600000).catch(() => null);
});
// Неожиданное исключение: состояние сервера неизвестно — пишем в журнал и выходим,
// Docker сразу перезапустит (restart: unless-stopped)
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception — restarting:', err?.stack || err);
  // Пауза — чтобы строка успела записаться в файл журнала
  setTimeout(() => process.exit(1), 300);
});
