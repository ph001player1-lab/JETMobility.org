/**
 * ============================================================================
 * API сайта сотрудников (staff.jetmobility.org)
 * ============================================================================
 * Вход без паролей: сотрудник вводит почту → на неё приходит 6-значный код
 * (действует 10 минут, 5 попыток) → после ввода кода вход действует 7 дней.
 * Пускаем только почты из колонки Email листа Users; если почту удалили —
 * доступ пропадает при следующем запросе (список обновляется раз в 2 минуты).
 *
 *   POST /api/staff/login    { email }        — отправить код
 *   POST /api/staff/verify   { email, code }  — войти (ставит cookie)
 *   POST /api/staff/logout                    — выйти
 *   GET  /api/staff/me                        — кто вошёл
 *   GET  /api/staff/fleet                     — парк из Автопроката + цены
 *   GET  /api/staff/requests                  — заявки из ботов и сайта
 *   GET  /api/staff/dashboard                 — проблемы и брони впереди (dashboard.js)
 *   /api/staff/models…                        — фото, галерея и описания моделей
 *                                               для сайта (staffCatalog.js)
 *   GET  /api/staff/server                    — нагрузка и трафик (только Admin,
 *   POST /api/staff/server/settings             serverStats.js)
 *   GET  /api/staff/metrics?range=hour|day|week — счётчики станций схемы (metrics.js)
 *   GET  /api/staff/scheme?range=…            — вкладка «Схема»: счётчики и факты (scheme.js)
 *   /api/staff/journal…                       — журнал рабочей группы WhatsApp,
 *                                               табель, сверка с WS (journal/api.js)
 *   /api/staff/wa…                            — подключение наблюдателя (Admin)
 *   /api/staff/tickets…                       — «Ошибки и предложения» (tickets.js)
 *   /api/staff/agent…                         — кабинет агента, выплаты (agent.js)
 *   /api/staff/investor…                      — кабинет инвестора, выплаты (investor.js)
 *   /api/staff/docs…                          — договоры, акты, квитанции, PDF, подписи (documents.js)
 *   /api/staff/settings…                      — «Настройки» (админ): связь, домены, ключи,
 *                                               сервисы и оплаты, модель ИИ (itSettings.js)
 * Права ролей — в roles.js.
 *
 * В базе храним только хэши кодов и сессий.
 * ============================================================================
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { config } from './config.js';
import * as db from './db.js';
import { HttpError, sendJson, readJson, readBody, parseCookies, clientIp, rateLimiter } from './http.js';
import { findStaff, normalizeEmail, isValidEmail, adminList, isAdminEmail } from './staffUsers.js';
import { mailEnabled, sendMail } from './mail.js';
import { getWsSnapshot, wsSyncStatus } from './ws/sync.js';
import { getFleet, sheetsEnabled, plateKey, invalidateFleet as invalidateFleetCache, getPortalSnapshot, calendarSnapshot } from './fleet.js';
import { tariffOn, quoteDetail, TIER_LABELS } from './pricing.js';
import { addDaysIso } from './util.js';
import { priceActive, priceView, listSeasons, applyChanges, revertChange, PriceError } from './price.js';
import { runImport, ImportError } from './priceImport.js';
import { todayIso } from './dates.js';
import { canEdit, listModels, saveDescription, uploadPhoto, uploadThumb, saveGallery } from './staffCatalog.js';
import { getCatalog, resetCatalog } from './publicApi.js';
import { bookingOutlook, requestStats, LIMITS, checkWaiting, bookingCheckWaiting, isServiceCheck, deptsOf, overviewCounts, problemsCached, resetProblemsCache } from './dashboard.js';

// Парк поменяли — и список ошибок (⚠, «Обзор») посчитать заново, не ждать минуту
const invalidateFleet = () => { invalidateFleetCache(); resetProblemsCache(); };
import { roleOf, roleNameOf, permissionsOf, can, canAny, canFixDeals, canServiceFix, isExternal, isGuest } from './roles.js';
import { guestMay, guestCar, guestCalendar, guestTariffs } from './guestView.js';
import { accessOverview, saveRole, deleteRole, saveStaff, deleteStaff, saveLogin, deleteLogin, importStaffList, AccessError, staffEmailsWithRole, activePeople } from './access.js';
import { financeReport, saveLoans, loanDetails, currentRates } from './finance.js';
import { balancePortal, balanceShortCached } from './balance.js';
import { accountsGet, accountsPost } from './accounts.js';
import { linkTwin, splitTwin, clearTwin, twinDecision } from './moneyTwins.js';
import { fleetValue, valuesSummary, setOwnValue, estimateNow } from './vehicleValues.js';
import { soldList, markSold, unmarkSold, markSoldList, isSold, SoldError } from './sold.js';
import { listVehicles, saveVehicle, deleteVehicle, fleetLog, getVehicle, setRepair, setVehicleParking, FleetError, vehicleByPlate } from './fleetStore.js';
import { comboOf } from './comboText.js';
import { changePlate, PlateError } from './plateAlias.js';
import { photoMarks } from './analystPhotos.js';
import { listParkings, parkingMap, saveParking, archiveParking, ParkingError } from './parkings.js';
import { addStatusEvent, statusChangeText, statusNeedsReason, setEventWa, recentEvents, invalidateStatuses, sameModel, addCheck, addBookingCheck, StatusError, editEvent, getEvent, setStatusFix, markEventCorrection, confirmAfterEvent, actualIssueAt } from './vehicleStatus.js';
import { vehiclePayments } from './vehiclePay.js';
import { dealsRoute, dealRoute, dealsFindRoute, dealSwapRoute, dealAgentRoute, dealsOfClient, invalidateDeals, rentCardsBetween } from './deals.js';
import { setRentCards } from './investorLedger.js';
import { dealDeleteRoute } from './dealDelete.js';
import { dealCancelRoute } from './bookingCancel.js';
import { rentReconRoute, rentFreeRoute, rentFreeApproveRoute, rentFreeRemoveRoute, rentLinkRoute } from './rentRecon.js';
import { pastRentRoute } from './pastRent.js';
import { marketingReport, marketingDetails, marketingSource, saveSource, deleteSource, placeSource, saveSettings, allSources, adOfChat, MarketingError } from './marketing.js';
import { siteShift } from './siteShift.js';
import { crmList, crmClient, saveClient, setTags, tagsOf, addNote, mergeClients, importClients, CrmError, prepayOnlyView } from './crm.js';
import { recognizeContractPhotos, AiError } from './ai/recognize.js';
import { aiLang } from './ai/aiLang.js';
import { renterOf, parsePhotos, contractProposal } from './ai/proposal.js';
import { mediaCounts, fleetMediaList, fleetMediaFile } from './vehicleMedia.js';
import { gameState, gameLog, gameBreak, moneyNow, gameAllowed, homeRoleOf } from './game.js';
import { notePulse, parsePulse } from './presence.js';
import { markPulse } from './staffActivity.js';
import { fromOffice, officeNetRoute, isWorkTime } from './officeNet.js';
import { wsSettingsRoute } from './wsSettings.js';
import { gameDesk, gameLayoutSave, gameLayoutRole, homeDesk } from './gameDesk.js';
import { gameRobotRoute } from './gameRobots.js';
import { financeAiLog, financeAiIgnore, financeAiRetry } from './groupFinance.js';
import { reconcile, reportFile, uploadReport, reparse as finReparse, setIgnored as finIgnore, finMessages, parsing as finParsing, moneyJournal, latestVault, reportDaysBetween } from './finbot.js';
import { canCheck, checksBetween, checkedDaysOf, getCheck, setCheck, nextMonth, CheckError } from './finChecks.js';
import { dayClose, closeDay, setMonthClose, closesBetween, getClose, CloseError } from './finClose.js';
import { inspectorRoute, inspectorHide, inspectorMileage, markItem as markInspectorItem } from './inspector.js';
import { jobsRoute, jobsSave, jobsStage, jobsAssign, jobsComment, partsSave, openPartsByVehicle, setStatusApplier, setJobCreatedHook, prepSettings, setPrepSettings, syncJobsSoon, JobError, PREP_TYPES } from './serviceJobs.js';
import { dailyView, saveDaily, importDaily, sendDaily, DailyError, finSheetSettings, setFinSheet, checkFinSheet, postDayClosed } from './finDaily.js';
import { isOwnerOrAdmin, mayKind } from './opPerms.js';
import { careOf, careIntervals, setCareIntervals, serviceBook, addServiceRecord, deleteServiceRecord, importDocs, renewDoc, CareError, WORKS, DEFAULT_INTERVALS } from './vehicleCare.js';
import { takeFromPortal, declineFromPortal, releaseFromPortal, commentRequest, directRequest, handoverRequest, handoverTeam, notesOf, WorkError } from './requestWork.js';
import { directAll } from './requestDirect.js';
import { botsOverview, botsChats, botsChat, botsChatSend, botsChatDelete, botsChatHold, botsSettings, botsRemindersRun, botsPhoto, botsFile, botsChatCatalog, botsGuard, botsGuardDecide, botsConsultant } from './botsPortal.js';
import { chatForRequest, needsReply, quietOf } from './botChats.js';
import { isStale } from './autoSend.js';
import { dealContext, dealOf, dealActions, requestStage, requestDealOptions, requestConfirmPreview, requestConfirm, otherRequestsMap } from './requestDeals.js';
import { requestLinksRoute, requestLinkSave } from './requestLinks.js';
import { mergeCandidates, mergeCompare, mergeRequests, splitRequest, liveMerges, bookingLine, MergeError } from './requestMerge.js';
import { draftsByRequest } from './siteDrafts.js';
import { siteCodeLookup, requestFromCode } from './siteCodes.js';
import { tasksRoute, tasksSave, tasksStage, tasksComment, tasksArchive, tasksDelete, tasksNotifyRoute } from './internalRequests.js';
import { reportsSettingsRoute, reportsSendRoute } from './dailyReports.js';
import { assistantRoute, assistantAsk, assistantClear, assistantLog, assistantFile } from './assistant.js';
import { getProposal, proposalView, prepareFix, closeProposal, ProposalError } from './fleetProposals.js';
import { prefsOf, prefsSelf, prefsStaff } from './staffPrefs.js';
import { sttConfigured, staffVoice } from './stt.js';
import { opDrafts, opDraftCreate, opDraftGet, opDraftPhotoAdd, opDraftPhotoGet, opDraftPhotoDelete, opDraftUpdate, opDraftCancel, opDraftRecognize, opDraftManual, opDraftClient,
  opDraftApply, opDraftAttach, opVehicle, opQuote, opFree, expensesList, expensePhoto, expenseDelete, moneyDelete, allowedOps } from './operations.js';
import { opsList, opsOne, opsCancel, opsEdit, opsBookings, staffOps, bookingCalcOf } from './opsRegistry.js';
import { siteContactsRoute, siteContactsSave, siteContactsResolve, contractContactsSave } from './siteContacts.js';
import { jetmobilityDefaults } from './site/brands.js';
import { importCashbook } from './cashbook.js';
import { serverReport, serverStatusRoute, saveServerSettings, alertAdminsOnce } from './serverStats.js';
import { metricsRoute } from './metrics.js';
import { schemeRoute } from './scheme.js';
import { listTickets, ticketsBadge, createTicket, uploadShot, getShot, setTicketStatus, markSeen, deleteTicket } from './tickets.js';
import { pushKey, pushSubscribe, pushUnsubscribe, pushDevices, attention, attentionNoReply } from './push.js';
import { noteLogin, loginTroubleRoute, loginTroubles, clearTrouble } from './loginTrouble.js';
import { avatarsGet, avatarSave } from './avatars.js';
import { freeBoard } from './freeBoard.js';
import { agentCabinet, agentRequest, agentPayoutDelete, ownClientTails, agentCashHandover, agentCashDelete, agentsCash, canAcceptAgentCash, pricesForAgent } from './agent.js';
import { investorExcel, investorSheetRoute } from './investorBook.js';
import { closingPreviewRoute, closingRoute, closingUndoRoute, closingExcel } from './investorClosings.js';
import { investorCabinet, investorBriefRoute, investorPayout, investorPayoutDelete, investorList, investorsSummary, vehicleReportRoute } from './investor.js';
import { gReport as g } from './groupTexts.js';
import { escapeHtml } from './format.js';
import { getJournal, fixEvent, getTimesheet, getReconcile, getMedia, importHistory } from './journal/api.js';
import { waStatus, waConfig, waPair, waLogout, observerStatus } from './journal/observer.js';
import { wabotPortalStatus, wabotPortalSettings, wabotPortalConfig, wabotPortalPair, wabotPortalLogout, wabotPortalRelink, wabotSettings, postFleetEvent } from './wabot.js';
import { groupStatusByPlate } from './journal/reconcile.js';
import { discountsReport, discountsDecide, discountsReview, discountsSettingsRoute, discountProblems, canApprove as canApproveDiscount } from './discounts.js';
import { prepayProblems, prepayReviewRoute } from './prepayReviews.js';
import { payoutProblems, payoutRequestRoute, payoutCancelRoute, payoutCloseRoute, payoutListRoute, agentMoneyRoute, payDealRoute, agentMoneySummary } from './agentPayouts.js';
import { backupRoute, backupDownload, backupSendNow } from './backup.js';
import { backupAll, backupNight, backupNightSave } from './backupNight.js';
import { runReadOnly } from './readOnlyView.js';
import { kbRoute, kbSaveRoute, kbDeleteRoute, kbMoveRoute, kbDeliveryRoute } from './kb.js';
import { rulesRoute, rulesCheckoutRoute, rulesDaysOffRoute, rulesDiscountsRoute, rulesPrepayRoute } from './companyRules.js';
import { payCategoriesRoute, payCategoriesSaveRoute } from './payCategories.js';
import { settingsRoute, settingsService, settingsServiceDelete, settingsPaid, settingsPaymentDelete, settingsAi, settingsAiBot, settingsDomainsCheck, settingsCheckout } from './itSettings.js';
import { checkAiSchemas } from './aiCheck.js';
import { dialogsRoute, dialogChatRoute, dialogsAnalyzeRoute } from './dialogs.js';
import { teamRoute, teamStatusRoute, teamAiRoute, teamRulesRoute, teamJobRoute, teamJobVersionRoute, teamJobSaveRoute, teamJobProposalRoute, teamGoalsRoute, teamGoalsSaveRoute } from './team.js';
import { logisticsRoute } from './logistics.js';
import { staffBoardRoute, boardReadyRoute } from './monitor.js';
import { autopilotRoute } from './autopilot.js';
import { workPhoneRoute } from './workPhone.js';
import { pultRoute, pultSayRoute, pultDoneRoute, pultActRoute, pultContractsRoute } from './pult.js';
import { pultCardRoute, pultCardDoRoute } from './pultCard.js';
import { screenWordsRoute } from './screenWords.js';
import { deskRoute } from './desk.js';
import { factoryRoute } from './factory.js';
import { noPlateRoute } from './analystQuestions.js';
import { analystRoute, analystApplyRoute, analystUndoRoute, analystDecideRoute, analystSettingsRoute, analystRunRoute, analystOn, analystCounts, analystActionRoute, analystQuestionRoute, undoAction, undoMergeOf } from './analyst.js';
import { replacedAction } from './moneyReplaced.js';
import { analystNotes, mergeSameCause } from './analystOverview.js';
import { dayScore } from './analystAsk.js';
import { analystExplainRoute, analystCheckRoute } from './analystReason.js';
import { analystEvidenceRoute } from './analystEvidence.js';
import { endedWsRents } from './wsMissing.js';
import { wsImportList, wsImportShot, wsImportShotGet, wsImportAct, wsImportAsked } from './wsImport.js';
import { inventoryGet, inventoryPhotoAdd, inventoryTrouble, inventoryThumbAdd, inventoryPhotoGet, inventoryAct, mayInventory } from './inventory.js';
import { uncertaintyRoute, uncertaintyShort } from './uncertainty.js';
import { learningRoute, learningRuleRoute } from './learning.js';
import { teamJournalRoute } from './teamJournal.js';
import { teamMetricsRoute, teamMetricsUnitRoute } from './teamMetrics.js';
import { motivationRoute, motivationDraftRoute, motivationApproveRoute } from './motivation.js';
import { councilRoute, councilChatRoute, councilAskRoute, councilAskAllRoute, councilClearRoute, councilTaskRoute } from './council.js';
import { makeFileLink, fileLinkOf, expiredPage } from './fileLinks.js';
import { docsGroupList, docsGroupCreate, docsGroupSettings } from './groupContracts.js';
import { docsList, docsOne, docsPrefill, docsSave, docsDelete, docsPdf, docsSign, docsUnsign, docsLink, docsSend, docsPhotoUpload, docsPhotoGet, docsPhotoDelete, contractsOfClient, docsIssue, docsUnissue, contractRenters, docsPendingPhoto } from './documents.js';
import { setRequestSender } from './staffSender.js';
import { AI_WAIT_CODES } from './ai/codes.js';

const COOKIE = 'jr_staff';
const MAX_ATTEMPTS = 5;
const RESEND_AFTER_MS = 60 * 1000;
const MAX_CODES_PER_HOUR = 5;

const loginLimiter = rateLimiter(60 * 60 * 1000, 20);
const verifyLimiter = rateLimiter(60 * 60 * 1000, 40);

/** Секрет для хэшей кодов: создаётся один раз и хранится в базе */
function authSecret() {
  let secret = db.getSetting('auth_secret');
  if (!secret) {
    secret = crypto.randomBytes(32).toString('hex');
    db.setSetting('auth_secret', secret);
  }
  return secret;
}

const hmac = (value) => crypto.createHmac('sha256', authSecret()).update(value).digest('hex');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

function safeEqualHex(a, b) {
  const x = Buffer.from(String(a), 'hex');
  const y = Buffer.from(String(b), 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

function sessionCookie(token, maxAgeSeconds) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
}

// Письмо с кодом — на языке, выбранном на сайте сотрудников
const CODE_EMAIL = {
  en: {
    subject: 'Jet Mobility staff login code: {code}',
    hi: 'Hi {name},',
    lead: 'Your Jet Mobility staff login code:',
    valid: 'It is valid for {minutes} minutes. After you sign in, access lasts {days} days.',
    ignore: 'If you did not request this code, just ignore this email.'
  },
  ru: {
    subject: 'Код входа Jet Mobility Staff: {code}',
    hi: 'Здравствуйте, {name}!',
    lead: 'Ваш код для входа на сайт сотрудников Jet Mobility:',
    valid: 'Код действует {minutes} минут. После входа доступ сохраняется {days} дней.',
    ignore: 'Если вы не запрашивали код, просто проигнорируйте это письмо.'
  },
  my: {
    subject: 'Jet Mobility Staff ဝင်ရောက်ကုဒ်: {code}',
    hi: 'မင်္ဂလာပါ {name}',
    lead: 'Jet Mobility ဝန်ထမ်း ဆိုက်သို့ ဝင်ရောက်ရန် သင့်ကုဒ်:',
    valid: 'ကုဒ်ကို {minutes} မိနစ် အသုံးပြုနိုင်သည်။ ဝင်ရောက်ပြီးနောက် {days} ရက် ဝင်ရောက်ထားနိုင်သည်။',
    ignore: 'ဤကုဒ်ကို သင် မတောင်းခဲ့ပါက ဤအီးမေးလ်ကို လျစ်လျူရှုပါ။'
  },
  th: {
    subject: 'รหัสเข้าสู่ระบบ Jet Mobility Staff: {code}',
    hi: 'สวัสดี {name}',
    lead: 'รหัสเข้าสู่ระบบเว็บไซต์พนักงาน Jet Mobility ของคุณ:',
    valid: 'รหัสใช้ได้ {minutes} นาที หลังเข้าสู่ระบบแล้วจะใช้งานได้ {days} วัน',
    ignore: 'หากคุณไม่ได้ขอรหัสนี้ ไม่ต้องทำอะไร'
  }
};

function codeEmail(code, name, lang) {
  const texts = CODE_EMAIL[lang] || CODE_EMAIL.en;
  const fill = (text, params) => text.replace(/\{(\w+)\}/g, (m, key) => params[key] ?? m);
  const params = { code, name, minutes: config.staff.codeMinutes, days: config.staff.sessionDays };
  const valid = fill(texts.valid, params);
  const text = `${fill(texts.hi, params)}\n\n${texts.lead} ${code}\n\n${valid}\n${texts.ignore}`;
  const html =
    '<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f172a">' +
    `<p>${fill(texts.hi, { name: name.replace(/[<>&"]/g, '') })}</p>` +
    `<p>${texts.lead}</p>` +
    `<p style="font-size:32px;font-weight:bold;letter-spacing:6px;margin:16px 0">${code}</p>` +
    `<p>${valid}</p>` +
    `<p style="color:#64748b">${texts.ignore}</p></div>`;
  return { subject: fill(texts.subject, params), text, html };
}

async function login(req, res) {
  const { email: rawEmail, lang } = await readJson(req);
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) throw new HttpError(400, 'invalid_email');
  if (!loginLimiter.hit(clientIp(req))) throw new HttpError(429, 'too_many_requests');
  if (!mailEnabled) throw new HttpError(503, 'mail_not_configured');

  const stats = db.loginCodeStats(email, new Date(Date.now() - 60 * 60 * 1000).toISOString());
  if (stats.last && Date.now() - Date.parse(stats.last) < RESEND_AFTER_MS) throw new HttpError(429, 'wait_a_minute');
  if (stats.count >= MAX_CODES_PER_HOUR) throw new HttpError(429, 'too_many_codes');

  const staff = await findStaff(email);
  const expiresAt = new Date(Date.now() + config.staff.codeMinutes * 60000).toISOString();
  // Ответ и лимиты одинаковые для любой почты — так нельзя подобрать почты сотрудников.
  // Для чужой почты сохраняем «пустой» код, который ничему не соответствует.
  if (!staff) {
    db.saveLoginCode(email, crypto.randomBytes(32).toString('hex'), expiresAt);
    // В журнал сервера — чтобы было видно, почему код не пришёл (почта скрыта частично)
    console.log(`Login code requested for an email not in the Users sheet: ${email.replace(/^(.).*?@/, '$1***@')}`);
  }
  if (staff) {
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    db.saveLoginCode(email, hmac(`${email}:${code}`), expiresAt);
    // Письмо уходит в фоне: ответ приходит сразу и одинаково быстро для любой
    // почты — по времени ответа нельзя понять, есть ли такой сотрудник.
    // Не ушло — в журнал и предупреждение админам (код можно запросить ещё раз)
    sendMail({ to: email, ...codeEmail(code, staff.name || email, lang) }).catch((err) => {
      console.error('Login code email failed:', err.message);
      alertAdminsOnce('login_mail', g('alert.loginMail', { error: escapeHtml(err.message).slice(0, 300) }))
        .catch((e) => console.error('Admin alert failed:', e.message));
    });
  }
  sendJson(res, 200, { ok: true });
}

async function verify(req, res) {
  const body = await readJson(req);
  const email = normalizeEmail(body.email);
  const code = String(body.code || '').replace(/\D/g, '');
  if (!isValidEmail(email) || code.length !== 6) throw new HttpError(400, 'invalid_code');
  if (!verifyLimiter.hit(clientIp(req))) throw new HttpError(429, 'too_many_requests');

  const saved = db.latestLoginCode(email);
  if (!saved) throw new HttpError(400, 'invalid_code');
  if (saved.attempts >= MAX_ATTEMPTS) throw new HttpError(400, 'too_many_attempts');
  if (!safeEqualHex(hmac(`${email}:${code}`), saved.code_hash)) {
    db.addLoginCodeAttempt(saved.id);
    throw new HttpError(400, saved.attempts + 1 >= MAX_ATTEMPTS ? 'too_many_attempts' : 'invalid_code');
  }

  const staff = await findStaff(email);
  if (!staff) throw new HttpError(403, 'no_access');

  db.deleteLoginCodes(email);
  const token = crypto.randomBytes(32).toString('base64url');
  const maxAge = config.staff.sessionDays * 86400;
  db.createStaffSession(sha256(token), email, new Date(Date.now() + maxAge * 1000).toISOString());
  noteLogin(email);
  sendJson(res, 200, { ok: true, user: publicUser(staff) }, { 'Set-Cookie': sessionCookie(token, maxAge) });
}

function publicUser(staff) {
  return {
    email: staff.email, name: staff.name, role: roleOf(staff), roleName: roleNameOf(staff),
    // Второй вход в общий кабинет: почта, с которой вошли
    loginEmail: staff.loginEmail || staff.email,
    permissions: permissionsOf(staff), canEdit: canEdit(staff),
    // Агент: к какому источнику привязан его «Кабинет»
    sourceId: staff.sourceId || null,
    // Роль «Агент», а источник не выбран — кабинета нет: портал покажет плашку «напишите администратору»
    cabinetMissing: (roleOf(staff) === 'agent' || isExternal(staff)) && !staff.sourceId,
    // Агент вне офиса: только свои клиенты и операции, бронь — только свободной техники
    external: isExternal(staff),
    // Гость: только посмотреть (guestView.js) — портал показывает ему четыре вкладки без кнопок
    guest: isGuest(staff),
    // Инвестор: есть ли у него кабинет инвестора
    investor: staff.investorPercent !== null && staff.investorPercent !== undefined,
    // «Игра» (гейм-мод): админ включает или выключает каждому сотруднику в «Доступах»
    game: gameAllowed(staff),
    // Свой рабочий экран «🏠 Мой день»: manager | service | delivery (курьер — «Мой маршрут»); остальным — null
    home: homeRoleOf(staff),
    // «📋 Инвентаризация» парка по фото: любой свой сотрудник (не гость, не агент, не инвестор)
    inventory: mayInventory(staff),
    // Личный вид портала: помощник кнопкой или строкой ввода
    prefs: prefsOf(staff.email),
    // 🎙 на телефоне: голос распознаёт наш сервер (Whisper)
    voice: sttConfigured()
  };
}

/* ------------------------------------------ Агент вне офиса: без чужих клиентов */

// Поля с клиентом, его контактами и заметками сотрудников — агенту не уходят
const PRIVATE_KEYS = new Set(['client', 'contact', 'renter', 'note', 'by', 'clientName', 'clientPhone', 'phone', 'parking']);

/** Копия без клиентов на любой глубине (план, отрезки календаря, держатель техники) */
export function anonymize(value) {
  if (Array.isArray(value)) return value.map(anonymize);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([k]) => !PRIVATE_KEYS.has(k)).map(([k, v]) => [k, anonymize(v)]));
}
const anonCar = (car) => anonymize(car);

/** Техника для брони агенту: что это и какой номер — без карточки, страховок и владельцев */
const lightVehicle = (v) => ({ id: v.id, plate: v.plate, brand: v.brand, model: v.model, clientModel: v.clientModel, type: v.type, year: v.year || null, color: v.color || null });

/** Нет права на раздел — 403 (портал такой раздел и не показывает) */
function needAny(staff, perms) {
  if (!canAny(staff, perms)) throw new HttpError(403, 'no_section_access');
}

/** Гость открывает только то, что в списке guestView.js; любой другой запрос, и новый тоже, — 403 */
function guestGate(req, staff) {
  if (isGuest(staff) && !guestMay(`${req.method} ${String(req.url || '').split('?')[0]}`)) throw new HttpError(403, 'no_section_access');
  return staff;
}

/** Сотрудник текущего запроса; 401, если не вошёл или доступ отозван */
async function requireStaff(req) {
  // Просмотр для разработчика (/diag/portal, ключ диагностики): только чтение, такой запрос не приходит из сети.
  // «Как сотрудник» (?as=…) — права и данные этого человека; присутствие и «касания» не отмечаются
  if (req[DEV_VIEW]) return req[DEV_AS] ? guestGate(req, req[DEV_AS]) : DEV_STAFF;
  // Файл по ссылке на 10 минут (fileLinks.js): сотрудник уже найден по ссылке, входа в этом браузере нет
  if (req[FILE_VIEW]) return guestGate(req, req[FILE_VIEW]);
  const token = parseCookies(req)[COOKIE];
  if (!token) throw new HttpError(401, 'not_signed_in');
  const tokenHash = sha256(token);
  const session = db.getStaffSession(tokenHash);
  if (!session) throw new HttpError(401, 'not_signed_in');
  const staff = await findStaff(session.email);
  if (!staff) {
    db.deleteStaffSession(tokenHash);
    throw new HttpError(401, 'no_access');
  }
  guestGate(req, staff);
  // Присутствие для игры: устройство, вкладка на экране, последнее касание (presence.js, только в памяти).
  // Гость — не сотрудник: его касания нигде не считаются
  const pulse = req.headers?.['x-staff-pulse'];
  if (pulse && !isGuest(staff)) {
    notePulse(staff.email, pulse, Date.now(), { office: fromOffice(req), workTime: isWorkTime });
    // Загрузка в «Показателях»: 15-минутные отрезки, когда человек касался портала (staffActivity.js)
    const p = parsePulse(pulse);
    if (p) markPulse(staff.email, p.idleSec);
  }
  return { ...staff, sessionExpiresAt: session.expires_at };
}

/** POST /api/staff/pulse — «я здесь», когда портал давно ничего не спрашивал (сам пульс — в заголовке) */
async function pulseRoute(staff, req, res) {
  sendJson(res, 200, { ok: true });
}

async function logout(req, res) {
  const token = parseCookies(req)[COOKIE];
  if (token) db.deleteStaffSession(sha256(token));
  sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
}

async function me(req, res) {
  const staff = await requireStaff(req);
  // Вход держится — прежняя отметка «вход не сохранялся» больше не нужна
  if (staff.email) clearTrouble(staff.email);
  sendJson(res, 200, { user: publicUser(staff), sessionExpiresAt: staff.sessionExpiresAt });
}

/**
 * Цены моделей из листа Catalog: модель → { priceFrom, perDay, perDayWeek, perDayMonth, deposit }
 * и тариф каждой машины на сегодня из сезонного прайса: id → { season, verified, tiers, deposit, overKm }
 */
async function priceData(cars) {
  if (!sheetsEnabled) return { prices: {}, tariffs: {} };
  try {
    const { catalog, pricing } = await getFleet();
    const today = todayIso();
    const tariffs = {};
    if (pricing) {
      for (const car of cars) {
        const tariff = tariffOn(pricing, plateKey(car.plate), today);
        if (tariff) tariffs[car.id] = tariff;
      }
    }
    const prices = {};
    for (const [model, entry] of catalog) {
      prices[model] = {
        priceFrom: entry.priceFrom,
        perDay: entry.pricePerDay,
        perDayWeek: entry.pricePerDayWeek,
        perDayMonth: entry.pricePerDayMonth,
        deposit: entry.deposit
      };
    }
    return { prices, tariffs };
  } catch {
    return { prices: {}, tariffs: {} };
  }
}

/**
 * Что сделать по технике: [{ code, level }] — видно в карточке, таблице «Парка» и счётчике «с проблемами».
 * WS здесь только для сверки (нет в WS, другая модель, другой статус).
 */
function vehicleIssues(car, { vehicle, entry, tariff, wsOn, today, intervals, ended }) {
  const out = [];
  const add = (code, level, params = {}) => out.push({ code, level, ...params });
  if (car.overdue) add('overdue', 'error', { date: car.until });
  // Бронь пересекается с арендой или другой бронью на те же даты — так быть не может;
  // ремонт с датой «до» пересекается с арендой или бронью — отдельно (перенести бронь или сократить ремонт)
  const plan = car.plan || [];
  const withRepair = (pair) => pair.some((i) => plan[i]?.kind === 'service');
  const clashes = (car.conflicts || []).filter((pair) => !withRepair(pair));
  if (clashes.length) add('overlap', 'error', { n: clashes.length });
  const repairClash = (car.conflicts || []).find(withRepair);
  if (repairClash) {
    const other = plan[repairClash.find((i) => plan[i]?.kind !== 'service')];
    add('repair_overlap', 'error', { until: car.repair?.until || '', date: other?.from || '' });
  }
  // Ремонт: без даты «до» — указать; дата прошла, а техника ещё в ремонте — продлить или «Свободна»
  if (car.repair?.noDate) add('repair_no_date', 'warning');
  if (car.repair?.late) add('repair_late', 'warning', { date: car.repair.until });
  // Будущая бронь: в портале и в Автопрокате даты разные (пересекаются, а дни другие) — выбрать, что верно;
  // первые 3 рабочих часа «ждём Автопрокат»
  for (const c of car.bookingChecks || []) {
    if (c.checked) continue;
    const wait = bookingCheckWaiting(c);
    add('booking_dates', wait ? 'warning' : 'error', { from: c.portalFrom, to: c.portalTo, wsFrom: c.wsFrom, wsTo: c.wsTo || '', wsSeen: c.wsSeen, ...(wait ? { wait: true } : {}) });
  }
  // Аренда или бронь (сейчас или впереди) без клиента — внести в карточке
  const noClient = (car.plan || []).filter((p) => (p.kind === 'rent' || p.kind === 'reserve') && !p.client && !p.docId);
  if (noClient.length) add('no_client', 'warning', { n: noClient.length });
  // Стоит на внешней парковке (знакомый ею пользуется), а скоро аренда или бронь — предупредить, чтобы вернул
  const ext = car.parking;
  if (ext && ext.inUse && car.status !== 'rent') {
    const soon = Date.now() + (ext.leadHours + 24) * 3600000;
    const next = (car.plan || []).find((p) => (p.kind === 'reserve' || p.kind === 'rent') && p.src !== 'ws' && Date.parse(`${p.from}T10:00:00+07:00`) <= soon);
    if (next) add('external_pickup', 'warning', { place: ext.name, date: next.from });
  }
  if (car.needsRepair) add('needs_repair', 'warning');
  if (priceActive() && !tariff?.tiers?.some(Boolean)) add('no_price', 'error');
  if (vehicle) {
    // Налог и ОСАГО: истёк — ошибка (ездить нельзя), 30 дней и меньше — предупреждение; КАСКО — предупреждения
    const c = careOf(vehicle, today, intervals);
    if (c.tax?.level === 'expired') add('tax_expired', 'error', { date: c.tax.until });
    else if (c.tax?.level === 'soon') add('tax_soon', 'warning', { date: c.tax.until, n: c.tax.days });
    if (c.casco?.level === 'expired') add('casco_expired', 'warning', { date: c.casco.until });
    else if (c.casco?.level === 'soon') add('casco_soon', 'warning', { date: c.casco.until, n: c.casco.days });
    if (c.service.level === 'due') add('service_due', 'warning');
  }
  if (!entry?.photo) add('no_photo', 'warning');
  if (!entry?.description) add('no_description', 'warning');
  if (wsOn) {
    if (!car.ws) add('not_in_ws', 'warning');
    else if (!sameModel(car.ws.model, [car.wsModel, car.model])) add('model_diff', 'warning', { ws: car.ws.model });
  }
  // Портал и WS расходятся (или статус только из WS) — нужна проверка (владелец, админ, менеджер);
  // первые 3 рабочих часа — «ждём WS»: его вносят с опозданием
  // Дата возврата: в Автопрокате продлили — «внесите продление» (не ошибка: техника занята по WS);
  // в Автопрокате аренда короче — проверка, первые 3 рабочих часа «ждём WS»
  const dc = car.dateCheck;
  // Аренда без даты возврата, а в Автопрокате срок есть (Аналитик предложит внести дату)
  if (car.noDate && !car.needsCheck) add(car.noDate.open ? 'rent_nodate_open' : 'rent_nodate', 'warning', { date: car.noDate.wsUntil });
  // Аренда сейчас только в Автопрокате (в портале её нет) — перенос по скриншоту, Аналитик спросит «Внести аренду?»
  if (car.wsRent && !car.needsCheck) add('ws_rent_only', 'warning', { date: car.wsRent.to || car.wsRent.seen });
  // …и закончившаяся: пока её не внесут или не отметят «Ошибка в Автопрокате» (wsMissing.js)
  for (const r of ended) if (r.vehicleId === car.vehicleId) add('ws_rent_ended', 'warning', { from: r.from, date: r.to });
  if (car.needsCheck && dc?.kind === 'ws_longer') add('ws_extended', 'warning', { date: dc.wsUntil });
  else if (car.needsCheck && dc) add('until_diff', checkWaiting(car) ? 'warning' : 'error', { date: dc.portalUntil, wsDate: dc.wsUntil, ...(checkWaiting(car) ? { wait: true } : {}) });
  else if (car.needsCheck) add('needs_check', checkWaiting(car) ? 'warning' : 'error', { portal: car.source?.kind === 'ws' ? null : car.portalStatus, ws: car.wsStatus, ...(checkWaiting(car) ? { wait: true } : {}) });
  // Проверено, но в WS всё ещё другое (статус или дата возврата) — висит, пока WS не исправят
  else if (car.wsMismatch && dc) add('ws_until_mismatch', 'warning', { wsDate: dc.wsUntil });
  else if (car.wsMismatch) add('ws_mismatch', 'warning', { ws: car.wsStatus });
  return out;
}

/** «Парк», «Календарь» и цены для гостя: без клиентов, ремонтов, проблем, парковок и сверки (guestView.js) */
async function guestFleet(res) {
  const now = Date.now();
  const portal = await getPortalSnapshot().catch((err) => { console.error('Portal statuses failed:', err.message); return null; });
  const list = (portal?.cars || []).filter((c) => !isSold(c.plate));
  const vehicles = new Map(listVehicles().map((v) => [v.id, v]));
  const catalog = await getCatalog().catch(() => ({ models: [] }));
  const photos = new Map(catalog.models.map((m) => [m.model, m.gallery?.[0]?.thumb || m.photo || '']));
  const { prices, tariffs } = await priceData(list);
  sendJson(res, 200, {
    enabled: true, error: null, source: 'portal', guest: true, updatedAt: portal?.updatedAt || null,
    windowFrom: portal ? new Date(Math.max(Date.parse(portal.windowFrom), Date.parse(`${todayIso()}T00:00:00+07:00`))).toISOString() : null,
    windowTo: portal?.windowTo || null,
    cars: list.map((c) => guestCar(c, { vehicle: vehicles.get(c.vehicleId), photo: photos.get(c.model), now, windowTo: portal.windowTo })),
    prices, tariffs: guestTariffs(tariffs)
  });
}

/** GET /api/staff/guest/prices — таблица цен по сезонам и срокам (та же, что в «Кабинете» агента): вкладка «Прайс» у гостя */
async function guestPrices(staff, req, res) {
  needAny(staff, ['price.view']);
  sendJson(res, 200, { prices: await pricesForAgent() });
}

async function fleet(req, res) {
  // Парк нужен и обзору, и календарю. Статусы — из портала, WS — только для сверки
  const staff = await requireStaff(req);
  needAny(staff, ['fleet.view', 'calendar.view', 'overview.view']);
  if (isGuest(staff)) return guestFleet(res);
  const sync = wsSyncStatus();
  const ws = getWsSnapshot();
  const portal = await getPortalSnapshot().catch((err) => { console.error('Portal statuses failed:', err.message); return null; });
  const wsByPlate = new Map((ws?.cars || []).map((c) => [plateKey(c.plate), c]));
  const editFleet = can(staff, 'fleet.edit');
  const fleetView = can(staff, 'fleet.view');
  const vehicles = listVehicles().filter((v) => !isSold(v.plate));
  const vehicleById = new Map(vehicles.map((v) => [v.id, v]));
  // Внешняя парковка: где стоит техника, когда свободна (у знакомого)
  const parkings = parkingMap();
  const parkingOf = (id) => {
    const p = id ? parkings.get(id) : null;
    return p ? { id: p.id, name: p.name, person: p.person, phone: p.phone, mapUrl: p.mapUrl, inUse: p.inUse, leadHours: p.leadHours } : null;
  };
  let cars = (portal?.cars || []).map((car) => {
    const w = wsByPlate.get(plateKey(car.plate));
    return { ...car, ws: w ? { id: w.id, status: w.status, model: w.wsModel, freeFrom: w.freeFrom } : null, parking: parkingOf(vehicleById.get(car.vehicleId)?.parkingId) };
  });
  const prices = await priceData(cars);
  let catalog = new Map();
  try { catalog = (await getFleet()).catalog; } catch { /* без каталога — без проверок фото */ }
  const today = todayIso();
  const wsOn = Boolean(sync.enabled && ws);
  const intervals = careIntervals();
  // Законченные аренды только из Автопроката — один список на весь парк
  const ended = fleetView ? endedWsRents() : [];
  // Арендатор (текущая аренда или бронь): договор → клиент в событии портала → клиент отчёта группы (CRM)
  const contacts = can(staff, 'clients.view');
  const renters = fleetView ? await Promise.all(cars.map((car) => renterOf(car).catch(() => null))) : [];
  const media = fleetView ? mediaCounts() : new Map();
  // Заказы запчастей, которые ещё не установлены: строка «🛒 ждёт деталь» в «Парке», карточке, выдаче и возврате
  const partsOf = fleetView ? openPartsByVehicle() : new Map();
  // Телефоны клиентов в плане и на календаре — только тем, кому видны контакты клиентов
  const hidePhone = (c) => (c && !contacts ? { ...c, phone: '' } : c);
  cars = cars.map((car, i) => ({
    ...car,
    plan: (car.plan || []).map((p) => ({ ...p, client: hidePhone(p.client) })),
    segments: (car.segments || []).map((x) => (x.client ? { ...x, client: hidePhone(x.client) } : x)),
    media: media.get(car.vehicleId) || 0,
    parts: partsOf.get(car.vehicleId) || [],
    renter: renters[i] ? { ...renters[i], phone: contacts ? renters[i].phone : null } : null,
    // Проверка, где одна из сторон «сервис», — её решает и механик
    serviceCheck: isServiceCheck(car),
    problems: fleetView ? vehicleIssues(car, { vehicle: vehicleById.get(car.vehicleId), entry: catalog.get(car.model), tariff: prices.tariffs?.[car.id], wsOn, today, intervals, ended }) : []
  }));
  // Агент вне офиса: занятость без клиентов (ни имён, ни телефонов, ни заметок) — как у бота для клиентов
  if (isExternal(staff)) cars = cars.map(anonCar);
  // Технику для «＋ Операция → Бронь» видит и тот, кому «Парк» закрыт (агент): только название и номер
  const bookOnly = !fleetView && mayKind(staff, 'booking');
  sendJson(res, 200, {
    // Данные парка — портал (всегда есть); WS — отдельно, для сверки
    enabled: true,
    error: null,
    source: 'portal',
    ws: { enabled: sync.enabled, error: sync.error, updatedAt: ws?.updatedAt || null },
    updatedAt: portal?.updatedAt || null,
    windowFrom: portal?.windowFrom || null,
    windowTo: portal?.windowTo || null,
    // Календарь: самая ранняя и самая поздняя запись по парку («Вся история», докуда листать вперёд)
    calFirst: portal?.calFirst || null,
    calLast: portal?.calLast || null,
    cars,
    canEditFleet: editFleet,
    // Менять статус вручную (позже — и менеджерам: бронь, приём машины)
    canSetStatus: editFleet,
    // Проверять расхождения портала и WS и править даты и клиента сделки — владелец, админ, менеджеры;
    // механик — только проверки, где одна из сторон «сервис»
    canCheck: canFixDeals(staff),
    canCheckService: !canFixDeals(staff) && canServiceFix(staff),
    // Налог/ОСАГО: «Продлено» (владелец, админ, менеджеры), загрузка из Excel; записи ТО (и сервис)
    care: {
      renew: canRenewDocs(staff), import: editFleet, service: canServiceBook(staff), deleteAll: editFleet, me: staff.email,
      // Налог, КАСКО, следующее ТО по каждой технике — карточка, фильтры «Налог/ОСАГО» и «Нужно ТО»
      byVehicle: fleetView ? Object.fromEntries(vehicles.map((v) => [v.id, careOf(v, today, intervals)])) : {}
    },
    // «📷 с фото»: VIN, год, цвет, пробег в карточке совпадают с фото рабочей группы (Аналитик ⑦); само фото —
    // тем, кому открыты фото журнала
    ...(fleetView ? { photoMarks: photoMarksFor(can(staff, 'journal.private')) } : {}),
    eventsToGroup: Boolean(wabotSettings().eventsGroup),
    // Карточки техники из портала (первоисточник) — тем, кому открыт «Парк»
    // Инвестор машины и его процент — только тем, кто правит карточки
    ...(fleetView ? { vehicles: editFleet ? vehicles : vehicles.map(({ investorId, investorPercent, investorNegative, ...v }) => v) } : bookOnly ? { vehicles: vehicles.map(lightVehicle) } : {}),
    // Внешние парковки (у знакомых): список мест — для карточки, фильтра и календаря
    parkings: [...parkings.values()],
    // Архив (продана, списана, другое) — тем, кто правит парк: поправить или вернуть в парк
    // Инвесторы — для поля «Инвестор» в карточке и просмотра их кабинетов
    ...(editFleet ? { sold: soldList(), fleetLog: fleetLog(20), investors: investorList() } : {}),
    // Статус по рабочей группе WhatsApp: госномер → последний отчёт (сверка в «Журнале»)
    group: Object.fromEntries([...groupStatusByPlate()].map(([plate, g]) => [plate, { status: g.status, at: g.at, kind: g.kind }])),
    ...prices
  });
}

/** Отметки «📷 с фото» по машинам; без права на фото журнала — без номера фото */
function photoMarksFor(withPhoto) {
  try {
    const marks = photoMarks();
    if (withPhoto) return marks;
    return Object.fromEntries(Object.entries(marks).map(([id, m]) => [id, Object.fromEntries(Object.entries(m)
      .map(([f, x]) => [f, { at: x.at, ...(x.fuel ? { fuel: x.fuel } : {}) }]))]));
  } catch (err) {
    console.error('Photo marks:', err.message);
    return {};
  }
}

/* ------------------------------------- Быстрый выбор клиента из базы */

/**
 * GET /api/staff/clients/pick?q= — клиенты для договора и смены статуса: из CRM и из прошлых
 * договоров (там паспорт, права, адрес). Нужен доступ к договорам, «Парку» (меняет), CRM или к брони.
 */
async function clientsPickRoute(staff, req, res, url) {
  // …или «＋ Операция: аренда» (клиент для брони)
  if (!can(staff, 'docs.edit') && !can(staff, 'fleet.edit') && !can(staff, 'crm.view') && !allowedOps(staff).includes('booking')) throw new HttpError(403, 'no_section_access');
  const q = String(url.searchParams.get('q') || '').trim().slice(0, 60);
  if (q.length < 2) return sendJson(res, 200, { items: [] });
  const tail = (p) => String(p || '').replace(/\D/g, '').slice(-9);
  // Агент вне офиса видит только своих клиентов: по его заявкам и его операциям
  const own = isExternal(staff) ? ownClientTails(staff) : null;
  const mine = (phone) => !own || (tail(phone).length >= 6 && own.has(tail(phone)));
  const fromDocs = (can(staff, 'docs.edit') || can(staff, 'docs.view') ? contractRenters(q, 10) : []).filter((d) => mine(d.phone));
  const crm = (await crmList({ q }).catch(() => ({ items: [] }))).items.filter((c) => mine(c.phone)).slice(0, 15);
  const items = [];
  const seen = new Set();
  // Сначала CRM (там аренды и брони), к нему — данные из последнего договора с тем же телефоном
  for (const c of crm) {
    const doc = fromDocs.find((d) => (tail(d.phone) && tail(d.phone) === tail(c.phone)) || d.name.toLowerCase() === String(c.name || '').toLowerCase());
    if (doc) seen.add(doc);
    items.push({
      source: 'crm', clientId: c.id, name: doc?.name || c.name, phone: c.phone || doc?.phone || '',
      passport: doc?.passport || '', nationality: doc?.nationality || '', license: doc?.license || '', address: doc?.address || '',
      contract: doc?.contract || null, rent: c.rent, booking: c.booking
    });
  }
  for (const d of fromDocs) if (!seen.has(d)) items.push({ source: 'contract', clientId: null, ...d, rent: null, booking: null });
  sendJson(res, 200, { items: items.slice(0, 12) });
}

/* ------------------------------------------- ИИ: договор по фото */

/**
 * POST /api/staff/docs/recognize { photos: [{ data: base64, type }] } — ИИ читает фото (до 20),
 * портал подбирает технику из «Парка», клиента из CRM, бронь и заявку. Менеджер только проверяет.
 */
async function docsRecognizeRoute(staff, req, res) {
  if (!can(staff, 'docs.edit')) throw new HttpError(403, 'read_only');
  const body = await readJson(req, 32 * 1024 * 1024);
  const images = parsePhotos(body, 20);
  if (!images.length) throw new HttpError(400, 'no_photos');
  let ai;
  try {
    ai = await recognizeContractPhotos(images, staff, todayIso(), aiLang(body.lang));
  } catch (err) {
    if (err instanceof AiError) throw Object.assign(new HttpError(AI_WAIT_CODES.includes(err.code) ? 409 : 502, err.code), { detail: err.detail || '' });
    throw err;
  }
  sendJson(res, 200, { ...(await contractProposal(ai.result, images.length, aiLang(body.lang))), model: ai.model, usd: Math.round(ai.usd * 1000) / 1000 });
}

/** POST /api/staff/settings/ai/check — «Проверить ИИ»: все анкеты Claude без фото (админ) */
async function settingsAiCheck(staff, req, res) {
  if (!can(staff, 'access.admin')) throw new HttpError(403, 'admin_only');
  sendJson(res, 200, { items: await checkAiSchemas(staff) });
}

/**
 * POST /api/staff/fleet/check { vehicleId, choice: portal|ws, note? } — проверка расхождения (владелец, админ,
 * менеджер; механик — если одна из сторон «сервис»)
 */
async function fleetCheckRoute(staff, req, res) {
  if (!canFixDeals(staff) && !canServiceFix(staff)) throw new HttpError(403, 'read_only');
  const body = await readJson(req);
  const car = (await getPortalSnapshot())?.cars.find((c) => c.vehicleId === Number(body.vehicleId));
  if (!car) throw new HttpError(404, 'not_found');
  if (!car.needsCheck) throw new HttpError(409, 'nothing_to_check');
  if (!canFixDeals(staff) && !isServiceCheck(car)) throw new HttpError(403, 'read_only');
  let status;
  try {
    status = addCheck(car, body.choice, staff, body.note);
  } catch (err) {
    if (err instanceof StatusError) throw new HttpError(400, err.code);
    throw err;
  }
  invalidateFleet();
  sendJson(res, 200, { ok: true, status });
}

/**
 * POST /api/staff/fleet/booking-check { vehicleId, sig } — даты будущей брони в портале и в Автопрокате разные,
 * «Верно: портал» (исправить нужно в Автопрокате). «Верно: Автопрокат» — обычная правка брони в портале
 */
async function fleetBookingCheckRoute(staff, req, res) {
  if (!canFixDeals(staff)) throw new HttpError(403, 'read_only');
  const body = await readJson(req);
  const car = (await getPortalSnapshot())?.cars.find((c) => c.vehicleId === Number(body.vehicleId));
  if (!car) throw new HttpError(404, 'not_found');
  try {
    addBookingCheck(car, String(body.sig || ''), staff);
  } catch (err) {
    if (err instanceof StatusError) throw new HttpError(err.code === 'nothing_to_check' ? 409 : 400, err.code);
    throw err;
  }
  invalidateFleet();
  sendJson(res, 200, { ok: true });
}

/**
 * POST /api/staff/fleet/status { vehicleId, kind: rent|free|reserve|service, from?, to?, note? } —
 * ручная смена статуса: событие в портале + сообщение ботом в рабочую группу (если включено)
 */
/**
 * POST /api/staff/fleet/plan/edit { src, ref, kind, vehicleId, from?, to?, clientName?, clientPhone? } — карточка
 * техники или сделки: поправить бронь или аренду (владелец, админ, менеджер). Из портала — само событие;
 * из отчёта группы — поверх отчёта (сам отчёт не меняется); только из WS — вносим в портал
 * исправлением (в рабочую группу не пишем).
 */
async function fleetPlanEdit(staff, req, res) {
  if (!canFixDeals(staff)) throw new HttpError(403, 'read_only');
  await fleetPlanApply(staff, await readJson(req));
  sendJson(res, 200, { ok: true });
}

/** Правка брони или аренды (карточка техники и подтверждение предложения помощника) */
async function fleetPlanApply(staff, body) {
  const input = { clientName: body.clientName, clientPhone: body.clientPhone };
  const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
  if (body.kind === 'reserve') Object.assign(input, { from: body.from, to: body.to });
  else {
    if (isDay(body.from)) input.from = body.from;
    // «Уже вернули» — аренда закрывается возвратом этой датой (ниже); дата возврата в аренде остаётся прежней
    if (body.to !== undefined && !body.returned) input.to = body.to;
  }
  // Аренда закончилась: возврат задним числом (полдень дня возврата, не раньше начала аренды)
  let closeAt = null;
  let vehicle = null;
  if (body.kind === 'rent' && body.returned) {
    if (!isDay(body.to)) throw new HttpError(400, 'date_required');
    vehicle = getVehicle(body.vehicleId);
    if (!vehicle) throw new HttpError(404, 'not_found');
    const car = (await getPortalSnapshot())?.cars.find((c) => c.vehicleId === vehicle.id);
    const rent = car?.plan?.find((p) => p.kind === 'rent');
    if (!rent) throw new HttpError(409, 'not_active');
    const start = isDay(body.from) ? Date.parse(`${body.from}T12:00:00+07:00`) : rent.startTs;
    if (Date.parse(`${body.to}T23:59:59+07:00`) < start) throw new HttpError(400, 'return_before_start');
    closeAt = Math.min(Math.max(Date.parse(`${body.to}T12:00:00+07:00`), start + 60000), Date.now());
  }
  try {
    if (body.src === 'portal') {
      const e = getEvent(body.ref);
      if (!e || e.undone_at) throw new HttpError(404, 'not_found');
      editEvent(e.id, input);
    } else if (body.src === 'group') {
      setStatusFix(`group:${Number(body.ref) || String(body.ref).slice(0, 80)}`, input, staff);
    } else if (body.src === 'ws' && !body.returned) {
      await addFromWs(staff, body);
    } else throw new HttpError(400, 'not_editable');
    if (closeAt) {
      const ev = addStatusEvent(vehicle, { kind: 'free', note: `Возврат отмечен в карточке (исправление): ${body.to.split('-').reverse().join('.')}` }, staff, closeAt);
      markEventCorrection(ev.id);
    }
  } catch (err) {
    if (err instanceof StatusError) throw new HttpError(400, err.code);
    throw err;
  }
  invalidateFleet();
  console.log(`Fleet plan: ${body.src} ${body.ref} («${body.kind}») fixed by ${staff.email}${closeAt ? ', returned' : ''}`);
}

/**
 * Аренда или бронь только из WS → событие портала с датами и клиентом (как исправление: без отчёта
 * в группу). Аренда начинается в день «from» (не позже сейчас), бронь — на даты from–to.
 * Портал и WS совпали — проверка расхождения больше не нужна
 */
async function addFromWs(staff, body) {
  const vehicle = getVehicle(body.vehicleId);
  if (!vehicle || isSold(vehicle.plate)) throw new HttpError(404, 'not_found');
  const car = (await getPortalSnapshot())?.cars.find((c) => c.vehicleId === vehicle.id);
  const ws = (car?.plan || []).find((p) => p.src === 'ws' && p.kind === body.kind);
  if (!ws) throw new HttpError(409, 'not_in_ws');
  const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
  const from = isDay(body.from) ? body.from : ws.from;
  const to = isDay(body.to) ? body.to : ws.to;
  const client = { clientName: body.clientName, clientPhone: body.clientPhone, note: 'Внесено из Автопроката (исправление)' };
  const at = body.kind === 'rent' && isDay(from) ? Math.min(Date.parse(`${from}T12:00:00+07:00`), Date.now()) : Date.now();
  const input = body.kind === 'rent' ? { kind: 'rent', to } : { kind: 'reserve', from, to };
  const ev = body.kind === 'rent'
    ? addStatusEvent(vehicle, { kind: 'rent', to, ...client }, staff, at)
    : addStatusEvent(vehicle, { kind: 'reserve', from, to, ...client }, staff);
  markEventCorrection(ev.id);
  invalidateFleet();
  const after = (await getPortalSnapshot().catch(() => null))?.cars.find((c) => c.vehicleId === vehicle.id);
  confirmAfterEvent(car, after, input, staff, 'внесено из Автопроката');
}

/**
 * GET /api/staff/fleet/payments?vehicleId= — история оплат по технике: деньги из портала
 * («＋ Операция», выдача по договору), отчёты группы с деньгами по этому номеру и расходы на неё
 */
/** Календарь на свои даты: занятость каждой техники с from по to включительно (дни по Бангкоку, любой период до 20 лет) */
// Свои даты в календаре — любой период; 20 лет — только защита от опечатки в годе (2206 вместо 2026)
const CAL_MAX_DAYS = 7305;
async function fleetCalendar(staff, req, res, url) {
  needAny(staff, ['fleet.view', 'calendar.view', 'overview.view']);
  const from = String(url.searchParams.get('from') || '');
  const to = String(url.searchParams.get('to') || '');
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const a = Date.parse(`${from}T00:00:00+07:00`);
  const b = Date.parse(`${to}T00:00:00+07:00`) + 86400000;
  if (!day.test(from) || !day.test(to) || !Number.isFinite(a) || !Number.isFinite(b) || b <= a) throw new HttpError(400, 'bad_dates');
  if (b - a > CAL_MAX_DAYS * 86400000) throw new HttpError(400, 'range_too_long');
  const snap = await calendarSnapshot(a, b);
  if (isGuest(staff)) return sendJson(res, 200, { from, to, cars: guestCalendar(snap.cars.filter((c) => !isSold(c.plate))) });
  // Телефоны клиентов — только тем, кому видны контакты (как в /fleet); агенту — ни имён, ни телефонов
  const contacts = can(staff, 'clients.view');
  const hide = (c) => (c && !contacts ? { ...c, phone: '' } : c);
  const cars = snap.cars.map((c) => ({ plate: c.plate, segments: c.segments.map((x) => (x.client ? { ...x, client: hide(x.client) } : x)) }));
  sendJson(res, 200, { from, to, cars: isExternal(staff) ? anonymize(cars) : cars });
}

async function fleetPayments(staff, req, res, url) {
  if (!can(staff, 'finance.view') && !can(staff, 'fleet.edit')) throw new HttpError(403, 'no_section_access');
  const v = getVehicle(url.searchParams.get('vehicleId'));
  if (!v) throw new HttpError(404, 'not_found');
  const items = vehiclePayments(v).map(({ moveId, opId, eventId, contractId, expenseId, dealAt, ...x }) => x);
  // Запись бухгалтера, подтверждающая отчёт группы, — те же деньги: в итог один раз
  const sum = (f) => Math.round(items.filter((x) => !x.twin?.counted).filter(f).reduce((s2, x) => s2 + x.thb, 0));
  sendJson(res, 200, { items: items.slice(0, 200), total: items.length, in: sum((x) => x.thb > 0), out: sum((x) => x.thb < 0) });
}

/**
 * «Сменить статус» в карточке техники — только для исправлений: выдача и возврат идут полной формой («＋ Операция»).
 * «Свободна» у машины в аренде или брони, «Аренда» и «Бронь» без договора — с причиной; в группу — «Status update».
 */
async function fleetStatusRoute(staff, req, res) {
  if (!can(staff, 'fleet.edit')) throw new HttpError(403, 'read_only');
  const body = await readJson(req);
  const reason = String(body.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  sendJson(res, 200, { ok: true, ...(await fleetStatusApply(staff, body, { reason, manual: true })) });
}

/**
 * Смена статуса: событие портала + отчёт в рабочую группу (карточка техники, заявки механику, предложение помощника).
 * opts.manual — окно «Сменить статус»: где нужна причина (statusNeedsReason), без неё — 400 reason_required.
 */
async function fleetStatusApply(staff, body, opts = {}) {
  const vehicle = getVehicle(body.vehicleId);
  if (!vehicle || isSold(vehicle.plate)) throw new HttpError(404, 'not_found');
  const before = (await getPortalSnapshot().catch(() => null))?.cars.find((c) => c.vehicleId === vehicle.id);
  const reason = opts.reason || '';
  if (opts.manual && !reason && statusNeedsReason(body.kind, before)) throw new HttpError(400, 'reason_required');
  // «Когда фактически выдали» (только «Аренда»): выдачу вносят позже — аренда начинается с этого времени, любая дата
  const at = body.kind === 'rent' ? actualIssueAt(body.issuedAt) : null;
  if (at === undefined) throw new HttpError(400, 'bad_issued_at');
  if (at !== null && String(body.to || '') < todayIso()) throw new HttpError(400, 'date_past');
  let event;
  try {
    event = addStatusEvent(vehicle, body, staff, at ?? Date.now());
  } catch (err) {
    if (err instanceof StatusError) throw new HttpError(400, err.code);
    throw err;
  }
  // «В ремонт» — состояние в карточке; «Свободна» снимает ремонт
  if (body.kind === 'service') setRepair(vehicle.id, 'in_repair', staff.email, event.date_to);
  if (body.kind === 'free' && vehicle.repair !== 'ok') setRepair(vehicle.id, 'ok', staff.email);
  invalidateFleet();
  invalidateStatuses();
  // Статус поставил владелец или админ — это и есть проверка: портал верен (WS исправят отдельно)
  const after = (await getPortalSnapshot().catch(() => null))?.cars.find((c) => c.vehicleId === vehicle.id);
  confirmAfterEvent(before, after, body, staff, 'статус поставлен вручную');
  // Как пишут люди: исправление — «Status update» с причиной, ремонт — «Service», из ремонта — «Ready for rent»
  const wa = await postFleetEvent(statusChangeText(event, vehicle, before, reason));
  setEventWa(event.id, wa.status, wa.error || null);
  return { event: { id: event.id, kind: event.kind }, wa: wa.status, events: recentEvents(vehicle.plate) };
}

// Заявки механику: «в работе» → «в ремонте», «готово» → «свободна» — той же сменой статуса, что в «Парке»
setStatusApplier(fleetStatusApply);
// Пересадки в расчёте инвестора: какая машина у клиента в какие дни (investorLedger.js)
setRentCards(rentCardsBetween);
// «＋ Задача» из списка Инспектора ⑤: пункт закрыт — задача поставлена
setJobCreatedHook((staff, body, row) => {
  try { markInspectorItem(body.inspectorKey, 'task', staff, row.id); } catch (err) { console.error('Inspector mark failed:', err.message); }
});

/**
 * POST /api/staff/assistant/fix { id, action: confirm|cancel, edits?: { from, to, clientName, clientPhone, returnDate } } —
 * карточка «было → станет» от помощника: подтвердить (с правкой дат и клиента) или отменить.
 * Подтверждает тот, кто спрашивал, если ему можно менять «Парк».
 */
async function assistantFixRoute(staff, req, res) {
  if (!can(staff, 'fleet.edit')) throw new HttpError(403, 'read_only');
  const body = await readJson(req);
  const row = getProposal(body.id);
  if (!row || row.staff !== staff.email) throw new HttpError(404, 'not_found');
  if (body.action === 'cancel') {
    if (row.status === 'pending') closeProposal(row.id, 'cancelled', staff);
    return sendJson(res, 200, { ok: true, proposal: proposalView(row.id) });
  }
  let plan;
  try {
    plan = await prepareFix(row, body.edits && typeof body.edits === 'object' ? body.edits : {});
  } catch (err) {
    if (err instanceof ProposalError) throw new HttpError(409, err.code);
    throw err;
  }
  let result;
  if (plan.op === 'plan') {
    await fleetPlanApply(staff, plan.body);
    result = { op: 'plan' };
  } else {
    // Исправление по подсказке помощника — «Status update» с причиной
    const r = await fleetStatusApply(staff, plan.body, { reason: 'correction confirmed in the portal assistant' });
    // Аренда началась раньше сегодняшнего дня — дата начала в событии (как исправление в карточке)
    if (plan.fromFix) { editEvent(r.event.id, { from: plan.fromFix }); invalidateStatuses(); invalidateFleet(); }
    result = { op: 'status', event: r.event.id, wa: r.wa };
  }
  closeProposal(row.id, 'done', staff, result, plan.params);
  console.log(`Assistant fix #${row.id} (${row.change}, ${row.plate}) confirmed by ${staff.email}`);
  sendJson(res, 200, { ok: true, proposal: proposalView(row.id) });
}

const WAITING_MS = 48 * 3600000;
/** Клиент ждёт ответа: последнее в переписке — его сообщение, и оно требует ответа */
const waitingSince = (chat) => (chat && chat.last_who === 'client' && Date.parse(chat.last_client_at) > Date.now() - WAITING_MS && needsReply(chat) ? chat.last_client_at : null);


/** Комбо заявки для карточки: { total, deposit, segments: [{ from, to, days, plate, model, vehicleId, perDay, total }] } */
function comboForCard(raw) {
  const c = comboOf(raw);
  if (!c) return null;
  return {
    total: c.total ?? null, deposit: c.deposit ?? null,
    segments: c.segments.map((x) => ({ from: x.from, to: x.to, days: x.days ?? null, plate: x.plate, model: x.model || '', perDay: x.perDay ?? null, total: x.total ?? null,
      vehicleId: vehicleByPlate(x.plate)?.id || null }))
  };
}

async function requests(req, res) {
  const staff = await requireStaff(req);
  // Клиентские заявки — кому открыты «Заявки»; остальные видят во вкладке только свои внутренние (/tasks)
  if (!can(staff, 'requests.view') && !can(staff, 'overview.view')) {
    return sendJson(res, 200, { requests: [], canManage: false, canWork: false, canRelease: false, clientRequests: false });
  }
  // Телефон клиента — только тем, кому открыты контакты клиентов
  const contacts = can(staff, 'clients.view');
  const ctx = await dealContext();
  const directs = directAll();
  // Бронь с сайта по коду (JM-XXXXX): код и что клиент выбрал — личного в черновике нет
  const sites = draftsByRequest();
  const recent = db.listRecentRequests(100);
  // Другие открытые заявки на ту же модель и даты — подсказка «есть ещё заявка №N (ведёт X)»; машину держит только бронь
  const others = otherRequestsMap(recent);
  // Что к чему присоединили и можно ли разъединить (есть снимок «как было»)
  const merges = liveMerges();
  const rows = recent.map((r) => { const chat = chatForRequest(r); return {
    id: r.id,
    createdAt: r.created_at,
    channel: r.channel,
    clientName: r.client_name,
    clientPhone: contacts ? r.client_phone : null,
    // Ник в Telegram (телефон там не спрашиваем)
    clientUsername: contacts ? r.client_username || null : null,
    vehicleType: r.vehicle_type,
    model: r.model,
    dateFrom: r.date_from,
    dateTo: r.date_to,
    estimateThb: r.estimate_thb,
    freeUnits: r.free_units,
    // Комбо (клиент согласен на замену): куски на 2–3 машинах — с номером машины в «Парке» для брони
    combo: comboForCard(r.combo),
    // Доставка (куда, к какому времени) или сам заберёт в офисе — со слов клиента боту перед заявкой
    handover: r.handover || null,
    handoverTime: r.handover_time || null,
    // Где живёт клиент: отель или адрес (с формы брони на сайте)
    stay: r.client_stay || null,
    comment: r.comment,
    site: sites.get(r.id) || null,
    lang: r.lang,
    status: r.status,
    takenBy: r.taken_by_name,
    takenAt: r.taken_at,
    declinedBy: r.declined_by ? r.declined_by.split('\n') : [],
    archived: Boolean(r.archived_at),
    // Объединена с другой заявкой (дубль) — номер главной
    mergedInto: r.merged_into || null,
    canSplit: merges.some((m) => m.otherId === r.id),
    // Присоединённые к этой заявке — с кнопкой «✂ Разъединить»
    joined: merges.filter((m) => m.mainId === r.id).map((m) => { const x = db.getRequest(m.otherId); return { id: m.otherId, by: m.by, at: m.at, line: x.kind === 'question' ? '' : bookingLine(x) }; }),
    // 'question' — клиент просил связаться с менеджером (не заявка на аренду)
    kind: r.kind || null,
    // Написал сотрудник («👷», не клиент) или агент («🤝»), кто именно — staffSender.js
    sender: r.sender || null,
    senderNote: r.sender_note || null,
    // Клиент уже пропадал с брони — «⚠ Только по предоплате» (по телефону или нику, crm.js): сколько раз и последняя
    prepayOnly: prepayOnlyView([r.client_phone, r.client_username ? `@${String(r.client_username).replace(/^@/, '')}` : ''].filter(Boolean).join(' ')),
    // Взял(а) этот сотрудник в портале — может вернуть в новые; комментарии и действия из портала
    mine: r.taken_by_id === `portal:${staff.email}` || (Boolean(staff.name) && r.taken_by_name === staff.name),
    notes: notesOf(r.id),
    // Есть переписка с клиентом (WhatsApp / Telegram-бот) — её можно открыть и ответить из портала
    hasChat: Boolean(chat),
    // Клиент написал и ждёт ответа (не «спасибо», не «Ответ не нужен», за последние 2 суток) — с какого времени
    waitingSince: waitingSince(chat),
    // Для сортировки «Свежие» и «Простой»: последнее сообщение в переписке (любое) и последний ответ сотрудника
    lastMsgAt: chat?.last_at || null,
    lastStaffAt: chat?.last_human_at || null,
    // Менеджер ведёт клиента со своего номера (личный WhatsApp, Telegram, звонки) — кто и откуда
    direct: directs.get(r.id) || null,
    // Бот сам клиенту не пишет: заблокировал бота, сообщения не доходят, просил не писать, молчит больше 3 дней
    botQuiet: quietOf(chat) || (isStale(chat) ? { why: 'stale', at: chat.last_client_at } : null),
    // Клиент пришёл с рекламы «клик → WhatsApp» — «📣 Реклама · заголовок · Instagram»
    ad: chat ? adOfChat(chat.chat_key) : null,
    // Срочность: 🆘 действующая аренда, 🔥 готов к брони, 💸 торг, ❓ вопрос
    priority: r.priority || null,
    others: others.get(r.id) || null,
    // Этап сделки (новая → в работе → бронь → подтверждена → в аренде → завершена / отказ) и что по ней сделано
    ...withDeal(r, ctx, staff)
  }; });
  // Убрать в архив или удалить тестовую — только админ; взять, «не могу», комментарий — всем, кому открыты заявки
  // team — кому можно передать заявку («🤝 Передать»): у кого открыты «Заявки», админ и владелец
  sendJson(res, 200, {
    requests: rows, canManage: can(staff, 'access.admin'), canWork: can(staff, 'requests.view'), canRelease: isOwnerOrAdmin(staff), clientRequests: true,
    team: can(staff, 'requests.view') ? handoverTeam(staff) : []
  });
}

function withDeal(r, ctx, staff) {
  const deal = dealOf(r, ctx);
  // Телефон клиента в брони — как в заявке: только тем, кому открыты контакты
  if (deal.booking && !can(staff, 'clients.view')) deal.booking.clientPhone = '';
  // «🧮 Расчёт» брони: аренда по сезонам, допы, сколько взять при доставке (комиссия — владельцу, админу, агенту)
  if (deal.booking && deal.booking.state !== 'cancelled') deal.booking.calc = bookingCalcOf(deal.booking.opId, staff);
  return { stage: deal.stage, deal, actions: dealActions(r, deal, staff) };
}

/* ------------------------------------------------------------- Прайс */

async function priceRoute(staff, req, res) {
  needAny(staff, ['price.view']);
  if (!priceActive()) return sendJson(res, 200, { active: false, canEdit: can(staff, 'price.edit') });
  const { units, catalog } = await getFleet();
  sendJson(res, 200, {
    active: true,
    canEdit: can(staff, 'price.edit'),
    ...priceView(units, (model) => catalog.get(model)?.type || null, plateKey)
  });
}

/** Сохранить подтверждённые изменения цен и сезонов — только «Прайс: меняет» */
async function priceSave(staff, req, res) {
  if (!can(staff, 'price.edit')) throw new HttpError(403, 'read_only');
  const body = await readJson(req, 512 * 1024);
  try {
    const result = applyChanges(body, { email: staff.email, name: staff.name || staff.email });
    invalidateFleet();
    console.log(`Price changed by ${staff.email}: ${result.count} change(s) — ${result.summary}`);
    sendJson(res, 200, { ok: true, ...result });
  } catch (err) {
    if (err instanceof PriceError) throw new HttpError(400, err.code);
    throw err;
  }
}

/** Цены из файлов тарифов WS (Excel): предпросмотр, затем «Применить» — только «Прайс: меняет» */
async function priceImport(staff, req, res) {
  if (!can(staff, 'price.edit')) throw new HttpError(403, 'read_only');
  if (!priceActive()) throw new HttpError(400, 'price_not_active');
  const body = await readJson(req, 12 * 1024 * 1024);
  const { units } = await getFleet();
  try {
    const result = runImport(body, units, plateKey, { email: staff.email, name: staff.name || staff.email });
    if (result.applied) {
      invalidateFleet();
      console.log(`Price imported from tariff files by ${staff.email}: ${result.count} change(s) — ${result.summary}`);
    }
    sendJson(res, 200, result);
  } catch (err) {
    if (err instanceof ImportError || err instanceof PriceError) throw new HttpError(400, err.code);
    throw err;
  }
}

async function priceRevert(staff, req, res) {
  if (!can(staff, 'price.edit')) throw new HttpError(403, 'read_only');
  const { id } = await readJson(req);
  try {
    const result = revertChange(Number(id), { email: staff.email, name: staff.name || staff.email });
    invalidateFleet();
    console.log(`Price change #${id} reverted by ${staff.email}`);
    sendJson(res, 200, { ok: true, ...result });
  } catch (err) {
    if (err instanceof PriceError) throw new HttpError(400, err.code);
    throw err;
  }
}

/**
 * Калькулятор: модель (самая дешёвая машина модели, как считает бот) или одна машина
 * (карточка в «Парке») и даты → цена по дням и сезонам. Цены видят «Прайс», «Парк»
 * (цена машины) и «Кабинет» агента и партнёра — им всем и калькулятор. Госномера
 * в ответе нет: для машины — только то, что спросили.
 */
async function priceQuote(staff, req, res, url) {
  const plate = String(url.searchParams.get('plate') || '');
  if (plate) needAny(staff, ['price.view', 'fleet.view']);
  else if (!staff.sourceId) needAny(staff, ['price.view', 'fleet.view', 'marketing.view', 'access.admin']);
  const model = String(url.searchParams.get('model') || '');
  const from = String(url.searchParams.get('from') || '');
  // «С 20.01 на 14 дней» — возврат 03.02 (к оплате 15 суток: день выдачи и день возврата)
  const n = Number(url.searchParams.get('days'));
  const to = Number.isInteger(n) && n >= 1 && n <= 365 && /^\d{4}-\d{2}-\d{2}$/.test(from) ? addDaysIso(from, n) : String(url.searchParams.get('to') || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to <= from) throw new HttpError(400, 'bad_dates');
  const { units, pricing } = await getFleet();
  const list = plate ? units.filter((u) => plateKey(u.plate) === plateKey(plate)) : units.filter((u) => u.model === model);
  const quotes = list.map((u) => quoteDetail(pricing, plateKey(u.plate), from, to)).filter(Boolean)
    .sort((a, b) => a.total - b.total);
  const q = quotes[0] || null;
  // Цвет сезона — для полосы и календаря (тот же, что в «Прайсе»)
  const colors = new Map(priceActive() ? listSeasons().map((s) => [String(s.id), s.color]) : []);
  sendJson(res, 200, {
    model: plate ? list[0]?.model || '' : model, plate: plate || null, from, to,
    days: Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1,
    quote: q ? { perDay: q.perDay, total: q.total, deposit: q.deposit } : null,
    tier: q ? q.tier : null, tiers: TIER_LABELS,
    parts: q ? q.parts.map((p) => ({ ...p, color: colors.get(String(p.seasonId)) || null })) : []
  });
}

/* ------------------------------------------- Заявки: работа из портала */

async function requestWork(staff, req, res, action) {
  if (!can(staff, 'requests.view')) throw new HttpError(403, 'no_section_access');
  const body = await readJson(req, 64 * 1024);
  let extra = {};
  try {
    if (action === 'take') await takeFromPortal(body.id, staff);
    else if (action === 'handover') {
      const out = await handoverRequest(body.id, staff, body, isOwnerOrAdmin(staff));
      extra = { takenBy: out.request.taken_by_name, told: out.told, directWas: Boolean(out.directWas) };
    }
    else if (action === 'decline') await declineFromPortal(body.id, staff);
    else if (action === 'release') await releaseFromPortal(body.id, staff, isOwnerOrAdmin(staff));
    else if (action === 'direct') directRequest(body.id, staff, body, isOwnerOrAdmin(staff));
    else commentRequest(body.id, staff, body.text);
  } catch (err) {
    if (err instanceof WorkError) {
      return sendJson(res, err.code === 'not_found' ? 404 : 409, { error: err.code, by: err.by || null });
    }
    throw err;
  }
  sendJson(res, 200, { ok: true, notes: notesOf(body.id), ...extra });
}

/** Код брони с сайта из поиска «Заявок»: черновик и заявка по нему (или «клиент не отправил») */
async function requestSiteCode(staff, req, res, url) {
  if (!can(staff, 'requests.view')) throw new HttpError(403, 'no_section_access');
  const found = siteCodeLookup(url.searchParams.get('code'));
  if (!found) throw new HttpError(400, 'bad_code');
  sendJson(res, 200, found);
}

/** «Создать заявку» из черновика с сайта: клиент назвал код по телефону или на личный номер */
async function requestFromSiteCode(staff, req, res) {
  if (!can(staff, 'requests.view')) throw new HttpError(403, 'no_section_access');
  const body = await readJson(req, 4 * 1024);
  try {
    sendJson(res, 200, { ok: true, ...(await requestFromCode(staff, body)) });
  } catch (err) {
    if (err.code === 'already_used') return sendJson(res, 409, { error: 'already_used', requestId: err.requestId || null });
    throw err;
  }
}

/** «🔗 Объединить»: другие заявки того же клиента за 30 дней — кандидаты в дубли; с other — обе заявки рядом и чем отличаются */
async function requestMergeOptions(staff, req, res, url) {
  if (!can(staff, 'requests.view')) throw new HttpError(403, 'no_section_access');
  try {
    const other = Number(url.searchParams.get('other')) || 0;
    if (other) return sendJson(res, 200, await mergeCompare(Number(url.searchParams.get('id')), other, { contacts: can(staff, 'clients.view') }));
    sendJson(res, 200, { candidates: await mergeCandidates(Number(url.searchParams.get('id'))) });
  } catch (err) {
    if (err instanceof MergeError) return sendJson(res, err.code === 'not_found' ? 404 : 409, { error: err.code });
    throw err;
  }
}

/**
 * «👷 Это сотрудник» / «🤝 Это агент» / «Это клиент» в заявке: номер запоминается (бот дальше отвечает ему
 * как сотруднику, как агенту — сразу менеджеру — или как клиенту), открытые заявки этого номера получают
 * ту же отметку. «🏢 B2B» — метка только этой заявки. Менеджер, владелец, админ
 */
async function requestSender(staff, req, res) {
  if (!can(staff, 'requests.view') || !(canFixDeals(staff) || isOwnerOrAdmin(staff))) throw new HttpError(403, 'forbidden');
  const body = await readJson(req, 4 * 1024);
  const r = db.getRequest(Number(body.id));
  if (!r || r.channel === 'test') throw new HttpError(404, 'not_found');
  const kind = ['staff', 'agent', 'b2b', 'client'].includes(body.kind) ? body.kind : null;
  if (!kind) throw new HttpError(400, 'bad_kind');
  try {
    setRequestSender(r, kind, staff);
  } catch (err) {
    if (err.message === 'no_contact') throw new HttpError(409, 'no_contact');
    throw err;
  }
  // «🙋 Это клиент» у заявки из колонки «🏢 B2B» — обратно в клиентские (этап снова по данным)
  if (kind === 'client') db.raw.prepare("UPDATE request_stages SET stage = NULL WHERE request_id = ? AND stage = 'b2b'").run(r.id);
  db.raw.prepare('INSERT INTO request_notes (request_id, at, by_email, by_name, kind, text) VALUES (?, ?, ?, ?, ?, ?)')
    .run(r.id, new Date().toISOString(), staff.email || null, staff.name || staff.email || null, 'sender', kind);
  console.log(`Request #${r.id}: marked as ${kind} by ${staff.email}`);
  sendJson(res, 200, { ok: true });
}

/**
 * Присоединить заявку other к заявке id: дубль — в архив «объединена в #id», его данные и комментарии — в id.
 * Клиент, техника или даты разные, а подтверждения (confirm) нет — не объединяем: опечатка в номере (requestMerge.js)
 */
async function requestMerge(staff, req, res) {
  if (!can(staff, 'requests.view')) throw new HttpError(403, 'no_section_access');
  const body = await readJson(req);
  try {
    const both = await mergeCompare(Number(body.id), Number(body.other), { contacts: can(staff, 'clients.view') });
    if (both.diffs.length && body.confirm !== true) return sendJson(res, 409, { error: 'need_confirm', ...both });
    await mergeRequests(Number(body.id), Number(body.other), staff);
  } catch (err) {
    if (err instanceof MergeError) return sendJson(res, err.code === 'not_found' ? 404 : 409, { error: err.code });
    throw err;
  }
  sendJson(res, 200, { ok: true, notes: notesOf(Number(body.id)) });
}

/** «✂ Разъединить»: заявка id снова отдельная, её данные и записи — обратно к ней */
async function requestSplit(staff, req, res) {
  if (!can(staff, 'requests.view')) throw new HttpError(403, 'no_section_access');
  const { id } = await readJson(req, 4 * 1024);
  const mainId = db.getRequest(Number(id))?.merged_into || null;
  try {
    if (!mainId || !undoMergeOf(mainId, Number(id), staff)) await splitRequest(Number(id), staff);
  } catch (err) {
    if (err instanceof MergeError) return sendJson(res, err.code === 'not_found' ? 404 : 409, { error: err.code });
    throw err;
  }
  sendJson(res, 200, { ok: true, mainId });
}

/** Админ: заявку в архив (убрать из работы, в статистике остаётся) или обратно */
async function requestArchive(staff, req, res) {
  if (!can(staff, 'access.admin')) throw new HttpError(403, 'admin_only');
  const { id, archived } = await readJson(req);
  if (!db.archiveRequest(Number(id), archived !== false, staff.email)) throw new HttpError(404, 'not_found');
  console.log(`Request #${Number(id)} ${archived !== false ? 'archived' : 'restored from the archive'} by ${staff.email}`);
  sendJson(res, 200, { ok: true });
}

/** Админ: удалить заявку насовсем (тестовую) — копия остаётся в /data/deleted-requests.jsonl */
async function requestDelete(staff, req, res) {
  if (!can(staff, 'access.admin')) throw new HttpError(403, 'admin_only');
  const { id } = await readJson(req);
  const row = db.getRequest(Number(id));
  if (!row) throw new HttpError(404, 'not_found');
  fs.appendFileSync(path.join(config.dataDir, 'deleted-requests.jsonl'), `${JSON.stringify({ deletedAt: new Date().toISOString(), by: staff.email, request: row })}\n`);
  db.deleteRequests([row.id]);
  console.log(`Request #${row.id} deleted by ${staff.email}`);
  sendJson(res, 200, { ok: true });
}

/** Строки только для владельца и админа: скидки «Вне прайса» и скидки агентов на одобрение (не в группы, не в push) */
// Агент запросил выплату — владельцу и админу уведомление (задача у финансиста)
const bossProblems = (staff, lang) => (canApproveDiscount(staff) ? [...discountProblems(lang), ...prepayProblems(lang), ...payoutProblems(lang)] : []);

async function dashboard(req, res, url) {
  const staff = await requireStaff(req);
  needAny(staff, ['overview.view']);
  const lang = url.searchParams.get('lang') || 'en';
  const all = [...await problemsCached(lang), ...bossProblems(staff, lang)];
  // Под каждым предупреждением — что думает Аналитик (решение 13.12); кнопки — только владельцу и админу.
  // Одна причина — одна строка (решение 22.12)
  const problems = analystOn() ? mergeSameCause(analystNotes(all, lang)) : all;
  // Владельцу и админу — строка «🔎 Аналитик за сутки исправил сам N · ждут ответа M» с переходом к карточкам
  // и счёт дня «закрыл N, новых M, ждут людей K»
  const analyst = analystOn() && isOwnerOrAdmin(staff) ? { ...analystCounts(), score: dayScore() } : null;
  // 🎯 Неуверенность данных (решение 14.12): сумма вопросов Аналитика с деньгами — третьей кнопкой строки Аналитика
  if (analyst) analyst.uncertainty = await uncertaintyShort().catch(() => null);
  sendJson(res, 200, { problems, outlook: bookingOutlook(), requests: requestStats(), limits: LIMITS, analyst });
}

/**
 * GET /api/staff/alerts?lang= — ⚠ в шапке: ошибки и предупреждения отделов этого сотрудника (менеджер — продажи,
 * механик — сервис, владелец и админ — все) и число ошибок по вкладкам, где их исправляют.
 * overview — значок на вкладке «Обзор» (решение владельца): ошибки и предупреждения из «Обзора»
 */
async function alertsRoute(staff, req, res, url) {
  const depts = deptsOf(staff);
  const seesOverview = can(staff, 'overview.view');
  const lang = url.searchParams.get('lang') || 'en';
  const all = depts.length || seesOverview ? [...await problemsCached(lang), ...bossProblems(staff, lang)] : [];
  // «🔄 Ждём Автопрокат» (quiet) — только блоком в «Обзоре»: не в ⚠ и не в счётчиках вкладок
  const mine = all.filter((p) => !p.quiet && depts.includes(p.category));
  // Строка Аналитика и в окне ⚠ — то же, что под предупреждением в «Обзоре» (одна причина — одна строка)
  const problems = analystOn() && mine.length ? mergeSameCause(analystNotes(mine, lang)) : mine;
  const byTab = {};
  for (const p of problems) if (p.level === 'error' && p.target?.tab) byTab[p.target.tab] = (byTab[p.target.tab] || 0) + 1;
  sendJson(res, 200, {
    depts, problems, errors: problems.filter((p) => p.level === 'error').length, byTab,
    // Значок «Обзора» — столько строк, сколько в нём видно (одна причина — одна строка)
    ...(seesOverview ? { overview: overviewCounts(analystOn() && all.length ? mergeSameCause(analystNotes(all, lang)) : all) } : {})
  });
}

/* ------------------------------------------------- Проданные машины (админ) */

/** POST /api/staff/fleet/sold { plate, date?, price?, model?, wsModel? } | { text } | { plate, restore: true } */
async function fleetSold(staff, req, res) {
  if (!can(staff, 'fleet.edit')) throw new HttpError(403, 'read_only');
  const body = await readJson(req);
  let result = {};
  try {
    if (body.restore) unmarkSold(body.plate, staff.email);
    else if (typeof body.text === 'string') result = markSoldList(body.text, staff.email);
    else markSold(body, staff.email);
  } catch (err) {
    if (err instanceof SoldError) throw new HttpError(400, err.code);
    throw err;
  }
  // Сайт сразу показывает модель без проданной машины
  invalidateFleet();
  resetCatalog();
  sendJson(res, 200, { ...result, sold: soldList() });
}

/** Ошибки правки парка — 400 (404 — нет такой карточки) с понятным кодом */
function fleetCall(fn) {
  try {
    return fn();
  } catch (err) {
    if (err instanceof FleetError) throw new HttpError(err.code === 'not_found' ? 404 : 400, err.code);
    throw err;
  }
}

/** POST /api/staff/fleet/vehicle { id?, plate, type, brand, model, clientModel, … } — «Парк: меняет» */
async function fleetVehicle(staff, req, res) {
  if (!can(staff, 'fleet.edit')) throw new HttpError(403, 'read_only');
  const body = await readJson(req);
  const vehicle = fleetCall(() => saveVehicle(body, staff.email));
  invalidateFleet();
  resetCatalog();
  sendJson(res, 200, { vehicle });
}

/**
 * POST /api/staff/fleet/plate { id, plate } — 🔁 Сменить госномер (владелец и админ, plateAlias.js): табличку
 * поменяли, машина та же — вся история переходит на новый номер, старый номер помнится
 */
async function fleetPlate(staff, req, res) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'forbidden');
  const body = await readJson(req);
  let out;
  try {
    out = changePlate(body.id, body.plate, staff.email);
  } catch (err) {
    if (err instanceof PlateError) throw new HttpError(err.code === 'not_found' ? 404 : 400, err.code);
    throw err;
  }
  invalidateFleet();
  invalidateStatuses();
  invalidateDeals();
  resetCatalog();
  sendJson(res, 200, { ...out, vehicle: getVehicle(out.vehicleId) });
}

/* ------------------------------------- Сверка с отчётом бухгалтера */

const isDayStr = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

/** GET /api/staff/finance/recon?from=&to= — дни: отчёт бухгалтера и «Финансы», разница, машины */
async function finReconRoute(staff, req, res, url) {
  needAny(staff, ['finance.view']);
  const today = todayIso();
  let to = isDayStr(url.searchParams.get('to')) ? url.searchParams.get('to') : today;
  if (to > today) to = today;
  let from = isDayStr(url.searchParams.get('from')) ? url.searchParams.get('from') : null;
  const span = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  if (!from || from > to || span(from, to) > 62) from = new Date(Date.parse(`${to}T12:00:00Z`) - 13 * 86400000).toISOString().slice(0, 10);
  const manage = isOwnerOrAdmin(staff);
  // Что бухгалтер (роль «Финансист») внесла в портал сама — по дням
  const acc = {};
  for (const x of staffOps(staffEmailsWithRole('finance'), from, to, staff)) (acc[x.day] ||= []).push(x);
  // Месяцы периода: дней с отчётом, сколько отмечено «сверено», отметка месяца
  const months = {};
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = nextMonth(m)) {
    const last = `${m}-31` < today ? `${m}-31` : today;
    months[m] = { reports: reportDaysBetween(`${m}-01`, last).length, checked: checkedDaysOf(m).length, check: getCheck(m) };
  }
  sendJson(res, 200, {
    from, to, today, ...reconcile({ from, to }), parsing: finParsing(), canManage: manage, canCheck: canCheck(staff),
    checks: checksBetween(from, to), closes: closesBetween(from, to), months, acc, vault: latestVault(),
    group: observerStatus().financeGroupSubject || null,
    messages: manage ? finMessages(30) : []
  });
}

/** GET /api/staff/finance/journal?day= — журнал денег за день: рабочая группа и отчёт бухгалтера */
async function finJournalRoute(staff, req, res, url) {
  needAny(staff, ['finance.view']);
  const today = todayIso();
  const day = isDayStr(url.searchParams.get('day')) && url.searchParams.get('day') <= today ? url.searchParams.get('day') : today;
  const j = moneyJournal(day);
  // Записи портала, которые сделала бухгалтер (роль «Финансист»), — отдельным столбцом
  const accEmails = staffEmailsWithRole('finance');
  for (const x of j.feed) {
    if (x.src === 'group' && x.portal && accEmails.has(String(x.email || '').toLowerCase())) x.byAcc = true;
    delete x.email;
  }
  sendJson(res, 200, { ...j, accOps: staffOps(accEmails, day, day, staff), check: getCheck(day), canCheck: canCheck(staff) });
}

/** POST /api/staff/finance/check { key: '2026-12-04' | '2026-12', done, comment } — «сверено» за день или месяц */
async function finCheckRoute(staff, req, res) {
  if (!canCheck(staff)) throw new HttpError(403, 'check_not_allowed');
  const body = await readJson(req);
  try {
    sendJson(res, 200, { check: setCheck(body, staff) });
  } catch (err) {
    if (err instanceof CheckError) throw new HttpError(400, err.code);
    throw err;
  }
}

/** Ошибки «Закрытия дня» → 400 (с полем или днями) */
function closeCall(fn) {
  try {
    return fn();
  } catch (err) {
    if (!(err instanceof CloseError)) throw err;
    const status = err.code === 'check_not_allowed' || err.code === 'owner_only' ? 403 : 400;
    const e = new HttpError(status, err.code);
    if (err.field || err.days) e.detail = err.field || err.days.join(', ');
    throw e;
  }
}

/** GET /api/staff/finance/close?day= — «Закрытие дня»: три источника, залоги, переводы, принятое, история */
async function finCloseGet(staff, req, res, url) {
  needAny(staff, ['finance.view']);
  const today = todayIso();
  const day = isDayStr(url.searchParams.get('day')) && url.searchParams.get('day') <= today ? url.searchParams.get('day') : today;
  sendJson(res, 200, closeCall(() => dayClose(day, staff)));
}

/** POST /api/staff/finance/close { day, picks, values, owner, comment } — закрыть день или исправить закрытый */
async function finClosePost(staff, req, res) {
  needAny(staff, ['finance.view']);
  const body = await readJson(req);
  const edited = Boolean(isDayStr(body?.day) && getClose(body.day));
  const out = closeCall(() => closeDay(body, staff));
  // Итог дня — в группу бухгалтера (за неё): весь Daily Report или цифры закрытия
  out.wa = await postDayClosed(out.day, out, staff, edited);
  sendJson(res, 200, out);
}

/* ----------------------------------------------- Daily Report бухгалтера */

const dailyErr = (err) => (err instanceof DailyError ? new HttpError(err.code === 'check_not_allowed' ? 403 : 400, err.code) : err);
function dailyCall(fn) {
  try {
    return fn();
  } catch (err) {
    throw dailyErr(err);
  }
}

/** GET /api/staff/finance/daily?day=&pull= — отчёт дня (или заготовка) с операциями бухгалтера, итоги, подсказки из портала, статус Google */
async function finDailyGet(staff, req, res, url) {
  needAny(staff, ['finance.view']);
  const today = todayIso();
  const day = isDayStr(url.searchParams.get('day')) && url.searchParams.get('day') <= today ? url.searchParams.get('day') : today;
  // pull=1 — подтянуть операции бухгалтера в старый сохранённый отчёт (на экране, до «Сохранить»)
  sendJson(res, 200, dailyCall(() => dailyView(day, staff, Date.now(), { pull: url.searchParams.get('pull') === '1' })));
}

/** POST /api/staff/finance/daily { day, report } — сохранить отчёт дня (в «Закрытие дня» и в Google) */
async function finDailyPost(staff, req, res) {
  needAny(staff, ['finance.view']);
  const body = await readJson(req, 512 * 1024);
  sendJson(res, 200, dailyCall(() => saveDaily(body, staff)));
}

/** POST /api/staff/finance/daily/import { file: data:…xlsx } — её прошлые отчёты из Excel (лист на день) */
async function finDailyImport(staff, req, res) {
  needAny(staff, ['finance.view']);
  const body = await readJson(req, 21 * 1024 * 1024);
  sendJson(res, 200, dailyCall(() => importDaily(body, staff)));
}

/** POST /api/staff/finance/daily/send { day } — сохранённый отчёт дня в WhatsApp (пишет бот, видно, кто отправил) */
async function finDailySend(staff, req, res) {
  needAny(staff, ['finance.view']);
  const body = await readJson(req, 4 * 1024);
  sendJson(res, 200, await sendDaily(body, staff).catch((err) => { throw dailyErr(err); }));
}

const needAdminAccess = (staff) => { if (!can(staff, 'access.admin')) throw new HttpError(403, 'admin_only'); };

/** GET/POST /api/staff/settings/fin-sheet — Google-таблица бухгалтера: почта робота, ссылка */
async function finSheetGet(staff, req, res) {
  needAdminAccess(staff);
  sendJson(res, 200, finSheetSettings());
}
async function finSheetPost(staff, req, res) {
  needAdminAccess(staff);
  const body = await readJson(req);
  dailyCall(() => setFinSheet(body.link));
  sendJson(res, 200, finSheetSettings());
}
async function finSheetCheck(staff, req, res) {
  needAdminAccess(staff);
  sendJson(res, 200, { ...(await checkFinSheet()), ...finSheetSettings() });
}

/** POST /api/staff/finance/close/month { month, close, comment } — закрыть месяц (или открыть — владелец, админ) */
async function finCloseMonth(staff, req, res) {
  needAny(staff, ['finance.view']);
  const body = await readJson(req);
  sendJson(res, 200, { month: closeCall(() => setMonthClose(body, staff)) });
}

/** GET /api/staff/finance/now — кассы и прибыль сейчас (как в игре) */
async function finNowRoute(staff, req, res) {
  needAny(staff, ['finance.view']);
  const data = await moneyNow(Date.now(), { investors: isOwnerOrAdmin(staff) });
  // Владелец и админ видят итоги баланса вместо двух касс; бухгалтер — кассы, как было
  if (isOwnerOrAdmin(staff)) {
    try { data.short = await balanceShortCached(); } catch (err) { console.error('Balance short failed:', err?.message || err); }
  }
  sendJson(res, 200, data);
}

/** GET /api/staff/finance/recon/file?id= — фото или файл отчёта */
async function finReconFile(staff, req, res, url) {
  needAny(staff, ['finance.view']);
  const file = reportFile(url.searchParams.get('id'));
  if (!file) throw new HttpError(404, 'not_found');
  res.writeHead(200, { 'Content-Type': file.mime, 'Cache-Control': 'private, max-age=3600' });
  fs.createReadStream(file.path).pipe(res);
}

/** POST /api/staff/finance/recon/upload { file: data URL, name, note } — отчёт вручную */
async function finReconUpload(staff, req, res) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_only');
  const body = await readJson(req, 20 * 1024 * 1024);
  sendJson(res, 200, { id: uploadReport(body, staff) });
}

/** POST /api/staff/finance/recon/reparse { id } — разобрать заново */
async function finReconReparse(staff, req, res) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_only');
  const { id } = await readJson(req);
  finReparse(id);
  sendJson(res, 200, { ok: true });
}

/** POST /api/staff/finance/recon/ignore { id, ignored } — это не отчёт (или вернуть) */
async function finReconIgnore(staff, req, res) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_only');
  const { id, ignored } = await readJson(req);
  finIgnore(id, ignored !== false);
  sendJson(res, 200, { ok: true });
}

/* -------------------------------------------------- Внешние парковки */

const parkingCall = (fn) => {
  try { return fn(); } catch (err) {
    if (err instanceof ParkingError) throw new HttpError(err.code === 'not_found' ? 404 : 400, err.code);
    throw err;
  }
};

/** GET /api/staff/parkings — места (у знакомых) и сколько техники на каждом */
async function parkingsRoute(staff, req, res) {
  needAny(staff, ['fleet.view', 'calendar.view']);
  const count = new Map();
  for (const v of listVehicles()) if (v.parkingId && !isSold(v.plate)) count.set(v.parkingId, (count.get(v.parkingId) || 0) + 1);
  sendJson(res, 200, { parkings: listParkings().map((p) => ({ ...p, vehicles: count.get(p.id) || 0 })), canEdit: can(staff, 'fleet.edit') });
}

/** POST /api/staff/parkings/save { id?, name, person, phone, mapUrl, note, inUse, leadHours } */
async function parkingSave(staff, req, res) {
  if (!can(staff, 'fleet.edit')) throw new HttpError(403, 'read_only');
  const body = await readJson(req);
  const parking = parkingCall(() => saveParking(body, staff.email));
  invalidateFleet();
  sendJson(res, 200, { parking });
}

/** POST /api/staff/fleet/parking { vehicleId, parkingId } — где стоит техника: место (id) или у офиса (null) */
async function fleetParkingSet(staff, req, res) {
  if (!can(staff, 'fleet.edit')) throw new HttpError(403, 'read_only');
  const body = await readJson(req);
  const changed = fleetCall(() => setVehicleParking(body.vehicleId, body.parkingId, staff.email));
  if (changed) invalidateFleet();
  sendJson(res, 200, { ok: true, changed });
}

/** POST /api/staff/parkings/archive { id, archived } — убрать место из списка (или вернуть) */
async function parkingArchive(staff, req, res) {
  if (!can(staff, 'fleet.edit')) throw new HttpError(403, 'read_only');
  const { id, archived } = await readJson(req);
  parkingCall(() => archiveParking(id, archived !== false, staff.email));
  invalidateFleet();
  sendJson(res, 200, { ok: true });
}

/** POST /api/staff/fleet/vehicle/delete { id } — убрать ошибочную карточку */
async function fleetVehicleDelete(staff, req, res) {
  if (!can(staff, 'fleet.edit')) throw new HttpError(403, 'read_only');
  const { id } = await readJson(req);
  fleetCall(() => deleteVehicle(id, staff.email));
  invalidateFleet();
  resetCatalog();
  sendJson(res, 200, { ok: true });
}

/* ------------------------------------- Налог и ОСАГО, сервисная книжка */

function careCall(fn) {
  try {
    return fn();
  } catch (err) {
    if (err instanceof CareError || err instanceof FleetError) throw new HttpError(err.code === 'not_found' ? 404 : 400, err.code);
    throw err;
  }
}
// Записи ТО — «Парк: меняет» и работник сервиса (операция «Сервис»); «Продлено» — и менеджеры
const canServiceBook = (staff) => can(staff, 'fleet.edit') || can(staff, 'op_service.edit');
// Налог и страховка — отдел «Сервис»: «Продлено» отмечает и механик
const canRenewDocs = (staff) => can(staff, 'fleet.edit') || canFixDeals(staff) || canServiceFix(staff);

/** GET /api/staff/fleet/service?vehicleId= — сервисная книжка техники */
async function fleetServiceGet(staff, req, res, url) {
  needAny(staff, ['fleet.view']);
  sendJson(res, 200, { ...careCall(() => serviceBook(url.searchParams.get('vehicleId'))), canAdd: canServiceBook(staff), canDeleteAll: can(staff, 'fleet.edit'), me: staff.email });
}

/** POST /api/staff/fleet/service { vehicleId, day, km, works: [..], other, note } — запись ТО */
async function fleetServiceAdd(staff, req, res) {
  if (!canServiceBook(staff)) throw new HttpError(403, 'read_only');
  const body = await readJson(req);
  const record = careCall(() => addServiceRecord(body.vehicleId, body, staff));
  invalidateFleet();
  sendJson(res, 200, { record, book: serviceBook(body.vehicleId) });
}

/** POST /api/staff/fleet/service/delete { id } — убрать ошибочную запись */
async function fleetServiceDelete(staff, req, res) {
  if (!canServiceBook(staff)) throw new HttpError(403, 'read_only');
  const { id } = await readJson(req);
  careCall(() => deleteServiceRecord(id, staff, can(staff, 'fleet.edit')));
  invalidateFleet();
  sendJson(res, 200, { ok: true });
}

/** POST /api/staff/fleet/docs { vehicleId, doc: 'tax' | 'casco', until } — «Продлено» или новая дата */
async function fleetDocsRenew(staff, req, res) {
  if (!canRenewDocs(staff)) throw new HttpError(403, 'read_only');
  const body = await readJson(req);
  const vehicle = careCall(() => renewDoc(body, staff));
  invalidateFleet();
  sendJson(res, 200, { vehicle });
}

/** POST /api/staff/fleet/docs/import { file: dataURL, apply } — даты налога/ОСАГО и КАСКО из Excel */
async function fleetDocsImport(staff, req, res) {
  if (!can(staff, 'fleet.edit')) throw new HttpError(403, 'read_only');
  const body = await readJson(req, 11 * 1024 * 1024);
  const result = careCall(() => importDocs(body, staff));
  if (result.applied) invalidateFleet();
  sendJson(res, 200, result);
}

/** GET/POST /api/staff/settings/care — интервалы ТО по типу техники и «подготовка к выдаче» (админ и владелец) */
async function careSettingsGet(staff, req, res) {
  needAny(staff, ['fleet.view']);
  sendJson(res, 200, { intervals: careIntervals(), defaults: DEFAULT_INTERVALS, works: WORKS, prep: prepSettings(), prepTypes: PREP_TYPES, canEdit: isOwnerOrAdmin(staff) });
}
async function careSettingsPost(staff, req, res) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'admin_only');
  const body = await readJson(req);
  const intervals = body.intervals ? careCall(() => setCareIntervals(body.intervals)) : careIntervals();
  let prep = prepSettings();
  if (body.prep) {
    try {
      prep = setPrepSettings(body.prep);
    } catch (err) {
      if (err instanceof JobError) throw new HttpError(400, err.code);
      throw err;
    }
    console.log(`Service prep settings by ${staff.email}: ${JSON.stringify({ ...prep, text: undefined })}`);
    syncJobsSoon(Date.now(), true);
  }
  sendJson(res, 200, { intervals, prep });
}

/* ----------------------------------------------------- Вкладка «Финансы» */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** GET /api/staff/finance?from=2026-11-01&to=2026-11-30 — только просмотр */
async function finance(staff, req, res, url) {
  needAny(staff, ['finance.view']);
  const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  let from = url.searchParams.get('from');
  let to = url.searchParams.get('to');
  if (!ISO_DATE.test(from || '')) from = `${today.slice(0, 8)}01`;
  if (!ISO_DATE.test(to || '')) to = today;
  if (from > to) [from, to] = [to, from];
  // Не больше года за раз
  if (Date.parse(to) - Date.parse(from) > 366 * 86400000) from = new Date(Date.parse(to) - 366 * 86400000).toISOString().slice(0, 10);
  // Имена клиентов в сверке — только тем, кому открыты контакты клиентов
  // Зарплата по людям — только тем, кому открыт табель
  const report = await financeReport({ from, to }, Date.now(), {
    clientsVisible: can(staff, 'clients.view'), timesheetVisible: can(staff, 'timesheet.view'), investorsVisible: isOwnerOrAdmin(staff)
  });
  // Агенты вне офиса: наличные на руках, их комиссия и «вернуть в офис» — отдельно от кассы сотрудников
  const agents = agentsCash();
  const names = new Set(agents.map((a) => a.name));
  report.cash.holders = report.cash.holders.filter((h) => !names.has(h.name));
  report.cash.agents = agents;
  report.cash.canAcceptAgent = canAcceptAgentCash(staff);
  // «Одни и те же деньги / Это разные деньги»: владелец, админ, бухгалтер
  report.canTwins = isOwnerOrAdmin(staff) || roleOf(staff) === 'finance';
  sendJson(res, 200, report);
}

/**
 * POST /api/staff/finance/twins { portalId, groupId, action, part } — запись портала и отчёт группы:
 * 'same' — одни и те же деньги (считать один раз), 'apart' — разные деньги, 'clear' — отменить решение.
 * Владелец, админ и бухгалтер (роль «Финансист»).
 */
async function financeTwins(staff, req, res) {
  if (!isOwnerOrAdmin(staff) && roleOf(staff) !== 'finance') throw new HttpError(403, 'no_section_access');
  const body = await readJson(req);
  const portalId = Number(String(body.portalId || '').replace(/^pm/, ''));
  const groupId = String(body.groupId || '').slice(0, 200);
  if (!portalId || !groupId) throw new HttpError(400, 'bad_request');
  const move = db.raw.prepare('SELECT id FROM cash_moves WHERE id = ? AND deleted_at IS NULL').get(portalId);
  // Второй стороной бывает и возврат, который сотрудник оформил в портале («pm12»)
  const msg = /^pm\d+$/.test(groupId) ? db.raw.prepare('SELECT id FROM cash_moves WHERE id = ? AND deleted_at IS NULL').get(Number(groupId.slice(2)))
    : db.raw.prepare('SELECT id FROM wa_messages WHERE id = ?').get(groupId);
  if (!move || !msg) throw new HttpError(404, 'not_found');
  const PARTS = ['rent', 'deposit', 'revenue', 'in', 'prepaid', 'extras', 'total', 'net', 'received', 'other', 'booking_received', 'rent_delivery', 'extension', 'extra_received', 'returned'];
  const note = String(body.note || '').slice(0, 300) || null;
  if (body.action === 'same') linkTwin(portalId, groupId, PARTS.includes(body.part) ? body.part : 'in', 'human', staff.name, note);
  else if (body.action === 'apart') splitTwin(portalId, groupId, staff.name, note);
  else if (body.action === 'clear') clearTwin(portalId, groupId, true);
  else throw new HttpError(400, 'bad_action');
  sendJson(res, 200, { ok: true, decision: twinDecision(portalId, groupId) });
}

/**
 * POST /api/staff/finance/replaced { ref } — «↩ Отменить» у заменённой записи: она снова считается,
 * Аналитик её больше не трогает (moneyReplaced.js). Владелец, админ и бухгалтер.
 */
async function financeReplacedUndo(staff, req, res) {
  if (!isOwnerOrAdmin(staff) && roleOf(staff) !== 'finance') throw new HttpError(403, 'no_section_access');
  const { ref } = await readJson(req, 1024);
  const id = replacedAction(String(ref || ''));
  if (!id) throw new HttpError(404, 'not_found');
  await undoAction(id, staff);
  sendJson(res, 200, { ok: true });
}

/** POST /api/staff/finance/loans { text } — платежи по кредитам машин, только админ */
async function financeLoans(staff, req, res) {
  if (!can(staff, 'access.admin')) throw new HttpError(403, 'admin_only');
  const { text } = await readJson(req);
  sendJson(res, 200, { loans: saveLoans(String(text || '').slice(0, 20000), staff.email), loanList: loanDetails() });
}

/** GET /api/staff/finance/values — рыночная и своя оценка техники (владелец и админ) */
async function financeValues(staff, req, res) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_or_admin_only');
  sendJson(res, 200, { ...fleetValue(), summary: valuesSummary(), usd: currentRates().rates.USD || null });
}

/** POST /api/staff/finance/values/own { plate, thb, note } — своя оценка машины (0 — снова рыночная) */
async function financeValueOwn(staff, req, res) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_or_admin_only');
  const body = await readJson(req);
  sendJson(res, 200, { value: setOwnValue(body, staff) });
}

/** POST /api/staff/finance/values/run — «Оценить сейчас»: до 10 моделей в фоне */
async function financeValuesRun(staff, req, res) {
  if (!isOwnerOrAdmin(staff)) throw new HttpError(403, 'owner_or_admin_only');
  estimateNow(Date.now(), { limit: 10, retryToday: true }).catch((err) => console.error('Vehicle values run failed:', err?.message || err));
  sendJson(res, 200, { started: true, left: valuesSummary().left });
}

/** POST /api/staff/finance/cashbook — загрузить «Кассу» из WS (.xlsx), только админ */
async function financeCashbook(staff, req, res) {
  if (!can(staff, 'access.admin')) throw new HttpError(403, 'admin_only');
  const buffer = await readBody(req, 20 * 1024 * 1024);
  try {
    sendJson(res, 200, importCashbook(buffer, staff.email));
  } catch (err) {
    if (err.code === 'not_cashbook') throw new HttpError(400, 'not_cashbook');
    throw err;
  }
}

/* ------------------------------------------------------------ Вкладка «CRM» */

/** Ошибки CRM — 400 (или 404 для неизвестного клиента) с понятным кодом */
async function crmCall(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CrmError) throw new HttpError(err.code === 'not_found' ? 404 : 400, err.code);
    throw err;
  }
}

/** GET /api/staff/crm?filter=&q= — список клиентов */
async function crmListRoute(staff, req, res, url) {
  needAny(staff, ['crm.view']);
  sendJson(res, 200, await crmList({ filter: url.searchParams.get('filter') || 'all', q: (url.searchParams.get('q') || '').slice(0, 100) }));
}

/** GET /api/staff/crm/client?id= — карточка клиента */
async function crmClientRoute(staff, req, res, url) {
  needAny(staff, ['crm.view']);
  const card = await crmCall(() => crmClient(url.searchParams.get('id')));
  // Договоры клиента из «Документов» (по телефону или имени)
  if (can(staff, 'docs.view') || can(staff, 'docs.edit')) card.contracts = contractsOfClient(card.client?.phones || [], card.client?.name);
  // Брони и аренды клиента — карточками (номер, техника, даты, ошибки)
  try {
    card.deals = dealsOfClient((card.client?.phones || []).map((p) => p.phone), card.client?.name, { contacts: can(staff, 'clients.view') });
  } catch (err) {
    console.error('Client deals:', err.message);
    card.deals = [];
  }
  sendJson(res, 200, card);
}

/** Изменения в CRM — только с правом «CRM: меняет» */
function crmEdit(handler) {
  return async (staff, req, res) => {
    if (!can(staff, 'crm.edit')) throw new HttpError(403, 'read_only');
    const body = await readJson(req);
    const id = await crmCall(() => handler(body, staff.email, staff));
    sendJson(res, 200, await crmCall(() => crmClient(id)));
  };
}

/** POST /api/staff/crm/import — список клиентов из WS (.xlsx) */
async function crmImport(staff, req, res) {
  if (!can(staff, 'crm.edit')) throw new HttpError(403, 'read_only');
  const buffer = await readBody(req, 20 * 1024 * 1024);
  sendJson(res, 200, await crmCall(() => importClients(buffer, staff.email)));
}

/* ------------------------------------------------------- Вкладка «Маркетинг» */

/** GET /api/staff/marketing?period=today|week|month */
async function marketingRoute(staff, req, res, url) {
  needAny(staff, ['marketing.view']);
  const report = await marketingReport(url.searchParams.get('period') || 'month');
  // Агенты: телефон, к выплате, ожидается, долг (и госномера с заявками — для поиска)
  const agentMoney = await agentMoneySummary(report.sources).catch((err) => { console.error('Marketing agent money failed:', err.message); return {}; });
  // «Два сайта»: сколько аренд даёт каждый и когда можно отпустить kokoncar.com
  const sites = await siteShift().catch((err) => { console.error('Site shift failed:', err.message); return null; });
  sendJson(res, 200, { ...report, agentMoney, sites, canEdit: can(staff, 'marketing.edit') });
}

/** Изменения в «Маркетинге» — только с уровнем «меняет» */
function marketingEdit(handler) {
  return async (staff, req, res) => {
    if (!can(staff, 'marketing.edit')) throw new HttpError(403, 'read_only');
    const body = await readJson(req);
    try {
      const result = handler(body);
      console.log(`Marketing change by ${staff.email}: ${req.url}`);
      sendJson(res, 200, { ok: true, result: result ?? null });
    } catch (err) {
      if (err instanceof MarketingError) throw new HttpError(err.code === 'not_found' ? 404 : 400, err.code);
      throw err;
    }
  };
}

/* ------------------------------------------------- Вкладка «Доступы» (админ) */

function needAccessAdmin(staff) {
  if (!can(staff, 'access.admin')) throw new HttpError(403, 'admin_only');
}

/** Ошибки проверки ролей и сотрудников — 400 с понятным кодом */
async function accessCall(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AccessError) throw new HttpError(400, err.code);
    throw err;
  }
}

async function accessGet(staff, req, res) {
  needAccessAdmin(staff);
  // Источники из «Маркетинга» — чтобы привязать агента к его кабинету
  const sources = allSources().map((x) => ({ id: x.id, name: x.name, kind: x.kind, active: x.active }));
  const out = accessOverview(await adminList(), sources);
  // У кого включены уведомления на телефоне/компьютере — видно админу (не пришло — проверить у сотрудника)
  const devices = pushDevices();
  // Вход не сохранялся на устройстве (браузер не принял cookie) — когда и в каком браузере
  const troubles = loginTroubles();
  const withPush = (x) => ({ ...x, push: x.email ? devices.get(String(x.email).toLowerCase()) || null : null,
    loginTrouble: x.email ? troubles.get(String(x.email).toLowerCase()) || null : null });
  // Плашку «Включить уведомления» видят те, кто работает с заявками, админ и владелец
  out.staff = out.staff.map((x) => ({ ...withPush(x), logins: x.logins.map((l) => ({ ...l, loginTrouble: troubles.get(l.email) || null })), pushFor: ['admin', 'owner'].includes(x.roleId) || can({ role: x.roleId }, 'requests.view') }));
  out.admins = out.admins.map((x) => ({ ...withPush(x), pushFor: true }));
  sendJson(res, 200, out);
}

async function accessRole(staff, req, res) {
  needAccessAdmin(staff);
  const body = await readJson(req);
  sendJson(res, 200, { role: await accessCall(() => saveRole(body, staff.email)) });
}

async function accessRoleDelete(staff, req, res) {
  needAccessAdmin(staff);
  const { id } = await readJson(req);
  await accessCall(() => deleteRole(id, staff.email));
  sendJson(res, 200, { ok: true });
}

async function accessStaff(staff, req, res) {
  needAccessAdmin(staff);
  const body = await readJson(req);
  const admin = await isAdminEmail(body.email);
  sendJson(res, 200, { staff: await accessCall(() => saveStaff(body, staff.email, { isAdminEmail: () => admin })) });
}

/** «Ещё один вход»: второй человек с тем же кабинетом — своя почта, имя и WhatsApp */
async function accessLogin(staff, req, res) {
  needAccessAdmin(staff);
  const body = await readJson(req);
  const admin = await isAdminEmail(body.email);
  sendJson(res, 200, { login: await accessCall(() => saveLogin(body, staff.email, { isAdminEmail: () => admin })) });
}

async function accessLoginDelete(staff, req, res) {
  needAccessAdmin(staff);
  const { id } = await readJson(req);
  await accessCall(() => deleteLogin(id, staff.email));
  sendJson(res, 200, { ok: true });
}

async function accessImport(staff, req, res) {
  needAccessAdmin(staff);
  const { text } = await readJson(req);
  // Почты админов из таблицы нельзя занять сотрудником
  const admins = new Set((await adminList()).map((a) => a.email));
  sendJson(res, 200, importStaffList(text, staff.email, { isAdminEmail: (email) => admins.has(String(email || '').toLowerCase()) }));
}

async function accessStaffDelete(staff, req, res) {
  needAccessAdmin(staff);
  const { id } = await readJson(req);
  await accessCall(() => deleteStaff(id, staff.email));
  sendJson(res, 200, { ok: true });
}

/* --------------------------------------------- Файл по ссылке на 10 минут */

const FILE_VIEW = Symbol('file link');

/** POST /api/staff/file-link { path: '/docs/pdf?id=5' } — ссылка на файл для нового окна (на телефоне это браузер без входа) */
async function fileLinkCreate(staff, req, res) {
  const body = await readJson(req, 4 * 1024);
  const link = makeFileLink(staff.email, body.path);
  if (!link) throw new HttpError(400, 'bad_path');
  sendJson(res, 200, link);
}

/** GET /api/staff/file?t= — файл по ссылке: тот же обработчик и те же права, что у сотрудника, который её взял */
async function fileLinkOpen(req, res, url) {
  const link = fileLinkOf(url.searchParams.get('t'));
  const staff = link ? await findStaff(link.email) : null;
  const handler = link && ROUTES[`GET /api/staff${link.path}`];
  if (!staff || !handler) {
    res.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(expiredPage());
    return;
  }
  req[FILE_VIEW] = staff;
  await handler(req, res, new URL(`http://portal/api/staff${link.path}?${link.query}`));
}

/** Обработчик, которому нужен вошедший сотрудник: handler(staff, req, res, url) */
const signedIn = (handler) => async (req, res, url) => handler(await requireStaff(req), req, res, url);

const ROUTES = {
  'POST /api/staff/login': login,
  'POST /api/staff/verify': verify,
  'POST /api/staff/login-trouble': loginTroubleRoute,
  'POST /api/staff/logout': logout,
  'GET /api/staff/me': me,
  // Файл в новом окне (PDF, чек, фото): ссылка на 10 минут — fileLinks.js
  'POST /api/staff/file-link': signedIn(fileLinkCreate),
  'GET /api/staff/file': fileLinkOpen,
  'GET /api/staff/fleet': fleet,
  // «Игра» — режим наблюдателя (владелец и админ)
  'GET /api/staff/game/state': signedIn(gameState),
  'GET /api/staff/game/log': signedIn(gameLog),
  'GET /api/staff/game/desk': signedIn(gameDesk),
  // «🏠 Мой день» / «🏠 Мой маршрут» — свой рабочий экран менеджера, механика и курьера
  'GET /api/staff/home': signedIn(homeDesk),
  'GET /api/staff/game/robot': signedIn(gameRobotRoute),
  'POST /api/staff/game/layout': signedIn(gameLayoutSave),
  'POST /api/staff/game/layout/role': signedIn(gameLayoutRole),
  'POST /api/staff/game/break': signedIn(gameBreak),
  'POST /api/staff/pulse': signedIn(pulseRoute),
  'GET /api/staff/office-net': signedIn(officeNetRoute),
  'GET /api/staff/settings/ws': signedIn(wsSettingsRoute),
  'POST /api/staff/settings/ws': signedIn(wsSettingsRoute),
  'POST /api/staff/office-net': signedIn(officeNetRoute),
  'GET /api/staff/requests': requests,
  'POST /api/staff/requests/archive': signedIn(requestArchive),
  'GET /api/staff/requests/site-code': signedIn(requestSiteCode),
  'POST /api/staff/requests/from-code': signedIn(requestFromSiteCode),
  'POST /api/staff/requests/take': signedIn((staff, req, res) => requestWork(staff, req, res, 'take')),
  'POST /api/staff/requests/decline': signedIn((staff, req, res) => requestWork(staff, req, res, 'decline')),
  'POST /api/staff/requests/release': signedIn((staff, req, res) => requestWork(staff, req, res, 'release')),
  'POST /api/staff/requests/comment': signedIn((staff, req, res) => requestWork(staff, req, res, 'comment')),
  'POST /api/staff/requests/direct': signedIn((staff, req, res) => requestWork(staff, req, res, 'direct')),
  'POST /api/staff/requests/handover': signedIn((staff, req, res) => requestWork(staff, req, res, 'handover')),
  // Сделка: этап (доска, отказ), варианты техники для брони, подтверждение брони клиенту
  'POST /api/staff/requests/stage': signedIn(requestStage),
  'GET /api/staff/requests/deal': signedIn(requestDealOptions),
  'GET /api/staff/requests/links': signedIn(requestLinksRoute),
  'POST /api/staff/requests/link': signedIn(requestLinkSave),
  'GET /api/staff/requests/merge': signedIn(requestMergeOptions),
  'POST /api/staff/requests/merge': signedIn(requestMerge),
  'POST /api/staff/requests/split': signedIn(requestSplit),
  'POST /api/staff/requests/sender': signedIn(requestSender),
  'GET /api/staff/requests/confirm': signedIn(requestConfirmPreview),
  'POST /api/staff/requests/confirm': signedIn(requestConfirm),
  // Внутренние заявки (от коллег и руководства): видны свои, владельцу и админу — все
  'GET /api/staff/tasks': signedIn(tasksRoute),
  'POST /api/staff/tasks/save': signedIn(tasksSave),
  'POST /api/staff/tasks/stage': signedIn(tasksStage),
  'POST /api/staff/tasks/comment': signedIn(tasksComment),
  'POST /api/staff/tasks/archive': signedIn(tasksArchive),
  'POST /api/staff/tasks/delete': signedIn(tasksDelete),
  'GET /api/staff/settings/tasks': signedIn(tasksNotifyRoute),
  'GET /api/staff/settings/reports': signedIn(reportsSettingsRoute),
  // «🔧 Сервис» — заявки механику (ТО, ремонт, подготовка к выдаче, от сотрудников)
  'GET /api/staff/service': signedIn(jobsRoute),
  'POST /api/staff/service/save': signedIn(jobsSave),
  'POST /api/staff/service/stage': signedIn(jobsStage),
  'POST /api/staff/service/assign': signedIn(jobsAssign),
  'POST /api/staff/service/comment': signedIn(jobsComment),
  'POST /api/staff/service/parts': signedIn(partsSave),
  // Инспектор ⑤: список механику (налог и страховка, пробег, повреждения при возврате)
  'GET /api/staff/service/inspector': signedIn(inspectorRoute),
  'POST /api/staff/service/inspector/hide': signedIn(inspectorHide),
  'POST /api/staff/service/inspector/mileage': signedIn(inspectorMileage),
  // «Помощник» — помощник сотрудников (в рамках роли)
  'GET /api/staff/assistant': signedIn(assistantRoute),
  'POST /api/staff/assistant/ask': signedIn(assistantAsk),
  'POST /api/staff/assistant/clear': signedIn(assistantClear),
  'GET /api/staff/assistant/file': signedIn(assistantFile),
  'POST /api/staff/assistant/fix': signedIn(assistantFixRoute),
  'POST /api/staff/prefs': signedIn(prefsSelf),
  'POST /api/staff/voice': signedIn(staffVoice),
  'GET /api/staff/prefs/staff': signedIn(prefsStaff),
  'POST /api/staff/prefs/staff': signedIn(prefsStaff),
  'POST /api/staff/settings/tasks': signedIn(tasksNotifyRoute),
  'POST /api/staff/settings/reports': signedIn(reportsSettingsRoute),
  'POST /api/staff/settings/reports/send': signedIn(reportsSendRoute),
  // Резервная копия базы (владелец и админ): скачать, отправить на почту сейчас
  'GET /api/staff/backup': signedIn(backupRoute),
  'GET /api/staff/backup/download': signedIn(backupDownload),
  'POST /api/staff/backup/send': signedIn(backupSendNow),
  'GET /api/staff/backup/all': signedIn(backupAll),
  'GET /api/staff/backup/night': signedIn(backupNight),
  'POST /api/staff/backup/night': signedIn(backupNightSave),
  // «Боты»: сводка, диалоги, чат с клиентом из портала, стиль общения
  'GET /api/staff/bots': signedIn(botsOverview),
  'GET /api/staff/bots/chats': signedIn(botsChats),
  'GET /api/staff/bots/chat': signedIn(botsChat),
  'POST /api/staff/bots/chat/send': signedIn(botsChatSend),
  'POST /api/staff/bots/chat/delete': signedIn(botsChatDelete),
  'GET /api/staff/bots/photo': signedIn(botsPhoto),
  'GET /api/staff/bots/file': signedIn(botsFile),
  'GET /api/staff/bots/chat/catalog': signedIn(botsChatCatalog),
  'POST /api/staff/bots/chat/take': signedIn((staff, req, res) => botsChatHold(staff, req, res, true)),
  'POST /api/staff/bots/chat/release': signedIn((staff, req, res) => botsChatHold(staff, req, res, false)),
  'GET /api/staff/bots/guard': signedIn(botsGuard),
  'POST /api/staff/bots/guard': signedIn(botsGuard),
  'POST /api/staff/bots/guard/decide': signedIn(botsGuardDecide),
  'GET /api/staff/dialogs': signedIn(dialogsRoute),
  'GET /api/staff/dialogs/chat': signedIn(dialogChatRoute),
  'POST /api/staff/dialogs/analyze': signedIn(dialogsAnalyzeRoute),
  // «👥 Персонал» — все сотрудники (люди, ИИ, скрипт), статусы, модели ИИ (владелец и админ)
  'GET /api/staff/team': signedIn(teamRoute),
  'POST /api/staff/team/status': signedIn(teamStatusRoute),
  'POST /api/staff/team/ai': signedIn(teamAiRoute),
  'POST /api/staff/team/rules': signedIn(teamRulesRoute),
  'GET /api/staff/team/job': signedIn(teamJobRoute),
  'GET /api/staff/team/job/version': signedIn(teamJobVersionRoute),
  'POST /api/staff/team/job': signedIn(teamJobSaveRoute),
  'POST /api/staff/team/job/proposal': signedIn(teamJobProposalRoute),
  'GET /api/staff/team/goals': signedIn(teamGoalsRoute),
  'POST /api/staff/team/goals': signedIn(teamGoalsSaveRoute),
  // «🚚 Логистика» — отчёт Диспетчера ⑥ по курьерам (владелец и админ)
  'GET /api/staff/logistics': signedIn(logisticsRoute),
  // «🏭 Завод» — весь бизнес одной схемой (владелец и админ)
  'GET /api/staff/factory': signedIn(factoryRoute),
  // «📺 ТВ» — табло из офиса с нажимаемыми карточками (владелец, админ, менеджер)
  'GET /api/staff/board': signedIn(staffBoardRoute),
  'POST /api/staff/board/ready': signedIn(boardReadyRoute),
  // 🧭 Автопилот: кнопки модулей, общая остановка, реквизиты, кому тревоги (только владелец и админ)
  'GET /api/staff/pult': signedIn(pultRoute),
  'GET /api/staff/pult/contracts': signedIn(pultContractsRoute),
  'POST /api/staff/pult/say': signedIn(pultSayRoute),
  'POST /api/staff/pult/done': signedIn(pultDoneRoute),
  'POST /api/staff/pult/act': signedIn(pultActRoute),
  'GET /api/staff/pult/card': signedIn(pultCardRoute),
  'POST /api/staff/pult/card': signedIn(pultCardDoRoute),
  'POST /api/staff/pult/words': signedIn(screenWordsRoute),
  'POST /api/staff/pult/desk': signedIn(deskRoute),
  'GET /api/staff/autopilot': signedIn(autopilotRoute),
  'POST /api/staff/autopilot': signedIn(autopilotRoute),
  'GET /api/staff/workphone': signedIn(workPhoneRoute),
  'POST /api/staff/workphone': signedIn(workPhoneRoute),
  // 🔎 Аналитик ⑦ — владелец и админ (проверка в analyst.js)
  'GET /api/staff/analyst': signedIn(analystRoute),
  'GET /api/staff/analyst/evidence': signedIn(analystEvidenceRoute),
  // «📥 Перенос из Автопроката»: брони только в Автопрокате → скриншот → бронь портала (wsImport.js)
  'GET /api/staff/wsimport': signedIn(wsImportList),
  'POST /api/staff/wsimport/shot': signedIn(wsImportShot),
  'GET /api/staff/wsimport/shot': signedIn(wsImportShotGet),
  'POST /api/staff/wsimport/act': signedIn(wsImportAct),
  'POST /api/staff/wsimport/asked': signedIn(wsImportAsked),
  // «📋 Инвентаризация» парка по фото — любой свой сотрудник (inventory.js)
  'GET /api/staff/inventory': signedIn(inventoryGet),
  'POST /api/staff/inventory/photo': signedIn(inventoryPhotoAdd),
  'POST /api/staff/inventory/thumb': signedIn(inventoryThumbAdd),
  'POST /api/staff/inventory/trouble': signedIn(inventoryTrouble),
  'GET /api/staff/inventory/photo': signedIn(inventoryPhotoGet),
  'POST /api/staff/inventory/act': signedIn(inventoryAct),
  'GET /api/staff/uncertainty': signedIn(uncertaintyRoute),
  'GET /api/staff/learning': signedIn(learningRoute),
  'POST /api/staff/learning/rule': signedIn(learningRuleRoute),
  'GET /api/staff/analyst/action': signedIn(analystActionRoute),
  'POST /api/staff/analyst/apply': signedIn(analystApplyRoute),
  'POST /api/staff/analyst/undo': signedIn(analystUndoRoute),
  'POST /api/staff/analyst/decide': signedIn(analystDecideRoute),
  'POST /api/staff/analyst/question': signedIn(analystQuestionRoute),
  // Бронь из группы без госномера: выбрать машину из «Обзора» (кто может бронировать)
  'POST /api/staff/bookings/noplate': signedIn(noPlateRoute),
  // Вывод Аналитика по вопросу (ИИ, при сбое — по правилам) и «Проверь ещё»
  'POST /api/staff/analyst/explain': signedIn(analystExplainRoute),
  'POST /api/staff/analyst/check': signedIn(analystCheckRoute),
  'POST /api/staff/analyst/settings': signedIn(analystSettingsRoute),
  'POST /api/staff/analyst/run': signedIn(analystRunRoute),
  'GET /api/staff/team/journal': signedIn(teamJournalRoute),
  'GET /api/staff/team/metrics': signedIn(teamMetricsRoute),
  // «💰 Мотивация»: расчёт, черновик схемы, утверждение (владелец и админ)
  'GET /api/staff/team/motivation': signedIn(motivationRoute),
  'POST /api/staff/team/motivation/draft': signedIn(motivationDraftRoute),
  'POST /api/staff/team/motivation/approve': signedIn(motivationApproveRoute),
  // «🏛 Совет ИИ-агентов» (владелец и админ)
  'GET /api/staff/team/council': signedIn(councilRoute),
  'GET /api/staff/team/council/chat': signedIn(councilChatRoute),
  'POST /api/staff/team/council/ask': signedIn(councilAskRoute),
  'POST /api/staff/team/council/ask-all': signedIn(councilAskAllRoute),
  'POST /api/staff/team/council/clear': signedIn(councilClearRoute),
  'POST /api/staff/team/council/task': signedIn(councilTaskRoute),
  'POST /api/staff/team/metrics/unit': signedIn(teamMetricsUnitRoute),
  'GET /api/staff/bots/settings': signedIn(botsSettings),
  'GET /api/staff/bots/consultant': signedIn(botsConsultant),
  // Журнал разговоров сотрудников с «Помощником» (владелец и админ)
  'GET /api/staff/bots/assistant': signedIn(assistantLog),
  'POST /api/staff/bots/settings': signedIn(botsSettings),
  'POST /api/staff/bots/reminders/run': signedIn(botsRemindersRun),
  'GET /api/staff/price': signedIn(priceRoute),
  'GET /api/staff/server/status': signedIn(serverStatusRoute),
  'POST /api/staff/price/save': signedIn(priceSave),
  'POST /api/staff/price/revert': signedIn(priceRevert),
  'POST /api/staff/price/import': signedIn(priceImport),
  'GET /api/staff/guest/prices': signedIn(guestPrices),
  'GET /api/staff/price/quote': signedIn(priceQuote),
  // «Что свободно на даты»: «Кабинет» агента, «Прайс» (freeBoard.js)
  'GET /api/staff/free': signedIn(freeBoard),
  'POST /api/staff/requests/delete': signedIn(requestDelete),
  'GET /api/staff/dashboard': dashboard,
  'GET /api/staff/alerts': signedIn(alertsRoute),
  'GET /api/staff/models': signedIn(listModels),
  'POST /api/staff/models/description': signedIn(saveDescription),
  'POST /api/staff/models/photo': signedIn(uploadPhoto),
  'POST /api/staff/models/thumb': signedIn(uploadThumb),
  'POST /api/staff/models/gallery': signedIn(saveGallery),
  'GET /api/staff/server': signedIn(serverReport),
  'GET /api/staff/metrics': signedIn(metricsRoute),
  'GET /api/staff/scheme': signedIn(schemeRoute),
  'POST /api/staff/server/settings': signedIn(saveServerSettings),
  'GET /api/staff/journal': signedIn(getJournal),
  'POST /api/staff/journal/fix': signedIn(fixEvent),
  'GET /api/staff/journal/timesheet': signedIn(getTimesheet),
  'GET /api/staff/journal/reconcile': signedIn(getReconcile),
  'GET /api/staff/journal/media': signedIn(getMedia),
  'POST /api/staff/journal/import': signedIn(importHistory),
  'GET /api/staff/wa': signedIn(waStatus),
  'POST /api/staff/wa/config': signedIn(waConfig),
  'POST /api/staff/wa/pair': signedIn(waPair),
  'POST /api/staff/wa/logout': signedIn(waLogout),
  // WhatsApp-бот для клиентов (номер компании) — «Маркетинг» → «Офис»
  'GET /api/staff/wabot': signedIn(wabotPortalStatus),
  'POST /api/staff/wabot/settings': signedIn(wabotPortalSettings),
  'POST /api/staff/wabot/config': signedIn(wabotPortalConfig),
  'POST /api/staff/wabot/pair': signedIn(wabotPortalPair),
  'POST /api/staff/wabot/logout': signedIn(wabotPortalLogout),
  'POST /api/staff/wabot/relink': signedIn(wabotPortalRelink),
  'GET /api/staff/access': signedIn(accessGet),
  'POST /api/staff/access/role': signedIn(accessRole),
  'POST /api/staff/access/role/delete': signedIn(accessRoleDelete),
  'POST /api/staff/access/staff': signedIn(accessStaff),
  'POST /api/staff/access/staff/delete': signedIn(accessStaffDelete),
  'POST /api/staff/access/login': signedIn(accessLogin),
  'POST /api/staff/access/login/delete': signedIn(accessLoginDelete),
  'POST /api/staff/access/import': signedIn(accessImport),
  'GET /api/staff/finance': signedIn(finance),
  'POST /api/staff/finance/cashbook': signedIn(financeCashbook),
  // «ИИ-касса»: сообщения группы про деньги, разобранные ИИ (тест)
  'GET /api/staff/finance/ai-log': signedIn(financeAiLog),
  'GET /api/staff/finance/recon': signedIn(finReconRoute),
  'GET /api/staff/finance/journal': signedIn(finJournalRoute),
  'GET /api/staff/finance/now': signedIn(finNowRoute),
  'POST /api/staff/finance/check': signedIn(finCheckRoute),
  'GET /api/staff/finance/close': signedIn(finCloseGet),
  'POST /api/staff/finance/close': signedIn(finClosePost),
  'POST /api/staff/finance/close/month': signedIn(finCloseMonth),
  'GET /api/staff/finance/daily': signedIn(finDailyGet),
  'POST /api/staff/finance/daily': signedIn(finDailyPost),
  'POST /api/staff/finance/daily/import': signedIn(finDailyImport),
  'POST /api/staff/finance/daily/send': signedIn(finDailySend),
  'GET /api/staff/settings/fin-sheet': signedIn(finSheetGet),
  'POST /api/staff/settings/fin-sheet': signedIn(finSheetPost),
  'POST /api/staff/settings/fin-sheet/check': signedIn(finSheetCheck),
  'GET /api/staff/finance/recon/file': signedIn(finReconFile),
  'POST /api/staff/finance/recon/upload': signedIn(finReconUpload),
  'POST /api/staff/finance/recon/reparse': signedIn(finReconReparse),
  'POST /api/staff/finance/recon/ignore': signedIn(finReconIgnore),
  'POST /api/staff/finance/ai-log/ignore': signedIn(financeAiIgnore),
  'POST /api/staff/finance/ai-log/retry': signedIn(financeAiRetry),
  'POST /api/staff/fleet/sold': signedIn(fleetSold),
  'POST /api/staff/fleet/vehicle': signedIn(fleetVehicle),
  'POST /api/staff/fleet/plate': signedIn(fleetPlate),
  'POST /api/staff/fleet/status': signedIn(fleetStatusRoute),
  'POST /api/staff/fleet/plan/edit': signedIn(fleetPlanEdit),
  'GET /api/staff/fleet/payments': signedIn(fleetPayments),
  'GET /api/staff/fleet/calendar': signedIn(fleetCalendar),
  'GET /api/staff/deals': signedIn(dealsRoute),
  'POST /api/staff/deal/delete': signedIn(dealDeleteRoute),
  'POST /api/staff/deal/cancel': signedIn(dealCancelRoute),
  'GET /api/staff/deal': signedIn(dealRoute),
  'GET /api/staff/deals/find': signedIn(dealsFindRoute),
  'POST /api/staff/deal/swap': signedIn(dealSwapRoute),
  // Ответ на «Какой агент?» — строка в «Обзоре» и ⚠ уходит сразу
  'POST /api/staff/deal/agent': signedIn(async (staff, req, res) => { await dealAgentRoute(staff, req, res); resetProblemsCache(); }),
  'GET /api/staff/finance/rent-recon': signedIn(rentReconRoute),
  'POST /api/staff/rent-free': signedIn(rentFreeRoute),
  'POST /api/staff/rent-free/approve': signedIn(rentFreeApproveRoute),
  'POST /api/staff/rent-free/remove': signedIn(rentFreeRemoveRoute),
  'POST /api/staff/rent-link': signedIn(rentLinkRoute),
  'POST /api/staff/fleet/check': signedIn(fleetCheckRoute),
  'POST /api/staff/fleet/booking-check': signedIn(fleetBookingCheckRoute),
  'POST /api/staff/fleet/parking': signedIn(fleetParkingSet),
  'POST /api/staff/fleet/past-rent': signedIn(async (staff, req, res) => { await pastRentRoute(staff, req, res); resetProblemsCache(); }),
  'POST /api/staff/fleet/vehicle/delete': signedIn(fleetVehicleDelete),
  'GET /api/staff/fleet/service': signedIn(fleetServiceGet),
  'POST /api/staff/fleet/service': signedIn(fleetServiceAdd),
  'POST /api/staff/fleet/service/delete': signedIn(fleetServiceDelete),
  'POST /api/staff/fleet/docs': signedIn(fleetDocsRenew),
  'POST /api/staff/fleet/docs/import': signedIn(fleetDocsImport),
  'GET /api/staff/settings/care': signedIn(careSettingsGet),
  'POST /api/staff/settings/care': signedIn(careSettingsPost),
  'GET /api/staff/parkings': signedIn(parkingsRoute),
  'POST /api/staff/parkings/save': signedIn(parkingSave),
  'POST /api/staff/parkings/archive': signedIn(parkingArchive),
  'POST /api/staff/finance/loans': signedIn(financeLoans),
  'POST /api/staff/finance/twins': signedIn(financeTwins),
  'POST /api/staff/finance/replaced': signedIn(financeReplacedUndo),
  'GET /api/staff/finance/balance': signedIn(balancePortal),
  'GET /api/staff/finance/accounts': signedIn(accountsGet),
  'POST /api/staff/finance/accounts': signedIn(accountsPost),
  'GET /api/staff/finance/values': signedIn(financeValues),
  'POST /api/staff/finance/values/own': signedIn(financeValueOwn),
  'POST /api/staff/finance/values/run': signedIn(financeValuesRun),
  'GET /api/staff/marketing': signedIn(marketingRoute),
  'GET /api/staff/marketing/details': signedIn(async (staff, req, res, url) => {
    needAny(staff, ['marketing.view']);
    sendJson(res, 200, await marketingDetails(url.searchParams.get('metric') || 'visits', url.searchParams.get('period') || 'month'));
  }),
  'GET /api/staff/marketing/source': signedIn(async (staff, req, res, url) => {
    needAny(staff, ['marketing.view']);
    try {
      sendJson(res, 200, await marketingSource(Number(url.searchParams.get('id')), url.searchParams.get('period') || 'month'));
    } catch (err) {
      if (err instanceof MarketingError) throw new HttpError(404, err.code);
      throw err;
    }
  }),
  'POST /api/staff/marketing/source': signedIn(marketingEdit((b) => saveSource(b))),
  'POST /api/staff/marketing/source/delete': signedIn(marketingEdit((b) => deleteSource(b.id))),
  'POST /api/staff/marketing/place': signedIn(marketingEdit((b) => placeSource(b.id, b.col, b.row))),
  'POST /api/staff/marketing/settings': signedIn(marketingEdit((b) => saveSettings(b))),
  'GET /api/staff/crm': signedIn(crmListRoute),
  'GET /api/staff/crm/client': signedIn(crmClientRoute),
  'POST /api/staff/crm/client': signedIn(crmEdit((b, by) => saveClient(b, by))),
  'POST /api/staff/crm/tags': signedIn(crmEdit((b, by, staff) => {
    // «⚠ Только по предоплате» снимают только владелец и админ (ставят и менеджеры)
    if (tagsOf(b.id).includes('prepay_only') && !(b.tags || []).includes('prepay_only') && !isOwnerOrAdmin(staff)) throw new CrmError('owner_admin_only');
    setTags(b.id, b.tags, by);
    return b.id;
  })),
  'POST /api/staff/crm/note': signedIn(crmEdit((b, by) => { addNote(b.id, b.text, by); return b.id; })),
  'POST /api/staff/crm/merge': signedIn(crmEdit((b, by) => mergeClients(b.into, b.from, by))),
  'POST /api/staff/crm/import': signedIn(crmImport),
  'GET /api/staff/tickets': signedIn(listTickets),
  'GET /api/staff/tickets/badge': signedIn(ticketsBadge),
  // Уведомления на устройство (новая заявка, ответ клиента) и «внимание» на вкладке браузера
  'GET /api/staff/avatars': signedIn(avatarsGet),
  'POST /api/staff/avatar': signedIn(avatarSave),
  'GET /api/staff/push/key': signedIn(pushKey),
  'POST /api/staff/push/subscribe': signedIn(pushSubscribe),
  'POST /api/staff/push/unsubscribe': signedIn(pushUnsubscribe),
  'GET /api/staff/attention': signedIn(attention),
  'POST /api/staff/attention/no-reply': signedIn(attentionNoReply),
  'POST /api/staff/tickets': signedIn(createTicket),
  'GET /api/staff/tickets/shot': signedIn(getShot),
  'POST /api/staff/tickets/shot': signedIn(uploadShot),
  'POST /api/staff/tickets/status': signedIn(setTicketStatus),
  'POST /api/staff/tickets/seen': signedIn(markSeen),
  'POST /api/staff/tickets/delete': signedIn(deleteTicket),
  'GET /api/staff/agent': signedIn(agentCabinet),
  'POST /api/staff/agent/request': signedIn(agentRequest),
  'POST /api/staff/agent/payout/delete': signedIn(agentPayoutDelete),
  'POST /api/staff/agent/payout/request': signedIn(payoutRequestRoute),
  'POST /api/staff/agent/payout/cancel': signedIn(payoutCancelRoute),
  'POST /api/staff/agent/payout/close': signedIn(payoutCloseRoute),
  'GET /api/staff/agent/money': signedIn(agentMoneyRoute),
  'POST /api/staff/agent/payout/deal': signedIn(payDealRoute),
  'GET /api/staff/agent/payout/requests': signedIn(payoutListRoute),
  'POST /api/staff/agent/cash/handover': signedIn(agentCashHandover),
  'POST /api/staff/agent/cash/delete': signedIn(agentCashDelete),
  'GET /api/staff/investor': signedIn(investorCabinet),
  'GET /api/staff/investor/brief': signedIn(investorBriefRoute),
  'GET /api/staff/finance/investors': signedIn(investorsSummary),
  'GET /api/staff/finance/investors/excel': signedIn(investorExcel),
  'POST /api/staff/finance/investors/sheet': signedIn(investorSheetRoute),
  'GET /api/staff/finance/investors/closing': signedIn(closingExcel),
  'GET /api/staff/finance/investors/closing/preview': signedIn(closingPreviewRoute),
  'POST /api/staff/finance/investors/closing': signedIn(closingRoute),
  'POST /api/staff/finance/investors/closing/undo': signedIn(closingUndoRoute),
  'GET /api/staff/fleet/money': signedIn(vehicleReportRoute),
  'POST /api/staff/investor/payout': signedIn(investorPayout),
  'POST /api/staff/investor/payout/delete': signedIn(investorPayoutDelete),
  'GET /api/staff/docs': signedIn(docsList),
  'GET /api/staff/docs/one': signedIn(docsOne),
  'GET /api/staff/docs/prefill': signedIn(docsPrefill),
  'POST /api/staff/docs/save': signedIn(docsSave),
  'POST /api/staff/docs/delete': signedIn(docsDelete),
  'GET /api/staff/docs/pdf': signedIn(docsPdf),
  'POST /api/staff/docs/sign': signedIn(docsSign),
  'POST /api/staff/docs/unsign': signedIn(docsUnsign),
  'POST /api/staff/docs/link': signedIn(docsLink),
  'POST /api/staff/docs/send': signedIn(docsSend),
  'POST /api/staff/docs/photo': signedIn(docsPhotoUpload),
  'GET /api/staff/docs/photo': signedIn(docsPhotoGet),
  'POST /api/staff/docs/photo/delete': signedIn(docsPhotoDelete),
  'POST /api/staff/docs/issue': signedIn(docsIssue),
  'GET /api/staff/docs/group': signedIn(docsGroupList),
  'POST /api/staff/docs/group/create': signedIn(docsGroupCreate),
  'POST /api/staff/docs/group/settings': signedIn(docsGroupSettings),
  'POST /api/staff/docs/unissue': signedIn(docsUnissue),
  'POST /api/staff/docs/recognize': signedIn(docsRecognizeRoute),
  'GET /api/staff/clients/pick': signedIn(clientsPickRoute),
  'GET /api/staff/fleet/media': signedIn(fleetMediaList),
  'GET /api/staff/fleet/media/file': signedIn(fleetMediaFile),
  'POST /api/staff/docs/pending-photo': signedIn(docsPendingPhoto),
  'GET /api/staff/op/drafts': signedIn(opDrafts),
  'POST /api/staff/op/draft': signedIn(opDraftCreate),
  'GET /api/staff/op/draft': signedIn(opDraftGet),
  'POST /api/staff/op/draft/photo': signedIn(opDraftPhotoAdd),
  'GET /api/staff/op/draft/photo': signedIn(opDraftPhotoGet),
  'POST /api/staff/op/draft/photo/delete': signedIn(opDraftPhotoDelete),
  'POST /api/staff/op/draft/update': signedIn(opDraftUpdate),
  'POST /api/staff/op/draft/cancel': signedIn(opDraftCancel),
  'POST /api/staff/op/draft/recognize': signedIn(opDraftRecognize),
  'POST /api/staff/op/draft/manual': signedIn(opDraftManual),
  'POST /api/staff/op/draft/client': signedIn(opDraftClient),
  'POST /api/staff/op/draft/apply': signedIn(opDraftApply),
  'POST /api/staff/op/draft/attach': signedIn(opDraftAttach),
  'GET /api/staff/op/vehicle': signedIn(opVehicle),
  'GET /api/staff/op/quote': signedIn(opQuote),
  'GET /api/staff/op/free': signedIn(opFree),
  'GET /api/staff/ops': signedIn(opsList),
  'GET /api/staff/ops/one': signedIn(opsOne),
  'POST /api/staff/ops/cancel': signedIn(opsCancel),
  'POST /api/staff/ops/edit': signedIn(opsEdit),
  'GET /api/staff/ops/bookings': signedIn(opsBookings),
  'GET /api/staff/expenses': signedIn(expensesList),
  'GET /api/staff/expenses/photo': signedIn(expensePhoto),
  'POST /api/staff/expenses/delete': signedIn(expenseDelete),
  'POST /api/staff/money/delete': signedIn(moneyDelete),
  'GET /api/staff/discounts': signedIn(discountsReport),
  'POST /api/staff/discounts/decide': signedIn(discountsDecide),
  'POST /api/staff/discounts/review': signedIn(discountsReview),
  'POST /api/staff/prepay/review': signedIn(prepayReviewRoute),
  'POST /api/staff/settings/discounts': signedIn(discountsSettingsRoute),
  'GET /api/staff/settings': signedIn(settingsRoute),
  'GET /api/staff/site-contacts': signedIn(siteContactsRoute(jetmobilityDefaults())),
  'POST /api/staff/site-contacts/save': signedIn(siteContactsSave),
  'POST /api/staff/site-contacts/resolve': signedIn(siteContactsResolve),
  'POST /api/staff/site-contacts/contract': signedIn(contractContactsSave),
  'POST /api/staff/settings/service': signedIn(settingsService),
  'POST /api/staff/settings/service/delete': signedIn(settingsServiceDelete),
  'POST /api/staff/settings/service/paid': signedIn(settingsPaid),
  'POST /api/staff/settings/payment/delete': signedIn(settingsPaymentDelete),
  'POST /api/staff/settings/ai': signedIn(settingsAi),
  'POST /api/staff/settings/ai/bot': signedIn(settingsAiBot),
  'POST /api/staff/settings/ai/check': signedIn(settingsAiCheck),
  'POST /api/staff/settings/checkout': signedIn(settingsCheckout),
  // База знаний (клиентский бот, «Помощник», сайт) — владелец и админ
  'GET /api/staff/kb': signedIn(kbRoute),
  'POST /api/staff/kb/save': signedIn(kbSaveRoute),
  'POST /api/staff/kb/delete': signedIn(kbDeleteRoute),
  'POST /api/staff/kb/move': signedIn(kbMoveRoute),
  'POST /api/staff/kb/delivery': signedIn(kbDeliveryRoute),
  // «📚 Правила компании»: читают все сотрудники и агенты, меняют владелец и админ
  'GET /api/staff/rules': signedIn(rulesRoute),
  'POST /api/staff/rules/checkout': signedIn(rulesCheckoutRoute),
  'POST /api/staff/rules/days-off': signedIn(rulesDaysOffRoute),
  'POST /api/staff/rules/discounts': signedIn(rulesDiscountsRoute),
  'POST /api/staff/rules/prepay': signedIn(rulesPrepayRoute),
  // Статьи платежей клиента («＋ Операция»: приход, доплата и удержания при возврате) — владелец и админ
  'GET /api/staff/pay-categories': signedIn(payCategoriesRoute),
  'POST /api/staff/pay-categories/save': signedIn(payCategoriesSaveRoute),
  'POST /api/staff/settings/domains/check': signedIn(settingsDomainsCheck)
};

/* ------------------------------------------- Просмотр для разработчика */

const DEV_VIEW = Symbol('developer view');
const DEV_AS = Symbol('developer view as staff');
const DEV_STAFF = { email: 'developer@diag', name: 'Developer (read-only)', role: 'admin', readOnly: true };
// Открыто всё, что портал отдаёт на чтение (GET), — и новые разделы сами. Закрыты только пути, которые отдают
// ключи доступа. Сейчас таких нет: ключи живут в /opt/kokon/.env, портал показывает лишь «задан / не задан»;
// копия базы для разработчика идёт без секретов (backup.js). Появится раздел с ключом — вписать его сюда.
export const DEV_DENY = [];

/** Сотрудник для «смотреть как»: почта, номер в «Доступах» или часть имени; null — не нашёлся или таких несколько */
export async function developerAs(who) {
  const text = String(who || '').trim();
  if (!text) return null;
  const byEmail = isValidEmail(text) ? await findStaff(text) : null;
  if (byEmail) return byEmail;
  const people = activePeople();
  const low = text.toLowerCase();
  const byId = /^\d+$/.test(text) ? people.find((p) => String(p.id) === text) : null;
  const named = byId ? [byId] : people.filter((p) => String(p.name || '').toLowerCase() === low);
  const found = named.length ? named : people.filter((p) => String(p.name || '').toLowerCase().includes(low));
  return found.length === 1 ? findStaff(found[0].email) : null;
}

/** Ответ обработчика портала в памяти: JSON, PDF, фото, копия базы — всё, что он пишет в res */
class DevResponse extends Writable {
  constructor() {
    super();
    this.statusCode = 200;
    this.headers = {};
    this.chunks = [];
    this.headersSent = false;
  }
  _write(chunk, encoding, done) { this.chunks.push(Buffer.from(chunk, encoding)); done(); }
  setHeader(name, value) { this.headers[String(name).toLowerCase()] = value; return this; }
  getHeader(name) { return this.headers[String(name).toLowerCase()]; }
  removeHeader(name) { delete this.headers[String(name).toLowerCase()]; }
  writeHead(code, a, b) {
    this.statusCode = code;
    const head = typeof a === 'object' && a ? a : b;
    for (const [k, v] of Object.entries(head || {})) this.setHeader(k, v);
    this.headersSent = true;
    return this;
  }
  get body() { return Buffer.concat(this.chunks); }
}

/**
 * GET-запрос портала от имени разработчика, только чтение (запись в базу пропускается — readOnlyView.js).
 * as — «смотреть как сотрудник». Ответ: { status, json } для JSON или { status, type, disposition, buffer } для файла.
 */
export async function developerGet(pathname, params, { as = '' } = {}) {
  if (DEV_DENY.includes(pathname)) return { status: 403, json: { error: 'keys_only_on_server' } };
  const handler = ROUTES[`GET /api/staff${pathname}`];
  if (!handler) return { status: 404, json: { error: 'not_found' } };
  const url = new URL(`http://developer/api/staff${pathname}`);
  for (const [k, v] of params) url.searchParams.set(k, v);
  const req = { method: 'GET', headers: {}, url: `${url.pathname}${url.search}`, [DEV_VIEW]: true };
  if (as) {
    const staff = await developerAs(as);
    if (!staff) return { status: 404, json: { error: 'staff_not_found', as } };
    req[DEV_AS] = { ...staff, readOnly: true };
  }
  const res = new DevResponse();
  try {
    await runReadOnly(async () => {
      await handler(req, res, url);
      // Файл может уходить потоком (fs.createReadStream(…).pipe(res)) — ждём конца
      if (!res.writableFinished) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('dev_view_timeout')), 120000);
          res.once('finish', () => { clearTimeout(timer); resolve(); });
          res.once('error', (err) => { clearTimeout(timer); reject(err); });
        });
      }
    });
  } catch (err) {
    return { status: err instanceof HttpError ? err.status : 500, json: { error: err instanceof HttpError ? err.code || err.message : 'internal_error', detail: err instanceof HttpError ? undefined : err.message } };
  }
  const type = String(res.getHeader('content-type') || '');
  const buffer = res.body;
  if (/json/.test(type)) {
    try { return { status: res.statusCode, json: JSON.parse(buffer.toString('utf8') || 'null') }; } catch { /* не JSON — отдаём как есть */ }
  }
  return { status: res.statusCode, type: type || 'application/octet-stream', disposition: res.getHeader('content-disposition') || null, buffer };
}

/** Обработчик для пути /api/staff/*; null — такого маршрута нет */
export function staffRoute(method, pathname) {
  return ROUTES[`${method} ${pathname}`] || null;
}
